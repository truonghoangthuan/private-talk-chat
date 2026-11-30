# Tauri IPC & Event Contract: Daily Chat Essentials & Desktop Usability Suite

**Feature**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

All backend cryptography, Windows DPAPI storage, HKCU startup registry operations, and Supabase network traffic remain strictly inside Rust (`src-tauri/src/`). Private keys, wrapping keys, and epoch keys never cross IPC. Every new session-scoped command calls `state.ensure_active_session().await?` and fails closed with `SESSION_LOCKED` or `NOT_AUTHENTICATED` when locked or signed out.

---

## 1. Extended & New DTOs (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

### 1.1 Availability & Presence (`FR-003`)
```ts
export type AvailabilityStatus = "available" | "busy" | "dnd" | "away" | "offline";

export interface PresenceInfoDto {
  availability: AvailabilityStatus;
  status_note: string | null;
}
```
- Extended on `ContactDto` and `ConversationMemberDto`:
  - `availability: AvailabilityStatus` (alongside existing `is_online: boolean` where `is_online === (availability !== "offline")`)
  - `status_note: string | null`
- Extended on `SessionRestoreDto` (populated only when `status === "unlocked"`; defaults/empty when `locked` or `unauthenticated`):
  - `my_availability: AvailabilityStatus`
  - `my_status_note: string | null`
  - `archived_conversation_ids: string[]`
  - `timed_mutes: Record<string, TimedMuteDto>`
  - `bookmarked_message_ids: string[]`

### 1.2 Multi-File Staging & Outbox Batch (`FR-001`)
```ts
export interface StagedFilePreviewDto {
  file_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: AttachmentKind;
  is_executable: boolean;
  preview_data_url: string | null;
  error: string | null;
}

export interface OutboxBatchItemInput {
  text?: string;
  attachment_path?: string;
  reply_to_message_id?: string;
  pasted_attachment?: PastedAttachmentInput;
}
```

### 1.3 Vault Inspector Shared Items (`FR-002`, `FR-010`)
```ts
export interface SharedMediaItemDto {
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  created_at: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: "image" | "video";
  media_url: string;
}

export interface SharedFileItemDto {
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  created_at: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  is_executable: boolean;
}

export interface SharedLinkItemDto {
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  created_at: string;
  url: string;
}

export interface ConversationSharedItemsDto {
  conversation_id: string;
  media: SharedMediaItemDto[];
  files: SharedFileItemDto[];
  links: SharedLinkItemDto[];
}
```

### 1.4 Reaction Attribution (`FR-004`)
```ts
export interface ReactionReactorDto {
  user_id: string;
  display_name: string;
}

export interface ReactionSummaryDto {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
  reactors: ReactionReactorDto[];
}
```

### 1.5 Saved Bookmarks (`FR-005`)
```ts
export interface SavedBookmarkDto {
  conversation_id: string;
  conversation_title: string;
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  text_preview: string | null;
  attachment_file_name: string | null;
  message_created_at: string;
  saved_at: string;
}

export interface BookmarkToggleResultDto {
  saved: boolean;
  bookmarked_message_ids: string[];
}
```

### 1.6 Timed Mute & Desktop Preferences (`FR-006`, `FR-007`, `FR-008`)
```ts
export interface TimedMuteDto {
  muted_until: string; // RFC3339 UTC
  previous_mode: ConversationAlertMode;
}

export interface DesktopPreferencesDto {
  notification_privacy: NotificationPrivacyMode;
  close_to_tray: boolean;
  lock_on_windows_lock: boolean;
  idle_lock_minutes: IdleLockMinutes;
  notification_sound_enabled: boolean;
  launch_at_startup: boolean;
  send_read_receipts: boolean;
  show_typing_indicators: boolean;
}
```

### 1.7 Encrypted Group Quick Polls (`FR-011`)
```ts
export interface PollVoterDto {
  user_id: string;
  display_name: string;
}

export interface PollOptionStateDto {
  index: number;
  label: string;
  vote_count: number;
  voted_by_me: boolean;
  voters: PollVoterDto[];
}

export interface PollStateDto {
  question: string;
  allow_multiple: boolean;
  options: PollOptionStateDto[];
  total_voters: number;
  is_closed: boolean;
  closed_by_id: string | null;
  closed_by_display_name: string | null;
  closed_at: string | null;
}
```
- Extended on `MessageDto`:
  - `poll: PollStateDto | null` (`null` for non-poll, removed, or `verification_failed` messages).

---

## 2. New & Modified Tauri Commands

| Command | Arguments | Returns | Fail-Closed / Security Rules |
| --- | --- | --- | --- |
| `attachment_stage_preview` | `filePaths: string[]` | `StagedFilePreviewDto[]` | Requires unlocked session; caps at 10 paths; validates non-empty & `<= 50 MiB`; generates image thumbnails strictly in RAM (direct `<= 2 MiB` or WIC resize `<= 256px`); zero temp files; per-item `error` returned without aborting valid items. |
| `outbox_enqueue_batch` | `conversationId: string`, `items: OutboxBatchItemInput[]` | `OutboxItemDto[]` | Requires unlocked session; enforces `1..=10` items; validates every item before single atomic DPAPI write; stores pasted blobs in RAM (`<= 150 MiB` total, `<= 50 MiB` per file); triggers single-flight `outbox_flush_core`. |
| `conversation_list_shared_items` | `conversationId: string` | `ConversationSharedItemsDto` | Requires unlocked session + active conversation membership; hydrates encrypted history into RAM `SearchIndex` fail-closed; excludes removed & unverified messages; returns `http://`/`https://` links only; zero plaintext queried from server. |
| `presence_set_status` | `availability: AvailabilityStatus`, `statusNote?: string \| null` | `PresenceInfoDto` | Requires unlocked session; rejects `"offline"` as manual selection (`INVALID_AVAILABILITY`); validates trimmed `statusNote <= 60` chars (strips control chars); persists in DPAPI session; broadcasts via `presence:global` and emits `realtime:presence_changed`. |
| `bookmark_toggle` | `conversationId: string`, `messageId: string` | `BookmarkToggleResultDto` | Requires unlocked session + active membership; cryptographically verifies target message is `Verified` and `!is_removed` before adding (`VERIFICATION_FAILED` / `MESSAGE_REMOVED` otherwise); max 500 bookmarks; sealed in DPAPI session. |
| `bookmark_list` | *(none)* | `SavedBookmarkDto[]` | Requires unlocked session (`SESSION_LOCKED` while locked); filters out departed conversations, removed messages, and `VerificationFailed` messages; reflects latest verified edited text; prunes stale entries from DPAPI session; sorted `saved_at DESC`. |
| `preferences_update` *(extended)* | Existing fields + `launchAtStartup?: boolean`, `sendReadReceipts?: boolean`, `showTypingIndicators?: boolean`, `archivedConversationIds?: string[]`, `timedMutes?: Record<string, TimedMuteDto>` | `DesktopPreferencesDto` | Validates `timedMutes` (`previous_mode != "muted"`). Updates HKCU `Run` registry before persisting `launch_at_startup` (returns `STARTUP_REGISTRY_ERROR` on OS failure without flipping stored value). Refreshes taskbar badge. |
| `message_mark_seen` *(behavior update)* | `conversationId: string`, `upToMessageId: string` | `void` | When `send_read_receipts == false`: skips `rpc_mark_conversation_read_up_to` (0 server writes), advances `local_read_watermarks[cid]` in DPAPI session, refreshes local taskbar badge. |
| `conversation_mark_all_read` *(behavior update)* | *(none)* | `number` | When `send_read_receipts == false`: skips `rpc_mark_all_conversations_read`, advances `local_read_watermarks` locally for all active conversations, sets taskbar badge to 0. |
| `typing_set_status` *(behavior update)* | `conversationId: string`, `isTyping: boolean` | `void` | When `show_typing_indicators == false`: returns `Ok(())` immediately without broadcasting any Phoenix frame. |
| `poll_create` | `conversationId: string`, `question: string`, `options: string[]`, `allowMultiple: boolean` | `MessageDto` | Requires unlocked session, active group membership (`is_group == true`, else `FORBIDDEN`); rotates epoch if `needs_rekey`; validates question `1..=200` chars & `2..=6` options `1..=80` chars; encrypts & signs inside `EncryptedMessageEnvelope`. |
| `poll_vote` | `conversationId: string`, `messageId: string`, `optionIndices: number[]` | `PollStateDto` | Requires unlocked session, active group membership, verified open group poll; rotates epoch if `needs_rekey`; rejects if closed (`POLL_CLOSED`); validates indices against option count & `allow_multiple`; encrypts/signs `EncryptedPollVoteEnvelope` or deletes row if `optionIndices` is empty. |
| `poll_close` | `conversationId: string`, `messageId: string` | `PollStateDto` | Requires unlocked session, active group membership, verified group poll, AND caller is poll creator or group host (`FORBIDDEN` otherwise); rotates epoch if `needs_rekey`; signs `poll_closures` row with Ed25519; idempotent if already closed by authorized actor. |

---

## 3. Tauri Events (`Rust -> WebView`)

| Event Name | Payload | Trigger |
| --- | --- | --- |
| `realtime:presence_changed` *(extended)* | `{ online_user_ids: string[], presence_by_user: Record<string, PresenceInfoDto> }` | Phoenix `presence_state`, `presence_diff`, or local `presence_set_status` / lock / unlock |
| `realtime:poll_updated` *(new)* | `{ conversation_id: string, message_id: string, poll: PollStateDto }` | Realtime `postgres_changes` on `poll_votes` or `poll_closures` |
| `preferences:conversation_organization_updated` *(new)* | `{ conversation_alert_modes: Record<string, ConversationAlertMode>, muted_conversation_ids: string[], timed_mutes: Record<string, TimedMuteDto>, archived_conversation_ids: string[] }` | Background timed-mute expiry sweep or auto-unarchive on incoming message |

---

## 4. Capabilities & CSP Compliance

- `src-tauri/capabilities/default.json`: **No new permissions required** (`dialog:allow-open` already permits multi-select file picking; startup registry writes happen strictly inside Rust).
- `src-tauri/tauri.conf.json`:
  - Main window: set `"visible": false` so `--startup-minimized` launches directly to system tray without window flash; normal startup calls `window.show()` + `window.set_focus()` in `.setup()`.
  - CSP: **Unchanged** (`img-src` already allows `data:`, `blob:`, `privatetalk-media:`, `http://privatetalk-media.localhost`; zero external domains added for emoji search or link inspection).
