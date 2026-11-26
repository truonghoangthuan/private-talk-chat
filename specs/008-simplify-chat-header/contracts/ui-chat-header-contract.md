# UI Contract: Simplified Chat Header & Timeline

**Feature**: `008-simplify-chat-header`
**Date**: 2026-11-26

## Backend / IPC / Database Contracts

- **Tauri IPC (`specs/001-private-talk-chat/contracts/tauri-ipc.md`)**: Unchanged. No commands, events, or DTO fields are added, removed, or altered.
- **Supabase Schema & Realtime (`specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`)**: Unchanged.

## Component Contracts

### `ChatHeader` (`src/components/chat/ChatHeader.tsx`)

**Props (after simplification)**:
- `conversation: ConversationDto`
- `currentUserId: string`
- `onlineUserIds: Set<string>`
- `activeTab: "messages" | "pinned"`
- `pinnedCount: number`
- `searchOpen: boolean`
- `onTabChange: (tab: "messages" | "pinned") => void`
- `onToggleSearch: () => void`
- `onOpenGroupDrawer: () => void`

**Removed props**:
- `onExportConversation`
- `density`
- `onToggleDensity`

**Rendered UI guarantees**:
1. Left identity block renders:
   - Avatar (image or initials/group icon) and online status dot.
   - Conversation title (`<h2>`, truncated on overflow).
   - `E2EE` badge with lock icon.
   - Subtitle (`<p>`):
     - Group conversation: `${conversation.members.length} members` (no `• Epoch N`).
     - Direct conversation: `"Online"` or `"Offline"`.
   - MUST NOT render `conversation.channel_fingerprint` even when non-null.
2. Right action toolbar renders only:
   - Search button (`aria-label="Search in conversation"`, `aria-pressed={searchOpen}`).
   - `role="tablist"` (`aria-label="Conversation view"`) with `Messages` and `Pinned` (with `pinnedCount`) tabs.
   - `Group Settings` button when `conversation.is_group === true`.
   - MUST NOT render any compact message spacing button or export-to-`.txt` button.

### `MessageTimeline` (`src/components/chat/MessageTimeline.tsx`)

**Removed props**:
- `density`

**Rendered UI guarantees**:
1. MUST NOT render any `epoch_divider` (`Epoch N • Key rotated`) element, including when `messages` contains items with different `epoch` values.
2. Preserves `unread_divider`, `Load earlier messages`, `NewMessageJumpButton`, scroll-to-bottom button, and all `MessageBubble` interactions.

### `MessageBubble` (`src/components/chat/MessageBubble.tsx`)

**Removed props**:
- `density`

**Rendered UI guarantees**:
1. Always renders standard comfortable spacing (`mt-1` when `isGroupedWithPrev`, `mt-4 first:mt-0` otherwise) and bubble padding (`px-3.5 py-2.5`).
2. Preserves fail-closed verification banner (`Verification failed — content blocked`), removed pill, reply jump, edit, pin, copy, search highlight, mentions, and seen avatars.
