# Contract: Tauri IPC, Media Protocol & Platform Boundaries

**Feature**: `006-audit-security-reliability-fixes`  
**Date**: 2026-11-23  
**Spec**: [spec.md](spec.md)

This contract documents all additions, modifications, and removals relative to `specs/001-private-talk-chat/contracts/tauri-ipc.md`.

---

## 1. Security Invariants Preserved & Hardened

1. **CSP `connect-src` Remains Locked Down (FR-013)**: `src-tauri/tauri.conf.json` does **not** add `privatetalk-media:` to `connect-src`. JavaScript never `fetch()`es decrypted attachment bytes.
2. **No Keys Across IPC (FR-020)**: `identity_fingerprint` and `channel_fingerprint` are irreversible truncated `SHA-256` digests computed in Rust; raw keys never cross IPC.
3. **Zero Unmanaged Temp Files (FR-013)**: `message_save_attachment` writes directly from zeroized Rust memory to the user-chosen path from the native Windows Save As dialog; `message_copy_image` writes directly to Win32 clipboard memory and zeroizes decoded pixel buffers on drop.
4. **Fail-Closed Verification (FR-010)**: `message_edit` rejects tampered/undecryptable rows with `VERIFICATION_FAILED`; `decrypt_message_row` marks messages whose verified envelope declares an attachment but lacks `media_object_path` as `DecryptionStatus::VerificationFailed`.

---

## 2. Added, Modified & Removed Tauri Commands

### 2.1 Added Commands

| Command | Arguments | Return Type | Behavior |
|---------|-----------|-------------|----------|
| `message_save_attachment` | `{ conversation_id: string, message_id: string }` | `Result<bool, AppError>` | Ensures attachment bytes are loaded and cryptographically verified in Rust memory (cache hit or lazy fetch+decrypt), sanitizes `file_name`, opens native Windows Save As dialog via `tauri-plugin-dialog`, and writes bytes directly to chosen path. Returns `true` if saved, `false` if cancelled. |
| `message_copy_image` | `{ conversation_id: string, message_id: string }` | `Result<(), AppError>` | Ensures image attachment (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) is loaded and verified in Rust memory, decodes via Windows WIC to 32-bit BGRA DIB, and writes `CF_DIB` (plus `"PNG"` when PNG) directly to the Windows clipboard. Zeroizes intermediate buffers. |
| `realtime_set_active_conversation` | `{ conversation_id: string \| null }` | `Result<(), AppError>` | Updates the active typing room tracked by `RealtimeManager`, sending `phx_leave` for the previous `realtime:room:<old_cid>` and `phx_join` for `realtime:room:<new_cid>`, and persists the room ID for automatic rejoin after WebSocket reconnect. |

### 2.2 Modified Commands & Payloads

| Command | Change |
|---------|--------|
| `message_list` | Frontend `handleLoadEarlierMessages` MUST pass `oldest.created_at` (RFC 3339 timestamp), never `oldest.id`. No longer eagerly downloads/decrypts chat-media blobs; populates `MediaDescriptorCache` and returns `media_url` immediately. |
| `message_send` | If target group conversation has `needs_rekey == true`, automatically generates `current_epoch + 1`, wraps for all remaining active members, calls `rotate_group_epoch_key`, caches winning key (or unwraps concurrent winner's key), and encrypts under the new epoch. |
| `message_edit` | Returns `Err(AppError { code: "VERIFICATION_FAILED", ... })` if existing message fails `Ed25519` or `ChaCha20-Poly1305` verification; never strips attachment or reply linkage. |
| `conversation_leave_group` | Removes caller via `remove_or_leave_group_member(cid, self, None, &[])` without generating or uploading any post-leave epoch key; scrubs local cached epoch keys for `cid`. |
| `conversation_start_direct` | Caches local Epoch 1 key ONLY when `saved.id == conv.id`; if a concurrent peer won creation, discards local key and unwraps peer's wrapped key. |
| `auth_register` / `auth_login` / `auth_restore_session` / `profile_update` | `UserProfileDto` now includes `identity_fingerprint: string`. |
| `conversation_list` / `conversation_*` | `ConversationDto` now includes `needs_rekey: bool` and `channel_fingerprint: string \| null`. |

### 2.3 Removed Dead Commands & Events (FR-021)

- Removed unused command `window_focus_conversation` (`src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`) and unused helper `activate_conversation_window` / `NavigateConversationPayload` (`src-tauri/src/platform/notifications.rs`) and unused listener `onNavigateConversation` (`src/lib/tauri-client.ts`, `src/App.tsx`).

---

## 3. Asynchronous Custom Media Protocol (`privatetalk-media://`)

Registered via `Builder::register_asynchronous_uri_scheme_protocol("privatetalk-media", ...)`:

- **Request**: `GET privatetalk-media://localhost/<conversation_id>/<message_id>`
- **Auth gate**: Rejects with `403 Forbidden` if no active session exists.
- **Fast path**: If `(conversation_id, message_id)` exists in `DecryptedMediaCache`, immediately responds `200 OK` with `Content-Type: <mime_type>` and `Cache-Control: no-store`.
- **Lazy path (cache miss)**: Spawns async task that resolves verified `MediaDescriptor` (from `MediaDescriptorCache`, falling back to `get_message` + `verify_and_decrypt_message` fail-closed), downloads ciphertext from `chat-media`, verifies `SHA-256` + decrypts with `ChaCha20-Poly1305`, inserts into `DecryptedMediaCache`, and responds `200 OK` with `Cache-Control: no-store`.
- **Failure path**: Any signature, AEAD, hash, or missing-path failure responds `404 Not Found` with an empty body (fail closed).

---

## 4. Updated Frontend DTOs (`src/lib/types.ts`)

```ts
export interface UserProfileDto {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  identity_fingerprint: string;
}

export interface ConversationDto {
  id: string;
  is_group: boolean;
  name: string | null;
  host_id: string | null;
  current_epoch: number;
  needs_rekey: boolean;
  channel_fingerprint: string | null;
  members: ConversationMemberDto[];
  latest_preview: string | null;
  latest_timestamp: string | null;
  unread_count: number;
  updated_at: string;
}
```
