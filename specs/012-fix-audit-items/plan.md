# Implementation Plan: Full-Repository Audit Remediation & Hardening

**Branch**: `012-fix-audit-items` | **Date**: 2026-11-28 | **Spec**: [spec.md](spec.md)  
**Input**: Feature specification from `/specs/012-fix-audit-items/spec.md`

---

## Summary

Remediate all 15 findings from the full-repository audit across PostgreSQL migrations/RLS, the Tauri v2 Rust core, the React 19 TypeScript frontend, and automated verification suites without introducing any new external dependencies:
- **Security & Atomicity (FR-001–FR-005)**: Commit recovery failure counters via status-returning RPCs (`fetch_recovery_backup`, `complete_account_recovery`); add atomic `change_account_password` and `add_group_member_with_keys` RPCs; enforce directional direct-chat blocking in RLS (`messages`, `storage.objects`, `message_reactions`) and `LocalLoopbackStore`; upgrade updater signing to `privatetalk-update-v2` covering URL, filename, and release notes SHA-256 plus official release origin pinning.
- **Realtime, Outbox & Timeline Correctness (FR-006–FR-010)**: Deliver `conversation_members` `DELETE` events via updated `conversation_members_select_member` RLS and emit `realtime:conversation_removed` while purging caches/outbox; add detached historical timeline mode with `"Jump to present"`; adopt composite `(created_at, id)` keyset pagination; add deduplicated exponential-backoff outbox retries (`2s`, `4s`, `8s`) plus queued reply/media kind metadata; centralize ephemeral cache clearing on login/register/recover/lock/logout, auto-flush outbox after recovery, and persist `Mentions Only` alert modes per user across sign-out/sign-in.
- **Performance & Scalability (FR-011–FR-012)**: Cap `SearchIndex` at 10,000 messages / 32 MiB via `lru::LruCache` with oldest-first zeroizing eviction; bound initial global search hydration to 200 recent messages/conversation without reaction/pin/seen fetches; batch historical epoch unlocking in reaction hydration; eliminate redundant round-trips in `message_remove_core`.
- **Verification & Hygiene (FR-014–FR-015)**: Repair and expand live `supabase/tests/rls_security_tests.sql`; add negative Rust/Vitest tests for every fix; delete dead helpers (`get_seen_receipts_for_message`), consolidate test-only duplicate wrappers (`auth_restore_session_core`, `handle_media_protocol`), deduplicate atomic file replacement, logout cleanup, and sidebar pin state, delete 35 unused mobile icons (`android/`, `ios/`), and split oversized backend files (`messages.rs`, `postgrest.rs`, `commands/mod.rs`) by domain responsibility.

---

## Technical Context

**Language/Version**: Rust (edition 2021, Tauri v2), TypeScript 5.7 (`strict: true`), React 19, PostgreSQL 15+ (Supabase migrations)  
**Primary Dependencies**: Existing workspace crates & packages only (`tauri`, `reqwest`, `tokio`, `tokio-tungstenite`, `futures-util`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2`, `hkdf`, `sha2`, `zeroize`, `lru`, `windows`, React 19, Tailwind CSS v4, Lucide icons) — **zero new dependencies**  
**Storage**: Supabase PostgreSQL + Storage (`avatars`, `chat-media`), Windows DPAPI (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`), local `preferences.json`, browser `localStorage` (non-sensitive UI preferences), strictly RAM-only `DecryptedMediaCache` & `SearchIndex`  
**Testing**: `cargo test --manifest-path src-tauri/Cargo.toml`, `npm test` (Vitest), `npm run build` (`tsc && vite build`), `./scripts/test-rls.ps1` (live PostgreSQL transactional RLS suite)  
**Target Platform**: Windows 10/11 Desktop (NSIS bundle, WebView2)  
**Project Type**: Desktop E2EE messaging application (Tauri v2 Rust backend + React WebView UI + Supabase SQL backend)  
**Performance Goals**: Initial global search on 10,000+ message accounts returns recent matches in `< 2s`; transient single-blip outbox recovery within `< 15s`; realtime group removal reflected in `< 2s`; single batched epoch unlock for multi-epoch reaction pages  
**Constraints**: Zero server plaintext; no private/epoch keys over IPC; no unencrypted decrypted media temp files; fail-closed verification everywhere; zero secret leakage in logs/errors; `SearchIndex` capped at 10,000 messages / 32 MiB; `DecryptedMediaCache` capped at 64 entries / 150 MiB; net source reduction `>= 200` lines + `>= 18` unused mobile icons removed; `0` new external dependencies  
**Scale/Scope**: Accounts with 10,000+ historical messages, up to 100-member groups across multiple epoch rotations, 15 audit remediation items across SQL, Rust, and React

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle | Status | Verification Notes |
|-----------|--------|--------------------|
| **I. Security-First Architecture** | PASS | Closes 4 critical security gaps (persistent recovery lockout, atomic password/key change, DM block RLS enforcement, v2 release manifest signing + origin pinning). Zero plaintext fallbacks or v1 signature downgrades introduced. |
| **II. Mandatory End-to-End Message Encryption** | PASS | All message, media, reply, and reaction encryption/signing primitives (`ChaCha20-Poly1305`, `Ed25519`, `X25519`, `Argon2id`/`HKDF`) preserved intact. Atomic group add enforces full `1..=current_epoch` key distribution fail-closed. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Private keys, tokens, epoch keys, and outbox payloads remain exclusively inside Windows DPAPI (`session.dpapi`) and zeroized RAM caches. `preferences.json` stores only non-sensitive settings (`notification_privacy`, `conversation_alert_modes_by_user`) using a single shared Win32 `MoveFileExW` atomic replace helper. `PRIVATE_TALK_PROFILE` isolation preserved. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Recovery RPC status responses never disclose whether a username exists vs wrong key; `SearchIndex` wraps all decrypted text/filenames in `Zeroizing<String>` and clears on eviction, lock, and logout; updater rejects tampered manifest fields before download; DM blocks reject fail-closed at RLS and loopback layers. |
| **V. Test-First Verification & Security Gates** | PASS | Live transactional `rls_security_tests.sql` repaired and extended; dedicated negative/adversarial tests specified for recovery lockout, password atomicity, DM block enforcement, updater v2 tampering, group add rollback, realtime removal purge, cache isolation, search cap eviction, composite cursor, and outbox backoff. |
| **Windows Constraints & Dependency Hygiene** | PASS | Zero new Rust or npm dependencies; 35 unused Android/iOS icon files removed; minimal attack surface via dead-code removal and responsibility-scoped module splits. |

Post-Phase 1 Re-Check: **PASS** — no Constitution violations or exceptions required.

---

## Project Structure

### Documentation (this feature)

```text
specs/012-fix-audit-items/
├── plan.md                                      # This file
├── research.md                                  # Phase 0 root-cause & decision log (all 15 items)
├── data-model.md                                # Phase 1 schema, Rust structs, UI state model
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── checklists/
│   └── requirements.md                          # Spec quality checklist
└── contracts/
    ├── tauri-ipc.md                             # Updated IPC commands, DTOs, events, updater v2
    └── supabase-schema-and-realtime.md          # Migration 0009 RPCs, RLS policies, index, RLS tests
```

### Source Code (repository root)

```text
supabase/
├── migrations/
│   └── 0009_audit_remediation_hardening.sql     # NEW: recovery status RPCs, atomic password & group add RPCs, DM block RLS, Realtime member DELETE RLS, composite index
└── tests/
    └── rls_security_tests.sql                   # UPDATED: consent contacts, DM blocks, recovery lockout, atomic RPCs

src-tauri/
├── icons/                                       # CLEANED: remove android/ (17 files) & ios/ (18 files)
├── src/
│   ├── lib.rs                                   # UPDATED: consolidate shared media protocol helper
│   ├── bin/sign_release.rs                      # UPDATED: uses v2 manifest signing & origin check
│   ├── updater/mod.rs                           # UPDATED: v2 canonical signing payload + official origin pinning
│   ├── platform/
│   │   ├── mod.rs                               # UPDATED: shared atomic_replace_file()
│   │   ├── dpapi.rs                             # UPDATED: OutboxEntry mime/kind, use shared atomic_replace_file
│   │   └── preferences.rs                       # UPDATED: conversation_alert_modes_by_user, use shared atomic_replace_file
│   ├── state/
│   │   └── search_index.rs                      # UPDATED: LruCache 10k / 32 MiB cap, zeroizing eviction, composite cursor
│   ├── supabase/
│   │   ├── auth.rs                              # UPDATED: remove unused client password rollback if superseded
│   │   ├── storage.rs                           # UPDATED: loopback DM block check on chat-media upload
│   │   └── postgrest/                           # SPLIT from 3,235-line postgrest.rs
│   │       ├── mod.rs                           # Shared helpers, DTOs, WrappedKeyRpcItem, re-exports
│   │       ├── profiles.rs                      # Profiles, key backups, atomic password RPC, status recovery RPCs, contacts/blocks
│   │       ├── conversations.rs                 # Conversations, atomic add_group_member_with_keys RPC, rotation
│   │       └── messages.rs                      # Composite cursor pagination, DM block loopback checks, reads/pins/reactions
│   └── commands/
│       ├── mod.rs                               # SLIMMED: AppState, clear_ephemeral_caches(), shared helpers, re-exports
│       ├── dto.rs                               # EXTRACTED: all IPC DTO structs/enums (+ OutboxItemDto mime/kind)
│       ├── preferences.rs                       # EXTRACTED: preferences_get/update + user alert-mode persistence + mention helpers
│       ├── realtime.rs                          # EXTRACTED: connect_realtime_for_session + conversation_removed & outbox purge
│       ├── auth.rs                              # UPDATED: atomic password change, cache clear on login/reg/recover, recovery outbox flush, drop auth_restore_session_core
│       ├── conversations.rs                     # UPDATED: fail-closed epoch wrap + atomic add RPC, purge outbox on leave
│       ├── outbox.rs                            # UPDATED: timed exponential backoff retry (2s/4s/8s), mime/kind metadata
│       └── messages/                            # SPLIT from 3,153-line messages.rs
│           ├── mod.rs                           # Core send/edit/remove (fast wiped DTO), composite list, load_initial, forward (drop dead get_seen_receipts_for_message)
│           ├── media.rs                         # Attachment MIME/kind/executable helpers, load_verified_media_bytes, save/copy
│           ├── pins.rs                          # Pin/unpin/list_pinned & resolve_pinned_map
│           ├── reactions.rs                     # Batched preload_conversation_epochs reaction hydration & toggle
│           └── search.rs                        # Bounded 200-msg/conv global hydration, lightweight envelope indexing
└── tests/
    ├── auth_refresh_tests.rs                    # UPDATED: migrate off auth_restore_session_core
    ├── conversation_creation_tests.rs           # UPDATED: migrate off auth_restore_session_core
    ├── group_epoch_rotation_tests.rs            # UPDATED: migrate off auth_restore_session_core & shared media helper
    ├── crypto_negative_tests.rs                 # UPDATED: shared media protocol helper
    ├── media_cache_tests.rs                     # UPDATED: shared media protocol helper
    ├── quick_lock_and_privacy_tests.rs          # UPDATED: shared media protocol helper
    ├── updater_security_tests.rs                # UPDATED: v2 payload tamper & off-origin negative tests
    ├── vault_expansion_security.rs              # UPDATED: shared media helper + recovery lockout, atomic password, outbox backoff, cache clear tests
    └── audit_remediation_012_tests.rs           # NEW: focused integration & negative tests for FR-001–FR-012

src/
├── App.tsx                                      # UPDATED: alert-mode persistence, realtime:conversation_removed handling, shared sign-out handler
├── lib/
│   ├── types.ts                                 # UPDATED: OutboxItemDto attachment_mime_type / attachment_kind
│   ├── tauri-client.ts                          # UPDATED: messageList beforeId, onConversationRemoved listener
│   └── preferences.ts                           # UPDATED: load/save/reconcileConversationAlertModes
├── hooks/
│   ├── useConversationMessages.ts               # UPDATED: isViewingHistorical + jumpToPresent, composite cursor, queued reply preview & attachment kind
│   └── useRealtimeEvents.ts                     # UPDATED: historical-mode guard on message_upsert, onConversationRemoved handler
└── components/
    ├── chat/
    │   ├── MessageTimeline.tsx                  # UPDATED: "Jump to present" historical mode banner/button
    │   └── MessageTimeline.test.tsx             # UPDATED: historical continuity & jump-to-present tests
    └── layout/
        ├── Sidebar.tsx                          # UPDATED: remove duplicate localPinnedIds state
        └── Sidebar.test.tsx                     # UPDATED: controlled pinnedConversationIds assertions
```

**Structure Decision**: Keep the existing two-tier Tauri v2 layout (`src/` WebView UI + `src-tauri/` Rust core + `supabase/` SQL migrations) and split only the three oversized backend modules (`commands/messages.rs`, `supabase/postgrest.rs`, `commands/mod.rs`) into cohesive directory modules that re-export existing public items so imports remain clean and diffs stay surgical.

---

## Implementation Sequencing (for `/speckit-tasks`)

1. **Wave 1 — SQL Migration & RLS Verification (`FR-001`, `FR-002`, `FR-003`, `FR-005`, `FR-006`, `FR-008`, `FR-014`)**:
   - Author `supabase/migrations/0009_audit_remediation_hardening.sql` and repair/expand `supabase/tests/rls_security_tests.sql`.
2. **Wave 2 — Backend Module Splits & Shared Platform Hygiene (`FR-015`)**:
   - Extract `platform::atomic_replace_file`, split `supabase/postgrest/` and `commands/messages/` and `commands/{dto,preferences,realtime}`, remove dead `get_seen_receipts_for_message`, consolidate `auth_restore_session_core` and `handle_media_protocol`, delete `src-tauri/icons/{android,ios}`.
3. **Wave 3 — Core Rust Security & Correctness Fixes (`FR-001`–`FR-006`, `FR-008`–`FR-012`)**:
   - Wire status-returning recovery RPCs, atomic password change, atomic group member add, DM block loopback checks, updater v2 signing + origin pinning, realtime `conversation_removed` + outbox purge, composite keyset pagination, outbox backoff retries + attachment metadata, `clear_ephemeral_caches()` + recovery outbox flush + persisted user alert modes, bounded `SearchIndex` + fast global search, batched reaction epoch unlock, and fast wiped `message_remove_core`.
4. **Wave 4 — Frontend UI & Hooks (`FR-006`, `FR-007`, `FR-008`, `FR-009`, `FR-010`, `FR-015`)**:
   - Update `types.ts`, `tauri-client.ts`, `preferences.ts`, `useConversationMessages.ts`, `useRealtimeEvents.ts`, `MessageTimeline.tsx`, `Sidebar.tsx`, and `App.tsx`.
5. **Wave 5 — Contract Docs & Adversarial Verification (`FR-013`, `FR-014`, `SC-001`–`SC-008`)**:
   - Sync `specs/001-private-talk-chat/contracts/{tauri-ipc,supabase-schema-and-realtime}.md`, add negative tests in `src-tauri/tests/` and Vitest suites, and run `npm run build`, `npm test`, `cargo test`, and `./scripts/test-rls.ps1` (if live DB available).

---

## Complexity Tracking

No Constitution violations. Zero new external dependencies or architectural layers introduced.
