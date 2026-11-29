# Contract: Tauri IPC, Custom Protocol & Updater Extensions (012-fix-audit-items)

**Feature**: `012-fix-audit-items`  
**Date**: 2026-11-28  
**Boundary**: WebView2 TypeScript UI (`src/`) <-> Tauri v2 Rust Core (`src-tauri/src/`)

This contract extends `specs/001-private-talk-chat/contracts/tauri-ipc.md`. All security invariants (no keys over IPC, RAM-only decrypted media, fail-closed verification, zero-leakage logs/errors) remain mandatory.

---

## 1. Updated Tauri Commands (`invoke`)

| Command | Arguments | Return Type | Contract Change |
|---------|-----------|-------------|-----------------|
| `message_list` | `{ conversationId: string, limit: number, before?: string, beforeId?: string }` | `Result<MessageDto[], AppError>` | Adds optional `beforeId` UUID tie-breaker for composite keyset pagination `(created_at, id) < (before, beforeId)`. |
| `auth_change_password` | `{ currentPassword: string, newPassword: string }` | `Result<(), AppError>` | Atomically updates auth credentials and re-encrypted key backup via single `change_account_password` RPC; fails closed with zero divergence on error. |
| `auth_recover_account` | `{ username: string, recoveryKey: string, newPassword: string }` | `Result<UserProfileDto, AppError>` | Handles persistent recovery lockout (`RECOVERY_RATE_LIMITED` / `INVALID_RECOVERY_KEY`), clears ephemeral caches, and spawns `outbox_flush_core` immediately upon activation. |
| `auth_login` / `auth_register` | Existing args | `Result<UserProfileDto, AppError>` | Clears all ephemeral in-memory caches (`media_cache`, `media_descriptor_cache`, `search_index`, `profile_cache`, `avatar_cache`, `outbox_pasted_blobs`, `recent_sent_ids`) prior to activating new session; hydrates persisted `conversation_alert_modes` for the user from `preferences.json`. |
| `conversation_add_group_member` | `{ conversationId: string, contactUserId: string }` | `Result<ConversationDto, AppError>` | Fails closed if any epoch key `1..=current_epoch` is unavailable; commits membership + wrapped keys atomically via `add_group_member_with_keys` RPC. |
| `conversation_leave_group` | `{ conversationId: string }` | `Result<(), AppError>` | Purges local caches, epoch keys, AND queued outbox items/pasted blobs for `conversationId`; emits `outbox:updated` (when changed) and `realtime:conversation_removed`. |
| `message_remove` | `{ messageId: string }` | `Result<MessageDto, AppError>` | Returns wiped `MessageDto` (`status: "removed"`, `is_removed: true`) directly after `remove_sent_message` RPC without redundant pin/read/message round-trips. |
| `search_messages` | `{ query: string, conversationId?: string, limit?: number }` | `Result<SearchResultsDto, AppError>` | Global search hydrates up to 200 most recent messages per conversation without fetching reactions/pins/seen; in-memory index strictly capped at 10,000 entries / 32 MiB with oldest-first eviction and zeroization. |
| `outbox_enqueue` | Existing args | `Result<OutboxItemDto, AppError>` | Populates `attachment_mime_type` and `attachment_kind` (`"image" \| "video" \| "file"`) on returned `OutboxItemDto`. |
| `outbox_flush` | `{}` | `Result<(), AppError>` | On transient `NETWORK_ERROR` with `retry_count < 3`, schedules deduplicated exponential backoff retry (`2s`, `4s`, `8s`) that safely no-ops if locked or signed out. |

---

## 2. Updated DTOs

### `OutboxItemDto`
```ts
export interface OutboxItemDto {
  client_id: string;
  conversation_id: string;
  text: string | null;
  attachment_file_name: string | null;
  attachment_mime_type: string | null;
  attachment_kind: AttachmentKind | null;
  reply_to_message_id: string | null;
  status: OutboxStatus;
  error_message: string | null;
  created_at: string;
}
```

---

## 3. New Tauri Real-Time Event (Rust -> WebView UI)

| Event Name | Payload DTO | Trigger Condition |
|------------|-------------|-------------------|
| `realtime:conversation_removed` | `{ conversation_id: string }` | User's `conversation_members` row is deleted (host removal or voluntary leave on any session) or the conversation row is deleted. Rust purges local caches, epoch keys, and queued outbox items for `conversation_id` before emitting. UI immediately removes the group from sidebar, clears active selection/group settings drawer if viewing it, and clears drafts. |

---

## 4. Signed Release Manifest Contract (v2)

Canonical UTF-8 string signed by `Ed25519` (`sign_release` -> `updater::validate_and_verify_manifest`):

```text
privatetalk-update-v2
<MAJOR.MINOR.PATCH>
<installer_sha256_lowercase_hex_64>
<installer_size_bytes>
<installer_file_name>
<installer_url>
<notes_trim_sha256_lowercase_hex_64>
```

**Fail-Closed Rules**:
- Any modification to `version`, `installer_sha256`, `installer_size_bytes`, `installer_file_name`, `installer_url`, or `notes` MUST reject with `UPDATE_SIGNATURE_INVALID` before displaying notes as trusted or downloading bytes.
- `installer_url` MUST parse via `Url::parse` with no userinfo (`@`), no `..` path traversal, and MUST match the official release origin prefix `https://github.com/truonghoangthuan/private-talk-chat/releases/download/` (or `http://127.0.0.1:<port>/...` / `http://localhost:<port>/...` exclusively when `allow_loopback_http` is enabled in debug/test harnesses); otherwise reject with `UPDATE_MANIFEST_INVALID`.

---

## 5. Custom Media Protocol Consolidation

- Both `privatetalk-media://` runtime handler (`register_asynchronous_uri_scheme_protocol`) and test suites exercise the same shared session-gating, URI validation, MIME allowlist, and cache lookup logic in `src-tauri/src/lib.rs` (zero duplicate auth/validation paths).
