# Tauri IPC, Event & URI Protocol Contract: Instant Chat UX & Rich Conversation Context

**Feature Branch**: `014-instant-chat-ux`  
**Date**: 2026-11-30  
**Spec**: [../spec.md](../spec.md) | **Data Model**: [../data-model.md](../data-model.md)

All backend, cryptographic, network, and OS interactions pass strictly through `src/lib/tauri-client.ts` using DTOs in `src/lib/types.ts` (matching `src-tauri/src/commands/dto.rs`). Private keys, wrapping keys, and raw epoch keys MUST NEVER cross the IPC boundary.

---

## 1. New & Updated DTOs

### `LinkPreviewDto` (New)

```ts
export interface LinkPreviewDto {
  url: string;               // http:// or https://, <= 2048 chars
  title: string;             // trimmed 1..=200 chars, no control chars
  description: string | null;// trimmed 1..=300 chars if non-null
  site_name: string | null;  // trimmed 1..=100 chars if non-null
}
```

### Updated Existing DTOs

- **`MessageDto`**:
  - Add `link_preview: LinkPreviewDto | null`.
  - **Fail-closed guarantee**: MUST be `null` whenever `status !== "verified"` or `is_removed === true`.
- **`OutboxBatchItemInput`**:
  - Add `link_preview?: LinkPreviewDto | null`.
- **`ConversationDto`**:
  - Add `avatar_url: string | null` (`http://privatetalk-media.localhost/avatar/groups/<conversation_id>/<filename>` on Windows).
  - Add `topic: string | null` (decrypted & Ed25519-verified group topic, `1..=160` chars; `null` for direct chats, unset topics, or verification failure).
- **`ContactDto` & `ConversationMemberDto`**:
  - Add `last_active_at: string | null` (RFC 3339 UTC timestamp; `null` if user disabled `share_last_active` or no activity recorded).
- **`PresenceInfoDto`**:
  - Add `status_expires_at?: string | null` (local user's auto-clear timestamp).
  - Add `last_active_at?: string | null` (peer's last-active timestamp when offline and sharing enabled).
- **`SessionRestoreDto`**:
  - Add `my_status_expires_at: string | null` (swept before return if already elapsed).
- **`DesktopPreferencesDto`**:
  - Add `generate_link_previews: boolean` (default `true`).
  - Add `share_last_active: boolean` (default `true`).

---

## 2. New Tauri IPC Commands

All new commands MUST be registered in `tauri::generate_handler!` in `src-tauri/src/lib.rs` and require an unlocked active session (`state.ensure_active_session().await?`).

### 2.1 `link_preview_fetch`

Fetches text-only webpage metadata locally on the sender's device with strict SSRF and DNS-rebinding protections.

- **Args**: `{ url: string }`
- **Returns**: `Promise<LinkPreviewDto | null>`
- **Behavior & Security**:
  - Returns `Ok(None)` immediately (zero network requests) if `preferences.generate_link_previews === false`.
  - Enforces `http`/`https` only, forbids credentials in URL, forbids `localhost`/`*.localhost`/`*.local`/`*.internal`, resolves DNS and rejects if **any** resolved IPv4/IPv6 address is loopback, private, link-local, CGNAT, unspecified, multicast, or reserved.
  - Pins connection to validated IPs (`resolve_to_addrs`), follows at most 3 redirects (re-validating every hop), sends no cookies/credentials, caps total duration at `<= 3 seconds`, requires `text/html` or `application/xhtml+xml`, caps body read at `256 KiB`.
  - On any failure (blocked host, timeout, non-HTML, HTTP error, missing title), returns `Ok(None)` silently without blocking composition.
  - Zero-leakage logging: MUST NEVER log `url`, `title`, `description`, or `site_name`.

### 2.2 `conversation_update_group_avatar`

Uploads/replaces or removes a group conversation's custom avatar image.

- **Args**: `{ conversationId: string, avatarFilePath: string | null }`
- **Returns**: `Promise<ConversationDto>`
- **Events Emitted**: `realtime:conversation_updated` (updated `ConversationDto`)
- **Behavior & Security**:
  - Requires active membership in a group conversation (`is_group = true`).
  - When `avatarFilePath` is `Some(path)`: validates file size (`1..=5 MiB`) and magic bytes (`PNG`, `JPG/JPEG`, `WEBP`), uploads to Supabase Storage bucket `avatars` at `groups/<conversation_id>/<uuid>.<ext>`, persists via `update_group_avatar` RPC, invalidates and deletes replaced storage object (best-effort), populates RAM `AvatarCache`.
  - When `avatarFilePath` is `None`: clears `avatar_path` via `update_group_avatar` RPC, invalidates cache, and deletes previous storage object.
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`, `FORBIDDEN`, `FILE_TOO_LARGE`, `UNSUPPORTED_MEDIA`, `IO_ERROR`.

### 2.3 `conversation_update_group_topic`

Sets, edits, or clears an end-to-end encrypted, epoch-bound group topic.

- **Args**: `{ conversationId: string, topic: string | null }`
- **Returns**: `Promise<ConversationDto>`
- **Events Emitted**: `realtime:conversation_updated` (updated `ConversationDto`)
- **Behavior & Security**:
  - Requires active membership in a group conversation (`is_group = true`).
  - Strips control characters and trims input. If `None` or empty after trim, clears topic columns via `update_group_topic` RPC (`NULL`).
  - If non-empty: enforces `1..=160` Unicode scalar chars (`INVALID_GROUP_TOPIC` if exceeded). If `conv.needs_rekey` is `true`, first runs `ensure_group_rekeyed_for_send` to rotate to the next epoch. Encrypts & signs `EncryptedGroupTopicEnvelope` under `active_epoch` with `GROUP_TOPIC_AEAD_INFO` / `GROUP_TOPIC_SIG_PREFIX`, persists ciphertext via `update_group_topic` RPC.
  - Zero-leakage logging: MUST NEVER log plaintext topic text.
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`, `INVALID_GROUP_TOPIC`, `FORBIDDEN`, `CRYPTO_ERROR`.

---

## 3. Updated Existing Tauri IPC Commands

### 3.1 `conversation_create_group`

- **Updated Args**: `{ name: string, memberUserIds: string[], avatarFilePath?: string | null, topic?: string | null }`
- **Behavior**: Creates the group via existing `create_conversation_with_keys`; if `avatarFilePath` or non-empty `topic` is supplied, validates upfront before creation (so invalid inputs fail fast) and applies avatar upload / encrypted topic update immediately after creation using the newly generated Epoch 1 key.

### 3.2 `message_send` & `outbox_enqueue` / `outbox_enqueue_batch`

- **Updated Args**:
  - `message_send`: adds optional `linkPreview?: LinkPreviewDto | null`.
  - `outbox_enqueue`: adds optional `linkPreview?: LinkPreviewDto | null`.
  - `outbox_enqueue_batch`: each `OutboxBatchItemInput` accepts optional `link_preview?: LinkPreviewDto | null`.
- **Behavior**: If `linkPreview` is provided, Rust validates `validate_link_preview` AND verifies `linkPreview.url` is present in the trimmed message text (silently dropping mismatched/invalid previews or rejecting malformed IPC input). Sealed inside `EncryptedMessageEnvelope`.

### 3.3 `message_edit`

- **Args**: `{ messageId: string, newText: string }` (unchanged signature).
- **Behavior**: Re-evaluates the first `http(s)://` URL in `newText`:
  - No URL in `newText` -> `link_preview = None`.
  - First URL unchanged from `existing_envelope.link_preview.url` -> retains `existing_envelope.link_preview`.
  - First URL changed -> if `preferences.generate_link_previews` is `true`, runs `fetch_link_preview_safe` (`<= 3s`, fails silently to `None`); otherwise sets `None`.

### 3.4 `presence_set_status`

- **Updated Args**: `{ availability: AvailabilityStatus, statusNote?: string | null, expiresAt?: string | null }`
- **Returns**: `Promise<PresenceInfoDto>` (includes `status_expires_at`).
- **Behavior**:
  - Rejects `availability === "offline"` (`INVALID_AVAILABILITY`).
  - If `expiresAt` is provided, parses RFC 3339 timestamp and rejects past timestamps (`INVALID_STATUS_EXPIRY`).
  - Normalizes `expiresAt = None` if `availability === Available && statusNote.is_none()`.
  - Persists `my_availability`, `my_status_note`, `my_status_expires_at` to `DpapiProtectedSession`, updates Realtime presence track frame, emits `realtime:presence_changed`.

### 3.5 `preferences_update`

- **Added Optional Args**: `generateLinkPreviews?: boolean`, `shareLastActive?: boolean`.
- **Behavior**: Persists to `preferences.json`. When `shareLastActive` changes while an unlocked session is active, calls `rpc_set_last_active_sharing(enabled)` (nulling `profiles.last_active_at` immediately when disabled) and updates `RealtimeManager` `share_last_active` flag + re-tracks presence frame.

---

## 4. Updated Tauri Events

### `realtime:presence_changed`

```ts
{
  online_user_ids: string[];
  presence_by_user: Record<string, PresenceInfoDto>;
  last_active_by_user: Record<string, string | null>; // peer_id -> RFC 3339 UTC timestamp or null when hidden
}
```

- When the 2-second background timer expires a local status (`reconcile_expired_status`), `realtime:presence_changed` carries the local user's reset `{ availability: "available", status_note: null, status_expires_at: null }`, keeping `UserStatusDock` and remote peers synchronized with zero extra event channels.

---

## 5. Custom URI Protocol (`privatetalk-media://`)

Extend `parse_avatar_uri_path` in `src-tauri/src/lib.rs`:

- Existing user avatar route: `/avatar/<user_id>/<filename>` -> storage key `<user_id>/<filename>`.
- New group avatar route: `/avatar/groups/<conversation_id>/<filename>` -> storage key `groups/<conversation_id>/<filename>`.
- Same strict session gate (`FORBIDDEN` when unauthenticated or locked), filename character/extension allowlist (`.png`, `.jpg`, `.jpeg`, `.webp`, no `..`), 5 MiB size limit, magic-byte MIME verification, RAM `AvatarCache`, and `Cache-Control: no-store` response header.

---

## 6. Fail-Closed UI Contract

1. **Link Previews**: Never issue network requests from the WebView (`src/`); render preview cards strictly when `message.status === "verified" && !message.is_removed && message.link_preview !== null`; never render `<img>` tags inside link preview cards.
2. **Group Topics**: Render topic strictly from verified `conversation.topic`; if decryption or Ed25519 signature verification fails, Rust returns `topic: None` and the UI displays no topic text.
3. **Top Pinned-Message Bar**: Exclude any pin whose message is removed or `status !== "verified"`; hide the bar when zero valid pins remain.
4. **Focus-Loss Privacy Shield & Session Lock**: Top pinned banner, composer formatting/preview cards, group avatar/topic headers, and status expiry popovers stay inside the authenticated viewport covered by the focus-loss blur overlay and unmounted while locked.
