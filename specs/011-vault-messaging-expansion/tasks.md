# Tasks: Vault Messaging Expansion & Desktop Security Suite

**Input**: Design documents from `/specs/011-vault-messaging-expansion/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`

**Tests**: Required for all security-sensitive workflows (cryptography, auth, DPAPI storage, IPC boundaries, RLS, forwarding, recovery) per Bloop Constitution Principle V (Test-First Verification & Security Gates).

**Organization**: Tasks are grouped by User Story (`US1`–`US8`) in priority order (`P1` → `P2` → `P3`) so each story is an independently testable increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US8]`); omitted in Setup, Foundational, and Polish phases
- All descriptions specify exact project-relative file paths and verbatim constraints from `data-model.md` and `contracts/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Enable required Win32 feature flags on existing `windows` crate, configure frameless window capabilities, and add the bundled local notification audio asset (zero new crates or npm packages).

- [X] T001 Enable `Win32_System_RemoteDesktop`, `Win32_UI_Input_KeyboardAndMouse`, and `Win32_Graphics_Dwm` features on the existing `windows = "0.58"` dependency in `src-tauri/Cargo.toml`
- [X] T002 [P] Set `"decorations": false` on the `"main"` window in `src-tauri/tauri.conf.json` and add `"core:window:allow-minimize"`, `"core:window:allow-toggle-maximize"`, `"core:window:allow-close"`, `"core:window:allow-start-dragging"`, and `"core:window:allow-is-maximized"` to `src-tauri/capabilities/default.json`
- [X] T003 [P] Add a tiny (~6 KB) synthesized local WAV chime asset at `src/assets/notify-chime.wav` for offline notification sound playback under `media-src 'self'`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared database migration, DPAPI/preferences schema extensions, `LocalLoopbackStore` data models, and frontend IPC DTO types that multiple user stories build on.

**⚠️ CRITICAL**: Complete Phase 2 before starting any user story phase.

- [X] T004 Create `supabase/migrations/0007_vault_messaging_expansion.sql` defining `public.contact_requests` (`UNIQUE (requester_id, recipient_id)`, `CHECK (requester_id <> recipient_id)`, participant-only `SELECT` RLS), `public.user_blocks` (`PRIMARY KEY (blocker_id, blocked_id)`, `CHECK (blocker_id <> blocked_id)`, blocker-only `SELECT` RLS), `public.is_blocked_between(a uuid, b uuid)`, hardened `conversation_members_insert_contact_or_self` and `create_conversation_with_keys` block checks, `REVOKE ALL ON FUNCTION public.add_mutual_contact(text) FROM PUBLIC, authenticated`, contact/block `SECURITY DEFINER` RPCs (`send_contact_request`, `respond_contact_request`, `cancel_contact_request`, `remove_contact`, `block_user`, `unblock_user`), `public.profile_key_backups` recovery columns (`recovery_wrapped_priv_keys bytea NULL CHECK (octet_length = 92)`, `recovery_kdf_salt bytea NULL CHECK (octet_length = 16)`, `recovery_auth_hash text NULL`, `recovery_updated_at timestamptz NULL`, `recovery_failed_attempts integer NOT NULL DEFAULT 0`, `recovery_locked_until timestamptz NULL`), recovery RPCs (`set_recovery_key_backup`, `get_recovery_key_status`, `fetch_recovery_backup`, `complete_account_recovery`), and Realtime publication entries for `contact_requests` and `user_blocks`
- [X] T005 [P] Extend `DesktopPreferences` in `src-tauri/src/platform/preferences.rs` with `#[serde(default)]` fields `lock_on_windows_lock: bool` (default `true`), `idle_lock_minutes: u32` (default `15`, valid values `{0, 5, 15, 30}`), and `notification_sound_enabled: bool` (default `true`)
- [X] T006 [P] Extend `DpapiProtectedSession` in `src-tauri/src/platform/dpapi.rs` with `ConversationAlertMode` (`all | mentions_only | muted`, default `all`), `OutboxStatus` (`queued | sending | failed`), `OutboxEntry`, `#[serde(default)] conversation_alert_modes: HashMap<Uuid, ConversationAlertMode>` (migrating legacy `muted_conversation_ids` entries to `Muted` on load), and `#[serde(default)] outbox: Vec<OutboxEntry>`, zeroizing every `OutboxEntry`'s `text`, `attachment_path`, `attachment_file_name`, and `error_message` inside `Drop`
- [X] T007 [P] Add `ContactRequestRow`, `UserBlockRow`, and nullable recovery fields (`recovery_wrapped_priv_keys`, `recovery_kdf_salt`, `recovery_auth_hash`, `recovery_updated_at`, `recovery_failed_attempts`, `recovery_locked_until`) on `ProfileKeyBackupRow` and `LocalLoopbackStore` in `src-tauri/src/supabase/mod.rs`
- [X] T008 [P] Update TypeScript IPC DTOs (`AttachmentKind`, `MediaAttachmentDto` with `kind`/`is_executable`/`media_url: string | null`, `MessageDto.is_forwarded`, `IdleLockMinutes`, `DesktopPreferencesDto`, `ConversationAlertMode`, `SessionRestoreDto.conversation_alert_modes`, `ContactRequestDto`, `ContactRequestActionResultDto`, `BlockedUserDto`, `SearchHitDto`, `SearchResultsDto`, `OutboxStatus`, `OutboxItemDto`, `RecoveryKeyStatusDto`, `GeneratedRecoveryKeyDto`) in `src/lib/types.ts`
- [X] T009 Expose updated `DesktopPreferencesDto`, `SessionRestoreDto.conversation_alert_modes`, `MediaAttachmentDto`, and `MessageDto.is_forwarded` structs plus `OutboxPastedBlobCache` and `outbox_flush_lock` fields on `AppState` in `src-tauri/src/commands/mod.rs`

**Checkpoint**: Foundation compiles across Rust and TypeScript — user stories US1–US8 can now proceed cleanly.

---

## Phase 3: User Story 1 - General Encrypted File Attachments (Priority: P1) 🎯 MVP

**Goal**: Allow sending, receiving, verifying, and explicitly saving any general file (PDF, ZIP, DOCX, TXT, CSV, code, etc.) up to 50 MiB with end-to-end encryption, save-only file cards, non-media protocol blocking, and executable safety warnings.

**Independent Test**: Attach a PDF, ZIP, and `.ts` file (<= 50 MiB); verify encrypted ciphertext-only upload, structured file card rendering, integrity-verified save-to-disk without auto-opening, executable warning prompt on `.bat`/`.exe`, HTTP 415 on `privatetalk-media://` for non-media MIME, and fail-closed rejection on tampered bytes.

### Tests for User Story 1 (Security Gate — Constitution Principle V) ⚠️

- [X] T010 [P] [US1] Write negative and roundtrip Rust tests in `src-tauri/tests/vault_expansion_security.rs` verifying general file encryption/decryption (<= 50 MiB), rejection of 0-byte and >52,428,800-byte files, executable extension flagging (`.exe`, `.bat`, `.cmd`, `.ps1`, `.msi`, `.vbs`, `.scr`, `.com`, `.pif`, `.lnk`, `.hta`, `.jar`, `.js`, `.jse`, `.wsf`, `.wsh`, `.reg` + case/whitespace variants), HTTP `415 Unsupported Media Type` from `handle_media_protocol` for non-media MIME types, and fail-closed rejection of tampered ciphertext before save

### Implementation for User Story 1

- [X] T011 [US1] Replace media-only `detect_chat_media_mime` in `src-tauri/src/commands/messages.rs` with `detect_attachment_mime(path: &Path) -> &'static str` (document/archive/code/media table with `application/octet-stream` fallback), `classify_attachment_kind(mime: &str) -> AttachmentKind`, and `is_executable_filename(file_name: &str) -> bool`, enforcing `1 <= size_bytes <= 52_428_800` and sanitizing `file_name` via `sanitize_download_filename` before encryption in `message_send_core`
- [X] T012 [US1] Enforce inline-media allowlist (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `video/mp4`, `video/webm`) in `handle_media_protocol` and the async `privatetalk-media` handler in `src-tauri/src/lib.rs`, returning HTTP `415 Unsupported Media Type` with an empty body for all non-media MIME types, and set `MediaAttachmentDto.media_url = None` for `AttachmentKind::File` in `src-tauri/src/commands/messages.rs`
- [X] T013 [US1] Verify `message_save_attachment` in `src-tauri/src/commands/messages.rs` completes `load_verified_media_bytes` (Ed25519 + SHA-256 + AEAD) BEFORE invoking the Save File dialog, writes verified `Zeroizing<Vec<u8>>` directly to the user-selected path without temp files or shell-open, and aborts fail-closed with `VERIFICATION_FAILED` on integrity failure
- [X] T014 [P] [US1] Update `pickAttachmentFile` in `src/lib/tauri-client.ts` to allow `"All Files"` (`*`) alongside `"Media"` and `"Documents & Archives"` filters and accept general files in `MessageComposer.tsx` drag-and-drop handling
- [X] T015 [US1] Render a save-only file card (sanitized filename, file type badge, human-readable size, explicit Save button) for `attachment.kind === "file"` in `src/components/chat/MessageBubble.tsx` (leaving inline `image`/`video` in `MediaViewer.tsx`) and display an explicit safety confirmation prompt when `attachment.is_executable` is `true` before calling `tauriClient.messageSaveAttachment`
- [X] T016 [P] [US1] Add frontend unit tests in `src/lib/ui-polish.test.ts` (or `src/components/chat/MessageBubble.test.tsx`) covering file card rendering, human-readable size formatting, and executable confirmation gating

**Checkpoint**: US1 independently complete — any file <= 50 MiB sends/verifies/saves E2EE without media-only limits or WebView sniffing risk.

---

## Phase 4: User Story 2 - Automatic Vault Locking on Idle & Windows Session Lock (Priority: P1)

**Goal**: Automatically Quick-Lock Bloop on Windows session lock (`Win+L`, user switch, suspend) within 500 ms and after configurable inactivity (`Off`, `5 min`, `15 min` default, `30 min`), purging keys and decrypted caches identically to manual Quick Lock.

**Independent Test**: Enable lock-on-Windows-lock and 5-minute idle timeout; lock Windows (`Win+L`) and return to verify Vault Locked screen; verify idle threshold triggers auto-lock and active input resets timer without interruption.

### Tests for User Story 2 (Security Gate — Constitution Principle V) ⚠️

- [X] T017 [P] [US2] Write Rust unit and security tests in `src-tauri/tests/vault_expansion_security.rs` verifying `should_idle_lock(idle_ms, timeout_minutes, is_unlocked)` boundary cases (`0` never locks, `< threshold` stays unlocked, `>= threshold` locks, already locked is no-op), `preferences_update_core` rejecting invalid `idle_lock_minutes` values outside `{0, 5, 15, 30}` with `INVALID_PREFERENCE`, and lock path zeroizing private/epoch keys and clearing caches

### Implementation for User Story 2

- [X] T018 [US2] Create `src-tauri/src/platform/window.rs` (exported in `src-tauri/src/platform/mod.rs`) with `#[cfg(windows)]` `register_session_lock_listener` (`WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)` + `SetWindowSubclass` handling `WM_WTSSESSION_CHANGE` for `WTS_SESSION_LOCK`, `WTS_CONSOLE_DISCONNECT`, `WTS_REMOTE_DISCONNECT`, and `WM_POWERBROADCAST` for `PBT_APMSUSPEND`), `system_idle_duration_ms()` via `GetLastInputInfo`, and pure cross-platform `should_idle_lock(idle_ms: u64, timeout_minutes: u32, is_unlocked: bool) -> bool`
- [X] T019 [US2] Add a synchronous RAM key-zeroization fast-path helper `seal_session_keys_immediately(state: &AppState)` invoked immediately on OS lock before spawning `auth_lock_session_core` + `session:locked` emit + `update_taskbar_unread_badge(app, 0)` so vault seals in `<500 ms`, and spawn the 2-second idle-auto-lock Tokio monitor inside `setup` in `src-tauri/src/lib.rs`
- [X] T020 [US2] Update `preferences_get_core` and `preferences_update_core` in `src-tauri/src/commands/mod.rs` to validate `idle_lock_minutes` in `{0, 5, 15, 30}` and persist `lock_on_windows_lock` and `idle_lock_minutes` atomically
- [X] T021 [P] [US2] Update `preferencesUpdate` in `src/lib/tauri-client.ts` to accept `lockOnWindowsLock` and `idleLockMinutes`
- [X] T022 [US2] Add Security auto-lock controls (`"Lock when Windows locks"` toggle and `"Auto-lock after inactivity"` selector for `Off`, `5 min`, `15 min`, `30 min`) in `src/components/modals/ProfileModal.tsx`, and verify `onSessionLocked` in `src/App.tsx` closes all open modals/media viewers via `purgeSessionUiState()` immediately upon auto-lock

**Checkpoint**: US2 independently complete — physical lock (`Win+L`) and idle timeout both seal keys, caches, and UI overlays automatically.

---

## Phase 5: User Story 3 - Contact Requests, Removal & Blocking (Priority: P1)

**Goal**: Replace unilateral contact addition with explicit pending requests (`Send`, `Accept`, `Decline`, `Cancel`), preserve existing accepted mutual contacts, and add contact removal plus fail-closed directional blocking/unblocking across requests, DMs, and group additions.

**Independent Test**: User A sends request to User B -> B sees incoming request while A cannot DM or invite B to groups; verify Accept creates mutual contact, Decline deletes request, simultaneous requests reconcile to Accepted, Remove severs link for both, Block rejects future requests/DMs/group invites fail-closed, and Unblock removes block without auto-adding contact.

### Tests for User Story 3 (Security Gate — Constitution Principle V) ⚠️

- [X] T023 [P] [US3] Write adversarial Rust tests in `src-tauri/tests/vault_expansion_security.rs` verifying pending request does NOT permit `conversation_start_direct` or `conversation_add_group_member`, simultaneous A->B and B->A requests reconcile cleanly to mutual accepted contacts, non-recipient cannot `respond_contact_request`, blocked user fails closed on `contact_send_request`, `conversation_start_direct`, and `conversation_add_group_member`, `contact_remove` revokes group-invite eligibility for both users, and `contact_unblock_user` does not auto-restore contact status

### Implementation for User Story 3

- [X] T024 [US3] Implement PostgREST RPC wrappers and full `LocalLoopbackStore` parity for `rpc_send_contact_request`, `list_contact_requests`, `rpc_respond_contact_request`, `rpc_cancel_contact_request`, `rpc_remove_contact`, `rpc_block_user`, `rpc_unblock_user`, `list_blocked_users`, plus `is_blocked_between` checks inside loopback `rpc_create_conversation_with_keys` and `add_conversation_member` in `src-tauri/src/supabase/postgrest.rs`
- [X] T025 [US3] Subscribe `contact_requests` and `user_blocks` tables in `src-tauri/src/supabase/realtime.rs` and emit `realtime:contacts_changed` on `contacts`, `contact_requests`, and `user_blocks` changes in `src-tauri/src/commands/mod.rs`
- [X] T026 [US3] Replace `contact_add_by_username` with `contact_send_request`, `contact_list_requests`, `contact_respond_request`, `contact_cancel_request`, `contact_remove`, `contact_block_user`, `contact_unblock_user`, and `contact_list_blocked` in `src-tauri/src/commands/contacts.rs` and update `tauri::generate_handler!` in `src-tauri/src/lib.rs`
- [X] T027 [P] [US3] Replace `contactAddByUsername` with new contact request/remove/block wrappers and add `onContactsChanged` listener in `src/lib/tauri-client.ts`, wiring refresh in `src/hooks/useRealtimeEvents.ts`
- [X] T028 [US3] Update Contacts tab in `src/components/layout/Sidebar.tsx` to send pending contact requests by exact username, display Incoming Requests (with Accept, Decline, Block buttons) and Outgoing Pending Requests (with Cancel button), and add Remove Contact and Block User actions on accepted contacts
- [X] T029 [P] [US3] Add a Blocked Users management list with Unblock action inside `src/components/modals/ProfileModal.tsx` and wire state refreshes in `src/App.tsx`

**Checkpoint**: US3 independently complete — zero unsolicited mutual contacts, DMs, or group additions possible; unified with `010-fix-audit-findings`.

---

## Phase 6: User Story 4 - Encrypted Full-History & Global Search (Priority: P1)

**Goal**: Search verified message text and attachment filenames across full conversation history (`Ctrl+F`) and globally across all accessible conversations (`Ctrl+K`) locally in RAM with zero server plaintext exposure, direct jump to older matches, and complete purge on Quick Lock and Sign Out.

**Independent Test**: Populate two chats with 100+ messages each; search in-chat (`Ctrl+F`) for a keyword in message #10 and jump directly to it; run global search across both chats and select a result to open that chat at the matched message; verify edits update, removed/unverified/departed-group messages never appear, and Quick Lock/Sign Out purge all search state with zero disk files.

### Tests for User Story 4 (Security Gate — Constitution Principle V) ⚠️

- [X] T030 [P] [US4] Write Rust unit and security tests in `src-tauri/tests/vault_expansion_security.rs` verifying `SearchIndex` skips `Removed` and `VerificationFailed` rows, reflects edited text, purges departed group conversations, clears completely on `auth_lock_session_core` and `auth_logout_core`, rejects `search_messages_core` with `SESSION_LOCKED` while locked, and searches 2,000+ indexed messages in `<100 ms`

### Implementation for User Story 4

- [X] T031 [US4] Create RAM-only `SearchIndex` (`IndexedMessage` storing `Zeroizing<String>` text/filename, `fully_synced`, `oldest_synced_at`, `upsert_dto`, `remove_message`, `remove_conversation`, `search`, `clear`) in `src-tauri/src/state/search_index.rs`, export in `src-tauri/src/state/mod.rs`, and attach `search_index: SearchIndex` to `AppState` in `src-tauri/src/commands/mod.rs`
- [X] T032 [US4] Add `list_messages_around` (fetching half-window `<= target.created_at` and half-window `> target.created_at`, default window 50, max 100) to `src-tauri/src/supabase/postgrest.rs` with `LocalLoopbackStore` parity
- [X] T033 [US4] Implement `message_list_around` and `search_messages(query, conversation_id?, limit?)` (backfilling unsynced pages in 500-row batches via `list_messages`, verifying Ed25519 + AEAD locally, indexing only `Verified` non-removed messages, zero server query transmission) in `src-tauri/src/commands/messages.rs`, hook `search_index.upsert_dto` / `remove_message` into `message_load_initial`, `message_list`, `message_send`, `message_edit`, `message_remove`, and realtime `message_upsert`, purge on `conversation_leave_group` in `src-tauri/src/commands/conversations.rs` and on lock/logout in `src-tauri/src/commands/auth.rs`, and register commands in `src-tauri/src/lib.rs`
- [X] T034 [P] [US4] Add `searchMessages` and `messageListAround` IPC wrappers in `src/lib/tauri-client.ts`
- [X] T035 [US4] Upgrade `src/components/chat/MessageSearchBar.tsx` and `src/hooks/useConversationMessages.ts` so `Ctrl+F` queries `tauriClient.searchMessages(query, activeConversationId)` across full history and loads off-page target messages via `messageListAround` before scrolling and highlighting the match
- [X] T036 [US4] Add Global Message Search mode inside `src/components/modals/QuickSwitcherModal.tsx` (and wire `onJumpToGlobalSearchHit` in `src/App.tsx`) showing conversation title, sender, snippet, filename badge, and timestamp grouped cleanly and jumping straight to the selected conversation and message

**Checkpoint**: US4 independently complete — full-history `Ctrl+F` and global search work across thousands of messages locally with zero plaintext disk files.

---

## Phase 7: User Story 5 - Offline Outbox Queue & Failed-Message Retry (Priority: P1)

**Goal**: Queue offline messages (text, replies, file attachments, pasted images) inside the user's Windows DPAPI session, show inline pending/failed state across chat switches, flush automatically in order on reconnect, pause on Quick Lock, purge on Sign Out, and provide Retry/Cancel on failures.

**Independent Test**: Go offline, send two messages across two chats, verify both render queued across chat switches; restore connectivity and confirm ordered auto-delivery within 5 seconds; delete a queued attachment's source file before reconnect and verify transition to Failed with Retry and Cancel actions.

### Tests for User Story 5 (Security Gate — Constitution Principle V) ⚠️

- [X] T037 [P] [US5] Write Rust integration and security tests in `src-tauri/tests/vault_expansion_security.rs` verifying `outbox_enqueue_core` persists in DPAPI session, `outbox_flush_core` delivers in strict `created_at ASC` order, missing local attachment source file transitions cleanly to `OutboxStatus::Failed` (never infinite retries), `outbox_retry_core` and `outbox_cancel_core` work as specified, `auth_lock_session_core` pauses flush and clears RAM pasted blobs, and `auth_logout_core` purges all outbox entries from disk

### Implementation for User Story 5

- [X] T038 [US5] Create `src-tauri/src/commands/outbox.rs` implementing `outbox_enqueue`, `outbox_list`, `outbox_flush`, `outbox_retry`, and `outbox_cancel` with single-flight `outbox_flush_lock`, validation (`<= 52,428,800` bytes, non-empty payload), RAM-only `OutboxPastedBlobCache` (bounded to 50 MiB total), automatic transition to `Failed` on permanent errors / missing source file / `>3` consecutive retries, and `outbox:updated` / `outbox:delivered` event emissions; export in `src-tauri/src/commands/mod.rs` and register in `src-tauri/src/lib.rs`
- [X] T039 [US5] Hook outbox lifecycle into `src-tauri/src/commands/auth.rs` and `src-tauri/src/supabase/realtime.rs`: clear RAM pasted blobs on `auth_lock_session_core` and `auth_logout_core`, trigger `outbox_flush` upon `auth_unlock_session` and upon Realtime WebSocket reconnect
- [X] T040 [P] [US5] Add `outboxEnqueue`, `outboxList`, `outboxFlush`, `outboxRetry`, `outboxCancel`, `onOutboxUpdated`, and `onOutboxDelivered` wrappers in `src/lib/tauri-client.ts` and subscribe in `src/hooks/useRealtimeEvents.ts`
- [X] T041 [US5] Route sends through `outboxEnqueue` (or seamlessly merge `OutboxItemDto` entries into conversation timeline state in `src/hooks/useConversationMessages.ts`), render inline Queued/Sending badges and Failed state with one-click Retry and Cancel actions in `src/components/chat/MessageBubble.tsx`, and trigger `tauriClient.outboxFlush()` on browser `online` recovery while updating the offline banner copy in `src/App.tsx`

**Checkpoint**: US5 independently complete — offline messages never vanish, flush automatically in order on reconnect, and fail cleanly with Retry/Cancel.

---

## Phase 8: User Story 6 - Rich Code Blocks, Blockquotes & Message Forwarding / Multi-Select (Priority: P2)

**Goal**: Render triple-backtick fenced code blocks (preserving indentation, optional language badge, horizontal scroll, Copy button) and `>` blockquotes inside verified messages and pinned previews, and enable single/multi-message forwarding (re-encrypted under target conversation key with authenticated `"Forwarded"` tag) plus multi-select Copy, Forward, and own-only Bulk Remove.

**Independent Test**: Send fenced code with language tag + `>` blockquote and verify monospace Copy button + blockquote bar; multi-select 3 verified messages (one with attachment), forward to another chat, verify encrypted arrival labeled `"Forwarded"`, confirm unverified/removed messages cannot be selected/forwarded, and bulk-remove 2 own messages in one confirmed action.

### Tests for User Story 6 (Security Gate — Constitution Principle V) ⚠️

- [X] T042 [P] [US6] Write Rust crypto and integration tests in `src-tauri/tests/vault_expansion_security.rs` verifying `EncryptedMessageEnvelope.is_forwarded` backward-compatible deserialization (`false` when omitted) and authenticated roundtrip, `message_forward_core` re-encrypting text + attachment bytes in RAM under target conversation's active epoch key (with zero temp files), cap of 50 messages per batch, and fail-closed abort (`VERIFICATION_FAILED` / `MESSAGE_REMOVED`) if any message in the batch is unverified or removed
- [X] T043 [P] [US6] Write frontend unit tests in `src/lib/formatting.test.ts` (or `src/lib/ui-polish.test.ts`) verifying `parseMessageBlocks` parses fenced code blocks with language tags and preserved indentation, falls back safely on unclosed fences, parses consecutive `>` blockquote lines, and preserves inline formatting and search highlighting inside paragraphs and blockquotes

### Implementation for User Story 6

- [X] T044 [US6] Add `#[serde(default, skip_serializing_if = "is_false")] pub is_forwarded: bool` to `EncryptedMessageEnvelope` in `src-tauri/src/crypto/aead.rs` and propagate `is_forwarded` into `MessageDto` assembly across `src-tauri/src/commands/messages.rs`
- [X] T045 [US6] Implement `message_forward_core` and `message_forward` (`source_conversation_id`, `message_ids`, `target_conversation_id`; max 50 messages; verify source & target membership; decrypt/verify ALL selected messages fail-closed before sending any; call `load_verified_media_bytes` and re-encrypt attachment under target epoch key via `ensure_group_rekeyed_for_send`) in `src-tauri/src/commands/messages.rs`, register in `src-tauri/src/lib.rs`, and wrap `messageForward` in `src/lib/tauri-client.ts`
- [X] T046 [P] [US6] Implement pure `parseMessageBlocks(text: string): MessageBlock[]` (`code_block`, `blockquote`, `paragraph`) in `src/lib/formatting.ts`
- [X] T047 [US6] Render fenced `CodeBlock` (scrollable monospace, language pill, one-click Copy button with `"Copied"` feedback), styled `>` blockquotes, `"Forwarded"` badge when `message.is_forwarded` is `true`, and multi-select checkbox (disabled for removed/`verification_failed` messages) plus `"Forward"` / `"Select"` context menu actions in `src/components/chat/MessageBubble.tsx` and compact block rendering in `src/components/chat/PinnedMessagesView.tsx`
- [X] T048 [US6] Create `src/components/modals/ForwardMessageModal.tsx` (searchable destination conversation picker) and add multi-select contextual action bar (selection count, Copy Selected, Forward Selected, own-only Remove Selected with confirmation, Cancel/`Escape`) in `src/components/chat/MessageTimeline.tsx` and `src/App.tsx`

**Checkpoint**: US6 independently complete — code blocks, blockquotes, multi-select actions, and authenticated fail-closed forwarding all work end-to-end.

---

## Phase 9: User Story 7 - Password Change & Offline Recovery Key (Priority: P2)

**Goal**: Enable authenticated password rotation without losing access to encrypted history, plus one-time 160-bit Crockford Base32 offline recovery key generation/regeneration and signed-out account recovery on the Sign-In screen.

**Independent Test**: Generate an offline recovery key, confirm one-time display and regeneration invalidating the prior key; change password (confirming wrong current password fails closed), sign out, and sign in with new password to verify 100% message decryption; sign out and recover account with recovery key + new password (confirming invalid recovery key fails closed) and verify 100% history decryption.

### Tests for User Story 7 (Security Gate — Constitution Principle V) ⚠️

- [X] T049 [P] [US7] Write Rust crypto and adversarial auth tests in `src-tauri/tests/vault_expansion_security.rs` verifying 160-bit Crockford Base32 recovery key encode/decode normalization, split-credential independence (`derive_recovery_auth_token` != `derive_recovery_wrapping_key`), recovery key bundle wrap/unwrap fail-closed on tamper, `auth_change_password_core` failing closed on wrong current password and rolling back on backup failure without corrupting credentials, `auth_generate_recovery_key_core` invalidating prior recovery keys, and `auth_recover_account_core` rejecting invalid recovery keys, enforcing 5-attempt lockout, and preserving full decryption of historical conversations after recovery

### Implementation for User Story 7

- [X] T050 [P] [US7] Add Crockford Base32 160-bit recovery key generator/parser (`generate_recovery_key`, `parse_recovery_key`), `derive_recovery_auth_token`, and `derive_recovery_wrapping_key` in `src-tauri/src/crypto/kdf.rs`, plus `wrap_recovery_private_key_bundle` and `unwrap_recovery_private_key_bundle` (92 bytes, AAD `b"privatetalk-recovery-keys-v1"`) in `src-tauri/src/crypto/keys.rs`
- [X] T051 [US7] Add `auth_update_password` (`PUT {url}/auth/v1/user` + `LocalLoopbackStore` parity) in `src-tauri/src/supabase/auth.rs`, and add `update_profile_key_backup`, `rpc_set_recovery_key_backup`, `rpc_get_recovery_key_status`, `rpc_fetch_recovery_backup`, and `rpc_complete_account_recovery` (with `LocalLoopbackStore` parity including 5-attempt / 15-minute lockout and uniform `INVALID_RECOVERY_KEY` error) in `src-tauri/src/supabase/postgrest.rs`
- [X] T052 [US7] Implement `auth_change_password` (local current-password verification -> re-wrap `IdentityKeyPair` -> `auth_update_password` -> `update_profile_key_backup` with rollback on failure -> DPAPI commit), `auth_recovery_key_status`, `auth_generate_recovery_key` (requires local current-password check, returns formatted key once), and `auth_recover_account` (unauthenticated fetch -> local unwrap -> re-wrap under new password -> atomic `complete_account_recovery` -> fresh `auth_login_core` + Realtime connect) in `src-tauri/src/commands/auth.rs`, register in `src-tauri/src/lib.rs`, and wrap in `src/lib/tauri-client.ts`
- [X] T053 [US7] Add Change Password form and Offline Recovery Key management panel (status badge, current-password gate, one-time copy/print/save-confirmation safeguard, regenerate warning) in `src/components/modals/ProfileModal.tsx`
- [X] T054 [P] [US7] Add `"Recover with Recovery Key"` mode (username, formatted recovery key input, new password with strength meter, fail-closed error display) in `src/components/modals/AuthScreen.tsx` and wire login callback in `src/App.tsx`

**Checkpoint**: US7 independently complete — zero-knowledge password rotation and offline recovery preserve 100% historical chat decryptability.

---

## Phase 10: User Story 8 - Notification Sounds, Mentions-Only Mode & Custom Windows Titlebar (Priority: P3)

**Goal**: Upgrade per-conversation alerts to 3 modes (`All Messages`, `Mentions Only`, `Muted`), play a subtle bundled chime on qualifying alerts when enabled, and replace default Windows chrome with a custom theme-matched frameless titlebar + DWM rounded corners/dark frame/Mica fallback compatible with DPI 100%–200% and focus-loss privacy blur.

**Independent Test**: Set group chat to `"Mentions Only"` with sound enabled -> regular message triggers zero alert/sound/toast, `@<username>` and direct reply trigger alert + chime, Quick-Locked `@<username>` stays silent; inspect custom titlebar in dark/light mode across 100%–200% DPI for drag, double-click maximize, Aero Snap, min/max/close (`close_to_tray`), and usability while focus-loss blur covers the workspace below.

### Tests for User Story 8 (Security Gate — Constitution Principle V) ⚠️

- [X] T055 [P] [US8] Write Rust unit tests in `src-tauri/tests/vault_expansion_security.rs` verifying `message_mentions_user` word-boundary matching, `should_notify_for_message` matrix across `All`/`MentionsOnly`/`Muted` × locked/unlocked × `@mention`/direct-reply/regular message (confirming `MentionsOnly` while locked returns `false` fail-quiet), and `compute_total_unread` excluding only `Muted` conversations

### Implementation for User Story 8

- [X] T056 [US8] Implement `message_mentions_user` and `should_notify_for_message` in `src-tauri/src/commands/mod.rs`, update realtime message notification dispatch to honor `ConversationAlertMode` (`all | mentions_only | muted`), emit `notification:play_sound` when `notification_sound_enabled` is `true`, and update `preferences_update_core` to persist `notification_sound_enabled` and `conversation_alert_modes` (keeping `muted_conversation_ids` synchronized)
- [X] T057 [P] [US8] Add `apply_window_frame_attributes(window, dark)` (`DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_ROUND`, `DWMWA_USE_IMMERSIVE_DARK_MODE`, best-effort `DWMWA_SYSTEMBACKDROP_TYPE = DWMSBT_MAINWINDOW` with graceful Win10 fallback) in `src-tauri/src/platform/window.rs`, call during `setup` in `src-tauri/src/lib.rs`, and expose/register `window_set_theme(dark: bool)` in `src-tauri/src/commands/mod.rs` and `src-tauri/src/lib.rs`
- [X] T058 [P] [US8] Create `src/lib/sound.ts` playing `src/assets/notify-chime.wav` cleanly (catching autoplay errors silently) and add `windowSetTheme` and `onNotificationPlaySound` in `src/lib/tauri-client.ts`
- [X] T059 [US8] Upgrade mute toggles to 3-state alert mode controls (`All Messages`, `Mentions Only`, `Muted`) in `src/components/layout/Sidebar.tsx` context menu and `src/components/chat/VaultInspector.tsx`, add Notification Sounds toggle in `src/components/modals/ProfileModal.tsx`, and wire `conversationAlertModes`, `@mention`/reply in-app toast gating, and `playNotificationChime()` in `src/App.tsx`
- [X] T060 [US8] Create `src/components/layout/Titlebar.tsx` (32px height, `data-tauri-drag-region`, double-click `toggleMaximize()`, Bloop icon/title + compact unlocked global-search button, Minimize / Maximize-Restore synced via `onResized` + `isMaximized()` / Close buttons), update `src/components/layout/AppShell.tsx` container from `h-screen` to `flex-1 min-h-0`, and wrap `AuthScreen`, `LockScreen`, and `AppShell` inside a root `flex flex-col h-screen w-screen overflow-hidden` layout in `src/App.tsx` with `<Titlebar />` above the relative container holding `{privacyShieldOverlay}` plus `tauriClient.windowSetTheme(darkMode)` sync

**Checkpoint**: US8 independently complete — mentions-only alerts, subtle sound chime, and seamless dark/light custom Windows titlebar are live.

---

## Phase 11: Polish & Cross-Cutting Concerns

**Purpose**: Contract documentation alignment, dead-code cleanup, full build/test verification, and end-to-end validation.

- [X] T061 [P] Sync new IPC commands, events, DTOs, and migration 0007 schema into baseline docs `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` (per `AGENTS.md` Change Checklists)
- [X] T062 [P] Remove any unused legacy helpers (`contact_add_by_username` references, old media-only filter copy, stale dead code) and verify zero `tsc` unused locals/parameters or Rust compiler warnings across `src/` and `src-tauri/src/`
- [X] T063 Run full verification suite (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and fix any failures before completion
- [ ] T064 Execute interactive Windows validation checklist in `specs/011-vault-messaging-expansion/quickstart.md` (two-profile E2EE file save, `Win+L` <500 ms lock, contact requests/blocks, 2,000-message search, offline outbox flush, code blocks & forwarding, password change & recovery key, mentions-only & custom titlebar across 100%–200% DPI)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001`–`T003` can run in parallel).
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T004`–`T008` run in parallel; `T009` integrates Rust DTOs/AppState). **BLOCKS** all user story phases.
- **Phases 3–7 (P1 User Stories — US1, US2, US3, US4, US5)**: All depend on Phase 2; otherwise independent of each other and safe to implement sequentially or in parallel streams (note: `US4` search indexing hooks into `US1` attachment filenames and `US5` delivered messages, and `US2` lock hooks clear `US4` search index and `US5` RAM pasted blobs—coordinate cleanly if parallelized).
- **Phases 8–9 (P2 User Stories — US6, US7)**: Depend on Phase 2 (`US6` forwarding reuses `US1` general file `load_verified_media_bytes` when forwarding non-media attachments).
- **Phase 10 (P3 User Story — US8)**: Depends on Phase 2 (`US8` titlebar builds on `T002` frameless config and `T003` chime asset; `window.rs` shares module with `US2`).
- **Phase 11 (Polish)**: Depends on all desired user stories completing.

### Within Each User Story

1. Write failing security/negative tests FIRST (Constitution Principle V).
2. Implement Rust crypto / platform / Supabase layer.
3. Implement Tauri IPC handlers and register in `src-tauri/src/lib.rs`.
4. Wire `src/lib/tauri-client.ts` and React UI components.
5. Verify tests pass and checkpoint passes independently before moving on.

---

## Parallel Execution Examples

### Phase 2 (Foundational)

```text
T004: supabase/migrations/0007_vault_messaging_expansion.sql
T005: src-tauri/src/platform/preferences.rs
T006: src-tauri/src/platform/dpapi.rs
T007: src-tauri/src/supabase/mod.rs
T008: src/lib/types.ts
```

### User Story 1 (MVP)

```text
T010: src-tauri/tests/vault_expansion_security.rs (negative tests)
T014: src/lib/tauri-client.ts (All Files picker filter)
T016: src/lib/ui-polish.test.ts (file card & executable guard tests)
```

### User Story 6 (Code Blocks + Forwarding)

```text
T042: src-tauri/tests/vault_expansion_security.rs (forwarding fail-closed tests)
T043: src/lib/formatting.test.ts (fenced code + blockquote tests)
T046: src/lib/formatting.ts (parseMessageBlocks)
```

### User Story 7 (Password Change + Recovery Key)

```text
T049: src-tauri/tests/vault_expansion_security.rs (recovery & rotation negative tests)
T050: src-tauri/src/crypto/kdf.rs + src-tauri/src/crypto/keys.rs
T054: src/components/modals/AuthScreen.tsx (recovery UI once IPC signature exists)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete **Phase 1 (Setup)** + **Phase 2 (Foundational)**.
2. Complete **Phase 3 (US1 — General Encrypted File Attachments)**.
3. **STOP & VALIDATE**: Run `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml`; confirm general files <= 50 MiB encrypt, render as file cards, warn on executables, and reject 415/tampered bytes.

### Incremental Delivery Order

1. **MVP**: Phase 1 + Phase 2 + **US1** (General Encrypted Files)
2. **Core Desktop Security & Consent**: **US2** (Idle + `Win+L` Auto-Lock) → **US3** (Contact Requests & Blocking)
3. **Daily Messaging Reliability**: **US4** (Encrypted Full-History & Global Search) → **US5** (Offline Outbox Queue & Retry)
4. **Power Messaging & Account Continuity**: **US6** (Code Blocks, Blockquotes & Forwarding/Multi-Select) → **US7** (Password Change & Offline Recovery Key)
5. **Desktop Polish**: **US8** (Notification Sounds, Mentions-Only & Custom Frameless Titlebar) → **Phase 11 (Polish & Full Quickstart Verification)**

---

## Phase 12: Convergence

- [X] T065 Exclude `attachment.kind === "file"` from Shared Media `<img>`/`MediaViewer` grid (or render file-only save cards) in `src/components/chat/VaultInspector.tsx` per FR-001 (partial)
- [X] T066 Trigger `outbox_flush` on Realtime WebSocket reconnect in `src-tauri/src/supabase/realtime.rs` and on `SessionRestoreStatus::Unlocked` in `src-tauri/src/commands/auth.rs` per FR-005 (partial)
- [X] T067 Add Print action, regenerate overwrite confirmation warning, and scoped error display in the Offline Recovery Key panel of `src/components/modals/ProfileModal.tsx` per FR-008 (partial)
- [X] T068 Update drag-drop overlay and attach button `aria-label`/`title` from `"image, GIF, or video"` to general files in `src/components/chat/MessageComposer.tsx` per FR-001 (partial)

## Phase 13: Convergence

- [X] T069 Change `privacyShieldOverlay` in `src/App.tsx` from `fixed inset-0 z-[100]` to `absolute inset-0` inside the workspace container below `<Titlebar />` so focus-loss blur does not block window drag, minimize, maximize, or close per FR-011 (contradicts)
- [X] T070 Gate in-app notification toasts and focused non-active chat chimes by `conversationAlertModes` (`mentions_only` only on `@username` or direct reply to self) in `src/hooks/useRealtimeEvents.ts` and `src/lib/conversations.ts`, and sync `conversationAlertModes` across `handleUnlockSession`, `purgeSessionUiState`, and `handleToggleMutedConversation` in `src/App.tsx` per FR-009 (partial)
- [X] T071 Reset interrupted `OutboxStatus::Sending` entries back to `OutboxStatus::Queued` on session restore/unlock in `src-tauri/src/commands/outbox.rs` / `src-tauri/src/commands/auth.rs`, clear `outbox_pasted_blobs` on `AuthRejected` in `src-tauri/src/commands/mod.rs`, and disable normal message actions (Reply/Pin/Edit/Remove/React/Select/Forward) on `failed` outbox placeholders in `src/hooks/useConversationMessages.ts` and `src/components/chat/MessageBubble.tsx` per FR-005 (partial)
- [X] T072 Eliminate the global search jump-to-match race between `messageLoadInitial` and `scrollToMessage` (`messageListAround`) in `src/App.tsx` and `src/hooks/useConversationMessages.ts`, and clear `search_index` on `AuthRejected` in `src-tauri/src/commands/mod.rs` per FR-004 (partial)
- [X] T073 Reset multi-select `selectedIds` when switching conversations in `src/components/chat/MessageTimeline.tsx` (or key `MessageTimeline` by `activeConversation.id` in `src/App.tsx`) per FR-010 (partial)
- [X] T074 Clear `forwardingMessageIds` inside `purgeSessionUiState()` in `src/App.tsx` so `ForwardMessageModal` state cannot persist across lock/unlock per FR-002 (partial)
- [X] T075 Block `Escape`, backdrop click, and `X` close in `src/components/modals/ProfileModal.tsx` while `generatedRecKey && !recSavedChecked`, and change `AuthScreen.tsx` and `LockScreen.tsx` root wrappers from `min-h-screen w-screen` to `h-full w-full` below `<Titlebar />` per FR-008 and FR-011 (partial)
- [X] T076 Add missing tests for `compute_total_unread` excluding `Muted` and `auth_change_password_core` backup-failure rollback in `src-tauri/tests/vault_expansion_security.rs`, inline formatting + search highlight inside parsed blocks in `src/lib/formatting.test.ts`, and `mentions_only` toast gating in `src/lib/ui-polish.test.ts` per Constitution V (partial)
- [X] T077 Update `Sidebar.tsx` contact request submit label from `"Add Contact"` to `"Send Request"`, surface `onUnblockUser` errors in `src/components/modals/ProfileModal.tsx`, and fix stale `auth_restore_session` / `contact_respond_request` signatures in `specs/001-private-talk-chat/contracts/tauri-ipc.md` per FR-003 and AGENTS.md (partial)
