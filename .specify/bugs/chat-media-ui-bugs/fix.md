# Bug Fix: Broken Sent Image Display & Trapped Lightbox, Clipboard Image Paste, Collapsed Emoji Picker, and Spurious Composer Scrollbar

- **Slug**: chat-media-ui-bugs
- **Fixed**: 2026-11-26
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Fixed all four media and chat UI bugs: emitted WebView2-compatible `http://privatetalk-media.localhost` URLs with matching CSP on Windows, portaled the `MediaViewer` lightbox to `document.body` beneath the focus-loss privacy shield while changing CSS entrance animations from `both` to `backwards`, added zero-temp-file clipboard image pasting (`pasted_attachment`) with Rust magic-byte verification, fixed the emoji picker popover width with `w-max`, and compensated textarea border height while toggling `overflow-y` dynamically.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src-tauri/src/commands/mod.rs` | modified | Added `media_protocol_url` helper emitting `http://privatetalk-media.localhost/...` on Windows and updated `resolve_avatar_url`. |
| `src-tauri/src/commands/messages.rs` | modified | Switched attachment URLs to `media_protocol_url`, added `PastedAttachmentInput`, magic-byte verification (`PNG`/`JPEG`/`WEBP`/`GIF`), size/MIME checks, and unified media upload/cache path in `message_send_core` / `message_send`. |
| `src-tauri/tauri.conf.json` | modified | Added `http://privatetalk-media.localhost` to `img-src` and `media-src` CSP directives (`connect-src` unchanged). |
| `src/styles/globals.css` | modified | Changed `.animate-scale-in`, `.animate-slide-in-right`, `.animate-slide-up-fade`, and `.animate-message-in` fill mode from `both` to `backwards`. |
| `src/App.tsx` | modified | Raised `privacyShieldOverlay` stacking to `z-[100]`. |
| `src/components/chat/MediaViewer.tsx` | modified | Portaled open lightbox to `document.body` (inline fallback when `document` is undefined) at `z-40`. |
| `src/lib/types.ts` | modified | Added `PastedAttachmentInput` DTO. |
| `src/lib/tauri-client.ts` | modified | Extended `messageSend` with optional `pastedAttachment`. |
| `src/hooks/useConversationMessages.ts` | modified | Threaded `pastedAttachment` through `handleSendMessage` to `tauriClient.messageSend`. |
| `src/lib/composer.ts` | modified | Added `MAX_ATTACHMENT_BYTES`, `ALLOWED_PASTE_IMAGE_MIME_TYPES`, `extractPastedImageFile`, and `encodeBytesToBase64`. |
| `src/components/chat/MessageComposer.tsx` | modified | Added `onPaste` image staging, `w-max grid-cols-[repeat(8,2rem)]` on emoji picker, border-compensated `resizeTextarea`, mount resize, and `overflow-y-hidden` default/reset. |
| `src/components/chat/MessageBubble.tsx` | modified | Applied border-compensated height and `overflow-y-hidden` / `overflow-y-auto` toggle to `resizeEditTextarea` and edit textarea. |
| `specs/001-private-talk-chat/contracts/tauri-ipc.md` | modified | Documented Windows `http://privatetalk-media.localhost/...` origin and `message_send` `pasted_attachment` argument. |
| `src-tauri/tests/conversation_creation_tests.rs` | modified | Updated `message_send_core` calls for `pasted_attachment: None`. |
| `src-tauri/tests/postgrest_http_tests.rs` | modified | Updated `message_send_core` calls for `pasted_attachment: None`. |
| `src-tauri/tests/replies_and_pins_tests.rs` | modified | Updated `message_send_core` calls for `pasted_attachment: None`. |
| `src-tauri/tests/group_epoch_rotation_tests.rs` | modified | Updated `message_send_core` calls and URI prefix check; added `pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs`. |
| `src-tauri/tests/media_cache_tests.rs` | added test | Added `media_protocol_url_matches_platform_origin_and_round_trips`. |
| `src/components/chat/MediaViewer.test.tsx` | added assertion | Verified open lightbox renders at `z-40` rather than `z-50`. |
| `src/components/chat/MessageComposer.test.tsx` | added tests | Added tests for `overflow-y-hidden` default, `w-max` emoji picker, `extractPastedImageFile`, and `encodeBytesToBase64`. |

## Diff Highlights

- Windows WebView2 origin & CSP: `media_protocol_url` returns `http://privatetalk-media.localhost{path}` under `#[cfg(windows)]` and `privatetalk-media://localhost{path}` elsewhere; `tauri.conf.json` scopes `http://privatetalk-media.localhost` to `img-src` and `media-src`.
- Lightbox containment & focus shield: `MediaViewer` portals to `document.body` at `z-40`, `globals.css` uses `backwards` fill mode so animations release transform layers, and `App.tsx` renders `privacyShieldOverlay` at `z-[100]`.
- Zero-temp-file paste: `MessageComposer` intercepts `onPaste` only when an image item is present without `text/plain`, base64-encodes into `PastedAttachmentInput`, and `message_send_core` verifies pre/post-decode `<= 50 MB` limits, image magic bytes, and matching MIME type inside `Zeroizing<Vec<u8>>` before encrypting and caching.
- Emoji picker & textarea overflow: emoji grid uses `w-max grid-cols-[repeat(8,2rem)]`; `resizeTextarea` and `resizeEditTextarea` add `offsetHeight - clientHeight` and toggle `overflowY` between `hidden` and `auto`.

## Tests Added or Updated

- `src-tauri/tests/media_cache_tests.rs::media_protocol_url_matches_platform_origin_and_round_trips` — verifies platform media/avatar URL generation and round-trip URI path parsing.
- `src-tauri/tests/group_epoch_rotation_tests.rs::pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs` — verifies fail-closed rejection on invalid base64, spoofed HTML bytes, mismatched MIME, >50 MB payloads, and simultaneous path+paste, plus positive PNG/JPEG/WEBP/GIF E2EE round-trip.
- `src/components/chat/MediaViewer.test.tsx` — asserts open lightbox renders with `fixed inset-0 z-40`.
- `src/components/chat/MessageComposer.test.tsx` — asserts `overflow-y-hidden` default textarea class, `w-max grid grid-cols-[repeat(8,2rem)]` emoji grid, mixed text+image paste non-hijack, and paste MIME/size validation.

## Local Verification

- Commands run:
  - `npm run build` (`tsc && vite build`) → passed (1627 modules transformed).
  - `npm test` (`vitest run`) → 14 test files passed, 467 tests passed.
  - `cargo test --manifest-path src-tauri/Cargo.toml` → all unit tests (3 passed) and 11 integration test suites (48 passed) passed; 0 failed.
- Manual checks: none (desktop WebView2 runtime visual verification deferred to `/speckit-bug-test`).

## Deviations from Assessment

- None.

## Follow-ups

- Run `/speckit-bug-test slug=chat-media-ui-bugs` and visually verify sent image/avatar loading, fullscreen lightbox + focus-loss privacy blur, `Ctrl+V` clipboard image paste, 8-column emoji picker layout, and single-line composer scrollbar behavior in the running Windows Tauri app.
