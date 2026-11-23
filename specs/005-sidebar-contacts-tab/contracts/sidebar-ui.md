# UI & Component Contract: Sidebar Contacts Tab

**Feature**: `005-sidebar-contacts-tab`  
**Date**: 2026-11-22

No Tauri IPC commands, Tauri events, or Supabase tables/RPCs are added or modified. This contract specifies the WebView component boundary, accessibility semantics, and pure helper signature.

## 1. `Sidebar` Component Props (`src/components/layout/Sidebar.tsx`)

Extends existing `SidebarProps` with controlled tab props (matching `ChatHeaderProps`):

```ts
export type SidebarTab = "conversations" | "contacts";

interface SidebarProps {
  // ...all existing props preserved unchanged...
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
}
```

### Behavioral Guarantees

- **Shared Header** (always visible regardless of `activeTab`):
  - Application title (`Bloop`) and `Create group chat` action button (`onOpenCreateGroup`).
  - Two-tab segmented switcher (`role="tablist"`, `aria-label="Sidebar view"`):
    - **Conversations tab** (`id="sidebar-tab-conversations"`, `role="tab"`, `aria-selected={activeTab === "conversations"}`, `aria-controls="sidebar-panel-conversations"`):
      - Label: `Conversations`
      - Badge: renders unread count (`unreadConversationCount > 99 ? "99+" : unreadConversationCount`) whenever `unreadConversationCount > 0`.
    - **Contacts tab** (`id="sidebar-tab-contacts"`, `role="tab"`, `aria-selected={activeTab === "contacts"}`, `aria-controls="sidebar-panel-contacts"`):
      - Label: `Contacts ({contacts.length})`
- **Keyboard Navigation on Tablist** (FR-012):
  - Active tab has `tabIndex={0}`; inactive tab has `tabIndex={-1}` (roving tabindex).
  - `ArrowRight` / `ArrowLeft`: toggles to the other tab and moves focus to it.
  - `Home`: activates and focuses `Conversations` tab.
  - `End`: activates and focuses `Contacts` tab.
- **Conversations Tabpanel** (`id="sidebar-panel-conversations"`, `role="tabpanel"`, `aria-labelledby="sidebar-tab-conversations"`):
  - Contains conversation filter (`#sidebar-conversation-filter`), unread-only toggle, mark-all-as-read button, and vertical conversation list.
  - MUST NOT render the legacy horizontal contact strip or the Add Contact form.
- **Contacts Tabpanel** (`id="sidebar-panel-contacts"`, `role="tabpanel"`, `aria-labelledby="sidebar-tab-contacts"`):
  - Contains the Add Contact by exact username form (`placeholder="Exact username..."`, submit button, inline `searchError`).
  - Contains inline `contactError` when starting a direct chat fails.
  - When `contacts.length === 0`: displays empty-state message instructing the user to add a mutual contact by exact username.
  - When `contacts.length > 0`: renders vertical scrollable list (`overflow-y-auto overflow-x-hidden`) of contacts ordered by `sortContactsForSidebar(contacts, onlineUserIds)`.
  - Each contact row is a full-width `<button type="button">` disabled whenever `startingContactId !== null`, rendering:
    - Avatar (`w-9 h-9 rounded-full object-cover`) or initials badge fallback (`w-9 h-9 rounded-full`), with live online (`bg-[#10B981]`) / offline (`bg-slate-500`) status dot.
    - Truncated `display_name` (`text-xs font-semibold truncate`).
    - Truncated `@${username}` (`text-xs text-[var(--text-muted)] truncate`).

## 2. `App` Integration Contract (`src/App.tsx`)

- Maintains `const [sidebarTab, setSidebarTab] = useState<SidebarTab>("conversations")`.
- Resets `sidebarTab` to `"conversations"` whenever `user?.id` changes (sign-in, sign-out, account switch).
- On `onStartDirectChat(contactId)`:
  1. Calls `const conv = await tauriClient.conversationStartDirect(contactId)`.
  2. Calls `await refreshContactsAndConversations()`.
  3. Calls `setSelectedConversationId(conv.id)` and `setSidebarTab("conversations")`.
  4. If step 1 or 2 throws, the error propagates to `Sidebar.handleStartDirectChat`, which keeps `activeTab === "contacts"` and displays `contactError` inline.
- On global `/` shortcut (`shouldFocusConversationFilter`):
  1. Prevents default.
  2. Calls `setSidebarTab("conversations")`.
  3. Focuses `#sidebar-conversation-filter` via `requestAnimationFrame`.
- Privacy shield overlay (`!isWindowFocused`) wraps the entire `AppShell` and continues to blur both tabs without modification.

## 3. Pure Helper Contract (`src/lib/ui-polish.ts`)

```ts
export function sortContactsForSidebar(
  contacts: ContactDto[],
  onlineUserIds: Set<string>
): ContactDto[];
```

- Returns a new array (never mutates `contacts`).
- Online contacts (`c.is_online || onlineUserIds.has(c.id)`) precede offline contacts.
- Within each group, sorts ascending by `display_name` case-insensitively (`localeCompare` with `{ sensitivity: "base" }`), tie-breaking by `username` (case-insensitive) then `id`.
