# Contract Delta: Tauri IPC, Custom Media Protocol & UI Behavior

**Feature**: `007-performance-smoothness-fixes`  
**Date**: 2026-11-25  
**Base Contract**: `specs/001-private-talk-chat/contracts/tauri-ipc.md`  
**Boundary**: WebView2 TypeScript UI <-> Tauri v2 Rust Core

---

## 1. Custom URI Scheme Protocol (`privatetalk-media://`)

All requests to `privatetalk-media://` MUST require an active authenticated session (`state.active_session().is_ok()`); unauthenticated requests MUST fail closed with `403 Forbidden` and an empty body. All `200 OK` responses MUST include `Cache-Control: no-store`.

### 1.1 Encrypted Chat Attachments (Existing — Hardened on Group Leave)
- **URI**: `privatetalk-media://localhost/<conversation_id>/<message_id>`
- **Validation**: Both `<conversation_id>` and `<message_id>` MUST parse as valid UUIDs (`400 Bad Request` otherwise).
- **Post-Leave Fail-Closed Guarantee (FR-012)**: Leaving a group via `conversation_leave_group` immediately evicts all entries for `<conversation_id>` from `DecryptedMediaCache` and `MediaDescriptorCache` in addition to `cached_epoch_keys`. Subsequent requests to `privatetalk-media://localhost/<left_group_id>/<message_id>` MUST miss RAM cache, fail membership/key resolution, and respond `404 Not Found` with an empty body.

### 1.2 On-Demand Participant Avatars (New — FR-006)
- **URI**: `privatetalk-media://localhost/avatar/<user_id>/<filename>`
- **Validation**:
  - `<user_id>` MUST parse as a valid UUID.
  - `<filename>` MUST be a single path segment matching `^[A-Za-z0-9._-]+$`, MUST NOT contain `..`, and MUST end with `.png`, `.jpg`, `.jpeg`, or `.webp`.
  - Any extra segments, traversal sequences, or invalid extensions MUST return `400 Bad Request`.
- **Resolution Flow**:
  1. Check `state.avatar_cache.get("<user_id>/<filename>")` (bounded 64 entries / 32 MiB, separate from `DecryptedMediaCache`).
  2. On cache miss, fetch async from Supabase `avatars` bucket via `download_storage_object`, verify magic bytes/extension MIME (`image/png`, `image/jpeg`, `image/webp`), reject payloads > 5 MB, insert into `AvatarCache`, and return `200 OK` with `Content-Type` and `Cache-Control: no-store`.
  3. On missing/failed storage fetch, return `404 Not Found` with empty body; UI renders initials fallback via `onError` without retry loops.
- **Sign-Out**: `auth_logout` and `AuthRejected` session wipes clear `AvatarCache` completely.

---

## 2. Tauri Command Additions & Behavioral Updates (`invoke`)

### 2.1 New Command
| Command | Arguments | Return Type | Behavior |
|---------|-----------|-------------|----------|
| `message_load_initial` | `{ conversation_id: string, limit: u32 }` | `Result<InitialConversationLoadDto, AppError>` | Single chat-open entry point returning `{ messages, pinned_messages }`. Fetches initial message page and pinned metadata in parallel (no duplicate `pinned_messages` query), resolves in-page reply previews from memory, batch-fetches off-page pins and off-page reply targets in single queries (`<= 3` sequential round-trip waves), reuses one session snapshot across decryption, and preserves all fail-closed verification/cross-conversation reply invariants. |

### 2.2 Updated Existing Commands (Signatures Unchanged)
| Command | Behavioral Delta |
|---------|------------------|
| `auth_register`, `auth_login` | Run Argon2id KDF and DPAPI persistence inside `tokio::task::spawn_blocking` so Tokio async workers and Realtime tasks never stall. |
| `auth_restore_session` | Run DPAPI disk load/save inside `spawn_blocking`. |
| `profile_update` | Upload avatar to versioned path `{user_id}/avatar-{uuid_v4}.{ext}` (automatic cache bust), best-effort delete replaced avatar object, return `privatetalk-media://localhost/avatar/...` URL. |
| `contact_list`, `contact_add_by_username` | Return lightweight `privatetalk-media://localhost/avatar/...` URLs synchronously (no inline base64 downloads). |
| `conversation_list` | Batch member & profile lookups and load per-conversation latest previews concurrently (`buffer_unordered(8)`), batch-unwrap missing epoch keys with at most one DPAPI persist. |
| `conversation_leave_group` | Immediately evict `<conversation_id>` from `DecryptedMediaCache` and `MediaDescriptorCache` in addition to `cached_epoch_keys`. |
| `message_list` | Use shared 2-pass batched reply resolution (in-page first, single batch fetch for off-page targets) and single session snapshot. |
| `message_list_pinned` | Fetch all pinned message rows in a single `get_messages_by_ids` call (plus batched reply resolution) rather than per-pin sequential queries. |
| `message_send` | Look up only the target conversation (`get_conversation_by_id`), validate/decrypt optional reply parent directly in memory without pin/read queries, run 50 MB media file read + encryption in `spawn_blocking`, construct verified `MessageDto` directly post-insert (`<= 2` backend round trips for text sends), and record `msg_id` in `recent_sent_ids` to suppress redundant Realtime self-echo re-fetches. |
| `message_mark_seen` | Filter out already-read messages before upserting with `Prefer: resolution=ignore-duplicates`; skip taskbar badge refresh when zero new reads were recorded. |

---

## 3. Tauri Real-Time Events & Coalescing (Rust -> WebView UI)

Existing event names and payload DTO shapes are **unchanged** (`realtime:presence_changed`, `realtime:typing_changed`, `realtime:message_upsert`, `realtime:message_seen`, `realtime:conversation_updated`, `realtime:contact_added`, `realtime:pins_changed`, `window:focus_changed`, `updater:state_changed`).

Behavioral guarantees added:
1. **Self-Echo Suppression**: `postgres_changes` `INSERT` on `messages` where `sender_id == current_user` and `id` is in `recent_sent_ids` is skipped (already emitted by `message_send` command). `UPDATE` events (edits/removes) are never suppressed.
2. **Coalesced Read Receipts**: Bursts of `postgres_changes` on `message_reads` are buffered for `100 ms`, deduplicated by `(conversation_id, message_id)`, fetched in one batched query per conversation, and emitted as `realtime:message_seen`.
3. **Coalesced & Deduplicated Taskbar Badge**: Burst `refresh_taskbar_badge` triggers coalesce over `150 ms` into one `rpc_get_unread_counts` call; `update_taskbar_unread_badge` skips Win32 `ITaskbarList3` COM/GDI redraws whenever `unread_count` equals the last applied value.
4. **Stable UI Subscription Lifecycle**: The WebView subscribes to all `realtime:*` events once per signed-in session (`user?.id`), never tearing down on conversation switches.

---

## 4. Network Timeout & Error Contract (FR-011)

| Request Class | Connect Timeout | Inactivity Timeout | Hard Total Cap | Error Mapping |
|---------------|-----------------|--------------------|----------------|---------------|
| Standard control requests (Auth, token refresh, PostgREST, avatars, deletes) | `10 s` | N/A | `30 s` | `SupabaseError::NetworkError` -> `AppError { code: "NETWORK_ERROR", message: "network request failed" }` |
| Encrypted `chat-media` uploads & downloads (up to 50 MB) | `10 s` | `60 s` (no chunk progress) | `600 s` (10 min) | `SupabaseError::NetworkError` -> `AppError { code: "NETWORK_ERROR", message: "network request failed" }` |

- Timeout errors during `ensure_active_session` MUST release `refresh_lock` immediately without wiping DPAPI session credentials (only `AuthRejected` wipes session), allowing subsequent commands to recover cleanly once connectivity returns.

---

## 5. UI Smoothness & Fail-Closed Interaction Contracts

- **Optimistic Text Send**: Text-only sends append a pending local bubble immediately (`pending: true`) and unlock the composer; on error, the pending bubble is removed, typed text and `replyingTo` are restored to the composer, and an error banner is displayed. Attachment sends keep the existing `sending` progress flow.
- **Focus-Loss Privacy Shield**: Single full-viewport blur layer (`backdrop-blur-2xl`) across authenticated and unauthenticated views with `aria-hidden={!isWindowFocused}` and `pointer-events-none` on underlying content (no stacked second full-screen `blur-xl`).
- **Deferred Drafts**: Composer keystrokes update local state only; drafts sync to sidebar previews after 250 ms idle, and flush synchronously on blur, send, or conversation switch.
- **Debounced Search**: `MessageSearchBar` debounces timeline highlighting and scroll jumps by 150 ms (instant clear on `""`) and cancels superseded scroll/highlight timers before scheduling new ones.
