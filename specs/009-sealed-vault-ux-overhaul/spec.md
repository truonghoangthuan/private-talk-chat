# Feature Specification: Sealed Vault UI Redesign, Quality Fixes, and Tier 1 Messaging Upgrades

**Feature Branch**: `009-sealed-vault-ux-overhaul`

**Created**: 2026-11-26

**Status**: Draft

**Input**: User description: "1. I want the direction A 2. I want to fix all the audit fixes 3. I want the tier 1"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sealed Vault Workspace Layout & Cohesive Brand Identity (Priority: P1)

An authenticated user opens Bloop and works inside a streamlined two-pane workspace with a collapsible right-hand Vault Inspector ("Sealed Vault Mica" design), styled consistently in Bloop's signature cerulean blue across both dark and light themes without redundant side rails, startup theme flashes, or cramped conversation rows.

**Why this priority**: Establishes the core visual architecture ("Direction A") and resolves the highest-visibility layout, branding, and navigation flaws across every screen of the application.

**Independent Test**: Launch Bloop in both dark and light modes, verify zero theme or stale-version flash on startup, confirm the leftmost icon rail is replaced by an integrated sidebar with a bottom user status dock, verify conversation rows show timestamps and full-width previews when idle, and toggle the right-hand Vault Inspector open and closed to view pinned messages, shared media, and members alongside an active conversation.

**Acceptance Scenarios**:

1. **Given** an authenticated user viewing the main workspace, **When** the workspace renders, **Then** it displays a resizable left triage sidebar and a central conversation stage (with no separate leftmost icon rail), anchoring the user's profile, session status, and settings access in a compact dock at the bottom of the sidebar.
2. **Given** the left sidebar lists active conversations, **When** a row is idle (not hovered or focused), **Then** it displays the conversation avatar, online indicator, title, last-activity timestamp, and full-width preview or draft text without reserving empty horizontal space for hidden action icons; when hovered or keyboard-focused, quick actions appear as a floating overlay.
3. **Given** an open conversation, **When** the user opens the collapsible right-hand Vault Inspector, **Then** the user can browse shared media thumbnails, pinned messages, participant roster/group controls, and an on-demand safety verification seal side-by-side without hiding the live message timeline.
4. **Given** a user has saved either the dark Sealed Vault theme or the light theme, **When** Bloop launches, **Then** every accent, active control, unread badge, and sent message uses the cerulean brand palette matching the Bloop emblem, with zero opposite-theme flash or outdated placeholder version string on startup.

---

### User Story 2 - Readable Timeline, Text Selection, Context Menus & Dialog Ergonomics (Priority: P1)

While reading and managing conversations, a user highlights and copies specific words or code snippets from messages, reads cleanly wrapped links, scans conversations separated by calendar date dividers and grouped sender bursts with avatars, acts via right-click or keyboard context menus, and navigates all dialogs seamlessly by keyboard or mouse.

**Why this priority**: Fixes daily reading, copying, keyboard navigation, and settings usability friction identified in the UI/UX audit while adding expected desktop context menus and timeline structure.

**Independent Test**: Open a multi-day conversation containing URLs and multi-message bursts, select and copy a single word inside a message, verify URLs wrap without orphan single-letter breaks, verify date dividers and burst avatars appear, trigger right-click and keyboard context menus on both messages and sidebar conversations, and test Profile/Settings and Group dialogs for Escape-key close, backdrop close, and live avatar preview.

**Acceptance Scenarios**:

1. **Given** any verified message in the timeline or pinned list, **When** the user drags across a portion of the message text and copies, **Then** only the highlighted substring is copied to the clipboard.
2. **Given** messages spanning multiple days and consecutive messages sent by the same participant within two minutes, **When** the timeline renders, **Then** calendar date dividers (`Today`, `Yesterday`, or the calendar date) separate days, consecutive messages from the same sender group visually with a single timestamp at the end of the burst, and received bursts display the sender's avatar.
3. **Given** a message containing a web link, **When** the link wraps across lines inside a bubble, **Then** it wraps at natural path or word boundaries first rather than splitting mid-word to leave a single trailing character on a new line.
4. **Given** a user right-clicks (or triggers the keyboard context menu shortcut on) a message or a sidebar conversation row, **Then** a context menu opens offering all applicable actions for that item (`React`, `Reply`, `Copy`, `Pin/Unpin`, `Edit`, `Remove` for messages; `Mark Read/Unread`, `Pin/Unpin`, `Mute/Unmute`, `Group Settings`/`Leave` for conversations) and closes cleanly on `Escape` or outside click.
5. **Given** a keyboard-only user tabs through messages or opens Profile/Settings or Group Management, **When** focus enters a message's action controls or a modal/drawer is open, **Then** focused controls become visibly highlighted with clear accessible labels, and pressing `Escape` or clicking the backdrop closes the dialog.
6. **Given** a user opens Profile & Settings, **When** the user selects a new avatar image or toggles an instant preference (such as 24-hour clock, text size, or theme), **Then** the circular avatar preview updates immediately before saving, and Profile save/cancel actions are visually separated from instant-apply preferences so `Cancel` only discards unsaved profile edits.
7. **Given** a user has multiple unread conversations, **When** the user activates "Mark all as read", **Then** all unread indicators clear in a single fast operation without visibly stalling or sequentially loading full message histories per chat.

---

### User Story 3 - End-to-End Encrypted Emoji Reactions (Priority: P2)

Participants in a 1-to-1 or group conversation react to verified messages with emojis that are end-to-end encrypted and authenticated just like message text, updating reaction pills and counts in real time across all participants without exposing reaction choices to the server.

**Why this priority**: Delivers the top Tier 1 lightweight collaboration capability requested by users while preserving Bloop's zero-server-plaintext guarantee.

**Independent Test**: Have User A send a message, have User B add an emoji reaction and User A toggle a second reaction, verify both participants see live reaction counts and their own highlighted state, verify User B clicking the same emoji removes their reaction, and verify tampered reaction payloads are ignored fail-closed.

**Acceptance Scenarios**:

1. **Given** a verified, non-removed message in a 1-to-1 or group chat, **When** a participant selects an emoji reaction from the message hover bar or context menu, **Then** the reaction is encrypted on the sender's device before transmission and appears as a reaction pill with count beneath the message for all conversation participants.
2. **Given** a participant has already reacted to a message with a specific emoji, **When** the participant clicks that reaction pill again, **Then** their reaction is removed for all participants (and the pill disappears if the count reaches zero).
3. **Given** a message has active reactions, **When** the message sender removes the message, **Then** all reactions associated with that message are cleared and hidden alongside the removed message.
4. **Given** an incoming reaction fails authenticity or integrity verification or references a message outside the conversation, **When** a recipient processes it, **Then** the system rejects the reaction fail-closed and never renders it.

---

### User Story 4 - Privacy-Safe Notifications, Synced Mute & Click-to-Open (Priority: P2)

When Bloop is unfocused or minimized in the background, muted conversations stay completely silent across both in-app and Windows desktop indicators, unmuted notifications respect the user's chosen privacy level (protecting screen shares from accidental plaintext exposure), and clicking a Windows notification opens the relevant conversation.

**Why this priority**: Closes two high-severity privacy and consistency audit gaps while delivering Tier 1 notification privacy controls.

**Independent Test**: Mute Conversation A and leave Conversation B unmuted; set notification privacy to "Sealed"; unfocus Bloop and send messages to both chats from another account; verify Conversation A produces zero Windows toast and adds zero to the taskbar unread badge, verify Conversation B shows a generic `"New encrypted message"` Windows toast without leaking sender or message text, and click the toast to verify Bloop focuses and selects Conversation B.

**Acceptance Scenarios**:

1. **Given** a user mutes a conversation, **When** new messages arrive in that conversation while Bloop is focused, unfocused, or minimized, **Then** no in-app toast and no Windows desktop notification fire for that conversation, and its unread messages are excluded from both the window title count and the Windows taskbar badge.
2. **Given** a user configures Notification Privacy in Settings (`Sealed`, `Sender Only`, or `Full Preview`, defaulting to `Sealed`), **When** an unmuted message arrives while Bloop is unfocused, **Then** the Windows desktop notification displays only the information permitted by the selected privacy level.
3. **Given** a Windows desktop notification appears for an incoming message while the session is unlocked, **When** the user clicks the notification, **Then** Bloop comes to the foreground and opens the corresponding conversation.

---

### User Story 5 - System Tray Background Presence & Manual Quick-Lock (Priority: P3)

A Windows user can close the Bloop window to keep it running quietly in the Windows system tray without losing real-time connectivity, and can lock Bloop on demand (`Ctrl+L`, sidebar lock button, or tray menu) so all on-screen and active-memory chat content is sealed behind a password unlock screen until they return.

**Why this priority**: Completes Tier 1 desktop lifecycle and physical-access privacy controls expected of a security-focused Windows messenger.

**Independent Test**: Press `Ctrl+L` during an active session and verify conversations and media immediately clear behind a password unlock prompt; restart the app while locked and verify it still requires the password; unlock with the correct password and close the window to verify Bloop minimizes to the system tray and reopens from the tray icon or exits cleanly via `Quit Bloop`.

**Acceptance Scenarios**:

1. **Given** an authenticated, unlocked session, **When** the user activates Quick Lock (`Ctrl+L`, the lock control in the user dock, or `Lock Session` in the system tray menu), **Then** Bloop immediately replaces the workspace with a locked screen, clears decrypted conversations and media from active memory, suppresses message previews, and requires the user's password to unlock.
2. **Given** Bloop is in a Quick-Locked state, **When** the user closes and relaunches the application, **Then** Bloop remains locked and requires password authentication before restoring access to conversations.
3. **Given** "Minimize to system tray on close" is enabled (default), **When** the user clicks the window close button, **Then** the main window hides to the Windows system tray while maintaining encrypted message reception for unmuted notifications, and selecting `Quit Bloop` from the tray menu terminates the application completely.

---

### Edge Cases

- **Attachment copy or save failure**: If copying an image to the clipboard or saving a media attachment to disk fails (for example, insufficient disk space or denied clipboard access), the user sees a clear inline or toast error message rather than silent failure.
- **Narrow desktop window (`900px` minimum width)**: When the window is resized near its minimum width with the Right Vault Inspector open, the central timeline remains legible and the Vault Inspector collapses or overlays gracefully without clipping the message composer.
- **Notification click while Quick-Locked**: Clicking a Windows notification while Bloop is Quick-Locked brings Bloop to the foreground on the password unlock screen and navigates to the target conversation only after the user unlocks.
- **Reactions across group key rotation**: When a group's encryption key rotates after a member leaves or is removed, existing participants can still decrypt prior reactions using historical keys while removed members cannot read or submit new reactions.
- **Duplicate or rapid reaction toggles**: Rapidly clicking a reaction pill reconciles deterministically so a single user never creates duplicate counts for the same emoji on one message.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST present a two-pane primary workspace (resizable left triage sidebar and central conversation stage) with a collapsible right-hand Vault Inspector, eliminating the separate leftmost icon rail and placing user profile, session status, lock, and settings controls in a bottom sidebar dock.
- **FR-002**: System MUST apply a unified cerulean brand palette (aligned to the official Bloop application icon) across all interactive controls, badges, and sent message surfaces in both dark and light themes, and MUST apply the active theme before first visual paint to prevent startup theme flashes.
- **FR-003**: System MUST display the last-activity timestamp on each conversation row in the sidebar and render row-level quick actions (`Mute/Unmute`, `Mark Read/Unread`, `Pin/Unpin`) as an overlay on hover or keyboard focus so idle conversation previews retain full row width.
- **FR-004**: System MUST provide a collapsible right-hand Vault Inspector for the active conversation displaying: (a) a Shared Media gallery of verified conversation attachments that open in the media viewer when clicked, (b) shared Pinned Messages with filter, jump-to-message, and unpin controls, (c) the conversation member list and group management actions, and (d) an on-demand channel safety verification view (keeping raw safety strings out of the main conversation header).
- **FR-005**: System MUST allow users to highlight and copy arbitrary substrings of text inside verified chat messages and pinned messages, and MUST wrap URLs inside messages at natural boundaries before breaking long unbroken tokens so short links do not split mid-word into orphan characters.
- **FR-006**: System MUST render calendar date dividers (`Today`, `Yesterday`, or calendar date) between messages sent on different local calendar days, visually group consecutive verified messages from the same sender within a two-minute window with a single timestamp on the final message of the burst, and display sender avatars on received message bursts.
- **FR-007**: System MUST provide mouse right-click and keyboard-accessible context menus on verified messages (`React`, `Reply`, `Copy`, `Pin/Unpin`, and `Edit`/`Remove` for own messages) and on sidebar conversation rows (`Mark Read/Unread`, `Pin/Unpin`, `Mute/Unmute`, and group actions where applicable).
- **FR-008**: System MUST ensure all message action controls become visible on keyboard focus with descriptive accessible labels, ensure all modal dialogs and drawers expose proper dialog semantics and close on `Escape` or backdrop click, and ensure the theme toggle exposes non-contradictory state and labels.
- **FR-009**: System MUST separate editable profile fields (`Display Name` and `Avatar` with live circular preview prior to saving) from instant-apply application preferences (`24-hour clock`, `Text size`, `Theme`, `Notification privacy`, `System tray behavior`, and `Application Updates`) so cancelling profile edits never implies reverting instant preferences.
- **FR-010**: System MUST clear all unread conversations in a single bulk operation when the user triggers "Mark all as read", without sequentially fetching and decrypting full message pages per conversation.
- **FR-011**: System MUST display the accurate installed application version immediately on startup without flashing a placeholder version, and MUST show clear user-facing error feedback whenever saving or copying a media attachment fails.
- **FR-012**: System MUST allow active conversation participants to add and remove emoji reactions (from a curated standard emoji set) on any verified, non-removed message, encrypting and authenticating reaction payloads end-to-end on the client so the server cannot read plaintext emoji choices, rejecting unverified or cross-conversation reactions fail-closed, and clearing reactions when the target message is removed.
- **FR-013**: System MUST synchronize per-conversation mute state across in-app badges, window title counts, Windows taskbar unread badges, and Windows desktop notifications so muted conversations produce zero background notifications and add zero to unread badge totals.
- **FR-014**: System MUST provide a persistent Notification Privacy preference with three modes—`Sealed` (`"New encrypted message"`, default), `Sender Only` (sender/conversation title without message body), and `Full Preview` (sender/conversation title with message snippet)—and MUST focus Bloop and open the relevant conversation when a user clicks a Windows desktop notification (after unlocking if locked).
- **FR-015**: System MUST support minimizing to the Windows system tray when the main window is closed (configurable in Settings, enabled by default) with tray menu actions to open Bloop, lock the session, or quit completely, and MUST support manual Quick Lock (`Ctrl+L`, sidebar dock, or tray menu) that clears decrypted chat and media data from active memory and requires the user's password to unlock across both active runtime and restarts.

### Key Entities *(include if feature involves data)*

- **Encrypted Message Reaction**: An authenticated, end-to-end encrypted association between a conversation participant, a target message within the same conversation, and a selected emoji, used to compute live per-emoji reaction counts and viewer-reacted state.
- **Notification & Privacy Preferences**: Per-user and device preferences governing muted conversations, Windows notification detail level (`Sealed`, `Sender Only`, `Full Preview`), and window close-to-tray behavior.
- **Session Lock State**: Indicates whether the authenticated account is currently unlocked for viewing or sealed in Quick-Lock mode requiring password re-entry before decrypting and displaying workspace data.
- **Vault Inspector State**: Per-window UI state tracking whether the contextual right-hand panel is expanded or collapsed for the active conversation.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of startup launches in either dark or light mode render the user's saved theme and accurate application version on the first visible frame with zero opposite-theme flash.
- **SC-002**: Idle conversation preview text in a standard `300px`-wide sidebar displays at least 35% more visible characters than the previous layout while showing a last-activity timestamp on 100% of active conversations.
- **SC-003**: Marking 25 unread conversations as read via "Mark all as read" completes and updates all in-app, title, and taskbar unread counters in under 1 second.
- **SC-004**: Adding or toggling an emoji reaction on a message updates the displayed reaction count for online conversation participants in under 1 second, with 0 bytes of plaintext emoji content exposed to the server and 100% of tampered reaction payloads rejected fail-closed.
- **SC-005**: 100% of messages arriving in muted conversations generate 0 Windows desktop notifications and add 0 to the Windows taskbar unread count; 100% of unmuted notifications in `Sealed` mode expose 0 characters of sender name or message plaintext on screen.
- **SC-006**: Activating Quick Lock (`Ctrl+L`) obscures the workspace and purges decrypted messages and media from active memory in under 200 milliseconds, requiring password verification before any conversation content can be viewed again.
- **SC-007**: 100% of interactive controls, context menus, and dialogs are operable using only the keyboard (including visible focus states and `Escape` dismissal) and pass minimum 4.5:1 text contrast in both dark and light themes.

## Assumptions

- **Theme Continuity within Direction A**: "Sealed Vault Mica" (dark obsidian + cerulean accent) is the signature dark theme, while light-mode users receive a matching cerulean daylight palette sharing the exact same two-pane + Vault Inspector layout structure.
- **Header Simplicity Preserved**: In alignment with `008-simplify-chat-header`, raw safety/fingerprint hex blocks remain excluded from the main conversation header and appear only inside the collapsible Right Vault Inspector when the user chooses to inspect channel security.
- **Reaction Emoji Set**: Reactions use a curated built-in set of common reaction emojis (reusing and extending the quick emoji set, capped at up to 20 distinct emojis per message and toggleable per user) so zero external font or third-party asset downloads are needed.
- **Default Notification Privacy**: `Sealed` mode (`"New encrypted message"`) is the default for new sessions to prevent accidental plaintext exposure during screen sharing while Bloop's focus-loss privacy blur is active; users who prefer previews on personal desktops can switch to `Sender Only` or `Full Preview` in Settings.
- **Quick Lock vs. Sign Out**: Quick Lock (`Ctrl+L`) requires password re-entry to unlock the current user's session while remembering their username, whereas `Sign Out` continues to completely remove the local session and return to the blank login/registration screen.
- **Documentation Maintenance**: Internal contributor documentation and automated test references will be updated alongside implementation.
