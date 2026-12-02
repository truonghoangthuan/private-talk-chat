# Bug Verification: Blank Dark Screen on Startup (Hooks Violation in `App`)

- **Slug**: startup-dark-screen
- **Tested**: 2026-12-02T09:39:05+07:00
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: verified

## Summary

The Rules-of-Hooks crash on `booting -> unlocked`, `unauthenticated -> signed in`, and `locked -> unlocked` transitions no longer reproduces. All 6 Playwright auth and startup-restore tests, all 500 Vitest unit/component tests, and the TypeScript/Vite production build pass with zero errors.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | `npx playwright test e2e/tests/auth.spec.ts` | pass | Login, register, and startup unlocked-restore all pass (previously 2/5 failed with React `#310`) |
| New / updated tests | `npx playwright test e2e/tests/auth.spec.ts` | pass | 6/6 passed, including `restoring an unlocked session on startup renders the main chat UI without page errors` |
| Regression suite | `npm test` | pass | 17 test files, 500 tests passed |
| Lint / type-check | `npm run build` | pass | `tsc && vite build` exited 0 (1640 modules transformed) |
| Full E2E suite | `npm run test:e2e` | skipped | Skipped; `fix.md` recorded 10 pre-existing unrelated failures in other specs |
| Rust test suite | `cargo test --manifest-path src-tauri/Cargo.toml` | skipped | No Rust files modified |

## Output Excerpts

```text
> npx playwright test e2e/tests/auth.spec.ts
  ok 1 [chromium] › e2e\tests\auth.spec.ts:5:3 › auth › shows the login screen on first load (5.9s)
  ok 3 [chromium] › e2e\tests\auth.spec.ts:16:3 › auth › rejects a too-short password before calling the backend (6.0s)
  ok 6 [chromium] › e2e\tests\auth.spec.ts:63:3 › auth › restoring an unlocked session on startup renders the main chat UI without page errors (6.0s)
  ok 2 [chromium] › e2e\tests\auth.spec.ts:26:3 › auth › shows an error for wrong credentials and stays on the login screen (6.2s)
  ok 5 [chromium] › e2e\tests\auth.spec.ts:51:3 › auth › registering a new account reaches the main chat UI (6.2s)
  ok 4 [chromium] › e2e\tests\auth.spec.ts:41:3 › auth › logs in with valid credentials and reaches the main chat UI (6.3s)
  6 passed (11.2s)
```

```text
> npm test
 Test Files  17 passed (17)
      Tests  500 passed (500)
```

```text
> npm run build
✓ 1640 modules transformed.
✓ built in 2.90s
```

## Residual Risks

- Playwright verification runs in Chromium against mocked Tauri IPC (`e2e/mocks/tauri-core.ts`), not inside the packaged Windows Tauri WebView2 installer with a live `%LOCALAPPDATA%\PrivateTalk\session.dpapi` file.
- Release CI (`.github/workflows/release.yml`) still does not run `e2e/tests/auth.spec.ts` or `eslint-plugin-react-hooks`, so future conditional-hook regressions in `src/App.tsx` would not be caught by CI automatically.

## Recommendation

Close the bug — verified via Playwright auth/startup-restore reproduction, Vitest suite, and TypeScript/Vite build; proceed with cutting patch release `v0.7.2` for GitHub Release users.
