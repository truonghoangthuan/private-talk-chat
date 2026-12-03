# Research & Architectural Decisions: Daily Chat Controls & Privacy Polish

**Feature**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

All unknowns from Technical Context and Constitution v1.0.0 threat analysis are resolved below with concrete decisions grounded in Bloop's existing Rust/Tauri/React/Supabase architecture.

---

## 1. Local Search Filter Grammar & Execution (`from:`, `has:`, `on:`, `after:`, `before:`)

- **Decision**: Parse filter tokens client-side inside `src-tauri/src/state/search_index.rs` (authoritative Rust search execution) and mirror a pure TypeScript parser/composer helper in `src/lib/search-filters.ts` for clickable filter chips and `<mark>` free-text highlighting. Keep the existing `search_messages(query, conversation_id, limit)` IPC command signature intact and add `invalid_filters: Vec<String>` to `SearchResultsDto`.
- **Rationale**:
  - `SearchIndex` already runs strictly in RAM with `Zeroizing<String>` entries, hydrated on demand from decrypted verified envelopes. Extending `IndexedMessage` with `sender_username`, `sender_username_lower`, `sender_display_name_lower`, `attachment_is_spoiler`, and `expires_at` requires zero server queries, zero SQL changes, and zero new IPC commands.
  - Passing `&HashMap<Uuid, String>` (`sess.contact_nicknames`) and `sess.user_id` into `SearchIndex::search` lets `from:` match canonical `@username`, original display name, private local nickname, and `from:me` in a single local pass without ever transmitting nicknames or filter terms.
  - Using `chrono::Local` (`created_at.with_timezone(&Local).date_naive()`) evaluates `on:`, `after:`, and `before:` (`YYYY-MM-DD`) in the user's local calendar timezone with inclusive bounds (and accepts an injectable timezone offset in unit tests for deterministic CI runs).
  - Returning only the extracted `free_text` portion from `src/lib/search-filters.ts` to `MessageTimeline`'s `searchQuery` prop ensures inline `<mark>` highlights actual keywords rather than filter syntax like `from:@alice`.
  - Supporting quoted sender values (`from:"Alice Ops"`) handles multi-word display names and local nicknames cleanly.
- **Alternatives considered**:
  - *Separate structured filter object over IPC*: Rejected because users can type filters directly into the search input; keeping a single canonical query string parsed identically by Rust and TS lets typed syntax and clickable chips stay 100% synchronized with minimal code.
  - *Server-side date or attachment filtering*: Rejected under Constitution Principles I & II; sending filter predicates or content-type queries leaks user search intent to the server.

---

## 2. Disappearing Messages: Authenticated Expiration, Permissions & Permanent Purge

- **Decision**:
  1. Add `disappearing_ttl_seconds` (`NULL | 3600 | 86400 | 604800`), `disappearing_updated_by`, and `disappearing_updated_at` on `public.conversations`, plus `expires_at timestamptz NULL` on `public.messages` in `supabase/migrations/0013_disappearing_messages.sql`.
  2. Enforce host-only timer changes in groups (and member-allowed changes in direct chats and `Note to Self`) inside one atomic `SECURITY DEFINER` RPC `public.set_conversation_disappearing_timer` that updates the conversation and inserts a persistent (`expires_at = NULL`), Ed25519-signed encrypted notice message (`EncryptedMessageEnvelope.system_notice = Some(SystemNoticeEnvelope::DisappearingTimerChanged { ttl_seconds })`).
  3. Bind `expires_at: Option<DateTime<Utc>>` (normalized to whole UTC seconds for bit-exact PostgreSQL `timestamptz` round-trip) inside `EncryptedMessageEnvelope` AND store the matching `expires_at` on `public.messages`. On decryption, verify `env.expires_at == row.expires_at`; any mismatch fails closed (`DecryptionStatus::VerificationFailed`). Enforce `expires_at` immutability via a `BEFORE UPDATE` SQL trigger so edits preserve the original deadline.
  4. Enforce defense-in-depth expiration:
     - `messages_select_member` RLS includes `AND (expires_at IS NULL OR expires_at > now())` so expired rows can never be read from PostgreSQL.
     - `public.purge_expired_messages(p_conv_id uuid DEFAULT NULL)` (`SECURITY DEFINER`) performs hard `DELETE FROM public.messages WHERE expires_at IS NOT NULL AND expires_at <= now() AND is_conversation_member(...) RETURNING id, conversation_id, media_object_path` — automatically cascading `pinned_messages`, `message_reads`, `message_reactions`, `poll_votes`, and `poll_closures` via existing foreign keys.
     - Clients delete returned `media_object_path` objects from `chat-media` (permitted by existing `chat_media_delete_member` policy), evict from `DecryptedMediaCache`, `MediaDescriptorCache`, `SearchIndex`, and DPAPI `saved_bookmarks`, and emit `realtime:messages_expired`.
     - Local sweep runs in `lib.rs`'s existing 2-second unlocked loop (evicting locally expired messages immediately when `now >= expires_at` even if offline, and invoking remote `purge_expired_messages` every 30s or when a local deadline trips) plus on login/unlock/restore and conversation open.
     - `privatetalk-media://` (`resolve_media_protocol_sync` / `load_verified_media_bytes`) checks `expires_at <= Utc::now()` and evicts + returns `404 Not Found` fail-closed.
  5. Preserve reply fail-closed semantics on expired parents by storing optional `reply_to_expires_at: Option<DateTime<Utc>>` inside the child's signed `EncryptedMessageEnvelope`. When `parent_id` is hard-deleted and `reply_to_expires_at <= Utc::now()`, `resolve_reply_preview` renders `DecryptionStatus::Expired` (`"Expired message"`, `text: None`, `quoted_text: None`). Missing parents without a past `reply_to_expires_at` retain existing fail-closed `VerificationFailed` behavior, and visible cross-conversation parents remain unconditionally rejected (`Err(())`).
- **Rationale**:
  - Hard-deleting expired rows leaves zero residual ciphertext or tombstones in `public.messages` and uses PostgreSQL's built-in `ON DELETE CASCADE` to clean up pins, reads, reactions, and polls atomically.
  - Signing the timer-change notice as a regular `EncryptedMessageEnvelope` avoids adding a new plaintext notices table, keeps notice text E2EE/localizable (rendering peers with the viewer's private local nickname), and naturally orders notices chronologically in the timeline.
  - Truncating `expires_at` to whole UTC seconds avoids sub-millisecond PostgREST serialization drift breaking exact equality checks between `env.expires_at` and `row.expires_at`.
  - Anchoring expiration to send time (with `BEFORE INSERT` RLS check verifying `expires_at IS NOT NULL` when `disappearing_ttl_seconds IS NOT NULL`, plus generous ±5 min clock-skew upper bound) prevents stale/tampered clients from bypassing an active timer while staying resilient to minor Windows clock drift and disabled read receipts.
- **Alternatives considered**:
  - *Requiring `pg_cron` on Supabase*: Rejected because `pg_cron` requires extra extension enablement/privileges not guaranteed across Supabase tiers or local loopback tests; combining RLS read wall + `purge_expired_messages` RPC + client timer ticks works identically in production Supabase and `LocalLoopbackStore` with zero extra infrastructure.
  - *Soft-deleting expired messages into `is_removed = true` tombstones*: Rejected because the spec requires expired messages to disappear permanently from timelines (not leave `"Message removed"` tombstones cluttering ephemeral chats).
  - *Read-receipt-triggered countdown*: Rejected because Bloop supports `"Send read receipts: Off"` and multi-member groups where read times diverge.

---

## 3. Quote-Selected-Text Reply (`reply_quote_text`)

- **Decision**: Add optional `reply_quote_text: Option<String>` to `EncryptedMessageEnvelope` (validated on encrypt & decrypt: requires `reply_to_message_id.is_some()`, trimmed `1..=300` Unicode chars, no disallowed control characters; invalid envelopes fail closed as `VerificationFailed`), `OutboxEntry` (zeroized on `Drop`), `message_send` / `outbox_enqueue*` IPC inputs, and `MessageReplyPreviewDto.quoted_text`.
- **Rationale**:
  - Sealing `reply_quote_text` inside `EncryptedMessageEnvelope` preserves zero server plaintext and binds the excerpt cryptographically to the sender's Ed25519 signature and parent `reply_to_message_id`.
  - In `resolve_reply_preview`, `quoted_text` is populated **only** when the parent message is `DecryptionStatus::Verified` (not removed, not expired, not verification-failed). When the parent is removed or expired, `resolve_reply_preview` sets `quoted_text: None` and `text: None`, guaranteeing deleted/expired content never lingers in child reply previews (FR-009).
  - Spoiler safety is enforced at two layers:
    1. Frontend (`MessageBubble.tsx` + `FormattedMessageText.tsx`): masked `SpoilerSpan` nodes are non-selectable (`select-none`, `data-spoiler-masked="true"`), selections spanning multiple bubbles are ignored, and any portion of a selection overlapping a revealed `SpoilerSpan` (`data-spoiler-revealed="true"`) is replaced with `[Spoiler]` before attaching to the composer.
    2. Backend (`messages/mod.rs`): `reply_quote_text` is passed through `spoiler::mask_spoilers()` on send and decode, and if the parent envelope contains `||spoiler||` spans whose hidden inner text matches the quote, it is masked as `[Spoiler]` defensively.
- **Alternatives considered**:
  - *Storing character offsets `(start, end)` into parent text*: Rejected because editing the parent message shifts offsets and corrupts the quote, and offsets break if parent text has markdown/spoiler syntax. Storing the authenticated trimmed excerpt (up to 300 chars) and clearing it if parent is removed/expired is simpler, edit-resilient, and matches Telegram/WhatsApp behavior.

---

## 4. Spoiler Media Attachments (`AttachmentMetadata.is_spoiler`)

- **Decision**: Add `#[serde(default, skip_serializing_if = "is_false")] pub is_spoiler: bool` to `AttachmentMetadata` inside `EncryptedMessageEnvelope` (validated fail-closed in `verify_and_decrypt_message`: `is_spoiler` may only be `true` when `is_inline_media_mime(&mime_type)`). Propagate `is_spoiler: bool` through `MediaAttachmentDto`, `SharedMediaItemDto`, `MessageReplyPreviewDto` (`attachment_is_spoiler`), `OutboxEntry`, `OutboxBatchItemInput`, `OutboxItemDto`, and `SavedBookmarkEntry` / `SavedBookmarkDto`. Reuse the existing `spoilerResetVersion` signal in `App.tsx` (which already increments on window blur, lock, and conversation switch) inside `MediaViewer.tsx`.
- **Rationale**:
  - Placing `is_spoiler` inside `AttachmentMetadata` inside the AEAD + Ed25519 envelope ensures zero server visibility and prevents stripping the flag without failing verification.
  - Because `MediaViewer.tsx` already handles both inline timeline media and the full-screen lightbox gallery, adding local `revealed` state synchronized to `spoilerResetVersion` and `activeItem.message_id` covers timeline, pinned view, and lightbox in one single component with `< 16 ms` synchronous re-blur (SC-005).
  - For `<video>` spoilers, withholding `controls` and pausing playback whenever `revealed` flips back to `false` prevents background audio/video leakage on focus loss.
  - Across all 6 secondary surfaces (sidebar preview, reply quote, pinned banner, search hits, saved bookmarks, OS/in-app notifications), spoiler media renders strictly as `[Spoiler photo]` or `[Spoiler video]` (never leaking raw filenames or thumbnails).
  - `message_forward_core` copies `att.is_spoiler` when re-encrypting verified media for the destination conversation.
  - All decrypted media continues to reside solely in RAM (`DecryptedMediaCache` with `Zeroizing<Vec<u8>>`), served only over `privatetalk-media://` with `Cache-Control: no-store`.
- **Alternatives considered**:
  - *Separate encrypted thumbnail or server-side blur*: Rejected under Constitution Principle II (server never sees plaintext media) and Ponytail simplicity (in-memory CSS heavy blur over RAM-cached media plus opaque click-to-reveal overlay is instant and zero-dependency).

---

## 5. Custom Quick-Send Emoji & Custom Hover Reaction Bar

- **Decision**: Persist per-user emoji quick-action preferences locally in a dedicated Windows DPAPI-protected file `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi` (`DpapiProtectedEmojiPreferences`, mirroring `015`'s `nicknames-<user_id>.dpapi` pattern), hydrated into `DpapiProtectedSession` on unlock/login/restore and zeroized on lock/logout/`Drop`. Add two focused local-only Tauri IPC commands (`conversation_quick_emoji_set`, `quick_reactions_set`) emitting `preferences:emoji_preferences_updated`, plus fields `quick_send_emojis` and `quick_reaction_emojis` on unlocked `SessionRestoreDto` (empty when locked). Validate every emoji strictly against `crate::crypto::emoji_catalog::is_valid_reaction_emoji`.
- **Rationale**:
  - Mirrors the battle-tested `DpapiProtectedNicknames` storage architecture: respects `PRIVATE_TALK_PROFILE`, isolates accounts strictly on the same Windows machine, protects conversation UUIDs at rest via Windows DPAPI (`CRYPTPROTECT_UI_FORBIDDEN`), hides preferences while Quick-Locked, and transmits zero bytes over the network.
  - Reuses the existing `EmojiPickerPopover` (backed by the 255-entry offline catalog) for both the composer quick-send right-click popover / Vault Inspector picker and the 6-slot quick-reaction customizer in `ProfileModal` (Settings).
  - Default quick-send emoji is `"👍"`. Default 6 hover reaction slots are `["👍", "❤️", "😂", "😮", "😢", "🔥"]` (trimmed cleanly from the current 7-item `QUICK_REACTION_EMOJIS` constant to match spec FR-013's 6 slots, with swap-on-duplicate logic preventing duplicate slots).
- **Alternatives considered**:
  - *Storing in unencrypted `localStorage` or `preferences.json`*: Rejected because `localStorage` is not DPAPI-protected, does not follow `PRIVATE_TALK_PROFILE` isolation cleanly on shared WebView profiles, and `preferences.json` is plaintext on disk (exposing conversation UUIDs).
  - *Syncing custom quick emojis to Supabase*: Rejected per spec FR-014 & Assumptions (personal local shortcuts with zero server metadata leakage and no multi-party conflict).

---

## 6. Dependency & Attack Surface Summary

- **New Rust crates**: 0 (`chrono`, `uuid`, `zeroize`, `serde`, `chacha20poly1305`, `ed25519-dalek`, `windows` already present).
- **New npm packages**: 0 (`lucide-react`, React 19, Tailwind CSS v4 already present).
- **CSP / Capabilities changes**: 0 (`src-tauri/tauri.conf.json` and `src-tauri/capabilities/default.json` unchanged).
- **New SQL migrations**: 1 (`supabase/migrations/0013_disappearing_messages.sql`).
- **New Tauri IPC commands**: 3 (`conversation_set_disappearing_timer`, `conversation_quick_emoji_set`, `quick_reactions_set`).
- **New Tauri IPC events**: 2 (`realtime:messages_expired`, `preferences:emoji_preferences_updated`).
