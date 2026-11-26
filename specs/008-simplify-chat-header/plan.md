# Implementation Plan: Simplify Chat Header

**Branch**: `008-simplify-chat-header` | **Date**: 2026-11-26 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/008-simplify-chat-header/spec.md`

## Summary

Simplify the conversation header and message timeline by removing five UI elements from the React frontend: the channel fingerprint badge, the group header `• Epoch N` suffix, the in-timeline `Epoch N • Key rotated` divider, the compact message spacing toggle (always using standard comfortable spacing and ignoring any previously saved preference), and the export-to-`.txt` button. Delete the resulting dead frontend state, props, and helper functions while leaving all Rust cryptographic logic, group epoch rotation, Tauri IPC contracts, and remaining header controls untouched.

## Technical Context

**Language/Version**: TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`), React 19, Rust (Tauri v2 backend — unchanged)

**Primary Dependencies**: React 19, Tailwind CSS v4, Lucide React (`lucide-react`), Vite 6

**Storage**: `localStorage` for client UI preferences (`bloop:message-density` key stops being read/written); backend DPAPI/Supabase storage unchanged

**Testing**: Vitest 3 (`npm test`), TypeScript + Vite build (`npm run build`), Cargo test (`cargo test --manifest-path src-tauri/Cargo.toml`)

**Target Platform**: Windows desktop (Tauri v2 WebView)

**Project Type**: Desktop application (React WebView frontend + Rust Tauri backend)

**Performance Goals**: Zero regression in timeline rendering; slight reduction in DOM nodes and state updates per conversation view

**Constraints**: Pure frontend UI simplification; zero changes to cryptography, IPC boundaries, or fail-closed verification

**Scale/Scope**: 6 frontend source files and 3 frontend unit test files

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Pre-Design Status | Post-Design Status | Notes |
|-----------|-------------------|--------------------|-------|
| I. Security-First Architecture | PASS | PASS | Removing plaintext `.txt` export reduces unencrypted plaintext output surface. No security controls weakened. |
| II. Mandatory End-to-End Message Encryption | PASS | PASS | Underlying ChaCha20-Poly1305, Ed25519, channel fingerprinting, and group epoch key rotation remain untouched in `src-tauri/`. |
| III. Windows-Native Data Protection & Isolation | PASS | PASS | DPAPI session storage and in-RAM media cache untouched; eliminates browser-initiated plaintext `.txt` file download. |
| IV. Zero-Leakage Observability & Fail-Closed Behavior | PASS | PASS | `MessageBubble` fail-closed `verification_failed` banner and logging behavior remain intact. |
| V. Test-First Verification & Security Gates | PASS | PASS | Frontend Vitest unit tests updated/added for all removed and preserved UI behaviors; existing Rust security tests run to confirm zero regression. |
| Simplicity & Minimal Attack Surface | PASS | PASS | Net code deletion across `src/`; no new abstractions, dependencies, or IPC commands. |

## Project Structure

### Documentation (this feature)

```text
specs/008-simplify-chat-header/
├── plan.md                                 # This file (/speckit-plan command output)
├── research.md                             # Phase 0 output (/speckit-plan command)
├── data-model.md                           # Phase 1 output (/speckit-plan command)
├── quickstart.md                           # Phase 1 output (/speckit-plan command)
├── contracts/
│   └── ui-chat-header-contract.md          # Phase 1 output (/speckit-plan command)
└── tasks.md                                # Phase 2 output (/speckit-tasks command - NOT created by /speckit-plan)
```

### Source Code (repository root)

```text
src/
├── App.tsx                                 # Remove density state/effect, handleExportConversation, unused imports, and removed props
├── components/
│   └── chat/
│       ├── ChatHeader.tsx                  # Remove channel fingerprint badge, "• Epoch N" suffix, compact toggle button, export button, and unused props/imports
│       ├── ChatHeader.test.tsx             # Update assertions for removed buttons; add negative tests for fingerprint, epoch, compact, export
│       ├── MessageTimeline.tsx             # Remove density prop forwarding and epoch_divider render branch
│       ├── MessageTimeline.test.tsx        # Add test confirming no epoch divider renders across multi-epoch messages
│       └── MessageBubble.tsx               # Remove density prop and inline standard comfortable spacing classes
└── lib/
    ├── preferences.ts                      # Remove dead message density preference types, storage key, and helpers
    ├── timeline.ts                         # Remove TimelineEpochMarkerItem, epoch_divider emission, and dead .txt export helpers
    └── ui-polish.test.ts                   # Remove obsolete export/density tests; update buildTimelineItems multi-epoch test
```

**Structure Decision**: Existing Tauri desktop app layout (`src/` WebView frontend + `src-tauri/` Rust core). All changes stay strictly within `src/` because `008-simplify-chat-header` is a pure UI simplification that preserves all Rust backend, IPC, and database layers.

## Complexity Tracking

No constitution violations; no complexity exceptions required.
