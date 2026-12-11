# Data Model: Zahoo Rebrand, Conversation Leaderboard, Profile Preview & Taskbar Badge Style

**Feature**: `019-zahoo-rebrand-chat-features`
**Date**: 2026-12-11

## 1. Backend Entities & DTOs (`src-tauri/src/`)

### `TaskbarBadgeStyle` (`src-tauri/src/platform/preferences.rs`)
Persisted inside `%LOCALAPPDATA%\PrivateTalk\<profile_or_default>\preferences.json` under `DesktopPreferences`.

| Variant (Rust) | Serialized JSON | Default | Description |
|----------------|-----------------|---------|-------------|
| `Count` | `"count"` | Yes (`#[default]`) | Renders red circle overlay with unread count (`1`..`99+`). |
| `Dot` | `"dot"` | No | Renders solid red dot overlay without digits. |

**Updated `DesktopPreferences` field**:
- `#[serde(default)] pub taskbar_badge_style: TaskbarBadgeStyle`
  - Missing field in older `preferences.json` files defaults to `TaskbarBadgeStyle::Count`.

**Updated `DesktopPreferencesDto` (`src-tauri/src/commands/dto.rs`)**:
- `pub taskbar_badge_style: TaskbarBadgeStyle`

### `ConversationLeaderboardEntryDto` (`src-tauri/src/commands/dto.rs`)
Computed on demand from `SearchIndex` (strictly RAM-only, cleared on lock/sign-out) joined against current conversation members from `list_conversation_members` + `get_profiles_cached`.

| Field | Type | Validation / Rules |
|-------|------|--------------------|
| `rank` | `u32` | 1-based contiguous rank (`1..=entries.len()`). |
| `user_id` | `String` | UUID string of current conversation member. |
| `username` | `String` | Exact account username (without leading `@`). |
| `display_name` | `String` | Member profile display name (UI applies local nickname via `resolveUserDisplayName`). |
| `avatar_url` | `Option<String>` | Member avatar URL or `None`. |
| `message_count` | `u64` | Count of verified, non-removed, non-expired, non-system-notice messages sent by this member in the conversation (`>= 0`). |

### `ConversationLeaderboardDto` (`src-tauri/src/commands/dto.rs`)

| Field | Type | Rules |
|-------|------|-------|
| `conversation_id` | `String` | Target conversation UUID string. |
| `total_messages` | `u64` | Sum of `message_count` across returned current-member entries (or total counted messages by current members). |
| `entries` | `Vec<ConversationLeaderboardEntryDto>` | One entry per current conversation member, sorted by `message_count DESC`, then case-insensitive effective display name `ASC` (resolving `sess.contact_nicknames`), then `username ASC`, then `user_id ASC`. |

### `SearchIndex` Integrity Updates (`src-tauri/src/state/search_index.rs`)
- `IndexedMessage` continues storing verified, non-removed, non-expired user messages in RAM with `Zeroizing<String>`.
- Explicit exclusion guard: messages with `system_notice.is_some()` are NEVER indexed.
- Explicit inclusion fix: poll messages (`env.poll.is_some()`) ARE indexed during `hydrate_conversation_for_search` just like `indexed_message_from_dto`.
- LRU eviction consistency: if `SearchIndexInner::insert_entry` evicts an entry for `ev_cid`, `fully_synced.remove(&ev_cid)` and `oldest_cursor.remove(&ev_cid)` run so future leaderboard/shared-items queries re-hydrate cleanly rather than trusting a partially evicted cache.
- New read helper: `SearchIndex::count_messages_by_sender(&self, conversation_id: Uuid, now: DateTime<Utc>) -> HashMap<Uuid, u64>` returning per-sender counts of non-expired indexed messages for `conversation_id`.

## 2. Frontend Types (`src/lib/types.ts`)

### `TaskbarBadgeStyle`
```ts
export type TaskbarBadgeStyle = "count" | "dot";
```
Added as `taskbar_badge_style?: TaskbarBadgeStyle` (populated by backend as `"count" | "dot"`) on `DesktopPreferencesDto`.

### `ConversationLeaderboardEntryDto` & `ConversationLeaderboardDto`
Mirror the Rust DTO shapes verbatim in `src/lib/types.ts`.

### `ProfilePreviewTarget` (UI-only ephemeral state in `src/components/common/UserProfileCard.tsx`)

| Field | Type | Rules |
|-------|------|-------|
| `userId` | `string` | Must NOT equal `currentUserId` (enforced by callers and component guard). |
| `username` | `string` | Displayed as `@{username}`. |
| `displayName` | `string` | Displayed prominently; falls back to `username` if empty. |
| `avatarUrl` | `string \| null` | Rendered as image with error fallback to uppercase initials badge. |

## 3. State Transitions

1. **Taskbar Badge State (`src-tauri/src/platform/taskbar.rs`)**:
   - Atomics: `(DESIRED_BADGE_COUNT, DESIRED_BADGE_STYLE)` and `(APPLIED_BADGE_COUNT, APPLIED_BADGE_STYLE)`.
   - Skip Win32 redraw ONLY when `!force && applied_count == unread_count && applied_style == style`.
   - When `unread_count == 0`: clear overlay icon (`HICON::default()`) in both `Count` and `Dot` styles.
   - When `unread_count > 0` and `style == Dot`: render solid red dot BGRA bitmap and apply overlay with accessibility description `"Unread messages"`.
   - When `unread_count > 0` and `style == Count`: render numeric `1..99+` BGRA bitmap and apply overlay with accessibility description `"{label} unread messages"`.
2. **Startup Entry Rebrand Migration (`src-tauri/src/platform/startup.rs`)**:
   - `startup_value_name(profile)` returns `"Zahoo"` or `"Zahoo_{safe}"`.
   - `legacy_startup_value_name(profile)` returns `"Bloop"` or `"Bloop_{safe}"`.
   - Calling `set_launch_at_startup(enabled, profile)` writes or deletes `"Zahoo..."` AND deletes any legacy `"Bloop..."` value in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
   - On desktop startup (`lib.rs`), if `prefs.launch_at_startup` is `true` or legacy `"Bloop..."` exists in `HKCU\...\Run`, re-register `"Zahoo..."` with `current_exe()` and delete `"Bloop..."`.
3. **Profile Preview Card Lifecycle (`src/App.tsx`)**:
   - `null` → click another user's avatar → `{ user, anchorRect }`.
   - `{ user: A }` → click user `A`'s avatar again → `null`.
   - `{ user: A }` → click user `B`'s avatar → `{ user: B, anchorRect }`.
   - `{ user }` → outside `mousedown`, `Escape` key, or `selectedConversationId` change → `null`.
   - Window focus loss → card remains inside blurred workspace wrapper, obscured by `privacyShieldOverlay`.

## 4. Database / Supabase Schema Changes

None. Zero SQL migrations or RLS policy changes are required. Existing `list_conversation_members` and `list_messages` RLS policies enforce membership authorization and fail closed for non-members and removed members.
