# Bug Assessment: Duplicate Message Timelines and Stacked Scrollbars on Chat Switch

- **Slug**: chat-switch-split-scrollbars
- **Created**: 2026-11-28
- **Source**: pasted text (+ 1 user screenshot)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

> I switched between chat and the UI of the chat is broken like this attached image.
> It show multiple scrollbars? The screen is splitted?
> Fix this bug for me.

Screenshot provided:
- The chat stage is split horizontally into 5 equal-height (~148 px) stacked panels, each with its own right-edge vertical scrollbar and frozen message content from different conversations/states (`Nov 25 / Nov 26 Test`, `Nov 23 Cubu69`, `Test 5 Yesterday`, `Today meeting-backgound (10).jpg`, `Today Test 6`).

## Symptom

Switching between conversations splits the chat area vertically into stacked, equal-height scrollable bands—adding one extra frozen `MessageTimeline` pane and scrollbar per switch—instead of unmounting the previous conversation's timeline and rendering a single active timeline.

## Reproduction

1. Sign in with at least two conversations available in the sidebar.
2. Open Conversation A, then click Conversation B in the sidebar.
3. Switch back and forth between conversations multiple times.
4. Observe that previous `MessageTimeline` DOM subtrees remain mounted inside `<main>`, splitting the stage into multiple equal-height `flex-1` panes with stacked vertical scrollbars.

## Suspected Code Paths

- `src/App.tsx:1221-1259` — Renders `<MessageTimeline key={activeConversation.id} ... />`, `<TypingIndicator ... />`, and `<MessageComposer key={activeConversation.id} ... />` as direct siblings inside the same fragment with the exact same React `key`.
- `src/components/chat/MessageTimeline.tsx:216-227` — Root container uses `relative flex-1 min-h-0` wrapping an `h-full overflow-y-auto` scroll region (`role="region" aria-label="Message history"`), so each orphaned DOM node claims an equal `flex-1` vertical slice with its own scrollbar inside `<main className="flex-1 min-w-0 flex flex-col">`.

## Root Cause Hypothesis

In `src/App.tsx:1221-1259`, `<MessageTimeline>` (line 1223) and `<MessageComposer>` (line 1248) are direct siblings in the same React fragment and both use `key={activeConversation.id}`. When `activeConversation.id` changes, React's child reconciler (`reconcileChildrenArray` → `mapRemainingChildren`) builds a `Map` of existing sibling fibers keyed by `fiber.key`. Because `<MessageComposer>` appears after `<MessageTimeline>` with the identical key, its entry overwrites `<MessageTimeline>` in the map. React subsequently unmounts only the overwritten entry (`MessageComposer`) and never calls `deleteChild` on the previous `MessageTimeline` fiber, leaving its DOM subtree permanently orphaned in `<main>` on every conversation switch. Confidence: **high**.

## Proposed Remediation

**Preferred**: Give `<MessageTimeline>` and `<MessageComposer>` distinct sibling keys in `src/App.tsx` (`key={`timeline-${activeConversation.id}`}` and `key={`composer-${activeConversation.id}`}`). This preserves per-conversation state reset and composer draft flush-on-unmount for both components while ensuring unique sibling keys so React cleanly unmounts the old `MessageTimeline` on every switch.

**Alternatives**:
- Wrap the block in `<Fragment key={activeConversation.id}>` and remove the child keys. Slightly alters behavior by also remounting `<TypingIndicator>` on switch and requires importing `Fragment`.

**Files likely to change**:
- `src/App.tsx`
- `e2e/tests/drafts.spec.ts`

**Tests to add or update**:
- Add a Playwright regression test in `e2e/tests/drafts.spec.ts` that switches between conversations repeatedly and asserts `page.getByRole("region", { name: "Message history" })` has count `1` after each switch (and no orphaned message text from the prior chat remains in the DOM).

## Risks & Considerations

- Low risk: key names remain deterministic per `activeConversation.id`, so `<MessageTimeline>` and `<MessageComposer>` still reset local state and flush drafts on conversation switch identically to intended behavior.
- Security/privacy improvement: prevents previous conversations' decrypted message DOM nodes from lingering invisibly or visibly in the DOM after switching chats.

## Open Questions

- None.
