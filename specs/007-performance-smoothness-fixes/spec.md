# Feature Specification: Performance, Smoothness & Reliability Fixes

**Feature Branch**: `007-performance-smoothness-fixes`

**Created**: 2026-11-23

**Status**: Draft

**Input**: User description: "I want to apply the fixes for all the 15 feedback above"

## Clarifications

### Session 2026-11-23

- Q: How should failed optimistic messages behave in the chat timeline, and should optimistic pending bubbles apply to attachments as well as text? → A: Text sends only show an optimistic pending bubble; on failure, remove the pending bubble, restore text and reply target to the composer, and show an error banner. Attachments keep the existing upload progress indicator.
- Q: For conversations with 200 to 500 loaded messages, should smooth scrolling rely on skipping unchanged message redraws or also introduce windowed rendering that only mounts visible rows? → A: Skip redundant redraws on unchanged messages and coalesce scroll-zone checks, without adding windowed list rendering (relies on existing paginated history loading).

### Session 2026-11-25

- Q: What timeout limits should apply to large encrypted attachment uploads and downloads (up to 50 MB) compared to the 10-second connect and 30-second total timeout on standard requests? → A: 10-second connect timeout, 60-second inactivity (no-progress) timeout, and a 10-minute hard total cap per transfer.
- Q: Should cached participant avatars use a separate in-memory budget from decrypted chat attachments, and how should avatar updates refresh without restarting the app? → A: Separate bounded avatar cache (up to 64 entries / 32 MiB, cleared on sign-out), keyed by versioned avatar path so uploads automatically bust the cache.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Smooth, Zero-Lag Typing, Messaging & Conversation Search (Priority: P1)

Desktop users actively typing in a busy conversation expect every keystroke to appear immediately without stuttering, even when hundreds of messages are loaded in the timeline. Draft text must still be preserved when switching conversations and reflected in the sidebar preview without redrawing the entire conversation history on every character. Sending a message should feel immediate rather than freezing the input while redundant background lookups complete, and searching within a conversation should stay responsive without erratic scroll jumping while typing.

**Why this priority**: Typing, sending messages, and searching are the primary moment-to-moment interactions in a chat app. Resolving the root causes behind sluggish typing, slow send feedback, and jittery search (Findings #1, #6, #14) delivers the most immediate improvement in perceived smoothness.

**Independent Test**: Can be fully tested by opening a conversation with 100 or more loaded messages, typing rapidly in the composer and verifying zero noticeable input lag while draft previews still persist across conversation switches, sending text and reply messages and verifying immediate feedback without duplicate updates, and typing multi-character queries in conversation search without erratic jumps.

**Acceptance Scenarios**:

1. **Given** an active conversation with at least 100 loaded messages containing formatted text, links, and timestamps, **When** the user types rapidly in the message composer, **Then** characters appear immediately without dropped frames or visible stutter, and the unsent draft is still preserved if the user switches to another conversation and returns.
2. **Given** the user types a draft in Conversation A and pauses briefly or switches to Conversation B, **When** the user views Conversation A in the sidebar, **Then** the sidebar still displays the draft preview label for Conversation A.
3. **Given** an active verified conversation, **When** the user submits a message (including a reply to an earlier message), **Then** the user sees immediate confirmation/pending feedback in the timeline, the composer unlocks promptly without waiting on unnecessary full-list or redundant metadata lookups, and the sent message appears exactly once without duplicate re-fetching.
4. **Given** a failed message submission (such as an offline error or server rejection), **When** the send fails, **Then** any optimistic pending bubble is removed from the timeline, the user's typed message content and reply target are restored to the composer, and a clear error notice is displayed.
5. **Given** an open in-conversation search bar with loaded messages, **When** the user types a multi-character search term rapidly, **Then** typing stays responsive, match highlights update cleanly after a brief input pause, and the timeline scrolls smoothly once to the active match without overlapping jump animations.

---

### User Story 2 - Fast Startup, Instant Chat Switching & Responsive Read Receipts (Priority: P1)

Users with dozens of active direct and group conversations expect the sidebar to load quickly on startup, conversations containing replies and pinned messages to open without multi-second blank delays, and marking messages as read to happen quietly in the background without freezing the interface or flooding the workspace with redundant updates.

**Why this priority**: Sequential per-conversation, per-reply, and per-pin loading plus read-receipt fan-out storms (Findings #2, #4, #5) create multi-second stalls whenever users launch the app, switch chats, or participate in active groups.

**Independent Test**: Can be fully tested in a workspace with 20+ conversations and threads containing multiple replies, pinned messages, and unread batches by measuring sidebar load time, chat switch latency, and confirming that opening an already-read or newly-read chat neither triggers a full sidebar/contact reload nor stalls the window with repeated taskbar badge redraws.

**Acceptance Scenarios**:

1. **Given** a signed-in user with 20 or more conversations, **When** the application starts or refreshes the conversation list, **Then** conversation summaries, membership rosters, and latest message previews load concurrently rather than waiting one conversation after another.
2. **Given** a conversation with unread messages, **When** the user opens that conversation, **Then** its unread badge clears immediately in the sidebar without forcing a full reload of all contacts and all conversations.
3. **Given** a conversation whose recent page contains 20 replied messages and multiple pinned messages, **When** the user opens that conversation, **Then** in-page reply previews resolve without extra per-message round trips, off-page reply targets and pinned messages load in batched lookups, and pinned metadata is not fetched redundantly.
4. **Given** a user opens a conversation containing many previously read and newly unread messages, **When** read receipts are recorded, **Then** only genuinely unread messages generate new read updates, already-read messages do not trigger redundant peer notifications, and taskbar unread badge updates are coalesced and skipped whenever the total unread count has not changed.

---

### User Story 3 - Lightweight Avatars, Bounded Network Recovery & Clean Group-Leave Privacy (Priority: P1)

Users expect conversations to stay fast and memory-efficient even when participants upload large profile pictures (up to 5 MB), expect temporary network interruptions to fail cleanly and recover instead of permanently freezing the app, and expect leaving a group chat to immediately purge all locally cached decrypted attachments and attachment metadata for that group from memory.

**Why this priority**: Embedding large image payloads inline across repeated messages and read receipts stalls rendering and balloons memory (Finding #3), unbounded network waits can permanently lock the app after a Wi-Fi drop (Finding #7), and retaining decrypted attachments in memory after leaving a group violates Bloop's strict privacy and isolation guarantees (Finding #8).

**Independent Test**: Can be fully tested by loading a 50-message group chat where participants have multi-megabyte avatars and verifying low payload size and instant switching, simulating a hung network endpoint during session renewal and verifying timely failure and subsequent recovery, and viewing a decrypted image in a group chat, leaving the group, and confirming the media is immediately inaccessible from local memory.

**Acceptance Scenarios**:

1. **Given** multiple participants have large profile avatars (up to 5 MB each) and have sent and read 50 messages in a group conversation, **When** a user loads the sidebar, contacts, or message timeline, **Then** avatar image data is not duplicated inline across every message and read receipt payload, and loading remains fast with bounded memory use.
2. **Given** a participant updates their profile avatar, **When** the change completes, **Then** the updated avatar displays without requiring an application restart.
3. **Given** the user's network connection stalls or drops mid-request (including during automatic session renewal), **When** the request exceeds the bounded timeout window, **Then** the operation aborts cleanly with a user-friendly connectivity error rather than hanging indefinitely, and subsequent actions succeed once connectivity returns.
4. **Given** a user uploads or downloads an encrypted media attachment up to 50 MB on a slower connection, **When** the transfer makes steady progress, **Then** the media transfer uses an appropriate transfer budget distinct from short control requests so legitimate large attachments do not prematurely time out.
5. **Given** a user has viewed decrypted images or videos in Group G, **When** the user leaves Group G, **Then** Group G's cached encryption keys, decrypted attachment bytes, and attachment descriptors are all immediately purged from local memory so no cached media from Group G can be retrieved afterward.

---

### User Story 4 - Smooth Visual Interactions & Non-Blocking Background Work (Priority: P2)

Users expect the desktop window to stay fluid during everyday window management and background operations: switching windows with the privacy blur shield active must feel crisp, resizing the sidebar and scrolling long loaded histories must stay smooth, rapid conversation switching must never miss live messages, and heavy background encryption or local session saves must never stall live messaging.

**Why this priority**: Stacking full-screen visual blur passes, unthrottled drag reflows, listener churn during chat switches, and blocking background crypto/disk work (Findings #9, #10, #11) degrade overall desktop polish and can drop live updates under rapid use.

**Independent Test**: Can be fully tested by repeatedly Alt-Tabbing to verify crisp privacy-shield transitions across both signed-out and signed-in views, dragging the sidebar divider rapidly, scrolling 200+ loaded messages, rapidly toggling between chats while messages arrive, and logging in or transferring a large attachment while confirming live events continue uninterrupted.

**Acceptance Scenarios**:

1. **Given** the application window is open on either the authentication screen or an active chat, **When** the window loses and regains focus, **Then** the full-viewport privacy shield hides all content immediately and transitions cleanly without double-blur visual stutter.
2. **Given** the user drags the sidebar resize handle rapidly back and forth, **When** moving the pointer, **Then** the sidebar resizes smoothly at display refresh pace without excessive layout jitter.
3. **Given** a conversation with 200 or more loaded messages (after loading earlier history), **When** the user scrolls through the timeline, **Then** scrolling stays smooth without unnecessary redraws while the scroll position remains within the same bottom/non-bottom zone.
4. **Given** the user rapidly switches between multiple conversations while peers send messages and updates, **When** live events arrive during switching, **Then** real-time listeners remain continuously attached for the signed-in session and no incoming messages, presence updates, or keyboard shortcuts are dropped.
5. **Given** a user signs in, saves a session update, or encrypts/decrypts a large media attachment (up to 50 MB), **When** those intensive operations run, **Then** live real-time connections and concurrent user interactions remain responsive without stalling.

---

### User Story 5 - Accurate Unread Counts, Scalable Lookups & Lean Maintainable Scope (Priority: P2)

Users expect unread badges to reflect actual unread messages—never inflating when someone edits or pins an already-counted message—and expect the first message of a brand-new conversation to reliably appear in the sidebar. As conversations and message history grow, unread calculations and local participant caches must stay fast and bounded in memory, while redundant unused utilities and duplicate verification suites are cleaned up.

**Why this priority**: Inaccurate unread badges erode user trust, missed new-conversation notifications hide incoming chats, unbounded caches and unindexed unread scans degrade performance over time, and removing dead/duplicate code keeps future changes lean and less error-prone (Findings #12, #13, #15).

**Independent Test**: Can be fully tested by editing and pinning the latest message in an unselected conversation and confirming the unread count does not increase, receiving the first message of a new conversation and verifying it appears in the sidebar, testing unread calculation speed and bounded profile cache eviction at scale, and verifying all automated test suites pass with zero dead or duplicate test coverage.

**Acceptance Scenarios**:

1. **Given** Conversation B is unselected and already has 1 unread message, **When** the sender edits or pins that latest message (or a duplicate update arrives for the same message), **Then** Conversation B's unread count remains 1 and does not increment again.
2. **Given** a brand-new conversation has not yet been loaded into the user's sidebar list, **When** the first message arrives in that conversation, **Then** the application reliably detects the missing conversation and refreshes the sidebar so the new conversation appears immediately.
3. **Given** a user belongs to 50 conversations with tens of thousands of historical messages across the deployment, **When** unread counts are computed, **Then** lookups use indexed access paths rather than scanning unrelated membership or message records.
4. **Given** a long-running desktop session interacting with hundreds of distinct user profiles, **When** participant profiles are cached locally, **Then** the local profile cache enforces a fixed maximum capacity so memory usage stays bounded.
5. **Given** the repository's existing utility helpers, test suites, and top-level view orchestration, **When** the cleanup is completed, **Then** unused dead helpers and duplicate test files are removed without losing any unique test coverage, and top-level real-time, draft, and conversation orchestration responsibilities are cleanly separated.

---

### Edge Cases

- What happens when a user types a draft in Conversation A, immediately switches to Conversation B before the draft debounce timer fires, and switches back to Conversation A? The draft must flush on unmount/switch so zero characters are lost.
- What happens when an optimistic sent message fails cryptographic signing, validation, or network delivery? The pending bubble must be removed from the timeline immediately, the typed text and reply target must be restored to the composer, and a clear error notice must be shown so the message is never falsely displayed as delivered.
- What happens when a message replies to a deleted, unverified, or cross-conversation parent message during batched reply resolution? All fail-closed security invariants remain intact: cross-conversation or self-referential replies fail closed as verification failed, and removed parents show a safe removed placeholder.
- What happens when a user views a group attachment, leaves the group, and another tab/component still references the old media address? The request must fail closed and refuse to serve the purged bytes.
- What happens when a network timeout occurs during session token refresh while multiple commands are waiting? Waiting commands receive a clean recoverable error without deadlocking, and once the network returns the next command refreshes the session cleanly.
- What happens when a user has muted conversations and receives a batch of read receipts or new messages? Muted exclusion rules for window titles and unread counts continue to work identically, and taskbar badge updates only fire when the actual unread total changes.
- What happens when a participant's avatar fails to load or is cleared? The UI falls back cleanly to initials without retrying endlessly or breaking layout.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Typing in the message composer MUST isolate per-keystroke text updates from the conversation list, header, and message timeline so unchanged message items and sidebar entries are not unnecessarily recomputed or redrawn on each keystroke.
- **FR-002**: Unsent per-conversation drafts MUST continue to persist when switching conversations and appear in sidebar previews via deferred synchronization (on brief idle pause, blur, or conversation switch) without losing characters.
- **FR-003**: Message timestamp formatting, link/inline-format parsing, mention detection, and search-match highlighting MUST reuse cached formatters and avoid redundant recomputation for unchanged messages.
- **FR-004**: Opening a conversation MUST mark only genuinely unread messages as read without re-triggering read notifications for already-read messages.
- **FR-005**: Incoming bursts of read-receipt updates and taskbar unread-badge refreshes MUST be coalesced, and taskbar badge redraws MUST be skipped whenever the total unread count has not changed.
- **FR-006**: Participant avatars MUST be served through an on-demand local media path backed by a dedicated bounded in-memory avatar cache (up to 64 entries and 32 MiB, separate from the decrypted chat attachment cache, cleared on sign-out) keyed by each avatar's versioned storage path so uploads automatically refresh displayed avatars rather than embedding multi-megabyte encoded image strings inline across repeated contact, member, message, and read-receipt payloads.
- **FR-007**: Loading the conversation list MUST batch shared lookups and fetch per-conversation metadata concurrently rather than serially one conversation at a time.
- **FR-008**: Opening a conversation and marking it seen MUST update that conversation's unread count locally rather than triggering a full reload of all contacts and all conversations.
- **FR-009**: Loading a conversation's message page MUST resolve reply previews from already-loaded messages in memory first, batch-fetch any off-page reply targets in a single lookup, batch-fetch pinned messages in a single lookup, and avoid duplicate pinned-list queries on chat open.
- **FR-010**: Sending a text message MUST display an optimistic pending bubble immediately in the timeline (while attachment sends retain the existing upload progress indicator); on send failure, the pending bubble MUST be removed, the typed text and reply target restored to the composer, and a clear error banner shown. Sending MUST look up only the target conversation rather than listing all conversations, construct the verified sent message directly without redundant pin/read/re-decryption round trips, and avoid redundant self-echo re-fetches from live updates.
- **FR-011**: All outbound network requests MUST enforce bounded timeouts so connectivity stalls fail cleanly and never permanently block session renewal or other actions: standard control requests MUST enforce a 10-second connect timeout and a 30-second total timeout, while large encrypted attachment uploads and downloads (up to 50 MB) MUST enforce a 10-second connect timeout, a 60-second inactivity (no-progress) timeout, and a 10-minute hard total cap.
- **FR-012**: Leaving a group conversation MUST immediately evict that conversation's cached decrypted attachment bytes and attachment descriptors from local memory in addition to its cached encryption keys, preserving Constitution Principles I, III, and IV.
- **FR-013**: Computationally intensive cryptographic key derivation, large encrypted attachment processing (up to 50 MB), and protected local session disk persistence MUST run off the main interactive and real-time event paths so concurrent messaging and live heartbeats do not stall; per-page message decryption MUST reuse the active session snapshot rather than re-acquiring and cloning it per message.
- **FR-014**: The focus-loss privacy shield MUST continue to obscure the entire viewport across both authenticated and unauthenticated screens using a single visual blur layer rather than stacking two redundant full-screen blur passes.
- **FR-015**: Sidebar resize dragging MUST throttle layout updates to display refresh frames, and timeline scroll tracking MUST avoid redundant state updates when scroll status has not changed while keeping 200 to 500 loaded messages smooth by skipping redundant redraws on unchanged message items alongside existing paginated history loading (windowed list rendering is out of scope).
- **FR-016**: Real-time event subscriptions and global keyboard shortcut listeners MUST remain stably attached for the active signed-in session without tearing down and re-registering on every conversation switch or incoming message.
- **FR-017**: Receiving edits, pin state changes, or duplicate updates for an existing message MUST NOT increment a conversation's unread count; receiving the first message for an unknown conversation MUST reliably trigger a sidebar refresh so the new conversation appears.
- **FR-018**: Server-side unread count calculations MUST scale efficiently with membership and message volume rather than scanning unrelated historical records, and local participant profile caching MUST enforce a bounded maximum entry limit.
- **FR-019**: In-conversation search MUST debounce live timeline highlighting and cancel superseded scroll/highlight timers so rapid typing stays smooth and lands cleanly on the latest match.
- **FR-020**: Redundant unused utilities and duplicate verification suites MUST be removed without reducing unique verification coverage, and top-level real-time, draft, and conversation orchestration MUST be separated cleanly so unrelated state changes do not trigger full-application redraws.
- **FR-021**: All changes MUST preserve existing end-to-end encryption, fail-closed verification, Windows-native protected session storage, zero-server-plaintext, strict isolation of secret keys from the user interface, and no-unencrypted-temp-files invariants (Constitution Principles I–V), with automated verification covering new cache eviction, timeout/unread edge cases, and fail-closed boundaries.

### Key Entities

- **Conversation Summary**: Represents a direct or group chat in the sidebar, including membership roster, unread count, latest decrypted preview, latest message timestamp, and lightweight avatar references.
- **Message Item**: Represents a verified, removed, or failed-verification message in a timeline, including text, optional attachment reference, optional reply preview, pin metadata, and read receipts.
- **Draft Entry**: Represents unsent composer text scoped to a specific conversation, kept isolated during active typing and synchronized to sidebar previews on pause or switch.
- **Local Media Cache**: Bounded in-memory cache storing verified decrypted attachments and attachment descriptors with per-conversation eviction on group leave and full purge on sign-out.
- **Local Avatar Cache**: Separate bounded in-memory cache (up to 64 entries / 32 MiB, cleared on sign-out) storing participant avatars keyed by versioned storage path so avatar updates invalidate stale images automatically without crowding out decrypted chat attachments.
- **Local Profile Cache**: Bounded-capacity, time-expiring in-memory cache of public participant profiles and public keys.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Typing continuously in a conversation with 100 or more loaded messages exhibits zero noticeable input lag, keeping frame times smooth (under 16 ms per keystroke on typical Windows desktop hardware) while preserving draft persistence across conversation switches.
- **SC-002**: Opening a conversation with 50 messages, 20 replies, and 5 pinned messages completes in at least 60% fewer sequential network round trips than before (target: 3 or fewer sequential round-trip waves instead of 25+), rendering messages promptly.
- **SC-003**: Loading a sidebar with 20 conversations completes concurrently rather than serially, cutting cold sidebar refresh time by at least 70% under 60 ms network latency, and switching chats clears unread counts with zero redundant full-sidebar reloads.
- **SC-004**: Sending a text message displays immediate user feedback within 50 ms of pressing Enter and reduces total backend round trips per send from ~10 to 2 or fewer.
- **SC-005**: Opening a conversation with 50+ messages triggers zero redundant read-receipt broadcasts for already-read messages and at most one coalesced taskbar badge update when the unread total actually changes.
- **SC-006**: Loading a 50-message chat where participants use 2–5 MB avatars reduces message-list payload size by over 95% compared to inline encoded avatar data.
- **SC-007**: A simulated hung standard network connection times out cleanly within 30 seconds (10 seconds for initial connection), stalled attachment transfers abort within 60 seconds of inactivity (with a 10-minute total cap while allowing steady slow 50 MB transfers to finish), and the application remains responsive and recoverable once connectivity resumes.
- **SC-008**: Leaving a group conversation results in 100% immediate eviction of that group's cached decrypted media and attachment descriptors from memory, verified by automated negative tests confirming post-leave media access fails closed.
- **SC-009**: Editing or pinning the latest message in an unselected conversation causes 0 spurious unread-count increments, and 100% of first messages in newly created conversations surface reliably in the sidebar.
- **SC-010**: All automated unit, security/fail-closed, and UI verification suites pass with zero regressions and fewer lines of redundant or dead code.

## Assumptions

- Target environment is 64-bit Windows 10 and 11 desktop with typical multi-core CPU and 50–150 ms network latency to the hosted backend.
- Standard workload assumption is 10–50 conversations per user (including groups up to 100 members), 50–500 loaded messages per open conversation, avatars up to 5 MB, and encrypted attachments up to 50 MB.
- Optimistic text sending still honors Constitution Principle IV (fail-closed): only the local user's own typed text is shown in a clearly pending local bubble (never unverified remote content), attachment sends keep their existing upload progress indicator, and any send failure removes the pending bubble while restoring the composer text and reply target alongside an error notice.
- Keeping one full-viewport blur layer on focus loss fully satisfies the Focus-Loss Privacy Shield security invariant across both signed-in and signed-out screens while removing the redundant second full-screen blur layer.
- Draft synchronization uses a short idle pause (~250 ms) plus immediate flush on blur, send, or conversation switch so no typed text is lost when changing chats.
- No new third-party dependencies are required unless justified during planning; existing platform and workspace capabilities cover all 15 fixes.
