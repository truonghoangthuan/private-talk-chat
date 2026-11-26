# Tasks: Simplify Chat Header

**Input**: Design documents from `/specs/008-simplify-chat-header/`
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/ui-chat-header-contract.md`, `quickstart.md`

**Tests**: Existing Vitest test files (`ChatHeader.test.tsx`, `MessageTimeline.test.tsx`, `ui-polish.test.ts`) currently assert removed behaviors and MUST be updated alongside implementation so `npm test` passes and verifies all acceptance criteria (SC-001 through SC-004).

**Organization**: Tasks are grouped by user story. No Setup or Foundational phases are required because this is a pure frontend simplification with zero new dependencies, IPC changes, or schema changes.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`, `[US2]`)

---

## Phase 1: User Story 1 - Cleaner Conversation Header & Timeline Metadata (Priority: P1) 🎯 MVP

**Goal**: Remove channel fingerprint text from direct/group headers, remove the `• Epoch N` suffix from group header subtitles, and remove in-timeline `Epoch N • Key rotated` dividers across multi-epoch conversations while keeping title, E2EE badge, member count, and direct Online/Offline status intact.

**Independent Test**: Render `ChatHeader` (direct and group, with non-null `channel_fingerprint` and `current_epoch >= 1`, including 0/1/N members) and `MessageTimeline` (with messages spanning epochs 1 and 2); verify none of the removed fingerprint or epoch labels/dividers appear while all retained metadata renders cleanly.

- [X] T001 [P] [US1] Remove `channelFingerprint` local variable, channel fingerprint `<span>` badge, and ` • Epoch ${conversation.current_epoch}` suffix from the group subtitle (leaving `${conversation.members.length} members`) in `src/components/chat/ChatHeader.tsx`
- [X] T002 [P] [US1] Remove `TimelineEpochMarkerItem` interface, remove `TimelineEpochMarkerItem` from `TimelineRenderItem`, remove `epoch_divider` emission in `buildTimelineItems`, and remove the `current.epoch === prev.epoch` check from `isGroupedWithPrev` in `src/lib/timeline.ts`
- [X] T003 [US1] Remove the `item.kind === "epoch_divider"` render branch from `timelineItems.map` in `src/components/chat/MessageTimeline.tsx` (depends on T002)
- [X] T004 [P] [US1] Add assertions verifying `channel_fingerprint` is never rendered and group subtitle renders `${count} members` without `• Epoch` (including 0, 1, and multi-member groups) while preserving title, E2EE badge, and direct Online/Offline subtitle in `src/components/chat/ChatHeader.test.tsx` (depends on T001)
- [X] T005 [P] [US1] Add a test verifying no `Epoch N • Key rotated` divider renders when `messages` spans multiple epochs in `src/components/chat/MessageTimeline.test.tsx` (depends on T003)
- [X] T006 [P] [US1] Update the multi-epoch `buildTimelineItems` test to assert zero `epoch_divider` items are emitted and consecutive verified same-sender messages within 120s group seamlessly across epochs in `src/lib/ui-polish.test.ts` (depends on T002)

**Checkpoint**: User Story 1 is complete and independently testable via `npm test`.

---

## Phase 2: User Story 2 - Streamlined Conversation Header Toolbar (Priority: P1)

**Goal**: Remove the compact message spacing toggle and export-to-`.txt` button from the conversation header toolbar, remove dead density preference and `.txt` export code, and ensure all users (including those with a previously saved `bloop:message-density` preference) always see standard comfortable message spacing.

**Independent Test**: Render `ChatHeader` and `MessageBubble`; verify neither the compact spacing toggle nor the export-to-`.txt` button exists, messages always use comfortable spacing (`mt-1` / `mt-4 first:mt-0`, `px-3.5 py-2.5`), and Search, Messages/Pinned tabs, and Group Settings (groups only) remain present and functional.

- [X] T007 [P] [US2] Remove dead message density preference code (`MESSAGE_DENSITY_STORAGE_KEY`, `MessageDensityPreference`, `MessageDensityClasses`, `loadMessageDensityPreference`, `saveMessageDensityPreference`, `getMessageDensityClasses`) in `src/lib/preferences.ts`
- [X] T008 [P] [US2] Remove dead `.txt` export helpers (`buildConversationExportText`, `buildConversationExportFilename`, `downloadTextFile`) and the now-unused `formatFullMessageTimestamp` import in `src/lib/timeline.ts`
- [X] T009 [P] [US2] Remove `density` prop and `getMessageDensityClasses`/`MessageDensityPreference` imports, and inline standard comfortable spacing classes (`mt-1`, `mt-4 first:mt-0`, `px-3.5 py-2.5`) in `src/components/chat/MessageBubble.tsx`
- [X] T010 [US2] Remove `density` prop, `MessageDensityPreference` import, and `density={density}` forwarding to `MessageBubble` in `src/components/chat/MessageTimeline.tsx` (depends on T009)
- [X] T011 [US2] Remove `Download`, `Rows3`, and `MessageDensityPreference` imports, remove `onExportConversation`, `density`, and `onToggleDensity` props, and remove the compact spacing and export conversation buttons in `src/components/chat/ChatHeader.tsx` (depends on T001)
- [X] T012 [US2] Remove `messageDensity` state and `saveMessageDensityPreference` effect, remove `handleExportConversation`, remove unused imports (`loadMessageDensityPreference`, `saveMessageDensityPreference`, `buildConversationExportText`, `buildConversationExportFilename`, `downloadTextFile`, `getConversationTitle`), and remove `onExportConversation`, `density`, and `onToggleDensity` props on `<ChatHeader>` and `<MessageTimeline>` in `src/App.tsx` (depends on T007, T008, T010, T011)
- [X] T013 [P] [US2] Remove obsolete export/compact button assertions and add assertions verifying neither `Export conversation` nor `Compact message spacing` buttons are rendered while Search, Messages/Pinned tabs, and Group Settings remain intact in `src/components/chat/ChatHeader.test.tsx` (depends on T011)
- [X] T014 [P] [US2] Remove obsolete unit tests and imports for `buildConversationExportText`, `buildConversationExportFilename`, `loadMessageDensityPreference`, `saveMessageDensityPreference`, and `getMessageDensityClasses` in `src/lib/ui-polish.test.ts` (depends on T007, T008)

**Checkpoint**: User Stories 1 and 2 are complete; zero dead density or `.txt` export code remains.

---

## Phase 3: Verification & Polish

**Purpose**: Confirm zero TypeScript, frontend test, or Rust cryptographic regressions per `quickstart.md`.

- [X] T015 Run `npm test`, `npm run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` and verify all checks pass per `specs/008-simplify-chat-header/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (US1)** and **Phase 2 (US2)**: Mostly independent; both touch `src/components/chat/ChatHeader.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/lib/timeline.ts`, `src/components/chat/ChatHeader.test.tsx`, and `src/lib/ui-polish.test.ts`, so run Phase 1 before Phase 2 (or batch per-file edits cleanly).
- **Phase 3 (Verification)**: Depends on all tasks in Phase 1 and Phase 2.

### Parallel Opportunities

- **Within US1**: T001 and T002 run in parallel; after T003, tests T004, T005, and T006 run in parallel.
- **Within US2**: T007, T008, and T009 run in parallel; T010 and T011 run in parallel after T009/T001; T013 and T014 run in parallel after T011/T007/T008.

### Parallel Example: User Story 2

```text
# Batch 1 (independent files):
T007: Remove density preference helpers in src/lib/preferences.ts
T008: Remove .txt export helpers in src/lib/timeline.ts
T009: Inline comfortable spacing in src/components/chat/MessageBubble.tsx

# Batch 2 (component prop cleanup):
T010: Remove density prop in src/components/chat/MessageTimeline.tsx
T011: Remove density/export buttons & props in src/components/chat/ChatHeader.tsx

# Batch 3 (wiring + tests):
T012: Remove state, handler, imports, and props in src/App.tsx
T013: Update src/components/chat/ChatHeader.test.tsx
T014: Update src/lib/ui-polish.test.ts
```

## Implementation Strategy

- **MVP First**: Complete Phase 1 (US1) to clean up header fingerprint, header epoch suffix, and timeline epoch dividers.
- **Full Delivery**: Complete Phase 2 (US2) to remove compact spacing toggle, `.txt` export button, and dead helper code, then run Phase 3 verification (`T015`).
