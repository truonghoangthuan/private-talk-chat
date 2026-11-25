# Tasks: Performance, Smoothness & Reliability Fixes

**Input**: Design documents from `/specs/007-performance-smoothness-fixes/`

**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/tauri-ipc.md](contracts/tauri-ipc.md), [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md), [quickstart.md](quickstart.md)

**Tests**: Required by Constitution Principle V and FR-021 (automated security, negative/fail-closed, cache eviction, timeout, batching, and unread regression tests). Write story test tasks first and verify they fail before implementation.

**Organization**: Tasks are grouped by user story in priority order (`US1`–`US5`) so each increment is independently testable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`US1`..`US5`) — present only in user story phases
- All descriptions include exact repository file paths and verbatim constraints from `data-model.md` and `contracts/`

## Path Conventions

- **Frontend (WebView2 React/TS)**: `src/`, `e2e/`
- **Backend (Tauri v2 Rust Core)**: `src-tauri/src/`, `src-tauri/tests/`
- **Database (Supabase PostgreSQL)**: `supabase/migrations/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Dependency feature flag and additive SQL index migration required before story work.

- [X] T001 Enable the `"stream"` feature on existing `reqwest = "0.12"` in `src-tauri/Cargo.toml` (zero new external crates; sub-crates already in `src-tauri/Cargo.lock`)
- [X] T002 [P] Create additive idempotent migration `supabase/migrations/0005_performance_indexes.sql` adding `idx_conversation_members_user_conv (user_id, conversation_id)`, `idx_messages_conv_active_unread (conversation_id, sender_id, id) WHERE NOT is_removed`, and `idx_message_reads_user_conv_msg (user_id, conversation_id, message_id)`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared PostgREST batch queries, DTOs, `AppState` coordination primitives, IPC/E2E bindings, and base contract updates blocking multiple stories.

**⚠️ CRITICAL**: No user story work should begin until this phase is complete.

- [X] T003 [P] Add batched PostgREST queries with exact `LocalLoopbackStore` parity in `src-tauri/src/supabase/postgrest.rs`: `get_conversation_by_id`, `list_conversation_members_for_conversations` (chunked by 50), `list_member_keys_for_conversations` (chunked by 50), `get_messages_by_ids` (chunked by 50), and `list_user_read_message_ids` (chunked by 50)
- [X] T004 [P] Add `InitialConversationLoadDto { messages: Vec<MessageDto>, pinned_messages: Vec<PinnedMessageDto> }` in `src-tauri/src/commands/mod.rs` and mirror `InitialConversationLoadDto` plus client-only optional `pending?: boolean` on `MessageDto` in `src/lib/types.ts`
- [X] T005 [P] Add `messageLoadInitial(conversationId, limit = 50)` IPC wrapper in `src/lib/tauri-client.ts` and matching `message_load_initial` mock handler in `e2e/mocks/tauri-core.ts`
- [X] T006 [P] Update `AppState` in `src-tauri/src/commands/mod.rs` to hold `session_file_lock: Arc<Mutex<()>>`, `recent_sent_ids: Mutex<LruCache<Uuid, Instant>>` (cap `64`, TTL `15s`), `badge_refresh_pending: Arc<AtomicBool>`, `pending_seen_batch: Arc<Mutex<HashSet<(Uuid, Uuid)>>>`, and `seen_batch_scheduled: Arc<AtomicBool>`
- [X] T007 [P] Update base contracts in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` to document `message_load_initial`, `privatetalk-media://localhost/avatar/<user_id>/<filename>`, `Prefer: resolution=ignore-duplicates`, and `0005_performance_indexes.sql`

**Checkpoint**: Foundation ready — user story implementation can now begin in priority order or parallel streams.

---

## Phase 3: User Story 1 - Smooth, Zero-Lag Typing, Messaging & Conversation Search (Priority: P1) 🎯 MVP

**Goal**: Eliminate per-keystroke full-tree re-renders and formatter churn, deliver `< 50 ms` optimistic text send with failure rollback and `<= 2` backend round trips without self-echo re-fetch, and debounce in-conversation search with timer cancellation.

**Independent Test**: Open a conversation with 100+ loaded messages, type rapidly without dropped frames while drafts still persist across immediate conversation switches and show in sidebar previews, send text/reply messages with immediate pending feedback and clean rollback on error, and type multi-character search terms without overlapping scroll jumps.

### Tests for User Story 1 ⚠️

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation**

- [X] T008 [P] [US1] Add Rust HTTP/integration tests in `src-tauri/tests/postgrest_http_tests.rs` verifying `message_send_core` sends text in `<= 2` sequential HTTP calls (`get_conversation_by_id` + `insert_message`, zero `list_conversations_for_user`, zero post-insert `pinned_messages` or `message_reads` queries) and validates reply parent without pin/read queries
- [X] T009 [P] [US1] Add Vitest unit tests in `src/lib/ui-polish.test.ts` covering optimistic text send append/replace/dedupe/rollback helpers and cached `formatMessageTimestamp`, `formatFullMessageTimestamp`, and `messageMentionsUser` behavior

### Implementation for User Story 1

- [X] T010 [P] [US1] Cache module-level `Intl.DateTimeFormat` instances (12h/24h time, same-year/cross-year date, full date/time) and compiled mention `RegExp` in `src/lib/formatting.ts`
- [X] T011 [P] [US1] Add pure optimistic text message helpers (`createOptimisticMessage`, `reconcileOptimisticMessage`, `removeOptimisticMessage`) in `src/lib/timeline.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T012 [P] [US1] Create `src/hooks/useDrafts.ts` maintaining `drafts: Record<string, string>` mirrored in `draftsRef` with synchronous `getDraft`, `flushDraft`, and `clearDrafts` so rapid conversation switches never lose typed characters
- [X] T013 [US1] Refactor `src/components/chat/MessageComposer.tsx` to isolate live keystrokes in local state, debounce `onDraftChange` by `250 ms`, flush synchronously on `onBlur`, send, and unmount/conversation switch, unlock immediately on text-only submit, and restore failed text + `replyingTo` target + error banner while preserving existing upload progress for attachments
- [X] T014 [P] [US1] Wrap `src/components/chat/MessageBubble.tsx` in `React.memo`, memoize link/format/search segments, timestamps, and `mentionsMe` with `useMemo`, replace `autoEditMessageId` prop with boolean `isAutoEdit`, and display subtle pending state when `message.pending === true`
- [X] T015 [P] [US1] Debounce live query propagation and `findMessageSearchMatches` by `150 ms` (flushing immediately when cleared to `""`) in `src/components/chat/MessageSearchBar.tsx`
- [X] T016 [US1] Optimize `message_send_core` in `src-tauri/src/commands/messages.rs` to fetch only the target conversation via `get_conversation_by_id`, verify/decrypt reply parent in memory without pin/read queries, construct verified `MessageDto` directly post-insert (populating `MediaDescriptorCache` when attachment present), and insert `msg_id` into `state.recent_sent_ids`; suppress self-echo `INSERT` re-fetch and badge refresh in `src-tauri/src/commands/mod.rs` while keeping `UPDATE` sync active
- [X] T017 [US1] Create `src/hooks/useConversationMessages.ts` implementing optimistic text send with failure rollback (removing `"optimistic-<uuid>"`, restoring composer text + `replyingTo`, showing error banner), and update `src/App.tsx` to wire `useDrafts`, `useConversationMessages`, and cancelable `scrollToMessage` refs (`scrollRafRef`, `scrollDelayTimerRef`, `highlightClearTimerRef`)
- [X] T018 [US1] Wrap `src/components/chat/MessageTimeline.tsx` (passing boolean `isAutoEdit={autoEditMessageId === item.message.id}`) and `src/components/layout/Sidebar.tsx` in `React.memo` and stabilize handler props with `useCallback` in `src/App.tsx`

**Checkpoint**: User Story 1 (MVP) is complete and independently verifiable via `npm test`, `cargo test`, and `npm run test:e2e`.

---

## Phase 4: User Story 2 - Fast Startup, Instant Chat Switching & Responsive Read Receipts (Priority: P1)

**Goal**: Load sidebar conversations concurrently in batched waves, open chats with replies and pins in `<= 3` sequential round-trip waves without duplicate pin queries or full-sidebar reloads, and stop already-read receipt and taskbar badge storms.

**Independent Test**: Load 20+ conversations and open a 50-message thread with 20 replies, 5 pins, and previously read + unread messages; confirm concurrent sidebar loading, local unread badge clearing with zero full contact/conversation reloads, `<= 3` sequential waves on open, zero duplicate read broadcasts for already-read messages, and coalesced unchanged-skipped taskbar updates.

### Tests for User Story 2 ⚠️

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation**

- [X] T019 [P] [US2] Add Rust tests in `src-tauri/tests/postgrest_http_tests.rs` verifying `upsert_message_reads` sends `Prefer: resolution=ignore-duplicates`, `message_mark_seen_core` skips already-read messages (returning `Ok(false)`), and `conversation_list_core` uses batched member/profile/key queries concurrently
- [X] T020 [P] [US2] Add Rust tests in `src-tauri/tests/replies_and_pins_tests.rs` verifying `message_load_initial_core` and `message_list_pinned_core` resolve in-page replies from memory and batch off-page replies/pins in `<= 3` sequential HTTP waves while preserving fail-closed rejection on cross-conversation and self-referential replies

### Implementation for User Story 2

- [X] T021 [P] [US2] Switch `upsert_message_reads` header in `src-tauri/src/supabase/postgrest.rs` from `Prefer: resolution=merge-duplicates` to `Prefer: resolution=ignore-duplicates`
- [X] T022 [P] [US2] Add `LAST_BADGE_COUNT: AtomicU32` (`u32::MAX` sentinel) guard in `src-tauri/src/platform/taskbar.rs` to skip main-thread Win32 `ITaskbarList3::SetOverlayIcon` COM/GDI redraws whenever `unread_count` is unchanged
- [X] T023 [US2] Update `message_mark_seen_core` in `src-tauri/src/commands/messages.rs` to filter out already-read message IDs via `list_user_read_message_ids` and return `Result<bool, AppError>` so `message_mark_seen` skips taskbar refresh when zero new reads were inserted
- [X] T024 [US2] Implement `150 ms` single-flight coalescing for `refresh_taskbar_badge` and `100 ms` batched coalescing for `postgres_changes` `message_reads` events (one `build_seen_map_for_messages` per conversation) in `src-tauri/src/commands/mod.rs`
- [X] T025 [US2] Refactor `conversation_list_core` in `src-tauri/src/commands/conversations.rs` to batch members (`list_conversation_members_for_conversations`), profiles (`get_profiles_cached`), and missing epoch keys (`list_member_keys_for_conversations`, single DPAPI persist), and fetch latest messages concurrently via `futures_util::stream::iter(...).buffer_unordered(8)`
- [X] T026 [US2] Implement shared 2-pass batched reply/pin decryption helper, `message_load_initial_core` / `message_load_initial`, and batched `message_list_core` + `message_list_pinned_core` in `src-tauri/src/commands/messages.rs`, and register `commands::messages::message_load_initial` in `src-tauri/src/lib.rs`
- [X] T027 [US2] Update `src/hooks/useConversationMessages.ts` and `src/App.tsx` to open conversations via `tauriClient.messageLoadInitial(selectedConversationId, 50)` (eliminating duplicate `messageListPinned` on open) and clear `unread_count: 0` locally on the selected conversation instead of calling `refreshContactsAndConversations()`

**Checkpoint**: User Stories 1 and 2 both work independently with batched startup, chat open, and coalesced read receipts.

---

## Phase 5: User Story 3 - Lightweight Avatars, Bounded Network Recovery & Clean Group-Leave Privacy (Priority: P1)

**Goal**: Serve participant avatars on demand via `privatetalk-media://localhost/avatar/<user_id>/<filename>` backed by a separate bounded `64 entries / 32 MiB` cache with versioned cache-busting uploads, enforce dual bounded HTTP timeouts (`10s`/`30s` control, `10s`/`60s` inactivity/`600s` cap for 50 MB `chat-media`), and immediately evict group media bytes and descriptors on group leave.

**Independent Test**: Load a 50-message group chat with multi-megabyte avatars confirming >95% smaller IPC payloads and live refresh on avatar upload; simulate hung standard and stalled media endpoints confirming timely timeout and post-recovery success without deadlocking `refresh_lock`; view a group attachment, leave the group, and confirm post-leave media access fails closed.

### Tests for User Story 3 ⚠️

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation**

- [X] T028 [P] [US3] Add Rust unit and negative tests in `src-tauri/tests/media_cache_tests.rs` verifying `DecryptedMediaCache::remove_conversation` and `MediaDescriptorCache::remove_conversation` preserve other conversations, `AvatarCache` enforces `64` entries / `32 MiB` ceiling and clears on sign-out, and `privatetalk-media://localhost/avatar/...` fails closed with `403` when signed out and `400` on path traversal, bad UUID, or disallowed extension
- [X] T029 [P] [US3] Add negative test in `src-tauri/tests/group_epoch_rotation_tests.rs` verifying `conversation_leave_group_core` immediately evicts cached decrypted media and descriptors for the left group and subsequent `handle_media_protocol` / `load_verified_media_bytes` fail closed
- [X] T030 [P] [US3] Add timeout and recovery tests in `src-tauri/tests/auth_refresh_tests.rs` (hung refresh times out cleanly, releases `refresh_lock`, preserves DPAPI session, next refresh succeeds) and `src-tauri/tests/postgrest_http_tests.rs` (stalled `chat-media` download and upload abort at inactivity timeout)

### Implementation for User Story 3

- [X] T031 [P] [US3] Rework `AvatarCache` in `src-tauri/src/state/mod.rs` to store `AvatarCacheEntry { mime_type: String, bytes: Vec<u8> }` in an `LruCache<String, AvatarCacheEntry>` bounded to `64` entries and `32 * 1024 * 1024` bytes (`32 MiB`, separate from `DecryptedMediaCache`) with exact `total_bytes()`, `invalidate()`, and `clear()`
- [X] T032 [P] [US3] Add `remove_conversation(&self, conversation_id: Uuid)` to `DecryptedMediaCache` (updating `total_bytes` and zeroizing dropped `Zeroizing<Vec<u8>>`) and `MediaDescriptorCache` in `src-tauri/src/state/media_cache.rs`
- [X] T033 [US3] Call `state.media_cache.remove_conversation(cid)` and `state.media_descriptor_cache.remove_conversation(cid)` immediately after `rpc_remove_or_leave_group_member` succeeds in `conversation_leave_group_core` (`src-tauri/src/commands/conversations.rs`)
- [X] T034 [US3] Replace `resolve_avatar_data_url` with synchronous validated `resolve_avatar_url` returning `privatetalk-media://localhost/avatar/<user_id>/<filename>` in `src-tauri/src/commands/mod.rs`, update callers in `src-tauri/src/commands/auth.rs`, `contacts.rs`, `conversations.rs`, and `messages.rs`, and update `profile_update_core` (`src-tauri/src/commands/auth.rs`) to upload `{user_id}/avatar-{uuid_v4}.{ext}` and best-effort delete the superseded avatar object
- [X] T035 [US3] Add `parse_avatar_uri_path` (strict UUID + single-segment `[A-Za-z0-9._-]+` without `..`, `.png/.jpg/.jpeg/.webp` only) and `/avatar/<user_id>/<filename>` handling in `src-tauri/src/lib.rs` with session gating (`403`), `AvatarCache` lookup, async Supabase `avatars` download + MIME/5 MB validation on miss, and `Cache-Control: no-store`
- [X] T036 [P] [US3] Add `onError` initials fallback (no retry loops) to avatar `<img>` elements in `src/components/layout/NavRail.tsx`, `src/components/modals/ProfileModal.tsx`, and `src/components/chat/MessageBubble.tsx` (seen-receipt avatar stack)
- [X] T037 [US3] Add `SupabaseTimeouts` (`connect_timeout: 10s`, `control_timeout: 30s`, `media_inactivity_timeout: 60s`, `media_total_timeout: 600s`), `SupabaseClient::with_timeouts`, and dual `http` / `media_http` `reqwest::Client` instances in `src-tauri/src/supabase/mod.rs`
- [X] T038 [US3] Update `upload_storage_object` and `download_storage_object` in `src-tauri/src/supabase/storage.rs` so `"chat-media"` uses `media_http` with 64 KiB chunked streaming upload inactivity timeout (`mpsc::channel(2)` + `reqwest::Body::wrap_stream`), chunked `resp.chunk()` download inactivity timeout (`60s`), and `600s` hard total cap, mapping timeouts to `SupabaseError::NetworkError`

**Checkpoint**: All P1 user stories (`US1`, `US2`, `US3`) are complete and verified against security and performance invariants.

---

## Phase 6: User Story 4 - Smooth Visual Interactions & Non-Blocking Background Work (Priority: P2)

**Goal**: Eliminate double full-screen privacy blur passes, frame-pace sidebar resizing and scroll-zone checks, keep realtime and keyboard listeners stably attached across conversation switches, and offload blocking KDF, 50 MB media crypto/file I/O, and DPAPI disk writes off Tokio async workers.

**Independent Test**: Alt-Tab repeatedly across signed-out and signed-in views confirming single-pass full-viewport privacy blur; drag sidebar handle rapidly and scroll 200+ loaded messages smoothly; toggle conversations rapidly while live messages arrive confirming zero dropped events or shortcuts; log in or transfer a 50 MB attachment while verifying live messaging stays responsive.

### Implementation for User Story 4

- [X] T039 [P] [US4] Remove redundant second full-screen `blur-xl` class from unauthenticated and authenticated content wrapper `div`s in `src/App.tsx`, retaining `privacyShieldOverlay` (`fixed inset-0 z-50 backdrop-blur-2xl bg-[var(--bg-canvas)]/85`) plus `aria-hidden={!isWindowFocused}` and `pointer-events-none`
- [X] T040 [P] [US4] Throttle sidebar resize `mousemove` updates with `requestAnimationFrame` (skipping unchanged clamped widths and cancelling pending rAF on cleanup/`mouseup`) in `src/components/layout/AppShell.tsx`
- [X] T041 [P] [US4] Coalesce `handleScroll` checks with `requestAnimationFrame` and skip `setIsNearBottom` whenever `nearBottom === wasNearBottomRef.current` in `src/components/chat/MessageTimeline.tsx`
- [X] T042 [US4] Create `src/hooks/useRealtimeEvents.ts` registering all 7 Tauri realtime listeners once per signed-in session (`[user?.id]`) using refs for `selectedConversationId`, `conversations`, `mutedConversationIds`, and `user`, and update global `keydown` effect in `src/App.tsx` to mount once (`[]`) reading current state from refs
- [X] T043 [US4] Offload Argon2id KDF (`derive_supabase_auth_password`, `derive_key_wrapping_key`) and DPAPI disk I/O (`save_session_to_path`, `load_session_from_path`, `delete_session_at_path` under `Arc<Mutex<()>>` `session_file_lock` preserving post-logout anti-resurrection) to `tokio::task::spawn_blocking` in `src-tauri/src/commands/mod.rs` and `src-tauri/src/commands/auth.rs`
- [X] T044 [US4] Offload 50 MB attachment file reads and `encrypt_media_attachment` / `decrypt_media_attachment` to `tokio::task::spawn_blocking` in `src-tauri/src/commands/messages.rs`, and pass `&DpapiProtectedSession` snapshot into `decrypt_message_row_with_context` instead of calling `ensure_active_session()` per message

**Checkpoint**: Visual transitions, resize/scroll smoothness, listener stability, and non-blocking background crypto/I/O are complete.

---

## Phase 7: User Story 5 - Accurate Unread Counts, Scalable Lookups & Lean Maintainable Scope (Priority: P2)

**Goal**: Prevent spurious unread increments on edits, pins, and duplicates; reliably surface newly created conversations on first incoming message; bound `ProfileCache` to 512 LRU entries; and remove dead utilities and duplicate test files without losing unique coverage.

**Independent Test**: Edit and pin the latest message in an unselected unread conversation confirming unread count stays unchanged; receive the first message of an unknown conversation confirming sidebar refresh surfaces it; verify `ProfileCache` evicts oldest entries beyond 512; confirm zero dead exports and zero duplicate test files with all unique assertions preserved.

### Tests for User Story 5 ⚠️

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation**

- [X] T045 [P] [US5] Add Rust test in `src-tauri/tests/media_cache_tests.rs` verifying `ProfileCache` evicts oldest entries past `512` capacity and expires entries after `300s` TTL
- [X] T046 [P] [US5] Add Vitest unit tests in `src/lib/ui-polish.test.ts` verifying `applyMessageUpsertToConversations` produces `0` unread increments on edits, pin updates, and duplicate message IDs, updates `latest_preview` on latest-message edit, increments once for strictly newer messages, and returns `found: false` for unknown conversations

### Implementation for User Story 5

- [X] T047 [P] [US5] Replace unbounded `HashMap<Uuid, CachedProfile>` in `ProfileCache` (`src-tauri/src/state/mod.rs`) with `LruCache<Uuid, CachedProfile>` bounded to `PROFILE_CACHE_CAP = 512` while preserving `PROFILE_TTL = 300s`
- [X] T048 [US5] Update `applyMessageUpsertToConversations` in `src/lib/conversations.ts` so `latest_preview` updates on `>=` while `unread_count` increments only when `!msg.is_removed && !msg.is_edited && msg.sender_id !== currentUserId && msg.conversation_id !== selectedConversationId && !alreadyCounted && (!target.latest_timestamp || msg.created_at > target.latest_timestamp)` and return `{ next, found, incrementedUnread }`
- [X] T049 [US5] Fix unknown-conversation detection in `src/hooks/useRealtimeEvents.ts` by checking `conversationsRef.current.some((c) => c.id === msg.conversation_id)` before `setConversations` to reliably trigger `refreshContactsAndConversations()`, and track a bounded `countedUnreadIds` set (cap `500`) across upserts
- [X] T050 [P] [US5] Delete unused `sanitizeAttachmentDownloadFilename` from `src/lib/formatting.ts` and remove its dead test block from `src/lib/ui-polish.test.ts`
- [X] T051 [US5] Merge the 5 unique `describe` blocks (`buildTimelineItems`, `upsertMessageWithReplySync` dedupe, `validateAttachmentPath`, `validateAvatarPath`, `getTimelineScrollBehavior`) from `src/lib/__tests__/ui-polish.test.ts` into `src/lib/ui-polish.test.ts` and delete `src/lib/__tests__/ui-polish.test.ts`

**Checkpoint**: All 5 user stories (`US1`–`US5`) are complete and independently verified.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: Full build, automated security/regression verification, and quickstart validation across all stories.

- [X] T052 Run `npm run build` and `npm test` from repository root and resolve any strict TypeScript (`noUnusedLocals`, `noUnusedParameters`) or Vitest issues across `src/`
- [X] T053 Run `cargo test --manifest-path src-tauri/Cargo.toml` confirming all crypto, DPAPI, cache eviction, timeout, batching, and group-leave fail-closed suites pass cleanly
- [X] T054 Run `npm run test:e2e` and verify all checklist items in `specs/007-performance-smoothness-fixes/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — start immediately (`T001`, `T002` in parallel).
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T001`) — BLOCKS user stories; `T003`–`T007` run in parallel.
- **Phase 3 (`US1`, P1 — MVP)**, **Phase 4 (`US2`, P1)**, **Phase 5 (`US3`, P1)**: Depend on Phase 2.
  - `US1` and `US2` both touch `src-tauri/src/commands/messages.rs` and `src/hooks/useConversationMessages.ts` -> execute `US1` before `US2` (or merge `messages.rs` cleanly).
  - `US3` touches `state/mod.rs`, `state/media_cache.rs`, `lib.rs`, `supabase/mod.rs`, `supabase/storage.rs` -> largely independent of `US1`/`US2` except avatar URL caller updates (`T034` after `T016`/`T025`/`T026` avoids merge conflicts).
- **Phase 6 (`US4`, P2)**: Depends on `US1`/`US2` for `src/App.tsx` hook wiring (`T042`) and `src-tauri/src/commands/messages.rs` (`T044`); `T039`–`T041` and `T043` can run independently.
- **Phase 7 (`US5`, P2)**: Depends on `T042` for `src/hooks/useRealtimeEvents.ts` (`T049`); `T045`–`T048`, `T050`, `T051` are independent.
- **Phase 8 (Polish)**: Depends on all desired user stories completing (`T052`–`T054`).

### Parallel Opportunities

- **Foundational**: `T003`, `T004`, `T005`, `T006`, `T007` all touch distinct files.
- **US1**: `T008` + `T009` (tests) in parallel; `T010`, `T011`, `T012`, `T014`, `T015` (frontend modules/components) in parallel with `T016` (Rust `message_send_core`).
- **US2**: `T019` + `T020` (tests) in parallel; `T021` (`postgrest.rs`) + `T022` (`taskbar.rs`) in parallel.
- **US3**: `T028` + `T029` + `T030` (tests) in parallel; `T031` (`state/mod.rs`) + `T032` (`media_cache.rs`) + `T036` (UI avatar `onError`) + `T037` (`supabase/mod.rs`) in parallel.
- **US4**: `T039` (`App.tsx`), `T040` (`AppShell.tsx`), `T041` (`MessageTimeline.tsx`), and `T043` (`auth.rs`/`commands/mod.rs`) in parallel.
- **US5**: `T045` + `T046` (tests) and `T047` (`state/mod.rs`) + `T050` (`formatting.ts`) in parallel.

---

## Parallel Example: User Story 1 (MVP)

```text
# 1. Write US1 tests first in parallel:
T008 [US1] src-tauri/tests/postgrest_http_tests.rs (lean message_send_core round-trip test)
T009 [US1] src/lib/ui-polish.test.ts (optimistic send & cached formatter unit tests)

# 2. Implement independent US1 modules in parallel:
T010 [US1] src/lib/formatting.ts (cached Intl.DateTimeFormat + mention RegExp)
T011 [US1] src/lib/timeline.ts (optimistic text helpers)
T012 [US1] src/hooks/useDrafts.ts (draft state + synchronous ref)
T014 [US1] src/components/chat/MessageBubble.tsx (React.memo + useMemo + pending UI)
T015 [US1] src/components/chat/MessageSearchBar.tsx (150 ms debounced search)
T016 [US1] src-tauri/src/commands/messages.rs & mod.rs (lean send + self-echo skip)

# 3. Integrate composer, timeline, sidebar & App:
T013 -> T017 -> T018
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (Setup: `T001`–`T002`) and Phase 2 (Foundational: `T003`–`T007`).
2. Complete Phase 3 (User Story 1: `T008`–`T018`).
3. **STOP & VALIDATE**: Run `npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`, and `npm run test:e2e` to confirm zero-lag typing, instant optimistic text send, and smooth search.

### Incremental Delivery

1. Setup + Foundational (`T001`–`T007`) -> shared batch primitives ready.
2. `US1` (`T008`–`T018`) -> instant typing, messaging, and search (MVP).
3. `US2` (`T019`–`T027`) -> fast startup, batched chat open, coalesced read receipts.
4. `US3` (`T028`–`T038`) -> lightweight on-demand avatars, bounded HTTP recovery, group-leave media purge.
5. `US4` (`T039`–`T044`) -> single-pass privacy blur, rAF resize/scroll, stable listeners, offloaded crypto/I/O.
6. `US5` (`T045`–`T051`) -> accurate unread counts, bounded `ProfileCache`, dead/duplicate cleanup.
7. Polish (`T052`–`T054`) -> full verification gates.


---

## Phase 9: Convergence

- [X] T055 Move `media_cache.remove_conversation(cid)` and `media_descriptor_cache.remove_conversation(cid)` before `mutate_session_for_user(...).await?` in `src-tauri/src/commands/conversations.rs` so RAM eviction always runs immediately after server group leave per FR-012 (partial)
- [X] T056 Add sign-out assertion in `src-tauri/tests/media_cache_tests.rs` verifying `auth_logout_core` clears `state.avatar_cache` per FR-021 (partial)
- [X] T057 Assert in-page reply exclusion from `GET /rest/v1/messages?id=in.` (`<= 1` batch query) in `src-tauri/tests/replies_and_pins_tests.rs` and `profile_calls == 1` in `src-tauri/tests/postgrest_http_tests.rs` per SC-002 (partial)
