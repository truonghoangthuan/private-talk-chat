# Research & Design Decisions: Multi-File Attachment Queue & Inline Paste Thumbnails

**Feature**: `013-multi-file-attachment-queue`  
**Date**: 2026-11-30

## 1. Local Image Thumbnail Delivery & Validation Boundary

- **Decision**: Add one stateless, session-gated Tauri IPC command `message_preview_attachment_file(file_path: String) -> Result<StagedAttachmentPreviewDto, AppError>` in `src-tauri/src/commands/messages/media.rs`. It checks `ensure_active_session()`, validates `fs::metadata` (`is_file()`, `0 < len <= 50 MB`) inside `tokio::task::spawn_blocking`, and for image attachments returns an optional bounded `data:` thumbnail URI:
  - Raw magic-byte-verified `data:<mime>;base64,...` passthrough when file size `<= 256 KiB` (instant, zero re-encoding, preserves animated GIFs).
  - On Windows (`#[cfg(windows)]`), for valid image files `> 256 KiB` (up to `50 MB`), decode frame 0 via Windows Imaging Component (`IWICImagingFactory` + `IWICBitmapDecoder`), scale proportionally to fit within `256×256` (`IWICBitmapScaler`), and encode to PNG in an in-memory `IStream` (`CreateStreamOnHGlobal` + `GUID_ContainerFormatPng`) returning `data:image/png;base64,...`.
  - For videos, general files, or unreadable/corrupted image data (magic-byte mismatch or WIC decode failure), return `thumbnail_data_url: None` while keeping valid file metadata so the UI renders the category/extension fallback tile cleanly.
- **Rationale**:
  - WebView2 has no `fs` plugin capability (and adding one violates minimal permissions), so Rust must inspect local files.
  - Returning a downscaled `<= 256×256` PNG `data:` URI (~10–40 KB per image; `< 400 KB` for 10 images) satisfies the `< 300 ms` latency goal (SC-002) without sending 50 MB raw base64 blobs over IPC, uses zero new Cargo dependencies (`windows` 0.58 with `Win32_Graphics_Imaging` is already compiled and used in `src-tauri/src/platform/clipboard.rs`), writes zero temp files to disk (Constitution III), and requires zero Rust-side preview cache or cleanup IPC calls.
  - Because `data:` is already permitted in `tauri.conf.json` `img-src 'self' data: blob: privatetalk-media: http://privatetalk-media.localhost`, CSP stays locked down.
- **Alternatives considered**:
  - *Extend `privatetalk-media://` with a new `/staged/<id>` route + Rust `StagedPreviewCache`*: Rejected because it adds stateful cache management, eviction/cleanup IPC calls (`release_staged_preview`), and leak surface on abrupt unmount/switch, whereas stateless small `data:` thumbnails are automatically freed by React/WebView GC on remove or unmount.
  - *Return raw file bytes as `data:` URI without downscaling (like `avatar_preview_file`)*: Rejected because avatars are capped at 5 MB (1 at a time), whereas chat attachments allow up to 50 MB × 10 files; base64-encoding 10 × 20 MB photos would allocate ~270 MB across IPC and miss SC-002.
  - *Add the `image` Rust crate*: Rejected because `windows` WIC is already in `Cargo.toml` and handles PNG/JPEG/GIF/WEBP natively on Windows with zero extra dependency footprint (Constitution Dependency Hygiene).

## 2. Clipboard Pasted Image Previews & Memory Lifecycle

- **Decision**: Keep pasted image preview generation entirely in the WebView using `URL.createObjectURL(result.file)` (`blob:` URL) alongside the existing `PastedAttachmentInput` (`bytes_base64`). Revoke each `blob:` URL via `URL.revokeObjectURL` immediately when: (a) the item is removed, (b) the item finishes sending, (c) the queue is cleared (`Clear all` or `Escape`), or (d) `MessageComposer` unmounts (which already occurs on conversation switch via `key={`composer-${activeConversation.id}`}` in `src/App.tsx`, Quick Lock via `setUser(null)`, and sign-out via `setUser(null)`).
- **Rationale**:
  - `URL.createObjectURL` is synchronous (`< 1 ms`), requires zero round-trips to Rust, works for all allowed pasted MIME types (`PNG`, `JPG`, `WEBP`, `GIF`), is already allowed by CSP (`blob:` in `img-src`), and guarantees deterministic memory release via `URL.revokeObjectURL`.
  - Keeping a `stagedAttachmentsRef` inside `MessageComposer` ensures the unmount cleanup effect always revokes every live `blob:` URL even if unmount happens mid-batch or during an async staging call.
- **Alternatives considered**:
  - *Use `data:<mime>;base64,...` built from `bytes_base64` for pasted previews*: Rejected because duplicating a multi-megabyte base64 string into an `<img src>` doubles peak string memory in the WebView DOM compared to a zero-copy `blob:` URL pointing to the `File` already provided by the clipboard event.

## 3. Multi-File Staging, Deduplication & Queue Cap Semantics

- **Decision**:
  - Replace `tauriClient.pickAttachmentFile()` (`multiple: false`) with `tauriClient.pickAttachmentFiles(): Promise<string[]>` (`multiple: true`).
  - Handle all `event.paths` in `tauriClient.onFileDragDrop` instead of only `event.paths[0]`.
  - Normalize local file paths for deduplication via `normalizeLocalPathKey(path)` (`trim().replace(/\\/g, "/").toLowerCase()` on Windows case-insensitive filesystem semantics) while preserving the original verbatim path for Rust `fs::read`.
  - When staging a multi-file batch, iterate incoming unique paths in order, inspecting each via `messagePreviewAttachmentFile` until `stagedAttachments.length` reaches `MAX_STAGED_ATTACHMENTS` (10). Invalid files (empty, directory, unreadable, `> 50 MB`) are skipped with a clear error message naming the rejected file(s) without consuming a queue slot; any remaining paths after 10 valid items are staged are skipped immediately without filesystem I/O and surfaced in a clear cap warning.
  - Sequential clipboard pastes are never deduplicated against each other; colliding default names (`pasted-image.png`) receive a deterministic suffix (`pasted-image-2.png`, `pasted-image-3.png`, ...) via a pure helper in `src/lib/composer.ts`.
- **Rationale**:
  - Prevents invalid files in a mixed drop from stealing queue slots (SC-005).
  - Short-circuiting once 10 valid slots are filled protects against accidental huge drops (e.g., 500 files) stalling disk I/O.
  - Pure queue helpers in `src/lib/composer.ts` allow thorough Vitest coverage of edge cases without mocking Tauri IPC.
- **Alternatives considered**:
  - *Slice `paths.slice(0, remainingSlots)` before validation*: Rejected because a mixed drop of 1 oversized file + 10 valid files would only stage 9 valid files instead of 10, violating SC-005.
  - *Reject the entire drop if any file is invalid*: Explicitly prohibited by Edge Case 2 and FR-005.

## 4. Ordered Batch Send, Caption/Reply Pairing & Partial-Failure Recovery

- **Decision**:
  - Preserve existing single-attachment `message_send`, `outbox_enqueue`, and `MessageComposerProps.onSend(text?, attachmentPath?, pastedAttachment?)` signatures unchanged.
  - In `src/hooks/useConversationMessages.ts`, clear `replyingToRef.current = null` synchronously alongside every `setReplyingTo(null)` call inside `handleSendMessage`.
  - In `MessageComposer.tsx`, `submitMessage` runs a sequential `for` loop over the snapshot of `stagedAttachments` guarded by a synchronous `sendingRef` + `sending` state (preventing duplicate Enter/click submissions):
    1. Iteration `0` calls `await onSend(trimmed || undefined, item.attachmentPath, item.pastedAttachment)`.
    2. Immediately on iteration `0` success, revoke item `0`'s `blob:` URL, remove item `0` from `stagedAttachments`, clear composer `text`, `latestTextRef`, textarea height, typing indicator, draft (`flushDraftNow("")`), and mention state.
    3. Iterations `1..N-1` call `await onSend(undefined, item.attachmentPath, item.pastedAttachment)` (where `replyingToRef.current` is already `null`). On each item's success, revoke its `blob:` URL and remove it from `stagedAttachments`.
    4. Track `sendingProgress = { current, total }` to show live batch progress (e.g., `"Sending 2 of 3..."`).
    5. If any iteration `k` throws (non-network failure; note `NETWORK_ERROR` is already auto-queued to offline outbox by `handleSendMessage` and resolves cleanly), abort the loop immediately: items `0..k-1`, text, and reply are already cleared, items `k..N-1` remain staged in order, and `error` displays the plain-text failure including `item.fileName`.
- **Rationale**:
  - Zero breaking changes to E2EE envelopes, offline outbox, pinning, forwarding, or Supabase schema.
  - Clearing `replyingToRef.current = null` synchronously closes the React state-batching race where iteration `1` would otherwise read a stale `replyingToRef.current` before React re-renders.
  - Removing each item immediately after its `await onSend` resolves guarantees zero duplicate text/reply or duplicate attachment sends on retry (US3 Scenario 3, SC-003).
- **Alternatives considered**:
  - *Add a new Rust `message_send_batch` IPC command*: Rejected because it duplicates `message_send` + `outbox_enqueue` fallback orchestration across Rust and React, complicates per-item optimistic/outbox UI updates, and adds unnecessary IPC surface when sequential `onSend` calls already deliver exact ordering and partial-failure semantics with minimal code.
  - *Extend `EncryptedMessageEnvelope` to hold `attachments: Vec<AttachmentMetadata>`*: Explicitly out of scope per spec Assumptions ("Single-Attachment Message Envelope Preserved") and would break backward compatibility with existing clients and forwarding/pinning/search logic.

## 5. Keyboard Ergonomics (`ArrowUp` & `Escape`)

- **Decision**:
  - Extend `shouldTriggerEditLastMessage(text, hasMentionDropdownOpen, hasStagedAttachments = false)` in `src/lib/composer.ts` so `ArrowUp` returns `false` whenever `hasStagedAttachments` is `true` (defaulting to `false` keeps existing callers/tests backward compatible).
  - Keep `resolveComposerEscapeAction(hasReply, hasAttachment, showEmojiPicker)` unchanged; when it returns `"clear_attachment"`, `MessageComposer` invokes `clearAllAttachments()` (revoking all `blob:` URLs and emptying the queue).
  - Update `KEYBOARD_SHORTCUTS` copy for `Escape` minimally if needed ("clear staged attachments").
- **Rationale**: Directly satisfies FR-003, FR-009, and Edge Case 4 with minimal surface change.
- **Alternatives considered**: None needed.
