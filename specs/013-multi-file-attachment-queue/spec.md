# Feature Specification: Multi-File Drag-and-Drop Queue & Inline Paste Thumbnails

**Feature Branch**: `013-multi-file-attachment-queue`

**Created**: 2026-11-28

**Status**: Draft

**Input**: User description: "Multi-File Drag-and-Drop Queue & Inline Paste Thumbnails"

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Multi-File Attachment Queue Across Drop, Picker & Paste (Priority: P1)

A Bloop user sharing a set of screenshots, photos, videos, or documents can drag and drop multiple files at once, select multiple files from the attachment picker, or paste multiple clipboard images one after another into a single staged composer queue instead of having only the first dropped file kept or each new attachment overwrite the previous one.

**Why this priority**: Solves the core everyday messaging friction where sharing more than one file requires repetitive single-file send cycles and accidentally drops extra dragged files.

**Independent Test**: Drag 4 files onto the message composer at once and verify all 4 appear in order in the composer attachment tray; paste 2 screenshots from the clipboard and verify both append to the queue without overwriting existing items; remove 1 middle item and verify the remaining items and typed draft stay intact.

**Acceptance Scenarios**:

1. **Given** an active conversation composer, **When** the user drags and drops multiple files onto the composer or selects multiple files from the file picker, **Then** all valid files (up to the per-batch queue limit of 10 items) are appended in order to the composer's staged attachment tray rather than discarding files beyond the first.
2. **Given** the composer already has one or more staged attachments, **When** the user drops additional files, selects more files via the picker, or pastes an image from the clipboard, **Then** the new items append to the end of the staged queue instead of replacing the existing staged items.
3. **Given** multiple attachments are staged in the composer tray, **When** the user clicks the remove control on one specific item, **Then** only that item is removed while all other staged items and typed composer text remain untouched; **When** the user activates Clear All (or presses `Escape` with no menu or reply active), **Then** the entire staged attachment queue clears at once.
4. **Given** a file path is already staged in the composer queue, **When** the user drops or picks the exact same file path again in the same batch, **Then** the duplicate file path is ignored without creating a duplicate entry, whereas separate clipboard image pastes are each queued as distinct items.

---

### User Story 2 - Inline Visual Thumbnails for Staged Images (Priority: P1)

A user pasting screenshots from the clipboard or staging local image files sees an immediate visual thumbnail preview for each image inside the composer tray before hitting Send, confirming at a glance that the right image is attached.

**Why this priority**: Eliminates blind sending of generic `"pasted-image.png"` chips where users cannot tell which screenshot they pasted until after encryption and delivery.

**Independent Test**: Paste a screenshot into the composer and drag a local photo alongside a video and a document; verify both images render crisp visual thumbnails in the tray while the video and document render clear media/extension tiles, and verify locking or leaving the conversation releases all in-memory preview data with zero temporary files written to disk.

**Acceptance Scenarios**:

1. **Given** a user pastes a supported clipboard image (`PNG`, `JPG`, `WEBP`, `GIF`) into the composer, **When** the item enters the attachment tray, **Then** the tray renders an inline visual thumbnail preview of that image alongside its generated filename and formatted byte size.
2. **Given** a user stages one or more local image files (`PNG`, `JPG`, `JPEG`, `WEBP`, `GIF`) via drag-and-drop or the file picker, **When** the items enter the attachment tray, **Then** each local image displays an inline visual thumbnail preview alongside its filename without writing any temporary copy to disk.
3. **Given** a user stages a mixed batch containing images, videos (`MP4`, `WEBM`), and general documents/archives, **When** the attachment tray renders, **Then** images show visual thumbnails while videos and general files show consistent category icons/extension badges in a compact, horizontally scrollable strip that keeps the text input visible.
4. **Given** staged image thumbnails are displayed in the composer, **When** an item is removed, the batch is sent, the user switches conversations, or the session Quick-Locks or signs out, **Then** all in-memory thumbnail preview data is immediately released with zero unencrypted preview artifacts persisted on disk.

---

### User Story 3 - Ordered Batch Sending, Caption Pairing & Partial-Failure Recovery (Priority: P1)

A user who stages multiple attachments—optionally with a text message and an active reply—and presses Send sees every attachment encrypted and delivered (or queued offline) in exact tray order without losing unsent items or duplicating already-sent text if one file fails midway.

**Why this priority**: Guarantees predictable multi-attachment delivery semantics and safe error recovery without schema-breaking changes to single-attachment encrypted messages.

**Independent Test**: Stage 3 attachments with a text caption and active reply, press Send, and confirm the first message carries the text caption, reply context, and first attachment followed in order by attachments 2 and 3; simulate a failure on attachment 2 and confirm attachment 1 and the caption are not duplicated on retry while attachments 2 and 3 remain staged in the composer with a clear error message.

**Acceptance Scenarios**:

1. **Given** 2 or more attachments are staged in the composer along with typed text and/or an active reply target, **When** the user submits the composer, **Then** the first staged attachment is sent (or queued in the offline outbox) paired with the typed text and active reply target, and each remaining staged attachment is sent (or queued) immediately afterward in tray order as its own encrypted attachment message.
2. **Given** a multi-attachment send is in progress, **When** the composer is processing the batch, **Then** duplicate submissions are prevented and progress feedback indicates which attachment in the batch is being sent.
3. **Given** a batch of 3 staged attachments where item 1 sends successfully and item 2 fails before queuing (for example, the local file was deleted or exceeds 50 MB), **When** the error occurs, **Then** item 1, the already-sent text, and the reply binding are cleared from the composer while items 2 and 3 remain staged with a clear plain-text error so retrying sends only the remaining unsent items.

---

### Edge Cases

- **Exceeding the per-batch queue cap (10 attachments)**: If a user drops 14 files onto an empty composer (or drops 5 files when 8 are already staged), the composer stages items in order up to 10 total and displays a clear warning that excess files beyond 10 were skipped.
- **Mixed valid and invalid files in a single multi-file drop**: Valid files under the 50 MB per-file limit are added to the queue while empty, unreadable, or oversized (>50 MB) files are skipped with a clear error naming the rejected file rather than rejecting the whole drop.
- **Unreadable or corrupted image file during thumbnail generation**: If a staged local file has an image extension but cannot be decoded as an image or exceeds 50 MB, oversized files are rejected upfront and undecodable images fall back cleanly to a non-thumbnail file/image icon tile without crashing the composer.
- **Pressing Up-Arrow to edit last message**: Up-Arrow in an empty text box must NOT trigger last-message edit mode while one or more attachments are staged in the composer tray, preventing accidental context loss.
- **Switching conversations with staged attachments**: Staged attachments (and their in-memory preview data) clear cleanly when switching to a different conversation so attachments staged for Chat A can never be sent accidentally into Chat B, while typed text continues using per-conversation text drafts.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST allow users to stage up to 10 attachments in an ordered composer queue per send via multi-file drag-and-drop, multi-file selection in the attachment picker, and sequential clipboard image pastes.
- **FR-002**: System MUST append newly dropped, picked, or pasted attachments to the existing composer queue (deduplicating identical local file paths within the current queue while keeping distinct clipboard pastes separate) rather than overwriting already-staged items.
- **FR-003**: System MUST provide per-item removal for each staged attachment in the queue as well as whole-queue clearing (via an explicit Clear All control when multiple items are staged and via `Escape` following composer dismissal priority).
- **FR-004**: System MUST display inline visual thumbnail previews in the composer tray for both clipboard-pasted images (`PNG`, `JPG`, `WEBP`, `GIF`) and supported local image files (`PNG`, `JPG`, `JPEG`, `WEBP`, `GIF`), falling back gracefully to standard category icons if thumbnail decoding fails.
- **FR-005**: System MUST enforce the 50 MB per-attachment size limit on every staged item (for both pasted images and local files), accepting valid files in a multi-file batch while rejecting oversized or empty files with a clear plain-text error message.
- **FR-006**: System MUST generate and hold all pre-send composer thumbnails strictly in memory—never writing unencrypted temporary thumbnail files to disk—and MUST release all in-memory preview resources immediately when an item is removed, sent, cleared on conversation switch, Quick-Locked, or signed out.
- **FR-007**: System MUST deliver (or enqueue into the offline outbox when offline) staged multi-attachment batches sequentially in exact queue order, pairing any typed composer text and active reply target exclusively with the first attachment in the batch.
- **FR-008**: System MUST prevent duplicate send submissions while a batch is sending and, on partial batch failure, MUST remove already-sent items (and clear already-sent text/reply state) so only unsent attachments remain staged for retry.
- **FR-009**: System MUST update the drag-over dropzone prompt and attachment tray accessibility labels to reflect multi-file support, preserve visible composer input height via a compact scrollable attachment strip, and block empty-input Up-Arrow edit-last-message activation whenever attachments are staged.

### Key Entities *(include if feature involves data)*

- **Staged Attachment Item**: Represents a single pending item in the composer queue with a unique local queue identifier, source (`local file path` or `in-memory pasted image`), display filename, byte size (when known), media preview category (`image`, `video`, `file`), and optional in-memory thumbnail preview URI.
- **Composer Attachment Queue**: Ordered collection of up to 10 `Staged Attachment Items` scoped to the currently active conversation composer, supporting append, per-item remove, clear-all, and sequential consumption during send.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can drag-and-drop or file-pick up to 10 files in a single gesture and see 100% of valid files staged in order in the composer tray without any silent file drops.
- **SC-002**: 100% of supported pasted clipboard images and valid local image files under 50 MB display a visible inline thumbnail preview in the composer tray within 300 milliseconds of staging.
- **SC-003**: Sending a batch of `N` staged attachments with text produces `N` ordered encrypted messages (message 1 carrying text + attachment 1, messages `2..N` carrying attachments `2..N`) with 0 duplicate text sends even if a middle attachment fails and is retried.
- **SC-004**: 0 unencrypted temporary preview files are written to disk at any point during staging, previewing, sending, or discarding attachments, and 100% of in-memory preview allocations are released upon removal, conversation change, lock, or sign-out.
- **SC-005**: In a mixed drop containing both valid files and oversized (>50 MB) files, 100% of valid files up to the queue cap remain staged while oversized files are rejected with a clear user-facing explanation.

## Assumptions

- **Per-Batch Queue Cap**: Capping the composer queue at 10 attachments per send matches mainstream desktop chat ergonomics (preventing accidental 500-file folder drops from stalling encryption/upload) without requiring user configuration.
- **Single-Attachment Message Envelope Preserved**: Each sent message continues carrying at most one encrypted attachment so existing message encryption envelopes, offline outbox entries, forwarding, pinning, and database schemas require zero breaking changes.
- **Caption & Reply Pairing**: Pairing typed composer text and any active reply exclusively with the first attachment in a multi-file batch matches standard desktop chat behavior and avoids repeating the same caption or reply banner on every file in the batch.
- **Transient Staged Queue Across Chat Switches**: Unlike plain text drafts, staged file paths and multi-megabyte pasted image buffers are intentionally scoped to the active composer view and cleared on conversation switch, Quick Lock, or sign-out to prevent accidental cross-chat file sends and keep memory bounded.
