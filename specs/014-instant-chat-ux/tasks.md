---
description: "Dependency-ordered implementation tasks for 014-instant-chat-ux"
---

# Tasks: Instant Chat UX & Rich Conversation Context

**Input**: Design documents from `/specs/014-instant-chat-ux/`  
**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/tauri-ipc.md](contracts/tauri-ipc.md), [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md), [quickstart.md](quickstart.md)

**Tests**: Required by Bloop Constitution Principle V for cryptographic, SSRF, DPAPI, Storage RLS, IPC, and fail-closed UI boundaries. Zero new Rust crates and zero new npm packages.

**Organization**: Grouped by user story (`US1`–`US6`) so each story is independently implementable and testable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Maps task to user story (`US1`–`US6`); omitted for Setup, Foundational, and Polish phases
- Exact repository-relative file paths included in every task

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Confirm green baseline and prepare the dedicated security integration test file without adding external dependencies.

- [X] T001 Verify baseline build/test health (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and create empty test harness `src-tauri/tests/instant_chat_ux_security.rs`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared SQL migration, crypto link-preview envelope, DPAPI/preferences schemas, PostgREST bytea deserialization, and Rust/TS DTO contracts that block US4–US6 (and keep all IPC signatures stable before story work begins).

**⚠️ CRITICAL**: Complete this phase before starting User Stories 4, 5, or 6 (User Stories 1–3 are frontend-only and may proceed in parallel once T001 passes).

- [X] T002 Create `supabase/migrations/0011_group_identity_and_last_active.sql` adding `public.conversations` columns (`avatar_path text NULL`, `topic_epoch integer NULL CHECK (topic_epoch IS NULL OR topic_epoch >= 1)`, `topic_updated_by uuid NULL REFERENCES public.profiles(id)`, `topic_nonce bytea NULL CHECK (topic_nonce IS NULL OR octet_length(topic_nonce) = 12)`, `topic_ciphertext bytea NULL CHECK (topic_ciphertext IS NULL OR octet_length(topic_ciphertext) BETWEEN 1 AND 2048)`, `topic_signature bytea NULL CHECK (topic_signature IS NULL OR octet_length(topic_signature) = 64)`, `topic_updated_at timestamptz NULL`, plus `conversations_group_avatar_only` and all-null-or-all-non-null `conversations_group_topic_tuple` constraints), `public.profiles` columns (`share_last_active boolean NOT NULL DEFAULT true`, `last_active_at timestamptz NULL`), narrowed `avatars_select_authenticated` (`(storage.foldername(name))[1] <> 'groups'`) + member-only `group_avatars_{select,insert,update,delete}_member` storage RLS policies, and narrow `SECURITY DEFINER` RPCs `update_group_avatar`, `update_group_topic`, `set_last_active_sharing`, and `touch_last_active`
- [X] T003 [P] Add `LinkPreviewMetadata` (`url` `http://`/`https://` `<= 2048` chars no whitespace/control chars; `title` trimmed `1..=200` chars no control chars; optional `description` trimmed `1..=300` chars; optional `site_name` trimmed `1..=100` chars; zero image/favicon fields), `validate_link_preview`, and `#[serde(default, skip_serializing_if = "Option::is_none")] pub link_preview: Option<LinkPreviewMetadata>` on `EncryptedMessageEnvelope` (enforced fail-closed in `verify_and_decrypt_message`) in `src-tauri/src/crypto/aead.rs`
- [X] T004 [P] Add `generate_link_previews: bool` (`#[serde(default = "default_true")]`) and `share_last_active: bool` (`#[serde(default = "default_true")]`) to `DesktopPreferences` in `src-tauri/src/platform/preferences.rs` and wire them into `PreferencesUpdatePatch`, `preferences_get_core`, `preferences_update_extended_core`, and `preferences_update` in `src-tauri/src/commands/preferences.rs`
- [X] T005 Add `#[serde(default)] pub my_status_expires_at: Option<DateTime<Utc>>` on `DpapiProtectedSession` and `#[serde(default)] pub link_preview: Option<LinkPreviewMetadata>` on `OutboxEntry` (zeroizing all `link_preview` strings and clearing `my_status_expires_at` in `Drop`) in `src-tauri/src/platform/dpapi.rs`
- [X] T006 [P] Extend `ConversationRow` (with `avatar_path`, `topic_epoch`, `topic_updated_by`, `topic_nonce`, `topic_ciphertext`, `topic_signature`, `topic_updated_at`) and `ProfileRow` (with `share_last_active: bool`, `last_active_at: Option<DateTime<Utc>>`) in `src-tauri/src/supabase/mod.rs`, add `RemoteConversationDto` (`TryFrom` decoding `bytea` via `pg_bytea_to_vec`) and updated `RemoteProfileDto` in `src-tauri/src/supabase/postgrest/mod.rs`, and switch remote conversation endpoints in `src-tauri/src/supabase/postgrest/conversations.rs` to decode via `RemoteConversationDto`
- [X] T007 Add `LinkPreviewDto` and extend `MessageDto` (`link_preview`), `OutboxBatchItemInput` (`link_preview`), `ConversationDto` (`avatar_url`, `topic`), `ContactDto` (`last_active_at`), `ConversationMemberDto` (`last_active_at`), `PresenceInfoDto` (`status_expires_at`, `last_active_at`), `SessionRestoreDto` (`my_status_expires_at`), and `DesktopPreferencesDto` (`generate_link_previews`, `share_last_active`) in `src-tauri/src/commands/dto.rs`
- [X] T008 [P] Mirror all updated DTO interfaces in `src/lib/types.ts` and add/update IPC wrappers (`linkPreviewFetch`, `conversationUpdateGroupAvatar`, `conversationUpdateGroupTopic`, updated `conversationCreateGroup`, `messageSend`, `outboxEnqueue`, `presenceSetStatus`, `preferencesUpdate`, `onPresenceChanged` with `last_active_by_user`) in `src/lib/tauri-client.ts`

**Checkpoint**: Foundation compiles cleanly (`cargo check` & `tsc`); all 6 user stories can now proceed independently.

---

## Phase 3: User Story 1 - Delivery Confirmation, Double-Click Reply & Quick Reaction Send (Priority: P1) 🎯 MVP

**Goal**: Show explicit `Sent` delivery confirmation on persisted own messages until `Seen` (even when recipients disable read receipts), enable safe double-click-to-reply on message bubbles with composer focus, and show a one-click `👍` quick-send button in an empty composer.

**Independent Test**: Send a message with recipient read receipts off and confirm `Sending...` -> `Sent` (then `Seen` when read receipts are on); double-click an incoming verified bubble body to open reply + focus composer while confirming links/buttons/code/media/reactions/polls/selections do not trigger reply; click `👍` in an empty composer to send an encrypted `👍` preserving reply context and offline queuing.

### Tests for User Story 1

- [X] T009 [P] [US1] Add Vitest unit tests for `resolveMessageDeliveryState` (`queued | sending | failed | sent | seen | null`) and `shouldTriggerDoubleClickReply` (interactive tags, code blocks, active selection, removed/unverified/pending exclusions) in `src/lib/ui-polish.test.ts`
- [X] T010 [P] [US1] Add Vitest component tests for `Sent` -> `Seen` rendering and double-click reply behavior in `src/components/chat/MessageTimeline.test.tsx`, plus empty-composer `👍` quick-reaction send and reply auto-focus in `src/components/chat/MessageComposer.test.tsx`

### Implementation for User Story 1

- [X] T011 [P] [US1] Implement `resolveMessageDeliveryState` and `shouldTriggerDoubleClickReply` in `src/lib/timeline.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T012 [US1] Render explicit `Sent` check indicator on own verified non-removed persisted messages (`seen_by.length === 0`, visible even when `isGroupedWithNext`) and wire `onMouseDown`/`onDoubleClick` bubble reply handler (with `data-no-dblclick-reply` on code blocks, links, media, polls, reactions, and interactive controls) in `src/components/chat/MessageBubble.tsx` and `src/components/chat/FormattedMessageText.tsx`
- [X] T013 [US1] Replace disabled Send button with enabled quick-reaction `👍` button (`type="button"`, calling `onSend("👍", undefined)`) when `!text.trim() && !hasAttachment` and add `useEffect` focusing `textareaRef` when `replyingTo?.id` changes in `src/components/chat/MessageComposer.tsx`

**Checkpoint**: User Story 1 is complete and independently testable via `npm test`.

---

## Phase 4: User Story 2 - Top Pinned-Message Bar in Conversations (Priority: P1)

**Goal**: Display a single-line pinned-message banner directly beneath the conversation header so users see the newest pin immediately, click to jump (loading off-page history if needed) and cycle across multiple pins (`N of M`), open the full Pinned Messages list, and automatically hide removed/unpinned/unverified pins.

**Independent Test**: Pin 3 verified messages (including one off-page) with Vault Inspector closed; confirm banner shows newest pin sender, preview, `1 of 3`, and view-all button; click repeatedly to jump/cycle `1 -> 2 -> 3 -> 1`; unpin/remove all and confirm banner hides automatically.

### Tests for User Story 2

- [X] T014 [P] [US2] Add Vitest component tests for `PinnedMessageBanner` (newest-first display, `N of M` counter, sequential click cycling + jump callback, immediate exclusion of removed/unverified pins, auto-hide when zero valid pins remain, open-all-pins button) in `src/components/chat/PinnedMessagesView.test.tsx`

### Implementation for User Story 2

- [X] T015 [US2] Create `src/components/chat/PinnedMessageBanner.tsx` filtering `pinnedMessages` defensively to `status === "verified" && !is_removed`, tracking per-conversation `activeIndex`, displaying sender name, concise text/poll/attachment preview, `N of M` badge when `> 1`, click-to-jump + advance index, and a quick button to open Vault Inspector's Pinned Messages section
- [X] T016 [US2] Mount `PinnedMessageBanner` directly below `ChatHeader` in `src/App.tsx` wired to `pinnedMessages`, `scrollToMessage`, and `setInspectorOpen(true)` (persisting inspector preference)

**Checkpoint**: User Story 2 is complete and independently testable via `npm test`.

---

## Phase 5: User Story 3 - Visible Formatting Toolbar & Expressive Jumbo Emojis (Priority: P1)

**Goal**: Provide a discoverable composer formatting toolbar (`Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, `Quote`) that wraps selections or inserts at cursor without losing focus, and render standalone 1–3 grapheme emoji messages at jumbo size.

**Independent Test**: Apply all 6 toolbar actions on selected text and empty cursor while confirming composer focus remains intact; send 1 emoji, 3 emojis (with skin tone + ZWJ family sequence), 4 emojis, and emoji + text, confirming only 1–3 standalone emoji messages render at jumbo size.

### Tests for User Story 3

- [X] T017 [P] [US3] Add Vitest unit tests for `applyComposerFormatting` (all 6 styles on selection, empty cursor, and toggle-off) and `isJumboEmojiMessage` (1–3 emojis including skin tones, ZWJ family sequences, flag pairs, keycaps, whitespace vs 4+ emojis, digits, words, links, code blocks) in `src/lib/formatting.test.ts` and `src/components/chat/MessageComposer.test.tsx`

### Implementation for User Story 3

- [X] T018 [P] [US3] Implement `applyComposerFormatting` supporting `bold` (`**`), `italic` (`*`), `strikethrough` (`~~`), `inline_code` (`` ` ``), `code_block` (```` ```\n...\n``` ````), and `quote` (`> ` per selected line, toggling off if already quoted) in `src/lib/composer.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T019 [P] [US3] Implement `isJumboEmojiMessage` using native `Intl.Segmenter(undefined, { granularity: "grapheme" })` (ignoring whitespace, matching 1..=3 emoji graphemes only) in `src/lib/formatting.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T020 [US3] Add visible formatting toolbar (`Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, `Quote`, toggleable via `Aa` button defaulting visible) using `onMouseDown={(e) => e.preventDefault()}` and `requestAnimationFrame` caret/focus restoration in `src/components/chat/MessageComposer.tsx`
- [X] T021 [US3] Render verified, non-removed, text-only (no attachment/poll) 1–3 emoji messages at enlarged jumbo scale in `src/components/chat/FormattedMessageText.tsx` and `src/components/chat/MessageBubble.tsx`

**Checkpoint**: User Story 3 (and all P1 stories) are complete and independently testable via `npm test`.

---

## Phase 6: User Story 4 - Privacy-Safe End-to-End Encrypted Link Previews (Priority: P2)

**Goal**: Fetch text-only link previews locally on the sender's device with DNS-pinned SSRF protection, seal metadata inside `EncryptedMessageEnvelope`, re-evaluate/clear on message edits, gate behind a Settings toggle, and render strictly from verified decrypted payloads with zero recipient outbound requests.

**Independent Test**: Paste a public URL in composer -> verify dismissible preview card; dismiss on draft 1 and confirm no card sent; send draft 2 with preview attached and verify recipient renders card with zero outbound requests and zero server plaintext URLs; edit message to remove URL and verify preview clears; confirm loopback/private/non-web URLs and pref-off issue zero requests.

### Tests for User Story 4

- [X] T022 [P] [US4] Add adversarial Rust tests in `src-tauri/tests/instant_chat_ux_security.rs` covering SSRF blocking (`127.0.0.1`, `::1`, `localhost`, `10.0.0.1`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `100.64.0.1`, `::ffff:127.0.0.1`, `fe80::1`, `fc00::1`, `file://`, `javascript:`, embedded credentials), HTML `<head>` extraction (`og:title`/`twitter:title`/`<title>`, descriptions, entities, 256 KiB cap, non-HTML rejection), tampered/malformed `LinkPreviewMetadata` fail-closed rejection (`DecryptionStatus::VerificationFailed`, `link_preview: None`), `generate_link_previews = false` suppression, and `message_edit` stale preview removal
- [X] T023 [P] [US4] Add Vitest tests for debounced composer preview fetch/dismiss/pref-off and bubble verified vs verification-failed text-only link preview card rendering in `src/components/chat/MessageComposer.test.tsx` and `src/components/chat/MessageTimeline.test.tsx`

### Implementation for User Story 4

- [X] T024 [US4] Create `src-tauri/src/commands/messages/link_preview.rs` implementing `validate_preview_url`, `is_forbidden_ip`, `parse_html_link_preview`, `fetch_link_preview_safe`, `extract_first_http_url`, `link_preview_fetch_core`, and `link_preview_fetch` IPC command (unlocked session + `generate_link_previews == true` gate, `http`/`https` only, no credentials, DNS-pinned `resolve_to_addrs`, <=3 validated redirects, zero cookies, 3s total timeout, `text/html`/`application/xhtml+xml` check, 256 KiB read cap, silent `Ok(None)` on failure, zero URL/content logging); export in `src-tauri/src/commands/messages/mod.rs` and register `link_preview_fetch` in `src-tauri/src/lib.rs`
- [X] T025 [US4] Integrate `link_preview` into `message_send_core`/`message_send` (validate `validate_link_preview` and URL presence in `trimmed_text`), `message_edit_core` (clear if no URL remains, preserve if first URL unchanged, re-fetch via `fetch_link_preview_safe` if changed and preference enabled), `decrypt_message_row_with_context`, `hydrate_messages_batched`, and `failed_message_dto` (strictly `None`) in `src-tauri/src/commands/messages/mod.rs`
- [X] T026 [US4] Forward optional `LinkPreviewMetadata` through `prepare_outbox_item`, `outbox_enqueue_core`, `outbox_enqueue_batch_core`, and `outbox_flush_core` in `src-tauri/src/commands/outbox.rs`
- [X] T027 [P] [US4] Add `extractFirstHttpUrl` in `src/lib/composer.ts` and add `"Generate link previews when composing"` switch (default `true`) in `src/components/modals/ProfileModal.tsx`
- [X] T028 [US4] Wire debounced (350ms) `tauriClient.linkPreviewFetch`, per-draft dismiss (`×`), stale-request cancellation, and non-blocking send with `linkPreview` in `src/components/chat/MessageComposer.tsx`, `src/hooks/useConversationMessages.ts`, and `src/App.tsx`
- [X] T029 [US4] Render verified text-only link preview card (site name, title, optional 2-line description, zero `<img>`/favicons, `data-no-dblclick-reply`, strictly hidden on `verification_failed` or `removed`) in `src/components/chat/MessageBubble.tsx`

**Checkpoint**: User Story 4 is complete and verified against SSRF, crypto, edit, and zero-recipient-fetch tests.

---

## Phase 7: User Story 5 - Group Avatars & Encrypted Group Topics (Priority: P2)

**Goal**: Enable active group members to upload/replace/remove custom group avatars (`PNG/JPG/WEBP <= 5 MiB`, member-only Storage RLS) and set/edit/clear end-to-end encrypted, epoch-bound group topics (`0..=160` chars, fail-closed verification) synced in real time across all group UI surfaces.

**Independent Test**: Create a group with avatar and topic -> confirm all members see both in sidebar, Quick Switcher, header, Vault Inspector, and Group Settings while DB holds ciphertext only; remove a member to rotate epoch, update topic, and confirm remaining members decrypt it while removed member cannot access updated topic or group avatar; tamper with topic ciphertext/signature and verify fail-closed suppression (`topic: None`).

### Tests for User Story 5

- [X] T030 [P] [US5] Add adversarial Rust tests in `src-tauri/tests/instant_chat_ux_security.rs` covering group topic AEAD+Ed25519 roundtrip, tampered ciphertext/signature/wrong-epoch/>160-char fail-closed suppression (`topic: None`), post-removal epoch rotation confidentiality, post-leave `needs_rekey` auto-rotation on topic update, and non-member rejection for `update_group_avatar`, `update_group_topic`, and `avatars/groups/<cid>/*` storage access
- [X] T031 [P] [US5] Add Vitest tests for group avatar and topic rendering/editing in `src/components/chat/ChatHeader.test.tsx`, `src/components/chat/VaultInspector.test.tsx`, `src/components/layout/Sidebar.test.tsx`, `src/components/modals/QuickSwitcherModal.test.tsx`, and `src/components/modals/GroupManageDrawer.test.tsx`

### Implementation for User Story 5

- [X] T032 [P] [US5] Implement `EncryptedGroupTopicEnvelope` (`topic` trimmed `1..=160` Unicode scalar chars, no control chars), `EncryptedGroupTopicPayload`, `validate_group_topic`, `encrypt_and_sign_group_topic`, and `verify_and_decrypt_group_topic` (`GROUP_TOPIC_AEAD_INFO = b"privatetalk-group-topic-aead-v1"`, `GROUP_TOPIC_SIG_PREFIX = b"privatetalk-group-topic-sig-v1"`, HKDF salt `conv_id || updated_by`, 36B AAD, Ed25519 verify before ChaCha20-Poly1305 decrypt) in `src-tauri/src/crypto/aead.rs`
- [X] T033 [P] [US5] Add `validate_group_avatar_object_path` (`groups/<conv_id>/<safe_filename>.(png|jpg|jpeg|webp)`), `resolve_group_avatar_url`, and update `load_verified_avatar_bytes` in `src-tauri/src/commands/mod.rs`; extend `parse_avatar_uri_path` to route `/avatar/groups/<conversation_id>/<filename>` in `src-tauri/src/lib.rs`; mirror group-member RLS enforcement for `groups/<conv_id>/*` in `LocalLoopbackStore` inside `src-tauri/src/supabase/storage.rs`
- [X] T034 [US5] Add `rpc_update_group_avatar` and `rpc_update_group_topic` (remote PostgREST + exact `LocalLoopbackStore` parity enforcing membership, `is_group`, `needs_rekey`, `current_epoch`, avatar regex, and `bytea` lengths) in `src-tauri/src/supabase/postgrest/conversations.rs`
- [X] T035 [US5] Implement `conversation_update_group_avatar_core`/`conversation_update_group_avatar` (PNG/JPG/WEBP `<= 5 MiB`, magic-byte check, old object cleanup, `AvatarCache` update), `conversation_update_group_topic_core`/`conversation_update_group_topic` (auto-running `ensure_group_rekeyed_for_send` when `needs_rekey`), extend `conversation_create_group_core`/`conversation_create_group` with optional `avatar_file_path` and `topic`, and populate `ConversationDto.avatar_url` + fail-closed decrypted `ConversationDto.topic` in `build_conversation_dto_with_unread` and `conversation_list_core` in `src-tauri/src/commands/conversations.rs`; register new commands in `src-tauri/src/lib.rs`
- [X] T036 [P] [US5] Add group avatar picker/preview/remove (`pickAvatarFile` + `avatarPreviewFile`) and group topic input (`0..=160` chars, Save/Clear) in both `create` and `manage` modes of `src/components/modals/GroupManageDrawer.tsx`
- [X] T037 [P] [US5] Render group `avatar_url` (with `<Users />` fallback) across `src/components/layout/Sidebar.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/chat/ChatHeader.tsx`, and `src/components/chat/VaultInspector.tsx`, and render decrypted `conversation.topic` in `ChatHeader` subtitle and `VaultInspector`
- [X] T038 [US5] Wire group creation avatar/topic and Group Settings `onUpdateGroupAvatar` / `onUpdateGroupTopic` handlers in `src/App.tsx`

**Checkpoint**: User Story 5 is complete and verified against crypto, key-rotation, storage RLS, and UI tests.

---

## Phase 8: User Story 6 - "Last Active" Relative Timestamp & Auto-Expiring Status Notes (Priority: P2)

**Goal**: Record and display privacy-gated relative `"Last active"` timestamps for offline mutual contacts and shared-group peers (`Active just now`, `Active Xm ago`, `Active Xh ago`, `Active Mon D`), immediately suppress them when `"Share last active time"` is disabled, and auto-clear status notes/non-default availability when configured expiration presets elapse.

**Independent Test**: Disconnect Contact A with sharing enabled -> Contact B sees `Active just now` progressing over time in header, Contacts tab, and group member list; disable sharing for Contact A -> Contact B sees plain `Offline`; set status `Busy` + `"Client call"` with expiry -> confirm popover shows remaining time and note/availability auto-reset to `Available` past expiry (both live and after lock/relaunch).

### Tests for User Story 6

- [X] T039 [P] [US6] Add Rust tests in `src-tauri/tests/instant_chat_ux_security.rs` verifying `share_last_active = false` immediately nulls `profiles.last_active_at` and blocks `touch_last_active`, Realtime opt-out suppresses peer disconnect timestamps, `presence_set_status` rejects past `expires_at` (`INVALID_STATUS_EXPIRY`), and `reconcile_expired_status` clears expired note + resets availability to `Available` on timer tick, session restore, and unlock (with DPAPI roundtrip/zeroize of `my_status_expires_at`)
- [X] T040 [P] [US6] Add Vitest tests for `formatLastActiveLabel`, `computeStatusExpiryTimestamp` (`30m | 1h | 4h | today @ local 23:59:59 | never`), offline last-active vs opt-out `Offline` rendering, and status expiry preset UI in `src/lib/formatting.test.ts`, `src/lib/ui-polish.test.ts`, `src/components/chat/ChatHeader.test.tsx`, and `src/components/layout/Sidebar.test.tsx`

### Implementation for User Story 6

- [X] T041 [P] [US6] Add `rpc_set_last_active_sharing` and `rpc_touch_last_active` (remote PostgREST + `LocalLoopbackStore` parity) in `src-tauri/src/supabase/postgrest/profiles.rs`
- [X] T042 [P] [US6] Extend `RealtimeManager` in `src-tauri/src/supabase/realtime.rs` with `share_last_active: bool` in `presence:global` track frames, per-peer `share_last_active` + `peer_last_active` tracking on `presence_diff` leaves (recording `Utc::now()` only when peer shared, explicitly storing `None` when opted out), and `last_active_map()` accessor
- [X] T043 [US6] Extend `presence_set_status_core`/`presence_set_status` with optional `expires_at` validation (reject `<= Utc::now()` with `INVALID_STATUS_EXPIRY`, normalize `None` when `Available` + empty note), implement `reconcile_expired_status`, and emit `last_active_by_user` in `emit_presence_changed` in `src-tauri/src/commands/realtime.rs`
- [X] T044 [US6] Wire `reconcile_expired_status` and throttled `rpc_touch_last_active` (~90s) into the existing 2-second background timer in `src-tauri/src/lib.rs`, sync/touch `last_active_at` and run `reconcile_expired_status` in `src-tauri/src/commands/auth.rs` (`auth_login_core`, `auth_restore_session_state_core`, `auth_unlock_session_core`, `auth_logout_core`), sync `share_last_active` in `src-tauri/src/commands/preferences.rs`, and populate `last_active_at` in `src-tauri/src/commands/contacts.rs` and `src-tauri/src/commands/conversations.rs`
- [X] T045 [P] [US6] Implement `formatLastActiveLabel` (`Active just now`, `Active Xm ago`, `Active Xh ago`, `Active Mon D` / `Active Mon D, YYYY`) in `src/lib/formatting.ts` and `StatusExpiryPreset` helpers (`computeStatusExpiryTimestamp`, `formatStatusExpiryRemaining`) in `src/lib/conversations.ts` (re-exported in `src/lib/ui-polish.ts`)
- [X] T046 [P] [US6] Add `"Share last active time"` toggle (default `true`) in `src/components/modals/ProfileModal.tsx`, and add expiration preset selector (`30 minutes`, `1 hour`, `4 hours`, `Today`, `Don't clear`) + live remaining expiry window in `src/components/layout/UserStatusDock.tsx`
- [X] T047 [P] [US6] Display relative `last_active_at` label when offline (falling back to plain `Offline` when `null`) across `src/components/chat/ChatHeader.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/GroupManageDrawer.tsx`
- [X] T048 [US6] Sync `last_active_by_user` and local `myAvailability`/`myStatusNote`/`myStatusExpiresAt` from `realtime:presence_changed` in `src/hooks/useRealtimeEvents.ts` and add a 30-second UI refresh tick + `UserStatusDock`/`ProfileModal` wiring in `src/App.tsx`

**Checkpoint**: All 6 user stories are complete and independently verified.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Canonical contract sync, zero-leakage & privacy-shield audit, and full end-to-end verification gate.

- [X] T049 [P] Sync canonical project contracts in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` with feature `014` IPC commands, events, URI routes, and migration `0011`
- [X] T050 Audit zero-leakage logging (zero URLs, preview metadata, group topics, or status notes in `tracing`/`AppError`/`SupabaseError`), verify `Drop` zeroization and focus-loss privacy blur coverage across all new UI elements, and run full verification gate (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) per `specs/014-instant-chat-ux/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Start immediately (`T001`).
- **Phase 2 (Foundational)**: Depends on `T001`; blocks `US4`, `US5`, `US6` (note: `T005` depends on `T003` for `LinkPreviewMetadata`; `T007` depends on `T003`/`T004`/`T005`/`T006`).
- **Phases 3–5 (`US1`, `US2`, `US3` — P1, frontend-only)**: Depend only on `T001` (zero backend dependencies) and can run in parallel with Phase 2 or sequentially by priority (`US1` -> `US2` -> `US3`).
- **Phases 6–8 (`US4`, `US5`, `US6` — P2, full-stack)**: Depend on Phase 2 completion; independent of each other except shared registration in `src-tauri/src/lib.rs` and prop wiring in `src/App.tsx`.
- **Phase 9 (Polish)**: Depends on all desired stories completing.

### User Story Dependencies

- **US1 (P1 — MVP)**: Independent; no dependency on US2–US6.
- **US2 (P1)**: Independent; reuses existing `pinnedMessages` and `scrollToMessage`.
- **US3 (P1)**: Independent; edits `MessageComposer.tsx` and `FormattedMessageText.tsx` (coordinate cleanly after US1 if sequential).
- **US4 (P2)**: Depends on Phase 2 (`T003`, `T004`, `T005`, `T007`, `T008`); independent of US5/US6.
- **US5 (P2)**: Depends on Phase 2 (`T002`, `T006`, `T007`, `T008`); independent of US4/US6.
- **US6 (P2)**: Depends on Phase 2 (`T002`, `T004`, `T005`, `T006`, `T007`, `T008`); independent of US4/US5.

### Parallel Opportunities

- **Phase 2**: `T002`, `T003`, `T004`, `T006` touch separate files and run in parallel; `T008` runs in parallel with `T007` once DTO shapes are fixed.
- **US1**: `T009`, `T010`, `T011` run in parallel.
- **US3**: `T017`, `T018`, `T019` run in parallel.
- **US4**: `T022`, `T023`, `T027` run in parallel while `T024` is built.
- **US5**: `T030`, `T031`, `T032`, `T033` run in parallel; UI tasks `T036`, `T037` run in parallel.
- **US6**: `T039`, `T040`, `T041`, `T042`, `T045`, `T046`, `T047` touch separate files and run in parallel.

### Parallel Example: User Story 5

```text
# Parallel crypto, storage/URI, and test authoring:
T030 [P] [US5] Adversarial Rust tests in src-tauri/tests/instant_chat_ux_security.rs
T032 [P] [US5] Group topic AEAD+Ed25519 in src-tauri/src/crypto/aead.rs
T033 [P] [US5] Group avatar URI route & loopback storage RLS in commands/mod.rs, lib.rs, supabase/storage.rs

# Parallel UI surfaces after backend wiring:
T036 [P] [US5] Group avatar & topic editor in src/components/modals/GroupManageDrawer.tsx
T037 [P] [US5] Group avatar & topic display across Sidebar, QuickSwitcherModal, ChatHeader, VaultInspector
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete `T001` (Setup baseline).
2. Complete Phase 3 (`T009`–`T013`, User Story 1).
3. **STOP and VALIDATE**: Run `npm run build && npm test` and verify `Sent` -> `Seen`, double-click reply, and quick `👍` send end-to-end.

### Incremental Delivery

1. `T001` + Phase 3 (`US1` — MVP) -> validate
2. Phase 4 (`US2` — Top pinned bar) -> validate
3. Phase 5 (`US3` — Formatting toolbar + jumbo emoji) -> validate
4. Phase 2 (`T002`–`T008` — Foundational DB/crypto/DTO layer) -> validate `cargo check && npm run build`
5. Phase 6 (`US4` — E2EE link previews) -> validate SSRF & crypto tests
6. Phase 7 (`US5` — Group avatars + encrypted topics) -> validate epoch rotation & Storage RLS tests
7. Phase 8 (`US6` — Last active + auto-expiring status) -> validate opt-out & expiry tests
8. Phase 9 (`T049`–`T050` — Canonical contract sync + full gate)

---

## Notes

- All tasks preserve Constitution Principles I–V (zero server plaintext, DNS-pinned SSRF defense, zero security-bypass flags, member-scoped Storage RLS, DPAPI + `Drop` zeroization, zero-leakage logs, focus-loss blur shield).
- Every task follows `- [ ] T### [P?] [US#?] Description with exact file path`.
- Avoid broad `git add -A`; stage explicit feature paths when committing.
