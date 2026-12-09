# Bug Assessment: Duplicate Seen Icons, Pasted Image IPC Error, and Missing Windows Taskbar Unread Badge

- **Slug**: seen-paste-taskbar-bugs
- **Created**: 2026-12-09T15:09:45+07:00
- **Source**: pasted text (with 2 user screenshots)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

> 1. The seen icon is display multiple times, you can see the attached image.
> 2. Cannot paste the image, it show the error message `expected raw...` as the attached image here.
> 3. The icon on Windows Taskbar does not show the number of new messages.

Attached screenshots:
- Screenshot 1 (`media_1796803696841_530ee56c.png`): Three consecutive messages from "Harry chan" in a group chat each render the exact same cluster of 3 overlapping seen-receipt user avatars directly underneath every message bubble (even inside a grouped burst).
- Screenshot 2 (`media_1796803702622_de4964a2.png`): The message composer displays a red error banner reading `Expected raw binary payload for pasted attachment.`

## Symptom

1. **Duplicate seen-receipt avatars**: Every read message in a conversation displays the full seen-by avatar cluster underneath its bubble, repeating the same reader avatars on consecutive messages instead of showing each reader's avatar once at the furthest (latest) message they have read.
2. **Pasted image staging failure**: Pasting an image into the composer fails immediately with `Expected raw binary payload for pasted attachment.` in production builds, blocking clipboard image uploads.
3. **Missing Windows Taskbar unread count**: When new messages arrive, the Bloop taskbar button on Windows does not display a readable unread count badge.

## Reproduction

### Bug 1 (Duplicate seen icons)
1. Open a conversation (especially a group chat) where a sender posts 2+ messages in sequence.
2. Have one or more recipients view the conversation so `mark_conversation_read_up_to` records `message_reads` rows for all messages up to the latest message.
3. Observe the timeline: every read message renders the same overlapping seen-by avatars underneath it instead of placing each reader's avatar only on their latest read message.

### Bug 2 (Pasted image error)
1. Run a production build of Bloop (`v0.7.4`, where `tauri.conf.json` CSP is enforced by WebView2).
2. Copy an image to the clipboard and press `Ctrl+V` inside the message composer.
3. Observe the red error banner: `Expected raw binary payload for pasted attachment.`

### Bug 3 (Missing Windows Taskbar unread badge)
1. Run Bloop on Windows 11 (`v0.7.4`) with default preferences (`close_to_tray: true`, `tauri.conf.json` `visible: false`).
2. Trigger either (a) receiving a message in the currently open conversation while Bloop is blurred/minimized, (b) closing Bloop to tray, receiving a message, and restoring from the tray, or (c) receiving unread messages on a visible taskbar button at 100% DPI.
3. Observe the Windows taskbar icon: no numeric unread badge is visible.

## Suspected Code Paths

### Bug 1: Duplicate seen-receipt avatars
- `supabase/migrations/0014_performance_indexes_and_batch_ops.sql:238-285` (`mark_conversation_read_up_to`) — inserts a `message_reads` row for every unread message `<= p_up_to_message_id`.
- `src-tauri/src/commands/messages/mod.rs:419-437` (`build_seen_map_from_rows`) & `src-tauri/src/commands/realtime.rs:847-875` — attach the raw per-message `seen_by` list to every `MessageDto`.
- `src/lib/timeline.ts:85-124` (`buildTimelineItems`) — emits `TimelineMessageItem` without collapsing seen-receipt avatars to each reader's furthest-read message.
- `src/components/chat/MessageTimeline.tsx:379-419` — passes raw `item.message` to `<MessageBubble>`.
- `src/components/chat/MessageBubble.tsx:1365-1375`, `1436-1475` — renders the metadata row and seen-avatar stack on every message with `message.seen_by.length > 0`, even when `isGroupedWithNext` is true and the same readers already appear on a later message.
- `src/lib/timeline.ts:673-686` (`resolveMessageDeliveryState`) — inspects `message.seen_by.length > 0` to suppress the `"Sent"` label on own seen messages (must continue reading raw `message.seen_by`).

### Bug 2: Pasted image IPC payload error
- `src-tauri/tauri.conf.json:26` — `app.security.csp` defines `connect-src 'self' http://127.0.0.1:* https://*.supabase.co wss://*.supabase.co`, omitting `ipc: http://ipc.localhost`.
- Tauri v2 runtime (`tauri-2.12.7/scripts/ipc-protocol.js:35-80`, `scripts/process-ipc-message-fn.js:18-45`, `src/ipc/protocol.rs:236-309`, `tauri-utils-2.10.4/src/html.rs:150-156`) — Tauri does not auto-inject `ipc: http://ipc.localhost` into `connect-src`; when CSP blocks `fetch("http://ipc.localhost/<cmd>")`, `ipc-protocol.js` permanently sets `customProtocolIpcFailed = true` and falls back to `window.ipc.postMessage`, which JSON-serializes `ArrayBuffer` payloads into `InvokeBody::Json(Value::Array(...))`.
- `src/components/chat/MessageComposer.tsx:97-103` & `src/lib/tauri-client.ts:689-699` (`attachmentStagePastedBytes`) — sends pasted image bytes via raw binary `invoke("attachment_stage_pasted_bytes", bytes, { headers })` (introduced in commit `a95ee70` / `v0.7.4`).
- `src-tauri/src/commands/messages/media.rs:835-864` (`attachment_stage_pasted_bytes`) — rejects `tauri::ipc::InvokeBody::Json(_)` with `AppError::new("INVALID_ATTACHMENT", "Expected raw binary payload for pasted attachment.")`.

### Bug 3: Windows Taskbar icon missing unread count
- `src/hooks/useRealtimeEvents.ts:148-150` & `src/lib/conversations.ts:445-463` (`applyMessageUpsertToConversations`) — unconditionally call `tauriClient.messageMarkSeen(msg.conversation_id, msg.id)` and suppress unread counts for `activeConvId` without checking `isWindowFocusedRef?.current`. When Bloop is unfocused, minimized, or in the tray, incoming messages in the active conversation are immediately marked read, zeroing `get_unread_counts()` and clearing the taskbar badge.
- `src-tauri/src/platform/taskbar.rs:15-88` (`render_unread_badge_bgra`) — draws 1px-stroke `5x7` digits centered in a `32x32` circle (only 22% of icon height). Windows downscales taskbar overlay icons to `16x16` at 96 DPI, shrinking `5x7` digits to `2.5x3.5` px (`0.5px` strokes) so the number becomes illegible/invisible.
- `src-tauri/src/platform/taskbar.rs:91-168` (`update_taskbar_unread_badge`) — swaps `LAST_BADGE_COUNT` before `SetOverlayIcon` runs, ignores `SetOverlayIcon`'s `HRESULT`, and constructs the 32-bpp alpha `HICON` via `CreateBitmap(32, 32, 1, 32, ...)` (a DDB without `BITMAPV5HEADER` `BI_BITFIELDS` alpha masks) plus an all-zero 1bpp AND mask (`mask = [0u8; 32 * 4]`) passed to `CreateIconIndirect`.
- `src-tauri/tauri.conf.json:22` (`"visible": false`), `src-tauri/src/lib.rs:295-298, 392-396, 421-424` (`window.hide()` on close-to-tray), `src-tauri/src/platform/tray.rs:29-33, 60-64` (`window.show()`), and `src-tauri/src/platform/window.rs:77-153` (`session_lock_wndproc`) — hiding a window destroys its Win32 taskbar button; `SetOverlayIcon` calls while hidden or before Explorer's `TaskbarButtonCreated` message are silently dropped while `LAST_BADGE_COUNT` stays cached, and restoring the window never re-applies the overlay icon nor handles `RegisterWindowMessageW("TaskbarButtonCreated")`.

## Root Cause Hypothesis

Confidence: **high** (all three bugs are directly verified in code).

1. **Bug 1**: `mark_conversation_read_up_to` records a `message_reads` row per message rather than only on the cursor message, and neither `buildTimelineItems` nor `MessageBubble` deduplicates rendered seen-by avatars across the timeline, so every read message repeats the same reader avatars.
2. **Bug 2**: `src-tauri/tauri.conf.json:26` omits `ipc: http://ipc.localhost` from `connect-src`. In production builds, WebView2's CSP blocks Tauri's custom-protocol IPC `fetch`, forcing a permanent fallback to `window.ipc.postMessage` which delivers `ArrayBuffer` payloads as `InvokeBody::Json` instead of `InvokeBody::Raw`. Since `v0.7.4` (`a95ee70`) switched pasted image staging to `attachment_stage_pasted_bytes` requiring `InvokeBody::Raw`, every clipboard image paste fails closed with `Expected raw binary payload for pasted attachment.` (and all other IPC calls silently degrade to the slower `postMessage` transport).
3. **Bug 3**: Three compounding defects prevent the numeric taskbar badge from appearing: (a) `useRealtimeEvents.ts:148-150` marks active-conversation incoming messages as seen even while the window is unfocused/minimized/hidden, immediately zeroing unread count; (b) `taskbar.rs` caches `LAST_BADGE_COUNT` before `SetOverlayIcon` succeeds, omits `TaskbarButtonCreated` / post-`show()` reapplication (breaking after startup `visible: false` or close-to-tray `hide()` -> `show()`), and builds the overlay via raw 32bpp `CreateBitmap` DDB instead of a `BITMAPV5HEADER` 32-bpp DIB section (`CreateDIBSection`) while swallowing `HRESULT` errors; and (c) `render_unread_badge_bgra` renders `5x7` 1px-stroke digits in `32x32`, which collapse to unreadable sub-pixel dots when Windows scales overlays to `16x16`.

## Proposed Remediation

**Preferred** (minimal complete changes):

1. **Bug 1 (Deduplicate rendered seen avatars per reader in timeline)**:
   - In `src/lib/timeline.ts`, extend `TimelineMessageItem` with `visibleSeenBy: SeenReceiptDto[]` computed in one backward pass inside `buildTimelineItems`: track a `Set<string>` of already-placed `user_id`s from newest to oldest message so each reader appears only on the latest message in `messages` where they exist in `seen_by` (and reuse a shared empty array constant when empty to preserve `React.memo`).
   - In `src/components/chat/MessageTimeline.tsx`, pass `visibleSeenBy={item.visibleSeenBy}` to `<MessageBubble>`.
   - In `src/components/chat/MessageBubble.tsx`, accept optional `visibleSeenBy?: SeenReceiptDto[]` (defaulting to `message.seen_by` for standalone unit tests) and use it for the metadata row condition (`visibleSeenBy.length > 0`) and avatar cluster rendering, while keeping `resolveMessageDeliveryState(message, isOwn)` on `message.seen_by` so older seen own messages still suppress `"Sent"`.

2. **Bug 2 (Allow Tauri local IPC in CSP)**:
   - Update `src-tauri/tauri.conf.json:26` `connect-src` to include `ipc: http://ipc.localhost`:
     `connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* https://*.supabase.co wss://*.supabase.co`
   - Keep `attachment_stage_pasted_bytes` fail-closed on non-raw payloads (no JSON bloat workaround needed once custom-protocol IPC works cleanly), and keep all existing magic-byte and size validations untouched.

3. **Bug 3 (Reliable, legible Windows Taskbar unread badge)**:
   - In `src-tauri/src/platform/taskbar.rs`:
     - Build the 32-bpp alpha `HICON` via `CreateDIBSection` with `BITMAPV5HEADER` (`biHeight = -32`, `BI_BITFIELDS` BGRA masks) + 1bpp `hbmMask` (or `CreateIcon` with inverted-alpha mask) and log non-OK `SetOverlayIcon` `HRESULT`s via `tracing::warn!` (without leaking sensitive data).
     - Increase digit size in `render_unread_badge_bgra` (2x bold scaling for 1-2 digits and crisp fitted bold glyphs for `99+`) so numbers remain sharp when scaled to `16x16` at 96 DPI.
     - Track desired badge count (`DESIRED_BADGE_COUNT`) vs applied badge count (`APPLIED_BADGE_COUNT`): only mark applied when the window is visible and `SetOverlayIcon` returns `Ok(())`; expose a small `reapply_taskbar_unread_badge(app)` helper that resets `APPLIED_BADGE_COUNT` and re-applies `DESIRED_BADGE_COUNT`.
   - In `src-tauri/src/platform/window.rs` (`session_lock_wndproc`), listen for `RegisterWindowMessageW("TaskbarButtonCreated")` and invoke `reapply_taskbar_unread_badge(&state.app)`. Also call `reapply_taskbar_unread_badge` after `window.show()` in `src-tauri/src/platform/tray.rs` and `src-tauri/src/lib.rs` (toast click).
   - In `src/hooks/useRealtimeEvents.ts` and `src/App.tsx`: gate active-conversation `messageMarkSeen` and unread suppression on `isWindowFocusedRef?.current !== false`, and mark the active conversation's latest incoming message as seen when `isWindowFocused` transitions `false -> true`.

**Alternatives**:
- *Bug 1 (Backend filtering)*: Deduplicating `seen_by` in Rust (`message_list_core`) instead of the frontend would break `resolveMessageDeliveryState` (`"Sent"` would reappear on earlier seen own messages) and would not handle incremental `realtime:read_receipts_batch` updates moving a reader's cursor forward without extra client reconciliation. Frontend deduction in `buildTimelineItems` handles both initial load and live receipt batches in one pass.
- *Bug 2 (Accept `InvokeBody::Json` byte array fallback in `media.rs`)*: Would unbreak pasting even under `postMessage` fallback, but leaves CSP broken so every IPC call in production stays degraded on slow `postMessage` + `eval` and wastes ~4x memory JSON-encoding pasted images. Fixing CSP solves the root cause for pasting and restores native IPC performance.
- *Bug 3 (Use Tauri's `window.set_overlay_icon(Option<Image>)`)*: Avoids manual `ITaskbarList3` / GDI code, but `tao-0.37.3/src/platform_impl/windows/window.rs:1036` calls `.unwrap()` on `CoCreateInstance` and passes `None` for the accessibility description (losing screen-reader `"{text} unread messages"`), and still requires `TaskbarButtonCreated` / focus-gated mark-seen fixes.

**Files likely to change**:
- `src/lib/timeline.ts`
- `src/components/chat/MessageTimeline.tsx`
- `src/components/chat/MessageBubble.tsx`
- `src-tauri/tauri.conf.json`
- `src-tauri/src/platform/taskbar.rs`
- `src-tauri/src/platform/window.rs`
- `src-tauri/src/platform/tray.rs`
- `src-tauri/src/lib.rs`
- `src/hooks/useRealtimeEvents.ts`
- `src/App.tsx`
- Tests: `src/components/chat/MessageTimeline.test.tsx`, `src/hooks/useRealtimeEvents.test.ts`, `src-tauri/tests/crypto_negative_tests.rs`, `src-tauri/tests/performance_security.rs`

**Tests to add or update**:
- Frontend (`MessageTimeline.test.tsx` / `timeline` unit tests): verify `buildTimelineItems` places each reader's avatar only on their latest read message across consecutive messages, updates cleanly when a newer receipt arrives, and keeps suppressing `"Sent"` on earlier seen own messages.
- Frontend (`useRealtimeEvents.test.ts`): verify incoming messages in `activeConvId` do NOT trigger `messageMarkSeen` while `isWindowFocusedRef.current === false` and DO increment unread count until focus returns.
- Rust (`performance_security.rs` or config test): verify `src-tauri/tauri.conf.json` `app.security.csp` `connect-src` allows `ipc:` and `http://ipc.localhost` (while staying tightly scoped with no wildcard hosts).
- Rust (`crypto_negative_tests.rs`): verify `render_unread_badge_bgra` renders high-contrast centered digit pixels for `1`, `12`, and `99+`, returns `None` for `0`, and `create_badge_hicon` (Windows `#[cfg(windows)]` test) succeeds cleanly without leaking GDI handles.

## Risks & Considerations

- **CSP scope (Constitution Minimal Permissions & CSP)**: Adding `ipc: http://ipc.localhost` to `connect-src` only permits Tauri's local in-process IPC protocol; no external origins are added.
- **Unfocused read-receipt behavior change**: Gating `messageMarkSeen` on `isWindowFocused` means peers will not see a "Seen" receipt while Bloop is unfocused behind the privacy shield, which is also more accurate for privacy (the user literally cannot read blurred messages while unfocused). Ensure regaining focus marks the active conversation's latest incoming message seen only when not viewing detached historical messages (`!isViewingHistorical`).
- **Windows GDI resource cleanup**: `CreateDIBSection` and `CreateBitmap` handles must always be freed via `DeleteObject` and the temporary `HICON` freed via `DestroyIcon` after `SetOverlayIcon` returns.
- **Manual Windows 11 verification**: `SetOverlayIcon` visual rendering at 100% and 150% DPI, close-to-tray -> new message -> restore, and clipboard image paste in a packaged production build (`npm run tauri build` or installed NSIS build) should be verified live on Windows 11.

## Open Questions

- [NEEDS CLARIFICATION: For Bug 1, should the current user's own avatar also be excluded from `visibleSeenBy` on incoming peer messages (so you only see other participants' read watermarks), or should all readers in `seen_by` simply be deduplicated to each reader's furthest-read message?]
