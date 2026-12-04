# Feature Specification: Smooth & Fast Application Performance Enhancement

**Feature Branch**: `017-enhance-app-performance`

**Created**: 2026-12-04

**Status**: Draft

**Input**: User description: "I want to enhance the performance of this application. I want it make the user feel smoother and faster when using it. Investigate it for me"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Instant Conversation Switching & Stable Media Timelines (Priority: P1)

A daily chat user switching rapidly between active direct and group conversations sees each conversation's messages and pinned banner appear immediately without visual flashes from the previous chat, without replaying message entrance animations on historical messages, and without the timeline jumping upward after images or videos finish loading.

**Why this priority**: Conversation switching and timeline reading happen dozens of times per session. Eliminating stale-chat flashes, repeated full-conversation reloads on revisit, multi-wave loading delays, and media layout shifts produces the largest immediate gain in perceived speed and visual polish.

**Independent Test**: Open three active conversations (including one with multiple images/videos and pinned messages), switch rapidly back and forth among them, and verify revisited chats display immediately with zero flash of the previous chat's messages, historical messages do not replay arrival animations, media chats open cleanly anchored at the newest message without post-load jumping, and pointer movement/scrolling across 200+ messages stays fluid.

**Acceptance Scenarios**:

1. **Given** a user has already opened Conversation A during the current unlocked session and switches to Conversation B and back to Conversation A, **When** Conversation A is selected, **Then** its previously verified messages and pinned banner appear immediately (within 50 milliseconds) while any newer updates synchronize silently in the background.
2. **Given** a user switches from Conversation A to an unvisited Conversation B, **When** Conversation B is loading, **Then** Conversation A's messages and pinned banner are never displayed under Conversation B's header, and Conversation B's messages load without replaying live-arrival animations on existing history.
3. **Given** a user opens an unvisited conversation containing messages, replies, reactions, pinned messages, and polls, **When** the initial history loads, **Then** associated message metadata is retrieved in parallel waves rather than one category after another so the conversation becomes readable in half the round-trip wait time.
4. **Given** a conversation contains image or video attachments among its recent messages, **When** the user opens the conversation or loads earlier history, **Then** attachment containers reserve stable display dimensions before media bytes finish loading so the scroll position lands and stays at the intended message without post-load jumping.
5. **Given** a conversation with 200 or more loaded messages, **When** the user moves the pointer across message bubbles or scrolls through history, **Then** hovering messages does not trigger layout recalculations across neighboring rows and scrolling remains smooth.

---

### User Story 2 - Effortless Typing, Pasting & Instant Message Interactions (Priority: P1)

A user typing continuously, pasting high-resolution screenshots, reacting with emojis, voting in polls, or filtering the sidebar experiences crisp, immediate feedback without keystroke stutter, input freezes, or sluggish button delays—even when peers are actively typing or updating presence in busy groups.

**Why this priority**: Any hitch while typing, pasting images, or clicking quick message actions makes a desktop messenger feel heavy and unresponsive. Isolating unchanged interface regions from unrelated state updates and removing blocking work from paste and quick-action paths makes every interaction feel instantaneous.

**Independent Test**: Open a 150-message group conversation while peers toggle typing indicators and presence states, type continuously and pause repeatedly, paste a 10 MB image into the composer, toggle emoji reactions and poll votes, and filter a 30-item sidebar—confirming zero input freezes, immediate visual reaction/vote updates, and zero redundant redraws of unchanged message bubbles.

**Acceptance Scenarios**:

1. **Given** an open conversation with 150 loaded messages, **When** drafts synchronize, peers start or stop typing, peer activity timestamps tick, or presence updates arrive, **Then** unchanged message bubbles and unchanged sidebar rows do not recompute or redraw, keeping typing and pointer interactions smooth.
2. **Given** a user copies a large screenshot or image (up to 50 MB) and pastes it into the message composer, **When** the attachment is staged and sent, **Then** the interface remains responsive without freezing during staging and transmits the attachment without redundant data-encoding round trips.
3. **Given** a user clicks an emoji reaction or submits a group poll vote on a verified message, **When** the action is triggered, **Then** the updated reaction or vote state reflects immediately in the timeline and completes persistence without redundant follow-up reload passes.
4. **Given** a conversation contains multiple expiring messages or closed message context menus, **When** the timeline is displayed, **Then** countdown updates share a single coordinated timer and context-menu options are prepared only for the single message menu currently open.
5. **Given** the side inspector panel is closed—or open during plain-text conversation activity, **When** new plain-text messages arrive, **Then** closed inspector views perform zero background message scanning and open media/file/link tabs refresh only when relevant shared items actually change.

---

### User Story 3 - Rapid Session Unlock, Lean Startup & Silent Idle Operation (Priority: P1)

A user launching the application or unlocking a locked session enters their workspace promptly—even on a slow or offline connection—without waiting on non-essential background housekeeping, and leaving the app open in the background consumes minimal processor, graphics, and disk resources.

**Why this priority**: Waiting several seconds on a lock screen while background cleanups and badge counts run sequentially—or writing to disk dozens of times per minute while completely idle—makes the app feel sluggish on entry and wasteful on desktop hardware.

**Independent Test**: Lock and unlock an active session under both normal and simulated slow/offline network conditions and verify immediate transition into the workspace after credential verification; monitor background disk writes while the unlocked app sits idle for 2 minutes and verify zero session-storage writes occur when no state has changed; Alt-Tab away from an active chat with typing indicators and verify background graphics work drops once obscured.

**Acceptance Scenarios**:

1. **Given** a user enters a valid password on the Quick Lock screen or restores an existing session on launch, **When** local credential and session verification succeeds, **Then** the user enters the workspace immediately using locally protected profile data while profile refresh, expired-message cleanup, presence sharing, and taskbar badge synchronization complete asynchronously in the background.
2. **Given** the user signs in or completes account recovery, **When** authentication finishes, **Then** the workspace opens directly from the authenticated session without repeating a redundant full session-restoration pass.
3. **Given** the application starts up to the main chat workspace, **When** the initial view loads, **Then** secondary dialogs, drawers, lightboxes, and picker catalogs load on demand when opened rather than delaying initial startup.
4. **Given** the application is unlocked and sitting idle with no expiring mutes, status notes, or session changes occurring, **When** background maintenance checks run, **Then** protected session storage is written to disk zero times until session data actually changes, and outgoing message delivery coalesces intermediate queue state saves.
5. **Given** the user switches focus away from the application window while animations (such as typing indicators) are active, **When** the full-viewport privacy blur shield activates, **Then** focus loss triggers a single clean state transition and pauses underlying decorative animations while obscured so background graphics usage stays minimal.

---

### User Story 4 - Storm-Free Live Messaging, Fast Unread Sidebar & Smooth Media Playback (Priority: P2)

A user receiving a burst of live messages in busy groups, refreshing a sidebar with multiple unread chats, or scrubbing through encrypted video attachments experiences steady real-time responsiveness, fast sidebar updates, and smooth media playback without fan-out slowdowns or memory spikes.

**Why this priority**: Live message bursts currently amplify into hundreds of redundant background lookups and re-decryptions, while large media views duplicate multi-megabyte buffers in memory and lack partial playback streaming.

**Independent Test**: Send a burst of 15 messages into an unselected group chat and verify incoming updates process cleanly without re-scanning hundreds of older unread messages per message; send a message in an active chat and confirm zero redundant conversation-summary reloads; open a 30 MB encrypted video and scrub forward/backward smoothly without stuttering or duplicating full-file buffers per seek.

**Acceptance Scenarios**:

1. **Given** the user sends a message or receives a burst of live messages in an active or unselected conversation, **When** live events arrive, **Then** the sidebar preview and unread state update directly from verified message events without triggering redundant full-conversation reloads on self-sent messages or repeating multi-page unread history scans on every incoming message.
2. **Given** a user loads the sidebar with multiple unread direct and group conversations, **When** conversation summaries and unread indicators are computed, **Then** unchanged latest-message previews and group topics reuse verified session-cached results, and unread mention/reply payload scans run only for group conversations where mention-specific alerting requires them.
3. **Given** a peer marks a batch of messages as seen in a conversation, **When** read-receipt updates arrive, **Then** the interface applies the receipts in a coalesced update rather than redrawing the timeline once per individual message receipt.
4. **Given** a user views decrypted images, avatars, or videos in a conversation, **When** media assets are requested or scrubbed, **Then** cached assets are served without duplicating multi-megabyte buffers in memory, concurrent requests for the same uncached asset share a single download-and-verify pass, and video playback supports byte-range seeking.
5. **Given** a user removes multiple selected messages or the system purges expired disappearing messages across large histories, **When** deletion executes, **Then** bulk message removal batches cleanly and associated reactions, pins, reads, and poll records clean up rapidly without full-history table scans.

---

### Edge Cases

- **Session lock, sign-out, and group departure with in-memory caches**: Whenever a session locks (manual Quick Lock, idle lock, Windows lock, or sleep), signs out, or leaves/is removed from a group, 100% of in-memory cached conversation timelines, decrypted previews, group topics, sender verification keys, and shared media references for that scope MUST be immediately wiped and zeroized so zero sensitive data lingers in memory.
- **Tampered, cross-conversation, or expired cached messages**: Caching MUST never bypass fail-closed verification—messages that fail cryptographic verification remain blocked with a warning, cross-conversation or self-referential replies remain rejected fail-closed, and disappearing messages whose expiration time arrives are evicted immediately from both visible timelines and background conversation caches.
- **Slow or offline network during non-blocking unlock**: When Quick Unlock or session restore enters the workspace immediately while offline, background refresh tasks fail quietly without kicking the user back to the lock screen or corrupting local session state, and automatically reconcile once connectivity returns.
- **Rapid A -> B -> C conversation clicking**: When a user clicks across multiple conversations faster than unvisited chats finish loading, superseded background loads are ignored so an earlier slow conversation never overwrites the currently selected conversation's timeline or cache entry.
- **Legacy attachments without stored dimensions**: Messages sent by older clients before attachment dimensions were recorded fall back gracefully to a stable bounded container layout without failing verification or breaking media viewing.
- **Video range requests while session locks mid-stream**: If the session locks while a video player requests a byte range from a local media address, the request MUST immediately fail closed and refuse to serve any cached bytes.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST maintain a bounded in-memory session cache of recently viewed verified conversation timelines and pinned-message summaries so revisiting a cached conversation renders immediately while synchronizing incremental updates in the background.
- **FR-002**: Switching to an unvisited conversation MUST immediately clear the prior conversation's timeline and pinned-message display (showing a clean loading state for the target conversation) so messages from one conversation never flash inside another conversation's view.
- **FR-003**: Timeline message entrance animations MUST play only for newly sent or newly arrived live messages during an active view, and MUST NOT replay across historical message pages on conversation open, cache restore, or pagination.
- **FR-004**: Opening an unvisited conversation MUST retrieve reactions, read receipts, pinned messages, and poll summaries in parallel waves alongside message history rather than waiting sequentially for each metadata category, and single-message live updates MUST skip inapplicable metadata lookups on brand-new messages.
- **FR-005**: Newly sent image and video attachments MUST include verified display dimensions inside the encrypted attachment metadata so recipients reserve accurate aspect-ratio space before media bytes load, eliminating post-load timeline scroll shifts.
- **FR-006**: Timeline message rows MUST maintain stable layout containment during pointer hover and scrolling, and unchanged message bubbles and sidebar conversation rows MUST NOT recompute or redraw when unrelated composer drafts, peer typing indicators, presence states, or relative-time ticks update.
- **FR-007**: Message bubble context-menu items MUST be constructed lazily only when a user opens a bubble's menu, expiring-message countdowns MUST share a single coordinated timer across visible messages, and the side inspector MUST skip message-scanning work while closed and skip shared-media reloads on plain-text messages.
- **FR-008**: Composer text resizing MUST avoid synchronous per-keystroke layout thrashing, pasting large images or files MUST stage and send attachments without blocking the main user-interface thread or repeating redundant text-encoding conversions, and typing-indicator broadcasts MUST NOT block on redundant per-keystroke conversation network lookups.
- **FR-009**: Emoji reaction toggles, group poll actions, saved-bookmark listing, and multi-message removal MUST eliminate redundant post-write reload round trips and unnecessary per-conversation member lookups, updating user-visible state promptly.
- **FR-010**: Quick Unlock and session restoration MUST transition to the interactive workspace immediately upon local credential and protected-session verification using locally stored profile metadata, executing profile synchronization, expired-message sweeps, presence synchronization, and taskbar badge refreshes asynchronously in the background.
- **FR-011**: Secondary views (settings, profile editor, group management, side inspector, media lightbox, search bar, poll creator, and full emoji picker catalog) MUST load on demand rather than blocking initial workspace startup, and interactive sign-in or recovery MUST NOT repeat a redundant session-restoration pass.
- **FR-012**: Protected local session persistence MUST skip disk writes whenever a background check or state mutation produces zero actual data changes, and outgoing message queue flushing MUST coalesce intermediate per-message status writes rather than flushing the full session file multiple times per sent message.
- **FR-013**: Focus-loss privacy protection MUST continue to obscure the entire viewport immediately across signed-in and signed-out screens while deduplicating focus-change state transitions and pausing underlying decorative animations while unfocused.
- **FR-014**: Live message handling MUST suppress redundant conversation-summary reloads for self-sent messages, update cached conversation previews incrementally without repeating 50-to-500-message unread history scans on every incoming peer message, and coalesce bursts of read-receipt events per conversation.
- **FR-015**: Sidebar conversation loading MUST cache verified latest-message previews and group topics in memory keyed by message/topic revision, batch historical encryption-epoch lookups, and restrict unread mention/reply decryption scans to conversations and alert modes where mention-level filtering actually changes user indicators.
- **FR-016**: In-memory decrypted media and avatar caches MUST serve verified assets via shared zeroize-on-drop memory references without copying multi-megabyte buffers under cache locks, deduplicate concurrent misses for the same asset into a single fetch-and-decrypt operation, and support byte-range responses for smooth video seeking.
- **FR-017**: Server-side child message metadata tables (`reads`, `pins`, `reactions`, `poll votes`, and `poll closures`), member-key recipient lookups, and unread-count / conversation-listing queries MUST use indexed lookup paths without full-table scans on message removal, expiry cleanup, or badge refreshes, while excluding expired disappearing messages consistently.
- **FR-018**: All performance caching, background deferral, and media-streaming enhancements MUST strictly uphold every Bloop Constitution security invariant: zero server plaintext, zero secret keys exposed to the user interface, zero unencrypted temporary files on disk, immediate in-memory cache eviction and zeroization on session lock / sign-out / group leave / message expiry, and fail-closed rejection of any tampered or unauthorized payload.

### Key Entities

- **In-Memory Conversation View Cache**: Bounded, session-scoped memory store of recently viewed verified message pages, pinned banners, latest previews, and group topics, immediately purged and zeroized on lock, sign-out, or conversation departure.
- **Sized Media Descriptor**: Encrypted attachment metadata extended with optional verified pixel width and height so timelines reserve exact visual space prior to media decryption and decoding.
- **Dirty-Tracked Session Store**: Protected local session state manager that persists to Windows-protected storage only when durable fields actually change and coalesces transient queue transitions.
- **Shared Decrypted Asset Reference**: Reference-counted, zeroize-on-final-release memory buffer backing verified media and avatar responses, supporting concurrent single-flight loading and byte-range video slicing without buffer duplication.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Switching back to a previously opened conversation during an active session renders its messages and pinned banner in under 50 milliseconds with zero frames displaying another conversation's content.
- **SC-002**: Opening an unvisited conversation containing replies, reactions, pins, and polls completes in at least 50% fewer sequential network round-trip waves (3 or fewer waves instead of 5–7), and landing at the bottom of a media conversation produces zero post-load vertical scroll shift (`0 px` jump for newly sent sized media).
- **SC-003**: Unlocking a locked session transitions to the interactive workspace in under 400 milliseconds after credential verification regardless of network latency (down from 1–3+ seconds on normal networks and up to 30 seconds on degraded networks).
- **SC-004**: Leaving an unlocked session idle for 5 minutes with no state changes performs `0` protected session disk writes (down from ~300 protected write-through disk flushes per 5 minutes).
- **SC-005**: Pasting a 10–25 MB image into the composer, typing continuously in a 150-message group chat during live typing/presence updates, or hovering/scrolling across 200+ messages maintains smooth responsiveness with no main-thread input freezes exceeding 50 milliseconds.
- **SC-006**: Receiving a burst of 10 messages in an unselected group chat triggers `0` redundant 50-to-500-message full unread re-scans, and sending a message triggers `0` redundant full conversation-summary refetches.
- **SC-007**: Serving or scrubbing a 30 MB cached video attachment performs `0` full-buffer memory copies per request and responds to seek range requests immediately, while initial startup script payload parsed before first workspace paint decreases by at least 25%.
- **SC-008**: 100% of automated security, fail-closed verification, session-lock zeroization, and group-leave eviction tests pass with zero regressions.

## Assumptions

- Target hardware and network baseline remains 64-bit Windows 10/11 desktop systems with multi-core processors and 50–150 ms round-trip latency to the hosted backend.
- The in-memory conversation view cache is bounded (for example, up to the 15 most recently visited conversations, up to the latest page of messages per cached conversation) so memory usage stays small and predictable without introducing any local disk database.
- Existing paginated history loading combined with proper component memoization, stable row containment, and sized media placeholders is sufficient to keep 50–500 loaded messages smooth without adding a complex virtualized scroll library that would complicate jump-to-message, search highlighting, and unread dividers.
- Cryptographic security parameters (key-derivation memory/iteration hardness, authenticated encryption, and digital signatures) are never weakened for speed; CPU-bound key derivation may use available parallel threads specified by the existing parameters and run off interactive threads.
- Older messages lacking attachment width/height metadata remain backward-compatible and use a consistent bounded placeholder aspect box.
