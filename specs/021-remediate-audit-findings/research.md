# Phase 0 Research & Architectural Decisions: Audit Remediation (`021-remediate-audit-findings`)

**Date**: 2026-12-11 | **Feature**: [spec.md](spec.md)

All 20 audit findings were verified directly against the repository source (`supabase/migrations/`, `.github/workflows/`, `src-tauri/`, `src/`, `scripts/`, `package.json`, `tsconfig.json`). Zero `NEEDS CLARIFICATION` items remain.

---

## US1 — Storage, Release Pipeline, Key Agreement & Server Access Controls

### 1. Canonical Attachment Storage Path Validation (FR-001)

- **Root Cause**:
  - `public.messages.media_object_path` (`supabase/migrations/0001_private_talk_schema.sql:67-81`) has no `CHECK` constraint tying it to `<conversation_id>/<id>.enc`.
  - `storage.objects` policies for `chat-media` (`chat_media_select_member`, `chat_media_insert_member`, `chat_media_delete_member` in `0001`, `0009`, `0015`) cast `((storage.foldername(name))[1])::uuid` without verifying the full object path format (`<uuid>/<uuid>.enc` or `<uuid>/bg_<uuid>.enc`).
  - `src-tauri/src/supabase/storage.rs` (`upload_storage_object`, `download_storage_object`, `delete_storage_object`), `commands/messages/{mod,media,search}.rs`, `commands/realtime.rs` (`reconcile_expired_messages_core`), and `LocalLoopbackStore::insert_message` (`postgrest/messages.rs`) interpolate/cache raw `media_object_path` strings without checking `<conversation_id>/<message_id>.enc` or rejecting traversal (`..`), `\`, `?`, `#`, empty paths, or control characters.
- **Decision**:
  - Add `CHECK (media_object_path IS NULL OR media_object_path = conversation_id::text || '/' || id::text || '.enc')` (`chk_messages_media_object_path`) on `public.messages` in Migration `0016_audit_remediation_hardening_v2.sql`.
  - Guard all three `storage.objects` `chat-media` policies with a strict lowercase UUID/filename regex (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$`) **before** casting `(storage.foldername(name))[1]::uuid`.
  - Add `validate_storage_object_path` (rejecting empty, control chars, `\`, `?`, `#`, leading/trailing `/`, `.` / `..` segments) and `is_canonical_message_media_path(conv_id, msg_id, path)` in `src-tauri/src/supabase/storage.rs`, enforcing them on every upload/download/delete, message decrypt/hydration, media cache insert, search index insert, `reconcile_expired_messages_core`, and `LocalLoopbackStore`.
- **Rationale**: Defense-in-depth stops traversal and cross-conversation object targeting at both PostgreSQL/Storage boundaries and client pre-flight checks.
- **Alternatives Considered**: Client-only path validation (bypassable via direct PostgREST writes); percent-encoding raw paths (still permits valid in-bucket cross-conversation paths).

### 2. Release Workflow Shell Interpolation (FR-002)

- **Root Cause**: `.github/workflows/release.yml` line `29` interpolates `"${{ inputs.tag }}"` and `"${{ github.ref_name }}"` directly inside a PowerShell double-quoted string in a step whose `env:` holds `PRIVATE_TALK_UPDATER_SIGNING_KEY`. Lines `107-108` and `120` also inline-interpolate `${{ steps.meta.outputs.version }}`, `${{ steps.meta.outputs.tag }}`, and `${{ github.repository }}` in the signing step.
- **Decision**: Pass `GITHUB_EVENT_NAME`, `INPUT_TAG`, and `GITHUB_REF_NAME` strictly via step `env:` variables in the tag-validation step; remove `PRIVATE_TALK_UPDATER_SIGNING_KEY` from the tag-parsing step (validate secret presence in a separate non-input step or just before signing); pass `RELEASE_VERSION`, `RELEASE_TAG`, and `GITHUB_REPOSITORY` via `env:` in `Sign NSIS installer and generate latest.json`.
- **Rationale**: Eliminates expression-to-shell command injection (`$(...)`, `"`) and isolates the signing secret from untrusted workflow dispatch inputs.
- **Alternatives Considered**: Escaping quotes inside inline `${{ ... }}` (fragile in PowerShell double/single-quote contexts).

### 3. X25519 Low-Order Public Key Rejection (FR-003)

- **Root Cause**: `wrap_epoch_key_for_recipient` (`src-tauri/src/crypto/keys.rs:229-232`) and `unwrap_epoch_key_for_recipient` (`keys.rs:307-311`) compute `diffie_hellman(...)` via `x25519-dalek` v2 without checking `shared_secret.was_contributory()`, allowing low-order/all-zero keys to derive a predictable HKDF wrapping key.
- **Decision**: Require `if !shared_secret.was_contributory() { return Err(CryptoError::VerificationFailed); }` immediately after `diffie_hellman` in both wrap and unwrap paths.
- **Rationale**: Uses `x25519-dalek`'s built-in contributory check to fail closed before HKDF key derivation.
- **Alternatives Considered**: Manual `[0u8; 32]` slice comparison (redundant with `was_contributory()`).

### 4. Obsolete Direct Inserts & Former-Member Re-Add (FR-004)

- **Root Cause**:
  - Obsolete policies `conversation_members_insert_contact_or_self` (`0007`) and `conversation_member_keys_insert_distributor` (`0004`) remain active, permitting direct PostgREST inserts that bypass the 100-member cap or inject future-epoch key rows to brick subsequent rotations.
  - `remove_or_leave_group_member` (`0004`) retains historical `conversation_member_keys` rows when a member leaves or is removed, while `add_group_member_with_keys` (`0009`) executes a bare `INSERT INTO public.conversation_member_keys` without `ON CONFLICT`, causing SQLSTATE `23505` PK failure (misreported as `ALREADY_A_MEMBER`) when re-adding a former member. `LocalLoopbackStore::add_group_member_with_keys` (`postgrest/conversations.rs:499`) similarly appends without replacing existing `(conversation_id, epoch, recipient_id)` rows.
- **Decision**:
  - In Migration `0016`, `DROP POLICY IF EXISTS conversation_members_insert_contact_or_self ON public.conversation_members;` and `DROP POLICY IF EXISTS conversation_member_keys_insert_distributor ON public.conversation_member_keys;`.
  - Update `public.add_group_member_with_keys` to use `ON CONFLICT (conversation_id, epoch, recipient_id) DO UPDATE SET distributor_id = EXCLUDED.distributor_id, ephemeral_pub_key = EXCLUDED.ephemeral_pub_key, nonce = EXCLUDED.nonce, wrapped_key = EXCLUDED.wrapped_key, signature = EXCLUDED.signature, created_at = now()`, and mirror upsert replacement in `LocalLoopbackStore::add_group_member_with_keys`.
- **Rationale**: Verified zero Rust code issues direct inserts into either table; all membership and key writes already flow through `SECURITY DEFINER` RPCs. Upserting on conflict heals both pre-existing former members and future re-adds without destructive history deletion.
- **Alternatives Considered**: Deleting historical keys on member removal (would fail to handle former members already removed before Migration `0016`).

### 5. `public.messages` UPDATE Policy & Immutable Columns Trigger (FR-005)

- **Root Cause**: `messages_update_sender` (`0001_private_talk_schema.sql:364-372`) only checks `sender_id = auth.uid() AND is_conversation_member(...)`, allowing blocked direct-chat peers, sends during `needs_rekey = true`, edits on removed/expired messages, and direct mutation of `id`, `conversation_id`, `sender_id`, `epoch`, `created_at`, `media_object_path`, `is_removed`, `removed_at`. Existing trigger `trg_messages_prevent_expires_at_change` (`0013`) only guards `expires_at`. `LocalLoopbackStore::update_edited_message` lacks block/rekey/expiry checks.
- **Decision**:
  - In Migration `0016`, replace `messages_update_sender` (`USING` and `WITH CHECK`) to enforce `NOT is_removed`, `(expires_at IS NULL OR expires_at > now())`, `NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())`, and `NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND c.needs_rekey = true)`.
  - Replace `messages_prevent_expires_at_change` with `messages_enforce_immutable_fields`, rejecting changes to `id`, `conversation_id`, `sender_id`, `epoch`, `created_at`, `expires_at`, and rejecting changes to `media_object_path`, `is_removed`, `removed_at` unless inside an authorized `SECURITY DEFINER` removal RPC (`current_setting('privatetalk.allow_message_removal', true) = '1' AND current_user NOT IN ('authenticated', 'anon')`). Update `remove_sent_message` and `remove_sent_messages_batch` to toggle that transaction-local GUC via `set_config(..., true)`.
  - Enforce matching block, `needs_rekey`, `is_removed`, and expiry checks in `LocalLoopbackStore::update_edited_message`.
- **Rationale**: Closes direct PostgREST row-tampering without altering the existing client `PATCH` edit protocol.
- **Alternatives Considered**: Replacing `PATCH` edits with a new RPC (unnecessary client/IPC churn and still leaves direct `UPDATE` exposed if RLS/trigger were omitted).

### 6. `SECURITY DEFINER` Helper Function Lockdown (FR-006)

- **Root Cause**:
  - `public.is_conversation_member(uuid, uuid)` (`0001`) retains PostgreSQL default `GRANT EXECUTE TO PUBLIC` (callable by `anon` and `authenticated` for any `(conv_id, uid)`).
  - `public.is_blocked_between(uuid, uuid)` (`0007`) and `public.is_direct_conversation_blocked(uuid, uuid)` (`0009`) grant `EXECUTE` to `authenticated` (without explicit `REVOKE FROM anon`), enabling authenticated third parties to probe block status between arbitrary users or conversations.
- **Decision**: In Migration `0016`:
  1. `REVOKE ALL ON FUNCTION public.is_blocked_between(uuid, uuid) FROM PUBLIC, anon, authenticated;` (zero RLS policies call it once FR-004 drops `conversation_members_insert_contact_or_self`; only `SECURITY DEFINER` RPCs call it).
  2. `REVOKE ALL ON FUNCTION public.is_conversation_member(uuid, uuid) FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;` and harden its body to raise `42501` if `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()`.
  3. `REVOKE ALL ON FUNCTION public.is_direct_conversation_blocked(uuid, uuid) FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;` and harden its body to raise `42501` if `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()` AND require `EXISTS (SELECT 1 FROM public.conversation_members self_cm WHERE self_cm.conversation_id = conv_id AND self_cm.user_id = uid)`.
- **Rationale**: Verified via full migration grep that zero client/Rust paths call these 3 helpers directly and all active RLS policies pass `auth.uid()`. Raising `42501` on `uid != auth.uid()` while returning `false` for non-members prevents both cross-user probes and RLS scan aborts.
- **Alternatives Considered**: Moving functions to a `private` schema and recreating 30+ RLS policies and 10+ RPCs (high policy-drift risk for identical security posture).

---

## US2 — Session Refresh, URL Edits, Unicode Search & Concurrent Rekeying

### 7. Coordinated Session Refresh & Lock/Account-Switch Guards (FR-007)

- **Root Cause**:
  - `try_refresh_restored_session` (`src-tauri/src/commands/auth.rs:455-475`) operates on a local `snapshot` clone, fails to update `state.session` in RAM, ignores mid-flight locks/logouts/user-switches when writing `session.dpapi` (resurrecting live unzeroized private keys onto disk), and causes `spawn_post_unlock_housekeeping` (`844-908`) to re-send a consumed single-use refresh token, triggering `clear_session_fail_closed` self-logout.
  - `AppState::ensure_active_session` (`commands/mod.rs:256-305`) does not check `current.is_locked` after acquiring `refresh_lock` (returning zeroed-key locked sessions), `mutate_session_if_dirty` checks `user_id` but not `is_locked`, and `AuthRejected` unconditionally wipes `state.session` and `session.dpapi` without checking `user_id` (wiping a newly signed-in user's session).
  - `connect_realtime_for_session` `token_provider` (`commands/realtime.rs:428-463`) lacks `user_id` and `is_locked` checks under `refresh_lock`.
- **Decision**: Delete `try_refresh_restored_session` and route all token refreshes (`ensure_active_session`, `spawn_post_unlock_housekeeping`, realtime `token_provider`) through a single `AppState::refresh_session_tokens_coordinated(&self, expected_user_id: Uuid, allow_locked: bool)` method in `commands/mod.rs`:
  - Under `refresh_lock`, inspect live `state.session`: verify `user_id == expected_user_id`, reject `is_locked && !allow_locked` with `SESSION_LOCKED`, and short-circuit if `!jwt_is_expiring`.
  - After remote `auth_refresh`, acquire `session_file_lock` + `session` mutex, re-verify `user_id == expected_user_id` and `allow_locked || !is_locked`, update ONLY token fields (`supabase_access_token`, `supabase_refresh_token`, `access_token_expires_at`) on the live `state.session` (never overwriting `is_locked` or private keys), and persist that live `state.session` to `session.dpapi`.
  - Replace unconditional wipes with `clear_session_fail_closed_for_user(state, expected_user_id)` so User A's `AuthRejected` never clears User B's session.
- **Rationale**: Single coordinated path guarantees RAM and DPAPI disk stay consistent without stale clones or cross-state overwrites.
- **Alternatives Considered**: Separate lock ordering per caller (leaves stale-snapshot mutation intact).

### 8. Exact Validated Link Preview URL & Edit Guard (FR-008)

- **Root Cause**: `fetch_link_preview_safe` (`commands/messages/link_preview.rs:286-367`) parses `raw_url` with `Url::parse` (appending `/` to bare domains) and overwrites `current_url` on 3xx redirects, storing the normalized/redirected URL in `LinkPreviewDto.url`. `message_edit_core` (`commands/messages/mod.rs:2466-2501`) embeds that preview without checking `trimmed.contains(&lp.url)`, causing `verify_and_decrypt_message` (`crypto/aead.rs:580-586`) to fail closed (`VerificationFailed`) immediately and for all recipients.
- **Decision**: Retain `original_url = raw_url.trim()` inside `fetch_link_preview_safe` after URL/SSRF validation and pass `original_url` to `parse_html_link_preview` (storing the exact message URL text). Also guard `message_edit_core` with `.filter(|lp| validate_link_preview(lp) && trimmed.contains(&lp.url))` matching send/outbox paths.
- **Rationale**: Preserves exact authenticated text binding (`text.contains(&lp.url)`) without weakening `aead.rs` verification.
- **Alternatives Considered**: Weakening `aead.rs` substring check (opens link-spoofing mismatch).

### 9. Unicode-Safe Search Snippet Extraction (FR-009)

- **Root Cause**: `build_snippet` (`src-tauri/src/state/search_index.rs:859-893`) finds match `char_idx` in `masked.to_lowercase()`, then slices `masked.chars()` directly at `char_idx.saturating_sub(32)..`. Multi-char lowercase expansions (`İ` U+0130 -> `i\u{0307}`) push `start_char > chars.len()`, panicking while `SearchIndex.inner` `std::sync::Mutex` is locked and permanently poisoning search.
- **Decision**: Map the lowercase character offset back to the original `masked` char index by scanning `masked.chars()` and accumulating `c.to_lowercase().count()` until reaching `char_idx`, then clamp `start_char` and `end_char` with `.min(chars.len())`.
- **Rationale**: Linear over a single message body with zero panics and accurate snippet centering around expanded Unicode characters.
- **Alternatives Considered**: Catching panics / clearing mutex poison (masks root bounds error and misaligns snippets).

### 10. Concurrent Same-User Group Rekeying (FR-010)

- **Root Cause**: `ensure_group_rekeyed_for_send` (`commands/messages/mod.rs:185-268`) decides `we_won` by checking `key_rows.iter().any(|k| k.epoch == next_epoch && k.distributor_id == sess.user_id)`. When the same user triggers two concurrent rekeying operations, the losing operation matches the winning operation's `distributor_id`, treats itself as winner, and caches its losing candidate key in `cached_epoch_keys`, causing split-brain encryption.
- **Decision**: Identify our own winning wrap by matching all four cryptographic fields (`ephemeral_pub_key`, `nonce`, `wrapped_key`, `signature`) of our self-addressed item in `wrapped_items` against the server-returned `key_rows` entry for `(saved.current_epoch, sess.user_id)`. Only cache `new_epoch_key` when that exact bundle matches; otherwise unwrap and cache the server-stored winning key.
- **Rationale**: Ephemeral X25519 + random nonce + Ed25519 signature uniquely identifies the winning wrap with zero schema changes.
- **Alternatives Considered**: Adding a client-generated `attempt_id` column in SQL (unnecessary migration).

---

## US3 — Disappearing Integrity, Realtime Reliability & Privacy Shield

### 11. Disappearing-Message Expiry & Ownership Enforcement (FR-011)

- **Root Cause**: `decrypt_message_row_with_context`, `decrypt_envelope_in_memory`, `hydrate_messages_with_wave2`, `fetch_and_decrypt_single_message_with_digest` (which ignores `_conversation_id`), `load_verified_group_poll`, `message_toggle_reaction_core`, `message_pin_core`, `message_list_pinned_core`, `fetch_wave2_and_hydrate_page`, `message_load_initial_core`, `build_conversation_dto_with_unread`, `conversation_list_core` (cache-miss path), `scan_unread_attention_message_ids`, `apply_live_message_to_summary_cache_with_digest`, `SearchIndex::upsert_dto`, `count_unread_messages_after`, and `LocalLoopbackStore` pin/reaction/poll methods either omit `expires_at <= Utc::now()`, omit `env.expires_at == row.expires_at`, or cache expired plaintext/media descriptors.
- **Decision**: Add shared `is_message_expired(expires_at, now)` helper in `commands/messages/mod.rs` and enforce both conversation ownership (`row.conversation_id == expected_cid`) and fail-closed expiration + signed-vs-stored `expires_at` equality across all listed paths, ensuring expired messages never populate `media_descriptor_cache`, `search_index`, or plaintext `latest_preview`.
- **Rationale**: Eliminates the 30-second pre-purge exposure/mutation window and cross-conversation fetch tampering.
- **Alternatives Considered**: Faster background purge polling (still leaves race windows and wastes server calls).

### 12. Realtime Presence Refs, Locked Refresh/Reconnect & Message-ID Eviction (FR-012)

- **Root Cause**:
  1. `RealtimeManager` (`supabase/realtime.rs:60-86, 103, 631-694`) stores only `HashMap<Uuid, PresenceState>` and applies `joins` before `leaves`, so any status/note/lock update or single-device disconnect (emitting both new-`phx_ref` join and old-`phx_ref` leave) deletes the peer from online users.
  2. Initial dial (`496-498`) uses a potentially stale `initial_access_token`, heartbeat ticks (`610-620`) never push `access_token` refresh frames via `token_provider` (breaking locked sessions past JWT expiry), and `phx_error` / `phx_close` / error `phx_reply` / `system` error frames are ignored without reconnecting.
  3. `start_realtime_loop` DELETE handler (`commands/realtime.rs:534`) skips all local cache eviction when `old_record` lacks `conversation_id` (default PostgreSQL `REPLICA IDENTITY`).
- **Decision**:
  1. Store `presence_refs_by_user: HashMap<Uuid, HashMap<String, PresenceState>>` keyed by `phx_ref`, deriving `online_user_ids` from users with `>= 1` active `phx_ref`.
  2. Invoke `token_provider` (backed by `refresh_session_tokens_coordinated(..., allow_locked = true)`) before dialing if expiring and on heartbeat ticks when `jwt_is_expiring` to send `"event": "access_token"`; break to exponential-backoff reconnect on `phx_error`, `phx_close`, error `phx_reply`, or error `system` frames.
  3. Add `remove_by_message_id(Uuid)` methods to `DecryptedMediaCache`, `MediaDescriptorCache`, `SearchIndex`, and `ConversationSummaryCache`, and emit `realtime:message_deleted` with `{ message_id, conversation_id: Option<Uuid> }` when `DELETE` arrives without `conversation_id`.
- **Rationale**: Keeps `REPLICA IDENTITY DEFAULT` (no extra WAL ciphertext overhead) while making presence, locked notifications, and disappearing-message evictions reliable.
- **Alternatives Considered**: `ALTER TABLE public.messages REPLICA IDENTITY FULL` (increases WAL/realtime payload with ciphertext).

### 13. Outbox Event Payloads & Unauthenticated Lock Routing (FR-013)

- **Root Cause**:
  - `commands/conversations.rs:2366` and `commands/realtime.rs:1014` emit `"outbox:updated"` with `serde_json::json!({})` instead of `{ "items": [...] }`, causing `useConversationMessages.ts:350` to set `outboxItems` to `undefined` and crash at `.filter(...)`.
  - `App.tsx:915-932` (`onSessionLocked`) unconditionally sets `lockedSession` even when `dto.status === "unauthenticated"` (emitted by `spawn_post_unlock_housekeeping` after `clear_session_fail_closed`), trapping users on `LockScreen`.
- **Decision**: Expose `pub(crate) async fn emit_outbox_updated` in `commands/outbox.rs` and call it from `conversations.rs:2366` and `realtime.rs:1014`; guard `Array.isArray(payload?.items)` in `useConversationMessages.ts` (falling back to `tauriClient.outboxList()`); in `App.tsx` (`onSessionLocked` and `handleLockSession`), set `lockedSession` only when `dto.status === "locked"` and clear `lockedSession` to `null` when `"unauthenticated"` so `<AuthScreen />` renders.
- **Rationale**: Fixes both backend event contract violations and defensive frontend state handling.
- **Alternatives Considered**: Frontend-only `Array.isArray` guard (would fail to remove deleted-group outbox rows from UI).

### 14. Full-Viewport Privacy Shield & Fail-Closed Pinned View (FR-014)

- **Root Cause**:
  - `privacyShieldOverlay` (`App.tsx:1670-1685`) is `absolute inset-0` inside `#root`'s `flex-1` container below `<Titlebar />`, leaving `<Titlebar />` (and its unread count badge), the top 32px of `fixed inset-0` modals/drawers, and `document.body` portals (`ContextMenu`, `MessageBubble` reaction picker, `MediaLightbox`, `MediaViewer`) unblurred and interactive; open popovers also remain open on blur.
  - `PinnedMessagesView.tsx:74-151` renders `verification_failed`, `removed`, and `expired` pins without fail-closed blocking and passes `attachment.kind === "file"` to `<MediaViewer>` instead of a safe file card; `PinnedMessageBanner.tsx:44-49` and `lib/timeline.ts:558-569` also omit client expiration checks.
- **Decision**:
  - Render the privacy blur overlay via `createPortal(..., document.body)` as `fixed inset-0 z-[200]` when `!isWindowFocused`, toggle `data-window-blurred="true"` on `document.documentElement`, pass `isWindowFocused` to `<Titlebar />` to hide the unread count when unfocused, and close/gate floating popovers (`UserProfileCard`, `ContextMenu`, `MessageBubble` reaction picker, `UserStatusDock`, `MessageComposer`, `VaultInspector`, `ProfileModal`) on `!isWindowFocused`.
  - Add `getPinnedMessageBlockReason(entry, nowMs)` in `src/lib/timeline.ts` and enforce it in `PinnedMessagesView.tsx`, `PinnedMessageBanner.tsx`, and `filterPinnedMessages`. In `PinnedMessagesView.tsx`, render `attachment.kind === "file"` with a safe file card matching `MessageBubble.tsx` (never `<MediaViewer>`).
- **Rationale**: Covers 100% of the native window surface and every portal without CSS stacking-context leaks.
- **Alternatives Considered**: Restructuring `#root` flex containers without portaling the shield (still fails to cover `document.body` portals).

---

## US4 — Large-Group Completeness, Safe Outbox Delivery & Windows Upgrade

### 15. PostgREST Pagination & Batched Contact Lookups (FR-015)

- **Root Cause**: `list_message_reads_for_messages`, `list_reactions_for_messages`, `list_poll_votes_for_messages`, `list_conversation_members_for_conversations`, `list_member_keys_for_conversations`, `list_member_keys_for_recipient`, `list_conversation_members`, and `list_contacts` issue single unpaginated PostgREST GETs capped at 1,000 rows, and `list_contacts` (`postgrest/profiles.rs:1105-1122`) concatenates all contact IDs into one `profiles?id=in.(...)` request without calling `get_profiles_by_ids` or checking response status.
- **Decision**: Add `postgrest_get_paginated<T>` in `src-tauri/src/supabase/postgrest/mod.rs` using `Range: start-end` (`1000`-row pages with deterministic PK `order=`) and apply it across all multi-row read/reaction/vote/member/epoch-key/contact queries. Route `list_contacts` profile hydration through existing `self.get_profiles_by_ids`.
- **Rationale**: Preserves server `max-rows` limits while guaranteeing lossless retrieval in 50–100 member groups.
- **Alternatives Considered**: Raising Supabase `db_max_rows` (unbounded server payload risk and doesn't solve URL length limits).

### 16. Outbox Cancellation Reconciliation & Immediate Per-Item Persistence (FR-016)

- **Root Cause**: `outbox_flush_inner` (`commands/outbox.rs:599-792`) snapshots `working_outbox` once, only appends newly queued items (ignoring `outbox_cancel_core`, `purge_local_conversation_state`, and `outbox_retry_core` status mutations), and defers removing delivered items from `state.session.outbox` and `session.dpapi` until the entire flush loop finishes.
- **Decision**: Before sending each queued item in `outbox_flush_inner`, reconcile `working_outbox` against live `state.active_session()?.outbox` (dropping cancelled/removed items and syncing statuses). Immediately upon `Ok(delivered_msg)`, remove that `local_id` from `state.session.outbox` and persist `session.dpapi` via `mutate_session_for_user` before advancing to the next item.
- **Rationale**: Prevents sending cancelled items and eliminates duplicate re-sends on crash/exit mid-queue.
- **Alternatives Considered**: Writing a separate WAL file for outbox deletions (unnecessary; `session.dpapi` atomic write per delivered item already fits existing `mutate_session_for_user`).

### 17. Clean `Bloop` -> `Zahoo` Windows NSIS Upgrade (FR-017)

- **Root Cause**: `src-tauri/windows/nsis-hooks.nsh` invokes nonexistent `taskkill /IM "Bloop.exe" /T /F` (binary has always been `private-talk.exe`), never removes legacy `%LOCALAPPDATA%\Bloop`, legacy `Bloop` Start Menu/Desktop shortcuts, or legacy `Bloop` Uninstall/app registry keys during upgrade, and `PREUNINSTALL` omits profile-scoped `Zahoo_*` / `Bloop_*` `HKCU\...\Run` entries.
- **Decision**: In `nsis-hooks.nsh`:
  - Remove `taskkill /IM "Bloop.exe" /T /F` (keep `taskkill /IM "${MAINBINARYNAME}.exe" /T /F`).
  - In `NSIS_HOOK_PREINSTALL`, detect legacy `Bloop` installation (`$LOCALAPPDATA\Bloop` or `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloop`), migrate `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` `"Bloop"` and `"Bloop_*"` values to `"Zahoo"` / `"Zahoo_*"` pointing at `"$INSTDIR\${MAINBINARYNAME}.exe" --minimized`, delete legacy `Bloop` shortcuts (`$DESKTOP\Bloop.lnk`, `$SMPROGRAMS\Bloop`, `$SMPROGRAMS\Bloop.lnk`), legacy Uninstall/app registry keys, and `$LOCALAPPDATA\Bloop` directory, while leaving `%LOCALAPPDATA%\PrivateTalk` and WebView2 `com.privatetalk.desktop` completely untouched.
  - In `NSIS_HOOK_PREUNINSTALL`, enumerate `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` to delete `"Zahoo"`, `"Bloop"`, `"Zahoo_*"`, and `"Bloop_*"`.
- **Rationale**: Guarantees single-copy upgrades and intact user sessions/nicknames/preferences without risking side-by-side legacy uninstallers deleting migrated Run keys.
- **Alternatives Considered**: Invoking legacy `Bloop\uninstall.exe /S` (unsafe race against `PREUNINSTALL` deleting `Run` entries).

---

## US5 — Quality Gates & Repository Hygiene

### 18. Release Gates, Type-Checking, RLS & Frontend Behavioral Tests (FR-018)

- **Root Cause**: `.github/workflows/release.yml` omits `npm test`; `tsconfig.json` only includes `src/`, leaving `e2e/`, `scripts/harness-main.tsx`, `vite.config.ts`, and `playwright.config.ts` unchecked by `tsc`; `supabase/tests/rls_security_tests.sql` omits migrations `0002`, `0008`, `0010`–`0016` and new adversarial cases; `src/lib/ui-polish.test.ts` (`3666-3808`) and `src/lib/performance-ui.test.tsx` (`75-145`) assert raw `readFileSync` source strings, and `performance-ui.test.tsx`, `MessageTimeline.test.tsx`, `VaultInspector.test.tsx` contain tautological checks while `useRealtimeEvents.test.ts` / `useConversationMessages.test.ts` never mount hooks.
- **Decision**: Add `npm test` to `.github/workflows/release.yml`; add `tsconfig.tools.json` covering `e2e/`, `scripts/harness-main.tsx`, `vite.config.ts`, `playwright.config.ts` and invoke `tsc --noEmit && tsc -p tsconfig.tools.json --noEmit` inside `npm run build`; expand `supabase/tests/rls_security_tests.sql` to cover all missing migrations (`0002`, `0008`, `0010`–`0016`) and adversarial FR-001/004/005/006 probes; replace `readFileSync` and tautological assertions with mounted component/hook tests using existing React 19 `react-dom/client` + `act` and Vitest without adding npm dependencies.
- **Rationale**: Closes CI, type-check, and database/UI behavioral test gaps with zero new npm dependencies.
- **Alternatives Considered**: Merging `e2e/` and Node configs into primary `tsconfig.json` (mixes Node/Playwright types into Vite WebView build types).

### 19. Repo Hygiene, Dead Code, Duplicated Boilerplate & Module Splits (FR-019)

- **Root Cause**: `.agents/` (45.70 MB) and `.pr-screenshots/` (1.24 MB) are git-tracked (~46.94 MB); dead symbols (`tauriClient.onMessageSeen` listening to obsolete `"realtime:message_seen"`, `tauriClient.pickAttachmentFile`, unused `src/lib/*` exports, `conversation_rename_group_core`) pollute codebases; 69 PostgREST HTTP boilerplate sites, 4 atomic file-write sites, 6+3 epoch-key wrap/unwrap sites, and 3 inline system-notice copies duplicate logic; 10 files exceed 1,000–3,400 lines.
- **Decision**: Untrack `.agents/`, `.pr-screenshots/`, `.codegraph/` (`git rm -r --cached` + `.gitignore`); delete verified dead exports and stale listener; extract shared `postgrest_request` (`postgrest/mod.rs`), `write_bytes_atomically` + `protect_and_save_json` (`platform/`), shared epoch-key wrap/unwrap/ensure + `to_fixed_32` helpers, and reuse `encrypt_system_notice`/`finalize_system_notice_dto` in timer and background commands; split oversized modules along domain seams (`commands/messages/`, `commands/conversations/`, `postgrest/messages/`, `commands/auth/`, `src/components/`, `src/hooks/`).
- **Rationale**: Eliminates ~47 MB of non-product git bloat and cuts maintenance drift while preserving all public behavior.
- **Alternatives Considered**: Rewriting git history with `filter-repo` (destructive force-push out of scope) or adding DI/abstraction layers (violates Ponytail).

### 20. Dependency, Tokio Feature, Crate-Type & Icon Hygiene (FR-020)

- **Root Cause**: `playwright` in `package.json` `devDependencies` duplicates `@playwright/test` (`scripts/screenshot-component.mjs:16`); `tokio` uses `features = ["full"]` despite never using `fs`, `process`, `signal`, or `io-std`; `Cargo.toml` `[lib] crate-type` lists unused mobile targets `staticlib` and `cdylib`; `src-tauri/icons/` holds 15 unreferenced macOS/MSIX/PNG icons (`453 KB`) beyond `icon.ico` and `icon.png`.
- **Decision**: Drop `playwright` from `package.json` and import `chromium` from `@playwright/test` in `scripts/screenshot-component.mjs`; narrow `tokio` to `["rt-multi-thread", "macros", "sync", "time", "net"]` in `[dependencies]` (and `["io-util"]` in `[dev-dependencies]`); narrow `[lib] crate-type` to `["rlib"]`; remove the 15 unreferenced icon files from `src-tauri/icons/`.
- **Rationale**: Shrinks dependency footprint, build times, and binary attack surface with zero runtime impact.
- **Alternatives Considered**: Keeping unused mobile crate targets or macOS/MSIX icons (violates Ponytail and Constitution minimal attack surface).
