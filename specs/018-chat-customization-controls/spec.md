# Feature Specification: Chat Customization & Workspace Controls

**Feature Branch**: `018-chat-customization-controls`

**Created**: 2026-12-10

**Status**: Draft

**Input**: User description: "1. Change chat background, show who changed the background also. 2. Show who changed the group name or group avatar. 3. The user can collapse the left sidebar. 4. Zoom in image and drag to view image. 5. Group topic max length is 100."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Shared Custom Chat Background Image with Attribution (Priority: P1)

A participant in any conversation (direct chat, group chat, or personal Saved Notes) can set a custom local image as the visual background behind the message timeline and reset it back to the default background at any time. Because the background is shared for that conversation, every participant sees the updated background image in real time (protected end-to-end so the server never sees the plaintext image), and an activity notice appears in the conversation timeline identifying who changed or reset the background.

**Why this priority**: Per-conversation visual identity is the headline customization feature requested and carries strict privacy, end-to-end encryption, synchronization, and readability requirements that directly affect the core messaging experience.

**Independent Test**: Open a direct or group conversation with two participants, pick a valid local image as the chat background, verify both participants immediately see the updated background behind messages and see a timeline notice naming who changed it, then reset to default and verify both the default background and reset notice appear.

**Acceptance Scenarios**:

1. **Given** a user is viewing a conversation, **When** they choose a valid local image file as the chat background, **Then** the conversation's message area updates to display the chosen image scaled cleanly to fill the message area while keeping messages, timestamps, notices, and controls clearly readable.
2. **Given** a participant sets or changes the chat background image in a direct or group conversation, **When** other participants view that conversation (live or after reopening), **Then** they see the same updated chat background image and an inline activity notice in the timeline naming the participant who changed it (respecting any local contact nickname the viewer has set).
3. **Given** a conversation has a custom chat background image applied, **When** a participant resets the background to default, **Then** the conversation returns to the standard theme background for all participants and an inline activity notice appears stating who reset the chat background.
4. **Given** a user switches between two conversations with different background images (or one customized and one default), **When** moving from one conversation to another, **Then** each conversation displays its own independent background without leaking into the other conversation.
5. **Given** a conversation has a custom background image and the application window loses focus, **When** the privacy blur shield activates, **Then** the custom background image is obscured along with message content.
6. **Given** a user picks an unsupported file type or an oversized image as a chat background, **When** the selection is validated, **Then** the system rejects the file with a clear user-facing error message, keeps the existing background unchanged, and emits no activity notice.

---

### User Story 2 - Group Name & Avatar Change Notices (Priority: P1)

When any group member renames a group or changes or removes the group avatar, the group conversation timeline displays a clear, authenticated activity notice stating who performed the change so all members know who updated the group's identity and when.

**Why this priority**: Transparent attribution for shared group metadata changes prevents confusion in multi-member groups and reuses the same conversation activity-notice experience as other shared settings.

**Independent Test**: In a group chat with at least two members, have one member rename the group, set or replace the group avatar, and remove the group avatar; verify all members see corresponding timeline notices naming the actor in real time and after reopening the app.

**Acceptance Scenarios**:

1. **Given** a user is a member of a group conversation, **When** a member renames the group to a new valid name, **Then** an inline activity notice appears in the group timeline identifying who changed the group name and showing the new group name.
2. **Given** a user is a member of a group conversation, **When** a member sets or updates the group avatar, **Then** an inline activity notice appears in the group timeline identifying who changed the group avatar.
3. **Given** a group currently has an avatar, **When** a member removes the group avatar, **Then** an inline activity notice appears in the group timeline identifying who removed the group avatar.
4. **Given** the viewer has assigned a custom local nickname to the member who made the change, **When** the group name or avatar change notice renders, **Then** the notice displays the viewer's local nickname for that member (or "You" / the user's own name consistently with existing conversation notices).
5. **Given** a group name or avatar change notice fails authenticity or integrity verification, **When** the timeline loads that entry, **Then** the system fails closed and displays a verification-failure warning instead of unverified notice text.

---

### User Story 3 - Collapsible Left Sidebar (Priority: P2)

A user can completely hide the left sidebar to give the active conversation full horizontal width, and reopen it via an always-visible expand button in the top-left workspace/header bar (or keyboard shortcut). The user's collapsed or expanded preference persists across sessions while remembering any previously resized sidebar width.

**Why this priority**: Maximizing workspace area improves comfort on smaller screens or split-screen desktop layouts without altering messaging data or backend flows.

**Independent Test**: Click the sidebar collapse control (or trigger its keyboard shortcut) while viewing a conversation, verify the left sidebar hides completely and the active conversation expands to full window width with a visible expand button in the top-left header/bar, restart the app to confirm the state persists, then expand the sidebar and confirm its prior width is restored.

**Acceptance Scenarios**:

1. **Given** the left sidebar is expanded, **When** the user activates the collapse sidebar control or keyboard shortcut, **Then** the left sidebar hides completely and the active conversation area expands to fill the full window width.
2. **Given** the left sidebar is collapsed, **When** the user activates the visible expand button in the top-left header/workspace bar (or the keyboard shortcut), **Then** the left sidebar reopens at the user's previously saved width.
3. **Given** the left sidebar is collapsed, **When** a new unread message arrives in another conversation, **Then** the visible expand button displays an unread indicator badge so the user does not miss incoming activity.
4. **Given** the left sidebar is collapsed and no conversation is currently selected (empty state), **When** the user views the main workspace, **Then** the expand button remains visible and accessible so the user is never stranded without navigation.
5. **Given** the user collapses the left sidebar and closes the application, **When** the user reopens the application, **Then** the left sidebar remains collapsed until expanded.

---

### User Story 4 - Zoom & Drag Pan in Image Viewer (Priority: P2)

When viewing an image attachment in the full-screen media viewer, a user can zoom in and drag the image with their pointer to inspect fine details across any part of the image smoothly, then return to default framing effortlessly.

**Why this priority**: Zooming without panning makes inspecting edges, text, or screenshots inside high-resolution images frustrating; adding bounded drag-to-pan completes the image inspection workflow.

**Independent Test**: Open an image in the full-screen media viewer, zoom in above 100%, press and drag across the image to pan to corners and edges, confirm releasing the drag does not dismiss the viewer, then reset zoom to 100% or switch to the next image and verify pan position resets to center.

**Acceptance Scenarios**:

1. **Given** an image is open in the full-screen viewer at a zoom level greater than 100%, **When** the user presses and drags on the image, **Then** the image pans smoothly following the pointer movement and displays a grab/grabbing cursor cue.
2. **Given** an image is zoomed in and being dragged, **When** the user drags toward any edge of the image, **Then** panning stops at reasonable boundaries so the image cannot be dragged completely off-screen.
3. **Given** an image is zoomed in and the user finishes a drag gesture, **When** the user releases the pointer, **Then** the image stays at its new panned position and the full-screen viewer does not accidentally close.
4. **Given** an image is zoomed in and panned away from center, **When** the user zooms back to 100%, clicks reset zoom, presses the reset zoom key, switches to another media item, or closes the viewer, **Then** the pan offset resets cleanly to center.
5. **Given** an image is at 100% (unzoomed) or is a hidden spoiler image, **When** the user attempts to drag it, **Then** panning does not activate (and hidden spoiler images remain blurred and unzoomable until revealed).

---

### User Story 5 - Group Topic 100-Character Maximum Length (Priority: P3)

When creating a new group or editing an existing group's topic, the maximum allowed topic length is 100 characters, with immediate visual feedback via the character counter and validation message.

**Why this priority**: Tightening the topic length keeps group headers concise and scannable while requiring only localized validation and UI updates.

**Independent Test**: Open both the group creation drawer and an existing group's management drawer, verify the topic counter shows `X/100`, confirm entering up to 100 characters succeeds, and confirm attempts to enter or submit more than 100 characters are blocked with clear feedback.

**Acceptance Scenarios**:

1. **Given** a user is creating a new group or editing an existing group's topic, **When** they view the topic field, **Then** the character limit indicator displays a maximum of 100 characters (`X/100`) and prevents or rejects submission above 100 characters.
2. **Given** a user submits a group topic with 1 to 100 characters (after trimming leading/trailing whitespace), **When** the topic is saved, **Then** it is encrypted and saved normally and displayed in the group header and inspector.
3. **Given** an existing group already has a saved topic longer than 100 characters from before this change, **When** members open that group, **Then** the existing topic still decrypts and displays without error; if a member edits and saves the topic, the 100-character maximum is enforced before saving.

---

### Edge Cases

- **No-op metadata updates**: If a member submits the exact same group name already set, or clicks reset background when the conversation is already using the default background, the system MUST NOT emit a duplicate timeline activity notice.
- **Invalid or oversized background image**: If a user selects a non-image file, a corrupted image, or an image exceeding the allowed image size limit for a chat background, the upload is rejected before transmission with a clear error message and no change to the current background.
- **Offline or failed update**: If changing a chat background image, group name, or group avatar fails due to network loss or permission error, no fake activity notice is persisted and the user receives clear error feedback.
- **Concurrent background changes**: If two participants change the chat background image near-simultaneously, the latest accepted change becomes the active conversation background for all participants and each accepted change records its own chronological notice.
- **Removed or departed member attribution**: If the member who previously changed a background, group name, or group avatar later leaves or is removed from the group, historical notices still display their preserved name (or fallback label) rather than breaking or showing blank text.
- **Encrypted group epoch / newly added members**: When a new member joins an existing group, they receive access to the conversation's active background image and historical activity notices within the group's shared encryption boundaries; removed members cannot decrypt subsequent background images or group metadata changes.
- **Very small or ultra-wide images in viewer**: When zoomed in on an image whose scaled dimension is still smaller than the viewport along one axis, panning along that axis stays centered/clamped rather than letting the image drift off-axis.
- **Window resize while zoomed or sidebar collapsed**: Resizing the desktop window while an image is panned keeps the image clamped within bounds; resizing while the sidebar is collapsed keeps the sidebar hidden without breaking layout or clipping the expand button or chat header.
- **Group topic multi-byte characters & whitespace**: Group topic length is counted consistently by Unicode characters (matching user-perceived characters) after trimming leading and trailing whitespace; an all-whitespace topic clears the topic or is treated as empty.
- **Tampered activity notice or background data**: If any encrypted activity notice or encrypted chat background image fails integrity or authenticity verification, the system MUST fail closed (never render unverified text or unverified image data; fall back safely to the default background and inform the user clearly).

## Requirements *(mandatory)*

### Functional Requirements

#### Chat Background & Attribution
- **FR-001**: System MUST allow any participant in a conversation (direct chat, group chat, or Saved Notes) to set or replace the conversation's chat background using a custom local image file, and to reset the conversation back to the default background.
- **FR-002**: System MUST support custom uploaded image files in standard web image formats (such as PNG, JPEG, WEBP, and GIF) within a defined maximum file size limit, rejecting unsupported or oversized files with a clear user-facing error; built-in preset background galleries are not included.
- **FR-003**: System MUST apply a conversation's active custom background image to the message timeline for all participants in that conversation, synced in real time and persisted across sessions.
- **FR-004**: System MUST end-to-end encrypt custom chat background images and their associated metadata on the sender's device before transmission so no plaintext image or sensitive metadata is readable by the server, MUST keep decrypted background images in protected memory without writing unencrypted temporary files to disk, and MUST fail closed if decryption or authenticity verification fails.
- **FR-005**: System MUST record and display an authenticated, end-to-end encrypted inline activity notice in the conversation timeline whenever a participant changes or resets the chat background, clearly identifying who made the change.
- **FR-006**: System MUST apply a readability treatment (such as a subtle contrast scrim/overlay) over any custom background image so message bubbles, timestamps, date dividers, system notices, and composer boundaries remain clearly readable across both light and dark application themes, and MUST obscure the background image when the focus-loss privacy shield is active.

#### Group Name & Avatar Change Notices
- **FR-007**: System MUST record and display an authenticated, end-to-end encrypted inline activity notice in the group timeline whenever a group member changes the group name, identifying who made the change and the new group name.
- **FR-008**: System MUST record and display an authenticated, end-to-end encrypted inline activity notice in the group timeline whenever a group member sets, changes, or removes the group avatar, identifying who made the change and whether the avatar was updated or removed.
- **FR-009**: System MUST respect each viewer's local contact nicknames when displaying the actor's name in background, group name, and group avatar activity notices, and MUST fail closed with a verification warning if a notice fails authenticity or decryption verification.
- **FR-010**: System MUST suppress emitting redundant activity notices when a user saves an unchanged group name or triggers reset when the conversation already uses the default background.

#### Collapsible Left Sidebar
- **FR-011**: System MUST provide a clearly accessible control and keyboard shortcut to collapse and expand the left sidebar.
- **FR-012**: When collapsed, the left sidebar MUST hide completely so the active conversation area expands to the full horizontal width of the window, while an always-visible expand button remains accessible in the top-left header/workspace bar (including when no conversation is selected).
- **FR-013**: System MUST persist the user's sidebar collapsed/expanded state across application restarts and restore the user's previously configured sidebar width upon re-expanding.
- **FR-014**: While the left sidebar is collapsed, the expand button MUST display an unread indicator badge whenever unread messages exist in any conversation so users notice incoming activity without expanding the sidebar.

#### Image Viewer Zoom & Drag Pan
- **FR-015**: System MUST allow users viewing an image in the full-screen media viewer to zoom in and out (via controls, scroll wheel, double-click, and keyboard shortcuts) and, whenever zoom is greater than 100%, press and drag with the pointer to pan across the image.
- **FR-016**: System MUST clamp image pan offsets to bounded limits derived from the zoomed image and viewport dimensions so the image cannot be dragged completely out of view.
- **FR-017**: System MUST prevent completing a drag-pan gesture from closing the full-screen media viewer, and MUST reset pan position to center whenever zoom returns to 100%, the user switches images, or the viewer closes.
- **FR-018**: System MUST disable zooming and drag-panning on spoiler images until the user explicitly reveals them.

#### Group Topic Maximum Length
- **FR-019**: System MUST enforce a maximum length of 100 characters (after trimming leading/trailing whitespace) for group topics when creating a new group and when updating an existing group's topic, both during user entry (character counter and input validation) and upon submission.
- **FR-020**: System MUST continue to decrypt and display previously saved group topics that exceed 100 characters without error, while enforcing the 100-character limit when any member edits and saves the topic.

### Key Entities

- **Conversation Background**: Per-conversation custom background image reference and encrypted image payload associated with a conversation (or default/absent when cleared), along with who last updated it and when; protected by conversation-level end-to-end encryption.
- **Conversation Activity Notice**: An end-to-end encrypted, authenticated timeline event representing a shared conversation change (background changed/reset, group name changed, group avatar changed/removed), capturing event type, actor identity, timestamp, and relevant detail (such as the new group name).
- **Workspace Layout Preference**: Per-user local preference capturing whether the left sidebar is completely hidden or expanded alongside the user's saved expanded sidebar width.
- **Group Topic**: Optional encrypted short description on a group conversation, constrained to at most 100 characters on create and edit.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can change or reset a conversation's chat background in under 10 seconds, and all online participants see both the updated background and the attributed timeline notice within 2 seconds.
- **SC-002**: 100% of group name changes, group avatar updates, group avatar removals, and chat background changes produce an attributed timeline notice visible to all active conversation participants both live and after reloading the application.
- **SC-003**: 100% of tampered or unverified activity notices and encrypted background payloads are rejected fail-closed with zero leakage of unverified content or plaintext server storage.
- **SC-004**: Collapsing and expanding the left sidebar responds instantaneously (under 150 ms visual transition), reclaims at least 200 pixels of horizontal workspace width when collapsed, and restores the exact previous sidebar width 100% of the time across restarts.
- **SC-005**: Users zoomed in on any image in the full-screen viewer can pan smoothly to all four corners of the image in a single drag sequence without the image leaving the viewport or accidentally dismissing the viewer.
- **SC-006**: 100% of newly created or newly edited group topics exceeding 100 characters are rejected with clear user-facing validation feedback, while 100% of pre-existing longer topics remain viewable without errors.

## Assumptions

- **Chat background format & size**: Custom chat background images accept standard web image formats (PNG, JPEG, WEBP, GIF) and follow a reasonable maximum image size limit consistent with existing chat image uploads; built-in preset themes/wallpapers are intentionally excluded.
- **Participant permissions**: Consistent with existing Bloop behavior (where any conversation participant can toggle disappearing messages and any group member can update group name, avatar, and topic), any active member of a conversation may set, change, or reset its chat background image.
- **Scope boundary for group notices**: Activity notices are added specifically for chat background changes/resets, group name changes, and group avatar changes/removals as requested; group topic change notices are out of scope unless explicitly requested later.
- **Sidebar collapse scope**: Collapsing completely hides the left navigation/conversation sidebar (no compact icon rail or hover-peek drawer) and leaves an expand button with unread badge in the top-left header/workspace bar; the right-hand inspector drawer already has its own independent open/close toggle.
- **Media viewer scope**: Zoom and drag-to-pan applies to image attachments in the full-screen media viewer; video playback controls and inline timeline thumbnails are unchanged.
- **Existing encryption & privacy invariants**: All new synchronized conversation background images and activity notices follow Bloop's existing end-to-end encryption, group epoch rotation, in-memory-only decrypted media handling, fail-closed verification, zero-server-plaintext, and focus-loss privacy blur guarantees.
