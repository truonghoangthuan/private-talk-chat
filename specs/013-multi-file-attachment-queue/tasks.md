# Tasks: Multi-File Drag-and-Drop Queue & Inline Paste Thumbnails

**Input**: Design documents from `/specs/013-multi-file-attachment-queue/`  
**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/tauri-ipc.md](contracts/tauri-ipc.md), [quickstart.md](quickstart.md)

**Tests**: Included per Constitution Principle V (mandatory negative/adversarial Rust tests for IPC & Windows security boundaries) and feature spec independent verification criteria.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (`US1`, `US2`, `US3`)
- Exact repository-relative file paths included in every task

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Confirm clean baseline before modifying frontend and Rust core files (zero new dependencies required)

- [X] T001 Verify baseline test and build health (`npm test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml`) across `src/` and `src-tauri/`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared DTOs, TypeScript types, pure queue helpers, and Tauri client wrappers required by all user stories

**⚠️ CRITICAL**: Complete this phase before starting User Story phases

- [X] T002 [P] Add `StagedAttachmentPreviewDto` (`file_name: String`, `size_bytes: u64`, `mime_type: String`, `kind: AttachmentKind`, `thumbnail_data_url: Option<String>`) in `src-tauri/src/commands/dto.rs`
- [X] T003 [P] Add `StagedAttachmentPreviewDto` TypeScript interface matching `file_name`, `size_bytes`, `mime_type`, `kind`, and `thumbnail_data_url: string | null` in `src/lib/types.ts`
- [X] T004 [P] Add `MAX_STAGED_ATTACHMENTS = 10`, `StagedAttachmentItem`, `BatchSendProgress`, `normalizeLocalPathKey`, `disambiguatePastedFileName`, `planLocalAttachmentBatch`, `removeStagedAttachment`, and optional `hasStagedAttachments: boolean = false` parameter on `shouldTriggerEditLastMessage` in `src/lib/composer.ts`
- [X] T005 Add `tauriClient.messagePreviewAttachmentFile(filePath: string)` and replace `pickAttachmentFile()` with multi-select `pickAttachmentFiles(): Promise<string[]>` (`open({ multiple: true, directory: false, filters })`) in `src/lib/tauri-client.ts` (depends on T003)

**Checkpoint**: Foundation DTOs, pure queue logic, and client wrappers ready

---

## Phase 3: User Story 1 - Multi-File Attachment Queue Across Drop, Picker & Paste (Priority: P1) 🎯 MVP

**Goal**: Allow staging up to 10 attachments in an ordered composer queue via multi-file drag-and-drop, multi-file picker, and sequential clipboard image pastes with local-path deduplication, per-item remove, Clear All/`Escape` dismissal, and `ArrowUp` edit-last guard.

**Independent Test**: Drag 4 files onto the composer at once and verify all 4 appear in order; paste 2 clipboard screenshots and verify both append without overwriting; drop a duplicate path and verify it is ignored; remove 1 middle item and verify remaining items and draft text stay intact; press `ArrowUp` in an empty input with staged attachments and verify edit-last-message does not activate.

### Tests for User Story 1 ⚠️

- [X] T006 [P] [US1] Add unit tests for `normalizeLocalPathKey`, `disambiguatePastedFileName`, `planLocalAttachmentBatch` (order preservation, case-insensitive local-path dedup, 10-item cap warning, invalid files not consuming slots), `removeStagedAttachment`, and `shouldTriggerEditLastMessage("", false, true) === false` in `src/lib/ui-polish.test.ts`

### Implementation for User Story 1

- [X] T007 [US1] Refactor composer attachment state to `stagedAttachments: StagedAttachmentItem[]`, consume all `event.paths` in `onFileDragDrop`, switch picker call to `tauriClient.pickAttachmentFiles()`, append clipboard pastes (enforcing `MAX_STAGED_ATTACHMENTS = 10` and `MAX_ATTACHMENT_BYTES`), add horizontally scrollable tray (`role="list"`, `aria-label="Staged attachments"`), per-item remove button (`aria-label="Remove <fileName>"`), `Clear all` control when `>= 2` items (`aria-label="Clear all staged attachments"`), `Escape` whole-queue clear, updated dropzone (`"Drop to attach files (up to 10 files, 50 MB each)"`) and attach button (`"Attach files (up to 50 MB each)"`) copy, and `ArrowUp` guard passing `hasAttachment` in `src/components/chat/MessageComposer.tsx`
- [X] T008 [US1] Update existing accessibility/state-order assertions (including `"Attach files (up to 50 MB each)"` and `useState` mock index for emoji-picker test) and add multi-item tray + `Clear all` rendering tests in `src/components/chat/MessageComposer.test.tsx` (depends on T007)

**Checkpoint**: User Story 1 is functional and independently testable

---

## Phase 4: User Story 2 - Inline Visual Thumbnails for Staged Images (Priority: P1)

**Goal**: Render fast (`< 300 ms`), strictly in-memory inline visual thumbnail previews for pasted clipboard images (`PNG`, `JPG`, `WEBP`, `GIF`) and local image files (`PNG`, `JPG`, `JPEG`, `WEBP`, `GIF`), with graceful icon/extension fallback for videos, general files, and corrupted images, and deterministic preview cleanup with zero temp files written to disk.

**Independent Test**: Paste a screenshot and drag a local photo alongside a video and a PDF; verify both images render inline thumbnails with filename and formatted byte size while video/PDF render category icon + extension badges; verify corrupted `.png` falls back to icon tile; verify remove, Clear All, conversation switch, Quick Lock, or sign-out releases all `blob:`/in-memory preview resources with zero temp files created.

### Tests for User Story 2 ⚠️

- [X] T009 [P] [US2] Add adversarial and functional Rust tests in `src-tauri/tests/attachment_preview_security_tests.rs` verifying `message_preview_attachment_file_core` rejects unauthenticated (`NOT_AUTHENTICATED`), locked (`SESSION_LOCKED`), missing (`IO_ERROR`), directory (`INVALID_ATTACHMENT`), 0-byte (`INVALID_ATTACHMENT`), and `> 52_428_800` byte (`FILE_TOO_LARGE`) paths fail-closed; returns `thumbnail_data_url: None` for `.mp4`, `.pdf`, and corrupted `.png` bytes; returns valid `data:image/...` URIs for small (`<= 256 KiB`) and large (`> 256 KiB`, downscaled `<= 256×256` on Windows) images; and writes zero temp files

### Implementation for User Story 2

- [X] T010 [P] [US2] Implement in-memory Windows WIC thumbnail helper (`create_image_thumbnail_png` using `IWICImagingFactory`, `IWICBitmapDecoder`, `IWICBitmapScaler` fit proportionally to `<= 256×256`, `IWICBitmapEncoder` with `GUID_ContainerFormatPng` and `CreateStreamOnHGlobal`, `Zeroizing<Vec<u8>>`, zero disk I/O, `#[cfg(windows)]` with non-Windows `None` fallback) in `src-tauri/src/platform/clipboard.rs`
- [X] T011 [US2] Implement `message_preview_attachment_file_core` and `#[tauri::command] message_preview_attachment_file` (gated by `state.ensure_active_session().await?`, `tokio::task::spawn_blocking`, `meta.is_file()`, `1 <= size_bytes <= 52_428_800`, metadata-only stat for non-images, `Zeroizing<Vec<u8>>` read + `detect_pasted_image_mime` + `<= 256 KiB` passthrough or `create_image_thumbnail_png` downscale + graceful `None` fallback on mismatch/decode failure, zero path/content logging) in `src-tauri/src/commands/messages/media.rs` and register `commands::messages::message_preview_attachment_file` in `tauri::generate_handler!` in `src-tauri/src/lib.rs` (depends on T002, T010)
- [X] T012 [US2] Integrate `tauriClient.messagePreviewAttachmentFile` into local file staging (iterating incoming unique paths up to `MAX_STAGED_ATTACHMENTS = 10` valid items, skipping oversized/empty/directory/unreadable files with clear per-file error messages, short-circuiting excess paths without I/O), create `URL.createObjectURL(result.file)` previews for pasted images, render inline `<img>` thumbnails with `onError` icon fallback plus formatted byte size and extension badges for videos/files, and revoke `blob:` URLs via `stagedAttachmentsRef` on item remove, Clear All/`Escape`, `onError`, and unmount in `src/components/chat/MessageComposer.tsx` (depends on T005, T007, T011)
- [X] T013 [US2] Add tests for inline image thumbnail `<img>` rendering, video/file icon + extension tile rendering, formatted byte sizes, `onError` icon fallback, and `URL.revokeObjectURL` cleanup on item removal/clear/unmount in `src/components/chat/MessageComposer.test.tsx` (depends on T012)

**Checkpoint**: User Stories 1 and 2 are both independently functional and verified

---

## Phase 5: User Story 3 - Ordered Batch Sending, Caption Pairing & Partial-Failure Recovery (Priority: P1)

**Goal**: Encrypt and deliver (or enqueue offline) staged multi-attachment batches sequentially in exact tray order, pairing typed text and active reply target exclusively with attachment 1, preventing duplicate submissions while sending with live progress feedback, and preserving only unsent items on mid-batch failure without duplicating text or reply bindings.

**Independent Test**: Stage 3 attachments with text caption and active reply, submit, and confirm item 1 sends with text + reply + attachment 1 followed by attachments 2 and 3 with no caption/reply; simulate failure on attachment 2 and confirm item 1, text, and reply are cleared while items 2 and 3 remain staged with a plain-text error so retrying sends only items 2 and 3.

### Implementation for User Story 3

- [X] T014 [P] [US3] Clear `replyingToRef.current = null` synchronously alongside every `setReplyingTo(null)` call in `handleSendMessage` in `src/hooks/useConversationMessages.ts` so sequential sends `2..N` never inherit item `1`'s reply target before React re-renders
- [X] T015 [US3] Implement ordered sequential batch send in `submitMessage` with synchronous `sendingRef` + `sending` duplicate-submit guard, live `sendingProgress` indicator (`"Sending X of Y..."`), disabling tray mutations while sending, pairing trimmed text + reply exclusively with item `0`, immediately revoking item `0`'s `blob:` URL + removing item `0` + clearing text/draft/typing/mention on item `0` commit, halting on `mountedRef.current === false` or any item error while keeping unsent items `k..N-1` staged with plain-text error naming `item.fileName` in `src/components/chat/MessageComposer.tsx` (depends on T012, T014)
- [X] T016 [US3] Add tests covering sequential batch send ordering (caption paired only with item `0`, items `2..N` sent with `text = undefined`), duplicate-submit blocking while in progress, and mid-batch partial-failure recovery (item `0` + text cleared, items `k..N-1` kept staged for retry) in `src/lib/ui-polish.test.ts` and `src/components/chat/MessageComposer.test.tsx` (depends on T015)

**Checkpoint**: All three user stories are complete and independently testable

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: Contract documentation alignment and full end-to-end automated verification

- [X] T017 [P] Append `013-multi-file-attachment-queue` IPC additions (`message_preview_attachment_file`, `pickAttachmentFiles`) to `specs/001-private-talk-chat/contracts/tauri-ipc.md` and update `Escape` shortcut description in `KEYBOARD_SHORTCUTS` in `src/lib/composer.ts`
- [X] T018 Run full validation suite from `specs/013-multi-file-attachment-queue/quickstart.md` (`npm test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml`) and verify zero errors or regressions across `src/` and `src-tauri/`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001`).
- **Phase 2 (Foundational)**: Depends on `T001` — blocks all User Stories (`T002`, `T003`, `T004` parallel; then `T005`).
- **Phase 3 (US1)**: Depends on Phase 2 (`T006` parallel with `T007`, then `T008`).
- **Phase 4 (US2)**: Rust backend tasks (`T009`, `T010`, `T011`) can run in parallel with Phase 3 after `T002`; frontend integration (`T012`, `T013`) depends on `T005`, `T007`, `T011`.
- **Phase 5 (US3)**: `T014` can run in parallel with Phases 3–4; `T015` depends on `T012` and `T014`; `T016` depends on `T015`.
- **Phase 6 (Polish)**: `T017` runs after Phase 5 (parallel with any doc review); `T018` runs last.

### Parallel Opportunities

```text
# Phase 2 parallel batch:
T002 (src-tauri/src/commands/dto.rs)
T003 (src/lib/types.ts)
T004 (src/lib/composer.ts)

# Cross-story Rust + Frontend parallel batch (after T002–T005):
T006 (src/lib/ui-polish.test.ts - US1 tests)
T009 (src-tauri/tests/attachment_preview_security_tests.rs - US2 Rust tests)
T010 (src-tauri/src/platform/clipboard.rs - US2 WIC scaler)
T014 (src/hooks/useConversationMessages.ts - US3 reply ref fix)
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Complete Phase 1 + Phase 2 (`T001`–`T005`).
2. Complete Phase 3 (`T006`–`T008`) and validate multi-file drop, picker, paste append, dedup, per-item remove, Clear All, and `ArrowUp` guard.

### Incremental Delivery

1. Add Phase 4 (`T009`–`T013`) -> Rust metadata/size validation + WIC/blob inline thumbnails + deterministic cleanup.
2. Add Phase 5 (`T014`–`T016`) -> Ordered batch send + caption/reply pairing + partial-failure recovery.
3. Complete Phase 6 (`T017`–`T018`) -> Contract sync + full `npm test`, `npm run build`, and `cargo test` gate.
