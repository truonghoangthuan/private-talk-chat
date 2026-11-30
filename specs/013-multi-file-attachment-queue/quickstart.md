# Quickstart Validation Guide: Multi-File Attachment Queue & Inline Paste Thumbnails

**Feature**: `013-multi-file-attachment-queue`  
**Date**: 2026-11-30  
**References**: [spec.md](spec.md) | [data-model.md](data-model.md) | [contracts/tauri-ipc.md](contracts/tauri-ipc.md)

## Prerequisites

- Windows 10/11 development environment with Node.js, Rust toolchain, and Tauri v2 prerequisites installed.
- Dependencies installed (`npm install`).

## 1. Automated Verification Commands

Run all three verification suites from the repository root:

```powershell
# 1. Frontend unit & component tests (queue logic, deduplication, cap, Up-Arrow guard, batch recovery, blob revocation)
npm test

# 2. Frontend TypeScript strict type-check & production Vite bundle
npm run build

# 3. Rust test suite (including attachment_preview_security_tests.rs: auth/lock gating, size/dir checks, WIC thumbnails, corrupted fallback)
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected outcomes**:
- All Vitest suites pass with 0 failures.
- `tsc && vite build` succeeds with 0 TypeScript errors or unused symbols.
- `cargo test` passes all existing tests plus the new `attachment_preview_security_tests` negative and functional cases.

## 2. End-to-End Desktop Validation Scenarios

Launch the app (`npm run tauri dev`), sign in, and open any 1-to-1 or group conversation.

### Scenario A: Multi-File Drag-and-Drop, Picker & Sequential Paste (US1, US2)
1. Drag 4 files at once (e.g., 1 PNG, 1 large >1 MB JPG, 1 MP4 video, 1 PDF) onto the composer.
   - **Verify**: Dropzone prompt mentions multi-file support; all 4 appear in exact order in a compact horizontally scrollable tray while the text box stays visible.
   - **Verify**: PNG and JPG show crisp inline visual thumbnails within `< 300 ms` alongside filenames and byte sizes; MP4 and PDF show media/file icon + extension badge tiles.
2. Copy a screenshot to the clipboard and press `Ctrl+V` twice in the composer.
   - **Verify**: Both screenshots append to the end of the queue (total 6 items) with inline visual thumbnails and distinct filenames (`pasted-image.png`, `pasted-image-2.png`), without overwriting existing items.
3. Drag one of the already-staged local files again.
   - **Verify**: Duplicate local path is ignored (total remains 6).
4. Click the `×` button on one middle item, then type `"Check these"` and press `ArrowUp` after clearing text.
   - **Verify**: Removing one item keeps the rest and draft text intact; pressing `ArrowUp` in an empty textarea with staged attachments does NOT enter edit-last-message mode.
5. Click `Clear all` (or press `Escape` with no reply/emoji picker open).
   - **Verify**: Entire attachment tray clears immediately while draft text stays intact.

### Scenario B: Queue Cap & Mixed Valid/Invalid Drop (Edge Cases, SC-005)
1. Drag 12 files onto an empty composer, including 1 oversized (`> 50 MB`) or 0-byte file and 11 valid files.
   - **Verify**: 10 valid files are staged in order; a clear plain-text notice reports both the rejected invalid file by name and that excess files beyond 10 were skipped.
2. Stage a `.png` file containing random non-PNG bytes (`< 50 MB`).
   - **Verify**: Item stages cleanly and renders the non-thumbnail image icon fallback without crashing.

### Scenario C: Ordered Batch Send, Caption/Reply Pairing & Partial-Failure Recovery (US3)
1. Reply to an existing message, stage 3 files (`A`, `B`, `C`), type `"Batch caption"`, and click Send.
   - **Verify**: Progress indicates `"Sending 1 of 3..."` through `"Sending 3 of 3..."` while duplicate submits are disabled.
   - **Verify**: Message 1 carries `"Batch caption"` + reply preview + attachment `A`; Messages 2 and 3 follow in order carrying `B` and `C` with no repeated caption or reply banner.
2. Stage 3 local files (`A`, `B`, `C`), type `"Retry test"`, delete or rename file `B` on disk before clicking Send, then click Send.
   - **Verify**: Message 1 (`"Retry test"` + `A`) sends and clears from the composer; sending halts on `B` with a plain-text error naming `B`; `B` and `C` remain staged while text and reply are already cleared.
3. Remove `B` and click Send again.
   - **Verify**: Only `C` sends, with zero duplicated caption text.

### Scenario D: Memory Cleanup & Zero Temp Files (FR-006, SC-004)
1. Stage local images and pasted clipboard screenshots, then switch to another conversation (or trigger Quick Lock via `Ctrl+L`, or sign out).
   - **Verify**: Staged attachments do not carry into the other conversation and do not persist after unlock.
   - **Verify**: Inspect `%TEMP%` and `%LOCALAPPDATA%\PrivateTalk` to confirm zero unencrypted preview/thumbnail files were created.
