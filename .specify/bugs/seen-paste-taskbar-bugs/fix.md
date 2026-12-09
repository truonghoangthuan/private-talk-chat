# Bug Fix: Duplicate Seen Icons, Pasted Image IPC Error, and Missing Windows Taskbar Unread Badge

- **Slug**: seen-paste-taskbar-bugs
- **Fixed**: 2026-12-09T15:52:00+07:00
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Fixed all three bugs identified in the assessment:
1. **Duplicate seen-receipt avatars**: Deduplicated rendered seen receipts in `buildTimelineItems` so each reader appears once on their furthest-read message, excluded `currentUserId` from `visibleSeenBy` (per user clarification), and kept `resolveMessageDeliveryState` reading raw `message.seen_by` so earlier seen own messages still suppress `"Sent"`.
2. **Pasted image IPC error**: Added `ipc: http://ipc.localhost` to `connect-src` in `src-tauri/tauri.conf.json` so WebView2 production builds permit Tauri's custom-protocol IPC `fetch` and deliver raw `ArrayBuffer` payloads as `InvokeBody::Raw` without falling back to JSON `postMessage`.
3. **Missing Windows Taskbar unread badge**: Replaced the `CreateBitmap` DDB icon path with a `CreateDIBSection` (`BITMAPV5HEADER` + `BI_BITFIELDS`) 32-bpp alpha `HICON` wrapped in an RAII `OwnedHicon`, enlarged digit rendering (`3x` for 1 digit, `2x` for 2 digits, compact `2x` for `99+`), tracked desired vs applied badge state with `reapply_taskbar_unread_badge` on `TaskbarButtonCreated` and window `show()`, and gated active-conversation `messageMarkSeen` and unread suppression on `isWindowFocused`.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src/lib/timeline.ts` | modified | Added `visibleSeenBy` to `TimelineMessageItem` via backward-pass reader deduplication and `currentUserId` exclusion |
| `src/components/chat/MessageTimeline.tsx` | modified | Passed `currentUserId` to `buildTimelineItems` and `visibleSeenBy` to `MessageBubble` |
| `src/components/chat/MessageBubble.tsx` | modified | Added optional `visibleSeenBy` prop for metadata row and avatar stack rendering while keeping `resolveMessageDeliveryState` on `message.seen_by` |
| `src-tauri/tauri.conf.json` | modified | Added `ipc: http://ipc.localhost` to `app.security.csp` `connect-src` |
| `src-tauri/src/platform/taskbar.rs` | modified | Added 3x/2x legible badge glyph rendering, `CreateDIBSection` `BITMAPV5HEADER` `create_badge_hicon` + `OwnedHicon`, `DESIRED_BADGE_COUNT`/`APPLIED_BADGE_COUNT`, `reapply_taskbar_unread_badge`, and `HRESULT` warning logs |
| `src-tauri/src/platform/window.rs` | modified | Registered `TaskbarButtonCreated` in `register_session_lock_listener` and called `reapply_taskbar_unread_badge` in `session_lock_wndproc` |
| `src-tauri/src/platform/tray.rs` | modified | Called `reapply_taskbar_unread_badge` after `window.show()` on tray open and left-click |
| `src-tauri/src/lib.rs` | modified | Called `reapply_taskbar_unread_badge` after `window.show()` at startup and toast click |
| `src/hooks/useRealtimeEvents.ts` | modified | Extracted `shouldAutoMarkIncomingSeen`, gated active-conv `messageMarkSeen` and unread suppression on `isWindowFocusedRef?.current !== false` |
| `src/App.tsx` | modified | Marked active conversation's latest incoming message seen and cleared unread when `isWindowFocused` transitions `false -> true` (unless `isViewingHistorical`) |
| `src/components/chat/MessageTimeline.test.tsx` | added test | Verified furthest-read deduplication, `currentUserId` exclusion, live update movement, and `"Sent"` suppression on earlier own messages |
| `src/hooks/useRealtimeEvents.test.ts` | added test | Verified unfocused active-conversation incoming messages skip `messageMarkSeen` and increment unread count |
| `src-tauri/tests/crypto_negative_tests.rs` | updated test | Verified centered white digit pixel counts for `1`, `12`, `99+`, transparent corners, `0` returning `None`, and Windows `create_badge_hicon` repeated creation |
| `src-tauri/tests/performance_security.rs` | added test | Verified `tauri.conf.json` `connect-src` allows `ipc:` and `http://ipc.localhost` without wildcard hosts |

## Diff Highlights

- `src/lib/timeline.ts`: Backward pass computes `visibleSeenBy` per message, skipping `currentUserId` and already-placed `user_id`s while reusing a module-level `EMPTY_SEEN_BY` array to preserve `React.memo`.
- `src-tauri/tauri.conf.json`: `connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* https://*.supabase.co wss://*.supabase.co`.
- `src-tauri/src/platform/taskbar.rs`: `create_badge_hicon` builds a top-down `BITMAPV5HEADER` (`BI_BITFIELDS`) DIB section plus inverted-alpha 1-bpp AND mask, frees GDI bitmaps immediately after `CreateIconIndirect`, and wraps the `HICON` in `OwnedHicon` (`Drop` calls `DestroyIcon`).

## Tests Added or Updated

- `src/components/chat/MessageTimeline.test.tsx` — furthest-read seen deduplication, `currentUserId` exclusion, receipt update movement, and `"Sent"` suppression on earlier seen own messages.
- `src/hooks/useRealtimeEvents.test.ts` — `shouldAutoMarkIncomingSeen` focus gating and `applyMessageUpsertToConversations` unread increment when unfocused.
- `src-tauri/tests/crypto_negative_tests.rs::media_protocol_blocks_unauthenticated_and_evicted_requests_and_badge_renders` — digit pixel density assertions for `1`, `12`, `99+` and Windows `create_badge_hicon` loop.
- `src-tauri/tests/performance_security.rs::tauri_csp_allows_local_ipc_protocol_without_wildcard_origins` — `tauri.conf.json` `connect-src` CSP check.

## Local Verification

- Commands run:
  - `npm run build` (`tsc && vite build`) → passed (1646 modules built cleanly).
  - `npm test` (`vitest run`) → passed (27 test files, 572 tests passed).
  - `cargo test --manifest-path src-tauri/Cargo.toml` → passed (all unit and integration test binaries passed, 0 failed, 0 ignored).
- Manual checks: None (interactive packaged Windows 11 desktop verification deferred to `/speckit-bug-test`).

## Deviations from Assessment

- Excluded `currentUserId` from `visibleSeenBy` in `buildTimelineItems` (resolving the assessment's `[NEEDS CLARIFICATION]` per user selection during confirmation).
- Extracted pure helper `shouldAutoMarkIncomingSeen` in `src/hooks/useRealtimeEvents.ts` so the focus-gating branch is directly unit-testable in Vitest's Node environment.

## Follow-ups

- Run `/speckit-bug-test slug=seen-paste-taskbar-bugs` and perform live Windows 11 packaged verification for clipboard image paste, `SetOverlayIcon` badge legibility at 100%/150% DPI, and close-to-tray -> unread message -> restore.
