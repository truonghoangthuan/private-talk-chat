# UI Design, Responsiveness & Interaction Contract

**Branch**: `020-refine-chat-ui-speed` | **Date**: 2026-12-11 | **Spec**: [spec.md](../spec.md)

---

## 1. Backend & IPC Boundary Contract (Unchanged)

- **Tauri IPC Commands & Events**: `0` added, `0` modified, `0` removed. Sidebar dwell prewarming reuses existing `message_load_initial(conversationId, 50)`; top-of-timeline auto-pagination reuses existing `message_list(conversationId, 50, beforeCreatedAt, beforeId)`; rapid-fire composer submission reuses existing `message_send`, `outbox_enqueue`, and `outbox_enqueue_batch`.
- **Supabase Schema & RLS**: `0` migrations added; existing tables, RPCs, and Realtime channels are unchanged.
- **Security Boundary Invariants**:
  - No private keys, wrapping keys, or raw epoch keys cross IPC (`src/lib/types.ts`).
  - Prewarmed snapshots hold only verified `MessageDto` / `PinnedMessageDto` items in RAM (`ConversationViewCache`) and MUST be synchronously cleared on `auth_lock_session`, `session:locked`, `auth_logout`, `conversation_leave_group`, and `messages:expired`.
  - Full-viewport focus-loss privacy shield (`window:focus_changed`, `blur`, `visibilitychange`) MUST obscure all refined surfaces, floating action pills, and loading skeletons whenever unfocused.

---

## 2. Visual Token, Color & Multi-Tier Border Contract (`FR-008`..`FR-010`)

1. **Zahoo Purple Brand Alignment**:
   - Primary buttons, unread badges, active indicators, focus rings, and outgoing message bubbles use the Zahoo violet/purple token set defined in [data-model.md](../data-model.md) across both `:root` (Light) and `.dark` (Dark).
   - Legacy cerulean blue (`#0A66C2` / `#0B5CAD` / `#0369A1` / `#4DA3FF`) and ad-hoc low-contrast raw status hexes (`#F59E0B`, `#10B981`, `#EF4444`) MUST NOT be used directly for readable text.
2. **Contrast Floor**:
   - Readable text tiers (`--text-primary`, `--text-secondary`, `--text-muted`, `--accent-text`, `--status-online-text`, `--status-warning-text`, `--status-alert-text`, and white text on `--accent-primary` / `--bg-bubble` / `--status-alert`) MUST maintain `>= 4.5:1` contrast against their rendered background in both themes.
   - Interactive form inputs, `<textarea>`, `<select>`, and outlined secondary buttons MUST use `--border-control` (`>= 3.0:1` contrast against surface/canvas).
3. **Three-Tier Border Assignment**:
   - **Tier 1 (`--border-subtle` / `--border-hairline`)**: Passive structural dividers (`Titlebar`, `AppShell` sidebar divider, `ChatHeader` bottom rule, `MessageComposer` top rule, timeline date rules).
   - **Tier 2 (`--border-default` / `--border-control`)**: Message bubbles, attachment cards, poll cards, link previews, banners (`--border-default`), and interactive inputs/outlined buttons (`--border-control`).
   - **Tier 3 (`--border-elevated` + `--shadow-elevated`)**: Floating message hover action pill, `ContextMenu`, `UserProfileCard`, `UserStatusDock` status popover, `@mention` / `:shortcode:` popovers, `EmojiPickerPopover`, and modal cards.

---

## 3. Typography & Numeric Stability Contract (`FR-011`, `FR-012`)

1. **Scalable `rem` Sizing (Compatible with `80%–150%` App Zoom)**:
   - Primary authentication heading: `1.375rem` (`22px` at `100%` zoom)
   - Active conversation header & modal dialog headings: `0.9375rem–1rem` (`15px–16px`)
   - Message body text **and** inline message edit `<textarea>`: `0.875rem` (`14px`) with `1.5` line height (`0 px` font-size delta on edit toggle)
   - Sidebar conversation titles & contact names: `0.84375rem` (`13.5px`), `font-semibold`
   - Readable metadata floor (previews, timestamps, badges, poll options/summaries, link preview metadata, attachment filenames/sizes, status dock controls, helper text): `>= 0.75rem` (`12px`)
   - Exempt micro-glyphs (`0.625rem–0.6875rem` / `10px–11px` permitted ONLY here): 1–2 character fallback avatar initials, 3–4 character file-extension icon badges, and `<kbd>` shortcut keycaps.
2. **Tabular Numerals**:
   - `font-variant-numeric: tabular-nums` (`tabular-nums`) MUST be applied to all sidebar/message timestamps, unread count badges, pin counters, search match counters, poll vote counts and percentages, disappearing-message countdowns, composer character counters, and settings zoom percentages.

---

## 4. Button, Focus Ring & Bubble Interaction Contract (`FR-013`..`FR-017`)

1. **Button Variants & Hit Targets**:
   - Compact inline icon controls (message floating action pill icons, sidebar row quick actions, input clear/visibility toggles, search step buttons): `>= 1.75rem x 1.75rem` (`28px x 28px` at `100%` zoom).
   - Standard toolbar, header, composer, and secondary action controls: `>= 2rem` (`32px`) height.
   - Primary form/modal submission controls (`AuthScreen`, `LockScreen`, `ProfileModal`, `PollCreatorModal`): `>= 2.25rem` (`36px`) height.
   - All enabled buttons exhibit distinct hover state, tactile active press (`scale(0.97)` when `prefers-reduced-motion: no-preference`), and `disabled` visual dampening.
2. **Keyboard Focus Ring**:
   - All interactive controls (`button`, `input`, `textarea`, `select`, `input[type="checkbox"]`, `[role="menuitem"]`, `[role="separator"]`, and focusable message/conversation rows) MUST expose a visible `2px` `--focus-ring` indicator on `:focus-visible` without overflow clipping.
3. **Grouped Bubble Corner Geometry**:
   - Consecutive verified same-sender, same-epoch, same-day messages within `120 s` not separated by `"New messages"` or system notices render with cluster radii (`single`, `top`, `middle`, `bottom`) per [data-model.md](../data-model.md).
4. **Top-Corner Floating Message Action Pill**:
   - Anchored at `-top-3.5` (`right-2` for own messages, `left-2` for peer messages) inside an elevated bordered pill (`--bg-surface-elevated`, `--border-elevated`, `--shadow-elevated`).
   - Displays core actions: `React` (when available), `Reply`, `Copy` (when verified copyable text exists), `Edit` (when own verified non-poll text message), plus `More (⋯)` opening `ContextMenu` with full message actions (`Pin/Unpin`, `Save/Unsave`, `Forward`, `Select/Deselect`, `Edit`, `Remove`).
   - When two-step `"Remove message"` confirmation is active, the pill remains visible (`opacity-100`) showing `Confirm` (danger) and `Cancel` buttons.
5. **Collapsible `"Aa"` Composer Formatting Bar**:
   - Collapsed (`false`) by default; toggled via `"Aa"` control (`aria-label="Toggle formatting toolbar"`, `aria-expanded`) in composer controls; persisted in `bloop:composer-formatting-open`; `Ctrl+B`, `Ctrl+I`, `Ctrl+Shift+X`, and `Ctrl+E` remain active regardless of toolbar state.

---

## 5. Daily Chat Flow & Responsiveness Contract (`FR-001`..`FR-007`)

1. **Immediate Composer Clear (`< 30 ms`)**:
   - Submitting clears composer text, staged attachments, link preview, and reply banner synchronously before `onSend` awaits IPC, keeping the textarea enabled for immediate consecutive typing/sending.
   - Non-network `onSend` errors restore text directly if the composer is still empty, or display `FailedSendRecoveryState` (**Restore** / **Copy**) without overwriting any newly typed text.
2. **Composer Auto-Focus**:
   - Selecting or switching conversations focuses the composer textarea automatically when unlocked and no modal, drawer, context menu, or search input holds focus.
3. **Deterministic Conversation-Switch Scroll Landing**:
   - Switching to any conversation (including equal-length `50 -> 50` message switches) positions `#unread-<id>` near the upper third (`~28%` of viewport height) when unread messages exist on the loaded page, or anchors at `scrollHeight` (bottom) when zero unread messages exist.
4. **Top-Scroll Auto-Pagination (`0 px` Jump)**:
   - Scrolling upward across `scrollTop <= 120 px` triggers at most one in-flight `onLoadEarlier()` request when `hasMoreHistory` is true, restoring exact pre-paint visual reading position in `useLayoutEffect`. Explicit `"Load earlier messages"` button remains keyboard-accessible.
5. **`150 ms` Sidebar Dwell Prewarming & Calm Skeletons**:
   - Pointer dwell or focus `>= 150 ms` on an unvisited `SidebarRow` while unlocked and online prewarms `ConversationViewCache` (single-flight, cancelled on pointer leave before `150 ms` or on lock/sign-out).
   - Uncached loads display a calm 5-bubble layout-matched skeleton (`role="status"`), and core chat panels mount eagerly without blank `<Suspense fallback={null}>` flashes.
