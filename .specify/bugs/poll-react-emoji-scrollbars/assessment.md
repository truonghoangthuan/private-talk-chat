# Bug Assessment: Poll Rendering Blank, Reaction Button No-Op, Emoji Picker Scrollbars & Global Scrollbar Styling

- **Slug**: poll-react-emoji-scrollbars
- **Created**: 2026-12-02
- **Source**: pasted text (+ 5 user screenshots)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

> - I created a poll and it does not show anything
> - I clicked on the react button and nothing happen
> - The emoji menu has a lot of scrollbar?
> - The scrollbar of the application is not beautiful, enhance it also.

Screenshots provided:
1. **Blank polls**: Two outgoing blue message bubbles (`11:32 AM ✓ Sent`, `11:36 AM ✓ Sent`) rendered as empty rounded pills with no poll question, options, or metadata inside.
2. **Reaction button**: Hover action bar visible on outgoing `"test"` message with the `SmilePlus` ("React") button highlighted/clicked and no reaction popover visible.
3. **Emoji menu scrollbars**: Composer `EmojiPickerPopover` showing three simultaneous bright-white native scrollbars: a horizontal scrollbar under the category tabs, a vertical scrollbar on the right of the emoji grid, and a horizontal scrollbar along the bottom of the emoji grid (with the 8th column clipped behind the vertical scrollbar).
4. **Chat timeline scrollbar**: Message history pane displaying a bright-white native Windows scrollbar with grey thumb and stepper arrows against the dark `#090D14` canvas.
5. **Settings/modal scrollbar**: Profile/settings drawer displaying the same bright-white native Windows scrollbar against dark surfaces.

## Symptom

1. **Blank polls**: Creating a group poll inserts an empty blue bubble with timestamp and `Sent` status instead of rendering the poll card; live incoming polls and pinned polls also lose their poll payload on single-message decryption.
2. **Reaction button no-op**: Clicking the React (`SmilePlus`) button on any message bubble displays nothing instead of opening the quick-reaction bar (and expanded emoji picker).
3. **Excess emoji picker scrollbars**: Opening the emoji picker renders three simultaneous scrollbars (category-tab horizontal, grid vertical, and grid horizontal) and clips the rightmost column of emojis.
4. **Unstyled scrollbars**: Scrollable regions across the app render bright-white native Windows scrollbars with arrow buttons instead of sleek, theme-aware scrollbars matching dark and light modes.

## Reproduction

1. **Blank poll**:
   1. Open a group conversation and click the poll button in the composer.
   2. Enter a question and at least two options, then click **Create poll**.
   3. Observe that the new message appears in the timeline as an empty blue pill bubble with timestamp and `✓ Sent` (no question or options).
2. **React button**:
   1. Hover any verified message in a conversation and click the React (`SmilePlus`) button.
   2. Observe that no quick-reaction picker appears above the message.
3. **Emoji picker scrollbars**:
   1. Click the smiley button in the message composer to open the emoji picker.
   2. Observe a horizontal scrollbar under the category tabs, a vertical scrollbar on the right of the emoji grid, and a horizontal scrollbar along the bottom of the grid with the 8th emoji column partially hidden.
4. **Application scrollbars**:
   1. Switch to dark mode and scroll the message timeline or open Profile Settings.
   2. Observe default light-mode native Windows scrollbars with white tracks and up/down arrow buttons.

## Suspected Code Paths

### 1. Blank poll on creation / realtime delivery / pin
- `src-tauri/src/commands/messages/mod.rs:285-308` (`decrypt_message_row`) & `src-tauri/src/commands/messages/mod.rs:310-462` (`decrypt_message_row_with_context`, line `457`) — Hardcodes `poll: None`, discarding `envelope.poll` completely, never calls poll hydration (unlike `hydrate_messages_batched` at lines `809-851, 1008`), and omits the fail-closed non-group poll check (`!conv_is_group && envelope.poll.is_some()` at line `954`).
- `src-tauri/src/commands/realtime.rs:355, 570` & `src-tauri/src/commands/messages/pins.rs:87, 282` — All single-message decryption paths (`postgres_changes` on `messages` and `pinned_messages`, plus `message_pin`) go through `fetch_and_decrypt_single_message` → `decrypt_message_row`, emitting/returning verified `MessageDto` objects with `text: None, attachment: None, poll: None`.
- `src/App.tsx:1730-1743` — `PollCreatorModal`'s `onCreate` calls `await tauriClient.pollCreate(...)` and discards the returned `MessageDto` instead of upserting it into `messages` state and calling `handleMessageCommitted`.
- `src-tauri/src/commands/messages/polls.rs:317-429` (`poll_create_core`) — Does not record `msg_id` in `state.recent_sent_ids` (unlike `message_send_with_preview_core` at `mod.rs:1561`), so Supabase Realtime echoes the creator's own `INSERT` back through `realtime.rs:355` → `decrypt_message_row` (`poll: None`).
- `src-tauri/src/commands/messages/mod.rs:244` (`resolve_reply_preview`) — Secondary mismatch: omits the `.or_else(|| env.poll.as_ref().map(|p| format!("Poll: {}", p.question)))` fallback present in `build_reply_preview_from_parent` (`mod.rs:647-650`).

### 2. React button does nothing
- `src/styles/globals.css:142-145` (`.timeline-message-row`) & `src/components/chat/MessageBubble.tsx:413` — `.timeline-message-row` sets `content-visibility: auto; contain-intrinsic-size: auto 72px;`. Per CSS Containment Level 2, `content-visibility: auto` enforces `contain: layout style paint` even while visible, clipping all overflow outside the row's border box.
- `src/components/chat/MessageBubble.tsx:1022-1065` — The reaction picker popover is rendered inside `.timeline-message-row` with `absolute bottom-full mb-1.5 z-30` (100% above the row's top edge), so paint containment clips it completely to zero visible pixels. The reaction hover tooltip at `MessageBubble.tsx:1094` (`absolute bottom-full mb-1.5`) is subject to the same paint-containment clipping.
- `src/components/chat/MessageBubble.tsx:111-120` & `479-484, 964-969` — Secondary toggle bug: the outside-click `mousedown` listener only checks `!reactionPickerRef.current.contains(e.target as Node)` and does not exclude the react trigger button; once the picker is visible, clicking the trigger button fires `mousedown` (closes) followed immediately by `click` (reopens).

### 3. Emoji menu has multiple scrollbars
- `src/components/common/EmojiPickerPopover.tsx:53, 80` — Category bar uses `flex items-center gap-1 overflow-x-auto pb-0.5` for 9 text chips inside a `w-72` (288px) popover, forcing a horizontal scrollbar directly above the grid.
- `src/components/common/EmojiPickerPopover.tsx:129, 135` (and `113`) — Scroll container `max-h-48 overflow-y-auto` wraps a rigid `w-max grid grid-cols-[repeat(8,2rem)] gap-0.5` grid. Container inner width is `288px - 16px (p-2) - 2px (border) = 270px`, and the grid width is `8 * 32px + 7 * 2px = 270px`. When the vertical scrollbar appears, available width drops below `270px`; because the child is `w-max`, CSS computes `overflow-x` to `auto`, creating a second horizontal scrollbar along the bottom and clipping the 8th emoji column.

### 4. Unstyled application scrollbars
- `src/styles/globals.css:1-46` — No scrollbar styling exists anywhere in the stylesheet, and neither `:root` nor `.dark` sets `color-scheme`, so Windows WebView2 renders default light-mode native scrollbars (white track, grey thumb, stepper arrows) across all scrollable panes (`MessageTimeline`, `ProfileModal`, `Sidebar`, `VaultInspector`, `EmojiPickerPopover`, `GroupManageDrawer`, `QuickSwitcherModal`, etc.).

## Root Cause Hypothesis

All four issues have direct, high-confidence root causes in the inspected code:
1. **Polls**: `decrypt_message_row_with_context` hardcodes `poll: None` and `decrypt_message_row` never hydrates polls, while `App.tsx` drops the `pollCreate` return value and relies on the Realtime `INSERT` echo (which runs `fetch_and_decrypt_single_message` → `decrypt_message_row`), overwriting/inserting the poll message with `poll: null` so `MessageBubble` renders an empty bubble.
2. **React button**: `.timeline-message-row` uses `content-visibility: auto`, whose mandatory `contain: paint` clips the `absolute bottom-full` reaction picker completely out of view (and the outside-click listener also conflicts with re-clicking the trigger button).
3. **Emoji picker scrollbars**: The category row uses `overflow-x-auto` without wrapping or hiding scrollbars, and the emoji grid uses fixed `w-max` (270px) inside a 270px-inner-width `overflow-y-auto` box, forcing horizontal overflow as soon as the vertical scrollbar takes width.
4. **App scrollbars**: `src/styles/globals.css` defines neither `color-scheme` nor custom `::-webkit-scrollbar` styles for Windows WebView2.

Confidence: **high**.

## Proposed Remediation

**Preferred** (smallest complete fix across all four issues):

1. **Polls (`src-tauri/src/commands/messages/mod.rs`, `polls.rs`, `src/App.tsx`)**:
   - Update `decrypt_message_row` / `decrypt_message_row_with_context` so that when `envelope.poll` is `Some(poll_def)`, it checks group membership/type (failing closed to `DecryptionStatus::VerificationFailed` if `!conv.is_group`, matching `hydrate_messages_batched:954`) and hydrates the poll via `hydrate_polls_for_messages` without re-fetching/re-decrypting the message row. Also align `resolve_reply_preview` (`mod.rs:244`) with `build_reply_preview_from_parent` for poll reply previews.
   - In `poll_create_core` (`polls.rs`), record `row.id` in `state.recent_sent_ids` (matching `message_send_with_preview_core:1561`).
   - In `src/App.tsx:1732-1740`, capture `const created = await tauriClient.pollCreate(...)`, upsert `created` into `messages` via `upsertMessageWithReplySync` when still on that conversation, and call `handleMessageCommitted(created)`.

2. **React button (`src/components/chat/MessageBubble.tsx`, `src/styles/globals.css`)**:
   - Render the reaction picker (`Quick reactions` bar + expanded `EmojiPickerPopover`) through `createPortal(..., document.body)` positioned and viewport-clamped from the trigger button's `getBoundingClientRect()` (following the existing `ContextMenu.tsx` pattern, flipping below if near the top edge and closing on scroll/resize). This avoids clipping from both `.timeline-message-row` and the `MessageTimeline` scroll container (especially on top-most messages or when expanding **More**).
   - Store a ref on the react trigger button (`reactionTriggerRef`) and exclude it in the `mousedown` outside-click check so clicking the button cleanly toggles closed.
   - Override `content-visibility: visible` on `.timeline-message-row:hover, .timeline-message-row:focus-within` in `src/styles/globals.css` so reaction hover tooltips (`MessageBubble.tsx:1094`) are never clipped by paint containment either.

3. **Emoji picker scrollbars (`src/components/common/EmojiPickerPopover.tsx`)**:
   - Change the category tab bar (`line 80`) from `overflow-x-auto pb-0.5` to `flex-wrap` so all 9 category chips sit in 2 compact rows with zero horizontal scrollbar and immediate click access.
   - Change the emoji grid container (`line 129`) to `max-h-48 overflow-y-auto overflow-x-hidden pr-1` and replace rigid `w-max grid-cols-[repeat(8,2rem)]` (`lines 113, 135`) with `w-full grid grid-cols-8 gap-0.5` (with `w-full h-8` buttons) so all 8 columns fit inside the available width beside the vertical scrollbar with zero horizontal overflow or clipping.

4. **Application scrollbars (`src/styles/globals.css`)**:
   - Set `color-scheme: light;` on `:root` and `color-scheme: dark;` on `.dark`, and define subtle theme tokens (`--scrollbar-thumb`, `--scrollbar-thumb-hover`, `--scrollbar-thumb-active`) for both themes.
   - Add global `::-webkit-scrollbar`, `::-webkit-scrollbar-track`, `::-webkit-scrollbar-thumb`, `::-webkit-scrollbar-thumb:hover`, `::-webkit-scrollbar-corner`, and `::-webkit-scrollbar-button { display: none; }` rules for sleek, thin (6–8px), transparent-track, rounded pill scrollbars across the entire app.
   - **WebView2 caveat**: Do **not** set `scrollbar-width` / `scrollbar-color` unconditionally alongside `::-webkit-scrollbar`, because Chromium 121+ (Windows WebView2) disables `::-webkit-scrollbar` pseudo-elements when standard scrollbar properties are present; if desired for non-Chromium fallback, guard them inside `@supports not selector(::-webkit-scrollbar)`.

**Alternatives**:
- *React picker without portal*: Removing `content-visibility: auto` from `.timeline-message-row` alone would reveal the quick-reaction bar on mid-list messages, but expanding **More** (`EmojiPickerPopover`) or reacting to the top-most visible message would still clip against `MessageTimeline`'s `overflow-y-auto` container. Portal + clamping handles all positions.
- *Emoji category tabs without wrap*: Hiding the horizontal scrollbar (`scrollbar-width: none` / `::-webkit-scrollbar { display: none }`) keeps 1 row, but hides categories like `Work & Tech`, `Objects`, `Nature`, and `Food & Travel` behind horizontal scrolling that is awkward with a standard mouse wheel.

**Files likely to change**:
- `src-tauri/src/commands/messages/mod.rs`
- `src-tauri/src/commands/messages/polls.rs`
- `src/App.tsx`
- `src/components/chat/MessageBubble.tsx`
- `src/components/common/EmojiPickerPopover.tsx`
- `src/styles/globals.css`
- `src-tauri/tests/daily_chat_essentials_security.rs`
- `src/components/chat/MessageTimeline.test.tsx` (or a new component test for `EmojiPickerPopover` / `MessageBubble`)

**Tests to add or update**:
- **Rust (`src-tauri/tests/daily_chat_essentials_security.rs`)**:
  - Verify `fetch_and_decrypt_single_message` (and `message_pin_core`) on a group poll returns `status == Verified` with `poll.is_some()` and hydrated question/options/votes.
  - Negative/adversarial security test (Constitution Principle V): verify `fetch_and_decrypt_single_message` fails closed (`DecryptionStatus::VerificationFailed`, `poll: None`) if a poll envelope is injected into a non-group (DM) conversation.
- **Frontend (`vitest`)**:
  - Assert `EmojiPickerPopover` does not use `w-max` on the emoji grid or `overflow-x-auto` on the category bar, and enforces `overflow-x-hidden` on the scroll container.
  - Assert `MessageBubble` opens the reaction picker when clicking `aria-label="Add reaction"` and closes it cleanly on a second click or outside click.

## Risks & Considerations

- **Security invariant (fail-closed polls)**: `decrypt_message_row` must enforce the same `!conv.is_group && envelope.poll.is_some()` → `DecryptionStatus::VerificationFailed` check as `hydrate_messages_batched:954` so a malicious sender cannot smuggle a poll into a DM via Realtime single-message decryption.
- **Realtime echo & multi-device sync**: Adding `row.id` to `recent_sent_ids` only suppresses the sending device's own `INSERT` echo for 15 seconds; other group members (and other devices of the same user) still receive the Realtime `INSERT` and will now decrypt and hydrate the full poll via `decrypt_message_row`.
- **Chromium 121+ / WebView2 scrollbar precedence**: Mixing unguarded `scrollbar-width`/`scrollbar-color` with `::-webkit-scrollbar` silently reverts Chromium/WebView2 to the less-styled standard scrollbar. Keep `::-webkit-scrollbar` primary and guard standard properties behind `@supports not selector(::-webkit-scrollbar)`.
- **Scroll/resize positioning of portaled reaction picker**: Close the portaled reaction picker on scroll of the timeline (or window resize) so it never floats detached from its message bubble when scrolling.

## Open Questions

- None.
