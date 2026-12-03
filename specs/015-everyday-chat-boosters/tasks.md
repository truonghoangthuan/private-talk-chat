# Tasks: Everyday Chat Boosters

**Input**: Design documents from `/specs/015-everyday-chat-boosters/`

**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`, `.specify/memory/constitution.md`

**Tests**: Required per Bloop Constitution Principle V (Test-First Verification & Security Gates). Write failing unit and adversarial tests before implementation within each user story.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) to enable independent implementation, verification, and incremental delivery.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US5]`; omitted for Setup, Foundational, and Polish phases)
- Every task includes exact project-relative file path(s) and verbatim data-model constraints where applicable.

---

## Phase 1: Setup (Baseline & Test Harness)

**Purpose**: Verify clean build/test baseline and prepare the dedicated Constitution Principle V adversarial Rust test file.

- [X] T001 Verify clean baseline before edits by running `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml` from repository root
- [X] T002 [P] Scaffold adversarial security test module with shared loopback/DPAPI test helpers in `src-tauri/tests/everyday_chat_boosters_security.rs`

---

## Phase 2: Foundational (Shared DTO & Predicate Prerequisites)

**Purpose**: Extend shared IPC DTO contracts and self-conversation predicate so US3, US4, and US5 can execute cleanly without cross-story type breakage.

**⚠️ CRITICAL**: Complete this phase before starting User Stories 3, 4, or 5 (US1 and US2 have zero dependency on these fields, though completing Phase 2 first keeps all builds green).

- [X] T003 Add `is_self: bool` and `unread_attention_message_ids: Vec<String>` to `ConversationDto` and `contact_nicknames: HashMap<String, String>` (always empty when `is_locked == true` or unauthenticated) to `SessionRestoreDto`, initializing safe defaults across existing constructors in `src-tauri/src/commands/dto.rs`, `src-tauri/src/commands/conversations.rs`, and `src-tauri/src/commands/auth.rs`
- [X] T004 [P] Mirror `ConversationDto.{is_self: boolean, unread_attention_message_ids: string[]}` and `SessionRestoreDto.contact_nicknames: Record<string, string>` in `src/lib/types.ts`
- [X] T005 [P] Add `is_self_conversation(conv, members, user_id)` predicate helper (`!conv.is_group && members.len() == 1 && members[0].user_id == user_id`) in `src-tauri/src/commands/mod.rs`

**Checkpoint**: Shared Rust/TS DTOs compile cleanly and all baseline tests pass. User stories can now proceed independently or in priority order.

---

## Phase 3: User Story 1 - Inline `:emoji:` Shortcode Autocomplete (Priority: P1) 🎯 MVP

**Goal**: Enable fast, offline, keyboard-first `:shortcode` emoji autocomplete in the message composer without opening the emoji picker popover or making any network requests.

**Independent Test**: Open any conversation composer, type `Ship it :roc`, verify inline popup highlights 🚀 (`rocket`) within `< 50 ms`, press `Enter` or `Tab` to insert `🚀 ` without sending and update Recent Emojis; verify `Meet at 12:30 :)`, `https://example.com`, `foo:bar`, and `` `:roc` `` never open the popup.

### Tests for User Story 1

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T006 [P] [US1] Write Vitest unit tests covering `isCursorInsideCodeContext`, `detectEmojiShortcodeQuery` (`query.length >= 2`, `/^[a-zA-Z0-9_+-]+$/`, `start` at `0` or preceded by `/\s/`, rejecting `12:30`, `https://`, `foo:bar`, `:)`, `:a`, inline/fenced code), `applyEmojiShortcodeSelection` (`${emoji} ` replacement + cursor), and `searchEmojiShortcodes` ranking (exact name -> name prefix -> keyword exact/prefix -> substring; recents tie-break; max `8`) in `src/lib/composer.test.ts` and `src/lib/emoji-catalog.test.ts`

### Implementation for User Story 1

- [X] T007 [P] [US1] Implement `searchEmojiShortcodes(query: string, recentEmojis: readonly string[], limit = 8): EmojiCatalogEntry[]` over `OFFLINE_EMOJI_CATALOG` (zero network calls; ranked exact name, name prefix, keyword exact/prefix, substring; tie-break by `recentEmojis` recency then catalog order) in `src/lib/emoji-catalog.ts`
- [X] T008 [P] [US1] Implement `EmojiShortcodeTriggerState`, `isCursorInsideCodeContext`, `detectEmojiShortcodeQuery` (`query.length >= 2`, `/^[a-zA-Z0-9_+-]+$/`, `start === 0 || /\s/.test(text[start - 1])`, outside inline `` `...` `` and fenced `` ``` `` code), and `applyEmojiShortcodeSelection` (replaces `text.slice(start, cursor)` with `${emoji} `) in `src/lib/composer.ts`
- [X] T009 [US1] Integrate inline `:emoji:` autocomplete popup into `MessageComposer` (mutually exclusive with active `@mention`, positioned above composer, `ArrowUp`/`ArrowDown` cycle, `Enter` without Shift and `Tab` select without submitting, `Escape`/space/zero-match/outside-click dismiss without altering draft, updates `recordRecentEmoji`/`saveRecentEmojis` with `MAX_RECENT_EMOJIS = 8`, suppresses `ArrowUp` edit-last-message while open) in `src/components/chat/MessageComposer.tsx`

**Checkpoint**: User Story 1 is independently functional and passes `npm test` + `npm run build` with zero backend changes.

---

## Phase 4: User Story 2 - Inline Spoiler Text (`||text||`) (Priority: P1)

**Goal**: Support inline `||text||` spoiler formatting and toolbar insertion that renders masked by default in the timeline, toggles per span without triggering double-click reply, auto-resets on focus loss/lock/conversation switch, and masks as `[Spoiler]` across all 6 secondary preview surfaces.

**Independent Test**: Wrap text with the `Spoiler` toolbar button (`||secret||`) and send; verify timeline renders an obscured spoiler chip, sidebar/reply/pin/search/bookmark/notification previews show `[Spoiler]`, `||🔥||` stays masked instead of jumbo emoji, `` `a || b` `` and `a || b || c` render literally, clicking reveals only that span (without double-click reply), and focus loss/lock/chat switch immediately re-masks it.

### Tests for User Story 2

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T010 [P] [US2] Write Rust unit and adversarial tests for `mask_spoilers` (paired single-line `||<inner>||` outside `` ``` `` and `` `...` ``; `<inner>` non-empty, first/last char non-whitespace and non-`|`; rejecting `||||`, `||text`, `a || b || c`, code spans) and spoiler masking across sidebar previews, reply previews, bookmark previews (write + legacy read), search snippets, shared link extraction, OS notifications, and `VerificationFailed` fail-closed suppression in `src-tauri/src/commands/spoiler.rs` and `src-tauri/tests/everyday_chat_boosters_security.rs`
- [X] T011 [P] [US2] Write Vitest unit and component tests for `maskSpoilersInText`, code-safe pre-linkify `"spoiler"` segment parsing (including `||https://...||` and `||🔥||` with `isJumboEmojiMessage("||🔥||") === false`), `"spoiler"` composer toolbar formatting, per-span click/keyboard reveal & re-hide, double-click reply suppression, and `spoilerResetVersion` re-masking in `src/lib/formatting.test.ts`, `src/lib/composer.test.ts`, and `src/components/chat/FormattedMessageText.test.tsx`

### Implementation for User Story 2

- [X] T012 [P] [US2] Implement pure deterministic `mask_spoilers(text: &str) -> String` (excludes fenced `` ``` `` and inline `` `...` `` code; matches single-line `||<inner>||` where `<inner>` is non-empty and first/last char is neither whitespace nor `|`; replaces each match with `[Spoiler]`) in `src-tauri/src/commands/spoiler.rs` and export it in `src-tauri/src/commands/mod.rs`
- [X] T013 [US2] Apply `mask_spoilers` across all Rust secondary surfaces: `ConversationDto.latest_preview` in `src-tauri/src/commands/conversations.rs`, `MessageReplyPreviewDto.text` in `src-tauri/src/commands/messages/mod.rs`, `SavedBookmarkEntry.text_preview` on write and `SavedBookmarkDto.text_preview` on read (`snapshot_to_dto`) in `src-tauri/src/commands/messages/bookmarks.rs`, desktop OS notification preview in `src-tauri/src/commands/realtime.rs`, and pre-slice snippet building + `extract_http_urls` in `src-tauri/src/state/search_index.rs`
- [X] T014 [P] [US2] Implement `maskSpoilersInText` and pre-linkify code-safe `"spoiler"` segment parsing in `src/lib/formatting.ts`, and add `"spoiler"` (`||`) to `ComposerFormatStyle` / `INLINE_FORMAT_MARKERS` in `src/lib/composer.ts`
- [X] T015 [US2] Render interactive spoiler chips (`<button type="button" data-no-dblclick-reply="true" aria-pressed={revealed}>` with `aria-hidden={!revealed}` inner text, `onDoubleClick` stopPropagation, inner formatting/links rendered only when revealed, and synchronous reset on `spoilerResetVersion` change) in `src/components/chat/FormattedMessageText.tsx` and add the `Spoiler` (`EyeOff`) toolbar control in `src/components/chat/MessageComposer.tsx`
- [X] T016 [US2] Add monotonic `spoilerResetVersion` state incremented on `window:focus_changed(false)`, `window` `blur`, `document.hidden`, `session:locked`, `handleLockSession`, and `selectedConversationId` change in `src/App.tsx`, threading it through `src/components/chat/MessageTimeline.tsx`, `src/components/chat/MessageBubble.tsx`, and `src/components/chat/PinnedMessagesView.tsx`
- [X] T017 [US2] Apply `maskSpoilersInText` across frontend secondary surfaces: `applyMessageUpsertToConversations`, `buildConversationPreviewLabel`, and `buildMessageNotificationPreview` in `src/lib/conversations.ts`, `formatPinPreview` in `src/components/chat/PinnedMessageBanner.tsx`, reply previews in `src/components/chat/MessageBubble.tsx` and `src/components/chat/MessageComposer.tsx`, and preview/snippet display fallbacks in `src/components/modals/QuickSwitcherModal.tsx` and `src/components/layout/Sidebar.tsx`

**Checkpoint**: User Stories 1 and 2 work independently with full Rust + frontend spoiler masking and focus-loss privacy re-masking.

---

## Phase 5: User Story 3 - Unread `@` Mention & Direct Reply Jump Navigation (Priority: P1)

**Goal**: Show a sidebar `@` indicator on conversations with unread verified `@mentions` or direct replies to the viewer, and provide a floating `@` jump pill inside active conversations that steps chronologically through each attention item (loading off-page history when needed) and clears items as viewed or on `Mark all as read`.

**Independent Test**: Send 30+ unread messages from another user containing one `@username` mention and one direct reply to the viewer's earlier message; verify sidebar shows `@` beside unread count, opening conversation shows floating `@` pill with `2`, clicking twice jumps to and highlights both in chronological order (loading history if off-page), and both pill and sidebar `@` badge disappear once viewed or on `Mark all as read`.

### Tests for User Story 3

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T018 [P] [US3] Write Rust integration and adversarial tests verifying chronological `unread_attention_message_ids` across 100+ unread messages (bounded scan up to 500), `@username`/`@all` + same-conversation parent reply ownership detection, `local_read_watermarks` cutoff when read receipts are off, and fail-closed exclusion of self-authored messages, removed messages, `VerificationFailed` messages, and cross-conversation `reply_to_message_id` spoofing in `src-tauri/tests/everyday_chat_boosters_security.rs`
- [X] T019 [P] [US3] Write Vitest unit tests covering `isMessageAttentionForViewer`, incremental `applyAttentionUpsertToConversations` (append verified attention, ignore own/unverified/removed, remove on edit-away or removal), per-item clearance, and `clearAllAttentionIds` in `src/lib/conversations.test.ts`

### Implementation for User Story 3

- [X] T020 [US3] Implement bounded client-side unread attention scanner inside `conversation_list_core` (runs only when `effective_unread > 0 && !is_self`; paginates up to `min(max(effective_unread, 50), 500)` messages in 100-row pages; excludes `sender_id == current_user_id`, `is_removed`, `message_reads` IDs, and rows `<= local_read_watermarks[cid]`; decrypts fail-closed; batch-checks same-conversation parent `sender_id == current_user_id` for `reply_to_message_id != m.id`; sorts ascending by `(created_at, id)`) in `src-tauri/src/commands/conversations.rs`
- [X] T021 [US3] Add `isMessageAttentionForViewer`, `applyAttentionUpsertToConversations`, `removeAttentionMessageId`, and `clearAllAttentionIds` helpers in `src/lib/conversations.ts`, and wire live `realtime:message_upsert` attention updates and `Mark all as read` clearing in `src/hooks/useRealtimeEvents.ts` and `src/App.tsx`
- [X] T022 [US3] Render distinct `@` attention badge alongside the unread badge on sidebar conversation rows when `conv.unread_attention_message_ids.length > 0` in `src/components/layout/Sidebar.tsx`
- [X] T023 [US3] Add floating `@` jump pill (displaying remaining count above the composer / scroll-to-bottom anchor) and `IntersectionObserver` viewport-viewed clearance in `src/components/chat/MessageTimeline.tsx`, invoking existing `scrollToMessage` (`message_list_around` + 1800ms highlight) and clearing viewed items via `src/hooks/useConversationMessages.ts` and `src/App.tsx`

**Checkpoint**: User Stories 1, 2, and 3 work independently with full zero-server-plaintext `@` attention scanning and jump navigation.

---

## Phase 6: User Story 4 - Personal `Note to Self` Encrypted Space (Priority: P1)

**Goal**: Provide every authenticated user a unique, single-member `Note to Self` end-to-end encrypted conversation accessible in one click from Sidebar, Contacts, and Quick Switcher (`Ctrl+K`), supporting messages, attachments, pins, bookmarks, search, and offline outbox with zero self-notifications or typing indicators.

**Independent Test**: Open `Note to Self` from Quick Switcher (`Ctrl+K`), Sidebar, or Contacts without any contact request; send formatted text and an encrypted attachment, pin and bookmark it; verify zero unread badges, notifications, sounds, or typing broadcasts; lock/unlock and sign out/in and verify exactly one `Note to Self` thread exists with clean decryption.

### Tests for User Story 4

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T024 [P] [US4] Write Rust integration and adversarial tests verifying idempotent single-member `conversation_open_note_to_self` (`is_group = false`, `name = None`, `host_id = None`, `direct_pair_key = "<uid>:<uid>"`, self-wrapped epoch-1 key), zero contact-request requirement, full send/attachment/edit/remove/reaction/pin/bookmark/search/outbox/re-login lifecycle, zero unread/notifications/typing broadcast, and fail-closed rejection of group/member-add/leave/poll/block-self and cross-user creation attempts in `src-tauri/tests/everyday_chat_boosters_security.rs`
- [X] T025 [P] [US4] Write Vitest unit tests verifying `Note to Self` title resolution (`getConversationTitle`), Quick Switcher synthetic/existing matching (`"note"`, `"self"`, `"saved"`), and zero unread/toast generation in `src/lib/conversations.test.ts`

### Implementation for User Story 4

- [X] T026 [P] [US4] Create migration `supabase/migrations/0012_note_to_self.sql` updating `public.create_conversation_with_keys` to allow `NOT p_is_group` with `array_length(dedup_member_ids, 1) = 1` (`canonical_dpk := caller_id::text || ':' || caller_id::text`, preserving caller membership check, `ON CONFLICT (direct_pair_key) DO NOTHING`, and epoch-1 wrapped key coverage)
- [X] T027 [P] [US4] Update `LocalLoopbackStore::rpc_create_conversation_with_keys` to accept 1-member non-group creation (`members[0].user_id == caller_id`, `direct_pair_key = format!("{caller_id}:{caller_id}")`, idempotent conflict return, reject `len == 0 || len > 2` with `INVALID_DIRECT_MEMBERS`) in `src-tauri/src/supabase/postgrest/conversations.rs`
- [X] T028 [US4] Implement `conversation_open_note_to_self` IPC command (lookup or create with fresh 32-byte epoch-1 key wrapped for self X25519 public key + signed with self Ed25519 private key, cache epoch key, force `unread_count = 0` & `unread_attention_message_ids = []` when `is_self`) in `src-tauri/src/commands/conversations.rs`, register it in `src-tauri/src/lib.rs`, resolve `"Note to Self"` title in `src-tauri/src/commands/messages/bookmarks.rs`, and guard `typing_set_status` to return `Ok(())` without broadcasting on `is_self` in `src-tauri/src/commands/messages/mod.rs`
- [X] T029 [US4] Add `conversationOpenNoteToSelf` in `src/lib/tauri-client.ts`, handle `conv.is_self` (`"Note to Self"`) in `getConversationTitle` (`src/lib/conversations.ts`), suppress `onTypingChange` when `activeConversation.is_self`, and wire `handleOpenNoteToSelf` in `src/App.tsx`
- [X] T030 [US4] Add 1-click `Note to Self` entry points and personal icon/action gating (distinct personal icon, `"Personal encrypted space"` subtitle, hide presence dot, unread badge, mute/timed-mute, mark-as-unread, Vault Alerts, Group Settings, Leave, and Block) across `src/components/layout/Sidebar.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/chat/VaultInspector.tsx`, and `src/components/modals/ForwardMessageModal.tsx`

**Checkpoint**: All four P1 user stories (`US1`–`US4`) work independently and pass Rust + Vitest suites.

---

## Phase 7: User Story 5 - Private Local Contact Nicknames (Priority: P2)

**Goal**: Allow users to assign, edit, and clear private local nicknames (1–64 chars trimmed) for any other user, stored strictly locally in Windows DPAPI per-user/per-profile storage (`nicknames-<user_id>.dpapi`), reflected in `< 100 ms` across all local surfaces while preserving original display name + `@username` on inspection and always inserting canonical `@username` in `@mentions`.

**Independent Test**: Set `"Alice (Ops)"` on `@a_ng99` from Contacts, Direct Chat header, or Group Member list; verify instant update across sidebar, header, bubbles, replies, polls, reactions, typing indicator, search, bookmarks, and Quick Switcher while `@a_ng99` and original display name remain inspectable; mention via `@Alice` autocomplete and verify message inserts `@a_ng99`; switch user/profile and confirm zero crossover; clear nickname and confirm original profile name returns everywhere.

### Tests for User Story 5

> **NOTE: Write these tests FIRST and ensure they FAIL before implementation.**

- [X] T031 [P] [US5] Write Rust unit and adversarial tests verifying Windows DPAPI roundtrip for `%LOCALAPPDATA%\PrivateTalk\<profile>\nicknames-<user_id>.dpapi`, zeroization on lock/logout/`Drop`, strict per-user and `PRIVATE_TALK_PROFILE` isolation, persistence across logout/re-login, fail-closed rejection of tampered bytes / wrong `user_id` / `target_user_id == session.user_id` / trimmed length `> 64` / control characters, locked `SessionRestoreDto.contact_nicknames == {}`, OS notification local nickname override, and zero Supabase/Realtime traffic in `src-tauri/tests/everyday_chat_boosters_security.rs`
- [X] T032 [P] [US5] Write Vitest unit tests verifying `resolveUserDisplayName`, nickname-aware `getConversationTitle`/`filterConversations`/`filterContacts`/`filterMentionCandidates` (matching nickname, original `display_name`, and `@username`), canonical `@username` insertion in `applyMentionSelection`, `formatReactionTooltip`, and nickname clearing in `src/lib/conversations.test.ts` and `src/lib/composer.test.ts`

### Implementation for User Story 5

- [X] T033 [US5] Implement `DpapiProtectedNicknames { version: u32 (= 1), user_id: Uuid, nicknames: HashMap<Uuid, String> }` with `Drop` zeroization, `save_contact_nicknames` / `load_contact_nicknames` at `session_path.with_file_name(format!("nicknames-{user_id}.dpapi"))` (`CRYPTPROTECT_UI_FORBIDDEN`, atomic temp-file swap, fail-closed on DPAPI/JSON/version/`user_id` mismatch), and `DpapiProtectedSession.contact_nicknames` (+ `Drop` zeroization) in `src-tauri/src/platform/dpapi.rs`
- [X] T034 [US5] Load `nicknames-<user_id>.dpapi` into unlocked sessions on register/login/restore/unlock (returning `{}` in `locked_restore_dto`) and zeroize in-memory map on lock/logout in `src-tauri/src/commands/auth.rs`, and resolve OS notification `sender_display` via `session.contact_nicknames` in `src-tauri/src/commands/realtime.rs`
- [X] T035 [US5] Implement `contact_nickname_set(target_user_id: String, nickname: Option<String>) -> HashMap<String, String>` (validates unlocked session, valid `Uuid`, `target_user_id != session.user_id`, empty/None clears, trimmed `chars().count() <= 64`, rejects `c.is_control()`, atomic DPAPI save, updates session RAM map, emits `preferences:contact_nicknames_updated`, zero Supabase/Realtime calls and zero nickname logging) in `src-tauri/src/commands/contacts.rs` and register it in `src-tauri/src/lib.rs`
- [X] T036 [US5] Add `contactNicknameSet` and `onContactNicknamesUpdated` in `src/lib/tauri-client.ts`, add `resolveUserDisplayName` and nickname-aware `getConversationTitle`/`filterConversations`/`filterContacts`/`filterMentionCandidates`/`formatReactionTooltip` in `src/lib/conversations.ts`, `src/lib/composer.ts`, and `src/lib/reactions.ts`, and wire `contactNicknames` state + lock/logout purge in `src/App.tsx`
- [X] T037 [P] [US5] Create single reusable `ContactNicknameModal` (1–64 chars trimmed validation, clear-nickname action, displays original `display_name` and `@username`, explains local-only privacy) in `src/components/modals/ContactNicknameModal.tsx`
- [X] T038 [US5] Wire edit-nickname triggers (opening `ContactNicknameModal`) and resolved primary labels (keeping original `display_name` + `@username` visible in details/tooltips) across `src/components/layout/Sidebar.tsx` (Contacts, conversations, bookmarks, typing), `src/components/chat/ChatHeader.tsx` (direct-chat header), `src/components/chat/VaultInspector.tsx` (members & shared items), `src/components/modals/GroupManageDrawer.tsx` (members & addable contacts), and `src/components/modals/ProfileModal.tsx`
- [X] T039 [US5] Wire resolved nicknames across remaining timeline and overlay surfaces while guaranteeing `@mention` autocomplete inserts canonical `@username`: `src/components/chat/MessageBubble.tsx` (sender, reply quote, poll voters/closer, reactions, seen receipts), `src/components/chat/MessageComposer.tsx` (reply banner + `@mention` dropdown), `src/components/chat/TypingIndicator.tsx`, `src/components/chat/PinnedMessageBanner.tsx`, `src/components/chat/PinnedMessagesView.tsx`, `src/components/modals/QuickSwitcherModal.tsx`, `src/components/modals/ForwardMessageModal.tsx`, and `src/hooks/useRealtimeEvents.ts`

**Checkpoint**: All five user stories (`US1`–`US5`) are complete, independently verified, and meet SC-001 through SC-006.

---

## Phase 8: Polish & Cross-Cutting Security Verification

**Purpose**: Synchronize base contract docs, verify zero-leakage and security boundaries, and run all automated and manual validation gates.

- [X] T040 [P] Update canonical base contracts with `conversation_open_note_to_self`, `contact_nickname_set`, `preferences:contact_nicknames_updated`, DTO fields, and migration `0012_note_to_self.sql` in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`
- [X] T041 Audit all added code for zero-leakage logging (`tracing`, `AppError`, `SupabaseError`), unchanged CSP (`src-tauri/tauri.conf.json`), unchanged capability permissions (`src-tauri/capabilities/default.json`), and full focus-loss privacy blur over `ContactNicknameModal` and new UI surfaces
- [X] T042 Run full automated validation gates (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and verify all five end-to-end scenarios in `specs/015-everyday-chat-boosters/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 (`T001`). Blocks `US3`, `US4`, and `US5` (and keeps shared DTOs stable across all builds).
- **Phase 3 (US1 — `:emoji:` Autocomplete)**: Can start immediately after Phase 1/2; zero Rust dependencies.
- **Phase 4 (US2 — `||spoiler||`)**: Can start after Phase 2; independent of US1/US3/US4/US5.
- **Phase 5 (US3 — Unread `@` Jump)**: Depends on Phase 2 (`T003`–`T005`); independent of US1/US2/US5; cooperates cleanly with US4 via `is_self`.
- **Phase 6 (US4 — `Note to Self`)**: Depends on Phase 2 (`T003`–`T005`); independent of US1/US2/US3/US5.
- **Phase 7 (US5 — Local Contact Nicknames)**: Depends on Phase 2 (`T003`–`T004`); independent of US1–US4 (integrates cleanly with `MessageComposer` and `Sidebar` once present).
- **Phase 8 (Polish)**: Depends on all desired user stories completing.

### Within Each User Story

1. Write failing unit & adversarial tests first (Constitution Principle V).
2. Implement pure helpers / SQL / DPAPI / Rust command logic.
3. Wire frontend client, state, and UI surfaces.
4. Run story-relevant `npm test` / `cargo test` and verify independent test criteria before advancing.

---

## Parallel Opportunities

- **Setup & Foundational**: `T002`, `T004`, `T005` run in parallel alongside `T001`/`T003`.
- **US1**: `T006` (tests), `T007` (`emoji-catalog.ts`), and `T008` (`composer.ts`) target separate files and can be authored in parallel before `T009` (`MessageComposer.tsx`).
- **US2**: Rust track (`T010`, `T012` -> `T013`) and frontend track (`T011`, `T014` -> `T015` -> `T016` -> `T017`) run in parallel.
- **US3**: Rust test + backend scan (`T018` -> `T020`) runs in parallel with frontend tests + helpers (`T019` -> `T021`).
- **US4**: `T024`, `T025` (tests), `T026` (SQL), and `T027` (loopback) all target distinct files and run in parallel before `T028` -> `T029` -> `T030`.
- **US5**: `T031` (Rust tests), `T032` (frontend tests), and `T037` (`ContactNicknameModal.tsx`) run in parallel; Rust DPAPI/auth/contacts (`T033` -> `T034` -> `T035`) runs in parallel with frontend modal creation (`T037`) before wiring (`T036` -> `T038`, `T039`).

### Parallel Example: User Story 2

```text
# Parallel test authoring:
T010 [P] [US2] Rust spoiler masking & security tests (src-tauri/src/commands/spoiler.rs, src-tauri/tests/everyday_chat_boosters_security.rs)
T011 [P] [US2] Frontend spoiler parser & UI tests (src/lib/formatting.test.ts, src/lib/composer.test.ts, src/components/chat/FormattedMessageText.test.tsx)

# Parallel core implementation:
T012 [P] [US2] Rust mask_spoilers helper (src-tauri/src/commands/spoiler.rs)
T014 [P] [US2] TS maskSpoilersInText + spoiler segment + composer style (src/lib/formatting.ts, src/lib/composer.ts)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (Setup) + Phase 2 (Foundational).
2. Complete Phase 3 (User Story 1: `:emoji:` Shortcode Autocomplete).
3. **STOP and VALIDATE**: Run `npm test` + `npm run build` and verify US1 independently.

### Incremental Delivery

1. Phase 1 + Phase 2 -> Shared DTO foundation green.
2. Add **US1** (`:emoji:` autocomplete) -> Verify independently (MVP).
3. Add **US2** (`||spoiler||` text & preview masking) -> Verify Rust + Vitest + focus-loss privacy reset.
4. Add **US3** (Unread `@` badge & jump pill) -> Verify 100+ unread scan & jump navigation.
5. Add **US4** (`Note to Self`) -> Verify migration `0012`, loopback parity, zero self-notifications.
6. Add **US5** (Private local contact nicknames) -> Verify DPAPI isolation, `< 100 ms` UI update, canonical `@username` mentions.
7. Phase 8 -> Sync base contracts, audit security invariants, run full `quickstart.md` gates.

---

## Phase 9: Convergence

- [X] T043 Wire `resolveUserDisplayName` and `contactNicknames` into `src/components/chat/PinnedMessageBanner.tsx`, `src/components/modals/ProfileModal.tsx`, `src/components/modals/GroupManageDrawer.tsx` (including `filterContacts` calls), `src/components/chat/VaultInspector.tsx` (shared files/links), and `src/components/chat/MessageBubble.tsx` (poll voters and seen receipts) per FR-014, FR-015 (partial)
- [X] T044 Remove the duplicate `ContactNicknameModal` render block in `src/App.tsx` per T038 (contradicts)
- [X] T045 Fail closed when `load_contact_nicknames` errors on an existing tampered/corrupted `nicknames-<user_id>.dpapi` file instead of falling back with `.unwrap_or_default()` in `src-tauri/src/commands/contacts.rs` and `src-tauri/src/commands/auth.rs` per Constitution IV (partial)
- [X] T046 Switch `SpoilerSpan` in `src/components/chat/FormattedMessageText.tsx` to synchronous render-time `spoilerResetVersion` reset and add interactive click/keyboard toggle, `onDoubleClick` `stopPropagation`, and reset tests in `src/components/chat/FormattedMessageText.test.tsx` per US2/AC2, T011, T015 (partial)
- [X] T047 Render `<NotebookPen>` personal icon for `conv.is_self` rows in `src/components/modals/ForwardMessageModal.tsx` per US4/AC1, T030 (partial)
- [X] T048 Add Vitest unit test covering `formatReactionTooltip` with `contactNicknames` per T032 (partial)

## Phase 10: Convergence

- [X] T049 Apply `maskSpoilersInText` before `extractHttpUrlsClient` in `mergedLinkItems` in `src/components/chat/VaultInspector.tsx` and add regression test in `src/components/chat/VaultInspector.test.tsx` per FR-006 (partial)
- [X] T050 Render the synthetic `Note to Self` entry in `src/components/modals/QuickSwitcherModal.tsx` even when conversation filter `results` is empty and add Vitest coverage in `src/components/modals/QuickSwitcherModal.test.tsx` per FR-010 (partial)
- [X] T051 Guard the legacy `toggle-mute` context-menu fallback with `!conv.is_self` in `src/components/layout/Sidebar.tsx` and add regression test in `src/components/layout/Sidebar.test.tsx` per US4/AC3 (contradicts)
- [X] T052 Resolve local contact nicknames via `resolveUserDisplayName` / `getConversationTitle` for global search hit senders in `src/components/modals/QuickSwitcherModal.tsx`, `Pinned by` labels in `src/components/chat/PinnedMessagesView.tsx`, and saved bookmark DM conversation titles in `src/components/layout/Sidebar.tsx` per FR-014 (partial)
- [X] T053 Return `state.active_session()` in the legacy `auth_login_core` fallback of `auth_unlock_session_core` in `src-tauri/src/commands/auth.rs` so restored `contact_nicknames` are included per FR-014 (partial)

## Phase 11: Convergence

- [X] T054 Fix `build_conversation_dto_with_unread` in `src-tauri/src/commands/conversations.rs` and `onConversationUpdated` in `src/hooks/useRealtimeEvents.ts` so `realtime:conversation_updated` events compute or preserve `unread_attention_message_ids` instead of overwriting the conversation DTO with an empty vector, and add regression tests in `src-tauri/tests/everyday_chat_boosters_security.rs` and frontend Realtime tests per FR-007, FR-008 (contradicts)
- [X] T055 Render local contact nicknames with `resolveUserDisplayName` for blocked users and pending incoming or outgoing contact requests in `src/components/layout/Sidebar.tsx` and add Vitest regression coverage in `src/components/layout/Sidebar.test.tsx` per FR-014 (partial)
- [X] T056 Validate and count Unicode scalar characters instead of UTF-16 `.length` against the 64-character limit in `src/components/modals/ContactNicknameModal.tsx` to match Rust `chars().count()` enforcement in `src-tauri/src/commands/contacts.rs` per FR-013 (partial)
