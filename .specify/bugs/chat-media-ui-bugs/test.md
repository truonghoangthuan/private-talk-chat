# Bug Verification: Broken Sent Image Display & Trapped Lightbox, Clipboard Image Paste, Collapsed Emoji Picker, and Spurious Composer Scrollbar

- **Slug**: chat-media-ui-bugs
- **Tested**: 2026-11-26T00:50:51+07:00
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

All automated frontend build, Vitest, and Rust unit/integration test suites pass after the fix, including the new tests for Windows `http://privatetalk-media.localhost` URL generation, `pasted_attachment` validation/E2EE round-trip, `MediaViewer` `z-40` stacking, emoji picker `w-max`, and `overflow-y-hidden` textarea defaults. Interactive visual and input reproduction in the running Windows WebView2 Tauri desktop app was not executed in this CLI session, so final verification is marked `partial` pending manual desktop confirmation.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | Launch Windows Tauri app (`npm run tauri dev`) and test image load, lightbox/privacy shield, `Ctrl+V` paste, emoji picker, and single-line scrollbar | not-run | Requires interactive Windows WebView2 desktop session; not executed in CLI test run. |
| New / updated tests | `npm test` (`vitest run`) & `cargo test --manifest-path src-tauri/Cargo.toml` | pass | Covers `media_protocol_url_matches_platform_origin_and_round_trips`, `pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs`, `MediaViewer.test.tsx`, and `MessageComposer.test.tsx`. |
| Regression suite | `npm test` & `cargo test --manifest-path src-tauri/Cargo.toml` | pass | 14 Vitest files (467 tests) and 3 Rust unit + 47 integration tests across 11 suites passed; 0 failed. |
| Lint / type-check | `npm run build` (`tsc && vite build`) | pass | TypeScript check and Vite production bundle succeeded (1627 modules transformed). |

## Output Excerpts

```text
✓ 1627 modules transformed.
✓ built in 5.78s

 Test Files  14 passed (14)
      Tests  467 passed (467)
```

```text
test media_protocol_url_matches_platform_origin_and_round_trips ... ok
test pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs ... ok
```

## Residual Risks

- Live Windows WebView2 custom-protocol interception (`http://privatetalk-media.localhost` against `tauri.conf.json` CSP), `document.body` portal layout with focus-loss privacy blur, native Windows clipboard `Ctrl+V` paste events, emoji popover rendering, and single-line textarea `offsetHeight - clientHeight` behavior have not yet been visually confirmed in `npm run tauri dev`.

## Recommendation

Hold — automated checks pass with zero regressions, but run `npm run tauri dev` on Windows to manually confirm all four UI/WebView2 symptoms before closing the bug.
