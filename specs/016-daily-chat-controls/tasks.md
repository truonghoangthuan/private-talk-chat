# Tasks: Daily Chat Controls & Privacy Polish

**Input**: Design documents from `/specs/016-daily-chat-controls/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`, `.specify/memory/constitution.md`

**Tests**: Required per Bloop Constitution Principle V (Test-First Verification & Security Gates). Write failing unit and adversarial tests before implementation within each user story.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) in priority order (`P1` → `P2`) to enable independent implementation, verification, and incremental delivery.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US5]`; omitted for Setup, Foundational, and Polish phases)
- Every task includes exact project-relative file path(s) and verbatim constraints from `data-model.md`.

---

## Phase 1: Setup (Baseline & Test Harness)

**Purpose**: Verify a clean build/test baseline and scaffold the dedicated Constitution Principle V adversarial Rust test suite.

- [X] T001 Verify clean baseline before edits by running `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml` from repository root
- [X] T002 [P] Scaffold adversarial security test suite with shared loopback/DPAPI test helpers in `src-tauri/tests/daily_chat_controls_security.rs`

---

## Phase 2: Foundational (Blocking Cryptographic, Storage & DTO Prerequisites)

**Purpose**: Extend shared cryptographic envelope structs, DPAPI session/outbox/bookmark structs, and Rust/TS DTO contracts with backward-compatible defaults so all five user stories compile cleanly and can proceed independently.

**⚠️ CRITICAL**: Complete this phase before starting User Stories 1–5.

- [X] T003 Extend cryptographic structs and fail-closed validators in `src-tauri/src/crypto/aead.rs`: add `DecryptionStatus::Expired`; add `AttachmentMetadata.is_spoiler: bool` (`#[serde(default, skip_serializing_if = "is_false")]`, valid ONLY when `mime_type` is inline media `image/png|image/jpeg|image/webp|image/gif|video/mp4|video/webm`); add `SystemNoticeEnvelope::DisappearingTimerChanged { ttl_seconds: Option<u32> }` (`ttl_seconds` in `{None, Some(3600), Some(86400), Some(604800)}`, mutually exclusive with `text`, `attachment`, `poll`, `link_preview`, `reply_to_message_id`, `reply_quote_text`, `expires_at`, and `is_forwarded == true`); add `EncryptedMessageEnvelope.{reply_quote_text: Option<String>, reply_to_expires_at: Option<DateTime<Utc>>, expires_at: Option<DateTime<Utc>>, system_notice: Option<SystemNoticeEnvelope>}` enforcing `reply_quote_text` trimmed `1..=300` Unicode chars with no control chars except `\n` and requiring `reply_to_message_id.is_some()`, `reply_to_expires_at` requiring `reply_to_message_id.is_some()` and `subsec_nanos() == 0`, and `expires_at` having `subsec_nanos() == 0`
- [X] T004 [P] Add backward-compatible `#[serde(default)]` fields to `OutboxEntry.{reply_quote_text: Option<String>, attachment_is_spoiler: bool}` (zeroizing `reply_quote_text` in `Drop`), `SavedBookmarkEntry.{attachment_is_spoiler: bool, expires_at: Option<DateTime<Utc>>}`, and `DpapiProtectedSession.{quick_send_emojis: HashMap<Uuid, String>, quick_reaction_emojis: Vec<String>}` (zeroizing both in `Drop`) in `src-tauri/src/platform/dpapi.rs`
- [X] T005 [P] Add `SystemNoticeDto`, `EmojiPreferencesDto`, `ConversationDto.disappearing_ttl_seconds: Option<u32>`, `MediaAttachmentDto.is_spoiler: bool`, `SharedMediaItemDto.is_spoiler: bool`, `MessageReplyPreviewDto.{quoted_text: Option<String>, attachment_is_spoiler: bool}`, `MessageDto.{expires_at: Option<DateTime<Utc>>, system_notice: Option<SystemNoticeDto>}`, `OutboxItemDto.{reply_quote_text: Option<String>, attachment_is_spoiler: bool}`, `OutboxBatchItemInput.{reply_quote_text: Option<String>, attachment_is_spoiler: bool}`, `SearchResultsDto.invalid_filters: Vec<String>`, and `SessionRestoreDto.{quick_send_emojis: HashMap<String, String>, quick_reaction_emojis: Vec<String>}` (empty when locked/unauthenticated) in `src-tauri/src/commands/dto.rs` (initializing safe defaults across constructors) and mirror all DTO types plus `DecryptionStatus = "verified" | "verification_failed" | "removed" | "expired"` in `src/lib/types.ts`

**Checkpoint**: Shared Rust envelopes, DPAPI session fields, and Rust/TS DTO contracts compile cleanly and all baseline tests pass. User stories can now execute independently or in priority order.

---

## Phase 3: User Story 1 - Filtered Local Message Search (`from:`, `has:`, and Date) (Priority: P1) 🎯 MVP

**Goal**: Enable fast, strictly client-side filtering of both in-conversation (`Ctrl+F`) and global (`Ctrl+K`) message search by sender (`from:`), type (`has:file`, `has:media`, `has:link`), and local calendar date (`on:`, `after:`, `before:`), via typed syntax or clickable quick filter chips, with zero server leakage.

**Independent Test**: Populate two conversations with messages from two senders across multiple days containing a PDF, an image, a web URL, and a `||spoiler||` message; assign a local nickname to one sender; verify `from:"<nickname>" has:file` in `Ctrl+F` and `has:link after:YYYY-MM-DD` (no free text) in `Ctrl+K` return only verified matching messages, `<mark>` highlights only free-text keywords, invalid/inverted date filters fail gracefully with an inline hint, and removed/expired/unverified messages never appear.

### Tests for User Story 1

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T006 [P] [US1] Write Rust unit and adversarial tests covering `ParsedSearchQuery` (`from:<sender>` including quoted multi-word names, leading `@` stripping, `from:me`, local nickname matching, multiple `from:` OR semantics; `has:file`, `has:media`, `has:link` AND semantics; `on:`/`after:`/`before:` inclusive `YYYY-MM-DD` local calendar dates; filter-only queries with empty `free_text`; malformed tokens reported in `invalid_filters`; inverted `after > before` returning zero hits), fail-closed exclusion of removed/unverified/expired (`expires_at <= now`) messages, spoiler text/media masking in snippets, and zero network queries carrying filter criteria in `src-tauri/src/state/search_index.rs` and `src-tauri/tests/daily_chat_controls_security.rs`
- [X] T007 [P] [US1] Write Vitest unit and component tests covering `parseSearchFilters`, `toggleHasFilter`, `setFromFilter`, `setDateFilter`, `extractFreeTextForHighlight`, quick filter chip interactions, invalid filter hint display, and `<mark>` highlighting strictly on `freeText` (never raw `from:`/`has:`/`after:` tokens) in `src/lib/search-filters.test.ts` and `src/components/chat/MessageSearchBar.test.tsx`

### Implementation for User Story 1

- [X] T008 [US1] Extend `IndexedMessage` with `sender_username: String`, `sender_username_lower: String`, `sender_display_name_lower: String`, `attachment_is_spoiler: bool`, and `expires_at: Option<DateTime<Utc>>`, implement `ParsedSearchQuery` and filtered `SearchIndex::search` (taking `current_user_id`, `contact_nicknames`, `now`, and local timezone date evaluation, excluding `expires_at <= now`, masking spoiler media snippets as `[Spoiler photo]`/`[Spoiler video]` and omitting spoiler media filenames from `matched_file_name`), and pass session user/nicknames + hydrate new fields in `src-tauri/src/state/search_index.rs` and `src-tauri/src/commands/messages/search.rs`
- [X] T009 [P] [US1] Implement pure search filter parser, query builder, chip toggle helpers (`from:`, `has:file`, `has:media`, `has:link`, `on:`, `after:`, `before:`), and `extractFreeTextForHighlight` in `src/lib/search-filters.ts`
- [X] T010 [US1] Add compact quick filter chip bar (`From` member picker using local nicknames + `Me`, `File`, `Media`, `Link`, `Date` presets/picker), inline `invalid_filters` hint, and `freeText`-only `onQueryChange` forwarding in `src/components/chat/MessageSearchBar.tsx` and wire conversation members/nicknames in `src/App.tsx`
- [X] T011 [US1] Add the same quick filter chip bar (`From` contacts/members + `Me`, `File`, `Media`, `Link`, `Date`) and inline `invalid_filters` hint to the global `Messages` tab in `src/components/modals/QuickSwitcherModal.tsx`

**Checkpoint**: User Story 1 is independently functional and testable (MVP) with zero database migrations and zero new IPC commands.

---

## Phase 4: User Story 2 - Per-Chat Disappearing Messages (`1h`, `24h`, `7d`) (Priority: P1)

**Goal**: Provide per-conversation auto-delete timers (`Off`, `1 hour`, `24 hours`, `7 days`; host-only in groups, member-allowed in direct chats and `Note to Self`) with cryptographically bound `expires_at`, persistent signed timer-change notices, RLS read protection, hard-delete purge with storage and local cache cleanup, and `"Expired message"` reply degradation.

**Independent Test**: Enable `1 hour` disappearing messages in a DM; verify persistent header/sidebar timer badges and signed timeline notice appear for both peers while pre-existing messages stay permanent; verify new text/media/pinned/bookmarked messages carry authenticated `expires_at` (preserved across edits) and vanish completely across timelines, server storage, pins, bookmarks, search, Vault Inspector, and `privatetalk-media://` once expired (including after lock/reopen); verify child replies degrade to `"Expired message"` and non-host group timer changes fail closed (`FORBIDDEN`).

### Tests for User Story 2

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T012 [P] [US2] Write Rust integration and adversarial tests in `src-tauri/tests/daily_chat_controls_security.rs` verifying: `conversation_set_disappearing_timer` allows DM peers, `Note to Self` owner, and group host while rejecting non-host group members (`FORBIDDEN`), blocked DMs, and invalid TTLs (not in `{None, 3600, 86400, 604800}`); signed `DisappearingTimerChanged` notice persists with `expires_at = None`; tampering `row.expires_at != env.expires_at` (stripped or extended) fails closed (`VerificationFailed`); `message_edit` preserves original `expires_at` and direct row `expires_at` mutation fails closed; `purge_expired_messages` hard-deletes expired rows, cascades pins/reactions/polls/reads, deletes `chat-media` storage objects, evicts RAM `media_cache`/`media_descriptor_cache`/`search_index`/`saved_bookmarks`, makes `privatetalk-media://` return `404`, runs immediately on unlock/restore, and degrades child replies carrying past `reply_to_expires_at` to `DecryptionStatus::Expired`
- [X] T013 [P] [US2] Write Vitest unit and component tests covering `formatDisappearingTimerLabel`, `formatRemainingExpiryLabel`, host-only disappearing timer selector gating in `VaultInspector`, system notice pill + remaining expiry tooltip + `"Expired message"` reply preview in `MessageBubble`, and `realtime:messages_expired` timeline/pin/reply cleanup in `src/lib/formatting.test.ts`, `src/components/chat/VaultInspector.test.tsx`, and `src/components/chat/MessageTimeline.test.tsx`

### Implementation for User Story 2

- [X] T014 [US2] Create SQL migration `supabase/migrations/0013_disappearing_messages.sql`: add `conversations.{disappearing_ttl_seconds, disappearing_updated_by, disappearing_updated_at}` with `CHECK (disappearing_ttl_seconds IS NULL OR disappearing_ttl_seconds IN (3600, 86400, 604800))`; add `messages.expires_at timestamptz NULL`, partial index `idx_messages_expires_at`, and `ALTER TABLE public.messages REPLICA IDENTITY FULL`; add `BEFORE UPDATE` trigger `messages_prevent_expires_at_change` (`EXPIRES_AT_IMMUTABLE`); update `messages_select_member` (`AND (expires_at IS NULL OR expires_at > now())`) and `messages_insert_sender` (requiring `expires_at` within active timer window when `disappearing_ttl_seconds IS NOT NULL`); create `SECURITY DEFINER` RPCs `public.set_conversation_disappearing_timer` (host-only in groups, member/unblocked, rekey check, atomic update + persistent signed notice insert) and `public.purge_expired_messages(p_conv_id uuid DEFAULT NULL)` (hard delete + return `id, conversation_id, media_object_path`)
- [X] T015 [US2] Extend `ConversationRow` and `MessageRow` in `src-tauri/src/supabase/mod.rs` and `RemoteConversationDto`/`RemoteMessageDto` in `src-tauri/src/supabase/postgrest/mod.rs`, and implement `rpc_set_conversation_disappearing_timer`, `rpc_purge_expired_messages`, `expires_at` insert/read filtering, edit immutability check, and cascading hard-delete parity in `LocalLoopbackStore` in `src-tauri/src/supabase/postgrest/conversations.rs` and `src-tauri/src/supabase/postgrest/messages.rs`
- [X] T016 [US2] Implement `conversation_set_disappearing_timer` (validating `ttl_seconds ∈ {None, 3600, 86400, 604800}`, running `ensure_group_rekeyed_for_send` if needed, signing `SystemNoticeEnvelope::DisappearingTimerChanged`, emitting `realtime:conversation_updated` + `realtime:message_upsert`) and expose `disappearing_ttl_seconds` in `src-tauri/src/commands/conversations.rs`; wire authenticated whole-second `expires_at` creation, fail-closed `env.expires_at == row.expires_at` check, `message_edit` original-`expires_at` preservation, `system_notice` DTO mapping (blocking reply/pin/bookmark/forward on notices), and `DecryptionStatus::Expired` in `resolve_reply_preview` in `src-tauri/src/commands/messages/mod.rs`; register `conversation_set_disappearing_timer` in `src-tauri/src/lib.rs`
- [X] T017 [US2] Add `expires_at: Option<DateTime<Utc>>` and `evict_expired` to `MediaDescriptor` and `MediaCacheEntry` in `src-tauri/src/state/media_cache.rs`, enforce fail-closed `404` on expired media in `src-tauri/src/lib.rs` (`resolve_media_protocol_sync`) and `src-tauri/src/commands/messages/media.rs` (`load_verified_media_bytes`), prune expired bookmarks in `src-tauri/src/commands/messages/bookmarks.rs`, implement `reconcile_expired_messages` (local RAM/search/bookmark eviction + `rpc_purge_expired_messages` + `chat-media` storage object deletion + `realtime:messages_expired` emission) and handle Realtime `messages` `DELETE` in `src-tauri/src/commands/realtime.rs`, and hook expiry sweeps into `src-tauri/src/lib.rs` (2s unlocked loop: immediate local eviction + 30s/deadline remote purge) and `src-tauri/src/commands/auth.rs` (login/restore/unlock)
- [X] T018 [P] [US2] Add `conversationSetDisappearingTimer` and `onMessagesExpired` in `src/lib/tauri-client.ts`, add `formatDisappearingTimerLabel` and `formatRemainingExpiryLabel` in `src/lib/formatting.ts`, suppress unread/`@` badges on `system_notice` in `src/lib/conversations.ts`, and handle `realtime:messages_expired` eviction (timeline, pinned list, degraded child `reply_to.status = "expired"`, bookmarks, active lightbox) in `src/hooks/useConversationMessages.ts`, `src/hooks/useRealtimeEvents.ts`, and `src/App.tsx`
- [X] T019 [US2] Render persistent disappearing timer badge (`1h`/`24h`/`7d`) in `src/components/chat/ChatHeader.tsx` and `src/components/layout/Sidebar.tsx`, add disappearing timer selector (`Off`, `1 hour`, `24 hours`, `7 days`, read-only for non-host group members) in `src/components/chat/VaultInspector.tsx`, and render centered `DisappearingTimerChanged` notice pills (using local nicknames), subtle expiry countdown tooltips on expiring bubbles, and `"Expired message"` reply previews in `src/components/chat/MessageBubble.tsx`

**Checkpoint**: User Story 2 is independently functional and passes all disappearing-message lifecycle and fail-closed security tests.

---

## Phase 5: User Story 3 - Quote-Selected-Text Reply (Priority: P1)

**Goal**: Let users highlight a single sentence or phrase inside one verified message bubble and click `"Quote & Reply"` to attach an authenticated, spoiler-safe excerpt (up to 300 chars) to their reply, automatically degrading to `"Message removed"` / `"Expired message"` if the parent disappears.

**Independent Test**: Highlight one sentence inside a verified multi-sentence message, click `"Quote & Reply"`, verify composer focuses with only that excerpt, send, verify both peers see the focused quoted excerpt with Jump-to-Message, verify multi-bubble selections and masked spoilers never show `"Quote & Reply"` (and revealed spoilers mask to `[Spoiler]`), and verify removing or expiring the parent clears `quoted_text`.

### Tests for User Story 3

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T020 [P] [US3] Write Rust unit and adversarial tests in `src-tauri/tests/daily_chat_controls_security.rs` verifying: `reply_quote_text` without `reply_to_message_id`, empty/whitespace-only, >300 Unicode chars, or disallowed control chars fails closed (`VerificationFailed` / `VALIDATION_ERROR`); `reply_quote_text` masks `||spoiler||` spans defensively on send and decode; `resolve_reply_preview` returns `quoted_text: Some(...)` ONLY when parent is `Verified` and clears `quoted_text: None` when parent is `Removed`, `Expired`, or `VerificationFailed`; cross-conversation `reply_to_message_id` still fails closed; outbox preserves `reply_quote_text` across reconnect and zeroizes on `Drop`
- [X] T021 [P] [US3] Write Vitest unit and component tests covering `extractSelectedMessageQuote` (single-bubble selection, 300-char cap with clean truncation, rejecting cross-bubble/whitespace/removed/unverified/masked-spoiler selections, replacing revealed `SpoilerSpan` ranges with `[Spoiler]`), floating & context-menu `"Quote & Reply"` triggers, and quoted reply preview rendering in `src/lib/composer.test.ts` and `src/components/chat/MessageTimeline.test.tsx`

### Implementation for User Story 3

- [X] T022 [US3] Wire `reply_quote_text: Option<String>` (trimmed `1..=300` chars, `mask_spoilers` + parent-spoiler defensive masking) and `reply_to_expires_at: Option<DateTime<Utc>>` through `message_send` (`message_send_with_preview_core`), `resolve_reply_preview` (`quoted_text` populated only on `DecryptionStatus::Verified`), and `outbox_enqueue`/`outbox_enqueue_batch`/`outbox_flush` in `src-tauri/src/commands/messages/mod.rs` and `src-tauri/src/commands/outbox.rs`, and expose `replyQuoteText` in `src/lib/tauri-client.ts`
- [X] T023 [P] [US3] Implement `sanitizeReplyQuoteText` (`<= 300` chars) and DOM selection helper `extractSelectedMessageQuote` in `src/lib/composer.ts`, add `data-spoiler-masked` / `data-spoiler-revealed` attributes (and `select-none` when masked) in `src/components/chat/FormattedMessageText.tsx`, and add floating + context-menu `"Quote & Reply"` actions plus focused `reply_to.quoted_text` rendering in `src/components/chat/MessageBubble.tsx`
- [X] T024 [US3] Thread `replyQuoteText` state from `MessageBubble`/`MessageTimeline` through `src/App.tsx` and `src/hooks/useConversationMessages.ts` into `src/components/chat/MessageComposer.tsx` (rendering the quoted excerpt in the composer reply banner and clearing it on send/cancel/Escape)

**Checkpoint**: User Story 3 is independently functional with end-to-end encrypted quoted excerpts and fail-closed parent deletion/expiration cleanup.

---

## Phase 6: User Story 4 - Spoiler Media Attachments (Blur Until Clicked) (Priority: P2)

**Goal**: Let users mark staged photos and videos as spoilers before sending so they arrive heavily blurred across timeline, Vault Inspector, and lightbox until clicked, auto-reblur on focus loss/lock/conversation switch/lightbox step, preserve spoiler state on forward, and mask all 6 secondary surfaces as `[Spoiler photo]` / `[Spoiler video]`.

**Independent Test**: Stage two images and one PDF; verify `"Spoiler"` toggle appears only on images (not PDF); mark image #1 as spoiler and send; verify image #1 renders blurred (`"Spoiler · Click to view"`), secondary previews/notifications/search/bookmarks display `[Spoiler photo]`, clicking reveals it and focus loss/lock/chat switch/lightbox navigation immediately re-blurs it (`< 100 ms`), video pauses on re-blur, and forwarding preserves spoiler blur.

### Tests for User Story 4

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T025 [P] [US4] Write Rust unit and adversarial tests in `src-tauri/tests/daily_chat_controls_security.rs` verifying: `AttachmentMetadata.is_spoiler == true` on non-media (`application/pdf`) fails closed (`VerificationFailed` on decrypt, `VALIDATION_ERROR` on send); spoiler media masks as `[Spoiler photo]` / `[Spoiler video]` across `ConversationDto.latest_preview`, `MessageReplyPreviewDto`, `SearchIndex` snippets (never exposing raw `file_name`), `SavedBookmarkDto`, and OS notifications; `message_forward_core` preserves `is_spoiler: true`; `outbox_enqueue_batch` preserves per-item `attachment_is_spoiler` across flush; zero unencrypted temp files are written to disk
- [X] T026 [P] [US4] Write Vitest component tests in `src/components/chat/MessageComposer.test.tsx` and `src/components/chat/MediaViewer.test.tsx` verifying: per-item `"Spoiler"` toggle renders only on staged `image`/`video` items (not `file`); `MediaViewer` defaults blurred (`"Spoiler · Click to view"`), reveals on click/keyboard activation, shows `"Hide"` button, pauses `<video>` and re-blurs synchronously on `spoilerResetVersion` increment and lightbox item change

### Implementation for User Story 4

- [X] T027 [US4] Wire `attachment_is_spoiler: bool` through `message_send`, `message_edit` (preserving existing attachment spoiler flag), `message_forward_core` (preserving verified `att.is_spoiler`), `build_attachment_dto` (`src-tauri/src/commands/messages/media.rs`), `resolve_reply_preview` (`attachment_is_spoiler`), `outbox_enqueue`/`outbox_enqueue_batch`/`outbox_flush` (`src-tauri/src/commands/outbox.rs`), `bookmark_toggle_core`/`snapshot_to_dto` (`src-tauri/src/commands/messages/bookmarks.rs`, storing `"[Spoiler photo]"`/`"[Spoiler video]"` as masked name), `ConversationDto.latest_preview` (`src-tauri/src/commands/conversations.rs`), and OS notification previews (`src-tauri/src/commands/realtime.rs`), plus `src-tauri/src/commands/messages/mod.rs`
- [X] T028 [P] [US4] Add `isSpoiler?: boolean` on `StagedAttachmentItem` in `src/lib/composer.ts`, add per-item `"Spoiler"` (`EyeOff`) toggle button strictly for `kind === "image" || kind === "video"` in `src/components/chat/MessageComposer.tsx`, and pass `attachmentIsSpoiler` through `src/lib/tauri-client.ts`, `src/hooks/useConversationMessages.ts`, and `src/App.tsx`
- [X] T029 [US4] Implement heavy blur overlay (`blur-2xl scale-110 brightness-50 pointer-events-none select-none`), accessible `"Spoiler · Click to view"` reveal button (`data-no-dblclick-reply="true"`), `"Hide"` control, `<video>` pause-on-reblur, and synchronous reset on `spoilerResetVersion` and lightbox item change in `src/components/chat/MediaViewer.tsx`, and render blurred spoiler thumbnails in `src/components/chat/VaultInspector.tsx`
- [X] T030 [US4] Add `formatSpoilerMediaLabel(kind | mime)` (`[Spoiler photo]` / `[Spoiler video]`) in `src/lib/formatting.ts` and apply spoiler media masking across all frontend secondary surfaces: `src/lib/conversations.ts`, `src/components/chat/PinnedMessageBanner.tsx`, `src/components/chat/PinnedMessagesView.tsx` (pass `isSpoiler` + `spoilerResetVersion`), `src/components/chat/MessageBubble.tsx` (reply preview + pass `isSpoiler`/`spoilerResetVersion` to `MediaViewer`), `src/components/chat/MessageComposer.tsx` (reply banner), `src/components/layout/Sidebar.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, and `src/hooks/useRealtimeEvents.ts`

**Checkpoint**: User Story 4 is independently functional with end-to-end encrypted spoiler media, instant focus-loss re-blur, and 100% secondary-surface masking.

---

## Phase 7: User Story 5 - Custom Quick-Send Emoji & Custom Hover Reaction Bar (Priority: P2)

**Goal**: Allow customizing the empty-composer quick-send button per conversation (default `👍`) and the 6 global hover quick-reaction slots from the bundled offline emoji catalog, persisted strictly locally in Windows DPAPI per-user/per-profile storage with zero network transmission.

**Independent Test**: Right-click empty-composer `👍` in Chat A and pick `❤️`; verify Chat A shows/sends encrypted `❤️` while Chat B keeps `👍`; customize slot 1 of the 6 hover reactions in Settings to `🚀` and test duplicate-emoji slot swapping; verify lock/unlock preserves prefs for User A, hides prefs while locked, isolates completely from User B / alternate `PRIVATE_TALK_PROFILE`, makes zero network requests, and resets cleanly to defaults.

### Tests for User Story 5

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T031 [P] [US5] Write Rust DPAPI and adversarial security tests in `src-tauri/tests/daily_chat_controls_security.rs` verifying: `DpapiProtectedEmojiPreferences` round-trips in `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi`; tampered ciphertext bytes and mismatched `user_id` fail closed; `PRIVATE_TALK_PROFILE` and cross-user isolation hold; locked/unauthenticated `SessionRestoreDto` returns empty `quick_send_emojis` and `quick_reaction_emojis`; `conversation_quick_emoji_set` rejects non-catalog/multi-char strings and >500 entries (`VALIDATION_ERROR`); `quick_reactions_set` rejects `len != 6`, duplicates, and invalid emojis; zero Supabase network requests occur
- [X] T032 [P] [US5] Write Vitest unit and component tests covering `DEFAULT_QUICK_REACTION_EMOJIS` (6 slots), `updateQuickReactionSlot` (swap-on-duplicate without duplicates), `resolveQuickSendEmoji`, composer quick-send custom emoji + right-click picker/reset, and ProfileModal 6-slot customizer in `src/lib/reactions.test.ts` and `src/components/chat/MessageComposer.test.tsx`

### Implementation for User Story 5

- [X] T033 [US5] Implement `DpapiProtectedEmojiPreferences` (`version: 1`, `user_id`, `quick_send_emojis`, `quick_reaction_emojis`, `Drop` zeroization), `default_emoji_prefs_path(profile_override, user_id)`, and atomic Windows DPAPI `save_emoji_prefs` / `load_emoji_prefs` (`CRYPTPROTECT_UI_FORBIDDEN`, fail-closed on tamper or `user_id` mismatch) in `src-tauri/src/platform/dpapi.rs`, and hydrate/clear on login, register, restore, unlock, lock, and logout in `src-tauri/src/commands/auth.rs`
- [X] T034 [US5] Implement `conversation_quick_emoji_set` (validating UUID, `is_valid_reaction_emoji`, max `500` entries; `None`/empty resets to default) and `quick_reactions_set` (validating exact length `6`, zero duplicates, every entry `is_valid_reaction_emoji`; `None` resets to defaults) emitting `preferences:emoji_preferences_updated` in `src-tauri/src/commands/preferences.rs`, register both in `src-tauri/src/lib.rs`, and add `conversationQuickEmojiSet`, `quickReactionsSet`, and `onEmojiPreferencesUpdated` in `src/lib/tauri-client.ts`
- [X] T035 [P] [US5] Define 6-slot `DEFAULT_QUICK_REACTION_EMOJIS` (`["👍", "❤️", "😂", "😮", "😢", "🔥"]`), `resolveQuickReactionEmojis`, `updateQuickReactionSlot` (swap-on-duplicate), and `resolveQuickSendEmoji` in `src/lib/reactions.ts`; add 6-slot `"Quick Reactions"` customizer (using offline `EmojiPickerPopover` + `"Reset to defaults"`) in `src/components/modals/ProfileModal.tsx`, and wire `quickReactionEmojis` + compact customize button in `src/components/chat/MessageBubble.tsx`
- [X] T036 [US5] Wire per-chat `quickSendEmoji` (default `👍`) + right-click offline `EmojiPickerPopover` + `"Reset to 👍"` in `src/components/chat/MessageComposer.tsx`, add discoverable `"Quick-send emoji"` row in `src/components/chat/VaultInspector.tsx`, and wire `quickSendEmojis` / `quickReactionEmojis` state and `onEmojiPreferencesUpdated` sync in `src/hooks/useRealtimeEvents.ts` and `src/App.tsx`

**Checkpoint**: User Story 5 is independently functional with local DPAPI isolation and zero external requests.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Sync canonical project contracts, audit cross-cutting security/privacy invariants, and run the complete verification suite.

- [X] T037 [P] Update canonical project contracts in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` to document all new/modified IPC commands, DTOs, events, and migration `0013_disappearing_messages.sql` per `AGENTS.md`
- [X] T038 Audit all modified Rust and frontend modules for zero-leakage `tracing`/error messages (never logging search queries, filter tokens, quoted excerpts, spoiler filenames, or expiring contents), verify full focus-loss privacy blur coverage over all new popovers/overlays, and verify `src-tauri/capabilities/default.json` and `src-tauri/tauri.conf.json` remain unchanged
- [X] T039 Run full verification gates (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and validate end-to-end scenarios in `specs/016-daily-chat-controls/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001`–`T002`).
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T003`–`T005`) — **BLOCKS** all user story phases so shared envelopes, DPAPI fields, and Rust/TS DTOs compile cleanly.
- **Phases 3–7 (User Stories 1–5)**: All depend on Phase 2 completion.
  - **US1 (Filtered Search, P1)**, **US2 (Disappearing Messages, P1)**, **US3 (Quote-Selected Reply, P1)**, **US4 (Spoiler Media, P2)**, and **US5 (Custom Quick Emoji, P2)** are independently testable slices.
  - Recommended single-developer order: `US1 → US2 → US3 → US4 → US5` (completing `US2` before `US3` naturally gives `US3` live `reply_to_expires_at` parent expiration testing, and completing `US4` after `US1` lets `T027` plug spoiler media directly into `IndexedMessage.attachment_is_spoiler`).
- **Phase 8 (Polish)**: Depends on all desired user stories being complete.

### Within Each User Story

1. Write failing unit and adversarial security tests first (`Constitution Principle V`).
2. Implement backend/SQL/crypto/storage changes before wiring IPC and UI surfaces.
3. Verify the story's independent test criteria and `cargo test` + `npm test` + `npm run build` at each checkpoint.

### Parallel Opportunities

- **Setup & Foundational**: `T002` parallel with `T001`; `T004` and `T005` parallel once `T003` envelope types are settled.
- **US1**: `T006` + `T007` (tests) in parallel; `T009` (`src/lib/search-filters.ts`) in parallel with `T008` (Rust `SearchIndex`).
- **US2**: `T012` + `T013` (tests) in parallel; `T018` (TS helpers/hooks) in parallel with `T016`/`T017` (Rust commands/sweep) once DTOs exist.
- **US3**: `T020` + `T021` (tests) in parallel; `T023` (frontend quote sanitizer & bubble) in parallel with `T022` (Rust send/outbox).
- **US4**: `T025` + `T026` (tests) in parallel; `T028` (composer toggle) in parallel with `T027` (Rust spoiler propagation).
- **US5**: `T031` + `T032` (tests) in parallel; `T035` (`reactions.ts` + `ProfileModal` + `MessageBubble`) in parallel with `T033`/`T034` (Rust DPAPI + commands).
- **Polish**: `T037` (contract sync) in parallel with `T038` (security/privacy audit).

---

## Parallel Example: User Story 1 (MVP)

```text
# Step 1 — Launch US1 tests in parallel:
T006 [P] [US1] Rust SearchIndex & adversarial filter tests (src-tauri/src/state/search_index.rs, src-tauri/tests/daily_chat_controls_security.rs)
T007 [P] [US1] Vitest search filter & MessageSearchBar tests (src/lib/search-filters.test.ts, src/components/chat/MessageSearchBar.test.tsx)

# Step 2 — Launch Rust & TS filter engines in parallel:
T008 [US1] Rust ParsedSearchQuery & SearchIndex extensions (src-tauri/src/state/search_index.rs, src-tauri/src/commands/messages/search.rs)
T009 [P] [US1] TS pure filter parser & chip helpers (src/lib/search-filters.ts)

# Step 3 — Wire UI surfaces:
T010 [US1] MessageSearchBar filter chips & freeText highlight (src/components/chat/MessageSearchBar.tsx, src/App.tsx)
T011 [US1] QuickSwitcherModal global Messages filter chips (src/components/modals/QuickSwitcherModal.tsx)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (`T001`–`T002`) and Phase 2 (`T003`–`T005`).
2. Complete Phase 3 (`US1`: `T006`–`T011`).
3. **STOP and VALIDATE**: Run `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml` and verify filtered local search end-to-end.

### Incremental Delivery

1. Setup + Foundational (`T001`–`T005`) → shared compile-safe foundation.
2. Add `US1` (Filtered Search, `T006`–`T011`) → validate independently (MVP).
3. Add `US2` (Disappearing Messages, `T012`–`T019`) → validate independently.
4. Add `US3` (Quote-Selected Reply, `T020`–`T024`) → validate independently.
5. Add `US4` (Spoiler Media, `T025`–`T030`) → validate independently.
6. Add `US5` (Custom Quick Emoji, `T031`–`T036`) → validate independently.
7. Polish & Verification (`T037`–`T039`) → sync `001` contracts, audit zero-leakage/blur, pass all gates.

---

## Phase 9: Convergence

- [X] T040 Increase Windows `MoveFileExW` retry budget in `src-tauri/src/platform/mod.rs` (`atomic_replace_file`) so rapid consecutive DPAPI saves in `us5_custom_quick_emojis_dpapi_isolation_validation_and_lock_clearing` (`src-tauri/tests/daily_chat_controls_security.rs`) pass reliably per SC-006 / Constitution V (partial)
- [X] T041 Give `short_exp` at least 2 seconds of future margin in `src-tauri/tests/daily_chat_controls_security.rs` (`us2_disappearing_messages_permissions_tamper_edit_immutability_purge_and_reply_expiry`) to eliminate sub-second expiry race before `message_send_core` per SC-002 / Constitution V (partial)
- [X] T042 Set `is_spoiler: att.is_spoiler` when mapping live timeline `messages` into `SharedMediaItemDto` inside `src/components/chat/VaultInspector.tsx` (`mergedMediaItems`) so live spoiler media stays blurred in the Vault Inspector grid per FR-011 / US4/AC2 (partial)
- [X] T043 Preserve spoiler media masking (`[Spoiler photo]`/`[Spoiler video]`), sync `attachment_is_spoiler`, and skip `expires_at <= now` rows when refreshing bookmarks in `src-tauri/src/commands/messages/bookmarks.rs` (`bookmark_list_core`) per FR-012 (contradicts)
- [X] T044 Clear `quoted_text: null` and `attachment_is_spoiler: false` when a parent message becomes non-verified/removed/expired and sync `attachment_is_spoiler` on verified updates in `src/lib/timeline.ts` (`upsertMessageWithReplySync`) per FR-009 / SC-004 (partial)
- [X] T045 Filter expired `message_ids` out of `hydratedSharedMedia` inside `onMessagesExpired` in `src/App.tsx` so off-page expired media vanishes from `MediaLightbox` immediately per FR-006 / SC-002 (partial)
- [X] T046 Mask `activeItem.fileName` with `formatSpoilerMediaLabel` while `isLightboxBlurred` is true in `MediaLightbox` and enforce spoiler blur/reset in the standalone `MediaViewer` fallback lightbox (`PinnedMessagesView`) in `src/components/chat/MediaViewer.tsx` per FR-011 / FR-012 (partial)
- [X] T047 Fix `set_conversation_disappearing_timer` parameter list in `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` to match the 7-parameter signature in `supabase/migrations/0013_disappearing_messages.sql` per T037 (partial)
