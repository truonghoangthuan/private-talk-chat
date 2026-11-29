# Feature Specification: Full-Repository Audit Remediation & Hardening

**Feature Branch**: `012-fix-audit-items`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Fix all the 15 audit items for me"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Tamper-Resistant Account Security, Blocking & Update Authenticity (Priority: P1)

A Bloop user relies on account recovery throttling to stop brute-force guessing, changes their master password without risking permanent key loss on flaky networks, blocks abusive contacts knowing existing direct chats are immediately silenced, and receives software updates whose release notes and download source cannot be spoofed.

**Why this priority**: Directly closes critical security and account-loss exposures (unlimited online recovery attempts, split-brain password/key rotation, direct-message block bypass, and unauthenticated update manifest fields).

**Independent Test**: Submit 5 incorrect account recovery keys and verify the 6th attempt is locked out for 15 minutes even with a valid key; simulate a mid-operation failure during password change and verify login credentials and encrypted key backups never diverge; block an existing contact who already shares a 1-to-1 chat and verify neither user can send new messages, attachments, or reactions in that chat; tamper with the download URL or release notes in an update manifest and verify the update check rejects the manifest before any installer download starts.

**Acceptance Scenarios**:

1. **Given** an account has an offline recovery backup enabled, **When** someone submits 5 consecutive invalid recovery keys, **Then** each failed attempt is permanently recorded and the account's recovery flow is locked for 15 minutes, rejecting any further recovery attempts (valid or invalid) until the lockout expires.
2. **Given** an authenticated user submits a password change, **When** the update succeeds, **Then** both sign-in authentication and backed-up private keys require the new password; **When** a network or server interruption occurs mid-request, **Then** neither change commits and the user retains full access to both sign-in and private keys under their previous password.
3. **Given** User A and User B already share an existing 1-to-1 direct conversation and User B blocks User A, **When** either user attempts to send a message, upload an attachment, or add a reaction in that direct conversation, **Then** the action is rejected fail-closed with zero desktop notifications delivered to User B, while shared multi-user group chats remain unaffected.
4. **Given** the application checks for a new release, **When** the update manifest's download URL, installer filename, or release notes have been altered after signing—or when the download URL points outside the official release repository origin—**Then** verification fails closed before displaying release notes as trusted or downloading any bytes.

---

### User Story 2 - Atomic Group Membership & Clean Session Transitions (Priority: P1)

A user adding contacts to groups, leaving or being removed from groups, switching accounts, recovering an account, or setting per-chat notification levels gets consistent membership state, clean real-time sidebar updates, isolated account memory, and durable notification preferences.

**Why this priority**: Eliminates stranded keyless group members, ghost groups remaining after removal, stale queued messages retrying for departed groups, residual cross-account memory, and lost `Mentions Only` alert settings.

**Independent Test**: Simulate an interrupted group member invitation and confirm the invitee is never added without group keys; kick a member from a group while they are online and confirm the group disappears from their sidebar immediately and purges queued messages for that group; switch from Account A to Account B via login and verify prior in-memory caches clear; recover an account with queued outgoing messages and verify queued delivery starts immediately; set a chat to `Mentions Only`, sign out, sign back in, and verify `Mentions Only` remains active.

**Acceptance Scenarios**:

1. **Given** a group member invites an accepted contact into a group, **When** the invitation succeeds, **Then** membership and all required group encryption keys are recorded together; **When** the operation is interrupted mid-flight, **Then** the contact is not left as a keyless member and can be invited cleanly on retry.
2. **Given** a user is removed from a group by the host or leaves the group (on the current device or another active session), **When** the membership removal occurs, **Then** the group is immediately removed from the user's conversation list in real time and any unsent queued outgoing messages for that group are discarded.
3. **Given** an application session previously loaded media, search entries, profiles, avatars, or pasted attachments, **When** a user signs in (including switching accounts), **Then** all prior in-memory session caches are cleared before the new session activates; **When** a user completes account recovery, **Then** any restored queued outgoing messages begin sending automatically without waiting for another manual send.
4. **Given** a user configures a conversation's alert mode to `Mentions Only`, **When** the user signs out and signs back into the same account, **Then** the conversation retains its `Mentions Only` alert setting across both foreground UI controls and background notification filtering.

---

### User Story 3 - Reliable Outbox Delivery & Lossless Timeline Navigation (Priority: P1)

A user sending messages over unstable networks or jumping back to older pinned/searched messages sees accurate reply and media previews while messages are queued, automatic background recovery from brief server hiccups, clear separation when viewing historical slices, and zero skipped messages when scrolling through rapid message bursts.

**Why this priority**: Prevents silently stalled outgoing messages, broken timeline gaps between old jumps and live chat, missing batch-forwarded messages, and stripped context on queued items.

**Independent Test**: Trigger a temporary delivery timeout while the device remains connected to Wi-Fi and confirm the outbox automatically retries after a short delay rather than hanging in `"Queued"` forever; queue an offline reply and an offline image attachment and confirm both render with their reply preview and image indicator immediately; jump to an old pinned message 200 messages back, receive a new live message, and confirm the historical view does not weld live messages directly onto old history without a `"Jump to present"` action; batch-forward multiple messages created within the same millisecond and paginate backward across them with zero missing items.

**Acceptance Scenarios**:

1. **Given** an outgoing message encounters a temporary network or service error while the operating system still reports an active connection, **When** retries remain available, **Then** the outbox automatically schedules timed backoff retries until delivery succeeds or retry attempts are exhausted (at which point the message shows `"Failed"` with manual Retry and Cancel actions).
2. **Given** a user queues an outgoing message while offline that replies to an earlier loaded message or includes an image/video attachment, **When** the queued message appears in the timeline, **Then** it displays the target message's reply preview and the correct attachment category (`image`, `video`, or `file`) immediately.
3. **Given** a user jumps to an older message via search results or pinned messages that lies outside the latest loaded timeline window, **When** new real-time messages arrive in that conversation, **Then** the timeline indicates the user is viewing older history with a one-click `"Jump to present"` control that reloads the latest window cleanly rather than creating an invisible missing gap.
4. **Given** multiple messages in a conversation share the exact same creation timestamp down to the millisecond, **When** the user scrolls upward to load older pages, **Then** every message is returned in deterministic order with zero duplicates and zero skipped messages.

---

### User Story 4 - Bounded Search & Fast Reaction/Deletion Responsiveness (Priority: P2)

A user searching across years of encrypted messages, scrolling reaction-heavy group chats across multiple key rotations, or deleting a sent message gets fast results without unbounded memory growth or repetitive per-item stalls.

**Why this priority**: Ensures the desktop client remains responsive and memory-bounded at the target workload of 10,000+ historical messages and multi-epoch 100-member groups.

**Independent Test**: Run a global search on an account with 10,000+ historical messages and verify recent matches return quickly while the in-memory search index stays within its configured capacity ceiling; load a message page containing reactions across several historical group key epochs and verify keys unlock in a single consolidated pass; delete a sent message and verify completion without extra round-trips for wiped metadata.

**Acceptance Scenarios**:

1. **Given** a user searches across conversations with thousands of historical messages, **When** the search executes, **Then** recent conversation history is searched first without blocking on decrypting unlimited historical archives, and the in-memory search index enforces a strict maximum entry/memory bound by evicting oldest indexed entries.
2. **Given** a conversation page contains reactions authored across multiple historical group key epochs, **When** the page loads, **Then** all required historical keys are unlocked in a consolidated batch rather than repeating separate fetches and local state writes per reaction.
3. **Given** a user deletes one of their own sent messages, **When** the removal completes, **Then** the wiped placeholder state is returned immediately without issuing redundant queries for pins, read receipts, or duplicate message lookups.

---

### User Story 5 - Transactional Security Suite & Lean Codebase Hygiene (Priority: P3)

Maintainers and security reviewers can run an up-to-date live server access-control verification suite covering current features, and work within focused, single-purpose modules free of dead helpers, duplicate platform utilities, duplicate UI state, and unused mobile assets.

**Why this priority**: Restores automated verification against real database transaction semantics (preventing regressions like rolled-back lockout counters) and reduces maintenance and audit surface area across the repository.

**Independent Test**: Execute the server-side access-control test suite end to end against a live transactional database and confirm 100% pass across contact requests, direct-chat blocks, reactions, and recovery lockouts; run automated client and desktop test suites against active production session/media entry points after removing unreferenced helpers, duplicated atomic-write and pin-state logic, and unused mobile icon files.

**Acceptance Scenarios**:

1. **Given** a live database environment with all schema migrations applied, **When** the automated access-control verification suite runs, **Then** it executes cleanly end to end using current contact-request operations and verifies direct-chat block rejection, reaction rules, and persistent recovery lockout counters.
2. **Given** the desktop codebase and test suite, **When** unused read-receipt helpers, test-only duplicate session/media wrappers, duplicated atomic file-replace logic, duplicate sidebar pin state, duplicate logout cleanup steps, and unused mobile icon assets are removed and oversized multi-responsibility backend files are split by responsibility, **Then** all existing user-facing workflows and security tests pass with reduced code volume and zero added dependencies.

---

### Edge Cases

- **Valid recovery key entered during active 15-minute lockout**: Must still be rejected fail-closed without resetting or extending the lockout window until the cooldown expires, after which a valid key succeeds and resets the failed counter to zero.
- **Unblocking a user with an existing historical 1-to-1 conversation**: Once unblocked (and assuming no reverse block exists), direct messaging in that conversation resumes only when permitted by contact/membership rules without corrupting historical decrypted messages.
- **Kicked from a group while currently viewing that group**: Must clear the active conversation selection (or return safely to the empty workspace state), close any open group settings drawer for that group, and discard queued outbox items for that group without crashing.
- **Jumping to a pinned message that is already inside the latest loaded timeline page**: Should scroll smoothly in place without marking the timeline detached from present or triggering unnecessary reloads.
- **Outbox backoff retry firing while session is Quick-Locked or signed out**: Scheduled background retries must exit safely as a no-op whenever the vault is locked or unauthenticated, resuming automatically after unlock.
- **Search query when older unindexed messages exist beyond the bounded search window**: Searches within a specific conversation may progressively scan older pages up to a bounded scan limit while evicting oldest cached entries so total memory never exceeds the cap.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST persist every failed account recovery attempt and enforce a 15-minute lockout after 5 consecutive failed attempts even when rejecting an invalid recovery credential.
- **FR-002**: System MUST update account sign-in credentials and re-encrypted identity key backups atomically in a single all-or-nothing operation during password change so partial network or server failures never leave credentials and key backups out of sync.
- **FR-003**: System MUST reject new messages, media uploads, and message reactions fail-closed inside any existing 1-to-1 direct conversation whenever either participant has blocked the other, while keeping multi-user group conversations unaffected.
- **FR-004**: System MUST cryptographically authenticate the installer download URL, installer filename, and release notes alongside version, size, and installer digest in release manifests, and MUST reject update manifests whose installer URL points outside the official release origin.
- **FR-005**: System MUST record new group membership and all corresponding wrapped group keys atomically in one all-or-nothing operation when adding a group member.
- **FR-006**: System MUST remove a group conversation from the user's active workspace in real time whenever the user's membership is deleted (via host removal or voluntary leave on any session) and MUST purge any queued outbox messages targeting that conversation.
- **FR-007**: System MUST preserve timeline continuity when jumping to older searched or pinned messages outside the latest loaded window by marking the timeline as viewing historical context and providing a `"Jump to present"` action before merging newer live history.
- **FR-008**: System MUST paginate conversation history using a deterministic tie-breaker alongside message creation time so messages created within the same millisecond are never skipped or duplicated.
- **FR-009**: System MUST schedule automatic timed backoff retries (up to 3 attempts) when queued outbox messages fail with a transient network/service error while the device remains online, and MUST display accurate reply previews and attachment categories (`image`, `video`, `file`) for queued outbox items in the timeline.
- **FR-010**: System MUST clear all ephemeral in-memory session caches prior to activating a newly signed-in session, MUST automatically start flushing restored outbox items immediately after account recovery, and MUST persist per-conversation `Mentions Only` alert modes across sign-out and sign-in.
- **FR-011**: System MUST bound the in-memory decrypted message search index to a fixed maximum capacity (evicting oldest entries when full, zeroizing evicted text, and clearing completely on lock or sign-out) and MUST avoid unbounded sequential full-archive downloads on initial global search.
- **FR-012**: System MUST unlock required historical conversation keys in a consolidated batch before decrypting message reactions and MUST return wiped message state on message deletion without redundant follow-up lookups for wiped metadata.
- **FR-013**: System MUST preserve all existing Bloop security invariants across every fix: zero server plaintext, zero private or raw keys crossing the UI boundary, RAM-only decrypted attachments, fail-closed verification errors, and zero secret leakage in logs or error messages.
- **FR-014**: System MUST maintain an executable transactional access-control verification suite covering current contact-request flows, direct-chat block enforcement, message reaction rules, and persistent recovery lockout counters, plus automated negative tests for every security-sensitive fix.
- **FR-015**: System MUST remove unreferenced legacy read-receipt helpers, consolidate test-only duplicate session/media entry points onto active production paths, deduplicate atomic local file replacement and pinned-conversation state, remove unused mobile icon assets, and split oversized multi-responsibility backend modules by domain responsibility without adding new external dependencies.

### Key Entities *(include if feature involves data)*

- **Recovery Lockout State**: Tracks consecutive failed recovery attempts and lockout expiration timestamp on an account's key backup record, persisting durably across rejected recovery requests and resetting to zero upon successful recovery.
- **Signed Release Manifest**: Represents a published desktop release descriptor binding version, installer filename, download URL, byte size, installer digest, and release notes digest under one release signature.
- **Timeline Window State**: Tracks whether the open conversation timeline is anchored to live present messages or viewing a detached historical window around a searched/pinned message, along with composite pagination cursors (`timestamp` + `message identifier`).
- **Bounded Search Index**: Represents an in-memory, capacity-capped collection of verified decrypted message snippets scoped to the active unlocked session with oldest-entry eviction and zeroization on eviction/lock.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of invalid recovery attempts increment the persistent failure counter, and a 6th recovery attempt within 15 minutes is rejected 100% of the time in transactional database verification.
- **SC-002**: 0% of simulated mid-flight interruptions during password rotation or group member invitation leave an account with mismatched password/key backups or a group member with zero decryption keys.
- **SC-003**: 100% of message sends, attachment uploads, and reaction attempts inside an existing 1-to-1 chat between blocked users are rejected fail-closed, and 100% of update manifests with tampered URLs, filenames, or release notes are rejected prior to installer download.
- **SC-004**: Removing or leaving a group updates the affected user's open sidebar within 2 seconds and leaves 0 orphaned outbox items for that group.
- **SC-005**: 100% of messages created within the same millisecond are preserved across backward pagination with zero gaps, and 100% of transient single-blip delivery timeouts recover automatically within 15 seconds without manual app restart.
- **SC-006**: Initial global search on an account with 10,000+ historical messages returns recent matches in under 2 seconds while keeping in-memory search index size strictly at or below its configured cap (default 10,000 messages / 32 MiB).
- **SC-007**: 100% of per-conversation alert modes (`All Messages`, `Mentions Only`, `Muted`) survive sign-out and sign-in, and 100% of queued offline replies and media items display accurate reply context and attachment kind immediately upon queuing.
- **SC-008**: Net repository source volume decreases (at least 200 lines of dead/duplicated code and 18 unused mobile icon files removed) with 0 new external dependencies added and 100% of automated test suites passing.

## Assumptions

- **Update Manifest Compatibility**: Because the release-signing tool and desktop client ship from the same repository, expanding the signed manifest payload applies to newly generated releases going forward while maintaining strict fail-closed rejection on signature mismatch.
- **Direct Chat History When Blocked**: Blocking a user prevents any new messages, media uploads, or reactions in an existing 1-to-1 chat from either side, while existing already-delivered history remains locally readable to participants unless deleted.
- **Bounded Search Defaults**: Global search indexes up to the most recent 200 messages per conversation on initial hydration (and caps total indexed entries at 10,000 messages / 32 MiB in memory with oldest-first eviction), keeping global search fast and predictable without server-side plaintext indexing.
- **Minimal-Change Discipline**: Every fix reuses existing project patterns, cryptographic primitives, and UI components without introducing new external dependencies, speculative abstractions, or unrelated visual redesigns.
