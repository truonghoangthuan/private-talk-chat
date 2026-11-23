# Feature Specification: Audit Security, Reliability & Lean Remediation

**Feature Branch**: `006-audit-security-reliability-fixes`

**Created**: 2026-11-23

**Status**: Draft

**Input**: User description: "I want to apply all fixes for all the 20 reviews above"

## Clarifications

### Session 2026-11-23

- Q: When a member voluntarily leaves a group with remaining participants, who should generate and distribute the new post-leave encryption key? → A: Any remaining member automatically generates and distributes the next epoch key before sending the first post-leave message, serialized atomically on the server so concurrent senders do not conflict.
- Q: How should downloading a decrypted attachment and copying a decrypted image work in the Windows desktop app? → A: Open a native Windows "Save As" dialog to write decrypted attachment bytes directly from trusted memory to the user-chosen path, and copy decrypted images to the Windows clipboard directly from trusted memory without loosening browser fetch security policy.
- Q: How should the app handle the Identity and Channel fingerprint badges currently displayed in Profile Settings and the Chat Header? → A: Compute genuine cryptographic digests inside the trusted core—Identity fingerprint from the user's real public signing and encryption keys, and Channel fingerprint from the verified current conversation epoch key—and keep both badges in the UI.
- Q: How should automated tests for database access-control rules integrate with your standard local and release test workflow? → A: Run mock-server query, real-time, cache, and crypto/session race tests in the default offline test suite, plus provide a dedicated live-database access-control test script executed against a local database instance when available.
- Q: When a conversation with media attachments opens using lazy loading, how should attachments be fetched and decrypted? → A: Automatically download, verify, and decrypt images and GIFs on demand as each attachment scrolls into view (and load videos on metadata/playback), with zero extra clicks required.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Enforce Strict Account, Group & Direct-Chat Authorization Boundaries (Priority: P1)

Users communicating on a shared multi-user deployment expect their encrypted key backups, group memberships, group host roles, encryption epochs, and private direct-chat relationships to be strictly isolated from unauthorized access or tampering by other users. No authenticated user can harvest another user's encrypted private key backup or key-derivation salt, no outsider or removed member can alter a group or inject encryption keys, no regular group member can hijack host privileges or downgrade group encryption, departing group members never generate the post-leave group key, and no user can probe or block direct chats between two other users.

**Why this priority**: These five authorization and protocol flaws (Findings #1, #2, #3, #5, #6) compromise end-to-end confidentiality, group ownership integrity, and account safety across every user on a multi-user deployment.

**Independent Test**: Can be fully tested with adversarial multi-user scenarios verifying that another signed-in user cannot retrieve a victim's private key backup, a removed user or outsider is rejected when attempting to leave or rotate a group, a non-host member cannot change group host or lower the encryption epoch, a departing member cannot decrypt messages sent after they leave, and a third party cannot discover or hijack another pair's direct conversation.

**Acceptance Scenarios**:

1. **Given** User A and User B both have accounts on the same deployment, **When** User B queries user profile data or adds User A as a contact, **Then** User B receives only public profile attributes and public cryptographic keys and never receives User A's encrypted private key backup or key-derivation salt.
2. **Given** User A signs in on a new device, **When** User A retrieves their own account key backup, **Then** User A succeeds in accessing their own encrypted private key backup and key-derivation salt.
3. **Given** User C is either never a member of Group G or was previously removed from Group G, **When** User C attempts to leave Group G or submit a group epoch rotation, **Then** the request is rejected, Group G's epoch does not change, and no encryption keys are added.
4. **Given** User B is a non-host member of Group G, **When** User B attempts to change the group host or decrease the group's encryption epoch, **Then** the request is rejected while normal group renaming continues to work for authorized members.
5. **Given** User B voluntarily leaves Group G, **When** remaining members send subsequent messages in Group G, **Then** a remaining member generates and distributes the new encryption epoch key exclusively to remaining members so User B cannot decrypt any post-leave messages.
6. **Given** User C is not a participant between User A and User B, **When** User C attempts to create or look up a direct chat supplying User A and User B's pair identifier, **Then** the system derives the direct-chat pair identifier solely from the actual participants and rejects or prevents probing or blocking User A and User B's direct chat.

---

### User Story 2 - Harden Application Auto-Updater Trust & Download Reliability (Priority: P1)

Desktop users who receive automatic update notifications or manually check for updates must only ever install packages cryptographically signed by the official release authority, without any possibility of local environment tampering or insecure fallback keys, and must be able to download full-sized installers cleanly even over slower internet connections.

**Why this priority**: An insecure default signing key or runtime trust override allows arbitrary executable code execution on user machines (Finding #4), while a short total-download timeout blocks legitimate security updates on slower connections (Finding #19).

**Independent Test**: Can be fully tested by verifying that builds lacking an embedded release public key refuse all updates fail-closed, production builds ignore runtime signing-key or feed-URL overrides, valid signed installers up to 100 MB succeed on throttled transfers taking longer than 30 seconds, and genuinely stalled transfers time out cleanly.

**Acceptance Scenarios**:

1. **Given** an application build without a configured official release signing public key, **When** an update check runs against any signed manifest (including one signed with a well-known zero key), **Then** the update check fails closed and blocks installation.
2. **Given** a production release build with an embedded official release signing public key and update feed location, **When** external runtime configuration attempts to supply a different public key or update feed location, **Then** the production build ignores those overrides and uses only its embedded trust anchor and update feed location.
3. **Given** a verified update installer of up to 100 MB is hosted on a connection delivering data steadily at a slower speed taking more than 30 seconds total, **When** the user initiates installation, **Then** the download completes without timing out, passes integrity and signature verification, and launches the installer.
4. **Given** an update download stalls with no data arriving beyond the inactivity threshold, **When** the inactivity limit elapses, **Then** the download aborts cleanly with an error status and leaves no unverified installer on disk.

---

### User Story 3 - Guarantee Session Isolation, Fail-Closed Integrity & Race-Free State (Priority: P1)

Users expect concurrent actions, rapid navigation, message edits, and account sign-outs to preserve cryptographic integrity and strict privacy boundaries. Two contacts opening a direct chat simultaneously must converge on a shared working key; signing out must permanently purge all credentials and visible or unsent user data; editing or receiving tampered messages must always fail closed; and switching rapidly between conversations must never show the wrong conversation's history.

**Why this priority**: Silent key corruption breaks chats permanently (Finding #11), stale session writebacks and uncleared sign-out state leak private credentials or plaintext across accounts (Findings #12, #13), fail-open edits/attachments violate core security invariants (Finding #16), and conversation-switch races expose messages under the wrong chat header (Finding #17).

**Independent Test**: Can be fully tested by running concurrent direct-chat creation between two users, triggering sign-out and credential rotation while background fetches are in flight, switching accounts in the same window after drafting messages, attempting to edit or display tampered/stripped messages, and rapidly toggling between a slow-loading and fast-loading conversation.

**Acceptance Scenarios**:

1. **Given** User A and User B have no existing direct conversation, **When** both initiate a direct chat with each other simultaneously, **Then** both converge on the single created conversation and its valid encryption key, and subsequent messages from both users decrypt and verify cleanly across application restarts.
2. **Given** a background session or key-sync operation is in flight, **When** the user signs out before the operation completes, **Then** the completed background operation never writes session credentials back to memory or local protected storage.
3. **Given** a session token refresh completes while another operation is updating cached keys or profile metadata, **When** both finish, **Then** the newest refreshed session tokens and updated fields are both preserved without corrupting the local protected session file.
4. **Given** User A has active conversations, contacts, unsent composer drafts, notification toasts, and unread counts, **When** User A signs out and User B signs in within the same window, **Then** the window title resets on sign-out and User B sees zero conversations, contacts, drafts, or notification previews belonging to User A.
5. **Given** a stored message has corrupted ciphertext or an invalid signature, **When** the sender attempts to edit it, **Then** the edit fails closed with a verification error and does not overwrite or re-sign the message.
6. **Given** a verified message envelope declares an attachment whose encrypted media reference is missing from the stored record, **When** any participant loads that message, **Then** the message fails closed as unverified with all content blocked.
7. **Given** Conversation A takes longer to load than Conversation B, **When** the user selects Conversation A and immediately selects Conversation B, **Then** Conversation B displays only Conversation B's messages and pinned items even after Conversation A's request finishes later.

---

### User Story 4 - Restore History Pagination, Media Save/Copy & Accurate Unread/Seen Tracking (Priority: P1)

Users browsing active, long-lived conversations must be able to load earlier message history beyond the latest 50 messages, save or copy decrypted media attachments directly from the chat interface, retain accurate unread counts and seen receipts even past 1,000 total reads, and view more than 64 media attachments across a session without memory-cache breakdown.

**Why this priority**: All four workflows are visibly broken in everyday desktop usage (Findings #7, #8, #9, #15) once a conversation grows beyond a handful of messages or attachments.

**Independent Test**: Can be fully tested in a conversation with over 100 messages, over 1,000 read records, and over 65 attachments by paging backward through history, saving and copying an image attachment in the desktop app, verifying unread counts and seen indicators on the newest messages, and verifying images still load after 65+ distinct media views.

**Acceptance Scenarios**:

1. **Given** a conversation contains 120 messages and the latest 50 are displayed, **When** the user activates "Load earlier messages" repeatedly, **Then** each click loads and prepends the next older page in chronological order (including against a live remote server) until the earliest message is reached, with zero duplicate messages.
2. **Given** a verified decrypted image or video attachment is displayed in the desktop app, **When** the user clicks "Download attachment" or "Copy image", **Then** downloading opens a native Windows "Save As" dialog prefilled with a sanitized filename and writes directly from trusted memory to the chosen path, and copying places the decoded image directly onto the Windows clipboard from trusted memory without loosening browser fetch security policies.
3. **Given** a conversation has accumulated more than 1,000 historical read records, **When** a participant receives and reads a new message, **Then** the sender sees the accurate "Seen by" indicator on the new message and the reader's unread count drops accurately to zero.
4. **Given** a user views 70 distinct media attachments in one session (each well within the total memory ceiling), **When** the 65th through 70th attachments are loaded into the in-memory media cache, **Then** evicted items have their byte count reclaimed accurately so the cache continues holding up to 64 recent items within the 150 MB ceiling rather than collapsing to a single item.

---

### User Story 5 - Maintain Resilient Real-Time Delivery & Scalable Multi-Chat Performance (Priority: P2)

Users keeping the desktop app open for hours across network changes, laptop sleep/wake cycles, and multi-chat activity expect real-time messages, online presence, typing indicators, pins, and read receipts to keep flowing without manual re-login, and expect opening chats or sending messages to stay fast even with dozens of conversations and large media files.

**Why this priority**: Silent real-time disconnects after an hour or network blip make a chat app unusable without restarts (Finding #10), while sequential per-item network storms and eager media downloads cause severe latency and rate-limit failures under normal multi-chat load (Finding #14).

**Independent Test**: Can be fully tested by verifying initial online presence on sign-in, cross-device typing indicator delivery, automatic real-time recovery after a dropped connection and after session token renewal, and measuring request amplification and load time when opening a 50-message chat with attachments and sending messages across 20 conversations.

**Acceptance Scenarios**:

1. **Given** User B is already online before User A opens the app, **When** User A signs in, **Then** User B immediately appears online without needing to disconnect and reconnect.
2. **Given** User A and User B have the same conversation open on separate devices, **When** User A types in the composer, **Then** User B sees User A's typing indicator in real time and it clears automatically after typing stops.
3. **Given** User A has an active real-time session, **When** network connectivity drops temporarily, the computer wakes from sleep, or the session authentication token renews after expiration, **Then** real-time delivery automatically reconnects with fresh credentials and resumes delivering messages, reads, pins, and presence without requiring sign-out.
4. **Given** a user has 20 active conversations and opens a 50-message chat containing multiple large video/image attachments and read receipts from 5 group members, **When** the conversation opens, **Then** decrypted text messages render promptly without waiting to download every attachment upfront, avatars and profiles are reused rather than re-fetched per message/receipt, and sending a single message updates the interface without triggering multiple full sidebar reloads.

---

### User Story 6 - Close Automated Test Gaps, Fix Misleading Fingerprints & Reduce Attack Surface (Priority: P3)

Maintainers and security-conscious users need automated tests that actually catch access-control, live query serialization, real-time protocol, and cache-eviction bugs before release; honest cryptographic key fingerprints in the UI; and a lean dependency and code footprint free of unused packages, dead commands, and duplicated helper logic.

**Why this priority**: Existing automated tests passed despite severe production defects because critical layers were untested (Finding #18), while unused dependencies, dead code, duplicated storage helpers, and misleading non-cryptographic fingerprints inflate security surface and maintenance cost (Finding #20).

**Independent Test**: Can be fully tested by running the automated test suite to verify explicit regression coverage for every remediated boundary, verifying unused packages and dead commands are absent, confirming no behavioral regressions after deduplicating/splitting frontend helpers, and confirming displayed identity/channel fingerprints change when actual cryptographic keys change.

**Acceptance Scenarios**:

1. **Given** the automated test suite is executed, **When** tests run, **Then** dedicated automated tests verify access-control enforcement for private key isolation and group/direct-chat rules, live query formatting for timestamp pagination and scoped read-receipt queries, real-time presence/typing/reconnect framing, and 65-item media cache eviction accounting.
2. **Given** a user inspects their Identity fingerprint in Profile Settings or a Channel fingerprint in the Chat Header, **When** the fingerprint is displayed, **Then** both badges remain visible and are computed inside the trusted core as genuine cryptographic digests—the Identity fingerprint from the user's actual public signing and encryption keys, and the Channel fingerprint from the verified current conversation epoch key—without exposing raw secret key bytes.
3. **Given** the application build manifests and source tree are audited after cleanup, **When** checking dependencies and code paths, **Then** unused third-party packages, unreachable commands, dead attachment validators, and triplicated preference-list helpers are removed or consolidated with all user-facing features intact.

---

### Edge Cases

- **Group last member leaves**: When the final remaining member leaves a group, the group and all its associated records are deleted cleanly without requiring a new epoch key.
- **Host voluntarily leaves with remaining members**: Host ownership transfers deterministically to the earliest-joined remaining member, and the departing former host never generates the post-leave encryption epoch key.
- **Re-adding a previously removed member**: When a current member explicitly adds a previously removed user back to a group, that member receives the authorized historical and current keys according to existing group-history sharing rules; without being re-added, they remain permanently blocked from rotating or reading new epochs.
- **Attachments larger than cache ceiling or evicted before save/copy**: If a user attempts to download or copy an attachment whose entry was evicted from the in-memory cache, the application transparently re-fetches and re-verifies it (failing closed if tampered) or displays a clear non-crashing error if unavailable.
- **Timestamps with identical second or fractional subseconds**: History pagination using timestamp cursors handles subsecond precision and deduplicates boundary items cleanly without skipping or repeating messages.
- **Concurrent logout and profile update or key unwrap**: If sign-out occurs at any point between the start and end of an in-flight network request, the in-flight request never resurrects local session state or disk credentials.
- **Offline mode or prolonged disconnect**: Automatic real-time reconnection uses bounded exponential backoff so offline devices do not spin CPU or flood the network, and resumes immediately when connectivity returns.
- **Empty or zero-byte media / invalid paths**: Lazy attachment loading still verifies cryptographic integrity before serving bytes and fails closed on missing or corrupted blobs.

## Requirements *(mandatory)*

### Functional Requirements

#### Security & Authorization Boundaries
- **FR-001** *(Finding #1)*: The system MUST isolate each user's encrypted private key backup and key-derivation salt so that only the owning authenticated user can read or write them; profile lookups and contact additions for other users MUST return only public profile details and public keys.
- **FR-002** *(Finding #2)*: Group member removal and self-leave operations MUST verify active membership of the target user before mutating group state, MUST fail if the target is not an active member, and MUST verify that every recipient of a newly distributed group epoch key is an active remaining member of that group.
- **FR-003** *(Finding #3)*: Direct member edits to conversation records MUST NOT permit changing group host ownership, decreasing or arbitrarily setting the encryption epoch, or altering conversation type or direct-chat pair identity; non-host members MUST be restricted to authorized operations such as renaming a group.
- **FR-004** *(Finding #4)*: The auto-updater MUST NOT embed or fall back to any well-known or weak default signing public key; builds lacking a configured official release public key MUST fail closed and disable update installation, and production builds MUST NOT allow external runtime configuration to override the trusted signing public key or update feed location.
- **FR-005** *(Finding #5)*: When a member voluntarily leaves a group with remaining participants, the departing member MUST NOT generate the post-leave encryption epoch key; instead, the group MUST be marked as requiring rekey, and any remaining member MUST automatically generate and distribute the next epoch key exclusively to remaining members (serialized atomically on the server so concurrent senders converge cleanly on a single new epoch) before encrypting the first post-leave message.
- **FR-006** *(Finding #6)*: Direct conversation creation and lookup MUST derive the canonical pair identifier exclusively from the two verified participating user identities and MUST reject or prevent arbitrary caller-supplied pair identifiers from probing or pre-claiming another pair's direct conversation.

#### Integrity, Session Safety & Race Prevention
- **FR-007** *(Finding #11)*: When two users initiate a direct conversation with each other concurrently, the losing initiator MUST NOT cache its discarded locally generated epoch key under the winning conversation's identifier and MUST instead retrieve and verify the winning conversation's wrapped epoch key.
- **FR-008** *(Finding #12)*: Session state updates (such as caching unwrapped epoch keys, rotating authentication tokens, or updating profile fields) MUST verify the same user is still signed in before mutating only the changed fields, MUST never resurrect a signed-out session in memory or on disk, and MUST write local protected session storage atomically.
- **FR-009** *(Finding #13)*: Signing out MUST immediately clear all in-memory user state in the user interface—including conversations, contacts, messages, pinned items, unsent drafts, notification toasts, unread title counters, typing state, online presence, and open drawers/modals—before displaying the authentication screen.
- **FR-010** *(Finding #16)*: Editing a message MUST fail closed if the existing message cannot be decrypted and verified (never stripping attachment or reply references and re-signing corrupted content), and decrypting any message whose verified envelope declares an attachment MUST fail closed if the associated encrypted media reference is missing.
- **FR-011** *(Finding #17)*: Switching conversations MUST discard stale in-flight message and pinned-message responses from previously selected conversations so that only the currently active conversation's content is rendered and marked seen.

#### Core Functional Correctness & Media Handling
- **FR-012** *(Finding #7)*: "Load earlier messages" pagination MUST pass the oldest loaded message's timestamp cursor in a standard transport-safe format accepted by both local and live remote backends, prepending older pages without errors or duplicate messages.
- **FR-013** *(Finding #8)*: Downloading a decrypted attachment MUST open a native Windows "Save As" dialog prefilled with a sanitized filename and write decrypted bytes directly from trusted memory to the user-chosen path, and copying a decrypted image MUST place the image onto the Windows clipboard directly from trusted memory, keeping browser fetch security policies strictly locked down and writing zero unencrypted temporary files to unmanaged locations.
- **FR-014** *(Finding #9)*: Read-receipt retrieval MUST be scoped to the relevant message set (never relying on an unbounded full-conversation query subject to backend row limits), and unread message counting MUST remain accurate past 1,000 historical read records per conversation.
- **FR-015** *(Finding #15)*: The bounded in-memory decrypted media cache MUST accurately decrement tracked memory usage whenever an entry is evicted due to either the entry-count ceiling (64 items) or the byte-size ceiling (150 MB), preserving full cache capacity indefinitely across long sessions.
- **FR-016** *(Finding #19)*: Update installer downloads (up to 100 MB) MUST NOT be aborted by a short total-request timeout; the updater MUST separate connection setup, manifest fetch timeout, and per-chunk download inactivity timeout so steady downloads on slower links succeed while stalled transfers still fail cleanly.

#### Real-Time Resilience & Multi-Chat Scalability
- **FR-017** *(Finding #10)*: Real-time synchronization MUST (a) automatically reconnect with bounded backoff after connection loss or wake-from-sleep using refreshed credentials, (b) refresh authentication on active real-time sessions when session tokens renew, (c) hydrate the initial online presence state immediately upon connecting, and (d) subscribe to and deliver live typing indicators for the active conversation across devices.
- **FR-018** *(Finding #14)*: Loading conversations, opening message histories, updating unread badges, and handling incoming real-time updates MUST eliminate per-item sequential fetch storms by batching profile lookups, caching profiles and avatars in memory, automatically downloading, verifying, and decrypting images and GIFs lazily on demand as each attachment enters view (and loading videos on metadata/playback) rather than blocking conversation open, and updating sidebar state incrementally instead of triggering redundant full reloads per message.

#### Verification, Honest Security Indicators & Code Hygiene
- **FR-019** *(Finding #18)*: Automated verification MUST include (a) offline default-suite regression tests covering mock-server timestamp pagination encoding, scoped read-receipt queries, real-time presence/typing/reconnect framing, concurrent direct-chat key-cache protection, session logout/refresh race safety, and 65-item media cache eviction accounting, and (b) a dedicated runnable live-database access-control test suite verifying private-key backup isolation, group epoch/ownership boundaries, and direct-chat pair enforcement against a local database instance without blocking offline default test runs.
- **FR-020** *(Finding #20)*: Both the Identity and Channel fingerprint badges MUST remain in the interface and MUST be computed inside the trusted core as genuine cryptographic digests—Identity from the user's real public signing and encryption keys, and Channel from the verified current conversation epoch key—without exposing raw private or symmetric key bytes to the UI layer, replacing the non-cryptographic identifier hashes.
- **FR-021** *(Finding #20)*: Unused third-party dependencies, unreachable commands, dead helper utilities, and duplicated user-preference storage logic MUST be removed or consolidated, and oversized multi-responsibility helper modules MUST be split cleanly by domain responsibility without regressing existing functionality.

### Key Entities

- **Private Key Backup**: Per-user encrypted identity key bundle and key-derivation salt owned exclusively by a single user and accessible only to that authenticated user.
- **Group Encryption Epoch**: Sequential versioned encryption key state for a group conversation; advances only under authorized membership changes and is generated solely by an active remaining member.
- **Direct Conversation Pair**: Canonical, system-derived unordered pair binding exactly two mutual contacts to at most one direct conversation.
- **Protected Local Session**: User-scoped encrypted credential and epoch-key cache persisted atomically on the local Windows device and fully purged on sign-out.
- **Read Receipt Window**: Scoped read-status records linked to specific displayed messages, paired with server-side unread aggregation independent of total historical read volume.
- **Decrypted Media Cache Entry**: In-memory, zeroized decrypted media payload tracked by both item count (max 64) and total byte budget (max 150 MB) with exact eviction accounting.
- **Cryptographic Fingerprint**: Short human-verifiable digest derived cryptographically from real identity public keys or verified conversation key material.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of adversarial access-control scenarios (dumping another user's private key backup, outsider/removed-member epoch rotation, non-host ownership hijack or epoch downgrade, departing-member post-leave decryption, and third-party direct-chat probing or hijacking) are rejected fail-closed in automated verification.
- **SC-002**: 100% of unauthorized update scenarios (missing embedded signing key, all-zero fallback key signature, runtime signing-key/URL override in release mode) are blocked fail-closed, while a valid 30–100 MB signed installer completes downloading reliably on a 500 KB/s link (>60 seconds transfer time).
- **SC-003**: Users can paginate backward through 150+ messages across 3 or more consecutive "Load earlier messages" clicks with 0 cursor errors and 0 duplicate messages in both local and live remote modes.
- **SC-004**: Users can save decrypted attachments and copy decrypted images to the clipboard on the first attempt with 100% success inside the packaged desktop app while maintaining zero unencrypted temporary attachment files on unmanaged disk paths.
- **SC-005**: In conversations exceeding 1,500 read records, 100% of newly read messages reflect accurate "Seen by" status and accurate unread counts (0 stuck unread badges).
- **SC-006**: After 75 distinct attachment views within a single session, the in-memory media cache maintains accurate byte accounting (0 leaked byte drift) and retains up to 64 recent items within the 150 MB ceiling.
- **SC-007**: Real-time delivery automatically recovers within 10 seconds of network restoration or session token renewal without re-login; already-online contacts display as online within 2 seconds of sign-in; typing indicators appear on peer devices within 1 second.
- **SC-008**: Opening a 50-message conversation containing 10 media attachments and 5 group participants completes initial text rendering in under 1 second (reducing network requests per chat open by at least 80% compared to the baseline per-item fetch behavior), and sending a message triggers at most 1 incremental conversation update instead of 3 full sidebar reloads.
- **SC-009**: Signing out clears 100% of prior-account UI state (0 leaked drafts, conversations, toasts, or unread title counts upon subsequent sign-in by another user in the same window) and background tasks finishing post-logout leave 0 resurrected session files.
- **SC-010**: All unused dependencies (5 packages), unreachable commands, dead utilities, and duplicated storage helpers identified in the audit are removed, and 100% of existing plus newly added automated security, integration, and unit tests pass without regression.

## Assumptions

- **Scope Boundary**: This specification covers all 20 numbered findings from the repository audit (Must fix #1–#17 and Should fix #18–#20). The 9 smaller omitted audit notes are out of scope for this specification unless explicitly added later.
- **Post-Leave Group Rekey Flow**: When a member voluntarily leaves a group with remaining members, the departing member's membership is removed and the group is flagged as needing rekey; any remaining member sending the next message automatically generates and distributes the next sequential epoch key to remaining members under an atomic server guard (if two members send concurrently, the second adopts the epoch established by the first) before encrypting their message. Historical messages prior to departure remain encrypted under prior epochs as designed.
- **Authentic Fingerprints Retained in UI**: Rather than removing the Identity and Channel fingerprint badges from the interface, authentic truncated cryptographic digests derived from actual public keys or verified conversation epoch keys inside the trusted core will replace the non-cryptographic identifier hashes so existing user workflows remain intact and trustworthy.
- **Lazy Media Loading**: Opening a conversation will fetch and decrypt message text, reply previews, and metadata immediately, while encrypted images and GIFs are automatically downloaded, verified, and decrypted on demand as each attachment enters view (and videos load on metadata/playback) or when explicitly saved/copied, with zero extra click-to-load gate.
- **Backward Compatibility for Existing Deployments**: Existing deployment data upgrades will migrate existing user key backups cleanly without forcing existing accounts to re-register or lose message history.
- **Development vs. Production Updater Overrides**: Local development and automated test builds may retain controlled override hooks for local update testing, while production builds strictly enforce the build-time embedded public key and update feed location.
- **Platform Scope**: Target platform remains Windows 10/11 desktop in compliance with the project Constitution (v1.0.0).
