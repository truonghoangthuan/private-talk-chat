# Bug Fix: Poll Rendering Blank, Reaction Button No-Op, Emoji Picker Scrollbars & Global Scrollbar Styling

- **Slug**: poll-react-emoji-scrollbars
- **Fixed**: 2026-12-02
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

Fixed all four issues identified in the assessment: hydrated polls on single-message decryption and updated poll creation to immediately upsert the created `MessageDto`, portaled the message reaction picker to `document.body` with viewport clamping and hover/focus containment overrides, wrapped emoji picker category tabs with a `w-full grid-cols-8` grid inside an `overflow-x-hidden` container, and added theme-aware `color-scheme` and `::-webkit-scrollbar` styling in `src/styles/globals.css`.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `src-tauri/src/commands/messages/mod.rs` | modified | Hydrate group polls and fail closed on DM polls in `decrypt_message_row_with_context`; add poll fallback in `resolve_reply_preview` |
| `src-tauri/src/commands/messages/polls.rs` | modified | Record `row.id` in `state.recent_sent_ids` in `poll_create_core` |
| `src/App.tsx` | modified | Capture `pollCreate` result, upsert via `upsertMessageWithReplySync`, and call `handleMessageCommitted` |
| `src/components/chat/MessageBubble.tsx` | modified | Portal reaction picker to `document.body` with viewport clamping, scroll/resize dismiss, and `reactionTriggerRef` outside-click exclusion |
| `src/components/common/EmojiPickerPopover.tsx` | modified | Wrap category tabs (`flex-wrap`), use `w-full grid-cols-8` grids, and set `overflow-x-hidden pr-1` on the scroll container |
| `src/styles/globals.css` | modified | Set `color-scheme` (`light`/`dark`), add `--scrollbar-thumb*` tokens, `::-webkit-scrollbar*` rules, `@supports not selector(::-webkit-scrollbar)` fallback, and `.timeline-message-row:hover/.timeline-message-row:focus-within` `content-visibility: visible` |
| `src-tauri/tests/daily_chat_essentials_security.rs` | modified | Assert `fetch_and_decrypt_single_message` hydrates group polls and fails closed on DM polls |
| `src/components/chat/MessageTimeline.test.tsx` | modified | Assert `EmojiPickerPopover` uses `flex-wrap`, `overflow-x-hidden`, `grid-cols-8`, and no `w-max` / `overflow-x-auto` |
| `src/components/chat/MessageComposer.test.tsx` | modified | Update outdated `w-max grid grid-cols-[repeat(8,2rem)]` assertion to match `w-full grid grid-cols-8` and `overflow-x-hidden` |

## Tests Added or Updated

- `src-tauri/tests/daily_chat_essentials_security.rs::us10_e2ee_group_quick_polls_and_fail_closed_invariants` — verifies `fetch_and_decrypt_single_message` returns `Verified` with hydrated poll on group polls and `VerificationFailed` with `poll: None` on DM polls.
- `src/components/chat/MessageTimeline.test.tsx` — verifies `EmojiPickerPopover` renders wrapped categories and `overflow-x-hidden` `grid-cols-8` without `w-max` or `overflow-x-auto`.
- `src/components/chat/MessageComposer.test.tsx` — updated open emoji picker assertion to `w-full grid grid-cols-8` and `overflow-x-hidden`.

## Local Verification

- Commands run:
  - `npm run build` (`tsc && vite build`) → passed (1640 modules, built `dist/`).
  - `npm test` (`vitest run`) → passed (17 test files, 501 tests passed).
  - `cargo test --manifest-path src-tauri/Cargo.toml --test daily_chat_essentials_security us10_e2ee_group_quick_polls_and_fail_closed_invariants` → passed (1 passed, 0 failed, 9 filtered out).

## Deviations from Assessment

- Updated `src/components/chat/MessageComposer.test.tsx` because its existing test asserted the old `w-max grid grid-cols-[repeat(8,2rem)]` classes that caused the horizontal scrollbar bug.
- Did not add a `MessageBubble` interactive click test in `vitest` because `vitest` runs in a Node SSR environment (`renderToStaticMarkup`) without `jsdom` or `@testing-library/react`.

## Follow-ups

- Run `/speckit-bug-test slug=poll-react-emoji-scrollbars` to verify all fixes end-to-end in the desktop app.
