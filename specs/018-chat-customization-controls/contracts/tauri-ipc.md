# Tauri IPC & UI Contracts: Chat Customization & Workspace Controls

**Feature**: `018-chat-customization-controls`  
**Date**: 2026-12-11  
**Baseline Reference**: `specs/001-private-talk-chat/contracts/tauri-ipc.md`

---

## 1. New & Updated Tauri Commands (`src-tauri/src/commands/conversations.rs`)

### 1.1 `conversation_set_background` (New)

Sets a custom E2EE chat background image for a conversation (direct chat, group chat, or Saved Notes) or resets it back to default, and atomically emits a `ChatBackgroundChanged` activity notice when state changes.

- **Signature**:
  ```ts
  tauriClient.conversationSetBackground(
    conversationId: string,
    imageFilePath: string | null
  ): Promise<ConversationDto>
  ```
- **Rust Handler**: `commands::conversations::conversation_set_background` (registered in `tauri::generate_handler!` in `src-tauri/src/lib.rs`).
- **Behavior**:
  - When `imageFilePath` is `Some(path)`:
    1. Reads local file in `spawn_blocking`, checks size `1..=10_485_760` bytes (10 MiB).
    2. Sniffs magic bytes (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) AND validates image header dimensions (`1..=16384` px) to reject non-images and corrupted headers.
    3. Ensures active membership and runs `ensure_group_rekeyed_for_send` if `needs_rekey`.
    4. Generates `bg_id = Uuid::new_v4()`, encrypts image blob with `BG_MEDIA_AEAD_INFO`, encrypts & Ed25519-signs `EncryptedChatBackgroundEnvelope`, uploads encrypted blob to `chat-media` at `<conv_id>/bg_<bg_id>.enc` (`application/octet-stream`).
    5. Encrypts & Ed25519-signs `SystemNoticeEnvelope::ChatBackgroundChanged { is_reset: false }` (`notice_id = Uuid::new_v4()`).
    6. Calls atomic RPC `set_conversation_background(...)`. On RPC failure, best-effort deletes the newly uploaded blob and returns error without emitting any notice.
    7. Caches decrypted image bytes (`Arc<Zeroizing<Vec<u8>>>`) in `DecryptedMediaCache` under `(conv_id, bg_id)`, evicts old `bg_id`, and best-effort deletes old storage object.
    8. Emits `realtime:conversation_updated` and `realtime:message_upsert`.
  - When `imageFilePath` is `None` (reset to default):
    1. If `conv.bg_id.is_none()` (already default), returns current `ConversationDto` immediately without calling RPC or emitting a notice (FR-010).
    2. Runs `ensure_group_rekeyed_for_send`, encrypts & signs `SystemNoticeEnvelope::ChatBackgroundChanged { is_reset: true }`, calls `set_conversation_background` with `NULL` background fields.
    3. Evicts previous `bg_id` from `DecryptedMediaCache` and best-effort deletes previous `chat-media` object.
    4. Emits `realtime:conversation_updated` and `realtime:message_upsert`.
- **Error Codes**:
  - `INVALID_ID` — malformed conversation UUID
  - `NOT_AUTHENTICATED` / `SESSION_LOCKED` — no unlocked session
  - `FORBIDDEN` — not a conversation member or direct chat blocked
  - `IO_ERROR` — selected file unreadable
  - `FILE_TOO_LARGE` — empty file or exceeds 10 MiB
  - `UNSUPPORTED_MEDIA` — not a valid PNG, JPG, WEBP, or GIF image (or corrupted header)
  - `CRYPTO_ERROR` / `NETWORK_ERROR` — encryption or transport error (no notice persisted)

### 1.2 `conversation_rename_group` (Updated)

- **Signature**: Unchanged (`conversationRenameGroup(conversationId: string, name: string): Promise<ConversationDto>`).
- **Updated Behavior**:
  - Validates trimmed group name (`1..=80` chars, no control chars).
  - **No-op suppression (FR-010)**: If `conv.name.as_deref() == Some(valid_name.as_str())`, returns current `ConversationDto` without updating or emitting a notice.
  - Otherwise ensures group rekey (`ensure_group_rekeyed_for_send`), encrypts & Ed25519-signs `SystemNoticeEnvelope::GroupNameChanged { new_name }`, calls atomic RPC `rename_group_conversation(...)`, and emits both `realtime:conversation_updated` and `realtime:message_upsert`.

### 1.3 `conversation_update_group_avatar` (Updated)

- **Signature**: Unchanged (`conversationUpdateGroupAvatar(conversationId: string, avatarFilePath: string | null): Promise<ConversationDto>`).
- **Updated Behavior**:
  - **No-op suppression (FR-010)**: If `avatarFilePath` is `None` and `conv.avatar_path.is_none()`, returns current `ConversationDto` without emitting a notice.
  - Otherwise ensures group rekey (`ensure_group_rekeyed_for_send`), encrypts & Ed25519-signs `SystemNoticeEnvelope::GroupAvatarChanged { is_removed: avatar_file_path.is_none() }`, uploads new avatar (when setting), calls atomic RPC `update_group_avatar(...)`, cleans up previous avatar object on success (or cleans up uploaded avatar on failure), and emits both `realtime:conversation_updated` and `realtime:message_upsert`.
  - Note: `conversation_create_group` continues calling `rpc_update_group_avatar` with `notice = None` so initial group creation does not emit a spurious avatar-change notice.

### 1.4 `conversation_create_group` & `conversation_update_group_topic` (Updated Validation)

- **Signatures**: Unchanged.
- **Updated Validation (FR-019)**: Rejects group topics exceeding **100 Unicode characters** after trimming leading/trailing whitespace with `AppError { code: "INVALID_GROUP_TOPIC", message: "Group topic must be 100 characters or fewer." }`.
- **Legacy Read Compatibility (FR-020)**: `conversation_list` and `load_conversation_dto` continue decrypting existing saved topics up to 160 Unicode characters without error.

### 1.5 Native File Picker Helper (`src/lib/tauri-client.ts`)

- **New Helper**:
  ```ts
  tauriClient.pickBackgroundImageFile(): Promise<string | null>
  ```
  Opens native single-file dialog filtered to `["png", "jpg", "jpeg", "webp", "gif"]`.

---

## 2. Custom Protocol Route (`privatetalk-media://`)

### 2.1 `privatetalk-media://localhost/bg/<conversation_id>/<bg_id>` (New Route)

- **Handler**: `src-tauri/src/lib.rs` (`parse_bg_uri_path`, `MediaProtocolSync::FetchBackground(Uuid, Uuid)`, `commands::conversations::load_verified_background_bytes`).
- **Security Invariants**:
  - Returns `403 Forbidden` with `Cache-Control: no-store` whenever `!state.is_session_unlocked()` (checked before AND after async fetch/decrypt).
  - Returns `400 Bad Request` on malformed UUIDs or extra path segments.
  - Returns `404 Not Found` if `bg_id` does not match the conversation's active `bg_id`, or if Ed25519 signature, SHA-256, AEAD tag, or post-decrypt magic-byte check fails (strictly fail-closed).
  - Returns `200 OK` with `Content-Type: <verified_image_mime>`, `Cache-Control: no-store`, and `Content-Length` from `DecryptedMediaCache` (`Arc<Zeroizing<Vec<u8>>>`).

---

## 3. Realtime & Local Events

- **No new Tauri event names needed**:
  - `realtime:conversation_updated` carries the updated `ConversationDto` (with `background_url`, `background_verification_failed`, `name`, `avatar_url`, `topic`).
  - `realtime:message_upsert` carries the newly inserted `MessageDto` with `system_notice` set to `chat_background_changed`, `group_name_changed`, or `group_avatar_changed`.

---

## 4. Fail-Closed UI Contracts

### 4.1 Activity Notices (`MessageBubble.tsx`)

| `system_notice` Variant | Rendered Notice Copy (respecting `contactNicknames`) |
|---|---|
| `chat_background_changed` (`is_reset: false`) | `${senderDisplay} changed the chat background` |
| `chat_background_changed` (`is_reset: true`) | `${senderDisplay} reset the chat background to default` |
| `group_name_changed` (`new_name`) | `${senderDisplay} changed the group name to "${new_name}"` |
| `group_avatar_changed` (`is_removed: false`) | `${senderDisplay} changed the group avatar` |
| `group_avatar_changed` (`is_removed: true`) | `${senderDisplay} removed the group avatar` |
| Tampered / unverified (`status === "verification_failed"`) | Existing fail-closed red warning block (`Verification failed — content blocked`) |

### 4.2 Chat Background Verification Failure (`MessageTimeline.tsx`)

- If `conversation.background_verification_failed === true` OR `<img src={backgroundUrl}>` triggers `onError`:
  - Revert immediately to the default theme background (never display broken/unverified image data).
  - Display a clear non-blocking warning banner at the top of the timeline: `"Custom chat background failed integrity verification and was blocked."`.

### 4.3 Collapsible Sidebar (`Titlebar.tsx`, `AppShell.tsx`, `Sidebar.tsx`, `App.tsx`)

- Top-left toggle button in `Titlebar.tsx` (visible whenever unlocked, including empty workspace state):
  - `aria-label`: `"Expand sidebar"` when collapsed / `"Collapse sidebar"` when expanded
  - `aria-expanded`: `!sidebarCollapsed`
  - Keyboard shortcut: `Ctrl/Cmd + \`
  - Unread badge shown when `sidebarCollapsed && unreadConversationCount > 0` (displays count `1..99+` with accessible `aria-label`).

### 4.4 Image Viewer Zoom & Pan (`MediaLightbox.tsx`)

- When `isLightboxBlurred === true`: disable keyboard `+`/`-`/`0`, wheel zoom, double-click zoom, zoom toolbar, and pointer drag-pan.
- When `zoom > 1` and `!isLightboxBlurred`: `cursor-grab` idle, `cursor-grabbing` dragging, bounded `translate3d(x, y, 0) scale(zoom)`, pointer release after drag never triggers backdrop close, pan resets to `{ x: 0, y: 0 }` on zoom `<= 1`, reset, item switch, or close.
