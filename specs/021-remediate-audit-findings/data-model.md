# Data Model & State Transitions: Audit Remediation (`021-remediate-audit-findings`)

**Date**: 2026-12-11 | **Spec**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md)

---

## 1. PostgreSQL Schema, Constraints & Privilege Model (`0016_audit_remediation_hardening_v2.sql`)

### 1.1 `public.messages` Constraints, RLS & Immutability Trigger

| Guard | Mechanism | Enforced Rule |
| --- | --- | --- |
| Canonical attachment path | `CHECK` constraint `chk_messages_media_object_path` | `media_object_path IS NULL OR media_object_path = conversation_id::text || '/' || id::text || '.enc'` |
| Sender update eligibility | `messages_update_sender` (`USING` & `WITH CHECK`) | `sender_id = auth.uid() AND public.is_conversation_member(conversation_id, auth.uid()) AND NOT is_removed AND (expires_at IS NULL OR expires_at > now()) AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid()) AND NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND c.needs_rekey = true)` |
| Immutable columns | `BEFORE UPDATE` trigger `trg_messages_enforce_immutable_fields` | Rejects any change to `id`, `conversation_id`, `sender_id`, `epoch`, `created_at`, `expires_at`. Rejects changes to `media_object_path`, `is_removed`, `removed_at` unless `current_setting('privatetalk.allow_message_removal', true) = '1' AND current_user NOT IN ('authenticated', 'anon')`. |

### 1.2 `storage.objects` (`chat-media` Bucket) Path Format

All three active `chat-media` policies (`chat_media_select_member`, `chat_media_insert_member`, `chat_media_delete_member`) validate `name` via regex **before** casting `(storage.foldername(name))[1]::uuid`:

```text
^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$
```

Permitted object keys:
- Message attachment: `<conversation_uuid>/<message_uuid>.enc`
- Encrypted chat background: `<conversation_uuid>/bg_<background_uuid>.enc`

### 1.3 `public.conversation_members` & `public.conversation_member_keys`

- Direct `INSERT` policies (`conversation_members_insert_contact_or_self`, `conversation_member_keys_insert_distributor`) are **dropped**. All membership and epoch-key writes flow solely through `SECURITY DEFINER` RPCs (`create_conversation_with_keys`, `add_group_member_with_keys`, `remove_or_leave_group_member`, `rotate_group_epoch_key`).
- `public.add_group_member_with_keys` upserts on PK `(conversation_id, epoch, recipient_id)`:
  - `ON CONFLICT (conversation_id, epoch, recipient_id) DO UPDATE SET distributor_id = EXCLUDED.distributor_id, ephemeral_pub_key = EXCLUDED.ephemeral_pub_key, nonce = EXCLUDED.nonce, wrapped_key = EXCLUDED.wrapped_key, signature = EXCLUDED.signature, created_at = now()`.

### 1.4 `SECURITY DEFINER` Helper Privilege Matrix

| Function | `PUBLIC` / `anon` | `authenticated` | `SECURITY DEFINER` RPCs | Runtime Caller Check |
| --- | --- | --- | --- | --- |
| `public.is_blocked_between(uuid, uuid)` | Revoked | Revoked | Allowed (owner) | Existing internal checks preserved |
| `public.is_conversation_member(uuid, uuid)` | Revoked | Granted (RLS use) | Allowed | Raises `42501` if `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()` |
| `public.is_direct_conversation_blocked(uuid, uuid)` | Revoked | Granted (RLS use) | Allowed | Raises `42501` if `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()`; requires `EXISTS` membership in `conversation_members` for `(conv_id, uid)` |

---

## 2. Rust Core Entities & State Transitions

### 2.1 Coordinated Session Refresh State Machine (`AppState::refresh_session_tokens_coordinated`)

```text
Caller(expected_user_id, allow_locked)
  │
  ├─► Acquire refresh_lock
  ├─► Read live state.session:
  │     ├── None or user_id != expected_user_id ──► Err(AUTH_REQUIRED / stale caller abort)
  │     ├── is_locked && !allow_locked          ──► Err(SESSION_LOCKED)
  │     └── !jwt_is_expiring(access_token)        ──► Ok(live snapshot)  [no duplicate refresh]
  │
  ├─► Call Supabase auth_refresh(refresh_token)
  │     ├── Ok(new_tokens):
  │     │     Acquire session_file_lock + session mutex
  │     │     Re-check live session:
  │     │       ├── None or user_id != expected_user_id ──► Discard tokens, Err(AUTH_REQUIRED)
  │     │       ├── is_locked && !allow_locked          ──► Update tokens ONLY if allow_locked; else Err(SESSION_LOCKED) without restoring keys
  │     │       └── Valid target                        ──► Mutate token fields ONLY in place on live session (preserving is_locked & zeroed/live keys) -> write session.dpapi
  │     │
  │     └── Err(AuthRejected):
  │           Call clear_session_fail_closed_for_user(expected_user_id):
  │             Acquire session_file_lock + session mutex
  │             If live.user_id == expected_user_id ──► Zeroize, clear RAM/caches, delete session.dpapi
  │             Else (switched user / already cleared) ──► No-op (preserve new user session)
```

### 2.2 Group Epoch Key Wrapping & Concurrent Rekey Winner Verification

- **X25519 Contributory Gate**: Both `wrap_epoch_key_for_recipient` and `unwrap_epoch_key_for_recipient` verify `shared_secret.was_contributory()` before HKDF derivation; low-order/all-zero keys return `Err(CryptoError::VerificationFailed)`.
- **Concurrent Rekey Identity**:
  - `CandidateSelfWrap`: `(epoch: u32, recipient_id: Uuid, ephemeral_pub_key: [u8; 32], nonce: [u8; 12], wrapped_key: Vec<u8>, signature: [u8; 64])`.
  - `we_won == true` iff server `key_rows` contains a row for `(saved.current_epoch, sess.user_id)` whose decoded `(ephemeral_pub_key, nonce, wrapped_key, signature)` matches `CandidateSelfWrap` byte-for-byte.
  - On `we_won == false`: candidate key is discarded; client unwraps and caches the winning server row for `(saved.current_epoch, sess.user_id)`.

### 2.3 Disappearing Message Verification & Eviction Lifecycle

| State Condition | `DecryptionStatus` | Plaintext / Preview / Cache | Poll / Reaction / Pin Allowed? |
| --- | --- | --- | --- |
| `env.expires_at != row.expires_at` | `VerificationFailed` | Blocked (`None`), uncached | No |
| `row.conversation_id != expected_cid` | Error / Rejected | Blocked, uncached | No |
| `row.is_removed` | `Removed` | Blocked (`None`), evicted | No |
| `row.expires_at <= Utc::now()` | `Expired` | Blocked (`None`), evicted from `media_descriptor_cache`, `decrypted_media_cache`, `search_index`, `summary_cache` | No |
| `Verified` & non-expired & matching `cid` | `Verified` | Decrypted & cached in RAM | Yes |

- **Message-ID-Only Realtime `DELETE` Eviction**: When `postgres_changes` `DELETE` delivers `id` without `conversation_id`, `DecryptedMediaCache`, `MediaDescriptorCache`, `SearchIndex`, and `ConversationSummaryCache` evict all state matching `message_id` and emit `realtime:message_deleted { message_id, conversation_id: Option<string> }`.

### 2.4 Presence Session Ref Map

- **State**: `presence_refs_by_user: HashMap<Uuid, HashMap<String, PresenceState>>` (outer key: `user_id`, inner key: `phx_ref`).
- **Transitions**:
  - `presence_state`: Replace map from snapshot metas keyed by `(uid, phx_ref)`.
  - `presence_diff`: Insert `joins` by `(uid, phx_ref)` first, then remove `leaves` by `(uid, phx_ref)`. Remove `uid` from derived online set **only** when `presence_refs_by_user.get(&uid)` becomes empty.

### 2.5 Outbox Queue Item Reconciliation

- **Pre-Send Reconciliation**: Before uploading/sending item `i` in `outbox_flush_inner`, intersect/update `working_outbox` against live `state.active_session()?.outbox` (dropping cancelled or purged `local_id`s and reflecting live status updates).
- **Immediate Delivery Commit**: On `Ok(delivered_msg)`, immediately remove `item.local_id` from `state.session.outbox` and persist `session.dpapi` via `mutate_session_for_user` before continuing to item `i + 1`.

---

## 3. Frontend & Installer Models

### 3.1 Focus-Loss Privacy Shield Layering & Popovers

- **Viewport Shield**: `createPortal(<PrivacyShieldOverlay />, document.body)` rendered at `fixed inset-0 z-[200]` whenever `!isWindowFocused`, sitting above `<Titlebar />` (`z-50`), drawers/modals (`z-40`/`z-50`), and `document.body` portals (`ContextMenu`, reaction picker, `MediaLightbox`, `MediaViewer`).
- **Document Attribute**: `document.documentElement.setAttribute("data-window-blurred", String(!isWindowFocused))`.
- **Transient Popover Auto-Close**: On `isWindowFocused === false`, close open popovers (`UserProfileCard`, `ContextMenu`, `MessageBubble` reaction picker, `UserStatusDock` status popover, `MessageComposer` emoji/quick-send popovers, `VaultInspector` emoji picker, `ProfileModal` emoji picker) and suppress `<Titlebar />` unread badge rendering.

### 3.2 Pinned Message Evaluation (`getPinnedMessageBlockReason`)

```text
getPinnedMessageBlockReason(entry, nowMs):
  if entry.message.is_removed || entry.message.status === "removed" -> "removed"
  if entry.message.status === "expired" || (entry.message.expires_at != null && Date.parse(entry.message.expires_at) <= nowMs) -> "expired"
  if entry.message.status !== "verified" -> "verification_failed"
  return null
```

- When non-null: `PinnedMessagesView` renders a fail-closed blocked card (no plaintext, no attachment preview, no media viewer).
- When `null` and `attachment.kind === "file"`: renders safe file card (filename, size, Save button) — never passes `kind === "file"` to `<MediaViewer>`.

### 3.3 Legacy `Bloop` -> `Zahoo` Upgrade State Mapping

| Item | Legacy `Bloop` State | Target `Zahoo` Upgrade State |
| --- | --- | --- |
| App Binary | `%LOCALAPPDATA%\Bloop\private-talk.exe` | `%LOCALAPPDATA%\Zahoo\private-talk.exe` |
| Install Dir | `%LOCALAPPDATA%\Bloop\` | Removed during `NSIS_HOOK_PREINSTALL` |
| Shortcuts | `$DESKTOP\Bloop.lnk`, `$SMPROGRAMS\Bloop*` | Removed; replaced by `Zahoo` shortcuts |
| Uninstall Key | `HKCU\...\Uninstall\Bloop` | Removed during `NSIS_HOOK_PREINSTALL` |
| Auto-Start `Run` | `"Bloop"`, `"Bloop_<profile>"` | Migrated to `"Zahoo"`, `"Zahoo_<profile>"` with `$INSTDIR\${MAINBINARYNAME}.exe --minimized` |
| User Data & DPAPI | `%LOCALAPPDATA%\PrivateTalk\`, WebView2 `com.privatetalk.desktop` | **Preserved untouched** |
