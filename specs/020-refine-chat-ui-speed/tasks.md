# Tasks: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Input**: Design documents from `/specs/020-refine-chat-ui-speed/`
**Prerequisites**: `plan.md` (required), `spec.md` (required), `research.md`, `data-model.md`, `contracts/ui-design-and-interaction-contract.md`, `quickstart.md`

**Tests**: Included per Constitution Principle V (`SC-001`..`SC-007` verification gates, session-lock prewarm/cache purge invariants, fail-closed bubble cluster breaks, and WCAG contrast verification).

**Organization**: Tasks are grouped by user story in priority order (`US1` P1 🎯 MVP → `US2` P1 → `US3` P1 → `US4` P2) so each story can be implemented, tested, and demonstrated independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks in the same wave)
- **[Story]**: Which user story this task belongs to (`[US1]`, `[US2]`, `[US3]`, `[US4]`) — omitted in Setup, Foundational, and Polish phases
- Exact repository-relative file paths and verbatim `data-model.md` constraints included in every task

---

## Phase 1: Setup (Baseline Verification)

**Purpose**: Confirm clean TypeScript build and test baseline before applying token and interaction refinements (`0` new npm packages, `0` new Rust crates, `0` SQL/IPC changes).

- [X] T001 Verify baseline frontend test suite and TypeScript production bundle compile cleanly via `npm test` and `npm run build` against `package.json` and `src/App.tsx`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared semantic visual tokens, CSS control primitives, and pure state/geometry helpers in `src/styles/` and `src/lib/` required across User Stories 1–4.

**⚠️ CRITICAL**: Complete this phase before starting User Story phases.

- [X] T002 Define the complete **Semantic Visual Token Set** in `src/styles/globals.css` for `:root` (Light `"Zahoo Daylight"`: `--bg-canvas: #F5F4F9`, `--bg-surface: #FFFFFF`, `--bg-surface-elevated: #FAF9FD`, `--bg-bubble: #6D28D9`, `--bg-bubble-peer: #EFEFF6`, `--bg-hover: rgba(17, 19, 34, 0.06)`, `--bg-hover-strong: rgba(17, 19, 34, 0.11)`, `--accent-primary: #6D28D9`, `--accent-primary-hover: #5B21B6`, `--accent-text: #5B21B6`, `--text-primary: #111322`, `--text-secondary: #333A52`, `--text-muted: #525B76`, `--status-online: #10B981`, `--status-online-text: #047857`, `--status-warning: #D97706`, `--status-warning-text: #B45309`, `--status-alert: #DC2626`, `--status-alert-text: #B91C1C`, `--border-subtle` / `--border-hairline: rgba(17, 19, 34, 0.08)`, `--border-default: rgba(17, 19, 34, 0.15)`, `--border-control: #8B93AC`, `--border-elevated: rgba(17, 19, 34, 0.14)`, `--shadow-elevated`, `--focus-ring: #7C3AED`) and `.dark` (Dark `"Zahoo Vault Night"`: `--bg-canvas: #0B0C14`, `--bg-surface: #121420`, `--bg-surface-elevated: #191C2C`, `--bg-bubble: #5B21B6`, `--bg-bubble-peer: #171A29`, `--bg-hover: rgba(244, 245, 250, 0.07)`, `--bg-hover-strong: rgba(244, 245, 250, 0.12)`, `--accent-primary: #7C3AED`, `--accent-primary-hover: #6D28D9`, `--accent-text: #C4B5FD`, `--text-primary: #F4F5FA`, `--text-secondary: #C5CAE0`, `--text-muted: #949BB8`, `--status-online: #10B981`, `--status-online-text: #34D399`, `--status-warning: #F59E0B`, `--status-warning-text: #FBBF24`, `--status-alert: #DC2626`, `--status-alert-text: #F87171`, `--border-subtle` / `--border-hairline: rgba(244, 245, 250, 0.08)`, `--border-default: rgba(244, 245, 250, 0.14)`, `--border-control: #5A6280`, `--border-elevated: rgba(244, 245, 250, 0.18)`, `--shadow-elevated`, `--focus-ring: #A78BFA`), plus reusable `.ui-focus-ring`, `.ui-input`, `.ui-btn-primary`, `.ui-btn-secondary`, `.ui-btn-ghost`, `.ui-btn-danger`, `.ui-icon-btn` (`>= 2rem` / `32px`), and `.ui-icon-btn-sm` (`>= 1.75rem x 1.75rem` / `28px x 28px`) classes with motion-safe `active:scale-[0.97]` press feedback
- [X] T003 [P] Add composer formatting toolbar preference helpers `loadComposerFormattingOpen(): boolean` (reading `"bloop:composer-formatting-open"` and defaulting to `false` when `"false"` or absent) and `saveComposerFormattingOpen(open: boolean): void` in `src/lib/preferences.ts`
- [X] T004 [P] Add `FailedSendRecoveryState` (`{ rejectedText: string; errorMessage: string }`), `resolveFailedSendRecovery(submittedText: string, currentDraftText: string, errorMessage: string)` (direct text restore when `currentDraftText.trim().length === 0`; non-destructive `FailedSendRecoveryState` when `currentDraftText.trim().length > 0`), and `shouldAutoFocusComposer` (true only when `selectedConversationId !== null`, `unlocked`, `!hasOpenModal`, `!searchOpen`, and active element is not a search/filter input or `[role="menuitem"]`) in `src/lib/composer.ts`
- [X] T005 [P] Update `canGroupMessages` and `buildTimelineItems` in `src/lib/timeline.ts` to break message grouping across `prev.epoch !== curr.epoch` and `curr.id === unreadDividerMessageId` (alongside `120_000 ms`, calendar day, `system_notice`, `is_removed`, and `status !== "verified"`), export `BubbleClusterPosition` (`"single" | "top" | "middle" | "bottom"`), `resolveBubbleClusterPosition`, `getBubbleRadiusClass(isOwn, isGroupedWithPrev, isGroupedWithNext)` (`rounded-2xl` outer corners with `rounded-md` / `6px` softened sender-side inner corners), and `shouldAutoLoadEarlierMessages` (`scrollTop <= 120` upward threshold crossing while `hasMoreHistory && !loadingEarlier`)

**Checkpoint**: Shared tokens, CSS primitives, and pure helpers are in place — User Story phases can begin.

---

## Phase 3: User Story 1 - Zero-Wait Rapid Messaging & Effortless Daily Chat Flow (Priority: P1) 🎯 MVP

**Goal**: Enable `< 30 ms` immediate composer clearing for rapid-fire messaging with safe failed-send recovery, automatic composer focus on chat switch, deterministic unread-divider vs. bottom scroll landing (even across equal-length 50-message chats), `0 px`-jump upward-scroll auto-pagination, `150 ms` sidebar dwell prewarming, layout-matched loading skeletons, and zero blank workspace Suspense flashes.

**Independent Test**: Open the app, hover an unvisited sidebar conversation for `200 ms` and click it (`< 50 ms` render, zero blank panel flashes, composer auto-focused), send 5 short messages within 2 seconds (instant composer clear on every `Enter`), switch between two 50-message read/unread conversations (accurate bottom or upper-third `"New messages"` landing), and scroll upward through a 100+ message chat (automatic history prepend with `0 px` reading-anchor jump).

### Implementation for User Story 1

- [X] T006 [P] [US1] Extend `useConversationMessages` in `src/hooks/useConversationMessages.ts` with single-flight `prewarmConversation(conversationId: string)` backed by `ConversationViewCache` (`MAX_CACHED_CONVERSATIONS = 15`, `MAX_CACHED_MESSAGES_PER_CONVERSATION = 50`) and monotonic `cacheEpochRef` (incremented on `clearConversationCache` / `resetOnLogout` so in-flight prewarms resolving after lock/sign-out are discarded), and snapshot `replyTarget` / `replyQuote` synchronously at the top of `handleSendMessage` so rapid consecutive sends remain independent
- [X] T007 [P] [US1] Refactor `submitMessage` in `src/components/chat/MessageComposer.tsx` to snapshot outbound payload synchronously and clear `text`, `stagedAttachments`, `linkPreview`, typing state, and draft immediately (`< 30 ms`) before `await onSend(...)` without locking keystrokes, surface non-destructive `FailedSendRecoveryState` (**Restore** / **Copy** / **Dismiss**) on non-network errors when newer text exists, and auto-focus `textareaRef` on `conversationId` change when `shouldAutoFocusComposer` passes (depends on T004)
- [X] T008 [P] [US1] Update `src/components/chat/MessageTimeline.tsx` to accept `conversationId`, run deterministic initial scroll positioning in `useLayoutEffect` on conversation readiness (positioning `#unread-${unreadDividerMessageId}` at `~28%` of `clientHeight` when unread messages exist on the loaded page, or anchoring `scrollTop = scrollHeight` when all messages are read—including equal-length `50 -> 50` switches), trigger single-flight `onLoadEarlier()` on upward scroll across `scrollTop <= 120` with pre-paint `useLayoutEffect` anchor restoration (`0 px` jump) while preserving the keyboard `"Load earlier messages"` button, render a motion-safe 5-bubble skeleton (`role="status"`, `aria-label="Loading messages"`) on cold loads, and replace per-row `selectedIds.includes(...)` with an `O(1)` memoized `Set<string>` (depends on T005)
- [X] T009 [P] [US1] Add `150 ms` intentional dwell/focus prewarming (`PREWARM_DWELL_MS = 150` armed on `onMouseEnter` / `onFocus`, cancelled immediately on `onMouseLeave` / `onBlur` / unmount so fast pointer sweeps fire `0` fetches) for unvisited rows via `onPrewarmConversation?: (conversationId: string) => void` in `src/components/layout/Sidebar.tsx`
- [X] T010 [US1] Convert primary chat panels (`ChatHeader`, `PinnedMessageBanner`, `MessageTimeline`, `TypingIndicator`, `MessageComposer`) from `React.lazy` to eager imports in `src/App.tsx` (removing blank `<Suspense fallback={null}>` stage flashes while keeping all 13 secondary modals, drawers, lightboxes, inspectors, search bars, and emoji pickers lazy), wire `prewarmConversation` when `Boolean(user) && isOnline`, and pass `conversationId` and auto-focus eligibility props into `MessageTimeline` and `MessageComposer` (depends on T006, T007, T008, T009)

### Tests for User Story 1

- [X] T011 [US1] Add Vitest unit and component tests covering `< 30 ms` immediate composer clear across rapid consecutive sends, non-destructive `FailedSendRecoveryState` draft protection, composer auto-focus boundaries, `150 ms` sidebar dwell prewarming + pointer-sweep cancellation + lock/logout `cacheEpochRef` invalidation, equal-length (`50 -> 50`) unread-divider vs. bottom scroll landing, and `0 px`-jump top-scroll auto-pagination in `src/hooks/useConversationMessages.test.ts`, `src/components/chat/MessageComposer.test.tsx`, `src/components/chat/MessageTimeline.test.tsx`, and `src/components/layout/Sidebar.test.tsx` (depends on T010)

**Checkpoint**: User Story 1 (MVP) is complete and independently verifiable.

---

## Phase 4: User Story 2 - Harmonized Color Palette, Multi-Tier Borders & Eye-Comfortable Contrast (Priority: P1)

**Goal**: Apply the Zahoo purple/violet palette, three-tier text & semantic status contrast (`>= 4.5:1` readable text), and three-tier border + elevation system (`--border-subtle`, `--border-default`, `--border-control` `>= 3.0:1`, `--border-elevated` + `--shadow-elevated`) consistently across every screen in light and dark modes.

**Independent Test**: Toggle Light and Dark modes across Auth, Lock, Sidebar (with `"Draft:"` previews and unread badges), active chat (outgoing/incoming bubbles, mentions, warnings, custom backgrounds), floating popovers, and modals; verify cohesive Zahoo purple accents, crisp input/popover borders, `0` undefined CSS variables, and `>= 4.5:1` contrast on all readable text.

### Implementation for User Story 2

- [X] T012 [P] [US2] Apply Zahoo purple accent tokens, accessible status text tokens (`--status-warning-text` replacing `#F59E0B` / `text-amber-500` on `"Draft:"` previews and disappearing-timer indicators; `--status-online-text` on `"typing..."`), Tier 1 `--border-subtle` layout dividers, Tier 2 `--border-control` inputs/selects, and Tier 3 `--border-elevated` + `--shadow-elevated` popovers in `src/components/layout/Titlebar.tsx`, `src/components/layout/AppShell.tsx`, `src/components/layout/Sidebar.tsx`, and `src/components/layout/UserStatusDock.tsx` (depends on T002)
- [X] T013 [P] [US2] Replace hardcoded raw status hexes (`#EF4444`, `#F59E0B`, `#10B981`, `text-amber-400`, `text-amber-500`) and single-tier borders with semantic tokens (`--text-secondary`, `--status-online-text`, `--status-warning-text`, `--status-alert`, `--status-alert-text`, Tier 2 `--border-default` / `--border-control`, Tier 3 `--border-elevated` + `--shadow-elevated`, and readable custom-background pills) in `src/components/chat/ChatHeader.tsx`, `src/components/chat/PinnedMessageBanner.tsx`, `src/components/chat/MessageSearchBar.tsx`, `src/components/chat/SearchFilterChips.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/VaultInspector.tsx`, `src/components/chat/PinnedMessagesView.tsx`, and `src/components/chat/MessageToastStack.tsx` (depends on T002)
- [X] T014 [P] [US2] Apply Tier 3 `--border-elevated` + `--shadow-elevated` dialog/menu surfaces, Tier 2 `--border-control` form inputs, Zahoo purple accents, and accessible `--status-alert` / `--status-alert-text` / `--status-warning-text` / `--status-online-text` tokens in `src/components/common/ContextMenu.tsx`, `src/components/common/UserProfileCard.tsx`, `src/components/common/EmojiPickerPopover.tsx`, `src/components/modals/AuthScreen.tsx`, `src/components/modals/LockScreen.tsx`, `src/components/modals/ProfileModal.tsx`, `src/components/modals/GroupManageDrawer.tsx`, `src/components/modals/PollCreatorModal.tsx`, `src/components/modals/ForwardMessageModal.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/modals/ContactNicknameModal.tsx`, and `src/components/modals/KeyboardShortcutsModal.tsx` (depends on T002)

### Tests for User Story 2

- [X] T015 [US2] Add automated WCAG relative-luminance contrast assertions (`>= 4.5:1` across all `:root` and `.dark` readable text/status pairs including light-mode `"Draft:"` `--status-warning-text` and white-on-`--bg-bubble`/`--accent-primary`/`--status-alert`; `>= 3.0:1` on `--border-control` and `--focus-ring`) and an undefined-`var(--*)` token scan across `src/` in `src/lib/ui-polish.test.ts` (depends on T012, T013, T014)

**Checkpoint**: User Story 2 is complete with mathematically verified light/dark contrast and multi-tier border clarity.

---

## Phase 5: User Story 3 - Refined Typography Scale, Inline-Edit Consistency & Stable Numerals (Priority: P1)

**Goal**: Establish a scalable `rem`-based typography scale (`13.5px` / `0.84375rem` semibold sidebar names above `12px` / `0.75rem` previews, `12px` / `0.75rem` readable metadata floor, `14px` / `0.875rem` `leading-[1.5]` message body and inline edit parity) and `tabular-nums` digit alignment across all live counters and timestamps from `80%` to `150%` app zoom.

**Independent Test**: Inspect sidebar rows, message bubbles, inline message editing, polls, link previews, attachment captions, status dock, and modals at `80%`, `100%`, and `150%` app zoom; confirm `0 px` font-size jump on inline edit, `>= 12px` readable metadata floor, clear sidebar title-vs-preview hierarchy, zero horizontal digit jitter on ticking numbers, and zero label clipping across zoom steps.

### Implementation for User Story 3

- [X] T016 [P] [US3] Apply scalable `rem` typography and `tabular-nums` in layout chrome: `text-[0.84375rem] leading-5 font-semibold` (`13.5px`) conversation and contact names paired with `text-xs` (`0.75rem` / `12px`) previews and `text-xs tabular-nums` timestamps/unread badges in `src/components/layout/Sidebar.tsx`, `text-xs` Search label (`text-[0.6875rem]` `<kbd>` keycap) in `src/components/layout/Titlebar.tsx`, and `text-xs` (`0.75rem`) minimum readable size across all status popover labels, selects, and buttons in `src/components/layout/UserStatusDock.tsx`
- [X] T017 [P] [US3] Upgrade inline message edit `<textarea>` and message bubble body to matching `text-sm leading-[1.5]` (`0.875rem` / `14px`, replacing hardcoded `text-[14px]` and `text-xs leading-[1.4]`), upgrade all sub-`12px` readable metadata (`"Forwarded"`, link preview site/description, poll choice/closed/voter labels, attachment sizes/warnings, staged attachment header/size/Spoiler pill, search filter chips) to `text-xs` (`0.75rem` / `12px`, keeping `0.625rem–0.6875rem` strictly on 1–2 char avatar initials and 3–4 char file-extension icon badges), and add `tabular-nums` to timestamps, poll counts/percentages, expiry countdowns, pin/search match counters, and character limits in `src/components/chat/MessageBubble.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/chat/MessageSearchBar.tsx`, `src/components/chat/SearchFilterChips.tsx`, `src/components/chat/VaultInspector.tsx`, `src/components/chat/PinnedMessagesView.tsx`, and `src/components/chat/MessageToastStack.tsx`
- [X] T018 [P] [US3] Enforce `text-xs` (`0.75rem` / `12px`) readable metadata floor, scalable `rem` headings (`text-[1.375rem]` `AuthScreen` title, `text-base` modal titles), and `tabular-nums` on zoom percentages, password strength/counters, and leaderboard/member counts in `src/components/modals/AuthScreen.tsx`, `src/components/modals/LockScreen.tsx`, `src/components/modals/ProfileModal.tsx`, `src/components/modals/GroupManageDrawer.tsx`, `src/components/modals/PollCreatorModal.tsx`, `src/components/modals/ForwardMessageModal.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/modals/ContactNicknameModal.tsx`, and `src/components/modals/KeyboardShortcutsModal.tsx`

### Tests for User Story 3

- [X] T019 [US3] Add Vitest typography and numeric-stability tests verifying `0.875rem` (`text-sm`) parity between message reading view and active inline edit `<textarea>`, `0.84375rem` vs `0.75rem` sidebar row hierarchy, `tabular-nums` classes on timestamps/badges/polls/character counters, and scalable `rem` sizing across `80%–150%` zoom in `src/lib/performance-ui.test.tsx` (depends on T016, T017, T018)

**Checkpoint**: User Story 3 is complete with crisp typographic hierarchy, `0 px` inline-edit jump, and stable fixed-width numerals.

---

## Phase 6: User Story 4 - Precision Button Craft, Tactile Feedback & Conversational Bubble Geometry (Priority: P2)

**Goal**: Deliver cohesive grouped message bubble corner clustering (`single`, `top`, `middle`, `bottom`), an uncluttered top-corner floating message action pill (`React`, `Reply`, `Copy`/`Edit`, `More ⋯`), a clean single-row daily composer with a persisted `"Aa"` formatting toggle, and standardized button hit targets (`>= 28px` compact icons, `>= 32px` controls, `>= 36px` form CTAs) with tactile press feedback and unbroken keyboard `:focus-visible` rings.

**Independent Test**: Send 4 consecutive messages and verify `top`/`middle`/`bottom` inner corner clustering (and clean breaks across `"New messages"` or epoch dividers); hover/focus any bubble to use the top-corner floating action pill and `"More (⋯)"` menu; toggle the `"Aa"` composer formatting bar and verify default-collapsed persistence + active `Ctrl+B`/`Ctrl+I` shortcuts; navigate the app via `Tab` / `Shift+Tab` and confirm visible violet focus rings and `>= 28px` / `>= 32px` hit targets on every control.

### Implementation for User Story 4

- [X] T020 [P] [US4] Apply `getBubbleRadiusClass(isOwn, isGroupedWithPrev, isGroupedWithNext)` cluster corner geometry to `MessageBubble` and replace the dual left/right inline side action strips with a single elevated top-corner floating action pill (`-top-3.5` `right-2` own / `left-2` peer, hover-bridge safe, `--bg-surface-elevated`, `--border-elevated`, `--shadow-elevated`, `.ui-icon-btn-sm` `>= 1.75rem x 1.75rem` buttons) showing `React`, `Reply`, `Copy` (when copyable text exists), `Edit` (when own verified non-poll text), and `More (⋯)` (`MoreHorizontal` opening `ContextMenu` anchored to trigger button, plus inline `Confirm` / `Cancel` when `confirmingRemove` is active) in `src/components/chat/MessageBubble.tsx` (depends on T002, T005)
- [X] T021 [P] [US4] Initialize `showFormattingToolbar` via `loadComposerFormattingOpen()` (default `false`), add a compact `"Aa"` formatting toggle button (`aria-label="Toggle formatting toolbar"`, `aria-expanded={showFormattingToolbar}`, persisting via `saveComposerFormattingOpen`, keeping `Ctrl+B`, `Ctrl+I`, `Ctrl+Shift+X`, and `Ctrl+E` active in both states), and apply `.ui-icon-btn` (`>= 2rem`), `.ui-icon-btn-sm` (`>= 1.75rem`), `.ui-btn-primary`, and `.ui-focus-ring` across all composer controls in `src/components/chat/MessageComposer.tsx` (depends on T002, T003)
- [X] T022 [P] [US4] Standardize button variants (`.ui-btn-primary` `>= 2.25rem` form CTAs, `.ui-btn-secondary`, `.ui-btn-ghost`, `.ui-btn-danger`, `.ui-icon-btn` `>= 2rem`, `.ui-icon-btn-sm` `>= 1.75rem`), motion-safe tactile press feedback, and unclipped `.ui-focus-ring` `:focus-visible` indicators across `src/components/layout/Titlebar.tsx`, `src/components/layout/AppShell.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/layout/UserStatusDock.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/chat/PinnedMessageBanner.tsx`, `src/components/chat/MessageSearchBar.tsx`, `src/components/chat/SearchFilterChips.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/components/chat/VaultInspector.tsx`, `src/components/chat/PinnedMessagesView.tsx`, `src/components/chat/MessageToastStack.tsx`, `src/components/common/ContextMenu.tsx`, `src/components/common/EmojiPickerPopover.tsx`, `src/components/modals/AuthScreen.tsx`, `src/components/modals/LockScreen.tsx`, `src/components/modals/ProfileModal.tsx`, `src/components/modals/GroupManageDrawer.tsx`, `src/components/modals/PollCreatorModal.tsx`, `src/components/modals/ForwardMessageModal.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/modals/ContactNicknameModal.tsx`, and `src/components/modals/KeyboardShortcutsModal.tsx` (depends on T002)

### Tests for User Story 4

- [X] T023 [US4] Add unit and component tests verifying `BubbleClusterPosition` corner classes and grouping breaks across `epoch` / `unreadDividerMessageId` / `system_notice` / `verification_failed`, top-corner floating action pill actions + `"More (⋯)"` menu trigger + two-step remove confirmation, and default-collapsed `"Aa"` formatting toolbar toggle persistence + active keyboard shortcuts in `src/lib/ui-polish.test.ts`, `src/components/chat/MessageComposer.test.tsx`, and `src/lib/performance-ui.test.tsx` (depends on T020, T021, T022)

**Checkpoint**: All four User Stories are complete and independently verified.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Final security/accessibility boundary audit and full cross-stack verification gate.

- [X] T024 Audit focus-loss privacy blur shield coverage (`data-window-blurred="true"`), `prefers-reduced-motion: reduce` instant-transition rules, and session-lock / sign-out / group-leave / message-expiry state cleanup across floating action pills, loading skeletons, failed-send recovery state, and prewarmed views in `src/App.tsx` and `src/styles/globals.css`
- [X] T025 Run the complete automated verification gate (`npm test`, `npm run build`, and `cargo test --manifest-path src-tauri/Cargo.toml`) and validate all scenarios in `specs/020-refine-chat-ui-speed/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup — `T001`)**: No dependencies — starts immediately.
- **Phase 2 (Foundational — `T002`..`T005`)**: Depends on `T001`; **BLOCKS** all User Story phases (`T003`, `T004`, `T005` run in parallel alongside `T002`).
- **Phase 3 (User Story 1 — `T006`..`T011`, P1 🎯 MVP)**: Depends on Phase 2 (`T004`, `T005`). Independent of `US2`, `US3`, and `US4`.
- **Phase 4 (User Story 2 — `T012`..`T015`, P1)**: Depends on Phase 2 (`T002`). Independent of `US1`, `US3`, and `US4` (coordinate shared JSX edits in `Sidebar.tsx`, `MessageBubble.tsx`, `MessageComposer.tsx`, `MessageTimeline.tsx` if executing concurrently with other stories).
- **Phase 5 (User Story 3 — `T016`..`T019`, P1)**: Depends on Phase 2 (`T002`). Independent of `US1`, `US2`, and `US4`.
- **Phase 6 (User Story 4 — `T020`..`T023`, P2)**: Depends on Phase 2 (`T002`, `T003`, `T005`). Independent of `US1`, `US2`, and `US3`.
- **Phase 7 (Polish — `T024`..`T025`)**: Depends on Phases 3–6 completion.

### User Story Dependency Graph

```text
Phase 1 (T001)
   │
   ▼
Phase 2: Foundational (T002, T003 [P], T004 [P], T005 [P])
   ├──► Phase 3: US1 Rapid Chat Flow & Speed (P1 🎯 MVP: T006..T011)
   ├──► Phase 4: US2 Zahoo Purple Palette, Contrast & Borders (P1: T012..T015)
   ├──► Phase 5: US3 Scalable Typography & Tabular Numerals (P1: T016..T019)
   └──► Phase 6: US4 Button Craft, Bubble Clustering & Action Pill (P2: T020..T023)
            │
            ▼
      Phase 7: Polish & Full Security/Build Gate (T024..T025)
```

### Parallel Opportunities Within Each Phase

- **Phase 2 (Foundational)**: `T002` (`globals.css`), `T003` (`preferences.ts`), `T004` (`composer.ts`), and `T005` (`timeline.ts`) touch four distinct files and can all execute in parallel.
- **Phase 3 (`US1`)**: `T006` (`useConversationMessages.ts`), `T007` (`MessageComposer.tsx`), `T008` (`MessageTimeline.tsx`), and `T009` (`Sidebar.tsx`) touch four distinct files and run in parallel before `T010` (`App.tsx`).
- **Phase 4 (`US2`)**: `T012` (`components/layout/*`), `T013` (`components/chat/*`), and `T014` (`components/common/*` + `components/modals/*`) touch three disjoint component directories in parallel before `T015`.
- **Phase 5 (`US3`)**: `T016` (`components/layout/*`), `T017` (`components/chat/*`), and `T018` (`components/modals/*`) touch three disjoint directories in parallel before `T019`.
- **Phase 6 (`US4`)**: `T020` (`MessageBubble.tsx`), `T021` (`MessageComposer.tsx`), and `T022` (remaining layout/header/timeline/inspector/common/modal files) touch three disjoint file sets in parallel before `T023`.

---

## Parallel Examples

### Parallel Example 1: User Story 1 (`US1` — Rapid Messaging & Flow)

```text
# Run four independent file tasks concurrently after Phase 2:
Task T006: "Add single-flight prewarmConversation + cacheEpochRef in src/hooks/useConversationMessages.ts"
Task T007: "Refactor <30ms sync composer clear + FailedSendRecoveryState + auto-focus in src/components/chat/MessageComposer.tsx"
Task T008: "Add conversationId scroll landing + 0px top auto-pagination + 5-bubble skeleton + O(1) selection Set in src/components/chat/MessageTimeline.tsx"
Task T009: "Add 150ms dwell/focus prewarming on SidebarRow in src/components/layout/Sidebar.tsx"
```

### Parallel Example 2: User Story 2 (`US2` — Palette, Contrast & Borders)

```text
# Partition token & border updates cleanly by component directory:
Task T012: "Apply Zahoo purple tokens, status contrast & borders across src/components/layout/*"
Task T013: "Apply Zahoo purple tokens, status contrast & borders across src/components/chat/*"
Task T014: "Apply Zahoo purple tokens, Tier-3 elevation & --border-control across src/components/common/* and src/components/modals/*"
```

### Parallel Example 3: User Story 3 (`US3` — Typography & Tabular Numerals)

```text
# Partition scalable rem typography & tabular-nums updates by directory:
Task T016: "Enforce 13.5px/12px hierarchy & tabular-nums in src/components/layout/*"
Task T017: "Enforce 14px inline-edit parity, 12px floor & tabular-nums in src/components/chat/*"
Task T018: "Enforce 12px floor, scalable headings & tabular-nums in src/components/modals/*"
```

### Parallel Example 4: User Story 4 (`US4` — Buttons, Bubble Clustering & Action Pill)

```text
# Run bubble clustering/pill, composer "Aa" toggle, and app-wide control polish concurrently:
Task T020: "Apply bubble cluster corner radii & top-corner floating action pill in src/components/chat/MessageBubble.tsx"
Task T021: "Implement default-collapsed 'Aa' formatting toggle & control sizing in src/components/chat/MessageComposer.tsx"
Task T022: "Standardize button variants, hit targets & focus rings across remaining layout, chat, common, and modal components"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete **Phase 1: Setup** (`T001`) and **Phase 2: Foundational** (`T002`–`T005`).
2. Complete **Phase 3: User Story 1** (`T006`–`T011`).
3. **STOP and VALIDATE**: Run `npm test` and `npm run build`; verify `< 30 ms` rapid consecutive sends, auto-focus, `150 ms` sidebar prewarming, equal-length scroll landing, and `0 px`-jump auto-pagination independently.

### Incremental Delivery

1. **Foundation (`T001`–`T005`)** → Zahoo purple CSS tokens, control classes, and pure helpers ready.
2. **US1 (`T006`–`T011`)** → Instant daily-chat flow, prewarming, auto-pagination, zero blank flashes.
3. **US2 (`T012`–`T015`)** → Full Zahoo purple theme cohesion, `>= 4.5:1` light/dark contrast, and 3-tier borders.
4. **US3 (`T016`–`T019`)** → Crisp `rem` typography hierarchy, `14px` inline edit parity, and jitter-free `tabular-nums`.
5. **US4 (`T020`–`T023`)** → Grouped bubble clustering, top-corner floating action pill, collapsible `"Aa"` toolbar, and universal button/focus craft.
6. **Polish (`T024`–`T025`)** → Privacy blur / reduced-motion / lock-eviction audit + full `npm test` + `npm run build` + `cargo test` gate.

---

## Phase 8: Convergence

- [X] T026 Replace remaining hardcoded raw status hexes and Tailwind palette colors (`red-500`/`600`/`400` in `src/components/chat/MessageTimeline.tsx`, `bg-red-600/90` in `src/components/chat/MediaLightbox.tsx`, `text-[#10B981]` in `src/components/chat/MediaViewer.tsx`, `bg-[#F59E0B]`/`#EF4444`/`#EAB308` in `src/lib/conversations.ts`, and `text-amber-300`/`text-red-200` on `isOwn` file cards in `src/components/chat/MessageBubble.tsx` while keeping `>= 4.5:1` contrast on `--bg-bubble`) with semantic CSS status tokens per FR-009 (partial)
- [X] T027 Add visible `:focus-visible` `--focus-ring` indicators across remaining interactive controls (`src/components/chat/MessageBubble.tsx` message row, checkbox, and reply-jump button; `src/components/chat/MessageTimeline.tsx` scroll region, `NewMessageJumpButton`, `Jump to present`, and `@` jump button; `src/components/chat/FormattedMessageText.tsx` `SpoilerSpan`; `src/components/chat/MediaViewer.tsx` and `src/components/chat/MediaLightbox.tsx` action, spoiler, and zoom controls; `src/components/chat/VaultInspector.tsx` media grid thumbnails; `src/components/chat/SearchFilterChips.tsx` filter `<select>` controls; `src/components/modals/QuickSwitcherModal.tsx` `Note to Self` button; `src/components/modals/GroupManageDrawer.tsx` and `src/components/modals/ProfileModal.tsx` checkboxes; and remove `tabIndex={-1}` on `src/components/modals/AuthScreen.tsx` password toggle) per FR-014 (partial)
- [X] T028 Align Tier-2 `--border-default` on message bubbles, removed/system pills, and media cards (`src/components/chat/MessageBubble.tsx`, `src/components/chat/MediaViewer.tsx`) and Tier-3 `--bg-surface-elevated` / `--border-elevated` / `--shadow-elevated` on floating timeline pills (`src/components/chat/MessageTimeline.tsx`) per FR-010 (partial)
- [X] T029 Enforce minimum hit targets (`>= 28px` / `min-h-7` compact controls and `>= 32px` / `min-h-8` standard controls) and motion-safe press feedback on `src/components/chat/MessageBubble.tsx` (`Close Poll`, outbox `Retry`/`Cancel`), `src/components/chat/MessageTimeline.tsx` (`NewMessageJumpButton`, `Jump to present`, `@` jump button), `src/components/chat/MediaViewer.tsx` and `src/components/chat/MediaLightbox.tsx` (`Hide` spoiler buttons), and `src/components/modals/AuthScreen.tsx` (`Recover with Recovery Key`, `Check for update`), plus Vitest assertions in `src/lib/ui-polish.test.ts` per FR-013 (partial)
- [X] T030 Add `tabular-nums` to remaining live numeric counters (`historicalNewCount` and `unreadAttentionMessageIds.length` in `src/components/chat/MessageTimeline.tsx`, and `{topicCharCount}/{MAX_GROUP_TOPIC_CHARS}` in `src/components/modals/GroupManageDrawer.tsx`) per FR-012 (partial)

## Phase 9: Convergence

- [X] T031 Enforce minimum `>= 28px` (`min-h-7`) hit targets on remaining inline compact buttons (`Quote & Reply` pill in `src/components/chat/MessageBubble.tsx`, `Copy` button in `src/components/chat/FormattedMessageText.tsx`, `Show all` / `Jump to message` / `Channel Safety Seal` in `src/components/chat/VaultInspector.tsx`, `Nickname` button in `src/components/modals/GroupManageDrawer.tsx`, and inline `Note to Self` button in `src/components/layout/Sidebar.tsx`) per FR-013 (partial)
- [X] T032 Add `motion-safe:active:scale-[0.97]` tactile active-press feedback on custom buttons outside `.ui-btn-*`/`.ui-icon-btn*` (`Load earlier messages` and `Scroll to bottom` in `src/components/chat/MessageTimeline.tsx`, quick-send emoji and staged `Spoiler` buttons in `src/components/chat/MessageComposer.tsx`, `Quote & Reply` / `Close Poll` / `Save` / `Confirm Save` / `Cancel` / reaction pills / `More` / `Edit` in `src/components/chat/MessageBubble.tsx`, and spoiler/lightbox buttons in `src/components/chat/MediaViewer.tsx` and `src/components/chat/MediaLightbox.tsx`), plus Vitest assertions in `src/lib/ui-polish.test.ts` per SC-005 (partial)
