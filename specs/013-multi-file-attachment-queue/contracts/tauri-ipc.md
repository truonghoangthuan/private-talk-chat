# Contract: Multi-File Attachment Queue IPC & UI Behavior

**Feature**: `013-multi-file-attachment-queue`  
**Date**: 2026-11-30  
**Boundary**: WebView2 TypeScript UI <-> Tauri v2 Rust Core

---

## 1. New Tauri IPC Command

### `message_preview_attachment_file`

Inspects a single local attachment file path in Rust and returns verified metadata plus an optional bounded in-memory thumbnail `data:` URI for supported images.

- **Rust Handler**: `commands::messages::message_preview_attachment_file` (registered in `tauri::generate_handler!` in `src-tauri/src/lib.rs`)
- **Frontend Wrapper**: `tauriClient.messagePreviewAttachmentFile(filePath: string): Promise<StagedAttachmentPreviewDto>`
- **Arguments**:
  ```json
  { "filePath": "C:\\Users\\alice\\Pictures\\screenshot.png" }
  ```
- **Return Type (`StagedAttachmentPreviewDto`)**:
  ```json
  {
    "file_name": "screenshot.png",
    "size_bytes": 184320,
    "mime_type": "image/png",
    "kind": "image",
    "thumbnail_data_url": "data:image/png;base64,..."
  }
  ```
- **Error Contract (`AppError`) — Fail-Closed**:
  | `code` | Trigger Condition |
  |--------|-------------------|
  | `NOT_AUTHENTICATED` | No active session. |
  | `SESSION_LOCKED` | Vault session is currently Quick-Locked. |
  | `IO_ERROR` | Path does not exist, cannot be stat'd, or image bytes cannot be read. |
  | `INVALID_ATTACHMENT` | Path is not a regular file (e.g., directory) or file is 0 bytes. |
  | `FILE_TOO_LARGE` | File exceeds `52,428,800` bytes (50 MB). |

- **Security & Resource Invariants**:
  1. Never writes any temporary file or cache artifact to disk.
  2. Never stores staged file bytes in Rust `AppState` caches (zero cleanup leaks on lock/logout).
  3. Only reads file bytes when `kind == "image"`; videos and general files perform metadata-only stat (`< 1 ms`).
  4. Image buffers use `Zeroizing<Vec<u8>>`. Images `<= 256 KiB` with verified PNG/JPEG/WEBP/GIF magic bytes pass through as `data:<mime>;base64,...`; larger images (`> 256 KiB` up to `50 MB`) are downscaled in memory on Windows via WIC to fit `<= 256×256` PNG. Corrupted or undecodable images return `thumbnail_data_url: null` instead of crashing or rejecting the attachment.
  5. Never logs file paths, filenames, or file contents via `tracing`.

---

## 2. Updated Native Dialog Wrapper (`src/lib/tauri-client.ts`)

### `tauriClient.pickAttachmentFiles()`

Replaces single-select `pickAttachmentFile()` with multi-select native file dialog:

- Calls `open({ multiple: true, directory: false, filters: [...] })` with the existing All Files / Media / Documents & Archives filter presets.
- Returns `Promise<string[]>` (empty array `[]` when cancelled; normalized array if a single `string` is returned).

---

## 3. Existing IPC Commands Reused Unchanged

- `message_send(conversationId, text?, attachmentPath?, replyToMessageId?, pastedAttachment?)` — called once per attachment in queue order when online.
- `outbox_enqueue(conversationId, text?, attachmentPath?, replyToMessageId?, pastedAttachment?)` — called once per attachment in queue order when offline or on `NETWORK_ERROR`.
- `onFileDragDrop` — already delivers `paths: string[]`; composer now consumes all paths in order instead of `paths[0]`.

---

## 4. Composer UI & Accessibility Contract

- **Queue Capacity**: Maximum `10` staged items per send (`MAX_STAGED_ATTACHMENTS = 10`).
- **Append & Deduplication**:
  - New drops, picker selections, and clipboard pastes append to the end of the queue.
  - Identical local file paths (case-insensitive, slash-normalized) already in the queue or duplicated within the same drop are silently skipped.
  - Separate clipboard image pastes always append as distinct items (with disambiguated filenames on collision, e.g., `pasted-image-2.png`).
- **Tray Controls & Accessibility**:
  - Dropzone overlay text: `"Drop to attach files (up to 10 files, 50 MB each)"`.
  - Attachment picker button `aria-label` and `title`: `"Attach files (up to 50 MB each)"`.
  - Staged tray container: `role="list"` with `aria-label="Staged attachments"`, horizontally scrollable (`overflow-x-auto`) to keep textarea visible.
  - Each staged tile (`role="listitem"`): shows inline `<img>` thumbnail (with `onError` icon fallback) for images or category icon + extension badge for videos/files, filename, formatted byte size, and per-item remove button (`aria-label="Remove <fileName>"`, `title="Remove <fileName>"`).
  - `Clear all` button rendered whenever `2+` items are staged (`aria-label="Clear all staged attachments"`).
- **Keyboard Behavior**:
  - `ArrowUp` in an empty textarea MUST NOT trigger `onEditLastMessage` while `stagedAttachments.length > 0`.
  - `Escape` follows priority: close emoji picker -> cancel reply -> clear all staged attachments -> propagate.
- **Batch Delivery & Partial Failure**:
  - Duplicate submits (Enter or click) are blocked while a batch send is in flight; status feedback displays `"Sending X of Y..."`.
  - Item 1 pairs with typed text (trimmed) and active reply target (`replyingToRef.current` cleared synchronously upon item 1 commit).
  - Items `2..N` send with `text = undefined` and `replyToMessageId = undefined`.
  - If item `k` fails, items `1..k-1`, text, and reply remain cleared; items `k..N` stay staged with a plain-text error banner naming the failed file.
- **Memory Cleanup**:
  - Every `blob:` URL created for pasted images is revoked via `URL.revokeObjectURL` on item removal, item send completion, Clear All / Escape, `img onError`, and component unmount (conversation switch, Quick Lock, sign-out).
