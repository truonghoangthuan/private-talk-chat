# Tasks: Smooth & Fast Application Performance Enhancement

**Input**: Design documents from `/specs/017-enhance-app-performance/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`, `.specify/memory/constitution.md`

**Tests**: Required per Bloop Constitution Principle V (Test-First Verification & Security Gates). Write failing unit and adversarial tests before implementation within each user story.

**Organization**: Tasks are grouped by user story (`US1`–`US4`) in priority order (`P1` → `P2`) to enable independent implementation, verification, and incremental delivery.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US4]`; omitted for Setup, Foundational, and Polish phases)
- Every task includes exact project-relative file path(s) and verbatim constraints from `data-model.md`.

---

## Phase 1: Setup (Baseline & Test Harness)

**Purpose**: Verify a clean build/test baseline and scaffold the dedicated Constitution Principle V adversarial performance-security Rust test suite.

- [X] T001 Verify clean baseline before edits by running `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml` from repository root
- [X] T002 [P] Scaffold adversarial performance and security test suite with shared `LocalLoopbackStore`/DPAPI test helpers in `src-tauri/tests/performance_security.rs`

---

## Phase 2: Foundational (Blocking Cryptographic, Cache, SQL & DTO Prerequisites)

**Purpose**: Establish shared envelope fields, RAM-only bounded caches, dirty-tracked DPAPI persistence, DTO contracts, and SQL migration `0014` with `LocalLoopbackStore` parity so all four user stories compile cleanly and can proceed independently.

**⚠️ CRITICAL**: Complete this phase before starting User Stories 1–4.

- [X] T003 Extend `AttachmentMetadata` with `width: Option<u32>` and `height: Option<u32>` (`#[serde(default, skip_serializing_if = "Option::is_none")]`) and add fail-closed validators in `verify_and_decrypt_message` (`width.is_some() != height.is_some()`, `width == Some(0) || height == Some(0) || width > Some(16384) || height > Some(16384)`, or `(width.is_some() || height.is_some()) && !is_inline_media_mime(&mime_type)` MUST return `DecryptionStatus::VerificationFailed` with `text: None` and `attachment: None`; both `None` remains valid for legacy attachments) in `src-tauri/src/crypto/aead.rs`
- [X] T004 [P] Add backward-compatible `#[serde(default)]` fields `attachment_width: Option<u32>` and `attachment_height: Option<u32>` to `OutboxEntry` in `src-tauri/src/platform/dpapi.rs`
- [X] T005 [P] Add RAM-only `ConversationSummaryCache` (max `256` conversations; `meta: HashMap<Uuid, ConversationMeta>`, `previews: HashMap<Uuid, CachedPreview>` with `Zeroizing<String>`, `topics: HashMap<Uuid, CachedTopic>` with `Zeroizing<String>`, `unread_attention: HashMap<Uuid, HashSet<Uuid>>`, with `clear()`, `remove_conversation()`, `evict_expired()`) in `src-tauri/src/state/mod.rs`, add RAM-only `StagedPasteCache` (`MAX_STAGED_PASTES = 16`, `MAX_STAGED_PASTE_BYTES = 150 MiB`, per-item `<= 52_428_800` bytes, `Zeroizing<Vec<u8>>`, with `insert()`, `take()`, `remove()`, `clear()`) in `src-tauri/src/state/media_cache.rs`, and wire `conversation_summary_cache`, `staged_paste_cache`, `outbox_sending_ids: Mutex<HashSet<Uuid>>`, lightweight `unlocked_user_id() -> Option<Uuid>` / `is_session_unlocked() -> bool` (no `DpapiProtectedSession` clone), `mutate_session_if_dirty<F: FnOnce(&mut DpapiProtectedSession) -> bool>`, and full wipe inside `clear_ephemeral_caches()` in `src-tauri/src/commands/mod.rs`
- [X] T006 [P] Add `StagedPasteDto`, `BatchRemoveMessagesDto`, `ReadReceiptItemPayload`, `ReadReceiptsBatchPayload`, optional `width`/`height` (`Option<u32>`) on `MediaAttachmentDto`, `SharedMediaItemDto`, and `StagedFilePreviewDto`, and optional `pasted_blob_id`, `attachment_width`, `attachment_height` on `OutboxBatchItemInput` in `src-tauri/src/commands/dto.rs` and mirror all DTO types in `src/lib/types.ts`
- [X] T007 [P] Create SQL migration `supabase/migrations/0014_performance_indexes_and_batch_ops.sql`: create 7 targeted indexes (`idx_conversation_member_keys_recipient_conv_epoch`, `idx_message_reads_message_id`, `idx_pinned_messages_message_id`, `idx_message_reactions_message_id`, `idx_poll_votes_message_id`, `idx_poll_closures_message_id`, `idx_conversations_updated_at_id`); drop 3 redundant prefix indexes (`idx_messages_conversation_created`, `idx_message_reactions_conv_msg`, `idx_poll_votes_conv_msg`); create `SECURITY DEFINER` RPCs `public.list_conversations_for_user()` and `public.remove_sent_messages_batch(p_conversation_id uuid, p_message_ids uuid[])` (enforcing `auth.uid() IS NOT NULL`, `1..=100` IDs `BATCH_LIMIT_EXCEEDED`, `is_conversation_member` `NOT_CONVERSATION_MEMBER`, and sender ownership across every row `FORBIDDEN_MESSAGE_REMOVE`); update `get_unread_counts()`, `get_latest_messages_for_user()`, `mark_conversation_read_up_to(...)`, and `mark_all_conversations_read()` to consistently filter `(m.expires_at IS NULL OR m.expires_at > now())`
- [X] T008 Update PostgREST clients and `LocalLoopbackStore` parity: route `list_conversations_for_user` through `POST /rest/v1/rpc/list_conversations_for_user` and prune `reactions`/`poll_votes`/`poll_closures` on local empty-group delete in `src-tauri/src/supabase/postgrest/conversations.rs`; fix `get_conversation_by_id` to deserialize `Vec<RemoteConversationDto>` into `ConversationRow`, implement `rpc_remove_sent_messages_batch` with exact loopback parity, add `expires_at <= now` filters to loopback `rpc_get_unread_counts`, `count_unread_messages_after`, `rpc_mark_conversation_read_up_to`, and `rpc_mark_all_conversations_read`, and parallelize `.chunks(50)` fan-outs via `futures_util::future::try_join_all` when `chunks.len() > 1` in `src-tauri/src/supabase/postgrest/messages.rs`

**Checkpoint**: Foundation ready — shared envelopes, RAM caches, dirty-tracked persistence, DTOs, and SQL migration `0014` with loopback parity compile cleanly. User stories 1–4 can now proceed independently.

---

## Phase 3: User Story 1 - Instant Conversation Switching & Stable Media Timelines (Priority: P1) 🎯 MVP

**Goal**: Make revisiting conversations instant (`< 50 ms`) with zero stale-chat flashes, live-only message entrance animations, `<= 3` parallel network waves on unvisited opens, zero post-load scroll jumps on sized media, and stable hover/scroll containment across 200+ messages.

**Independent Test**: Open three active conversations (including one with replies, reactions, pins, group polls, and newly sent images/videos, and one with 200+ messages); switch rapidly back and forth (`A -> B -> A` and `A -> C -> D`); verify cached chats appear in `< 50 ms` with zero flash of the previous chat, historical messages do not replay `animate-message-in`, unvisited history loads in `<= 3` sequential waves, newly sent media reserves exact aspect space (`0 px` post-load scroll shift), and pointer sweep/scrolling stays fluid.

### Tests for User Story 1

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T009 [P] [US1] Write Rust unit and adversarial tests in `src-tauri/tests/performance_security.rs` verifying: `extract_image_dimensions` parses valid PNG/JPEG/WEBP/GIF headers (`1..=16384`) and rejects truncated/invalid headers; `verify_and_decrypt_message` fails closed (`VerificationFailed`) when `AttachmentMetadata.{width, height}` is `Some(0)`, `> 16384`, half-populated (`Some`/`None`), or set on non-inline MIME (`application/pdf`); legacy attachments with `width: None, height: None` verify cleanly; `message_load_initial_core` hydrates replies, reactions, pins, and group polls cleanly in parallel waves; `fetch_and_decrypt_single_message(..., is_new_insert = true)` succeeds without fetching pins/reads/reactions
- [X] T010 [P] [US1] Write Vitest unit and component tests in `src/hooks/useConversationMessages.test.ts` and `src/components/chat/MessageTimeline.test.tsx` verifying: 15-entry LRU `ConversationViewCache` renders revisited conversations immediately without a loading flash while reconciling in background; switching to an unvisited conversation synchronously clears prior `messages` and `pinnedMessages`; rapid `A -> B -> C` switches discard superseded loads via `loadSeqRef`; `animate-message-in` renders ONLY on live/newly-sent messages (never initial/cached/paginated history); `MediaViewer` reserves exact `aspect-ratio` when `width`/`height` present and bounded `aspect-[4/3]` fallback when absent; cache wipes synchronously on lock, sign-out, group leave, and `realtime:messages_expired` (degrading cached child replies to `status: "expired"`)

### Implementation for User Story 1

- [X] T011 [US1] Implement safe bounded header parser `extract_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)>` (PNG IHDR, GIF, WEBP VP8/VP8L/VP8X, JPEG SOF; validated `1..=16384`), populate `width`/`height` on `StagedFilePreviewDto` and `MediaAttachmentDto` in `src-tauri/src/commands/messages/media.rs`, and wire authoritative image dimensions + validated optional video dimensions (`1..=16384`) through `message_send_with_options_core` and `OutboxEntry` in `src-tauri/src/commands/messages/mod.rs` and `src-tauri/src/commands/outbox.rs`
- [X] T012 [US1] Collapse `message_load_initial_core`, `message_list_core`, and `message_list_around_core` to `<= 3` parallel network waves (move `list_reactions_for_messages` and group `list_poll_votes_for_messages` + `list_poll_closures_for_messages` into Wave 2 `try_join!`; skip `list_pinned_messages` on scroll-up `message_list_core`; resolve `is_group`/`host_id` from `conversation_summary_cache` or `get_conversation_by_id` instead of `list_conversations_for_user`; offload Pass 1 decryption of `>= 16` messages to `tokio::task::spawn_blocking`), and add `is_new_insert: bool` fast path + `try_join!` update path to `fetch_and_decrypt_single_message` in `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/messages/reactions.rs`, and `src-tauri/src/commands/messages/polls.rs`
- [X] T013 [P] [US1] Replace `:hover`/`:focus-within` `content-visibility` toggle on `.timeline-message-row` with stable `contain: layout style;` in `src/styles/globals.css`, and remove per-row `backdrop-blur-xs` on removed bubbles plus gate `animate-message-in` behind an explicit `isLiveArrival` prop in `src/components/chat/MessageBubble.tsx`
- [X] T014 [P] [US1] Render clamped CSS `aspect-ratio` containers from verified `attachment.width`/`attachment.height` (falling back to bounded `aspect-[4/3]` for legacy media without dimensions) and add `decoding="async"` to inline/lightbox/thumbnail/avatar `<img>` elements in `src/components/chat/MediaViewer.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/layout/UserStatusDock.tsx`, and `src/components/chat/VaultInspector.tsx`
- [X] T015 [US1] Implement bounded RAM-only LRU `ConversationViewCache` (`MAX_CACHED_CONVERSATIONS = 15`, up to `<= 50` verified messages + `pinnedMessages` + `hasMore`), monotonic `loadSeqRef` cancellation, synchronous clear on unvisited switch, silent background reconciliation on cache hit, transient `liveMessageIds` tracking, and synchronous eviction APIs (`clearConversationCache`, `evictConversationCache`, `evictExpiredFromConversationCache`) in `src/hooks/useConversationMessages.ts` and invoke them on lock, sign-out, group leave/removal, and `realtime:messages_expired` in `src/App.tsx`

**Checkpoint**: User Story 1 (MVP) is independently functional and passes all switching, wave-parallelism, aspect-ratio, and fail-closed dimension tests.

---

## Phase 4: User Story 2 - Effortless Typing, Pasting & Instant Message Interactions (Priority: P1)

**Goal**: Keep typing, large image pasting (up to 50 MB), reactions, poll votes, bookmarks, multi-delete, and sidebar filtering crisp (`< 50 ms` main-thread frames) with zero redundant redraws, zero base64 paste round trips, lazy menus, single expiry timer, and zero closed-inspector work.

**Independent Test**: Open a 150-message group chat while peers toggle typing/presence; type continuously, paste a 10–25 MB image, toggle reactions/poll votes/bookmarks, multi-delete 5 own messages, and filter a 30-item sidebar — verifying zero UI freezes, zero redundant renders of unchanged bubbles/rows, zero temp files in `%TEMP%`, zero closed-inspector message scans, and immediate optimistic feedback.

### Tests for User Story 2

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T016 [P] [US2] Write Rust integration and adversarial tests in `src-tauri/tests/performance_security.rs` verifying: `StagedPasteCache` rejects payloads `> 52_428_800` bytes and total cache `> 150 MiB`, validates pasted image magic bytes, extracts authoritative dimensions, discards cleanly via `attachment_discard_staged_paste`, wipes/zeroizes on lock/sign-out, and moves raw `Zeroizing<Vec<u8>>` into outbox/send without base64 round trips; `typing_set_status` uses `conversation_summary_cache` without per-keystroke network queries; `message_toggle_reaction_core`, `poll_vote_core`, `poll_close_core`, and `bookmark_list_core` avoid redundant member/conversation reloads; `message_remove_batch` atomically removes sender-owned messages and rejects unauthorized, cross-conversation, or `> 100`-ID batches fail-closed
- [X] T017 [P] [US2] Write Vitest unit and component tests in `src/components/chat/MessageComposer.test.tsx`, `src/components/chat/MessageTimeline.test.tsx`, and `src/components/chat/VaultInspector.test.tsx` verifying: unchanged `MessageBubble` and `SidebarRow` do not re-render on unrelated draft, typing, presence, or relative-time updates; `ContextMenu` items are constructed lazily only when `menuPos !== null`; `MessageTimeline` uses a single coordinated 15 s expiry timer instead of per-bubble intervals; `VaultInspector` is unmounted when closed (0 scans) and triggers `conversationListSharedItems` only when `sharedMediaRevision` changes; paste staging calls `attachmentStagePastedBytes` with raw `ArrayBuffer` (zero base64); optimistic reaction/poll/bookmark updates apply immediately and roll back on error; multi-delete invokes `messageRemoveBatch` once

### Implementation for User Story 2

- [X] T018 [US2] Implement `attachment_stage_pasted_bytes` (`tauri::ipc::Request` reading `InvokeBody::Raw(Vec<u8>)` + `x-file-name`/`x-mime-type` headers, running magic-byte validation & `extract_image_dimensions` inside `spawn_blocking`, storing `Zeroizing<Vec<u8>>` in `StagedPasteCache`) and `attachment_discard_staged_paste` in `src-tauri/src/commands/messages/media.rs`, consume `pasted_blob_id` directly as raw `Zeroizing<Vec<u8>>` through `outbox_enqueue_batch` and `outbox_flush_inner` into `message_send_with_options_core` (eliminating double base64 encoding while retaining legacy `pasted` compatibility) in `src-tauri/src/commands/outbox.rs` and `src-tauri/src/commands/messages/mod.rs`, and register both commands in `src-tauri/src/lib.rs`
- [X] T019 [US2] Implement `message_remove_batch` (calling `rpc_remove_sent_messages_batch`, single dirty-checked DPAPI bookmark prune, parallel best-effort `delete_storage_object` cleanup, RAM cache eviction, and `recent_sent_ids` suppression) and resolve `is_self_note` in `typing_set_status` from `conversation_summary_cache` (1 fallback query on cache miss only) in `src-tauri/src/commands/messages/mod.rs` and register `message_remove_batch` in `src-tauri/src/lib.rs`
- [X] T020 [P] [US2] Optimize `message_toggle_reaction_core` (drop redundant `list_conversation_members` and post-write `hydrate_reactions_for_message` re-fetch; return updated `Vec<ReactionSummaryDto>` directly from verified local mutation) in `src-tauri/src/commands/messages/reactions.rs`, optimize `poll_vote_core` and `poll_close_core` (use `conversation_summary_cache` / `get_conversation_by_id` instead of `list_conversations_for_user` and check closure via `list_poll_closures_for_messages` alone before write) in `src-tauri/src/commands/messages/polls.rs`, and eliminate N+1 loops in `bookmark_list_core` (filter to bookmarked `conversation_id`s first, batch `list_conversation_members_for_conversations` + `list_member_keys_for_conversations`) in `src-tauri/src/commands/messages/bookmarks.rs`
- [X] T021 [P] [US2] Add `attachmentStagePastedBytes` (binary `ArrayBuffer` + `x-file-name`/`x-mime-type` headers), `attachmentDiscardStagedPaste`, `messageRemoveBatch`, and `pasted_blob_id`/`attachment_width`/`attachment_height` wiring in `src/lib/tauri-client.ts`, and update `src/lib/composer.ts` and `src/components/chat/MessageComposer.tsx` to use `requestAnimationFrame`-coalesced textarea resize with cached `lastHeightRef`, raw binary paste staging + `URL.createObjectURL` preview (removing main-thread `encodeBytesToBase64`), optional `<video>` metadata dimension probing, and `isTypingSentRef` stop-typing deduplication
- [X] T022 [US2] Repair `React.memo` boundaries and isolate re-renders: replace inline forward closure in `src/components/chat/MessageTimeline.tsx`; construct `ContextMenu` items lazily only when `menuPos !== null`, replace per-bubble `setInterval` with `expiryNowMs` prop, and use rAF-coalesced edit textarea resize in `src/components/chat/MessageBubble.tsx`; run one coordinated focused-only 15 s expiry timer in `MessageTimeline.tsx` passing `expiryNowMs={m.expires_at ? expiryNowMs : 0}`; extract `React.memo` `SidebarRow` and memoize filter/sort passes in `src/components/layout/Sidebar.tsx`; move 30 s relative-time tick strictly inside `src/components/chat/ChatHeader.tsx`; remove root `lastActiveTick`, pass referentially stable `activeTypingUsers`, deduplicate `onLastActiveMap`, stabilize `useCallback` props, and gate `galleryItems` on `lightboxMessageId !== null` in `src/App.tsx`
- [X] T023 [US2] Conditionally mount `VaultInspector` only when `inspectorOpen === true` in `src/App.tsx`, eliminate dual responsive DOM rendering via a single `matchMedia("(min-width: 1120px)")` branch and key `conversationListSharedItems` on a memoized `sharedMediaRevision` (tracking only messages with attachments or links) in `src/components/chat/VaultInspector.tsx`, wire optimistic reaction/poll/bookmark updates with error rollback (removing unconditional `bookmarkList()` on toggle and redundant `refreshContactsAndConversations()` after `pollCreate` and group mutations), and route multi-delete through `messageRemoveBatch` in `src/hooks/useConversationMessages.ts`, `src/components/chat/MessageTimeline.tsx`, and `src/App.tsx`

**Checkpoint**: User Story 2 is independently functional with zero-base64 RAM paste staging, isolated rendering, optimistic interactions, and atomic batch message removal.

---

## Phase 5: User Story 3 - Rapid Session Unlock, Lean Startup & Silent Idle Operation (Priority: P1)

**Goal**: Transition from Quick Lock or session restore into the workspace in `< 400 ms` regardless of network latency, eliminate redundant login/recovery restore and double Argon2id passes, cut initial startup JS by `>= 25%` via lazy chunks, achieve `0` idle DPAPI disk writes over 5 minutes, and pause underlying animations behind the deduplicated focus-loss privacy blur shield.

**Independent Test**: Lock and unlock under normal and offline/throttled network conditions (`< 400 ms` entry, offline refresh fails silently without re-locking); monitor `session.dpapi` for 5 idle minutes (`0` disk writes); inspect Vite build output (`>= 25%` smaller initial workspace entry bundle); `Alt+Tab` away while typing dots animate and verify single focus-loss transition with paused CSS animations behind full-viewport blur.

### Tests for User Story 3

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T024 [P] [US3] Write Rust integration and adversarial tests in `src-tauri/tests/performance_security.rs` verifying: `mutate_session_if_dirty` performs `0` DPAPI disk writes when mutator returns `false`; `reconcile_expired_timed_mutes`, `reconcile_expired_status`, and `prune_bookmarks_for_messages` perform `0` DPAPI writes when idle with nothing expired (`SC-004`); `outbox_flush_inner` keeps `OutboxStatus::Sending` in RAM and writes DPAPI at most once per drain batch; `auth_unlock_session_core` and `auth_restore_session_state_core` return immediately from `cached_profile_dto` under simulated offline/error backend without locking or corrupting `session.dpapi`; `auth_login_core` and `auth_recover_account_core` return full hydrated `SessionRestoreDto` without double Argon2id
- [X] T025 [P] [US3] Write Vitest unit and component tests in `src/lib/performance-ui.test.tsx` verifying: interactive login and account recovery hydrate directly without invoking `authRestoreSession`; simultaneous `blur` + `visibilitychange` + `window:focus_changed` deduplicate via `wasFocusedRef` (incrementing `spoilerResetVersion` exactly once per `true -> false` edge); root sets `data-window-blurred="true"` while unfocused across AuthScreen, LockScreen, and workspace; `session:profile_updated` updates profile state cleanly

### Implementation for User Story 3

- [X] T026 [US3] Switch `reconcile_expired_timed_mutes` in `src-tauri/src/commands/preferences.rs`, `reconcile_expired_status` and `prune_bookmarks_for_messages` in `src-tauri/src/commands/realtime.rs`, and remaining session mutators in `src-tauri/src/commands/` to `mutate_session_if_dirty` with read-only pre-checks before `spawn_blocking`; replace `active_session()` full struct clones in the 2 s background loop with `unlocked_user_id()` in `src-tauri/src/lib.rs`; keep `OutboxStatus::Sending` strictly in RAM `outbox_sending_ids` and coalesce DPAPI persistence to one commit per drain batch in `src-tauri/src/commands/outbox.rs`
- [X] T027 [US3] Refactor `auth_unlock_session_core` and `auth_restore_session_state_core` to load local DPAPI nicknames/emojis inside `spawn_blocking`, perform `<= 1` dirty DPAPI save on unlock, return `SessionRestoreDto` immediately from locally protected `cached_profile_dto`, and spawn offline-safe `post_unlock_housekeeping` (JWT refresh, `get_profile` emitting `session:profile_updated` only on delta, dirty-checked mute/status/expiry reconciliation, `rpc_set_last_active_sharing`, realtime connect, outbox flush, taskbar badge); refactor `auth_login_core` (parallel `try_join!(get_profile, get_profile_key_backup)`) and `auth_recover_account_core` (direct session build eliminating double Argon2id) to return hydrated `SessionRestoreDto` in `src-tauri/src/commands/auth.rs`
- [X] T028 [P] [US3] Extract `MediaLightbox` into `src/components/chat/MediaLightbox.tsx`, convert `ProfileModal`, `VaultInspector`, `MediaLightbox`, `GroupManageDrawer`, `QuickSwitcherModal`, `MessageSearchBar`, `PollCreatorModal`, `ContactNicknameModal`, `ForwardMessageModal`, `KeyboardShortcutsModal`, `EmojiPickerPopover` (isolating `src/lib/emoji-catalog.ts`), `AuthScreen`, and `LockScreen` to `React.lazy` + `<Suspense fallback={null}>` across `src/App.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/ProfileModal.tsx`, remove redundant `authRestoreSession()` calls after login/recovery, and defer startup `updateCheck(true)` in `src/App.tsx`
- [X] T029 [P] [US3] Add `onSessionProfileUpdated` listener in `src/lib/tauri-client.ts`, deduplicate focus-loss transitions with `wasFocusedRef` (incrementing `spoilerResetVersion` strictly on `true -> false` edges), set `data-window-blurred="true"` on the root container across AuthScreen/LockScreen/workspace, pause `ChatHeader` and `MessageTimeline` intervals while unfocused, and add `[data-window-blurred="true"]` `animation-play-state: paused !important` rules in `src/styles/globals.css` and `src/App.tsx`

**Checkpoint**: User Story 3 is independently functional with `< 400 ms` offline-resilient unlock, `>= 25%` smaller startup JS, `0` idle DPAPI writes, and paused animations under full-viewport privacy blur.

---

## Phase 6: User Story 4 - Storm-Free Live Messaging, Fast Unread Sidebar & Smooth Media Playback (Priority: P2)

**Goal**: Eliminate live-burst unread rescan storms and self-sent summary reloads, coalesce read receipts, cache verified sidebar previews/topics/epochs, serve zero-copy `Arc<Zeroizing<Vec<u8>>>` single-flight media/avatars, and support RFC 9110 HTTP `Range` (`206`) video scrubbing with mid-stream session-lock fail-closed gating.

**Independent Test**: Receive a burst of 15 messages in an unselected group chat (`0` 50–500 message unread rescans) and 15 read receipts in an active chat (coalesced update); send a message in an active chat (`0` redundant summary refetches); scrub a 30 MB encrypted video smoothly (`206 Partial Content`, `0` full-buffer clones under lock, concurrent misses deduplicated); lock mid-stream and confirm immediate `403 Forbidden` and full cache zeroization.

### Tests for User Story 4

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T030 [P] [US4] Write Rust integration and adversarial tests in `src-tauri/tests/performance_security.rs` verifying: `DecryptedMediaCache` and `AvatarCache` return shared `Arc<Zeroizing<Vec<u8>>>` (pointer equality via `Arc::ptr_eq`, zero full-buffer clones under lock), coalesce concurrent misses via single-flight into 1 fetch/decrypt, and wipe/zeroize on lock, sign-out, group leave, and expiry; `privatetalk-media://` serves valid RFC 9110 `Range` headers (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) as `206 Partial Content` with `Accept-Ranges: bytes`, `Content-Range`, `Content-Length`, and `Cache-Control: no-store`, rejects invalid/out-of-bounds ranges with `416`, and returns `403 Forbidden` (empty body) when session locks before or mid-fetch; `conversation_list_core` reuses cached previews/topics, batches historical epochs upfront, and scans unread mentions ONLY for `is_group && alert_mode == MentionsOnly` capped at `effective_unread.min(200)`; live peer messages update `unread_attention` incrementally with `0` multi-page rescans; self edit/remove echoes are suppressed; `message_reads` bursts coalesce into `realtime:read_receipts_batch`; expiry-consistent `rpc_get_unread_counts` / `rpc_get_latest_messages_for_user` / `count_unread_messages_after` exclude expired messages
- [X] T031 [P] [US4] Write Vitest unit tests in `src/hooks/useRealtimeEvents.test.ts` verifying: `realtime:read_receipts_batch` updates multiple messages in a single `setMessages` transition; already-reconciled self-sent `message_upsert` returns identical array references (no redundant sidebar/timeline redraw); group leave/removal and `realtime:messages_expired` prune `typingByConv`, `savedBookmarks`, `messageToasts`, `replyingTo`, and conversation view caches

### Implementation for User Story 4

- [X] T032 [US4] Refactor `DecryptedMediaCache` in `src-tauri/src/state/media_cache.rs` and `AvatarCache` in `src-tauri/src/state/mod.rs` to store `Arc<Zeroizing<Vec<u8>>>` and add `tokio::sync::watch` single-flight miss deduplication tables; remove redundant `list_conversation_members` network query on cache miss in `load_verified_media_bytes` in `src-tauri/src/commands/messages/media.rs` and wire single-flight into `load_verified_avatar_bytes` in `src-tauri/src/commands/mod.rs`
- [X] T033 [US4] Implement RFC 9110 single byte-range parsing (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`; `206 Partial Content` + `Content-Range` + `Accept-Ranges: bytes` + `Content-Length` + `Cache-Control: no-store`; `416 Range Not Satisfiable` on invalid/out-of-bounds range) and lightweight entry + pre-respond `is_session_unlocked()` fail-closed `403 Forbidden` gating in `privatetalk-media://` in `src-tauri/src/lib.rs`
- [X] T034 [US4] Wire `ConversationSummaryCache` (`meta`, `previews`, `topics`, `unread_attention`) into `src-tauri/src/commands/conversations.rs`: gather all epochs across `current_epoch`, `latest_msg.epoch`, and `topic_epoch` upfront before Wave 3's batched `list_member_keys_for_conversations`, gather `topic_updated_by` into batched `get_profiles_cached`, reuse verified cached previews/topics when revision matches, restrict `scan_unread_attention_message_ids` strictly to `is_group && alert_mode == MentionsOnly && effective_unread > 0` capped at `(effective_unread as usize).min(200)` with `futures_util::stream::iter(...).buffer_unordered(4)`, and invalidate/evict in `purge_local_conversation_state`, `conversation_mark_all_read_core`, and group mutation commands
- [X] T035 [US4] Update `src-tauri/src/commands/realtime.rs` to suppress self edit/remove echoes via `recent_sent_ids`, pass `is_new_insert = true` to `fetch_and_decrypt_single_message` on `messages` `INSERT`, update `ConversationSummaryCache` previews and `unread_attention` incrementally on peer live messages without triggering `build_conversation_dto_with_unread` 50–500 message scans, and buffer incoming `message_reads` per `conversation_id` over a 75 ms window before emitting `realtime:read_receipts_batch`
- [X] T036 [P] [US4] Add `onReadReceiptsBatch` in `src/lib/tauri-client.ts`, apply batched read receipts in one `setMessages` pass and short-circuit no-op `message_upsert` / `applyMessageUpsertToConversations` updates in `src/hooks/useRealtimeEvents.ts` and `src/lib/timeline.ts`, and close remaining lock/group-leave/expiry cleanup gaps (`typingByConv`, `savedBookmarks`, `messageToasts`, `replyingTo`, `mutedConversationIds`, `lightboxMessageId`) in `src/App.tsx`

**Checkpoint**: User Story 4 is independently functional with storm-free realtime updates, cached sidebar summaries, zero-copy single-flight media, and fail-closed `206` video range streaming.

---

## Phase 7: Polish & Cross-Cutting Verification

**Purpose**: Sync master repository contracts per `AGENTS.md` and run full end-to-end automated and manual validation gates.

- [X] T037 [P] Sync new/modified IPC commands (`attachment_stage_pasted_bytes`, `attachment_discard_staged_paste`, `message_remove_batch`, hydrated auth flows, `width`/`height` DTO fields), events (`realtime:read_receipts_batch`, `session:profile_updated`), and `privatetalk-media://` Range contract into `specs/001-private-talk-chat/contracts/tauri-ipc.md`, and sync migration `0014_performance_indexes_and_batch_ops.sql` into `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`
- [ ] T038 Run full verification gates (`npm run build` confirming `>= 25%` initial entry JS reduction, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml`) and validate every scenario in `specs/017-enhance-app-performance/quickstart.md` confirming zero security/functional regressions

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — starts immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 — **BLOCKS** all user stories (`US1`–`US4`).
- **Phases 3–6 (User Stories 1–4)**: All depend strictly on Phase 2 completion; each user story is independently testable and can run sequentially in priority order (`US1` → `US2` → `US3` → `US4`) or in parallel across separate files.
- **Phase 7 (Polish)**: Depends on all completed user stories.

### User Story Dependencies

- **US1 (P1 🎯 MVP)**: Independent after Phase 2.
- **US2 (P1)**: Independent after Phase 2 (`T018`–`T020` Rust and `T021`–`T023` frontend touch distinct modules from US1 except `MessageBubble.tsx`, `useConversationMessages.ts`, and `App.tsx`, which merge cleanly if run sequentially).
- **US3 (P1)**: Independent after Phase 2 (`auth.rs`, `preferences.rs`, `outbox.rs`, lazy imports, and focus-loss blur).
- **US4 (P2)**: Independent after Phase 2 (`media_cache.rs`, `lib.rs` protocol handler, `conversations.rs`, `realtime.rs`, `useRealtimeEvents.ts`).

### Within Each User Story

1. Write failing Rust + Vitest tests first (`[P]` tasks).
2. Implement Rust core/IPC changes before wiring frontend IPC consumers.
3. Verify story checkpoint tests pass before proceeding to the next story.

---

## Parallel Execution Examples

### Phase 2 (Foundational)

```text
# Parallel once T001 completes:
- T003: src-tauri/src/crypto/aead.rs (AttachmentMetadata width/height + fail-closed check)
- T004: src-tauri/src/platform/dpapi.rs (OutboxEntry width/height)
- T005: src-tauri/src/state/{mod.rs,media_cache.rs} + commands/mod.rs (RAM caches + dirty DPAPI helper)
- T006: src-tauri/src/commands/dto.rs + src/lib/types.ts (DTO sync)
- T007: supabase/migrations/0014_performance_indexes_and_batch_ops.sql (SQL indexes + RPCs)
# Then T008 (postgrest clients + LocalLoopbackStore parity)
```

### Phase 3 (User Story 1 — MVP)

```text
# Parallel test authoring:
- T009: src-tauri/tests/performance_security.rs (Rust dimensions + wave + new-insert tests)
- T010: src/hooks/useConversationMessages.test.ts + MessageTimeline.test.tsx (frontend cache/flash/aspect tests)

# Parallel frontend styling/media while Rust T011-T012 run:
- T013: src/styles/globals.css + src/components/chat/MessageBubble.tsx (containment + live-only animation)
- T014: src/components/chat/MediaViewer.tsx + avatars (aspect-ratio boxes + decoding="async")
```

### Phase 4 (User Story 2)

```text
# Parallel after T016-T017 failing tests:
- T018 + T019: binary paste staging + message_remove_batch + cached typing_set_status
- T020: reactions.rs + polls.rs + bookmarks.rs reload/N+1 elimination
- T021: src/lib/tauri-client.ts + composer.ts + MessageComposer.tsx (rAF resize + binary paste)
```

### Phase 5 (User Story 3)

```text
# Parallel after T024-T025 failing tests:
- T026 + T027: zero idle DPAPI writes + non-blocking unlock/restore + hydrated login/recovery
- T028: React.lazy secondary chunks + remove redundant authRestoreSession
- T029: focus-loss deduplication + animation pause + session:profile_updated
```

### Phase 6 (User Story 4)

```text
# Parallel after T030-T031 failing tests:
- T032 + T033: Arc<Zeroizing<Vec<u8>>> single-flight caches + privatetalk-media:// Range & lock gate
- T034 + T035: ConversationSummaryCache sidebar + realtime coalescing & incremental attention
- T036: frontend realtime:read_receipts_batch + no-op upsert + cleanup gaps
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (Setup) and Phase 2 (Foundational).
2. Complete Phase 3 (User Story 1 — `T009`..`T015`).
3. **STOP and VALIDATE**: Run `npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`, and Scenario A in `quickstart.md` (instant `< 50 ms` switching, zero stale flash, `<= 3` waves, `0 px` media jump).

### Incremental Delivery

1. Phase 1 + Phase 2 → Foundation ready.
2. Phase 3 (`US1`) → Instant switching & stable media timelines (MVP).
3. Phase 4 (`US2`) → Crisp typing, zero-base64 large paste, optimistic reactions/polls/bookmarks, batch delete.
4. Phase 5 (`US3`) → `< 400 ms` offline-safe unlock, lazy startup chunks, `0` idle DPAPI writes, paused blur animations.
5. Phase 6 (`US4`) → Storm-free realtime bursts, cached sidebar summaries, zero-copy `206` video streaming.
6. Phase 7 (Polish) → Master contract sync (`specs/001-private-talk-chat/contracts/`) + full `quickstart.md` verification.


---

## Phase 8: Convergence

- [X] T039 Stop `resolve_typing_is_self_note` in `src-tauri/src/commands/messages/mod.rs` from caching `ConversationMeta` with empty `member_ids` (or require non-empty `member_ids` in `resolve_conversation_meta`) so typing in an uncached group never zeroes group poll votes per FR-008/FR-009 (contradicts)
- [X] T040 Invalidate `conversation_summary_cache.remove_conversation(cid)` in `src-tauri/src/commands/realtime.rs` on `conversations` and `conversation_members` realtime events before calling `load_conversation_dto` so cached `member_ids`/`host_id` never go stale per FR-001/FR-015 (partial)
- [X] T041 Align `ReadReceiptsBatchPayload` field name (`receipts` vs `updates`) across `src-tauri/src/commands/dto.rs`, `src-tauri/src/commands/realtime.rs`, `src/lib/types.ts`, `src/lib/tauri-client.ts`, and `specs/017-enhance-app-performance/contracts/tauri-ipc.md` and emit the typed DTO directly per FR-014 (contradicts)
- [X] T042 Remove duplicate `connect_realtime_for_session` call in `spawn_post_unlock_housekeeping` (or reconnect only on JWT refresh) and defer synchronous `reconcile_expired_timed_mutes` out of `auth_unlock_session_core` in `src-tauri/src/commands/auth.rs` per FR-010/FR-012 (partial)
- [X] T043 Switch remaining session mutators (`message_mark_seen_core`, `conversation_mark_all_read_core`, `outbox_retry_core`, `outbox_cancel_core`, `purge_local_conversation_state`, `presence_set_status_with_expiry_core`, `preferences.rs`) to `mutate_session_if_dirty` and replace `state.active_session()` full clones in the 2 s idle loop (`reconcile_expired_timed_mutes`, `reconcile_expired_status`, `evict_local_expired_caches`) with lightweight read-only checks per FR-012/SC-004 (partial)
- [X] T044 Probe `<video>` `loadedmetadata` (`videoWidth`/`videoHeight`, `1..=16384`) when staging video files in `src/components/chat/MessageComposer.tsx` and `src/lib/composer.ts` so newly sent videos include verified aspect dimensions per FR-005 (partial)
- [X] T045 Restrict `build_conversation_dto_with_unread` attention scan to `conv.is_group && alert_mode == ConversationAlertMode::MentionsOnly`, replace `list_conversations_for_user` in `conversation_add_group_member_core` and `rotate_epoch_and_remove` with `get_conversation_by_id` in `src-tauri/src/commands/conversations.rs`, preserve `payload_digest` in `apply_live_message_to_summary_cache` in `src-tauri/src/commands/realtime.rs`, and call `clear_unread_attention(cid)` in `message_mark_seen_core` in `src-tauri/src/commands/messages/mod.rs` per FR-014/FR-015 (partial)
- [X] T046 Stabilize `Sidebar` props/JSX in `src/App.tsx` and `useMemo` contact sorting in `src/components/layout/Sidebar.tsx`, short-circuit unchanged `syncPinnedMessage` in `src/lib/timeline.ts`, align `handleLeaveGroup` UI cleanup with `handleConversationRemoved`, and prune `messageToasts` (without unconditional full refresh) in `onMessagesExpired` in `src/App.tsx` per FR-006/FR-018 (partial)
- [X] T047 Add missing adversarial and render-isolation tests in `src-tauri/tests/performance_security.rs` (cross-conversation/mixed-batch/empty `message_remove_batch`, 16-entry `StagedPasteCache` eviction, `outbox_flush_inner` RAM-only `Sending` + 1 DPAPI commit, 75 ms `message_reads` batching, cached-topic/`200`-cap/DM-skip/`auth_logout_core`/`evict_expired`/expiry-consistent RPCs) and Vitest (`MessageTimeline.test.tsx`, `VaultInspector.test.tsx`, `performance-ui.test.tsx` render counts, single timer, rollback/batch delete, root `data-window-blurred`, `session:profile_updated`) per Constitution V (partial)
- [ ] T048 Add deterministic `.then_with(|| b.id.cmp(&a.id))` tie-breaker to `LocalLoopbackStore::list_conversations_for_user` in `src-tauri/src/supabase/postgrest/conversations.rs` and complete manual Scenario A–D checks in `specs/017-enhance-app-performance/quickstart.md` (T038) per FR-017/SC-001..SC-008 (partial)
