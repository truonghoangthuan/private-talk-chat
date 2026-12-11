# Feature Specification: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Feature Branch**: `020-refine-chat-ui-speed`

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "- I want to optimize this application more, I want it smoother and faster, make the user feel comfortable when using it in daily chat. - I want to improve the detailing of the UI/UX, the button, the border, the color, the text size, etc. We must focus to every small part, every small detail of this app and make them as fine as possible. They could be small, they could be basic but they are the most important thing of an application."

## Clarifications

### Session 2026-12-11

- Q: Which color direction should primary buttons, active highlights, and outgoing message bubbles use across light and dark modes? → A: Refined Zahoo purple/violet everywhere (primary buttons, active states, unread badges, focus rings, and outgoing message bubbles in both light and dark modes).
- Q: How should quick message actions be positioned and grouped when a user hovers over or focuses a message? → A: Floating top-corner pill anchored on the bubble showing core daily actions (`React`, `Reply`, `Copy`/`Edit`) plus a `"More (⋯)"` button opening the full context menu for remaining actions (`Pin`, `Save`, `Forward`, `Select`, `Remove`).
- Q: Where should the message timeline automatically scroll when a user switches into a conversation that has unread messages? → A: Scroll directly to the `"New messages"` unread divider (positioned near the upper third of the timeline) when unread messages exist on the loaded page, and open at the bottom when all messages are already read.
- Q: How should the message composer's text-formatting toolbar (`Bold`, `Italic`, `Strikethrough`, `Spoiler`, `Code`, `Quote`) be presented during daily chat? → A: Collapsible via a compact `"Aa"` toggle button (collapsed by default for a clean single-row daily composer, persisting the user's preference, while formatting keyboard shortcuts remain always active).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Zero-Wait Rapid Messaging & Effortless Daily Chat Flow (Priority: P1)

A user chatting throughout the day can click into any conversation and start typing immediately without extra clicks, send multiple short messages in rapid succession without the text box locking up or holding stale text while messages deliver, land reliably at the newest messages when switching between conversations of any length, and glide smoothly upward through older history without manual clicks or scroll jumps.

**Why this priority**: Daily chat comfort is defined first by conversational rhythm. Eliminating post-send input blocking, missing auto-focus, missed scroll resets between equal-length chats, manual-only history pagination, and cold-open visual voids removes the most frequent sources of daily friction.

**Independent Test**: Open the application, switch rapidly across several active conversations (including two conversations with the exact same number of loaded messages and one unvisited conversation), send 5 short messages back-to-back within 2 seconds, and scroll upward through a long conversation—verifying instant composer clearing on every send, automatic composer focus on chat selection, accurate bottom scroll alignment on every switch, and seamless automatic history loading with zero reading-position jump.

**Acceptance Scenarios**:

1. **Given** an active conversation with text entered in the message composer, **When** the user submits the message, **Then** the composer clears immediately (within 30 milliseconds) and stays editable so the user can type and submit the next message right away while prior messages complete delivery in the background.
2. **Given** a message sent via immediate composer clearing encounters an unrecoverable non-network rejection, **When** delivery fails, **Then** the failed pending message is removed from the timeline, a clear error notice is shown, and the user's unsent text (and reply target, if the composer is still empty) is preserved so no typed content is lost.
3. **Given** a user selects or switches to a conversation using pointer click or conversation-switch shortcuts, **When** the conversation becomes active and no modal dialog or search input holds focus, **Then** keyboard focus moves automatically to the message composer ready for immediate typing.
4. **Given** Conversation A and Conversation B both have the same number of loaded messages (for example, 50 messages each) and the user has scrolled partway up in Conversation A, **When** the user switches to Conversation B, **Then** Conversation B positions the `"New messages"` unread divider near the upper third of the timeline when unread messages exist on the loaded page—or anchors cleanly at the bottom newest message when all messages are read—rather than inheriting Conversation A's mid-timeline scroll offset.
5. **Given** a conversation has older message history beyond the currently loaded page, **When** the user scrolls near the top of the timeline, **Then** the next page of earlier messages loads automatically while keeping the currently viewed message stationary on screen, and an explicit load-earlier button remains available for keyboard users.
6. **Given** a user intentionally hovers or focuses on an unvisited conversation row in the sidebar briefly before clicking, or opens an unvisited conversation over a slow connection, **When** the conversation opens, **Then** prewarmed conversations display immediately and still-loading conversations show calm, layout-matched message placeholders without blank workspace panel flashes.

---

### User Story 2 - Harmonized Color Palette, Multi-Tier Borders & Eye-Comfortable Contrast (Priority: P1)

A user spending hours in the application in either light mode or dark mode experiences a cohesive, eye-comfortable visual palette aligned with Zahoo's brand identity, where every text tier, draft indicator, warning label, input field, card border, and floating menu has crisp separation and effortless readability.

**Why this priority**: Color harmony, text contrast, and border definition affect every single screen in the application. Fixing washed-out single-weight borders, low-contrast status/draft text in light mode, undefined secondary text levels, and mismatched brand accents elevates visual comfort across the entire product.

**Independent Test**: Toggle between light and dark modes across the sign-in screen, lock screen, sidebar (with unread badges, muted chats, and unsent drafts), active chat timeline (with incoming/outgoing bubbles, replies, polls, attachments, and mention highlights), composer, context menus, and settings dialogs—verifying brand-cohesive accents, clearly distinguishable multi-tier borders, and at least 4.5:1 contrast on all readable text.

**Acceptance Scenarios**:

1. **Given** the application is viewed in either light mode or dark mode, **When** inspecting primary actions, active navigation states, focus indicators, and outgoing message bubbles, **Then** accent tones harmonize with Zahoo's purple brand identity using balanced saturation that avoids harsh glare in dark mode and maintains crisp legibility in light mode.
2. **Given** any screen in light or dark mode, **When** primary text, secondary text, muted metadata, draft indicators, warning notices, and error alerts render against their surfaces, **Then** every text tier is explicitly defined and achieves at least a `4.5:1` contrast ratio against its background (including amber `"Draft:"` previews and warning labels on light backgrounds).
3. **Given** structural layout dividers, interactive form inputs/buttons/cards, and floating popovers/dialogs, **When** rendered in light or dark mode, **Then** borders follow a distinct multi-tier hierarchy—subtle hairlines for layout dividers, crisp defined borders for inputs and outlined buttons, and elevated borders paired with soft layered depth for floating menus and modals—so controls never bleed into surrounding surfaces.
4. **Given** a conversation has a custom chat background enabled, **When** date dividers, unread dividers, empty/loading badges, and message bubbles render over the background, **Then** surface contrast and border separation remain clear and readable in both themes.

---

### User Story 3 - Refined Typography Scale, Inline-Edit Consistency & Stable Numerals (Priority: P1)

A user scanning their conversation list, reading long discussions, editing a sent message, or glancing at timestamps, unread counters, and poll results sees a clean, comfortable typographic hierarchy free of cramped micro-text, text-size jumps, or horizontally jittering numbers.

**Why this priority**: Typography is the core medium of a chat application. Cramped 9–11px labels, identical font sizes between conversation titles and message previews, text shrinking from 14px to 12px during inline message edits, and proportional-width digits that shift layout as timers tick subtly degrade reading comfort every minute.

**Independent Test**: Inspect text sizes and line heights across the sidebar, chat header, message timeline, inline message editor, polls, link previews, attachment cards, status dock, and settings modal at 100%, 80%, and 150% app zoom—verifying clear title-vs-preview hierarchy, comfortable 12px minimum readable metadata, matching 14px inline edit text, zero horizontal digit jitter on live counters/timestamps, and zero clipping across zoom levels.

**Acceptance Scenarios**:

1. **Given** the sidebar conversation list, **When** conversation rows render, **Then** conversation titles (`13px–14px` semibold) are visually distinct from secondary message preview snippets (`12px` regular) and aligned timestamps (`12px`), allowing users to scan names and unread threads at a glance.
2. **Given** any readable label, timestamp, status note, poll caption, link preview field, staged attachment detail, or form helper across the application, **When** rendered at default `100%` zoom, **Then** readable text is at least `12px` (reserving `10px–11px` exclusively for 1–2 character micro-avatar initials, compact file-type icon badges, and decorative shortcut keycaps).
3. **Given** a user edits one of their sent messages inline inside a message bubble, **When** the bubble switches between reading mode and inline editing mode, **Then** the edit input preserves the exact `14px` message font size and `1.5` line height so text does not shrink or jump visually.
4. **Given** timestamps, unread counters, poll vote counts and percentages, disappearing-message countdowns, composer character counters, and zoom readouts, **When** numeric values update or align vertically in lists, **Then** numerals render with uniform fixed digit widths so surrounding text and badges never jitter horizontally.
5. **Given** the user adjusts application text zoom across supported levels (`80%` to `150%`), **When** viewing the workspace and dialogs, **Then** typography, buttons, badges, and borders scale proportionally without clipped labels or overlapping controls.

---

### User Story 4 - Precision Button Craft, Tactile Feedback & Conversational Bubble Geometry (Priority: P2)

A user clicking toolbar buttons, hovering message actions, navigating via keyboard Tab, or reading back-and-forth message bursts experiences consistent button proportions, forgiving click targets, subtle tactile press feedback, unmistakable keyboard focus rings, and naturally grouped message bubbles.

**Why this priority**: Fine interactive craft—how a button responds under the pointer, how easily quick message actions can be clicked without misclicking neighbors, how clearly keyboard focus travels, and how consecutive messages cluster visually—makes basic everyday interactions feel deliberate and trustworthy.

**Independent Test**: Navigate every major view by mouse and by keyboard `Tab` / `Shift+Tab`, press icon buttons, primary/secondary/destructive buttons, and message hover actions, and send a 4-message burst in a conversation—verifying consistent button sizing and radii, `>= 28px` compact icon hit targets, visible active-press states, unbroken keyboard focus rings on every control, cohesive grouped bubble corners, and a clean bordered floating message action bar.

**Acceptance Scenarios**:

1. **Given** primary, secondary, ghost, destructive, and icon-only buttons across headers, toolbars, modals, and forms, **When** the user hovers, presses, disables, or focuses them, **Then** all buttons share consistent corner radii, balanced padding, aligned icon proportions, distinct hover highlights, subtle tactile press feedback, and clear disabled states, with compact inline action icons providing at least a `28px x 28px` hit target and standard toolbar/dialog controls at least `32px` height.
2. **Given** a user navigates the application using the keyboard (`Tab` / `Shift+Tab`), **When** focus lands on any button, input field, dropdown, checkbox, conversation row, or message action, **Then** a crisp, high-contrast focus ring is clearly visible around the focused element without clipping.
3. **Given** a participant sends two or more consecutive verified messages that group together in the timeline, **When** the grouped bubbles render, **Then** adjacent bubbles tighten their shared inner corners on the sender's side (forming a cohesive top, middle, and bottom conversational cluster) while keeping outer corners smoothly rounded.
4. **Given** a user hovers over or focuses within a verified message row, **When** quick message actions appear, **Then** they present inside an elevated, bordered floating pill anchored on the top corner of the bubble showing core daily actions (`React`, `Reply`, and `Copy` or `Edit` for own messages) plus a `"More (⋯)"` button that opens the full context menu for remaining actions (`Pin`, `Save`, `Forward`, `Select`, `Remove`), without crowding message text width or flickering on pointer movement.
5. **Given** the message composer in any conversation, **When** rendered by default, **Then** the text-formatting icon row is collapsed into a clean single-row composer with a compact `"Aa"` toggle button that expands or hides the formatting toolbar (persisting the user's preference across conversations and restarts) while formatting keyboard shortcuts remain active whether collapsed or expanded.

---

### Edge Cases

- **Rapid consecutive sends while offline or during sudden connection drop**: Immediate composer clearing still occurs cleanly; each submitted message transitions seamlessly into the outgoing delivery queue in submission order without losing message text, scrambling message order, or overwriting subsequent text the user is already typing in the composer.
- **Unrecoverable send rejection while user is already typing the next message**: If an earlier message fails with a non-network validation/permission error while the user has already started typing a new draft in the composer, the application MUST NOT overwrite the user's active new draft; instead it displays the error clearly with a one-click way to copy or restore the rejected message text.
- **Sidebar hover prewarming cancelled by fast pointer sweep or session lock**: Sweeping the pointer rapidly across 10 sidebar rows MUST NOT fire 10 background history fetches (prewarming triggers only after brief intentional dwell and cancels immediately on pointer leave), and locking or signing out immediately cancels and purges any prewarmed in-memory conversation data.
- **Top-of-timeline auto-pagination during rapid upward fling or single-page chats**: Automatic earlier-message loading triggers at most one request at a time, stops cleanly once the beginning of conversation history is reached, and preserves exact visual scroll anchoring even when loaded historical messages include sized media, polls, or date dividers.
- **Composer auto-focus boundaries**: Switching conversations MUST NOT steal focus when the user is actively typing in the sidebar filter, global quick switcher, or a modal dialog, nor when the session is locked.
- **Grouped bubble corner breaks**: Message bubble corner grouping MUST break cleanly across date dividers, `"New messages"` unread dividers, encryption epoch rotation dividers, system activity notices, removed messages, or verification-failed warnings so standalone and boundary bubbles always display full outer corners.
- **Reduced-motion accessibility & unfocused privacy shield**: Users with OS reduced-motion enabled experience instant, non-animated state transitions across buttons, skeletons, and scroll jumps, and losing window focus continues to obscure all refined surfaces, floating action pills, and loading placeholders immediately under the full-viewport privacy blur shield.

## Requirements *(mandatory)*

### Functional Requirements

#### Daily Chat Speed, Responsiveness & Flow
- **FR-001**: Submitting a message from the composer MUST clear the composer input, staged attachments, and active reply banner immediately upon user submission without waiting for network delivery round-trips, allowing continuous rapid-fire message entry.
- **FR-002**: If an optimistically submitted message fails with a non-network error, the system MUST surface a clear error message and preserve the rejected text—restoring it directly into the composer when the composer is empty, or offering a non-destructive restore/copy action without overwriting text the user has subsequently typed.
- **FR-003**: Selecting or switching to an active conversation MUST automatically focus the message composer ready for typing whenever no modal dialog, context menu, or search input currently holds focus.
- **FR-004**: Switching to a different conversation MUST position the `"New messages"` unread divider clearly in view near the upper third of the timeline whenever unread incoming messages exist on the loaded page, and MUST anchor at the bottom newest message whenever zero unread messages exist, regardless of whether the previous and newly selected conversations contain the same number of loaded messages.
- **FR-005**: Scrolling near the top of a conversation timeline with older history available MUST automatically load the next page of earlier messages once per threshold crossing while preserving the user's current reading scroll anchor, and MUST retain an accessible load-earlier button for keyboard navigation.
- **FR-006**: Primary chat workspace regions (conversation header, message timeline, and message composer) MUST render without blank panel flashes upon entering the unlocked workspace, unvisited conversations MUST display calm layout-matched message skeletons while loading, and brief intentional pointer dwell (`120–180 ms`) or keyboard focus on an unvisited sidebar conversation row MUST prewarm its initial verified view into the bounded in-memory session cache.
- **FR-007**: Selecting multiple messages, revealing message hover actions, and scrolling across 200+ loaded messages MUST remain consistently fluid without row layout shifts or selection lag as loaded message count grows.

#### Color System, Borders & Surface Hierarchy
- **FR-008**: System MUST use a balanced, eye-comfortable Zahoo purple/violet accent palette across both light and dark modes for primary buttons, active states, unread badges, focus rings, and outgoing message bubbles, avoiding harsh saturation glare during extended reading sessions.
- **FR-009**: System MUST define a complete semantic color hierarchy covering primary text, secondary text, muted metadata, and semantic status tones (online/success, warning/draft, danger/alert, and brand accent) such that 100% of readable text and status labels achieve at least a `4.5:1` contrast ratio against their background in both light and dark modes.
- **FR-010**: System MUST apply a three-tier border and surface-depth hierarchy across light and dark modes: subtle hairlines for passive structural dividers, clearly defined borders (`>= 3:1` boundary contrast where required for input/control recognition) for interactive inputs and outlined controls, and elevated borders with soft layered shadows for floating menus, popovers, action bars, and modal dialogs.

#### Typography Scale & Numeric Stability
- **FR-011**: System MUST enforce a clear typographic hierarchy across the interface: `15px–16px` for primary view/dialog titles, `14px` with `1.5` line height for message body copy and inline message editing, `13px–14px` semibold for sidebar conversation and contact names, and a `12px` minimum floor for all readable metadata, previews, timestamps, poll details, link previews, attachment captions, and helper labels (reserving `10px–11px` strictly for 1–2 character avatar initials, compact file-extension icon badges, and decorative shortcut keycaps).
- **FR-012**: All timestamps, unread counters, poll counts and percentages, disappearing-message countdowns, character limits, and zoom indicators MUST use fixed-width tabular numerals so numeric changes and vertical lists align without horizontal jitter.

#### Button Craft, Focus Accessibility & Bubble Detailing
- **FR-013**: System MUST standardize interactive buttons across primary, secondary/outlined, ghost, destructive, and icon-only variants with consistent corner geometry, aligned icon sizing, minimum hit targets (`>= 28px x 28px` for compact inline action icons and `>= 32px` height for toolbar, header, and dialog buttons), visible hover states, subtle active-press feedback, and clear disabled states.
- **FR-014**: Every interactive control (buttons, inputs, textareas, selects, checkboxes, conversation rows, and menu items) MUST display a consistent, high-contrast keyboard focus indicator when navigated via keyboard without clipped or invisible focus states.
- **FR-015**: Consecutive grouped messages from the same sender MUST adapt their corner radii on the sender's side (softening shared inner corners while preserving rounded outer corners) to visually unite message bursts, breaking cleanly across date, unread, epoch-rotation, system-notice, or non-verified boundaries.
- **FR-016**: Message hover/focus quick actions MUST render inside a compact, elevated, bordered floating pill anchored on the top corner of the message bubble displaying core daily actions (`React`, `Reply`, and `Copy` or `Edit` for own text messages) alongside a `"More (⋯)"` trigger that opens the full message context menu (`Pin`, `Save`, `Forward`, `Select`, `Remove`), without stealing horizontal reading width or flickering when moving the pointer from bubble to action buttons.
- **FR-017**: The message composer's text-formatting toolbar (`Bold`, `Italic`, `Strikethrough`, `Spoiler`, `Inline Code`, `Code Block`, `Quote`) MUST be collapsible via a compact `"Aa"` toggle control, defaulting to collapsed for a single-row daily composer, persisting the user's expanded/collapsed preference locally, and keeping formatting keyboard shortcuts active in both states.

#### Security & Privacy Preservation
- **FR-018**: All speed optimizations, sidebar hover prewarming, optimistic composer clearing, and UI refinements MUST strictly uphold every Constitution security invariant: zero server plaintext, zero private keys over the UI boundary, zero unencrypted temporary files on disk, immediate purge and zeroization of all prewarmed and cached conversation views on session lock / sign-out / group departure / message expiry, fail-closed verification blocking on tampered payloads, and full-viewport focus-loss privacy blur across all screens.

### Key Entities

- **Semantic Visual Token Set**: The structured set of theme-adaptive color, surface, multi-tier border, elevation shadow, typography scale, and focus-ring definitions governing every light-mode and dark-mode interface element.
- **Grouped Message Cluster Geometry**: The positional role of a verified message within a consecutive same-sender burst (`single`, `top`, `middle`, `bottom`) determining its inner and outer corner radii.
- **Prewarmed Conversation Snapshot**: A session-scoped, in-memory verified conversation view fetched upon intentional sidebar dwell/focus and stored within the existing bounded 15-conversation memory cache, purged immediately on lock, sign-out, or conversation exit.
- **Non-Destructive Failed-Send Recovery State**: Temporary in-memory capture of an optimistically cleared message payload that failed with a non-network error, allowing safe restoration or copy without clobbering newer text typed into the composer.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Pressing send in an active conversation clears and unlocks the message composer for the next message in under `30 milliseconds` (down from waiting `150–600+ milliseconds` for full network round-trip completion), allowing users to send 5 consecutive short messages without a single blocked keystroke.
- **SC-002**: Clicking a conversation after brief natural pointer hover (`>= 150 milliseconds`) renders its message timeline in under `50 milliseconds` on cache hit, and switching between any two conversations—including conversations with identical message counts—lands on the `"New messages"` unread divider (when unreads exist on the loaded page) or the bottom newest message (when all messages are read) in `100%` of switches.
- **SC-003**: Scrolling upward into earlier conversation history loads and prepends older pages with `0 pixels` of visible reading-anchor jump on sized messages.
- **SC-004**: `100%` of readable text elements, secondary labels, timestamps, attachment captions, and draft/warning indicators across light and dark modes meet at least a `4.5:1` color contrast ratio and a `12px` minimum font size at default `100%` zoom, with `0` undefined theme color references remaining.
- **SC-005**: `100%` of interactive controls across the application exhibit a visible hover state, tactile active-press feedback, minimum hit target compliance (`>= 28px x 28px` compact icons, `>= 32px` standard controls), and an unbroken, high-contrast keyboard focus ring during full keyboard navigation.
- **SC-006**: Editing any sent message inline produces `0 pixels` of font-size shrinkage between viewing (`14px`) and editing (`14px`), and live-ticking timestamps, counters, and poll percentages exhibit `0 pixels` of horizontal digit shift.
- **SC-007**: `100%` of automated security, fail-closed cryptographic verification, session-lock cache eviction, and focus-loss privacy blur checks continue to pass with zero regressions.

## Assumptions

- **Brand-Aligned Palette Without Theme Bloat**: Refining the color palette aligns the application's primary accent and outgoing bubble colors with Zahoo's purple brand identity (replacing the legacy pre-rebrand blue accent) across the existing built-in light and dark themes, without adding a complex custom theme editor or user-configurable color picker.
- **Prewarming Resource Bounds**: Sidebar hover prewarming reuses the existing bounded in-memory conversation cache (capped at 15 conversations, up to 50 latest messages each), triggers only after intentional dwell (`~150 ms`) while unlocked and online, runs at most one prewarm request at a time, and never writes decrypted conversation history to disk.
- **Typography Compatibility With Existing App Zoom**: All refined font sizes (`12px` metadata floor, `13px–14px` list titles, `14px` chat copy, `15px–16px` headers) are specified in scalable relative units so the existing `80%–150%` application text-size zoom preference continues scaling the entire interface smoothly.
- **Zero New UI Dependencies**: Visual detailing, button standardization, multi-tier borders, skeleton placeholders, and scroll-top history loading are achieved cleanly within the application's existing styling and component architecture without adding heavy third-party component or animation libraries.
