# Tauri IPC Contract Delta: Audit Remediation & Quality Hardening

**Feature**: `010-fix-audit-findings`
**Date**: 2026-11-27

Extends and updates the base IPC contract in `specs/001-private-talk-chat/contracts/tauri-ipc.md`. Private keys, wrapping keys, and epoch keys remain strictly inside Rust (`AppState`).

---

## 1. Modified Commands

### `contact_add_by_username`
Sends a contact request by exact username (case-insensitive match) instead of immediately creating a mutual contact.
- **Args**: `{ username: string }`
- **Returns**: `ContactRequestResultDto`
  ```ts
  {
    status: "pending" | "accepted"; // "accepted" if already mutual or simultaneous mutual request reconciled
    contact: ContactDto;
  }
  ```
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_USERNAME`, `NOT_FOUND`, `CONFLICT` (self-add), `FORBIDDEN` (`CONTACT_BLOCKED` when either party blocked the other).

### `auth_unlock_session`
Unlocks a Quick-Locked DPAPI session with the user's password.
- **Args**: `{ password: string }`
- **Behavior changes**:
  - After unwrapping private keys and setting `is_locked = false`, refreshes expired/near-expiry Supabase JWT under `refresh_lock` before fetching profile metadata or reconnecting Realtime.
  - If offline (`NETWORK_ERROR`), preserves unlocked session and returns cached profile including `avatar_url` resolved from persisted `avatar_path`.
  - If refresh token is rejected (`AUTH_REJECTED`), clears local DPAPI session fail-closed and returns `AUTH_REJECTED`.
- **Returns**: `SessionRestoreDto`

### `auth_restore_session`
- **Behavior changes**:
  - Offline fallback preserves `avatar_url` via `resolve_avatar_url(&restored.avatar_path)`.
  - When restored in `locked` state, establishes Realtime connection in locked mode so incoming unmuted messages deliver sealed desktop notifications without decrypting payloads or raising taskbar badge count.

### `message_mark_seen`
- **Args**: `{ conversationId: string, upToMessageId: string }`
- **Behavior changes**:
  - Delegates directly to single-RPC `mark_conversation_read_up_to(conversation_id, up_to_message_id)` with zero message ciphertext downloads, clearing arbitrary unread backlogs (>100 messages).
  - Fails closed if caller is not a member or `upToMessageId` does not belong to `conversationId`.

---

## 2. New Commands

All new commands are registered in `tauri::generate_handler!` in `src-tauri/src/lib.rs` and exposed via `src/lib/tauri-client.ts`.

### `contact_list_requests`
Lists incoming pending requests, outgoing pending requests, and users blocked by the caller.
- **Args**: none
- **Returns**: `ContactRequestsOverviewDto`
  ```ts
  {
    incoming: ContactRequestDto[];
    outgoing: ContactRequestDto[];
    blocked: BlockedUserDto[];
  }
  ```
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `NETWORK_ERROR`.

### `contact_respond_request`
Accepts or declines an incoming pending contact request.
- **Args**: `{ requesterId: string, accept: boolean }`
- **Returns**: `void`
- **Side effects**: Emits `realtime:contact_added` on success so local UI refreshes contacts and requests.
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`, `NOT_FOUND`, `FORBIDDEN` (`CONTACT_BLOCKED`).

### `contact_remove`
Removes an accepted mutual contact (and any stray pending request between the pair).
- **Args**: `{ contactUserId: string }`
- **Returns**: `void`
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`.

### `contact_block`
Blocks a user (from a pending request or accepted contact), severing any contact/request relationship without altering existing group memberships.
- **Args**: `{ targetUserId: string }`
- **Returns**: `void`
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`, `CONFLICT` (self-block).

### `contact_unblock`
Removes a block placed by the caller. Does not automatically re-add the user as an accepted contact.
- **Args**: `{ targetUserId: string }`
- **Returns**: `void`
- **Errors**: `NOT_AUTHENTICATED`, `SESSION_LOCKED`, `INVALID_ID`.

---

## 3. Realtime & Notification Contract Updates

- **Locked-session incoming `messages` `INSERT`**:
  - Must NOT call `fetch_and_decrypt_single_message` or emit `realtime:message_upsert`.
  - When `sender_id != current_user`, window is unfocused/hidden, and `conversation_id` is NOT in `session.muted_conversation_ids`: dispatches sealed desktop notification (`title: "Bloop"`, `body: "New encrypted message"`).
  - When `conversation_id` IS in `session.muted_conversation_ids`: zero desktop notifications and zero taskbar badge updates.
- **Contact relationship Realtime events**:
  - `contacts` (`*` events) and `contact_requests` (`*` events) both emit `realtime:contact_added` to trigger `refreshContactsAndConversations()` (which refreshes accepted contacts, requests overview, and conversations).
- **Preferences synchronization on session start**:
  - Frontend calls `preferences_update({ mutedConversationIds })` immediately after login/restore/unlock when local per-user muted IDs differ from Rust's session state, ensuring immediate notification and taskbar badge enforcement.
