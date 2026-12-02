# Bug Verification: Poll Rendering Blank, Reaction Button No-Op, Emoji Picker Scrollbars & Global Scrollbar Styling

- **Slug**: poll-react-emoji-scrollbars
- **Tested**: 2026-12-02T13:46:00+07:00
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

All automated build, frontend unit/component tests, and full Rust security/crypto/integration suites pass after the fix, confirming poll single-message hydration, fail-closed DM poll rejection, and emoji picker layout class updates. Result is marked `partial` because interactive desktop WebView2 GUI reproduction (visual poll bubble update, portaled reaction popover click/clamping, and Windows WebView2 scrollbar rendering) was not executed in this CLI environment.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | Interactive Tauri desktop UI (`npm run tauri dev`: create poll, click React, inspect emoji & app scrollbars) | not-run | Headless CLI session; no live Windows WebView2 GUI driver executed |
| New / updated tests (Rust) | `cargo test --manifest-path src-tauri/Cargo.toml` (`us10_e2ee_group_quick_polls_and_fail_closed_invariants`) | pass | `daily_chat_essentials_security`: 10 passed, 0 failed |
| New / updated tests (Frontend) | `npm test` (`vitest run`: `MessageTimeline.test.tsx`, `MessageComposer.test.tsx`) | pass | 17 test files, 501 tests passed |
| Regression suite | `cargo test --manifest-path src-tauri/Cargo.toml` | pass | Full Rust suite: 103 passed, 0 failed across all test targets |
| Lint / type-check | `npm run build` (`tsc && vite build`) | pass | 1640 modules transformed, built `dist/` |

## Output Excerpts

```text
> npm run build
✓ 1640 modules transformed.
✓ built in 3.63s

> npm test
 Test Files  17 passed (17)
      Tests  501 passed (501)

> cargo test --manifest-path src-tauri/Cargo.toml
test us10_e2ee_group_quick_polls_and_fail_closed_invariants ... ok
test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 5.56s
```

## Residual Risks

- Live WebView2 rendering of `::-webkit-scrollbar` rules, `color-scheme` dark/light switching, portaled `MessageBubble` reaction picker positioning/scroll-dismissal, and real-time `PollCreatorModal` UI state update have not been visually verified in `npm run tauri dev`.
- `vitest` runs in a Node SSR environment (`renderToStaticMarkup`) without `jsdom`, so interactive DOM portal and `mousedown`/scroll event behavior in `MessageBubble` is unverified by automated tests.

## Recommendation

Hold — automated build, Vitest, and full Rust regression suites pass; perform a quick manual smoke test in `npm run tauri dev` (create a group poll, click React on a message, open the emoji picker, and check dark/light scrollbars) before closing the bug.
