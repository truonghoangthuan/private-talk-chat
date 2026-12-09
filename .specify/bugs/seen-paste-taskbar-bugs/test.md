# Bug Verification: Duplicate Seen Icons, Pasted Image IPC Error, and Missing Windows Taskbar Unread Badge

- **Slug**: seen-paste-taskbar-bugs
- **Tested**: 2026-12-09T16:20:00+07:00
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

All automated build, TypeScript, Vitest, and Rust test checks pass with zero failures, confirming seen-receipt deduplication, local IPC CSP configuration, focus-gated unread tracking, and Windows `HICON` badge generation. The overall result is `partial` because the live packaged Windows 11 desktop reproductions (WebView2 `Ctrl+V` clipboard image paste and Windows Explorer taskbar overlay rendering across tray hide/show and 100%/150% DPI) were not interactively executed.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix): Bug 1 (Duplicate seen icons) | Automated simulation in `src/components/chat/MessageTimeline.test.tsx` (plus live UI check skipped) | pass | Furthest-read deduplication, `currentUserId` exclusion, reader advancement, and `"Sent"` suppression verified in unit test; live client UI not launched |
| Reproduction (post-fix): Bug 2 (Packaged WebView2 clipboard paste) | Live `npm run tauri build` + `Ctrl+V` image paste in WebView2 | not-run | Interactive desktop GUI/clipboard reproduction not executed; CSP (`ipc: http://ipc.localhost`) and Rust `attachment_stage_pasted_bytes` raw-binary path verified via automated tests |
| Reproduction (post-fix): Bug 3 (Windows 11 taskbar badge & tray restore) | Live Windows 11 desktop tray hide/show + 100%/150% DPI visual check | not-run | Interactive Windows Explorer taskbar check not executed; focus-gating, `render_unread_badge_bgra`, and `#[cfg(windows)]` `create_badge_hicon` verified via automated tests |
| New / updated frontend tests | `npm test` (`vitest run`) | pass | 27 test files, 572 tests passed (includes `MessageTimeline.test.tsx` 17 tests, `useRealtimeEvents.test.ts` 4 tests) |
| New / updated & regression Rust tests | `cargo test --manifest-path src-tauri/Cargo.toml` | pass | Unit tests (4 passed) and all 17 integration test binaries passed (0 failed, 0 ignored), including `crypto_negative_tests` (5 passed), `performance_security` (17 passed), and `group_epoch_rotation_tests` (5 passed) |
| Type-check / production bundle | `npm run build` (`tsc && vite build`) | pass | TypeScript check and Vite production bundle succeeded (1646 modules transformed) |

## Output Excerpts

```text
> npm run build
✓ 1646 modules transformed.
✓ built in 57.89s

> npm test
 Test Files  27 passed (27)
      Tests  572 passed (572)

> cargo test --manifest-path src-tauri/Cargo.toml
test media_protocol_blocks_unauthenticated_and_evicted_requests_and_badge_renders ... ok (crypto_negative_tests: 5 passed; 0 failed)
test tauri_csp_allows_local_ipc_protocol_without_wildcard_origins ... ok (performance_security: 17 passed; 0 failed)
test pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs ... ok (group_epoch_rotation_tests: 5 passed; 0 failed)
test result: ok. 10 passed; 0 failed; 0 ignored (vault_expansion_security)
```

## Residual Risks

- Packaged WebView2 runtime enforcement of `connect-src 'self' ipc: http://ipc.localhost ...` during `Ctrl+V` clipboard image paste has not yet been exercised in a live `npm run tauri build` binary.
- Windows 11 Explorer `ITaskbarList3::SetOverlayIcon` visual legibility at 100% and 150% DPI and `TaskbarButtonCreated` re-application across startup (`visible: false`) and close-to-tray `hide()`/`show()` transitions require live desktop confirmation.

## Recommendation

Hold — automated tests and builds pass cleanly, but mark as pending live Windows 11 packaged verification of WebView2 clipboard image paste and Explorer taskbar badge rendering/tray restore before closing.
