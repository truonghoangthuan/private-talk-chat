# Bug Verification: Reply Quote Horizontal Overflow & Unclickable External Links

- **Slug**: reply-overflow-link-click
- **Tested**: 2026-12-10
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

All automated frontend, TypeScript, and Rust security/regression checks pass with zero failures, confirming the overflow CSS classes, external link click wiring, and fail-closed URL validation. Because live desktop GUI rendering and OS `ShellExecuteW` browser launch were not exercised in this headless session, the verification result is `partial`.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | Desktop GUI visual check (`minWidth: 900`) & live `ShellExecuteW` browser launch | not-run | Headless CLI session; desktop WebView2 window and OS browser launch not interactively exercised |
| New / updated tests (Rust) | `cargo test --manifest-path src-tauri/Cargo.toml --test external_url_security_tests` | pass | 3 passed, 0 failed (`accepts_valid_http_and_https_urls`, `rejects_non_http_schemes_and_unc_paths`, `rejects_empty_oversized_control_whitespace_and_credentials`) |
| New / updated tests (Frontend) | `npm test` (`FormattedMessageText.test.tsx`, `MessageTimeline.test.tsx`, `VaultInspector.test.tsx`) | pass | Included in Vitest run; all targeted test files passed |
| Regression suite (Frontend) | `npm test` (`vitest run`) | pass | 27 test files passed, 574 tests passed |
| Regression suite (Rust) | `cargo test --manifest-path src-tauri/Cargo.toml` | pass | Full Rust unit and integration test suites passed (exit code 0) |
| Lint / type-check / build | `npm run build` (`tsc && vite build`) | pass | TypeScript strict check and Vite production bundle succeeded |

## Output Excerpts

```text
# npm run build && npm test
✓ built in 25.55s
 Test Files  27 passed (27)
      Tests  574 passed (574)

# cargo test --manifest-path src-tauri/Cargo.toml --test external_url_security_tests
running 3 tests
test rejects_empty_oversized_control_whitespace_and_credentials ... ok
test accepts_valid_http_and_https_urls ... ok
test rejects_non_http_schemes_and_unc_paths ... ok
test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s

# cargo test --manifest-path src-tauri/Cargo.toml
Command exited with code 0. (Duration: 8m29s)
```

## Residual Risks

- Live WebView2 CSS layout at `minWidth: 900` (reply quote truncation alongside hover action bars) has not been visually inspected in the running Tauri desktop window.
- Live `ShellExecuteW` invocation on Windows has not been triggered interactively to confirm the OS default browser opens on click for inline links, link preview cards, revealed spoiler links, and Vault Inspector Shared Links.

## Recommendation

Hold — all automated build, unit, and Rust security/regression suites pass, but manual desktop verification (`npm run tauri dev`: reply to a 120+ char message at minimum window width and click links in message text, link preview, spoiler, and Vault Inspector) is still required before closing the bug.
