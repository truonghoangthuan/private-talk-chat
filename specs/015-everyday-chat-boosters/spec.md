# Feature Specification: Everyday Chat Boosters

**Feature Branch**: `015-everyday-chat-boosters`

**Created**: 2026-12-03

**Status**: Draft

**Input**: User description: "I want to have the feature 1,2,3,4,6" (1: Inline `:emoji:` Shortcode Autocomplete, 2: Spoiler Text `||text||`, 3: Unread `@` Mention & Reply Jump Pill, 4: Note to Self, 6: Local Contact Nicknames)

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Inline `:emoji:` Shortcode Autocomplete (Priority: P1)

A user typing a message wants to add emojis such as 🔥, ✅, or 👍 without taking their hands off the keyboard to open the emoji picker popover. Typing a colon followed by a keyword (`:fire`, `:check`, `:thumbs`) opens an inline suggestion menu right above the composer so the user can select and insert the emoji with a single keystroke.

**Why this priority**: Keyboard-first emoji entry eliminates dozens of mouse interruptions per day during fast daily conversations.

**Independent Test**: Open any conversation composer, type `Ship it :roc`, verify an inline suggestion menu opens showing 🚀 (`rocket`) highlighted, press `Enter` (or `Tab`) and verify `:roc` is replaced with `🚀 ` while keeping the message unsent in the composer; then type `Meet at 12:30 :)` and verify the menu never opens on times or emoticons.

**Acceptance Scenarios**:

1. **Given** focus is in the message composer outside of code formatting, **When** the user types `:` at the start of the input or immediately after whitespace followed by 2 or more shortcode characters (letters, digits, underscores, `+`, or `-`), **Then** an inline autocomplete menu displays up to 8 matching emojis ranked by exact/prefix name match first and keyword match second.
2. **Given** the inline emoji autocomplete menu is open, **When** the user presses `ArrowDown` or `ArrowUp` and then presses `Enter`, `Tab`, or clicks an item, **Then** the `:query` token is replaced with the chosen emoji at the cursor, recent emojis are updated, and pressing `Enter` selects the emoji rather than sending the message.
3. **Given** the inline emoji autocomplete menu is open, **When** the user presses `Escape`, types a space, deletes back past `:`, or has zero catalog matches, **Then** the menu closes immediately without altering or clearing the drafted message text.

---

### User Story 2 - Inline Spoiler Text (`||text||`) (Priority: P1)

A user sharing a one-time passcode, sensitive credential, surprise, or plot detail wraps the text in double vertical bars (`||secret||`) or clicks a `Spoiler` button in the formatting toolbar. In the chat timeline, the spoiler text stays visually obscured until a viewer intentionally clicks it, and hidden spoiler text never leaks in sidebar previews, banners, search snippets, or notifications.

**Why this priority**: Daily private messaging frequently mixes normal conversation with sensitive values that should stay hidden from shoulder-surfing, screen-sharing, and notification popups until explicitly revealed.

**Independent Test**: Highlight a word in the composer, click the `Spoiler` toolbar button to wrap it in `||...||`, and send the message; verify the sent message renders with an obscured spoiler chip in the timeline while the sidebar preview displays `[Spoiler]` instead of the secret word; click the spoiler chip to reveal the text, click outside the app window to trigger focus loss, refocus the window, and verify the spoiler automatically returns to its hidden state.

**Acceptance Scenarios**:

1. **Given** a user is composing or editing a message, **When** the user wraps non-empty text in `||...||` (or clicks the `Spoiler` control in the formatting toolbar), **Then** the sent verified message renders that span visually masked and unreadable by default for both sender and recipients.
2. **Given** a verified message in the timeline contains one or more masked spoiler spans, **When** the user clicks (or activates via keyboard) a specific spoiler span, **Then** only that span reveals its underlying text in place (clicking again re-hides it), without triggering double-click message reply; when the window loses focus, the session locks, or the user switches conversations, all revealed spoilers reset to hidden.
3. **Given** a message contains `||spoiler||` text, **When** that message appears in a sidebar conversation preview, reply quote preview, pinned message banner, search result snippet, bookmark preview, or desktop notification preview, **Then** every spoiler span is replaced with `[Spoiler]` so the hidden text is never exposed outside an explicit timeline reveal.

---

### User Story 3 - Unread `@` Mention & Direct Reply Jump Navigation (Priority: P1)

A user returning to busy group and direct chats immediately spots which conversations have unread `@mentions` or direct replies to their messages via a prominent `@` badge in the sidebar, and clicks a floating `@` jump button inside the conversation to step straight to each personal mention or reply without hunting through hundreds of messages.

**Why this priority**: Missing a direct question or `@mention` in an active group chat is one of the highest-friction daily pain points once unread volume grows.

**Independent Test**: Have another participant send 30 regular messages interspersed with one `@username` mention and one direct reply to the user's earlier message while the user views a different chat; verify the sidebar row displays an `@` badge alongside the unread count; open that conversation, verify a floating `@` jump pill shows `2` items, click it twice to jump to and highlight first the mention and then the reply in chronological order, and verify both the `@` jump pill and sidebar `@` badge disappear once viewed.

**Acceptance Scenarios**:

1. **Given** an authenticated user has unread, cryptographically verified, non-removed messages from other participants that either mention the user (`@username` or `@all`) or directly reply to a message sent by the user, **When** viewing the conversation list in the sidebar, **Then** each affected conversation displays a distinct `@` indicator alongside its unread badge.
2. **Given** an open conversation has one or more unread personal mentions or direct replies, **When** any such message has not yet been scrolled into view and marked read, **Then** a floating `@` jump pill appears above the composer showing the remaining count; activating it scrolls to and highlights the earliest unread mention or reply (loading historical message context if needed) and advances through remaining items on subsequent clicks.
3. **Given** unread personal mentions or direct replies exist, **When** the user views those messages in the timeline or triggers `Mark all as read`, **Then** the `@` jump pill count decrements and disappears at zero, and the sidebar `@` indicator clears immediately.

---

### User Story 4 - Personal `Note to Self` Encrypted Space (Priority: P1)

A user clicks `Note to Self` in the sidebar, contacts list, or quick switcher to open a dedicated personal conversation where they can save scratch notes, links, reminders, code blocks, and encrypted files for themselves—enjoying full message search, pins, drafts, and offline queuing without ever needing another participant.

**Why this priority**: A personal scratchpad is among the most frequently opened daily threads in modern messengers, letting users capture thoughts and files in one familiar place under full end-to-end encryption.

**Independent Test**: Trigger `Note to Self` from the quick switcher (`Ctrl+K`) or sidebar on an account that has never used it; verify a single `Note to Self` conversation opens immediately without any contact request, send a formatted note and an image attachment, pin the note, verify zero desktop or sound notifications fire, lock and unlock (or sign out and sign back in), and verify all `Note to Self` messages and attachments decrypt cleanly.

**Acceptance Scenarios**:

1. **Given** an authenticated user opens the sidebar, contacts tab, or quick switcher, **When** the user selects `Note to Self`, **Then** the app opens the user's single personal `Note to Self` conversation (creating it automatically on first use) with a clear `Note to Self` title and distinct personal icon treatment.
2. **Given** the user sends messages, attachments, or link previews in `Note to Self`, **When** messages are stored and synced, **Then** all payloads are end-to-end encrypted exclusively for the user's own keys (zero server plaintext), support editing, removal, reactions, pins, bookmarks, Vault Inspector shared items, search, drafts, and offline outbox queuing, and remain accessible across sessions.
3. **Given** `Note to Self` is active or in the background, **When** the user sends messages in it, **Then** the app never generates unread counts, desktop notifications, notification sounds, or typing indicators for `Note to Self`, and disables group/contact actions that do not apply (such as adding members, blocking, or leaving).

---

### User Story 5 - Private Local Contact Nicknames (Priority: P2)

A user who chats with contacts having cryptic usernames (like `@dev_x92`) or duplicate first names assigns a private local nickname (such as `" Minh — Backend "`) to any contact or group member. That friendly name appears consistently across the user's own app while remaining completely invisible to the server and other participants.

**Why this priority**: Remembering who owns short or pseudonymous handles slows down daily communication, while privacy-conscious users expect personal labels to stay strictly on their own device.

**Independent Test**: Set the local nickname `"Alice (Ops)"` on contact `@a_ng99`; verify `"Alice (Ops)"` immediately replaces their display name in the sidebar, chat header, message bubbles, reply quotes, quick switcher, and `@mention` picker while still showing `@a_ng99` in contact details; mention them in a group chat via `@Alice` autocomplete and verify the sent message inserts `@a_ng99` rather than leaking `"Alice (Ops)"`; clear the nickname and verify their profile display name returns everywhere.

**Acceptance Scenarios**:

1. **Given** an authenticated user views another user in the contacts tab, direct-chat header, or group member list, **When** the user sets or edits a local nickname (1 to 64 characters after trimming), **Then** that nickname immediately displays as that person's primary label across the sidebar, chat header, message timeline, reply previews, reaction/poll lists, typing indicator, search hits, bookmarks, and quick switcher, while preserving visibility of their canonical `@username` and original profile display name on inspection.
2. **Given** a contact or group member has a local nickname assigned, **When** the user searches in the sidebar, quick switcher, or group `@mention` autocomplete, **Then** queries match against the local nickname, original display name, and `@username`; selecting the person in `@mention` autocomplete inserts their canonical `@username` into the message so recipients receive mention alerts without the sender's private nickname ever entering message text.
3. **Given** a local nickname is set or cleared, **When** preferences are saved or the user signs in with a different local profile, **Then** nicknames persist locally inside the current user's protected profile storage, are never transmitted to the server, and never cross over between different user accounts or local profiles.

---

### Edge Cases

- **Code and logical operators vs. spoiler syntax**: Double vertical bars inside inline code (`` `a || b` ``), fenced code blocks, or surrounded by spaces (`a || b || c`), as well as empty `||||` or unclosed `||text`, are rendered literally and never mistakenly masked as spoilers.
- **Emoji-only spoilers**: A message containing solely `||🔥||` (1 to 3 emojis wrapped inside spoiler delimiters) renders as a masked spoiler first rather than an unmasked jumbo emoji, preventing accidental exposure before click.
- **Shortcode edge inputs**: Colons inside URLs (`https://example.com`), timestamps (`10:45`), mid-word colons (`foo:bar`), single-character emoticons (`:)`, `:D`), or inside code spans/blocks do not open the `:emoji:` autocomplete menu.
- **Removed or unverified messages**: Messages removed by their sender or failing cryptographic verification never count toward unread `@` mention/reply badges, are skipped by the `@` jump pill, and never expose unverified spoiler or preview text (fail closed).
- **Self-mentions and own replies**: A user mentioning their own `@username` or replying to their own message never triggers an unread `@` badge or `@` jump item for themselves.
- **Forwarding messages with spoilers**: Forwarding a verified message containing `||spoiler||` preserves the `||...||` delimiters so the forwarded message also remains masked by default in the target conversation.
- **Offline `Note to Self` usage**: Sending text or attachments to `Note to Self` while offline queues items in the outbox and delivers them automatically upon reconnection without creating duplicate `Note to Self` threads.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST display an inline emoji autocomplete popup in the message composer when the user types `:` at the start of the text or after whitespace followed by at least 2 valid shortcode query characters (`a-z`, `A-Z`, `0-9`, `_`, `+`, `-`), outside of inline code and fenced code blocks.
- **FR-002**: System MUST rank inline emoji suggestions (up to 8 visible items) by name prefix match followed by keyword/substring match from the local offline emoji catalog, without making any external network requests.
- **FR-003**: System MUST allow keyboard navigation (`ArrowUp`, `ArrowDown`), selection (`Enter`, `Tab`, or pointer click), and dismissal (`Escape`) in the inline emoji popup, inserting the selected emoji in place of `:query` and recording it in recent emojis without prematurely submitting the message.
- **FR-004**: System MUST support inline spoiler formatting delimited by paired `||...||` markers (requiring non-whitespace characters immediately inside both `||` boundaries and excluding inline/fenced code spans) and provide a `Spoiler` action in the composer formatting toolbar.
- **FR-005**: System MUST render spoiler spans in verified timeline messages in a visually masked state by default, allow toggling individual spoiler spans via click or keyboard activation without triggering double-click reply, and automatically reset all revealed spoilers back to masked upon window focus loss, session lock, or conversation switch.
- **FR-006**: System MUST obscure spoiler spans as `[Spoiler]` across all secondary text surfaces—including sidebar conversation previews, reply quote previews, pinned message banners, search snippets, saved bookmark previews, and desktop/in-app notification previews—so hidden content is never shown in clear text outside an explicit reveal.
- **FR-007**: System MUST display a distinct `@` attention indicator on any sidebar conversation item that has one or more unread, cryptographically verified, non-removed incoming messages from other participants that mention the current user (`@username` or `@all`) or directly reply to a message authored by the current user.
- **FR-008**: System MUST display a floating `@` jump control (with remaining count) inside an active conversation whenever unread personal mentions or direct replies exist outside seen state, scrolling to and highlighting each target message in chronological order on activation and loading surrounding message history if the target is above the currently loaded page.
- **FR-009**: System MUST clear an item from the unread `@` attention state as soon as that message is viewed/marked read (or when `Mark all as read` is invoked), hiding the floating `@` jump control and sidebar `@` indicator when zero unread attention items remain.
- **FR-010**: System MUST provide every authenticated user a unique, single-member `Note to Self` conversation accessible in one action from the sidebar, contacts view, and quick switcher without requiring a contact request.
- **FR-011**: System MUST end-to-end encrypt and sign all messages, attachments, and link previews in `Note to Self` exclusively for the user's own cryptographic keys with zero server plaintext, failing closed on any verification failure just like multi-party conversations.
- **FR-012**: System MUST suppress unread counters, taskbar unread badges, desktop notifications, sound chimes, and typing indicators for `Note to Self`, and prevent invalid multi-party actions (adding members, leaving, or blocking self).
- **FR-013**: System MUST allow users to set, update, and clear a private local nickname (1 to 64 characters trimmed; setting an empty string clears it) for any other user from contact entries, direct-chat headers, and group member lists.
- **FR-014**: System MUST display an assigned local nickname as the target user's primary display name across all local UI surfaces while keeping their canonical `@username` and original profile display name accessible in profile/member details and tooltips.
- **FR-015**: System MUST match search and filter queries in the sidebar, contacts view, quick switcher, and `@mention` autocomplete against local nicknames in addition to original display names and `@username` handles, while always inserting the canonical `@username` token when completing an `@mention` in a message.
- **FR-016**: System MUST store local contact nicknames strictly on the user's local device scoped to the authenticated user/profile boundary and MUST NEVER transmit local nicknames to the server or expose them to other users.

### Key Entities *(include if feature involves data)*

- **Emoji Shortcode Suggestion**: A transient composer match linking a typed `:query` token to an entry in the local emoji catalog (character, canonical name, keywords, and recent-usage priority).
- **Spoiler Span**: An inline message text segment enclosed in valid `||...||` delimiters within an encrypted message body, carrying a transient per-view revealed/masked visual state that defaults to masked.
- **Unread Attention Item**: An unread, verified, non-removed message authored by another participant that either mentions the viewer (`@username` or `@all`) or replies directly to a message authored by the viewer.
- **`Note to Self` Conversation**: A single-participant, non-group encrypted conversation owned solely by the authenticated user, keyed exclusively to that user's own account keys.
- **Local Contact Nickname**: A user-defined private alias (up to 64 characters) mapped to another user's unique identifier and persisted exclusively inside local per-profile storage.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can insert an emoji via inline `:shortcode` autocomplete in under 2 seconds without moving hands from the keyboard, with suggestions appearing within 50 milliseconds of typing.
- **SC-002**: 100% of `||spoiler||` spans remain unreadable until explicitly activated in the timeline, mask as `[Spoiler]` across 100% of previews and notifications, and re-mask within 100 milliseconds when the window loses focus or locks.
- **SC-003**: Users opening a conversation with unread `@mentions` or direct replies across 100+ unread messages can reach and view every personal mention or reply in 1 click per item via the `@` jump control.
- **SC-004**: Users can open `Note to Self` and send an encrypted note or file in under 3 seconds from anywhere in the app (sidebar, contacts, or quick switcher) with zero self-notifications.
- **SC-005**: Assigning or clearing a local contact nickname updates all visible occurrences of that person's name across the interface immediately (under 100 milliseconds), while transmitting zero nickname data over the network in 100% of operations.
- **SC-006**: 100% of new capabilities preserve end-to-end encryption and fail-closed verification invariants, leaking zero plaintext messages, attachments, or private contact aliases to the server or logs.

## Assumptions

- **Emoji Shortcode Trigger Length**: Requiring at least 2 characters after `:` (preceded by start-of-input or whitespace) avoids accidental popups during normal punctuation, time expressions (`12:30`), and classic emoticons (`:)`) while still matching short queries like `:ok` or `:up`.
- **Spoiler Scope**: Feature 2 targets inline text spoilers (`||text||`) and formatting toolbar support; attachment-level media blur toggles are out of scope for this iteration to keep daily chat simple and lightweight.
- **Unread Attention Window**: Sidebar `@` indicators and in-conversation `@` jump navigation evaluate unread verified messages dynamically on the client so the server never learns whether a ciphertext message contains a `@mention` or spoiler.
- **`Note to Self` Multi-Session Sync**: Because `Note to Self` uses the same encrypted conversation and wrapped epoch-key model as standard direct chats (with the user as sole member and recipient), notes and attachments automatically remain accessible whenever the user restores or logs into their account on Windows.
- **Nickname Storage Isolation**: Local contact nicknames follow existing per-profile local storage boundaries so multiple local testing or user profiles on the same Windows machine never share aliases.
