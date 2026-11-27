# Quickstart & Validation Guide: Sealed Vault UX Overhaul (`009-sealed-vault-ux-overhaul`)

**Feature**: `009-sealed-vault-ux-overhaul`  
**Date**: 2026-11-26  

---

## Prerequisites

- Windows 10/11 desktop environment with Rust toolchain (`cargo`), Node.js 20+, and WebView2 runtime.
- Optional live Supabase project with migrations `0001` through `0006_reactions_and_bulk_read.sql` applied (when `PRIVATE_TALK_SUPABASE_URL` and `PRIVATE_TALK_SUPABASE_ANON_KEY` are unset, Bloop runs against `LocalLoopbackStore`).

---

## 1. Automated Verification Suite

Run all frontend and Rust security/unit test gates from repository root:

```powershell
# TypeScript strict typecheck + Vite production bundle
npm run build

# Frontend unit & component tests (timeline dividers/bursts, context menus, Vault Inspector, preferences, profile preview)
npm test

# Rust unit & adversarial security tests (reaction AEAD/Ed25519 negative tests, Quick Lock memory/IPC fail-closed tests, mute/notification privacy, bulk read)
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected outcome: `0` TypeScript/Vite errors, `100%` Vitest suites passing, and `100%` Cargo tests passing including adversarial tamper/replay cases.

---

## 2. End-to-End Desktop Validation Scenarios

Launch two isolated local profiles side-by-side in separate PowerShell windows (or single-instance local mode):

```powershell
# Instance A (Alice)
$env:PRIVATE_TALK_PROFILE = "alice"
npm run tauri dev
```

### Scenario A: Zero-Flash Startup, Cerulean Palette & Sealed Vault Layout (`US1`, `SC-001`, `SC-002`)
1. Toggle between **Sealed Vault Dark** and **Cerulean Light** in Profile & Settings, restarting the app in each mode.
2. Confirm frame-1 theme and accurate version (`0.4.4`) render with zero opposite-theme or `0.1.0` flash.
3. Verify the leftmost 64px icon rail is gone, user controls sit in the bottom sidebar dock, idle conversation rows show timestamps and full-width previews (quick actions overlay only on hover/focus), and toggling the right-hand **Vault Inspector** displays Shared Media, Pinned Messages, Members, and collapsible Channel Safety side-by-side with the live timeline (collapsing to an overlay drawer at `900px` width).

### Scenario B: Readable Timeline, Substring Copy, Context Menus & Profile Preview (`US2`, `SC-003`, `SC-007`)
1. Drag-select a single word inside a message bubble and press `Ctrl+C`; paste into the composer to verify only the selected substring copied.
2. Send messages containing short and long URLs and consecutive messages within 2 minutes; verify natural URL wrapping, calendar date dividers (`Today`), end-of-burst timestamp placement, and received burst avatars.
3. Right-click (and press `Shift+F10`) on messages and sidebar conversation rows to verify keyboard-navigable context menus and `Escape` dismissal.
4. Open **Profile & Settings**, pick a new PNG/JPG/WEBP avatar, confirm the circular preview updates immediately before saving, toggle 24-hour clock, and click **Discard Changes** on profile edits to verify the 24-hour preference remains active.
5. Trigger **Mark all as read** across unread chats and confirm badges clear in `< 1s`.

### Scenario C: End-to-End Encrypted Emoji Reactions (`US3`, `SC-004`)
1. Add reactions from message hover actions or context menu (`👍`, `🔥`), verify live pill counts and active state across participants, and click an active pill again to remove it.
2. Remove a reacted message as sender and verify reaction pills clear immediately.
3. Inspect `public.message_reactions` (if connected to Supabase) to verify only `nonce`, `ciphertext`, and `signature` bytea columns exist (`0` bytes of plaintext emoji).

### Scenario D: Synced Mute, Notification Privacy & Click-to-Open (`US4`, `SC-005`)
1. Mute Conversation A, leave Conversation B unmuted, and set Notification Privacy to **Sealed** (default).
2. Unfocus Bloop and receive messages in both conversations: verify Conversation A triggers `0` Windows toasts and adds `0` to the taskbar badge; Conversation B shows `"Bloop — New encrypted message"` with zero sender/body leak.
3. Click Conversation B's Windows toast and verify Bloop focuses and opens Conversation B.

### Scenario E: System Tray & Quick Lock (`US5`, `SC-006`)
1. Press `Ctrl+L` (or click Lock in the bottom dock / system tray menu) and verify the workspace clears in `< 200 ms` behind the password unlock screen.
2. Restart Bloop while locked and confirm it stays on the password unlock screen until unlocked with the valid password.
3. With **Minimize to system tray on close** enabled, click the window `X` button to confirm Bloop hides to the Windows system tray, reopens from `Open Bloop` or tray click, and terminates cleanly via `Quit Bloop`.
