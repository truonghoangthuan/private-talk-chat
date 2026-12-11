# Phase 0 Research: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Branch**: `020-refine-chat-ui-speed` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

---

## 1. Zero-Wait Optimistic Composer Clearing & Non-Destructive Error Recovery (`FR-001`, `FR-002`, `SC-001`)

- **Decision**: Snapshot outbound submission state (`text`, `stagedAttachments`, `linkPreview`, `replyingTo`, `replyQuoteText`) synchronously on submit in `MessageComposer.tsx` and `useConversationMessages.ts`, clear the composer input/attachments/reply banner immediately (`< 30 ms`) before `await onSend(...)` resolves, and remove the `sending` keystroke lock so consecutive messages can be typed and submitted while prior sends are still in flight. On non-network rejection, restore `submittedText` directly into the composer only when the composer is still empty; if the user has already started typing a newer draft, surface a non-destructive inline recovery banner with **Restore** and **Copy** actions.
- **Rationale**: In the current implementation (`MessageComposer.tsx` lines 666–695), `setText("")` and `setSending(false)` execute *after* `await onSend(...)` completes (`150–600+ ms` over normal networks). During that window, the user sees duplicate text (both as an optimistic bubble in `MessageTimeline` and still stuck inside the `<textarea>`) and is blocked from pressing `Enter` on rapid follow-up messages. Clearing synchronously before the async IPC call eliminates perceived send latency completely while keeping `NETWORK_ERROR` fallback to `outboxEnqueue` intact.
- **Alternatives considered**:
  - *Keep `setSending(true)` lock but hide input text visually*: Still blocks rapid-fire `Enter` submissions in daily chat (`SC-001` requires 5 consecutive messages without blocked keystrokes).
  - *Unconditionally overwrite `text` on async send failure*: Would destroy a newer draft the user started typing during the 200–500 ms flight window (`FR-002` explicitly forbids clobbering active drafts).

---

## 2. Deterministic Conversation-Switch Scroll Anchoring & `0 px` Auto-Pagination (`FR-004`, `FR-005`, `SC-002`, `SC-003`)

- **Decision**:
  1. Pass `conversationId` explicitly to `MessageTimeline.tsx` and run initial scroll positioning inside `useLayoutEffect` keyed on active conversation readiness (`conversationId` + initial load settled) rather than `messages.length`. When `unreadDividerMessageId` is present on the loaded page, set `scrollTop` so `#unread-${unreadDividerMessageId}` lands at ~`28%` of `clientHeight` (upper third of viewport); otherwise anchor `scrollTop = scrollHeight`.
  2. Trigger `onLoadEarlier()` automatically inside the existing `requestAnimationFrame`-throttled `handleScroll` handler when `scrollTop <= 120` during upward scroll (`scrollTop < prevScrollTop`, `hasMoreHistory && !loadingEarlier`), guarded by a single-flight latch that re-arms only after prepend anchor restoration or scrolling back below threshold. Restore reading position inside `useLayoutEffect` using the top visible message element's pre-prepend relative offset (with `scrollHeight - prevScrollHeight` fallback) while keeping the explicit `"Load earlier messages"` button for keyboard users.
- **Rationale**: Today `MessageTimeline.tsx` triggers scroll follow via `useEffect(..., [messages.length])`, which never runs when switching between two cached conversations that both hold 50 messages (`prevCount === 50 === messages.length`), leaving the scroll bar stranded partway up from the previous chat. Moving both initial conversation landing and history-prepend compensation to `useLayoutEffect` executes before browser paint, eliminating visible 1-frame scroll jumps (`0 px` jump).
- **Alternatives considered**:
  - *Virtual scrolling library (`react-window` / `@tanstack/react-virtual`)*: Rejected per `Assumptions` and Constitution minimalism—adds a third-party dependency and complicates variable-height E2EE polls, spoilers, search `<mark>` highlights, and `#unread-*` jump anchors for 50–500 message pages already stabilized by `contain: layout style`.
  - *IntersectionObserver sentinel at top of list for auto-pagination*: Fires repeatedly if content remains short or during programmatic jumps unless manually latched; piggybacking on the existing `rAF`-throttled `onScroll` with upward-delta detection is simpler and deterministic.

---

## 3. Zero-Flash Workspace Entry, Layout-Matched Skeletons & `150 ms` Sidebar Dwell Prewarming (`FR-006`, `FR-018`, `SC-002`)

- **Decision**:
  1. Import core daily-chat stage components (`ChatHeader`, `PinnedMessageBanner`, `MessageTimeline`, `TypingIndicator`, `MessageComposer`) eagerly in `App.tsx` while keeping all 13 secondary modals, drawers, lightboxes, inspectors, search bars, and emoji catalogs `React.lazy`-loaded on demand.
  2. Render a 5-row alternating incoming/outgoing bubble skeleton (`role="status"`, `aria-label="Loading messages"`, motion-safe pulse) when `loadingMessages && timelineItems.length === 0`.
  3. Add a single-flight `prewarmConversation(conversationId)` method to `useConversationMessages.ts` invoked after `150 ms` intentional pointer dwell (`onMouseEnter` -> timer, cancelled on `onMouseLeave`) or keyboard focus on an unvisited `SidebarRow` while unlocked and online. Store verified results in the existing bounded 15-conversation `ConversationViewCache`, guarded by a monotonic session/cache epoch counter so any lock, sign-out, or group departure invalidates in-flight prewarms and purges all cached snapshots immediately.
- **Rationale**: Wrapping `ChatHeader`, `MessageTimeline`, and `MessageComposer` in `<Suspense fallback={null}>` caused blank white/dark panel flashes on first conversation render while saving negligible bundle bytes compared to the already-split emoji catalog, modals, and lightbox. A `150 ms` dwell threshold filters out fast cursor sweeps across 10+ sidebar rows (`0` wasted fetches) while capturing ~90% of natural click approaches (human point-and-click dwell typically spans `150–300 ms`), turning cold conversation clicks into `< 50 ms` cache hits with zero new backend IPC commands.
- **Alternatives considered**:
  - *Prewarm top N conversations eagerly on session unlock*: Wastes network and CPU decrypting chats the user may never open and competes with post-unlock housekeeping.
  - *Immediate `0 ms` `onMouseEnter` prewarm*: Fires a burst of redundant `message_load_initial` calls whenever the pointer sweeps vertically across the sidebar.

---

## 4. Zahoo Purple Semantic Palette, WCAG AA Contrast & Multi-Tier Borders (`FR-008`, `FR-009`, `FR-010`, `SC-004`)

- **Decision**: Replace the legacy pre-rebrand cerulean blue (`#0A66C2`) and hardcoded component hexes (`#F59E0B`, `#10B981`, `#EF4444`) in `src/styles/globals.css` and component templates with a complete, brand-aligned Zahoo purple/violet semantic token set across Light ("Zahoo Daylight") and Dark ("Zahoo Vault Night") modes:
  - **Brand & Bubble Accents**: Light `--accent-primary: #6D28D9` / `--bg-bubble: #6D28D9` (`7.56:1` with white) / `--accent-text: #5B21B6` (`9.35:1` on white); Dark `--accent-primary: #7C3AED` (`5.70:1` with white) / `--bg-bubble: #5B21B6` (velvet violet-800 avoiding dark-room glare, `9.35:1` with white) / `--accent-text: #C4B5FD` (`8.44:1` on elevated dark).
  - **Complete 3-Tier Text & Status Text Tokens**: Define `--text-primary`, `--text-secondary` (fixing the undefined token in `MessageTimeline.tsx:490`), `--text-muted` (`>= 5.6:1` dark / `>= 6.1:1` light), plus dedicated theme-adaptive readable text tokens `--status-online-text` (`#047857` light / `#34D399` dark), `--status-warning-text` (`#B45309` light / `#FBBF24` dark — fixing light-mode `"Draft:"` contrast from `2.15:1` to `5.00:1`), and `--status-alert` / `--status-alert-text` (`#DC2626` fill `4.83:1` with white; `#B91C1C` light / `#F87171` dark text `>= 5.6:1`).
  - **3-Tier Borders & Focus Ring**: `--border-subtle` (`--border-hairline` alias, `8%` alpha for layout dividers), `--border-default` (`14–16%` alpha for bubbles/cards/chips), `--border-control` (`#8B93AC` light `3.10:1` / `#5A6280` dark `3.11:1` for inputs, selects, and outlined controls), `--border-elevated` + `--shadow-elevated` for floating menus/pills/modals, and `--focus-ring` (`#7C3AED` light / `#A78BFA` dark, `>= 5.1:1`).
- **Rationale**: Directly fulfills Clarification Q1 ("Refined Zahoo purple/violet everywhere") and `SC-004` (`100%` readable text `>= 4.5:1`, `0` undefined color variables) without adding runtime theme engines or CSS-in-JS dependencies.
- **Alternatives considered**:
  - *Raw Yahoo logo `#6001D2` on dark-mode message bubbles*: High chroma saturation causes halation/eye fatigue during multi-hour dark-mode chat sessions; pairing `#7C3AED` primary buttons with deeper `#5B21B6` dark-mode outgoing bubbles preserves brand identity with superior visual comfort.

---

## 5. Scalable Typography, `14px` Inline Edit, Tabular Numerals & Collapsible `"Aa"` Formatting Bar (`FR-011`, `FR-012`, `FR-017`, `SC-006`)

- **Decision**:
  1. Express all font sizes in `rem`-based utilities so root `fontSize = "${appZoom}%"` (`80%–150%`) scales every text tier uniformly: `1rem` (`16px`) active headers/modal titles, `0.875rem` (`14px`, `leading-[1.5]`) message body copy **and** inline message edit `<textarea>`, `0.84375rem` (`13.5px` semibold) sidebar conversation/contact titles, and `0.75rem` (`12px`) floor for all readable metadata, previews, timestamps, poll labels, link previews, attachment captions, and status dock controls (`0.625rem–0.6875rem` reserved strictly for 1–2 char avatar initials, file-extension icon badges, and `<kbd>` shortcut keycaps).
  2. Apply `tabular-nums` across all timestamps, unread badges, poll counts/percentages, expiry timers, character counters, and zoom readouts.
  3. Persist composer formatting bar visibility under `bloop:composer-formatting-open` in `src/lib/preferences.ts` defaulting to `false` (collapsed single-row daily composer), toggled via an `"Aa"` button (`aria-expanded`, `>= 32px` hit target) in `MessageComposer.tsx` while keeping `Ctrl+B` / `Ctrl+I` / `Ctrl+Shift+X` / `Ctrl+E` active at all times.
- **Rationale**: Eliminates the jarring `14px -> 12px` text jump when pressing `ArrowUp` or clicking Edit on a sent message, restores clear visual separation between sidebar names (`13.5px` semibold) and message previews (`12px`), declutters casual 1-line chatting (Clarification Q4), and guarantees clean scaling across all zoom steps.
- **Alternatives considered**:
  - *Pixel-literal classes (`text-[14px]`, `text-[13px]`)*: Hardcoded `px` values bypass root `rem` scaling (`document.documentElement.style.fontSize = "${appZoom}%"`), breaking proportional zoom (`US3 #5`). `rem` values (`0.875rem`, `0.84375rem`, `0.75rem`) render identically at 100% zoom and scale accurately from 80% to 150%.

---

## 6. Standardized Button Primitives, Grouped Bubble Corner Clustering & Top-Corner Action Pill (`FR-013`, `FR-014`, `FR-015`, `FR-016`, `SC-005`)

- **Decision**:
  1. Define lightweight, zero-overhead CSS component classes in `src/styles/globals.css` (`.ui-focus-ring`, `.ui-input`, `.ui-btn-primary`, `.ui-btn-secondary`, `.ui-btn-ghost`, `.ui-btn-danger`, `.ui-icon-btn`, `.ui-icon-btn-sm`) enforcing `>= 28px x 28px` (`1.75rem`) compact icon targets, `>= 32px` (`2rem`) toolbar/header buttons, `>= 36px` (`2.25rem`) primary form/dialog buttons, motion-safe `active:scale-[0.97]` tactile feedback, and unclipped `2px` `--focus-ring` outlines on `:focus-visible`.
  2. Harden `canGroupMessages` and `buildTimelineItems` in `src/lib/timeline.ts` so grouping breaks across encryption `epoch` changes AND across `unreadDividerMessageId`, then compute sender-side inner corner softening (`rounded-2xl` outer corners + `rounded-md` / `6px` shared inner corners: `top` / `middle` / `bottom` cluster positions).
  3. Replace the 7 loose inline side icons in `MessageBubble.tsx` with a single elevated, bordered floating pill (`-top-3.5 right-2` for own, `-top-3.5 left-2` for peer) containing core daily actions (`React`, `Reply`, `Copy` when copyable, `Edit` when own editable text) plus a `"More (⋯)"` button (`MoreHorizontal`) that opens the existing `ContextMenu` anchored to the trigger button.
- **Rationale**: Directly implements Clarification Q2 without introducing wrapper-component prop churn across 20 files, fixes a real grouping boundary bug across `"New messages"` and epoch dividers, stops stealing horizontal width from `max-w-[75%]` bubbles, and ensures 100% keyboard and pointer ergonomics.
- **Alternatives considered**:
  - *Create a heavy `<Button>` React wrapper component and rewrite every `<button>` JSX tree*: Higher diff noise and ref-forwarding boilerplate compared to composable semantic CSS classes + targeted hit-target/focus updates on existing buttons.
