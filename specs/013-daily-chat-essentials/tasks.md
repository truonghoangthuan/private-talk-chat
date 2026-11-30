# Tasks: Daily Chat Essentials & Desktop Usability Suite

**Input**: Design documents from `/specs/013-daily-chat-essentials/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`

**Tests**: Required for all security-sensitive boundaries (cryptography, DPAPI storage, IPC boundaries, RLS, poll authorization, privacy toggles, Windows startup registration) per Bloop Constitution Principle V (Test-First Verification & Security Gates), plus targeted Vitest tests for non-trivial frontend state and UI flows.

**Organization**: Tasks are grouped by User Story (`US1`–`US10`) in priority order (`P1` → `P2`) so each story is an independently testable increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`–`[US10]`); omitted in Setup, Foundational, and Polish phases
- All descriptions include exact project-relative file paths and verbatim constraints from `data-model.md` and `contracts/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Enable the single required Win32 feature flag on the existing `windows` crate, configure window startup visibility and NSIS uninstall cleanup, and add the single minimal SQL migration for E2EE group polls (zero new Rust crates or npm packages).

- [X] T001 Enable `"Win32_System_Registry"` feature on the existing `windows = "0.58"` dependency in `src-tauri/Cargo.toml`
- [X] T002 [P] Set `"visible": false` on the `"main"` window in `src-tauri/tauri.conf.json` and add `DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Bloop"` inside `NSIS_HOOK_PREUNINSTALL` in `src-tauri/windows/nsis-hooks.nsh`
- [X] T003 [P] Create `supabase/migrations/0010_group_polls.sql` defining `public.poll_votes` (`PRIMARY KEY (conversation_id, message_id, user_id)`, `epoch >= 1`, `octet_length(nonce) = 12`, `octet_length(ciphertext) BETWEEN 18 AND 512`, `octet_length(signature) = 64`), `idx_poll_votes_conv_msg`, `public.poll_closures` (`PRIMARY KEY (conversation_id, message_id)`, `epoch >= 1`, `octet_length(signature) = 64`, immutable with no UPDATE/DELETE policies), RLS policies enforcing group-only (`is_group = true`), active membership (`is_conversation_member`), `needs_rekey = false`, non-removed target message, creator-or-host closure (`m.sender_id = auth.uid() OR c.host_id = auth.uid()`), and post-close vote/update/delete rejection, updated `public.remove_sent_message(msg_id uuid)` deleting `poll_votes` and `poll_closures`, and idempotent `supabase_realtime` publication entries for `public.poll_votes` and `public.poll_closures`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Core local DPAPI schema, desktop preferences schema, loopback row structs, and Rust/TypeScript IPC DTO definitions shared across multiple user stories.

**⚠️ CRITICAL**: Complete Phase 2 before starting any user story phase.

- [X] T004 Extend `src-tauri/src/platform/dpapi.rs` with `AvailabilityStatus` (`available | busy | dnd | away | offline`, default `available`), `SavedBookmarkEntry` (`conversation_id`, `message_id`, `sender_id`, `sender_display_name`, `text_preview`, `attachment_file_name`, `message_created_at`, `saved_at`), `TimedMuteEntry` (`muted_until: DateTime<Utc>`, `previous_mode: ConversationAlertMode`), `LocalReadWatermark` (`created_at: DateTime<Utc>`, `message_id: Uuid`), `#[serde(default)] OutboxEntry.sequence: u64`, and `#[serde(default)]` fields on `DpapiProtectedSession` (`my_availability`, `my_status_note`, `saved_bookmarks`, `archived_conversation_ids`, `timed_mutes`, `local_read_watermarks`), zeroizing `my_status_note` and all `saved_bookmarks` preview/filename/sender strings inside `Drop`
- [X] T005 [P] Extend `DesktopPreferences` in `src-tauri/src/platform/preferences.rs` with `#[serde(default)]` fields `launch_at_startup: bool` (default `false`), `send_read_receipts: bool` (default `true`), `show_typing_indicators: bool` (default `true`), `archived_conversations_by_user: HashMap<Uuid, Vec<Uuid>>`, and `timed_mutes_by_user: HashMap<Uuid, HashMap<Uuid, TimedMuteEntry>>`
- [X] T006 [P] Add `PollVoteRow`, `PollClosureRow`, and corresponding `poll_votes: Vec<PollVoteRow>` and `poll_closures: Vec<PollClosureRow>` fields on `LocalLoopbackStore` in `src-tauri/src/supabase/mod.rs`
- [X] T007 [P] Add and extend Rust IPC DTOs in `src-tauri/src/commands/dto.rs` per `contracts/tauri-ipc.md`: `PresenceInfoDto`, `StagedFilePreviewDto`, `OutboxBatchItemInput`, `SharedMediaItemDto`, `SharedFileItemDto`, `SharedLinkItemDto`, `ConversationSharedItemsDto`, `ReactionReactorDto`, `SavedBookmarkDto`, `BookmarkToggleResultDto`, `TimedMuteDto`, `PollVoterDto`, `PollOptionStateDto`, `PollStateDto`, plus new fields on `ContactDto`, `ConversationMemberDto`, `SessionRestoreDto`, `DesktopPreferencesDto`, `ReactionSummaryDto`, and `MessageDto`
- [X] T008 [P] Mirror all new and extended TypeScript IPC DTOs (`AvailabilityStatus`, `PresenceInfoDto`, `StagedFilePreviewDto`, `OutboxBatchItemInput`, `SharedMediaItemDto`, `SharedFileItemDto`, `SharedLinkItemDto`, `ConversationSharedItemsDto`, `ReactionReactorDto`, `SavedBookmarkDto`, `BookmarkToggleResultDto`, `TimedMuteDto`, `PollVoterDto`, `PollOptionStateDto`, `PollStateDto`, and extended `ContactDto`, `ConversationMemberDto`, `SessionRestoreDto`, `DesktopPreferencesDto`, `ReactionSummaryDto`, `MessageDto`) in `src/lib/types.ts`
- [X] T009 Update baseline struct initializers for the new Phase 2 fields across `src-tauri/src/commands/auth.rs`, `src-tauri/src/commands/contacts.rs`, `src-tauri/src/commands/conversations.rs`, `src-tauri/src/commands/preferences.rs`, `src-tauri/src/commands/outbox.rs`, and `src-tauri/src/commands/messages/mod.rs` so `cargo test --no-run` and `npm run build` compile cleanly before user stories begin

**Checkpoint**: Foundation compiles across Rust and TypeScript — user stories US1–US10 can now proceed independently.

---

## Phase 3: User Story 1 - Multi-File Attachment Queue & Pre-Send Image Preview (Priority: P1) 🎯 MVP

**Goal**: Let users stage up to 10 mixed attachments (`<= 50 MiB` each) via multi-select picker, multi-file drag-and-drop, and clipboard paste, inspect in-memory image thumbnails and file chips with individual removal, and deliver the whole batch sequentially with full E2EE and offline outbox resilience.

**Independent Test**: Select 2 images and 1 PDF via the multi-select picker, drag-and-drop a 4th image, and paste 2 screenshots; verify visual thumbnails for images, distinct paste filenames, structured chip for the PDF, zero temp files on disk, inline rejection on oversized (`>50 MB`) or 11th item without clearing staged items/draft; remove 1 image, submit with caption + reply target, and confirm caption/reply bind to message #1 and remaining attachments deliver sequentially (and survive offline/partial failure via outbox).

### Tests for User Story 1 (Security Gate — Constitution Principle V) ⚠️

- [ ] T010 [P] [US1] Write Rust security and integration tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `attachment_stage_preview_core` enforces unlocked session (`SESSION_LOCKED`), caps at 10 paths, rejects `0`-byte and `> 52_428_800`-byte files per item without aborting valid items, produces in-memory image `data:` URLs with zero temp files written to disk, and `outbox_enqueue_batch_core` enforces `1..=10` items, `150 MiB` aggregate / `50 MiB` per-file pasted RAM cap, strict FIFO `sequence` ordering, and partial-batch failure (files #1–#2 delivered, #3 deleted on disk transitions to `OutboxStatus::Failed`, #4–#5 continue delivering)

### Implementation for User Story 1

- [ ] T011 [P] [US1] Add `#[cfg(windows)]` in-RAM WIC image thumbnail downscaler (`<= 256px` max edge into `HGLOBAL` `IStream`, zeroized buffers, non-Windows `None` fallback) in `src-tauri/src/platform/clipboard.rs` and implement `attachment_stage_preview` in `src-tauri/src/commands/messages/media.rs` (direct `data:{mime};base64,...` for magic-verified images `<= 2 MiB`, WIC thumbnail for `2 MiB < size <= 50 MiB`, metadata-only for non-images, per-item `error` on `0`-byte / `> 50 MiB` / unreadable paths)
- [ ] T012 [US1] Implement `outbox_enqueue_batch` (`1..=10` items validated atomically before single DPAPI write, monotonic `sequence` counter, `150 MiB` aggregate / `50 MiB` per-file `OutboxPastedBlobCache` cap) and sort by `(created_at, sequence)` in `outbox_flush_inner` in `src-tauri/src/commands/outbox.rs`; register `commands::messages::attachment_stage_preview` and `commands::outbox::outbox_enqueue_batch` in `src-tauri/src/lib.rs`
- [ ] T013 [P] [US1] Add `pickAttachmentFiles()` (`open({ multiple: true, directory: false, filters })`), `attachmentStagePreview(filePaths)`, and `outboxEnqueueBatch(conversationId, items)` wrappers in `src/lib/tauri-client.ts`
- [ ] T014 [P] [US1] Add `MAX_STAGED_ATTACHMENTS = 10`, `StagedAttachmentItem`, `extractPastedImageFiles`, `disambiguateAttachmentFileName` (distinct sequential names for duplicate clipboard pastes), and `stageAttachmentBatch` (keeps valid items, returns per-item rejection messages) in `src/lib/composer.ts` and re-export from `src/lib/ui-polish.ts`
- [ ] T015 [US1] Upgrade `src/components/chat/MessageComposer.tsx` to stage multiple files via picker, drag-and-drop (`event.paths`), and clipboard paste (`URL.createObjectURL` revoked on remove/clear/unmount), render a pre-send strip with image thumbnails, file chips (extension badge + filename + formatted size), count indicator (`N / 10`), and individual remove buttons, and update `handleSendMessage` in `src/hooks/useConversationMessages.ts` to submit multi-file batches (attaching optional text and active `replyingTo` to item `0`) via `tauriClient.outboxEnqueueBatch`
- [ ] T016 [P] [US1] Add Vitest tests in `src/components/chat/MessageComposer.test.tsx` verifying multi-select/drop/paste staging, distinct clipboard paste filenames, partial rejection on oversized or `>10` items preserving staged files and draft text, item removal, and sequential batch submission

**Checkpoint**: US1 independently complete — MVP multi-file batch sending and in-memory thumbnail preview fully functional and tested.

---

## Phase 4: User Story 2 - Shared Files & Shared Links in Vault Inspector (Priority: P1)

**Goal**: Extend Vault Inspector with locally indexed, zero-knowledge `Shared Files` and `Shared Links` tabs spanning full decrypted conversation history (`1,000+` messages in `<1 s`) with verified Save, executable safety confirmation, safe external link opening, and Jump-to-Message.

**Independent Test**: Populate a conversation with `>60` messages including a PDF, an executable script (`.ps1`), 2 messages containing `https://` URLs, 1 image, and 1 removed message containing a link; open Vault Inspector and verify `Media` lists the image, `Files` lists the PDF and script (Save + executable warning), and `Links` lists both active URLs with Jump-to-Message while excluding the removed message and sending zero plaintext filenames or URLs to Supabase.

### Tests for User Story 2 (Security Gate — Constitution Principle V) ⚠️

- [X] T017 [P] [US2] Write Rust security and integration tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `conversation_list_shared_items_core` hydrates `>60` historical messages into RAM `SearchIndex`, returns reverse-chronological `media`, `files` (with `is_executable` flag), and `links` (`http://`/`https://` only; rejects `javascript:`, `file:`, `data:`), excludes `is_removed` and `VerificationFailed` messages immediately, updates on message edit, denies non-members (`FORBIDDEN`) and locked sessions (`SESSION_LOCKED`), and clears completely on Quick Lock and Sign Out

### Implementation for User Story 2

- [X] T018 [US2] Extend `IndexedMessage` and `SearchIndex` in `src-tauri/src/state/search_index.rs` with `attachment_kind: Option<AttachmentKind>`, `attachment_mime_type: Option<String>`, `attachment_size_bytes: Option<u64>`, `attachment_is_executable: bool`, `extracted_urls: Vec<Zeroizing<String>>` (parsed via pure `http://`/`https://` URL scanner trimming trailing punctuation/unmatched brackets), and `list_shared_items(conversation_id: Uuid)` returning reverse-chronological `media`, `files`, and `links`
- [X] T019 [US2] Implement `conversation_list_shared_items` in `src-tauri/src/commands/messages/search.rs` (checking `ensure_active_session` + active conversation membership, hydrating unsynced pages via `hydrate_conversation_for_search` up to 25 pages while populating `MediaDescriptorCache` for attachments, and reading from `state.search_index`) and register `commands::messages::conversation_list_shared_items` in `src-tauri/src/lib.rs`
- [X] T020 [US2] Add `conversationListSharedItems(conversationId)` in `src/lib/tauri-client.ts` and extend `src/components/chat/VaultInspector.tsx` with segmented `Media | Files | Links` tabs: `Files` renders filename, extension badge, size, sender, date, and explicit Save calling `tauriClient.messageSaveAttachment` with inline executable confirmation when `is_executable === true` (never auto-opening); `Links` renders validated `http(s)` external links (`target="_blank" rel="noopener noreferrer"`), sender, date, and Jump-to-Message button calling `onJumpToMessage`; live-syncs when `messages` updates or removes items
- [X] T021 [P] [US2] Add Vitest tests in `src/components/chat/VaultInspector.test.tsx` verifying `Media`, `Files` (Save + executable safety confirmation), and `Links` (open + Jump-to-Message) tabs and immediate exclusion of removed/unverified entries

**Checkpoint**: US2 independently complete — zero-knowledge full-history Shared Files and Shared Links work inside Vault Inspector.

---

## Phase 5: User Story 3 - Availability Status & Short Status Note (Priority: P1)

**Goal**: Let users set `Available`, `Busy`, `Do Not Disturb`, or `Away` with an optional 0–60 character status note propagated live to peers over `presence:global`, persisting across reconnects, switching to `Away` (note hidden) while Quick-Locked, clearing on sign-out, and suppressing all notifications, toasts, and chimes while `Do Not Disturb` is active.

**Independent Test**: Switch to `Do Not Disturb` with note `"Deep work"` in `UserStatusDock`; verify peer sees red DND badge + note within 2 s in sidebar, chat header, and member list; send an incoming message and group `@all` while unfocused and verify 0 OS toasts, 0 in-app toasts, and 0 sound chimes fire while unread count increments; Quick-Lock to verify peer sees `Away` with note hidden; unlock to confirm DND restores; sign out to verify peer sees `Offline`.

### Tests for User Story 3 (Security Gate — Constitution Principle V) ⚠️

- [X] T022 [P] [US3] Write Rust unit and security tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `presence_set_status_core` rejects `AvailabilityStatus::Offline` (`INVALID_AVAILABILITY`), rejects status notes `> 60` Unicode scalar chars (`INVALID_STATUS_NOTE`), strips control/newline characters, rejects locked sessions (`SESSION_LOCKED`), `should_notify_for_message` returns `false` when `is_dnd == true` regardless of `All`/`MentionsOnly`/`@all`, Quick Lock sets broadcast presence to `Away` with `status_note = None` without overwriting saved session availability, Unlock restores saved availability/note, and Sign Out clears presence

### Implementation for User Story 3

- [X] T023 [US3] Upgrade `RealtimeManager` in `src-tauri/src/supabase/realtime.rs` from `HashSet<Uuid>` to `HashMap<Uuid, PresenceState>` (`status: AvailabilityStatus`, `status_note: Option<String>`), add `local_presence` and `locked_away: AtomicBool`, keep `"status": "online"` alongside `"availability"` and `"status_note"` in `presence` `track` frames, re-announce active presence automatically on WebSocket reconnect, parse `metas[0].availability` (defaulting legacy `"online"` to `Available`) and sanitized `<= 60`-char `status_note` on `presence_state`/`presence_diff`, and add `set_local_presence` / `set_locked_away` / `presence_map` methods
- [X] T024 [US3] Implement `presence_set_status` command in `src-tauri/src/commands/realtime.rs` (register in `src-tauri/src/lib.rs`), include `presence_by_user` alongside `online_user_ids` in `realtime:presence_changed`, add `is_dnd: bool` parameter to `should_notify_for_message` in `src-tauri/src/commands/preferences.rs` and enforce DND suppression in `src-tauri/src/commands/realtime.rs`, hook `set_locked_away(true/false)` and initial presence hydration in `src-tauri/src/commands/auth.rs`, and populate live `availability`/`status_note` on `ContactDto` (`src-tauri/src/commands/contacts.rs`) and `ConversationMemberDto` (`src-tauri/src/commands/conversations.rs`)
- [X] T025 [P] [US3] Add `presenceSetStatus(availability, statusNote)` and update `onPresenceChanged` payload typing (`online_user_ids` + `presence_by_user`) in `src/lib/tauri-client.ts`; add `getPresenceMeta(availability)` color/label helper and `myAvailability?: AvailabilityStatus` DND suppression check to `shouldShowMessageNotificationToast` in `src/lib/conversations.ts`
- [X] T026 [US3] Add status picker popover (`Available`, `Busy`, `Do Not Disturb`, `Away`, 60-char note input, clear button, and `"Visible to contacts & group members"` helper) in `src/components/layout/UserStatusDock.tsx`; display availability colors, labels, and status notes in `src/components/layout/Sidebar.tsx`, `src/components/chat/ChatHeader.tsx`, and `src/components/chat/VaultInspector.tsx`; wire `presenceByUser`, `myAvailability`, `myStatusNote`, and DND toast/chime suppression in `src/hooks/useRealtimeEvents.ts` and `src/App.tsx`
- [X] T027 [P] [US3] Add Vitest tests in `src/lib/ui-polish.test.ts` and `src/components/chat/ChatHeader.test.tsx` verifying DND suppresses in-app toasts/sounds, `Offline` fallback when disconnected, and peer availability + status note display

**Checkpoint**: US3 independently complete — live availability status, status notes, Quick-Lock `Away`, and full DND silence work end-to-end.

---

## Phase 6: User Story 4 - Reaction Details ("Who Reacted") & Offline Emoji Search (Priority: P1)

**Goal**: Show display names of everyone who reacted with each emoji on hover/focus (`"You"` for current user) without extra server lookups, and replace the 20-emoji cap with a bundled ~240-emoji offline categorized & keyword-searchable picker shared by composer and message reactions with full E2EE fail-closed validation.

**Independent Test**: Have two group members react with one emoji and a third with another; hover/focus each pill to confirm `"You"` and peer display names appear with zero network calls; open both composer and message reaction pickers, search `"rocket"` and `"heart"`, verify `<100 ms` offline filtering with zero network requests, and apply a searched catalog emoji as an encrypted/signed reaction.

### Tests for User Story 4 (Security Gate — Constitution Principle V) ⚠️

- [X] T028 [P] [US4] Write Rust cryptographic and security tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying reactions using expanded catalog emojis encrypt/sign/verify roundtrip, non-catalog strings / multi-emoji concatenations / control chars / tampered ciphertext are rejected fail-closed (`INVALID_REACTION` / `VerificationFailed`), max 20 distinct emojis per message limit remains enforced, and `hydrate_reactions_for_messages` populates accurate verified `reactors` (`user_id`, `display_name`)

### Implementation for User Story 4

- [X] T029 [P] [US4] Create `src-tauri/src/crypto/emoji_catalog.rs` (exported in `src-tauri/src/crypto/mod.rs`) containing `REACTION_EMOJI_CATALOG` (~240 curated single emojis across 8 categories, strict superset of the original 20 `CURATED_REACTION_EMOJIS`) and `is_valid_reaction_emoji(emoji: &str) -> bool` backed by `OnceLock<HashSet<&'static str>>`, and update `validate_reaction_emojis` in `src-tauri/src/crypto/aead.rs` to validate against `is_valid_reaction_emoji`
- [X] T030 [US4] Update `hydrate_reactions_for_messages` and `message_toggle_reaction_core` in `src-tauri/src/commands/messages/reactions.rs` to validate emojis via `is_valid_reaction_emoji`, populate deduplicated `ReactionSummaryDto.reactors` (`ReactionReactorDto { user_id, display_name }`, placing current user first then alphabetical) from already-fetched profiles with zero extra queries, and order summary pills deterministically by catalog index
- [X] T031 [P] [US4] Create bundled offline catalog in `src/lib/emoji-catalog.ts` (~240 entries matching `REACTION_EMOJI_CATALOG` 1:1 with `emoji`, `name`, `category`, `keywords` across `Smileys`, `Gestures`, `Hearts & Symbols`, `Celebration`, `Work & Tech`, `Objects`, `Nature`, `Food & Travel`, plus pure `searchEmojiCatalog(query, category?)`) and update `src/lib/reactions.ts` with `formatReactionTooltip(reactors, currentUserId)`
- [X] T032 [US4] Create reusable `src/components/common/EmojiPickerPopover.tsx` (auto-focused search box, Recent emojis row via `loadRecentEmojis`/`saveRecentEmojis`, category filter tabs, keyboard Escape close, zero network requests) and wire it into both `src/components/chat/MessageComposer.tsx` and `src/components/chat/MessageBubble.tsx` (alongside the 7 quick reactions), adding an accessible hover/focus `"Who Reacted"` tooltip/popover showing `"You"` and reactor display names on reaction pills in `src/components/chat/MessageBubble.tsx`
- [X] T033 [P] [US4] Add Vitest tests in `src/lib/ui-polish.test.ts` verifying instant offline search (`"rocket"`, `"heart"`), category filtering, recent emoji ordering, and `formatReactionTooltip` formatting `"You"` first

**Checkpoint**: US4 independently complete — instant offline emoji search and zero-query reaction attribution work across composer and messages.

---

## Phase 7: User Story 5 - Saved Messages / Bookmarks (Priority: P1)

**Goal**: Allow bookmarking/unbookmarking any verified, non-removed message across DM and group chats into Windows DPAPI-protected local storage, displaying all bookmarks newest-saved first in a sidebar `Saved` view with Jump-to-Message and Unsave, reflecting edits, auto-pruning removed/unverified/departed-group entries, concealing while Quick-Locked, and purging on Sign Out.

**Independent Test**: Bookmark 1 DM message and 1 group file message; open sidebar `Saved` tab and confirm both appear with conversation title, sender, preview, and timestamp; click `Jump` to navigate directly to the message; edit the first message and confirm preview updates; remove the second or leave group and confirm automatic removal; Quick-Lock to verify concealment + `SESSION_LOCKED`; Sign Out to verify complete local purge.

### Tests for User Story 5 (Security Gate — Constitution Principle V) ⚠️

- [X] T034 [P] [US5] Write Rust DPAPI and adversarial tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `bookmark_toggle_core` seals bookmarks in `session.dpapi`, rejects removed (`MESSAGE_REMOVED`), unverified (`VERIFICATION_FAILED`), and non-member (`FORBIDDEN`) messages, enforces max `500` bookmark cap, `bookmark_list_core` reflects edited text, automatically prunes removed/unverified/departed-group entries, fails closed with `SESSION_LOCKED` while Quick-Locked, `SessionRestoreDto` returns empty `bookmarked_message_ids` while locked, and `auth_logout_core` purges all bookmarks completely

### Implementation for User Story 5

- [X] T035 [US5] Create `src-tauri/src/commands/messages/bookmarks.rs` (exported in `src-tauri/src/commands/messages/mod.rs`, registered in `src-tauri/src/lib.rs`) implementing `bookmark_toggle` (active membership + cryptographic verification of target message, max `500` entries in `DpapiProtectedSession.saved_bookmarks`) and `bookmark_list` (verifies active conversations + batch `get_messages_by_ids` live verification/edit refresh/pruning, falling back to DPAPI snapshots only on transient `NETWORK_ERROR`, sorted `saved_at DESC`); prune matching bookmarks on `message_remove_core` (`src-tauri/src/commands/messages/mod.rs`), realtime removal (`src-tauri/src/commands/realtime.rs`), and `purge_local_conversation_state` (`src-tauri/src/commands/conversations.rs`)
- [X] T036 [P] [US5] Add `bookmarkToggle(conversationId, messageId)` and `bookmarkList()` wrappers in `src/lib/tauri-client.ts`
- [X] T037 [US5] Expand `SidebarTab` in `src/components/layout/Sidebar.tsx` to `"conversations" | "contacts" | "saved"` (3-tab `tablist` with keyboard navigation and `Saved` panel showing conversation title, sender, text/attachment preview, saved timestamp, `Jump`, and `Unsave`), add `Save`/`Unsave` hover action, context menu item, and saved badge in `src/components/chat/MessageBubble.tsx` and `src/components/chat/MessageTimeline.tsx`, and wire bookmark hydration, Jump-to-Message, and `purgeSessionUiState()` clearing in `src/App.tsx`
- [X] T038 [P] [US5] Add Vitest tests in `src/components/layout/Sidebar.test.tsx` verifying the `Saved` tab list rendering, `Jump` and `Unsave` callbacks, empty state, and 3-tab `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation

**Checkpoint**: US5 independently complete — Windows DPAPI-protected bookmarks work end-to-end with strict Quick-Lock concealment and Sign-Out purge.

---

## Phase 8: User Story 6 - Chat Archiving, Timed Mute & Sidebar Filters (Priority: P2)

**Goal**: Support archiving/unarchiving conversations (auto-unarchiving unmuted chats on incoming verified messages while keeping muted archived chats archived), timed mutes (`1 hour`, `8 hours`, `24 hours`, or `Indefinitely`) restoring the previous alert mode (`All` or `Mentions Only`) on expiry even across restarts, and sidebar filter pills (`All`, `Unread`, `Groups`, `Archived`).

**Independent Test**: Archive an unmuted chat and verify it moves from `All` to `Archived`; send a peer message and confirm auto-unarchive back to `All`; snooze a group for `1 hour` and confirm notifications stay silent until expiry and automatically restore prior alert mode (including after app restart); archive a muted chat and verify incoming messages keep it archived; verify `All`, `Unread`, `Groups`, and `Archived` filter pills preserve pinned ordering.

### Tests for User Story 6 (Security Gate — Constitution Principle V) ⚠️

- [X] T039 [P] [US6] Write Rust unit and integration tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `resolve_effective_alert_mode` returns `Muted` while `now < muted_until` and restores `previous_mode` (`All` or `MentionsOnly`) once `now >= muted_until`, `preferences_update_core` rejects `previous_mode == Muted` (`INVALID_PREFERENCE`), `auth_restore_session_state_core` immediately restores expired timed mutes after simulated app close, `compute_total_unread` honors timed mutes, and incoming verified messages auto-unarchive unmuted archived chats while leaving muted archived chats archived

### Implementation for User Story 6

- [X] T040 [US6] Implement `resolve_effective_alert_mode`, `reconcile_expired_timed_mutes`, and extended `preferences_update_core` (`archived_conversation_ids`, `timed_mutes` validating `previous_mode != Muted`) in `src-tauri/src/commands/preferences.rs`; wire timed mute resolution into `compute_total_unread` (`src-tauri/src/commands/mod.rs`), session restore/login/unlock (`src-tauri/src/commands/auth.rs`), incoming message notification + unmuted auto-unarchive (`src-tauri/src/commands/realtime.rs`), and the existing 2-second Tokio timer in `src-tauri/src/lib.rs` emitting `preferences:conversation_organization_updated` and refreshing the taskbar badge on expiry
- [X] T041 [P] [US6] Extend `preferencesUpdate` (`archivedConversationIds`, `timedMutes`) and add `onConversationOrganizationUpdated` listener in `src/lib/tauri-client.ts`
- [X] T042 [P] [US6] Add `SidebarConversationFilter` (`"all" | "unread" | "groups" | "archived"`), `filterConversationsByTab` (excluding archived from `all`/`unread`/`groups`, preserving pinned ordering), `formatTimedMuteRemaining(mutedUntil, now)`, and `buildTimedMuteEntry(durationHours, currentMode)` in `src/lib/conversations.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T043 [US6] Replace the single `Unread only` toggle in `src/components/layout/Sidebar.tsx` with `All | Unread | Groups | Archived` filter pills (with unread and archived counts) plus `Archive`/`Unarchive` and timed mute (`Mute for 1 hour`, `Mute for 8 hours`, `Mute for 24 hours`, `Mute indefinitely`) actions in the conversation context menu; add timed mute controls and remaining duration display in `src/components/chat/VaultInspector.tsx`; wire state, auto-unarchive, and `onConversationOrganizationUpdated` in `src/hooks/useRealtimeEvents.ts` and `src/App.tsx`
- [X] T044 [P] [US6] Add Vitest tests in `src/components/layout/Sidebar.test.tsx` and `src/lib/ui-polish.test.ts` verifying `All`/`Unread`/`Groups`/`Archived` filtering, pinned chat ordering, timed mute duration labels, and unmuted auto-unarchive vs muted archived retention

**Checkpoint**: US6 independently complete — archiving, timed mute auto-restoration, and 4-way sidebar filtering work across restarts.

---

## Phase 9: User Story 7 - Launch at Windows Startup (Minimized to Tray) (Priority: P2)

**Goal**: Provide an opt-in (`Off` by default) Settings toggle managing a per-user `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` entry (zero admin elevation) that starts Bloop with `--startup-minimized` directly into the system tray while honoring session lock, tray icon, unread badge, and focus-loss privacy rules.

**Independent Test**: Toggle `"Start Bloop when Windows signs in"` ON in Settings without any UAC prompt; confirm HKCU Run registry entry points to current executable with `--startup-minimized`; launch with `--startup-minimized` and confirm window stays hidden in system tray until clicked open; toggle OFF and confirm entry is deleted cleanly.

### Tests for User Story 7 (Security Gate — Constitution Principle V) ⚠️

- [X] T045 [P] [US7] Write Rust unit and Windows platform tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `startup_value_name(profile_override)` profile isolation (`"Bloop"` default, `"Bloop_<safe>"` with profile), `format_startup_command(exe_path)` quoting + `--startup-minimized`, `should_start_minimized(args)` detection, non-admin HKCU test-value write/read/delete roundtrip on `#[cfg(windows)]`, and graceful `STARTUP_REGISTRY_ERROR` rollback leaving `launch_at_startup` unchanged on write failure

### Implementation for User Story 7

- [X] T046 [US7] Create `src-tauri/src/platform/startup.rs` (exported in `src-tauri/src/platform/mod.rs`) implementing `#[cfg(windows)]` `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` `set_launch_at_startup(enabled, profile_override)` and `is_launch_at_startup_enabled(profile_override)` using `windows::Win32::System::Registry` (always refreshing to `std::env::current_exe()` when enabling, returning `PlatformError::StartupRegistryError` on failure), wire `launch_at_startup` sync before persisting `preferences.json` in `src-tauri/src/commands/preferences.rs`, and gate initial `window.show()`/`window.set_focus()` on `!should_start_minimized(std::env::args())` inside `setup` in `src-tauri/src/lib.rs`
- [X] T047 [US7] Extend `preferencesUpdate` (`launchAtStartup`) in `src/lib/tauri-client.ts` and add the `"Start Bloop when Windows signs in"` toggle (off by default, surfacing inline error if OS registry write fails) in `src/components/modals/ProfileModal.tsx` and `src/App.tsx`
- [X] T048 [P] [US7] Add Vitest tests in `src/lib/ui-polish.test.ts` verifying default `launch_at_startup: false` preference handling and non-crashing error feedback when toggling startup fails

**Checkpoint**: US7 independently complete — non-admin per-user Windows startup minimized to tray works cleanly.

---

## Phase 10: User Story 8 - Read-Receipt & Typing Privacy Toggles & Group `@all` Mention (Priority: P2)

**Goal**: Provide independent Settings toggles (`On` by default) to suppress outgoing read receipts (preserving accurate local unread tracking via DPAPI `local_read_watermarks`) and outgoing typing indicators, and add group-only `@all` mention autocomplete, message highlighting, and `Mentions Only` alerting.

**Independent Test**: Turn off `"Send read receipts"` and `"Show typing indicators"` in Settings; read messages and type in composer and confirm peer receives zero seen receipts and zero typing indicators while local unread count clears and stays accurate across restart and new messages; in a group where Member B uses `Mentions Only`, have Member A autocomplete `@all` and send `"@all deployment starting"`, confirming Member B sees the highlight and receives an alert unless `Muted`, `DND`, or Quick-Locked.

### Tests for User Story 8 (Security Gate — Constitution Principle V) ⚠️

- [X] T049 [P] [US8] Write Rust security and integration tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying `send_read_receipts = false` inserts `0` rows in `message_reads` during `message_mark_seen_core` and `conversation_mark_all_read_core`, advances `local_read_watermarks` so unread count drops to `0` and increments accurately (`count_unread_messages_after`) on subsequent incoming messages, `show_typing_indicators = false` skips broadcasting typing frames, and `message_mentions_user_or_all` matches whole-token `@all` (case-insensitive) only when `is_group == true`, triggering `MentionsOnly` alerts only when unlocked and not `Muted`/`Dnd`

### Implementation for User Story 8

- [X] T050 [US8] Implement `count_unread_messages_after(access_token, conversation_id, user_id, created_at, message_id)` (`HEAD /rest/v1/messages` with `Prefer: count=exact` parsing `Content-Range` + `LocalLoopbackStore` parity) in `src-tauri/src/supabase/postgrest/messages.rs`; enforce `send_read_receipts` (`local_read_watermarks` update without calling `rpc_mark_conversation_read_up_to` or `rpc_mark_all_conversations_read`) and `show_typing_indicators` (early `Ok(())` before `broadcast_typing`) in `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/conversations.rs`, `src-tauri/src/commands/mod.rs`, and `src-tauri/src/commands/preferences.rs`
- [X] T051 [US8] Add `message_mentions_user_or_all(text: Option<&str>, username: &str, is_group: bool) -> bool` in `src-tauri/src/commands/preferences.rs` and update `src-tauri/src/commands/realtime.rs` to resolve `conv.is_group` (only for unlocked `MentionsOnly` conversations) when evaluating qualifying alerts while keeping Quick-Locked `MentionsOnly` strictly silent
- [X] T052 [P] [US8] Add `messageMentionsAll(text)` and `messageMentionsViewer(text, username, isGroup)` in `src/lib/formatting.ts`, inject synthetic `@all` (`user_id: "__all__"`, `username: "all"`, `display_name: "Everyone (all members)"`) when `includeAll = true` in `filterMentionCandidates` in `src/lib/composer.ts`, and update `shouldShowMessageNotificationToast` in `src/lib/conversations.ts` to evaluate `messageMentionsViewer` with `isGroup`
- [X] T053 [US8] Extend `preferencesUpdate` (`sendReadReceipts`, `showTypingIndicators`) in `src/lib/tauri-client.ts`; add `"Send read receipts"` and `"Show typing indicators"` switches in `src/components/modals/ProfileModal.tsx` and skip outgoing typing invocations in `src/App.tsx` when disabled; enable `@all` autocomplete option in `src/components/chat/MessageComposer.tsx` and `@all` highlight badge (`"Mentioned everyone"`) for group recipients in `src/components/chat/MessageBubble.tsx` and `src/components/chat/MessageTimeline.tsx`
- [X] T054 [P] [US8] Add Vitest tests in `src/lib/formatting.test.ts` and `src/components/chat/MessageComposer.test.tsx` verifying whole-token `@all` matching, non-matching substrings (`@allow`, `email@all.com`), group-only `@all` autocomplete, and `Mentions Only` toast gating vs `Muted`/`DND`

**Checkpoint**: US8 independently complete — privacy toggles suppress outgoing receipts/typing with intact local unread tracking, and group `@all` works end-to-end.

---

## Phase 11: User Story 9 - Lightbox Gallery Navigation (Priority: P2)

**Goal**: Provide unified full-screen lightbox gallery navigation across all verified inline images and videos in the active conversation from both timeline and Vault Inspector, with Previous/Next buttons, `ArrowLeft`/`ArrowRight` shortcuts, `N / Total` counter, automatic zoom reset, active-item Copy/Save, and graceful handling of live media removals.

**Independent Test**: Open a conversation with 5 verified images/videos; click the 3rd item from either timeline or Vault Inspector; verify `3 / 5` counter and Previous/Next controls; zoom in and press `ArrowRight` to confirm zoom resets to `100%` and Copy/Save target item #4; verify boundary disables at `1 / 5` and `5 / 5`; remove active item live and verify lightbox advances cleanly or closes when empty.

### Implementation for User Story 9

- [X] T055 [P] [US9] Add pure gallery helpers `ConversationMediaGalleryItem`, `buildConversationMediaGallery(messages, sharedMedia)` (deduplicated chronological list of verified, non-removed inline `image`/`video` items), `resolveLightboxStepIndex(currentIndex, total, direction)` (clamped, no wrap), and `reconcileLightboxAfterRemoval(items, activeMessageId, previousIndex)` in `src/lib/timeline.ts` and re-export from `src/lib/ui-polish.ts`
- [X] T056 [US9] Add unified conversation-scoped `MediaLightbox` component in `src/components/chat/MediaViewer.tsx` supporting both images (zoom controls, double-click/wheel zoom, Copy Image, Save) and videos (`<video controls>`, Save), `N / Total` position indicator, Previous/Next buttons disabled at boundaries, `ArrowLeft`/`ArrowRight` keyboard navigation (ignoring Ctrl/Meta), zoom + error state reset on `activeItem.messageId` change, and optional `onOpenLightbox?: (messageId: string) => void` prop on `MediaViewer` (preserving standalone fallback for existing tests)
- [X] T057 [US9] Wire single `lightboxMessageId` state and merged timeline + Vault Inspector hydrated `sharedMedia` gallery across `src/App.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/components/chat/MessageBubble.tsx`, and `src/components/chat/VaultInspector.tsx` (removing VaultInspector's duplicate modal wrapper so both entry points share identical gallery navigation and live removal reconciliation)
- [X] T058 [P] [US9] Add Vitest tests in `src/components/chat/MediaViewer.test.tsx` verifying `3 / 5` position counter, Previous/Next buttons, `ArrowLeft`/`ArrowRight` navigation, zoom reset to `100%` on step, active-item Copy/Save invocation, boundary disabled states, video slide controls, and active-item removal reconciliation

**Checkpoint**: US9 independently complete — smooth gallery stepping works across all verified conversation images and videos.

---

## Phase 12: User Story 10 - Group Quick Polls (Priority: P2)

**Goal**: Allow group members to create end-to-end encrypted, signed quick polls (question 1–200 chars, 2–6 options of 1–80 chars, single-choice or multiple-choice), cast/change/retract encrypted signed votes with live tallies and voter attribution, and allow only the poll creator or group host to close voting fail-closed.

**Independent Test**: In a group chat, create a 3-option single-choice poll; confirm 0 plaintext bytes of question, options, or votes exist in storage; have two members vote, switch, and retract votes with live count/bar/voter updates; verify a non-creator non-host cannot close the poll (`FORBIDDEN`); have creator/host close the poll and confirm `Closed` state rejects subsequent votes fail-closed; verify removed members and tampered/DM polls fail closed.

### Tests for User Story 10 (Security Gate — Constitution Principle V) ⚠️

- [X] T059 [P] [US10] Write adversarial and integration Rust tests in `src-tauri/tests/daily_chat_essentials_security.rs` verifying zero plaintext question/options/votes in `LocalLoopbackStore` rows, `poll_create_core` rejects DM conversations (`FORBIDDEN`), invalid question lengths (`0`, `201`), invalid option counts (`1`, `7`), and blank/`>80`-char options, `poll_vote_core` supports single-choice replace/retract and multi-choice toggle while rejecting out-of-range indices, multi-indices on single-choice polls, tampered vote signatures, post-close votes/retractions (`POLL_CLOSED`), and removed-member votes after group key rotation, `poll_close_core` permits creator or group host and rejects other members (`FORBIDDEN`), tampered closure signatures fail closed, and `message_edit_core`/`message_forward_core` reject poll messages (`INVALID_STATE`)

### Implementation for User Story 10

- [X] T060 [US10] Add `PollDefinitionEnvelope` (`question` `1..=200` chars, `options` `2..=6` items each `1..=80` chars, `allow_multiple: bool`) as `#[serde(default, skip_serializing_if = "Option::is_none")] pub poll: Option<PollDefinitionEnvelope>` on `EncryptedMessageEnvelope`, plus `EncryptedPollVoteEnvelope`, `validate_poll_definition`, `validate_poll_vote_indices`, `encrypt_and_sign_poll_vote`, `verify_and_decrypt_poll_vote`, `sign_poll_close`, and `verify_poll_close` with domain-separated constants (`privatetalk-poll-vote-aead-v1`, `privatetalk-poll-vote-sig-v1`, `privatetalk-poll-close-v1`) in `src-tauri/src/crypto/aead.rs`
- [X] T061 [US10] Implement PostgREST CRUD and full `LocalLoopbackStore` parity for `list_poll_votes_for_messages`, `upsert_poll_vote`, `delete_poll_vote`, `list_poll_closures_for_messages`, `insert_poll_closure`, and `rpc_remove_sent_message` poll cleanup in `src-tauri/src/supabase/postgrest/messages.rs`; subscribe `poll_votes` and `poll_closures` in `src-tauri/src/supabase/realtime.rs`
- [X] T062 [US10] Create `src-tauri/src/commands/messages/polls.rs` (exported in `src-tauri/src/commands/messages/mod.rs`, registered in `src-tauri/src/lib.rs`) implementing `poll_create`, `poll_vote` (empty `option_indices` deletes vote row; rotates epoch via `ensure_group_rekeyed_for_send`), `poll_close` (verifying creator or group host + Ed25519 signature), and fail-closed `hydrate_polls_for_messages` (verifying active group membership, signature-before-AEAD, closure signature + authorization, and ignoring any vote with `updated_at > closure.closed_at`)
- [X] T063 [US10] Integrate poll hydration, DM-poll fail-closed rejection (`DecryptionStatus::VerificationFailed`), poll `message_edit_core`/`message_forward_core` rejection (`INVALID_STATE`), reply preview `"Poll: <question>"`, conversation `latest_preview` `"Poll: <question>"`, `SearchIndex` question indexing, and `realtime:poll_updated` event emission on `poll_votes`/`poll_closures` changes across `src-tauri/src/commands/messages/mod.rs`, `src-tauri/src/commands/conversations.rs`, `src-tauri/src/state/search_index.rs`, and `src-tauri/src/commands/realtime.rs`
- [X] T064 [P] [US10] Add `pollCreate`, `pollVote`, `pollClose`, and `onPollUpdated` wrappers in `src/lib/tauri-client.ts`; add poll preview formatting in `src/lib/conversations.ts` and `realtime:poll_updated` handler in `src/hooks/useRealtimeEvents.ts`
- [X] T065 [US10] Create `src/components/modals/PollCreatorModal.tsx` (question 1–200 chars, 2–6 dynamic option inputs 1–80 chars, Single/Multiple choice toggle), add group-only Poll button in `src/components/chat/MessageComposer.tsx`, render inline interactive `PollCard` (percentage bars, vote counts, voter lists marking current user `"You"`, `Close Poll` button for creator/host while open, `Closed` badge, hiding Edit/Forward on polls) in `src/components/chat/MessageBubble.tsx`, and wire handlers in `src/hooks/useConversationMessages.ts`, `src/components/chat/MessageTimeline.tsx`, and `src/App.tsx`
- [X] T066 [P] [US10] Add Vitest tests in `src/components/modals/PollCreatorModal.test.tsx` (and poll rendering checks in `src/components/chat/MessageTimeline.test.tsx`) covering question/option bounds validation, single vs multiple-choice voting interactions, percentage bars, voter attribution, and creator/host-only `Close Poll` button visibility

**Checkpoint**: US10 independently complete — zero-plaintext E2EE group quick polls work end-to-end with live tallies and fail-closed closing.

---

## Phase 13: Polish & Cross-Cutting Verification

**Purpose**: Contract documentation alignment, zero-leakage security audit, full automated verification, and end-to-end Windows desktop smoke validation.

- [X] T067 [P] Update repository master contracts (`specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`) and `AGENTS.md` with new commands, events, and `0010_group_polls.sql` per the repository Change Checklists
- [X] T068 [P] Audit all new `tracing` calls, `AppError`/`SupabaseError` messages, and `Drop` zeroization paths in `src-tauri/src/` to confirm zero leakage of plaintexts, URLs, bookmark previews, poll questions/options/votes, tokens, or private keys
- [X] T069 Run full verification suite (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and resolve any compiler warnings, strict TypeScript errors, or test failures
- [ ] T070 Execute manual two-profile Windows validation across all 10 scenarios in `specs/013-daily-chat-essentials/quickstart.md` (`PRIVATE_TALK_PROFILE=alice` and `PRIVATE_TALK_PROFILE=bob`)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately (`T001`–`T003`).
- **Phase 2 (Foundational)**: Depends on Phase 1; BLOCKS all user story phases (`T004`–`T009`).
- **Phases 3–7 (Tier 1 / Priority P1 — US1–US5)**: All depend on Phase 2 completion; largely independent of each other and can proceed in priority order or in parallel across different files.
- **Phases 8–12 (Tier 2 / Priority P2 — US6–US10)**: All depend on Phase 2 completion.
  - **US9 (Lightbox Gallery)** benefits from US2's `conversation_list_shared_items` (`sharedMedia`) for full-history media stepping, though it works standalone on loaded timeline `messages` if implemented earlier.
  - **US8 (`@all` Mention)** integrates cleanly with US3's `Dnd` suppression and US6's `resolve_effective_alert_mode` in `commands/preferences.rs` and `commands/realtime.rs`.
- **Phase 13 (Polish)**: Depends on all desired user stories being complete.

### Within Each User Story

1. Write Constitution Principle V security/adversarial tests FIRST (`[P]` tasks) and confirm they fail before implementation.
2. Implement Rust crypto / platform / Supabase / command handlers and register commands in `src-tauri/src/lib.rs`.
3. Implement TypeScript client wrappers (`src/lib/tauri-client.ts`) and pure helpers (`src/lib/*.ts`).
4. Wire React UI components and hooks (`src/components/**`, `src/hooks/**`, `src/App.tsx`).
5. Run targeted `cargo test` and `vitest` before moving to the next story checkpoint.

### Parallel Opportunities

- **Phase 1**: `T002` and `T003` run in parallel with `T001`.
- **Phase 2**: `T005`, `T006`, `T007`, and `T008` run in parallel once `T004` defines shared enums/structs (`AvailabilityStatus`, `TimedMuteEntry`).
- **Across User Stories**: After Phase 2, distinct backend/frontend owners can execute US1 (`outbox.rs` / `media.rs` / `MessageComposer.tsx`), US2 (`search_index.rs` / `search.rs` / `VaultInspector.tsx`), US3 (`realtime.rs` / `UserStatusDock.tsx`), US4 (`emoji_catalog.rs` / `reactions.rs` / `EmojiPickerPopover.tsx`), US5 (`bookmarks.rs` / `Sidebar.tsx`), US7 (`startup.rs` / `ProfileModal.tsx`), and US10 (`polls.rs` / `PollCreatorModal.tsx`) concurrently, coordinating shared registration edits in `src-tauri/src/lib.rs` and `src/App.tsx`.

---

## Parallel Example: User Story 1 (`US1`)

```powershell
# Launch US1 independent tracks concurrently after Phase 2:
# Track A (Rust security tests + WIC/preview backend):
#   T010: Write US1 security tests in src-tauri/tests/daily_chat_essentials_security.rs
#   T011: Add WIC thumbnail helper + attachment_stage_preview in src-tauri/src/platform/clipboard.rs & media.rs
# Track B (Frontend IPC client + pure multi-file staging helpers):
#   T013: Add pickAttachmentFiles, attachmentStagePreview, outboxEnqueueBatch in src/lib/tauri-client.ts
#   T014: Add multi-file staging & paste disambiguation helpers in src/lib/composer.ts
# Then converge on:
#   T012: outbox_enqueue_batch + lib.rs registration
#   T015: MessageComposer.tsx + useConversationMessages.ts integration
#   T016: MessageComposer.test.tsx verification
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete **Phase 1: Setup** (`T001`–`T003`) and **Phase 2: Foundational** (`T004`–`T009`).
2. Complete **Phase 3: User Story 1** (`T010`–`T016`) — Multi-File Attachment Queue & Pre-Send Image Preview.
3. **STOP and VALIDATE**: Run `npm run build`, `npm test`, and `cargo test --manifest-path src-tauri/Cargo.toml`, and verify Scenario 1 in `quickstart.md`.

### Incremental Delivery

1. **Foundation** (Phases 1–2) → Compiles cleanly across Rust + TypeScript.
2. **Tier 1 / P1 Core Daily Usability** (Phases 3–7: US1 Multi-File → US2 Shared Files & Links → US3 Availability & DND → US4 Reaction Details & Offline Emoji Search → US5 Saved Bookmarks) → Validate at every story checkpoint.
3. **Tier 2 / P2 Power & Desktop Integration** (Phases 8–12: US6 Archive/Timed Mute/Filters → US7 Windows Startup Minimized → US8 Read-Receipt/Typing Toggles + `@all` → US9 Lightbox Gallery → US10 E2EE Group Quick Polls) → Validate at every story checkpoint.
4. **Polish & Security Sign-Off** (Phase 13) → Full automated gates + two-profile Windows manual smoke test.

---

## Notes

- Zero new Rust crates or npm packages are introduced; only `"Win32_System_Registry"` is added to the existing `windows = "0.58"` dependency.
- Keep all Win32 code guarded with `#[cfg(windows)]` so cross-platform unit tests and linters stay intact.
- Stage explicit feature files rather than `git add -A` when committing completed increments.
