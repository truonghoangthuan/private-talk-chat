# Tauri IPC Contracts: Feature 019

**Feature**: `019-zahoo-rebrand-chat-features`
**Date**: 2026-12-11

These contracts extend `specs/001-private-talk-chat/contracts/tauri-ipc.md`. Private keys, wrapping keys, and raw epoch keys NEVER cross IPC.

---

## 1. New Command: `conversation_leaderboard`

Computes and returns the full-history message leaderboard for all current members of a conversation.

### Request
```ts
invoke<ConversationLeaderboardDto>("conversation_leaderboard", {
  conversationId: string,
})
```

### Response (`ConversationLeaderboardDto`)
```json
{
  "conversation_id": "uuid",
  "total_messages": 42,
  "entries": [
    {
      "rank": 1,
      "user_id": "uuid",
      "username": "alice",
      "display_name": "Alice",
      "avatar_url": "https://...",
      "message_count": 28
    },
    {
      "rank": 2,
      "user_id": "uuid",
      "username": "bob",
      "display_name": "Bob",
      "avatar_url": null,
      "message_count": 14
    }
  ]
}
```

### Security & Error Semantics (Fail-Closed)
- Requires an unlocked active session (`UNAUTHENTICATED` / `SESSION_LOCKED` otherwise).
- Validates `conversationId` as UUID (`INVALID_ID` on malformed input).
- Calls `list_conversation_members` and verifies caller is a current member; returns `FORBIDDEN` (`"Not a conversation member."`) if caller is not a member or was removed.
- Decrypts historical envelopes strictly in Rust memory (`SearchIndex`); skips removed messages, expired messages, verification-failed messages, and `system_notice` envelopes.
- Includes all current conversation members (including members with `message_count: 0`); excludes departed/removed members.
- Deterministic sort: `message_count DESC`, then case-insensitive effective display name (applying `contact_nicknames`) `ASC`, then `username ASC`, then `user_id ASC`.

---

## 2. Modified Commands: `preferences_get` & `preferences_update`

### `preferences_get` Response Addition
Adds `taskbar_badge_style` to `DesktopPreferencesDto`:
```json
{
  "notification_privacy": "sealed",
  "close_to_tray": true,
  "lock_on_windows_lock": true,
  "idle_lock_minutes": 15,
  "notification_sound_enabled": true,
  "launch_at_startup": false,
  "send_read_receipts": true,
  "show_typing_indicators": true,
  "generate_link_previews": true,
  "share_last_active": true,
  "taskbar_badge_style": "count"
}
```

### `preferences_update` Request Addition
Adds optional field `taskbarBadgeStyle` (Rust parameter `taskbar_badge_style: Option<TaskbarBadgeStyle>`):
```ts
invoke<DesktopPreferencesDto>("preferences_update", {
  // ...existing optional fields...
  taskbarBadgeStyle?: "count" | "dot",
})
```

### Behavior & Side Effects
- Persists `taskbar_badge_style` atomically into `%LOCALAPPDATA%\PrivateTalk\<profile_or_default>\preferences.json`.
- Immediately calls `refresh_taskbar_badge(&app, &state).await`, updating the live Windows `ITaskbarList3::SetOverlayIcon` badge without requiring an app restart.
- Invalid enum values are rejected at deserialization before mutating preferences (fail-closed).

---

## 3. UI-Only Contracts (No New IPC)

### `UserProfileCard`
- Consumes in-memory participant metadata already returned in `MessageDto`, `ConversationMemberDto`, and `ConversationLeaderboardEntryDto` (`userId`, `username`, `displayName`, `avatarUrl`).
- Never opens when `target.userId === currentUserId`.
- Rendered inside the main blurred workspace container (below `privacyShieldOverlay`) so focus loss obscures the card.
- Dismisses on outside pointer click, Escape key, repeated click on the same avatar, or active conversation change.
