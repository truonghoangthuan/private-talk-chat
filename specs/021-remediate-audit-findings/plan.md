# Implementation Plan: Audit Remediation — Security, Reliability, Privacy & Repo Hygiene

**Branch**: `021-remediate-audit-findings` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/021-remediate-audit-findings/spec.md`

---

## Summary

Remediate all 20 reported security, reliability, privacy, scalability, build-gate, and repository-hygiene findings (`FR-001` through `FR-021`) across the Zahoo desktop client (`src/`, `src-tauri/`), Supabase database (`supabase/migrations/0016_audit_remediation_hardening_v2.sql`), Windows NSIS installer (`src-tauri/windows/nsis-hooks.nsh`), and GitHub Actions release pipeline (`.github/workflows/release.yml`) with **zero new npm or Cargo dependencies**:

1. **Tamper-Proof Storage, CI, Key Agreement & Server Controls (`US1` / `FR-001`..`FR-006`)**: Enforce canonical `<conversation_id>/<message_id>.enc` paths in `public.messages` (`CHECK`), `storage.objects` `chat-media` regex guards, `supabase/storage.rs`, and expiry sweeps; eliminate PowerShell `${{ ... }}` interpolation in `.github/workflows/release.yml` and isolate `PRIVATE_TALK_UPDATER_SIGNING_KEY`; enforce `x25519_dalek::SharedSecret::was_contributory()` on group epoch key wrap/unwrap; drop obsolete direct `INSERT` policies on `conversation_members`/`conversation_member_keys` and upsert on conflict in `add_group_member_with_keys`; harden `messages_update_sender` and add an immutable-columns `BEFORE UPDATE` trigger; lock down `is_blocked_between`, `is_conversation_member`, and `is_direct_conversation_blocked` against `anon` and third-party probes.
2. **Session Refresh, Safe URL Edits, Unicode Search & Concurrent Rekeying (`US2` / `FR-007`..`FR-010`)**: Consolidate all refresh flows into `AppState::refresh_session_tokens_coordinated` with user-scoped fail-closed clearing (`clear_session_fail_closed_for_user`) and lock-state guards; preserve exact raw validated URLs in `fetch_link_preview_safe` and verify edit preview binding before encryption; map Unicode lowercase expansion offsets cleanly in `build_snippet`; match full 4-field wrapped epoch bundle bytes in `ensure_group_rekeyed_for_send`.
3. **Disappearing Integrity, Realtime Reliability & Privacy Shield (`US3` / `FR-011`..`FR-014`)**: Enforce fail-closed expiration + conversation ownership across polls, reactions, pins, summaries, search, single-message fetches, and `LocalLoopbackStore`; track realtime presence by `(user_id, phx_ref)`, refresh locked WS tokens proactively and reconnect on error frames, and evict disappearing messages by `message_id` when `DELETE` lacks `conversation_id`; emit canonical `{ items }` on group leave/kick `outbox:updated` and route `"unauthenticated"` lock events to `<AuthScreen />`; portal the focus-loss privacy blur at `fixed inset-0 z-[200]` above `<Titlebar />` and all modals/portals, hide titlebar unread badges, close floating popovers, and fail-close `PinnedMessagesView` (with safe file cards).
4. **Large-Group Completeness, Outbox Safety & Windows Upgrade (`US4` / `FR-015`..`FR-017`)**: Paginate all PostgREST multi-row reads via `Range` (`1000`-row pages) and batch `list_contacts` through `get_profiles_by_ids`; reconcile cancellations before every outbox item send and persist delivery removals immediately per item; remove nonexistent `Bloop.exe` `taskkill` and clean/migrate legacy `Bloop` installs, shortcuts, and `Run` auto-start entries during NSIS upgrade while preserving `%LOCALAPPDATA%\PrivateTalk`.
5. **Release Gates & Repository Hygiene (`US5` / `FR-018`..`FR-020`)**: Add `npm test` to `release.yml`, type-check `e2e/` and `scripts/` via `tsconfig.tools.json`, expand `supabase/tests/rls_security_tests.sql` across migrations `0002`–`0016` and all adversarial vectors, replace `readFileSync`/tautological frontend tests with mounted behavioral tests, untrack ~47 MB of `.agents/` + `.pr-screenshots/`, remove verified dead symbols and stale `"realtime:message_seen"` listener, consolidate duplicated Rust HTTP/atomic-write/epoch-key/system-notice boilerplate, split oversized modules, remove redundant `playwright` devDep, narrow `tokio` features + `[lib] crate-type = ["rlib"]`, and delete 15 unreferenced icons.

---

## Technical Context

**Language/Version**: TypeScript `^5.7.2` (`strict: true`, `noUnusedLocals`, `noUnusedParameters`), React `^19.0.0`, Vite `^6` (via `@vitejs/plugin-react ^4.3.4`), Rust edition `2021` (Tauri v2), PostgreSQL PL/pgSQL (`supabase/migrations/`)

**Primary Dependencies**:
- Frontend (`package.json`): `react@^19.0.0`, `react-dom@^19.0.0`, `@tauri-apps/api@^2.2.0`, `@tauri-apps/plugin-dialog@^2.8.4`, `lucide-react@^0.475.0`, `tailwindcss@^4.0.0`, `vitest@^3.0.0`, `@playwright/test@^1.65.1` (**removing redundant `playwright` devDependency; 0 new packages**)
- Backend (`src-tauri/Cargo.toml`): `tauri` (`2`, `tray-icon`), `tokio` (narrowed from `["full"]` to `["rt-multi-thread", "macros", "sync", "time", "net"]`, plus `io-util` in `[dev-dependencies]`), `tokio-tungstenite` (`0.24`), `reqwest` (`0.12`), `chacha20poly1305` (`0.10`), `x25519-dalek` (`2`), `ed25519-dalek` (`2`), `argon2` (`0.5`), `hkdf` (`0.12`), `zeroize` (`1`), `windows` (`0.58`), `lru` (`0.12`) (**0 new crates**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0001`–`0016`) + `chat-media` / `avatars` buckets
- Local Windows: Windows DPAPI (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`, nicknames, emoji prefs) + `preferences.json` (strictly preserved across `Bloop` -> `Zahoo` upgrade)
- In-Memory: `DecryptedMediaCache`, `MediaDescriptorCache`, `SearchIndex`, `ConversationSummaryCache`, `ConversationViewCache`

**Testing**:
- Frontend: `npm run build` (`tsc --noEmit && tsc -p tsconfig.tools.json --noEmit && vite build`), `npm test` (`vitest run`)
- Backend: `cargo test --manifest-path src-tauri/Cargo.toml`
- Database RLS/RPC: `./scripts/test-rls.ps1` (`supabase/tests/rls_security_tests.sql`)

**Target Platform**: Windows 10 (1903+) & Windows 11 64-bit desktop (`x86_64-pc-windows-msvc`, WebView2, NSIS)

**Project Type**: Tauri v2 desktop application (React 19 WebView UI + Rust crypto/platform/Supabase core + PostgreSQL RLS backend)

**Performance Goals**:
- Lossless retrieval across 50–100 member groups (`>1,000` rows per batch) via 1,000-row `Range` pagination
- Non-blocking single-flight token refresh and immediate per-item outbox commit without duplicate sends
- Zero search mutex poisoning or UI white-screen crashes

**Constraints**:
- Zero server plaintext, zero private/epoch keys over IPC, RAM-only decrypted attachments (`privatetalk-media://` with `Cache-Control: no-store`), fail-closed verification, zero secret leakage in logs/errors
- Full-viewport focus-loss privacy blur covering `<Titlebar />`, modals, drawers, and `document.body` portals
- Zero new third-party dependencies

**Scale/Scope**: 1 new SQL migration (`0016`), 1 updated RLS test suite, 1 updated GitHub Actions workflow, 1 updated NSIS hook script, ~20 Rust modules (consolidated + split), ~25 TypeScript/React modules + behavioral test suites, and removal of ~47 MB tracked non-product bloat + 15 unused icons.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Hardens `storage.objects` policies, `messages` UPDATE RLS/immutability trigger, `SECURITY DEFINER` helper `REVOKE`/`GRANT` & `auth.uid()` checks, CI secret isolation, and full-viewport `z-[200]` focus-loss blur across portals. |
| **II. Mandatory End-to-End Message Encryption** | PASS | Adds `was_contributory()` rejection of low-order X25519 keys, enforces exact 4-field wrapped-bundle matching on same-user concurrent rekeying, and preserves authenticated `LinkPreviewDto.url` and `expires_at` envelope bindings. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Coordinated refresh never resurrects live private keys over locked/cleared `session.dpapi`; NSIS upgrade migrates `Bloop` -> `Zahoo` cleanly while keeping `%LOCALAPPDATA%\PrivateTalk` DPAPI storage untouched. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Rejects expired disappearing messages (`expires_at <= now()`), cross-conversation single-message fetches, tampered/removed/expired pins in `PinnedMessagesView`, non-canonical storage paths, and unauthenticated lock-screen traps—all without logging secrets. |
| **V. Test-First Verification & Security Gates** | PASS | Adds negative/adversarial Rust tests, expands `supabase/tests/rls_security_tests.sql` to `0016`, adds `npm test` to `.github/workflows/release.yml`, type-checks `e2e/`/`scripts/`, and replaces `readFileSync`/tautological frontend tests with mounted behavioral tests. |
| **Windows Constraints & Dependency Hygiene** | PASS | Removes redundant `playwright` devDep, narrows `tokio` from `full`, narrows `[lib] crate-type` to `["rlib"]`, deletes 15 unused icons, and untracks ~47 MB of `.agents/` + `.pr-screenshots/`. **0 new dependencies**. |

**Gate Result**: **PASS** (zero violations; Complexity Tracking omitted).

---

## Project Structure

### Documentation (this feature)

```text
specs/021-remediate-audit-findings/
├── plan.md                                             # This file (/speckit-plan output)
├── research.md                                         # Phase 0 architectural & root-cause decisions (20 findings)
├── data-model.md                                       # Phase 1 SQL constraints, Rust state machines & UI/NSIS models
├── quickstart.md                                       # Phase 1 automated & E2E validation guide
├── contracts/
│   ├── supabase-security-and-rpc-contract.md           # Migration 0016, helper lockdown, PostgREST pagination & loopback parity
│   └── tauri-ipc-and-ui-contract.md                    # Event payloads, privacy shield layering, pinned cards, CI & NSIS hooks
├── checklists/
│   └── requirements.md                                 # Spec quality checklist (passing)
└── tasks.md                                            # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
.gitignore                                              # Ignore .agents/, .pr-screenshots/, .codegraph/ (+ git rm -r --cached)
.github/workflows/
└── release.yml                                         # Env-only inputs, signing-key isolation, npm test gate
package.json                                            # Remove redundant playwright; build runs tsc + tsconfig.tools.json
tsconfig.json                                           # App src/ strict config (unchanged)
tsconfig.tools.json                                     # New: type-check e2e/, scripts/harness-main.tsx, vite/playwright configs
scripts/
└── screenshot-component.mjs                            # Import chromium from @playwright/test

supabase/
├── migrations/
│   └── 0016_audit_remediation_hardening_v2.sql         # FR-001, FR-004, FR-005, FR-006 hardening + removal GUC updates
└── tests/
    └── rls_security_tests.sql                          # Expand coverage to 0002, 0008, 0010..0016 + adversarial FR-001/004/005/006

src-tauri/
├── Cargo.toml                                          # crate-type=["rlib"]; tokio minimal features + dev io-util
├── icons/                                              # Retain icon.ico & icon.png; delete 15 unreferenced icons
├── windows/
│   └── nsis-hooks.nsh                                  # Remove Bloop.exe kill; clean Bloop install/shortcuts + migrate Run keys
├── tests/                                              # Adversarial negative tests (X25519 low-order, storage paths, refresh races, snippet, rekey, expiry, presence, pagination, outbox)
└── src/
    ├── crypto/
    │   └── keys.rs                                     # was_contributory() check on wrap/unwrap
    ├── platform/
    │   ├── mod.rs                                      # Shared write_bytes_atomically helper
    │   ├── dpapi.rs                                    # Shared protect_and_save_json helper (dedup 3 sites)
    │   └── preferences.rs                              # Reuse write_bytes_atomically
    ├── state/
    │   ├── mod.rs                                      # ConversationSummaryCache::remove_by_message_id
    │   ├── media_cache.rs                              # DecryptedMediaCache & MediaDescriptorCache::remove_by_message_id
    │   └── search_index.rs                             # Unicode-safe build_snippet; SearchIndex::remove_by_message_id; upsert_dto expiry filter
    ├── supabase/
    │   ├── storage.rs                                  # validate_storage_object_path & canonical path enforcement
    │   ├── realtime.rs                                 # phx_ref presence map, locked token_provider refresh & error reconnect
    │   └── postgrest/
    │       ├── mod.rs                                  # Shared postgrest_request & Range-based postgrest_get_paginated
    │       ├── conversations.rs                        # Paginated queries + loopback add_group_member_with_keys upsert
    │       ├── profiles.rs                             # Paginated list_contacts + batched get_profiles_by_ids
    │       └── messages/                               # Split 2,145-line postgrest/messages.rs by domain + paginated reads/reactions/votes + loopback expiry/edit guards
    └── commands/
        ├── mod.rs                                      # Coordinated refresh_session_tokens_coordinated + lock/user-switch guards
        ├── auth/                                       # Split 1,591-line auth.rs; remove try_refresh_restored_session; user-scoped clear_session_fail_closed_for_user
        ├── outbox.rs                                   # pub(crate) emit_outbox_updated; per-item cancellation reconcile + immediate delivery persist
        ├── realtime.rs                                 # Shared token_provider guards, emit_outbox_updated, message_id-only DELETE eviction, canonical expiry path checks
        ├── conversations/                              # Split 2,950-line conversations.rs; shared epoch helpers; reuse system-notice helpers; remove conversation_rename_group_core; fix expiry & outbox emit
        └── messages/                                   # Split 3,449-line messages/mod.rs; shared epoch/expiry helpers; FR-001/008/010/011 fixes across mod/media/pins/reactions/polls/search/link_preview

src/
├── lib/
│   ├── tauri-client.ts                                 # Remove dead onMessageSeen & pickAttachmentFile; add realtime:message_deleted listener
│   ├── types.ts                                        # Prune 12 verified dead types
│   ├── timeline.ts                                     # Add getPinnedMessageBlockReason; prune dead exports
│   ├── composer.ts, emoji-catalog.ts, reactions.ts, search-filters.ts, preferences.ts, formatting.ts, window-focus.ts, conversations.ts # Prune verified dead exports/types
│   ├── ui-polish.test.ts                               # Remove readFileSync source-string assertions (L3666-3808)
│   └── performance-ui.test.tsx                         # Replace readFileSync & tautological assertions with behavioral tests
├── hooks/
│   ├── useConversationMessages.ts + split helpers      # Array.isArray guard on outbox:updated; handle realtime:message_deleted; modularize
│   ├── useConversationMessages.test.ts                 # Mounted hook tests (outbox {} guard, message_deleted eviction)
│   └── useRealtimeEvents.test.ts                       # Mounted hook event dispatch tests
├── components/
│   ├── layout/
│   │   ├── Titlebar.tsx                                # Hide unread badge when !isWindowFocused
│   │   ├── Sidebar.tsx (+ extracted subcomponents)     # Close context menu on focus loss; split 1,487-line module
│   │   └── UserStatusDock.tsx                          # Close status popover on focus loss
│   ├── chat/
│   │   ├── MessageBubble.tsx (+ subcomponents)         # Close reaction picker & context menu on focus loss; split 1,494-line module
│   │   ├── MessageComposer.tsx (+ subcomponents)       # Close emoji/quick-send popovers on focus loss; split 1,414-line module
│   │   ├── VaultInspector.tsx (+ subcomponents)        # Close quick-send picker on focus loss; split 1,262-line module
│   │   ├── PinnedMessageBanner.tsx                     # Enforce getPinnedMessageBlockReason (incl. expired)
│   │   ├── PinnedMessagesView.tsx                      # Fail-closed blocked pins + safe file card (never MediaViewer for kind === "file")
│   │   ├── MessageTimeline.test.tsx                    # Replace tautological test (L485-489) with behavioral test
│   │   ├── VaultInspector.test.tsx                     # Replace typeof-function tautology (L305-311) with mounted test
│   │   └── PinnedMessagesView.test.tsx                 # New: fail-closed unverified/removed/expired & file card tests
│   ├── common/
│   │   ├── ContextMenu.tsx                             # Auto-close on !isWindowFocused
│   │   └── UserProfileCard.tsx                         # Auto-close on !isWindowFocused
│   └── modals/
│       └── ProfileModal.tsx (+ subcomponents)          # Auto-close emoji picker on focus loss; split 1,099-line module
└── App.tsx (+ extracted hooks/overlays)                # Portaled z-[200] privacy shield, data-window-blurred, auth/lock status routing, split 2,372-line module
```

**Structure Decision**: Keep the existing Tauri v2 (`src/` + `src-tauri/` + `supabase/`) layered architecture intact, introducing only one new SQL migration (`0016`), `tsconfig.tools.json`, focused submodule splits within oversized files, and adversarial/behavioral test coverage—with zero new external dependencies.

---

## Implementation Workstreams (Mapping to FR-001..FR-020)

- **Workstream A (SQL & Pipeline Security — `FR-001`, `FR-002`, `FR-004`, `FR-005`, `FR-006`)**: Author `supabase/migrations/0016_audit_remediation_hardening_v2.sql`, harden `.github/workflows/release.yml`, add Rust pre-flight storage path validation (`storage.rs` + callers), and update `LocalLoopbackStore` parity.
- **Workstream B (Crypto, Rekey & Session Concurrency — `FR-003`, `FR-007`, `FR-008`, `FR-010`, `FR-016`)**: Add `was_contributory()` in `keys.rs`, unify `AppState::refresh_session_tokens_coordinated` & `clear_session_fail_closed_for_user`, fix `fetch_link_preview_safe` + edit validation, fix `ensure_group_rekeyed_for_send` 4-field bundle match, and harden `outbox_flush_inner` cancellation reconciliation + per-item persistence.
- **Workstream C (Disappearing Integrity, Search, Realtime & Scale — `FR-009`, `FR-011`, `FR-012`, `FR-015`)**: Fix `build_snippet` Unicode offset mapping, enforce fail-closed disappearing expiration + conversation ownership across all paths, upgrade `RealtimeManager` `phx_ref` presence + locked WS token refresh/error reconnect + `message_id`-only DELETE eviction, and add `postgrest_get_paginated` + batched `list_contacts`.
- **Workstream D (UI Privacy, Routing & Windows Upgrade — `FR-013`, `FR-014`, `FR-017`)**: Fix `emit_outbox_updated` payloads and `"unauthenticated"` lock routing, portal full-viewport privacy blur (`z-[200]`) + close popovers + hide titlebar unread badge, enforce fail-closed `PinnedMessagesView` + file cards, and update `src-tauri/windows/nsis-hooks.nsh` for clean `Bloop` -> `Zahoo` upgrades.
- **Workstream E (Gates, Tests, Deduplication, Splits & Cleanup — `FR-018`, `FR-019`, `FR-020`)**: Add `npm test` to `release.yml`, add `tsconfig.tools.json`, expand `rls_security_tests.sql`, replace raw-source/tautological tests with mounted behavioral tests, untrack `.agents/` + `.pr-screenshots/`, prune dead exports/15 unused icons/`playwright` devDep, narrow `tokio` + `[lib] crate-type`, consolidate Rust helpers, and split oversized modules cleanly.
