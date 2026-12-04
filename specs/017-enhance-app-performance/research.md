# Phase 0 Research: Smooth & Fast Application Performance Enhancement

**Feature**: `017-enhance-app-performance` | **Date**: 2026-12-04

This document records the root-cause findings from auditing Bloop's frontend (`src/`), Rust core (`src-tauri/src/`), and Supabase schema (`supabase/migrations/`), along with the minimal, security-preserving design decisions resolving every technical unknown.

---

## 1. Zero-Dependency & Minimal Attack Surface Posture

- **Decision**: Implement all 18 functional requirements (`FR-001` through `FR-018`) with **0 new Rust crates**, **0 new npm packages**, **0 CSP edits** (`src-tauri/tauri.conf.json`), and **0 Tauri capability edits** (`src-tauri/capabilities/default.json`).
- **Rationale**: Every required capability already exists in the installed stack (`tokio::try_join!`, `tokio::sync::watch`, `futures_util::future::try_join_all`, `lru`, `zeroize`, `tauri::ipc::Request` raw binary body, `React.lazy`/`Suspense`, `React.memo`, Vite dynamic chunks, and PostgreSQL B-tree indexes / `SECURITY DEFINER` RPCs). Keeping dependencies unchanged upholds Constitution Principle I (Simplicity & Minimal Attack Surface) and avoids supply-chain audit churn.
- **Alternatives considered**:
  - Adding `rayon` for multi-threaded Argon2id lanes: rejected because single-threaded Argon2id (`64 MiB`, `t=3`) inside `spawn_blocking` already runs in ~80–150 ms in release builds. The observed 1–30 s unlock stall came from blocking network/DPAPI calls (`get_profile`, 4 sequential DPAPI writes, `reconcile_expired_messages_core`, `rpc_set_last_active_sharing`, `refresh_taskbar_badge().await`), not KDF latency. Deferring housekeeping hits SC-003 (`< 400 ms`) with zero new crates.
  - Adding `image` crate for media dimension probing: rejected because Bloop's inline allowlist is fixed (`PNG`, `JPEG`, `WEBP`, `GIF`, `MP4`, `WEBM`). Pure bounded header parsing for the four image formats takes ~60 lines of safe Rust with zero COM/WIC overhead and runs cross-platform in `cargo test`.
  - Adding `@tanstack/react-virtual` for message virtualization: rejected per Spec Assumptions — paginated 50-message pages with fixed `React.memo` boundaries, stable CSS containment, sized media aspect boxes, and lazy context menus achieve smooth 200+ message scrolling without breaking jump-to-message, search `<mark>` highlighting, or unread dividers.

---

## 2. Instant Conversation Switching, Stale-Flash Removal & Live-Only Animations (`FR-001`..`FR-003`)

- **Audit findings**:
  - `src/hooks/useConversationMessages.ts:43-44, 134-139` stores only the active conversation and only clears `messages`/`pinnedMessages` when `!user || !selectedConversationId`. Switching A -> B mounts `<MessageTimeline key="timeline-B">` (`src/App.tsx:1719`) populated with A's stale messages and renders A's `pinnedMessages` under B's header.
  - `src/components/chat/MessageBubble.tsx:530` unconditionally applies `animate-message-in` (`160ms`) to every mounted bubble, replaying entrance animations on initial load, pagination, and cache restore.
- **Decision**:
  - Keep a bounded RAM-only LRU `Map<string, ConversationViewSnapshot>` (max 15 conversations, latest page up to 50 messages + `pinnedMessages` + `hasMore`) inside `useConversationMessages.ts`. Never persist to `localStorage`/`sessionStorage`.
  - Use a monotonic `loadSeqRef` to discard superseded rapid A -> B -> C responses.
  - On switching to a cached conversation: synchronously hydrate `messages`, `pinnedMessages`, `hasMore`, and `loading = false` in the same render cycle (`< 50 ms`), then silently reconcile the latest page in the background.
  - On switching to an unvisited conversation: synchronously clear `messages = []`, `pinnedMessages = []`, and set `loading = true` before `messageLoadInitial` resolves.
  - Track newly sent or live-arrived message IDs in a transient `liveMessageIdsRef: Set<string>` for the active conversation; apply `animate-message-in` only when `isLiveArrival` is true.
  - Clear the entire cache synchronously on session lock/sign-out (`purgeSessionUiState`), evict single conversations on leave/removal (`handleLeaveGroup`/`handleConversationRemoved`), and evict expired message IDs across all cached conversations on `realtime:messages_expired`.
- **Alternatives considered**: Storing rendered timeline cache in Rust IPC (`AppState`): rejected because Rust already caches verified previews/descriptors/media and adding a duplicate serialized DTO mirror over IPC adds copy latency (> 5–15 ms) whereas a bounded in-memory React ref map switches in < 2 ms and still wipes synchronously on lock/sign-out/leave/expiry.

---

## 3. Parallel History Load Waves & Lean Live-Message Hydration (`FR-004`)

- **Audit findings**:
  - `message_load_initial_core` (`src-tauri/src/commands/messages/mod.rs:1247-1384`) executes up to 5–7 sequential network waves: Wave 1 (`list_messages` + `list_pinned_messages`) -> Wave 2 (profiles/reads/epochs/off-page pins) -> Wave 3b (off-page reply parents) -> Wave 4 (`hydrate_reactions_for_messages`, sequential!) -> Wave 5 (`list_conversations_for_user` fetching ALL user conversations -> `list_conversation_members` -> `hydrate_polls_for_messages`). `message_list_core` also re-fetches `list_pinned_messages` on every scroll-up pagination.
  - `fetch_and_decrypt_single_message` (`mod.rs:682-693` -> `decrypt_message_row`) runs an entirely sequential waterfall (`get_message` -> `resolve_pinned_map` -> `build_seen_map_for_messages` -> `get_profile_cached` -> `ensure_epoch_key` -> `resolve_reply_preview` -> `hydrate_reactions_for_message`), even on brand-new `INSERT` messages that cannot have pins, reads, or reactions yet.
  - `postgrest/messages.rs:1049` (`get_conversation_by_id`) deserializes `Vec<ConversationRow>` instead of `Vec<RemoteConversationDto>`, which breaks when `topic_*` bytea columns are non-null.
- **Decision**:
  - Fix `get_conversation_by_id` to deserialize `Vec<RemoteConversationDto>` -> `ConversationRow`.
  - Maintain a RAM-only `conversation_meta_cache: HashMap<Uuid, ConversationMeta>` (`is_group`, `is_self_note`, `host_id`, `member_ids`) populated from conversation list/load and cleared on lock/logout/leave, eliminating `list_conversations_for_user` inside message hydration and poll flows.
  - Collapse `message_load_initial_core` / `message_list_core` / `message_list_around_core` to **2 waves** (3 waves only when off-page reply parents exist):
    - **Wave 1 (`try_join!`)**: `list_messages` + (initial/around only: `list_pinned_messages`, skipped on scroll-up pagination) + cached/fallback `conversation_meta`.
    - **Wave 2 (`try_join!`)**: off-page pin rows + `get_profiles_cached` + `build_seen_map_for_messages` + `preload_conversation_epochs` + `list_reactions_for_messages` + (if `is_group`) `list_poll_votes_for_messages` + `list_poll_closures_for_messages`.
    - **Pass 1 Decryption**: offload to `tokio::task::spawn_blocking` when decrypting >= 16 messages.
    - **Wave 3 (conditional only)**: off-page reply parent rows + any missing profiles/epochs discovered in replies, reactions, or poll votes in one `try_join!`.
  - In `fetch_and_decrypt_single_message`: accept `is_new_insert: bool`. For new inserts, skip `resolve_pinned_map`, `build_seen_map_for_messages`, and `hydrate_reactions_for_message`; run `get_profile_cached` + `ensure_epoch_key` in parallel. For edits/updates, parallelize pins, reads, and reactions with `try_join!`.
- **Alternatives considered**: Fetching reactions/polls via a single custom SQL JSON aggregation RPC: rejected because PostgREST parallel `try_join!` over already-indexed tables requires zero complex SQL row-assembly duplication in `LocalLoopbackStore` and still hits <= 3 waves (SC-002).

---

## 4. Authenticated Media Dimensions & Stable Aspect Containers (`FR-005`)

- **Audit findings**:
  - `AttachmentMetadata` (`crypto/aead.rs:63-71`) and `MediaAttachmentDto` (`commands/dto.rs:174-183`, `src/lib/types.ts:110-119`) carry no `width` or `height`.
  - `MediaViewer.tsx:272-280, 333-338, 371-376` renders inline `<img>` and `<video>` with `w-full max-h-72` and no reserved aspect box, causing vertical scroll jumps after image decode or video metadata load.
- **Decision**:
  - Add optional `width: Option<u32>` and `height: Option<u32>` (`#[serde(default, skip_serializing_if = "Option::is_none")]`) to `AttachmentMetadata`, `OutboxEntry`, `MediaAttachmentDto`, `SharedMediaItemDto`, and `StagedFilePreviewDto`.
  - Authoritatively parse image dimensions in Rust (`extract_image_dimensions` supporting PNG IHDR, GIF header, WEBP VP8/VP8L/VP8X, JPEG SOF markers) during encrypt/staging; accept optional validated video dimensions `(1..=16384)` probed by frontend `<video>` metadata on stage.
  - Validate fail-closed inside `verify_and_decrypt_message`: if either `width` or `height` is `Some`, BOTH must be `Some`, each in `1..=16384`, and `attachment.mime_type` must be an inline image or video MIME type; otherwise return `DecryptionStatus::VerificationFailed`.
  - Render inline media containers in `MediaViewer.tsx` with explicit clamped CSS `aspect-ratio` (`width / height` bounded by bubble width & `max-h-72`) plus `decoding="async"` on images/avatars; fall back to a stable bounded `aspect-[4/3]` placeholder for legacy messages without stored dimensions.
- **Alternatives considered**: Storing dimensions unencrypted in SQL columns on `public.messages`: rejected under Constitution Principle II (zero server plaintext metadata leakage beyond what transport requires).

---

## 5. React Render Isolation, Layout Containment, Lazy Menus & Inspector Gating (`FR-006`, `FR-007`)

- **Audit findings**:
  - `src/styles/globals.css:150-158` toggles `.timeline-message-row` from `content-visibility: auto` to `visible` on `:hover`/`:focus-within`, forcing layout recalculation while moving the pointer across bubbles.
  - `App.tsx:199, 1107-1113` runs `setLastActiveTick` every 30 s at root; `useDrafts` updates root `drafts` every 250 ms; `typingByConv` updates root on any conversation's typing event; `onLastActiveMap` clones `contacts`/`conversations` even when unchanged; inline callbacks in `App.tsx` and `MessageTimeline.tsx:374-376` defeat `React.memo` on `MessageTimeline`, `MessageBubble`, and `Sidebar`.
  - `MessageBubble.tsx:366-472` constructs `menuItems` (~10 JSX items) on every render of every bubble; `MessageBubble.tsx:213-218` creates one `15_000 ms` `setInterval` per expiring message.
  - `VaultInspector` (`App.tsx:1545`, `VaultInspector.tsx:141-282, 916-927`) stays mounted while closed (running regex URL link scans over all messages on every update), refetches `conversationListSharedItems` on every `messages.length` change (even plain text), and renders `{content}` twice in the DOM for responsive breakpoints.
- **Decision**:
  - Replace the hover `content-visibility` toggle with stable `contain: layout style;` on `.timeline-message-row` and drop per-row `backdrop-blur-xs` on removed bubbles.
  - Stabilize props/callbacks (`useCallback`, pass `message.id` from `MessageBubble` rather than inline closure), extract `React.memo` `SidebarRow`, memoize sidebar filter/sort passes, remove global `lastActiveTick` from `App.tsx` (move to `ChatHeader` only), pass referentially stable `activeTypingUsers` slice, and short-circuit `onLastActiveMap` when values are unchanged.
  - Construct `menuItems` lazily only when `menuPos !== null`.
  - Replace per-bubble expiry intervals with one coordinated 15 s timer in `MessageTimeline` (active only when >= 1 message has `expires_at` and window is focused), passing `expiryNowMs={m.expires_at ? expiryNowMs : 0}` so non-expiring bubbles keep prop equality.
  - Conditionally mount `VaultInspector` only when `inspectorOpen === true`, render `{content}` once via a single `matchMedia("(min-width: 1120px)")` branch, key `conversationListSharedItems` reloads on a memoized `sharedMediaRevision` (tracking only messages with attachments or links), and compute `galleryItems` only when `lightboxMessageId !== null`.
- **Alternatives considered**: Introducing Zustand/Jotai state stores to split `App.tsx` state: rejected under Ponytail & Zero-Dependency rules — fixing the broken `React.memo` boundaries, scoping the 30 s tick, and conditionally mounting `VaultInspector` removes > 95% of redundant renders with zero new dependencies.

---

## 6. Composer Resize, Zero-Base64 Paste Pipeline & Typing Broadcast (`FR-008`)

- **Audit findings**:
  - `MessageComposer.tsx:396-405` and `MessageBubble.tsx:196-205` trigger synchronous layout reflow (`height="auto"` -> read `scrollHeight` -> write `height`) on every keystroke.
  - `MessageComposer.tsx:411-466` reads pasted files up to 50 MB and synchronously base64-encodes them on the JS main thread (`encodeBytesToBase64`), sends a ~67 MB JSON string over IPC, which Rust decodes into `outbox_pasted_blobs`, re-encodes back to base64 in `outbox_flush_inner` (`outbox.rs:533-537`), and decodes a second time in `message_send_with_options_core` (`messages/mod.rs:1730-1734`).
  - `typing_set_status` (`messages/mod.rs:2755-2758`) executes a blocking `get_conversation_by_id` PostgREST HTTP query on every call solely to detect Note-to-Self.
- **Decision**:
  - Coalesce textarea height measurements into a single `requestAnimationFrame` callback with cached `lastHeightRef` to avoid per-keystroke synchronous reflows.
  - Add RAM-only raw-binary paste staging via Tauri v2 `tauri::ipc::Request` (`InvokeBody::Raw(Vec<u8>)`):
    - `attachment_stage_pasted_bytes` receives raw `ArrayBuffer` bytes + `x-file-name` / `x-mime-type` headers, stores `Zeroizing<Vec<u8>>` in a bounded RAM-only `StagedPasteCache` (max 16 entries / 150 MiB, wiped on lock/sign-out/discard/send, **zero disk temp files**), extracts dimensions in `spawn_blocking`, and returns `{ paste_id, mime_type, size_bytes, width, height, preview_data_url }`.
    - `attachment_discard_staged_paste(paste_id)` releases unused RAM immediately.
    - `outbox_enqueue_batch` and `message_send` accept `pasted_blob_id: Option<String>` (moving the `Zeroizing<Vec<u8>>` directly from `StagedPasteCache` into `outbox_pasted_blobs` and straight into `message_send_with_options_core` as raw bytes — **0 base64 encodes on JS or Rust!**). Legacy `pasted: Option<PastedAttachmentInput>` remains accepted for backward compatibility with existing tests.
  - Resolve `is_self_note` in `typing_set_status` from RAM `conversation_meta_cache` (1 fallback query on cache miss only), and track `isTypingSentRef` in `MessageComposer.tsx` so empty edits don't repeat `false` broadcasts.
- **Alternatives considered**: Writing pasted blobs to `%TEMP%` and passing file paths: **strictly rejected** under Constitution Principle III (no unencrypted temporary files on disk).

---

## 7. Optimistic Quick Actions, Batched Bookmarks & Atomic Bulk Delete (`FR-009`)

- **Audit findings**:
  - `message_toggle_reaction_core` calls `list_conversation_members` redundantly, fetches/decrypts all reactions, writes the mutation, then calls `hydrate_reactions_for_message` a 2nd time (and realtime echo calls it a 3rd time).
  - `poll_vote_core` / `poll_close_core` call `list_conversations_for_user` (ALL conversations!), hydrate all votes twice, and realtime echo hydrates a 3rd time.
  - `bookmark_list_core` loops sequentially over **every** conversation (even those with 0 bookmarks) calling `list_conversation_members`, then loops sequentially per conversation calling `preload_conversation_epochs`. Frontend `App.tsx:1740` calls `bookmarkList()` on every toggle even when the Saved tab is closed.
  - Multi-delete (`MessageTimeline.tsx:489-499`) runs N sequential `message_remove` IPCs, each doing an unconditional DPAPI write.
- **Decision**:
  - Reactions: apply optimistic update in frontend (with rollback on error); in Rust, drop `list_conversation_members`, compute updated `Vec<ReactionSummaryDto>` directly from the already-decrypted reaction list + local mutation (skipping the 2nd fetch/decrypt pass), and deduplicate the immediate self realtime echo.
  - Polls: apply optimistic vote update in frontend (with rollback on error); in Rust, use `conversation_meta_cache` / `get_conversation_by_id`, check closure status via `list_poll_closures_for_messages` alone before writing, and hydrate once after write; remove redundant `refreshContactsAndConversations()` after `pollCreate` and group mutations where the IPC returns the updated `ConversationDto`.
  - Bookmarks: in Rust `bookmark_list_core`, filter to bookmarked `conversation_id`s first, batch `list_conversation_members_for_conversations` + `list_member_keys_for_conversations` in single calls; in frontend, update `bookmarkedMessageIds` optimistically and refresh `savedBookmarks` only when the Saved view is active.
  - Bulk delete: add `remove_sent_messages_batch(p_conversation_id, p_message_ids)` SQL RPC (capped at 100 IDs) + `message_remove_batch` Tauri command + single dirty-checked DPAPI bookmark prune + parallel storage deletes.
- **Alternatives considered**: Client-side `Promise.all` over N `message_remove` calls: rejected because N concurrent RPCs still contend on `session_file_lock` for N DPAPI writes and issue N PostgREST round trips.

---

## 8. Non-Blocking Unlock/Restore, Lazy Chunks & Idle Zero-Write DPAPI (`FR-010`..`FR-013`)

- **Audit findings**:
  - `auth_unlock_session_core` performs 4 sequential DPAPI writes + blocking `get_profile` + `reconcile_expired_messages_core` + `rpc_set_last_active_sharing` + `refresh_taskbar_badge().await` before returning. `auth_restore_session_state_core` has the same blocking chain. `auth_recover_account_core` runs Argon2id twice by calling `auth_login_core`. `App.tsx:1337-1379` runs a redundant `authRestoreSession()` after login and recovery.
  - `App.tsx` statically imports all 12 modals/drawers/inspectors and `EmojiPickerPopover` + `emoji-catalog.ts` (`0` `React.lazy` calls, no Vite chunk splitting).
  - `src-tauri/src/lib.rs:182-260` calls `reconcile_expired_timed_mutes` and `reconcile_expired_status` every 2 seconds; both call `AppState::mutate_session_for_user`, which unconditionally serializes, encrypts via `CryptProtectData`, and atomically swaps `session.dpapi` even when zero fields changed (**~300 DPAPI disk writes / 5 min while idle**). Outbox flush writes DPAPI 3 times per message (including transient `OutboxStatus::Sending`).
  - Focus loss (`App.tsx:536-574`) fires `blur` + `visibilitychange` + `window:focus_changed` redundantly and leaves infinite CSS animations (`typing-dot-*`, `animate-spin`) and JS timers running behind `backdrop-blur-2xl`.
- **Decision**:
  - **Fast unlock/restore**: after local Argon2id + DPAPI unwrap/load (using `spawn_blocking` for nicknames/emoji prefs and <= 1 DPAPI save on unlock), return `SessionRestoreDto` immediately from locally protected `cached_profile_dto`. Spawn background `post_unlock_housekeeping` (profile refresh emitting `session:profile_updated` only on delta, JWT refresh, expiry sweep, `rpc_set_last_active_sharing`, realtime connect, outbox flush, taskbar badge). On network failure, log safely without locking or corrupting state.
  - **Hydrated login/recovery**: return full `SessionRestoreDto` directly from `auth_login` and `auth_recover_account`, removing the redundant frontend `authRestoreSession()` call and eliminating `auth_recover_account`'s double Argon2id pass.
  - **Lazy chunks**: `React.lazy` + `Suspense` for `ProfileModal`, `VaultInspector`, `MediaLightbox`, `GroupManageDrawer`, `QuickSwitcherModal`, `MessageSearchBar`, `PollCreatorModal`, `ContactNicknameModal`, `ForwardMessageModal`, `KeyboardShortcutsModal`, `EmojiPickerPopover` (isolating `emoji-catalog.ts`), `AuthScreen`, and `LockScreen`.
  - **Dirty-tracked DPAPI**: update `mutate_session_for_user` (or introduce `mutate_session_if_dirty`) to take `FnOnce(&mut DpapiProtectedSession) -> bool`; skip `save_session_to_path` whenever `false`. Pre-check `has_expired_timed_mutes` / `has_expired_status` under the read mutex before spawning `spawn_blocking`, and replace `active_session()` full clones in the 2 s loop with `unlocked_user_id() -> Option<Uuid>`. Keep `OutboxStatus::Sending` RAM-only and flush DPAPI once per outbox drain batch.
  - **Focus-loss blur**: track `wasFocusedRef` so `spoilerResetVersion` increments only on `true -> false` edges; set `data-window-blurred="true"` on the root container to apply `animation-play-state: paused !important` to decorative animations and pause relative-time/expiry intervals while blurred.
- **Alternatives considered**: Debouncing DPAPI writes on a background timer (write-back cache): rejected because crash/power-loss could drop freshly rotated group epoch keys or queued outbox items. Immediate write-through **only when dirty** guarantees durability with `0` idle writes (SC-004).

---

## 9. Storm-Free Realtime, Incremental Sidebar Cache & Conditional Mention Scans (`FR-014`, `FR-015`)

- **Audit findings**:
  - `conversation_list_core` (`conversations.rs:510-698`) runs `scan_unread_attention_message_ids` sequentially on EVERY unread non-self conversation with `clamp(50, 500)` — forcing a 50-message fetch + decrypt even for 1 unread message in a DM or `All` alert-mode group. It also fetches only `c.current_epoch` in Wave 3, falling back to sequential `ensure_epoch_key` + DPAPI writes when `latest_msg.epoch` or `topic_epoch` differs.
  - Live `messages` `DELETE` and `conversations` realtime events trigger `build_conversation_dto_with_unread`, re-running the 50–500 message scan on every event.
  - `realtime:message_read` emits one Tauri IPC event per row, triggering N React timeline clones when a peer marks N messages read.
  - Self-sent edits/removals are not suppressed in `realtime.rs:411-422`.
- **Decision**:
  - Add a bounded RAM-only `ConversationSummaryCache` on `AppState` (cleared on lock, sign-out, group leave, expiry):
    - `previews: HashMap<Uuid, CachedPreview>` keyed by `(message_id, edited_at, is_removed)` so unchanged latest-message previews skip decryption.
    - `topics: HashMap<Uuid, CachedTopic>` keyed by `(topic_updated_at, topic_epoch)` so unchanged group topics skip decryption.
    - `meta: HashMap<Uuid, ConversationMeta>` (`is_group`, `is_self_note`, `host_id`, `member_ids`).
    - `unread_attention: HashMap<Uuid, HashSet<Uuid>>` incrementally updated from each single verified live peer message in unselected `is_group && alert_mode == MentionsOnly` conversations — **0 multi-page unread scans on live message bursts** (SC-006).
  - In `conversation_list_core`: gather all epochs needed for `current_epoch`, `latest_msg.epoch`, and `topic_epoch` before Wave 3's batched `list_member_keys_for_conversations` call; gather `topic_updated_by` into batched `get_profiles_cached`; run `scan_unread_attention_message_ids` **only** for `is_group && alert_mode == MentionsOnly && effective_unread > 0`, capped at `effective_unread.min(200)` (no 50-message floor!), with bounded concurrency (`buffer_unordered(4)`).
  - Extend `recent_sent_ids` suppression in `realtime.rs` to cover self edits and removals, and make frontend `onMessageUpsert` a referential no-op when a message revision is already applied.
  - Coalesce incoming `message_reads` events in Rust over a 75 ms per-conversation buffer and emit `realtime:read_receipts_batch`, applying all updates in one `setMessages` pass.
- **Alternatives considered**: Removing mention-specific unread tracking altogether: rejected because `MentionsOnly` group alert indicators are a required existing feature; scoping scans strictly to `is_group && MentionsOnly` and updating incrementally on live messages preserves exact UX while removing > 95% of background scan work.

---

## 10. Zero-Copy Shared Media Cache, Single-Flight Misses & HTTP `Range` Seeking (`FR-016`)

- **Audit findings**:
  - `DecryptedMediaCache::get` (`state/media_cache.rs:190-194`) clones `Zeroizing<Vec<u8>>` (up to 50 MB) while holding the cache mutex; `lib.rs:121, 342` copies again via `.to_vec()` (2 copies per hit, 3 per miss). `AvatarCache::get` also clones under lock.
  - Concurrent cache misses for the same media/avatar download and decrypt N times in parallel.
  - `privatetalk-media://` (`lib.rs:75-127, 311-350`) ignores HTTP `Range` headers, always returning `200 OK` with full bytes; also clones the full `DpapiProtectedSession` on every URI check and does not re-check lock state immediately before `responder.respond(...)` after async fetch.
- **Decision**:
  - Wrap cached buffers in `Arc<Zeroizing<Vec<u8>>>` for both `MediaCacheEntry` and `AvatarCacheEntry`. Mutex-held `get()` clones only an `Arc` pointer (0 buffer copies under lock). On eviction/clear/final drop, `Zeroizing` zeros the memory.
  - Add a ~25-line single-flight table (`Mutex<HashMap<String, watch::Receiver<Option<Result<Entry, String>>>>>`) inside `DecryptedMediaCache` and `AvatarCache` so concurrent misses share one download + SHA-256 + AEAD decrypt pass.
  - In `load_verified_media_bytes`, remove the redundant `list_conversation_members` query on cache miss (RLS on `chat-media` storage + authenticated epoch key verification already enforce membership fail-closed).
  - Implement RFC 9110 single byte-range parsing (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) in `privatetalk-media://`: emit `Accept-Ranges: bytes`, `Cache-Control: no-store`, `Content-Length`, and `206 Partial Content` + `Content-Range` copying only the requested byte range (or `416 Range Not Satisfiable` for invalid ranges).
  - Gate `privatetalk-media://` using lightweight `state.is_session_unlocked()` both on entry AND immediately before `responder.respond(...)` after any async download, returning `403 Forbidden` with an empty body if locked mid-request.
- **Alternatives considered**: Streaming chunks via custom disk-backed encrypted blob cache: rejected under Constitution Principle III and because RAM `Arc<Zeroizing<Vec<u8>>>` slicing already serves 206 byte ranges in microseconds with zero disk I/O.

---

## 11. SQL Indexing, Expiry-Consistent RPCs & Loopback Parity (`FR-017`)

- **Audit findings**:
  - `conversation_member_keys` has PK `(conversation_id, epoch, recipient_id)` with no index leading on `recipient_id`, forcing suboptimal scans on `recipient_id = auth.uid()` RLS & batched key fetches.
  - Child tables `message_reads`, `pinned_messages`, `message_reactions`, `poll_votes`, `poll_closures` have PKs leading on `conversation_id`, so `ON DELETE CASCADE` on `messages(id)` (`purge_expired_messages`) lacks a `message_id`-leading index.
  - Redundant prefix indexes exist: `idx_messages_conversation_created`, `idx_message_reactions_conv_msg`, `idx_poll_votes_conv_msg`.
  - `conversations` has no index on `(updated_at DESC, id)` and `list_conversations_for_user` relies on per-row `SECURITY DEFINER` RLS `is_conversation_member(id, auth.uid())`.
  - `get_unread_counts`, `get_latest_messages_for_user`, `mark_conversation_read_up_to`, and `mark_all_conversations_read` (and local loopback `rpc_get_unread_counts` / `count_unread_messages_after`) do **not** filter `expires_at IS NULL OR expires_at > now()`.
  - `postgrest/messages.rs` runs `.chunks(50)` loops sequentially instead of concurrently.
- **Decision**:
  - Add migration `supabase/migrations/0014_performance_indexes_and_batch_ops.sql`:
    - Create 7 targeted indexes (`conversation_member_keys(recipient_id, conversation_id, epoch)`, `message_id` indexes on the 5 child tables, `conversations(updated_at DESC, id)`), and drop the 3 redundant prefix indexes.
    - Add `list_conversations_for_user()` `SECURITY DEFINER` RPC joining `conversation_members` directly.
    - Add `remove_sent_messages_batch(p_conversation_id uuid, p_message_ids uuid[])` `SECURITY DEFINER` RPC (capped at 100 IDs, verifying sender ownership & membership atomically).
    - Update `get_unread_counts()`, `get_latest_messages_for_user()`, `mark_conversation_read_up_to(...)`, and `mark_all_conversations_read()` to consistently exclude expired messages (`expires_at IS NULL OR expires_at > now()`).
  - Mirror every RPC and expiry filter in `LocalLoopbackStore`, fix empty-group cleanup in `rpc_remove_or_leave_group_member` (`reactions`/`poll_votes`/`poll_closures`), and parallelize multi-chunk PostgREST fetches via `futures_util::future::try_join_all`.
- **Alternatives considered**: Partitioning `public.messages` by month: rejected as premature operational complexity for desktop chat scale (Ponytail rule — targeted B-tree indexes solve the exact full-scan hot paths cleanly).

---

## Dependency & Attack Surface Summary

| Category | Delta for `017-enhance-app-performance` |
| --- | --- |
| New Rust crates | **0** |
| New npm packages | **0** |
| CSP / Tauri capability edits | **0** |
| New SQL migrations | **1** (`0014_performance_indexes_and_batch_ops.sql`) |
| New Tauri IPC commands | **3** (`attachment_stage_pasted_bytes`, `attachment_discard_staged_paste`, `message_remove_batch`) |
| Modified Tauri IPC commands | **7** (`auth_login`, `auth_recover_account`, `auth_unlock_session`, `auth_restore_session`, `message_send`, `outbox_enqueue_batch`, `message_toggle_reaction` / `poll_vote` / `poll_close` internal optimization) |
| New Tauri IPC events | **2** (`realtime:read_receipts_batch`, `session:profile_updated`) |
| New disk files / temp files | **0** (all new caches are strictly RAM-only, bounded, zeroized on lock/sign-out/leave/expiry) |
