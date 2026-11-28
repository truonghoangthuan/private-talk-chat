# Implementation Plan: Vault Messaging Expansion & Desktop Security Suite

**Branch**: `011-vault-messaging-expansion` | **Date**: 2026-11-27 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/011-vault-messaging-expansion/spec.md`

---

## Summary

Expand Bloop's E2EE Windows desktop workspace across 11 coordinated capabilities while preserving every Bloop Constitution security invariant and adding **zero** new Rust crates or npm packages:

1. **General Encrypted Files (`FR-001`)**: Lift the media-only restriction to support any file up to 50 MiB over the existing `chat-media` encrypted blob pipeline, blocking non-media MIME types from `privatetalk-media://` (HTTP 415), rendering save-only file cards, and warning before saving executable extensions.
2. **Idle & OS Auto-Lock (`FR-002`)**: Hook Windows `WTSRegisterSessionNotification` (`WM_WTSSESSION_CHANGE` + `PBT_APMSUSPEND`) and `GetLastInputInfo` via two feature flags on the existing `windows` crate to seal keys and caches automatically on `Win+L`, sleep, or configurable idle timeout (`Off`/`5`/`15`/`30` min).
3. **Contact Requests, Removal & Blocking (`FR-003`)**: Add `contact_requests` and `user_blocks` tables + hardened `SECURITY DEFINER` RPCs while preserving `public.contacts` for accepted mutual contacts (unified schema with `010-fix-audit-findings`).
4. **Encrypted Full-History & Global Search (`FR-004`)**: RAM-only `SearchIndex` of `Zeroizing<String>` entries with on-demand encrypted history backfill, `message_list_around` jump-to-match, zero plaintext disk files, and instant purge on Quick Lock and Sign Out.
5. **Offline Outbox Queue & Retry (`FR-005`)**: Persist queued messages inside `DpapiProtectedSession` (with RAM-only pasted image blobs), flush in strict submission order via a single-flight coordinator on reconnect, pause on Quick Lock, purge on Sign Out, and surface Retry/Cancel on failure.
6. **Code Blocks, Blockquotes & Forwarding/Multi-Select (`FR-006`, `FR-010`)**: Pure block parser in `src/lib/formatting.ts` (fenced code with Copy button + `>` blockquotes), authenticated `is_forwarded` inside `EncryptedMessageEnvelope`, fail-closed `message_forward` re-encryption in RAM, and contextual multi-select bar (Copy/Forward/Bulk-Remove).
7. **Password Change & Offline Recovery Key (`FR-007`, `FR-008`)**: Local current-password verification + rollback-safe GoTrue/backup update for password rotation; 160-bit Crockford Base32 offline recovery key using split-credential HKDF (`recovery_auth_token` bcrypt-hashed server-side, `recovery_wrapping_key` strictly local) with rate-limited atomic recovery RPCs.
8. **Notification Sounds, Mentions-Only Mode & Custom Windows Titlebar (`FR-009`, `FR-011`)**: Upgrade per-chat alert policy to `all | mentions_only | muted` (silent while Quick-Locked for `mentions_only`), play a tiny bundled WAV chime on qualifying alerts, and replace OS window chrome with a 32px frameless theme-matched titlebar + `DwmSetWindowAttribute` rounded corners/dark frame/Mica fallback positioned above the focus-loss privacy blur overlay.

---

## Technical Context

**Language/Version**: Rust 2021 (MSRV stable, Tauri v2 backend) + TypeScript 5.7 (`strict: true`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"`, `tauri-plugin-dialog = "2"`, `tauri-plugin-notification = "2"`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2`, `hkdf`, `sha2`, `zeroize`, `reqwest`, `tokio`, `tokio-tungstenite`, `lru`, `windows = "0.58"` (adding feature flags `Win32_System_RemoteDesktop`, `Win32_UI_Input_KeyboardAndMouse`, `Win32_Graphics_Dwm` — **zero new crates**)
- Frontend (`package.json`): `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `lucide-react`, Tailwind CSS v4 (**zero new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0007_vault_messaging_expansion.sql`), Supabase Auth (GoTrue), Supabase Storage (`chat-media` 50 MiB encrypted blob bucket), Supabase Realtime; parity in `LocalLoopbackStore`.
- Local Windows: `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` (Windows DPAPI sealed session + outbox + alert modes), `preferences.json` (non-sensitive desktop settings). RAM-only `DecryptedMediaCache`, `SearchIndex`, `OutboxPastedBlobCache`.

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + adversarial fail-closed tests under `src-tauri/tests/`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 desktop (`x86_64-pc-windows-msvc`), WebView2, DPI 100%–200%

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- Windows session lock (`Win+L`) seals vault in `<500 ms` (SC-002); idle auto-lock triggers within `5 s` of threshold (2 s poll interval).
- Local search returns across 2,000+ messages in `<1 s` cold / `<10 ms` warm (SC-004).
- Offline outbox flushes automatically within `5 s` of reconnect (SC-005).

**Constraints**:
- Zero server plaintext; zero private/wrapping/epoch keys over Tauri IPC; zero unencrypted temp files on disk.
- All crypto/auth/contact/recovery/forwarding failures MUST fail closed.
- Zero-leakage logs and errors (`AppError`, `SupabaseError`, `tracing`).
- Guard all Win32 code with `#[cfg(windows)]`.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, up to 100-member groups, 2,000–20,000+ historical messages per workspace, and encrypted file attachments up to 50 MiB.

---

## Constitution Check

*GATE: Evaluated before Phase 0 and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Contact requests/blocks enforced at DB RLS + RPCs (`add_mutual_contact` revoked); executable save confirmation; recovery rate-limiting (5 attempts / 15 min) + uniform error prevents enumeration; `privatetalk-media://` returns 415 on non-media files. |
| **II. Mandatory End-to-End Message Encryption** | PASS | General files use `ChaCha20-Poly1305` + SHA-256 + Ed25519; `is_forwarded` authenticated inside `EncryptedMessageEnvelope`; search runs 100% client-side; password change & recovery use split-credential HKDF (`recovery_wrapping_key` never leaves device); `@mention` matching runs client-side (`mentions_only` silent while locked). |
| **III. Windows-Native Data Protection & Isolation** | PASS | Outbox & alert modes sealed in existing DPAPI `session.dpapi` respecting `PRIVATE_TALK_PROFILE`; `SearchIndex` & `OutboxPastedBlobCache` are strictly RAM-only `Zeroizing` structures cleared on lock/logout; zero unencrypted temp files created during general file save or attachment forwarding. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | No passwords, recovery keys, tokens, search terms, or plaintexts logged or embedded in `AppError`/`SupabaseError`. Forwarding aborts entire batch if any selected message is unverified/removed; tampered files blocked before Save dialog; wrong password/recovery key fails closed with rollback safety. |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated negative/adversarial tests planned in `src-tauri/tests/` for tampered file save, non-media protocol 415 rejection, blocked user DM/group/request rejection, unverified forward rejection, wrong current password / invalid & rate-limited recovery key rejection, and locked-session search/outbox denial. |
| **Dependency Hygiene & Simplicity** | PASS | **0 new Rust crates**, **0 new npm packages**; reuses `windows` crate (3 feature flags), existing crypto primitives, `DpapiProtectedSession`, and `LocalLoopbackStore`. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/011-vault-messaging-expansion/
├── plan.md                                      # This file
├── research.md                                  # Phase 0 technical decisions & threat rationale
├── data-model.md                                # Phase 1 entities, crypto formats, state machines
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # IPC commands, DTOs, events, protocol/capabilities
│   └── supabase-schema-and-realtime.md          # Migration 0007 schema, RLS, RPCs, Realtime
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0007_vault_messaging_expansion.sql           # contact_requests, user_blocks, recovery backup columns, RPCs, RLS, Realtime

src-tauri/
├── Cargo.toml                                   # Add Win32_System_RemoteDesktop, Win32_UI_Input_KeyboardAndMouse, Win32_Graphics_Dwm
├── tauri.conf.json                              # decorations: false on main window
├── capabilities/default.json                    # Minimal core:window:* permissions for custom titlebar
├── src/
│   ├── lib.rs                                   # Register new commands, 415 non-media guard, setup WTS lock + idle task + DWM frame
│   ├── crypto/
│   │   ├── aead.rs                              # Add is_forwarded to EncryptedMessageEnvelope
│   │   ├── kdf.rs                               # Add Crockford Base32 recovery key + split-credential HKDF helpers
│   │   └── keys.rs                              # Add wrap/unwrap_recovery_private_key_bundle
│   ├── platform/
│   │   ├── mod.rs                               # Export window module
│   │   ├── dpapi.rs                             # Add ConversationAlertMode, OutboxEntry + Drop zeroization to DpapiProtectedSession
│   │   ├── preferences.rs                       # Add lock_on_windows_lock, idle_lock_minutes, notification_sound_enabled
│   │   └── window.rs                            # NEW: #[cfg(windows)] WTS lock subclass, GetLastInputInfo idle check, DWM rounded/dark/backdrop
│   ├── state/
│   │   ├── mod.rs                               # Export SearchIndex & OutboxPastedBlobCache
│   │   └── search_index.rs                      # NEW: RAM-only Zeroizing<String> full-history & global search index
│   ├── supabase/
│   │   ├── mod.rs                               # Add ContactRequestRow, UserBlockRow, recovery fields on ProfileKeyBackupRow & LocalLoopbackStore
│   │   ├── auth.rs                              # Add auth_update_password (PUT /auth/v1/user + loopback)
│   │   ├── postgrest.rs                         # Add contact request/block RPCs, recovery RPCs, message_list_around query
│   │   └── realtime.rs                          # Subscribe contact_requests & user_blocks tables
│   └── commands/
│       ├── mod.rs                               # Wire SearchIndex, outbox lock/blobs, mentions-only + sound dispatch, preferences_update, window_set_theme
│       ├── auth.rs                              # Add auth_change_password, auth_generate_recovery_key, auth_recovery_key_status, auth_recover_account; purge search/outbox on lock/logout
│       ├── contacts.rs                          # Replace contact_add_by_username with request/respond/cancel/remove/block/unblock/list commands
│       ├── conversations.rs                     # Purge SearchIndex on conversation_leave_group
│       ├── messages.rs                          # General files + executable flag, message_forward, message_list_around, search_messages, outbox_* commands, SearchIndex ingestion
│       └── outbox.rs                            # NEW (optional split from messages.rs if cleaner): outbox_enqueue/list/flush/retry/cancel + single-flight flush loop
└── tests/
    └── vault_expansion_security.rs              # NEW: Adversarial & integration tests covering FR-001..FR-010 fail-closed gates

src/
├── assets/
│   └── notify-chime.wav                         # NEW: ~6 KB bundled notification chime
├── lib/
│   ├── types.ts                                 # Updated & new IPC DTOs
│   ├── tauri-client.ts                          # Wrappers & listeners for new commands/events; All Files picker filter
│   ├── formatting.ts                            # parseMessageBlocks (fenced code + blockquotes) + tests
│   └── sound.ts                                 # NEW: tiny local WAV playback helper
├── hooks/
│   ├── useConversationMessages.ts               # Integrate outbox placeholders, jump-to-around-message, multi-select state
│   └── useRealtimeEvents.ts                     # Listen for contacts_changed, outbox:updated/delivered, notification:play_sound
├── components/
│   ├── layout/
│   │   ├── Titlebar.tsx                         # NEW: 32px frameless theme-matched titlebar (drag, dblclick, min/max/close)
│   │   ├── AppShell.tsx                         # Adjust height from h-screen to flex-1 min-h-0 beneath Titlebar
│   │   └── Sidebar.tsx                          # Incoming/outgoing contact requests, Remove/Block controls, 3-state alert mode menu
│   ├── chat/
│   │   ├── MessageBubble.tsx                    # FileAttachmentCard + executable save warning, CodeBlock + Copy, Blockquote, Forwarded tag, Outbox queued/failed Retry/Cancel, Multi-select checkbox
│   │   ├── MessageTimeline.tsx                  # Multi-select action bar (Copy/Forward/Bulk-Remove/Cancel)
│   │   ├── MessageSearchBar.tsx                 # Full-history Ctrl+F backed by search_messages + off-page jump
│   │   ├── PinnedMessagesView.tsx               # Render code blocks & blockquotes cleanly in pinned previews
│   │   └── VaultInspector.tsx                   # 3-state Conversation Alert Mode selector (All / Mentions Only / Muted)
│   └── modals/
│       ├── AuthScreen.tsx                       # "Recover with Recovery Key" mode
│       ├── ProfileModal.tsx                     # Security section: Auto-Lock settings, Change Password, Offline Recovery Key, Notification Sound toggle, Blocked Users management
│       ├── QuickSwitcherModal.tsx               # Add Global Message Search mode backed by search_messages
│       └── ForwardMessageModal.tsx              # NEW: Lightweight destination conversation picker for single/multi-message forwarding
└── App.tsx                                      # Root layout with Titlebar above privacyShieldOverlay, outbox reconnect flush, sound playback, alert mode sync
```

**Structure Decision**: Retain Bloop's exact existing two-tier Tauri architecture (`src/` pure UI + `src-tauri/` Rust security core + `supabase/migrations/`). Only add focused modules where distinct responsibilities warrant them (`platform/window.rs`, `state/search_index.rs`, `commands/outbox.rs`, `components/layout/Titlebar.tsx`, `components/modals/ForwardMessageModal.tsx`), keeping every other change directly inside existing modules.

---

## Complexity Tracking

No Constitution violations or extra architectural layers introduced. Every requirement is met within the existing Tauri + Supabase + Windows DPAPI stack with zero added third-party packages.
