---

description: "Actionable dependency-ordered task list for Audit Security, Reliability & Lean Remediation"
---

# Tasks: Audit Security, Reliability & Lean Remediation

**Input**: Design documents from `/specs/006-audit-security-reliability-fixes/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/tauri-ipc.md](contracts/tauri-ipc.md), [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md), [quickstart.md](quickstart.md)

**Tests**: Required by `FR-019` and Bloop Constitution Principle V (Test-First Verification & Security Gates). Every security, protocol, cache, and race fix includes deterministic negative/adversarial tests.

**Organization**: Tasks are grouped by User Story (`US1`–`US6`) in priority order so each story can be implemented, tested, and verified independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US6]`) for story phases only (omitted in Setup, Foundational, and Polish phases)
- Every task includes exact repository-relative file paths and verbatim data/validation constraints.

## Path Conventions

- **Frontend (WebView UI)**: `src/`
- **Rust Core (Tauri v2)**: `src-tauri/src/` and `src-tauri/tests/`
- **Database & RLS Tests**: `supabase/migrations/`, `supabase/tests/`, and `scripts/`

---

## Phase 1: Setup (Shared Dependencies & Configuration)

**Purpose**: Remove unused third-party dependencies and enable required Windows native Win32 features (zero new crates/packages).

- [X] T001 [P] Remove unused npm dependencies (`@radix-ui/react-avatar`, `@radix-ui/react-dialog`, `@radix-ui/react-tooltip`, `@tauri-apps/plugin-notification`) from `package.json` and update `package-lock.json`
- [X] T002 [P] Remove unused `rand` crate and unused `reqwest` `multipart` feature, and enable `Win32_System_DataExchange`, `Win32_Graphics_Imaging`, and `Win32_System_Ole` on `windows = "0.58"` in `src-tauri/Cargo.toml`
- [X] T003 Verify `src-tauri/tauri.conf.json` CSP keeps `connect-src` locked down (without `privatetalk-media:`) and `src-tauri/capabilities/default.json` requires no broadened JS filesystem permissions

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core database migration, loopback-store parity, atomic DPAPI session helper, shared Rust caches, and DTO fields required before user story phases can execute.

**⚠️ CRITICAL**: Complete this phase before starting User Stories 1–6.

- [X] T004 Create PostgreSQL migration `supabase/migrations/0004_security_reliability_remediation.sql` implementing: `public.profile_key_backups` (`id uuid PK`, `wrapped_priv_keys bytea NOT NULL CHECK (octet_length(wrapped_priv_keys) = 92)`, `kdf_salt bytea NOT NULL CHECK (octet_length(kdf_salt) = 16)`, `updated_at timestamptz NOT NULL DEFAULT now()`) with backfill from `public.profiles`, dropping `wrapped_priv_keys`/`kdf_salt` from `public.profiles`, owner-only RLS (`auth.uid() = id`); adding `needs_rekey boolean NOT NULL DEFAULT false` to `public.conversations`; dropping `conversations_insert_creator`, `conversations_update_member`, and `can_bootstrap_conversation_member`; tightening `conversations_select_member`, `conversation_members_insert_contact_or_self`, `conversation_member_keys_insert_distributor` (must check `is_conversation_member(conversation_id, recipient_id)`), and `messages_insert_sender` (must reject when `c.needs_rekey`); hardening `create_conversation_with_keys` (server-computed `LEAST(m1::text, m2::text) || ':' || GREATEST(m1::text, m2::text)` and concurrent `ON CONFLICT` handling) and `remove_or_leave_group_member` (`NOT_A_MEMBER` on `NOT FOUND`, self-leave sets `needs_rekey = true` rejecting non-empty keys, host removal validates exact remaining-member recipient coverage); adding `rename_group_conversation(conv_id uuid, new_name text)` (`char_length(trim(new_name)) BETWEEN 1 AND 80`), `rotate_group_epoch_key(conv_id uuid, expected_epoch integer, new_wrapped_keys jsonb)` (row lock `FOR UPDATE`, idempotent return on concurrent rotation), `get_unread_counts()`, `trg_messages_bump_conversation_updated_at`, and idempotent `supabase_realtime` publication entries
- [X] T005 Update `ProfileRow` (remove `wrapped_priv_keys`/`kdf_salt`), add `ProfileKeyBackupRow`, add `needs_rekey: bool` to `ConversationRow`, and update `LocalLoopbackStore` (`profile_key_backups` map + `needs_rekey` / `rotate_group_epoch_key` / `get_unread_counts` parity) in `src-tauri/src/supabase/mod.rs`
- [X] T006 [P] Implement atomic session file persistence (sibling temp file `session.dpapi.tmp.<uuid>` + `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` on `#[cfg(windows)]` with `fs::rename` fallback) in `src-tauri/src/platform/dpapi.rs`
- [X] T007 [P] Add `session_file_lock: Mutex<()>` and `AppState::mutate_session_for_user(expected_user_id, mutator)` (re-checks `Some(cur)` with matching `user_id` before patching targeted fields and persisting atomically so post-logout tasks never resurrect `session.dpapi`) in `src-tauri/src/commands/mod.rs`
- [X] T008 [P] Add in-memory `ProfileCache` (5-minute TTL, batch lookup/insert, invalidation, clear) and `AvatarCache` (128-entry LRU keyed by `avatar_path`, invalidation, clear) to `src-tauri/src/state/mod.rs` and wire them into `AppState` in `src-tauri/src/commands/mod.rs`
- [X] T009 [P] Update `UserProfileDto` (add `identity_fingerprint: String`) and `ConversationDto` (add `needs_rekey: bool`, `channel_fingerprint: Option<String>`) in `src-tauri/src/commands/mod.rs` and matching TypeScript interfaces in `src/lib/types.ts`

**Checkpoint**: Foundation ready — user story phases can proceed in priority order (or in parallel across independent modules).

---

## Phase 3: User Story 1 - Enforce Strict Account, Group & Direct-Chat Authorization Boundaries (Priority: P1) 🎯 MVP

**Goal**: Prevent private-key backup harvesting across accounts, block outsider/removed-member epoch rotation and non-host ownership/epoch tampering, ensure departing group members never generate post-leave epoch keys, and compute direct-chat pair keys canonically server-side.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test group_epoch_rotation_tests --test conversation_creation_tests` and `.\scripts\test-rls.ps1` (against local Supabase) to confirm all adversarial authorization cases fail closed and post-leave remaining-member rekeying converges cleanly.

### Tests for User Story 1 ⚠️

- [X] T010 [P] [US1] Add adversarial tests verifying `profile_key_backups` separation (public profile queries and `add_mutual_contact` never return `wrapped_priv_keys`/`kdf_salt`, while owner login succeeds) in `src-tauri/tests/auth_refresh_tests.rs`
- [X] T011 [P] [US1] Add adversarial tests verifying outsider/removed-member `conversation_leave_group_core` rejection, self-leave setting `needs_rekey = true` without leaver-generated key, first remaining sender auto-rotating epoch, concurrent post-leave sender convergence, and departing member failing closed on post-leave messages in `src-tauri/tests/group_epoch_rotation_tests.rs`
- [X] T012 [P] [US1] Add live PostgreSQL adversarial RLS test suite verifying FR-001 (`profile_key_backups` isolation), FR-002 (`NOT_A_MEMBER` and non-member recipient rejection), FR-003 (direct `UPDATE conversations` blocked while `rename_group_conversation` works), FR-005 (messages blocked while `needs_rekey = true` until `rotate_group_epoch_key`), FR-006 (forged `direct_pair_key` probing/squatting blocked), and FR-014 (`get_unread_counts()` with >1,500 reads) in `supabase/tests/rls_security_tests.sql` and runner `scripts/test-rls.ps1`

### Implementation for User Story 1

- [X] T013 [US1] Update `src-tauri/src/supabase/postgrest.rs` with `insert_profile_key_backup`, `get_profile_key_backup`, `rename_group` via `rpc/rename_group_conversation`, `rpc_remove_or_leave_group_member` (`new_epoch: Option<i32>`), `rpc_rotate_group_epoch_key`, and remove legacy non-RPC 3-step `create_conversation` fallback (preserving `LocalLoopbackStore` parity for all methods)
- [X] T014 [US1] Update `auth_register_core` and `auth_login_core` to store and retrieve `wrapped_priv_keys`/`kdf_salt` exclusively via `profile_key_backups` in `src-tauri/src/commands/auth.rs`
- [X] T015 [US1] Update `conversation_leave_group_core` and `rotate_epoch_and_remove` so self-leave calls `rpc_remove_or_leave_group_member(..., None, &[])` without generating any post-leave key and scrubs local cached epoch keys for the left group, while host removal continues rotating immediately for remaining members in `src-tauri/src/commands/conversations.rs`
- [X] T016 [US1] Add `ensure_group_rekeyed_for_send` helper invoked inside `message_send_core` when `conv.needs_rekey` is true (generates fresh `epoch_key` for `conv.current_epoch + 1`, wraps for all active members, calls `rpc_rotate_group_epoch_key`, caches local key only if this caller won `saved.current_epoch == expected + 1` or unwraps winner's key on concurrent race) in `src-tauri/src/commands/messages.rs`
- [X] T017 [US1] Update `LocalLoopbackStore::insert_message` to reject messages when `conv.needs_rekey == true` and enforce canonical `direct_pair_key` calculation inside `LocalLoopbackStore::create_conversation` in `src-tauri/src/supabase/postgrest.rs`

**Checkpoint**: User Story 1 (MVP) complete — all multi-user database, key-backup, group-epoch, and direct-chat authorization boundaries are enforced and verified.

---

## Phase 4: User Story 2 - Harden Application Auto-Updater Trust & Download Reliability (Priority: P1)

**Goal**: Eliminate the universally forgeable all-zero fallback updater public key, prevent runtime environment overrides in production builds, and split HTTP timeouts so 100 MiB installer downloads succeed on slow links while stalled streams fail cleanly.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test updater_security_tests` to confirm missing pubkey and zero-key signatures fail closed, slow multi-chunk transfers succeed, and stalled chunks time out cleanly.

### Tests for User Story 2 ⚠️

- [X] T018 [P] [US2] Add negative and reliability tests verifying missing pubkey returns `UpdatePhase::VerificationFailed` (`UPDATE_NOT_CONFIGURED`), all-zero seed signature is rejected when no pubkey is configured, release trust resolution helper ignores runtime overrides, and stalled chunk transfer returns `UPDATE_NETWORK_ERROR` in `src-tauri/tests/updater_security_tests.rs`

### Implementation for User Story 2

- [X] T019 [US2] Remove `DEFAULT_UPDATER_PUBKEY_HEX`, change `UpdaterConfig.trusted_pubkey` to `Option<[u8; 32]>`, fail closed (`UpdatePhase::VerificationFailed` / `UPDATE_NOT_CONFIGURED`) in `check_for_updates` and `install_update` when `trusted_pubkey` is `None`, and restrict `PRIVATE_TALK_UPDATER_PUBKEY` / `PRIVATE_TALK_UPDATE_URL` runtime env overrides to `#[cfg(debug_assertions)]` in `src-tauri/src/updater/mod.rs`
- [X] T020 [US2] Configure `HttpUpdateFeedTransport` `reqwest::Client` with `.connect_timeout(Duration::from_secs(15))` (removing the global 30s total transfer timeout), apply `.timeout(Duration::from_secs(30))` solely to `fetch_manifest` requests, and wrap `resp.chunk()` in `download_installer` with `tokio::time::timeout(Duration::from_secs(60), resp.chunk())` while preserving `MAX_INSTALLER_BYTES = 104_857_600` bounds in `src-tauri/src/updater/mod.rs`
- [X] T021 [US2] Update `.github/workflows/release.yml` and `src-tauri/src/bin/sign_release.rs` if needed to confirm release builds always pass compile-time `PRIVATE_TALK_UPDATER_PUBKEY` and fail cleanly when absent

**Checkpoint**: User Story 2 complete — updater trust anchor and slow-network streaming downloads are hardened and verified.

---

## Phase 5: User Story 3 - Guarantee Session Isolation, Fail-Closed Integrity & Race-Free State (Priority: P1)

**Goal**: Prevent concurrent DM key-cache poisoning, eliminate post-logout session resurrection and refresh-token clobbering, purge all React user state on logout, enforce fail-closed message edits and missing-attachment rejection, and eliminate conversation-switch message races.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test conversation_creation_tests --test auth_refresh_tests --test crypto_negative_tests` and `npm test` to confirm concurrent DM race safety, logout isolation, fail-closed edit/media handling, and race-free chat switching.

### Tests for User Story 3 ⚠️

- [X] T022 [P] [US3] Add concurrent DM creation race test proving the losing initiator does not overwrite `cached_epoch_keys` with its discarded key and decrypts the winning peer's messages cleanly across DPAPI reload in `src-tauri/tests/conversation_creation_tests.rs`
- [X] T023 [P] [US3] Add post-logout writeback non-resurrection test and concurrent refresh + epoch-key cache test verifying `session.dpapi` is never recreated after `auth_logout_core` and rotated refresh tokens are preserved in `src-tauri/tests/auth_refresh_tests.rs`
- [X] T024 [P] [US3] Add fail-closed tests verifying `message_edit_core` returns `VERIFICATION_FAILED` on tampered ciphertext (never wiping attachment/reply fields) and `decrypt_message_row` returns `DecryptionStatus::VerificationFailed` when `envelope.attachment` is `Some` while `row.media_object_path` is `None` in `src-tauri/tests/replies_and_pins_tests.rs`

### Implementation for User Story 3

- [X] T025 [US3] Guard local Epoch 1 key caching in `conversation_start_direct_core` with `if saved.id == conv.id` and replace all whole-session overwrites in `ensure_epoch_key`, `conversation_start_direct_core`, `conversation_create_group_core`, and `rotate_epoch_and_remove` with `state.mutate_session_for_user(...)` in `src-tauri/src/commands/conversations.rs`
- [X] T026 [US3] Replace whole-session overwrite in `profile_update_core` with `state.mutate_session_for_user(...)` and clear `profile_cache`, `avatar_cache`, and `media_descriptor_cache` inside `auth_logout_core` in `src-tauri/src/commands/auth.rs`
- [X] T027 [US3] Enforce fail-closed verification in `message_edit_core` (return `Err(AppError::new("VERIFICATION_FAILED", ...))` on decrypt/signature failure instead of `.ok()`) and in `decrypt_message_row_with_pins` (return `failed_message_dto` when `envelope.attachment.is_some()` and `row.media_object_path.is_none()`) in `src-tauri/src/commands/messages.rs`
- [X] T028 [US3] Clear all user-scoped React state (`contacts`, `conversations`, `messages`, `pinnedMessages`, `drafts`, `messageToasts`, `onlineUserIds`, `typingByConv`, `replyingTo`, `searchOpen`, `searchQuery`, `profileOpen`, `groupDrawerMode`, `quickSwitcherOpen`, `shortcutsHelpOpen`) inside `onLogout` and add `let cancelled = false` cleanup guard plus `.catch()` error handling to the `selectedConversationId` loader effect in `src/App.tsx`

**Checkpoint**: User Story 3 complete — session lifecycle, concurrent DM starts, fail-closed edits/attachments, logout purge, and conversation switching are race-free and verified.

---

## Phase 6: User Story 4 - Restore History Pagination, Media Save/Copy & Accurate Unread/Seen Tracking (Priority: P1)

**Goal**: Fix backward history pagination on both client and server, replace CSP-blocked `fetch()` download/copy with native Windows Save As and Win32 WIC clipboard commands, scope read-receipt queries away from the 1,000-row cap, and fix `DecryptedMediaCache` 64-entry byte-accounting drift.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test media_cache_tests --test postgrest_http_tests` and `npm run build` + `npm test`, then verify Save As, Copy Image, pagination, and >1,000-read accuracy.

### Tests for User Story 4 ⚠️

- [X] T029 [P] [US4] Create `src-tauri/tests/media_cache_tests.rs` testing 75 distinct inserts into `DecryptedMediaCache` (`MAX_CACHE_ENTRIES = 64`, `MAX_CACHE_BYTES = 150 * 1024 * 1024`) asserting exact `total_bytes` equality with live retained entries (zero drift) and `MediaDescriptorCache` eviction/clear behavior
- [X] T030 [P] [US4] Create `src-tauri/tests/postgrest_http_tests.rs` using a mock HTTP server verifying `list_messages` encodes `before` with UTC `Z` suffix (zero raw `+`), `list_message_reads_for_messages` sends `message_id=in.(...)`, and `get_unread_counts` / `rename_group_conversation` / `profile_key_backups` emit exact contract requests
- [X] T031 [P] [US4] Add unit tests for `sanitize_download_filename` and Windows clipboard DIB header encoding in `src-tauri/src/platform/clipboard.rs` (inline `#[cfg(test)]`)

### Implementation for User Story 4

- [X] T032 [US4] Fix `DecryptedMediaCache::insert` to use `guard.lru.push(key, entry)` and subtract evicted entry size from `guard.total_bytes`, and add bounded `MediaDescriptorCache` (512-entry LRU mapping `(Uuid, Uuid)` to `MediaDescriptor { epoch, media_object_path, attachment }`) in `src-tauri/src/state/media_cache.rs`
- [X] T033 [US4] Update `list_messages` (`b.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)` via `.query(...)`), replace unbounded `list_message_reads` with chunked `list_message_reads_for_messages(cid, message_ids)` (`message_id=in.(...)`, chunks of 50), and add `rpc_get_unread_counts` in `src-tauri/src/supabase/postgrest.rs`
- [X] T034 [US4] Fix `handleLoadEarlierMessages` to pass `oldest.created_at` (RFC 3339 timestamp) instead of `oldest.id` in `src/App.tsx`, and update `e2e/mocks/tauri-core.ts` `message_list` handler to honor `limit` and `before` (`created_at < before`)
- [X] T035 [P] [US4] Implement `src-tauri/src/platform/clipboard.rs` (`#[cfg(windows)]` WIC `IWICImagingFactory` decode to 32-bit BGRA DIB + `OpenClipboard`/`EmptyClipboard`/`SetClipboardData` writing `CF_DIB` and registered `"PNG"` format when source is PNG, zeroizing decoded buffers on drop; non-Windows error stub) and export it from `src-tauri/src/platform/mod.rs`
- [X] T036 [US4] Implement shared `load_verified_media_bytes(state, conv_id, msg_id)` (checks `DecryptedMediaCache`, falls back to `MediaDescriptorCache` or `get_message` + `verify_and_decrypt_message`, verifies SHA-256 + AEAD decrypt, populates cache), `message_save_attachment` (sanitizes filename, opens native `tauri-plugin-dialog` Save As via async `oneshot`, writes directly from zeroized RAM), and `message_copy_image` (validates image MIME, calls `platform::clipboard::copy_image_bytes`) in `src-tauri/src/commands/messages.rs` and register both commands in `src-tauri/src/lib.rs`
- [X] T037 [US4] Add `messageSaveAttachment` and `messageCopyImage` wrappers in `src/lib/tauri-client.ts`, add mock handlers in `e2e/mocks/tauri-core.ts`, and replace `fetch(attachment.media_url)` + `convertImageBlobToPng` in `src/components/chat/MediaViewer.tsx` with native IPC calls

**Checkpoint**: User Story 4 complete — pagination works end-to-end, Save As & Copy Image work natively under strict CSP, read receipts scale past 1,000 rows, and media cache byte accounting is exact.

---

## Phase 7: User Story 5 - Maintain Resilient Real-Time Delivery & Scalable Multi-Chat Performance (Priority: P2)

**Goal**: Add supervised Realtime reconnection with fresh JWTs, token-refresh push, `presence_state` hydration, and active `realtime:room:<cid>` typing subscriptions; convert `privatetalk-media://` to async lazy on-demand decryption; and eliminate N+1 sequential profile/avatar/read/reload storms.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test realtime_protocol_tests` and verify mock-WS reconnect/presence/typing frames plus batched profile/avatar/unread calls and async `privatetalk-media://` lazy decryption.

### Tests for User Story 5 ⚠️

- [X] T038 [P] [US5] Create `src-tauri/tests/realtime_protocol_tests.rs` using a local mock WebSocket server verifying `presence_state` initial hydration, `phx_join`/`phx_leave` on `realtime:room:<cid>`, typing broadcast roundtrip and 3.5s expiry cleanup, `access_token` push on JWT refresh, and automatic reconnect after forced server disconnect

### Implementation for User Story 5

- [X] T039 [US5] Overhaul `RealtimeManager` in `src-tauri/src/supabase/realtime.rs`: add supervised reconnect loop with bounded exponential backoff (`1s..30s`) calling async token provider, add `push_access_token(&str)` emitting Phoenix `access_token` frames, handle `presence_state` alongside `presence_diff`, track `active_room: Mutex<Option<Uuid>>` with `set_active_conversation(Option<Uuid>)` (`phx_leave` / `phx_join` + auto-rejoin on reconnect), schedule 3.5s expiry sweep for incoming typing entries, and remove dead `record_typing`
- [X] T040 [US5] Wire `state.realtime.push_access_token(&tokens.access_token)` inside `AppState::ensure_active_session`, pass async token provider into `connect_realtime_for_session`, handle `presence_state` event emission in `src-tauri/src/commands/mod.rs`, add `realtime_set_active_conversation` command in `src-tauri/src/commands/messages.rs`, and register it in `src-tauri/src/lib.rs`
- [X] T041 [US5] Add `realtimeSetActiveConversation` in `src/lib/tauri-client.ts` (and mock in `e2e/mocks/tauri-core.ts`) and invoke it on `selectedConversationId` changes and logout in `src/App.tsx`
- [X] T042 [US5] Switch `privatetalk-media` in `src-tauri/src/lib.rs` to `register_asynchronous_uri_scheme_protocol` serving cache hits immediately and spawning async `load_verified_media_bytes` on cache miss (fail-closed `403`/`404`, `Cache-Control: no-store`), keeping sync `handle_media_protocol` wrapper for existing unit tests, and remove eager `download_storage_object`/`decrypt_media_attachment` from `decrypt_message_row_with_pins` (instead caching `MediaDescriptor` into `MediaDescriptorCache`) in `src-tauri/src/commands/messages.rs`
- [X] T043 [US5] Add batched `get_profiles_by_ids(&[Uuid])` (chunks of 50) in `src-tauri/src/supabase/postgrest.rs`, add cached `get_profiles_cached` and `resolve_avatar_cached` helpers + single-RPC `compute_total_unread` (calling `rpc_get_unread_counts`) in `src-tauri/src/commands/mod.rs`, and invalidate caches on `profile_update_core` in `src-tauri/src/commands/auth.rs`
- [X] T044 [US5] Refactor `contact_list_core` (`src-tauri/src/commands/contacts.rs`), `conversation_list_core` / `build_conversation_dto` (`src-tauri/src/commands/conversations.rs`: batch all member profiles, fetch `limit = 1` latest message, use single `rpc_get_unread_counts` map), and `message_list_core` / `message_list_pinned_core` (`src-tauri/src/commands/messages.rs`: batch sender/reader/pinner profiles + single scoped `list_message_reads_for_messages` per page, eliminating duplicate profile/pin fetches)
- [X] T045 [US5] Update `onMessageUpsert` and `onSend` in `src/App.tsx` to update the matching conversation's `latest_preview`, `latest_timestamp`, `unread_count`, and ordering incrementally in React state (only fetching conversation list when an unknown `conversation_id` arrives), eliminating 3x full `contactList + conversationList` reloads per sent message

**Checkpoint**: User Story 5 complete — Realtime survives network drops and JWT expiry with working presence and typing, and multi-chat/media loading scales without N+1 storms.

---

## Phase 8: User Story 6 - Close Automated Test Gaps, Fix Misleading Fingerprints & Reduce Attack Surface (Priority: P3)

**Goal**: Replace fake identifier-based FNV-1a fingerprints with authentic 64-bit `SHA-256` cryptographic key digests computed in Rust, remove dead Rust/TS commands and unused helper utilities, consolidate triplicated `localStorage` helpers, and split `src/lib/ui-polish.ts` cleanly by domain.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml`, `npm test`, and `npm run build` verifying real cryptographic fingerprints change when keys change, zero dead symbols/dependencies remain, and all 400+ frontend unit tests pass after module split.

### Tests for User Story 6 ⚠️

- [X] T046 [P] [US6] Add unit tests verifying `compute_identity_fingerprint` and `compute_channel_fingerprint` produce deterministic `"XXXX • XXXX • XXXX • XXXX"` 64-bit uppercase hex digests that change when public keys, `epoch`, or `epoch_key` change in `src-tauri/tests/crypto_negative_tests.rs`

### Implementation for User Story 6

- [X] T047 [US6] Implement `compute_identity_fingerprint(x25519_pub: &[u8; 32], ed25519_pub: &[u8; 32]) -> String` and `compute_channel_fingerprint(conv_id: Uuid, epoch: i32, epoch_key: &[u8; 32]) -> String` in `src-tauri/src/crypto/keys.rs`, populate `identity_fingerprint` in `profile_to_dto` / `cached_profile_dto` (`src-tauri/src/commands/mod.rs`, `src-tauri/src/commands/auth.rs`), and populate `channel_fingerprint` in `build_conversation_dto` (`src-tauri/src/commands/conversations.rs`)
- [X] T048 [P] [US6] Update `src/components/modals/ProfileModal.tsx` to render `user.identity_fingerprint`, update `src/components/chat/ChatHeader.tsx` to render `conversation.channel_fingerprint`, and update `e2e/mocks/tauri-core.ts` fixtures with `identity_fingerprint`, `needs_rekey`, and `channel_fingerprint`
- [X] T049 [P] [US6] Remove dead `window_focus_conversation` command (`src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`), unused `activate_conversation_window` / `NavigateConversationPayload` (`src-tauri/src/platform/notifications.rs`), and unused `onNavigateConversation` listener (`src/lib/tauri-client.ts`, `src/App.tsx`)
- [X] T050 [P] [US6] Split `src/lib/ui-polish.ts` cleanly by domain into `src/lib/timeline.ts`, `src/lib/conversations.ts`, `src/lib/preferences.ts` (consolidating the 3 duplicated `localStorage` ID-list `pinned`/`muted`/`manuallyUnread` blocks into one `createUserIdListStorage(prefix)` helper), `src/lib/formatting.ts`, and `src/lib/composer.ts`; delete dead `formatCryptoFingerprint`, `getAttachmentPreviewKind`, `ALLOWED_ATTACHMENT_MIME_TYPES`, `MAX_ATTACHMENT_BYTES`, and `validateAttachmentFile` (plus their unused `triggerBlobDownload` / `canCopyImageMimeTypeDirectly` helpers if unused after T037); keep `src/lib/ui-polish.ts` as a thin re-export barrel
- [X] T051 [US6] Update `src/lib/ui-polish.test.ts` and `src/lib/__tests__/ui-polish.test.ts` to remove tests for deleted dead helpers (`formatCryptoFingerprint`, `getAttachmentPreviewKind`, `validateAttachmentFile`) and add tests covering consolidated `createUserIdListStorage` and incremental conversation upsert state

**Checkpoint**: User Story 6 complete — honest cryptographic fingerprints live in UI, dead code/deps removed, frontend helpers modularized, and automated test coverage closes every audit gap.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Synchronize canonical documentation/contracts per `AGENTS.md` checklists and execute full verification gate.

- [X] T052 [P] Update canonical IPC contract `specs/001-private-talk-chat/contracts/tauri-ipc.md` with added/modified/removed commands (`message_save_attachment`, `message_copy_image`, `realtime_set_active_conversation`, removed `window_focus_conversation`, async `privatetalk-media://`, updated DTOs)
- [X] T053 [P] Update canonical Supabase contract `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` with migration `0004` (`profile_key_backups`, `needs_rekey`, `rename_group_conversation`, `rotate_group_epoch_key`, `get_unread_counts`, hardened RLS, Realtime reconnect/presence_state/room subscription)
- [X] T054 Run full offline verification gate (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and execute `quickstart.md` checks (plus `.\scripts\test-rls.ps1` if local Supabase is available) confirming zero warnings/errors and 100% pass rate

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — start immediately (`T001`, `T002`, `T003`).
- **Phase 2 (Foundational)**: Depends on Phase 1 — **BLOCKS** all user stories (`T004`–`T009`).
- **Phase 3 (US1 — P1 MVP)**, **Phase 4 (US2 — P1)**, **Phase 5 (US3 — P1)**, **Phase 6 (US4 — P1)**: Depend on Phase 2 completion.
  - **US2 (Updater)** is 100% independent of US1, US3, US4, US5, US6.
  - **US3** (`conversation_start_direct_core`, `mutate_session_for_user`, `message_edit_core`) and **US4** (`media_cache.rs`, `postgrest.rs`, `messages.rs`) touch shared files with **US1** (`postgrest.rs`, `conversations.rs`, `messages.rs`), so execute sequentially US1 -> US3 -> US4 -> US5 -> US6 when working solo, or parallelize US2 + US4 clipboard/media_cache + US6 frontend split.
- **Phase 7 (US5 — P2)**: Depends on Phase 2 and builds on `MediaDescriptorCache` + `load_verified_media_bytes` from **US4** (`T032`, `T036`) and `ProfileCache`/`AvatarCache` (`T008`).
- **Phase 8 (US6 — P3)**: Depends on Phase 2 (`T009` DTO fields) and **US4** (`T037` removing `MediaViewer.tsx` `fetch` helpers).
- **Phase 9 (Polish)**: Depends on completion of all user stories (`US1`–`US6`).

### Parallel Opportunities

- **Setup**: `T001` (`package.json`) and `T002` (`src-tauri/Cargo.toml`) in parallel.
- **Foundational**: `T006` (`dpapi.rs`), `T007` (`commands/mod.rs`), `T008` (`state/mod.rs`), and `T009` (`types.ts`) in parallel after `T004`/`T005`.
- **US1**: `T010`, `T011`, and `T012` test files in parallel.
- **US2**: Runs completely in parallel with US1 (`updater/mod.rs` and `updater_security_tests.rs` share zero files with US1).
- **US3**: `T022`, `T023`, and `T024` test additions in parallel.
- **US4**: `T029`, `T030`, `T031` tests and `T035` (`platform/clipboard.rs`) in parallel.
- **US6**: `T046` (Rust crypto tests), `T048` (UI components), `T049` (dead command removal), and `T050` (`ui-polish.ts` split) in parallel after `T047`.
- **Polish**: `T052` and `T053` contract docs in parallel before `T054`.

---

## Parallel Example: User Story 1 & User Story 2 Together

```text
# Stream A (US1 — Database & Group/DM Security):
T010 [P] [US1] auth_refresh_tests.rs (profile_key_backups isolation)
T011 [P] [US1] group_epoch_rotation_tests.rs (self-leave needs_rekey + outsider rejection)
T012 [P] [US1] supabase/tests/rls_security_tests.sql + scripts/test-rls.ps1
  -> T013 -> T014, T015, T016, T017

# Stream B (US2 — Auto-Updater Trust & Streaming Timeouts, fully independent):
T018 [P] [US2] updater_security_tests.rs
  -> T019 -> T020 -> T021
```

---

## Implementation Strategy

### MVP First (Phase 1 + Phase 2 + User Story 1 + User Story 2)

1. Complete Phase 1 (Setup) and Phase 2 (Foundational migration `0004`, atomic DPAPI, caches, DTOs).
2. Complete Phase 3 (**US1** — closes Findings #1, #2, #3, #5, #6) and Phase 4 (**US2** — closes Findings #4, #19).
3. **STOP and VALIDATE**: Run `cargo test` + `.\scripts\test-rls.ps1` to confirm all critical multi-user security & updater trust holes are closed.

### Incremental Delivery

4. Complete Phase 5 (**US3** — Findings #11, #12, #13, #16, #17) and validate session/race/fail-closed tests.
5. Complete Phase 6 (**US4** — Findings #7, #8, #9, #15) and validate pagination, Save As/Copy Image, scoped reads, and 75-item cache tests.
6. Complete Phase 7 (**US5** — Findings #10, #14) and validate Realtime protocol tests and async lazy media loading.
7. Complete Phase 8 (**US6** — Findings #18, #20) and Phase 9 (Polish + full `npm run build` + `npm test` + `cargo test` gate).
