# Quickstart & Validation Guide: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Branch**: `020-refine-chat-ui-speed` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

This guide defines the automated and interactive checks used to validate [spec.md](spec.md), [data-model.md](data-model.md), and [ui-design-and-interaction-contract.md](contracts/ui-design-and-interaction-contract.md) end-to-end.

---

## 1. Prerequisites

- Windows 10/11 64-bit development environment with Node.js 20+, Rust stable toolchain, and WebView2 Runtime.
- Workspace dependencies installed (`npm install`).
- Local loopback mode works out of the box when Supabase environment variables are absent (`npm run tauri dev`).

---

## 2. Automated Verification Gate

Run all three test and build checks from the repository root before marking implementation complete:

```powershell
# 1. Unit & component test suite (Vitest across src/**/*.test.{ts,tsx})
npm test

# 2. Strict TypeScript check + production Vite bundle build
npm run build

# 3. Rust crypto, DPAPI, cache-eviction & security regression suite
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected Automated Outcomes**:
- `npm test` passes `100%` of existing and new suites covering:
  - Immediate `< 30 ms` composer clearing across rapid back-to-back sends and non-destructive failed-send recovery when a newer draft is already being typed (`SC-001`, `FR-001`, `FR-002`).
  - Composer auto-focus on conversation switch (and non-interference when search/modal inputs hold focus) (`FR-003`).
  - Deterministic scroll landing on `"New messages"` unread divider vs. bottom newest message, including switching between two conversations with identical 50-message counts (`SC-002`, `FR-004`).
  - Single-flight top-of-timeline auto-pagination with `0 px` reading-anchor jump (`SC-003`, `FR-005`).
  - `150 ms` sidebar dwell prewarming, fast pointer-sweep cancellation (`0` fetches), and synchronous session-lock/logout/leave cache purge (`SC-002`, `FR-006`, `FR-018`).
  - Zahoo purple light/dark token presence (`0` undefined CSS variables) and `>= 4.5:1` / `>= 3.0:1` contrast ratios (`SC-004`, `FR-008`..`FR-010`).
  - `12px` (`0.75rem`) readable metadata floor, `14px` (`0.875rem`) inline message edit parity, tabular numerals, and collapsible `"Aa"` composer formatting bar (`SC-004`, `SC-006`, `FR-011`, `FR-012`, `FR-017`).
  - Grouped bubble cluster corner classes (including breaks across epoch, date, and `"New messages"` dividers), top-corner floating action pill + `"More (⋯)"` menu, hit-target floors, and `:focus-visible` indicators (`SC-005`, `FR-013`..`FR-016`).
- `npm run build` exits `0` with zero TypeScript errors or unused locals/parameters.
- `cargo test --manifest-path src-tauri/Cargo.toml` exits `0` with `100%` security/crypto tests passing (`SC-007`).

---

## 3. Interactive Desktop Validation (`npm run tauri dev`)

### Scenario A — Rapid-Fire Daily Messaging & Composer Flow (`SC-001`, `FR-001`..`FR-003`, `FR-017`)
1. Launch `npm run tauri dev` and sign in.
2. Click any conversation in the sidebar: verify the message composer focuses automatically and renders as a clean single-row bar (formatting icons collapsed behind `"Aa"`).
3. Type and send 5 short messages within 2 seconds (`msg 1` `Enter` `msg 2` `Enter` ...): verify the input clears immediately on every `Enter` with zero blocked keystrokes and zero duplicate text lingering in the box.
4. Click `"Aa"` to expand the formatting toolbar, restart or switch chats, and verify the expanded/collapsed preference persists while `Ctrl+B` toggles `**bold**` in both states.

### Scenario B — Prewarming, Equal-Length Scroll Landing & Smooth Auto-Pagination (`SC-002`, `SC-003`, `FR-004`..`FR-006`)
1. Hover an unvisited sidebar conversation row for ~`200 ms`, then click it: verify messages appear immediately (`< 50 ms`) with zero blank panel flashes.
2. Scroll halfway up in a 50+ message conversation, then switch to another 50+ message read conversation: verify the second conversation lands cleanly at the very bottom. Switch to a conversation with unread messages: verify `"New messages"` lands clearly in the upper third of the timeline.
3. Scroll smoothly upward toward the top of a 100+ message conversation: verify older messages prepend automatically while the message currently being read stays visually stationary (`0 px` jump).

### Scenario C — Zahoo Purple Palette, Multi-Tier Borders, Typography & Button Craft (`SC-004`..`SC-006`, `FR-008`..`FR-016`)
1. Toggle Light Mode and Dark Mode from the bottom-left status dock:
   - Verify Zahoo purple/violet accents across primary buttons, unread badges, focus rings, and outgoing bubbles, crisp `--border-control` outlines on inputs, and legible `"Draft:"` / `"Online"` / warning labels in both themes.
   - Verify sidebar conversation names (`13.5px` semibold) stand out clearly above `12px` previews and fixed-width timestamps.
2. Send 3 quick messages in a row: verify top, middle, and bottom bubbles cluster with softened inner corners on the right side.
3. Hover any message: verify the elevated bordered floating pill appears on the bubble's top corner with `React`, `Reply`, `Copy`/`Edit`, and `More (⋯)` without shifting bubble width, and verify clicking `Edit` keeps text at the exact `14px` bubble size.
4. Press `Tab` across titlebar, sidebar, chat header, timeline, floating action pill, composer, and modals, and step app zoom (`Ctrl+=` / `Ctrl+-` / `Ctrl+0` across `80%–150%`): verify crisp violet focus rings on every control and zero clipped labels.
5. Press `Ctrl+L` (Quick Lock) and unfocus the window (`Alt+Tab`): verify immediate cache purge on lock and full-viewport privacy blur on focus loss (`SC-007`).
