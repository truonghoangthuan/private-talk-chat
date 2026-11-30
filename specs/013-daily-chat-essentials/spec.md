# Feature Specification: Daily Chat Essentials & Desktop Usability Suite

**Feature Branch**: `013-daily-chat-essentials`

**Created**: 2026-11-30

**Status**: Draft

**Input**: User description: "In tier 1: features 1 (Multi-File Send + Image Thumbnail Preview), 3 (Shared Files & Links in Vault Inspector), 4 (Availability Status + Short Note), 5 (Reaction Details 'Who Reacted' + Offline Emoji Search), 6 (Saved Messages / Bookmarks). In tier 2: features 7 (Archive Chats + Timed Mute + Sidebar Filter), 8 (Launch at Windows Startup Minimized to Tray), 9 (Read-Receipt & Typing Privacy Toggles + Group @all), 10 (Lightbox Gallery Navigation), 11 (Group Quick Polls)."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Multi-File Attachment Queue & Pre-Send Image Preview (Priority: P1)

A Bloop user sharing several screenshots, photos, or project documents in a single turn selects multiple files from the picker, drops multiple files into the composer, or pastes images from the clipboard, reviews thumbnail previews and file badges in an attachment strip, removes any unwanted item, and sends the whole batch in order without losing end-to-end encryption or offline queuing.

**Why this priority**: Sending one file at a time without seeing what an image looks like before sending creates constant daily friction compared to mainstream desktop messengers.

**Independent Test**: Select three files at once (two images and one PDF) via the attachment picker, then drag-and-drop a fourth image onto the composer; verify all four appear in a pre-send preview strip showing visual thumbnails for images and structured filename/size chips for non-image files; remove one image before sending; submit with a text caption and verify the caption and remaining three encrypted attachments arrive in submission order.

**Acceptance Scenarios**:

1. **Given** an authenticated user in any conversation, **When** the user selects multiple files in the file picker, drags and drops multiple files onto the composer, or pastes images from the clipboard (up to 10 items per send batch, each within the 50 MB per-file limit), **Then** every valid file is staged in a visible pre-send strip showing an in-memory thumbnail preview for images and a filename/type/size chip for videos and documents, each with an individual remove button.
2. **Given** multiple attachments and optional text are staged in the composer, **When** the user sends the message, **Then** the text accompanies the first attachment (preserving any active reply target on that first message) and all remaining attachments are encrypted and delivered sequentially in staged order, queuing cleanly in the offline outbox if the user is disconnected.
3. **Given** the user drops or selects a batch containing an oversized file (>50 MB) or exceeding the 10-file batch limit, **When** staging runs, **Then** valid items within the limit remain staged while rejected items display a clear inline explanation without clearing already-staged files or drafted text.

---

### User Story 2 - Shared Files & Shared Links in Vault Inspector (Priority: P1)

A user looking for a PDF sent last week or a website URL mentioned earlier in a busy group opens the Vault Inspector and switches directly to Shared Files or Shared Links instead of scrolling through hundreds of messages, while keeping all inspection strictly local and zero-knowledge.

**Why this priority**: Everyday work and personal chats rely on finding previously shared documents and links quickly; currently the inspector surfaces only inline media and pinned messages.

**Independent Test**: Send two verified documents (a PDF and an executable script), two messages containing web links, one image, and one removed message containing a link in a conversation with over 60 messages; open the Vault Inspector and verify Shared Media lists the image, Shared Files lists the PDF and script (with working Save actions and executable safety warning on the script), and Shared Links lists the two active links with jump-to-message navigation while excluding the removed message.

**Acceptance Scenarios**:

1. **Given** an open conversation with verified file attachments across its history, **When** the user views the Shared Files section in the Vault Inspector, **Then** all verified, non-removed general file attachments appear in reverse chronological order with filename, type badge, size, sender, date, and an explicit Save action that verifies integrity, prompts a destination path, never auto-opens files, and displays the safety confirmation for executable file types.
2. **Given** an open conversation containing verified messages with web URLs across its history, **When** the user views the Shared Links section in the Vault Inspector, **Then** extracted links appear in reverse chronological order with the link address, sender, date, a click-to-open action, and a Jump-to-Message button that navigates to the originating message in the timeline.
3. **Given** a message fails cryptographic verification or is removed, **When** viewing Shared Files or Shared Links, **Then** its files and links are excluded immediately and no plaintext filenames or URLs are ever queried from or exposed to the server.

---

### User Story 3 - Availability Status & Short Status Note (Priority: P1)

A daily desktop user sets their availability state (`Available`, `Busy`, `Do Not Disturb`, or `Away`) and an optional short status note (such as "In a meeting" or "Back at 2pm") so contacts know whether to interrupt them, and `Do Not Disturb` automatically silences desktop alerts and chimes.

**Why this priority**: Clear availability signaling and one-click Do Not Disturb are core daily workflows in both work and personal desktop messengers.

**Independent Test**: Switch status from `Available` to `Do Not Disturb` with the note `"Deep work"` in the user status dock; verify contacts immediately see the red Do Not Disturb indicator and status note in the sidebar, chat header, and member list; receive a new message in an unmuted conversation while unfocused and verify zero desktop toast, in-app popup, or sound chime fires while the unread badge still increments; switch back to `Available` and verify normal alerts resume.

**Acceptance Scenarios**:

1. **Given** an authenticated user clicks their status indicator in the user status dock, **When** the user selects `Available`, `Busy`, `Do Not Disturb`, or `Away` and optionally enters a status note (up to 60 characters), **Then** the user's own dock updates immediately and mutual contacts and shared-group members see the updated status color/label and status note in real time.
2. **Given** a user's availability is set to `Do Not Disturb`, **When** any incoming message or `@mention` arrives in any conversation, **Then** desktop notifications, in-app toast popups, and notification sound chimes are completely suppressed while unread message counts and timeline updates continue normally.
3. **Given** a user sets a status note, **When** the user clears the note or signs out, **Then** the note is removed for peers immediately; when the user goes offline, peers see `Offline` rather than a stale active status.

---

### User Story 4 - Reaction Details ("Who Reacted") & Offline Emoji Search (Priority: P1)

A user in a group chat hovers or inspects a reaction pill to see exactly who reacted with each emoji, and picks any emoji quickly by searching keywords in an offline emoji picker without relying on any external internet service.

**Why this priority**: In active group chats, seeing only a reaction count without knowing who reacted leaves users guessing, and a 20-emoji cap restricts normal daily expression.

**Independent Test**: Have two group members react with the same emoji and a third react with a different emoji on a verified message; hover or focus the reaction pills to confirm each displays the display names of the users who reacted (marking the current user as `"You"`); open both the composer emoji picker and the message reaction picker, search `"rocket"` and `"heart"`, verify instant offline filtering with zero network calls, and apply a searched emoji as a verified reaction.

**Acceptance Scenarios**:

1. **Given** a verified message has one or more reactions, **When** a user hovers over or activates a reaction pill, **Then** a concise breakdown shows the display names of everyone who reacted with that emoji (showing `"You"` for the current user) without needing an extra server lookup per hover.
2. **Given** a user opens the emoji picker in the composer or on a message's reaction bar, **When** the user types a keyword in the search box or browses categories, **Then** matching emojis filter instantaneously from a bundled offline catalog alongside the user's recently used emojis, with zero external network requests.
3. **Given** a user selects an emoji from the expanded offline catalog to react to a message, **When** the reaction is submitted, **Then** it is end-to-end encrypted, signed, and synced to conversation members, and any invalid or tampered reaction payload is rejected fail-closed.

---

### User Story 5 - Saved Messages / Bookmarks (Priority: P1)

A user bookmarks important verified messages—such as addresses, decisions, code snippets, or shared files—across any direct or group chat and reviews them later in a single Saved view with one-click navigation back to the original conversation context.

**Why this priority**: Keeping track of important messages across multiple chats without cluttering group-wide pins is a staple productivity habit.

**Independent Test**: Bookmark one message in a direct chat and one message with a file attachment in a group chat; open the Saved view from the sidebar and verify both appear with conversation name, sender, preview snippet, and saved timestamp; click the first item to jump directly to that message in its conversation; unbookmark the second item and verify it disappears from Saved; Quick Lock and sign out to confirm saved bookmarks are inaccessible while locked and completely purged on sign-out.

**Acceptance Scenarios**:

1. **Given** a verified, non-removed message in any conversation, **When** the user chooses `Save` from the message action bar or context menu, **Then** the message is bookmarked locally within Windows-protected user storage and displays a saved indicator; choosing `Unsave` removes it immediately.
2. **Given** the user has one or more saved messages, **When** the user opens the `Saved` view from the sidebar, **Then** all bookmarked verified messages appear newest-saved first with conversation title, sender name, text/attachment preview, and actions to Jump to Message or Unsave.
3. **Given** a bookmarked message is later removed, fails cryptographic verification, or belongs to a group the user has left, **When** the user views Saved messages, **Then** that entry is automatically omitted or marked unavailable so unauthorized or removed content never leaks; Quick Lock hides saved entries and Sign Out purges them completely.

---

### User Story 6 - Chat Archiving, Timed Mute & Sidebar Filters (Priority: P2)

A user keeps their conversation list tidy by archiving inactive chats out of the main list, snoozing noisy groups for a set duration (`1 hour`, `8 hours`, or `24 hours`) without forgetting to unmute them permanently, and filtering the sidebar by `All`, `Unread`, `Groups`, or `Archived`.

**Why this priority**: Daily chat lists grow quickly; lightweight organization controls reduce notification fatigue and visual clutter without adding complex folder hierarchies.

**Independent Test**: Archive a conversation and verify it disappears from the `All` list and appears under `Archived`; have the peer send a new message to that conversation and verify it automatically returns to `All`; snooze a group conversation for `1 hour` via the mute menu and verify alerts stay suppressed until the mute expiration elapses, after which alerts automatically restore; switch between `All`, `Unread`, `Groups`, and `Archived` filter pills and verify accurate counts and filtering.

**Acceptance Scenarios**:

1. **Given** any conversation in the sidebar, **When** the user selects `Archive` from its context menu, **Then** the conversation moves out of the main list into the `Archived` filter view; when a new verified message arrives in an unmuted archived conversation (or the user selects `Unarchive`), it automatically returns to the main list.
2. **Given** a user opens mute options for a conversation (via sidebar context menu or Vault Inspector), **When** the user chooses `Mute for 1 hour`, `Mute for 8 hours`, `Mute for 24 hours`, or `Mute indefinitely`, **Then** notifications and sounds are suppressed for the chosen window, the remaining mute status is visible in the conversation's alert controls, and once a timed mute expires the conversation automatically reverts to its prior alert mode (`All Messages` or `Mentions Only`).
3. **Given** the sidebar conversation tab is active, **When** the user selects the `All`, `Unread`, `Groups`, or `Archived` filter, **Then** the list immediately displays only matching conversations while preserving pinned-chat ordering within active views.

---

### User Story 7 - Launch at Windows Startup (Minimized to Tray) (Priority: P2)

A Windows desktop user enables launch-at-startup so Bloop starts quietly in the system tray whenever they sign into Windows, keeping encrypted notifications ready without popping an intrusive window over their desktop on boot.

**Why this priority**: Competing as a daily desktop messenger requires always-ready background availability just like Teams and Messenger desktop clients.

**Independent Test**: Enable `"Start Bloop when Windows signs in"` in Settings; verify the per-user Windows startup entry is registered without requiring administrator elevation; simulate launching the app with its startup minimized flag and verify it starts hidden in the system tray (honoring existing session lock settings), then click the tray icon to restore the window; disable the setting and verify the startup entry is removed cleanly.

**Acceptance Scenarios**:

1. **Given** a user opens Desktop Settings, **When** the user toggles `"Start Bloop when Windows signs in"` on or off, **Then** the application registers or removes a current-user Windows startup entry immediately (defaulting to off until opted in) without requiring administrator privileges.
2. **Given** Bloop launches automatically at Windows sign-in, **When** startup completes, **Then** the main window starts minimized to the system tray (preserving the configured tray icon, unread badge, and session lock / notification privacy rules) until the user opens it from the tray or clicks a notification.

---

### User Story 8 - Read-Receipt & Typing Privacy Toggles & Group `@all` Mention (Priority: P2)

A privacy-focused user turns off sending read receipts or typing indicators in Settings for quiet browsing, while group chat participants can use `@all` to alert every member of an urgent group update even when individuals use `Mentions Only` mode.

**Why this priority**: Granular privacy controls are expected in both Messenger and Teams, and `@all` completes the existing group `@mention` and `Mentions Only` workflow.

**Independent Test**: Disable `"Send read receipts"` and `"Show typing indicators"` in Settings; read an incoming message and type in the composer and verify the peer receives neither a seen receipt nor a typing indicator; in a group chat where Member B has alerts set to `Mentions Only`, have Member A type `@a` to autocomplete `@all` and send `"@all deployment starting"`, and verify Member B sees the mention highlight and receives a notification (unless Member B muted the group or enabled `Do Not Disturb`).

**Acceptance Scenarios**:

1. **Given** a user disables `"Send read receipts"` in Settings (enabled by default), **When** the user views incoming messages in any conversation, **Then** the application marks them read locally for the user's own unread badge without transmitting seen receipts to other participants.
2. **Given** a user disables `"Show typing indicators"` in Settings (enabled by default), **When** the user types in any composer, **Then** no typing status events are transmitted to conversation peers.
3. **Given** a member types `@` in a group conversation composer, **When** the mention autocomplete opens, **Then** `@all` appears as a selectable option; sending a verified message containing `@all` highlights the message for every group member and triggers qualifying alerts for members in `Mentions Only` mode while still respecting `Muted`, `Do Not Disturb`, and Quick-Lock silence rules.

---

### User Story 9 - Lightbox Gallery Navigation (Priority: P2)

A user inspecting photos or videos shared in a conversation steps forward and backward across the entire chat's verified media directly inside the full-screen lightbox using on-screen arrows or keyboard arrow keys without closing and reopening each item.

**Why this priority**: Viewing multi-photo bursts one click at a time breaks reading flow, especially once multi-file sending is enabled.

**Independent Test**: Open a conversation containing five verified images/videos; click the third image to open the lightbox and verify a position counter (`3 / 5`) plus Previous and Next controls appear; press the Left and Right arrow keys to step through adjacent items, confirm zoom resets cleanly on each step, and confirm navigation stops cleanly or indicates boundaries at the first and last items while never displaying removed or unverified attachments.

**Acceptance Scenarios**:

1. **Given** a conversation contains multiple verified inline media attachments (images or videos), **When** the user opens any item in the lightbox from the timeline or Vault Inspector, **Then** Previous/Next buttons, Left/Right arrow keyboard shortcuts, and a media position indicator allow stepping sequentially through all verified media in that conversation.
2. **Given** the user zoomed in on an image inside the lightbox, **When** the user navigates to the next or previous media item, **Then** zoom resets to normal fit size and Copy/Save controls target the newly active media item.

---

### User Story 10 - Group Quick Polls (Priority: P2)

A group chat member creates a lightweight end-to-end encrypted poll directly from the composer to gather fast team or friend decisions (such as scheduling or voting on options), members cast or change votes inline with live tallies, and the poll creator or group host can close voting.

**Why this priority**: Quick polls eliminate dozens of noisy "+1" replies in group chats and are a staple daily workflow in both Messenger and Teams.

**Independent Test**: In a group chat, open the Poll creator, enter a question and three options (single-choice), and send; verify the server stores only encrypted payload bytes; have two members vote on different options and verify live vote counts, percentage bars, and voter names update for all group members; have one member change their vote and confirm the tally adjusts accurately; have the creator close the poll and confirm further votes are rejected fail-closed while final results remain visible.

**Acceptance Scenarios**:

1. **Given** an authenticated member of a group conversation opens the Poll action from the composer, **When** the member submits a question (1–200 characters), 2 to 6 non-empty options (1–80 characters each), and choice mode (`Single choice` default or `Multiple choices`), **Then** an end-to-end encrypted, signed poll message is delivered to the group timeline displaying interactive option bars and vote counts.
2. **Given** an open verified poll in a group conversation, **When** a group member selects or toggles an option, **Then** their encrypted vote updates live totals, percentage bars, and voter lists for all members; in `Single choice` mode, selecting a new option replaces their previous vote, and clicking their active option retracts it.
3. **Given** a poll creator or the group host chooses `Close Poll` on an open poll, **When** closing completes, **Then** the poll displays a `"Closed"` state showing final tallies and further vote changes are rejected fail-closed.
4. **Given** a poll message or vote fails cryptographic verification or originates from a removed/unauthorized user, **When** rendered or processed, **Then** the poll or vote fails closed without displaying unverified text or corrupting tallies.

---

### Edge Cases

- **Multi-file send with mixed online/offline transitions or partial failures**: If a batch of 5 files is submitted and file #3 fails due to a transient disconnect or deleted local file, files #1–#2 remain delivered, file #3 surfaces its Failed state with Retry/Cancel in the outbox, and remaining queued items do not silently vanish.
- **Multi-file batch with duplicate filenames or clipboard pastes**: Pasting multiple clipboard screenshots sequentially assigns distinct generated filenames so every attachment stays distinguishable in the preview strip, timeline, and Shared Files list.
- **Shared Files / Links when a user joins a group or clears history**: Shared Files and Shared Links display only messages the current user is cryptographically authorized to decrypt and that pass signature verification; removed messages disappear immediately across both timeline and inspector.
- **Do Not Disturb vs `@all` mentions and Quick Lock**: `Do Not Disturb` always overrides `All Messages`, `Mentions Only`, and `@all` alerts; while Quick-Locked, incoming encrypted messages cannot be inspected for `@all`, so `Mentions Only` chats stay silent rather than leaking false alerts.
- **Timed Mute expiry while offline or app closed**: Because timed mutes store an explicit expiration timestamp, reopening Bloop after the expiration time immediately restores the conversation's prior alert mode without leaving the chat stuck muted.
- **Availability status persistence across reconnects**: If the network drops briefly and reconnects while the user is set to `Busy` or `Do Not Disturb`, the selected availability state and status note re-announce automatically rather than silently resetting to `Available`.
- **Saved bookmarks when a message is edited, removed, or conversation archived**: Editing a bookmarked message reflects the latest verified text when opened; removing the message or leaving the group removes/invalidates the bookmark; archiving a conversation does not delete bookmarks inside it.
- **Windows startup when the application executable moves or is uninstalled**: Enabling the startup toggle updates the current-user startup path to the active installation location, and failure to read/write the OS startup setting fails gracefully with an actionable error message rather than crashing Settings.
- **Poll voting after group key rotation or member removal**: Polls and votes bind to the conversation's active encryption key generation and verified group membership; a removed member cannot cast votes after removal, and an unauthorized non-creator/non-host cannot close an active poll.
- **Lightbox navigation while viewing media from Vault Inspector vs timeline**: Opening a media item from either entry point steps consistently through all verified inline media in the conversation; if a media item is removed while the lightbox is open, the lightbox advances cleanly or closes if no verified media remains.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (Multi-File Queue & Pre-Send Previews)**: System MUST allow staging up to 10 attachments (each up to 50 MB) per send batch via multi-select file picker, multi-file drag-and-drop, and clipboard image paste, rendering in-memory thumbnail previews for images and structured chips for videos/files with individual removal controls before sending, and encrypting/sending each item sequentially (attaching optional text and reply target to the first item) through the normal send and offline outbox flow.
- **FR-002 (Vault Inspector Shared Files & Shared Links)**: System MUST extend the Vault Inspector with `Shared Files` (listing all verified, non-removed general file attachments across the conversation's locally decrypted history with explicit verified Save and executable-file safety confirmation) and `Shared Links` (listing URLs extracted locally from verified, non-removed messages with open and jump-to-message actions), with zero plaintext filenames or URLs queried from or leaked to the server.
- **FR-003 (Availability Status & Short Status Note)**: System MUST allow users to choose among four availability states (`Available`, `Busy`, `Do Not Disturb`, `Away`) and an optional status note (up to 60 characters), reflect status and note in real time to contacts and group members, show `Offline` when disconnected, and suppress all desktop notifications, in-app toasts, and sound chimes while `Do Not Disturb` is active.
- **FR-004 (Reaction Details & Offline Emoji Catalog)**: System MUST display who reacted with each emoji when inspecting a reaction pill on a verified message, provide a categorized and keyword-searchable offline emoji picker (with recent emojis and zero external network requests) for both the message composer and message reactions, and continue encrypting, signing, and fail-closed validating all reaction payloads (accepting only valid single-emoji reactions from the catalog).
- **FR-005 (Saved Messages / Bookmarks)**: System MUST allow bookmarking and unbookmarking any verified, non-removed message across conversations, displaying all saved bookmarks in a dedicated sidebar `Saved` view with conversation context, preview, Jump-to-Message, and Unsave actions, persisting bookmarks strictly within Windows-protected local user storage, hiding them while Quick-Locked, excluding removed/unverified/departed-group entries, and purging them completely on sign-out.
- **FR-006 (Chat Archiving, Timed Mute & Sidebar Filters)**: System MUST support archiving and unarchiving conversations (auto-unarchiving unmuted chats when a new message arrives while keeping muted archived chats archived), muting conversations for selectable durations (`1 hour`, `8 hours`, `24 hours`, or `Indefinitely`) with automatic restoration of the previous alert mode upon expiration, and filtering the sidebar conversation list by `All`, `Unread`, `Groups`, and `Archived`.
- **FR-007 (Launch at Windows Startup)**: System MUST provide an opt-in Settings toggle (`Off` by default) to start Bloop automatically when the user signs into Windows using a current-user startup entry requiring no administrator privileges, launching minimized to the system tray while preserving all lock-screen and notification-privacy guarantees.
- **FR-008 (Read-Receipt & Typing Privacy Toggles)**: System MUST provide independent Settings toggles for `"Send read receipts"` and `"Show typing indicators"` (both `On` by default); disabling them MUST prevent transmitting seen receipts or typing indicators to peers while keeping local unread counts functional.
- **FR-009 (Group `@all` Mention)**: System MUST offer `@all` in group conversation mention autocomplete, highlight verified messages containing `@all` for all group members, and trigger notifications/sounds for group members in `Mentions Only` mode while strictly honoring `Muted`, `Do Not Disturb`, and Quick-Lock silence rules.
- **FR-010 (Lightbox Gallery Navigation)**: System MUST enable stepping forward and backward across all verified inline media (images and videos) in the active conversation from inside the media lightbox using Previous/Next buttons and Left/Right arrow keys, displaying current position and total count, resetting zoom on item change, and targeting the active item for Copy and Save actions.
- **FR-011 (End-to-End Encrypted Group Quick Polls)**: System MUST allow any member of a group conversation to create an end-to-end encrypted, signed poll (question 1–200 characters, 2–6 options of 1–80 characters, single-choice or multiple-choice), allow verified group members to cast, change, or retract encrypted votes with live tallies and voter display, allow only the poll creator or group host to close a poll, and reject unverified, tampered, unauthorized, or post-close vote operations fail-closed.

### Key Entities *(include if feature involves data)*

- **Staged Attachment Batch**: Represents a temporary in-memory pre-send collection of up to 10 attachments in the composer, each holding source reference or pasted bytes, filename, type classification, byte size, and optional in-memory image thumbnail preview.
- **Availability Presence**: Represents a user's active presence state (`Available`, `Busy`, `Do Not Disturb`, `Away`, or `Offline`) paired with an optional short status note (0–60 characters) shared live with contacts and group peers.
- **Reaction Attribution**: Represents the verified mapping between a reaction emoji on a message and the list of conversation members who applied it.
- **Saved Bookmark**: Represents a locally protected user reference to a verified message (conversation identifier, message identifier, saved timestamp, and protected preview metadata), inaccessible while locked and purged on sign-out.
- **Conversation Organization State**: Represents per-conversation local user preferences including archived flag, timed mute expiration timestamp, and pre-mute alert mode to restore upon expiration.
- **Privacy & Startup Preferences**: Represents local device-level toggles for `"Send read receipts"`, `"Show typing indicators"`, and `"Start Bloop when Windows signs in (minimized to tray)"`.
- **Encrypted Group Poll & Poll Vote**: Represents an authenticated, end-to-end encrypted poll definition inside a group message (question, ordered options, single/multi-choice mode, closed status) paired with per-member encrypted, signed vote selections.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can stage and send a batch of up to 10 mixed images and documents with visible pre-send image thumbnails in a single send action, with 0 unencrypted temporary preview files written to disk and 100% of items encrypted before upload.
- **SC-002**: Users can locate any verified file or web link shared across 1,000+ historical messages in a conversation via Vault Inspector in under 1 second, with 0 plaintext filenames or URLs transmitted to the server and 100% of removed/unverified items excluded.
- **SC-003**: Updating availability state or status note propagates to online contacts within 2 seconds; while `Do Not Disturb` is active, 0 desktop notifications, in-app toasts, or sound chimes fire across incoming messages and `@all` mentions.
- **SC-004**: Users can inspect who reacted to any message in 1 hover or click and search across the bundled offline emoji catalog in under 100 milliseconds per keystroke with 0 external network requests.
- **SC-005**: Users can bookmark any verified message, jump back to it from the Saved view in under 1 second, and experience 100% concealment while Quick-Locked and 100% local purge on sign-out.
- **SC-006**: Archiving/filtering conversations updates the sidebar instantaneously, and 100% of timed mutes (`1h`, `8h`, `24h`) automatically restore the conversation's prior alert mode once expired even after an app restart.
- **SC-007**: Enabling launch-at-startup requires 0 administrator prompts, starts Bloop minimized to the system tray on Windows sign-in, and honors all existing lock-screen and notification privacy settings.
- **SC-008**: When `"Send read receipts"` or `"Show typing indicators"` is disabled, 0 outgoing seen receipts or typing signals are emitted; `@all` messages alert 100% of eligible `Mentions Only` group members who are unlocked and not muted or in `Do Not Disturb`.
- **SC-009**: Users can step across all verified images and videos in a conversation inside the lightbox via keyboard arrows or buttons in under 150 milliseconds per step with 100% zoom reset accuracy.
- **SC-010**: Group members can create an encrypted poll, vote, switch/retract votes, and close voting in under 30 seconds end-to-end, with 0 bytes of poll question, options, or votes exposed in plaintext to the server and 100% of tampered or unauthorized vote/close actions rejected fail-closed.

## Assumptions

- **Voice Messages Excluded from This Release**: Audio recording/playback (Tier 1 #2), audio/video calling, remote link metadata fetching, third-party GIF APIs, and nested sub-threads are intentionally excluded from this specification.
- **Saved Messages Scope**: Saved Messages is scoped as local Windows-protected message bookmarks across all conversations (matching Microsoft Teams' Saved workflow) requiring no remote storage changes; a synced multi-device "Note to Self" conversation can be considered separately if cross-device sync is later requested.
- **Multi-File Delivery Model**: To keep message formatting and encryption simple and backward-compatible with existing clients, a staged multi-file batch sends optional text with the first attachment and dispatches remaining attachments as sequential encrypted messages in order rather than introducing a multi-attachment-per-message format.
- **Read-Receipt & Typing Toggle Behavior**: Disabling `"Send read receipts"` or `"Show typing indicators"` stops transmitting the user's own receipts and typing signals without blocking local unread tracking; peers who keep their own toggles enabled continue working normally.
- **Availability Status Visibility**: Availability status (`Available` / `Busy` / `Do Not Disturb` / `Away`) and optional 60-character status note are presence metadata shared live with contacts and group peers (not encrypted chat content); the status input clearly indicates it is visible to contacts and resets/hides appropriately when offline or signed out. While Quick-Locked, presence switches to `Away` so peers are not misled into thinking the user is actively at the keyboard.
- **Windows Startup Privilege Model**: Launch-at-startup uses per-user Windows sign-in registration (opt-in, default off) so standard non-admin Windows accounts can enable and disable it cleanly.
- **Group Polls Scope & Simplicity**: Quick Polls are enabled for group conversations with 2–6 options, optional multiple-choice mode, live voter visibility, and creator/host close control; anonymous polls, scheduled poll auto-close timers, and poll option editing after creation are out of scope to keep the cryptographic and UI surface minimal.
- **Zero-Leakage & Fail-Closed Parity**: All 10 features strictly adhere to Bloop Constitution Principles I–V: no external network requests for emoji search or link inspection, no unencrypted temporary files for image thumbnails or bookmarks, and automated negative/adversarial tests for every cryptographic, privacy, and authorization boundary.
