# Bug Fix: Reply Quote Horizontal Overflow & Unclickable External Links

- **Slug**: reply-overflow-link-click
- **Fixed**: 2026-12-10
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Fixed horizontal overflow on reply message bubbles by adding flex-shrink and overflow containment classes (`min-w-0 max-w-full`, `block w-full max-w-full overflow-hidden`, `shrink-0`, and `overflow-x-hidden`), and added a fail-closed `open_external_url` Tauri IPC command backed by Windows `ShellExecuteW` wired to all three external link click sites.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src/components/chat/MessageBubble.tsx` | modified | Added `min-w-0 max-w-full` on bubble container, `block w-full max-w-full overflow-hidden` on reply quote button, `shrink-0` on hover action bars, and `handleExternalLinkClick` on link preview cards |
| `src/components/chat/MessageTimeline.tsx` | modified | Added `overflow-x-hidden` to timeline scroll container |
| `src/components/chat/MessageComposer.tsx` | modified | Added `shrink-0` to cancel reply button |
| `src/components/chat/FormattedMessageText.tsx` | modified | Wired inline message links (including revealed spoiler links) to `handleExternalLinkClick` |
| `src/components/chat/VaultInspector.tsx` | modified | Wired Shared Links entries to `handleExternalLinkClick` |
| `src/lib/tauri-client.ts` | modified | Added `tauriClient.openExternalUrl` and `handleExternalLinkClick` helper |
| `src-tauri/src/platform/window.rs` | modified | Added `validate_external_url` (`http`/`https` allowlist, length `<= 2048`, no control/whitespace/NUL/credentials) and `open_external_url_in_browser` (`ShellExecuteW`) |
| `src-tauri/src/commands/preferences.rs` | modified | Added `open_external_url` Tauri IPC command |
| `src-tauri/src/lib.rs` | modified | Registered `commands::open_external_url` in `tauri::generate_handler!` |
| `specs/001-private-talk-chat/contracts/tauri-ipc.md` | modified | Documented `open_external_url(url)` IPC contract |
| `src-tauri/tests/external_url_security_tests.rs` | added test | Adversarial & positive tests for `validate_external_url` |
| `src/components/chat/FormattedMessageText.test.tsx` | added test | Verified `handleExternalLinkClick` prevents default, stops propagation, and calls `openExternalUrl` |
| `src/components/chat/MessageTimeline.test.tsx` | added test | Verified `MessageBubble` and `MessageTimeline` overflow containment classes |
| `src/components/chat/VaultInspector.test.tsx` | updated test | Verified `tauriClient.openExternalUrl` availability |

## Tests Added or Updated

- `src-tauri/tests/external_url_security_tests.rs::accepts_valid_http_and_https_urls` — verifies `http://` and `https://` URLs (including `localhost` and private IP) pass validation.
- `src-tauri/tests/external_url_security_tests.rs::rejects_non_http_schemes_and_unc_paths` — verifies fail-closed rejection of `file://`, `javascript:`, `data:`, `ms-msdt:`, `search-ms:`, `smb://`, UNC paths, `ftp://`, and `mailto:`.
- `src-tauri/tests/external_url_security_tests.rs::rejects_empty_oversized_control_whitespace_and_credentials` — verifies rejection of empty/whitespace/control/NUL chars, embedded credentials, missing host, and URLs `> 2048` chars.
- `src/components/chat/FormattedMessageText.test.tsx` — verifies `handleExternalLinkClick` prevents default navigation, stops propagation, and invokes `tauriClient.openExternalUrl`.
- `src/components/chat/MessageTimeline.test.tsx` — verifies `min-w-0 max-w-full`, `block w-full max-w-full overflow-hidden`, and `overflow-x-hidden` on reply bubbles and timeline.
- `src/components/chat/VaultInspector.test.tsx` — asserts `tauriClient.openExternalUrl` is defined.

## Local Verification

- Commands run: `npm run build && npm test` → passed (`tsc` + `vite build` succeeded; Vitest 27 files, 574 tests passed).
- Commands run: `cargo test --manifest-path src-tauri/Cargo.toml --test external_url_security_tests` → passed (3 passed, 0 failed).
- Manual checks: None (desktop GUI / live `ShellExecuteW` launch not exercised in headless CLI).

## Deviations from Assessment

- Placed `open_external_url` command in `src-tauri/src/commands/preferences.rs` (alongside `window_set_theme`) instead of `src-tauri/src/commands/mod.rs` to match existing window command placement.
- Allowed `http`/`https` URLs targeting `localhost` and RFC1918 IPs in `validate_external_url` because `open_external_url` is user-clicked browser navigation rather than automatic background SSRF fetching (`link_preview.rs`).

## Follow-ups

- Run `/speckit-bug-test slug=reply-overflow-link-click` to validate in the desktop app (long reply truncation at `minWidth: 900` and live `ShellExecuteW` browser launch on link click).
