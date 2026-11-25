# Bug Assessment: Broken Sent Image Display & Trapped Lightbox, Clipboard Image Paste, Collapsed Emoji Picker, and Spurious Composer Scrollbar

- **Slug**: chat-media-ui-bugs
- **Created**: 2026-11-26
- **Source**: pasted text (+ 3 user screenshots)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

> - I have sent an image and it displayed like this, investigate it for me.
> - User cannot paste the copy image into the chat.
> - The icon is having a bug in display.
> - The text input show the scrollbar but the content is not long.

Screenshots provided:
1. Sent image (`meeting-backgound (10).jpg`) showing a broken-image icon and alt text inside an open media lightbox (`- 100% +`, Copy, Download, Close buttons) that is clipped/confined to the size of the message bubble directly above the `02:31 PM` timestamp.
2. Emoji picker popover opened above the smile button in the composer, collapsed to the narrow width of the smile button (`~36px`) with all 16 emojis overlapping in two stacked horizontal piles protruding out of the container.
3. Composer text input containing a single word (`"Test"`) displaying a full vertical scrollbar on the right edge.

## Symptom

1. **Broken image rendering & trapped lightbox**: Sent images (and custom-protocol avatars/videos) fail to load in Windows WebView2, showing the browser broken-image icon and filename alt text instead of the decrypted image. Opening the image lightbox confines the `fixed inset-0` overlay inside the message bubble bounds instead of covering the full viewport.
2. **Cannot paste copied images**: Pressing `Ctrl+V` in the message composer with an image on the clipboard (screenshot, browser-copied image, or image copied via Bloop's own Copy button) does nothing; expected the image to stage as an attachment ready to send.
3. **Collapsed emoji picker layout**: Clicking the emoji button opens a narrow vertical pill with overlapping emojis instead of a properly sized 8-column grid popover.
4. **Spurious composer scrollbar**: Typing short single-line text (`"Test"`) in the message input displays a vertical scrollbar; expected no scrollbar until content exceeds the 120px max height.

## Reproduction

### Issue 1 — Broken sent image & trapped lightbox
1. Launch the Windows Tauri desktop app, open any conversation, attach a JPG/PNG/WEBP/GIF image, and send it.
2. Observe the message bubble renders a broken-image icon + alt filename instead of the image (and avatars served via `privatetalk-media://` also fail and fall back to initials).
3. Click the image thumbnail to open the lightbox; observe the dark blurred overlay, zoom controls (`- 100% +`), and top-right buttons are trapped inside the message bubble instead of filling the window.

### Issue 2 — Clipboard image paste unsupported
1. Copy an image to the Windows clipboard (e.g., via Snipping Tool, browser "Copy image", or Bloop's own Copy image button).
2. Focus the message composer textarea and press `Ctrl+V`.
3. Observe nothing is pasted or staged as an attachment.

### Issue 3 — Emoji picker display bug
1. Open any conversation and click the smiley (`Insert emoji`) button in `MessageComposer`.
2. Observe the popover collapses to the width of the trigger button (~36px) while all 8 columns of `w-8 h-8` emoji buttons overlap across two stacked rows.

### Issue 4 — Spurious scrollbar on short input
1. Open any conversation and type a single short word (e.g., `"Test"`) into `MessageComposer`.
2. Observe a vertical scrollbar immediately appears on the right side of the single-line textarea.

## Suspected Code Paths

- `src-tauri/src/commands/messages.rs:455`, `944`, `1426` — Emits `media_url: format!("privatetalk-media://localhost/{cid}/{msg_id}")`.
- `src-tauri/src/commands/mod.rs:399-403` (`resolve_avatar_url`) — Emits `privatetalk-media://localhost/avatar/{uid}/{filename}`.
- `src-tauri/tauri.conf.json:24` — CSP allows `privatetalk-media:` in `img-src` and `media-src`, but omits `http://privatetalk-media.localhost`, which is the workaround origin `wry` 0.57.3 uses on Windows WebView2 (`wry/src/webview2/mod.rs:1049-1051`, `wry/src/custom_protocol_workaround.rs:12-43`).
- `src/components/chat/MessageBubble.tsx:224` & `src/styles/globals.css:107-116, 134-136` — `.animate-message-in` uses `animation: message-in ... both` with `to { transform: translateY(0) scale(1); }`, permanently keeping a non-`none` `transform` on every message bubble and creating a CSS containing block for `position: fixed` descendants.
- `src/components/chat/MediaViewer.tsx:158-255` — Renders the `fixed inset-0 z-50` lightbox inline inside `MessageBubble` rather than portaling to `document.body`.
- `src/App.tsx:650-665` — Focus-loss privacy shield overlay uses `fixed inset-0 z-50` inside `#root`; any lightbox portaled to `document.body` must stack strictly beneath it (e.g., lightbox `z-40` or privacy shield `z-[100]`).
- `src/components/chat/MessageComposer.tsx:589-601`, `src/lib/tauri-client.ts:96-107`, `src-tauri/src/commands/messages.rs:1192-1465` — No `onPaste` handler on the composer textarea; `message_send` only accepts a filesystem `attachment_path`, not in-memory clipboard image bytes.
- `src/components/chat/MessageComposer.tsx:524-558` — Emoji picker `<div className="absolute bottom-full left-0 ... grid grid-cols-8 ...">` sits inside a narrow `<div className="relative">` (~36px wide) with no `w-max` or fixed track width, causing `grid-cols-8` (`repeat(8, minmax(0, 1fr))`) to collapse each column to ~2px.
- `src/components/chat/MessageComposer.tsx:196-201, 251-253, 276-278, 589-601` (`resizeTextarea`) — Sets `el.style.height = "${Math.min(el.scrollHeight, 120)}px"` on a `box-sizing: border-box` textarea with a 1px border (`border`, 2px vertical) and permanent `overflow-y-auto`, making `clientHeight = scrollHeight - 2` and forcing a 2px vertical overflow scrollbar on single-line text.
- `src/components/chat/MessageBubble.tsx:82-87, 340-351` (`resizeEditTextarea`) — Same `scrollHeight` / permanent `overflow-y-auto` pattern (no border, but vulnerable to subpixel DPI/zoom overflow).

## Root Cause Hypothesis

1. **Broken sent image & trapped lightbox (confidence: high)**:
   - *Broken image*: On Windows WebView2, `wry` 0.57.3 registers custom-protocol resource interception exclusively for `http://<scheme>.localhost*` (`http://privatetalk-media.localhost*`), reverting it back to `privatetalk-media://localhost/...` before calling Rust's protocol handler. Because Rust returns `privatetalk-media://localhost/...` directly and `tauri.conf.json` CSP omits `http://privatetalk-media.localhost`, WebView2 never intercepts the request (`ERR_UNKNOWN_URL_SCHEME`) and displays a broken image (the same bug affects `<video>` attachments and `avatar_url`).
   - *Trapped lightbox*: `.animate-message-in` uses `animation-fill-mode: both` with a final keyframe of `transform: translateY(0) scale(1)`. In CSS, any non-`none` `transform` establishes a containing block for `position: fixed` descendants. Because `MediaViewer` renders its `fixed inset-0` lightbox inside `MessageBubble` rather than in a portal, the lightbox is confined to the bubble's dimensions.
2. **Clipboard image paste failure (confidence: high)**: `MessageComposer` has no `onPaste` handler and `message_send` only supports disk-backed `attachment_path` values, so copied images (which exist only as clipboard data, including images copied via Bloop's `message_copy_image`) cannot be staged or sent.
3. **Emoji picker collapse (confidence: high)**: The absolutely positioned emoji picker has `width: auto` inside a ~36px `position: relative` button wrapper. CSS clamps `fit-content` to the containing block's available width, and Tailwind's `grid-cols-8` (`repeat(8, minmax(0, 1fr))`) shrinks every track to ~2px while the `32px` buttons overflow and stack on top of each other.
4. **Spurious composer scrollbar (confidence: high)**: `resizeTextarea()` assigns `el.scrollHeight` (which excludes borders) directly to `el.style.height` on a `border-box` textarea with `1px` top and bottom borders (`2px` total). That leaves `clientHeight = scrollHeight - 2`, creating a constant 2px vertical overflow that triggers `overflow-y-auto` even for `"Test"`.

## Proposed Remediation

**Preferred** (minimal, Ponytail-aligned, Constitution-compliant fixes across all four issues):

1. **Fix Windows WebView2 custom protocol URLs & lightbox containment**:
   - Add a shared Rust helper `media_protocol_url(path: &str) -> String` in `src-tauri/src/commands/mod.rs` returning `http://privatetalk-media.localhost{path}` under `#[cfg(windows)]` and `privatetalk-media://localhost{path}` on other targets; call it from `resolve_avatar_url` and `messages.rs:455, 944, 1426`. (`lib.rs` URI parsing stays unchanged because `wry` reverts the workaround URI before calling the handler.)
   - Update `src-tauri/tauri.conf.json:24` CSP to allow `http://privatetalk-media.localhost` in `img-src` and `media-src` only (`connect-src` remains unchanged).
   - Portal the `MediaViewer` lightbox to `document.body` via `createPortal(..., document.body)` (falling back to inline render when `typeof document === "undefined"` for SSR/Vitest compatibility) with `z-40`, and bump `App.tsx`'s `privacyShieldOverlay` to `z-[100]` so the Focus-Loss Privacy Shield always covers an open lightbox.
   - Change `src/styles/globals.css` entrance animations (`.animate-message-in`, `.animate-scale-in`, `.animate-slide-in-right`, `.animate-slide-up-fade`) from `both` to `backwards` so completed animations release their `transform` layer cleanly.

2. **Add zero-temp-file clipboard image paste**:
   - Add an `onPaste` handler on `MessageComposer`'s `<textarea>` that inspects `e.clipboardData?.items` (and `files`) for an allowed image type (`image/png`, `image/jpeg`, `image/webp`, `image/gif`). When present, call `e.preventDefault()`, enforce the 50 MB limit, read the `File` bytes, and stage a pasted attachment in composer state (mutually exclusive with file-path attachments, sharing the existing attachment chip and Escape/clear behavior).
   - Extend `message_send` (`src-tauri/src/commands/messages.rs`, `src/lib/tauri-client.ts`, `src/hooks/useConversationMessages.ts`, `specs/001-private-talk-chat/contracts/tauri-ipc.md`) with an optional `pasted_attachment: Option<PastedAttachmentInput>` (`{ file_name, mime_type, bytes_base64 }`, mutually exclusive with `attachment_path`).
   - In `message_send_core`, reject oversized payloads before/after base64 decoding into `Zeroizing<Vec<u8>>`, verify image magic bytes (`PNG`, `JPEG`, `WEBP`, `GIF`) in Rust (fail closed on mismatch/unsupported bytes — never trust JS MIME), sanitize the filename, and pass the verified bytes through the existing `encrypt_media_attachment` -> `upload_storage_object` -> `media_cache.insert` pipeline. Zero unencrypted temp files are written to disk.

3. **Fix emoji picker width**:
   - Add `w-max` (and explicit `grid-cols-[repeat(8,2rem)]` or keep `grid-cols-8 w-max`) to the emoji picker popover container at `src/components/chat/MessageComposer.tsx:543` so its intrinsic width expands to fit all 8 columns instead of clamping to the 36px trigger wrapper.

4. **Fix composer textarea height & scrollbar**:
   - In `MessageComposer.tsx` `resizeTextarea()`, compute vertical border thickness (`const borderY = el.offsetHeight - el.clientHeight`), set `const nextHeight = el.scrollHeight + borderY`, clamp height to `Math.min(nextHeight, 120)`, and toggle `el.style.overflowY = nextHeight > 120 ? "auto" : "hidden"` (defaulting the textarea class to `overflow-y-hidden`, resetting `overflowY = "hidden"` when cleared, and running `resizeTextarea()` on mount for restored multi-line drafts). Apply the same overflow toggle to `MessageBubble.tsx`'s `resizeEditTextarea()`.

**Alternatives**:
- *Clipboard paste via raw binary `tauri::ipc::Request` staging command (`attachment_stage_bytes`)*: Avoids ~33% transient base64 overhead for very large pasted images up to 50 MB, but adds a new IPC command plus server-side staged-buffer lifecycle/cleanup (cancel, conversation switch, logout). Prefer inline `pasted_attachment` on `message_send` for minimal surface area; upgrade only if pasting multi-tens-of-MB images shows noticeable latency.
- *Clipboard paste via native Win32 `GetClipboardData` + WIC PNG encoding*: Keeps raw image bytes out of WebView entirely, but requires ~150+ lines of Win32 COM/WIC/HDROP code and breaks cross-platform/unit-test simplicity.
- *Frontend `convertFileSrc` wrapper for media URLs*: `convertFileSrc` percent-encodes path separators (`/` -> `%2F`), which would require changing Rust URI path parsing (`parse_media_uri_path` / `parse_avatar_uri_path`). Emitting `http://privatetalk-media.localhost/...` directly from Rust matches `wry`'s native workaround with zero path-parsing changes.

**Files likely to change**:
- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/commands/messages.rs`
- `src-tauri/tauri.conf.json`
- `src-tauri/tests/group_epoch_rotation_tests.rs`
- `src-tauri/tests/crypto_negative_tests.rs` (or `src-tauri/tests/media_cache_tests.rs`)
- `src/lib/types.ts`
- `src/lib/tauri-client.ts`
- `src/lib/composer.ts` (if adding pure paste-image validation/helper)
- `src/hooks/useConversationMessages.ts`
- `src/components/chat/MediaViewer.tsx`
- `src/components/chat/MediaViewer.test.tsx`
- `src/components/chat/MessageComposer.tsx`
- `src/components/chat/MessageComposer.test.tsx`
- `src/components/chat/MessageBubble.tsx`
- `src/App.tsx`
- `src/styles/globals.css`
- `specs/001-private-talk-chat/contracts/tauri-ipc.md`

**Tests to add or update**:
- Rust unit/integration test: `media_protocol_url` produces `http://privatetalk-media.localhost/...` on Windows and round-trips through `parse_media_uri_path` / `parse_avatar_uri_path`; update `group_epoch_rotation_tests.rs:483` URI prefix stripping accordingly.
- Rust negative/adversarial tests (Constitution Principle V): `message_send_core` with `pasted_attachment` rejects invalid base64, spoofed MIME/non-image magic bytes (e.g., HTML/EXE bytes claiming `image/png`), payloads exceeding 50 MB, and simultaneous `attachment_path` + `pasted_attachment`; positive test verifies valid PNG/JPEG/WEBP/GIF pasted bytes encrypt, upload, cache, and decrypt identically.
- Frontend tests:
  - `MediaViewer.test.tsx`: verify open lightbox renders cleanly (and uses `z-40` beneath privacy shield).
  - `MessageComposer.test.tsx` / `ui-polish.test.ts`: verify emoji picker container includes `w-max`; textarea defaults to `overflow-y-hidden` (not unconditional `overflow-y-auto`); clipboard image paste helper extracts/validates allowed image MIME types and rejects disallowed types or oversized blobs.

## Risks & Considerations

- **Focus-Loss Privacy Shield stacking**: Portaling `MediaViewer`'s lightbox to `document.body` places it after `#root` in DOM order. If both use `z-50`, an open lightbox would paint above the privacy blur overlay on focus loss. Enforcing lightbox `z-40` and privacy shield `z-[100]` prevents any plaintext image exposure when unfocused.
- **CSP scoping**: Adding `http://privatetalk-media.localhost` strictly to `img-src` and `media-src` preserves `connect-src` lockdown; `privatetalk-media.localhost` is intercepted locally by WebView2's `WebResourceRequested` filter before network resolution.
- **IPC memory on large pasted images**: Base64 encoding a 50 MB image transiently uses ~67 MB in IPC payload; clipboard screenshots are typically 0.1–5 MB, and Rust immediately wraps decoded bytes in `Zeroizing<Vec<u8>>` with strict size caps enforced before allocation/encryption.
- **Clipboard paste with mixed text + image**: Some apps (e.g., Office, browsers) place both `text/plain` and `image/png` on the clipboard; the `onPaste` handler should only hijack paste when an image item is present without plain text (or prioritize explicit image-only / browser-copied image `text/html` + `image/*` without `text/plain`) so normal text pasting is never disrupted.
- **Contract documentation**: Update `specs/001-private-talk-chat/contracts/tauri-ipc.md` for `http://privatetalk-media.localhost/...` on Windows and `message_send`'s optional `pasted_attachment` argument.

## Open Questions

- None — all four issues are directly reproduced and verified against the codebase and `wry` 0.57.3 WebView2 behavior.
