# Bug Assessment: Blank Dark Screen on Startup (Hooks Violation in `App`)

- **Slug**: startup-dark-screen
- **Created**: 2026-12-02
- **Source**: pasted text + user-uploaded screenshot
- **Verdict**: valid
- **Severity**: critical

## Report (verbatim or summarized)

> I have downloaded the latest version of this app from the Github Release page.
> I installed successfully, but when opening the app, it only shows the dark screen.

Attached screenshot shows a frameless rounded dark window filled uniformly with `#090D14` (`--bg-canvas` in `.dark` mode), with no custom titlebar, no controls, and no UI content.

## Symptom

When opening the latest GitHub Release (`v0.7.1`, regression introduced in `v0.7.0` via commit `6643141`), the app renders an empty `#090D14` dark window with no titlebar or UI instead of the workspace (or crashes into the same blank dark screen immediately after sign-in/registration/unlock). Users with an existing unlocked Windows DPAPI session hit this immediately on app launch.

## Reproduction

1. Install and launch Bloop `v0.7.1` (or `v0.7.0`) on Windows with an existing unlocked DPAPI session in `%LOCALAPPDATA%\PrivateTalk\session.dpapi` (for example, after upgrading from `<= v0.6.2`).
2. Observe the window open and immediately collapse to an empty frameless dark `#090D14` screen with no titlebar or text.
3. Alternatively, on a clean profile (or via `npx playwright test e2e/tests/auth.spec.ts`): open the app, sign in or register an account, and observe React throw `Error: Rendered more hooks than during the previous render.` and unmount the entire `<App />` tree.

Reproduction verified locally with `npx playwright test e2e/tests/auth.spec.ts` (2/5 tests fail — login and register — with trace `pageError`: `Error: Rendered more hooks than during the previous render. at updateWorkInProgressHook -> updateMemo`).

[NEEDS CLARIFICATION: Confirm whether the reporter upgraded over a prior installation with a saved DPAPI session, or encountered the dark screen on a completely fresh install before seeing the login screen.]

## Suspected Code Paths

- `src/App.tsx:1079-1209` — Three early `return` branches (`if (booting)`, `if (!user && lockedSession)`, `if (!user)`) execute before all hooks in `App` are called.
- `src/App.tsx:1214-1238` — `useMemo` (`galleryItems`) and two `useEffect` hooks (lightbox reset/reconcile) were placed *after* the early returns in commit `6643141` (`013-daily-chat-essentials`, shipped in `v0.7.0` and `v0.7.1`). Any render transition into the authenticated workspace (`booting -> unlocked`, `unauthenticated -> signed in`, or `locked -> unlocked`) invokes 3 additional hooks, violating React's Rules of Hooks and throwing React error `#310`.
- `src/main.tsx:13-17` — `<App />` is mounted without a React `ErrorBoundary`, so an uncaught render error unmounts the entire tree including `<Titlebar />`, leaving an empty `#root` styled with `--bg-canvas` (`#090D14`) inside a `"decorations": false` window (`src-tauri/tauri.conf.json:21`, `src/styles/globals.css:20-46`).
- `.github/workflows/release.yml:86-91` — Release CI runs `npm run build` and `cargo test`, which do not execute React runtime/E2E tests (`npm run test:e2e`) or `eslint-plugin-react-hooks`, allowing the crash to ship in `v0.7.0` and `v0.7.1`.

## Root Cause Hypothesis

Commit `6643141` added `galleryItems = useMemo(...)` and two lightbox `useEffect` hooks at `src/App.tsx:1214-1238`, after the `if (booting)`, `if (!user && lockedSession)`, and `if (!user)` early returns. On launch, `<App />` first renders with `booting = true` and returns early at line 1079. When `authRestoreSession()` resolves with an unlocked DPAPI session (or when a user logs in / registers / unlocks), the next render bypasses all three early returns and calls three extra hooks, causing React 19 to throw `Rendered more hooks than during the previous render.` and unmount the entire component tree. Because the window has `"decorations": false` and `<Titlebar />` lives inside `<App />`, the user is left with a completely blank dark `#090D14` window. An AST scan across all components and custom hooks in `src/` confirmed these three hooks in `src/App.tsx` are the only conditional hooks in the codebase. Confidence: **high**.

## Proposed Remediation

**Preferred**: Move `activeConversation` (`src/App.tsx:1211-1212`) and the three hooks (`galleryItems` `useMemo` at lines 1214-1220, and the two `useEffect` hooks at lines 1222-1238) above the first early `return` (`src/App.tsx:1079`) in `src/App.tsx`. No new wrappers, abstractions, or dependencies are needed; all three hooks already handle `activeConversation === null` and `lightboxMessageId === null` safely. Also add a `.catch(() => {})` and null guard on `authRestoreSession()` at `src/App.tsx:725-752` (and update `e2e/mocks/tauri-core.ts:209` to return an `unauthenticated` `SessionRestoreDto` instead of `null`) so E2E tests have zero spurious `pageError`s.

**Alternatives** (optional):
- Also wrap `<App />` in a minimal React `ErrorBoundary` in `src/main.tsx` (rendering a fallback with a `<Titlebar />` and reload action). Trade-off: adds ~25 lines of new component code and does not fix the root cause on its own, though it prevents any future render exception from producing an unclosable blank dark window.
- Add `npm run test:e2e` (or a Vitest `<App />` mount/restore test) to `.github/workflows/release.yml` so broken authenticated rendering cannot pass the release gate again. Trade-off: slight CI runtime increase (~30s for Playwright or ~3s for Vitest).

**Files likely to change**:
- `src/App.tsx`
- `e2e/mocks/tauri-core.ts` (mock `auth_restore_session` shape)
- `e2e/tests/auth.spec.ts` (or a new Vitest test for `App` session restore)

**Tests to add or update**:
- Verify existing `npx playwright test e2e/tests/auth.spec.ts` (and full `npm run test:e2e`) passes with zero `pageError` events.
- Add an E2E or Vitest regression test where `auth_restore_session` resolves directly to `{ status: "unlocked", profile: ... }` on startup, asserting the authenticated workspace renders with zero console/page errors.

## Risks & Considerations

- **Blast radius**: Critical — affects 100% of users on `v0.7.0` and `v0.7.1` who have a saved DPAPI session (crash on launch) or who attempt to sign in / register / unlock (crash on auth completion).
- **Security / Constitution compliance**: Moving `useMemo`/`useEffect` above early returns touches UI state only; no crypto, IPC, DPAPI, or focus-loss privacy shield invariants are altered. When `user` is `null` or `booting` is `true`, `conversations` and `messages` are empty, so `galleryItems` stays `[]` and the lightbox effects are no-ops.
- **Release**: A patch release (`v0.7.2`) is required after `/speckit-bug-fix` so GitHub Release users receive a working installer. Note that users already stuck on the blank dark screen on `v0.7.0`/`v0.7.1` cannot trigger the in-app updater UI and will need to download the fixed installer manually (unless an automatic background check prompts/applies).

## Open Questions

- [NEEDS CLARIFICATION: Did the reporter upgrade from an earlier Bloop version with an existing DPAPI session, or did the dark screen occur on a brand-new machine with no `%LOCALAPPDATA%\PrivateTalk\session.dpapi`? If the latter, a second WebView2/asset/launch issue would need local WebView2 DevTools inspection on that machine.]
