# Tasks: Sidebar Contacts Tab

**Input**: Design documents from `/specs/005-sidebar-contacts-tab/`  
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/sidebar-ui.md`, `quickstart.md`

**Tests**: Unit tests (`src/lib/ui-polish.test.ts`) and Playwright E2E tests (`e2e/tests/sidebar-contacts.spec.ts`) are included per `plan.md` and `quickstart.md`.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (`US1`, `US2`, `US3`)
- Exact file paths are included in every task description.

## Phase 1: Setup (Test Harness Readiness)

**Purpose**: Ensure the existing E2E mock supports stateful multi-contact lists and direct chat lookup before UI implementation and E2E verification.

- [X] T001 Update `e2e/mocks/tauri-core.ts` so `contact_list` returns a stateful array seeded with both online and offline contacts (e.g. Bob online, Carol offline), `contact_add_by_username` appends added contacts to that array, and `conversation_start_direct` resolves the matching conversation by `contactUserId` (with an error-triggering contact ID or username path for failure testing)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Pure contact-ordering logic and controlled sidebar tab state shared across all user stories.

**⚠️ CRITICAL**: No user story UI work can begin until this phase is complete.

- [X] T002 [P] Implement `sortContactsForSidebar(contacts: ContactDto[], onlineUserIds: Set<string>): ContactDto[]` in `src/lib/ui-polish.ts`: never mutate input; compute effective online status `c.is_online || onlineUserIds.has(c.id)` placing online contacts before offline contacts; sort ascending within each group by `display_name` case-insensitively (`localeCompare` with `{ sensitivity: "base" }`), tie-breaking by case-insensitive `username`, then `id`
- [X] T003 [P] Add unit tests for `sortContactsForSidebar` in `src/lib/ui-polish.test.ts` verifying online-first grouping (via both `c.is_online` and `onlineUserIds`), case-insensitive alphabetical `display_name` ordering, `username` and `id` tie-breaking, empty input handling, and non-mutation of the input array
- [X] T004 Export `type SidebarTab = "conversations" | "contacts"` and add controlled props `activeTab: SidebarTab` and `onTabChange: (tab: SidebarTab) => void` to `SidebarProps` in `src/components/layout/Sidebar.tsx`, and lift `sidebarTab` state (initial `"conversations"`, reset to `"conversations"` whenever `user?.id` changes on sign-in, sign-out, or account switch) into `src/App.tsx`

**Checkpoint**: Foundation ready — user story implementation can now proceed.

---

## Phase 3: User Story 1 - Switch Between Conversations and Contacts Tabs (Priority: P1) 🎯 MVP

**Goal**: Replace the legacy horizontal scrolling contact strip with a WAI-ARIA two-tab segmented switcher (**Conversations** default with unread badge, **Contacts (N)**) and render contacts in a vertically scrollable list ordered online-first then alphabetically with zero horizontal overflow down to `220px`.

**Independent Test**: Sign in with 3+ contacts (mix of online and offline), verify **Conversations** is active by default with no horizontal contact strip above conversations, switch to **Contacts (N)** via click or keyboard arrows, confirm online-first alphabetical vertical list with avatar/initials fallback, online dot, display name, and `@username`, and confirm `scrollWidth <= clientWidth` at `220px` sidebar width.

### Implementation for User Story 1

- [X] T005 [US1] Add the WAI-ARIA segmented tab switcher (`role="tablist"`, `aria-label="Sidebar view"`) in the shared header of `src/components/layout/Sidebar.tsx` below the `Bloop` title and `Create group chat` button: **Conversations** tab (`id="sidebar-tab-conversations"`, `role="tab"`, `aria-selected={activeTab === "conversations"}`, `aria-controls="sidebar-panel-conversations"`, unread badge showing `unreadConversationCount > 99 ? "99+" : unreadConversationCount` when `unreadConversationCount > 0`) and **Contacts** tab (`id="sidebar-tab-contacts"`, `role="tab"`, `aria-selected={activeTab === "contacts"}`, `aria-controls="sidebar-panel-contacts"`, label `Contacts (${contacts.length})`), with roving `tabIndex` (`0` active / `-1` inactive) and `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard handlers that switch tabs and move focus
- [X] T006 [US1] Remove the legacy horizontal scrolling contact strip (`overflow-x-auto` pill list) from the Conversations view and wrap the conversation filter (`#sidebar-conversation-filter`), unread-only toggle, mark-all-as-read button, and conversation list in `id="sidebar-panel-conversations"` (`role="tabpanel"`, `aria-labelledby="sidebar-tab-conversations"`) rendered only when `activeTab === "conversations"` in `src/components/layout/Sidebar.tsx`
- [X] T007 [US1] Render the vertical Contacts tabpanel (`id="sidebar-panel-contacts"`, `role="tabpanel"`, `aria-labelledby="sidebar-tab-contacts"`) when `activeTab === "contacts"` in `src/components/layout/Sidebar.tsx`, using `sortContactsForSidebar(contacts, onlineUserIds)` inside a `flex-1 overflow-y-auto overflow-x-hidden` container where each contact row renders a `w-9 h-9 rounded-full` avatar (falling back to an initials badge when `avatar_url` is `null` or in `failedAvatars`), live online (`bg-[#10B981]`) / offline (`bg-slate-500`) dot, truncated `display_name` (`text-xs font-semibold truncate`), and truncated `@${username}` (`text-xs text-[var(--text-muted)] truncate`) with `min-w-0` to prevent horizontal overflow down to `220px`

**Checkpoint**: User Story 1 is complete and independently testable as the MVP.

---

## Phase 4: User Story 2 - Start a Direct Chat from the Contacts Tab (Priority: P1)

**Goal**: Clicking any contact row in the **Contacts** tab opens/starts the direct conversation in the main stage, switches the sidebar to **Conversations** with that chat highlighted, blocks concurrent clicks while in flight, and keeps the user on **Contacts** with an inline error on failure.

**Independent Test**: Open **Contacts**, click a contact row, verify the direct conversation opens and the sidebar switches to **Conversations** with that row highlighted; trigger a failed start-direct-chat request and verify the sidebar stays on **Contacts** showing the inline error; verify concurrent clicks are disabled while a request is in flight.

### Implementation for User Story 2

- [X] T008 [US2] Wire each contact row `<button type="button">` in `#sidebar-panel-contacts` in `src/components/layout/Sidebar.tsx` to `handleStartDirectChat(c.id)` with `disabled={startingContactId !== null}` to block duplicate concurrent requests, and render inline `contactError` inside `#sidebar-panel-contacts` whenever starting a direct chat fails
- [X] T009 [US2] Update `onStartDirectChat` in `src/App.tsx` to call `setSidebarTab("conversations")` alongside `setSelectedConversationId(conv.id)` only after `tauriClient.conversationStartDirect(contactId)` and `refreshContactsAndConversations()` succeed, allowing thrown errors to propagate to `Sidebar` without switching tabs

**Checkpoint**: User Stories 1 and 2 both work end-to-end.

---

## Phase 5: User Story 3 - Add a New Mutual Contact from the Contacts Tab (Priority: P2)

**Goal**: Move the "Add Contact by exact username" form exclusively into the **Contacts** tab and show a clear empty state when the user has zero mutual contacts.

**Independent Test**: Confirm the `Exact username...` input is absent on the **Conversations** tab and present inside **Contacts**; with zero contacts confirm the empty-state prompt appears; submit an unknown username to verify inline error and retryability; submit a valid exact username to verify input clears, `Contacts (N)` increments, and the new contact appears in sorted order.

### Implementation for User Story 3

- [X] T010 [US3] Move the exact-username "Add Contact" `<form>` (`placeholder="Exact username..."`, submit button disabled when `searching || !usernameInput.trim()`, inline `searchError`, `min-w-0` input wrapper for `220px` fit) out of the shared sidebar header and exclusively into `#sidebar-panel-contacts` in `src/components/layout/Sidebar.tsx`, preserving input clear on success and input retention on error
- [X] T011 [US3] Render the zero-contacts empty state inside `#sidebar-panel-contacts` in `src/components/layout/Sidebar.tsx` instructing the user to add a mutual contact by exact username above

**Checkpoint**: All three user stories are independently functional.

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Keyboard shortcut integration, test documentation cleanup, Playwright E2E coverage, and full regression verification.

- [X] T012 [P] Update the global `/` shortcut handler (`shouldFocusConversationFilter`) in `src/App.tsx` to call `setSidebarTab("conversations")` and focus `#sidebar-conversation-filter` via `requestAnimationFrame` so pressing `/` on the Contacts tab switches back to Conversations and focuses the filter input
- [X] T013 [P] Update the comment referencing the legacy contacts strip in `e2e/tests/helpers.ts`
- [X] T014 Create Playwright E2E suite in `e2e/tests/sidebar-contacts.spec.ts` covering: default **Conversations** tab & absence of horizontal contact strip, `Contacts (N)` count & vertical contact list, zero horizontal overflow (`scrollWidth <= clientWidth`) at `220px` width with long names/usernames, online-first alphabetical sorting, starting a direct chat switching to **Conversations** (and staying on **Contacts** with inline error on failure + disabling concurrent clicks), Add Contact form exclusively in **Contacts** tab + empty state + success/error flows, unread count badge on **Conversations** tab while viewing **Contacts**, keyboard tab navigation (`ArrowRight`/`ArrowLeft`/`Home`/`End`), `/` shortcut from **Contacts**, and focus-loss privacy blur on **Contacts**
- [ ] T015 Run full verification commands from `specs/005-sidebar-contacts-tab/quickstart.md`: `npm run build`, `npm test`, `npm run test:e2e`, and `cargo test --manifest-path src-tauri/Cargo.toml`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — can start immediately.
- **Phase 2 (Foundational)**: `T002`, `T003`, `T004` can start immediately (parallel with `T001`); `T002` + `T004` block all user story UI phases.
- **Phase 3 (US1)**: Depends on `T002` and `T004`.
- **Phase 4 (US2)**: Depends on `T007` (vertical contact rows) and `T004` (`sidebarTab` state).
- **Phase 5 (US3)**: Depends on `T007` (`#sidebar-panel-contacts` container).
- **Phase 6 (Polish)**: `T012` depends on `T004`; `T013` has no blockers; `T014` depends on `T001` and Phases 3–5; `T015` runs last after all edits.

### Parallel Opportunities

- **Foundational**: `T001`, `T002`, and `T003` touch different files (`e2e/mocks/tauri-core.ts`, `src/lib/ui-polish.ts`, `src/lib/ui-polish.test.ts`) and can run in parallel.
- **Polish**: `T012` (`src/App.tsx`) and `T013` (`e2e/tests/helpers.ts`) can run in parallel.
- Note: `T005`, `T006`, `T007`, `T008`, `T010`, and `T011` all modify `src/components/layout/Sidebar.tsx` and should be executed sequentially to avoid merge conflicts.

### Parallel Example: Foundational Phase

```text
Task T001: Update stateful contacts & direct-chat mock in e2e/mocks/tauri-core.ts
Task T002: Implement sortContactsForSidebar in src/lib/ui-polish.ts
Task T003: Add sortContactsForSidebar unit tests in src/lib/ui-polish.test.ts
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 2 (`T002`–`T004`).
2. Complete Phase 3 (`T005`–`T007`).
3. **STOP and VALIDATE**: Run `npm run build` and `npm test`, verify **Conversations** / **Contacts (N)** tabs and vertical list with zero horizontal overflow at `220px`.

### Incremental Delivery

1. Phase 1 + Phase 2 → Foundation ready.
2. Phase 3 (US1) → Two-tab switcher + vertical sorted contact list (MVP).
3. Phase 4 (US2) → Direct chat start + auto-switch to Conversations + inline error handling.
4. Phase 5 (US3) → Add Contact form relocated exclusively to Contacts tab + empty state.
5. Phase 6 (Polish) → `/` shortcut, E2E suite, and full build/test/Cargo regression pass.

---

## Phase 7: Convergence

- [ ] T016 Install Playwright browsers (`npx playwright install`) and run `npm run test:e2e` to verify all E2E scenarios pass per T015 (`partial`)
- [X] T017 Add an E2E assertion in `e2e/tests/sidebar-contacts.spec.ts` verifying contact row buttons are disabled against duplicate concurrent clicks while `conversation_start_direct` is in flight per US2/AC2 and FR-008 (`partial`)
