# Implementation Plan: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Branch**: `020-refine-chat-ui-speed` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/020-refine-chat-ui-speed/spec.md`

---

## Summary

Deliver a noticeably faster, smoother daily-chat experience and fine-grained UI/UX craft polish across Zahoo (`FR-001` through `FR-018`) strictly within the existing React 19 + TypeScript + Tailwind CSS v4 presentation layer (`src/`)—with **0 new npm packages**, **0 new Rust crates**, **0 SQL migrations**, **0 Tauri IPC / CSP / capability changes**, and full preservation of every Constitution v1.0.0 security invariant:

1. **Zero-Wait Rapid Messaging & Effortless Daily Flow (`US1` / `FR-001`..`FR-007`)**: Clear the message composer synchronously (`< 30 ms`) on submission before awaiting network IPC so users can send back-to-back messages without input locking or duplicate text, paired with non-destructive `FailedSendRecoveryState` (**Restore** / **Copy**) if a non-network error occurs after the user starts typing a new draft. Auto-focus the composer on conversation switch (when no modal/search input holds focus), fix equal-length (`50 -> 50`) conversation scroll resets via `useLayoutEffect` keyed on `conversationId` readiness (landing on `"New messages"` in the upper third when unreads exist, or bottom when all read), add single-flight upward-scroll auto-pagination (`scrollTop <= 120 px`) with pre-paint `useLayoutEffect` anchor restoration (`0 px` jump), mount core chat panels (`ChatHeader`, `PinnedMessageBanner`, `MessageTimeline`, `TypingIndicator`, `MessageComposer`) eagerly to eliminate blank Suspense flashes, render calm 5-bubble skeletons on cold loads, add single-flight `150 ms` sidebar dwell/focus prewarming into the bounded 15-conversation `ConversationViewCache`, and replace `O(N)` per-row multi-select `Array.includes` checks with an `O(1)` `Set`.
2. **Zahoo Purple Semantic Palette, WCAG AA Contrast & Multi-Tier Borders (`US2` / `FR-008`..`FR-010`)**: Replace legacy pre-rebrand cerulean blue (`#0A66C2`) and low-contrast raw status hexes with a balanced Zahoo purple/violet token system across Light ("Zahoo Daylight") and Dark ("Zahoo Vault Night") modes (`#6D28D9` / `#7C3AED` accents, `#6D28D9` light / `#5B21B6` dark outgoing bubbles), define `--text-secondary` plus theme-adaptive readable status tokens (`--status-online-text`, `--status-warning-text`, `--status-alert-text`) guaranteeing `>= 4.5:1` text contrast everywhere (fixing light-mode `"Draft:"` from `2.15:1` to `5.00:1`), and establish a 3-tier border + elevation system (`--border-subtle`, `--border-default`, `--border-control` `>= 3.1:1`, `--border-elevated` + `--shadow-elevated`).
3. **Scalable Typography, `14px` Inline Edit Parity & Tabular Numerals (`US3` / `FR-011`, `FR-012`)**: Standardize all font sizes in `rem` units for smooth `80%–150%` app zoom scaling (`0.84375rem` / `13.5px` semibold sidebar titles above `0.75rem` / `12px` previews, `0.75rem` / `12px` floor across all readable metadata/captions/controls, and `0.875rem` / `14px` `leading-[1.5]` on both message copy and inline message edit `<textarea>` for `0 px` edit shrinkage), and enforce `tabular-nums` across all timestamps, unread counters, poll percentages, countdowns, character limits, and zoom readouts.
4. **Button Primitives, Keyboard Focus, Bubble Clustering, Top-Corner Action Pill & `"Aa"` Composer Bar (`US4` / `FR-013`..`FR-017`)**: Introduce lightweight semantic CSS control classes in `src/styles/globals.css` enforcing `>= 28px x 28px` compact icon hit targets, `>= 32px` toolbar/header controls, `>= 36px` form/dialog CTAs, motion-safe `active:scale-[0.97]` press feedback, and crisp `2px` `--focus-ring` `:focus-visible` outlines across all controls. Harden `buildTimelineItems` to break message grouping across encryption `epoch` and `"New messages"` boundaries and apply `single`/`top`/`middle`/`bottom` sender-side inner corner clustering, replace the 7 loose inline side icons on `MessageBubble` with an elevated top-corner floating action pill (`React`, `Reply`, `Copy`/`Edit`, `More ⋯`), and make the composer formatting row collapsible via a persisted `"Aa"` toggle (collapsed by default; formatting shortcuts always active).

---

## Technical Context

**Language/Version**: TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, React 19, Vite 6) + existing Rust 2021 (Tauri v2, unchanged)

**Primary Dependencies**:
- Frontend (`package.json`): `react@^19.0.0`, `react-dom@^19.0.0`, `@tauri-apps/api@^2.2.0`, `@tauri-apps/plugin-dialog@^2.8.4`, `lucide-react@^0.475.0`, Tailwind CSS v4 (**0 new npm packages**)
- Backend (`src-tauri/Cargo.toml`): Existing Tauri v2 + Rust crypto/DPAPI core (**0 new crates, 0 Rust code edits required**)

**Storage**:
- Remote / SQL: Unchanged (**0 SQL migrations**)
- Local Windows (DPAPI): Unchanged
- WebView `localStorage` (non-sensitive UI layout preference only): Adds `"bloop:composer-formatting-open"` (`"true"` | `"false"`, default `false`) in `src/lib/preferences.ts`
- RAM-only (`ConversationViewCache`, max 15 conversations x 50 verified messages): Reused by `150 ms` sidebar dwell prewarming; synchronously wiped on session lock, sign-out, group leave, and disappearing-message expiry

**Testing**:
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)
- Backend regression gate: `cargo test --manifest-path src-tauri/Cargo.toml`

**Target Platform**: Windows 10 (1903+) & Windows 11 64-bit desktop (`x86_64-pc-windows-msvc`), WebView2

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView presentation layer)

**Performance Goals**:
- `< 30 ms` synchronous composer clear and re-entry readiness on message send (`SC-001`)
- `< 50 ms` timeline render on cached/prewarmed conversation click after `>= 150 ms` sidebar dwell (`SC-002`)
- `0 px` visible reading-anchor jump during upward-scroll history auto-pagination (`SC-003`)
- `O(1)` per-row selection checks and zero hover layout shifts across `200+` loaded messages (`FR-007`)
- `0` blank Suspense panel flashes on workspace entry (`FR-006`)

**Constraints**:
- Zero server plaintext, zero private/epoch keys over IPC, zero unencrypted temp files on disk, zero decrypted messages written to WebView `localStorage`/`IndexedDB`.
- Fail-closed rendering (`DecryptionStatus::VerificationFailed` blocks content and breaks bubble clustering).
- Immediate cache + prewarm invalidation on Quick Lock, idle/Windows lock, sign-out, group departure, and message expiry.
- Full-viewport focus-loss privacy shield (`window:focus_changed`, `blur`, `visibilitychange`) preserved across all refined surfaces, floating pills, and loading skeletons.

**Scale/Scope**: ~22 frontend stylesheet, helper, hook, and component files under `src/` plus unit/component verification tests; 50+ sidebar conversations, 50–500 loaded messages per timeline, `80%–150%` root `rem` app zoom levels.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Pure presentation and bounded RAM view-cache refinements; zero auth, session, permission, or CSP relaxations. Focus-loss privacy blur continues covering 100% of the viewport including the new top-corner message action pill and timeline skeletons. |
| **II. Mandatory End-to-End Message Encryption** | PASS | Zero changes to key derivation, X25519/Ed25519/ChaCha20-Poly1305 envelopes, or reply binding. Optimistic send clearing routes through the exact existing encrypted `message_send` / `outbox_enqueue` / `outbox_enqueue_batch` IPC pipeline. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Only non-sensitive boolean layout state (`bloop:composer-formatting-open`) uses `localStorage`. Prewarmed conversation snapshots and `FailedSendRecoveryState` live exclusively in WebView JS heap memory and are purged immediately on session lock, sign-out, or conversation removal—never written to disk. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Non-verified/tampered messages (`status === "verification_failed"`) continue failing closed with warning UI, never expose action-pill copy/edit triggers, and cleanly break bubble corner clustering. Monotonic `cacheEpochRef` discards any in-flight sidebar prewarm response that resolves after a lock or logout transition. |
| **V. Test-First Verification & Security Gates** | PASS | Vitest unit and component tests verify lock/logout prewarm cancellation and cache wipe, fail-closed bubble cluster breaks, non-destructive failed-send draft protection, WCAG contrast ratios (`>= 4.5:1` / `>= 3.0:1`), and full Rust security test suite (`cargo test`) passes unchanged. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new npm dependencies**, **0 new Rust crates**, **0 Tauri capability/CSP edits**. |

**Gate Result**: **PASS** (zero violations; Complexity Tracking not required).

---

## Project Structure

### Documentation (this feature)

```text
specs/020-refine-chat-ui-speed/
├── plan.md                                             # This file (/speckit-plan output)
├── research.md                                         # Phase 0 architectural & visual token decisions
├── data-model.md                                       # Phase 1 token table, cluster geometry & state machines
├── quickstart.md                                       # Phase 1 automated & interactive validation guide
├── contracts/
│   └── ui-design-and-interaction-contract.md           # Phase 1 UI token, typography, button & flow contract
├── checklists/
│   └── requirements.md                                 # Spec quality checklist (16/16 passing)
└── tasks.md                                            # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
src/
├── styles/
│   └── globals.css                                     # Zahoo purple light/dark tokens, 3-tier borders, shadows, focus-ring & standardized .ui-btn*/.ui-icon-btn*/.ui-input classes
├── lib/
│   ├── preferences.ts                                  # loadComposerFormattingOpen / saveComposerFormattingOpen (default false)
│   ├── composer.ts                                     # shouldAutoFocusComposer & non-destructive failed-send recovery helpers
│   ├── timeline.ts                                     # Break grouping on epoch + unreadDivider; resolveBubbleClusterPosition / getBubbleRadiusClass; shouldAutoLoadEarlierMessages
│   └── ui-polish.test.ts                               # Contrast ratio assertions (>=4.5:1 / >=3.0:1), cluster geometry, auto-pagination & composer preference tests
├── hooks/
│   ├── useConversationMessages.ts                      # Single-flight prewarmConversation(cid) + cacheEpochRef lock/logout invalidation + independent rapid-send reply capture
│   └── useConversationMessages.test.ts                 # Prewarm dwell/cache-hit, lock mid-flight discard & rapid consecutive send tests
├── components/
│   ├── layout/
│   │   ├── Titlebar.tsx                                # 12px readable search label, refined button hit targets & focus rings, Tier-1 subtle divider
│   │   ├── AppShell.tsx                                # Semantic focus ring & Zahoo purple resize highlight
│   │   ├── Sidebar.tsx                                 # 13.5px semibold titles vs 12px previews, --status-warning-text drafts, tabular-nums, >=28px hover controls, 150ms dwell/focus prewarm trigger
│   │   └── UserStatusDock.tsx                          # 12px floor in status popover, Tier-3 elevated border/shadow, >=32px dock icon targets & focus rings
│   ├── chat/
│   │   ├── ChatHeader.tsx                              # --status-online-text / --status-warning-text badges, >=32px header controls, crisp focus rings
│   │   ├── PinnedMessageBanner.tsx                     # >=28px action targets, focus rings & semantic borders
│   │   ├── MessageSearchBar.tsx                        # >=28px step/clear buttons, --border-control chips & focus rings
│   │   ├── SearchFilterChips.tsx                       # 12px chip floor, --border-default / --border-control & focus rings
│   │   ├── MessageTimeline.tsx                         # conversationId-keyed useLayoutEffect scroll landing (upper-third unread divider vs bottom), upward-scroll auto-pagination + 0px useLayoutEffect anchor restore, 5-bubble loading skeleton, Set<string> selection lookup, --text-secondary banner
│   │   ├── MessageBubble.tsx                           # Cluster corner radii, top-corner elevated floating action pill (React, Reply, Copy/Edit, More ⋯), 14px inline edit textarea, 12px metadata floor, tabular-nums, semantic status colors
│   │   ├── MessageComposer.tsx                         # <30ms sync clear on submit, FailedSendRecoveryState banner, auto-focus on conversation switch, collapsible "Aa" formatting toggle, 12px metadata floor, >=32px controls
│   │   ├── VaultInspector.tsx                          # 12px metadata floor, tabular-nums, standardized buttons/borders/focus rings
│   │   ├── PinnedMessagesView.tsx                      # 12px floor & standardized button/border tokens
│   │   └── MessageToastStack.tsx                       # Tier-3 elevated card border/shadow, 12px floor & >=28px dismiss target
│   ├── common/
│   │   ├── ContextMenu.tsx                             # Tier-3 --border-elevated + --shadow-elevated, >=32px menuitem height & focus styling
│   │   ├── UserProfileCard.tsx                         # Tier-3 elevated border/shadow & semantic tokens
│   │   └── EmojiPickerPopover.tsx                      # Tier-3 elevated border/shadow, --border-control search input & focus rings
│   └── modals/
│       ├── AuthScreen.tsx                              # Zahoo purple primary CTAs (>=36px), --border-control inputs, semantic status colors & focus rings
│       ├── LockScreen.tsx                              # 12px badge floor, --border-control password input, >=36px Unlock CTA & focus rings
│       ├── ProfileModal.tsx                            # 12px floor, tabular-nums zoom readout, standardized buttons/inputs & Tier-3 modal elevation
│       ├── GroupManageDrawer.tsx                       # 12px floor, semantic warning/danger tokens & standardized controls
│       ├── PollCreatorModal.tsx                        # --border-control option inputs, 12px floor & >=36px primary CTA
│       ├── ForwardMessageModal.tsx                     # --border-control filter input, 12px floor & focus rings
│       ├── QuickSwitcherModal.tsx                      # Tier-3 modal elevation, 13.5px/12px row hierarchy & focus rings
│       ├── ContactNicknameModal.tsx                    # --border-control input & standardized modal buttons
│       └── KeyboardShortcutsModal.tsx                  # 12px description floor, clean <kbd> keycap borders & Tier-3 modal elevation
└── App.tsx                                             # Eager imports for core chat panels (zero blank Suspense flashes), pass conversationId/autoFocus/onPrewarmConversation props, cancel prewarm on lock/logout
```

**Structure Decision**: Implement all daily-chat speed optimizations and UI/UX micro-detail refinements inside the existing `src/` WebView architecture (`src/styles/`, `src/lib/`, `src/hooks/`, `src/components/`, `src/App.tsx`), touching zero Rust, SQL, or Tauri configuration files and adding zero external dependencies.
