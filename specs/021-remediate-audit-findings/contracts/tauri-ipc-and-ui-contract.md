# Contract: Tauri IPC Events, UI Privacy Shield & Windows Release/Upgrade (`021-remediate-audit-findings`)

**Date**: 2026-12-11 | **Base Contract**: [001 tauri-ipc.md](../../001-private-talk-chat/contracts/tauri-ipc.md)

---

## 1. Tauri IPC & Event Contract Updates

### 1.1 Events (Rust -> WebView UI)

| Event Name | Payload DTO | Behavioral Contract |
| --- | --- | --- |
| `outbox:updated` | `{ items: OutboxItemDto[] }` | `items` is **always** an array (never `{}`), including after group leave (`conversation_leave_group`) and realtime group removal/deletion (`start_realtime_loop`). UI listeners validate `Array.isArray(payload?.items)` and fall back to `tauriClient.outboxList()` if malformed. |
| `session:locked` | `SessionRestoreDto` | When `status === "locked"`, UI sets `lockedSession` and renders `<LockScreen />`. When `status === "unauthenticated"`, UI clears `lockedSession` (`null`) and routes to `<AuthScreen />`. |
| `realtime:message_deleted` | `{ message_id: string, conversation_id: string \| null }` | Emitted when server `DELETE` arrives with or without `conversation_id`. UI evicts matching message/media/pin/bookmark state by `message_id`. |
| `realtime:presence_changed` | `{ online_user_ids: string[] }` | Derived from `presence_refs_by_user` (`>= 1` active `phx_ref`). Status/note/lock updates or single-device leaves do not drop a user offline while any `phx_ref` remains. |

### 1.2 Removed Dead Client Methods (`src/lib/tauri-client.ts`)

- Remove `tauriClient.onMessageSeen` (listened to obsolete `"realtime:message_seen"`, superseded by `"realtime:read_receipts_batch"`).
- Remove `tauriClient.pickAttachmentFile` (superseded by `tauriClient.pickAttachmentFiles`).

---

## 2. WebView UI Security & Fail-Closed Contracts

### 2.1 Full-Viewport Focus-Loss Privacy Shield

- When `isWindowFocused === false` (triggered by `window:focus_changed`, `blur`, or `visibilitychange`):
  1. `PrivacyShieldOverlay` renders via `createPortal(..., document.body)` at `fixed inset-0 z-[200]` covering 100% of the viewport including `<Titlebar />`, modals, drawers, lightboxes, and floating portals.
  2. `document.documentElement` carries `data-window-blurred="true"`.
  3. `<Titlebar />` suppresses unread count badge rendering.
  4. All floating popovers (`UserProfileCard`, `ContextMenu`, `MessageBubble` reaction picker, `UserStatusDock` status popover, `MessageComposer` emoji/quick-send popovers, `VaultInspector` quick-send emoji picker, `ProfileModal` emoji picker) close or remain hidden.

### 2.2 Pinned Messages View & Banner Fail-Closed Contract

- `PinnedMessagesView` and `PinnedMessageBanner` evaluate `getPinnedMessageBlockReason(entry, Date.now())`:
  - `"removed"` (`is_removed || status === "removed"`), `"expired"` (`status === "expired" || expires_at <= now`), or `"verification_failed"` (`status !== "verified"`) MUST render a fail-closed blocked notice (or omit from active banner) with zero plaintext, attachment preview, or jump-to-unverified leakage.
  - When verified and `attachment.kind === "file"`, `PinnedMessagesView` renders a safe file card (filename, size, Save button) and MUST NOT pass `kind === "file"` to `<MediaViewer>`.

---

## 3. Release Pipeline & Windows NSIS Upgrade Contract

### 3.1 GitHub Actions Workflow (`.github/workflows/release.yml`)

- Untrusted dispatch/ref inputs (`github.event_name`, `inputs.tag`, `github.ref_name`) and step outputs (`version`, `tag`, `github.repository`) MUST be passed strictly via `env:` variables—never interpolated via `${{ ... }}` inside `pwsh` scripts.
- `PRIVATE_TALK_UPDATER_SIGNING_KEY` MUST NOT be injected into the `env:` of the untrusted tag-parsing step.
- Workflow MUST run `npm test` (`vitest run`) alongside `npm run build` and `cargo test --manifest-path src-tauri/Cargo.toml` before packaging/signing.

### 3.2 Windows Installer Upgrade (`src-tauri/windows/nsis-hooks.nsh`)

- Stop only `${MAINBINARYNAME}.exe` (`private-talk.exe`); remove nonexistent `Bloop.exe` `taskkill`.
- `NSIS_HOOK_PREINSTALL` detects legacy `Bloop` installations, migrates `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` `"Bloop"` and `"Bloop_*"` values to `"Zahoo"` / `"Zahoo_*"` pointing at `"$INSTDIR\${MAINBINARYNAME}.exe" --minimized`, removes legacy `Bloop` shortcuts, Uninstall/app registry keys, and `%LOCALAPPDATA%\Bloop`, and preserves `%LOCALAPPDATA%\PrivateTalk` + WebView2 `com.privatetalk.desktop` data intact.
- `NSIS_HOOK_PREUNINSTALL` removes `"Zahoo"`, `"Bloop"`, `"Zahoo_*"`, and `"Bloop_*"` Run values.
