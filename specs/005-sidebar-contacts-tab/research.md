# Phase 0 Research: Sidebar Contacts Tab

**Feature**: `005-sidebar-contacts-tab`  
**Date**: 2026-11-22

## Research Decisions

### 1. Tab Switcher Implementation (Native WAI-ARIA vs. New Dependency)

- **Decision**: Implement the two-tab switcher directly in `src/components/layout/Sidebar.tsx` using semantic HTML `<button>` elements with WAI-ARIA `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, `tabIndex` roving focus, `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation, and `role="tabpanel"` / `aria-labelledby`, styled to match the existing segmented tab switcher in `src/components/chat/ChatHeader.tsx`.
- **Rationale**:
  - Constitution ("Dependency Hygiene" & "Simplicity & Minimal Attack Surface") favors avoiding unnecessary third-party dependencies.
  - `@radix-ui/react-tabs` is not currently installed in `package.json`, and `ChatHeader.tsx` already establishes the exact visual segmented-control tab pattern (`bg-[var(--bg-canvas)] border border-[var(--border-hairline)]` container with `#6366F1` active pill).
  - Two static tabs (`conversations` and `contacts`) need ~15 lines of keyboard handling for full WAI-ARIA Tabs compliance.
- **Alternatives considered**:
  - Installing `@radix-ui/react-tabs`: Rejected because adding a new package for a two-button switcher violates dependency minimization and duplicates styling already done in `ChatHeader.tsx`.
  - CSS-only visibility (`hidden` class) keeping both panels mounted: Rejected because unmounting the inactive panel keeps DOM/accessibility clean and avoids hidden focusable elements; the `/` shortcut cleanly switches tabs and focuses `#sidebar-conversation-filter` on the next animation frame.

### 2. Ownership of Active Sidebar Tab State

- **Decision**: Lift `sidebarTab: "conversations" | "contacts"` state to `src/App.tsx` and pass `activeTab` and `onTabChange` props into `Sidebar` (mirroring how `App.tsx` already owns `activeTab: "messages" | "pinned"` for `ChatHeader`).
- **Rationale**:
  - `App.tsx` owns the global `/` keyboard shortcut (`shouldFocusConversationFilter`), account lifecycle (`user?.id` changes / logout), and `onStartDirectChat` completion (`conversationStartDirect` -> `setSelectedConversationId`).
  - Keeping `sidebarTab` in `App.tsx` lets all three cross-cutting flows (reset on account switch/sign-out, `/` shortcut switching to Conversations + focusing `#sidebar-conversation-filter`, and switching to Conversations on successful direct chat start while staying on Contacts on error) work directly without imperative refs or custom DOM events.
- **Alternatives considered**:
  - Keeping `sidebarTab` local inside `Sidebar.tsx` and using `useImperativeHandle` or custom `window` events for `/`: Rejected as unnecessary indirection when `App.tsx` is the single caller of `Sidebar` and already follows the controlled-tab pattern with `ChatHeader`.

### 3. Contact Ordering Algorithm

- **Decision**: Add a pure, deterministic helper `sortContactsForSidebar(contacts: ContactDto[], onlineUserIds: Set<string>): ContactDto[]` in `src/lib/ui-polish.ts`.
  - Primary key: live online status (`contact.is_online || onlineUserIds.has(contact.id)`), online (`true`) before offline (`false`).
  - Secondary key: case-insensitive alphabetical order by `display_name` (`localeCompare(..., undefined, { sensitivity: "base" })`).
  - Tie-breaker: case-insensitive `username`, then `id` for stable ordering when two contacts share a display name.
  - Non-mutating: returns a new sorted array without mutating the input `contacts` prop.
- **Rationale**: Matches FR-005 and the existing architecture where pure sidebar presentation logic (`sortConversationsForSidebar`, `filterConversations`, `filterUnreadOnlyConversations`) lives in `src/lib/ui-polish.ts` and is unit-tested in `src/lib/ui-polish.test.ts`.
- **Alternatives considered**:
  - Sorting inline in `Sidebar.tsx`: Rejected because pure logic in `ui-polish.ts` is directly unit-testable with Vitest (`npm test`) without requiring DOM rendering.

### 4. Narrow-Sidebar Overflow & Layout Fit (`220px`–`480px`)

- **Decision**:
  - Use a full-width two-column segmented tablist (`grid grid-cols-2` or `flex` with `flex-1 min-w-0`) so both tabs fit cleanly even at `MIN_SIDEBAR_WIDTH = 220px` (`src/lib/ui-polish.ts`).
  - Cap the Conversations unread badge at `99+` (consistent with existing unread badges in `Sidebar.tsx`).
  - Constrain the Contacts scroll container with `flex-1 overflow-y-auto overflow-x-hidden` and every contact row with `w-full flex items-center gap-3 min-w-0` + `min-w-0 flex-1` text container + `truncate` on both `display_name` and `@username`.
  - Keep the Add Contact form inside the Contacts panel with `min-w-0` on the input wrapper so it never causes horizontal overflow at `220px`.
- **Rationale**: `AppShell.tsx` allows users to drag the sidebar as narrow as `220px`. Applying `min-w-0` and `truncate` across the tab bar, add-contact form, and contact rows guarantees SC-001 (zero horizontal scrollbars for 0–100 contacts across all supported desktop widths).
- **Alternatives considered**:
  - Fixed-width horizontal pills or wrapping rows: Rejected because pills caused the original horizontal-scroll bug and multi-line wrapping bloats row height for long usernames.

### 5. Security, IPC, and Storage Impact

- **Decision**: Zero changes to Rust (`src-tauri/`), Tauri IPC (`src/lib/tauri-client.ts`), Supabase schema/RLS (`supabase/`), or DPAPI storage.
- **Rationale**: All required data (`ContactDto`, `ConversationDto`, `onlineUserIds`) and commands (`contact_add_by_username`, `conversation_start_direct`) already exist and comply with the Bloop Constitution. Active tab state is session-ephemeral (resets to `"conversations"` on sign-in, sign-out, account switch, or restart) and never touches disk or IPC.
- **Alternatives considered**: Persisting active tab in `localStorage` — explicitly out of scope per spec Assumptions.
