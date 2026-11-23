# Data Model: Sidebar Contacts Tab

**Feature**: `005-sidebar-contacts-tab`  
**Date**: 2026-11-22

This feature is purely a frontend presentation and state reorganization within the WebView UI (`src/`). No database tables, Supabase RPCs, Tauri IPC DTOs, or DPAPI session structures are added or modified.

## UI State & View Entities

### 1. `SidebarTab` (New Type)

Represents the active top-level view in the left sidebar.

- **Type**: `"conversations" | "contacts"`
- **Owner**: `App` (`src/App.tsx`)
- **Initial Value**: `"conversations"`
- **Persistence**: None (ephemeral per session).

**State Transitions**:

| Trigger | From | To | Side Effects |
|---------|------|----|--------------|
| App boot / sign-in | — | `"conversations"` | Default view |
| User clicks tab / presses arrow key in tablist | `"conversations"` | `"contacts"` | Renders Add Contact form + vertical contact list |
| User clicks tab / presses arrow key in tablist | `"contacts"` | `"conversations"` | Renders conversation filter, unread controls, and conversation list |
| User clicks contact row & `conversationStartDirect` succeeds | `"contacts"` | `"conversations"` | Opens direct chat in main stage (`selectedConversationId = conv.id`), highlights row |
| User clicks contact row & `conversationStartDirect` fails | `"contacts"` | `"contacts"` (unchanged) | Displays inline `contactError` message |
| User presses `/` shortcut outside editable fields | `"contacts"` | `"conversations"` | Focuses `#sidebar-conversation-filter` on next animation frame |
| User switches account (`user?.id` changes) or signs out | Any | `"conversations"` | Prevents cross-session UI state leakage |

### 2. `ContactDto` (Existing, Unchanged)

Defined in `src/lib/types.ts`:

| Field | Type | Usage in Contacts Tab |
|-------|------|-----------------------|
| `id` | `string` | React key, presence lookup (`onlineUserIds.has(id)`), direct chat start target, final sort tie-breaker |
| `username` | `string` | Secondary line (`@${username}`), truncated with ellipsis, secondary sort tie-breaker |
| `display_name` | `string` | Primary line (truncated), initials fallback (first letter uppercase), primary alphabetical sort key |
| `avatar_url` | `string \| null` | Contact avatar image; falls back to initials badge when `null` or present in `failedAvatars` |
| `is_online` | `boolean` | Combined with `onlineUserIds.has(id)` for live online indicator and online-first sorting |

### 3. `OrderedContacts` (Derived View Model)

Computed via `sortContactsForSidebar(contacts: ContactDto[], onlineUserIds: Set<string>): ContactDto[]` in `src/lib/ui-polish.ts`:

- **Validation / Ordering Rules**:
  1. Effective online status: `isOnline(c) = c.is_online || onlineUserIds.has(c.id)`.
  2. Online contacts precede offline contacts.
  3. Within each online/offline group, contacts are sorted ascending by `display_name` (case-insensitive via `localeCompare` with `{ sensitivity: "base" }`).
  4. Equal display names tie-break by `username` (case-insensitive), then `id`.
  5. Input array is never mutated.

### 4. Local Ephemeral UI States in `Sidebar` (Existing, Relocated)

| State | Type | Scope | Notes |
|-------|------|-------|-------|
| `usernameInput` | `string` | Contacts tabpanel | Exact username input; cleared on successful add, preserved on error |
| `searching` | `boolean` | Contacts tabpanel | Disables submit while `onAddContactByUsername` is in flight |
| `searchError` | `string \| null` | Contacts tabpanel | Inline error shown below Add Contact form on lookup failure |
| `startingContactId` | `string \| null` | Contacts tabpanel | Prevents duplicate concurrent `onStartDirectChat` calls across all contact rows |
| `contactError` | `string \| null` | Contacts tabpanel | Inline error shown if `onStartDirectChat` fails |
| `failedAvatars` | `Set<string>` | Both tabs | Tracks broken avatar URLs so images fall back to initials badge |
| `conversationQuery` | `string` | Conversations tabpanel | Existing conversation filter query |
| `unreadOnly` | `boolean` | Conversations tabpanel | Existing unread-only filter toggle |
| `markingAllRead` | `boolean` | Conversations tabpanel | Existing mark-all-as-read guard |
| `pinnedIds` | `string[]` | Conversations tabpanel | Existing per-user pinned conversation IDs |
