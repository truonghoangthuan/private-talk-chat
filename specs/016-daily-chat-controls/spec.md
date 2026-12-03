# Feature Specification: Daily Chat Controls & Privacy Polish

**Feature Branch**: `016-daily-chat-controls`

**Created**: 2026-12-03

**Status**: Draft

**Input**: User description: "I want the feature following: 1. Search filters — narrow search by sender (from:), type (has:file, has:media, has:link), or date. 2. Disappearing messages — per-chat auto-delete timer (1h, 24h, 7d). 3. Quote-selected reply — highlight one sentence in a long message to quote only that part. 4. Spoiler media — blur sent photos/videos until clicked; re-blurs on focus loss (matches ||text||). 5. Custom quick emoji — change the empty-composer 👍 per chat (and/or the 6 hover reaction emojis)."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Filtered Local Message Search (`from:`, `has:`, and Date) (Priority: P1)

A user hunting for a specific file, link, or decision inside a long conversation or across all chats narrows search results by sender (`from:`), attachment or content type (`has:file`, `has:media`, `has:link`), or calendar date (`on:`, `after:`, `before:`)—either by typing compact filter tokens or toggling quick filter controls—without ever exposing search terms or filter criteria outside their own device.

**Why this priority**: As daily chat history grows, plain keyword search returns too many matches; structured local filters cut lookup time to seconds while keeping full zero-knowledge privacy.

**Independent Test**: Populate two conversations with messages from two senders across multiple days containing a PDF file, an image, a web URL, and plain text; open in-conversation search and filter by `from:@alice has:file`, verifying only Alice's PDF message matches; open global search and filter by `has:link after:2026-12-01` with no keyword text, verifying only verified link messages on or after that date match; verify zero network requests carry search terms or filters and removed/unverified messages never appear.

**Acceptance Scenarios**:

1. **Given** an unlocked user opens in-conversation search or global search, **When** the user enters filter tokens (`from:<sender>`, `has:file`, `has:media`, `has:link`, `on:YYYY-MM-DD`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`) or activates the corresponding quick filter controls—alone or combined with free-text keywords, **Then** only cryptographically verified, non-removed, non-expired messages matching every active filter and keyword are returned.
2. **Given** a user filters by `from:<sender>`, **When** matching senders across conversations, **Then** the filter matches the sender's username, original display name, and any private local contact nickname assigned by the user, as well as `from:me` for the user's own messages.
3. **Given** matching messages contain `||spoiler||` spans or spoiler media, **When** search results display previews and snippets, **Then** hidden spoiler content stays masked (`[Spoiler]` / `[Spoiler photo]` / `[Spoiler video]`) and zero search terms, sender names, or filter criteria are transmitted to the server.

---

### User Story 2 - Per-Chat Disappearing Messages (`1h`, `24h`, `7d`) (Priority: P1)

A privacy-conscious user enables an auto-delete timer (`1 hour`, `24 hours`, or `7 days`) on a direct chat, group chat, or personal `Note to Self` space so new messages sent in that conversation automatically expire and vanish permanently across all participants once the timer elapses.

**Why this priority**: Ephemeral messaging is a foundational expectation for a private daily chat application, letting users share temporary details without manual cleanup.

**Independent Test**: Enable a `1 hour` disappearing timer in a direct chat between User A and User B; verify both participants see a persistent timer indicator in the chat header and sidebar plus a timeline change notice; verify pre-existing older messages remain untouched while new text and media messages sent after enabling display an expiration indicator and permanently disappear from timelines, pinned banners, search, bookmarks, shared items, and storage once their expiration time passes (including when a client reconnects or unlocks after expiry).

**Acceptance Scenarios**:

1. **Given** an authenticated user in a direct chat, `Note to Self`, or as the host of a group chat, **When** the user sets the conversation's disappearing-message timer to `Off`, `1 hour`, `24 hours`, or `7 days`, **Then** the updated setting syncs immediately to all conversation members, displays a visible timer badge in the chat header and sidebar whenever active, and records a clear timeline notice announcing who changed the timer and to what duration.
2. **Given** a conversation has an active disappearing-message timer, **When** any participant sends a new message (text, attachment, link preview, or poll), **Then** the message carries an authenticated expiration deadline derived from the active timer while messages sent prior to the timer change keep their original lifetime (or remain permanent if sent while `Off`).
3. **Given** a disappearing message reaches its expiration deadline (while the app is open, locked, or offline and later reopened), **When** expiration occurs, **Then** the message and any associated encrypted attachment are permanently purged from active timelines, server storage, in-memory media caches, local search indexes, pinned banners, Vault Inspector shared lists, and saved bookmarks, and any reply pointing to it displays `"Expired message"` with zero leftover plaintext.
4. **Given** a non-host member views a group conversation, **When** inspecting disappearing-message settings, **Then** the member can view the active timer setting but cannot alter it, and any unauthorized attempt to change the timer or strip a message's expiration metadata is rejected fail-closed.

---

### User Story 3 - Quote-Selected-Text Reply (Priority: P1)

A user replying to a multi-sentence or multi-topic message highlights just the specific sentence or phrase they want to address and clicks `"Quote & Reply"`, attaching a focused excerpt to the reply instead of quoting the whole message.

**Why this priority**: Replying to one point inside a long message without quoting an entire wall of text removes constant daily ambiguity in active conversations.

**Independent Test**: Open a conversation containing a verified 4-sentence message; highlight only the second sentence and click `"Quote & Reply"`; verify the composer reply banner shows only that highlighted excerpt and focuses the input; send the reply and verify both sender and recipient see the focused quoted excerpt inside the reply preview with working Jump-to-Message navigation; remove the original message and verify the reply preview degrades to `"Message removed"` without retaining deleted text.

**Acceptance Scenarios**:

1. **Given** a user highlights non-empty text inside a single verified, non-removed message bubble in the timeline, **When** the selection is active, **Then** a compact `"Quote & Reply"` action appears near the selection (and in the message context menu) without interfering with normal text copying.
2. **Given** the user activates `"Quote & Reply"`, **When** the reply is composed and sent, **Then** the trimmed selected excerpt (capped at 300 characters) is sealed inside the end-to-end encrypted, cryptographically signed message payload alongside the parent message reference, and recipients see the quoted excerpt with clickable navigation back to the original message.
3. **Given** a quoted reply references a message that is later removed, expires, or fails cryptographic verification—or originates from a tampered or cross-conversation reply payload, **When** rendered, **Then** removed/expired targets degrade cleanly to `"Message removed"` / `"Expired message"` without showing stale quoted content, and tampered/cross-conversation replies fail closed.

---

### User Story 4 - Spoiler Media Attachments (Blur Until Clicked) (Priority: P2)

A user sending a sensitive screenshot, photo, or video toggles `"Spoiler"` on that staged attachment before sending so it arrives heavily blurred in the timeline, Vault Inspector, and lightbox until a viewer intentionally clicks to reveal it—and automatically re-blurs upon window focus loss, session lock, or switching conversations.

**Why this priority**: Extends Bloop's existing `||text||` spoiler protection to visual attachments, preventing shoulder-surfing or screen-share exposure of private photos and screenshots during daily chat.

**Independent Test**: Stage two images in the composer, mark only the first image as a spoiler, and send both; verify the first image renders behind a heavy blur overlay labeled `"Spoiler · Click to view"` while the second renders normally and sidebar/notification previews label the spoiler item as `[Spoiler photo]`; click the blurred image to reveal it, click outside the app window to trigger focus loss, refocus the window, and verify the image automatically re-blurs; forward the spoiler image to another chat and verify it arrives blurred there too.

**Acceptance Scenarios**:

1. **Given** a user stages one or more image or video attachments in the composer, **When** the user toggles the `"Spoiler"` control on any staged image or video and sends it, **Then** the spoiler flag is sealed inside the end-to-end encrypted, cryptographically signed message payload so the server never learns whether an attachment is a spoiler.
2. **Given** a verified message contains a spoiler image or video, **When** rendered in the chat timeline, Vault Inspector shared media grid, or full-screen lightbox gallery, **Then** the media appears heavily blurred and unrecognizable behind a `"Spoiler · Click to view"` overlay until the viewer explicitly clicks or activates it via keyboard, with a control to hide it again.
3. **Given** a viewer has revealed one or more spoiler media items, **When** the window loses focus, the session locks, or the user switches conversations, **Then** all revealed spoiler media items immediately return to their blurred state, and decrypted spoiler bytes remain exclusively in volatile memory with zero unencrypted temporary files written to disk.
4. **Given** a spoiler media message appears in a sidebar preview, reply quote, pinned banner, search hit, bookmark preview, or desktop notification, **When** those secondary surfaces render, **Then** the item displays `[Spoiler photo]` or `[Spoiler video]` without exposing thumbnails or sensitive previews; forwarding a verified spoiler attachment preserves its spoiler state in the destination conversation.

---

### User Story 5 - Custom Quick-Send Emoji & Custom Hover Reaction Bar (Priority: P2)

A user personalizes the empty-composer quick-send button (default `👍`) with a different emoji per conversation and optionally customizes the 6 default quick-reaction emojis on the message hover bar using the bundled offline emoji catalog, keeping all preferences private and local to their profile.

**Why this priority**: One-click acknowledgments and hover reactions are among the most repeated daily actions; tailoring them per chat and personal habit saves friction every day with minimal complexity.

**Independent Test**: Right-click the empty-composer `👍` button in Conversation A, choose `❤️` from the offline emoji picker, and verify Conversation A's empty-composer button displays `❤️` while Conversation B still shows `👍`; click `❤️` in Conversation A and confirm an encrypted `❤️` message sends immediately; customize slot 1 of the 6 hover reaction emojis to `🚀`, hover any verified message, verify `🚀` appears in the quick reaction bar and applies a verified encrypted reaction in one click; reset both to defaults and verify `👍` and the standard 6 reactions return.

**Acceptance Scenarios**:

1. **Given** an open conversation with an empty composer and no staged attachments, **When** the user invokes the customize action on the quick-send button (or via conversation options) and selects any single emoji from the bundled offline catalog, **Then** that conversation's quick-send button updates immediately to the selected emoji and sends that emoji as a normal end-to-end encrypted message on click (with a one-click reset back to `👍`).
2. **Given** an authenticated user customizes their 6 quick-reaction hover slots (via Settings or the reaction bar customize control), **When** the user replaces any slot with an emoji from the bundled offline catalog, **Then** the message hover reaction bar across all conversations updates immediately without duplicate slots (and offers a one-click `"Reset to defaults"` action).
3. **Given** custom quick-send emojis or custom hover reaction emojis are configured, **When** saved or when switching accounts/local profiles, **Then** preferences persist strictly inside the current user's local protected profile storage, never transmit to the server, make zero external network requests, and never leak between different user accounts or local profiles.

---

### Edge Cases

- **Malformed or conflicting search filters**: Invalid dates (such as `after:2026-99-99`), unknown `has:` qualifiers, or inverted date ranges (`after:` later than `before:`) must never crash search; invalid tokens show a concise inline hint or treat gracefully, and inverted ranges cleanly return zero matches.
- **Unresolved `from:` sender filter**: Filtering by `from:nobody` where no participant matches returns zero results immediately without leaking queries or throwing errors.
- **Disappearing timer changes while offline or with queued outbox messages**: Queued messages waiting in the offline outbox adopt the conversation's active disappearing timer upon actual send/creation rather than expiring silently before transmission; attempting to change a conversation's timer while offline fails clearly with an actionable message rather than showing a false active badge.
- **Disappearing messages pinned, bookmarked, edited, or open in lightbox**: Editing a disappearing message preserves its original expiration deadline rather than extending it; when a disappearing message expires while currently pinned, bookmarked, or open in the full-screen lightbox, it is removed from the pin banner, bookmarks list, and lightbox immediately (advancing or closing the lightbox cleanly if no verified media remains).
- **Group key rotation & disappearing settings**: When a group member is removed or leaves (advancing the group encryption epoch), the active disappearing timer continues to apply to new messages under the new epoch and removed members never receive subsequent timer notices or messages.
- **Multi-bubble text selection vs quote-selected reply**: Dragging a text selection across two different message bubbles, selecting only whitespace, or selecting text inside a removed or verification-failed message must never show `"Quote & Reply"`.
- **Quoting text overlapping a `||spoiler||` span**: Selecting text inside a masked spoiler is blocked; if a user reveals a spoiler and selects text overlapping that spoiler span, the quoted preview masks the spoiler text as `[Spoiler]` so secret text is never exposed in clear reply previews or notifications.
- **Spoiler toggle on general non-media files**: Staging a non-media document (such as a PDF or ZIP) alongside an image offers the `"Spoiler"` toggle only on eligible inline media (images and videos), never misleadingly on non-previewed document cards.
- **Spoiler media in multi-file batch**: Toggling `"Spoiler"` on individual items within a multi-file attachment batch preserves each item's independent spoiler setting when queued and delivered sequentially (including through the offline outbox).
- **Duplicate emojis in custom 6-reaction bar**: Picking an emoji that already occupies another slot in the 6-item hover reaction bar swaps or prevents duplicates so all 6 quick-reaction buttons remain distinct.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST support filtering both in-conversation search and global cross-conversation search by sender (`from:<query>` and `from:me`), content type (`has:file`, `has:media`, `has:link`), and local calendar date (`on:YYYY-MM-DD`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`), via both typed query tokens and clickable quick filter controls.
- **FR-002**: System MUST allow search filters to be combined with each other and with free-text keywords, or executed with zero free-text keywords, evaluating strictly locally over cryptographically verified, non-removed, non-expired messages with zero filter or query data transmitted to the server.
- **FR-003**: System MUST match `from:` search filters against each participant's canonical username, original display name, and the current user's private local contact nickname, while keeping any spoiler spans inside search snippets masked as `[Spoiler]`.
- **FR-004**: System MUST allow setting a per-conversation disappearing-message timer (`Off`, `1 hour`, `24 hours`, `7 days`; default `Off`) by either participant in a direct chat, by the user in `Note to Self`, and exclusively by the group host in group conversations, rejecting unauthorized timer changes fail-closed.
- **FR-005**: System MUST display a persistent disappearing-timer indicator in the conversation header and sidebar whenever a conversation's timer is active, post a clear timeline notice whenever the timer changes, and apply timer changes strictly to new messages sent after the change without retroactively deleting prior messages.
- **FR-006**: System MUST bind each disappearing message's expiration deadline into authenticated message metadata so expiration cannot be silently stripped without failing closed, display a remaining-time indicator on expiring messages, and permanently purge expired messages and their attachments from server storage, active timelines, in-memory caches, local search indexes, pinned banners, Vault Inspector shared lists, and saved bookmarks as soon as expiration elapses (including immediately upon app reopen or session unlock if elapsed while offline/locked).
- **FR-007**: System MUST surface a `"Quote & Reply"` action whenever a user selects non-empty text inside a single verified, non-removed message bubble (excluding multi-bubble selections, whitespace-only selections, unverified/removed messages, and masked spoiler spans).
- **FR-008**: System MUST cap quoted excerpts at 300 characters, seal the quoted excerpt inside the end-to-end encrypted, cryptographically signed message payload alongside the authenticated parent message reference, mask any spoiler content overlapping the quoted text as `[Spoiler]`, and render the excerpt in the reply preview with one-click navigation to the original message.
- **FR-009**: System MUST degrade reply previews pointing to removed or expired messages to `"Message removed"` or `"Expired message"` without displaying retained quoted text, and MUST continue rejecting tampered, self-referential, or cross-conversation reply bindings fail-closed.
- **FR-010**: System MUST provide a per-item `"Spoiler"` toggle on every staged image and video attachment in the composer (supporting single sends, multi-file batches, and offline outbox queuing), sealing the spoiler flag inside the end-to-end encrypted, cryptographically signed message payload.
- **FR-011**: System MUST render verified spoiler image and video attachments heavily blurred behind a `"Spoiler · Click to view"` overlay in the timeline, Vault Inspector shared media grid, and full-screen lightbox gallery until explicitly revealed by click or keyboard activation, with a control to re-hide in place and automatic re-blur across all revealed spoiler media upon window focus loss, session lock, or conversation switch.
- **FR-012**: System MUST mask spoiler media across all secondary surfaces (sidebar previews, reply quotes, pinned banners, search hits, bookmark previews, and desktop notifications) as `[Spoiler photo]` or `[Spoiler video]`, keep decrypted spoiler media strictly in volatile memory with zero unencrypted temporary files on disk, fail closed on verification failure, and preserve the spoiler flag when forwarding verified spoiler media.
- **FR-013**: System MUST allow users to customize the empty-composer quick-send emoji independently per conversation (default `👍`) and customize the 6 quick-reaction hover bar slots globally using any valid single emoji from the bundled offline catalog, preventing duplicate slots in the 6-emoji bar and providing one-click reset to defaults for both.
- **FR-014**: System MUST persist per-chat quick-send emojis and custom hover reaction emojis strictly within the current user's local protected profile storage—making zero external network requests, transmitting zero preference data to the server, isolating preferences per user account and local profile, and applying standard end-to-end encryption and fail-closed verification whenever customized emojis are sent or reacted with.
- **FR-015**: All five capabilities MUST preserve zero-leakage logging (never recording search queries, filter terms, quoted excerpts, expiring message contents, or attachment filenames/bytes in logs or errors) and remain fully protected behind session lock and the focus-loss privacy blur shield.

### Key Entities *(include if feature involves data)*

- **Local Search Filter Set**: Structured client-only query criteria combining optional free-text terms with sender (`from:`), content-type (`has:file`, `has:media`, `has:link`), and local date-bound (`on:`, `after:`, `before:`) predicates evaluated solely against locally decrypted verified messages.
- **Conversation Disappearing Timer**: Per-conversation retention setting (`off`, `1h`, `24h`, `7d`) with update author and timestamp, controlling the authenticated expiration deadline attached to newly sent messages.
- **Expiring Message Record**: A verified message carrying an authenticated expiration timestamp after which both its encrypted payload and any encrypted attachment are permanently purged from local and remote state.
- **Quoted Reply Excerpt**: An optional, trimmed text selection (up to 300 characters) taken from a single verified parent message and sealed inside the reply's end-to-end encrypted payload alongside the parent message reference.
- **Spoiler Media Flag**: An authenticated per-attachment indicator inside an encrypted message payload signaling that an inline image or video defaults to a heavily blurred hidden state with transient per-view reveal state that resets on focus loss, lock, or conversation switch.
- **Personal Emoji Quick-Action Preferences**: Local per-profile settings storing a conversation-to-emoji mapping for the empty-composer quick-send button and an ordered list of 6 distinct quick-reaction emojis for the message hover bar.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can locate a specific historical file, link, or sender's message across 2,000+ decrypted messages using search filters in under 1 second, with 0 search terms or filter criteria ever transmitted over the network.
- **SC-002**: 100% of disappearing messages sent under an active `1h`, `24h`, or `7d` timer vanish automatically from all active views, caches, pins, bookmarks, search results, and server storage within 60 seconds of reaching expiration (or immediately upon reopen/unlock if expired while closed), while 100% of pre-existing messages sent before the timer was enabled remain intact.
- **SC-003**: 100% of unauthorized disappearing-timer changes by non-host group members and 100% of tampered expiration, quoted-excerpt, or spoiler-media payloads are rejected fail-closed.
- **SC-004**: Users can highlight a sentence in a long message and initiate a `"Quote & Reply"` in 1 click after selection (under 2 seconds), and 100% of removed or expired parent messages clear their quoted excerpt across reply previews without retaining stale plaintext.
- **SC-005**: 100% of spoiler photos and videos render obscured across timelines, shared media grids, lightboxes, previews, and notifications until explicitly activated, re-blur within 100 milliseconds on window focus loss or session lock, and leave 0 unencrypted temporary files on disk.
- **SC-006**: Users can change a conversation's quick-send emoji or replace any of the 6 hover reaction slots in under 5 seconds completely offline (0 external network calls), with immediate UI updates and 100% isolation between different local accounts and profiles.

## Assumptions

- **Disappearing Message Permissions**: In direct chats either participant may set or change the disappearing timer, and in `Note to Self` the owner controls it; in group conversations, changing the disappearing timer is restricted to the group host to uphold least privilege for retention-impacting settings.
- **Disappearing Message Countdown Anchor**: Expiration counts down from message creation/send time (rather than per-recipient read time) so expiration remains deterministic across multi-member groups and works reliably even when participants disable read receipts.
- **Disappearing Timer Scope**: Supported presets are `Off`, `1 hour`, `24 hours`, and `7 days`; custom arbitrary durations and per-message one-off timers are out of scope to keep the interface simple and predictable. Timeline notices announcing timer changes persist in conversation history so participants retain visibility into when retention rules changed.
- **Search Date Semantics**: Date filters (`on:`, `after:`, `before:`) interpret `YYYY-MM-DD` dates in the user's local timezone with inclusive boundaries (`after:` includes the specified day and later; `before:` includes the specified day and earlier).
- **Quote Excerpt Length**: Quoted text excerpts are capped at 300 characters after trimming to keep timeline reply bubbles compact and readable while still fitting a full sentence or short paragraph.
- **Spoiler Media Scope**: Inline spoiler blur applies to visual media attachments (images and videos) that render inline previews; general document/archive files already display only a closed file card without content previews and therefore do not need a visual blur overlay.
- **Local-Only Quick Emoji Scope**: Per-chat quick-send emojis and the 6 custom hover reaction slots are personal local UI shortcuts rather than shared conversation metadata; keeping them strictly local avoids server metadata leakage and eliminates multi-party conflict over a shared chat emoji.
