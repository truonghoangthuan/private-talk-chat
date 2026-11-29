# Tasks: Full-Repository Audit Remediation & Hardening

**Input**: Design documents from `/specs/012-fix-audit-items/`  
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`

**Tests**: Required by Constitution Principle V and FR-014 (live transactional RLS verification suite plus automated negative/adversarial Rust and Vitest tests for every security-sensitive fix).

**Organization**: Tasks are grouped by user story (`US1`–`US5`) after shared setup and foundational module splits so each story can be implemented and independently validated.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`US1`–`US5`) required on user-story phase tasks only
- Exact file paths included in every task

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Prepare clean branch state and extract the shared atomic file-replacement platform helper before structural splits.

- [X] T001 Verify clean working tree and checkout feature branch `012-fix-audit-items` from `master`, confirming zero new dependencies will be added to `src-tauri/Cargo.toml` or `package.json`
- [X] T002 [P] Extract shared `pub(crate) fn atomic_replace_file(src: &Path, dst: &Path) -> Result<(), PlatformError>` (`MoveFileExW` with `MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH` on Windows, `fs::rename` elsewhere) into `src-tauri/src/platform/mod.rs` and replace duplicated helpers in `src-tauri/src/platform/dpapi.rs` and `src-tauri/src/platform/preferences.rs`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Author SQL migration `0009` and split the three oversized backend modules by domain responsibility so all user-story phases edit clean, focused files without merge friction.

**⚠️ CRITICAL**: Complete this phase before starting user story implementation.

- [X] T003 Create `supabase/migrations/0009_audit_remediation_hardening.sql` implementing: (a) status-returning `public.fetch_recovery_backup` (`TABLE (status text, user_id uuid, recovery_wrapped_priv_keys bytea, recovery_kdf_salt bytea)`) and `public.complete_account_recovery` (`TABLE (status text, user_id uuid)`) with `status IN ('ok', 'invalid_key', 'rate_limited')`, 5-attempt / 15-minute lockout without raising after `UPDATE`, expired-lockout reset (`recovery_locked_until <= now()`), and non-mutating `'rate_limited'` rejection during active lockout; (b) atomic `public.change_account_password(p_current_auth_password text, p_new_auth_password text, p_new_wrapped_priv_keys bytea, p_new_kdf_salt bytea)` (`64`-char passwords, `92`-byte wrapped keys, `16`-byte salt); (c) `public.is_direct_conversation_blocked(conv_id uuid, uid uuid)` helper and updated RLS policies `messages_insert_sender`, `chat_media_insert_member`, `message_reactions_insert_own`, and `message_reactions_update_own`; (d) atomic `public.add_group_member_with_keys(p_conversation_id uuid, p_target_user_id uuid, p_wrapped_keys jsonb)` (`< 100` members, accepted contact, not blocked, unique `1..=current_epoch` coverage); (e) updated `conversation_members_select_member` policy adding `user_id = auth.uid()` for Realtime `DELETE` delivery; and (f) composite index `idx_messages_conv_created_id ON public.messages (conversation_id, created_at DESC, id DESC)`
- [X] T004 [P] Split `src-tauri/src/commands/mod.rs` into `src-tauri/src/commands/mod.rs` (`AppState` and re-exports), `src-tauri/src/commands/dto.rs`, `src-tauri/src/commands/preferences.rs`, and `src-tauri/src/commands/realtime.rs` preserving all existing `pub` re-exports
- [X] T005 [P] Split `src-tauri/src/supabase/postgrest.rs` into `src-tauri/src/supabase/postgrest/mod.rs`, `src-tauri/src/supabase/postgrest/profiles.rs`, `src-tauri/src/supabase/postgrest/conversations.rs`, and `src-tauri/src/supabase/postgrest/messages.rs` preserving all existing `pub` re-exports
- [X] T006 [P] Split `src-tauri/src/commands/messages.rs` into `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/messages/media.rs`, `src-tauri/src/commands/messages/pins.rs`, `src-tauri/src/commands/messages/reactions.rs`, and `src-tauri/src/commands/messages/search.rs` preserving all existing `pub` re-exports
- [X] T007 Verify foundational splits compile cleanly and pass existing tests with `cargo test --manifest-path src-tauri/Cargo.toml`

**Checkpoint**: Migration `0009` authored and backend modules cleanly split — user story phases can now proceed.

---

## Phase 3: User Story 1 — Tamper-Resistant Account Security, Blocking & Update Authenticity (Priority: P1) 🎯 MVP

**Goal**: Close critical security exposures across account recovery throttling (`FR-001`), atomic password/key change (`FR-002`), fail-closed 1-to-1 direct-chat blocking (`FR-003`), and v2 release manifest signing + origin pinning (`FR-004`).

**Independent Test**: Submit 5 invalid recovery keys and confirm the 6th attempt (even with a valid key) fails with `RECOVERY_RATE_LIMITED` without extending cooldown; fail a password change mid-operation and confirm credentials and key backups stay in sync; block a contact with an existing 1-to-1 DM and verify message send, media upload, and reaction fail closed from both sides while shared group chats continue working; tamper with release manifest URL, filename, notes, or origin and confirm fail-closed rejection before any installer download.

### Tests for User Story 1

- [X] T008 [P] [US1] Create `src-tauri/tests/audit_remediation_012_tests.rs` with negative/adversarial tests for: (a) 5 invalid recovery attempts locking out a 6th valid-key attempt (`RECOVERY_RATE_LIMITED`) without extending cooldown and succeeding after cooldown expiry; (b) atomic password change rejecting wrong current password or missing backup with zero credential/key divergence; and (c) direct-chat block rejecting `message_send_core`, `chat-media` upload, and `message_toggle_reaction_core` for both participants while allowing shared group chat messages
- [X] T009 [P] [US1] Update `src-tauri/tests/updater_security_tests.rs` to align `sample_manifest` to official release prefix `https://github.com/truonghoangthuan/private-talk-chat/releases/download/` and add negative tests rejecting tampered `installer_url`, tampered `installer_file_name`, tampered `notes` (`UPDATE_SIGNATURE_INVALID`), and off-origin URLs (`UPDATE_MANIFEST_INVALID`)

### Implementation for User Story 1

- [X] T010 [P] [US1] Update `rpc_fetch_recovery_backup` and `rpc_complete_account_recovery` in `src-tauri/src/supabase/postgrest/profiles.rs` to parse status-returning RPC rows (`status: "ok" | "invalid_key" | "rate_limited"`), map `'rate_limited'` to `SupabaseError::Forbidden` and `'invalid_key'` to `SupabaseError::AuthRejected`, and mirror expired-lockout reset and non-mutating active-lockout rejection in `LocalLoopbackStore`
- [X] T011 [P] [US1] Implement `rpc_change_account_password` (HTTP POST `/rest/v1/rpc/change_account_password` plus atomic `LocalLoopbackStore` password verification and key-backup update) in `src-tauri/src/supabase/postgrest/profiles.rs`, update `auth_change_password_core` in `src-tauri/src/commands/auth.rs` to use it atomically, and remove unreferenced `auth_update_password` from `src-tauri/src/supabase/auth.rs`
- [X] T012 [P] [US1] Enforce `is_direct_conversation_blocked` fail-closed in `LocalLoopbackStore` for `insert_message` and `upsert_message_reaction` in `src-tauri/src/supabase/postgrest/messages.rs` and `upload_storage_object` (`chat-media`) in `src-tauri/src/supabase/storage.rs` (keeping `is_group = true` conversations unaffected)
- [X] T013 [P] [US1] Upgrade `canonical_signing_payload`, `sign_release_payload`, `build_signed_manifest`, and `validate_and_verify_manifest` in `src-tauri/src/updater/mod.rs` to `privatetalk-update-v2` (signing `version`, `installer_sha256`, `installer_size_bytes`, `installer_file_name`, `installer_url`, and 64-char lowercase hex `SHA-256(notes.trim())`), validate `installer_url` via `reqwest::Url::parse` (rejecting userinfo `@`, `..`, and any URL outside `https://github.com/truonghoangthuan/private-talk-chat/releases/download/` unless `allow_loopback_http == true` for loopback HTTP), and verify `src-tauri/src/bin/sign_release.rs` builds and self-verifies v2 manifests

**Checkpoint**: User Story 1 independently verifiable via `cargo test --manifest-path src-tauri/Cargo.toml --test audit_remediation_012_tests --test updater_security_tests`.

---

## Phase 4: User Story 2 — Atomic Group Membership & Clean Session Transitions (Priority: P1)

**Goal**: Eliminate keyless group members (`FR-005`), ghost groups and orphaned outbox items after kick/leave (`FR-006`), residual cross-account caches, stalled post-recovery outbox items, and lost `Mentions Only` alert modes (`FR-010`).

**Independent Test**: Simulate an interrupted or partial-key group invitation and confirm no keyless member is inserted; remove or leave a group and confirm `realtime:conversation_removed` removes it from sidebar/active view and purges queued outbox items; switch accounts via login and confirm all ephemeral caches clear; recover an account with queued outbox items and verify auto-flush starts; set a chat to `Mentions Only`, sign out, sign back in, and verify `Mentions Only` persists in both UI and Rust notification filtering.

### Tests for User Story 2

- [X] T014 [P] [US2] Add Rust integration/negative tests in `src-tauri/tests/audit_remediation_012_tests.rs` for: (a) atomic `add_group_member_with_keys` rejecting missing epoch coverage without leaving a keyless member; (b) group leave/removal purging `media_cache`, `media_descriptor_cache`, `search_index`, `cached_epoch_keys`, `outbox`, and `outbox_pasted_blobs` for that conversation; (c) `auth_login_core` / `auth_register_core` clearing prior session caches; (d) `auth_recover_account_core` preserving same-user queued outbox items for immediate flush; and (e) `ConversationAlertMode::MentionsOnly` persisting in `preferences.json` across `auth_logout_core` and `auth_login_core`
- [X] T015 [P] [US2] Add Vitest unit tests in `src/lib/ui-polish.test.ts` verifying `loadConversationAlertModes`, `saveConversationAlertModes`, and `reconcileConversationAlertModes` persist `"mentions_only"` per user ID across sign-out and sign-in

### Implementation for User Story 2

- [X] T016 [P] [US2] Implement atomic `rpc_add_group_member_with_keys` (HTTP POST `/rest/v1/rpc/add_group_member_with_keys` plus atomic `LocalLoopbackStore` checks for `< 100` members, accepted contact, not blocked, and exact `1..=current_epoch` key coverage) in `src-tauri/src/supabase/postgrest/conversations.rs`, and update `conversation_add_group_member_core` in `src-tauri/src/commands/conversations.rs` to fail closed if any epoch key `1..=current_epoch` is unavailable (`ensure_epoch_key(...).await?`)
- [X] T017 [P] [US2] Add `AppState::clear_ephemeral_caches(&self)` (clearing `media_cache`, `media_descriptor_cache`, `search_index`, `profile_cache`, `avatar_cache`, `outbox_pasted_blobs`, `recent_sent_ids`) in `src-tauri/src/commands/mod.rs` and `purge_local_conversation_state(state, user_id, cid)` (clearing per-conversation caches, epoch keys, `outbox`, and `outbox_pasted_blobs`) in `src-tauri/src/commands/conversations.rs`
- [X] T018 [US2] Call `state.clear_ephemeral_caches()` in `auth_login_core`, `auth_register_core`, `auth_logout_core`, `auth_lock_session_core`, `seal_session_keys_immediately` (removing the duplicate `outbox_pasted_blobs.clear()` call), and `ensure_active_session`, and update `auth_recover_account_core` / `auth_recover_account` in `src-tauri/src/commands/auth.rs` to retain any same-user queued outbox entries and spawn `outbox_flush_core` immediately upon session activation (depends on T017)
- [X] T019 [US2] Add `#[serde(default)] pub conversation_alert_modes_by_user: HashMap<Uuid, HashMap<Uuid, ConversationAlertMode>>` to `DesktopPreferences` in `src-tauri/src/platform/preferences.rs`, persist per-user alert modes in `preferences_update_core` (`src-tauri/src/commands/preferences.rs`), and hydrate `DpapiProtectedSession.conversation_alert_modes` and derived `muted_conversation_ids` from `preferences.json` during `auth_login_core` and `auth_register_core` in `src-tauri/src/commands/auth.rs`
- [X] T020 [US2] Handle `conversation_members` and `conversations` `DELETE` Realtime events (`old_record.conversation_id`, `old_record.user_id`) in `src-tauri/src/commands/realtime.rs` and update `conversation_leave_group_core` / `conversation_leave_group` in `src-tauri/src/commands/conversations.rs` to call `purge_local_conversation_state`, emit `outbox:updated` when outbox entries were removed, emit `realtime:conversation_removed` (`{ conversation_id }`), and refresh taskbar badge (depends on T017)
- [X] T021 [US2] Add `onConversationRemoved` listener to `src/lib/tauri-client.ts`, handle `realtime:conversation_removed` in `src/hooks/useRealtimeEvents.ts` and `src/App.tsx` (removing conversation from sidebar, clearing active `selectedConversationId` and closing `group_manage` drawer if viewing it, clearing drafts and typing), and add `loadConversationAlertModes` / `saveConversationAlertModes` / `reconcileConversationAlertModes` (`bloop:alert-modes:<userId>`) in `src/lib/preferences.ts` wired into `src/App.tsx` login/register/recover/restore/unlock flows (depends on T019, T020)

**Checkpoint**: User Story 2 independently verifiable via Rust `audit_remediation_012_tests` and Vitest `npm test`.

---

## Phase 5: User Story 3 — Reliable Outbox Delivery & Lossless Timeline Navigation (Priority: P1)

**Goal**: Prevent silently stalled queued outbox items (`FR-009`), enrich queued replies and attachments immediately (`FR-009`), prevent live messages welding onto historical jump slices (`FR-007`), and eliminate same-millisecond pagination gaps (`FR-008`).

**Independent Test**: Simulate a transient `NETWORK_ERROR` during online outbox flush and confirm automatic exponential backoff retries deliver without restart; queue an offline reply and image/video attachment and verify immediate reply preview and `attachment.kind`; jump to a pinned/searched message outside the latest 50 messages, receive a live message, and confirm `"Jump to present"` preserves timeline continuity; paginate backward across multiple same-millisecond messages with zero skips or duplicates.

### Tests for User Story 3

- [X] T022 [P] [US3] Add Rust tests in `src-tauri/tests/audit_remediation_012_tests.rs` verifying: (a) composite `(created_at, id)` pagination returns 100% of same-millisecond messages across multiple pages with zero duplicates and zero gaps; (b) `outbox_enqueue_core` classifies `attachment_mime_type` and `attachment_kind` (`image`, `video`, `file`); and (c) transient `NETWORK_ERROR` triggers deduplicated timed backoff retries (up to 3 attempts, then `Failed`) and safely no-ops when locked or signed out
- [X] T023 [P] [US3] Add Vitest tests in `src/components/chat/MessageTimeline.test.tsx` and `src/lib/ui-polish.test.ts` verifying: (a) detached historical mode renders `"Jump to present"` (with optional new message count) and prevents live upserts from appending onto old history; (b) jumping to an already-loaded message scrolls in place without detaching; and (c) queued offline outbox items render reply preview and accurate `attachment.kind` (`image` / `video` / `file`) immediately

### Implementation for User Story 3

- [X] T024 [P] [US3] Add optional `before_id: Option<Uuid>` composite cursor support (`order=created_at.desc,id.desc`, PostgREST `or=(created_at.lt.<ts>,and(created_at.eq.<ts>,id.lt.<id>))`, plus `(created_at, id)` tie-breaking in `list_messages_around` and `LocalLoopbackStore`) in `src-tauri/src/supabase/postgrest/messages.rs`, and expose optional `before_id: Option<String>` on `message_list_core` and `message_list` in `src-tauri/src/commands/messages/mod.rs`
- [X] T025 [P] [US3] Add backward-compatible `#[serde(default)] attachment_mime_type: Option<String>` and `attachment_kind: Option<AttachmentKind>` to `OutboxEntry` (`src-tauri/src/platform/dpapi.rs`) and `OutboxItemDto` (`src-tauri/src/commands/dto.rs`), populate them in `outbox_enqueue_core` (with extension fallback for legacy entries), and add deduplicated exponential backoff scheduling (`outbox_retry_scheduled: Arc<AtomicBool>`, `outbox_retry_base_delay`, delays `2s`/`4s`/`8s` for `retry_count < 3`, safe no-op when locked/logged out) in `src-tauri/src/commands/outbox.rs` and `src-tauri/src/commands/mod.rs`
- [X] T026 [US3] Update `OutboxItemDto` in `src/lib/types.ts` and `messageList(conversationId, limit, before, beforeId)` in `src/lib/tauri-client.ts`, and update `src/hooks/useConversationMessages.ts` to: (a) pass `(oldest.created_at, oldest.id)` in `handleLoadEarlierMessages`; (b) map `attachment_kind` / `attachment_mime_type` and capture/resolve `reply_to` previews in `mergedMessages`; and (c) track `isViewingHistorical`, `historicalNewCount`, and `handleJumpToPresent` (keeping in-window jumps non-detached) (depends on T024, T025)
- [X] T027 [US3] Guard `onMessageUpsert` in `src/hooks/useRealtimeEvents.ts` so detached historical timelines update existing slice items in-place without appending new live messages (incrementing `historicalNewCount` instead), and render the `"Viewing older messages"` / `"Jump to present"` control in `src/components/chat/MessageTimeline.tsx` wired through `src/App.tsx` (depends on T026)

**Checkpoint**: User Story 3 independently verifiable via Rust `audit_remediation_012_tests`, `npm test`, and `npm run build`.

---

## Phase 6: User Story 4 — Bounded Search & Fast Reaction/Deletion Responsiveness (Priority: P2)

**Goal**: Keep global search fast and RAM-bounded on 10,000+ message accounts (`FR-011`), consolidate multi-epoch reaction key unlocking into one batch, and eliminate redundant metadata fetches on message deletion (`FR-012`).

**Independent Test**: Insert entries exceeding `SearchIndex` limits and verify oldest-first zeroizing eviction keeps counts and bytes strictly within cap (`10_000` messages / `32 MiB`) and clears on lock/logout; verify initial global search caps hydration at 200 messages/conversation without reaction fetches; verify multi-epoch reactions unlock keys in one batch; verify `message_remove_core` returns wiped state with zero extra pin/read/message queries.

### Tests for User Story 4

- [X] T028 [P] [US4] Add Rust tests in `src-tauri/tests/audit_remediation_012_tests.rs` verifying: (a) `SearchIndex::with_limits` enforces entry and byte ceilings with oldest-first eviction and full clear on lock/logout; (b) `search_messages_core` caps initial global hydration at 200 messages per conversation and supports composite cursor progressive scanning; (c) multi-epoch `hydrate_reactions_for_messages` unlocks historical epochs in a single batch; and (d) `message_remove_core` returns wiped `DecryptionStatus::Removed` DTO without redundant follow-up lookups

### Implementation for User Story 4

- [X] T029 [P] [US4] Refactor `SearchIndex` in `src-tauri/src/state/search_index.rs` to back storage with `lru::LruCache<(Uuid, Uuid), IndexedMessage>` and `by_conv: HashMap<Uuid, HashSet<Uuid>>`, enforcing `DEFAULT_MAX_INDEXED_MESSAGES = 10_000` and `DEFAULT_MAX_INDEXED_BYTES = 32 * 1024 * 1024` (with `with_limits(max_entries, max_bytes)`), exact byte accounting, oldest-first zeroizing eviction, `oldest_cursor: HashMap<Uuid, (DateTime<Utc>, Uuid)>`, and `hydrated_count: HashMap<Uuid, usize>`
- [X] T030 [US4] Optimize `search_messages_core` in `src-tauri/src/commands/messages/search.rs` to index decrypted envelopes directly via a lightweight helper (skipping reactions, pins, seen receipts, and off-page reply fetches), capping global search hydration at `200` recent messages/conversation with bounded concurrency (`buffer_unordered(4)`) and single-conversation progressive scans at `5` pages/call using composite `(created_at, id)` cursors (depends on T024, T029)
- [X] T031 [P] [US4] Replace per-epoch `ensure_epoch_key` loops in `hydrate_reactions_for_messages` and `message_toggle_reaction_core` (`src-tauri/src/commands/messages/reactions.rs`) with a single `preload_conversation_epochs` call (reusing already-loaded `epoch_keys` from `hydrate_messages_batched` in `src-tauri/src/commands/messages/mod.rs`), and return the wiped `MessageDto` directly in `message_remove_core` (`src-tauri/src/commands/messages/mod.rs`) without follow-up `get_message` / `resolve_pinned_map` / `build_seen_map_for_messages` round-trips

**Checkpoint**: User Story 4 independently verifiable via `cargo test --manifest-path src-tauri/Cargo.toml --test audit_remediation_012_tests`.

---

## Phase 7: User Story 5 — Transactional Security Suite & Lean Codebase Hygiene (Priority: P3)

**Goal**: Restore the live transactional PostgreSQL RLS test suite (`FR-014`) and eliminate all remaining dead helpers, test-only duplicate wrappers, duplicated UI state/handlers, and unused mobile icon assets (`FR-015`, `SC-008`).

**Independent Test**: Run `./scripts/test-rls.ps1` against a migrated database and confirm 100% pass across consent contacts, direct-chat blocks, reactions, recovery lockouts, and atomic RPCs; verify dead/duplicate code and 35 mobile icon files are removed while all Rust and Vitest suites pass with zero new dependencies.

### Implementation & Verification for User Story 5

- [X] T032 [P] [US5] Update `supabase/tests/rls_security_tests.sql` to replace dropped `public.add_mutual_contact` with `send_contact_request` + `respond_contact_request(..., 'accept')` and add transactional assertions for direct-chat block enforcement (`messages`, `storage.objects` `chat-media`, `message_reactions`, with group chat unaffected), 5-attempt persistent recovery lockout rejecting a 6th valid-key attempt, atomic `change_account_password`, and atomic `add_group_member_with_keys` partial-key rollback
- [X] T033 [P] [US5] Remove unreferenced `get_seen_receipts_for_message` from `src-tauri/src/commands/messages/mod.rs`, delete test-only `auth_restore_session_core` from `src-tauri/src/commands/auth.rs`, and migrate callers in `src-tauri/tests/auth_refresh_tests.rs`, `src-tauri/tests/conversation_creation_tests.rs`, and `src-tauri/tests/group_epoch_rotation_tests.rs` onto `auth_restore_session_state_core`
- [X] T034 [P] [US5] Consolidate `handle_media_protocol` and the duplicated sync-cache fast path inside `register_asynchronous_uri_scheme_protocol` in `src-tauri/src/lib.rs` onto one shared media protocol helper, updating callers in `src-tauri/tests/crypto_negative_tests.rs`, `src-tauri/tests/group_epoch_rotation_tests.rs`, `src-tauri/tests/media_cache_tests.rs`, `src-tauri/tests/quick_lock_and_privacy_tests.rs`, and `src-tauri/tests/vault_expansion_security.rs`
- [X] T035 [P] [US5] Remove duplicate `localPinnedIds` state and `useEffect` from `src/components/layout/Sidebar.tsx` (using controlled `pinnedConversationIds = []` and `onTogglePinned` owned by `src/App.tsx`, updating `src/components/layout/Sidebar.test.tsx` if needed) and deduplicate `LockScreen` / `ProfileModal` sign-out handlers into one `handleSignOut` callback in `src/App.tsx`
- [X] T036 [P] [US5] Remove unused mobile icon directories `src-tauri/icons/android/` (17 files) and `src-tauri/icons/ios/` (18 files)

**Checkpoint**: User Story 5 independently verifiable via `cargo test`, `npm test`, `npm run build`, and `./scripts/test-rls.ps1`.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Synchronize canonical contract documentation and run full end-to-end verification gates.

- [X] T037 [P] Update `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` with the `012-fix-audit-items` IPC, event, updater v2, and migration `0009` additions
- [X] T038 Execute full validation from `specs/012-fix-audit-items/quickstart.md`: `npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`, `./scripts/test-rls.ps1` (if local PostgreSQL is running), verify zero new entries in `src-tauri/Cargo.toml` and `package.json`, and verify `SC-008` dead/duplicate line reduction and mobile icon removal

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001`–`T002`).
- **Phase 2 (Foundational)**: Depends on Phase 1; **BLOCKS** Phases 3–7 (`T003`–`T007`).
- **Phases 3–7 (User Stories `US1`–`US5`)**: All depend on Phase 2 completion.
  - `US1` (P1, `T008`–`T013`) is independent and serves as the MVP security increment.
  - `US2` (P1, `T014`–`T021`) is independent of `US1` except both touch `src-tauri/src/commands/auth.rs` (run `T011` and `T018`–`T019` sequentially if executing in one workspace).
  - `US3` (P1, `T022`–`T027`) is independent of `US1`/`US2` (coordinate edits to `src/App.tsx` and `src/hooks/useRealtimeEvents.ts` with `T021`).
  - `US4` (P2, `T028`–`T031`) depends on `T024` (composite cursor in `postgrest/messages.rs`) for `T030`.
  - `US5` (P3, `T032`–`T036`) can run mostly in parallel after Phase 2 (`T032` validates `T003`; `T035` coordinates `src/App.tsx` with `T021`/`T027`).
- **Phase 8 (Polish)**: Depends on Phases 3–7 (`T037`–`T038`).

### Parallel Opportunities per Story

- **Phase 2**: `T004`, `T005`, and `T006` split completely separate files in parallel alongside `T003`.
- **US1**: `T010`, `T011` (different functions in `profiles.rs` or run sequentially with `T010`), `T012`, `T013` touch separate modules and can run concurrently after `T008`/`T009`.
- **US2**: `T014` + `T015` (tests), then `T016` + `T017` + `T019` in parallel before `T018`, `T020`, `T021`.
- **US3**: `T022` + `T023` (tests), then `T024` + `T025` in parallel before `T026` -> `T027`.
- **US4**: `T029` + `T031` in parallel, then `T030`.
- **US5**: All five tasks (`T032`–`T036`) touch disjoint files and can execute in parallel.

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (Setup) and Phase 2 (Foundational).
2. Complete Phase 3 (`US1`: `T008`–`T013`).
3. **STOP and VALIDATE**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test audit_remediation_012_tests --test updater_security_tests` to confirm all critical P1 security exposures are closed.

### Incremental Delivery

1. Phase 1 + Phase 2 -> Clean module boundaries and migration `0009` ready.
2. Phase 3 (`US1`) -> Critical security & updater hardening (MVP).
3. Phase 4 (`US2`) -> Atomic group invites, realtime kicks, cache isolation, persisted `Mentions Only`.
4. Phase 5 (`US3`) -> Outbox backoff/previews, detached historical timeline, composite cursor pagination.
5. Phase 6 (`US4`) -> Bounded `SearchIndex`, fast global search, batched reaction unlock, fast deletion.
6. Phase 7 (`US5`) + Phase 8 -> Repaired live RLS suite, dead-code/icon cleanup, contract sync, full green verification.

---

## Phase 9: Convergence

- [X] T039 Stabilize `us3_outbox_attachment_kind_and_backoff_delays_and_lock_noop` in `src-tauri/tests/audit_remediation_012_tests.rs` (and `AppState::new_for_test` / `save_session_to_path` if needed) so full parallel `cargo test --manifest-path src-tauri/Cargo.toml` passes without `DPAPI_ERROR` per SC-008 / T038 (partial)
- [X] T040 Clean up the 64 unused import warnings across `src-tauri/src/commands/messages/*.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/supabase/postgrest/*.rs`, and 2 unused variable warnings in `src-tauri/tests/audit_remediation_012_tests.rs` per T004–T006 / T038 (partial)
