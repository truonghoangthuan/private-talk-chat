# AGENTS.md

Guidance for coding agents working in `private-talk-chat`.

## Authority & Spec Hierarchy

1. **Constitution (`.specify/memory/constitution.md`, v1.0.0)**: Non-negotiable security and engineering rules. Supersedes convenience conventions.
2. **Feature Specs & Contracts (`specs/001-private-talk-chat/` .. `specs/021-remediate-audit-findings/`)**:
   - `spec.md`: Requirements and user acceptance scenarios
   - `data-model.md`: Cryptographic structs, key lifecycle, DPAPI schema
   - `contracts/tauri-ipc.md`: IPC commands, events, and fail-closed UI contract
   - `contracts/supabase-schema-and-realtime.md`: Tables, RLS, RPCs, Realtime channels
   - `quickstart.md`: End-to-end validation steps

Verify compliance with the Constitution before finalizing any design or code change.

## Architecture & Module Boundaries

- **WebView UI (`src/`)**: React 19, TypeScript (`strict: true`, `noUnusedLocals`, `noUnusedParameters`), Tailwind CSS v4, Lucide icons.
  - Pure presentation and UI state only.
  - All backend, auth, crypto, and OS calls go through `src/lib/tauri-client.ts` (`invoke` / `listen`) using DTOs in `src/lib/types.ts`.
  - **Never** import Supabase clients, store tokens/keys, or perform cryptography in `src/`.
- **Phone Drop Companion (`phone-drop-web/`)**: Static web app (`index.html`, `manifest.json`) for two-way 24h E2EE Phone Drop (`AES-256-GCM` with `phone-drop-v2` AAD, lazy image fetch, server unpair).
- **Rust Core (`src-tauri/src/`)**:
  - `crypto/`: `kdf.rs` (split-credential `HKDF` + `Argon2id`), `keys.rs` (`X25519` + `Ed25519` + bundle/epoch wrapping), `aead.rs` (`ChaCha20-Poly1305` + `Ed25519` message/media/reaction/poll envelopes), `phone_drop.rs` (`AES-256-GCM` + `phone-drop-v2` AAD), `emoji_catalog.rs`.
  - `platform/`: Windows-native `dpapi.rs` (`CryptProtectData`/`CryptUnprotectData`), `preferences.rs` (`preferences.json`), `startup.rs` (HKCU `Run\Zahoo --startup-minimized`, migrating legacy `Bloop` entries), `tray.rs` (system tray), `taskbar.rs` (`ITaskbarList3`), `notifications.rs`, `clipboard.rs`, `window.rs`. Guard Win32 code with `#[cfg(windows)]`.
  - `state/`: `media_cache.rs` (`DecryptedMediaCache` storing `Zeroizing<Vec<u8>>` in RAM, max 64 entries / 150 MiB), `search_index.rs`.
  - `supabase/`: HTTP/WebSocket clients (`auth.rs`, `postgrest/` for profiles/conversations/messages/polls/reactions_pins/phone_drop, `storage.rs`, `realtime.rs`) plus `LocalLoopbackStore` fallback when Supabase env vars are absent.
  - `commands/`: Tauri IPC handlers (`auth/` including `recovery.rs`, `contacts.rs`, `conversations/` including `lifecycle.rs`, `epoch_keys.rs`, `settings.rs`, `messages/` including `bookmarks.rs`, `delivery.rs`, `hydration.rs`, `link_preview.rs`, `media.rs`, `pins.rs`, `polls.rs`, `reactions.rs`, `rekey.rs`, `search.rs`, `outbox.rs`, `phone_drop.rs`, `preferences.rs`, `realtime.rs`, `spoiler.rs`, `updater.rs`, `dto.rs`).
  - `updater/mod.rs` & `bin/sign_release.rs`: Signed GitHub release auto-updater.
  - `lib.rs`: Initializes tracing, registers `privatetalk-media://` custom URI handler (chat media and `phone-drop/`), emits `window:focus_changed` and `session:locked`, and registers all Tauri commands.
- **Database (`supabase/`)**: PostgreSQL schema, `citext`, RLS policies, `SECURITY DEFINER` RPCs, `avatars` / `chat-media` storage buckets in `supabase/migrations/0001_private_talk_schema.sql` through `0018_phone_drop_two_way.sql`.

## Non-Negotiable Security Invariants

- **Zero Server Plaintext**: Never transmit raw passwords, private keys, plaintext messages, or plaintext chat media to Supabase. Keep split-credential derivation intact (`derive_supabase_auth_password` vs `derive_key_wrapping_key`).
- **No Keys Over IPC**: Private keys (`X25519`, `Ed25519`), wrapping keys, and raw epoch keys must never cross the Tauri IPC boundary to JavaScript.
- **No Unencrypted Temp Files**: Decrypted media attachments (`PNG`, `JPG`, `WEBP`, `GIF`, `MP4`, `WEBM`) must stay in `DecryptedMediaCache` and be served only via `privatetalk-media://localhost/<conversation_id>/<message_id>` with `Cache-Control: no-store`.
- **Fail Closed**: On `ChaCha20-Poly1305` AEAD or `Ed25519` signature verification failure, return `DecryptionStatus::VerificationFailed` with `text: None` and `attachment: None` (UI blocks content with a warning). Never fall back to unverified or plaintext payloads.
- **Zero-Leakage Errors & Logs**: Never log or include passwords, access/refresh tokens, private keys, or message plaintexts in `tracing` events, `AppError`, or `SupabaseError`. Wrap secrets in `Zeroizing` / `ZeroizeOnDrop`.
- **Group Key Rotation**: Adding a member shares epochs `1..=current_epoch`; removing a member (host-only) or leaving a group must increment `current_epoch` and distribute the new epoch key exclusively to remaining members.
- **Minimal Permissions & CSP**: Keep `src-tauri/capabilities/default.json` permissions and `src-tauri/tauri.conf.json` CSP tightly scoped.
- **Profile Isolation**: Preserve `PRIVATE_TALK_PROFILE` handling in `platform/dpapi.rs` (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`).
- **Authenticated Reply Binding & Cross-Conversation Fail-Closed Rejection**: `reply_to_message_id` must remain inside `EncryptedMessageEnvelope` and fail closed (`DecryptionStatus::VerificationFailed`) if self-referential or referencing a message outside the conversation.
- **Focus-Loss Privacy Shield**: Preserve full-viewport blur (`window:focus_changed`, `blur`, `visibilitychange`) across both authenticated and unauthenticated screens whenever the window is unfocused.

## Build, Check & Test Commands

Run checks relevant to your changes before claiming completion:

```powershell
# Frontend TypeScript check + Vite production build
npm run build

# Rust test suite (crypto negative tests, DPAPI roundtrip, group epoch rotation)
cargo test --manifest-path src-tauri/Cargo.toml

# Desktop dev server (note tauri.conf.json uses npm run dev / npm run build)
npm run tauri dev
```

Notes:
- `npm test` executes `vitest run` across unit and component test suites under `src/` (`*.test.ts`, `*.test.tsx`).
- Any change to cryptography, authentication, DPAPI storage, IPC boundaries, RLS, or network transport requires negative/adversarial tests in `src-tauri/tests/` verifying fail-closed rejection (Constitution Principle V).

## Change Checklists

- **Adding/modifying a Tauri IPC command or event**:
  1. Implement/update handler in `src-tauri/src/commands/` and register it in `tauri::generate_handler!` in `src-tauri/src/lib.rs`.
  2. Update `src/lib/tauri-client.ts` and `src/lib/types.ts`.
  3. Update `specs/001-private-talk-chat/contracts/tauri-ipc.md`.
- **Changing Supabase tables, RLS, or RPCs**:
  1. Add/update SQL in `supabase/migrations/` and matching client queries in `src-tauri/src/supabase/`.
  2. Keep `LocalLoopbackStore` behavior in `src-tauri/src/supabase/` consistent so offline/test flows stay accurate.
  3. Update `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`.

## Windows Shell & PR Hygiene

- **Code Search in `pwsh`**: `rg` is not on PATH; use `Get-ChildItem -Path <dir> -Recurse -Include <exts> | Select-String -Pattern "<regex>"`.
- **GitHub CLI in `pwsh`**: Quote `'@me'` (or pass the explicit login from `gh auth status`) so `pwsh` does not treat `@me` as a splatting operator, and pipe PR bodies via single-quoted here-string (`@' ... '@ | gh pr create --body-file -`).
- **Selective Staging**: Stage explicit feature paths rather than `git add -A` so untracked local agent/extension files and `__pycache__/` are not committed.
