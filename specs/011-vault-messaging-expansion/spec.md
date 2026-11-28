# Feature Specification: Vault Messaging Expansion & Desktop Security Suite

**Feature Branch**: `011-vault-messaging-expansion`

**Created**: 2026-11-27

**Status**: Draft

**Input**: User description: "Tier 1 (General Encrypted File Attachments, Auto-Lock on Idle + Windows Session Lock, Contact Requests & Block/Remove Contact, Encrypted Full-History & Global Search, Real Offline Outbox Queue + Failed-Message Retry), Tier 2 #7 (Fenced Code Blocks + Blockquotes + Copy-Code Button), Tier 3 #11 (Change Password + Offline Recovery Key), #13 (Notification Sounds + Per-Group Mentions Only Mode), #14 (Message Forwarding & Multi-Select), #15 (Custom Frameless Windows Titlebar / Mica Backdrop)"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - General Encrypted File Attachments (Priority: P1)

A Bloop user shares everyday work and personal files—such as PDFs, ZIP archives, office documents, spreadsheets, logs, and source code files—inside 1-to-1 and group chats with the same end-to-end encryption and integrity guarantees as images and videos, saving received files explicitly to disk without ever auto-opening or executing them.

**Why this priority**: Desktop messaging frequently requires sharing documents and archives, not only images and videos. Lifting the media-only limitation unlocks core daily productivity while preserving zero-server-plaintext security.

**Independent Test**: Attach a PDF, a ZIP archive, and a plain-text source file (up to 50 MB) via file picker or drag-and-drop; verify each renders as a clean file card displaying filename, file type badge, and file size; verify the server only ever stores encrypted bytes; verify clicking Save prompts a save location and verifies cryptographic integrity before writing to disk; verify tampered files fail closed with a warning and are never saved.

**Acceptance Scenarios**:

1. **Given** an authenticated user in any conversation, **When** the user attaches a document, archive, text, or code file up to 50 MB (via file picker or drag-and-drop), **Then** the file is encrypted on the sender's device before upload and renders in the conversation as a structured file card showing the file name, type indicator, size, and an explicit Save action.
2. **Given** a recipient views a verified file attachment card, **When** the recipient clicks Save, **Then** the application verifies integrity before prompting for a destination path and writes the file only to the user-selected location, never automatically executing or opening the file.
3. **Given** an attachment has a potentially executable file type (such as an installer or script), **When** the recipient chooses to save it, **Then** the application displays an explicit safety confirmation warning before saving; **When** any attachment fails integrity or signature verification, **Then** saving is blocked fail-closed with a verification warning.

---

### User Story 2 - Automatic Vault Locking on Idle & Windows Session Lock (Priority: P1)

A security-conscious Windows user leaves their desk or locks their computer (`Win+L`) and trusts Bloop to automatically seal the vault—purging active decrypted messages and keys from memory behind the password unlock screen—without needing to remember manual Quick Lock every time.

**Why this priority**: Closes the physical-access security gap when a user steps away from their desktop or locks Windows.

**Independent Test**: Enable auto-lock on Windows lock and set idle auto-lock to 5 minutes; lock the Windows desktop (`Win+L`) and unlock Windows to verify Bloop is already on the Vault Locked screen; leave the application unlocked and idle past the configured threshold to verify Bloop automatically transitions to Vault Locked and clears decrypted content from active memory.

**Acceptance Scenarios**:

1. **Given** an unlocked Bloop session with "Lock when Windows locks" enabled (default), **When** the user locks their Windows session (`Win+L`, screensaver lock, or sleep/switch user), **Then** Bloop immediately triggers Quick Lock, clears active decrypted content and keys from memory, and requires password unlock upon return.
2. **Given** an unlocked Bloop session with an idle auto-lock timeout configured (`Off`, `5 min`, `15 min`, or `30 min`), **When** no keyboard or pointer input occurs for the configured duration, **Then** Bloop automatically transitions to the Vault Locked screen.
3. **Given** the user is actively typing, scrolling, or interacting with Bloop, **When** input continues within the configured idle window, **Then** the idle timer resets cleanly and never interrupts active use.

---

### User Story 3 - Contact Requests, Removal & Blocking (Priority: P1)

A user controls who can reach them by reviewing and approving incoming contact requests before any mutual contact is established, and can remove accepted contacts or block unwanted accounts to prevent direct messages and group invitations.

**Why this priority**: Prevents unsolicited mutual-contact creation, unwanted direct messages, and forced group additions by anyone who knows or guesses a username.

**Independent Test**: Send a contact request from User A to User B by exact username; confirm User B sees a pending incoming request with Accept, Decline, and Block actions while User A cannot DM or add User B to a group; verify accepting creates mutual contact access, declining deletes the request, removing severs the contact link, and blocking prevents future requests, DMs, and group invites from User A until unblocked.

**Acceptance Scenarios**:

1. **Given** User A submits User B's exact username to add a contact, **When** no accepted relationship or block exists, **Then** a pending contact request is created for User B, User A sees the request as Pending, and User A cannot start a direct chat or add User B to a group until accepted.
2. **Given** User B views an incoming contact request from User A, **When** User B clicks Accept, **Then** both users become accepted mutual contacts; **When** User B clicks Decline, **Then** the request is removed without creating a contact; **When** User B clicks Block, **Then** User A is added to User B's blocked list and the request is rejected.
3. **Given** User B has blocked User A, **When** User A attempts to send a contact request, start a direct chat, or add User B to a group, **Then** the action is rejected fail-closed; **When** User B later unblocks User A, **Then** User A is removed from the blocked list without automatically becoming an accepted contact.
4. **Given** User B removes an accepted contact User A, **When** removal completes, **Then** neither user remains in the other's accepted contact list and neither can add the other to new groups without a new accepted contact request.

---

### User Story 4 - Encrypted Full-History & Global Search (Priority: P1)

A user searching for an old conversation detail or shared filename finds matching messages across the full history of a conversation (`Ctrl+F`) or across all conversations globally (`Ctrl+K` / global search) without ever sending plaintext or search terms to the server.

**Why this priority**: Searching only the most recent 50 messages leaves older encrypted history effectively unsearchable. Full-history and cross-conversation search is essential for any daily chat client.

**Independent Test**: Populate two conversations with more than 100 messages each; search within Conversation A (`Ctrl+F`) for a keyword present only in message #10 (outside the initial 50 loaded) and jump directly to it; run a global search across all conversations for a keyword appearing in both chats and select a result to open that conversation at the matching message; Quick Lock and sign out to verify all local decrypted search data is sealed or purged.

**Acceptance Scenarios**:

1. **Given** a conversation containing more than 50 historical messages, **When** the user opens in-conversation search (`Ctrl+F`) and enters a term that appears only in older messages, **Then** matching older messages are found locally without sending search terms to the server, and selecting a match loads and scrolls directly to that message.
2. **Given** an unlocked user belongs to multiple conversations, **When** the user enters a message query in global search, **Then** matching verified messages (text and attachment filenames) across all accessible conversations appear grouped with conversation title, sender, snippet, and timestamp, and clicking a result opens that conversation at the matched message.
3. **Given** a message is edited or removed, or a user leaves a group, **When** the user subsequently searches, **Then** edited text reflects the updated content and removed messages or departed groups never appear in search results.
4. **Given** the user activates Quick Lock or signs out, **When** the workspace seals or clears, **Then** decrypted search data is inaccessible while locked and completely purged on sign-out, with zero plaintext search files left unencrypted on disk.

---

### User Story 5 - Offline Outbox Queue & Failed-Message Retry (Priority: P1)

A user writing messages during a flaky connection or temporary offline period sees queued messages remain in the timeline with clear pending/failed status, automatically send once connectivity returns, and offer one-click Retry or Cancel on failure without losing drafted text.

**Why this priority**: Eliminates lost messages during brief Wi-Fi drops, VPN reconnects, or server hiccups.

**Independent Test**: Disconnect the network and send two text messages across two conversations; verify both appear in their respective timelines with a queued/pending indicator and survive switching between conversations; restore connectivity and verify both flush automatically in order; simulate a send failure and verify a failed indicator with Retry and Cancel actions appears and Retry delivers the message cleanly.

**Acceptance Scenarios**:

1. **Given** the user's device is offline, **When** the user sends a message (including a reply), **Then** the message enters a local protected outbox queue, appears immediately in the conversation timeline marked as queued/pending, and persists across conversation switches while the session remains unlocked.
2. **Given** one or more messages are queued in the offline outbox, **When** network connectivity is restored, **Then** queued messages are automatically encrypted and sent in original submission order, replacing each queued placeholder with the verified sent message.
3. **Given** a message send fails (due to prolonged disconnect, server rejection, or attachment upload error), **When** failure occurs, **Then** the message remains visible in the timeline with a clear failed state plus one-click Retry and Cancel/Remove actions rather than silently disappearing.
4. **Given** queued messages exist when the user signs out, **When** sign-out completes, **Then** all unsent outbox entries are purged so no account data remains on disk; **When** the session is Quick-Locked, **Then** outbox delivery pauses until the user unlocks.

---

### User Story 6 - Rich Code Blocks, Blockquotes & Message Forwarding / Multi-Select (Priority: P2)

A user reading or sharing structured technical information sees fenced code blocks with one-click copy buttons and clean blockquotes, and can select multiple verified messages to copy, forward to another conversation, or bulk-remove their own messages.

**Why this priority**: Combines high-frequency desktop communication workflows—sharing readable code/quotes and moving verified messages across chats—without bloating the composer.

**Independent Test**: Send a message containing a triple-backtick fenced code block with a language label and a `>` blockquote; verify distinct monospace block rendering with a working Copy button and styled blockquote bar; enter multi-select mode on three verified messages, forward them to another conversation, verify they arrive encrypted with a `"Forwarded"` tag, and bulk-remove two own messages in one confirmed action.

**Acceptance Scenarios**:

1. **Given** a verified message contains triple-backtick fenced code (with optional language tag) or lines prefixed with `>`, **When** rendered in the timeline or pinned view, **Then** fenced code renders in a scrollable monospace block with an optional language label and a one-click Copy button (showing temporary `"Copied"` confirmation), and `>` lines render as visually distinct blockquotes.
2. **Given** a user selects `"Forward"` on a single verified message or selects multiple verified messages in multi-select mode, **When** the user picks a target conversation and confirms, **Then** each selected message's verified text and/or attachment is re-encrypted for the destination conversation and delivered labeled as `"Forwarded"`.
3. **Given** a user activates multi-select mode in a conversation, **When** multiple verified messages are checked, **Then** a contextual action bar displays the selection count with Copy Selected, Forward Selected, and (when all selected belong to the current user) Remove Selected actions, plus Cancel (`Escape`).
4. **Given** a message failed verification or was removed, **When** the user attempts to forward or select it for forwarding, **Then** forwarding is blocked fail-closed so unverified content can never be propagated.

---

### User Story 7 - Password Change & Offline Recovery Key (Priority: P2)

A user can rotate their account password cleanly without losing access to any encrypted conversation history, and can generate an offline recovery key so forgetting their password does not cause permanent, irrecoverable loss of their encrypted identity and chat history.

**Why this priority**: Protects long-term account continuity and security hygiene for zero-knowledge encryption where the server cannot reset keys on the user's behalf.

**Independent Test**: Open Settings, generate an offline recovery key, confirm saving it, and verify it is shown once and never stored in plaintext on the server; change password by providing the current password and a new password, sign out, and sign back in with the new password to verify full access to existing encrypted messages; test account recovery using the saved recovery key + a new password and verify full decryption of prior conversations.

**Acceptance Scenarios**:

1. **Given** an authenticated user opens Security settings to change their password, **When** the user enters their current password and a valid new password (≥8 characters), **Then** the application verifies the current password locally, re-protects the user's private identity keys with the new password, updates account credentials atomically, and preserves full access to all historical encrypted conversations.
2. **Given** an authenticated user generates (or regenerates) an offline recovery key, **When** generation completes, **Then** a high-entropy human-readable recovery key is displayed once with copy/print/save-confirmation safeguards, an encrypted backup copy of the user's private keys protected by the recovery key is stored, and previous recovery keys are invalidated upon regeneration.
3. **Given** a user forgets their password on the Sign In screen, **When** the user selects `"Recover with Recovery Key"`, enters their username, saved recovery key, and a new password, **Then** the application restores their private identity keys locally, re-protects them under the new password, updates account sign-in credentials, and signs the user in with all historical chats intact.
4. **Given** an incorrect current password during password change or an invalid recovery key during recovery, **When** submitted, **Then** the operation fails closed with a clear error message and leaves existing keys and credentials unchanged.

---

### User Story 8 - Notification Sounds, Mentions-Only Mode & Custom Windows Titlebar (Priority: P3)

A user customizes noisy group chats to alert only when they are `@mentioned`, optionally hears a subtle chime on qualifying notifications, and enjoys a seamless dark/light Windows desktop window frame with an integrated titlebar matching Bloop's Sealed Vault aesthetic.

**Why this priority**: Elevates daily desktop comfort and visual cohesion without changing core security invariants.

**Independent Test**: Set a group conversation's alert mode to `"Mentions Only"`; send a regular message from another member and verify zero desktop notification, sound, or in-app toast fires; send a message containing `@<username>` and verify notification and optional sound chime fire according to Notification Privacy settings; inspect the main window in both dark and light modes to verify custom integrated titlebar drag, double-click maximize, Aero Snap, and minimize/maximize/close controls with zero jarring light OS chrome in dark mode.

**Acceptance Scenarios**:

1. **Given** a user opens alert preferences for a conversation (via context menu or Vault Inspector), **When** the user selects `"All Messages"`, `"Mentions Only"`, or `"Muted"`, **Then** `"All Messages"` alerts normally, `"Mentions Only"` fires notifications/sounds/toasts only when a verified incoming message mentions the user's username or replies directly to one of the user's messages, and `"Muted"` suppresses all alerts and excludes the chat from unread badge totals.
2. **Given** a user toggles Notification Sounds on or off in Settings, **When** an unmuted qualifying notification arrives while the window is unfocused (or in a non-active conversation), **Then** a subtle notification chime plays only when sound is enabled and the conversation is not suppressed by Mute or Mentions-Only rules.
3. **Given** the user runs Bloop on Windows 10 or Windows 11 in either dark or light theme, **When** viewing the application window, **Then** an integrated custom titlebar matches the active theme's surface color seamlessly, supports dragging to move, double-clicking to maximize/restore, Windows Snap layouts, and responsive minimize, maximize/restore, and close buttons (respecting `"Minimize to system tray on close"`).

---

### Edge Cases

- **Executable or spoofed file extensions in General File Attachments**: Files with dangerous executable extensions (`.exe`, `.bat`, `.cmd`, `.ps1`, `.msi`, `.vbs`, `.scr`, `.com`) trigger an explicit confirmation prompt before saving; attachment filenames are always sanitized against path traversal or invalid Windows characters.
- **Idle Auto-Lock while media video is playing or file dialog is open**: Active pointer/keyboard events reset idle timer; if auto-lock fires while a modal or media viewer is open, all overlays close immediately and cached decrypted media is cleared from memory.
- **Global Search when a conversation has unverified or removed messages**: Unverified messages (`verification_failed`) and removed messages are never indexed or returned in search results.
- **Offline Outbox with attachments >50 MB or deleted local source file before reconnect**: If a queued file attachment's source file is moved or deleted before reconnection, the queued entry transitions cleanly to a Failed state with a clear error message and Cancel option rather than retrying infinitely.
- **Forwarding a message whose original attachment is no longer in local RAM cache**: Forwarding downloads, cryptographically verifies, and re-encrypts the attachment for the destination conversation without writing unencrypted temporary files to disk; if verification fails, forwarding aborts fail-closed.
- **Password change / recovery interrupted mid-flight**: If network fails after local key re-wrapping but before remote credential update completes, local session remains valid with the prior credentials and no corrupted backup overwrites the server copy.
- **Custom titlebar with Windows DPI scaling & focus-loss privacy blur**: Focus-loss privacy blur covers the entire workspace below or including the titlebar without trapping the user from dragging, minimizing, or closing the window via caption controls.
- **Mentions Only while Quick-Locked**: Because a Quick-Locked session cannot decrypt incoming message text to check for `@mentions`, conversations set to `"Mentions Only"` suppress notifications while Quick-Locked rather than leaking alerts for non-mentions (failing quiet/private).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001 (General Encrypted Files)**: System MUST allow sending and receiving encrypted file attachments of any general document, archive, text, code, or media type up to 50 MB, displaying non-media files as structured file cards (name, type indicator, size, explicit Save button), verifying cryptographic integrity before saving, never auto-executing attachments, and prompting an explicit safety warning before saving executable file extensions.
- **FR-002 (Idle & OS Auto-Lock)**: System MUST support automatic Quick Lock on Windows desktop session lock (`Win+L`, user switch, or OS lock event, enabled by default) and after a configurable inactivity timeout (`Off`, `5 min`, `15 min`, `30 min`), purging decrypted messages, media, search data, and active keys from memory identically to manual Quick Lock.
- **FR-003 (Contact Requests & Blocking)**: System MUST replace unilateral mutual-contact addition with a pending contact request workflow (`Send`, `Accept`, `Decline`), preserve pre-existing mutual contacts as accepted, allow removing accepted contacts, and allow blocking/unblocking users so blocked accounts cannot send requests, start direct chats, or add the blocker to groups (aligning seamlessly with `010-fix-audit-findings` if implemented together or sequentially).
- **FR-004 (Encrypted Full-History & Global Search)**: System MUST allow searching verified message text and attachment filenames across the entire history of the current conversation (`Ctrl+F`) and globally across all accessible conversations without exposing plaintext or search queries to the server, jumping directly to any selected match, excluding removed/unverified/departed messages, and sealing/purging local search data on Quick Lock and Sign Out.
- **FR-005 (Offline Outbox Queue & Retry)**: System MUST queue messages sent while offline inside the user's protected local session scope, display queued items inline with pending status across conversation switches, flush queued items automatically in submission order upon reconnect, and transition unrecoverable failures to a clear Failed state with one-click Retry and Cancel actions.
- **FR-006 (Fenced Code Blocks & Blockquotes)**: System MUST render triple-backtick fenced code blocks (preserving indentation, optional language badge, horizontal scroll, and a one-click Copy button with visual confirmation) and `>` line-prefixed blockquotes inside verified messages and pinned message previews without breaking existing inline formatting or search highlighting.
- **FR-007 (Change Password)**: System MUST allow an authenticated user to change their password by verifying their current password, re-encrypting their private key backup under the new password, and updating account sign-in credentials atomically while preserving decryption of all prior conversations.
- **FR-008 (Offline Recovery Key)**: System MUST allow generating and regenerating a high-entropy offline recovery key displayed once with explicit save confirmation, protecting an independent encrypted backup of the user's private keys, and enabling full password reset and key recovery from the Sign In screen when the user forgets their password, failing closed on any invalid recovery key.
- **FR-009 (Notification Sounds & Mentions-Only Mode)**: System MUST provide a Settings toggle for notification sounds and upgrade per-conversation alert controls to three modes (`All Messages`, `Mentions Only`, `Muted`), firing notifications/sounds/toasts in `"Mentions Only"` mode only on verified `@username` mentions or direct replies to the user's own messages (and staying silent while Quick-Locked).
- **FR-010 (Message Forwarding & Multi-Select)**: System MUST support forwarding single or multiple verified, non-removed messages (text and/or attachments) by re-encrypting them under the destination conversation's active key and labeling them `"Forwarded"`, and MUST provide a multi-select mode supporting bulk Copy, bulk Forward, and bulk Remove (restricted to the user's own messages), blocking forwarding of unverified or removed messages fail-closed.
- **FR-011 (Custom Windows Titlebar & Backdrop)**: System MUST replace the default OS window frame on Windows with a custom theme-matched titlebar featuring draggable window movement, double-click maximize/restore, Windows Snap compatibility, and native-feeling Minimize, Maximize/Restore, and Close controls that honor `"Minimize to system tray on close"` and remain usable across dark/light modes and DPI scaling levels.

### Key Entities *(include if feature involves data)*

- **Encrypted File Attachment**: Represents any end-to-end encrypted file payload (media or general document/archive/code up to 50 MB) with authenticated filename, content type, byte size, cryptographic digest, and explicit save-only presentation for non-media files.
- **Auto-Lock Policy**: Represents the user's device-level physical security preferences, including lock-on-Windows-session-lock toggle and inactivity timeout duration (`Off`, `5 min`, `15 min`, `30 min`).
- **Contact Request & Block Record**: Represents pending incoming/outgoing contact invitations, accepted mutual contacts, and directional block entries controlling messaging and group-invite permissions.
- **Protected Local Search Index**: Represents a locally protected, user-scoped searchable cache of verified message text and filenames kept strictly within Windows-protected user boundaries, inaccessible while locked and purged on sign-out.
- **Outbox Queue Item**: Represents an unsent message (text, optional reply reference, optional attachment reference, target conversation, status: `queued` / `sending` / `failed`, error reason, submission timestamp) managed locally per unlocked session.
- **Recovery Key Backup**: Represents an independently encrypted copy of the user's identity private keys protected by a user-held offline recovery key, paired with a server-verifiable recovery credential for passwordless recovery without server plaintext exposure.
- **Conversation Alert Mode**: Represents per-conversation notification granularity (`all`, `mentions_only`, `muted`) paired with global notification sound preference.
- **Forwarded Message Metadata**: Represents an authenticated indicator inside the encrypted message payload marking the message as forwarded without exposing unauthorized source-chat metadata.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can attach, send, verify, and save general encrypted files (PDF, ZIP, DOCX, TXT, CSV, code) up to 50 MB with 0 bytes of unencrypted file content exposed to the server or written to temporary disk locations, and 100% of tampered files rejected fail-closed.
- **SC-002**: Locking the Windows desktop (`Win+L`) seals Bloop into the Vault Locked state within 500 milliseconds, and idle auto-lock triggers within 5 seconds of the configured inactivity threshold.
- **SC-003**: 100% of unsolicited direct chat starts, group additions, and repeat contact requests from unaccepted or blocked users are rejected fail-closed.
- **SC-004**: Full-history in-conversation search and global cross-conversation search return matching results across 2,000+ historical messages in under 1 second with 0 search terms or plaintext messages transmitted to the server.
- **SC-005**: 100% of messages composed while offline enter the visible outbox queue, survive conversation switching, and auto-deliver in original order within 5 seconds of network restoration (or show one-click Retry/Cancel on persistent failure) with zero silent message loss.
- **SC-006**: 100% of fenced code blocks render with preserved indentation and a functional one-click Copy button, and 100% of forwarded messages arrive cryptographically verified under the destination conversation's encryption key with 0 unverified messages allowed to be forwarded.
- **SC-007**: Users can complete password rotation or recovery-key account recovery in under 2 minutes while retaining 100% decryptability of all historical encrypted conversations, and 100% of invalid current passwords or recovery keys fail closed without altering account state.
- **SC-008**: Conversations set to `"Mentions Only"` generate 0 notifications or sounds for non-mention messages and 100% timely alerts for `@mentions` and direct replies when unlocked; the custom Windows titlebar renders cleanly with zero light/dark chrome mismatch across 100%–200% Windows DPI scaling.

## Assumptions

- **Coordination with Audit Remediation (`010-fix-audit-findings`)**: Contact Requests & Blocking (`FR-003`) overlaps directly with Audit #5 in `010-fix-audit-findings`, and Offline Outbox Queue (`FR-005`) supersedes the temporary offline banner copy fix in Audit #4. Planning will ensure both features share one unified contact schema/workflow and avoid conflicting changes.
- **Zero-Server-Plaintext Preserved Across All New Capabilities**: In strict accordance with Bloop Constitution Principles I–IV, general file contents/filenames, search queries/indexes, recovery key plaintext, forwarded indicators, and `@mention` matching remain strictly client-side and end-to-end encrypted; the server never receives raw passwords, recovery keys, or message plaintexts.
- **Executable File Safety**: Rather than maintaining a fragile allowlist of every developer/office file extension, general files up to 50 MB are permitted with explicit Save-to-Disk only (never auto-opened), while known executable/script extensions trigger an explicit user warning before saving.
- **Auto-Lock Defaults**: `"Lock when Windows locks"` defaults to enabled; idle inactivity auto-lock defaults to `15 min` (user-configurable to `Off`, `5 min`, `15 min`, or `30 min`).
- **Mentions-Only Behavior While Locked**: When Quick-Locked, private keys are zeroized so incoming messages cannot be decrypted to detect `@mentions`; therefore `"Mentions Only"` conversations stay silent while locked rather than breaking zero-knowledge guarantees or leaking false alerts.
- **Minimal Dependencies & Native Assets**: Notification sound uses a tiny bundled local audio asset (no external network fetches); custom titlebar uses native window controls and theme tokens with no heavy third-party window chrome frameworks.
