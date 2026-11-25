# Phase 0 Research: Performance, Smoothness & Reliability Fixes

**Feature**: `007-performance-smoothness-fixes`  
**Date**: 2026-11-25  
**Scope**: Technical decisions for Findings #1–#15 (FR-001 through FR-021) using minimal, constitution-compliant changes with zero new third-party dependencies.

---

## 1. Composer Keystroke Isolation & Deferred Draft Synchronization (FR-001, FR-002, FR-003)

- **Decision**: Keep live keystroke state strictly local inside `MessageComposer`. Synchronize drafts to `App` via a lightweight `useDrafts` hook backed by both React state (for `Sidebar` preview updates) and a synchronous `useRef<Record<string, string>>` (for zero-loss reads on immediate switch). Debounce draft sync by 250 ms during typing, and flush synchronously on textarea `onBlur`, message send, and component unmount/conversation switch. Wrap `MessageTimeline`, `MessageBubble`, and `Sidebar` with `React.memo`, pass a boolean `isAutoEdit` instead of `autoEditMessageId`, cache `Intl.DateTimeFormat` instances and the mention `RegExp` at module scope in `src/lib/formatting.ts`, and `useMemo` per-message link/format/search segments inside `MessageBubble`.
- **Rationale**: Eliminates full-tree re-renders and hundreds of `Intl.DateTimeFormat` + regex allocations on every keystroke while guaranteeing zero dropped characters when switching chats before the 250 ms timer fires (including Playwright `e2e/tests/drafts.spec.ts`).
- **Alternatives considered**:
  - *External state store (Zustand / Jotai)*: Rejected under Constitution "Simplicity & Minimal Attack Surface" — adds a dependency for a single map + ref.
  - *Windowed virtual list (`@tanstack/react-virtual`)*: Explicitly out of scope per spec clarifications; paginated 50–500 rows stay smooth via `React.memo` and cached formatters.

---

## 2. Read-Receipt Fan-Out & Taskbar Badge Coalescing (FR-004, FR-005)

- **Decision**:
  1. Switch `SupabaseClient::upsert_message_reads` in `src-tauri/src/supabase/postgrest.rs` from `Prefer: resolution=merge-duplicates` to `Prefer: resolution=ignore-duplicates` (`ON CONFLICT DO NOTHING`) so Postgres never fires Realtime `UPDATE` events for already-read rows.
  2. In `message_mark_seen_core`, query the caller's existing `message_reads` for the candidate message IDs (`list_user_read_message_ids`) and insert only genuinely unread rows, returning `bool` (`any_inserted`) so `message_mark_seen` skips taskbar refresh when nothing changed.
  3. In `platform/taskbar.rs`, track the last rendered unread count in `AtomicU32` (`u32::MAX` sentinel) and skip main-thread COM/GDI `ITaskbarList3::SetOverlayIcon` work whenever the count is unchanged.
  4. In `commands/mod.rs`, coalesce Realtime `refresh_taskbar_badge` triggers via a 150 ms debounced single-flight task on `AppState` and coalesce incoming `message_reads` Realtime bursts over a 100 ms window into one batched `list_message_reads_for_messages` lookup per conversation.
- **Rationale**: Eliminates both the server-side Realtime storm (50 redundant `UPDATE` broadcasts per chat open) and client-side HTTP + Win32 COM storms with ~60 lines of standard Tokio code.
- **Alternatives considered**:
  - *New SQL RPC `mark_messages_seen`*: Viable, but `Prefer: resolution=ignore-duplicates` + filtering existing reads achieves identical zero-broadcast behavior without adding another `SECURITY DEFINER` RPC to audit and mirror in `LocalLoopbackStore`.

---

## 3. On-Demand Local Avatar Protocol & Bounded Avatar Cache (FR-006)

- **Decision**:
  1. Upload avatars in `profile_update_core` to versioned paths `{user_id}/avatar-{uuid_v4}.{ext}` (within the existing `{user_id}/` folder so existing `storage.objects` RLS policy `auth.uid()::text = (storage.foldername(name))[1]` stays unchanged) and best-effort delete the superseded avatar object after the profile row updates.
  2. Replace `resolve_avatar_data_url` (which downloaded and base64-encoded images inline into every DTO) with synchronous `resolve_avatar_url(avatar_path: &Option<String>) -> Option<String>` returning `privatetalk-media://localhost/avatar/<user_id>/<filename>` after strict path validation (valid UUID + `[a-zA-Z0-9._-]+`, no `..`, no extra segments).
  3. Rework `AvatarCache` in `src-tauri/src/state/mod.rs` to store raw `AvatarCacheEntry { mime_type: String, bytes: Vec<u8> }` in an `LruCache<String, AvatarCacheEntry>` bounded by both **64 entries** and **32 MiB** total bytes (separate from `DecryptedMediaCache`, cleared on `auth_logout` and `AuthRejected`).
  4. Extend the existing `privatetalk-media://` asynchronous URI handler in `src-tauri/src/lib.rs` to serve `/avatar/<user_id>/<filename>` with session gating (`403` when signed out), strict path validation (`400` on malformed/traversal), RAM cache lookup + async fetch from Supabase `avatars` bucket on miss, MIME sniff/validation (`image/png`, `image/jpeg`, `image/webp`), and `Cache-Control: no-store`.
  5. Add `onError` fallback state to all remaining avatar `<img>` tags (`NavRail`, `ProfileModal`, `MessageBubble` seen-receipt avatars) matching `Sidebar` and `ChatHeader`.
- **Rationale**: Reuses the existing `privatetalk-media:` protocol already whitelisted in `tauri.conf.json` CSP (`img-src 'self' data: blob: privatetalk-media:;`), keeps every DTO schema (`avatar_url: Option<String>`) backward compatible, cuts 50-message payload sizes by >95%, and automatically busts stale avatars on upload.
- **Alternatives considered**:
  - *Separate custom URI scheme (`privatetalk-avatar://`)*: Rejected — would require CSP edits and duplicate protocol registration for no security or performance benefit.
  - *Signed Supabase Storage URLs*: Rejected — leaks signed URLs to WebView, requires loosening `img-src` CSP to remote origins, and cannot be cleared on sign-out.

---

## 4. Concurrent Conversation List & Batched Message/Reply/Pin Loading (FR-007, FR-008, FR-009)

- **Decision**:
  1. Add three batched PostgREST queries (with exact `LocalLoopbackStore` parity) in `src-tauri/src/supabase/postgrest.rs`:
     - `get_conversation_by_id(access_token, conversation_id)` (`conversations?id=eq.{id}`)
     - `list_conversation_members_for_conversations(access_token, &[Uuid])` (`conversation_members?conversation_id=in.(...)&order=joined_at.asc,user_id.asc`)
     - `get_messages_by_ids(access_token, &[Uuid])` (`messages?id=in.(...)` chunked by 50)
     - `list_member_keys_for_conversations(access_token, &[Uuid], recipient_id)` (`conversation_member_keys?conversation_id=in.(...)&recipient_id=eq.{uid}&order=epoch.asc`)
  2. In `conversation_list_core`: Wave 1 `try_join!` (`list_conversations_for_user`, `rpc_get_unread_counts`) -> Wave 2 batch members -> Wave 3 batch profiles + concurrent `futures_util::stream::iter(...).buffer_unordered(8)` for latest message per conversation + single batched key unwrap & single DPAPI persist for any newly unwrapped keys.
  3. On chat open in `App.tsx`, clear `unread_count` locally (`unread_count: 0`) instead of calling `refreshContactsAndConversations()`.
  4. Add a single IPC command `message_load_initial(conversation_id, limit)` returning `{ messages: MessageDto[], pinned_messages: PinnedMessageDto[] }`, sharing one internal 2-pass batch decryption helper with `message_list_core` and `message_list_pinned_core`:
     - Wave 1 (`try_join!`): `list_messages` + `list_pinned_messages`.
     - Wave 2 (`try_join!`): `get_messages_by_ids(off_page_pin_ids)` (if any) + `get_profiles_cached(all_sender_and_pinner_ids)` + `build_seen_map_for_messages` + missing epoch keys.
     - Pass 1 (in-memory, single session snapshot): verify & decrypt all rows, build in-page preview map, collect off-page `reply_to_message_id`s (failing closed immediately on self-references).
     - Wave 3 (only if off-page reply IDs exist): `get_messages_by_ids(off_page_reply_ids)` + missing profiles/epochs.
     - Pass 2 (in-memory): attach verified reply previews (enforcing cross-conversation fail-closed rejection).
- **Rationale**: Cuts 20-conversation sidebar load from 60+ serial round trips to ~4 waves (>75% faster), cuts 50-message / 20-reply / 5-pin open from 25+ waves to <=3 waves with zero duplicate `list_pinned_messages` queries, and preserves existing `message_list` (pagination) and `message_list_pinned` (`realtime:pins_changed`) commands intact.
- **Alternatives considered**:
  - *Changing `message_list` return shape to include pins*: Rejected — breaks pagination callers, existing Rust tests, and E2E mocks for no gain over adding one thin `message_load_initial` command.
  - *Caching pinned rows in `AppState`*: Rejected — introduces multi-client stale cache bugs.

---

## 5. Optimistic Text Send, Lean `message_send_core` & Self-Echo Suppression (FR-010)

- **Decision**:
  1. In `message_send_core`: fetch only the target conversation via `get_conversation_by_id` (not `list_conversations_for_user`); validate/decrypt optional `reply_to_message_id` directly in memory without `resolve_pinned_map`/`build_seen_map`; after `insert_message`, construct `MessageDto` directly from local verified values (caching attachment descriptor if present) with zero post-insert DB re-queries or re-decryption. Total round trips for a normal text send: **2** (`get_conversation_by_id` + `insert_message`).
  2. Track recently sent message IDs in a bounded `LruCache<Uuid, Instant>` (cap 64, 15 s TTL) on `AppState`. In the Realtime `postgres_changes` `"messages"` handler, suppress redundant `fetch_and_decrypt_single_message` + `refresh_taskbar_badge` ONLY when `eventType == "INSERT"`, `sender_id == current_user`, and `recent_sent_ids` contains `msg_id` (allowing `UPDATE` edits/removes from other devices to sync normally).
  3. On the frontend, text-only sends (no `attachmentPath`) immediately append a local pending bubble (`id: "optimistic-..."`, `pending: true` UI-only flag), clear the composer and `replyingTo`, and unlock typing immediately. On success, swap the optimistic entry with the verified `MessageDto` (deduping against `realtime:message_upsert`). On failure, remove the optimistic bubble, restore the exact typed text and `replyingTo` target to `MessageComposer`, and display the error banner. Attachment sends retain the existing `sending` progress flow.
- **Rationale**: Meets SC-004 (<50 ms send feedback, <=2 backend round trips) while strictly preserving fail-closed invariants (optimistic bubble displays only the local user's own input and rolls back cleanly on any crypto/validation/network error).
- **Alternatives considered**:
  - *Optimistic bubbles for attachments*: Explicitly rejected in Spec Clarification Session 2026-11-23.

---

## 6. Bounded Network Timeouts for Control vs Large Media Transfers (FR-011)

- **Decision**:
  1. Enable the `"stream"` feature on the already-installed `reqwest = "0.12"` dependency in `src-tauri/Cargo.toml` (`bytes`, `futures-core`, `futures-util`, `tokio-util` are already in `Cargo.lock` — zero new crates).
  2. Maintain two configured `reqwest::Client` instances on `SupabaseClient` (with injectable `TimeoutConfig` for fast deterministic tests):
     - `http` (Auth, PostgREST, avatars, deletes): `connect_timeout = 10s`, `timeout = 30s`.
     - `media_http` (`chat-media` encrypted uploads & downloads up to 50 MB): `connect_timeout = 10s`, `read_timeout = 60s`, `timeout = 600s` (10-minute hard total cap).
  3. For `chat-media` downloads: read response chunks in a loop with `tokio::time::timeout(inactivity_timeout, resp.chunk())` inside a `tokio::time::timeout(hard_cap, ...)` guard (matching the proven pattern in `src-tauri/src/updater/mod.rs`).
  4. For `chat-media` uploads: stream the encrypted payload in 64 KiB `bytes::Bytes` chunks through a bounded `tokio::sync::mpsc::channel(2)` wrapped with `reqwest::Body::wrap_stream`, guarding each `tx.send(chunk)` with `tokio::time::timeout(inactivity_timeout, ...)` and the overall transfer with `tokio::time::timeout(hard_cap, ...)`. If the remote peer stops reading for 60 s, the channel backpressures and aborts cleanly with `SupabaseError::NetworkError`.
- **Rationale**: Prevents indefinite hangs during `auth_refresh` (which previously locked `refresh_lock` forever) and handles both stalled downloads AND stalled uploads for 50 MB blobs while allowing legitimate slow transfers up to 10 minutes.
- **Alternatives considered**:
  - *Single 30 s timeout on all requests*: Rejected — breaks legitimate 50 MB encrypted uploads/downloads on slow links (Clarification Session 2026-11-25).
  - *Only `read_timeout(60s)` without upload chunk backpressure*: Rejected — `read_timeout` does not fire while a TCP write is stalled sending a large request body.

---

## 7. Group-Leave Media Eviction & Offloaded Blocking Work (FR-012, FR-013)

- **Decision**:
  1. Add `remove_conversation(&self, conversation_id: Uuid)` to `DecryptedMediaCache` (updating `total_bytes` accurately and dropping `Zeroizing<Vec<u8>>` entries) and `MediaDescriptorCache` in `src-tauri/src/state/media_cache.rs`. Call both in `conversation_leave_group_core` immediately after `rpc_remove_or_leave_group_member` succeeds.
  2. Offload CPU-heavy and synchronous OS I/O operations off Tokio async worker threads via `tokio::task::spawn_blocking`:
     - Argon2id key derivations (`derive_supabase_auth_password`, `derive_key_wrapping_key`) in `auth_register_core` and `auth_login_core`.
     - 50 MB file reads and `encrypt_media_attachment` / `decrypt_media_attachment` in `message_send_core` and `load_verified_media_bytes`.
     - Windows DPAPI disk persistence (`save_session_to_path` / `load_session_from_path`) via `Arc<Mutex<()>>` `session_file_lock` acquired inside `spawn_blocking` (preserving post-logout anti-resurrection atomicity).
  3. Pass `&DpapiProtectedSession` snapshot into `decrypt_message_row_with_context` instead of calling `ensure_active_session().await` per message.
- **Rationale**: Closes the post-leave in-memory media retention gap (Constitution Principles I, III, IV) and keeps Tokio worker threads free for Realtime heartbeats and concurrent IPC commands during Argon2id/50 MB crypto/DPAPI disk writes.
- **Alternatives considered**:
  - *Dedicated rayon thread pool*: Rejected — `tokio::task::spawn_blocking` is already part of Tokio and avoids adding a new crate.

---

## 8. Single-Pass Privacy Shield, rAF Resize/Scroll, Stable Listeners, Unread & Search Fixes (FR-014..FR-020)

- **Decision**:
  1. **FR-014**: Remove `blur-xl` from the two content wrapper divs in `App.tsx`, keeping `privacyShieldOverlay` (`fixed inset-0 z-50 backdrop-blur-2xl bg-[var(--bg-canvas)]/85`) plus `select-none pointer-events-none` and `aria-hidden={!isWindowFocused}` across both signed-out and signed-in views.
  2. **FR-015**: Throttle `AppShell` sidebar drag `mousemove` via `requestAnimationFrame` (skipping redundant `setSidebarWidth` when clamped width is unchanged); coalesce `MessageTimeline` `handleScroll` checks via `requestAnimationFrame` and skip `setIsNearBottom` when `nearBottom === wasNearBottomRef.current`.
  3. **FR-016**: Key realtime listener registration solely on `[user?.id]` and global `keydown` listener on `[]`, reading current `selectedConversationId`, `conversations`, `user`, and `manuallyUnreadConversationIds` from refs.
  4. **FR-017**: Fix `applyMessageUpsertToConversations` so `latest_preview` updates on `>=` (covering edits of the latest message), while `unread_count` increments ONLY when `!msg.is_removed && !msg.is_edited && msg.sender_id !== currentUserId && msg.conversation_id !== selectedConversationId && !countedIds.has(msg.id) && (!target.latest_timestamp || msg.created_at > target.latest_timestamp)`. Fix unknown-conversation detection in `onMessageUpsert` by checking `conversationsRef.current.some(...)` before calling `setConversations`, avoiding the React 19 batching bug.
  5. **FR-018**: Add `supabase/migrations/0005_performance_indexes.sql` with three indexes matching `get_unread_counts()` predicates (`conversation_members (user_id, conversation_id)`, partial `messages (conversation_id, sender_id, id) WHERE NOT is_removed`, `message_reads (user_id, conversation_id, message_id)`). Switch `ProfileCache` from unbounded `HashMap` to `LruCache` with capacity `512`.
  6. **FR-019**: Debounce `MessageSearchBar` query propagation/matching by 150 ms (flushing immediately on empty string `""` so Clear/Escape stays instant) and cancel previous `scrollToMessage` rAF + timers via refs before scheduling new jumps.
  7. **FR-020**: Delete dead `sanitizeAttachmentDownloadFilename` (and its dead test); merge the 5 unique test blocks from `src/lib/__tests__/ui-polish.test.ts` into `src/lib/ui-polish.test.ts` and remove the duplicate file; extract `src/hooks/useDrafts.ts`, `src/hooks/useRealtimeEvents.ts`, and `src/hooks/useConversationMessages.ts` from `src/App.tsx`.
- **Rationale**: Every change is minimal, targeted at the confirmed root cause, preserves all existing tests and E2E selectors, and introduces zero new libraries.
- **Alternatives considered**:
  - *Removing `backdrop-blur-2xl` and keeping `blur-xl`*: Rejected — `privacyShieldOverlay` already provides the branded centered shield and `backdrop-blur-2xl` cleanly obscures all underlying layers including portals/banners in one compositor pass.
  - *Splitting `App.tsx` into 10+ context providers*: Rejected — 3 focused custom hooks (`useDrafts`, `useRealtimeEvents`, `useConversationMessages`) cleanly separate responsibilities with minimal indirection.
