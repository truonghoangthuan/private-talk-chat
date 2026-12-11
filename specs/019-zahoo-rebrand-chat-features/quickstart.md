# Quickstart Validation Guide: Feature 019

**Feature**: `019-zahoo-rebrand-chat-features`
**Date**: 2026-12-11
**Related Docs**: [spec.md](file:///c:/work/temp/playground/private-talk-chat/specs/019-zahoo-rebrand-chat-features/spec.md), [data-model.md](file:///c:/work/temp/playground/private-talk-chat/specs/019-zahoo-rebrand-chat-features/data-model.md), [tauri-ipc.md](file:///c:/work/temp/playground/private-talk-chat/specs/019-zahoo-rebrand-chat-features/contracts/tauri-ipc.md)

## Prerequisites

- Windows desktop development environment with Rust toolchain, Node.js, and Tauri v2 CLI.
- Working tree built cleanly after implementation.

## Automated Verification Commands

```powershell
# 1. Frontend TypeScript check + Vite production bundle
npm run build

# 2. Frontend Vitest unit & component tests (UserProfileCard, VaultInspector leaderboard, ProfileModal badge setting, Zahoo title/branding)
npm test

# 3. Rust unit & security/adversarial tests (leaderboard membership fail-closed, system notice/deleted exclusion, taskbar dot vs count bitmap, startup Zahoo migration, notification title)
cargo test --manifest-path src-tauri/Cargo.toml
```

## End-to-End Manual Validation Scenarios

### 1. Zahoo Rebrand, Logo & Installer
1. Run `npm run tauri dev` (or build NSIS installer via `npm run tauri build`).
2. Confirm window title, custom titlebar, Auth screen, Lock screen, empty workspace, Settings startup toggle, system tray tooltip/menu, and sealed notifications all display **Zahoo** (zero visible **Bloop** strings).
3. Confirm in-app logo, window icon, taskbar icon, Alt+Tab icon, and system tray icon display the purple square `"Zahoo!"` mark cleanly.
4. Confirm NSIS bundle output produces a `Zahoo_*_x64-setup.exe` installer with the purple square `"Zahoo!"` icon and installs/uninstalls under **Zahoo** while preserving existing `%LOCALAPPDATA%\PrivateTalk` sessions and preferences.

### 2. Conversation Leaderboard
1. Open a group or direct conversation with messages from multiple members (plus one member with 0 messages and at least one deleted message and one system notice such as a group rename).
2. Open the **Inspector** panel and inspect the **Leaderboard** section.
3. Verify every current member is listed in descending message-count order (alphabetical tie-breaker), 0-message members appear at the bottom with `0`, deleted messages and system notices are excluded, and local contact nicknames are respected.
4. Send a new message and delete a message; confirm the leaderboard counts update accurately.
5. Open **Note to Self** and confirm the leaderboard shows the current user with their non-deleted note count.

### 3. User Profile Preview Card
1. In a direct or group conversation, click another participant's avatar on a message bubble (and on the direct-chat header or inspector member/leaderboard rows).
2. Confirm a compact card opens showing their avatar (or initials fallback), display name, and `@username`, stays inside window bounds, and switches cleanly when clicking a different user's avatar.
3. Confirm clicking outside, pressing `Escape`, clicking the same avatar again, or switching conversations dismisses the card.
4. Confirm clicking your own avatar never opens the preview card.
5. With the preview card open, unfocus the window and confirm the full-viewport privacy blur shield obscures the card.

### 4. Windows Taskbar Notification Badge Style
1. Ensure at least 1 unread message exists so the Windows taskbar overlay shows a numeric badge (`1`..`99+`).
2. Open **Settings** (Profile modal) → **Taskbar notification badge**, and switch from **Unread count** to **Simple red dot**.
3. Confirm the Windows taskbar icon overlay immediately changes to a solid red dot with no digits.
4. Close and reopen Zahoo; confirm **Simple red dot** remains selected and active while unread messages exist.
5. Mark all conversations read; confirm the red dot clears from the taskbar.
6. Trigger a new unread message and switch back to **Unread count**; confirm the numeric badge returns immediately.
