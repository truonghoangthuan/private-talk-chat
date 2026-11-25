# Implementation Plan: Performance, Smoothness & Reliability Fixes

**Branch**: `007-performance-smoothness-fixes` | **Date**: 2026-11-25 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/007-performance-smoothness-fixes/spec.md`

---

## Summary

Resolve all 15 performance, smoothness, reliability, and hygiene findings (FR-001 through FR-021) across Bloop's React/TypeScript UI, Tauri v2 Rust core, and PostgreSQL schema using minimal, targeted changes with zero new third-party dependencies:

1. **UI Responsiveness & Render Isolation**: Isolate composer typing with 250 ms debounced + switch/blur-flushed drafts (`useDrafts`), memoize `MessageTimeline` / `MessageBubble` / `Sidebar`, cache `Intl.DateTimeFormat` and mention `RegExp` formatters, add optimistic text sending with failure rollback, debounce in-conversation search with timer cancellation, throttle sidebar resize and scroll-zone checks with `requestAnimationFrame`, remove the redundant second full-screen privacy blur pass, keep realtime/keyboard listeners stably attached per session (`useRealtimeEvents`, `useConversationMessages`), fix unread inflation on edits/pins and React-batching detection for unknown conversations, and clean up dead/duplicate code (`sanitizeAttachmentDownloadFilename`, `src/lib/__tests__/ui-polish.test.ts`).
2. **Backend Concurrency, Batching & Bounded Caching**: Replace inline base64 avatar data URLs with on-demand `privatetalk-media://localhost/avatar/<user_id>/<filename>` backed by a dedicated 64-entry / 32 MiB `AvatarCache` and versioned avatar uploads; batch conversation list, message/reply/pin loading (`message_load_initial`), and lean single-conversation `message_send`; stop read-receipt storms with `Prefer: resolution=ignore-duplicates`, unread filtering, coalesced `message_reads` & taskbar badge updates, and unchanged-count Win32 skip; enforce bounded HTTP timeouts (`10s`/`30s` control, `10s`/`60s` inactivity/`10m` cap for 50 MB `chat-media`); evict per-conversation media bytes and descriptors on group leave; offload Argon2id, 50 MB media crypto/file I/O, and DPAPI disk persistence to `tokio::task::spawn_blocking`; bound `ProfileCache` to 512 LRU entries.
3. **Database Scalability**: Add three targeted PostgreSQL indexes in `supabase/migrations/0005_performance_indexes.sql` matching `public.get_unread_counts()` predicates.

---

## Technical Context

**Language/Version**: TypeScript 5.7 (React 19, `strict: true`, `noUnusedLocals`, `noUnusedParameters`), Rust 2021 edition (Tauri v2), PostgreSQL 15+ (Supabase)

**Primary Dependencies**:
- Frontend: `react` 19, `@tauri-apps/api` 2.2, `@tauri-apps/plugin-dialog`, `lucide-react`, Tailwind CSS v4 (no new npm dependencies)
- Backend: `tauri` 2, `tokio` 1 (`full`), `reqwest` 0.12 (add existing `"stream"` feature — zero new crates), `futures-util` 0.3, `lru` 0.12, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2`, `hkdf`, `zeroize`, `windows` 0.58

**Storage**: Supabase PostgreSQL (RLS-enforced ciphertext/metadata) + Supabase Storage (`avatars`, `chat-media`) + Windows DPAPI (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`) + in-memory Rust LRU caches (`DecryptedMediaCache`, `MediaDescriptorCache`, `AvatarCache`, `ProfileCache`)

**Testing**: `npm run build` (`tsc && vite build`), `npm test` (Vitest 3), `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run test:e2e` (Playwright 1.65)

**Target Platform**: 64-bit Windows 10 and Windows 11 desktop (WebView2 + native Win32 DPAPI / `ITaskbarList3`)

**Project Type**: Desktop application (Tauri v2 Rust backend + React/Vite WebView2 frontend + Supabase SQL migrations)

**Performance Goals**:
- Typing frame time `< 16 ms` with 100+ loaded messages (SC-001)
- Chat open (50 msgs, 20 replies, 5 pins) in `<= 3` sequential network round-trip waves (SC-002)
- Cold 20-conversation sidebar load `>= 70%` faster under 60 ms RTT; zero full-sidebar reloads on chat switch (SC-003)
- Text send feedback `< 50 ms`; `<= 2` backend round trips per text send (SC-004)
- `> 95%` reduction in message-list payload size with 2–5 MB participant avatars (SC-006)
- Smooth scrolling across 200–500 loaded messages without windowed list rendering (FR-015)

**Constraints**:
- Standard control HTTP timeout: 10 s connect / 30 s total; `chat-media` (up to 50 MB): 10 s connect / 60 s inactivity / 10 min hard total cap (FR-011)
- `DecryptedMediaCache`: 64 entries / 150 MiB (`Zeroizing<Vec<u8>>`); `AvatarCache`: 64 entries / 32 MiB (separate, cleared on sign-out); `ProfileCache`: 512 entries / 300 s TTL
- Zero unencrypted temp files, zero keys over IPC, zero server plaintext, fail-closed verification, single-layer full-viewport focus-loss privacy shield

**Scale/Scope**: 10–50 conversations per user, groups up to 100 members, 50–500 loaded messages per open conversation, avatars up to 5 MB, encrypted attachments up to 50 MB

---

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle / Gate | Pre-Design Check | Post-Design Check | Verification Evidence |
|------------------|------------------|-------------------|-----------------------|
| **I. Security-First Architecture** | PASS — No plaintext fallbacks or security bypasses; group-leave media eviction closes an existing defense-in-depth gap. | PASS — Avatar URI path validation rejects traversal/invalid extensions (`400`) and unauthenticated callers (`403`); optimistic text bubble shows only local user's own typed text and rolls back on any error. | Negative tests for avatar URI validation, post-leave fail-closed media access, and optimistic send failure rollback. |
| **II. Mandatory End-to-End Message Encryption** | PASS — `ChaCha20-Poly1305` + `Ed25519` envelopes and `reply_to_message_id` binding stay untouched; zero crypto in `src/`. | PASS — Batched 2-pass reply/pin decryption preserves identical signature/AEAD checks and cross-conversation/self-reply rejection; `message_send_core` keeps full encryption & signing. | Existing `crypto_negative_tests` + batched cross-conversation/self-reply negative tests in `replies_and_pins_tests.rs`. |
| **III. Windows-Native Data Protection & Isolation** | PASS — DPAPI path and `PRIVATE_TALK_PROFILE` isolation unchanged; no unencrypted temp files. | PASS — DPAPI disk I/O moves to `spawn_blocking` under `Arc<Mutex<()>>` `session_file_lock` preserving post-logout anti-resurrection; `privatetalk-media://` serves both attachments and avatars with `Cache-Control: no-store` from RAM caches only. | `dpapi_roundtrip_tests.rs`, `auth_refresh_tests.rs`, `media_cache_tests.rs`. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS — No secrets/plaintexts in `tracing`, `AppError`, or `SupabaseError`. | PASS — Timeout errors map to generic `SupabaseError::NetworkError` (`NETWORK_ERROR`) without exposing tokens or deadlocking `refresh_lock`; single-layer `backdrop-blur-2xl` privacy shield preserves full-viewport obfuscation across signed-out and signed-in views. | `auth_refresh_tests.rs` timeout recovery test + UI focus-loss shield check. |
| **V. Test-First Verification & Security Gates** | PASS — Plan requires negative tests for every security/cache/timeout/unread boundary. | PASS — Explicit negative tests specified for group-leave eviction, avatar protocol auth/traversal, HTTP control & media timeouts, `ignore-duplicates` read receipts, unread edit/pin invariance, and merged Vitest suite. | `cargo test`, `npm test`, `npm run build`, `npm run test:e2e`. |
| **Dependency Hygiene & Minimal Attack Surface** | PASS — Zero new crates or npm packages. | PASS — Only enables `"stream"` feature on existing `reqwest 0.12` (sub-crates already in `Cargo.lock`); deletes dead code and duplicate test file. | `Cargo.toml` / `package.json` diff audit. |

---

## Project Structure

### Documentation (this feature)

```text
specs/007-performance-smoothness-fixes/
├── plan.md                                    # This file (/speckit-plan output)
├── research.md                                # Phase 0 technical decisions
├── data-model.md                              # Phase 1 caches, DTOs, state transitions, SQL indexes
├── quickstart.md                              # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                           # IPC delta, avatar URI protocol, timeout & UI contracts
│   └── supabase-schema-and-realtime.md        # SQL indexes, batched PostgREST queries, storage paths
└── tasks.md                                   # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
src/
├── App.tsx                                    # Slim orchestrator; single-layer privacy shield; stable keydown; memoized props
├── hooks/
│   ├── useDrafts.ts                           # Per-conversation draft state + synchronous ref + flush
│   ├── useRealtimeEvents.ts                   # Session-scoped stable Tauri realtime listeners
│   └── useConversationMessages.ts             # message_load_initial, pagination, optimistic text send + rollback
├── components/
│   ├── layout/
│   │   ├── AppShell.tsx                       # rAF-throttled sidebar drag resize
│   │   ├── NavRail.tsx                        # Avatar onError initials fallback
│   │   └── Sidebar.tsx                        # React.memo; local unread clear; avatar fallback
│   ├── chat/
│   │   ├── ChatHeader.tsx                     # Existing avatar fallback; memo-friendly props
│   │   ├── MessageComposer.tsx                # Local typing state, 250ms debounced draft + blur/unmount flush, restore on error
│   │   ├── MessageTimeline.tsx                # React.memo; rAF-coalesced scroll-zone check; boolean isAutoEdit
│   │   ├── MessageBubble.tsx                  # React.memo; useMemo text/timestamps/mentions; pending indicator; seen avatar fallback
│   │   └── MessageSearchBar.tsx               # 150ms debounced query/highlights (instant clear)
│   └── modals/
│       └── ProfileModal.tsx                   # Avatar onError initials fallback
└── lib/
    ├── types.ts                               # Optional client-only pending?: boolean on MessageDto; InitialConversationLoadDto
    ├── tauri-client.ts                        # messageLoadInitial IPC binding
    ├── formatting.ts                          # Cached Intl.DateTimeFormat & mention RegExp; remove dead sanitizeAttachmentDownloadFilename
    ├── conversations.ts                       # Fix applyMessageUpsertToConversations edit/pin/duplicate unread guard
    ├── timeline.ts                            # Optimistic merge/rollback helpers
    └── ui-polish.test.ts                      # Merge unique tests from deleted __tests__/ui-polish.test.ts + new unit tests

src-tauri/
├── Cargo.toml                                 # Enable "stream" feature on existing reqwest 0.12
├── src/
│   ├── lib.rs                                 # Extend privatetalk-media:// for /avatar/<user_id>/<filename>; register message_load_initial
│   ├── state/
│   │   ├── mod.rs                             # Bounded ProfileCache (LRU 512) & byte/entry-bounded AvatarCache (64 / 32 MiB)
│   │   └── media_cache.rs                     # Add remove_conversation(Uuid) on DecryptedMediaCache & MediaDescriptorCache
│   ├── platform/
│   │   └── taskbar.rs                         # AtomicU32 unchanged-count skip before Win32 COM redraw
│   ├── supabase/
│   │   ├── mod.rs                             # Dual reqwest::Client (control 10s/30s, media 10s/60s/10m) + SupabaseTimeouts
│   │   ├── postgrest.rs                       # resolution=ignore-duplicates; batched members/keys/messages/reads; get_conversation_by_id
│   │   └── storage.rs                         # Chunked streaming upload & download inactivity + hard total cap timeouts
│   └── commands/
│       ├── mod.rs                             # Sync resolve_avatar_url; spawn_blocking DPAPI; coalesced badge & message_reads; self-echo suppression
│       ├── auth.rs                            # spawn_blocking Argon2id/DPAPI; versioned avatar upload path + old avatar cleanup
│       ├── contacts.rs                        # Sync avatar URL resolution
│       ├── conversations.rs                   # Concurrent conversation_list_core; group-leave media/descriptor eviction
│       └── messages.rs                        # message_load_initial_core, 2-pass batched replies/pins, lean message_send_core, unread-only mark_seen
└── tests/
    ├── media_cache_tests.rs                   # Group eviction, AvatarCache 64/32MiB + clear, ProfileCache 512 LRU, avatar URI negative tests
    ├── group_epoch_rotation_tests.rs          # Post-leave media eviction + fail-closed protocol check
    ├── auth_refresh_tests.rs                  # Control timeout + refresh_lock recovery tests
    ├── postgrest_http_tests.rs                # ignore-duplicates, media inactivity timeout, batched load & lean send wave-count tests
    └── replies_and_pins_tests.rs              # Batched reply/pin resolution + cross-conversation/self-reply fail-closed tests

supabase/
└── migrations/
    └── 0005_performance_indexes.sql           # 3 unread-lookup indexes for get_unread_counts()

e2e/
└── mocks/
    └── tauri-core.ts                          # Add message_load_initial mock handler
```

**Structure Decision**: Preserve Bloop's existing Tauri v2 two-layer architecture (`src/` WebView2 presentation + `src-tauri/` Rust crypto/network/OS core + `supabase/migrations/`). Only add three small custom hooks under `src/hooks/` to cleanly separate drafts, realtime subscriptions, and active-conversation messaging from `src/App.tsx` (FR-020), and remove the duplicate `src/lib/__tests__/ui-polish.test.ts` file after merging its unique test cases.

---

## Complexity Tracking

No Constitution Check violations. Zero new external dependencies; every change targets a documented finding with the minimal complete surface area.
