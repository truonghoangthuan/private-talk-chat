# Tauri IPC Contract: Vault Messaging Expansion & Desktop Security Suite

**Feature**: `011-vault-messaging-expansion` | **Date**: 2026-11-27

All commands are registered in `src-tauri/src/lib.rs` (`tauri::generate_handler!`) and wrapped in `src/lib/tauri-client.ts` with matching TypeScript DTOs in `src/lib/types.ts`. Private keys, wrapping keys, raw recovery wrapping keys, and epoch keys NEVER cross IPC.

---

## 1. Modified DTOs

### `MediaAttachmentDto` (FR-001)

```ts
export type AttachmentKind = "image" | "video" | "file";

export interface MediaAttachmentDto {
  mime_type: string;
  file_name: string;
  size_bytes: number;
  kind: AttachmentKind;
  is_executable: boolean;
  /** Present only for inline media (`image` | `video`); strictly `null` for general `file` attachments. */
  media_url: string | null;
}
```

### `MessageDto` (FR-010)

Adds:
```ts
is_forwarded: boolean;
```

### `DesktopPreferencesDto` (FR-002, FR-009)

```ts
export type IdleLockMinutes = 0 | 5 | 15 | 30;

export interface DesktopPreferencesDto {
  notification_privacy: NotificationPrivacyMode;
  close_to_tray: boolean;
  lock_on_windows_lock: boolean;
  idle_lock_minutes: IdleLockMinutes;
  notification_sound_enabled: boolean;
}
```

### `SessionRestoreDto` (FR-009)

Adds:
```ts
export type ConversationAlertMode = "all" | "mentions_only" | "muted";
// Added field on SessionRestoreDto:
conversation_alert_modes: Record<string, ConversationAlertMode>;
```

---

## 2. Commands

### 2.1 General Files & Forwarding (FR-001, FR-010)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `message_send` *(updated)* | `{ conversationId, text?, attachmentPath?, replyToMessageId?, pastedAttachment? }` | `MessageDto` | Accepts any non-empty file <= 50 MiB; sanitizes `file_name`; sets `kind` & `is_executable`. |
| `message_save_attachment` *(updated)* | `{ conversationId, messageId }` | `boolean` | Downloads (if cache miss), verifies Ed25519 + SHA-256 + AEAD BEFORE Save dialog; writes directly to chosen path; never auto-opens; rejects tampered payloads with `VERIFICATION_FAILED`. |
| `message_forward` *(new)* | `{ sourceConversationId, messageIds: string[], targetConversationId }` | `MessageDto[]` | Max 50 messages; aborts fail-closed (`VERIFICATION_FAILED` / `MESSAGE_REMOVED`) if any message is unverified or removed; re-encrypts text and verified attachment bytes in RAM under target conversation's active epoch key with `is_forwarded: true`. |
| `message_list_around` *(new)* | `{ conversationId, targetMessageId, window?: number }` | `MessageDto[]` | Fetches a window (default 50, max 100) centered around `targetMessageId` so jumping to old search matches loads timeline context cleanly. |

### 2.2 Contacts, Requests & Blocking (FR-003)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `contact_send_request` *(new)* | `{ username: string }` | `ContactRequestActionResultDto` (`{ status: "pending" \| "accepted", request?: ContactRequestDto, contact?: ContactDto }`) | Rejects self, unknown user, existing contact, duplicate pending, or blocked pair (`FORBIDDEN`). Auto-accepts reciprocal pending request. |
| `contact_list_requests` *(new)* | `{}` | `{ incoming: ContactRequestDto[], outgoing: ContactRequestDto[] }` | Returns pending requests with sender/recipient profile summaries. |
| `contact_respond_request` *(new)* | `{ requestId: string, action: "accept" \| "decline" \| "block" }` | `void` | Recipient-only; `accept` creates mutual contact; `block` adds `user_blocks` and deletes request. |
| `contact_cancel_request` *(new)* | `{ requestId: string }` | `void` | Requester-only; deletes outgoing pending request. |
| `contact_remove` *(new)* | `{ targetUserId: string }` | `void` | Severs mutual contact link for both users. |
| `contact_block_user` *(new)* | `{ targetUserId: string }` | `BlockedUserDto` | Adds block, removes mutual contact and any pending requests between users. |
| `contact_unblock_user` *(new)* | `{ targetUserId: string }` | `void` | Removes block only; does not re-add contact. |
| `contact_list_blocked` *(new)* | `{}` | `BlockedUserDto[]` | Lists users currently blocked by caller. |

*(Legacy `contact_add_by_username` is removed from `tauri::generate_handler!` and replaced by `contact_send_request`.)*

### 2.3 Encrypted Full-History & Global Search (FR-004)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `search_messages` *(new)* | `{ query: string, conversationId?: string, limit?: number }` | `SearchResultsDto` | Requires unlocked session (`SESSION_LOCKED` if locked). Incrementally backfills unsynced pages for target conversation (or all accessible conversations when `conversationId` is `null`), decrypts/verifies locally, skips `Removed` and `VerificationFailed`, returns `{ hits: SearchHitDto[], total_matches: number, synced_conversations: number }`. Zero query bytes sent to server. |

```ts
export interface SearchHitDto {
  conversation_id: string;
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  created_at: string;
  snippet: string;
  matched_file_name: string | null;
}

export interface SearchResultsDto {
  hits: SearchHitDto[];
  total_matches: number;
  synced_conversations: number;
}
```

### 2.4 Offline Outbox Queue & Retry (FR-005)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `outbox_list` *(new)* | `{ conversationId?: string }` | `OutboxItemDto[]` | Requires unlocked session. Returns pending/failed items ordered by `created_at ASC`. |
| `outbox_enqueue` *(new)* | `{ conversationId, text?, attachmentPath?, replyToMessageId?, pastedAttachment? }` | `OutboxItemDto` | Validates non-empty + 50 MiB limit; persists in DPAPI session; starts async flush if unlocked. |
| `outbox_flush` *(new)* | `{}` | `void` | Triggered on `online` event, Realtime reconnect, and `auth_unlock_session`. No-op while locked. |
| `outbox_retry` *(new)* | `{ clientId: string }` | `OutboxItemDto` | Resets a `failed` item to `queued`, clears `error_message`, and triggers flush. |
| `outbox_cancel` *(new)* | `{ clientId: string }` | `void` | Removes `queued` or `failed` item from DPAPI outbox and RAM pasted cache. |

```ts
export type OutboxStatus = "queued" | "sending" | "failed";

export interface OutboxItemDto {
  client_id: string;
  conversation_id: string;
  text: string | null;
  attachment_file_name: string | null;
  reply_to_message_id: string | null;
  status: OutboxStatus;
  error_message: string | null;
  created_at: string;
}
```

### 2.5 Password Change & Offline Recovery Key (FR-007, FR-008)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `auth_change_password` *(new)* | `{ currentPassword: string, newPassword: string }` | `void` | Requires unlocked session. Verifies `currentPassword` locally against `wrapped_priv_keys` first (fail-closed `INVALID_CREDENTIALS`), validates `newPassword.length >= 8`, re-wraps `IdentityKeyPair`, updates GoTrue + `profile_key_backups` with rollback on failure, then updates local DPAPI session. |
| `auth_recovery_key_status` *(new)* | `{}` | `{ has_recovery_key: boolean, updated_at: string \| null }` | Requires unlocked session. Reports whether an offline recovery key backup is configured. |
| `auth_generate_recovery_key` *(new)* | `{ currentPassword: string }` | `{ recovery_key: string, updated_at: string }` | Requires unlocked session + verifies `currentPassword` locally before generating/regenerating. Returns formatted 32-char Crockford Base32 key ONCE; overwrites server recovery backup and invalidates prior recovery keys. |
| `auth_recover_account` *(new)* | `{ username: string, recoveryKey: string, newPassword: string }` | `UserProfileDto` | Callable while unauthenticated. Validates `newPassword >= 8`, derives split recovery credentials, fetches recovery backup, unwraps identity keys locally (fail-closed on tamper/wrong key), re-wraps under `newPassword`, completes atomic server reset, signs in, and connects Realtime. |

### 2.6 Preferences, Alert Modes & Custom Titlebar Theme (FR-002, FR-009, FR-011)

| Command | Arguments | Return DTO | Notes / Fail-Closed Rules |
| --- | --- | --- | --- |
| `preferences_update` *(updated)* | `{ notificationPrivacy?, closeToTray?, lockOnWindowsLock?, idleLockMinutes?, notificationSoundEnabled?, mutedConversationIds?, conversationAlertModes? }` | `DesktopPreferencesDto` | Validates `idleLockMinutes` in `{0, 5, 15, 30}`; syncs `conversation_alert_modes` + `muted_conversation_ids` in DPAPI session; refreshes taskbar badge. |
| `window_set_theme` *(new)* | `{ dark: boolean }` | `void` | Updates Windows `DWMWA_USE_IMMERSIVE_DARK_MODE` on the main HWND (`#[cfg(windows)]` no-op elsewhere). |

---

## 3. Tauri Events (Rust -> WebView)

| Event | Payload | Purpose |
| --- | --- | --- |
| `session:locked` *(existing, expanded trigger)* | `SessionRestoreDto` | Now also emitted on Windows session lock (`Win+L`/suspend) and idle auto-lock; UI purges all transient state, closes modals/viewers, and displays `LockScreen`. |
| `realtime:contacts_changed` *(new)* | `{}` | Emitted on `contacts`, `contact_requests`, or `user_blocks` Realtime updates so UI refreshes contacts, pending requests, and block lists. |
| `outbox:updated` *(new)* | `{ items: OutboxItemDto[] }` | Emitted whenever an outbox entry is enqueued, transitions to `sending`/`failed`, or is cancelled. |
| `outbox:delivered` *(new)* | `{ client_id: string, message: MessageDto }` | Emitted when a queued outbox entry succeeds so UI swaps placeholder for verified message smoothly. |
| `notification:play_sound` *(new)* | `{ conversation_id: string }` | Emitted when a qualifying unfocused desktop notification fires and `notification_sound_enabled == true`. |

---

## 4. URI Protocol & Capability Changes

- `privatetalk-media://localhost/<conversation_id>/<message_id>`: MUST reject any cached/resolved entry whose `mime_type` is not in `{image/png, image/jpeg, image/webp, image/gif, video/mp4, video/webm}` with HTTP `415 Unsupported Media Type` and empty body.
- `src-tauri/tauri.conf.json`: Main window adds `"decorations": false`.
- `src-tauri/capabilities/default.json`: Add minimal window permissions:
  - `"core:window:allow-minimize"`
  - `"core:window:allow-toggle-maximize"`
  - `"core:window:allow-close"`
  - `"core:window:allow-start-dragging"`
  - `"core:window:allow-is-maximized"`
