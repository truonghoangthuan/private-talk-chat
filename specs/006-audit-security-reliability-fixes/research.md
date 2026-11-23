# Phase 0 Research & Architectural Decisions: Audit Security, Reliability & Lean Remediation

**Feature**: `006-audit-security-reliability-fixes`  
**Date**: 2026-11-23  
**Spec**: [spec.md](spec.md)

This document resolves all technical design decisions required to remediate all 20 audit findings while adhering strictly to the Bloop Constitution (v1.0.0).

---

## Decision 1: Private Key Backup Isolation (FR-001 / Finding #1)

- **Decision**: Create a dedicated `public.profile_key_backups` table (`id`, `wrapped_priv_keys`, `kdf_salt`, `updated_at`) protected by owner-only RLS (`auth.uid() = id`), migrate existing rows from `public.profiles` in SQL migration `0004_security_reliability_remediation.sql`, and drop `wrapped_priv_keys` and `kdf_salt` from `public.profiles`.
- **Rationale**: Dropping those columns from `public.profiles` eliminates key-backup leakage at the schema level across every query path (`GET /rest/v1/profiles`, `add_mutual_contact`, `list_contacts`) without requiring brittle column-level grants or separate public views. Existing users migrate seamlessly inside a single transaction.
- **Alternatives considered**:
  - Column-level `REVOKE SELECT (wrapped_priv_keys, kdf_salt) ON public.profiles`: PostgREST `SELECT *` queries fail with permission errors when any column is revoked, and `SECURITY DEFINER` RPCs like `add_mutual_contact` returning `public.profiles` would still expose those columns unless rewritten with a custom return type.
  - Separate `public_profiles` view: Keeps sensitive data on a shared table and increases risk of accidental exposure in future queries.

---

## Decision 2: Post-Leave Group Rekey Protocol & Group Authorization (FR-002, FR-003, FR-005 / Findings #2, #3, #5)

- **Decision**:
  1. Add `needs_rekey boolean NOT NULL DEFAULT false` to `public.conversations`.
  2. Fix `remove_or_leave_group_member` (`SECURITY DEFINER`) to require `FOUND` after deleting `(conv_id, target_user_id)` from `conversation_members`. On self-leave (`caller_id = target_user_id`), reject any caller-supplied keys, perform host succession if needed, and set `needs_rekey = true` without advancing `current_epoch`. On host removal, verify `new_epoch = current_epoch + 1` and verify `new_wrapped_keys` covers every remaining member and zero non-members, setting `needs_rekey = false`.
  3. Add atomic `SECURITY DEFINER` RPC `rotate_group_epoch_key(conv_id uuid, expected_epoch integer, new_wrapped_keys jsonb) RETURNS public.conversations` that locks the conversation row `FOR UPDATE`, verifies caller membership, returns the row idempotently if already rotated (`NOT needs_rekey` or `current_epoch <> expected_epoch`), otherwise validates exact remaining-member recipient coverage, increments `current_epoch`, clears `needs_rekey`, and inserts the wrapped keys.
  4. Enforce at the database level inside `messages_insert_sender` RLS that `NOT needs_rekey` (so even a modified client cannot send under a stale pre-leave epoch) and enforce `is_conversation_member(conversation_id, recipient_id)` on `conversation_member_keys_insert_distributor`.
  5. Drop `conversations_update_member` RLS completely and replace group rename with a narrow `SECURITY DEFINER` RPC `rename_group_conversation(conv_id uuid, new_name text)` plus an `AFTER INSERT` trigger on `public.messages` that bumps `conversations.updated_at`.
- **Rationale**: Prevents removed users/outsiders from rotating epochs, prevents non-hosts from stealing `host_id` or downgrading `current_epoch`, and guarantees a departing member never knows the post-leave epoch key while allowing any remaining member to resume chatting immediately without waiting for the host.
- **Alternatives considered**:
  - Host-only post-leave rekey: Rejected in clarification (Q1: Option A) because it stalls the entire group whenever the host is offline.
  - Database `BEFORE UPDATE` trigger on `public.conversations`: More complex to distinguish trusted RPC updates from direct PostgREST `PATCH` calls than dropping the open `UPDATE` policy and routing renames through a minimal `SECURITY DEFINER` RPC.

---

## Decision 3: Canonical Direct-Chat Pair Key & Atomic Creation (FR-006, FR-007 / Findings #6, #11)

- **Decision**: Compute `direct_pair_key := LEAST(m1::text, m2::text) || ':' || GREATEST(m1::text, m2::text)` exclusively inside `create_conversation_with_keys` from the validated 2-element `p_member_ids` array (ignoring caller-supplied `p_direct_pair_key`), drop `conversations_insert_creator` and `can_bootstrap_conversation_member`, remove the legacy non-RPC fallback in `postgrest.rs`, and guard local epoch-key caching in `conversation_start_direct_core` with `if saved.id == conv.id`.
- **Rationale**: Completely closes DM probing and pair-key squatting via both RPC and direct PostgREST `INSERT`, and ensures a losing concurrent DM initiator never poisons its DPAPI `cached_epoch_keys` with a discarded epoch key.
- **Alternatives considered**:
  - Validating `p_direct_pair_key` equals the computed value instead of ignoring it: Extra parameter surface with zero benefit once the server computes the canonical value deterministically.

---

## Decision 4: Hardened Auto-Updater Trust & Streaming Timeout Policy (FR-004, FR-016 / Findings #4, #19)

- **Decision**:
  1. Remove `DEFAULT_UPDATER_PUBKEY_HEX` (`[0u8; 32]` public key) completely. Store `trusted_pubkey: Option<[u8; 32]>` in `UpdaterConfig`; when `None`, `check_for_updates` and `install_update` fail closed with `UPDATE_NOT_CONFIGURED` / `VerificationFailed`.
  2. Gate `PRIVATE_TALK_UPDATER_PUBKEY` and `PRIVATE_TALK_UPDATE_URL` runtime environment overrides strictly behind `#[cfg(debug_assertions)]` (tests continue injecting custom `UpdaterConfig` directly via `UpdaterManager::new`). Release builds read only `option_env!(...)` compile-time constants (`COMPILE_TIME_PUBKEY`, `COMPILE_TIME_UPDATE_URL` / `DEFAULT_UPDATE_FEED_URL`).
  3. Configure `HttpUpdateFeedTransport`'s `reqwest::Client` with `.connect_timeout(Duration::from_secs(15))` and no global total-transfer timeout. Apply `.timeout(Duration::from_secs(30))` per-request on `fetch_manifest`, and wrap each `resp.chunk()` call in `download_installer` with `tokio::time::timeout(Duration::from_secs(60), resp.chunk())`.
- **Rationale**: Eliminates both the universally forgeable zero-key fallback and local env-var RCE hijack in release builds, while supporting 100 MB installer transfers over slow links (>30s total) without hanging indefinitely on dead TCP connections.
- **Alternatives considered**:
  - Raising total timeout to 10 minutes: Still arbitrarily fails on very slow links and delays error detection on genuinely stalled connections compared to per-chunk inactivity timeouts.

---

## Decision 5: Native Windows Attachment Save As & Image Clipboard Copy (FR-013 / Finding #8)

- **Decision**: Keep `src-tauri/tauri.conf.json` CSP `connect-src` tightly locked down (do NOT add `privatetalk-media:` to `connect-src`). Add two Rust IPC commands in `src-tauri/src/commands/messages.rs`:
  1. `message_save_attachment(conversation_id, message_id) -> Result<bool, AppError>`: Loads/verifies decrypted bytes strictly in Rust memory (using cache or lazy fetch+decrypt), sanitizes the filename, opens a native Windows Save As dialog via `tauri_plugin_dialog::DialogExt::dialog().file().set_file_name(...).save_file(...)` (bridged asynchronously via `tokio::sync::oneshot`), and writes bytes directly to the user-selected destination path (zero temp files). Returns `true` if saved, `false` if user cancelled.
  2. `message_copy_image(conversation_id, message_id) -> Result<(), AppError>`: Loads/verifies decrypted image bytes strictly in Rust memory, validates allowed image MIME (`image/png`, `image/jpeg`, `image/webp`, `image/gif`), and uses Windows-native WIC (`Win32_Graphics_Imaging`) + Win32 Clipboard (`Win32_System_DataExchange`, `Win32_System_Memory`) in `src-tauri/src/platform/clipboard.rs` (guarded with `#[cfg(windows)]`) to decode to 32-bit BGRA DIB (`CF_DIB`, plus registered `"PNG"` format when source is PNG) and place directly onto the Windows clipboard, zeroizing temporary buffers on drop.
- **Rationale**: Directly fulfills Clarification Q2 (Option A) and Constitution Principle III with zero new crates (reuses `tauri-plugin-dialog` and `windows = "0.58"` already in `Cargo.toml`), zero unmanaged temp files, and zero relaxation of CSP or `capabilities/default.json`.
- **Alternatives considered**:
  - Adding `arboard` + `image` crates: Adds substantial new dependency surface contradicting Constitution Dependency Hygiene when `windows = "0.58"` already ships WIC + Clipboard Win32 bindings.
  - Opening `connect-src privatetalk-media:` for JS `fetch()`: Rejected in Q2 because it expands WebView JS access to decrypted media streams and bypasses native Windows Save As UX.

---

## Decision 6: Atomic Session Mutations, Logout Isolation & Fail-Closed Edits/Media (FR-008, FR-009, FR-010, FR-011 / Findings #12, #13, #16, #17)

- **Decision**:
  1. Add `AppState::mutate_session_for_user(expected_user_id, mutator)` helper that locks `state.session`, checks `Some(cur)` with `cur.user_id == expected_user_id`, applies a surgical field mutation (e.g., inserting into `cached_epoch_keys` or updating `display_name`/`avatar_path`), clones for atomic write, and writes `session.dpapi` via a sibling temp file (`session.dpapi.tmp.<uuid>`) + atomic replace (`MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` on Windows, `fs::rename` fallback) under a dedicated file-write mutex.
  2. In `App.tsx`: clear all user-scoped React state (`contacts`, `conversations`, `messages`, `pinnedMessages`, `drafts`, `messageToasts`, `onlineUserIds`, `typingByConv`, `replyingTo`, `searchOpen`, `searchQuery`, `profileOpen`, `groupDrawerMode`, `quickSwitcherOpen`, `shortcutsHelpOpen`) inside `onLogout`; guard the `selectedConversationId` loader `useEffect` with `let cancelled = false` plus `.catch()` error handling.
  3. In `message_edit_core`: return `Err(AppError::new("VERIFICATION_FAILED", ...))` whenever `verify_and_decrypt_message` fails instead of `.ok()`. In `decrypt_message_row_with_pins`: if `envelope.attachment.is_some()` and `row.media_object_path.is_none()`, return `failed_message_dto` (fail closed).
- **Rationale**: Guarantees logout cannot be resurrected by in-flight async tasks, rotated refresh tokens are never clobbered, disk writes cannot corrupt `session.dpapi`, account switches leak zero UI plaintext, and message integrity always fails closed.
- **Alternatives considered**:
  - Locking `state.session` across `.await` points with `tokio::sync::Mutex`: Serializes all concurrent commands unnecessarily; post-await user-checked field patching is lock-free across network I/O and safe.

---

## Decision 7: History Pagination, Scoped Read Receipts & Unread Aggregation (FR-012, FR-014 / Findings #7, #9)

- **Decision**:
  1. Pass `oldest.created_at` from `App.tsx::handleLoadEarlierMessages` to `tauriClient.messageList(selectedConversationId, 50, oldest.created_at)`.
  2. In `postgrest.rs::list_messages`, format `before` with `b.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)` (UTC `Z` suffix, no raw `+` character) and use reqwest `.query(...)` pairs for safe encoding.
  3. Replace unbounded `list_message_reads(conv_id)` with `list_message_reads_for_messages(conv_id, message_ids: &[Uuid])` filtering `&message_id=in.(...)` (chunked if ever > 100 IDs).
  4. Add `SECURITY DEFINER` SQL RPC `public.get_unread_counts() RETURNS TABLE (conversation_id uuid, unread_count integer)` (and matching `LocalLoopbackStore` implementation) used by `conversation_list_core` and `compute_total_unread`.
- **Rationale**: Eliminates both the UUID-vs-timestamp mismatch and unencoded `+00:00` query error, eliminates the 1,000-row PostgREST truncation bug permanently, and collapses `compute_total_unread` from `1 + 2N` HTTP calls into 1 single RPC.
- **Alternatives considered**:
  - Paginating `message_reads` in Rust until exhausted: Still pulls tens of thousands of historical rows over the network on every load.

---

## Decision 8: Lazy On-Demand Media Protocol, Cache Eviction Fix & N+1 Elimination (FR-015, FR-018 / Findings #14, #15)

- **Decision**:
  1. Fix `DecryptedMediaCache::insert` to use `guard.lru.push(key, entry)` and subtract any capacity-evicted entry's `bytes.len()` from `guard.total_bytes`.
  2. Switch `privatetalk-media` registration in `src-tauri/src/lib.rs` to `register_asynchronous_uri_scheme_protocol`. On cache hit, respond immediately from RAM. On cache miss, fetch/verify/decrypt asynchronously using an in-memory `MediaDescriptorCache` (`(conv_id, msg_id)` -> `(epoch, media_object_path, AttachmentMetadata)`, populated during `decrypt_message_row` and cleared on logout/remove) with fallback to `get_message` + `verify_and_decrypt_message`, insert into `DecryptedMediaCache`, and return `200 OK` with `Cache-Control: no-store` (or fail closed `403`/`404`). Remove eager `download_storage_object` + `decrypt_media_attachment` from `decrypt_message_row_with_pins`!
  3. Add in-memory `ProfileCache` (TTL 5 minutes, batch-populated via `get_profiles_by_ids` using `profiles?id=in.(...)`) and `AvatarCache` (LRU max 128 entries, keyed by `avatar_path`, cleared on logout, invalidated on `profile_update`) in `AppState`.
  4. Update `conversation_list_core` to batch member/profile fetches and fetch only the latest 1 message per conversation (`limit = 1`) plus 1 `get_unread_counts()` call, instead of 100 messages + all reads + per-member sequential profile/avatar downloads.
  5. Update `App.tsx` `onMessageUpsert` and `onSend` to update the affected conversation's `latest_preview`, `latest_timestamp`, `unread_count`, and sort order incrementally in React state (only fetching a single conversation if unknown), eliminating 3x full `contactList + conversationList` reloads per sent message.
- **Rationale**: Directly fulfills Clarification Q5 (Option A), cuts initial chat-open requests by >90%, eliminates blocking media downloads on chat open, and fixes the 64-entry byte-accounting drift.
- **Alternatives considered**:
  - Dedicated IPC command returning base64 attachment bytes: Bloats IPC JSON serialization by 33% and copies up to 50 MB plaintext strings through JS heap; async `privatetalk-media://` streams binary bytes directly from Rust zeroized memory.

---

## Decision 9: Resilient Realtime WebSocket, Presence State & Typing Rooms (FR-017 / Finding #10)

- **Decision**:
  1. Refactor `RealtimeManager::connect_remote` to run a supervised reconnect loop with bounded exponential backoff (`1s, 2s, 4s, 8s, 16s, 30s`, reset after stable connection) until `shutdown_tx` signals stop. On each connect attempt, invoke an async token provider backed by `AppState::ensure_active_session()` so expired JWTs are refreshed before reconnecting.
  2. Add `RealtimeManager::push_access_token(&str)` invoked by `AppState::ensure_active_session()` after a successful JWT refresh, sending Phoenix `access_token` frames to `realtime:public`, `realtime:presence:global`, and the active `realtime:room:<cid>`.
  3. Parse `presence_state` frames (in addition to `presence_diff`) on `realtime:presence:global` to populate `online_users` immediately on connect and emit `realtime:presence_changed`.
  4. Track `active_room: Mutex<Option<Uuid>>` in `RealtimeManager` with a new `realtime_set_active_conversation(conversation_id: Option<String>)` Tauri command: leaves the old `realtime:room:<old_cid>` (`phx_leave`), joins `realtime:room:<new_cid>` (`phx_join` with `broadcast: { self: false }` + `access_token`), and automatically rejoins the active room after any reconnect. Schedule a 3.5s expiry sweep task when remote typing entries arrive so typing indicators clear reliably even without an explicit `is_typing: false` broadcast.
- **Rationale**: Fixes all 4 live Realtime defects cleanly in one cohesive module without introducing external client SDKs.
- **Alternatives considered**:
  - Polling fallback timer: Increases server load and latency; proper Phoenix WebSocket lifecycle handling solves root causes directly.

---

## Decision 10: Authentic Key Fingerprints, Test Strategy & Lean Cleanup (FR-019, FR-020, FR-021 / Findings #18, #20)

- **Decision**:
  1. **Authentic Fingerprints**: Add `compute_identity_fingerprint(x25519_pub: &[u8; 32], ed25519_pub: &[u8; 32]) -> String` (`SHA-256(b"privatetalk-id-fp-v1:" || x25519_pub || ed25519_pub)` truncated to 8 bytes = 64 bits formatted `"XXXX • XXXX • XXXX • XXXX"`) and `compute_channel_fingerprint(conv_id: Uuid, epoch: i32, epoch_key: &[u8; 32]) -> String` (`SHA-256(b"privatetalk-chan-fp-v1:" || conv_id || epoch_be || epoch_key)` truncated to 8 bytes = 64 bits formatted `"XXXX • XXXX • XXXX • XXXX"`) in `src-tauri/src/crypto/keys.rs`. Expose `identity_fingerprint: String` on `UserProfileDto` and `channel_fingerprint: Option<String>` on `ConversationDto`. Remove `formatCryptoFingerprint` from frontend.
  2. **Automated Test Suites**:
     - Default offline `cargo test`: Add `media_cache_tests.rs` (65+ entry eviction byte accounting), `postgrest_http_tests.rs` (mock HTTP verifying RFC3339 `Z` pagination encoding, scoped `message_reads` `in.(...)` filter, `get_unread_counts` RPC, `rename_group_conversation` RPC, `profile_key_backups` endpoints), `realtime_protocol_tests.rs` (mock WebSocket verifying `presence_state`, `phx_join` on `realtime:room:<cid>`, typing broadcast roundtrip, `access_token` refresh push, and reconnect after drop), plus expanded tests in `group_epoch_rotation_tests.rs` (self-leave `needs_rekey` + concurrent sender rekey convergence + outsider rejection), `conversation_creation_tests.rs` (concurrent DM race preserving winner's key), `auth_refresh_tests.rs` (post-logout writeback non-resurrection & atomic DPAPI save), and `updater_security_tests.rs` (missing pubkey fails closed, zero-key rejected, slow >30s mock download succeeds, stalled chunk times out).
     - Dedicated live-DB RLS test suite (`supabase/tests/rls_security_tests.sql` + PowerShell runner `scripts/test-rls.ps1`): Executes adversarial multi-user SQL assertions (`SET LOCAL role authenticated; SET LOCAL request.jwt.claims = ...`) against local Supabase/PostgreSQL verifying FR-001, FR-002, FR-003, FR-005, FR-006, and FR-014 without blocking offline `cargo test`.
  3. **Lean Cleanup**:
     - Remove `@radix-ui/react-avatar`, `@radix-ui/react-dialog`, `@radix-ui/react-tooltip`, `@tauri-apps/plugin-notification` from `package.json`; remove `rand` and `reqwest` `multipart` feature from `src-tauri/Cargo.toml`.
     - Remove dead code: `window_focus_conversation`, `activate_conversation_window`, `NavigateConversationPayload`, `record_typing`, `getAttachmentPreviewKind`, `ALLOWED_ATTACHMENT_MIME_TYPES`, `MAX_ATTACHMENT_BYTES`, `validateAttachmentFile`, `formatCryptoFingerprint`, and legacy non-RPC conversation-creation fallback in `postgrest.rs`.
     - Consolidate the 3 duplicated `localStorage` ID-list persistence blocks (`pinned`, `muted`, `manuallyUnread`) into one reusable `createUserIdListStorage(prefix)` helper and split `src/lib/ui-polish.ts` into domain modules (`src/lib/timeline.ts`, `src/lib/preferences.ts`, `src/lib/formatting.ts`, `src/lib/composer.ts`, `src/lib/conversations.ts`) re-exported cleanly from `src/lib/ui-polish.ts` for zero import churn in existing tests while keeping each file focused and maintainable.
- **Rationale**: Aligns strictly with Clarification Q3 (Option A) and Q4 (Option A), satisfies Constitution Principles I, IV, and V, and achieves the full lean reduction target without breaking existing tests or workflows.
- **Alternatives considered**:
  - Deleting `src/lib/ui-polish.ts` barrel entirely: Forces massive mechanical import edits across 3,210 lines of existing Vitest tests for minimal value; thin re-export barrel gives clean modular structure internally while keeping tests green.
