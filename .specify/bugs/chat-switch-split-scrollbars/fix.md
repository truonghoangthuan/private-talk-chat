# Bug Fix: Duplicate Message Timelines and Stacked Scrollbars on Chat Switch

- **Slug**: chat-switch-split-scrollbars
- **Fixed**: 2026-11-28
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Assigned distinct sibling React keys (`timeline-${activeConversation.id}` and `composer-${activeConversation.id}`) to `<MessageTimeline>` and `<MessageComposer>` in `src/App.tsx` so switching conversations unmounts the previous timeline cleanly instead of colliding in React's child reconciliation map and leaving orphaned scrollable panes stacked inside `<main>`.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src/App.tsx` | modified | Prefixed sibling keys on `<MessageTimeline>` (`timeline-${activeConversation.id}`) and `<MessageComposer>` (`composer-${activeConversation.id}`). |
| `e2e/tests/drafts.spec.ts` | added test | Added regression test verifying exactly one `Message history` timeline region remains mounted across repeated conversation switches. |
| `e2e/mocks/tauri-core.ts` | modified | Added missing `is_forwarded: false` and `reactions: []` fields to mock `MessageDto` fixture so Playwright chat tests run against the current `MessageBubble` contract. |

## Diff Highlights

- `src/App.tsx:1223,1248`: changed duplicate `key={activeConversation.id}` on sibling `<MessageTimeline>` and `<MessageComposer>` elements to `key={`timeline-${activeConversation.id}`}` and `key={`composer-${activeConversation.id}`}`.
- `e2e/tests/drafts.spec.ts:40-58`: added `switching conversations keeps a single message timeline mounted` asserting `page.getByRole("region", { name: "Message history" })` has count `1` after 4 switches.

## Tests Added or Updated

- `e2e/tests/drafts.spec.ts::switching conversations keeps a single message timeline mounted` — pins down that switching back and forth between conversations never leaks extra `MessageTimeline` regions into the DOM.

## Local Verification

- Commands run:
  - `npm run build` (`tsc && vite build`) → passed (1636 modules transformed).
  - `npm test` (`vitest run`) → passed (16 test files, 459 tests passed).
  - `npx playwright test e2e/tests/drafts.spec.ts --workers=1` → passed (3 passed in Chromium).
- Manual checks: none (desktop Tauri WebView2 verification deferred to `/speckit-bug-test`).

## Deviations from Assessment

- Scope expanded to `e2e/mocks/tauri-core.ts` (4 lines added) because the existing mock `makeMessage()` fixture omitted `reactions: []` and `is_forwarded: false`, causing `MessageBubble` to throw when opening any conversation under `E2E_MOCK=1`.

## Follow-ups

- Run `/speckit-bug-test slug=chat-switch-split-scrollbars` to verify in the desktop build if desired.
