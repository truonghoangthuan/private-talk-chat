# Tasks: Audit Remediation & Quality Hardening

**Input**: Design documents from `/specs/010-fix-audit-findings/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/tauri-ipc.md](./contracts/tauri-ipc.md), [contracts/supabase-schema-and-realtime.md](./contracts/supabase-schema-and-realtime.md), [quickstart.md](./quickstart.md)

**Tests**: Required by Constitution Principle V for authentication, Quick Lock, contact consent/blocking, read-watermark authorization, and UI/accessibility invariants. Write negative/adversarial tests alongside or before each story's implementation.

**Organization**: Tasks are grouped by user story (P1 → P2) to enable independent implementation and verification of each increment.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Maps task to user story (`[US1]`–`[US5]`)
- Exact repository-relative file paths included in every task

---

## Phase 1: Setup (Shared Schema & Store Infrastructure)

**Purpose**: Establish the additive SQL migration and in-memory loopback store primitives shared by US2, US3, and US4.

- [X] T001 Create migration `supabase/migrations/0007_audit_remediation.sql` adding `public.contact_requests` (`requester_id <> recipient_id`, PK `(requester_id, recipient_id)`, index `idx_contact_requests_recipient_created`, SELECT-only RLS `auth.uid() = requester_id OR auth.uid() = recipient_id`), `public.blocked_users` (`blocker_id <> blocked_id`, PK `(blocker_id, blocked_id)`, index `idx_blocked_users_blocked`, SELECT-only RLS `auth.uid() = blocker_id`), `public.is_blocked_between(uuid, uuid)`, updated `conversation_members_insert_contact_or_self` RLS policy, dropped `public.add_mutual_contact(text)`, `SECURITY DEFINER` RPCs (`send_contact_request`, `respond_contact_request`, `remove_contact`, `block_user`, `unblock_user`, updated `create_conversation_with_keys`, `mark_conversation_read_up_to`, `get_latest_messages_for_user`), `authenticated` grants, and idempotent `supabase_realtime` registration for `public.contact_requests`
- [X] T002 [P] Add `ContactRequestRow`, `BlockedUserRow`, and `LocalLoopbackStore` fields (`contact_requests`, `blocked_users`) in `src-tauri/src/supabase/mod.rs`

---

## Phase 2: Foundational (Blocking Shared Types & Error Hygiene)

**Purpose**: Shared DTOs and error/dead-code cleanup that unblock multiple user stories cleanly.

**⚠️ CRITICAL**: Complete before starting User Story phases.

- [X] T003 [P] Add `ContactRequestStatus` (`"pending" | "accepted"`), `ContactRequestResultDto`, `ContactRequestDto` (`direction: "incoming" | "outgoing"`), `BlockedUserDto`, and `ContactRequestsOverviewDto` in `src-tauri/src/commands/mod.rs` and mirror matching TypeScript interfaces in `src/lib/types.ts`
- [X] T004 [P] Replace ad-hoc error extraction with `extractErrorMessage` from `src/lib/tauri-client.ts` in `src/components/modals/AuthScreen.tsx`, `src/components/modals/ProfileModal.tsx`, `src/components/layout/Sidebar.tsx`, and `src/components/modals/GroupManageDrawer.tsx`, and delete dead no-op `onActivateMessagesTab` / `handleActivateMessagesTab` in `src/hooks/useConversationMessages.ts` and `src/App.tsx`

**Checkpoint**: Shared schema, DTOs, and error hygiene ready — user story phases can proceed.

---

## Phase 3: User Story 1 - Reliable Privacy, Session Lock & Notification Integrity (Priority: P1) 🎯 MVP

**Goal**: Deliver sealed desktop notifications while Quick-Locked, silence muted chats immediately after sign-in/restore/unlock, refresh expired JWTs and preserve `avatar_url` on unlock (including offline fallback), unify lock/logout UI purge, and remove stale startup version placeholder.

**Independent Test**: Quick-Lock and send messages in unmuted vs. muted chats to verify sealed notification vs. silence; sign out and back in with a muted chat to verify zero leaked notifications/badge counts; unlock after JWT expiry (and offline) to verify avatar visibility and live Realtime resumption; sign out/lock to verify full workspace purge and accurate installed version.

### Tests for User Story 1 ⚠️

- [X] T005 [P] [US1] Add Rust unit and negative security tests in `src-tauri/tests/quick_lock_and_privacy_tests.rs` verifying locked-session notification decision (unmuted -> sealed, muted -> suppressed, self-sender -> suppressed), expired JWT refresh during `auth_unlock_session_core`, offline unlock preserving resolved `avatar_url`, and revoked refresh token fail-closed session clearing
- [X] T006 [P] [US1] Add Vitest unit tests in `src/lib/ui-polish.test.ts` verifying per-user muted conversation reconciliation across sign-in, restore, and unlock states

### Implementation for User Story 1

- [X] T007 [US1] Update `cached_profile_dto` to resolve `avatar_url` via `resolve_avatar_url(&restored.avatar_path)`, update `auth_unlock_session_core` to refresh expiring/401 JWTs under `state.refresh_lock` (tolerating offline `NetworkError` with cached profile fallback and clearing session fail-closed on `AuthRejected`), and connect Realtime on `SessionRestoreStatus::Locked` in `src-tauri/src/commands/auth.rs`
- [X] T008 [US1] Add pure incoming notification policy helper, handle `messages` `INSERT` while `sess.is_locked` without calling `fetch_and_decrypt_single_message` or emitting `realtime:message_upsert` (dispatching sealed notification iff `sid != current_user`, unfocused/hidden, and `!muted_conversation_ids.contains(&cid)`), and allow Realtime `token_provider` to refresh JWTs while locked without unwrapping private keys in `src-tauri/src/commands/mod.rs`
- [X] T009 [US1] Sync per-user `mutedConversationIds` to Rust via `tauriClient.preferencesUpdate` immediately on login, register, restore, and unlock; unify `handleLockSession`, `onSessionLocked`, `LockScreen.onSignOut`, and `ProfileModal.onLogout` onto `purgeSessionUiState` (invoking `resetOnLogout` and clearing `lockedSession` / `pendingOpenConversationIdRef`); and replace stale `"0.4.4"` fallback with `__APP_VERSION__` in `src/App.tsx`

**Checkpoint**: User Story 1 is independently functional and verified.

---

## Phase 4: User Story 2 - Contact Consent, Removal & Blocking Controls (Priority: P1)

**Goal**: Require explicit recipient acceptance for new contacts, reconcile simultaneous requests, allow contact removal and user blocking/unblocking, and enforce blocks fail-closed across requests, DMs, and group additions while preserving existing accepted mutual contacts.

**Independent Test**: Send a contact request from User A to User B; confirm User A cannot start a DM or add User B to a group until User B accepts; test decline, simultaneous mutual requests, contact removal, block fail-closed across request/DM/group-add (preserving existing group epochs), and unblock without auto-re-adding.

### Tests for User Story 2 ⚠️

- [X] T010 [P] [US2] Create adversarial Rust security test suite in `src-tauri/tests/contacts_security_tests.rs` verifying pending request blocks DM/group creation, decline deletes request without mutual contact, simultaneous mutual requests reconcile cleanly into one accepted contact, remove severs mutual contact, block severs contact/requests and rejects re-request/DM/group-add fail-closed while preserving existing group epochs, and unblock does not auto-re-add
- [X] T011 [P] [US2] Add Vitest component tests in `src/components/layout/Sidebar.test.tsx` verifying incoming/outgoing pending request UI (Accept, Decline, Block), accepted contact removal/block actions, and Blocked Users unblock flow

### Implementation for User Story 2

- [X] T012 [US2] Implement `rpc_send_contact_request`, `rpc_respond_contact_request`, `rpc_remove_contact`, `rpc_block_user`, `rpc_unblock_user`, `list_contact_requests`, `list_blocked_users`, and fail-closed `is_blocked_between` checks in `create_conversation` and `add_group_member_with_keys` (both remote PostgREST and `LocalLoopbackStore`), removing legacy `rpc_add_mutual_contact` in `src-tauri/src/supabase/postgrest.rs`
- [X] T013 [P] [US2] Update Realtime `postgres_changes` join payload for `contacts` (`event: "*"`) and `contact_requests` (`event: "*"`) in `src-tauri/src/supabase/realtime.rs` and handle `"contacts" | "contact_requests"` in `src-tauri/src/commands/mod.rs`
- [X] T014 [US2] Update `contact_add_by_username` (returning `ContactRequestResultDto`) and implement `contact_list_requests`, `contact_respond_request`, `contact_remove`, `contact_block`, and `contact_unblock` in `src-tauri/src/commands/contacts.rs`; register the 5 new commands in `src-tauri/src/lib.rs`; and enforce accepted/non-blocked checks in `src-tauri/src/commands/conversations.rs`
- [X] T015 [US2] Update existing Rust test helpers that call `contact_add_by_username_core` to also accept the pending request in `src-tauri/tests/auth_refresh_tests.rs`, `src-tauri/tests/conversation_creation_tests.rs`, `src-tauri/tests/group_epoch_rotation_tests.rs`, `src-tauri/tests/quick_lock_and_privacy_tests.rs`, `src-tauri/tests/reactions_security_tests.rs`, and `src-tauri/tests/replies_and_pins_tests.rs`
- [X] T016 [P] [US2] Add `contactListRequests`, `contactRespondRequest`, `contactRemove`, `contactBlock`, `contactUnblock`, and updated `contactAddByUsername` typing in `src/lib/tauri-client.ts`, and update mock handlers and `__APP_VERSION__` in `e2e/mocks/tauri-core.ts`
- [X] T017 [US2] Wire `contactRequests` (`incoming`, `outgoing`, `blocked`) state and handlers in `src/App.tsx` and render Pending Requests (Accept/Decline/Block), Sent Requests, accepted contact actions (Remove/Block), and collapsible Blocked Users (Unblock) in `src/components/layout/Sidebar.tsx`

**Checkpoint**: User Stories 1 and 2 work independently with full fail-closed contact controls.

---

## Phase 5: User Story 3 - Accurate Connectivity, Unread Accounting & Group Action Reliability (Priority: P1)

**Goal**: Show honest offline messaging copy, clear arbitrary (>100) unread backlogs in a single server-side RPC, clear manual unread markers on every navigation path, and guard/surface errors cleanly in Group Settings.

**Independent Test**: Verify offline banner copy; mark a 250-unread conversation read in one operation; clear manual unread via `Alt+Up/Down`, `Alt+Shift+Up/Down`, Quick Switcher, and toast click; trigger failing add/remove/leave in Group Settings and switch conversations while open to confirm in-flight lock, error banner, and clean reset.

### Tests for User Story 3 ⚠️

- [X] T018 [P] [US3] Create Rust integration and negative tests in `src-tauri/tests/unread_and_batch_tests.rs` verifying `message_mark_seen_core` clears 250 unread messages to 0 in one call and fails closed when caller is not a member or `up_to_message_id` belongs to another conversation
- [X] T019 [P] [US3] Create Vitest component tests in `src/components/modals/GroupManageDrawer.test.tsx` verifying duplicate-click `busy` prevention, plain-text error banner on add/remove/leave failure, and form/error/confirm reset on `conversation.id` change

### Implementation for User Story 3

- [X] T020 [US3] Add `rpc_mark_conversation_read_up_to` (remote PostgREST + `LocalLoopbackStore` with member and same-conversation validation) in `src-tauri/src/supabase/postgrest.rs` and replace `message_mark_seen_core`'s 100-message download loop in `src-tauri/src/commands/messages.rs`
- [X] T021 [P] [US3] Update offline banner text to `"You’re offline. Messages can’t be sent until your connection is back."` and route `Alt+Up/Down`, `Alt+Shift+Up/Down`, `MessageToastStack.onOpenConversation`, and post-unlock pending conversation opens through `handleSelectConversation` / `handleSelectConversationRef.current` in `src/App.tsx`
- [X] T022 [P] [US3] Guard add-member, remove-member, and leave-group handlers with `busy` lock and `try/catch/finally` displaying `extractErrorMessage(err)` in the drawer banner, and reset local form/error/confirmation state via `useEffect` on `[conversation?.id, conversation?.name, mode]` in `src/components/modals/GroupManageDrawer.tsx`

**Checkpoint**: All P1 user stories (US1, US2, US3) are complete and independently testable.

---

## Phase 6: User Story 4 - Responsive Performance Across Large Workspaces & Groups (Priority: P2)

**Goal**: Consolidate sidebar preview fetches and group participant credential lookups into batched requests, maintain one source of truth for pinned conversation ordering, and keep 300+ message scrolling smooth.

**Independent Test**: Benchmark/test 50-conversation sidebar load and 50-member group create/remove/post-leave rekey with batched queries; pin a conversation in Sidebar and immediately verify identical ordering in Quick Switcher and `Alt+Up/Down`; load 300+ messages and verify smooth scrolling and jump-to-message accuracy.

### Tests for User Story 4

- [X] T023 [P] [US4] Extend `src-tauri/tests/unread_and_batch_tests.rs` with tests verifying `conversation_list_core` populates latest previews across 50 conversations via `rpc_get_latest_messages_for_user` and 50-member group creation, host removal, and post-leave rekey succeed with batched `get_profiles_cached`

### Implementation for User Story 4

- [X] T024 [US4] Implement `rpc_get_latest_messages_for_user` (remote PostgREST + `LocalLoopbackStore`) in `src-tauri/src/supabase/postgrest.rs`, replace the per-conversation `buffer_unordered(8)` preview loop in `conversation_list_core`, and replace serial `get_profile` loops in `conversation_create_group_core` and `rotate_epoch_and_remove` with `get_profiles_cached` in `src-tauri/src/commands/conversations.rs`
- [X] T025 [P] [US4] Replace the serial per-member `get_profile` loop in `ensure_group_rekeyed_for_send` with `get_profiles_cached` in `src-tauri/src/commands/messages.rs`
- [X] T026 [P] [US4] Lift `pinnedConversationIds` state (`pinnedConversationIdsRef` + `handleTogglePinnedConversation`) into `src/App.tsx` so Sidebar, Quick Switcher, and keyboard shortcuts read a single live source of truth, convert `src/components/layout/Sidebar.tsx` to accept `pinnedConversationIds` and `onTogglePinned`, and update `src/components/layout/Sidebar.test.tsx`
- [X] T027 [P] [US4] Add `.timeline-message-row { content-visibility: auto; contain-intrinsic-size: auto 72px; }` in `src/styles/globals.css` and apply it to message rows in `src/components/chat/MessageBubble.tsx` (preserving `id="msg-..."` jump-to-message behavior in `src/components/chat/MessageTimeline.tsx`)

**Checkpoint**: Workspace batching, pinned ordering sync, and 300+ message scroll responsiveness are verified.

---

## Phase 7: User Story 5 - Message Timeline, Inspector & Modal Ergonomics (Priority: P2)

**Goal**: Make the reaction picker non-shifting with outside-click/`Escape` dismissal, always show `"Edited"` in grouped bursts, enforce 12h/24h clock everywhere, allow expanding >12 shared media items, fix dialog accessibility and prevent global modal stacking, and surface pending group key rotation in Vault Inspector.

**Independent Test**: Open reaction picker and dismiss via outside click and `Escape` with zero vertical shift; edit first message of a 3-message burst and verify `"Edited"` appears; toggle 24h clock and check seen tooltips and pinned messages; load >12 verified attachments and click `"Show all"`; inspect Keyboard Shortcuts ARIA attributes and press `Ctrl+K` to confirm non-stacking; leave a group as another user and verify Vault Inspector shows pending key rotation.

### Tests for User Story 5

- [X] T028 [P] [US5] Add Vitest tests in `src/components/chat/MessageTimeline.test.tsx`, `src/components/chat/PinnedMessagesView.test.tsx`, `src/components/modals/KeyboardShortcutsModal.test.tsx`, and `src/components/chat/VaultInspector.test.tsx` covering reaction picker outside-click/`Escape` dismissal, `"Edited"` on grouped messages, 24h formatting in pinned messages and seen tooltips, shared media expand (>12), `KeyboardShortcutsModal` `role="dialog"` / `aria-modal` / `aria-labelledby`, and Vault Inspector pending rekey indicator

### Implementation for User Story 5

- [X] T029 [P] [US5] Add reusable `formatClockTime(isoString, use24Hour)` and `formatPinnedTimestamp(isoString, use24Hour)` helpers in `src/lib/formatting.ts`; update `src/components/chat/MessageBubble.tsx` to render the reaction picker as an `absolute z-30` popover with document `mousedown` outside-click and `Escape` dismissal, render `"Edited"` whenever `message.is_edited` regardless of `isGroupedWithNext`, and format seen-receipt tooltips with `use24Hour`
- [X] T030 [P] [US5] Add `use24Hour?: boolean` prop to `src/components/chat/PinnedMessagesView.tsx`; update `src/components/chat/VaultInspector.tsx` to accept and forward `use24Hour`, memoize `mediaMessages`, add a `"Show all (N)"` / `"Show less"` toggle when `mediaMessages.length > 12` (reset on `conversation.id` change), and display a subtle pending key-rotation indicator under Channel Safety Seal when `conversation.is_group && conversation.needs_rekey`
- [X] T031 [P] [US5] Add `useId()`, `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, and `type="button"` / `aria-label="Close keyboard shortcuts"` to `src/components/modals/KeyboardShortcutsModal.tsx`, and add `aria-modal="true"` to `src/components/modals/QuickSwitcherModal.tsx`
- [X] T032 [US5] Replace independent modal states (`profileOpen`, `shortcutsHelpOpen`, `quickSwitcherOpen`, `groupDrawerMode`) with single discriminated `activeModal: null | "profile" | "shortcuts" | "quick_switcher" | "group_create" | "group_manage"` state in `src/App.tsx` and pass `use24Hour` to `VaultInspector`

**Checkpoint**: All 5 user stories (16 FRs) are implemented and independently testable.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: Contract sync and full end-to-end build/test verification.

- [X] T033 [P] Update canonical root contract documents `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` to reflect migration `0007_audit_remediation.sql` and the 5 new contact commands
- [X] T034 Run `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run build`, and `npm test`, and validate all scenarios in `specs/010-fix-audit-findings/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)** → blocks **Phase 2 (Foundational)** and SQL-dependent stories (US2, US3, US4).
- **Phase 2 (Foundational)** → blocks all User Stories (Phase 3–7).
- **User Stories (Phase 3–7)**:
  - **US1 (P1)**: Independent after Phase 2.
  - **US2 (P1)**: Depends on Phase 1–2 (`0007` migration, `LocalLoopbackStore`, DTOs).
  - **US3 (P1)**: Backend (`T020`) depends on `T001`; frontend (`T021`, `T022`) independent after Phase 2.
  - **US4 (P2)**: Backend (`T024`, `T025`) depends on `T001`; frontend (`T026`, `T027`) independent after Phase 2 (`T026` touches `App.tsx` and `Sidebar.tsx`, sequence after US2's `Sidebar.tsx` edit).
  - **US5 (P2)**: Independent after Phase 2 (`T032` edits `App.tsx`, sequence cleanly with US1/US3/US4 `App.tsx` updates).
- **Phase 8 (Polish)**: Runs after all desired stories complete.

### Parallel Opportunities

- **Setup/Foundational**: `T002`, `T003`, `T004` run in parallel while `T001` is written.
- **Within US1**: `T005` + `T006` tests in parallel; `T007` + `T008` (Rust) in parallel with `T009` (React).
- **Within US2**: `T010` + `T011` tests in parallel; `T013` + `T016` in parallel once `T003` completes.
- **Within US3**: `T018` + `T019` tests in parallel; `T020` (Rust), `T021` (`App.tsx`), `T022` (`GroupManageDrawer.tsx`) all touch different files and run in parallel.
- **Within US4**: `T025` (`messages.rs`), `T026` (`App.tsx`/`Sidebar.tsx`), and `T027` (`globals.css`/`MessageBubble.tsx`) run in parallel alongside `T024`.
- **Within US5**: `T029`, `T030`, `T031` all touch disjoint files and run in parallel before `T032`.

---

## Implementation Strategy

1. **MVP Increment (Phase 1–3 / US1)**: Restores Quick-Lock sealed notifications, muted sync, post-lock JWT/avatar recovery, and unified session purge.
2. **P1 Security & Reliability Increment (Phase 4–5 / US2 + US3)**: Adds consent-based contacts/blocking, >100 unread single-RPC watermark, honest offline copy, manual unread consistency, and Group Settings error handling.
3. **P2 Scale & Polish Increment (Phase 6–8 / US4 + US5 + Polish)**: Eliminates N+1 sidebar/group fetches, unifies pinned ordering, adds smooth 300+ message scroll containment, finishes timeline/inspector/modal ergonomics, updates root contracts, and runs full verification gates.

---

## Phase 9: Convergence

- [X] T035 CRITICAL: Restrict `public.is_blocked_between(uuid, uuid)` in `supabase/migrations/0007_audit_remediation.sql` (or a follow-up migration) so `authenticated` callers can only query pairs involving `auth.uid()` (`auth.uid() = p_a OR auth.uid() = p_b`) instead of probing arbitrary user pairs per Constitution I (partial)
- [X] T036 Sync `mutedConversationIds` unconditionally (including when `localMuted` is empty `[]`) via `tauriClient.preferencesUpdate` on login and register in `src/App.tsx` so a prior account's muted list in Rust is cleared immediately per FR-002 (partial)
- [X] T037 Update stale legacy sections in `specs/001-private-talk-chat/contracts/tauri-ipc.md` (Section 2.2 `contact_add_by_username` return type and missing 5 new contact commands) and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` (§1.1 dropped `add_mutual_contact` and `create_conversation_with_keys` block check, §1.2 `contact_requests`/`blocked_users`/`conversation_members` RLS, §3.3 item 4) per T033 (contradicts)
- [X] T038 Expand Vitest coverage for `Sidebar.test.tsx` (render and click `Unblock` inside Blocked Users), `MessageTimeline.test.tsx` (reaction picker outside-click and `Escape` dismissal), `VaultInspector.test.tsx` (pending `needs_rekey` indicator), and `GroupManageDrawer.test.tsx` (interactive `busy` guard and `conversation.id` reset) per T011/T019/T028 (partial)
- [X] T039 Replace ad-hoc error extraction in `src/components/chat/MediaViewer.tsx` with `extractErrorMessage` from `src/lib/tauri-client.ts` per FR-015 (partial)
