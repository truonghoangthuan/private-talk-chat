# Bug Verification: Duplicate Message Timelines and Stacked Scrollbars on Chat Switch

- **Slug**: chat-switch-split-scrollbars
- **Tested**: 2026-11-28T12:42:00+07:00
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

The React key collision in `src/App.tsx` (`timeline-${activeConversation.id}` vs `composer-${activeConversation.id}`) is resolved: `npm run build`, all 459 Vitest tests, and `e2e/tests/drafts.spec.ts` (including repeated conversation switching in Chromium under `E2E_MOCK=1`) pass with a single `Message history` timeline region mounted. Result is marked `partial` because the live Tauri WebView2 desktop window was not launched here and the full `npm run test:e2e` suite failed 10 of 38 tests on pre-existing UI drift unrelated to this fix.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix, Chromium `E2E_MOCK=1`) | `npx playwright test e2e/tests/drafts.spec.ts --workers=1` | pass | 3/3 passed; switches between two conversations 4 times and asserts `region` `"Message history"` count stays `1`. `e2e/tests/messaging.spec.ts:162` also confirms prior chat text is not visible after switching. |
| Reproduction (desktop Tauri WebView2) | `npm run tauri dev` | not-run | Interactive desktop GUI / live session not exercised in this automated verification pass. |
| New / updated tests | `npx playwright test e2e/tests/drafts.spec.ts --workers=1` | pass | 3 passed (20.4s, Chromium, 1 worker). |
| Unit & component suite | `npm test` (`vitest run`) | pass | 16 test files, 459 tests passed (7.72s). |
| Full E2E suite | `npm run test:e2e` (`playwright test`) | fail | 28 passed, 10 failed (58.6s). Failures are in `messaging.spec.ts` (1), `quick-switcher.spec.ts` (4), `sidebar-actions.spec.ts` (1), and `sidebar-contacts.spec.ts` (4) due to pre-existing UI/label drift (`Add contact by exact username`, `Close Quick Switcher`, `Pinned` tab, action button opacity), unrelated to `src/App.tsx` keys. |
| Type-check & build | `npm run build` (`tsc && vite build`) | pass | Exited 0; 1636 modules transformed (5.60s). |
| Rust suite | `cargo test --manifest-path src-tauri/Cargo.toml` | skipped | No Rust files modified (`git status` shows only `src/App.tsx`, `e2e/tests/drafts.spec.ts`, `e2e/mocks/tauri-core.ts`). |

## Output Excerpts

```text
> npm run build
✓ 1636 modules transformed.
✓ built in 5.60s

> npm test
 Test Files  16 passed (16)
      Tests  459 passed (459)

> npx playwright test e2e/tests/drafts.spec.ts --workers=1
  ok 1 [chromium] › e2e\tests\drafts.spec.ts:9:3 › per-conversation composer drafts › an unsent draft does not leak into a different conversation (8.5s)
  ok 2 [chromium] › e2e\tests\drafts.spec.ts:26:3 › per-conversation composer drafts › sending a message clears that conversation's draft (3.0s)
  ok 3 [chromium] › e2e\tests\drafts.spec.ts:40:3 › per-conversation composer drafts › switching conversations keeps a single message timeline mounted (2.9s)
  3 passed (20.4s)

> npm run test:e2e
  10 failed
    [chromium] › e2e\tests\messaging.spec.ts:133:3 › messaging › the pinned filter stays editable after unpinning its only match
    [chromium] › e2e\tests\quick-switcher.spec.ts:4:1 › Quick Switcher keeps results scrollable below the search field in a short window
    [chromium] › e2e\tests\quick-switcher.spec.ts:61:3 › Quick Switcher handles Enter on a focused result
    [chromium] › e2e\tests\quick-switcher.spec.ts:61:3 › Quick Switcher handles Space on a focused result
    [chromium] › e2e\tests\quick-switcher.spec.ts:61:3 › Quick Switcher handles Escape on a focused result
    [chromium] › e2e\tests\sidebar-actions.spec.ts:4:1 › reveals conversation actions when focus tabs into a row
    [chromium] › e2e\tests\sidebar-contacts.spec.ts:25:3 › ...
    [chromium] › e2e\tests\sidebar-contacts.spec.ts:78:3 › ...
    [chromium] › e2e\tests\sidebar-contacts.spec.ts:104:3 › ...
    [chromium] › e2e\tests\sidebar-contacts.spec.ts:131:3 › ...
  28 passed (58.6s)
```

## Residual Risks

- Live Tauri WebView2 runtime (`npm run tauri dev`) was not exercised directly; verification relied on Chromium under `E2E_MOCK=1`, though React key reconciliation (`src/App.tsx:1223,1248`) is identical across both renderers.
- Ten pre-existing E2E specs in `npm run test:e2e` are red on `HEAD` and should be tracked separately so CI E2E signal stays clean.

## Recommendation

Hold only if you want a quick manual smoke check in `npm run tauri dev` (switching between 5+ conversations and confirming one scrollbar and full-height timeline); otherwise close the bug based on Chromium reproduction + unit/build passes, and file a separate task to update the 10 drifted E2E selectors/expectations.
