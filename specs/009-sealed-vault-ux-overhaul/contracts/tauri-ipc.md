# Contract: Tauri IPC Additions, System Tray, Notifications & Sealed Vault UI

**Feature**: `009-sealed-vault-ux-overhaul`  
**Date**: 2026-11-26  
**Extends**: `specs/001-private-talk-chat/contracts/tauri-ipc.md`  

---

## 1. Security & Boundary Invariants

1. **Quick-Lock Enforcement Across IPC & Custom Protocol**:
   - While `DpapiProtectedSession.is_locked == true`, `ensure_active_session()` returns `Err(AppError { code: "SESSION_LOCKED", message: "Session is locked." })` for every data/messaging/profile/contact command, and `privatetalk-media://` returns HTTP `403 FORBIDDEN`.
   - Only `auth_session_status`, `auth_unlock_session`, `auth_logout`, `auth_login`, `auth_register`, `preferences_get`, `preferences_update`, and `update_*` commands are callable while locked.
2. **Zero-Plaintext & Fail-Closed Reactions**:
   - Raw reaction keys never cross IPC. `MessageDto.reactions` exposes only verified aggregate `{ emoji, count, reacted_by_me }` entries; any reaction row failing `Ed25519` verification, `ChaCha20-Poly1305` decryption, conversation/message AAD binding, or allowlist validation is dropped fail-closed in Rust.
3. **Locked-Down CSP & Capabilities Preserved**:
   - `src-tauri/capabilities/default.json` and `src-tauri/tauri.conf.json` CSP remain unchanged (`default-src 'self'`, no `'unsafe-inline'` scripts, no `fs` WebView plugin).

---

## 2. New & Updated Tauri Commands (`invoke`)

| Command | Arguments | Return Type | Behavior |
|---------|-----------|-------------|----------|
| `auth_restore_session` | `{}` | `Result<SessionRestoreDto, AppError>` | Loads `session.dpapi`. Returns `{ status: "unauthenticated" }` if absent/invalid; `{ status: "locked", locked_username, locked_display_name, profile: null, muted_conversation_ids: [] }` if `is_locked == true` (without unlocking keys); or refreshes tokens, connects Realtime, refreshes unmuted taskbar badge, and returns `{ status: "unlocked", profile, muted_conversation_ids }` if unlocked. |
| `auth_lock_session` | `{}` | `Result<SessionRestoreDto, AppError>` | Clears `media_cache`, `media_descriptor_cache`, `avatar_cache`, and `profile_cache`; zeroizes `x25519_private_key`, `ed25519_private_key`, and `cached_epoch_keys` in RAM and `session.dpapi`; sets `is_locked = true`; clears taskbar badge to `0`; returns `"locked"` `SessionRestoreDto`. Completes in `< 200 ms` with zero network I/O. |
| `auth_unlock_session` | `{ password: string }` | `Result<SessionRestoreDto, AppError>` | Verifies `password` fail-closed against `wrapped_priv_keys` + `kdf_salt` via `Argon2id` + `ChaCha20-Poly1305` (or `auth_login_core` fallback for legacy pre-009 sessions), restores private keys into `session.dpapi` with `is_locked = false`, reconnects Realtime, refreshes taskbar badge, and returns `"unlocked"` `SessionRestoreDto`. |
| `avatar_preview_file` | `{ file_path: string }` | `Result<String, AppError>` | Validates selected local file (`<= 5 MB`, valid PNG/JPEG/WEBP magic bytes) in Rust and returns a `data:<mime>;base64,...` preview URL for instant circular rendering in `ProfileModal` prior to saving. |
| `preferences_get` | `{}` | `Result<DesktopPreferencesDto, AppError>` | Returns `{ notification_privacy, close_to_tray }` from `AppState`. |
| `preferences_update` | `{ notification_privacy?: NotificationPrivacyMode, close_to_tray?: bool, muted_conversation_ids?: Vec<string> }` | `Result<DesktopPreferencesDto, AppError>` | Atomically updates `preferences.json` (`notification_privacy`, `close_to_tray`) and, when an authenticated session is active, updates `DpapiProtectedSession.muted_conversation_ids` and immediately recalculates the Windows taskbar unread badge. |
| `conversation_mark_all_read` | `{}` | `Result<u32, AppError>` | Calls `public.mark_all_conversations_read()` RPC in one bulk query (without fetching/decrypting message histories), refreshes the Windows taskbar unread badge to `0`, and returns the count of newly marked messages. |
| `message_toggle_reaction` | `{ conversation_id: string, message_id: string, emoji: string }` | `Result<Vec<ReactionSummaryDto>, AppError>` | Validates `emoji` in `CURATED_REACTION_EMOJIS`, verifies target message belongs to `conversation_id` and is non-removed & `Verified`, auto-rotates group epoch key if `needs_rekey == true`, toggles `emoji` in caller's reaction set (enforcing `<= 20` distinct emojis on the message), encrypts & signs updated `EncryptedReactionEnvelope` (or deletes row when empty), and returns updated `Vec<ReactionSummaryDto>`. |

---

## 3. New & Updated Tauri Events (`Rust -> WebView`)

| Event Name | Payload DTO | Trigger Condition |
|------------|-------------|-------------------|
| `realtime:reactions_changed` | `{ conversation_id: string, message_id: string, reactions: Vec<ReactionSummaryDto> }` | `postgres_changes` `INSERT` / `UPDATE` / `DELETE` on `public.message_reactions` for an unlocked session. |
| `session:locked` | `SessionRestoreDto` | Triggered when session locks via Windows system tray `Lock Session` action so WebView immediately purges UI state and renders `LockScreen`. |
| `notification:open_conversation` | `{ conversation_id: string }` | User clicks a Windows desktop toast notification. Main window restores/focuses; if unlocked, UI opens `conversation_id` immediately; if locked, UI queues `conversation_id` and opens it upon successful `auth_unlock_session`. |

---

## 4. Sealed Vault Design Tokens & Ergonomics Contract

- **Color Palette (`src/styles/globals.css`)**:
  - **Dark ("Sealed Vault Mica")**: `--bg-canvas: #090D14`, `--bg-surface: #101722`, `--bg-surface-elevated: #162030`, `--bg-bubble: #0B5CAD`, `--bg-bubble-peer: #141D2B`, `--accent-primary: #0A66C2`, `--accent-text: #4DA3FF`, `--text-primary: #F8FAFC`, `--text-muted: #94A3B8`.
  - **Light ("Cerulean Daylight")**: `--bg-canvas: #F4F7FB`, `--bg-surface: #FFFFFF`, `--bg-surface-elevated: #F8FAFC`, `--bg-bubble: #0A66C2`, `--bg-bubble-peer: #EDF2F7`, `--accent-primary: #0A66C2`, `--accent-text: #0369A1`, `--text-primary: #0F172A`, `--text-muted: #475569`.
  - All primary/muted/on-accent text pairings maintain `>= 4.5:1` contrast (`SC-007`).
- **Workspace Shell**:
  - Two-pane layout (`Sidebar` with bottom `UserStatusDock` + central conversation stage) with zero separate leftmost icon rail.
  - Collapsible right-hand `VaultInspector` (`320px` width; docked inline at `>= 1120px` viewport width, right-aligned overlay drawer with `Escape`/backdrop close at `< 1120px`).
  - Channel fingerprint (`channel_fingerprint`) is rendered **only** inside `VaultInspector`'s collapsible Safety Verification section, keeping `ChatHeader` free of raw hex strings.
