# Implementation Plan: Audit Remediation & Quality Hardening

**Branch**: `010-fix-audit-findings` | **Date**: 2026-11-27 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/010-fix-audit-findings/spec.md`

## Summary

Remediate all 16 audit findings across Bloop's Windows Tauri/Rust backend, Supabase PostgreSQL schema/RLS/RPCs, and React/TypeScript WebView UI using minimal, targeted changes with zero new third-party dependencies:
- **Privacy & Session Lifecycle (FR-001–003, FR-015)**: Dispatch sealed desktop notifications while Quick-Locked without decrypting payloads; sync per-user muted lists to Rust on login/restore/unlock; refresh expired JWTs on unlock and preserve `avatar_url` in offline cached profile fallbacks; unify lock/logout UI purge, standardize `extractErrorMessage`, eliminate stale version fallback, and delete dead code.
- **Contact Consent & Fail-Closed Blocking (FR-005, FR-006)**: Introduce `contact_requests` and `blocked_users` tables + `SECURITY DEFINER` RPCs while preserving `contacts` as accepted mutual contacts; enforce blocks fail-closed across contact requests, DM creation, and group member addition.
- **Reliability & Scale (FR-004, FR-007–010, FR-016)**: Fix misleading offline copy; clear manual unread markers across every navigation path; guard and surface errors in Group Settings; add single-RPC `mark_conversation_read_up_to` (>100 unread) and `get_latest_messages_for_user` (batched previews); batch group member credential fetches with `get_profiles_cached`; lift pinned ordering state to `App.tsx`; apply native CSS `content-visibility: auto` for 300+ message scrolling; surface pending group key rotation in Vault Inspector.
- **Timeline, Inspector & Modal Ergonomics (FR-011–014)**: Convert reaction picker to non-shifting outside-click/`Escape` popover; show `"Edited"` on all burst positions; apply 24-hour clock to seen tooltips and pinned messages; add expand toggle for >12 shared media items; add dialog ARIA semantics to `KeyboardShortcutsModal` and replace competing modal booleans with a single non-stacking `activeModal` state.

## Technical Context

**Language/Version**: Rust (Edition 2021, Cargo crate `private-talk` v0.5.0) + TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`) + PostgreSQL 15+ (Supabase SQL migrations)

**Primary Dependencies**: Tauri 2 (`tray-icon`, `tauri-plugin-dialog`, `tauri-plugin-notification`), Tokio, `reqwest`, `tokio-tungstenite`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2`, `hkdf`, `zeroize`, `windows` 0.58; React 19, Vite, Tailwind CSS v4, Lucide icons. Zero new dependencies added.

**Storage**: Supabase PostgreSQL (RLS + `SECURITY DEFINER` RPCs) + Supabase Storage (`avatars`, `chat-media`); Windows DPAPI (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`); local `preferences.json`; in-memory `DecryptedMediaCache` / `ProfileCache` / `AvatarCache`; WebView `localStorage` for non-secret UI prefs.

**Testing**: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + negative security tests via `LocalLoopbackStore` and mock HTTP), `npm test` (`vitest run`), `npm run build` (`tsc && vite build`).

**Target Platform**: Windows 10/11 Desktop (WebView2 / Chromium evergreen + Win32 DPAPI/tray/taskbar/notifications).

**Project Type**: Desktop E2EE chat application (Tauri 2 Rust core + React WebView frontend + Supabase SQL backend).

**Performance Goals**: Clear 250+ unread messages in <1s (1 RPC, 0 ciphertexts downloaded); refresh 50-conversation sidebar and create/rotate 50-member group in <2s (batched RPC/profile queries); smooth 60fps scrolling across 300+ loaded messages.

**Constraints**: Zero server plaintext; no private/epoch keys over IPC; no unencrypted temp files; fail-closed AEAD/Ed25519/RLS/block enforcement; zero-leakage logs/errors; offline-tolerant Quick-Lock unlock; backward compatibility for existing mutual contacts.

**Scale/Scope**: Up to 100 members per group, 50+ concurrent conversations per user, 300+ loaded messages per conversation, 16 audit remediation items across 1 SQL migration, ~8 Rust files, and ~14 TypeScript/CSS files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Pre-Design Status | Post-Design Status | Verification Notes |
| --- | --- | --- | --- |
| **I. Security-First Architecture** | PASS | PASS | Contact requests & blocks enforced server-side via `SECURITY DEFINER` RPCs and RLS; legacy `add_mutual_contact` dropped; locked sessions never decrypt payloads or expose plaintext. |
| **II. Mandatory E2EE** | PASS | PASS | `get_latest_messages_for_user` returns ciphertext rows decrypted locally; `mark_conversation_read_up_to` touches only metadata IDs/timestamps; no crypto algorithm changes. |
| **III. Windows-Native Data Protection & Isolation** | PASS | PASS | DPAPI session stores `muted_conversation_ids` and `avatar_path`, refreshed JWTs persisted atomically under `session_file_lock`; private keys remain zeroized while locked; no temp files introduced. |
| **IV. Zero-Leakage Observability & Fail-Closed** | PASS | PASS | Locked alerts forced to sealed `"New encrypted message"`; `extractErrorMessage` standardized without secret leakage; blocked/unaccepted contacts and cross-conversation read receipts fail closed. |
| **V. Test-First Verification & Security Gates** | PASS | PASS | Dedicated negative/adversarial tests planned in `src-tauri/tests/` for locked notifications, expired/revoked unlock refresh, contact consent/block enforcement, and cross-conversation read watermarks, plus Vitest component/unit tests. |
| **Simplicity & Minimal Attack Surface** | PASS | PASS | Zero new npm or Cargo dependencies; reuses `get_profiles_cached`, `preferences_update`, `extractErrorMessage`, and native CSS `content-visibility: auto`; deletes dead code (`handleActivateMessagesTab`, duplicate purge blocks). |

## Project Structure

### Documentation (this feature)

```text
specs/010-fix-audit-findings/
├── plan.md                                  # Implementation plan (this file)
├── research.md                              # Phase 0 design decisions & rationale
├── data-model.md                            # Phase 1 entities, state machine & DTOs
├── quickstart.md                            # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                         # IPC command & event contract delta
│   └── supabase-schema-and-realtime.md      # SQL migration 0007, RLS, RPCs & Realtime
└── tasks.md                                 # Phase 2 output (/speckit-tasks - not created here)
```

### Source Code (repository root)

```text
supabase/
└── migrations/
    └── 0007_audit_remediation.sql           # contact_requests, blocked_users, RPCs, RLS updates, Realtime pub

src-tauri/
├── src/
│   ├── lib.rs                               # Register 5 new contact IPC commands
│   ├── commands/
│   │   ├── mod.rs                           # New contact DTOs, locked sealed notification branch, realtime token refresh
│   │   ├── auth.rs                          # cached_profile_dto avatar_url fix, unlock JWT refresh + offline fallback
│   │   ├── contacts.rs                      # Send/list/respond request, remove contact, block/unblock commands
│   │   ├── conversations.rs                 # Batched get_latest_messages_for_user + get_profiles_cached in group ops
│   │   └── messages.rs                      # rpc_mark_conversation_read_up_to + get_profiles_cached in post-leave rekey
│   └── supabase/
│       ├── mod.rs                           # ContactRequestRow, BlockedUserRow, LocalLoopbackStore fields
│       ├── postgrest.rs                     # Remote + LocalLoopbackStore RPC methods (contacts, read watermark, latest msgs)
│       └── realtime.rs                      # Subscribe contacts (*) and contact_requests (*)
└── tests/
    ├── quick_lock_and_privacy_tests.rs      # Locked sealed notif policy, muted sync, expired/offline unlock avatar tests
    ├── contacts_security_tests.rs           # New: consent, simultaneous request, decline, remove, block/unblock fail-closed
    ├── unread_and_batch_tests.rs            # New: >100 unread watermark, cross-conv rejection, batched previews/group keys
    └── *.rs                                 # Update existing test helpers where instant contact_add now requires accept

src/
├── App.tsx                                  # Single activeModal state, lifted pinnedIds, muted sync, unified purge, offline copy, __APP_VERSION__
├── vite-env.d.ts                            # Ensure __APP_VERSION__ type declaration
├── styles/
│   └── globals.css                          # content-visibility: auto containment class for message rows
├── hooks/
│   └── useConversationMessages.ts           # Remove dead onActivateMessagesTab; wire resetOnLogout into purgeSessionUiState
├── lib/
│   ├── types.ts                             # ContactRequestResultDto, ContactRequestDto, BlockedUserDto, ContactRequestsOverviewDto
│   ├── tauri-client.ts                      # New contact IPC wrappers + updated contactAddByUsername return type
│   └── formatting.ts                        # Reusable 12h/24h time/date formatters for seen tooltips & pinned messages
└── components/
    ├── layout/
    │   └── Sidebar.tsx                      # Controlled pinnedIds prop, incoming/outgoing requests, remove/block/unblock UI, extractErrorMessage
    ├── chat/
    │   ├── MessageBubble.tsx                # Absolute non-shifting reaction picker w/ outside-click & Esc, always-show Edited, 24h seen tooltip
    │   ├── MessageTimeline.tsx              # Lightweight containment wrapper for smooth 300+ message scroll
    │   ├── PinnedMessagesView.tsx           # use24Hour prop formatting
    │   └── VaultInspector.tsx               # Shared media expand (>12), pass use24Hour, subtle needs_rekey indicator, memoized media filter
    └── modals/
        ├── AuthScreen.tsx                   # Standardize on extractErrorMessage
        ├── ProfileModal.tsx                 # Standardize on extractErrorMessage
        ├── GroupManageDrawer.tsx            # In-flight busy guard, catch + extractErrorMessage banner, reset state on conv/mode change
        ├── KeyboardShortcutsModal.tsx       # role="dialog", aria-modal="true", aria-labelledby, button type/aria-label
        └── QuickSwitcherModal.tsx           # Add aria-modal="true"

e2e/
└── mocks/
    └── tauri-core.ts                        # Update mock handlers for new contact commands & __APP_VERSION__

specs/001-private-talk-chat/contracts/       # Keep canonical root contracts updated during implementation per AGENTS.md checklist
├── tauri-ipc.md
└── supabase-schema-and-realtime.md
```

**Structure Decision**: Preserve Bloop's existing three-layer desktop architecture (`src/` pure presentation WebView, `src-tauri/` Rust core + security boundary, `supabase/migrations/` SQL/RLS/RPCs) without adding new projects, services, or packages.

## Complexity Tracking

No Constitution violations or architectural exceptions. All 16 remediation items fit cleanly within existing module boundaries and security invariants.
