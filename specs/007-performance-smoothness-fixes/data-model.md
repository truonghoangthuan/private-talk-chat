# Data Model & State Architecture: Performance, Smoothness & Reliability Fixes

**Feature**: `007-performance-smoothness-fixes`  
**Date**: 2026-11-25

---

## 1. Rust In-Memory Caches & State (`src-tauri/src/state/`, `src-tauri/src/commands/mod.rs`)

### 1.1 `DecryptedMediaCache` (`src-tauri/src/state/media_cache.rs`)
- **Bounds**: Max `64` entries, max `150 MiB` (`150 * 1024 * 1024` bytes) total.
- **Key**: `"{conversation_id}/{message_id}"`.
- **Value**: `MediaCacheEntry { mime_type: String, bytes: Zeroizing<Vec<u8>> }`.
- **New Operation**:
  - `remove_conversation(&self, conversation_id: Uuid)`: Removes all entries whose key starts with `"{conversation_id}/"`, decrements `total_bytes` by each evicted entry's byte length, and zeroes memory on drop via `Zeroizing<Vec<u8>>`.
- **Lifecycle**:
  - Evicts individual message on `message_remove` / removed message decryption.
  - Evicts entire conversation immediately on `conversation_leave_group_core`.
  - Clears completely on `auth_logout_core` and `AuthRejected` session wipe.

### 1.2 `MediaDescriptorCache` (`src-tauri/src/state/media_cache.rs`)
- **Bounds**: Max `512` entries (`LruCache<String, MediaDescriptor>`).
- **Key**: `"{conversation_id}/{message_id}"`.
- **Value**: `MediaDescriptor { epoch: i32, media_object_path: String, attachment: AttachmentMetadata }`.
- **New Operation**:
  - `remove_conversation(&self, conversation_id: Uuid)`: Removes all descriptors whose key starts with `"{conversation_id}/"`.
- **Lifecycle**: Mirrors `DecryptedMediaCache` (per-message removal, per-conversation purge on group leave, full clear on sign-out).

### 1.3 `AvatarCache` (`src-tauri/src/state/mod.rs`)
- **Purpose**: Dedicated in-memory LRU cache for participant avatars, strictly separate from `DecryptedMediaCache` so avatars never crowd out decrypted chat attachments.
- **Bounds**: Max `64` entries AND max `32 MiB` (`32 * 1024 * 1024` bytes) total. Single entries exceeding `32 MiB` are rejected (upload validation enforces `<= 5 MB`).
- **Key**: Versioned storage object path `"{user_id}/avatar-{uuid}.{ext}"` (or legacy `"{user_id}/avatar.{ext}"` for pre-existing profiles).
- **Value**: `AvatarCacheEntry { mime_type: String, bytes: Vec<u8> }`.
- **Operations**:
  - `get(&self, avatar_path: &str) -> Option<AvatarCacheEntry>`
  - `insert(&self, avatar_path: String, mime_type: String, bytes: Vec<u8>)` (tracks exact `total_bytes`, pops LRU entries until `total_bytes + entry_size <= 32 MiB` and `len < 64`)
  - `invalidate(&self, avatar_path: &str)` (adjusts `total_bytes`)
  - `clear(&self)` (resets `total_bytes = 0`; invoked on `auth_logout_core` and `AuthRejected`)
  - `total_bytes(&self) -> usize`

### 1.4 `ProfileCache` (`src-tauri/src/state/mod.rs`)
- **Bounds**: Fixed-capacity `LruCache<Uuid, CachedProfile>` with `PROFILE_CACHE_CAP = 512` entries and `PROFILE_TTL = 300s`.
- **Behavior**: Replaces the previous unbounded `HashMap<Uuid, CachedProfile>`. Expired entries are lazily removed on `get` / `get_many`; LRU eviction enforces the 512-entry ceiling across long-running sessions.

### 1.5 `AppState` Coordination State (`src-tauri/src/commands/mod.rs`)
- `session_file_lock: Arc<Mutex<()>>`: Shared with `tokio::task::spawn_blocking` closures so DPAPI disk saves/deletes run off Tokio async worker threads while preserving post-logout anti-resurrection serialization.
- `recent_sent_ids: Mutex<LruCache<Uuid, Instant>>`: Bounded (cap `64`, TTL `15s`) cache of message IDs inserted by this client so self-echo Realtime `INSERT` events skip redundant decryption and taskbar queries.
- `badge_refresh_pending: Arc<AtomicBool>`: Single-flight coalescing flag for 150 ms debounced `refresh_taskbar_badge` runs.
- `pending_seen_batch: Arc<Mutex<HashSet<(Uuid, Uuid)>>>` + `seen_batch_scheduled: Arc<AtomicBool>`: 100 ms coalescing buffer for burst `message_reads` Realtime events.

### 1.6 `SupabaseClient` HTTP Configuration (`src-tauri/src/supabase/mod.rs`)
- `SupabaseTimeouts`:
  - `connect_timeout`: `10s` (default)
  - `control_timeout`: `30s` (default, standard Auth/PostgREST/avatar/delete requests)
  - `media_inactivity_timeout`: `60s` (default, `chat-media` upload/download no-progress limit)
  - `media_total_timeout`: `600s` (default, 10-minute hard total cap per `chat-media` transfer)
- Two pooled `reqwest::Client` fields: `http` (control) and `media_http` (large media transfers).

---

## 2. IPC & Frontend Entities (`src-tauri/src/commands/mod.rs`, `src/lib/types.ts`)

### 2.1 `InitialConversationLoadDto` (New composite return DTO for `message_load_initial`)
| Field | Rust Type | TypeScript Type | Purpose |
|-------|-----------|-----------------|---------|
| `messages` | `Vec<MessageDto>` | `MessageDto[]` | Initial page of verified/removed/failed messages with resolved reply previews and `seen_by`. |
| `pinned_messages` | `Vec<PinnedMessageDto>` | `PinnedMessageDto[]` | All verified pinned messages for the conversation, fetched without duplicating the `pinned_messages` query. |

### 2.2 `MessageDto` Frontend Extension (`src/lib/types.ts`)
- Adds optional client-only field `pending?: boolean` (never sent over IPC or persisted by Rust).
- **Optimistic Text Message Lifecycle**:
  1. **Submit (text-only, no attachment)**: Create local `MessageDto` with `id: "optimistic-<uuid>"`, `status: "verified"`, `pending: true`, `text: trimmed`, optional `reply_to` constructed from `replyingTo`, `seen_by: []`. Append to `messages`, clear composer + `replyingTo`.
  2. **Success**: Replace `"optimistic-<uuid>"` with the Rust-returned verified `MessageDto` (deduping if `realtime:message_upsert` arrived first with the real `id`).
  3. **Failure**: Remove `"optimistic-<uuid>"` from `messages`, restore `trimmed` text and `replyingTo` to `MessageComposer`, display error banner.
  4. **Attachment send**: Unchanged (no optimistic bubble; retains composer `sending` indicator).

### 2.3 Avatar Reference Format (`avatar_url`)
- **Previous**: `data:image/<type>;base64,<multi-MB payload>` embedded in every DTO.
- **New**: `privatetalk-media://localhost/avatar/<user_id>/<filename>` (~90 bytes).
- **Validation Rules**:
  - `user_id` MUST parse as a canonical `Uuid`.
  - `filename` MUST be non-empty, contain only `[A-Za-z0-9._-]`, contain no `..`, and end with `.png`, `.jpg`, `.jpeg`, or `.webp`.
  - Any path failing validation yields `None` when generating URLs and `400 Bad Request` when requested on `privatetalk-media://`.

### 2.4 Frontend Draft Entry (`src/hooks/useDrafts.ts`)
- Stored in `drafts: Record<string, string>` (React state for `Sidebar` `"Draft: ..."` previews) mirrored in `draftsRef.current` (synchronous read on conversation mount/switch).
- **State Transitions**:
  - Typing in `MessageComposer` -> updates local `text` immediately; schedules 250 ms debounce timer to call `flushDraft(conversationId, text)`.
  - Blur / Unmount / Conversation Switch -> cancels timer and synchronously calls `flushDraft(conversationId, latestText)`.
  - Send -> cancels timer and calls `flushDraft(conversationId, "")`.
  - Logout -> `clearDrafts()` resets both ref and state to `{}`.

### 2.5 Unread Counting State (`src/lib/conversations.ts`)
- `applyMessageUpsertToConversations(conversations, msg, currentUserId, selectedConversationId, countedMessageIds?)`:
  - `isLatestOrNewer = !target.latest_timestamp || msg.created_at >= target.latest_timestamp` -> controls `latest_preview` and `latest_timestamp` updates (edits of the latest message update preview).
  - `isStrictlyNewer = !target.latest_timestamp || msg.created_at > target.latest_timestamp`
  - `alreadyCounted = countedMessageIds?.has(msg.id) ?? false`
  - `shouldIncrementUnread = !msg.is_removed && !msg.is_edited && msg.sender_id !== currentUserId && msg.conversation_id !== selectedConversationId && !alreadyCounted && isStrictlyNewer`
  - Returns `{ next, found, incrementedUnread }` so caller records `msg.id` into a bounded `countedUnreadIds` set (e.g. cap 500) whenever `incrementedUnread` is true.

---

## 3. PostgreSQL Indexes (`supabase/migrations/0005_performance_indexes.sql`)

| Index Name | Table | Columns / Predicate | Purpose |
|------------|-------|---------------------|---------|
| `idx_conversation_members_user_conv` | `public.conversation_members` | `(user_id, conversation_id)` | Index-only lookup for `WHERE cm.user_id = caller_id` in `get_unread_counts()` and `list_conversations_for_user`. |
| `idx_messages_conv_active_unread` | `public.messages` | `(conversation_id, sender_id, id) WHERE NOT is_removed` | Eliminates scanning removed rows and enables index-only join in `get_unread_counts()`. |
| `idx_message_reads_user_conv_msg` | `public.message_reads` | `(user_id, conversation_id, message_id)` | Fast anti-join (`NOT EXISTS`) for caller's read receipts in `get_unread_counts()` and user-scoped read filtering. |
