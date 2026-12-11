# Tasks: Zahoo Rebrand, Conversation Leaderboard, Profile Preview & Taskbar Badge Style

**Input**: Design documents from `/specs/019-zahoo-rebrand-chat-features/`
**Prerequisites**: `plan.md` (required), `spec.md` (required), `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `quickstart.md`

**Tests**: Included per Constitution Principle V (security/fail-closed IPC, membership authorization, Windows taskbar/startup boundaries, and UI component coverage).

**Organization**: Tasks are grouped by user story in priority order (`US1` P1 → `US4` P1 → `US2` P2 → `US3` P2) so each increment can be implemented and validated independently.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`, `[US2]`, `[US3]`, `[US4]`) — omitted in Setup, Foundational, and Polish phases
- Exact repository-relative file paths included in every task

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Verify local asset tooling needed for multi-resolution Windows icon generation without introducing runtime dependencies.

- [X] T001 Verify local image generation tooling (Python Pillow or Node canvas/sharp) available for generating `src-tauri/icons/icon.ico` (16/24/32/48/64/128/256 px) and PNG icon assets

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared backend and frontend DTO/preference type definitions used across multiple stories.

**⚠️ CRITICAL**: Complete this phase before starting User Story phases that depend on these shared types.

- [X] T002 [P] Add `TaskbarBadgeStyle` enum (`Count` default serialized as `"count"`, `Dot` serialized as `"dot"`) and `#[serde(default)] pub taskbar_badge_style: TaskbarBadgeStyle` to `DesktopPreferences` in `src-tauri/src/platform/preferences.rs`
- [X] T003 Add `ConversationLeaderboardEntryDto` (`rank: u32`, `user_id: String`, `username: String`, `display_name: String`, `avatar_url: Option<String>`, `message_count: u64`), `ConversationLeaderboardDto` (`conversation_id: String`, `total_messages: u64`, `entries: Vec<ConversationLeaderboardEntryDto>`), and `pub taskbar_badge_style: TaskbarBadgeStyle` on `DesktopPreferencesDto` in `src-tauri/src/commands/dto.rs` (depends on T002)
- [X] T004 [P] Add `TaskbarBadgeStyle` (`"count" | "dot"`), `DesktopPreferencesDto.taskbar_badge_style?: TaskbarBadgeStyle`, `ConversationLeaderboardEntryDto`, and `ConversationLeaderboardDto` in `src/lib/types.ts`

**Checkpoint**: Shared DTOs and preference enums ready — user story phases can proceed.

---

## Phase 3: User Story 1 - Conversation Message Leaderboard (Priority: P1) 🎯 MVP

**Goal**: Display a full-history, E2EE-preserving message leaderboard for every conversation ranking all current members from most to fewest non-deleted user messages.

**Independent Test**: Open a direct chat, group chat, and Note to Self containing messages, deleted messages, system notices, and a 0-message member; open Inspector → Leaderboard and confirm accurate full-history counts, descending sort with alphabetical tie-breaker respecting local nicknames, live updates on send/delete, and `FORBIDDEN` fail-closed rejection for non-members.

### Implementation for User Story 1

- [X] T005 [US1] Update `SearchIndex` in `src-tauri/src/state/search_index.rs`: explicitly return `None` when `dto.system_notice.is_some()` in `indexed_message_from_dto`, invalidate `fully_synced` and `oldest_cursor` for `ev_cid` on LRU eviction in `SearchIndexInner::insert_entry`, and add `count_messages_by_sender(&self, conversation_id: Uuid, now: DateTime<Utc>) -> HashMap<Uuid, u64>` excluding expired messages
- [X] T006 [US1] Update `hydrate_conversation_for_search` (skip `env.system_notice.is_some()` and index poll questions via `env.poll.as_ref().map(|p| p.question.as_str())`) and implement `conversation_leaderboard_core` + `#[tauri::command] conversation_leaderboard` (require unlocked session, parse UUID, fail closed with `FORBIDDEN` if caller not in `list_conversation_members`, hydrate up to 50 pages, include all current members including `message_count: 0`, exclude departed members, sort by `message_count DESC`, case-insensitive effective display name resolving `sess.contact_nicknames` `ASC`, `username ASC`, `user_id ASC`, assign 1-based contiguous `rank`) in `src-tauri/src/commands/messages/search.rs` (depends on T003, T005)
- [X] T007 [US1] Re-export `conversation_leaderboard` in `src-tauri/src/commands/messages/mod.rs` and register `commands::messages::conversation_leaderboard` in `tauri::generate_handler!` in `src-tauri/src/lib.rs` (depends on T006)
- [X] T008 [P] [US1] Add `conversationLeaderboard(conversationId: string): Promise<ConversationLeaderboardDto>` IPC wrapper in `src/lib/tauri-client.ts` (depends on T004)
- [X] T009 [US1] Add a Leaderboard section (Trophy icon, loading/error states, ranked rows displaying `#rank`, avatar or initials fallback, resolved display name via `resolveUserDisplayName` + `(You)` tag, and message count, refreshing via `leaderboardRevision` memo when messages change) in `src/components/chat/VaultInspector.tsx` (depends on T008)

### Tests for User Story 1

- [X] T010 [P] [US1] Add Rust security and accuracy tests for `conversation_leaderboard_core` (non-member and removed-member `FORBIDDEN` fail-closed rejection, full-history counting, exclusion of removed/expired/`system_notice` messages, inclusion of polls and `0`-message current members, deterministic alphabetical tie-breaking respecting local nicknames, Saved Notes self-only count) in `src-tauri/tests/zahoo_features_security.rs` (depends on T006)
- [X] T011 [P] [US1] Add Vitest component tests for the Leaderboard section (ranked rows, `0`-message member, local nickname display, empty/error states) in `src/components/chat/VaultInspector.test.tsx` (depends on T009)

**Checkpoint**: User Story 1 is independently functional and verified.

---

## Phase 4: User Story 4 - Rebrand Application from Bloop to Zahoo with New Logo & Installer Name (Priority: P1)

**Goal**: Rebrand all user-facing surfaces, Windows installer/uninstaller metadata, startup registration, and application icons from **Bloop** to **Zahoo** with a purple square `"Zahoo!"` (Yahoo!-inspired) logo while preserving existing local sessions and preferences on upgrade.

**Independent Test**: Launch app and inspect Auth screen, Lock screen, titlebar, empty workspace, Settings, system tray, sealed notifications, startup registry entry, icons, and Tauri NSIS bundle config; confirm all visible branding reads **Zahoo** with the purple square `"Zahoo!"` logo, zero user-facing **Bloop** strings remain, and existing `%LOCALAPPDATA%\PrivateTalk` + `bloop:*` `localStorage` data remains intact.

### Implementation for User Story 4

- [X] T012 [US4] Generate Yahoo!-inspired purple square (`#6001D2`) bold white `"Zahoo!"` logo artwork (tilted exclamation mark, crisp at 16px–256px) and overwrite `src/assets/app-icon.png`, `src-tauri/icons/icon.png`, multi-resolution `src-tauri/icons/icon.ico` (16/24/32/48/64/128/256 px), and all `src-tauri/icons/*.png` sizes (`32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `Square30x30Logo.png`, `Square44x44Logo.png`, `Square71x71Logo.png`, `Square89x89Logo.png`, `Square107x107Logo.png`, `Square142x142Logo.png`, `Square150x150Logo.png`, `Square284x284Logo.png`, `Square310x310Logo.png`, `StoreLogo.png`)
- [X] T013 [P] [US4] Update app and installer branding to **Zahoo** in `src-tauri/tauri.conf.json` (`productName: "Zahoo"`, window `title: "Zahoo"`, preserving `identifier: "com.privatetalk.desktop"`), `src-tauri/Cargo.toml` (`description`, `authors`, keeping crate/lib name unchanged), `src-tauri/capabilities/default.json` (`description`), `index.html` (`<title>Zahoo</title>`), and `package.json` (`"name": "zahoo"`)
- [X] T014 [P] [US4] Update `src-tauri/windows/nsis-hooks.nsh` so `_PRIVATE_TALK_STOP_RUNNING_APP` stops both `${MAINBINARYNAME}.exe` and legacy `Bloop.exe`, and `NSIS_HOOK_PREUNINSTALL` deletes both `"Zahoo"` and legacy `"Bloop"` values from `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
- [X] T015 [P] [US4] Update `src-tauri/src/platform/startup.rs` so `startup_value_name` returns `"Zahoo"` / `"Zahoo_{safe}"`, add `legacy_startup_value_name` (`"Bloop"` / `"Bloop_{safe}"`), delete any legacy Bloop Run value during `set_launch_at_startup`, and add `migrate_legacy_startup_entry` invoked on startup in `src-tauri/src/lib.rs` (also update panic text to `"error while running Zahoo application"`)
- [X] T016 [P] [US4] Update Rust user-facing brand strings to **Zahoo** in `src-tauri/src/platform/tray.rs` (`"Open Zahoo"`, `"Quit Zahoo"`, `"Zahoo — Encrypted Desktop Chat"`, id `"zahoo_tray"`), `src-tauri/src/platform/notifications.rs` (sealed title `"Zahoo"`), and `src-tauri/src/commands/messages/link_preview.rs` (`"ZahooLinkPreview/1.0"`)
- [X] T017 [P] [US4] Update frontend user-facing brand strings to **Zahoo** in `src/App.tsx` (`computeDocumentTitle("Zahoo", totalUnreadForTitle)`, `alt="Zahoo"`, `"Zahoo v..."` update banner, `"Zahoo E2EE Workspace"`), `src/components/layout/Titlebar.tsx`, `src/components/layout/Sidebar.tsx`, `src/components/modals/AuthScreen.tsx`, and `src/components/modals/ProfileModal.tsx` (`"Start Zahoo when Windows signs in"` text and `aria-label`) without changing `bloop:*` `localStorage` keys in `src/lib/preferences.ts` or `src/lib/composer.ts`

### Tests for User Story 4

- [X] T018 [P] [US4] Update brand assertions and add legacy `"Bloop"` startup-entry cleanup/migration test in `src-tauri/tests/daily_chat_essentials_security.rs`, `src-tauri/tests/quick_lock_and_privacy_tests.rs`, and `src/lib/ui-polish.test.ts` (depends on T015, T016, T017)

**Checkpoint**: Zahoo branding, icons, installer config, and lossless upgrade migration are complete and verified.

---

## Phase 5: User Story 2 - User Profile Preview Card on Avatar Click (Priority: P2)

**Goal**: Clicking another participant's avatar in a conversation opens a simple anchored card showing their avatar (or initials fallback), display name, and `@username`, obscured by the privacy blur shield on focus loss.

**Independent Test**: Click another user's avatar in a message bubble, direct-chat header, or inspector Members/Leaderboard list; confirm a compact card opens with avatar/initials, display name, and `@username`, stays inside window bounds, switches cleanly on clicking a second user, dismisses on outside click/Escape/same-avatar click/conversation switch, blurs when window loses focus, and never opens on own avatar.

### Implementation for User Story 2

- [X] T019 [P] [US2] Create `src/components/common/UserProfileCard.tsx` exporting `ProfilePreviewTarget` (`userId: string`, `username: string`, `displayName: string`, `avatarUrl: string | null`) and a lightweight fixed-position card clamped within `window.innerWidth`/`window.innerHeight` (12px margin) displaying avatar (with image load error fallback to uppercase initials), display name, and `@{username}`, closing on outside `mousedown` and `Escape`, and returning `null` if `user.userId === currentUserId`
- [X] T020 [P] [US2] Add `onAvatarClick?: (target: ProfilePreviewTarget, anchorRect: DOMRect) => void` to `src/components/chat/MessageBubble.tsx` (wrapping non-own visible sender avatar in an accessible `<button type="button">`) and pass `onAvatarClick` through `src/components/chat/MessageTimeline.tsx` (depends on T019)
- [X] T021 [P] [US2] Add `onAvatarClick` trigger on the direct-chat peer avatar in `src/components/chat/ChatHeader.tsx` and on other-member avatars in the Members list and Leaderboard rows in `src/components/chat/VaultInspector.tsx` (strictly skipping `currentUserId`) (depends on T019)
- [X] T022 [US2] Wire single-instance `profilePreview` state (toggle on repeat click, replace on other user click, clear on `selectedConversationId` change) and render `<UserProfileCard />` inside the main blurred workspace wrapper (strictly below `privacyShieldOverlay`) in `src/App.tsx` (depends on T019, T020, T021)

### Tests for User Story 2

- [X] T023 [P] [US2] Add Vitest tests for `UserProfileCard` (avatar + initials fallback, display name, `@username`, self-user guard, outside-click/Escape dismiss, viewport clamping) in `src/components/common/UserProfileCard.test.tsx` and avatar-click callback coverage in `src/components/chat/VaultInspector.test.tsx` (depends on T019, T021)

**Checkpoint**: User Story 2 works across message bubbles, direct-chat header, and inspector lists while respecting privacy blur.

---

## Phase 6: User Story 3 - Configurable Windows Taskbar Notification Badge Style (Priority: P2)

**Goal**: Let users choose in Settings between numeric unread counts (`1`–`99+`, default) and a simple solid red dot on the Windows taskbar icon overlay, applying immediately and persisting per profile.

**Independent Test**: With unread messages present, toggle Taskbar notification badge in Settings between `Unread count` and `Simple red dot`; confirm immediate Windows taskbar overlay update, persistence across restart, clearing at `0` unread in both modes, and generic accessibility description in `Dot` mode.

### Implementation for User Story 3

- [X] T024 [US3] Update `src-tauri/src/platform/taskbar.rs` to implement `render_unread_badge_bgra_with_style(unread_count: u32, style: TaskbarBadgeStyle)` (`None` when `0`; solid `#EF4444` circle radius 11.0 with subtle white border to 12.5 and no digits for `Dot`; numeric `1..99+` for `Count`), add `format_badge_accessibility_description(unread_count: u32, style: TaskbarBadgeStyle)` (`"Unread messages"` in `Dot` mode vs `"{label} unread messages"` in `Count` mode), track `DESIRED_BADGE_STYLE` + `APPLIED_BADGE_STYLE` atomics alongside count atomics, expose `update_taskbar_unread_badge_with_style`, and keep `reapply_taskbar_unread_badge` style-aware (depends on T002)
- [X] T025 [US3] Wire `taskbar_badge_style` through `preferences_get_core`, `PreferencesUpdatePatch`, `preferences_update_extended_core`, `preferences_update`, and `refresh_taskbar_badge` (reading `prefs.taskbar_badge_style` and calling `update_taskbar_unread_badge_with_style`) in `src-tauri/src/commands/preferences.rs` (depends on T003, T024)
- [X] T026 [P] [US3] Add `taskbarBadgeStyle?: TaskbarBadgeStyle` to `preferencesUpdate` in `src/lib/tauri-client.ts` and forward it in `handleUpdateDesktopPreferences` in `src/App.tsx` (depends on T004)
- [X] T027 [US3] Add a **Taskbar notification badge** selector (`count` = `Unread count (1–99+)`, `dot` = `Simple red dot`) in the notification preferences section of `src/components/modals/ProfileModal.tsx` (depends on T026)

### Tests for User Story 3

- [X] T028 [P] [US3] Add Rust unit and persistence tests for `TaskbarBadgeStyle` (missing JSON field defaults to `Count`, `preferences_update_extended_core` persistence roundtrip, `Dot` vs `Count` 32x32 BGRA bitmap verification confirming no digit pixels in `Dot` center and `None` when count is `0`, and `"Unread messages"` accessibility label in `Dot` mode) in `src-tauri/tests/zahoo_features_security.rs` (depends on T024, T025)

**Checkpoint**: User Story 3 persists per profile and updates the Windows taskbar overlay live.

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Contract sync, brand hygiene audit, and full automated test/build verification.

- [X] T029 [P] Update canonical IPC contract documentation (`conversation_leaderboard` command and `taskbar_badge_style` preference field) in `specs/001-private-talk-chat/contracts/tauri-ipc.md`
- [X] T030 Audit all `Bloop`/`bloop` occurrences across `src/`, `src-tauri/`, and `index.html` to verify zero visible Bloop strings remain while intentional `bloop:*` `localStorage` keys and legacy cleanup helpers remain intact
- [X] T031 Run full build and test suite (`npm run build`, `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`) and verify all checks pass per `specs/019-zahoo-rebrand-chat-features/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — starts immediately.
- **Phase 2 (Foundational)**: Starts immediately in parallel with Phase 1; blocks US1 (`T006`–`T011`) and US3 (`T024`–`T028`).
- **Phase 3 (US1 - Leaderboard, P1)**: Depends on Phase 2 (`T003`, `T004`). Independent of US2, US3, US4.
- **Phase 4 (US4 - Zahoo Rebrand & Logo, P1)**: Depends on Phase 1 (`T001` for `T012`). Independent of US1, US2, US3 (note minor shared file coordination on `src-tauri/src/lib.rs`, `src/App.tsx`, `src/components/modals/ProfileModal.tsx`).
- **Phase 5 (US2 - Profile Preview Card, P2)**: Independent of Phase 2; integrates cleanly with `VaultInspector.tsx` after `T009` if leaderboard rows are also clickable.
- **Phase 6 (US3 - Taskbar Badge Style, P2)**: Depends on Phase 2 (`T002`, `T003`, `T004`). Independent of US1, US2, US4.
- **Phase 7 (Polish)**: Depends on Phases 3–6 completion.

### Parallel Opportunities

- **Foundational**: `T002` and `T004` run in parallel before `T003`.
- **US1**: `T008` runs in parallel with `T005`–`T007`; `T010` and `T011` run in parallel after implementation.
- **US4**: `T013`, `T014`, `T015`, `T016`, `T017` all edit distinct files and run in parallel alongside `T012`.
- **US2**: `T020` and `T021` run in parallel after `T019`.
- **US3**: `T026` runs in parallel with `T024`–`T025`.

### Parallel Example: User Story 4 (Rebrand)

```text
T012 (Generate Zahoo! icons)
T013 (tauri.conf.json, Cargo.toml, capabilities, index.html, package.json)
T014 (nsis-hooks.nsh)
T015 (startup.rs + lib.rs migration)
T016 (tray.rs, notifications.rs, link_preview.rs)
T017 (App.tsx, Titlebar.tsx, Sidebar.tsx, AuthScreen.tsx, ProfileModal.tsx)
```

---

## Implementation Strategy

### MVP First (User Story 1 + User Story 4)

1. Complete Phase 1 + Phase 2 (`T001`–`T004`).
2. Complete Phase 3 (US1 Leaderboard, `T005`–`T011`) and validate via `cargo test` + `npm test`.
3. Complete Phase 4 (US4 Zahoo Rebrand & Logo, `T012`–`T018`) and validate icons/strings/startup migration.

### Incremental Delivery

4. Add Phase 5 (US2 Profile Preview Card, `T019`–`T023`) and validate UI/blur behavior.
5. Add Phase 6 (US3 Taskbar Badge Style, `T024`–`T028`) and validate bitmap/persistence tests.
6. Run Phase 7 Polish (`T029`–`T031`) to confirm full build + test green across frontend and Rust core.
