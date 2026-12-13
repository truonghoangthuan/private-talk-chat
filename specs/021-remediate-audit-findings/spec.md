# Feature Specification: Audit Remediation — Security, Reliability, Privacy & Repo Hygiene

**Feature Branch**: `021-remediate-audit-findings`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "fix all 20 reported items above for me"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tamper-Proof Storage, Release Pipeline, Key Agreement & Server Access Controls (Priority: P1)

Users messaging one-to-one or in groups rely on strict enforcement that attachment paths cannot escape a message's conversation scope, release tags cannot execute arbitrary commands near signing credentials, weak public keys cannot degrade group encryption, obsolete server write paths cannot brick groups or block re-inviting former members, blocked peers cannot push live message edits, and private membership or block relationships cannot be queried by outsiders.

**Why this priority**: Closes the highest-severity server, cryptographic, and release-pipeline security exposures that allow cross-conversation data deletion, credential theft, encryption downgrade, permanent group denial of service, and unauthorized relationship discovery.

**Independent Test**: Attempt to submit an out-of-scope or traversal attachment path and confirm rejection on both write and background expiry cleanup; trigger a manual release workflow with shell metacharacters in the tag input and confirm it fails validation as plain text; supply an all-zero or low-order recipient public key during group key distribution and confirm rejection; attempt direct membership or epoch-key inserts outside official membership operations and remove then re-add a member to confirm clean re-entry; test message updates from a blocked direct-chat peer or during pending key rotation and confirm denial; probe membership and block-status endpoints as unauthenticated and third-party accounts and confirm denial.

**Acceptance Scenarios**:

1. **Given** an authenticated user receives or purges a disappearing message with an attachment reference, **When** that reference points outside the owning conversation and message or contains path traversal, query, or fragment characters, **Then** the server rejects storage on creation and the desktop client rejects both download and deletion before issuing any remote storage request.
2. **Given** a maintainer triggers the automated release pipeline with a manually supplied tag containing command substitution or quote characters, **When** tag validation runs, **Then** the pipeline treats the input strictly as plain data, rejects the invalid tag format, and never exposes release signing credentials to command execution.
3. **Given** a group member's published public encryption key is a weak low-order value that produces a non-contributory shared secret, **When** a sender wraps or unwraps a group epoch key with that key, **Then** key agreement rejects the operation fail-closed instead of deriving an attacker-predictable wrapping key.
4. **Given** an existing group conversation where a member previously left or was removed, **When** a malicious member attempts to insert future epoch keys directly or exceed membership caps via direct table writes, **Then** the server rejects the direct insert; **When** a host re-adds a former member through the group invitation flow, **Then** membership and historical epoch keys restore cleanly without duplicate-key failures.
5. **Given** an existing direct conversation where one participant has blocked the other, or a group conversation awaiting key rotation, **When** a sender attempts to edit an existing message, alter immutable fields (such as conversation assignment, sender, epoch, creation time, expiration time, or attachment path), or flip removal status directly, **Then** the server rejects the update.
6. **Given** an unauthenticated caller or an authenticated third-party user outside a conversation, **When** they invoke membership or direct-chat block checks for arbitrary accounts or conversations, **Then** the server denies access so neither group membership nor third-party block status can be probed.

---

### User Story 2 - Resilient Session Refresh, Safe URL Edits, Unicode Search & Concurrent Group Rekeying (Priority: P1)

Users restoring an expired session, locking mid-refresh, editing messages with web links, searching messages containing multi-character lowercase expansions, and sending concurrently right after a group membership change experience uninterrupted session security, intact encrypted messages, crash-free search, and consistent group keys across devices.

**Why this priority**: Prevents silent self-logout on restore, private-key resurrection onto disk after lock, irreversible message corruption when editing links, application-wide search failure from a single Unicode character, and split-brain group encryption keys.

**Independent Test**: Restore a saved session with an expired access token and verify a single refresh updates both live memory and encrypted local storage cleanly; trigger Quick Lock or account switch while a token refresh is in flight and verify locked/new-user state is never overwritten or cleared by the stale refresh; edit a message to contain a bare domain or redirecting URL and confirm all participants decrypt it with its link preview intact; search a message starting with 40+ dotted capital `İ` characters and confirm snippets render without panic; trigger two concurrent sends by the same user when a group needs rekeying and confirm both succeed under the single winning epoch key.

**Acceptance Scenarios**:

1. **Given** a user restores or unlocks a saved session whose access token is near expiry, **When** background housekeeping refreshes the session, **Then** both live memory and the encrypted local session store update atomically without firing a duplicate refresh with a consumed single-use refresh token.
2. **Given** a user triggers Quick Lock, signs out, or switches to a different account while an access-token refresh is awaiting a remote response, **When** the refresh completes or returns an authentication rejection, **Then** live unzeroized private keys are never written back to disk over a locked or cleared session, zeroed keys are never returned to callers, and a newly signed-in user's session is never wiped by the previous user's rejection.
3. **Given** a user sends or edits a message containing a bare domain (without a trailing slash) or a URL that redirects to another address, **When** a link preview is attached and saved, **Then** the authenticated preview retains the exact validated link text present in the message so recipients verify and display the message and its preview without verification failure.
4. **Given** the local search index holds a message containing characters whose lowercase form expands in character count (such as repeated `İ` characters before a search match), **When** the user searches for that match, **Then** snippet extraction clamps character bounds safely and returns matching results without crashing or poisoning search state.
5. **Given** a group conversation requires rekeying after a member departure and the same user initiates two concurrent actions (such as sending a message while casting a poll vote or sending from two devices), **When** one action commits the new epoch key and the other sees the epoch already rotated, **Then** the losing action verifies it did not author the winning wrapped key, retrieves and decrypts the winning epoch key from the server, and encrypts under the shared winning key.

---

### User Story 3 - Disappearing-Message Integrity, Live Realtime Reliability & Crash-Free Privacy Shield (Priority: P1)

Users relying on disappearing messages, real-time presence, locked background notifications, group departure updates, and focus-loss privacy blur receive accurate live status, fail-closed expiration enforcement, crash-free UI updates, and complete screen privacy whenever the window loses focus.

**Why this priority**: Eliminates workspace white-screen crashes, dead-end lock screens, silent loss of live presence and locked notifications, stale/tampered disappearing-message exposure, and visible gaps in the mandatory privacy shield.

**Independent Test**: Inspect polls, reactions, pins, conversation list previews, search indexing, and single-message fetches against expired or timestamp-tampered disappearing messages and confirm fail-closed blocking plus conversation-ownership rejection; change peer availability/status notes while online and confirm peers stay Online until every peer session disconnects; hold a locked session across token expiry and verify live events continue via refreshed tokens and error reconnects; purge a disappearing message and verify peer clients evict it using only the deleted message identifier; leave a group while an unsent message is queued and verify no crash occurs; trigger session expiration while locked and verify return to sign-in; open drawers/portals and unfocus the window to confirm full-viewport blur and fail-closed pinned cards.

**Acceptance Scenarios**:

1. **Given** a disappearing message whose expiration time has passed or whose server expiration column disagrees with its signed payload—or a single-message notification targeting a different conversation—**When** a user loads polls, toggles reactions, pins messages, views sidebar previews, or indexes messages, **Then** expired or mismatched messages fail closed, never expose expired plaintext or previews, and reject cross-conversation injections.
2. **Given** an online peer updates their availability, status note, or lock state, or disconnects one of multiple active sessions, **When** presence updates arrive, **Then** observers keep that peer Online until all of that peer's active presence references have left.
3. **Given** a client holds an active real-time connection while locked beyond token expiration or encounters a channel join or protocol error, **When** the token approaches expiration or an error frame arrives, **Then** the active connection refreshes its credential proactively and reconnects cleanly on channel errors.
4. **Given** a disappearing message is purged on the server and real-time deletion delivers only the deleted message identifier, **When** connected peers receive the deletion event, **Then** they evict matching media, search entries, bookmarks, and conversation summaries locally by message identifier.
5. **Given** a user leaves or is removed from a group while queued outgoing items exist for that group, **When** the workspace processes the outbox update notification, **Then** it handles empty or partial payloads cleanly and refreshes the queue without crashing.
6. **Given** a background session refresh fails and clears the saved session, **When** the client receives the resulting unauthenticated state, **Then** it routes the user to the sign-in screen rather than trapping them on a broken unlock screen.
7. **Given** the application window loses focus while drawers, menus, reaction pickers, media lightboxes, or pinned-message views are open, **When** the focus-loss privacy shield engages, **Then** blur covers the entire viewport (including the top window bar, drawers, and floating overlays), hides titlebar unread counts, closes or hides floating popovers, and blocks unverified/removed/expired pins and general file attachments cleanly inside the pinned-messages view.

---

### User Story 4 - Large-Group Completeness, Safe Outbox Delivery & Seamless Windows Upgrade (Priority: P2)

Users in 50–100 member groups, users queueing or cancelling messages over unstable connections, and existing desktop users upgrading from the prior product name experience complete poll/reaction/read data, zero cancelled or duplicate sends, and a clean single-copy upgrade.

**Why this priority**: Prevents silent data loss at target 100-member group scale, outgoing message leaks or duplicates, and broken side-by-side desktop installations on upgrade.

**Independent Test**: Load 50 messages with reads, reactions, and poll votes in a 100-member group (exceeding 1,000 rows per batch) and verify all rows are retrieved without truncation; queue two messages, cancel the second mid-flight while the first uploads, then simulate an interruption after the first delivers and verify the cancelled item never sends and the delivered item is not re-sent on restart; run an upgrade installation over an existing legacy `Bloop` desktop install and confirm only one `Zahoo` installation remains with legacy shortcuts and auto-start entries cleaned up.

**Acceptance Scenarios**:

1. **Given** a batched query for read receipts, reactions, poll votes, group memberships, group epoch keys, or large contact lists exceeds 1,000 returned records, **When** the client loads the batch, **Then** it paginates through all result pages (and chunks large contact lookups) so no votes, reactions, read receipts, contacts, or epoch keys are dropped.
2. **Given** an outgoing queue contains multiple items and the user cancels a queued item or the application closes unexpectedly after an earlier item delivers, **When** queue processing advances to the next item or restarts, **Then** it reconciles cancellations before sending each item and removes each delivered item from persistent storage immediately upon delivery confirmation.
3. **Given** a user has an existing legacy `Bloop` desktop installation on Windows (including shortcuts and auto-start entries), **When** the `Zahoo` upgrade installer runs, **Then** it removes or migrates the legacy installation, shortcuts, and auto-start entries without leaving duplicate side-by-side installations or invoking nonexistent process-termination names.

---

### User Story 5 - Release Verification Gates & Lean Repository Hygiene (Priority: P3)

Maintainers shipping releases and reviewing changes rely on automated client and server security tests running on every release, accurate type-checking across all workspaces, and a clean codebase free of committed third-party media bloat, dead exports, duplicated boilerplate, oversized multi-job modules, and unused dependencies or assets.

**Why this priority**: Ensures regressions in frontend hooks or newer server migrations are caught before release while trimming ~48 MB of repository bloat and reducing maintenance surface area.

**Independent Test**: Inspect the release workflow configuration and verify client unit tests run before packaging; execute the server access-control test suite covering all migrations and new adversarial cases; run mounted frontend hook/event tests without brittle source-string assertions; check git-tracked files, dependency manifests, and icon directories to confirm bloat, dead symbols, and unused platform targets are gone while full builds and test suites pass.

**Acceptance Scenarios**:

1. **Given** a release build or pull request verification runs, **When** quality gates execute, **Then** automated client unit tests run alongside client build and backend tests, all test/script files participate in type checking, live server access-control tests cover polls, group identity, notes to self, disappearing messages, batch removals, backgrounds, and reported attack vectors, and client tests mount live hooks/components rather than relying on tautological or raw source-text assertions.
2. **Given** maintainers inspect tracked repository files, source modules, and build manifests, **When** remediation completes, **Then** third-party agent bundles and historical screenshots are excluded from version control, verified dead client/backend symbols and stale event listeners are removed, duplicated persistence/epoch/HTTP boilerplate is consolidated, oversized multi-responsibility modules are separated by responsibility, and unused dev dependencies, overbroad runtime feature flags, unused mobile library targets, and unreferenced icon assets are removed without altering any active app behavior or persisted user data paths.

---

### Edge Cases

- **Short-lived attachment path attack**: An attacker sets a 5-second disappearing message with an invalid traversal attachment path; the recipient's background expiry sweep runs within 30 seconds and MUST skip remote storage deletion rather than sending a normalized `DELETE` request with the victim's credentials.
- **Account switch during rejected refresh**: User A's background token refresh receives an invalid-grant rejection right after User A signed out and User B signed in; clearing User A's failed refresh MUST NOT wipe User B's active session or encrypted disk store.
- **Edit from text to redirecting link and back**: A user edits a plain message to `"See https://example.com"` (no trailing slash) or a shortened redirecting link, then edits it again; decryption and re-editing MUST succeed every time without link-preview URL mismatch.
- **Unicode expansion at snippet boundary**: A message contains 40+ `İ` characters before a search term so the lowercase character offset exceeds the original character length; snippet generation MUST NOT panic or poison subsequent searches.
- **Multi-device peer partial disconnect**: A peer logged in on desktop and secondary session signs out of only one session while remaining active on the other; observers MUST continue showing that peer Online.
- **Direct edit/reaction/vote after expiration before background purge**: A peer attempts to vote on a poll, react, or pin a disappearing message whose `expires_at` has passed within the 30-second pre-purge window; all operations MUST reject fail-closed.
- **Group removal while viewing with queued outbox**: A user viewing a group with failed/queued outbox items is kicked by the host; the client MUST clear/update outbox state cleanly without an undefined-array crash.
- **Legacy upgrade with custom profile auto-start**: A user upgrading from `Bloop` with custom profile auto-start entries MUST still retain working auto-start and user session data in existing local storage locations without orphaned duplicate installs.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST constrain message attachment storage paths strictly to the owning conversation and message identifier format (`<conversation_id>/<message_id>.enc`), and MUST validate storage object paths before every upload, download, and deletion to reject empty paths, traversal segments, backslashes, query strings, fragments, and control characters.
- **FR-002**: Automated release workflows MUST pass untrusted workflow dispatch and tag inputs strictly through environment variables rather than interpolating them into executable shell strings, especially in steps holding release signing credentials.
- **FR-003**: Group key wrapping and unwrapping MUST verify that every recipient public key yields a contributory shared secret and MUST fail closed on low-order or zero-output public keys.
- **FR-004**: Server access controls MUST remove obsolete direct-insert rules on group memberships and group epoch keys so all joins and key rotations flow exclusively through authorized server operations, while allowing former group members to be re-added cleanly without duplicate-key conflicts.
- **FR-005**: Server message-update rules MUST block edits from blocked direct-chat peers, block edits while group key rotation is pending, block updates on removed messages, and prevent direct mutation of immutable fields (message identifier, conversation assignment, sender, encryption epoch, creation time, expiration time, attachment path, and unauthorized removal state changes).
- **FR-006**: Internal server helper functions checking conversation membership or direct-chat blocks MUST NOT be callable by unauthenticated callers or authenticated users probing third-party conversations or relationships.
- **FR-007**: Session token refresh MUST keep live memory and encrypted local storage synchronized through a single coordinated path, MUST verify the session remains unlocked and belongs to the same user before committing refreshed tokens or clearing rejected sessions, and MUST NEVER return locked zero-key sessions or write live private keys over a locked or cleared disk session.
- **FR-008**: Link preview generation MUST preserve the exact validated URL text contained in the message rather than storing post-normalization or post-redirect URLs, and message edits MUST verify that any embedded link preview URL matches the edited message text before encrypting.
- **FR-009**: Local search snippet generation MUST clamp character indices against the original masked text length so Unicode case-folding expansions (such as `İ`) never cause out-of-bounds panics or corrupt shared search state.
- **FR-010**: Concurrent same-user group rekeying MUST confirm ownership of the server-accepted wrapped epoch key bundle before caching a candidate key, and losing concurrent operations MUST fetch and unwrap the winning epoch key.
- **FR-011**: Disappearing-message operations (polls, reactions, pins, conversation summaries, search indexing, and single-message decrypts) MUST verify signed-versus-stored expiration equality and reject expired messages fail-closed; single-message fetches MUST verify that the fetched message belongs to the expected conversation.
- **FR-012**: Live presence handling MUST track peer sessions by unique presence reference so status/note/lock edits or single-device leaves do not drop online status while references remain; locked real-time connections MUST refresh expiring access tokens while connected and reconnect on channel errors; real-time deletion handling MUST evict local disappearing-message state by message identifier even when conversation metadata is absent.
- **FR-013**: Client outbox event handling MUST guard against empty or missing list payloads after group removal (and emit complete list payloads), and client lock-state handling MUST return users to sign-in rather than the lock screen when session status is unauthenticated.
- **FR-014**: Focus-loss privacy blur MUST cover the full application viewport including top window chrome, drawers, and floating overlays while hiding titlebar unread counts and closing/gating popovers when unfocused; the pinned-messages view MUST enforce fail-closed rendering for unverified, removed, or expired pins and render file attachments safely without passing them to image/video viewers.
- **FR-015**: Multi-row server queries for reads, reactions, poll votes, memberships, and epoch keys MUST paginate past the 1,000-row response cap, and contact list retrieval MUST batch profile lookups cleanly so 50–100 member groups and large contact lists receive complete data.
- **FR-016**: Outbox queue flushing MUST reconcile against current cancellations and status changes before sending each item and MUST persist removal of each delivered message immediately upon delivery confirmation.
- **FR-017**: The Windows desktop installer MUST handle upgrades from legacy `Bloop` installations cleanly without leaving duplicate side-by-side installs, legacy shortcuts, legacy auto-start entries, or nonexistent process-termination commands, while preserving existing local user data storage paths.
- **FR-018**: Quality gates MUST run automated client unit tests in the release workflow, ensure all client test and script code is type-checked, expand live server access-control tests to cover polls, group identity, notes to self, disappearing messages, batch operations, chat customization, and reported adversarial vectors, add stateful client hook and event tests covering reported UI crashes and races, and eliminate tautological and raw source-text assertions.
- **FR-019**: Repository hygiene MUST untrack and ignore third-party agent skill bundles and historical review screenshots, remove verified dead client and backend exports and stale event listeners, consolidate duplicated remote-request, file-write, epoch-key, and system-notice helpers, and split oversized multi-responsibility modules by responsibility.
- **FR-020**: Dependency and asset hygiene MUST eliminate redundant client test dependencies already re-exported by the test runner, narrow backend async runtime feature flags to only those used by production and tests, remove unused mobile library build targets, and delete unreferenced icon assets.
- **FR-021**: All changes MUST preserve existing security invariants: zero server plaintext, zero private or epoch keys crossing to the UI layer, RAM-only decrypted attachments, fail-closed verification, and zero secret leakage in errors or logs.

### Key Entities

- **Message Attachment Reference**: Relative storage identifier pairing a conversation and message identifier to an encrypted binary blob; must strictly conform to canonical `<conversation>/<message>` form.
- **Group Epoch Key Bundle**: Per-epoch symmetric conversation key wrapped per recipient via ephemeral asymmetric key agreement; requires contributory shared secrets and unique `(conversation, epoch, recipient)` identity.
- **User Session**: In-memory and encrypted-on-disk authentication and identity state carrying lock status, user identity, access/refresh tokens, and zeroizable private keys.
- **Presence Session**: Individual real-time connection instance for a user identified by a unique presence reference; user online status persists until all active references leave.
- **Outgoing Queue Item**: Persistent client-side queued or failed message awaiting sequential delivery, reconcilable against user cancellations and removed atomically per delivered item.
- **Pinned Message Entry**: Conversation-level reference to a message displayed in banner and pinned-list views, governed by the underlying message's verification, removal, expiration, and attachment type.
- **Release Artifact**: Signed desktop installer package and metadata produced under automated pipeline controls and upgraded in place across legacy and current product names.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of adversarial tests targeting attachment path traversal, low-order public keys, direct membership/epoch-key inserts, unauthorized message updates, and unauthenticated/third-party membership or block probes fail closed.
- **SC-002**: 100% of tag-validation inputs in the release workflow are evaluated strictly as data with zero shell-interpolation exposure of signing secrets.
- **SC-003**: 0% of sessions with expired access tokens self-destruct on restore due to stale-token housekeeping, and 0 locked or switched sessions retain stale keys or lose newly signed-in state.
- **SC-004**: 100% of message sends and edits containing bare-domain or redirecting URLs preserve valid authenticated link previews and decrypt without verification failure.
- **SC-005**: 0 crashes or locked search states occur on Unicode case-folding searches (such as repeated `İ`) or on group departure while outbox items exist, and 0 unauthenticated sessions become trapped on the lock screen.
- **SC-006**: 100% of active online peers remain displayed as Online across status, note, lock, and partial-disconnect updates, 100% of locked real-time sessions continue receiving updates past initial token expiry, and 100% of server-purged disappearing messages evict local peer state from message-ID deletion events.
- **SC-007**: 100% of viewport area (including top chrome, drawers, and floating overlays) is blurred and non-interactive on window focus loss, and 100% of unverified/removed/expired/file pins render safely in the pinned-messages view.
- **SC-008**: 100% of read receipts, reactions, poll votes, memberships, and epoch keys across 50-message batches in 100-member groups (>1,000 rows) retrieve completely without silent truncation, with 0 cancelled outbox messages sent and 0 delivered messages duplicated across simulated interruptions.
- **SC-009**: Legacy desktop upgrades produce 1 clean current installation with 0 duplicate side-by-side application directories or orphaned legacy shortcuts.
- **SC-010**: Release verification executes client tests on 100% of runs, and repository cleanup removes at least 45 MB of tracked non-product bloat alongside all verified dead exports and redundant dependencies while keeping all automated test suites passing.

## Assumptions

- Scope is strictly bounded to the 20 reported findings from the repository audit; the 39 smaller/additional findings explicitly omitted from the top-20 report remain out of scope for this remediation pass unless directly required to complete one of the 20 items cleanly.
- Existing local storage directory names and saved preference keys must remain intact during the `Bloop`-to-`Zahoo` installer upgrade so existing users do not lose saved sessions, contacts' local nicknames, or preferences.
- Expected workload remains a single local desktop user per Windows process interacting with a shared multi-user backend supporting groups up to 100 members and thousands of historical messages.
- All fixes adhere to the project constitution (v1.0.0) and existing desktop architecture without adding new third-party dependencies or external services.
