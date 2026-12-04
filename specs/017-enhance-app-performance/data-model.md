# Phase 1 Data Model: Smooth & Fast Application Performance Enhancement

**Feature**: `017-enhance-app-performance` | **Date**: 2026-12-04

This document defines all cryptographic envelope extensions, database schema/index additions, dirty-tracked DPAPI persistence semantics, bounded RAM-only caches, and lifecycle/eviction state transitions introduced by `017-enhance-app-performance`.

---

## 1. Cryptographic Envelope Extensions (`src-tauri/src/crypto/aead.rs`)

### `AttachmentMetadata` (Authenticated inside `EncryptedMessageEnvelope`)

Extended with optional pixel dimensions using backward-compatible Serde defaults (`#[serde(default, skip_serializing_if = "Option::is_none")]`):

| Field | Type | Constraints & Validation |
| --- | --- | --- |
| `mime_type` | `String` | Existing allowlist (unchanged) |
| `file_name` | `String` | Existing filename rules (unchanged) |
| `size_bytes` | `u64` | Existing `<= 52_428_800` (50 MiB) |
| `media_nonce` | `String` | Existing 12-byte base64 nonce |
| `media_sha256` | `String` | Existing 32-byte hex SHA-256 of ciphertext |
| `is_spoiler` | `bool` | Existing (`true` only on inline image/video MIME) |
| `width` | `Option<u32>` | **New**: Verified display pixel width (`1..=16384`). Must be `Some` iff `height` is `Some`. Permitted ONLY when `is_inline_media_mime(&mime_type)` is true. |
| `height` | `Option<u32>` | **New**: Verified display pixel height (`1..=16384`). Must be `Some` iff `width` is `Some`. Permitted ONLY when `is_inline_media_mime(&mime_type)` is true. |

**Fail-Closed Rules in `verify_and_decrypt_message`**:
1. `width.is_some() != height.is_some()` -> `DecryptionStatus::VerificationFailed` (`text: None`, `attachment: None`).
2. `width == Some(0) || height == Some(0) || width > Some(16384) || height > Some(16384)` -> `DecryptionStatus::VerificationFailed`.
3. `(width.is_some() || height.is_some()) && !is_inline_media_mime(&mime_type)` -> `DecryptionStatus::VerificationFailed`.
4. Both `None` -> valid (backward-compatible legacy attachment; UI renders bounded fallback placeholder).

**Authoritative Dimension Extraction on Send**:
- For `image/png`, `image/jpeg`, `image/webp`, `image/gif`: Rust `extract_image_dimensions(bytes)` parses header bounds directly from verified image bytes (ignoring any client-supplied hint).
- For `video/mp4`, `video/webm`: optional client-probed `(width, height)` validated against `1..=16384` (dropped to `None` if invalid/zero).

---

## 2. Local DPAPI Storage (`src-tauri/src/platform/dpapi.rs`)

### `OutboxEntry` Extension

Adds backward-compatible optional fields (`#[serde(default)]`) so queued media retains dimensions across offline restarts:
- `attachment_width: Option<u32>`
- `attachment_height: Option<u32>`

### Dirty-Tracked Session Persistence (`AppState::mutate_session_if_dirty`)

- No new on-disk DPAPI files are created (`session.dpapi`, `nicknames-<uid>.dpapi`, `emoji-prefs-<uid>.dpapi`, `preferences.json` paths unchanged).
- `mutate_session_if_dirty<F>(&self, expected_user_id: Uuid, mutator: F) -> Result<Option<DpapiProtectedSession>, AppError>` where `F: FnOnce(&mut DpapiProtectedSession) -> bool`:
  - Returns `changed = false`: releases mutex immediately; performs **0** `CryptProtectData` calls and **0** atomic file writes.
  - Returns `changed = true`: persists atomically via `save_session_to_path` under `session_file_lock` inside `spawn_blocking`.
- **Transient Outbox Status**: `OutboxStatus::Sending` is tracked in RAM (`AppState::outbox_sending_ids: Mutex<HashSet<Uuid>>`) during `outbox_flush_inner` rather than written to `session.dpapi` per message. Durable transitions (`Queued` on enqueue, removal on delivery, `Failed` + `retry_count` on error) commit once per batch drain.

---

## 3. Bounded RAM-Only Caches (`src-tauri/src/state/` & `src/hooks/`)

All caches below are strictly RAM-only, bounded in entry count and/or byte size, never written to disk or `localStorage`, and deterministically wiped/zeroized on session lock, sign-out, auth rejection, group leave/removal, or message expiry.

### 3.1 `DecryptedMediaCache` (`src-tauri/src/state/media_cache.rs`)

- **Bounds**: `MAX_CACHE_ENTRIES = 64`, `MAX_CACHE_BYTES = 150 MiB` (unchanged).
- **`MediaCacheEntry`**:
  - `mime_type: String`
  - `bytes: Arc<Zeroizing<Vec<u8>>>` (**changed from `Zeroizing<Vec<u8>>`** — zero-copy `Arc::clone` under lock; zeroizes memory on final `Arc` drop)
  - `expires_at: Option<DateTime<Utc>>`
- **Single-Flight Table**:
  - `inflight: Mutex<HashMap<String, tokio::sync::watch::Receiver<Option<Result<MediaCacheEntry, String>>>>>`
  - Concurrent misses for the same `"{conversation_id}/{message_id}"` key share one download + SHA-256 + ChaCha20-Poly1305 decrypt pass.
  - Eviction/clear (`clear`, `remove`, `remove_conversation`, `evict_expired`) clears both LRU entries and invalidates/drops cache entries so locked sessions never serve bytes.

### 3.2 `AvatarCache` (`src-tauri/src/state/mod.rs`)

- **Bounds**: `64 entries / 32 MiB` (unchanged).
- **`AvatarCacheEntry`**:
  - `mime_type: String`
  - `bytes: Arc<Zeroizing<Vec<u8>>>` (zero-copy `Arc::clone`, zeroized on drop)
- **Single-Flight Table**: same `watch::Receiver` coalescing keyed by `avatar_key`.

### 3.3 `StagedPasteCache` (`src-tauri/src/state/media_cache.rs`)

- **Purpose**: Holds raw binary pasted attachments between composer paste (`attachment_stage_pasted_bytes`) and outbox enqueue/send without JS base64 encoding or disk temp files.
- **Bounds**: `MAX_STAGED_PASTES = 16`, `MAX_STAGED_PASTE_BYTES = 150 MiB` (per-item limit `50 MiB`).
- **`StagedPasteEntry`**:
  - `file_name: String`
  - `mime_type: String`
  - `bytes: Zeroizing<Vec<u8>>`
  - `width: Option<u32>`
  - `height: Option<u32>`
  - `created_at: Instant`
- **Lifecycle**:
  - `insert(...) -> Result<Uuid, AppError>` (rejects if item > 50 MiB or total > 150 MiB; evicts oldest if > 16).
  - `take(paste_id: Uuid) -> Option<StagedPasteEntry>` (moves `Zeroizing<Vec<u8>>` directly into `outbox_pasted_blobs` or `message_send_with_options_core` — zero copy, zero base64).
  - `remove(paste_id: Uuid)` (on UI pill discard).
  - `clear()` (on `clear_ephemeral_caches`: session lock, sign-out, auth rejection, login/register).

### 3.4 `ConversationSummaryCache` (`src-tauri/src/state/mod.rs`)

- **Purpose**: Eliminates repeated decryption of unchanged latest-message previews and group topics, eliminates per-keystroke `get_conversation_by_id` queries in `typing_set_status`, eliminates `list_conversations_for_user` in poll/message hydration, and maintains incremental unread attention IDs for unselected `MentionsOnly` groups.
- **Bounds**: `MAX_CONVERSATIONS = 256` per map (evicted on lock/sign-out/leave).
- **Entries** (wrapped in `ZeroizeOnDrop` / cleared explicitly on lock & leave):
  - `meta: HashMap<Uuid, ConversationMeta>` — `{ is_group: bool, is_self_note: bool, host_id: Option<Uuid>, member_ids: Vec<Uuid>, updated_at: DateTime<Utc> }`
  - `previews: HashMap<Uuid, CachedPreview>` — `{ message_id: Uuid, edited_at: Option<DateTime<Utc>>, is_removed: bool, preview_text: Zeroizing<String>, sender_id: Uuid, expires_at: Option<DateTime<Utc>> }`
  - `topics: HashMap<Uuid, CachedTopic>` — `{ topic_updated_at: DateTime<Utc>, topic_epoch: i32, topic_text: Zeroizing<String> }`
  - `unread_attention: HashMap<Uuid, HashSet<Uuid>>` — message IDs matching mention or reply-to-self for `is_group && alert_mode == MentionsOnly` conversations.
- **Invalidation Rules**:
  - Session lock / sign-out / auth rejection -> `clear()` (zeroizes all `Zeroizing<String>`).
  - Group leave / removal -> `remove_conversation(cid)`.
  - Message expiry (`evict_expired`) -> removes expired `message_id` from `previews` (forcing recompute) and `unread_attention`.
  - Conversation marked read -> removes `cid` from `unread_attention`.
  - Group member/host change or topic update -> invalidates `meta[cid]` / `topics[cid]`.

### 3.5 Frontend `ConversationViewCache` (`src/hooks/useConversationMessages.ts`)

- **Bounds**: LRU `Map<string, ConversationViewSnapshot>`, `MAX_CACHED_CONVERSATIONS = 15`, storing at most the latest page (`<= 50` verified `MessageDto` entries) + `pinnedMessages: MessageDto[]` + `hasMore: boolean` + `syncedAt: number`.
- **Rules**:
  - Strictly RAM-only React ref (never serialized to `localStorage` or `sessionStorage`).
  - Stores only already-verified `MessageDto` items returned by Rust IPC (`VerificationFailed` entries retain `text: null`, `attachment: null`).
  - Synchronous clear on `purgeSessionUiState` (lock / sign-out).
  - Synchronous per-conversation eviction on `handleLeaveGroup` / `handleConversationRemoved`.
  - Synchronous expired-message eviction across ALL cached entries on `realtime:messages_expired` (filtering expired messages and degrading `reply_to` targets referencing expired IDs to `status: "expired"`, `text: null`, `quoted_text: null`).

---

## 4. Database Schema & Index Extensions (`supabase/migrations/0014_performance_indexes_and_batch_ops.sql`)

### Added Indexes
1. `idx_conversation_member_keys_recipient_conv_epoch` on `public.conversation_member_keys (recipient_id, conversation_id, epoch)`
2. `idx_message_reads_message_id` on `public.message_reads (message_id)`
3. `idx_pinned_messages_message_id` on `public.pinned_messages (message_id)`
4. `idx_message_reactions_message_id` on `public.message_reactions (message_id)`
5. `idx_poll_votes_message_id` on `public.poll_votes (message_id)`
6. `idx_poll_closures_message_id` on `public.poll_closures (message_id)`
7. `idx_conversations_updated_at_id` on `public.conversations (updated_at DESC, id)`

### Dropped Redundant Prefix Indexes
1. `idx_messages_conversation_created` (strict prefix of `idx_messages_conv_created_id`)
2. `idx_message_reactions_conv_msg` (strict prefix of `message_reactions` PK)
3. `idx_poll_votes_conv_msg` (strict prefix of `poll_votes` PK)

### New & Updated RPCs
- **New**: `list_conversations_for_user()` — indexed `conversation_members -> conversations` join.
- **New**: `remove_sent_messages_batch(p_conversation_id uuid, p_message_ids uuid[])` — atomic bulk delete (max 100 IDs, sender + membership enforced).
- **Updated**: `get_unread_counts()`, `get_latest_messages_for_user()`, `mark_conversation_read_up_to(...)`, `mark_all_conversations_read()` — consistent `(expires_at IS NULL OR expires_at > now())` filter.

---

## 5. State Transitions

### Conversation Switch State Machine (`useConversationMessages.ts`)

```text
[Conv A Active]
   │
   ├─ User selects Conv B (loadSeq += 1)
   │     │
   │     ├─ Cache HIT (Conv B in 15-entry LRU)
   │     │     ├── Same-frame sync set: messages=cache.messages, pins=cache.pins, loading=false
   │     │     ├── liveMessageIds = empty (0 entrance animations)
   │     │     └── Background messageLoadInitial(B) -> if seq == current: reconcile silently
   │     │
   │     └─ Cache MISS (Conv B unvisited)
   │           ├── Same-frame sync set: messages=[], pins=[], loading=true (0 flash of Conv A)
   │           ├── liveMessageIds = empty
   │           └── Async messageLoadInitial(B) -> if seq == current: set messages/pins, store in LRU
   │                                              if seq != current: discard silently
   │
   └─ Session Lock / Sign Out / Group Leave / Expiry
         └── Immediate sync wipe (full clear or conv/msg eviction)
```

### Non-Blocking Unlock & Background Housekeeping State Machine (`auth.rs`)

```text
[Locked Session (session.dpapi sealed)]
   │
   ├── User submits password -> spawn_blocking(Argon2id + unwrap keys + load local nicknames/emojis)
   │     ├── Invalid password -> Err(INVALID_CREDENTIALS), remain Locked
   │     └── Valid -> 1 dirty DPAPI write (is_locked=false) -> IMMEDIATELY return SessionRestoreDto (<400 ms)
   │
   └── Spawned Async Housekeeping (never blocks UI, never locks on offline error):
         ├── Refresh expiring JWT if needed
         ├── Fetch latest profile -> if changed: dirty DPAPI write + emit session:profile_updated
         ├── Reconcile expired timed mutes / status / messages (dirty-checked DPAPI only if changed)
         ├── rpc_set_last_active_sharing + connect_realtime_for_session + presence sync
         └── outbox_flush_core + refresh_taskbar_badge
```

### Media Request & Video Byte-Range State Machine (`lib.rs` `privatetalk-media://`)

```text
[HTTP Request privatetalk-media://localhost/<conv>/<msg> (+ optional Range header)]
   │
   ├── Entry Gate: !state.is_session_unlocked() -> 403 Forbidden (empty body)
   ├── Parse URI & Range header -> invalid URI: 400; invalid/out-of-bounds Range: 416
   ├── RAM Cache Lookup (Arc::clone, 0 buffer copy under lock):
   │     ├── Expired -> evict + 404 Not Found
   │     ├── Non-inline MIME -> 415 Unsupported Media Type
   │     ├── HIT -> slice Range (206 Partial Content) or full (200 OK) + Accept-Ranges: bytes + Cache-Control: no-store
   │     └── MISS -> Single-flight join/fetch (download -> SHA-256 -> AEAD decrypt -> store Arc<Zeroizing<Vec<u8>>>)
   │           └── Pre-Respond Re-Gate: !state.is_session_unlocked() -> 403 Forbidden (empty body)
   │               else respond 206 / 200 with Cache-Control: no-store
```
