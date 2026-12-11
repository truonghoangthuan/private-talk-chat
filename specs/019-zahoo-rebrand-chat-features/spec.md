# Feature Specification: Zahoo Rebrand, Conversation Leaderboard, Profile Preview & Taskbar Badge Style

**Feature Branch**: `019-zahoo-rebrand-chat-features`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "1. A leaderboard of a coversation, this will display the number of messages was sent in that conversation for each member. 2. Profile preview, when clicking on another user avatar in a conversation, it will show a simple card to show their avatar, username, display name. 3. User can change the style of the notification badge of the Windows taskbar, they can choose show the number of notifications or just a simple red dot. 4. Rename the application from Bloop to Zahoo, change the installer name too, also change the logo of this application to a simple purple square with the name \"Zahoo!\" (look like Yahoo logo)."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Conversation Message Leaderboard (Priority: P1)

Any member of a conversation can view a conversation leaderboard that ranks each current member by the total number of messages they have sent in that conversation, from most messages to fewest. This gives participants a quick, fun snapshot of conversation activity without compromising end-to-end message privacy.

**Why this priority**: The leaderboard is the first requested engagement feature, introduces conversation-wide participation data, and must uphold strict conversation membership authorization and zero-server-plaintext privacy guarantees.

**Independent Test**: Open a group or direct conversation containing messages from multiple participants, open the conversation leaderboard, verify each current member appears with their accurate total sent message count ordered from highest to lowest, send a new message and delete a message, and confirm the counts and rankings update accurately.

**Acceptance Scenarios**:

1. **Given** a user is viewing a group or direct conversation with message history, **When** they open the conversation leaderboard, **Then** every current member of the conversation is listed in descending order of messages sent, showing each member's rank, avatar (or initials fallback), display name, and total sent message count.
2. **Given** a conversation has a member who has not sent any messages yet, **When** the leaderboard is displayed, **Then** that member still appears at the bottom of the list with a count of `0`.
3. **Given** two or more members have sent the exact same number of messages, **When** the leaderboard is displayed, **Then** they appear in a consistent, deterministic order (sorted alphabetically by display name).
4. **Given** a conversation has a long history exceeding the messages currently loaded on screen, **When** a user opens the leaderboard, **Then** the counts reflect each member's total non-deleted messages across the entire conversation rather than only the currently scrolled page.
5. **Given** the viewer has set a custom local nickname for another member, **When** the leaderboard renders, **Then** the viewer sees their local nickname for that member (consistent with the rest of the conversation) and clearly identifies themselves.
6. **Given** a user is viewing the leaderboard and a message is sent or deleted for everyone in that conversation, **When** the leaderboard refreshes or updates, **Then** the affected member's message count and rank reflect the change accurately.
7. **Given** a user is not a member of a conversation (or was removed from it), **When** an attempt is made to access that conversation's leaderboard, **Then** access is denied and no member counts are disclosed.

---

### User Story 2 - User Profile Preview Card on Avatar Click (Priority: P2)

When viewing a conversation, clicking on another participant's avatar opens a simple, lightweight profile preview card displaying that person's avatar, display name, and username. Clicking outside or pressing Escape closes the card immediately.

**Why this priority**: Quick identity inspection directly inside a conversation helps users distinguish participants (especially in groups or when display names are similar) with minimal visual clutter.

**Independent Test**: In a group or direct conversation, click another participant's avatar on a message, verify a compact card opens showing their avatar (or initials fallback), display name, and username, verify clicking outside or pressing Escape closes it, and confirm clicking your own avatar does not trigger the other-user preview card.

**Acceptance Scenarios**:

1. **Given** a user is viewing a conversation containing messages from another participant, **When** the user clicks that participant's avatar, **Then** a simple profile preview card appears displaying their avatar (or initials fallback if none is set), their display name, and their username.
2. **Given** a profile preview card is open for one participant, **When** the user clicks a different participant's avatar, **Then** the card updates to display the newly selected participant's avatar, display name, and username so only one card is open at a time.
3. **Given** a profile preview card is open, **When** the user clicks outside the card, clicks the same avatar again, presses Escape, or switches to another conversation, **Then** the profile preview card closes cleanly.
4. **Given** a user clicks their own avatar inside a conversation, **When** the click occurs, **Then** the other-user profile preview card does not open.
5. **Given** a profile preview card is open and the application window loses focus, **When** the privacy blur shield activates, **Then** the profile preview card is obscured along with the rest of the conversation.

---

### User Story 3 - Configurable Windows Taskbar Notification Badge Style (Priority: P2)

A user can choose in Settings whether the Windows taskbar icon displays the unread notification count (such as `1` through `99+`) or a simple solid red dot whenever there are unread messages. The chosen style takes effect immediately and persists across application restarts.

**Why this priority**: Giving users control over badge density supports both users who want exact unread counts at a glance and privacy-conscious users who prefer a minimal visual alert on the Windows taskbar.

**Independent Test**: Ensure there is at least one unread message so the Windows taskbar badge is visible, open Settings, switch the taskbar badge style from unread count to simple red dot, verify the Windows taskbar icon immediately switches to a solid red dot with no digits, restart the application to confirm the preference persists, mark all messages read to confirm the dot disappears, and switch back to unread count to confirm numeric badges return.

**Acceptance Scenarios**:

1. **Given** a user opens application Settings under Notifications, **When** they inspect the Windows taskbar badge setting, **Then** they can choose between displaying the unread notification count (default) and displaying a simple red dot.
2. **Given** the user has one or more unread messages and switches the taskbar badge style to simple red dot, **When** the preference is saved, **Then** the Windows taskbar icon immediately updates to show a solid red dot without any numbers.
3. **Given** the user has selected the simple red dot style and has zero unread messages, **When** all unread conversations are marked read, **Then** the red dot is removed from the Windows taskbar icon.
4. **Given** the user switches the taskbar badge style back to unread count while unread messages exist, **When** the preference is saved, **Then** the Windows taskbar icon immediately updates to display the numeric unread count (`1` through `99+`).
5. **Given** the user changes the taskbar badge style and closes and reopens the application, **When** the application launches, **Then** the previously chosen badge style remains active.

---

### User Story 4 - Rebrand Application from Bloop to Zahoo with New Logo & Installer Name (Priority: P1)

The desktop application is rebranded from **Bloop** to **Zahoo** across the user interface, desktop integration, and Windows installer package, featuring a new logo designed as a simple purple square containing bold white `"Zahoo!"` lettering styled in the spirit of the classic Yahoo! mark. Existing users upgrading to Zahoo keep their existing account sessions, encrypted keys, and preferences intact.

**Why this priority**: Brand identity affects the application window, installer, icons, notifications, and system tray across the entire product and should be established cleanly alongside or ahead of new user-facing features.

**Independent Test**: Build and launch the desktop application and its Windows installer; verify the installer filename, setup wizard, installed shortcuts, window title, in-app branding, system tray, and notifications all display "Zahoo" and the new purple square "Zahoo!" logo, with zero visible "Bloop" branding remaining, while an existing saved local session and preferences continue working without requiring re-registration.

**Acceptance Scenarios**:

1. **Given** a user views the Windows installer package and runs the installation wizard, **When** installing or uninstalling the application, **Then** the installer filename, setup screens, Start Menu / desktop shortcuts, installed program display name, and installer/uninstaller icons all use **Zahoo** and the purple square `"Zahoo!"` logo.
2. **Given** a user opens the desktop application, **When** viewing the sign-in screen, lock screen, custom titlebar, Settings/About section, system tray tooltip and menu, and desktop notifications, **Then** all visible product names read **Zahoo** and all brand marks display the purple square `"Zahoo!"` logo.
3. **Given** a user inspects the Windows taskbar, Alt+Tab switcher, window titlebar, and system tray, **When** the application is running, **Then** the purple square `"Zahoo!"` icon renders crisply and legibly at both small and large icon sizes.
4. **Given** an existing user previously signed in and configured preferences (including optional launch-at-startup) under Bloop, **When** they upgrade to and launch Zahoo, **Then** their existing local session, encrypted credentials, and saved preferences remain intact, and their launch-at-startup registration updates cleanly to Zahoo without creating duplicate startup entries.

---

### Edge Cases

- **Empty conversation leaderboard**: In a newly created conversation with zero messages sent by anyone, the leaderboard displays all current members with count `0` (sorted alphabetically) rather than an error or blank crash state.
- **Saved Notes (self-only conversation)**: Opening the leaderboard in the personal Saved Notes conversation displays the current user as the sole entry with their total non-deleted note count.
- **Deleted messages & system notices**: Messages deleted for everyone and automated conversation activity notices (such as group rename, avatar change, or chat background change notices) are excluded from member message counts so counts accurately reflect human-sent messages.
- **Former or removed group members**: Members who have left or been removed from a group are excluded from the current-member leaderboard; their departure does not cause errors or broken rows.
- **Avatar click for a departed member on historical messages**: Clicking the avatar of a former member on an older message either shows their preserved avatar, display name, and username or degrades gracefully with available identity fields without crashing.
- **Missing avatar or long names in profile preview card**: If another user has no custom avatar, the preview card displays their initials avatar cleanly; long display names or usernames wrap or truncate cleanly without overflowing the card or viewport edges.
- **Viewport edge positioning for profile preview card**: Clicking an avatar near the top, bottom, left, or right edge of the conversation viewport keeps the profile preview card fully visible inside the window rather than clipping off-screen.
- **Profile preview card in other conversation surfaces**: Clicking another user's avatar in the message timeline or inside the conversation leaderboard opens the same profile preview card consistently.
- **Taskbar badge style with muted conversations**: Muted conversations that do not contribute to unread alert totals continue to be excluded consistently in both unread count and simple red dot modes.
- **Taskbar badge style while window is minimized or hidden to tray**: When unread messages arrive while minimized or restored from the system tray, the Windows taskbar overlay reapplies the currently selected badge style (numeric count or red dot) consistently.
- **Rebrand with existing Bloop startup entry**: If a user had launch-at-startup enabled before the rebrand, toggling or launching Zahoo removes any stale Bloop startup entry so Windows does not attempt to launch two entries or a missing executable.
- **Rebrand with multiple local profiles**: Users running isolated local profiles continue to have their per-profile session, preferences, and startup entry preserved cleanly after the rebrand.

## Requirements *(mandatory)*

### Functional Requirements

#### Conversation Leaderboard
- **FR-001**: System MUST provide an accessible leaderboard view for every conversation displaying each current member and the total number of non-deleted user messages they have sent in that conversation.
- **FR-002**: System MUST rank leaderboard entries in descending order by message count, using alphabetical order by displayed name as a deterministic tie-breaker.
- **FR-003**: System MUST include current conversation members with `0` sent messages in the leaderboard.
- **FR-004**: System MUST compute leaderboard counts across the full conversation history (not limited to the currently loaded timeline page) without exposing or decrypting message plaintext on the server.
- **FR-005**: System MUST exclude deleted-for-everyone messages and automated system/activity notices from leaderboard message counts.
- **FR-006**: System MUST enforce conversation membership authorization so only active members of a conversation can view its leaderboard, failing closed on unauthorized requests.
- **FR-007**: System MUST display each leaderboard entry's rank, avatar (or initials fallback), display name (respecting the viewer's local contact nickname if set), and message count, and keep counts up to date when opened or when messages are sent or deleted.

#### User Profile Preview Card
- **FR-008**: System MUST open a simple profile preview card when a user clicks on another participant's avatar inside a conversation.
- **FR-009**: The profile preview card MUST display the selected participant's avatar (or initials fallback), display name, and username.
- **FR-010**: System MUST NOT open the other-user profile preview card when the user clicks their own avatar inside a conversation.
- **FR-011**: System MUST keep at most one profile preview card open at a time, switching its content if another user's avatar is clicked, and MUST dismiss the card on outside click, repeated click on the same avatar, Escape key press, or conversation switch.
- **FR-012**: System MUST position the profile preview card so it remains fully visible within the application window bounds and MUST obscure it under the privacy blur shield whenever the application window loses focus.

#### Windows Taskbar Notification Badge Style
- **FR-013**: System MUST provide a user setting in Notifications preferences to select the Windows taskbar notification badge style with two options: **Unread count** (showing `1`–`99+`) and **Red dot** (showing a solid red dot with no digits).
- **FR-014**: System MUST default the taskbar notification badge style to **Unread count** for new and existing installations where the preference has not yet been set.
- **FR-015**: System MUST persist the selected taskbar badge style in local per-profile user preferences across application restarts.
- **FR-016**: System MUST immediately update the live Windows taskbar badge when the user changes the badge style while unread notifications exist, and MUST clear the badge completely when unread count reaches `0` in either style.
- **FR-017**: In **Red dot** mode, System MUST render a clean solid red dot overlay without digits and use a generic unread accessibility description that does not expose the numeric count.

#### Zahoo Rebrand, Installer Name & Logo
- **FR-018**: System MUST rename all user-facing occurrences of the application name from **Bloop** to **Zahoo**, including window titles, in-app headers and screens (authentication, lock screen, settings/about), system tray labels, desktop notifications, and Windows launch-at-startup registration.
- **FR-019**: System MUST rename the Windows installer package, installation wizard title, uninstaller display name, and installed shortcuts from **Bloop** to **Zahoo**.
- **FR-020**: System MUST replace the application logo across in-app brand marks, desktop window icons, taskbar icon, system tray icon, and installer/uninstaller icons with a simple purple square displaying bold white `"Zahoo!"` lettering styled in the spirit of the classic Yahoo! logo.
- **FR-021**: System MUST preserve compatibility with existing local user sessions, encrypted keys, and preferences on upgrade from Bloop to Zahoo so existing users do not lose data or get signed out unexpectedly, and MUST clean up any legacy Bloop launch-at-startup entry when managing startup registration.

### Key Entities

- **Conversation Leaderboard Entry**: Represents one member's participation summary within a specific conversation, consisting of member identity (avatar, display name, optional local nickname), rank position, and total non-deleted message count.
- **Profile Preview Summary**: Represents the read-only identity details shown in the profile preview card for another participant: avatar (or initials fallback), display name, and username.
- **Taskbar Badge Style Preference**: A persisted per-profile desktop preference with two states — `count` (numeric unread badge) or `dot` (simple solid red dot).
- **Application Brand Identity**: The product name (`Zahoo`), installer identity, and purple square `"Zahoo!"` visual logo assets used consistently across the desktop interface, operating system shell integration, and installer.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Opening a conversation leaderboard displays accurate, full-history message counts for 100% of current members in under 1 second under normal network conditions.
- **SC-002**: Leaderboard message counts match the actual number of non-deleted user messages in the conversation with 100% accuracy across direct chats, group chats, and Saved Notes, while exposing 0 bytes of message plaintext to the server.
- **SC-003**: Clicking another participant's avatar in a conversation opens the profile preview card showing their avatar, display name, and username in under 200 milliseconds and dismisses cleanly on outside click or Escape in 100% of interactions.
- **SC-004**: Switching the Windows taskbar badge style in Settings updates the visible Windows taskbar badge immediately (within 1 second) and persists accurately across 100% of application restarts.
- **SC-005**: 100% of user-facing application screens, desktop shell surfaces (window title, taskbar, system tray, notifications), and the Windows installer package display **Zahoo** and the new purple square `"Zahoo!"` logo, with zero visible **Bloop** brand strings remaining.
- **SC-006**: 100% of existing local user sessions, encrypted keys, and saved preferences continue working seamlessly after upgrading from Bloop to Zahoo without data loss.

## Assumptions

- **Leaderboard Scope**: The leaderboard counts all non-deleted user messages sent over the entire lifetime of the conversation (no time-range filters such as "last 7 days" or "this month" are needed). Only current conversation members are listed; departed/removed members are excluded.
- **Leaderboard Placement**: The leaderboard is surfaced within the existing conversation details/inspector area (with an easy trigger from the conversation header or inspector) so it integrates naturally without adding unnecessary modal clutter.
- **Profile Preview Simplicity**: The profile preview card intentionally stays minimal—displaying only avatar, display name, and username—and does not add unrequested actions (such as direct messaging, muting, blocking, or editing profiles from the card).
- **Taskbar Badge Scope**: The badge style setting applies specifically to the Windows taskbar icon overlay badge; in-app conversation unread counters and sidebar badges continue displaying unread counts normally.
- **Logo Visual Direction**: The `"Zahoo!"` logo uses a vibrant Yahoo-inspired purple square background (e.g., rich purple around `#6001D2` / `#5B21B6`) with crisp white bold lettering reading `Zahoo!` and a subtle playful tilt on the exclamation mark, optimized for legibility down to small taskbar and system tray icon sizes.
- **Upgrade Continuity**: Internal local storage folders and technical identifiers invisible to end users remain backwards-compatible where needed so upgrading from Bloop to Zahoo does not wipe existing Windows-protected local sessions, preferences, or media access.
- **Zero-Server-Plaintext Preservation**: Counting messages per member for the leaderboard relies strictly on non-content conversation metadata or client-side verified records without ever decrypting or storing plaintext messages on the server.
