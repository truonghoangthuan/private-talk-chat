# Tasks: Sealed Vault UI Redesign, Quality Fixes, and Tier 1 Messaging Upgrades

**Input**: Design documents from `/specs/009-sealed-vault-ux-overhaul/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`

**Tests**: Included where mandated by Constitution Principle V (adversarial Rust security tests for E2EE reactions, Quick Lock, and mute/privacy boundaries) and where existing Vitest component/logic suites are directly modified.

**Organization**: Tasks are grouped by user story (`US1`–`US5`) so each story can be implemented, tested, and delivered independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: Maps task to a user story (`US1`, `US2`, `US3`, `US4`, `US5`)
- Exact file paths are included in every task description.

---

## Phase 1: Setup (Shared Infrastructure & Zero-Flash Startup)

**Purpose**: Enable Tauri system tray feature (zero new crates), inject build-time version, and apply theme/zoom before first paint without relaxing CSP.

- [X] T001 Enable `features = ["tray-icon"]` on `tauri = "2"` in `src-tauri/Cargo.toml` (zero new external crates)
- [X] T002 [P] Inject `__APP_VERSION__` from `package.json` via Vite `define` in `vite.config.ts` and add `declare const __APP_VERSION__: string;` in `src/vite-env.d.ts`
- [X] T003 [P] Create synchronous pre-paint theme and root `fontSize` initializer in `public/theme-init.js`, remove hardcoded `class="dark"` and load `<script src="/theme-init.js"></script>` before stylesheets in `index.html`, and align pre-render sync in `src/main.tsx`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Database schema/RPC migration, extended DPAPI session + `preferences.json` persistence, shared Rust/TS DTOs, and session restore contract required by all user stories.

**⚠️ CRITICAL**: Complete this phase before starting User Stories `US1`–`US5`.

- [X] T004 Create `supabase/migrations/0006_reactions_and_bulk_read.sql` defining `public.message_reactions` (`conversation_id uuid`, `message_id uuid`, `user_id uuid`, `epoch integer CHECK (epoch >= 1)`, `nonce bytea CHECK (octet_length(nonce) = 12)`, `ciphertext bytea CHECK (octet_length(ciphertext) BETWEEN 18 AND 1024)`, `signature bytea CHECK (octet_length(signature) = 64)`, `updated_at timestamptz DEFAULT now()`, PK `(conversation_id, message_id, user_id)`, index `idx_message_reactions_conv_msg`), RLS policies (`SELECT`/`INSERT`/`UPDATE`/`DELETE` enforcing `is_conversation_member`, `NOT needs_rekey`, `NOT is_removed`), `supabase_realtime` publication membership, `SECURITY DEFINER` RPC `public.mark_all_conversations_read()`, and updated `public.remove_sent_message(msg_id)` deleting matching `public.message_reactions` rows
- [X] T005 [P] Extend `DpapiProtectedSession` in `src-tauri/src/platform/dpapi.rs` with `#[serde(default)]` fields (`is_locked: bool`, `wrapped_priv_keys: Option<Vec<u8>>`, `kdf_salt: Option<Vec<u8>>`, `muted_conversation_ids: Vec<Uuid>`) and add atomic `preferences.json` (`notification_privacy: "sealed" | "sender_only" | "full_preview"` default `"sealed"`, `close_to_tray: bool` default `true`) in `src-tauri/src/platform/preferences.rs` exported from `src-tauri/src/platform/mod.rs`
- [X] T006 [P] Extend `AppState` in `src-tauri/src/state/mod.rs` with `DesktopPreferences`, `quitting: AtomicBool`, and bounded 64-entry toast-ID-to-`Uuid` map; add `ReactionSummaryDto`, `SessionRestoreDto`, and `DesktopPreferencesDto` in `src-tauri/src/commands/mod.rs`
- [X] T007 [P] Add `ReactionSummaryDto`, `MessageDto.reactions`, `SessionRestoreDto`, `DesktopPreferencesDto`, and `NotificationPrivacyMode` in `src/lib/types.ts`; create curated 20-emoji allowlist (`["👍", "👎", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥", "👀", "🙏", "✨", "💯", "🚀", "👏", "🤔", "🫡", "✅", "❓", "💙"]`) in `src/lib/reactions.ts`; add IPC wrappers and event listeners (`authLockSession`, `authUnlockSession`, `avatarPreviewFile`, `preferencesGet`, `preferencesUpdate`, `conversationMarkAllRead`, `messageToggleReaction`, `realtime:reactions_changed`, `session:locked`, `notification:open_conversation`) in `src/lib/tauri-client.ts`
- [X] T008 Update login/register persistence in `src-tauri/src/commands/auth.rs` to save `wrapped_priv_keys` (92-byte bundle) and `kdf_salt` (16-byte salt) into `DpapiProtectedSession`, and update `auth_restore_session` to return `SessionRestoreDto` (`"unauthenticated" | "locked" | "unlocked"`, `profile`, `locked_username`, `locked_display_name`, `muted_conversation_ids`)

**Checkpoint**: Foundation ready — user stories can now proceed sequentially in priority order or in parallel.

---

## Phase 3: User Story 1 - Sealed Vault Workspace Layout & Cohesive Brand Identity (Priority: P1) 🎯 MVP

**Goal**: Deliver the two-pane "Sealed Vault Mica" (dark) and "Cerulean Daylight" (light) workspace with bottom `UserStatusDock` (retiring `NavRail`), full-width idle sidebar previews with timestamps and hover/focus overlay actions, collapsible right-hand `VaultInspector`, and zero-flash startup version/theme.

**Independent Test**: Launch Bloop in dark and light modes, confirm frame-1 theme and accurate version (`__APP_VERSION__`) with zero flash, verify the leftmost icon rail is gone and replaced by the bottom `UserStatusDock`, confirm idle sidebar rows display timestamps and full-width previews while quick actions overlay only on hover/focus, and toggle `VaultInspector` open/closed (and responsive overlay at `900px` width) to inspect Shared Media, Pinned Messages, Members, and collapsible Channel Safety alongside the live timeline.

### Implementation for User Story 1

- [X] T009 [P] [US1] Define WCAG AA (`>= 4.5:1`) "Sealed Vault Mica" dark (`--bg-canvas: #090D14`, `--bg-surface: #101722`, `--bg-surface-elevated: #162030`, `--bg-bubble: #0B5CAD`, `--bg-bubble-peer: #141D2B`, `--accent-primary: #0A66C2`, `--accent-text: #4DA3FF`, `--text-primary: #F8FAFC`, `--text-muted: #94A3B8`) and "Cerulean Daylight" light (`--bg-canvas: #F4F7FB`, `--bg-surface: #FFFFFF`, `--bg-surface-elevated: #F8FAFC`, `--bg-bubble: #0A66C2`, `--bg-bubble-peer: #EDF2F7`, `--accent-primary: #0A66C2`, `--accent-text: #0369A1`, `--text-primary: #0F172A`, `--text-muted: #475569`) tokens in `src/styles/globals.css`, and initialize `INITIAL_UPDATE_STATUS.current_version` from `__APP_VERSION__` in `src/App.tsx`
- [X] T010 [P] [US1] Add `localStorage["bloop:vault-inspector-open"]` state helpers in `src/lib/preferences.ts` and compact sidebar last-activity timestamp formatting in `src/lib/formatting.ts`
- [X] T011 [P] [US1] Create `src/components/layout/UserStatusDock.tsx` anchoring user avatar, display name/connection indicator, Quick Lock button, theme toggle with non-contradictory `aria-pressed`/label, keyboard shortcuts button, and Profile & Settings button at the bottom of the sidebar
- [X] T012 [P] [US1] Create `src/components/chat/VaultInspector.tsx` (`320px` docked inline at `>= 1120px`, right-edge overlay drawer with `Escape`/backdrop close at `< 1120px`) containing Shared Media thumbnail gallery (opening `MediaViewer`), embedded `PinnedMessagesView`, Members/Group Controls, and collapsible Channel Safety verification (`channel_fingerprint`)
- [X] T013 [US1] Refactor `src/components/layout/AppShell.tsx` to a two-pane primary layout (`Sidebar` + central stage) plus collapsible `VaultInspector` slot, delete `src/components/layout/NavRail.tsx` and `src/components/layout/NavRail.test.tsx`, and update `src/components/chat/ChatHeader.tsx` to toggle `VaultInspector` without raw safety hex or timeline tab swapping
- [X] T014 [US1] Update `src/components/layout/Sidebar.tsx` to embed `UserStatusDock`, display last-activity timestamps on active rows, keep idle previews/drafts full-width without reserved icon columns, and reveal `Mute/Unmute`, `Mark Read/Unread`, and `Pin/Unpin` as a floating overlay on hover or keyboard focus
- [X] T015 [US1] Wire two-pane layout, `VaultInspector` open/close state, and cerulean tokens across `src/App.tsx`, `src/components/modals/AuthScreen.tsx`, and `src/components/chat/PinnedMessagesView.tsx`, and update `src/components/chat/ChatHeader.test.tsx` and `src/components/layout/Sidebar.test.tsx`

**Checkpoint**: User Story 1 (MVP) is complete and independently testable.

---

## Phase 4: User Story 2 - Readable Timeline, Text Selection, Context Menus & Dialog Ergonomics (Priority: P1)

**Goal**: Enable substring text selection, natural URL wrapping, calendar date dividers + 2-minute sender burst grouping with end-of-burst timestamps and received avatars, pointer/keyboard context menus on messages and sidebar rows, accessible dialog/focus ergonomics, instant circular avatar preview + separated Profile vs. Instant Preferences, media save/copy error feedback, and single-RPC bulk mark-all-read.

**Independent Test**: Highlight and copy a single word inside a verified message and pinned message; verify URLs wrap without single-letter orphan breaks; verify calendar date dividers (`Today`/`Yesterday`/date), end-of-burst timestamps, and received burst avatars; open context menus via right-click and `Shift+F10` on both messages and sidebar rows and dismiss with `Escape`; pick a new avatar in Profile & Settings to verify instant circular preview and verify cancelling profile edits keeps instant preferences active; trigger "Mark all as read" and confirm sub-second badge clearing.

### Implementation for User Story 2

- [X] T016 [P] [US2] Implement `mark_all_conversations_read` in `src-tauri/src/supabase/postgrest.rs` and `src-tauri/src/supabase/mod.rs` (`LocalLoopbackStore`), expose `conversation_mark_all_read` (resetting taskbar badge to `0`) in `src-tauri/src/commands/conversations.rs`, and register it in `src-tauri/src/lib.rs`
- [X] T017 [P] [US2] Implement `avatar_preview_file` in `src-tauri/src/commands/auth.rs` validating file size (`<= 5 MB`) and PNG/JPEG/WEBP magic bytes and returning `data:<mime>;base64,...`, and register it in `src-tauri/src/lib.rs`
- [X] T018 [P] [US2] Implement calendar date divider labels (`"Today"`, `"Yesterday"`, localized date) in `src/lib/formatting.ts` and `TimelineDateDividerItem` / `TimelineMessageItem` grouping (same verified, non-removed sender, same local calendar day, `<= 120_000 ms` apart, timestamp & received avatar anchored to `!isGroupedWithNext`) in `src/lib/timeline.ts`
- [X] T019 [P] [US2] Create portal-based ARIA `src/components/common/ContextMenu.tsx` supporting pointer right-click, `Shift+F10` / context-menu key, roving `ArrowUp`/`ArrowDown` focus, viewport bounds clamping, and `Escape`/outside-click close
- [X] T020 [US2] Update `src/components/chat/MessageBubble.tsx`, `src/components/chat/MessageTimeline.tsx`, and `src/components/chat/PinnedMessagesView.tsx` with `select-text` substring selection, natural URL wrapping (`overflow-wrap: break-word` without `break-all`), calendar date dividers, end-of-burst timestamps and received avatars, keyboard-visible focus action controls with descriptive `aria-label`s, and message context menu (`React`, `Reply`, `Copy`, `Pin/Unpin`, `Edit`, `Remove`)
- [X] T021 [US2] Add sidebar conversation context menu (`Mark Read/Unread`, `Pin/Unpin`, `Mute/Unmute`, `Group Settings`/`Leave`) in `src/components/layout/Sidebar.tsx` and replace the sequential mark-all-read loop with `conversationMarkAllRead` in `src/App.tsx`
- [X] T022 [P] [US2] Update `src/components/modals/ProfileModal.tsx` (instant circular avatar preview via `avatarPreviewFile`, separated Profile Save/Discard form vs. instant-apply Preferences, `role="dialog"`, `Escape`/backdrop close), `src/components/modals/GroupManageDrawer.tsx` (`role="dialog"`, `Escape`/backdrop close), and `src/components/chat/MediaViewer.tsx` (user-facing inline/toast error feedback when clipboard copy or save fails)
- [X] T023 [US2] Add and update Vitest tests in `src/lib/ui-polish.test.ts`, `src/components/chat/MessageTimeline.test.tsx`, `src/components/chat/PinnedMessagesView.test.tsx`, and `src/components/chat/MediaViewer.test.tsx` verifying date dividers, 2-minute burst grouping, substring selection, context menus, and media save/copy error handling

**Checkpoint**: User Stories 1 and 2 are both complete and independently testable.

---

## Phase 5: User Story 3 - End-to-End Encrypted Emoji Reactions (Priority: P2)

**Goal**: Enable E2EE, Ed25519-authenticated emoji reactions on verified, non-removed messages with zero server plaintext, deterministic per-user toggle convergence, group epoch rotation support, removal cascade, and fail-closed verification.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test reactions_security_tests` to confirm all tamper, forgery, replay, allowlist, removal, and epoch rotation cases pass; in a live chat, toggle reactions from hover bar and context menu, confirm live counts/active state across participants, confirm second click removes the reaction, and confirm removing the message clears its reactions.

### Security Tests for User Story 3 (Constitution Principle V) ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementing T025–T028.**

- [X] T024 [P] [US3] Create adversarial reaction security tests in `src-tauri/tests/reactions_security_tests.rs` verifying fail-closed rejection of forged Ed25519 signatures, tampered ciphertext/nonce, cross-message and cross-conversation AAD replay, empty/unlisted/duplicate/`>20` emoji payloads, reactions targeting removed messages, message-removal reaction cascade, and group epoch rotation historical visibility + removed-member exclusion

### Implementation for User Story 3

- [X] T025 [US3] Implement `CURATED_REACTION_EMOJIS`, `EncryptedReactionEnvelope { emojis: Vec<String> }` (`1..=20` unique allowlisted entries), `HKDF-SHA256` subkey derivation (`salt = message_id || user_id`, `info = b"privatetalk-reaction-aead-v1"`), 52-byte AAD (`conversation_id || message_id || user_id || epoch`), and signature-before-decrypt `Ed25519` (`b"privatetalk-reaction-sig-v1"`) encrypt/decrypt helpers in `src-tauri/src/crypto/aead.rs`
- [X] T026 [US3] Add `MessageReactionRow` storage, active-membership / `NOT needs_rekey` / `NOT is_removed` / same-conversation enforcement, and `remove_sent_message` reaction cleanup in `src-tauri/src/supabase/mod.rs` (`LocalLoopbackStore`); add PostgREST reaction fetch/upsert/delete queries in `src-tauri/src/supabase/postgrest.rs`; subscribe to `postgres_changes` (`*`) on `public.message_reactions` in `src-tauri/src/supabase/realtime.rs`
- [X] T027 [US3] Implement `message_toggle_reaction` (enforcing curated allowlist, verified non-removed message in `conversation_id`, auto-rekey when `needs_rekey == true`, max `20` distinct emojis per message, upsert/delete) and batched fail-closed reaction hydration in `message_list` and `realtime:reactions_changed` dispatch in `src-tauri/src/commands/messages.rs` and `src-tauri/src/commands/mod.rs`, and register `message_toggle_reaction` in `src-tauri/src/lib.rs`
- [X] T028 [US3] Wire `messageToggleReaction`, `realtime:reactions_changed` reconciliation, quick-reaction picker popover, and clickable reaction pills (`emoji`, `count`, `reacted_by_me`) across `src/hooks/useConversationMessages.ts`, `src/hooks/useRealtimeEvents.ts`, `src/lib/timeline.ts`, `src/components/chat/MessageBubble.tsx`, and `src/components/chat/MessageTimeline.tsx`

**Checkpoint**: User Story 3 (E2EE Reactions) is complete and passes adversarial security tests.

---

## Phase 6: User Story 4 - Privacy-Safe Notifications, Synced Mute & Click-to-Open (Priority: P2)

**Goal**: Synchronize per-conversation mute state into DPAPI (`muted_conversation_ids`) across in-app, title, taskbar badge, and Windows toasts; enforce `Sealed` (default), `Sender Only`, and `Full Preview` notification privacy; focus Bloop and open the target conversation when a Windows toast is clicked.

**Independent Test**: Mute Conversation A and leave Conversation B unmuted with Notification Privacy set to `Sealed`; unfocus Bloop and receive messages in both chats; confirm Conversation A produces `0` Windows toasts and adds `0` to the taskbar badge; confirm Conversation B shows `"New encrypted message"` with zero sender/body leak; click Conversation B's toast to verify Bloop focuses and opens Conversation B.

### Implementation for User Story 4

- [X] T029 [P] [US4] Implement `preferences_get` and `preferences_update` IPC commands in `src-tauri/src/commands/mod.rs` (atomically updating `preferences.json` and active `DpapiProtectedSession.muted_conversation_ids` and immediately recalculating the Windows taskbar unread badge) and register them in `src-tauri/src/lib.rs`
- [X] T030 [US4] Update `src-tauri/src/platform/notifications.rs` to format `Sealed` (`"New encrypted message"`), `Sender Only`, and `Full Preview` (overriding to `Sealed` whenever `is_locked == true`) and track integer toast IDs in `AppState`'s 64-entry map; update `src-tauri/src/platform/taskbar.rs` badge styling; filter `muted_conversation_ids` out of `compute_total_unread` and background desktop toast dispatch in `src-tauri/src/commands/mod.rs`
- [X] T031 [US4] Register `app.notification().on_action(...)` in `src-tauri/src/lib.rs` to look up `conversation_id` by toast ID, unminimize/show/focus the main window, and emit `notification:open_conversation`
- [X] T032 [US4] Wire `preferencesGet`/`preferencesUpdate` mute sync and Notification Privacy selector (`Sealed`, `Sender Only`, `Full Preview`) in `src/components/modals/ProfileModal.tsx` and `src/App.tsx`, and subscribe to `notification:open_conversation` in `src/hooks/useRealtimeEvents.ts` to select the target conversation (or queue it while Quick-Locked)

**Checkpoint**: User Story 4 (Synced Mute, Notification Privacy & Click-to-Open) is complete and independently testable.

---

## Phase 7: User Story 5 - System Tray Background Presence & Manual Quick-Lock (Priority: P3)

**Goal**: Provide Windows system tray presence (`Open Bloop`, `Lock Session`, `Quit Bloop`, configurable close-to-tray default `true`) and `< 200 ms` manual Quick Lock (`Ctrl+L`, sidebar dock, or tray menu) that zeroizes active cryptographic keys and decrypted caches in RAM and `session.dpapi` and requires password verification to unlock across restarts.

**Independent Test**: Run `cargo test --manifest-path src-tauri/Cargo.toml --test quick_lock_and_privacy_tests`; press `Ctrl+L` in an active session and confirm immediate transition to `LockScreen`, restart Bloop while locked to confirm lock persistence, unlock with valid password, click window `X` to confirm hide-to-tray, reopen via tray icon, and exit cleanly via `Quit Bloop`.

### Security Tests for User Story 5 (Constitution Principle V) ⚠️

> **NOTE: Write these tests FIRST and verify they FAIL before implementing T034–T036.**

- [X] T033 [P] [US5] Create adversarial Quick-Lock and privacy tests in `src-tauri/tests/quick_lock_and_privacy_tests.rs` verifying RAM + `session.dpapi` zeroization of `x25519_private_key`, `ed25519_private_key`, and `cached_epoch_keys` + cache purge on `auth_lock_session`, `SESSION_LOCKED` rejection on data IPC commands while locked, `403 FORBIDDEN` on `privatetalk-media://` while locked, restart persistence in locked state, wrong-password unlock rejection, and muted/sealed notification suppression

### Implementation for User Story 5

- [X] T034 [US5] Implement `auth_lock_session` (clearing `media_cache`, `media_descriptor_cache`, `avatar_cache`, `profile_cache`; zeroizing `x25519_private_key`, `ed25519_private_key`, `cached_epoch_keys` in RAM and `session.dpapi`; setting `is_locked = true` and taskbar badge `0`) and `auth_unlock_session` (`Argon2id` + `ChaCha20-Poly1305` unwrap with legacy `auth_login_core` fallback) in `src-tauri/src/commands/auth.rs`; enforce `is_locked` in `ensure_active_session()` (`src-tauri/src/commands/mod.rs`) and `privatetalk-media://` (`403` in `src-tauri/src/lib.rs`); register both commands in `src-tauri/src/lib.rs`
- [X] T035 [P] [US5] Create Windows system tray manager in `src-tauri/src/platform/tray.rs` (exported in `src-tauri/src/platform/mod.rs`) using `TrayIconBuilder` with `Open Bloop`, `Lock Session` (locking session and emitting `session:locked`), and `Quit Bloop` (`quitting = true` + exit), and wire tray setup + `WindowEvent::CloseRequested` hide-to-tray hook in `src-tauri/src/lib.rs`
- [X] T036 [US5] Create `src/components/modals/LockScreen.tsx` (Cerulean Sealed Vault unlock prompt showing locked username/display name, password input, unlock action, and `Sign Out` escape hatch); add `Minimize to system tray on close` toggle in `src/components/modals/ProfileModal.tsx`; document `Ctrl+L` in `src/components/modals/KeyboardShortcutsModal.tsx` and `src/components/modals/KeyboardShortcutsModal.test.tsx`; wire `Ctrl+L`, `session:locked` UI state purge, `LockScreen` gating, and post-unlock `notification:open_conversation` replay in `src/App.tsx`

**Checkpoint**: All 5 user stories are complete and independently testable.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Contract documentation alignment and full automated verification gates.

- [X] T037 [P] Update `specs/001-private-talk-chat/contracts/tauri-ipc.md`, `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`, and `AGENTS.md` to reflect the new IPC commands/events, migration `0006`, and Vitest test coverage
- [X] T038 Run full verification gates (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and validate end-to-end desktop scenarios in `specs/009-sealed-vault-ux-overhaul/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: Starts immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1; **BLOCKS** all user stories (`US1`–`US5`).
- **Phase 3 (`US1`, P1)** & **Phase 4 (`US2`, P1)**: Depend on Phase 2; `US1` establishes the two-pane + `VaultInspector` shell that `US2` enhances (run `US1` before `US2` for minimal merge conflicts, or parallelize backend tasks T016–T018 with `US1`).
- **Phase 5 (`US3`, P2)**, **Phase 6 (`US4`, P2)**, **Phase 7 (`US5`, P3)**: Depend on Phase 2 (and `US1`/`US2` UI integration points for `MessageBubble`, `ProfileModal`, `UserStatusDock`, and `App.tsx`); their Rust backend/test tasks can run in parallel with each other.
- **Phase 8 (Polish)**: Depends on all desired user stories completing.

### Parallel Opportunities

- **Setup**: T002 and T003 run in parallel with T001.
- **Foundational**: T005, T006, and T007 run in parallel after/alongside T004 before T008.
- **US1**: T009, T010, T011, and T012 touch separate files and run in parallel.
- **US2**: T016, T017, T018, and T019 run in parallel; T022 runs in parallel with T020/T021.
- **US3–US5**: Adversarial test suites (T024, T033) and Rust backend modules (`aead.rs`, `notifications.rs`, `tray.rs`) can be developed in parallel across stories.

### Parallel Example: User Story 1

```text
T009 [P] [US1] Sealed Vault dark/light tokens in src/styles/globals.css + __APP_VERSION__ in src/App.tsx
T010 [P] [US1] VaultInspector preference in src/lib/preferences.ts + sidebar timestamp in src/lib/formatting.ts
T011 [P] [US1] Create src/components/layout/UserStatusDock.tsx
T012 [P] [US1] Create src/components/chat/VaultInspector.tsx
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Complete Phase 1 (Setup) + Phase 2 (Foundational).
2. Complete Phase 3 (`US1`: Sealed Vault Workspace & Brand Identity).
3. **STOP and VALIDATE**: Verify zero-flash theme/version startup, two-pane layout with `UserStatusDock`, sidebar timestamps/overlay actions, and `VaultInspector` at `900px` and `1280px`.

### Incremental Delivery

1. Setup + Foundational → Core DB, DPAPI, preferences, and DTO contracts ready.
2. `US1` (P1) → Sealed Vault workspace shell (MVP).
3. `US2` (P1) → Readable timeline, substring copy, context menus, dialog ergonomics, instant avatar preview, bulk mark-all-read.
4. `US3` (P2) → E2EE emoji reactions + adversarial Rust security tests.
5. `US4` (P2) → Synced mute, Sealed/Sender-Only/Full-Preview notification privacy, click-to-open.
6. `US5` (P3) → Windows system tray + `< 200 ms` Quick Lock + adversarial lock tests.
7. Polish → Docs sync + full `npm run build`, `npm test`, `cargo test` verification.

---

## Phase 9: Convergence

- [X] T039 [US4] Subscribe to `notification:open_conversation` unconditionally (outside the `userId`-gated `useRealtimeEvents` effect) in `src/App.tsx` and `src/hooks/useRealtimeEvents.ts` so toast clicks while Quick-Locked populate `pendingOpenConversationIdRef` for post-unlock navigation per FR-014 (partial)
- [X] T040 [US3] Hydrate or preserve `reactions` during single-message decryption (`decrypt_message_row_with_context` in `src-tauri/src/commands/messages.rs` or `message_upsert`/edit merge in `src/hooks/useRealtimeEvents.ts` / `src/hooks/useConversationMessages.ts`) so editing or pinning a message does not clear its displayed reaction pills per FR-012 (partial)

## Phase 10: Convergence

- [X] T041 [US1] Replace all remaining hardcoded `#6366F1` indigo accent classes with `var(--accent-primary)` and `var(--accent-text)` cerulean tokens across `src/App.tsx`, `src/components/chat/MessageBubble.tsx`, `src/components/chat/MessageComposer.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/components/chat/MessageToastStack.tsx`, `src/components/chat/PinnedMessagesView.tsx`, `src/components/chat/TypingIndicator.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/modals/GroupManageDrawer.tsx`, `src/components/modals/KeyboardShortcutsModal.tsx`, `src/components/modals/ProfileModal.tsx`, and `src/components/modals/QuickSwitcherModal.tsx` per FR-002 (contradicts)
- [X] T042 [US2] Pass `onOpenGroupSettings` and `onLeaveGroup` callbacks from `src/App.tsx` to `Sidebar` so right-click and keyboard context menus on group rows expose `Group Settings` and `Leave Group` actions per FR-007 (partial)
