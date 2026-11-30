# Technical Research: Daily Chat Essentials & Desktop Usability Suite

**Feature**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

This document resolves all architectural, cryptographic, storage, and Windows platform decisions for the 10 features in `013-daily-chat-essentials` (`FR-001` through `FR-011`) while maintaining strict compliance with the Bloop Constitution (v1.0.0) and minimizing new dependencies and attack surface.

---

## Decision 1: Multi-File Attachment Staging, In-Memory Thumbnails & Sequential Delivery (`FR-001`)

- **Decision**:
  1. Stage up to `10` attachments (`<= 50 MiB` each) in composer React state via multi-select file dialog (`open({ multiple: true })`), multi-path drag-and-drop (`tauriClient.onFileDragDrop`), and multi-image clipboard paste. Disambiguate colliding clipboard paste filenames sequentially (`pasted-image.png`, `pasted-image-2.png`, etc.).
  2. Generate pre-send image thumbnails strictly in RAM with **zero unencrypted temporary files** (Constitution Principle III, SC-001):
     - Clipboard-pasted images use `URL.createObjectURL(file)` in the WebView (revoked on remove/clear/unmount).
     - Native disk paths call a single Rust IPC command `attachment_stage_preview(file_paths: Vec<String>)` (gated by `ensure_active_session`). For images `<= 2 MiB`, return `data:{mime};base64,...` directly after magic-byte verification (`detect_pasted_image_mime`). For larger images (`2 MiB < size <= 50 MiB`), decode and downscale in RAM to max `256px` edge using the already-enabled Windows WIC API (`Win32_Graphics_Imaging`: `IWICImagingFactory` + `IWICBitmapScaler` -> PNG/JPEG `IStream` on `HGLOBAL`, zeroized on drop). Non-image files return metadata only (`size_bytes`, `mime_type`, `kind`, `is_executable`, `preview_data_url: None`).
     - Validate each item independently so valid items remain staged while rejected items (`0 bytes`, `> 50 MiB`, or over the 10-item cap) report per-item inline errors without clearing existing staged items or draft text.
  3. Dispatch multi-file batches (`2..=10` items) and offline sends through a new atomic `outbox_enqueue_batch` IPC command that writes all `OutboxEntry` records in a single Windows DPAPI save, attaching optional text and `reply_to_message_id` to item `0` and sending items `0..N` sequentially via the existing single-flight `outbox_flush_inner` loop. Increase the RAM-only `OutboxPastedBlobCache` aggregate cap from `50 MiB` to `150 MiB` (matching `DecryptedMediaCache`) while preserving the `50 MiB` per-file ceiling. Preserve FIFO insertion order in `outbox_flush_inner` using monotonic sequence numbers so same-millisecond batch items never reorder.
- **Rationale**: Reusing `outbox_flush_inner` satisfies every multi-file acceptance and edge-case requirement (ordered delivery, offline queuing, partial delivery where files `#1–#2` stay sent, `#3` deleted/failed surfaces `Failed` with Retry/Cancel, and `#4–#5` continue/remain queued) in a single code path with zero duplicated retry logic and zero new crates. Both `data:` and `blob:` are already permitted in `tauri.conf.json` CSP `img-src`.
- **Alternatives Considered**:
  - *Multi-attachment-per-message envelope*: Rejected per spec assumption; would break backward compatibility with existing message schemas, `chat-media` object layout (`{cid}/{mid}.enc`), and single-attachment download/pin/forward flows.
  - *Adding Rust `image` crate for thumbnails*: Rejected; `windows` crate already enables `Win32_Graphics_Imaging` (used by `platform/clipboard.rs`), avoiding extra dependencies.
  - *Writing preview thumbnails to `%TEMP%`*: Strictly prohibited by Constitution Principle III.

---

## Decision 2: Local Zero-Knowledge Shared Files & Shared Links Index (`FR-002`)

- **Decision**:
  1. Extend the existing RAM-only `SearchIndex` (`src-tauri/src/state/search_index.rs`) to capture lightweight verified metadata on every `IndexedMessage`: `attachment_kind`, `attachment_mime_type`, `attachment_size_bytes`, `attachment_is_executable`, and `extracted_urls: Vec<Zeroizing<String>>`.
  2. Extract HTTP/HTTPS URLs strictly client-side in Rust during `SearchIndex` ingestion using a pure parser mirroring `splitMessageTextIntoLinkSegments` in `src/lib/formatting.ts` (strictly `http://` or `https://`, trimming trailing punctuation and unmatched closing brackets; rejecting `javascript:`, `file:`, `data:`, and non-web schemes).
  3. Expose one IPC command `conversation_list_shared_items(conversation_id)` that checks `ensure_active_session` + conversation membership, hydrates unsynced pages of the conversation via the existing `hydrate_conversation_for_search` (up to full history, e.g., 25 pages / 2,500+ messages; populating `MediaDescriptorCache` for hydrated attachments so Save works immediately), and returns reverse-chronological `media`, `files`, and `links` directly from RAM.
  4. Exclude `is_removed` and `VerificationFailed` messages unconditionally; message edits update `SearchIndex` in place, and removals/group-leaves/Quick-Lock/Sign-Out immediately evict entries.
- **Rationale**: Reuses Bloop's existing encrypted backfill pipeline, `Zeroizing` RAM bounds (`32 MiB` / `10,000` messages), and fail-closed verification. Guarantees `<1s` lookup across `1,000+` messages (SC-002) with `0` plaintext filenames or URLs ever queried from or stored on Supabase.
- **Alternatives Considered**:
  - *Filtering only currently loaded timeline messages in React*: Rejected; fails User Story 2 Independent Test (`60+` messages) and SC-002 (`1,000+` historical messages).
  - *Server-side `has_file` / `has_link` columns or SQLite cache on disk*: Rejected; leaks metadata to server or risks unencrypted plaintext URLs/filenames on disk (violating Constitution Principles II and III).

---

## Decision 3: Availability Status, Status Note & Do Not Disturb Suppression (`FR-003`)

- **Decision**:
  1. Extend the existing Supabase Realtime `presence:global` channel (`src-tauri/src/supabase/realtime.rs`) rather than adding a database table. Each presence track payload carries `"status": "online"` (for backward compatibility with older clients), `"availability": "available" | "busy" | "dnd" | "away"`, and `"status_note": Option<String>` (0–60 Unicode scalar chars, trimmed, control/newline characters stripped).
  2. Upgrade `RealtimeManager`'s presence store from `HashSet<Uuid>` to `HashMap<Uuid, PresenceState>`, mapping legacy `"status": "online"` without `availability` to `AvailabilityStatus::Available`. Keep `online_user_ids` in `realtime:presence_changed` alongside `presence_by_user` for full backward compatibility.
  3. Store the user's selected `my_availability` and `my_status_note` in `DpapiProtectedSession` (cleared on sign-out, zeroized on `Drop`). On WebSocket reconnect, `RealtimeManager` automatically re-announces the active state (preserving `Busy`/`DND` across transient drops per Edge Case #6).
  4. On Quick Lock (`seal_session_keys_immediately` / `auth_lock_session_core`), switch the broadcast presence to `availability: "away", status_note: null` without overwriting the user's saved preference; on Unlock (`auth_unlock_session_core`), restore and re-announce the user's saved availability and status note.
  5. Enforce `Do Not Disturb` (`dnd`) alert suppression in **both** Rust (`should_notify_for_message` blocking native OS toasts and `notification:play_sound`) and React (`shouldShowMessageNotificationToast` blocking in-app toasts and chime playback), overriding `All Messages`, `Mentions Only`, and `@all` while keeping unread badges and timeline updates intact.
- **Rationale**: Zero DB migrations, `<2s` live propagation (SC-003), automatic `Offline` transition on disconnect/sign-out via Phoenix Presence leaves, and zero stale presence left behind.
- **Alternatives Considered**:
  - *Persisting status/note in `public.profiles` SQL columns*: Rejected; creates stale availability when a user crashes/disconnects without graceful logout and requires extra PostgREST polling/writes.

---

## Decision 4: Reaction Attribution ("Who Reacted") & Bundled Offline Emoji Catalog (`FR-004`)

- **Decision**:
  1. Extend `ReactionSummaryDto` with `reactors: Vec<ReactionReactorDto>` (`{ user_id, display_name }`) populated directly inside the existing `hydrate_reactions_for_messages` loop in `src-tauri/src/commands/messages/reactions.rs`, which already decrypts every reaction row and batch-fetches reactor profiles. Zero extra server or IPC queries per hover.
  2. Replace the 20-emoji ceiling with a shared bundled offline catalog (~240 curated emojis across 8 categories: `Smileys`, `Gestures`, `Hearts & Symbols`, `Celebration`, `Work & Tech`, `Objects`, `Nature`, `Food & Travel`, strictly containing all 20 original `CURATED_REACTION_EMOJIS` for full backward compatibility):
     - Frontend: static TypeScript array `src/lib/emoji-catalog.ts` (`emoji`, `name`, `category`, `keywords`) with instant `<5 ms` client-side keyword filtering and `localStorage` recent emojis (zero network requests, zero npm packages).
     - Rust: matching `src-tauri/src/crypto/emoji_catalog.rs` backed by `OnceLock<HashSet<&'static str>>` used by `validate_reaction_emojis` and `message_toggle_reaction_core` to reject any non-catalog string, multi-emoji concatenation, or invalid payload fail-closed.
  3. Retain the existing max-20 distinct emojis per message and per-user envelope cap (`validate_reaction_emojis`), ensuring encrypted `message_reactions.ciphertext` stays well within the existing `1024`-byte PostgreSQL check constraint (zero DB migration needed).
  4. Extract a single reusable `EmojiPickerPopover.tsx` component shared by `MessageComposer` and `MessageBubble` (alongside the quick-reaction bar).
- **Rationale**: Zero external dependencies, zero network requests (SC-004), full fail-closed cryptographic validation on both client and decryptor, and zero DB schema changes.
- **Alternatives Considered**:
  - *Installing `emoji-mart` / `@emoji-mart/data`*: Rejected; adds megabytes of bundle weight and third-party dependency surface when ~240 curated offline entries cover daily messaging in ~12 KB and keep Rust/TS allowlist parity trivial to test.
  - *Accepting arbitrary Unicode strings in reaction envelopes*: Rejected; weakens fail-closed input validation and enables payload bloat or spoofed multi-character text pills.

---

## Decision 5: Windows DPAPI-Protected Saved Messages / Bookmarks (`FR-005`)

- **Decision**:
  1. Store saved bookmarks locally inside `DpapiProtectedSession` (`saved_bookmarks: Vec<SavedBookmarkEntry>`, max `500` entries, newest-saved first) in `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`, with all text/filename preview strings zeroized in `DpapiProtectedSession::drop`.
  2. Expose two IPC commands gated by `ensure_active_session`:
     - `bookmark_toggle(conversation_id, message_id)`: verifies conversation membership and cryptographically verifies the target message is `DecryptionStatus::Verified` and `!is_removed` before saving; toggling an already-saved bookmark removes it immediately.
     - `bookmark_list()`: loads bookmarked message IDs, verifies active conversation membership, batch-fetches live `MessageRow`s via `get_messages_by_ids` when online to reflect message edits and automatically prune removed, unverified, or departed-group bookmarks (falling back to DPAPI snapshots for active conversations only on transient `NETWORK_ERROR`).
  3. On `message_remove_core`, realtime `is_removed` / `VerificationFailed` upsert, and `purge_local_conversation_state` (group leave/removal), automatically remove matching bookmark entries from `DpapiProtectedSession`.
  4. On Quick Lock (`auth_lock_session_core`), `ensure_active_session` blocks all `bookmark_*` calls (`SESSION_LOCKED`), `SessionRestoreDto` returns empty `bookmarked_message_ids`, and `purgeSessionUiState()` clears frontend bookmark state. On Sign Out (`auth_logout_core`), deleting `session.dpapi` purges all bookmarks completely.
- **Rationale**: 100% Windows DPAPI protected (Constitution Principle III), profile-isolated via `PRIVATE_TALK_PROFILE`, zero remote storage changes (per spec assumption), instant hide on lock, and guaranteed 100% purge on sign-out (SC-005).
- **Alternatives Considered**:
  - *Storing bookmarks in `localStorage` or `preferences.json`*: Strictly rejected; would persist plaintext message snippets outside Windows DPAPI and fail Quick-Lock concealment / Sign-Out purge invariants.
  - *Creating a synced Supabase `saved_messages` table*: Out of scope per spec assumption ("local Windows-protected message bookmarks... requiring no remote storage changes").

---

## Decision 6: Chat Archiving, Timed Mute & Sidebar Filters (`FR-006`)

- **Decision**:
  1. Store per-user `archived_conversation_ids: Vec<Uuid>` and `timed_mutes: HashMap<Uuid, TimedMuteEntry>` (`{ muted_until: DateTime<Utc>, previous_mode: ConversationAlertMode }`) in `DpapiProtectedSession` and mirror them per-user in `DesktopPreferences` (`archived_conversations_by_user`, `timed_mutes_by_user`), matching the exact persistence pattern already used for `conversation_alert_modes`.
  2. Implement a pure helper `resolve_effective_alert_mode(modes, timed_mutes, cid, now) -> ConversationAlertMode`: if `timed_mutes[cid]` exists and `now < muted_until`, returns `Muted`; if `now >= muted_until`, reverts to `previous_mode` (`All` or `MentionsOnly`, never `Muted`).
  3. Sweep expired timed mutes in three places:
     - On session restore, login, and unlock (`auth.rs`), immediately restoring any mute that expired while offline or while Bloop was closed (SC-006).
     - Inside the existing 2-second background timer in `src-tauri/src/lib.rs`, emitting `preferences:conversation_organization_updated` and refreshing the taskbar unread badge when any mute expires while the app is open (zero extra background tasks).
     - On incoming message evaluation in `realtime.rs` and `compute_total_unread`, ensuring exact accuracy without waiting for the 2-second sweep.
  4. Auto-unarchive rule: when a new verified incoming message (`sender_id != current_user`, `!is_removed`, `!is_edited`) arrives for an archived conversation whose effective alert mode is NOT `Muted`, remove it from `archived_conversation_ids` (persisting via `preferences_update` / `mutate_session_for_user`) so it returns to `All`. Muted archived conversations remain archived.
  5. Replace the single `Unread only` sidebar button with 4 filter pills (`All`, `Unread`, `Groups`, `Archived`) in `Sidebar.tsx`, where `All`/`Unread`/`Groups` exclude archived chats and preserve pinned-chat ordering.
- **Rationale**: Reuses existing alert-mode persistence, background loop, and taskbar badge synchronization with zero new tables or timers.
- **Alternatives Considered**:
  - *In-memory `setTimeout` timers in React for timed mute*: Rejected; breaks across app restarts/sleep and leaves Rust native notifications out of sync while the window is hidden or locked.

---

## Decision 7: Per-User Windows Launch-at-Startup Minimized to Tray (`FR-007`)

- **Decision**:
  1. Add `src-tauri/src/platform/startup.rs` (guarded by `#[cfg(windows)]`) reading/writing `HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run` using `windows::Win32::System::Registry` (adding only the `"Win32_System_Registry"` feature flag to the existing `windows = "0.58"` crate — **zero new crates**).
  2. Use registry value name `"Bloop"` (or `"Bloop_<sanitized_profile>"` when `PRIVATE_TALK_PROFILE` is set so multi-profile testing never collides with a real installation) and value data `"\"<current_exe_path>\" --startup-minimized"`. No administrator elevation is required (`HKCU`).
  3. Persist `launch_at_startup: bool` (default `false`) in `DesktopPreferences` (`preferences.json`). When toggled in `preferences_update`, apply the HKCU registry update *before* saving `preferences.json`; if the OS registry call fails, fail gracefully with `AppError("STARTUP_REGISTRY_ERROR", ...)` without desynchronizing UI state. Enabling always writes the current executable path (handling moved installs per Edge Case #8). Add `DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Bloop"` in `src-tauri/windows/nsis-hooks.nsh` `NSIS_HOOK_PREUNINSTALL` for clean uninstall.
  4. Set `"visible": false` on the `"main"` window in `src-tauri/tauri.conf.json`, and in `src-tauri/src/lib.rs` `.setup()`, inspect `std::env::args().any(|a| a == "--startup-minimized")`: show & focus immediately on normal launch, and stay hidden in the system tray when launched with `--startup-minimized` (preserving tray icon, unread badge, focus-loss blur, and session lock guarantees).
- **Rationale**: Standard Windows desktop startup mechanism requiring zero elevation, zero new crates (`tauri-plugin-autostart` not needed), zero startup window flash, and clean profile isolation.
- **Alternatives Considered**:
  - *Adding `tauri-plugin-autostart` crate*: Rejected; adds an external crate and plugin surface for ~60 lines of straightforward `HKCU\...\Run` Win32 Registry code already supported by our `windows` dependency.
  - *Windows Startup folder `.lnk` COM shell link*: Rejected; more COM boilerplate and harder to update cleanly when the executable moves.

---

## Decision 8: Privacy Toggles for Read Receipts & Typing Indicators (`FR-008`)

- **Decision**:
  1. Add `send_read_receipts: bool` (default `true`) and `show_typing_indicators: bool` (default `true`) to `DesktopPreferences` (`preferences.json`) and `DesktopPreferencesDto`.
  2. **Typing toggle**: When `show_typing_indicators == false`, `typing_set_status` in `src-tauri/src/commands/messages/mod.rs` immediately returns `Ok(())` without broadcasting any Phoenix frame (and `MessageComposer` / `App.tsx` also skips invoking it). Zero outgoing typing signals.
  3. **Read-receipt toggle without breaking local unread badges**:
     - Store `local_read_watermarks: HashMap<Uuid, LocalReadWatermark>` (`{ created_at: DateTime<Utc>, message_id: Uuid }`) inside `DpapiProtectedSession`.
     - When `send_read_receipts == false`:
       - `message_mark_seen_core` does **not** call `rpc_mark_conversation_read_up_to` (zero rows inserted into `public.message_reads`, zero Realtime events visible to peers). Instead, it resolves the target message's timestamp and advances `local_read_watermarks[cid] = max(existing, (created_at, id))` in `DpapiProtectedSession`.
       - `conversation_mark_all_read_core` does **not** call `rpc_mark_all_conversations_read`. Instead, it advances `local_read_watermarks[cid]` to `(Utc::now(), Uuid::max())` for all active conversations.
     - During `conversation_list_core`, `load_conversation_dto`, and `compute_total_unread`, if a conversation has a `local_read_watermark` and `server_unread > 0`:
       - Fast path: if `latest_message` has `(created_at, id) <= watermark`, effective `unread_count = 0` (zero extra queries).
       - Accurate count path: if `latest_message > watermark`, query `count_unread_messages_after(cid, user_id, watermark)` via a single indexed `HEAD` request to `/rest/v1/messages` with `Prefer: count=exact` (reusing `idx_messages_conv_created_id` from Migration 0009, parity in `LocalLoopbackStore`, zero DB writes, zero schema changes).
- **Rationale**: Prevents both peers AND the server from receiving seen receipts while `send_read_receipts` is disabled, keeps local unread badges 100% accurate across restarts and new incoming messages, and requires zero database migrations.
- **Alternatives Considered**:
  - *Adding a private `is_hidden` flag to `public.message_reads`*: Rejected; still transmits read timestamps to Supabase when the user opted out of sending read receipts.
  - *Clearing unread only in React memory*: Rejected; unread badges would reappear on every `conversation_list` refresh or app restart.

---

## Decision 9: Group `@all` Mention (`FR-009`)

- **Decision**:
  1. Add whole-token `@all` matching (case-insensitive, bounded by start-of-string/whitespace before `@` and non-word/end-of-string after `all`) in both Rust (`commands/preferences.rs` `message_mentions_user_or_all(text, username, is_group)`) and TypeScript (`src/lib/formatting.ts` `messageMentionsAll` / `messageMentionsViewer`). Strictly active only when `is_group == true`.
  2. In `src/lib/composer.ts`, inject a synthetic `@all` candidate (`user_id: "__all__"`, `username: "all"`, `display_name: "Everyone (all members)"`) into `filterMentionCandidates` when `isGroup == true`.
  3. In `src-tauri/src/commands/realtime.rs`, when an unlocked message arrives in a `MentionsOnly` conversation (and user is not in `dnd`), resolve `conv.is_group` (only queried for `MentionsOnly` conversations to avoid unnecessary overhead) and evaluate `message_mentions_user_or_all`. While Quick-Locked, `should_notify_for_message` continues returning `false` for `MentionsOnly` without decrypting ciphertext (Edge Case #4).
  4. Update `MessageBubble.tsx` and `shouldShowMessageNotificationToast` so verified received `@all` messages highlight for all group members and fire qualifying toasts/sounds in `Mentions Only` mode while honoring `Muted`, `DND`, and Quick Lock.
- **Rationale**: Mirrors the existing `@username` implementation with zero plaintext metadata transmitted to the server (Constitution Principle II).
- **Alternatives Considered**:
  - *Server-side `mentions_all` boolean column on `messages`*: Strictly rejected; leaks message content semantics to the server (violating Constitution Principle II).

---

## Decision 10: Unified Conversation Lightbox Gallery Navigation (`FR-010`)

- **Decision**:
  1. Consolidate the duplicated single-item lightbox in `MediaViewer.tsx` and modal wrapper in `VaultInspector.tsx` into one conversation-scoped `MediaLightbox` overlay driven by a single `lightboxMessageId: string | null` state in `App.tsx`.
  2. Build the ordered verified inline media list (`kind === "image" || kind === "video"`, `status === "verified"`, `!is_removed`) by merging loaded `messages` with hydrated `sharedItems.media` (from `conversation_list_shared_items`, deduplicated by `message_id`, sorted chronologically).
  3. Support both images (with zoom, double-click zoom, wheel zoom, Copy Image, Save) and videos (with `<video controls>` and Save) inside the gallery, displaying `currentIndex + 1 / total`, Previous/Next buttons (disabled at boundaries `0` and `total - 1`), and `ArrowLeft`/`ArrowRight` keyboard navigation (ignoring Ctrl/Meta combos).
  4. Reset `zoom` to `MIN_LIGHTBOX_ZOOM` on every item change and bind Copy/Save actions to the active `galleryItem`. If the active item is removed while open, clamp to the nearest remaining verified item or close if none remain (Edge Case #10). Keep standalone fallback behavior inside `MediaViewer` when `onOpenLightbox` is omitted so existing unit tests continue passing.
- **Rationale**: Eliminates duplicate lightbox code, provides consistent navigation whether opened from timeline or Vault Inspector, handles full conversation history, and renders in `<150 ms` per step from RAM-cached `privatetalk-media://` URLs (SC-009).
- **Alternatives Considered**:
  - *Adding a third-party lightbox library*: Rejected; existing lightbox already handles zoom, portals, keyboard shortcuts, and Tauri copy/save in ~120 lines.

---

## Decision 11: End-to-End Encrypted Group Quick Polls (`FR-011`)

- **Decision**:
  1. **Poll Definition**: Add optional `poll: Option<PollDefinitionEnvelope>` (`question: String`, `options: Vec<String>`, `allow_multiple: bool`) inside `EncryptedMessageEnvelope` (`src-tauri/src/crypto/aead.rs`). Automatically encrypted with `ChaCha20-Poly1305` and signed with `Ed25519` under `(conversation_id, message_id, epoch)`. Server stores **0 plaintext bytes** of question or options. Validate `1..=200` chars question, `2..=6` options of `1..=80` chars, and `conv.is_group == true` fail-closed (`DecryptionStatus::VerificationFailed` on invalid/DM polls). Disallow `message_edit` and `message_forward` on poll messages fail-closed.
  2. **Encrypted Poll Votes (`public.poll_votes`)**: Add a minimal table in `supabase/migrations/0010_group_polls.sql` mirroring `public.message_reactions` (`PRIMARY KEY (conversation_id, message_id, user_id)`, `epoch`, `nonce` 12B, `ciphertext` 18–512B, `signature` 64B, `updated_at`). Encrypt `EncryptedPollVoteEnvelope { option_indices: Vec<u8> }` using domain-separated HKDF (`b"privatetalk-poll-vote-aead-v1"`), AAD (`conversation_id || message_id || user_id || epoch`), and Ed25519 signature (`b"privatetalk-poll-vote-sig-v1"`). Empty selection deletes the user's vote row (retraction).
  3. **Signed Poll Closures (`public.poll_closures`)**: Add an immutable closure table (`PRIMARY KEY (conversation_id, message_id)`, `closed_by`, `epoch`, `signature` 64B, `closed_at`). `closed_by` signs `b"privatetalk-poll-close-v1" || conversation_id || message_id || closed_by || epoch` with their Ed25519 key.
  4. **Defense-in-Depth Authorization & Fail-Closed Rules**:
     - **Database RLS (`0010_group_polls.sql`)**:
       - `poll_votes` `INSERT`/`UPDATE`/`DELETE` require: `user_id = auth.uid()`, active group membership (`is_conversation_member` + `c.is_group = true`), `c.needs_rekey = false`, non-removed message in `conversation_id`, and `NOT EXISTS` in `poll_closures`.
       - `poll_closures` `INSERT` requires: `closed_by = auth.uid()`, active group membership, `c.is_group = true`, `c.needs_rekey = false`, non-removed message, and (`m.sender_id = auth.uid()` OR `c.host_id = auth.uid()`). No `UPDATE`/`DELETE` policies (immutable).
       - Update `remove_sent_message` RPC to delete associated `poll_votes` and `poll_closures` atomically.
       - Register `poll_votes` and `poll_closures` in `supabase_realtime` publication.
     - **Client-side Hydration & Commands (`commands/messages/polls.rs`)**:
       - `poll_create`, `poll_vote`, and `poll_close` all invoke `ensure_group_rekeyed_for_send` so pending post-leave key rotation completes before voting/closing (binding to the active epoch).
       - During poll hydration, verify Ed25519 signatures BEFORE AEAD decryption; reject any vote from a user not in active `conversation_members`, any out-of-range/duplicate `option_indices`, any multi-option vote on a single-choice poll, any vote timestamped after a verified closure, and any closure not signed by the poll creator or group host.
       - Full parity in `LocalLoopbackStore`.
- **Rationale**: Zero plaintext poll questions, options, or votes on Supabase (SC-010); reuses Bloop's exact reaction encryption, epoch rotation, and Realtime patterns; enforces every authorization rule at both PostgreSQL RLS and local cryptographic verification layers.
- **Alternatives Considered**:
  - *Storing poll votes as hidden reply messages in `public.messages`*: Rejected; pollutes message history, unread counts, pagination cursors, and latest-message previews, and makes vote changes/retractions messy.
  - *Allowing server-side plaintext poll options for SQL tallying*: Strictly prohibited by Constitution Principle II.
