# Implementation Plan: Sidebar Contacts Tab

**Branch**: `005-sidebar-contacts-tab` | **Date**: 2026-11-22 | **Spec**: [specs/005-sidebar-contacts-tab/spec.md](./spec.md)

**Input**: Feature specification from `/specs/005-sidebar-contacts-tab/spec.md`

## Summary

Replace the horizontally scrolling contact strip in the left sidebar with a two-tab segmented switcher (**Conversations** default, **Contacts (N)**) matching the existing `ChatHeader` tab pattern. Move the "Add Contact by exact username" form exclusively into the **Contacts** tab, render contacts in a vertically scrollable list ordered online-first then alphabetically by display name (case-insensitive) with zero horizontal overflow down to the 220px minimum sidebar width, switch back to **Conversations** on successful direct chat start, surface the unread count badge on the **Conversations** tab, and support keyboard tab navigation plus the `/` quick-filter shortcut. Zero backend, IPC, crypto, or database changes are required.

## Technical Context

**Language/Version**: TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`), React 19  
**Primary Dependencies**: Tailwind CSS v4, Lucide icons (`lucide-react`), Vite 6 (no new dependencies)  
**Storage**: N/A (active sidebar tab is ephemeral per session; contacts and conversations come from existing Tauri IPC state)  
**Testing**: Vitest 3 (`npm test`) for pure ordering logic + Playwright (`npm run test:e2e`) for UI/accessibility/overflow/keyboard flows + `npm run build` for strict TypeScript & Vite build  
**Target Platform**: Windows desktop via Tauri 2 WebView  
**Project Type**: Desktop app (WebView UI change only in `src/`, plus frontend tests in `src/lib/` and `e2e/tests/`)  
**Performance Goals**: Instant tab switching (<16ms frame budget) and smooth vertical scrolling for 0–100+ contacts  
**Constraints**: Zero horizontal overflow across `220px`–`480px` sidebar widths (`MIN_SIDEBAR_WIDTH`..`MAX_SIDEBAR_WIDTH`); preserve focus-loss privacy blur; no new dependencies; no backend/IPC/crypto changes  
**Scale/Scope**: 3 production files touched (`src/lib/ui-polish.ts`, `src/components/layout/Sidebar.tsx`, `src/App.tsx`), 1 existing unit test file extended (`src/lib/ui-polish.test.ts`), 1 new E2E test file (`e2e/tests/sidebar-contacts.spec.ts`), and 1 helper comment update (`e2e/tests/helpers.ts`)

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle / Gate | Status | Verification |
|------------------|--------|--------------|
| **I. Security-First Architecture** | PASS | Pure UI layout reorganization; no security controls, auth flows, or defaults weakened. Focus-loss privacy blur in `App.tsx` wraps `AppShell` and continues to obscure both tabs. |
| **II. Mandatory E2E Message Encryption** | PASS | No changes to encryption, decryption, or message transport; direct chat creation still invokes existing `tauriClient.conversationStartDirect`. |
| **III. Windows-Native Data Protection & Isolation** | PASS | No new disk writes, temp files, or DPAPI changes; tab state is strictly in-memory React state and resets on sign-out / account switch. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | No secrets or plaintexts logged; direct chat start and add-contact errors fail closed and display sanitized error messages inline without switching tabs. |
| **V. Test-First Verification & Security Gates** | PASS | No cryptography/auth/DPAPI/IPC/RLS changes; UI logic covered by Vitest unit tests and Playwright E2E tests, plus `cargo test` regression pass. |
| **Dependency Hygiene & Minimal Attack Surface** | PASS | Zero new npm or Cargo dependencies; reuses existing WAI-ARIA segmented tab pattern from `ChatHeader.tsx`. |

**Post-Design Re-Check**: All Phase 1 artifacts (`data-model.md`, `contracts/sidebar-ui.md`, `quickstart.md`) preserve every Constitution invariant with zero violations.

## Project Structure

### Documentation (this feature)

```text
specs/005-sidebar-contacts-tab/
├── plan.md              # This file (/speckit-plan command output)
├── research.md          # Phase 0 output (/speckit-plan command)
├── data-model.md        # Phase 1 output (/speckit-plan command)
├── quickstart.md        # Phase 1 output (/speckit-plan command)
├── contracts/
│   └── sidebar-ui.md    # Phase 1 output (/speckit-plan command)
└── tasks.md             # Phase 2 output (/speckit-tasks command - NOT created by /speckit-plan)
```

### Source Code (repository root)

```text
src/
├── App.tsx                          # Own sidebarTab state, reset on user change, switch on direct chat & `/` shortcut
├── components/
│   └── layout/
│       └── Sidebar.tsx              # Two-tab switcher, remove horizontal contact strip, vertical Contacts tabpanel + Add Contact form
└── lib/
    ├── ui-polish.ts                 # Add sortContactsForSidebar(contacts, onlineUserIds)
    └── ui-polish.test.ts            # Unit tests for sortContactsForSidebar

e2e/
└── tests/
    ├── helpers.ts                   # Update comment referencing legacy contacts strip
    └── sidebar-contacts.spec.ts     # E2E coverage for tabs, vertical list, overflow, sorting, add contact, direct chat, badges, `/` shortcut
```

**Structure Decision**: Keep the existing single-repo Tauri + React WebView layout intact. All changes stay within the WebView presentation layer (`src/`) and frontend test suites (`src/lib/ui-polish.test.ts`, `e2e/tests/`), following the module boundaries in `AGENTS.md` without touching `src-tauri/` or `supabase/`.

## Complexity Tracking

No Constitution violations or complexity justifications required.
