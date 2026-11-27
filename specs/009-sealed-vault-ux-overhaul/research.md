# Phase 0 Research: Sealed Vault UI Redesign, Quality Fixes & Tier 1 Messaging Upgrades

**Feature**: `009-sealed-vault-ux-overhaul`  
**Date**: 2026-11-26  

---

## R-001: End-to-End Encrypted Emoji Reactions Architecture

- **Decision**: Store one encrypted reaction state row per `(conversation_id, message_id, user_id)` in `public.message_reactions`, containing an `Ed25519`-signed, `ChaCha20-Poly1305`-encrypted `EncryptedReactionEnvelope { emojis: Vec<String> }` bound to `(conversation_id, message_id, user_id, epoch)`.
- **Rationale**:
  - **Zero Server Plaintext & Count Privacy**: Storing a participant's active reactions for a message in a single row prevents exposing emoji choices or per-user multi-emoji cardinality on the server. Removing the last emoji deletes the `(conversation_id, message_id, user_id)` row.
  - **Deterministic Rapid-Toggle Convergence**: Composite primary key `(conversation_id, message_id, user_id)` makes duplicate reaction rows per user structurally impossible in PostgreSQL and `LocalLoopbackStore`, while separate rows per `user_id` prevent cross-user write contention.
  - **Group Key Rotation Compatibility**: Recording `epoch` on each reaction row allows active members (who possess historical epoch keys `1..=current_epoch`) to verify and decrypt reactions created prior to key rotation, while RLS (`is_conversation_member`) and `needs_rekey` rotation prevent removed/departed members from reading or submitting reactions.
  - **Realtime Delete Completeness**: Because `(conversation_id, message_id, user_id)` is the primary key, PostgreSQL `REPLICA IDENTITY DEFAULT` includes `conversation_id` and `message_id` in `old_record` on `DELETE` events without requiring `REPLICA IDENTITY FULL`.
- **Alternatives Considered**:
  - *One row per `(message_id, user_id, emoji)`*: Rejected because plaintext `emoji` violates Constitution Principle II, and deterministic HMAC per emoji leaks cross-user emoji equality to the server.
  - *Embedding reactions inside `messages.ciphertext`*: Rejected because non-senders cannot `UPDATE` another sender's message row or sign with the original sender's `Ed25519` key.

---

## R-002: Bulk "Mark All as Read" Performance (`SC-003`)

- **Decision**: Add a single `SECURITY DEFINER` PostgreSQL RPC `public.mark_all_conversations_read()` (mirrored in `LocalLoopbackStore`) exposed via Tauri IPC command `conversation_mark_all_read`.
- **Rationale**: The existing client loop called `message_list(conversationId, 50)` followed by `message_mark_seen` for every unread conversation, causing `O(N)` HTTP roundtrips and unnecessary decryption of up to `50 * N` ciphertexts. A single set-based `INSERT INTO public.message_reads ... SELECT ... ON CONFLICT DO NOTHING` clears all unread incoming messages across all member conversations in one database roundtrip (< 50 ms for 25+ chats) without touching ciphertext.
- **Alternatives Considered**:
  - *Parallelizing `message_mark_seen` per conversation using `latest_message_id`*: Still issues `N` RPC/PostgREST calls instead of 1 atomic statement.

---

## R-003: Quick-Lock Cryptographic & Memory Boundary (`FR-015`, `SC-006`)

- **Decision**: Extend `DpapiProtectedSession` (`#[serde(default)]` for backward compatibility) with `is_locked: bool`, `wrapped_priv_keys: Option<Vec<u8>>` (92-byte Argon2id + ChaCha20-Poly1305 bundle), and `kdf_salt: Option<Vec<u8>>` (16 bytes). On `auth_lock_session`, immediately purge `media_cache`, `media_descriptor_cache`, `avatar_cache`, and `profile_cache`, zeroize `x25519_private_key`, `ed25519_private_key`, and `cached_epoch_keys` in both RAM and `session.dpapi`, set `is_locked = true`, block `privatetalk-media://` (`403`) and data IPC commands (`SESSION_LOCKED`), and force background notifications to `Sealed` mode without decrypting incoming messages. On `auth_unlock_session(password)`, verify the password by unwrapping `wrapped_priv_keys` via `derive_key_wrapping_key` + `unwrap_private_key_bundle` (falling back to `auth_login_core` if `wrapped_priv_keys` was not yet cached on a legacy session).
- **Rationale**:
  - Purges decrypted content AND raw private keys from active process memory and `session.dpapi` in < 10 ms (well under the 200 ms `SC-006` target) with zero network latency on lock.
  - Persists lock state across application restarts (`is_locked = true` in `session.dpapi`) so relaunching Bloop cannot bypass the lock screen.
  - Reuses the existing vetted `Argon2id` + `ChaCha20-Poly1305` key-bundle unwrap primitive (`crypto/keys.rs`) for offline-capable, fail-closed password verification.
- **Alternatives Considered**:
  - *UI-only overlay lock flag in `localStorage`*: Rejected because `localStorage` is trivially editable, leaves decrypted media/keys in Rust RAM, and auto-restores unlocked state via `auth_restore_session` on restart.
  - *Full logout on Quick Lock*: Rejected because it deletes username context, muted preferences, and prevents sealed background tray presence (`US5`).

---

## R-004: Synced Mute, Notification Privacy & Windows Toast Activation (`FR-013`, `FR-014`)

- **Decision**:
  1. Persist per-user `muted_conversation_ids: Vec<Uuid>` inside `DpapiProtectedSession` (`#[serde(default)]`) and non-secret device settings (`notification_privacy: NotificationPrivacyMode` defaulting to `Sealed`, `close_to_tray: bool` defaulting to `true`) in `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json`, synchronized via `preferences_get` / `preferences_update` IPC commands.
  2. Filter `muted_conversation_ids` out of `compute_total_unread` (taskbar `ITaskbarList3` badge) and suppress background Windows notifications for muted chats in Rust.
  3. Register `app.notification().on_action(...)` from the already-installed `tauri-plugin-notification = "2"` crate, mapping each toast's integer `id` to `conversation_id` in a bounded 64-entry `LruCache<i32, Uuid>`. Clicking a toast unminimizes/focuses the main window and emits `notification:open_conversation` (queued in UI state until unlock if Quick-Locked).
- **Rationale**: Eliminates the split-brain state between `localStorage` and Rust background tasks, protects muted conversation IDs inside Windows DPAPI, and implements click-to-open using existing crate dependencies (`0` new crates or permissions).
- **Alternatives Considered**:
  - *Adding a separate WinRT COM activator crate*: Unnecessary because `tauri-plugin-notification` 2.8.1 already provides desktop `on_action` callbacks over `tauri-winrt-notification`.

---

## R-005: Windows System Tray Lifecycle (`FR-015`)

- **Decision**: Enable the built-in `tray-icon` feature on `tauri = { version = "2", features = ["tray-icon"] }` (whose underlying `tray-icon` and `muda` crates are already present in `Cargo.lock`). Build `platform/tray.rs` with `TrayIconBuilder` + native menu (`Open Bloop`, `Lock Session`, `Quit Bloop`) and intercept `tauri::WindowEvent::CloseRequested` to `window.hide()` when `close_to_tray` is enabled and `quitting` is `false`.
- **Rationale**: Zero external crates added, native Win32 tray menu ergonomics, clean process exit on `Quit Bloop` and updater relaunch.
- **Alternatives Considered**:
  - *Minimizing to taskbar instead of hiding to system tray*: Does not satisfy `FR-015` system tray requirement.

---

## R-006: Zero-Flash Startup Theme & Version + CSP Compliance (`FR-002`, `FR-011`, `SC-001`)

- **Decision**:
  1. Remove hardcoded `class="dark"` from `index.html` and load a synchronous `<script src="/theme-init.js"></script>` from `public/theme-init.js` in `<head>` before stylesheets to apply `.dark` and root `fontSize` from `localStorage` prior to first paint.
  2. Inject `__APP_VERSION__` from `package.json` via Vite `define` in `vite.config.ts` so `INITIAL_UPDATE_STATUS.current_version` matches the installed version on frame 1.
  3. Provide `avatar_preview_file` in Rust (validating `<= 5 MB` and PNG/JPEG/WEBP magic bytes and returning a `data:image/...;base64,...` URL) so `ProfileModal` renders an immediate circular avatar preview before saving without adding `fs` plugin permissions.
- **Rationale**: `tauri.conf.json` enforces `default-src 'self'` without `script-src 'unsafe-inline'` (blocking inline `<script>` tags) while allowing `img-src 'self' data:`. External `/theme-init.js` and `data:` avatar previews preserve the locked-down CSP and minimal Tauri capabilities without relaxation.
- **Alternatives Considered**:
  - *Adding `'unsafe-inline'` to `script-src` in `tauri.conf.json`*: Rejected per Constitution Principle I (Minimal Permissions & CSP).

---

## R-007: Sealed Vault Palette, Layout & Accessibility (`FR-001`–`FR-009`, `SC-002`, `SC-007`)

- **Decision**:
  - **Palette**: Align dark ("Sealed Vault Mica": `#090D14` canvas, `#101722` surface, `#0B5CAD` own bubble, `#0A66C2` primary button fill, `#4DA3FF` accent foreground) and light ("Cerulean Daylight": `#F4F7FB` canvas, `#FFFFFF` surface, `#0A66C2` own bubble & primary button fill, `#0369A1` accent foreground) tokens to `src/assets/app-icon.png`, maintaining >= 4.5:1 contrast across all text/surface pairs.
  - **Workspace Layout**: Two-pane primary layout (`Sidebar` with bottom `UserStatusDock` + central stage) plus collapsible `VaultInspector` (`320px` docked side-by-side at `>= 1120px` window width, responsive right-edge overlay drawer below `1120px` down to `900px` `minWidth`).
  - **Zero New UI Dependencies**: Build `ContextMenu`, `VaultInspector`, `LockScreen`, and `ReactionBar` with existing React 19 + Tailwind CSS v4 + `lucide-react` patterns (`createPortal`, roving `ArrowUp`/`ArrowDown` focus, `Escape`/backdrop close).
- **Rationale**: Matches existing component conventions (`QuickSwitcherModal`, `ProfileModal`, `MediaViewer`) without introducing third-party UI bundle weight or dependency risk.
- **Alternatives Considered**:
  - *Installing `@radix-ui/react-context-menu` and `@radix-ui/react-dialog`*: Rejected under Constitution Dependency Hygiene and Ponytail minimal-dependency rules because existing lightweight portal + ARIA patterns cover 100% of requirements in < 150 lines.
