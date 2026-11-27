# Research & Technical Decisions: Vault Messaging Expansion & Desktop Security Suite

**Feature**: `011-vault-messaging-expansion` | **Date**: 2026-11-27

All technical unknowns from `spec.md` are resolved below with strict adherence to the Bloop Constitution (v1.0.0) and minimal-dependency engineering (zero new Rust crates, zero new npm packages).

---

## 1. General Encrypted File Attachments (FR-001)

- **Decision**: Reuse the existing `chat-media` bucket (`50 MiB` limit, `application/octet-stream`), `AttachmentMetadata` inside `EncryptedMessageEnvelope`, and `encrypt_media_attachment`/`decrypt_media_attachment` (`ChaCha20-Poly1305` + SHA-256 + Ed25519). Replace the strict media-only extension check in `detect_chat_media_mime` with a lightweight extension-to-MIME lookup falling back to `application/octet-stream`. Introduce `AttachmentKind` (`image` | `video` | `file`) and `is_executable: bool` computed in Rust.
- **Security Hardening**:
  - `privatetalk-media://` custom URI protocol MUST serve only inline-safe media (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `video/mp4`, `video/webm`) and reject non-media attachments with `415 Unsupported Media Type` so WebView2 can never render or sniff HTML/SVG/JS attachments.
  - Non-media attachments expose `media_url: null` over IPC and render strictly as save-only file cards.
  - `is_executable` flags Windows executable/script extensions (`.exe`, `.bat`, `.cmd`, `.ps1`, `.msi`, `.vbs`, `.scr`, `.com`, `.pif`, `.lnk`, `.hta`, `.jar`, `.js`, `.jse`, `.wsf`, `.wsh`, `.reg`), including spoofed trailing-whitespace/case variants, triggering an explicit UI confirmation modal prior to `message_save_attachment`.
  - `message_save_attachment` runs `load_verified_media_bytes` (full Ed25519 + SHA-256 + AEAD verification) BEFORE opening the native Save File dialog, writes verified bytes directly from `Zeroizing<Vec<u8>>` to the user-selected destination, and never writes temp files or calls shell-open.
- **Rationale**: Zero storage schema changes, zero new crates (`mime_guess` unnecessary for a 25-line match table), and zero regression on existing media playback.
- **Alternatives Considered**:
  - Extension allowlist for documents/code: Rejected as fragile across developer/office formats (e.g., `.toml`, `.lock`, `.ipynb`, `.parquet`).
  - Serving general files over `privatetalk-media://` with `Content-Disposition: attachment`: Rejected to eliminate any WebView content-sniffing or XSS surface.

---

## 2. Automatic Vault Locking on Idle & Windows Session Lock (FR-002)

- **Decision**:
  - **Windows Session Lock (`Win+L`, user switch, screensaver lock, suspend)**: Register `WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)` on the main HWND and install a lightweight Win32 window subclass (`SetWindowSubclass`) in `src-tauri/src/platform/window.rs` (`#[cfg(windows)]`). On `WM_WTSSESSION_CHANGE` (`WTS_SESSION_LOCK`, `WTS_CONSOLE_DISCONNECT`, `WTS_REMOTE_DISCONNECT`) or `WM_POWERBROADCAST` (`PBT_APMSUSPEND`), if `preferences.lock_on_windows_lock` is `true` and an unlocked session exists, immediately zeroize active private/epoch keys in RAM synchronously (<1 ms) and dispatch `auth_lock_session_core` + `session:locked` event (<500 ms per SC-002).
  - **Idle Inactivity Auto-Lock**: Spawn a single Rust background task polling Windows `GetLastInputInfo` every 2 seconds. Compare `(GetTickCount() - lii.dwTime)` against `idle_lock_minutes` (`0` = Off, `5`, `15` [default], `30`). Extract a pure `should_idle_lock(idle_ms: u64, timeout_minutes: u32, is_unlocked: bool) -> bool` helper for deterministic unit tests.
  - **Win32 Feature Flags**: Enable `Win32_System_RemoteDesktop` and `Win32_UI_Input_KeyboardAndMouse` on the existing `windows = "0.58"` dependency. Zero new crates.
- **Rationale**: `GetLastInputInfo` works accurately whether Bloop is focused, unfocused, minimized to tray, playing video, or showing a native file dialog, with zero WebView mouse/key IPC chatter.
- **Alternatives Considered**:
  - Frontend `window.addEventListener("mousemove" | "keydown")` idle timer: Rejected because it stops receiving input when minimized to tray or while interacting with native dialogs, and requires trusting WebView timers for a security boundary.
  - `SetWindowsHookEx` global input hooks: Rejected as overly invasive (antivirus false positives) and unnecessary when `GetLastInputInfo` provides system idle ticks cleanly.

---

## 3. Contact Requests, Removal & Blocking (FR-003, Coordinated with `010-fix-audit-findings`)

- **Decision**: Preserve `public.contacts` strictly for **accepted mutual contacts** (guaranteeing zero disruption to pre-existing contacts and existing RLS policies) and add two minimal tables in `supabase/migrations/0007_vault_messaging_expansion.sql`:
  - `public.contact_requests` (`id`, `requester_id`, `recipient_id`, `created_at`; `UNIQUE (requester_id, recipient_id)`).
  - `public.user_blocks` (`blocker_id`, `blocked_id`, `created_at`; `PRIMARY KEY (blocker_id, blocked_id)`).
  - Add `SECURITY DEFINER` helper `public.is_blocked_between(a uuid, b uuid)` and enforce `NOT is_blocked_between(...)` inside `send_contact_request`, `create_conversation_with_keys`, and `conversation_members_insert_contact_or_self`.
  - Revoke `EXECUTE` on legacy unilateral `public.add_mutual_contact(text)` from `authenticated` so no client can bypass recipient consent.
  - Reconcile simultaneous mutual requests inside `send_contact_request`: if the target already has a pending request to the caller, delete the pending request and insert mutual `public.contacts` rows atomically.
- **Rationale**: Shares one unified schema with `010-fix-audit-findings` Audit #5, keeps `public.contacts` semantics clean (accepted-only), and enforces fail-closed checks at the database RLS/RPC boundary as well as in `LocalLoopbackStore`.
- **Alternatives Considered**:
  - Adding a `status` column to `public.contacts`: Rejected because every existing `EXISTS (SELECT 1 FROM public.contacts ...)` policy and query would silently accept `pending` or `blocked` rows unless audited and rewritten everywhere.

---

## 4. Encrypted Full-History & Global Search (FR-004)

- **Decision**: Implement a RAM-only `SearchIndex` in `src-tauri/src/state/search_index.rs` storing `Zeroizing<String>` normalized text and attachment filenames keyed by `(conversation_id, message_id)`.
  - Automatically ingest verified messages during `message_load_initial`, `message_list`, `message_send`, `message_edit`, and realtime `message_upsert`; update on edit; remove on `message_remove` and `conversation_leave_group`.
  - On `search_messages(query, conversation_id?)`, incrementally backfill any unsynced historical pages (`list_messages` in 500-row batches) for the target conversation (or all accessible conversations for global search), verify Ed25519 + ChaCha20-Poly1305 locally, index ONLY `DecryptionStatus::Verified` non-removed rows, and execute case-insensitive local substring matching in Rust.
  - Clear and zeroize `SearchIndex` completely inside both `auth_lock_session_core` and `auth_logout_core`. Zero search files ever touch disk.
  - Add `message_list_around(conversation_id, target_message_id, window)` so clicking an older match (outside the initial 50 messages) fetches and displays the surrounding timeline window cleanly.
- **Rationale**: Linear scan over 10,000 `Zeroizing<String>` entries in Rust takes ~2 ms (~500x faster than SC-004's 1 s budget), uses ~2–5 MB RAM, adds zero dependencies (no SQLCipher/Tantivy), and guarantees zero plaintext persistence on disk (Constitution Principle III).
- **Alternatives Considered**:
  - Local SQLCipher / encrypted SQLite FTS5 file: Rejected due to heavy native C build dependency (`rusqlite`/`libsqlite3-sys`), extra key-management surface on disk, and overkill for single-user desktop chat scale.
  - Server-side blind-index / tokenized search: Rejected because deterministic token hashes leak term frequency and word equality to the server (violates Constitution Principle I & II).

---

## 5. Offline Outbox Queue & Failed-Message Retry (FR-005)

- **Decision**: Persist `outbox: Vec<OutboxEntry>` inside `DpapiProtectedSession` (with `#[serde(default)]` and full zeroization in `Drop`), backed by a serialized async flush coordinator (`outbox_flush_lock: tokio::sync::Mutex<()>`) in `AppState`.
  - `outbox_enqueue` validates payload (non-empty text or attachment <= 50 MiB), stores the item with `client_id: Uuid` and `status: Queued`, emits `outbox:updated`, and spawns a flush pass.
  - For file paths (`attachment_path`), store the path string in `OutboxEntry`; if the file is missing/unreadable on flush, transition directly to `Failed` with a clear error rather than retrying infinitely (Edge Case #4).
  - For clipboard-pasted images (`pasted_attachment`), store raw bytes only in RAM (`AppState.outbox_pasted_blobs: Mutex<HashMap<Uuid, Zeroizing<Vec<u8>>>>`, cleared on lock/logout) so `session.dpapi` stays compact and zero unencrypted temp files are written; if evicted across restart, mark `Failed`.
  - On `NETWORK_ERROR`, keep item `Queued` and flush automatically when `online` event or Realtime reconnect calls `outbox_flush`. On non-network errors (`FORBIDDEN`, `IO_ERROR`, `FILE_TOO_LARGE`, `MESSAGE_REMOVED`, `VERIFICATION_FAILED`), mark `Failed { error_message }`.
  - While `is_locked == true`, `outbox_flush` exits immediately; `auth_unlock_session` resumes flushing; `auth_logout_core` purges all outbox entries when `session.dpapi` is deleted.
- **Rationale**: Reuses Windows DPAPI session sealing, honors `PRIVATE_TALK_PROFILE` isolation automatically, preserves submission order via single-flight flush lock, and requires zero extra files or crates.
- **Alternatives Considered**:
  - Frontend `localStorage` outbox queue: Rejected because `localStorage` is unencrypted on disk (violates Constitution Principle III) and cannot safely hold pending E2EE attachments or pause on Rust Quick Lock.

---

## 6. Fenced Code Blocks, Blockquotes & Forwarding / Multi-Select (FR-006, FR-010)

- **Decision**:
  - **Code Blocks & Blockquotes**: Add a pure block-level parser `parseMessageBlocks(text: string): MessageBlock[]` in `src/lib/formatting.ts` recognizing triple-backtick fenced blocks (with optional language tag, verbatim indentation, unclosed-fence fallback to plain paragraph) and `>` line-prefixed blockquotes. Inside paragraphs and blockquotes, delegate directly to existing inline formatting (`splitMessageTextIntoFormatSegments`), linkification, `@mention`, and `<mark>` search highlighting. Zero markdown libraries added.
  - **Authenticated Forwarding**: Extend `EncryptedMessageEnvelope` in `src-tauri/src/crypto/aead.rs` with `#[serde(default, skip_serializing_if = "is_false")] pub is_forwarded: bool`. Implement `message_forward(source_conversation_id, message_ids, target_conversation_id)` in `src-tauri/src/commands/messages.rs`:
    1. Verify membership in source and target conversations; cap batch at 50 messages.
    2. Decrypt and verify Ed25519 + ChaCha20-Poly1305 on every selected message BEFORE sending any forwarded message (fail-closed: if ANY selected message is `Removed` or fails verification, abort the entire forward request).
    3. For messages with attachments, call `load_verified_media_bytes` (RAM-only `Zeroizing<Vec<u8>>`), re-encrypt under the target conversation's active epoch key (running `ensure_group_rekeyed_for_send` if needed), upload ciphertext to `chat-media/<target_conv_id>/<new_msg_id>.bin`, and insert the freshly encrypted+signed message with `is_forwarded: true` and `reply_to_message_id: None`.
- **Rationale**: Keeps `is_forwarded` cryptographically authenticated and server-opaque, never leaks source conversation IDs, and prevents unverified content propagation.
- **Alternatives Considered**:
  - Copying `media_object_path` across conversations: Rejected because media AEAD keys and AAD are bound to `(source_conv_id, source_msg_id, source_epoch)` and target members lack source epoch keys.
  - Adding `marked` or `react-markdown`: Rejected for XSS attack surface and bundle size when only two block constructs are needed.

---

## 7. Password Change & Offline Recovery Key (FR-007, FR-008)

- **Decision**:
  - **Change Password (`auth_change_password`)**:
    1. Locally verify `current_password` by deriving `old_wrapping_key` (`Argon2id` + stored `kdf_salt`) and unwrapping `wrapped_priv_keys`, confirming derived public keys match the active session's `IdentityKeyPair` (fail-closed on mismatch).
    2. Validate `new_password` (>= 8 chars). Generate fresh 16-byte `new_kdf_salt`, derive `new_wrapping_key`, wrap the existing `IdentityKeyPair` -> `new_wrapped_priv_keys` (92 bytes), and derive `new_auth_password = derive_supabase_auth_password(username, new_password)`.
    3. Update GoTrue password via `PUT /auth/v1/user` (`{ "password": new_auth_password }`) using the user's Bearer JWT, then update `public.profile_key_backups` (`wrapped_priv_keys`, `kdf_salt`). If the backup update fails, roll back `PUT /auth/v1/user` to `old_auth_password` so server auth and key backup never diverge (Edge Case #6). Commit updated `wrapped_priv_keys` and `kdf_salt` to local DPAPI session only after both succeed.
  - **Offline Recovery Key (`auth_generate_recovery_key`, `auth_recovery_key_status`, `auth_recover_account`)**:
    - Generate 160 bits (20 random bytes from `OsRng`), encode as 32 Crockford Base32 characters grouped as `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX` (case-insensitive on input, strips dashes/spaces, unambiguous alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`).
    - Apply **split-credential HKDF-SHA256** (identical pattern to password login):
      - `recovery_auth_token = hex(HKDF(salt="privatetalk-recovery-auth-v1:" || lower(username), ikm=recovery_bytes, info="recovery-auth"))` -> sent to server and stored ONLY as a bcrypt hash (`crypt(token, gen_salt('bf', 10))`) in `profile_key_backups.recovery_auth_hash`.
      - `recovery_wrapping_key = HKDF(salt=recovery_kdf_salt, ikm=recovery_bytes, info="recovery-key-wrap")` -> wraps `(x25519_private || ed25519_private)` via `ChaCha20-Poly1305` (92 bytes, AAD `b"privatetalk-recovery-keys-v1"`). Never leaves the device.
    - Store `recovery_wrapped_priv_keys`, `recovery_kdf_salt`, `recovery_auth_hash`, `recovery_updated_at`, `recovery_failed_attempts`, and `recovery_locked_until` on `public.profile_key_backups`. Regenerating overwrites all recovery columns, immediately invalidating prior keys.
    - **Signed-Out Recovery Flow**:
      1. `fetch_recovery_backup(p_username, p_recovery_auth_token)` (`SECURITY DEFINER`, `GRANT TO anon, authenticated`): verifies `recovery_auth_hash`, enforces 5-attempt / 15-minute lockout, returns `{ recovery_wrapped_priv_keys, recovery_kdf_salt }` or uniform `INVALID_RECOVERY_KEY` (zero user enumeration).
      2. Client unwraps `IdentityKeyPair` locally with `recovery_wrapping_key` (fails closed on tamper), re-wraps under `new_password` + fresh `new_kdf_salt`, and derives `new_auth_password`.
      3. `complete_account_recovery(p_username, p_recovery_auth_token, p_new_auth_password, p_new_wrapped_priv_keys, p_new_kdf_salt)` (`SECURITY DEFINER`, `GRANT TO anon, authenticated`): re-verifies `recovery_auth_hash` under `FOR UPDATE`, atomically updates `auth.users.encrypted_password = extensions.crypt(p_new_auth_password, extensions.gen_salt('bf', 10))` and `public.profile_key_backups` in one transaction.
      4. Client immediately calls `auth_login_core(username, new_password)` to obtain fresh GoTrue JWTs and seal the local DPAPI session.
- **Rationale**: Preserves zero-server-plaintext (Constitution Principles I–II), needs no email delivery (synthetic `@privatetalk.internal` accounts), needs no `service_role` key in the desktop binary, and uses existing `pgcrypto` + `argon2` + `hkdf` + `chacha20poly1305`.
- **Alternatives Considered**:
  - Supabase email password reset: Impossible because Bloop accounts use synthetic non-routable `@privatetalk.internal` emails.
  - Storing raw recovery key hash as GoTrue secondary password: Not supported by GoTrue.

---

## 8. Notification Sounds, Mentions-Only Mode & Custom Windows Titlebar (FR-009, FR-011)

- **Decision**:
  - **Alert Modes (`all` | `mentions_only` | `muted`)**: Add `#[serde(default)] pub conversation_alert_modes: HashMap<Uuid, ConversationAlertMode>` to `DpapiProtectedSession`, auto-migrating legacy `muted_conversation_ids` to `Muted` on load.
    - Add a small Rust helper `message_mentions_user(text: &str, username: &str) -> bool` mirroring `src/lib/formatting.ts` so both Rust desktop notifications and frontend in-app toasts evaluate identical `@mention` + direct-reply (`reply_to.sender_id == sess.user_id`) rules.
    - While `is_locked == true`, `mentions_only` conversations stay silent (fail quiet/private, Edge Case #8); `all` continues emitting sealed notifications; `muted` stays silent and excluded from unread totals.
  - **Notification Sound**: Add `notification_sound_enabled: bool` (default `true`) to `DesktopPreferences`. Bundle a tiny (~6 KB) synthesized local WAV file `src/assets/notify-chime.wav` (allowed by `media-src 'self'`). Play via a single helper `playNotificationChime()` on qualifying non-active toasts and when Rust emits `notification:play_sound` for unfocused qualifying desktop alerts.
  - **Custom Windows Titlebar & Backdrop**:
    - Set `"decorations": false` in `src-tauri/tauri.conf.json` and add minimal window permissions (`core:window:allow-minimize`, `allow-toggle-maximize`, `allow-close`, `allow-start-dragging`, `allow-is-maximized`) in `src-tauri/capabilities/default.json`.
    - Add `Win32_Graphics_Dwm` feature to existing `windows = "0.58"` crate. In `src-tauri/src/platform/window.rs` (`#[cfg(windows)]`), apply `DwmSetWindowAttribute` for `DWMWA_WINDOW_CORNER_PREFERENCE` (`DWMWCP_ROUND`), `DWMWA_USE_IMMERSIVE_DARK_MODE` (synced with theme toggle via `window_set_theme(dark: bool)`), and best-effort `DWMWA_SYSTEMBACKDROP_TYPE` (`DWMSBT_MAINWINDOW` on Win11 22621+, ignoring unsupported error cleanly on Win10).
    - Render a 32px `Titlebar` component at the root of `App.tsx` above the privacy blur container so focus-loss blur covers the entire workspace while window drag and caption controls remain accessible (Edge Case #7).
- **Rationale**: Zero third-party chrome frameworks, clean Windows 10/11 fallback, exact theme parity in dark/light modes and 100%–200% DPI.
- **Alternatives Considered**:
  - `window-vibrancy` / `tauri-plugin-decorum` crates: Rejected to minimize third-party native dependencies (Constitution Dependency Hygiene) when `DwmSetWindowAttribute` is ~25 lines using the already-installed `windows` crate.
