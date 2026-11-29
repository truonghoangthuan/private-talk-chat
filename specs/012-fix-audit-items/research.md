# Research & Design Decisions: Full-Repository Audit Remediation & Hardening

**Feature**: `012-fix-audit-items`  
**Date**: 2026-11-28  
**Methodology**: Direct codebase inspection with minimal-change discipline (reusing existing primitives, crates, and patterns; zero new external dependencies).

---

## 1. Persistent Recovery Lockout Counter (FR-001)

- **Root Cause**: In `supabase/migrations/0008_vault_messaging_expansion.sql`, `fetch_recovery_backup` and `complete_account_recovery` execute `UPDATE public.profile_key_backups SET recovery_failed_attempts = next_attempts ...` and then immediately `RAISE EXCEPTION 'INVALID_RECOVERY_KEY'`. Because PostgreSQL rolls back the entire transaction on an unhandled exception from a PostgREST RPC, every failed counter increment and lockout timestamp is discarded.
- **Decision**: Replace exception-raising failure paths inside `fetch_recovery_backup` and `complete_account_recovery` with structured status rows returned cleanly so the transaction commits and persists `recovery_failed_attempts` and `recovery_locked_until`.
  - `fetch_recovery_backup` returns `TABLE (status text, user_id uuid, recovery_wrapped_priv_keys bytea, recovery_kdf_salt bytea)` with `status IN ('ok', 'invalid_key', 'rate_limited')`.
  - `complete_account_recovery` returns `TABLE (status text, user_id uuid)` with `status IN ('ok', 'invalid_key', 'rate_limited')`.
  - If `recovery_locked_until IS NOT NULL AND recovery_locked_until <= now()`, reset `recovery_failed_attempts = 0` and `recovery_locked_until = NULL` before checking the submitted token so an expired lockout clears cleanly.
  - While `recovery_locked_until > now()`, return `'rate_limited'` immediately without mutating `recovery_failed_attempts` or extending `recovery_locked_until` (even if the submitted key is valid).
  - Rust `SupabaseClient` maps `'rate_limited'` to `SupabaseError::Forbidden("recovery rate limited")` and `'invalid_key'` to `SupabaseError::AuthRejected("invalid recovery key")` fail-closed.
- **Rationale**: Commits lockout state natively inside PostgreSQL without requiring `dblink`, autonomous subtransactions, or Edge Functions.
- **Alternatives Considered**:
  - `dblink` autonomous connection: unavailable in default Supabase PostgreSQL environments and adds fragile credential plumbing.
  - Supabase Edge Function / external Redis rate limiter: violates minimal-infrastructure constraint and splits security enforcement outside PostgreSQL.

---

## 2. Atomic Master Password & Key Backup Change (FR-002)

- **Root Cause**: `auth_change_password_core` (`src-tauri/src/commands/auth.rs`) calls `PUT /auth/v1/user` (`auth_update_password`) and then `PATCH /rest/v1/profile_key_backups` (`update_profile_key_backup`) as two independent HTTP requests with a best-effort client rollback. A mid-flight network drop leaves `auth.users` on the new password while `profile_key_backups` stays wrapped under the old password.
- **Decision**: Add `SECURITY DEFINER` RPC `public.change_account_password(p_current_auth_password text, p_new_auth_password text, p_new_wrapped_priv_keys bytea, p_new_kdf_salt bytea)` in migration `0009`.
  - Verifies `auth.uid() IS NOT NULL`, validates lengths (`64` hex chars for derived auth passwords, `92` bytes for wrapped keys, `16` bytes for KDF salt), locks `auth.users` + `public.profile_key_backups` rows (`FOR UPDATE`), verifies `auth.users.encrypted_password = extensions.crypt(p_current_auth_password, auth.users.encrypted_password)`, and updates both tables in one PostgreSQL transaction (matching the established pattern in `complete_account_recovery`).
  - Mirror atomic update in `LocalLoopbackStore`.
  - Update `auth_change_password_core` to invoke `rpc_change_account_password` once, then update local `DpapiProtectedSession` (`wrapped_priv_keys`, `kdf_salt`).
- **Rationale**: Eliminates split-brain password/key states completely using the exact same PostgreSQL `extensions.crypt` mechanism already proven in `complete_account_recovery`.
- **Alternatives Considered**:
  - Client-side saga/journal retry in DPAPI: cannot prevent lockout if the user switches devices or loses local DPAPI state mid-failure.

---

## 3. Fail-Closed Direct-Chat Block Enforcement (FR-003)

- **Root Cause**: Migration `0007` added `blocked_users` and blocked new contact requests, group invitations, and new DM creation, but existing 1-to-1 DM conversations still permitted `messages` inserts, `chat-media` storage uploads, and `message_reactions` upserts because RLS policies only checked `is_conversation_member` and `needs_rekey`.
- **Decision**: Add `SECURITY DEFINER` helper `public.is_direct_conversation_blocked(conv_id uuid, uid uuid) RETURNS boolean` in migration `0009`:
  - Returns `true` iff `conversations.is_group = false` and any other `conversation_members` row (`user_id <> uid`) has an entry in `public.blocked_users` in either direction (`(uid, other)` or `(other, uid)`).
  - Add `AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())` to:
    1. `messages_insert_sender` RLS policy on `public.messages`
    2. `chat_media_insert_member` RLS policy on `storage.objects` (using `((storage.foldername(name))[1])::uuid`)
    3. `message_reactions_insert_own` and `message_reactions_update_own` RLS policies on `public.message_reactions`
  - Mirror the same check in `LocalLoopbackStore` for `insert_message`, `upload_storage_object` (`chat-media`), and `upsert_message_reaction`.
  - Leave multi-user groups (`is_group = true`) unaffected.
- **Rationale**: Database-layer RLS enforcement guarantees fail-closed rejection regardless of client state, and prevents any message insert from firing Realtime/desktop notifications to the blocker.
- **Alternatives Considered**:
  - Deleting the DM conversation on block: violates assumption that existing already-delivered DM history remains locally readable unless deleted.
  - Client-only block check: bypassable by a modified client.

---

## 4. Authenticated Update Manifest v2 & Release Origin Pinning (FR-004)

- **Root Cause**: `canonical_signing_payload` (`src-tauri/src/updater/mod.rs`) only signs `privatetalk-update-v1\n{version}\n{installer_sha256}\n{installer_size_bytes}`, leaving `installer_url`, `installer_file_name`, and `notes` unauthenticated. `validate_installer_url` accepts any `https://` host.
- **Decision**:
  - Upgrade canonical signing payload to `privatetalk-update-v2`:
    ```text
    privatetalk-update-v2
    {version}
    {installer_sha256}
    {installer_size_bytes}
    {installer_file_name}
    {installer_url}
    {notes_sha256}
    ```
    where `notes_sha256` is the 64-char lowercase hex SHA-256 of `manifest.notes.trim().as_bytes()`.
  - Enforce official release origin in `validate_installer_url` using `reqwest::Url::parse`:
    - Default trusted prefix: `https://github.com/truonghoangthuan/private-talk-chat/releases/download/` (exact scheme `https`, host `github.com`, no username/password userinfo, no `..` path segments, no fragment/query tampering).
    - When `allow_loopback_http` is `true` (debug/test builds), allow `http://127.0.0.1:<port>/...` and `http://localhost:<port>/...` without userinfo or `..` traversal.
  - Update `src-tauri/src/bin/sign_release.rs` (which already calls `build_signed_manifest`) and `src-tauri/tests/updater_security_tests.rs` to match v2 signing and official release URL prefix, plus add negative tests for tampered URL, filename, notes, and off-origin URLs.
- **Rationale**: Binds every user-visible and download-routing field under the existing Ed25519 signature with zero extra dependencies (`reqwest::Url` is already in `Cargo.toml`).
- **Alternatives Considered**:
  - Keeping v1 fallback alongside v2: rejected by Constitution Principle I (no security-downgrade fallbacks; sign_release and client ship from the same repo).

---

## 5. Atomic Group Member Add with Wrapped Keys (FR-005)

- **Root Cause**: `SupabaseClient::add_group_member_with_keys` (`src-tauri/src/supabase/postgrest.rs`) executes two separate PostgREST `POST` calls (`conversation_members`, then `conversation_member_keys`). If the second call fails, the invitee remains a keyless member. Additionally, `conversation_add_group_member_core` (`src-tauri/src/commands/conversations.rs`) uses `if let Ok(ep_key) = ensure_epoch_key(...)`, silently skipping missing historical keys.
- **Decision**:
  - Add `SECURITY DEFINER` RPC `public.add_group_member_with_keys(p_conversation_id uuid, p_target_user_id uuid, p_wrapped_keys jsonb)` in migration `0009`.
    - Locks `conversations` row `FOR UPDATE`, verifies `is_group = true`, caller membership, accepted contact, not blocked (`NOT is_blocked_between`), not already a member, group size `< 100`, and that `p_wrapped_keys` is a JSON array covering every epoch `1..=current_epoch` with `recipient_id = p_target_user_id` and no duplicates.
    - Inserts both `conversation_members` and `conversation_member_keys` rows atomically inside the transaction.
  - Change `conversation_add_group_member_core` to fail closed (`ensure_epoch_key(...).await?`) if any epoch key `1..=current_epoch` cannot be unwrapped, and call `rpc_add_group_member_with_keys`.
  - Mirror identical validations and atomic mutation in `LocalLoopbackStore`.
- **Rationale**: Matches the atomic RPC pattern already used by `create_conversation_with_keys` and `remove_or_leave_group_member`.
- **Alternatives Considered**:
  - Client-side compensating delete on second POST failure: non-atomic if client crashes or loses connectivity between requests.

---

## 6. Realtime Group Removal & Outbox Purge (FR-006)

- **Root Cause**:
  1. `conversation_members_select_member` RLS policy only allows `public.is_conversation_member(conversation_id, auth.uid())`, which becomes `false` when the user's row is deleted—preventing Supabase Realtime from delivering the `DELETE` event to the removed user.
  2. Realtime handler in `commands/mod.rs` only inspects `/payload/data/record` (empty on `DELETE`) and never handles `conversation_members` or `conversations` `DELETE` events.
  3. Neither `conversation_leave_group_core` nor realtime removal purges `sess.outbox` / `outbox_pasted_blobs` for the departed conversation.
- **Decision**:
  - In migration `0009`, update `conversation_members_select_member` to `USING (user_id = auth.uid() OR public.is_conversation_member(conversation_id, auth.uid()))` so `DELETE` WAL events (`old_record` contains PK `(conversation_id, user_id)`) pass RLS for the removed user without exposing any other user's data.
  - Add shared Rust helper `purge_local_conversation_state(state, user_id, cid)` that clears `media_cache`, `media_descriptor_cache`, `search_index`, `cached_epoch_keys`, `outbox_pasted_blobs` for items in `cid`, and `cur.outbox.retain(|e| e.conversation_id != cid)`. Call it on both `conversation_leave_group_core` and Realtime self-removal (`conversation_members` `DELETE` where `old_record.user_id == current_user`, or `conversations` `DELETE`, or `load_conversation_dto` failing with `NotFound`/`Forbidden`).
  - Emit Tauri events `realtime:conversation_removed` (`{ conversation_id }`) and `outbox:updated` (when outbox items were purged) plus refresh taskbar badge.
  - In `useRealtimeEvents.ts` + `App.tsx`, handle `realtime:conversation_removed`: remove from `conversations`, clear `selectedConversationId` and close `group_manage` modal if targeting that conversation, clear drafts/typing for that conversation.
- **Rationale**: Covers both self-leave across multiple devices and host kicks in real time with guaranteed RLS event delivery.
- **Alternatives Considered**:
  - Polling `conversation_list` on a timer: wastes bandwidth and exceeds the 2-second sidebar update requirement (SC-004).

---

## 7. Historical Timeline Continuity & "Jump to Present" (FR-007)

- **Root Cause**: `useConversationMessages.ts` replaces `messages` with the historical window returned by `messageListAround`, then `useRealtimeEvents.ts` unconditionally appends incoming live messages onto that historical array, creating an invisible missing gap.
- **Decision**:
  - Track `isViewingHistorical: boolean` (plus `historicalNewCount: number` and matching refs) in `useConversationMessages.ts`.
  - When jumping to a message:
    - If `targetMessageId` is already present in loaded `messages` (or in `list` from `messageLoadInitial`), scroll in place without setting `isViewingHistorical = true`.
    - Otherwise load `messageListAround(cid, targetMessageId, 50)`. Compare the last item of `around` against the latest known message ID of the live window (or `latest_timestamp` / `list` tail); only set `isViewingHistorical = true` if the historical window does not reach the latest message.
  - While `isViewingHistorical` is `true`:
    - Incoming `onMessageUpsert` updates existing messages in-place (edits/removals/pins) but does NOT append unseen newer messages; instead it increments `historicalNewCount`.
    - Outbox items are not welded onto the detached historical slice; sending a new message automatically jumps back to present (`handleJumpToPresent`).
    - `MessageTimeline` displays a `"Viewing older messages"` / `"Jump to present"` button (with optional `+N new` badge) that calls `handleJumpToPresent()` (`messageLoadInitial(cid, 50)`, clears `isViewingHistorical`, resets `historicalNewCount`, scrolls to bottom).
- **Rationale**: Preserves exact timeline contiguity with minimal state added to `useConversationMessages` and `MessageTimeline`.
- **Alternatives Considered**:
  - Bidirectional infinite scroll loading forward pages: adds substantial scroll-anchoring complexity not requested by the spec.

---

## 8. Composite Deterministic Pagination Cursor (FR-008)

- **Root Cause**: `list_messages` (`postgrest.rs`) and `message_list` (`messages.rs`) filter only by `created_at < before` (`order=created_at.desc`). Messages created within the same millisecond (e.g., batch-forwarded messages) are skipped across page boundaries.
- **Decision**:
  - Add optional `before_id: Option<String>` parameter to `message_list` IPC command, `message_list_core`, and `SupabaseClient::list_messages(token, cid, limit, before, before_id)`.
  - PostgREST query when both `before` and `before_id` are present:
    - `order=created_at.desc,id.desc`
    - `or=(created_at.lt.<ts>,and(created_at.eq.<ts>,id.lt.<id>))`
  - Also apply deterministic tie-breaker `order=created_at.desc,id.desc` / `order=created_at.asc,id.asc` in `list_messages_around`, and compare `(m.created_at, m.id)` tuples in `LocalLoopbackStore`.
  - Add covering index `idx_messages_conv_created_id ON public.messages (conversation_id, created_at DESC, id DESC)` in migration `0009`.
  - Update `useConversationMessages.ts` (`handleLoadEarlierMessages`) and `search_messages_core` to pass `(oldest.created_at, oldest.id)`.
- **Rationale**: Standard keyset pagination eliminates all same-millisecond skips and duplicates while keeping `before_id` optional for backward compatibility.
- **Alternatives Considered**:
  - `OFFSET` pagination: shifts under live inserts, causing duplicates and degraded query performance.

---

## 9. Outbox Timed Backoff Retries & Queued Previews (FR-009)

- **Root Cause**:
  1. `outbox_flush_inner` (`src-tauri/src/commands/outbox.rs`) resets a transient `NETWORK_ERROR` item to `Queued` and returns `Ok(())` without scheduling a future retry.
  2. `useConversationMessages.ts` (`mergedMessages`) hardcodes `attachment.kind: "file"` and `reply_to: null` for queued outbox items.
- **Decision**:
  - **Backoff scheduler**: Track `outbox_retry_scheduled: Arc<AtomicBool>` on `AppState`. When `outbox_flush_inner` hits a transient `NETWORK_ERROR` with `retry_count < 3`, compute delay `2^retry_count` seconds (`2s`, `4s`, `8s` — total 14s < SC-005's 15s ceiling, overridable in tests via `AppState::outbox_retry_base_delay`) and spawn one deduplicated `tokio::time::sleep` task that checks active unlocked session before invoking `outbox_flush_core`. If session is locked or logged out when the timer fires, exit cleanly as a no-op (resuming on unlock/reconnect).
  - **Queued attachment kind & reply preview**:
    - Extend `OutboxEntry` and `OutboxItemDto` with `#[serde(default)] attachment_mime_type: Option<String>` and `#[serde(default)] attachment_kind: Option<AttachmentKind>`, populated at enqueue time via `detect_attachment_mime` / `classify_attachment_kind` (and inferred from `attachment_file_name` extension when deserializing legacy entries).
    - In `useConversationMessages.ts`, pass `attachment_kind` / `attachment_mime_type` into the queued `MessageDto.attachment` AND resolve `reply_to` from loaded `messages` (or a small in-memory `Map<clientId, MessageReplyPreviewDto>` captured at enqueue time so even off-page/replied messages retain their preview immediately).
- **Rationale**: Zero external dependencies, stays strictly within SC-005 timing, and reuses existing `AttachmentKind` and `MessageReplyPreviewDto` shapes.
- **Alternatives Considered**:
  - Polling outbox every N seconds globally: wastes wakeups when outbox is empty.

---

## 10. Clean Session Transitions, Recovery Outbox Flush & Alert Mode Persistence (FR-010)

- **Root Cause**:
  1. `auth_login_core` and `auth_register_core` do not clear in-memory caches (`media_cache`, `media_descriptor_cache`, `search_index`, `profile_cache`, `avatar_cache`, `outbox_pasted_blobs`, `recent_sent_ids`) before activating the new session.
  2. `auth_recover_account` (`src-tauri/src/commands/auth.rs`) forgets to spawn `outbox_flush_core` after activating the session.
  3. `conversation_alert_modes` (`Mentions Only`) is stored only in `session.dpapi` (deleted on logout) and never saved to `localStorage` or `preferences.json`; `App.tsx` only persists `mutedConversationIds`.
- **Decision**:
  - Extract `AppState::clear_ephemeral_caches(&self)` (clearing `media_cache`, `media_descriptor_cache`, `search_index`, `profile_cache`, `avatar_cache`, `outbox_pasted_blobs`, `recent_sent_ids`) and invoke it in `auth_login_core`, `auth_register_core`, `auth_logout_core`, `auth_lock_session_core`, `seal_session_keys_immediately`, and `ensure_active_session` auth-rejection cleanup.
  - Spawn `outbox_flush_core` in `auth_recover_account` (matching `auth_login`/`auth_unlock_session`), and preserve any existing outbox entries for the same `user_id` if applicable—plus note that `auth_recover_account_core` invokes `auth_login_core` which starts with a fresh DPAPI session, so if a locked/existing session for the same `user_id` had queued outbox entries before recovery, carry them over into the recovered session before flushing!
  - Persist per-user `conversation_alert_modes` in BOTH:
    1. Rust `DesktopPreferences` (`preferences.json`) via `#[serde(default)] pub conversation_alert_modes_by_user: HashMap<Uuid, HashMap<Uuid, ConversationAlertMode>>`, loaded into `DpapiProtectedSession.conversation_alert_modes` & `muted_conversation_ids` during `auth_login_core` / `auth_register_core` and updated whenever `preferences_update_core` updates alert modes.
    2. Frontend `src/lib/preferences.ts` (`loadConversationAlertModes` / `saveConversationAlertModes` / `reconcileConversationAlertModes` under `bloop:alert-modes:<userId>`), wired into `App.tsx` on login, restore, unlock, and mode change.
- **Rationale**: Guarantees both foreground UI controls and Rust background notification filtering preserve `Mentions Only` immediately after sign-out and sign-in, with backward-compatible `#[serde(default)]` JSON deserialization.
- **Alternatives Considered**:
  - Storing alert modes in Supabase DB: leaks per-conversation alert preferences to the server unnecessarily; keeping them local matches existing `preferences.json` architecture.

---

## 11. Bounded Search Index & Fast Initial Global Search (FR-011)

- **Root Cause**:
  1. `SearchIndex` (`src-tauri/src/state/search_index.rs`) uses an unbounded `HashMap<Uuid, HashMap<Uuid, IndexedMessage>>` with no entry or byte ceiling.
  2. `search_messages_core` (`src-tauri/src/commands/messages.rs`) loops sequentially over every conversation downloading every 100-message page until the beginning of time, AND calls `hydrate_messages_batched` which fetches reactions for every page during search!
- **Decision**:
  - Reimplement `SearchIndex` storage using `lru::LruCache<(Uuid, Uuid), IndexedMessage>` (already in `Cargo.toml`) plus a `by_conv: HashMap<Uuid, HashSet<Uuid>>` index, with defaults `MAX_INDEXED_MESSAGES = 10_000` and `MAX_INDEXED_BYTES = 32 * 1024 * 1024` (32 MiB) and a `with_limits(max_entries, max_bytes)` constructor for deterministic unit testing.
    - Track `entry_bytes` (`text.len() + text_lower.len() + file_name + file_name_lower + sender_display_name.len() + fixed overhead`) and `total_bytes`.
    - Before inserting a new entry, evict oldest entries via `pop_lru()` until `len < max_entries` and `total_bytes + entry_bytes <= max_bytes`; drop immediately triggers `Zeroizing<String>` zeroization.
    - Track `oldest_cursor: HashMap<Uuid, (DateTime<Utc>, Uuid)>` and `hydrated_count: HashMap<Uuid, usize>` per conversation.
  - Optimize `search_messages_core`:
    - Add lightweight `index_rows_for_search` helper that decrypts envelopes in memory (batching profiles + `preload_conversation_epochs`) and calls `search_index.upsert_indexed(...)` directly — skipping `hydrate_reactions_for_messages`, `resolve_pinned_map`, `build_seen_map_for_messages`, and off-page reply fetches entirely.
    - On global search (`target_cid == None`): hydrate at most `GLOBAL_SEARCH_MAX_PER_CONV = 200` most recent messages (2 pages of 100) per conversation (skipping conversations already hydrated to `>= 200` or `fully_synced`), using bounded concurrency (`tokio::task::JoinSet` or `futures_util::stream::buffer_unordered(4)` — `futures-util` is already in `Cargo.toml`!).
    - On single-conversation search (`target_cid == Some(cid)`): progressively scan up to `CONV_SEARCH_PAGES_PER_CALL = 5` additional pages (500 messages) per call while respecting `SearchIndex` eviction caps.
- **Rationale**: Eliminates O(entire-history) blocking downloads and reaction-query amplification during search while keeping RAM strictly bounded and zeroized.
- **Alternatives Considered**:
  - SQLite FTS5 encrypted local DB: adds heavy native dependency (`rusqlite`/`sqlcipher`) and plaintext/key-on-disk surface area, contradicting Constitution Principle III and zero-new-dependency constraint.

---

## 12. Batched Reaction Epoch Unlocking & Fast Message Deletion (FR-012)

- **Root Cause**:
  1. `hydrate_reactions_for_messages` (`messages.rs:2900-2905`) and `message_toggle_reaction_core` (`messages.rs:3067-3070`) call `ensure_epoch_key` in a per-epoch/per-row loop, triggering repeated PostgREST fetches and DPAPI disk writes across multi-epoch group chats.
  2. `message_remove_core` (`messages.rs:1805-1809`) calls `get_message` and `decrypt_message_row` after `rpc_remove_sent_message`, executing redundant queries for pins, read receipts, and profiles on a wiped message.
- **Decision**:
  - Replace both loops with a single `preload_conversation_epochs(state, sess, cid, &epochs).await` call (and in `hydrate_messages_batched`, pass already-loaded `&epoch_keys` into `hydrate_reactions_for_messages_with_keys` so only truly missing reaction epochs are fetched once).
  - In `message_remove_core`, construct the wiped `MessageDto` directly from `existing` + `sess`/cached profile (`status: DecryptionStatus::Removed`, `is_removed: true`, `removed_at: Some(Utc::now())`, `text: None`, `attachment: None`, `reply_to: None`, `is_pinned: false`, `seen_by: Vec::new()`, `reactions: Vec::new()`), eliminating `get_message` + `list_pinned_messages` + `list_message_reads_for_messages`.
- **Rationale**: Zero extra network/DPAPI round-trips on reaction hydration and message deletion; reuses existing `preload_conversation_epochs`.
- **Alternatives Considered**:
  - Returning full `MessageRow` from `remove_sent_message` SQL RPC: unnecessary schema/signature churn when `existing` already holds `id`, `conversation_id`, `sender_id`, `epoch`, `is_edited`, `edited_at`, `created_at`.

---

## 13. Transactional Live RLS Suite & Security Negative Tests (FR-014)

- **Root Cause**: `supabase/tests/rls_security_tests.sql` calls `public.add_mutual_contact('bob_rls')`, which was dropped in migration `0007`, causing the live RLS suite to fail immediately. Furthermore, wrapping all recovery lockout checks in one rolled-back transaction still works for verifying `fetch_recovery_backup` / `complete_account_recovery` *because* those RPCs now return status rows without raising exceptions (so their `UPDATE`s stay visible within the test transaction before the outer test `ROLLBACK`!).
- **Decision**:
  - Update `supabase/tests/rls_security_tests.sql`:
    - Replace `add_mutual_contact` with `send_contact_request` + `respond_contact_request(..., 'accept')`.
    - Add live assertions for:
      - Direct-chat block enforcement: blocking rejects `INSERT INTO public.messages`, `INSERT INTO storage.objects` (`chat-media`), and `INSERT/UPDATE` on `public.message_reactions` in the blocked DM, while allowing messages in a shared group chat.
      - Recovery lockout persistence: 5 invalid `fetch_recovery_backup` calls return `'invalid_key'` and persist `recovery_failed_attempts = 5` and `recovery_locked_until > now()`; 6th call (even with valid token) returns `'rate_limited'`.
      - Atomic `change_account_password` (wrong current password rejects without mutating either table; valid password updates both).
      - Atomic `add_group_member_with_keys` (missing epoch coverage rolls back membership insert; complete coverage inserts member + keys).
  - Add Rust negative/adversarial integration tests under `src-tauri/tests/` covering every security-sensitive fix (recovery lockout, atomic password change, DM block rejection on send/upload/reaction, updater v2 tamper & off-origin rejection, atomic group add rollback, realtime removal outbox purge, cache isolation on account switch, bounded search index eviction, composite cursor same-ms pagination, outbox timed backoff retry).
- **Rationale**: Satisfies Constitution Principle V and ensures regressions like rolled-back lockout counters cannot recur.

---

## 14. Codebase Hygiene & Responsibility-Based Module Splits (FR-015)

- **Root Cause**: Audit identified dead code, test-only duplicated wrappers, duplicated platform/UI helpers, unused mobile icons, and 3,000+ line backend god-files.
- **Decision**:
  1. **Remove unreferenced legacy helper**: Delete `get_seen_receipts_for_message` in `commands/messages`.
  2. **Consolidate test-only duplicate wrappers**:
     - Migrate test callers of `auth_restore_session_core` to `auth_restore_session_state_core` and delete `auth_restore_session_core`.
     - Consolidate `handle_media_protocol` (`src-tauri/src/lib.rs`) and the duplicated sync-cache fast path inside `register_asynchronous_uri_scheme_protocol` into one shared helper `try_serve_media_protocol_cached` (with a thin sync entrypoint or shared helper used by both production URI handler and tests), removing duplicate auth/path/MIME logic.
  3. **Deduplicate atomic file replace**: Move one `pub(crate) fn atomic_replace_file(src: &Path, dst: &Path) -> Result<(), PlatformError>` into `src-tauri/src/platform/mod.rs` and call it from both `dpapi.rs` and `preferences.rs`.
  4. **Deduplicate logout/cache cleanup**: Extract `AppState::clear_ephemeral_caches(&self)` (eliminating duplicate `outbox_pasted_blobs.clear()` in `seal_session_keys_immediately` and 4 copy-pasted 6-line cache clear blocks) and share one `handleSignOut` callback in `App.tsx` between `LockScreen` and `ProfileModal`.
  5. **Deduplicate sidebar pin state**: Remove `localPinnedIds` state and `useEffect` from `src/components/layout/Sidebar.tsx`; make `pinnedConversationIds` (default `[]`) and `onTogglePinned` purely controlled props owned by `App.tsx`.
  6. **Remove unused mobile icon assets**: Delete `src-tauri/icons/android/` (17 files) and `src-tauri/icons/ios/` (18 files) — 35 unused mobile assets total (Bloop is Windows desktop NSIS only per `tauri.conf.json`).
  7. **Split oversized backend modules by domain responsibility** (preserving all public re-exports so external callers remain unchanged):
     - `src-tauri/src/commands/messages.rs` (3,153 lines) -> `src-tauri/src/commands/messages/`:
       - `mod.rs` (core send/edit/remove/list/load_initial/hydration/forward)
       - `media.rs` (MIME/attachment helpers, `load_verified_media_bytes`, save/copy)
       - `pins.rs` (`message_pin*`, `message_unpin*`, `message_list_pinned*`, `resolve_pinned_map`)
       - `reactions.rs` (`hydrate_reactions_*`, `message_toggle_reaction*`)
       - `search.rs` (`search_messages*`, lightweight search indexing)
     - `src-tauri/src/supabase/postgrest.rs` (3,235 lines) -> `src-tauri/src/supabase/postgrest/`:
       - `mod.rs` (shared helpers, DTOs, `WrappedKeyRpcItem`, re-exports)
       - `profiles.rs` (profiles, key backups, password change, recovery RPCs, contacts/blocks)
       - `conversations.rs` (conversations, members, epoch keys, group RPCs)
       - `messages.rs` (messages, reads, pins, reactions)
     - `src-tauri/src/commands/mod.rs` (1,357 lines) -> extract `dto.rs` (all IPC DTO structs/enums), `preferences.rs` (desktop preferences + mention/notification helpers), and `realtime.rs` (`connect_realtime_for_session` + conversation removal handling), keeping `mod.rs` focused on `AppState` + re-exports.
- **Rationale**: Achieves >= 200 lines net dead/duplicate reduction and 35 unused mobile icon files removed while keeping every Rust module focused and auditable with zero new dependencies.
