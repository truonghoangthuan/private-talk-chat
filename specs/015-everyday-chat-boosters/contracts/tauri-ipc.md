# Tauri IPC Contract: Everyday Chat Boosters

**Feature**: `015-everyday-chat-boosters` | **Date**: 2026-12-03 | **Base Contract**: `specs/001-private-talk-chat/contracts/tauri-ipc.md`

This contract specifies the minimal Tauri IPC additions and DTO extensions required for `015-everyday-chat-boosters`. Features 1 (`:emoji:` autocomplete) and 2 (`||spoiler||` formatting) require **zero** new IPC commands.

---

## 1. New Tauri Commands

Register both commands in `tauri::generate_handler!` (`src-tauri/src/lib.rs`) and wrap them in `src/lib/tauri-client.ts`.

### `conversation_open_note_to_self`

Opens (or atomically creates on first use) the authenticated user's single personal `Note to Self` encrypted conversation.

- **Request**: `{}` (no parameters; uses authenticated unlocked session `user_id`)
- **Response**: `ConversationDto` (with `is_self: true`, `is_group: false`, `unread_count: 0`, `unread_attention_message_ids: []`, `members: [self]`)
- **Security & Fail-Closed Behavior**:
  - Requires unlocked authenticated session; fails closed if locked or unauthenticated.
  - Never requires a contact request or contact entry.
  - Generates a fresh 32-byte random epoch-1 key, wraps it exclusively for the caller's own `X25519` public key, signs it with the caller's `Ed25519` private key, and calls `rpc_create_conversation_with_keys` (idempotent on `direct_pair_key = "<user_id>:<user_id>"`).
  - Caches the unwrapped epoch-1 key inside `DpapiProtectedSession.cached_epoch_keys`.
  - Emits no unread count, notification, or typing indicator.

### `contact_nickname_set`

Sets, updates, or clears a private local nickname for another user in the current user's Windows DPAPI-protected per-profile storage.

- **Request**:
  ```json
  {
    "target_user_id": "uuid-string",
    "nickname": "Minh — Backend" // or null / "" to clear
  }
  ```
- **Response**: `Record<string, string>` (the complete updated `contact_nicknames` map for the current user)
- **Side Effects**:
  - Writes `%LOCALAPPDATA%\PrivateTalk\<profile>\nicknames-<user_id>.dpapi` atomically using Windows DPAPI.
  - Updates `session.contact_nicknames` in RAM.
  - Emits local Tauri event `preferences:contact_nicknames_updated` with payload `{ contact_nicknames: Record<string, string> }`.
  - **MUST NEVER** invoke `state.supabase`, `state.realtime`, or log the nickname value.
- **Error Conditions**:
  - Session locked/unauthenticated -> `AppError::Auth` / `AppError::SessionLocked`
  - Invalid UUID -> `AppError::Validation`
  - `target_user_id == session.user_id` -> `AppError::Validation`
  - Trimmed length `> 64` chars or contains control characters -> `AppError::Validation`

---

## 2. Modified Existing Commands & Behavior

| Command | Behavioral Update |
| --- | --- |
| `conversation_list` | Populates `is_self: bool` and `unread_attention_message_ids: Vec<String>` on each `ConversationDto`; masks `||...||` spoilers as `[Spoiler]` in `latest_preview`; forces `unread_count = 0` and `unread_attention_message_ids = []` when `is_self == true`. |
| `typing_set_status` | No-op returning `Ok(())` without broadcasting a Realtime typing frame when `conversation_id` is the user's `Note to Self` conversation. |
| `bookmark_toggle` / `bookmark_list` | Masks `||...||` spoilers as `[Spoiler]` in `text_preview` (both on write and on read from DPAPI cache); resolves `conversation_title` as `"Note to Self"` when `is_self == true`. |
| `search_messages` | Masks `||...||` spoilers as `[Spoiler]` before slicing 120-char `SearchHitDto.snippet` and before extracting shared HTTP URLs in `SearchIndex`. |
| `message_load_initial` / `message_list` / `message_list_around` / `message_send*` | Masks `||...||` spoilers as `[Spoiler]` in `MessageReplyPreviewDto.text` while keeping verified `MessageDto.text` intact so the timeline can toggle individual spoiler spans. |
| `auth_register` / `auth_login` / `auth_restore_session` / `auth_unlock_session` | Loads per-user DPAPI `nicknames-<user_id>.dpapi` into `DpapiProtectedSession.contact_nicknames` and includes it in unlocked `SessionRestoreDto` (always `{}` when locked). |
| `auth_lock_session` / `auth_logout` | Zeroizes in-memory `contact_nicknames` (preserving sealed `nicknames-<user_id>.dpapi` on disk for future authenticated login by that same user). |
| Desktop OS Notifications (`realtime.rs` / `notifications.rs`) | Masks `||...||` spoilers as `[Spoiler]` before truncating `FullPreview` notification body; resolves `sender_display` using `session.contact_nicknames` when present. |

---

## 3. DTO Extensions (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

### `ConversationDto` (added fields)

```ts
export interface ConversationDto {
  // ...existing fields unchanged...
  is_self: boolean;
  unread_attention_message_ids: string[];
}
```

### `SessionRestoreDto` (added field)

```ts
export interface SessionRestoreDto {
  // ...existing fields unchanged...
  contact_nicknames: Record<string, string>;
}
```

---

## 4. Tauri Events

### `preferences:contact_nicknames_updated` (new local-only event)

- **Payload**: `{ contact_nicknames: Record<string, string> }`
- **Producer**: `contact_nickname_set`
- **Consumer**: `src/App.tsx` updates `contactNicknames` state immediately (`< 16 ms` UI refresh across all surfaces). Cleared in `purgeSessionUiState` on lock/logout.

---

## 5. Fail-Closed UI Contract

- **Focus Loss & Lock Privacy Shield**: Existing `window:focus_changed`, `blur`, `visibilitychange`, and `session:locked` handlers in `src/App.tsx` remain mandatory and additionally increment `spoilerResetVersion`, forcing every revealed inline spoiler chip back to masked immediately (`< 100 ms`).
- **Verification Failure**: Messages with `status === "verification_failed"` remain completely blocked (`text: null`, `attachment: null`), never render spoiler chips, and are excluded from `unread_attention_message_ids` and `@` jump navigation.
- **No Secrets Over IPC**: Private keys, epoch keys, and DPAPI ciphertext never cross IPC; local nicknames cross IPC only in unlocked sessions and are wiped from React state on lock/logout.
