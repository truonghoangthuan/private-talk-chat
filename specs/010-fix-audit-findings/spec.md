# Feature Specification: Audit Remediation & Quality Hardening

**Feature Branch**: `010-fix-audit-findings`

**Created**: 2026-11-27

**Status**: Draft

**Input**: User description: "Fix all 16 audit items"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Reliable Privacy, Session Lock & Notification Integrity (Priority: P1)

A Bloop user relies on Quick Lock, conversation muting, and extended lock periods without losing incoming privacy-safe alerts, leaking notifications from muted chats, losing their profile avatar after unlocking, or seeing stale account data after switching accounts.

**Why this priority**: Directly enforces core privacy and reliability promises across locking, muting, notifications, and session lifecycle. Failures here cause missed alerts, unwanted notification leaks, or broken post-unlock sessions.

**Independent Test**: Lock an active session and send an unmuted message from another account to confirm a sealed desktop notification appears without exposing sender or text; sign out and sign back into an account with previously muted chats to verify muted chats stay silent on desktop notifications and taskbar counts; unlock a session after its short-lived authorization expires to verify the user's avatar remains intact and real-time updates resume immediately; sign out and sign in as another user to confirm zero residual workspace state carries over.

**Acceptance Scenarios**:

1. **Given** an authenticated user has Quick-Locked their session and the window is unfocused or minimized to the system tray, **When** a new message arrives in an unmuted conversation, **Then** the application delivers a generic sealed desktop notification (`"New encrypted message"`) without decrypting or exposing any sender name or message content, while keeping muted conversations completely silent.
2. **Given** a user previously muted one or more conversations and signs in cleanly, **When** new messages arrive in those muted conversations while the application is unfocused, **Then** zero desktop notifications fire and the taskbar unread badge excludes those conversations immediately without requiring the user to re-toggle mute.
3. **Given** a user leaves their session Quick-Locked past the normal session authorization expiry window, **When** the user enters their password to unlock, **Then** session authorization refreshes automatically, the user's profile avatar remains visible, and live message, presence, and typing updates resume without stalling.
4. **Given** a user signs out or locks their session, **When** the session clears, **Then** every transient workspace artifact (open conversation selection, drafts, search state, overlays, unread notifications, and cached media) is purged uniformly, and application startup always displays the accurate installed version number with zero outdated placeholder text.

---

### User Story 2 - Contact Consent, Removal & Blocking Controls (Priority: P1)

A user controls who can establish a contact relationship with them by reviewing incoming contact requests before mutual access is granted, and can remove or block contacts at any time to stop unwanted direct messages and group invitations.

**Why this priority**: Prevents unsolicited contact additions, unwanted direct messages, and forced group invitations from anyone who knows or guesses a username.

**Independent Test**: Have User A send a contact request to User B by exact username; verify User A cannot start a direct chat or add User B to a group until User B accepts; verify User B can decline or block the request; verify a blocked user cannot re-request, message, or add the blocker to a group; verify either user can remove an accepted contact.

**Acceptance Scenarios**:

1. **Given** User A enters User B's exact username to add a contact, **When** User A submits the request, **Then** a pending contact request is created for User B rather than immediately establishing a mutual contact, and User A cannot start a direct chat with or add User B to a group until User B accepts.
2. **Given** User B has a pending incoming contact request from User A, **When** User B accepts the request, **Then** both users appear in each other's accepted contact lists and can start direct chats or invite each other to groups; **When** User B declines the request, **Then** the pending request is removed and no contact relationship is created.
3. **Given** User B blocks User A (either from an incoming request or from an existing accepted contact), **When** User A attempts to send a new contact request, start a new direct chat, or add User B to a group, **Then** the action is rejected and User B is protected from further unsolicited contact actions from User A until unblocked.
4. **Given** two users are already mutual contacts prior to this update, **When** they open the updated application, **Then** their existing mutual contact relationship remains accepted with no disruption, and either user can remove or block the other at any time.

---

### User Story 3 - Accurate Connectivity, Unread Accounting & Group Action Reliability (Priority: P1)

A user experiences honest offline messaging feedback, accurate unread counts even across large message backlogs, consistent clearing of manual unread markers across every navigation path, and reliable error feedback during group membership changes.

**Why this priority**: Eliminates misleading promises of offline message queuing, permanent phantom unread badges, stuck manual unread markers, and silent group management failures.

**Independent Test**: Disconnect network and inspect the offline banner copy; accumulate more than 100 unread messages in a conversation and open it to confirm unread count clears to zero; mark a conversation manually unread and open it via keyboard navigation and via an in-app toast to confirm the unread dot clears; trigger a failing group member add, remove, or leave operation and confirm the error banner displays clearly while duplicate submissions are prevented.

**Acceptance Scenarios**:

1. **Given** the user's device loses network connectivity, **When** the offline banner appears, **Then** it accurately informs the user that messages cannot be sent until connectivity returns, without falsely promising automatic queued delivery.
2. **Given** a conversation has more than 100 unread messages, **When** the user opens the conversation and views the latest message, **Then** all unread messages up to the viewed message are marked as read and the conversation's unread badge drops to zero.
3. **Given** a user marks a conversation as manually unread, **When** the user navigates to that conversation using keyboard shortcuts (adjacent chat or next unread chat), the Quick Switcher, or by clicking an incoming in-app notification toast, **Then** the manual unread marker clears immediately just as it does on a direct sidebar click.
4. **Given** a user adds a member, removes a member, or leaves a group inside Group Settings, **When** the action is in flight, **Then** repeat clicks are prevented; **When** the action fails, **Then** a clear plain-text error message is displayed inside the drawer without silently failing.

---

### User Story 4 - Responsive Performance Across Large Workspaces & Groups (Priority: P2)

A user managing dozens of active conversations, large groups (up to 100 members), and long message histories experiences fast sidebar refreshes, quick group membership/key updates, smooth timeline scrolling, and consistent pinned-conversation ordering.

**Why this priority**: Prevents multi-second stalls when loading workspaces or managing large groups and keeps long conversations fluid without redundant background work.

**Independent Test**: Open a workspace with 50 conversations and measure sidebar load responsiveness; create a group and remove a member in a 50-member group to verify completion without serial per-member stalls; load 300+ messages in a single conversation and scroll smoothly; pin a conversation in the sidebar and immediately open the Quick Switcher and press keyboard navigation shortcuts to confirm identical pinned-first ordering.

**Acceptance Scenarios**:

1. **Given** a user belongs to 50 conversations, **When** the workspace loads or refreshes the conversation list, **Then** all conversation titles, previews, and unread counts load in a single consolidated batch rather than issuing one round-trip per conversation.
2. **Given** a user creates a group, removes a member as host, or sends the first message after a member voluntarily leaves a group with up to 100 members, **When** participant encryption metadata is retrieved, **Then** member public credentials are fetched in batch so the operation completes promptly without stalling per member.
3. **Given** a user loads several hundred messages in a single conversation, **When** scrolling through history or switching views, **Then** scrolling remains responsive and pinned-conversation ordering stays synchronized across the sidebar, Quick Switcher, and keyboard navigation from a single source of truth.

---

### User Story 5 - Message Timeline, Inspector & Modal Ergonomics (Priority: P2)

A user interacting with emoji reactions, edited message bursts, time formats, shared media, keyboard dialogs, and group key-rotation states gets predictable dismissal behavior, complete visibility of metadata and media, accessible non-stacking modals, and clear security status.

**Why this priority**: Resolves everyday UI friction, accessibility gaps, and hidden metadata across the timeline, Vault Inspector, and modals.

**Independent Test**: Open a message reaction picker and press Escape or click outside to confirm immediate dismissal without shifting message layout; edit the first message in a 3-message burst and verify `"Edited"` remains visible; enable 24-hour clock and verify pinned messages and seen-receipt tooltips use 24-hour format; open a conversation with more than 12 shared attachments and view all of them from the Vault Inspector; open Keyboard Shortcuts and trigger Quick Switcher to confirm modals never stack and expose dialog accessibility semantics; have a member leave a group and verify the Vault Inspector indicates pending key rotation.

**Acceptance Scenarios**:

1. **Given** a user opens the reaction picker on a verified message, **When** the user clicks outside the picker or presses `Escape`, **Then** the picker closes immediately, and opening/closing the picker does not shift surrounding messages vertically.
2. **Given** a user sends three consecutive messages within a grouped burst and edits the first message, **When** the timeline renders, **Then** the edited message displays an `"Edited"` indicator even though another message from the same sender follows it.
3. **Given** the user has enabled the 24-hour clock preference, **When** the user views pinned messages in the Vault Inspector or hovers over seen-receipt avatars, **Then** all displayed timestamps respect the 24-hour clock format consistently with the main timeline.
4. **Given** a conversation has more than 12 loaded verified media attachments, **When** the user views Shared Media in the Vault Inspector, **Then** the user can expand or browse all loaded attachments rather than being silently limited to 12 while the header displays the full count.
5. **Given** a global dialog (such as Keyboard Shortcuts or Profile & Settings) is open, **When** the user inspects it with assistive technology or triggers another global modal shortcut (such as Quick Switcher), **Then** the dialog exposes proper dialog semantics and opening the new modal dismisses the previous one rather than stacking overlays.
6. **Given** a participant voluntarily leaves a group conversation so the group requires an encryption key rotation on the next message, **When** remaining members open the Vault Inspector, **Then** a subtle indicator under Channel Safety informs them that key rotation is pending for the next message.

---

### Edge Cases

- **Incoming message while Quick-Locked in a muted chat**: Must produce zero desktop notifications and zero taskbar badge updates, even though unmuted locked notifications fire in sealed mode.
- **Unlocking while completely offline**: If authorization refresh cannot reach the network during unlock, local unlock must still restore the user's cached profile (including avatar when locally cached) and clearly indicate offline status without crashing or logging the user out.
- **Simultaneous mutual contact requests**: If User A and User B both submit contact requests to each other before either accepts, the system must reconcile them cleanly into a single accepted mutual contact without duplicate entries or errors.
- **Blocking an existing group co-member**: Blocking prevents new contact requests, new direct chats, and future group invitations from the blocked user without corrupting existing shared group key epochs.
- **Cancelling or failing a group action while switching conversations**: If a user switches conversations while Group Settings is open or an action fails, stale group names or errors from the previous group must never bleed into the newly selected group.
- **Unblocking a previously blocked user**: Unblocking removes the block restriction so a future contact request can be initiated, without automatically re-adding the user as an accepted contact.
- **Exact boundary of 100 unread messages**: Opening a conversation with 100, 101, or 500 unread messages must mark every unread message up to the viewed cutoff as read in one operation.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST dispatch a sealed desktop notification (`"New encrypted message"`, exposing zero sender or plaintext content) when a message arrives in an unmuted conversation while the session is Quick-Locked and unfocused/minimized, and MUST suppress notifications for muted conversations in both locked and unlocked states.
- **FR-002**: System MUST synchronize per-user muted conversation preferences between workspace display and background notification/badge enforcement immediately upon sign-in, session unlock, and session restore, not only when a mute toggle is clicked.
- **FR-003**: System MUST refresh expired or near-expiry session authorization during Quick-Lock unlock before loading profile metadata or starting live updates, and MUST preserve the user's profile avatar URL in cached offline profile fallbacks.
- **FR-004**: System MUST display an accurate offline status message stating that messages cannot be sent until connectivity returns, without claiming unsent messages will automatically queue and send later.
- **FR-005**: System MUST require explicit recipient acceptance for new contact additions via pending contact requests (supporting send, accept, and decline actions), MUST preserve existing mutual contacts as accepted on upgrade, and MUST allow users to remove accepted contacts and block or unblock users.
- **FR-006**: System MUST enforce block relationships fail-closed so a blocked user cannot send contact requests, initiate direct chats, or add the blocker to group conversations.
- **FR-007**: System MUST clear a conversation's manual unread marker whenever that conversation is opened through any navigation path, including sidebar selection, adjacent-chat keyboard shortcuts, next-unread keyboard shortcuts, Quick Switcher selection, and clicking an in-app notification toast.
- **FR-008**: System MUST prevent duplicate in-flight submissions and display clear, plain-text error messages inside the Group Settings drawer whenever adding a member, removing a member, or leaving a group fails, and MUST reset group drawer form state if the target conversation changes.
- **FR-009**: System MUST mark all unread messages up to the viewed message as read in a single operation regardless of backlog size (including conversations with more than 100 unread messages), without downloading message ciphertexts to compute read receipts.
- **FR-010**: System MUST retrieve latest conversation previews for the sidebar and participant public credentials for group creation, host removal, and post-leave key rotation in consolidated batched requests rather than one sequential request per conversation or member.
- **FR-011**: System MUST dismiss the message emoji reaction picker on outside click or `Escape` key press and MUST render the picker without shifting surrounding timeline messages vertically.
- **FR-012**: System MUST display an `"Edited"` indicator on every edited message regardless of burst grouping position, and MUST apply the user's 12-hour/24-hour clock preference consistently across timeline timestamps, seen-receipt tooltips, and pinned message timestamps.
- **FR-013**: System MUST allow users to view all loaded verified shared media attachments inside the Vault Inspector (providing an expand/show-all affordance whenever more than 12 items are loaded) rather than truncating silently.
- **FR-014**: System MUST expose complete dialog accessibility attributes on the Keyboard Shortcuts modal and ensure triggering a global modal (Quick Switcher, Keyboard Shortcuts, Profile & Settings) dismisses any currently open competing global modal instead of stacking overlays.
- **FR-015**: System MUST use a single unified session-state purge path across both Quick Lock and Sign Out, display the accurate installed application version on startup with zero stale fallback placeholders, and standardize plain-text error extraction across all user-facing screens while removing unused dead code.
- **FR-016**: System MUST maintain a single source of truth for pinned conversation ordering across the sidebar, Quick Switcher, and keyboard navigation, keep long message histories responsive when scrolling hundreds of messages, and surface a subtle pending key-rotation indicator in the Vault Inspector whenever a group awaits rekeying after a voluntary member departure.

### Key Entities *(include if feature involves data)*

- **Contact Relationship**: Represents the directional or mutual status between two users (`pending` request with initiator and recipient, `accepted` mutual contact, or `blocked` relationship with blocker and target) governing visibility, direct chat creation, and group invitation eligibility.
- **Conversation Read Watermark**: Represents the bulk clearing of all unread messages in a conversation up to a viewed message timestamp/identifier, ensuring accurate unread counts regardless of backlog depth.
- **Session Notification Policy**: Represents the active user's lock state, muted conversation list, and notification privacy level used consistently across foreground indicators, background desktop alerts, and taskbar unread counters.
- **Group Rekey Status**: Represents whether a group conversation has a pending encryption key rotation following a voluntary member leave, surfaced in the Vault Inspector until the next message completes rotation.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of incoming messages in unmuted conversations while Quick-Locked produce a sealed desktop notification with zero exposed plaintext or sender details, and 0% of muted conversations trigger notifications or taskbar badge increments immediately after a fresh sign-in.
- **SC-002**: 100% of session unlocks performed after an extended idle lock (>1 hour) restore live messaging, presence, and the user's profile avatar on the first attempt without manual reload or sign-out.
- **SC-003**: 100% of unauthorized direct chat starts, group additions, and contact requests from unaccepted or blocked users are rejected fail-closed.
- **SC-004**: Opening a conversation with 250 unread messages clears the conversation's unread count to zero in a single operation in under 1 second.
- **SC-005**: Refreshing a sidebar of 50 conversations or rotating/creating a 50-member group completes in under 2 seconds without per-conversation or per-member sequential stalls.
- **SC-006**: 100% of conversation navigation methods (click, keyboard shortcuts, Quick Switcher, notification toast) clear manual unread flags consistently, and 100% of reaction picker dismissals via outside click or `Escape` occur with zero vertical timeline shift.
- **SC-007**: 100% of edited messages display `"Edited"` regardless of grouping position, 100% of timestamp surfaces respect the 12h/24h setting, and 100% of loaded shared media items are reachable from the Vault Inspector.
- **SC-008**: Scrolling a conversation with 300+ loaded messages remains smooth without input lag, and zero stacked global modals can occur via keyboard shortcuts.

## Assumptions

- **Backward Compatibility for Existing Contacts**: Existing mutual contact pairs stored before this change are automatically treated as `accepted` so no existing user loses contacts or active chats.
- **Offline Sending Scope**: Fixing the misleading offline banner copy satisfies Audit #4 directly without introducing a full persistent offline outbox queue (which remains a separate future roadmap item).
- **Shared Media Scope**: Vault Inspector shared media continues to display verified attachments from loaded conversation history, with an expand control removing the silent 12-item ceiling; server-wide historical media indexing is out of scope for this remediation pass.
- **Minimal-Change Discipline**: Remediation fixes reuse existing patterns, helpers, and layout structures wherever possible, prioritizing code deletion and deduplication over adding new abstractions or dependencies.
- **Security Verification Gate**: In compliance with the Bloop Constitution (Principle V), every fix touching authentication, Quick Lock, contact access control, blocking, or read-receipt authorization includes automated negative/adversarial tests verifying fail-closed rejection.
