# Feature Specification: Simplify Chat Header

**Feature Branch**: `008-simplify-chat-header`

**Created**: 2026-11-26

**Status**: Draft

**Input**: User description: "Remove the text displaying `EB45 . 8629 . A024 . 4E04`; Remove the epoch 1 also; Remove the compact message button here also; Remove the export converstation to txt file here"

## Clarifications

### Session 2026-11-26

- Q: When a group's encryption key rotates, should the in-timeline `Epoch N • Key rotated` divider between messages remain visible, or should it also be removed? → A: Remove the in-timeline epoch divider completely as well.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Cleaner Conversation Header & Timeline Metadata (Priority: P1)

When viewing any direct or group conversation, the user sees a clean conversation header focused on the conversation title, encryption status indicator, and relevant presence or member count, without technical cryptographic strings (the four-group hex channel fingerprint) or group key epoch labels in either the header or the message timeline.

**Why this priority**: Removing technical metadata directly reduces visual clutter in the primary area of every open conversation while keeping the clear end-to-end encryption indicator intact.

**Independent Test**: Open both a direct conversation and a group conversation (including one with messages across multiple encryption epochs); verify that neither displays the channel fingerprint text, the group header subtitle displays only the member count without an epoch suffix, and no epoch divider appears between messages in the timeline.

**Acceptance Scenarios**:

1. **Given** a user opens any conversation (direct or group) that has an active encrypted channel, **When** the conversation header renders, **Then** the four-group channel fingerprint text (for example, `EB45 • 8629 • A024 • 4E04`) is not displayed anywhere in the header, while the conversation title and end-to-end encryption badge remain visible.
2. **Given** a user opens a group conversation with members, **When** the conversation header renders, **Then** the subtitle displays only the member count (for example, `3 members`) with no separator or epoch label (such as `• Epoch 1`).
3. **Given** a user views a conversation whose messages span a group key rotation (different encryption epochs), **When** the message timeline renders, **Then** no in-timeline `Epoch N • Key rotated` divider is displayed between messages.
4. **Given** a user opens a direct conversation, **When** the conversation header renders, **Then** the subtitle continues to display the contact's online or offline status unchanged.

---

### User Story 2 - Streamlined Conversation Header Toolbar (Priority: P1)

When interacting with controls in the conversation header toolbar, the user sees only the essential conversation actions (in-conversation search, Messages/Pinned view switcher, and Group Settings for groups), without the compact message spacing toggle or the export-to-text-file button.

**Why this priority**: Removing unused toolbar buttons simplifies the header action bar and eliminates an unencrypted plaintext export entry point from the conversation view.

**Independent Test**: Open any conversation and inspect the header toolbar; verify that neither the compact spacing toggle nor the export-to-text button is present, while search, Messages/Pinned tabs, and Group Settings (for groups) remain present and functional.

**Acceptance Scenarios**:

1. **Given** a user opens any conversation, **When** the conversation header toolbar renders, **Then** no button to switch to or from compact message spacing is displayed.
2. **Given** a user opens any conversation, **When** the conversation header toolbar renders, **Then** no button to export the conversation to a `.txt` file is displayed.
3. **Given** a user previously had compact message spacing enabled before this change, **When** the user opens a conversation after this change, **Then** messages render using the standard comfortable spacing so the user is not stuck in a mode that can no longer be toggled off.
4. **Given** a user opens a conversation, **When** the user uses the remaining header controls (search, Messages/Pinned tabs, and Group Settings for groups), **Then** each control works as before without layout overlap or broken alignment.

---

### Edge Cases

- **Previously saved compact spacing preference**: A user returning to the app with a previously saved compact spacing preference must see standard comfortable message spacing rather than being permanently locked into compact spacing with no toggle.
- **Long conversation titles**: With the channel fingerprint removed, long direct contact names and group names still truncate cleanly without pushing toolbar controls off-screen.
- **Group key rotation**: When group membership changes and underlying encryption keys rotate to a higher epoch (for example, Epoch 2 or higher), neither the group header nor the message timeline displays an epoch label or key-rotation divider; the group header continues showing only the member count and messages continue rendering normally.
- **Zero-member or single-member group state**: The group subtitle displays the member count cleanly without any trailing bullet separator (`•`).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The conversation header MUST NOT display the channel fingerprint text (such as `EB45 • 8629 • A024 • 4E04`) for either direct or group conversations.
- **FR-002**: The group conversation header subtitle MUST display only the member count and MUST NOT display the epoch label or its preceding separator (such as `• Epoch 1`).
- **FR-003**: The conversation header toolbar MUST NOT display the compact message spacing toggle button.
- **FR-004**: Messages MUST render with standard comfortable spacing regardless of any previously saved spacing preference, since the compact spacing toggle is removed.
- **FR-005**: The conversation header toolbar MUST NOT display the button to export a conversation to a `.txt` file.
- **FR-006**: Removing these elements MUST preserve all remaining conversation header elements and behaviors: avatar and online status dot, conversation title, end-to-end encryption badge, direct chat Online/Offline subtitle, in-conversation search button, Messages/Pinned tab switcher with pinned count, and Group Settings button (for group conversations).
- **FR-007**: Removing these UI elements MUST NOT alter or weaken underlying end-to-end encryption, group key rotation, signature verification, or fail-closed message handling.
- **FR-008**: The message timeline MUST NOT display in-timeline epoch dividers (such as `Epoch N • Key rotated`) when messages span different encryption epochs.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 0 of the removed UI elements (channel fingerprint text, header epoch label, in-timeline epoch divider, compact message spacing button, and export-to-`.txt` button) appear in direct or group conversations.
- **SC-002**: 100% of remaining conversation header controls (search, Messages/Pinned tabs, Group Settings for groups) remain visible, accessible, and functional at standard desktop window sizes.
- **SC-003**: 100% of users—including those who previously toggled compact spacing—see consistent standard message spacing with no orphaned toggle state.
- **SC-004**: All existing end-to-end encryption and security verification checks continue to pass without regression.

## Assumptions

- **UI-only removal for epoch and fingerprint**: This change removes channel fingerprint display from the conversation header and epoch display from both the conversation header and message timeline. Underlying cryptographic channel fingerprinting, group epoch tracking, and automatic key rotation remain active in the background.
- **No replacement location**: The compact message spacing toggle and `.txt` conversation export are removed rather than relocated to another menu or settings dialog. Removing plaintext `.txt` export also aligns with the project's security-first constitution by reducing unencrypted plaintext output paths.
- **Standard spacing default**: Because the compact spacing toggle is removed, all conversations default to the existing standard (comfortable) message spacing.
