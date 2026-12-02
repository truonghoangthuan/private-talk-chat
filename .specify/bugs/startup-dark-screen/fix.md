# Bug Fix: Blank Dark Screen on Startup (Hooks Violation in `App`)

- **Slug**: startup-dark-screen
- **Fixed**: 2026-12-02T09:36:34+07:00
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Moved `activeConversation`, the `galleryItems` `useMemo` hook, and the two lightbox `useEffect` hooks above all early `return` statements in `src/App.tsx` so React calls the exact same hooks on every render transition (`booting -> unlocked`, `locked -> unlocked`, and `unauthenticated -> signed in`). Also added null/`catch` guards around `authRestoreSession()` and updated the E2E mock and auth suite with an unlocked-restore startup regression test.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src/App.tsx` | modified | Moved `activeConversation`, `galleryItems` `useMemo`, and two lightbox `useEffect` hooks above `if (booting)`; added `if (!restored) return;` and `.catch(() => {})` on `authRestoreSession()` |
| `e2e/mocks/tauri-core.ts` | modified | Changed `auth_restore_session` mock from `null` to `{ status: "unauthenticated", profile: null }` (and `{ status: "unlocked", profile: ALICE }` when `sessionStorage.getItem("e2e:restore_unlocked") === "1"`) |
| `e2e/tests/auth.spec.ts` | modified | Added startup unlocked-restore regression test asserting main chat UI renders with zero `pageerror` events |

## Diff Highlights (optional)

```tsx
  const activeConversation =
    conversations.find((c) => c.id === selectedConversationId) || null;

  const galleryItems = useMemo(
    () =>
      activeConversation
        ? buildConversationMediaGallery(messages, hydratedSharedMedia, activeConversation.id)
        : [],
    [activeConversation, messages, hydratedSharedMedia]
  );

  useEffect(() => {
    setLightboxMessageId(null);
    setHydratedSharedMedia([]);
    lastLightboxIndexRef.current = 0;
  }, [selectedConversationId]);

  useEffect(() => {
    if (!lightboxMessageId) return;
    const idx = galleryItems.findIndex((item) => item.messageId === lightboxMessageId);
    if (idx >= 0) {
      lastLightboxIndexRef.current = idx;
      return;
    }
    setLightboxMessageId((prev) =>
      reconcileLightboxAfterRemoval(galleryItems, prev, lastLightboxIndexRef.current)
    );
  }, [galleryItems, lightboxMessageId]);

  if (booting) {
```

## Tests Added or Updated

- `e2e/tests/auth.spec.ts::restoring an unlocked session on startup renders the main chat UI without page errors` — verifies `auth_restore_session` resolving directly to `"unlocked"` renders the authenticated workspace with zero `pageerror` events.

## Local Verification

- Commands run: `npm run build` → exited 0 (`tsc && vite build`, 1640 modules transformed).
- Commands run: `npm test` → exited 0 (17 test files, 500 tests passed).
- Commands run: `npx playwright test e2e/tests/auth.spec.ts` → exited 0 (6/6 passed).
- Commands run: `npm run test:e2e` → 29/39 passed, 10 failed in pre-existing unrelated suites (`messaging.spec.ts:133`, `quick-switcher.spec.ts`, `sidebar-actions.spec.ts`, `sidebar-contacts.spec.ts`).
- Manual checks: None.

## Deviations from Assessment

None.

## Follow-ups

- Cut patch release (`v0.7.2`) so GitHub Release users receive the fixed Windows installer.
- Optional: consider adding `eslint-plugin-react-hooks` or running `e2e/tests/auth.spec.ts` in `.github/workflows/release.yml` to block future Rules-of-Hooks regressions before release.
