---

description: "Task list for 021-remediate-audit-findings implementation"
---

# Tasks: Audit Remediation — Security, Reliability, Privacy & Repo Hygiene

**Input**: Design documents from `/specs/021-remediate-audit-findings/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Tests**: Negative, adversarial, live PostgreSQL RLS, and mounted Vitest behavioral test tasks are explicitly included per Constitution Principle V (`Test-First Verification & Security Gates`) and `FR-018`.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (`US1`–`US5`; omitted in Setup, Foundational, and Polish phases)
- Every task includes exact repository file paths and verbatim constraints from `data-model.md` and `contracts/`.

## Path Conventions

- **Database & RLS**: `supabase/migrations/`, `supabase/tests/`
- **CI / Release**: `.github/workflows/`
- **Rust Backend & Desktop Installer**: `src-tauri/src/`, `src-tauri/tests/`, `src-tauri/windows/`, `src-tauri/Cargo.toml`, `src-tauri/icons/`
- **WebView Frontend & Scripts**: `src/`, `scripts/`, `package.json`, `tsconfig.json`, `tsconfig.tools.json`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Verify baseline test health and configure repository ignore rules before touching source code.

- [X] T001 Verify baseline build and test health (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) against `specs/021-remediate-audit-findings/plan.md`
- [X] T002 [P] Update `.gitignore` to ignore `.agents/`, `.pr-screenshots/`, and `.codegraph/`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared security validators, HTTP pagination primitives, atomic DPAPI/preference write helpers, and expiry helpers required across multiple user stories.

**⚠️ CRITICAL**: No user story implementation can begin until this phase is complete.

- [X] T003 [P] Add `validate_storage_object_path` (rejecting empty strings, ASCII control chars, `\`, `?`, `#`, leading/trailing `/`, empty segments, `.` and `..` segments) and `is_canonical_message_media_path(conversation_id, message_id, path)` (`path == format!("{conversation_id}/{message_id}.enc")`) in `src-tauri/src/supabase/storage.rs`
- [X] T004 [P] Add shared `postgrest_request`, `postgrest_get_json`, and `Range`-based `postgrest_get_paginated<T>` (`page_size = 1000`, deterministic primary-key `order=`) helpers in `src-tauri/src/supabase/postgrest/mod.rs`
- [X] T005 [P] Add shared `write_bytes_atomically` helper in `src-tauri/src/platform/mod.rs` and `protect_and_save_json` helper in `src-tauri/src/platform/dpapi.rs`, updating `src-tauri/src/platform/preferences.rs` and all three DPAPI save paths to reuse them
- [X] T006 [P] Add shared `is_message_expired(expires_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool` (`expires_at.is_some_and(|exp| exp <= now)`) helper in `src-tauri/src/commands/messages/mod.rs`

**Checkpoint**: Foundation ready — user story phases can now execute in parallel or priority order.

---

## Phase 3: User Story 1 — Tamper-Proof Storage, Release Pipeline, Key Agreement & Server Access Controls (Priority: P1) 🎯 MVP

**Goal**: Prevent attachment path traversal, CI shell injection near signing secrets, low-order X25519 key downgrade, obsolete direct membership/epoch-key inserts and former-member re-add conflicts, unauthorized message updates/column tampering, and unauthenticated/third-party membership or block probes.

**Independent Test**: Submit out-of-scope or traversal attachment paths and confirm rejection on write, download, delete, and expiry sweep; validate manual release tag input with shell metacharacters without exposing signing credentials; supply all-zero/low-order X25519 keys during group key wrap/unwrap and confirm `CryptoError::VerificationFailed`; probe direct `conversation_members`/`conversation_member_keys` inserts, former-member re-adds, blocked/needs_rekey/immutable `messages` updates, and `anon`/third-party helper RPC calls in live PostgreSQL RLS tests.

### Tests for User Story 1

> **NOTE: Write these tests FIRST, ensure they FAIL before implementation**

- [X] T007 [P] [US1] Add negative tests verifying all-zero `[0u8; 32]` and RFC 7748 low-order X25519 keys fail closed with `CryptoError::VerificationFailed` on wrap and unwrap in `src-tauri/tests/crypto_negative_tests.rs`
- [X] T008 [P] [US1] Add negative tests verifying traversal (`..`), `\`, `?`, `#`, control chars, empty, and cross-conversation attachment paths fail closed on upload, download, delete, decrypt, and expiry sweep in `src-tauri/tests/audit_remediation_021_tests.rs`
- [X] T009 [P] [US1] Add adversarial PostgreSQL RLS/RPC tests for `chk_messages_media_object_path`, `storage.objects` `chat-media` regex, blocked direct `conversation_members` & `conversation_member_keys` inserts, former-member re-add without `23505`, blocked/needs_rekey/removed/expired/immutable `messages` updates, and `anon` + third-party helper RPC denial in `supabase/tests/rls_security_tests.sql`

### Implementation for User Story 1

- [X] T010 [P] [US1] Create `supabase/migrations/0016_audit_remediation_hardening_v2.sql` adding `chk_messages_media_object_path` (`media_object_path IS NULL OR media_object_path = conversation_id::text || '/' || id::text || '.enc'`), regex-guarded `chat_media_{select,insert,delete}_member` policies (`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$`), dropping `conversation_members_insert_contact_or_self` and `conversation_member_keys_insert_distributor`, updating `add_group_member_with_keys` with `ON CONFLICT (conversation_id, epoch, recipient_id) DO UPDATE`, replacing `messages_update_sender` + `trg_messages_enforce_immutable_fields` (allowing `media_object_path`/`is_removed`/`removed_at` changes only when `current_setting('privatetalk.allow_message_removal', true) = '1' AND current_user NOT IN ('authenticated', 'anon')`, toggled in `remove_sent_message` & `remove_sent_messages_batch`), executing `REVOKE ALL ON FUNCTION public.is_blocked_between(uuid, uuid) FROM PUBLIC, anon, authenticated`, and hardening `is_conversation_member` + `is_direct_conversation_blocked` (`REVOKE FROM PUBLIC, anon`, raising `42501` if `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()`, plus membership `EXISTS` check in `is_direct_conversation_blocked`)
- [X] T011 [P] [US1] Enforce `if !shared_secret.was_contributory() { return Err(CryptoError::VerificationFailed); }` in `wrap_epoch_key_for_recipient` and `unwrap_epoch_key_for_recipient` in `src-tauri/src/crypto/keys.rs`
- [X] T012 [P] [US1] Refactor `.github/workflows/release.yml` to pass `GITHUB_EVENT_NAME`, `INPUT_TAG`, `GITHUB_REF_NAME`, `RELEASE_VERSION`, `RELEASE_TAG`, and `GITHUB_REPOSITORY` strictly via `env:` (zero `${{ ... }}` inside `run:`) and remove `PRIVATE_TALK_UPDATER_SIGNING_KEY` from the tag-validation step
- [X] T013 [US1] Enforce `validate_storage_object_path` on all storage operations in `src-tauri/src/supabase/storage.rs` and enforce `is_canonical_message_media_path` in `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/messages/media.rs`, `src-tauri/src/commands/messages/search.rs`, and `src-tauri/src/commands/realtime.rs` (`reconcile_expired_messages_core`)
- [X] T014 [US1] Update `LocalLoopbackStore::insert_message` (canonical `<cid>/<mid>.enc` check) and `LocalLoopbackStore::update_edited_message` (reject blocked DM, `needs_rekey`, `is_removed`, expired) in `src-tauri/src/supabase/postgrest/messages.rs`
- [X] T015 [P] [US1] Update `LocalLoopbackStore::add_group_member_with_keys` to replace existing `(conversation_id, epoch, recipient_id)` entries on former-member re-add in `src-tauri/src/supabase/postgrest/conversations.rs`

**Checkpoint**: User Story 1 (MVP) is complete and independently verifiable via `cargo test` and `./scripts/test-rls.ps1`.

---

## Phase 4: User Story 2 — Resilient Session Refresh, Safe URL Edits, Unicode Search & Concurrent Group Rekeying (Priority: P1)

**Goal**: Eliminate duplicate refresh self-logouts and mid-refresh key resurrection/cross-user wipes, preserve exact validated URLs across bare-domain/redirect link edits, eliminate Unicode `İ` snippet panics, and prevent same-user concurrent rekey split-brain keys.

**Independent Test**: Restore an expired session and verify a single coordinated refresh updates RAM + DPAPI; trigger Quick Lock, sign-out, or account switch mid-refresh and verify locked/new-user state is never overwritten or leaked; edit a message with a bare domain or redirecting URL and verify clean decryption; search a message prefixed with 40+ `İ` characters without panic; race two same-user group rekey sends and confirm convergence on the single winning epoch key.

### Tests for User Story 2

- [X] T016 [P] [US2] Add session-refresh race tests (single refresh on expired restore, lock mid-refresh never returns zeroed keys or resurrects live keys onto `session.dpapi`, User A `AuthRejected` never clears User B) in `src-tauri/tests/auth_refresh_tests.rs`
- [X] T017 [P] [US2] Add bare-domain/redirect link-preview edit roundtrip tests, 50× `İ` Unicode search snippet non-panic test, and same-user concurrent rekey winner-mismatch test in `src-tauri/tests/audit_remediation_021_tests.rs`

### Implementation for User Story 2

- [X] T018 [US2] Implement `AppState::refresh_session_tokens_coordinated(&self, expected_user_id: Uuid, allow_locked: bool)` and `clear_session_fail_closed_for_user` (enforcing `user_id == expected_user_id`, `!allow_locked && is_locked => Err(SESSION_LOCKED)`, in-place token updates under `session_file_lock` + `session` mutex without stale clones) in `src-tauri/src/commands/mod.rs`
- [X] T019 [US2] Delete `try_refresh_restored_session` and route `spawn_post_unlock_housekeeping`, `auth_restore_session_core_inner`, and `clear_session_fail_closed` through coordinated refresh and user-scoped clear in `src-tauri/src/commands/auth.rs`
- [X] T020 [US2] Route `connect_realtime_for_session` `token_provider` through `refresh_session_tokens_coordinated(current_user, true)` in `src-tauri/src/commands/realtime.rs`
- [X] T021 [P] [US2] Preserve exact validated `raw_url.trim()` in `fetch_link_preview_safe` (`src-tauri/src/commands/messages/link_preview.rs`) and gate `next_link_preview` with `validate_link_preview(lp) && trimmed.contains(&lp.url)` in `message_edit_core` (`src-tauri/src/commands/messages/mod.rs`)
- [X] T022 [P] [US2] Map lowercase character offset back to original `masked.chars()` index with `.min(chars.len())` bounds clamping in `build_snippet` in `src-tauri/src/state/search_index.rs`
- [X] T023 [US2] Verify exact 4-field wrapped-bundle equality (`ephemeral_pub_key`, `nonce`, `wrapped_key`, `signature`) against self-addressed `wrapped_items` in `ensure_group_rekeyed_for_send` and unwrap server-stored winning epoch key on loss in `src-tauri/src/commands/messages/mod.rs`

**Checkpoint**: User Story 2 is independently verifiable via `cargo test` (`auth_refresh_tests`, `audit_remediation_021_tests`).

---

## Phase 5: User Story 3 — Disappearing-Message Integrity, Live Realtime Reliability & Crash-Free Privacy Shield (Priority: P1)

**Goal**: Enforce fail-closed disappearing expiration and conversation ownership everywhere, fix realtime presence `phx_ref` tracking, locked WS token refresh/error reconnect, and `message_id`-only `DELETE` eviction, fix empty `{}` outbox crashes and unauthenticated lock-screen traps, cover 100% of viewport/chrome/portals with focus-loss privacy blur, and harden `PinnedMessagesView`.

**Independent Test**: Verify expired/tampered/cross-conversation disappearing messages fail closed across polls, reactions, pins, summaries, search, and single-message fetches; verify peer Online persistence across status edits and partial disconnects; verify locked realtime refresh past token expiry and `message_id`-only `DELETE` eviction; verify group leave/kick outbox update without UI crash, unauthenticated `session:locked` routing to `<AuthScreen />`, full-viewport `z-[200]` focus-loss blur + popover closure + hidden titlebar unread count, and `PinnedMessagesView` fail-closed/file card rendering.

### Tests for User Story 3

- [X] T024 [P] [US3] Add Rust tests for expired/mismatched disappearing messages (polls, reactions, pins, summaries, search, cross-conversation single-message fetch rejection), `phx_ref` presence retention across status/partial-disconnect updates, locked WS token refresh/error reconnect, and `message_id`-only `DELETE` eviction in `src-tauri/tests/realtime_protocol_tests.rs` and `src-tauri/tests/audit_remediation_021_tests.rs`
- [X] T025 [P] [US3] Add mounted Vitest behavioral tests for malformed `{}` `outbox:updated` handling, `session:locked` `"unauthenticated"` routing to `<AuthScreen />`, full-viewport `fixed inset-0 z-[200]` focus-loss privacy blur + popover closure + hidden titlebar unread count, and `PinnedMessagesView` fail-closed/file card rendering in `src/hooks/useConversationMessages.test.ts`, `src/hooks/useRealtimeEvents.test.ts`, and `src/components/chat/PinnedMessagesView.test.tsx`

### Implementation for User Story 3

- [X] T026 [US3] Enforce `row.conversation_id == conversation_id` in `fetch_and_decrypt_single_message_with_digest` and fail-closed `is_message_expired` + `env.expires_at == row.expires_at` across `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/messages/polls.rs`, `src-tauri/src/commands/messages/reactions.rs`, and `src-tauri/src/commands/messages/pins.rs`
- [X] T027 [P] [US3] Enforce `is_message_expired` in `build_conversation_dto_with_unread`, `conversation_list_core`, `scan_unread_attention_message_ids` (`src-tauri/src/commands/conversations.rs`), `apply_live_message_to_summary_cache_with_digest` (`src-tauri/src/commands/realtime.rs`), `SearchIndex::upsert_dto` (`src-tauri/src/state/search_index.rs`), and `LocalLoopbackStore` pin/reaction/poll + remote `count_unread_messages_after` (`src-tauri/src/supabase/postgrest/messages.rs`)
- [X] T028 [P] [US3] Upgrade `RealtimeManager` in `src-tauri/src/supabase/realtime.rs` to track `presence_refs_by_user: HashMap<Uuid, HashMap<String, PresenceState>>` by `phx_ref`, invoke `token_provider` on initial dial and heartbeat ticks when `jwt_is_expiring` to push `"access_token"` frames, and break to reconnect on `phx_error`, `phx_close`, error `phx_reply`, and error `system` frames
- [X] T029 [P] [US3] Add `remove_by_message_id(Uuid)` methods to `DecryptedMediaCache` & `MediaDescriptorCache` (`src-tauri/src/state/media_cache.rs`), `SearchIndex` (`src-tauri/src/state/search_index.rs`), and `ConversationSummaryCache` (`src-tauri/src/state/mod.rs`)
- [X] T030 [US3] Evict local caches via `remove_by_message_id` and emit `realtime:message_deleted` (`{ message_id, conversation_id }`) on `messages` `DELETE` lacking `conversation_id`, and replace `{}` `outbox:updated` payloads with `pub(crate) outbox::emit_outbox_updated` (`{ items: OutboxItemDto[] }`) in `src-tauri/src/commands/outbox.rs`, `src-tauri/src/commands/conversations.rs`, and `src-tauri/src/commands/realtime.rs`
- [X] T031 [P] [US3] Add `onMessageDeleted` listener in `src/lib/tauri-client.ts`, guard `Array.isArray(payload?.items)` with `tauriClient.outboxList()` fallback in `src/hooks/useConversationMessages.ts`, and evict matching local messages/bookmarks on `realtime:message_deleted`
- [X] T032 [P] [US3] Update `onSessionLocked` and `handleLockSession` in `src/App.tsx` so `dto.status === "locked"` opens `<LockScreen />` and `dto.status === "unauthenticated"` sets `lockedSession = null` to route cleanly to `<AuthScreen />`
- [X] T033 [US3] Portal focus-loss privacy blur overlay to `document.body` at `fixed inset-0 z-[200]` with `document.documentElement[data-window-blurred="true"]` in `src/App.tsx`, hide unread badge when `!isWindowFocused` in `src/components/layout/Titlebar.tsx`, and auto-close floating popovers on `!isWindowFocused` in `src/components/common/ContextMenu.tsx`, `src/components/common/UserProfileCard.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/layout/UserStatusDock.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/ProfileModal.tsx`
- [X] T034 [P] [US3] Add `getPinnedMessageBlockReason(entry, nowMs)` (`"removed" | "expired" | "verification_failed" | null`) in `src/lib/timeline.ts` and enforce it in `filterPinnedMessages` and `src/components/chat/PinnedMessageBanner.tsx`
- [X] T035 [US3] Enforce `getPinnedMessageBlockReason` fail-closed rendering and render `attachment.kind === "file"` as a safe file card (never `<MediaViewer>`) in `src/components/chat/PinnedMessagesView.tsx`

**Checkpoint**: User Story 3 is independently verifiable via `cargo test` and `npm test`.

---

## Phase 6: User Story 4 — Large-Group Completeness, Safe Outbox Delivery & Seamless Windows Upgrade (Priority: P2)

**Goal**: Eliminate 1,000-row silent truncation in 50–100 member groups and large contact lists, prevent cancelled outbox sends and duplicate deliveries across mid-flush interruptions, and ensure clean single-copy Windows upgrades from `Bloop` to `Zahoo`.

**Independent Test**: Load batches exceeding 1,000 rows (`reads`, `reactions`, `poll_votes`, `members`, `epoch_keys`, `contacts`) and verify full retrieval; cancel queued item #2 mid-flight and interrupt after item #1 delivery confirming zero cancelled/duplicate sends; inspect NSIS hooks and verify legacy `Bloop` cleanup + `Bloop_<profile>` `Run` migration preserving `%LOCALAPPDATA%\PrivateTalk`.

### Tests for User Story 4

- [X] T036 [P] [US4] Add `Range` pagination tests (>1,000 rows across reads, reactions, poll votes, memberships, epoch keys, and batched contact profile lookups) in `src-tauri/tests/postgrest_http_tests.rs`
- [X] T037 [P] [US4] Add outbox mid-flush cancellation and post-delivery interruption no-duplicate tests in `src-tauri/tests/audit_remediation_021_tests.rs` and custom-profile `Bloop_<profile>` startup migration preservation test in `src-tauri/src/platform/startup.rs`

### Implementation for User Story 4

- [X] T038 [P] [US4] Paginate `list_message_reads_for_messages`, `list_reactions_for_messages`, `list_poll_votes_for_messages`, `list_conversation_members_for_conversations`, and `list_member_keys_for_conversations` via `postgrest_get_paginated` (`page_size = 1000`, PK `order=`) in `src-tauri/src/supabase/postgrest/messages.rs`
- [X] T039 [P] [US4] Paginate `list_member_keys_for_recipient` and `list_conversation_members` via `postgrest_get_paginated` in `src-tauri/src/supabase/postgrest/conversations.rs`
- [X] T040 [P] [US4] Paginate `list_contacts` and replace raw `profiles?id=in.(...)` lookup with batched `self.get_profiles_by_ids` in `src-tauri/src/supabase/postgrest/profiles.rs`
- [X] T041 [US4] Reconcile `working_outbox` against live `state.active_session()?.outbox` before sending each item and immediately persist removal of each delivered `local_id` to RAM + `session.dpapi` via `mutate_session_for_user` in `outbox_flush_inner` in `src-tauri/src/commands/outbox.rs`
- [X] T042 [P] [US4] Update `src-tauri/windows/nsis-hooks.nsh` to remove nonexistent `taskkill /IM "Bloop.exe" /T /F`, remove legacy `$LOCALAPPDATA\Bloop` + `Bloop` shortcuts + `HKCU\...\Uninstall\Bloop`, migrate `HKCU\...\Run` `"Bloop"` and `"Bloop_*"` values to `"Zahoo"` / `"Zahoo_*"` pointing at `"$INSTDIR\${MAINBINARYNAME}.exe" --minimized` while preserving `%LOCALAPPDATA%\PrivateTalk`, and delete `"Zahoo"`, `"Bloop"`, `"Zahoo_*"`, `"Bloop_*"` in `NSIS_HOOK_PREUNINSTALL`

**Checkpoint**: User Story 4 is independently verifiable via `cargo test` and NSIS installer inspection/build.

---

## Phase 7: User Story 5 — Release Verification Gates & Lean Repository Hygiene (Priority: P3)

**Goal**: Enforce automated frontend test and full workspace type-checking gates, expand live PostgreSQL RLS coverage across all migrations, replace brittle source-string/tautological frontend tests, untrack ~47 MB of non-product git bloat, prune dead code/deps/targets/icons, consolidate duplicated Rust helpers, and split oversized modules cleanly.

**Independent Test**: Verify `npm test` runs in `.github/workflows/release.yml`, `tsc --noEmit && tsc -p tsconfig.tools.json --noEmit` passes across `src/`, `e2e/`, and `scripts/`, `supabase/tests/rls_security_tests.sql` covers `0001`–`0016`, zero `readFileSync` source-string or tautological assertions remain in `src/**/*.test.*`, git tracked bloat shrinks by `>= 45 MB`, and all build/test suites pass after pruning, consolidation, and module splits.

- [X] T043 [P] [US5] Add `npm test` gate to `.github/workflows/release.yml`, create `tsconfig.tools.json` covering `e2e/`, `scripts/harness-main.tsx`, `vite.config.ts`, `playwright.config.ts`, and update `package.json` `build` script to run `tsc --noEmit && tsc -p tsconfig.tools.json --noEmit && vite build`
- [X] T044 [P] [US5] Expand `supabase/tests/rls_security_tests.sql` to cover migrations `0002` (`pinned_messages`), `0008` (`cancel_contact_request`, `get_recovery_key_status`, `complete_account_recovery`), `0010` (`poll_votes`, `poll_closures`, `remove_sent_message`), `0011` (`update_group_avatar`, `update_group_topic`, `set_last_active_sharing`, `touch_last_active`), `0012` (Note to Self), `0013` (disappearing timer + `purge_expired_messages`), `0014` (`list_conversations_for_user`, `remove_sent_messages_batch`, `mark_conversation_read_up_to`, `mark_all_conversations_read`), and `0015` (`set_conversation_background`)
- [X] T045 [P] [US5] Replace raw `readFileSync` source-string assertions and tautological checks in `src/lib/ui-polish.test.ts`, `src/lib/performance-ui.test.tsx`, `src/components/chat/MessageTimeline.test.tsx`, and `src/components/chat/VaultInspector.test.tsx` with mounted behavioral tests
- [X] T046 [P] [US5] Untrack non-product bloat via `git rm -r --cached .agents .pr-screenshots .codegraph` (preserving local files on disk while removing ~46.94 MB from version control)
- [X] T047 [P] [US5] Remove redundant `"playwright"` from `package.json` `devDependencies` and update `scripts/screenshot-component.mjs` to `import { chromium } from "@playwright/test"`
- [X] T048 [P] [US5] Narrow `tokio` in `src-tauri/Cargo.toml` to `features = ["rt-multi-thread", "macros", "sync", "time", "net"]` (+ `[dev-dependencies]` `tokio = { version = "1", features = ["io-util"] }`), narrow `[lib] crate-type = ["rlib"]`, and delete the 15 unreferenced icon files in `src-tauri/icons/` (retaining only `icon.ico` and `icon.png`)
- [X] T049 [P] [US5] Remove dead `tauriClient.onMessageSeen` (stale `"realtime:message_seen"`), `tauriClient.pickAttachmentFile`, and verified zero-ref exports/types across `src/lib/tauri-client.ts`, `src/lib/types.ts`, `src/lib/composer.ts`, `src/lib/emoji-catalog.ts`, `src/lib/reactions.ts`, `src/lib/search-filters.ts`, `src/lib/preferences.ts`, `src/lib/formatting.ts`, `src/lib/window-focus.ts`, `src/lib/conversations.ts`, and `src/lib/timeline.ts`
- [X] T050 [US5] Consolidate 69 PostgREST HTTP boilerplate blocks onto shared `postgrest_request` helpers in `src-tauri/src/supabase/postgrest/` and split `src-tauri/src/supabase/postgrest/messages.rs` into `src-tauri/src/supabase/postgrest/messages/` (`mod.rs`, `polls.rs`, `reactions_pins.rs`)
- [X] T051 [US5] Remove dead `conversation_rename_group_core`, consolidate shared epoch-key wrap/unwrap/ensure + `to_fixed_32` helpers, reuse `encrypt_system_notice`/`finalize_system_notice_dto` in timer and background commands, and split `src-tauri/src/commands/conversations.rs` into `src-tauri/src/commands/conversations/` (`mod.rs`, `lifecycle.rs`, `settings.rs`, `epoch_keys.rs`)
- [X] T052 [US5] Split `src-tauri/src/commands/messages/mod.rs` into cohesive submodules (`hydration.rs`, `rekey.rs`, `delivery.rs`) and split `src-tauri/src/commands/auth.rs` into `src-tauri/src/commands/auth/` (`mod.rs`, `recovery.rs`)
- [X] T053 [P] [US5] Split oversized frontend modules `src/App.tsx` (`src/hooks/useSessionLifecycle.ts`, `src/hooks/useWindowFocusShield.ts`, `src/components/modals/WorkspaceModals.tsx`) and `src/hooks/useConversationMessages.ts` (`src/hooks/conversationViewCache.ts`)
- [X] T054 [P] [US5] Split oversized components `src/components/chat/MessageBubble.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/ProfileModal.tsx` by responsibility

**Checkpoint**: User Story 5 completes all quality gates, dependency trimming, and modular splits with full green builds and tests.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Synchronize base specs/contracts and run end-to-end validation across all deliverables.

- [X] T055 [P] Update base contracts in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` with Migration `0016`, `realtime:message_deleted`, `outbox:updated`, and removed `onMessageSeen`/`pickAttachmentFile`
- [X] T056 Run full verification gates (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`, and `./scripts/test-rls.ps1`) and confirm zero regressions
- [X] T057 Validate `specs/021-remediate-audit-findings/quickstart.md` matrix (`SC-001`..`SC-010`) and confirm `>= 45 MB` tracked bloat reduction via `git ls-files`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: Starts immediately (`T001`–`T002`).
- **Foundational (Phase 2)**: `T003`–`T006` run in parallel once `T001` completes; **BLOCKS** User Stories `US1`–`US5`.
- **User Story 1 (Phase 3 — P1 MVP)**: Depends on `T003` (`storage.rs` helpers). Can run in parallel with `US2`–`US4`.
- **User Story 2 (Phase 4 — P1)**: Depends on Phase 2. `T019`–`T020` depend on `T018`; `T023` depends on `T011` (`was_contributory()`).
- **User Story 3 (Phase 5 — P1)**: Depends on `T003`, `T006`, and `T018` (`token_provider` coordinated refresh). `T030` depends on `T029`; `T031` depends on `T030`; `T035` depends on `T034`.
- **User Story 4 (Phase 6 — P2)**: Depends on `T004` (`postgrest_get_paginated`) and `T018` (`mutate_session_for_user`).
- **User Story 5 (Phase 7 — P3)**: Execute `T050`–`T054` (module splits & helper consolidations) **after** functional fixes in `US1`–`US4` land in those files so diffs stay clean and conflict-free. `T043`–`T049` can run early in parallel.
- **Polish (Phase 8)**: Depends on all desired stories completing.

### User Story Dependencies

- **US1 (P1)**: Independent after `T003`.
- **US2 (P1)**: Independent after Phase 2 (`T023` integrates cleanly with `T011` in `keys.rs`).
- **US3 (P1)**: Independent after `T003`, `T006`, and `T018` (`T020` wires `token_provider` for `T028`).
- **US4 (P2)**: Independent after `T004` (`T038`–`T040`) and `T018` (`T041`).
- **US5 (P3)**: Gate/cleanup tasks (`T043`–`T049`) are independent; refactor/split tasks (`T050`–`T054`) run last before Phase 8 to avoid merge conflicts with `US1`–`US4`.

### Parallel Opportunities

- **Phase 2**: `T003`, `T004`, `T005`, `T006` touch disjoint modules — all 4 parallel.
- **US1**: `T007`, `T008`, `T009`, `T010`, `T011`, `T012`, `T015` touch disjoint files — all 7 parallel.
- **US2**: `T016`, `T017`, `T021`, `T022` parallel while `T018` -> `T019` + `T020` sequence runs.
- **US3**: `T024`, `T025`, `T027`, `T028`, `T029`, `T031`, `T032`, `T034` parallel across Rust state/realtime and React components.
- **US4**: `T036`, `T037`, `T038`, `T039`, `T040`, `T042` all parallel.
- **US5**: `T043`–`T049` all parallel; `T053` and `T054` parallel with `T050`–`T052`.

---

## Parallel Example: User Story 1 (MVP)

```text
# Launch US1 adversarial test suites together:
T007: src-tauri/tests/crypto_negative_tests.rs
T008: src-tauri/tests/audit_remediation_021_tests.rs
T009: supabase/tests/rls_security_tests.sql

# Launch disjoint US1 security fixes together:
T010: supabase/migrations/0016_audit_remediation_hardening_v2.sql
T011: src-tauri/src/crypto/keys.rs
T012: .github/workflows/release.yml
T015: src-tauri/src/supabase/postgrest/conversations.rs
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (`T001`–`T002`) and Phase 2 (`T003`–`T006`).
2. Complete Phase 3 (`T007`–`T015` — User Story 1).
3. **STOP and VALIDATE**: Run `cargo test --manifest-path src-tauri/Cargo.toml` and `./scripts/test-rls.ps1` to confirm all P1 storage, release pipeline, X25519, RLS, and RPC security vectors fail closed.

### Incremental Delivery

1. Setup + Foundational (`T001`–`T006`) -> Shared validators, pagination, atomic IO, and expiry helpers ready.
2. Add **US1** (`T007`–`T015`) -> Highest-severity SQL, crypto, storage, and CI exploits closed (MVP).
3. Add **US2** (`T016`–`T023`) -> Session refresh races, link-preview edits, Unicode search panic, and same-user rekey split-brain fixed.
4. Add **US3** (`T024`–`T035`) -> Disappearing integrity, realtime presence/locked WS/`DELETE` eviction, crash/lock routing, full-viewport privacy blur, and pinned view hardened.
5. Add **US4** (`T036`–`T042`) -> 100-member group pagination, atomic outbox delivery, and clean `Bloop` -> `Zahoo` upgrade completed.
6. Add **US5** (`T043`–`T054`) + **Phase 8** (`T055`–`T057`) -> CI/type/test gates, ~47 MB git bloat removal, dead code/dep/icon cleanup, Rust helper deduplication, and modular splits validated end-to-end.

---

## Phase 9: Convergence

- [X] T058 CRITICAL: Fix and complete live PostgreSQL RLS/RPC adversarial tests in `supabase/tests/rls_security_tests.sql` (use seeded UUIDs, `request.jwt.claims` JSON, 4-arg `remove_or_leave_group_member`, and add `storage.objects` `chat-media` regex, `messages_update_sender` blocked/needs_rekey/removed/expired, `anon` helper denial, `complete_account_recovery`, and `poll_votes` outsider denial) per Constitution V (contradicts)
- [X] T059 Enforce fail-closed `is_message_expired` checks in `conversation_list_core` (`src-tauri/src/commands/conversations/mod.rs`), `decrypt_message_row_with_context` and `hydrate_messages_with_wave2` (`src-tauri/src/commands/messages/hydration.rs`), and `message_list_pinned_core` (`src-tauri/src/commands/messages/pins.rs`) per FR-011 (partial)
- [X] T060 Fix window-blur popover close handlers in `src/components/chat/MessageComposer.tsx` (lines 309 and 334) to call `setMentionState(null)` and `setEmojiShortcodeState(null)` instead of `setShowEmojiPicker(false)` per FR-014 (contradicts)
- [X] T061 Fix `EPOCH_SIG_PREFIX` (`b"privatetalk-epoch-key-v1"`) in `src-tauri/tests/crypto_negative_tests.rs:429` so low-order X25519 unwrap tests pass Ed25519 verification and genuinely exercise `was_contributory()` per FR-003 (partial)
- [X] T062 Replace tautological assertions in `src/hooks/useConversationMessages.test.ts`, `src/components/chat/MessageTimeline.test.tsx`, `src/components/chat/VaultInspector.test.tsx`, and `src/lib/performance-ui.test.tsx` with mounted behavioral tests and add mounted tests for `useSessionLifecycle` `"unauthenticated"` routing, `z-[200]` focus-loss privacy blur portal, and popover blur closure per FR-018 (partial)
- [X] T063 Evict deleted messages from `savedBookmarks` and add a `removeByMessageId` sweep on `ConversationViewCache` when `conversation_id` is `null` in `src/App.tsx` and `src/hooks/conversationViewCache.ts` per FR-012 (partial)
- [X] T064 Gate `session:locked` emission on `AUTH_REJECTED` in `spawn_post_unlock_housekeeping` (`src-tauri/src/commands/auth/mod.rs`) so a switched user session is never emitted an unauthenticated event per FR-007 (partial)
- [X] T065 Add bare-domain and redirecting URL link-preview edit roundtrip tests in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-008 (missing)
- [X] T066 Fix false-positive and incomplete Rust tests in `src-tauri/tests/audit_remediation_021_tests.rs` (non-expired canonical path decrypt/download, stale `needs_rekey = true` concurrent rekey loser unwrap, barrier-synced mid-flush outbox cancel and post-delivery interruption, tampered `env.expires_at` and `SearchIndex`/`ConversationSummaryCache` checks) and `src-tauri/tests/realtime_protocol_tests.rs` (status-edit `presence_diff`, locked expiring-JWT `access_token` push, `phx_close`/error `phx_reply`/error `system` reconnect) per FR-018 (partial)
- [X] T067 Consolidate remaining 52 raw PostgREST HTTP blocks onto `postgrest_request`/`postgrest_json` in `src-tauri/src/supabase/postgrest/`, reuse `encrypt_system_notice` and `finalize_system_notice_dto` in `src-tauri/src/commands/conversations/settings.rs`, and extract shared epoch wrap/unwrap helpers into `src-tauri/src/commands/conversations/epoch_keys.rs` per FR-019 (partial)
- [X] T068 Remove dead `useWindowBlurClose` in `src/lib/window-focus.ts` and unexport or prune verified zero-external-ref exports across `src/lib/*.ts` per FR-019 (partial)

## Phase 10: Convergence

- [X] T069 Close `showQuickSendCustomizer` popover on window `blur` in `src/components/chat/MessageComposer.tsx` per FR-014 (partial)
- [X] T070 Add mounted `useRealtimeEvents(...)` hook dispatch tests in `src/hooks/useRealtimeEvents.test.ts` per FR-018 (partial)
- [X] T071 Enforce active conversation membership checks in `LocalLoopbackStore` `update_edited_message` (`src-tauri/src/supabase/postgrest/messages/mod.rs`) and `is_direct_conversation_blocked` (`src-tauri/src/supabase/postgrest/mod.rs`) to match SQL migration `0016` per FR-005 (partial)


## Phase 11: Convergence

- [X] T072 CRITICAL: Fix live PostgreSQL RLS/RPC test execution bugs (`message_reads` insert role/claims at L177, `RESET ROLE` before `UPDATE auth.users` at L259, `'base64'` encoding for epoch 2 `nonce_b64` at L290) and tighten adversarial/state assertions (canonical blocked DM `chat-media` path, outsider `is_direct_conversation_blocked`, `authenticated` `privatetalk.allow_message_removal` GUC spoof, Block 3 RPC state assertions) in `supabase/tests/rls_security_tests.sql` per Constitution V (contradicts)
- [X] T073 Return locked or unauthenticated `SessionRestoreDto` when `refresh_session_tokens_coordinated` returns `SESSION_LOCKED` or the session locks/switches mid-restore in `auth_restore_session_core_inner`, guard `spawn_post_unlock_housekeeping` final calls on `s.user_id == uid && !s.is_locked` (`src-tauri/src/commands/auth/mod.rs`), and add a mid-restore lock regression test in `src-tauri/tests/auth_refresh_tests.rs` per FR-007 (contradicts)
- [X] T074 Handle HTTP `416 Range Not Satisfiable` (`PGRST103`) as end-of-pagination when `offset > 0` in `postgrest_get_paginated` (`src-tauri/src/supabase/postgrest/mod.rs`) and add an exact-1,000-row HTTP `416` test in `src-tauri/tests/postgrest_http_tests.rs` per FR-015 (partial)
- [X] T075 Reconcile `working_outbox` against live session outbox before emitting `outbox:updated` after item delivery or failure in `outbox_flush_inner` (`src-tauri/src/commands/outbox.rs`) and assert emitted `outbox:updated` payloads omit mid-flight cancelled items in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-016 (partial)
- [X] T076 Enforce parent message conversation ownership, `!is_removed`, `!is_message_expired`, and `env.expires_at == row.expires_at` inside `hydrate_reactions_for_message` (`src-tauri/src/commands/messages/reactions.rs`) before returning/emitting `realtime:reactions_changed`, and add an expired-message reaction hydration test in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-011 (partial)
- [X] T077 Validate `old_bg_object_path` via `validate_bg_object_path` before deleting from `chat-media` in `conversation_set_background_core` (`src-tauri/src/commands/conversations/settings.rs`) and skip indexing messages with non-canonical `media_object_path` fail-closed in `hydrate_conversation_for_search` (`src-tauri/src/commands/messages/search.rs`), with negative tests in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-001 (partial)
- [X] T078 Encrypt a real epoch key under the all-zero X25519 shared secret (`HKDF(salt=bad_pub, ikm=[0u8; 32])`) in `src-tauri/tests/crypto_negative_tests.rs` so unwrap failure proves `was_contributory()`, and test `message_edit_core` URL-change preview validation and `fetch_link_preview_safe` raw-URL preservation in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-003 (partial)
- [X] T079 Sync stale base-table rows in `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` (helper lockdown, dropped `conversation_members`/`conversation_member_keys` `INSERT`, hardened `messages` `UPDATE`) and `specs/001-private-talk-chat/contracts/tauri-ipc.md` (removed `realtime:message_seen`, updated `Zahoo` `--startup-minimized` Run key) per T055 (partial)


## Phase 12: Convergence

- [X] T080 Validate `old_bg_object_path` via `validate_bg_object_path` before deleting from `chat-media` in the set-new-background branch of `conversation_set_background_core` (`src-tauri/src/commands/conversations/settings.rs:572-577`) and add a negative test in `src-tauri/tests/audit_remediation_021_tests.rs` per FR-001 (partial)

## Phase 13: Convergence

- [ ] T081 Close floating popovers on `isWindowFocused === false` / `visibilitychange` / `window:focus_changed` (not only DOM `window` `blur`) in `src/components/common/ContextMenu.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/layout/UserStatusDock.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/ProfileModal.tsx` per FR-014 (partial)
