# Implementation Plan: Sealed Vault UI Redesign, Quality Fixes, and Tier 1 Messaging Upgrades

**Branch**: `009-sealed-vault-ux-overhaul` | **Date**: 2026-11-26 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/009-sealed-vault-ux-overhaul/spec.md`

## Summary

Deliver the "Sealed Vault Mica" ("Direction A") workspace overhaul, resolve all UI/UX and consistency audit defects, and ship Tier 1 desktop messaging upgrades without weakening any security boundary or adding external npm/Cargo dependencies:
1. **Sealed Vault Workspace & Brand Identity (`US1`)**: Two-pane layout with bottom sidebar `UserStatusDock` (removing the redundant 64px `NavRail`), collapsible right-hand `VaultInspector` (Shared Media, Pinned Messages, Members/Group Controls, on-demand Safety Seal), unified WCAG-AA cerulean palette across dark and light modes, floating hover/focus row actions, and synchronous pre-paint theme + build-time version initialization.
2. **Timeline, Context Menus, Bulk Read & Dialog Ergonomics (`US2`)**: Substring text selection (`select-text` inside message/pin copy surfaces), natural URL wrapping, calendar date dividers (`Today`/`Yesterday`/date) + end-of-burst timestamps & avatars, keyboard/pointer context menus, separated Profile form (with Rust-validated `data:` circular avatar preview) vs. instant preferences, and single-RPC bulk `mark_all_conversations_read()`.
3. **E2EE Emoji Reactions (`US3`)**: Per-`(conversation_id, message_id, user_id)` `ChaCha20-Poly1305` + `Ed25519` encrypted reaction envelopes (`public.message_reactions` + `LocalLoopbackStore`), curated 20-emoji allowlist, group epoch rotation support, and fail-closed tamper/replay rejection.
4. **Synced Mute, Notification Privacy & Click-to-Open (`US4`)**: DPAPI-persisted per-user `muted_conversation_ids` + `preferences.json` (`Sealed` default, `Sender Only`, `Full Preview`), taskbar/toast mute synchronization, and Windows toast click-to-open via `tauri-plugin-notification` `on_action`.
5. **System Tray & Quick Lock (`US5`)**: Tauri v2 `tray-icon` integration (`Open Bloop`, `Lock Session`, `Quit Bloop`, close-to-tray) and `< 200 ms` `Ctrl+L` Quick Lock that purges decrypted caches and zeroizes raw private/epoch keys in RAM and `session.dpapi` until password verification via `Argon2id` + `ChaCha20-Poly1305`.

## Technical Context

**Language/Version**: TypeScript 5.7 (`strict: true`, React 19) + Rust 2021 edition (Tauri v2.12) + PostgreSQL 15+ (Supabase)

**Primary Dependencies**: `@tauri-apps/api` 2.2, `@tauri-apps/plugin-dialog` 2.8, `lucide-react` 0.475, Tailwind CSS v4 (`0` new npm packages); `tauri` 2 (`features = ["tray-icon"]`), `tauri-plugin-notification` 2, `chacha20poly1305` 0.10, `ed25519-dalek` 2, `x25519-dalek` 2, `argon2` 0.5, `hkdf` 0.12, `sha2` 0.10, `zeroize` 1, `windows` 0.58 (`0` new Cargo crates)

**Storage**: Supabase PostgreSQL (`public.message_reactions`, `public.mark_all_conversations_read` RPC, updated `public.remove_sent_message` RPC) + `LocalLoopbackStore` in-memory parity + Windows DPAPI (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`) + non-secret `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json` + `localStorage` UI layout preferences

**Testing**: `vitest run` (`npm test`), `tsc && vite build` (`npm run build`), `cargo test --manifest-path src-tauri/Cargo.toml` (unit + adversarial security tests in `src-tauri/tests/`)

**Target Platform**: Windows 10/11 desktop (`x86_64-pc-windows-msvc`, WebView2)

**Project Type**: Tauri v2 Windows desktop application (`src/` WebView UI + `src-tauri/` Rust core + `supabase/` SQL migrations)

**Performance Goals**: Frame-1 theme & version accuracy (`0` flash frames); `< 1s` bulk mark-all-read for 25+ chats (`< 50 ms` single SQL RPC); `< 1s` live reaction propagation; `< 200 ms` Quick Lock memory purge & UI seal (`< 10 ms` local zeroize + DPAPI write); `60 fps` timeline & sidebar scrolling

**Constraints**: Zero server plaintext; no cryptographic keys across IPC; no unencrypted media temp files (`privatetalk-media://` `no-store` + `403` when locked/logged out); fail-closed signature-before-decrypt verification; zero-leakage logs/errors; locked-down CSP (`default-src 'self'`, no `'unsafe-inline'` scripts); responsive down to `900x600` minimum window size; `>= 4.5:1` WCAG AA text contrast in dark and light themes

**Scale/Scope**: ~25 React/TS modules, ~12 Rust modules, 1 SQL migration (`0006`), 8 new/updated Tauri IPC commands, 3 Tauri events

## Constitution Check

*GATE: Passed prior to Phase 0 research and re-verified after Phase 1 design.*

- **I. Security-First Architecture (PASS)**: Threat-modeled reactions, notifications, tray presence, and Quick Lock upfront. Default notification privacy is `Sealed` (`"New encrypted message"`), forced to `Sealed` while Quick-Locked. CSP (`default-src 'self'`) and Tauri capabilities remain unchanged (`public/theme-init.js` avoids inline script CSP relaxation; `avatar_preview_file` avoids WebView `fs` access).
- **II. Mandatory End-to-End Message Encryption (PASS)**: Reaction choices are encrypted client-side in Rust inside `EncryptedReactionEnvelope` using `ChaCha20-Poly1305` (per-reaction `HKDF-SHA256` subkey + 52-byte AAD binding `conversation_id`, `message_id`, `user_id`, `epoch`) and signed with `Ed25519` (`privatetalk-reaction-sig-v1`). Zero plaintext emojis touch Supabase or logs.
- **III. Windows-Native Data Protection & Isolation (PASS)**: Per-user `muted_conversation_ids`, `is_locked`, and `wrapped_priv_keys` reside inside Windows DPAPI (`session.dpapi`) honoring `PRIVATE_TALK_PROFILE` isolation. Quick Lock zeroizes raw `x25519`/`ed25519`/epoch keys in RAM and `session.dpapi` and clears `DecryptedMediaCache`.
- **IV. Zero-Leakage Observability & Fail-Closed Behavior (PASS)**: Reaction decryption verifies `Ed25519` signature before AEAD decrypt and validates allowlisted emojis fail-closed. While Quick-Locked, `ensure_active_session()` returns `SESSION_LOCKED` and `privatetalk-media://` returns `403 FORBIDDEN`. `tracing` events record no plaintext emojis, previews, passwords, or keys.
- **V. Test-First Verification & Security Gates (PASS)**: Plan mandates negative/adversarial Rust tests in `src-tauri/tests/` covering reaction signature forgery, ciphertext tampering, cross-message/cross-conversation replay, unlisted/duplicate emoji injection, removed-message rejection, group epoch rotation reaction visibility, and Quick Lock IPC/media-protocol rejection, alongside Vitest suites for UI logic and accessibility.
- **Dependency Hygiene & Minimal Attack Surface (PASS)**: Zero new npm packages and zero new external Cargo crates introduced.

## Project Structure

### Documentation (this feature)

```text
specs/009-sealed-vault-ux-overhaul/
├── plan.md                                    # Implementation plan (this file)
├── research.md                                # Phase 0 architectural & security decisions
├── data-model.md                              # Phase 1 cryptographic, DB, DPAPI & UI models
├── quickstart.md                              # Phase 1 automated & manual validation guide
├── contracts/
│   ├── tauri-ipc.md                           # Tauri IPC commands, events & Sealed Vault tokens
│   └── supabase-schema-and-realtime.md        # Migration 0006 schema, RLS, RPCs & Realtime
└── tasks.md                                   # Phase 2 output (/speckit-tasks command)
```

### Source Code (repository root)

```text
public/
└── theme-init.js                              # Synchronous pre-paint theme & zoom initializer ('self' CSP)

index.html                                     # Loads /theme-init.js before styles; removes hardcoded .dark
vite.config.ts                                 # Injects __APP_VERSION__ from package.json

src/
├── App.tsx                                    # Lock state, VaultInspector state, notification open queue, Ctrl+L
├── main.tsx                                   # Pre-render theme/zoom sync
├── styles/
│   └── globals.css                            # Sealed Vault Mica (dark) & Cerulean Daylight (light) tokens
├── lib/
│   ├── types.ts                               # ReactionSummaryDto, SessionRestoreDto, DesktopPreferencesDto
│   ├── tauri-client.ts                        # New IPC wrappers & event listeners
│   ├── preferences.ts                         # VaultInspector & theme/notification preference helpers
│   ├── timeline.ts                            # Date dividers, end-of-burst flags, reaction sync helpers
│   ├── formatting.ts                          # Calendar date divider & sidebar timestamp formatters
│   └── reactions.ts                           # Shared 20-emoji allowlist & quick-reaction constants
├── hooks/
│   ├── useConversationMessages.ts             # Reaction toggle & optimistic/realtime reconciliation
│   └── useRealtimeEvents.ts                   # realtime:reactions_changed, session:locked, notification click
└── components/
    ├── common/
    │   └── ContextMenu.tsx                    # Portal ARIA menu (pointer + Shift+F10, roving focus, Esc)
    ├── layout/
    │   ├── AppShell.tsx                       # 2-pane layout + collapsible/overlay right VaultInspector slot
    │   ├── Sidebar.tsx                        # Timestamps, floating hover/focus row actions, context menu, bottom dock
    │   └── UserStatusDock.tsx                 # Bottom sidebar profile, lock, theme, shortcuts, settings dock
    ├── chat/
    │   ├── ChatHeader.tsx                     # Clean header + VaultInspector toggle (no raw hex or tab swap)
    │   ├── VaultInspector.tsx                 # Collapsible Media, Pinned, Members/Group Controls, Safety Seal
    │   ├── MessageTimeline.tsx                # Renders date dividers, burst avatars & reaction callbacks
    │   ├── MessageBubble.tsx                  # select-text, natural URL wrap, end-of-burst meta, reactions, context menu
    │   ├── MediaViewer.tsx                    # User-facing inline/lightbox error feedback on save/copy failure
    │   └── PinnedMessagesView.tsx             # Embedded in VaultInspector with select-text & jump/unpin
    └── modals/
        ├── LockScreen.tsx                     # Quick-Lock password unlock screen + Sign Out escape hatch
        ├── ProfileModal.tsx                   # Live circular avatar preview + separated Profile vs Instant Prefs
        └── GroupManageDrawer.tsx              # Accessible dialog semantics, Escape & backdrop dismissal

src-tauri/
├── Cargo.toml                                 # Enables features = ["tray-icon"] on tauri = "2"
├── src/
│   ├── lib.rs                                 # Tray init, close-to-tray hook, notification on_action, commands
│   ├── crypto/
│   │   └── aead.rs                            # EncryptedReactionEnvelope encrypt/sign & fail-closed verify/decrypt
│   ├── platform/
│   │   ├── dpapi.rs                           # Extended DpapiProtectedSession (is_locked, wrapped_priv_keys, muted)
│   │   ├── preferences.rs                     # Atomic preferences.json load/save (notification_privacy, close_to_tray)
│   │   ├── notifications.rs                   # Sealed/SenderOnly/FullPreview formatting + tracked ID dispatch
│   │   ├── taskbar.rs                         # Cerulean/alert badge rendering & unmuted unread updates
│   │   └── tray.rs                            # Windows system tray icon & menu (Open, Lock, Quit)
│   ├── supabase/
│   │   ├── mod.rs                             # MessageReactionRow + LocalLoopbackStore reactions & bulk read
│   │   ├── postgrest.rs                       # Reaction PostgREST queries & mark_all_conversations_read RPC
│   │   └── realtime.rs                        # postgres_changes subscription for public.message_reactions
│   └── commands/
│       ├── mod.rs                             # Lock guard, preferences commands, unmuted badge & toast routing
│       ├── auth.rs                            # auth_restore_session DTO, auth_lock_session, auth_unlock_session, avatar_preview_file
│       ├── conversations.rs                   # conversation_mark_all_read
│       └── messages.rs                        # message_toggle_reaction + batched reaction hydration
└── tests/
    ├── reactions_security_tests.rs            # Adversarial signature/AEAD/replay/allowlist/epoch/removal tests
    └── quick_lock_and_privacy_tests.rs        # Lock zeroization, SESSION_LOCKED/403 fail-closed & mute/sealed tests

supabase/
└── migrations/
    └── 0006_reactions_and_bulk_read.sql       # message_reactions table/RLS/Realtime, mark_all_conversations_read, remove_sent_message update
```

**Structure Decision**: Preserves the existing Tauri v2 three-layer boundary (`src/` pure presentation WebView UI, `src-tauri/` Rust cryptographic/OS/network core, `supabase/` RLS schema & RPCs). Retires `src/components/layout/NavRail.tsx` in favor of `UserStatusDock.tsx` inside the left sidebar and consolidates secondary conversation panels into `VaultInspector.tsx`.

## Complexity Tracking

No Constitution violations or unjustified complexity.
