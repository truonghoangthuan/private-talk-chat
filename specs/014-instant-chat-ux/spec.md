# Feature Specification: Instant Chat UX & Rich Conversation Context

**Feature Branch**: `014-instant-chat-ux`

**Created**: 2026-11-30

**Status**: Draft

**Input**: User description: "I want the features below: 1. Sent indicator + double-click reply + quick reaction send 2. Top pinned-message bar 3. Formatting toolbar + jumbo emoji 4. Sender-fetched E2EE link previews 5. Group avatars + topic 6. 'Last active' timestamp + status expiry"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Delivery Confirmation, Double-Click Reply & Quick Reaction Send (Priority: P1)

A daily chat user sends messages, replies to specific bubbles, and acknowledges teammates or friends at full speed: every outgoing message clearly transitions from `Sending...` to `Sent` before `Seen`, double-clicking any message bubble immediately opens a reply to it, and an empty composer offers a one-click thumbs-up (`👍`) send button for instant acknowledgment.

**Why this priority**: Unclear message delivery (especially when recipients disable read receipts) erodes trust in instant chat, while menu-hunting to reply or type a quick thumbs-up slows down dozens of interactions per day compared to mainstream messengers.

**Independent Test**: Send a message in a direct chat where the recipient has not yet read it (or has disabled read receipts) and verify a clear `Sent` confirmation indicator appears as soon as delivery succeeds and transitions to `Seen` once read; double-click an incoming verified message bubble and confirm the reply banner opens for that message with focus in the composer (while double-clicking a link or button inside a bubble does not trigger reply); with an empty composer, click the quick reaction send button and confirm an encrypted `👍` message sends immediately.

**Acceptance Scenarios**:

1. **Given** a user sends a message in any conversation, **When** the message finishes transmitting and persists to the conversation, **Then** the message metadata displays a distinct `Sent` indicator (replacing `Sending...` or `Queued`), which remains visible even if recipients disable read receipts and updates to `Seen` once one or more recipients view the message.
2. **Given** a verified, non-removed message in the timeline, **When** the user double-clicks the message bubble body (outside links, buttons, media controls, reaction pills, poll options, or active text selection), **Then** the composer attaches that message as the active reply target and focuses the text input.
3. **Given** the message composer contains no text and no staged attachments, **When** the user clicks the quick-reaction button (`👍`), **Then** an end-to-end encrypted `👍` message is sent immediately (preserving any active reply target and queuing in the offline outbox if disconnected); as soon as text or attachments are present, the primary button switches back to the standard Send action.

---

### User Story 2 - Top Pinned-Message Bar in Conversations (Priority: P1)

A user opening a direct or group conversation immediately sees the active pinned message in a slim banner right below the conversation header—without opening the side inspector—and clicks it to jump straight to that message in history or cycle through multiple pins.

**Why this priority**: Pinned messages exist to keep critical links, addresses, and team announcements visible; hiding them exclusively behind a closed side panel defeats their daily purpose.

**Independent Test**: Pin three verified messages in a conversation with over 60 messages while keeping the side inspector closed; verify a compact pinned bar appears directly beneath the conversation header showing the newest pin's sender, preview text, and `1 of 3` counter; click the bar repeatedly to jump to each pinned message in sequence across history; unpin or remove all pinned messages and verify the bar disappears automatically.

**Acceptance Scenarios**:

1. **Given** an open conversation has one or more verified, non-removed pinned messages, **When** the user views the conversation, **Then** a single-line pinned banner appears directly below the conversation header displaying the active pin's sender name, a concise content or attachment preview, a multi-pin position indicator when more than one pin exists, and a quick button to open the full Pinned Messages view.
2. **Given** the top pinned-message banner is visible, **When** the user clicks the banner, **Then** the timeline navigates to and highlights that pinned message (loading historical context if needed) and advances the banner to the next pinned message on subsequent clicks.
3. **Given** a pinned message is unpinned, removed by its sender, or fails cryptographic verification, **When** the conversation state updates, **Then** that message is immediately excluded from the top pinned-message bar, and the bar hides completely when zero valid pinned messages remain.

---

### User Story 3 - Visible Formatting Toolbar & Expressive Jumbo Emojis (Priority: P1)

A user composing an update highlights text and clicks visible formatting controls (`Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, `Quote`) without memorizing syntax shortcuts, while standalone 1-to-3 emoji messages render at an enlarged expressive size in the timeline.

**Why this priority**: Casual and business chat users expect discoverable rich-text controls like Microsoft Teams and expressive oversized emoji replies like Facebook Messenger.

**Independent Test**: Open the composer formatting bar, apply Bold, Italic, Strikethrough, Inline Code, Code Block, and Quote both to highlighted text and at an empty cursor, and verify the sent message renders each style accurately; then send messages containing 1 emoji, 3 emojis (including a skin-tone or multi-part family emoji), 4 emojis, and 1 emoji plus a word, verifying only the 1-to-3 emoji-only messages display at enlarged jumbo size.

**Acceptance Scenarios**:

1. **Given** a user is composing a message, **When** the user clicks any formatting control (`Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, or `Quote`), **Then** the corresponding formatting markers wrap the current text selection (or insert at the cursor with the caret placed inside) while keeping keyboard focus in the composer.
2. **Given** a verified message contains only 1 to 3 visible emojis (ignoring surrounding whitespace) and no words, numbers, links, or code blocks, **When** the message renders in the timeline, **Then** the emojis display at an enlarged jumbo visual scale; messages with 4 or more emojis or any non-emoji characters render at normal message text size.

---

### User Story 4 - Privacy-Safe End-to-End Encrypted Link Previews (Priority: P2)

A user pasting or typing a public web link in the composer sees a dismissible preview card (website name, title, and short summary) generated locally on the sender's device before sending; once sent, the preview metadata travels inside the end-to-end encrypted message so recipients see rich link context without exposing URLs to the chat server or leaking recipient IP addresses to external websites.

**Why this priority**: Raw URLs make busy chats hard to scan, yet conventional server-generated or recipient-fetched previews break end-to-end privacy guarantees.

**Independent Test**: Paste a public webpage link into the composer and verify a compact preview card appears before sending; dismiss the preview on a first draft and verify the sent message contains only the link text with no card; paste the link again in a second message, leave the preview attached, send it, and verify the recipient sees the verified preview card with zero outbound network requests from the recipient's device; disable link previews in Settings and verify typing links no longer fetches metadata.

**Acceptance Scenarios**:

1. **Given** composer link previews are enabled in Settings (default on) and the user enters a message containing one or more public web links, **When** the sender's device retrieves public page metadata for the first eligible link, **Then** a compact preview card showing site name, title, and short description appears in the composer with a close button to dismiss it before sending.
2. **Given** a sender sends a message with an attached link preview, **When** the message is transmitted and read by conversation members, **Then** the preview metadata is end-to-end encrypted and signed inside the message payload, the server never receives plaintext URLs or preview text, and recipient devices render the preview card strictly from verified decrypted data without contacting the external website.
3. **Given** a message envelope fails cryptographic verification or is removed, **When** the timeline renders, **Then** no link preview card is shown and the message fails closed with the standard verification warning; editing a message updates or removes its encrypted preview to match the edited text.
4. **Given** a user enters a link pointing to a local, loopback, or private network address, an unsupported scheme, or an unreachable page—or disables `"Generate link previews when composing"` in Settings, **When** composing or sending, **Then** no unsafe request is made and message sending proceeds without delay or error.

---

### User Story 5 - Group Avatars & Encrypted Group Topics (Priority: P2)

Group conversation members customize their group with a distinct avatar image and an optional short group topic (such as sprint goals, meeting links, or room rules) so users with many active groups can identify rooms instantly in the sidebar and see room context at the top of the chat.

**Why this priority**: Generic group icons make five or more active groups look identical in the sidebar, and teams/friends need a persistent one-line topic without burning a pinned message slot.

**Independent Test**: Create or open a group conversation, upload a custom group avatar image and set a group topic (`"Q4 Launch Room — daily sync at 10:00"`), and verify all group members immediately see the custom avatar in the sidebar, quick switcher, chat header, and group settings drawer alongside the decrypted topic in the header and inspector; remove a group member to trigger key rotation, update the topic, and verify remaining members see the updated topic while the removed member cannot access it.

**Acceptance Scenarios**:

1. **Given** a user creates a group or opens Group Settings as an active group member, **When** the user uploads or replaces a valid group avatar image (PNG, JPG, or WEBP up to 5 MB) or removes an existing avatar, **Then** the group avatar updates in real time across the sidebar, quick switcher, conversation header, Vault Inspector, and Group Settings for all members, falling back to the default group icon when unset.
2. **Given** an active group member sets, edits, or clears a group topic (0 to 160 characters) in Group Settings, **When** the change is saved, **Then** the topic is end-to-end encrypted and signed under the group's current encryption epoch so the server never stores plaintext topic text, and verified group members see the topic in the conversation header subtitle and group inspector.
3. **Given** a group topic payload fails cryptographic signature or decryption verification, **When** a member views the conversation, **Then** the unverified topic text is suppressed fail-closed rather than displaying untrusted content.

---

### User Story 6 - "Last Active" Relative Timestamp & Auto-Expiring Status Notes (Priority: P2)

A user checking a colleague's or friend's chat sees `"Active 12m ago"` instead of an unhelpful `"Offline"` label when both permit activity sharing, and can set temporary status notes (`"In a meeting"` for `1 hour` or `Today`) that clear automatically on schedule.

**Why this priority**: Knowing whether an offline contact stepped away two minutes ago or two days ago shapes daily messaging expectations, and auto-expiring statuses prevent `"At lunch"` notes from lingering all week.

**Independent Test**: Have Contact A disconnect while `"Share last active time"` is enabled and verify Contact B sees `"Active just now"` progressing to `"Active 5m ago"` in the direct chat header and contact list; have Contact A disable `"Share last active time"` and verify Contact B sees plain `"Offline"` instead; set Contact B's status to `Busy` with note `"Client call"` and expiry `30 minutes`, advance past expiry, and verify Contact B's note clears and availability returns to `Available` automatically for both Contact B and peers.

**Acceptance Scenarios**:

1. **Given** an offline mutual contact or shared-group peer has `"Share last active time"` enabled (default on), **When** a user views that peer in a direct chat header, sidebar contact list, or group member list, **Then** a relative last-active label (such as `Active just now`, `Active 15m ago`, `Active 3h ago`, or `Active Nov 28`) displays alongside their offline state.
2. **Given** a user disables `"Share last active time"` in Settings, **When** the user disconnects or remains offline, **Then** the user's last-active timestamp is hidden/withheld and peers see only `Offline`.
3. **Given** an authenticated user sets an availability status or status note in the status dock, **When** the user selects an expiration preset (`30 minutes`, `1 hour`, `4 hours`, `Today`, or `Don't clear`), **Then** the remaining expiry window is shown in the user's status popover and, once the expiration timestamp elapses (including upon session unlock or app relaunch if elapsed while closed), the status note automatically clears and temporary non-default availability reverts to `Available`.

---

### Edge Cases

- **Read receipts disabled by recipient**: When a recipient disables sending read receipts, the sender's message still transitions from `Sending...` to `Sent` immediately upon server persistence instead of appearing blank or stuck.
- **Double-click on interactive bubble elements**: Double-clicking a hyperlink, code-copy button, file save button, media viewer, poll option, reaction pill, edit input, or while highlighting text for copy MUST NOT accidentally trigger reply mode.
- **Complex Unicode emojis**: Multi-codepoint emojis (skin-tone modifiers, gender variants, flag sequences, keycaps, and family sequences) MUST be counted as single visible emojis when evaluating the 1-to-3 jumbo emoji rule.
- **Hostile, private, or slow link preview URLs**: Links targeting loopback (`localhost`, `127.0.0.1`, `::1`), private LAN ranges, link-local metadata addresses, non-web schemes, oversized responses, or non-webpage binary downloads MUST be rejected before or during sender fetch with a strict timeout (at most 3 seconds) without stalling message composition or leaking local network state.
- **Pinned message lifecycle collisions**: If the currently previewed pin in the top bar is removed or fails verification while other valid pins remain, the banner immediately shifts to the next valid pin without leaving a broken jump target.
- **Group key rotation & topic confidentiality**: When a member leaves or is removed from a group (advancing the group encryption epoch), subsequent topic updates use the new epoch key, and any existing topic is re-encrypted under the new epoch when group settings are updated so removed members have zero visibility into new group topics.
- **Session lock & focus-loss privacy**: Top pinned banners, link preview cards, group topics, and status popovers remain fully covered by the focus-loss privacy blur shield and inaccessible while the session is locked.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST display a `Sent` delivery state on the sender's own verified, non-removed messages once persisted to the conversation, distinct from `Sending...`, `Queued`, `Failed`, and `Seen`.
- **FR-002**: System MUST replace the `Sent` indicator with existing `Seen` receipt indicators as soon as at least one recipient marks the message seen, while keeping `Sent` visible indefinitely if unread or if recipients disable read receipts.
- **FR-003**: Users MUST be able to double-click the body of any verified, non-removed message bubble to set it as the composer's active reply target and focus the composer input, excluding double-clicks on interactive controls or active text selections.
- **FR-004**: When the composer text input is empty and zero attachments are staged, the composer MUST provide a one-click quick-reaction send button (`👍`) that transmits an end-to-end encrypted `👍` message (honoring active reply context and offline queuing).
- **FR-005**: Conversations with at least one verified, non-removed pinned message MUST display a compact top pinned-message banner directly beneath the conversation header showing sender name, content/attachment summary, pin position (`N of M` when multiple pins exist), and an action to open the full Pinned Messages list.
- **FR-006**: Clicking the top pinned-message banner MUST navigate the timeline to the displayed pinned message (fetching surrounding history if not currently loaded) and cycle the banner to the next valid pinned message when multiple pins exist.
- **FR-007**: System MUST immediately omit unpinned, removed, or verification-failed messages from the top pinned-message banner and hide the banner when zero valid pins remain.
- **FR-008**: Message composer MUST provide a visible formatting toolbar (toggleable or inline) supporting `Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, and `Quote` transformations on selected text or cursor position without losing input focus.
- **FR-009**: Timeline MUST render verified messages containing solely 1 to 3 visible emojis (ignoring whitespace, with no other text, links, or code) at an enlarged jumbo display size, while rendering 4 or more emojis or mixed text at standard body size.
- **FR-010**: When `"Generate link previews when composing"` is enabled in Settings, entering a public web link (`http://` or `https://`) in the composer MUST fetch webpage title, short description, and site/domain name locally on the sender's device and show a dismissible pre-send preview card.
- **FR-011**: Sender-side link preview fetching MUST reject non-web schemes and loopback, link-local, or private network addresses, omit cookies/credentials, cap download size and duration (at most 3 seconds), and fail silently without blocking message sending.
- **FR-012**: Link preview metadata (URL, title, optional description, optional site name; text-only with no remote preview image hotlinking) MUST be sealed inside the end-to-end encrypted, cryptographically signed message payload so zero plaintext URLs or preview contents reach the server.
- **FR-013**: Recipient devices MUST render link preview cards exclusively from verified decrypted message payloads without issuing any automatic network request to the previewed URL; tampered or unverified messages MUST fail closed without rendering any preview card.
- **FR-014**: Users MUST be able to dismiss a link preview card per draft before sending and toggle `"Generate link previews when composing"` on or off in Settings (persisted locally per user profile).
- **FR-015**: Editing a message MUST re-evaluate or clear its encrypted link preview metadata so edited messages never retain stale previews for removed URLs.
- **FR-016**: Active group members MUST be able to upload, replace, or remove a group avatar image (PNG, JPG, or WEBP up to 5 MB) during group creation or in Group Settings, displayed across the sidebar, quick switcher, conversation header, Vault Inspector, and Group Settings.
- **FR-017**: Active group members MUST be able to set, update, or clear a group topic (up to 160 characters) in Group Settings, displayed in the conversation header and Vault Inspector.
- **FR-018**: Group topics MUST be end-to-end encrypted and signed using the group's encryption key epoch so the server never stores or reads plaintext group topics, and any topic failing cryptographic verification MUST fail closed (hidden with zero unverified plaintext rendered).
- **FR-019**: System MUST record and display a relative `"Last active"` timestamp (e.g., `Active 5m ago`) for offline mutual contacts and shared-group peers across direct chat headers, contact lists, and group member lists when permitted by that peer's privacy preference.
- **FR-020**: Users MUST be able to toggle `"Share last active time"` on or off in Settings (enabled by default); when disabled, peers MUST see only `Offline` without a last-active timestamp when that user is disconnected.
- **FR-021**: Users MUST be able to attach an optional auto-clear expiration (`30 minutes`, `1 hour`, `4 hours`, `Today`, or `Don't clear`) when setting an availability status or status note.
- **FR-022**: Once a configured status expiration timestamp passes, the system MUST automatically clear the expired status note and reset temporary non-default availability back to `Available`, syncing the cleared state to peers on active sessions or immediately upon next session unlock/relaunch.
- **FR-023**: All new features MUST preserve zero-leakage logging (never logging URLs, link preview text, group topics, status notes, or message contents) and remain protected behind session lock and the focus-loss privacy blur shield.

### Key Entities

- **Message Delivery State**: Progression of an outgoing message through `Queued`, `Sending`, `Failed`, `Sent` (persisted to conversation), and `Seen` (acknowledged by one or more recipients).
- **Pinned Banner State**: Ordered list of verified, non-removed pinned messages for a conversation plus the active cycle position displayed beneath the conversation header.
- **Encrypted Link Preview**: Sender-fetched text summary (web address, page title, optional short description, and optional site name) bound inside the signed, end-to-end encrypted message payload.
- **Group Identity Metadata**: Optional group avatar image reference and end-to-end encrypted, epoch-bound group topic (up to 160 characters) associated with a group conversation.
- **Peer Activity & Expiring Presence**: User availability state, optional short status note (up to 60 characters), optional expiration time, privacy-gated last-active timestamp, and last-active sharing preference.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of sent messages display an explicit `Sent` confirmation within 1 second of server persistence, even when all recipients are offline or have disabled read receipts.
- **SC-002**: Users can initiate a reply via double-click or send a quick `👍` acknowledgment in a single interaction (under 1 second, zero context-menu navigation required).
- **SC-003**: Users opening a conversation with pinned messages can see the latest pin immediately upon conversation load (zero extra clicks) and jump to any pinned message in 1 click.
- **SC-004**: 95% of users unfamiliar with markdown syntax can apply bold, italic, code, or quote formatting on their first attempt using the composer toolbar, and 100% of 1-to-3 standalone emoji messages render at jumbo size.
- **SC-005**: Pasting a reachable public web link surfaces a dismissible composer preview within 2 seconds without delaying message submission, while 0 plaintext URLs reach the chat server and 0 automatic requests originate from recipient devices.
- **SC-006**: Users managing 5 or more group chats can visually distinguish groups via custom avatars and view decrypted group topics in the header, with 100% of tampered message previews or group topics rejected fail-closed.
- **SC-007**: Expired status notes clear within 60 seconds of their scheduled expiration on active sessions (or immediately upon unlock/reconnect), and disabling `"Share last active time"` suppresses last-active timestamps for peers 100% of the time.

## Assumptions

- The quick-reaction button in an empty composer sends a standard thumbs-up (`👍`) emoji message rather than introducing per-conversation custom reaction configuration, keeping the daily flow fast and minimal.
- Link preview cards intentionally exclude remote preview images and favicons: displaying verified text metadata (`site name`, `title`, `description`) delivers link clarity while avoiding image-based tracking pixels, large encrypted attachment overhead, and memory bloat.
- `"Generate link previews when composing"` and `"Share last active time"` both default to enabled to match mainstream messenger expectations while offering immediate one-click opt-out in Settings for high-privacy users.
- Any active group member may update the group avatar and group topic, matching Bloop's existing permission model where any active group member may rename the group while member removal remains host-only.
- `"Today"` status expiration clears at `23:59:59` in the user's local timezone on the day it is set.
