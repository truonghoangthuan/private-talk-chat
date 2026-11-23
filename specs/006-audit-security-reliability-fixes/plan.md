# Implementation Plan: Audit Security, Reliability & Lean Remediation

**Branch**: `006-audit-security-reliability-fixes` | **Date**: 2026-11-23 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/006-audit-security-reliability-fixes/spec.md`

## Summary

Remediate all 20 findings from the repository security, reliability, scalability, test-coverage, and lean audit across all four layers of Bloop:
1. **PostgreSQL / Supabase RLS & RPC Hardening** (`0004_security_reliability_remediation.sql`): Isolate `wrapped_priv_keys` and `kdf_salt` in owner-only `public.profile_key_backups`, lock down `remove_or_leave_group_member` against non-members/removed users, transition self-leave to atomic remaining-member post-leave rekey (`needs_rekey` + `rotate_group_epoch_key`), drop open `UPDATE`/`INSERT` policies on `public.conversations` in favor of narrow RPCs (`rename_group_conversation`, hardened `create_conversation_with_keys`), and add server-side `get_unread_counts()` to eliminate the 1,000-row read-receipt truncation bug.
2. **Rust Core Hardening, Async Media & Realtime Resilience** (`src-tauri/`): Remove the well-known zero-seed updater fallback key and gate runtime updater overrides to debug builds; split updater connect/manifest/per-chunk timeouts; fix `DecryptedMediaCache` 64-entry byte accounting; convert `privatetalk-media://` to async lazy on-demand fetch+decrypt with `MediaDescriptorCache`; add native Windows Save As (`message_save_attachment`) and WIC+Win32 clipboard copy (`message_copy_image`) without weakening CSP; fix concurrent DM key-cache poisoning, stale session writeback races, atomic DPAPI file writes, fail-open message edit, and missing-attachment verification; add `ProfileCache`/`AvatarCache` + batched profile/scoped read-receipt fetches; add Realtime exponential-backoff reconnect, JWT token push, `presence_state` hydration, and `realtime:room:<cid>` subscriptions; compute authentic 64-bit `SHA-256` identity/channel fingerprints in Rust.
3. **Frontend Fixes & Modular Cleanup** (`src/`): Fix `handleLoadEarlierMessages` cursor (`oldest.created_at`), clear all user state on sign-out, add conversation-switch cancellation guards, update sidebar state incrementally on message events, wire native Save As / Copy Image IPC, remove unused packages and dead code, deduplicate `localStorage` preference helpers, and split `ui-polish.ts` cleanly by domain.
4. **Verification Suite**: Add offline Rust unit/mock-HTTP/mock-WebSocket tests for every remediated boundary plus a dedicated runnable live-PostgreSQL RLS adversarial test suite (`supabase/tests/rls_security_tests.sql` + `scripts/test-rls.ps1`).

## Technical Context

**Language/Version**: Rust 1.85+ (edition 2021, Tauri v2 backend), TypeScript 5.7+ (`strict: true`, React 19 frontend), PostgreSQL 15 SQL (Supabase migrations)

**Primary Dependencies**:
- Backend: `tauri 2`, `tauri-plugin-dialog 2`, `tauri-plugin-notification 2`, `tokio 1`, `tokio-tungstenite 0.24`, `reqwest 0.12` (`json`, `rustls-tls`; dropping unused `multipart`), `chacha20poly1305 0.10`, `x25519-dalek 2`, `ed25519-dalek 2`, `argon2 0.5`, `hkdf 0.12`, `sha2 0.10`, `rand_core 0.6` (dropping unused `rand`), `zeroize 1`, `lru 0.12`, `windows 0.58` (adding `Win32_System_DataExchange`, `Win32_Graphics_Imaging`, `Win32_System_Ole` for native clipboard image copy — zero new external crates)
- Frontend: `react 19`, `react-dom 19`, `@tauri-apps/api 2.2`, `@tauri-apps/plugin-dialog 2.8`, `lucide-react`, `tailwindcss 4` (dropping unused `@radix-ui/react-avatar`, `@radix-ui/react-dialog`, `@radix-ui/react-tooltip`, `@tauri-apps/plugin-notification`)

**Storage**: Supabase PostgreSQL 15 with RLS (`profiles`, `profile_key_backups`, `contacts`, `conversations`, `conversation_members`, `conversation_member_keys`, `messages`, `message_reads`, `pinned_messages`), Supabase Storage (`avatars`, `chat-media`), local Windows DPAPI file (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`), and zeroized in-memory `DecryptedMediaCache` (64 entries / 150 MiB ceiling).

**Testing**: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + mock HTTP/WebSocket), `npm test` (Vitest), `npm run build` (`tsc` + Vite production build), plus `scripts/test-rls.ps1` executing `supabase/tests/rls_security_tests.sql` against local Supabase/PostgreSQL.

**Target Platform**: Windows 10 (1809+) / Windows 11 (64-bit) desktop (`x86_64-pc-windows-msvc`).

**Project Type**: Tauri v2 Windows desktop application (Rust core + React WebView UI + Supabase backend).

**Performance Goals**: Initial text timeline render for a 50-message chat with 10 attachments and 5 participants in <1s (>80% reduction in HTTP calls vs baseline); 0 redundant full sidebar reloads per sent message; <=10s automatic Realtime reconnect recovery.

**Constraints**: Zero server plaintext; zero cryptographic keys over Tauri IPC; zero unencrypted temporary attachment files; strict fail-closed verification; zero-leakage logs/errors; minimal permissions and CSP (`connect-src` stays closed to `privatetalk-media:`); zero new external runtime crates/packages.

**Scale/Scope**: Multi-user Supabase deployment (tens to hundreds of users, 10–50 conversations per user, groups up to 100 members, >1,500 read receipts per conversation, >64 attachment views per session, installers up to 100 MiB).

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-evaluated after Phase 1 design.*

| Principle | Pre-Design Gate | Post-Design Re-Check | Evidence / Enforcement |
|-----------|-----------------|----------------------|------------------------|
| **I. Security-First Architecture** | PASS | PASS | Closes all 6 critical authorization/trust holes (Findings #1–#6): `profile_key_backups` RLS, membership-verified group ops, post-leave remaining-member rekey, canonical server-computed `direct_pair_key`, removal of zero-seed updater fallback and release env overrides, authentic SHA-256 key fingerprints. |
| **II. Mandatory E2EE** | PASS | PASS | All message/media encryption stays strictly client-side in Rust (`ChaCha20-Poly1305` + `Ed25519` + `X25519`). Post-leave `needs_rekey` RLS prevents even modified clients from sending under stale pre-leave epoch keys. |
| **III. Windows-Native Data Protection & Isolation** | PASS | PASS | Atomic DPAPI session writes + post-logout mutation guard eliminate session resurrection/corruption. Native Save As writes directly from zeroized RAM to user-chosen path; native Win32 WIC+Clipboard copies images directly from RAM with zero unmanaged temp files and zero CSP weakening. |
| **IV. Zero-Leakage Observability & Fail-Closed** | PASS | PASS | `message_edit_core` fails closed on verification error; missing `media_object_path` fails closed; missing updater pubkey fails closed (`UPDATE_NOT_CONFIGURED`); logout scrubs all React plaintext/drafts/toasts and Rust caches. |
| **V. Test-First Verification & Security Gates** | PASS | PASS | Offline `cargo test` gains negative/adversarial tests for cache eviction, PostgREST query encoding, Realtime frames/reconnect, concurrent DM/rekey races, session logout race, and updater trust/timeouts; live SQL RLS adversarial suite tests migrations `0001`–`0004` directly against PostgreSQL. |
| **Dependency Hygiene & Minimal Attack Surface** | PASS | PASS | **Net -5 dependencies** (`@radix-ui/*` x3, `@tauri-apps/plugin-notification`, `rand`) and unused `reqwest` `multipart` feature removed; **0 new dependencies** added; ~330 lines of dead/duplicated code removed. |

**Gate Result**: ALL GATES PASS — zero violations, zero waivers required.

## Project Structure

### Documentation (this feature)

```text
specs/006-audit-security-reliability-fixes/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural decisions
├── data-model.md                                # Phase 1 schema, DTO, cache & state models
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # IPC additions, modifications, async media protocol
│   └── supabase-schema-and-realtime.md          # Migration 0004, RLS, RPCs, PostgREST & Realtime protocol
└── checklists/
    └── requirements.md                          # Spec quality validation checklist (16/16 pass)
```

### Source Code (repository root)

```text
supabase/
├── migrations/
│   ├── 0001_private_talk_schema.sql
│   ├── 0002_pinned_messages.sql
│   ├── 0003_fix_conversation_creation_rls.sql
│   └── 0004_security_reliability_remediation.sql   # NEW: key backups table, hardened RLS/RPCs, needs_rekey, get_unread_counts
└── tests/
    └── rls_security_tests.sql                      # NEW: adversarial multi-user PostgreSQL RLS test suite

scripts/
└── test-rls.ps1                                    # NEW: runner executing rls_security_tests.sql against local Supabase

src-tauri/
├── Cargo.toml                                      # Drop rand + reqwest multipart; enable Win32 clipboard/WIC features
├── src/
│   ├── lib.rs                                      # Async privatetalk-media:// protocol, register new commands, drop dead command
│   ├── crypto/
│   │   └── keys.rs                                 # Authentic SHA-256 identity & channel fingerprint helpers
│   ├── platform/
│   │   ├── mod.rs                                  # Export clipboard module
│   │   ├── clipboard.rs                            # NEW: #[cfg(windows)] WIC decode + Win32 CF_DIB/PNG clipboard copy
│   │   ├── dpapi.rs                                # Atomic temp-file + MoveFileExW session write
│   │   └── notifications.rs                        # Remove unused activate_conversation_window / NavigateConversationPayload
│   ├── state/
│   │   ├── mod.rs                                  # ProfileCache + AvatarCache
│   │   └── media_cache.rs                          # Fix lru.push() byte accounting + add MediaDescriptorCache
│   ├── supabase/
│   │   ├── mod.rs                                  # ProfileKeyBackupRow, LocalLoopbackStore parity (key_backups, needs_rekey)
│   │   ├── postgrest.rs                            # Z-format pagination, scoped reads, batched profiles, new RPCs, drop legacy fallback
│   │   └── realtime.rs                             # Backoff reconnect, token push, presence_state, room join/leave, drop record_typing
│   ├── commands/
│   │   ├── mod.rs                                  # Atomic mutate_session_for_user, cached profile/avatar helpers, single-RPC unread, drop dead cmd
│   │   ├── auth.rs                                 # Use profile_key_backups, identity_fingerprint, safe session update, clear all caches on logout
│   │   ├── contacts.rs                             # Use ProfileCache + AvatarCache
│   │   ├── conversations.rs                        # Concurrent DM guard, self-leave needs_rekey, channel_fingerprint, batched DTO builder
│   │   └── messages.rs                             # Lazy media loader, auto-rekey on send, fail-closed edit/missing-media, save/copy commands, active room cmd
│   └── updater/
│       └── mod.rs                                  # Remove zero-seed fallback, debug-only env overrides, split connect/manifest/chunk timeouts
└── tests/
    ├── auth_refresh_tests.rs                       # Add post-logout writeback & atomic DPAPI race tests
    ├── conversation_creation_tests.rs              # Add concurrent DM race key-cache safety test
    ├── group_epoch_rotation_tests.rs               # Update for needs_rekey self-leave + concurrent rekey + outsider rejection
    ├── media_cache_tests.rs                        # NEW: 75-item eviction byte-accounting & descriptor cache tests
    ├── postgrest_http_tests.rs                     # NEW: mock-HTTP tests for pagination Z encoding, scoped reads, new RPCs
    ├── realtime_protocol_tests.rs                  # NEW: mock-WS tests for presence_state, room join/typing, token refresh, reconnect
    └── updater_security_tests.rs                   # Add missing-pubkey fail-closed, zero-key reject, slow/stalled download tests

src/
├── App.tsx                                         # Fix oldest.created_at pagination, full logout reset, switch-chat race guard, incremental sidebar updates, active room sync
├── components/
│   ├── chat/
│   │   ├── ChatHeader.tsx                          # Render authentic conversation.channel_fingerprint
│   │   └── MediaViewer.tsx                         # Call native messageSaveAttachment / messageCopyImage IPC
│   └── modals/
│       └── ProfileModal.tsx                        # Render authentic user.identity_fingerprint
└── lib/
    ├── types.ts                                    # Add identity_fingerprint, needs_rekey, channel_fingerprint
    ├── tauri-client.ts                             # Add messageSaveAttachment, messageCopyImage, realtimeSetActiveConversation; drop onNavigateConversation
    ├── timeline.ts                                 # NEW: split from ui-polish.ts
    ├── conversations.ts                            # NEW: split from ui-polish.ts
    ├── preferences.ts                              # NEW: split from ui-polish.ts with consolidated createUserIdListStorage()
    ├── formatting.ts                               # NEW: split from ui-polish.ts
    ├── composer.ts                                 # NEW: split from ui-polish.ts
    └── ui-polish.ts                                # Thin re-export barrel; dead helpers & fake formatCryptoFingerprint removed

package.json                                        # Remove 4 unused npm dependencies
specs/001-private-talk-chat/contracts/              # Keep canonical contracts synchronized per AGENTS.md checklists
```

**Structure Decision**: Preserves the existing Tauri v2 desktop architecture (`src/` UI + `src-tauri/` Rust core + `supabase/` PostgreSQL migrations) with zero new workspace crates or packages, introducing only targeted new modules (`platform/clipboard.rs`, `0004_security_reliability_remediation.sql`, `supabase/tests/rls_security_tests.sql`, `scripts/test-rls.ps1`, focused Rust test files, and domain-split `src/lib/*.ts` files).

## Complexity Tracking

No Constitution violations or complexity exceptions — all design choices strictly simplify or harden existing boundaries with net negative dependency count (`-5`) and net dead-code deletion.
