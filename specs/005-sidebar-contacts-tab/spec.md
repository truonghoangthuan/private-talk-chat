# Feature Specification: Sidebar Contacts Tab

**Feature Branch**: `005-sidebar-contacts-tab`

**Created**: 2026-11-22

**Status**: Draft

**Input**: User description: "The current contact list is not nice, it shows the list with the horizontal scroll like this attach image. The contact list will be a new tab in the left sidebar."

## Clarifications

### Session 2026-11-22

- Q: Where should the "Add Contact by exact username" input live once the Contacts tab is added? → A: Move the "Add Contact" input into the Contacts tab only (not in the shared sidebar header).
- Q: How should contacts be ordered inside the Contacts tab? → A: Online contacts first, then offline contacts, sorted alphabetically by display name within each group.
- Q: After clicking a contact in the Contacts tab to open a direct chat, should the sidebar switch back to the Conversations tab or stay on Contacts? → A: Switch the sidebar to the Conversations tab with the opened chat highlighted.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Switch Between Conversations and Contacts Tabs (Priority: P1)

A signed-in user opens the left sidebar and sees two top-level tabs: **Conversations** (active by default) and **Contacts** (displaying the total contact count). The old horizontal scrolling contact strip is gone from the Conversations view, giving more vertical space to conversations. When the user selects the **Contacts** tab, the sidebar switches to a clean vertical list of all mutual contacts with no horizontal scrollbar.

**Why this priority**: Directly solves the core complaint—replacing the cramped, horizontally scrolling contact strip with a dedicated Contacts tab in the left sidebar.

**Independent Test**: Can be fully tested by signing in with 3 or more contacts, verifying the horizontal contact strip is no longer shown above conversations, switching to the Contacts tab, and confirming all contacts render in a vertical list with no horizontal scrollbar.

**Acceptance Scenarios**:

1. **Given** a signed-in user opens the application, **When** the left sidebar loads, **Then** the Conversations tab is active by default and no horizontal contact strip appears above the conversation list.
2. **Given** the user is viewing the Conversations tab, **When** the user selects the Contacts tab, **Then** the sidebar displays the vertical contact list showing each contact's avatar (or initials fallback), online status indicator, display name, and username.
3. **Given** the user has more contacts than fit in the sidebar height, **When** the user scrolls the Contacts tab, **Then** the list scrolls vertically and never displays a horizontal scrollbar.
4. **Given** the user is viewing the Contacts tab, **When** the user selects the Conversations tab, **Then** the sidebar returns to the conversation list with its existing filter and unread controls intact.

---

### User Story 2 - Start a Direct Chat from the Contacts Tab (Priority: P1)

From the **Contacts** tab, a user selects any contact row to start or open their direct conversation. The conversation opens in the main chat panel, and any failure to open the conversation is surfaced clearly inline.

**Why this priority**: Starting a direct chat is the primary action of the contact list; moving contacts to a tab must preserve this core flow seamlessly.

**Independent Test**: Can be fully tested by switching to the Contacts tab, clicking a contact row, and verifying the corresponding direct conversation opens in the main chat area.

**Acceptance Scenarios**:

1. **Given** the user is on the Contacts tab with at least one mutual contact, **When** the user selects a contact, **Then** the direct conversation with that contact opens in the main chat area and the sidebar switches to the Conversations tab with that conversation highlighted.
2. **Given** a direct chat start request is already in progress, **When** the user clicks another contact, **Then** duplicate concurrent start requests are prevented until the active request completes.
3. **Given** starting a direct chat fails due to an error, **When** the error occurs, **Then** the user remains on the Contacts tab and sees a clear error message.

---

### User Story 3 - Add a New Mutual Contact from the Contacts Tab (Priority: P2)

A user can still add a new mutual contact by exact username without leaving the sidebar workflow. When the user has no contacts yet, the Contacts tab shows a clear empty state guiding them to add a contact by exact username.

**Why this priority**: Contact addition is tightly coupled to the contact list; keeping it accessible ensures no regression in onboarding or growing a user's contact list.

**Independent Test**: Can be fully tested by navigating to the Contacts tab, entering an exact username, submitting, and confirming the new contact appears in the vertical list (or an inline error appears if the username is invalid/not found).

**Acceptance Scenarios**:

1. **Given** the user has zero contacts and opens the Contacts tab, **When** the tab renders, **Then** an empty-state message instructs the user to add a mutual contact by exact username.
2. **Given** the user enters a valid exact username and submits, **When** the contact is added, **Then** the input clears, the contact count badge on the Contacts tab increments, and the new contact appears in the vertical contact list.
3. **Given** the user enters an invalid or unknown username and submits, **When** the lookup fails, **Then** an inline error message is displayed without clearing the user's ability to retry.

---

### Edge Cases

- **Long display names or usernames**: Very long contact display names or usernames truncate cleanly with an ellipsis instead of widening the row or triggering horizontal overflow.
- **Missing or broken avatar images**: Contacts without an avatar image or whose avatar fails to load fall back cleanly to an initials badge while keeping the online status indicator visible.
- **Unread indicator visibility while on Contacts tab**: When new unread messages arrive while the user is viewing the Contacts tab, the Conversations tab displays an unread indicator/count so the user notices unread activity without switching tabs.
- **Keyboard shortcut to filter conversations**: Pressing the quick-filter shortcut (`/`) while on the Contacts tab switches back to the Conversations tab and focuses the conversation filter input.
- **Account switch or sign-out**: Switching accounts or signing out resets the sidebar tab state to the default Conversations tab so state never leaks across sessions.
- **Privacy shield compatibility**: When the application window loses focus, the full-viewport privacy blur continues to obscure the sidebar regardless of whether the Conversations or Contacts tab is active.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The left sidebar MUST provide a two-tab switcher allowing users to toggle between **Conversations** and **Contacts**.
- **FR-002**: The **Conversations** tab MUST be selected by default when the user signs in.
- **FR-003**: The **Contacts** tab label MUST display the current total number of mutual contacts (e.g., `Contacts (3)`).
- **FR-004**: The **Conversations** tab MUST NOT display the legacy horizontal scrolling contact strip.
- **FR-005**: The **Contacts** tab MUST display all mutual contacts in a vertical, vertically scrollable list with zero horizontal overflow at standard desktop window widths, ordered with online contacts first followed by offline contacts and sorted alphabetically by display name (case-insensitive) within each group.
- **FR-006**: Each contact item in the vertical list MUST display the contact's avatar (or initials fallback), live online/offline status indicator, display name, and username (`@username`).
- **FR-007**: Selecting a contact item in the **Contacts** tab MUST open or start the direct conversation with that contact, display it in the main chat area, and switch the sidebar to the **Conversations** tab.
- **FR-008**: While a direct chat is being opened from the **Contacts** tab, duplicate contact selections MUST be prevented until the request finishes, and any error MUST be displayed inline.
- **FR-009**: The "Add Contact by exact username" input MUST reside exclusively inside the **Contacts** tab (not in the shared sidebar header or **Conversations** tab), preserving existing exact-username mutual contact semantics and displaying inline errors on failure.
- **FR-010**: When the user has no mutual contacts, the **Contacts** tab MUST display a clear empty state prompting the user to add a contact by exact username.
- **FR-011**: The **Conversations** tab label MUST surface an unread count badge whenever there are unread conversations, so unread activity remains visible while viewing the **Contacts** tab.
- **FR-012**: The tab switcher MUST support keyboard navigation and accessible tab semantics (active tab state clearly indicated visually and to assistive technologies).
- **FR-013**: Existing conversation filtering, unread-only filtering, mark-all-as-read, pinning, muting, mark-as-unread, group creation, and focus-loss privacy blur behaviors MUST remain intact without regression.

### Key Entities

- **Sidebar Tab**: The active view state of the left sidebar, either `Conversations` or `Contacts`.
- **Contact**: An existing mutual contact belonging to the signed-in user, represented by display name, unique username, optional avatar, and live online status.
- **Direct Conversation**: A one-to-one encrypted chat thread associated with a mutual contact.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Zero horizontal scrollbars appear in the left sidebar across contact lists ranging from 0 to 100 contacts at all supported desktop window widths.
- **SC-002**: Users can switch from Conversations to Contacts and open a direct chat with any contact in 2 clicks or fewer.
- **SC-003**: Moving contacts into their own tab reclaims 100% of the vertical space previously occupied by the horizontal contact strip in the Conversations view, allowing at least 1 additional conversation row to be visible without scrolling.
- **SC-004**: 100% of existing contact and conversation workflows (adding a mutual contact by exact username, starting a direct chat, filtering conversations, unread tracking, and focus-loss privacy blur) pass without regression.

## Assumptions

- Contact list filtering/search inside the Contacts tab, contact removal, and contact grouping are out of scope for this change; only the existing contact list and exact-username add-contact form are relocated into the Contacts tab.
- The "Create group chat" action remains accessible from the shared left sidebar header regardless of which tab is active.
- The exact-username "Add Contact" form moves into the Contacts tab so the Conversations tab stays uncluttered and focused on active threads.
- Active sidebar tab selection is ephemeral per session (resets to Conversations on sign-in/restart) and does not require persistence.
- No server, storage, or encryption changes are required; all contact and conversation data is already available to the application.
