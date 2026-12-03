# Tauri IPC Contract: Daily Chat Controls & Privacy Polish

**Feature**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

All backend, cryptographic, storage, and OS calls pass through `src/lib/tauri-client.ts` using DTOs in `src/lib/types.ts`. Private keys, wrapping keys, and raw epoch keys never cross the IPC boundary.

> During implementation, mirror all new/updated commands, DTOs, and events into `specs/001-private-talk-chat/contracts/tauri-ipc.md` per `AGENTS.md`.

---

## 1. New IPC Commands

### `conversation_set_disappearing_timer`

Sets or disables the per-conversation disappearing-message timer (`Off`, `1h`, `24h`, `7d`) and atomically posts a persistent, Ed25519-signed encrypted timeline notice.

- **Request**:
  ```ts
  {
    conversationId: string;        // UUID
    ttlSeconds: 3600 | 86400 | 604800 | null; // null = Off
  }
  ```
- **Response**: `ConversationDto` (updated conversation with `disappearing_ttl_seconds` and `disappearing_updated_at`).
- **Side Effects**:
  - If group has `needs_rekey == true`, rotates group epoch key first (`ensure_group_rekeyed_for_send`).
  - Atomically updates `conversations.disappearing_ttl_seconds` and inserts signed `SystemNoticeEnvelope::DisappearingTimerChanged` message (`expires_at = NULL`).
  - Emits `realtime:conversation_updated` and `realtime:message_upsert` for the notice message.
- **Fail-Closed Errors**:
  - `SESSION_LOCKED` / `UNAUTHENTICATED`: session locked or missing.
  - `INVALID_ID`: malformed `conversationId`.
  - `VALIDATION_ERROR`: `ttlSeconds` not in `{null, 3600, 86400, 604800}`.
  - `FORBIDDEN`: caller is not a conversation member, direct chat is blocked, OR conversation is a group and caller is not `host_id`.
  - `NETWORK_ERROR`: offline/unreachable (UI must not show a false active timer badge).

### `conversation_quick_emoji_set`

Sets or resets the local per-conversation quick-send emoji (empty-composer button; default `👍`). Strictly local DPAPI storage — zero network calls.

- **Request**:
  ```ts
  {
    conversationId: string;   // UUID
    emoji: string | null;     // null or "" resets to default "👍"
  }
  ```
- **Response**: `EmojiPreferencesDto`:
  ```ts
  {
    quick_send_emojis: Record<string, string>; // conversation_id -> emoji
    quick_reaction_emojis: string[];           // 6 emojis (or empty -> defaults)
  }
  ```
- **Side Effects**:
  - Persists atomically to `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi`.
  - Emits `preferences:emoji_preferences_updated` with `EmojiPreferencesDto`.
- **Fail-Closed Errors**:
  - `SESSION_LOCKED` / `UNAUTHENTICATED`
  - `INVALID_ID`: malformed `conversationId`.
  - `VALIDATION_ERROR`: emoji is not a valid single entry in `OFFLINE_EMOJI_CATALOG` (`is_valid_reaction_emoji`).

### `quick_reactions_set`

Customizes the user's 6 global hover quick-reaction emojis (or resets to defaults when `null`). Strictly local DPAPI storage — zero network calls.

- **Request**:
  ```ts
  {
    emojis: string[] | null; // null resets to defaults; when non-null, exact length 6, all unique & valid
  }
  ```
- **Response**: `EmojiPreferencesDto`
- **Side Effects**:
  - Persists atomically to `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi`.
  - Emits `preferences:emoji_preferences_updated` with `EmojiPreferencesDto`.
- **Fail-Closed Errors**:
  - `SESSION_LOCKED` / `UNAUTHENTICATED`
  - `VALIDATION_ERROR`: length != 6, duplicate emoji, or any emoji fails `is_valid_reaction_emoji`.

---

## 2. Modified IPC Commands (Backward-Compatible Optional Parameters)

### `message_send`

Adds optional `replyQuoteText` and `attachmentIsSpoiler`:

```ts
messageSend(
  conversationId: string,
  text?: string,
  attachmentPath?: string,
  replyToMessageId?: string,
  pastedAttachment?: PastedAttachmentInput,
  linkPreview?: LinkPreviewDto | null,
  replyQuoteText?: string | null,       // new (1..=300 chars; requires replyToMessageId)
  attachmentIsSpoiler?: boolean         // new (only valid when inline image/video attached)
): Promise<MessageDto>
```

- **Validation**:
  - Rejects `replyQuoteText` if `replyToMessageId` is absent or trimmed length > 300 chars (`VALIDATION_ERROR`).
  - Rejects `attachmentIsSpoiler == true` if no attachment or attachment is non-media `AttachmentKind::File` (`VALIDATION_ERROR`).
  - Automatically computes `expires_at = floor_sec(now) + ttl` when the conversation has an active `disappearing_ttl_seconds`.

### `outbox_enqueue` & `outbox_enqueue_batch`

- `outbox_enqueue`: adds optional `replyQuoteText?: string | null` and `attachmentIsSpoiler?: boolean`.
- `OutboxBatchItemInput`: adds optional `reply_quote_text?: string | null` and `attachment_is_spoiler?: boolean`.
- When flushed upon reconnect, each queued item adopts the conversation's active `disappearing_ttl_seconds` at actual delivery time.

### `search_messages`

- Signature unchanged: `searchMessages(query: string, conversationId?: string, limit = 50): Promise<SearchResultsDto>`.
- Now parses local filter tokens (`from:`, `has:file`, `has:media`, `has:link`, `on:YYYY-MM-DD`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`) in addition to free-text keywords (and executes filter-only queries with zero free text).
- Matches `from:` against sender username, original display name, active user's DPAPI `contact_nicknames`, and `from:me`.
- Excludes removed, verification-failed, and expired (`expires_at <= now`) messages.

---

## 3. DTO Extensions (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

### `DecryptionStatus`

```ts
export type DecryptionStatus = "verified" | "verification_failed" | "removed" | "expired";
```

### `SystemNoticeDto` *(New)*

```ts
export type SystemNoticeDto = {
  kind: "disappearing_timer_changed";
  ttl_seconds: number | null;
};
```

### `ConversationDto` (Extended)

```ts
disappearing_ttl_seconds: number | null; // null | 3600 | 86400 | 604800
```

### `MediaAttachmentDto` & `SharedMediaItemDto` (Extended)

```ts
is_spoiler: boolean;
```

### `MessageReplyPreviewDto` (Extended)

```ts
quoted_text: string | null;       // Non-null only when status === "verified"
attachment_is_spoiler: boolean;   // Masks attachment label as [Spoiler photo] / [Spoiler video]
```

### `MessageDto` (Extended)

```ts
expires_at: string | null;           // RFC3339 whole-second UTC timestamp or null
system_notice: SystemNoticeDto | null;
```

### `OutboxItemDto` (Extended)

```ts
reply_quote_text: string | null;
attachment_is_spoiler: boolean;
```

### `SearchResultsDto` (Extended)

```ts
invalid_filters: string[]; // Non-empty when query contained malformed filter tokens
```

### `SessionRestoreDto` (Extended)

```ts
quick_send_emojis: Record<string, string>; // Empty when locked/unauthenticated
quick_reaction_emojis: string[];           // Empty when locked/unauthenticated (defaults applied in UI)
```

---

## 4. New Tauri Events

### `realtime:messages_expired`

Emitted whenever disappearing messages are purged locally or remotely (background tick, unlock sweep, conversation load, or Realtime `DELETE`).

```ts
{
  conversation_id: string;
  message_ids: string[];
}
```

**Frontend handling (`useRealtimeEvents.ts` / `useConversationMessages.ts`)**:
- Immediately removes matching `message_ids` from the open timeline, pinned messages list, top pinned banner, Vault Inspector shared items, saved bookmarks list, and active lightbox (stepping to next valid item or closing lightbox if none remain).
- Updates any remaining child message whose `reply_to.message_id` is in `message_ids` so `reply_to` degrades immediately to `{ status: "expired", text: null, quoted_text: null, has_attachment: false }`.

### `preferences:emoji_preferences_updated`

Emitted locally after `conversation_quick_emoji_set` or `quick_reactions_set`.

```ts
{
  quick_send_emojis: Record<string, string>;
  quick_reaction_emojis: string[];
}
```

---

## 5. Fail-Closed UI Contract

- **Expired / Tampered Messages**: Never render plaintext, attachments, link previews, or quoted text when `status === "verification_failed"` or `expires_at <= now`.
- **Disappearing Timer Controls**: Hide/disable timer editing for non-host members in group chats (read-only display only); surface server errors cleanly without optimistically flipping the active timer badge.
- **Spoiler Media**: Always default `revealed = false` on mount, on `spoilerResetVersion` increment (window blur, session lock, conversation switch), and on lightbox item change. Pause `<video>` immediately on re-blur.
- **Quote-Selected Reply**: Ignore selections across multiple bubbles, whitespace-only selections, masked spoiler spans (`data-spoiler-masked="true"`), and removed/unverified/system-notice messages; replace any revealed spoiler span text within the selection with `[Spoiler]`.
- **Zero-Leakage Logging**: Never log search queries, filter tokens, quoted excerpts, spoiler flags/filenames, or message plaintexts in Rust `tracing`, `AppError`, or console output.
