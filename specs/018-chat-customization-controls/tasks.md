# Tasks: Chat Customization & Workspace Controls

**Input**: Design documents from `specs/018-chat-customization-controls/`  
**Prerequisites**: `plan.md`, `spec.md`, `research.md`, `data-model.md`, `contracts/tauri-ipc.md`, `contracts/supabase-schema-and-realtime.md`, `quickstart.md`

**Tests**: Required by Constitution Principle V for all cryptography, storage, protocol, RPC, and fail-closed UI boundaries, plus targeted Vitest component/unit tests for each user story.

**Organization**: Tasks are grouped by user story (P1 → P2 → P3) so each story is independently implementable and testable.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies on incomplete tasks)
- **[Story]**: User story label (`[US1]`..`[US5]`) for story phases only; omitted in Setup, Foundational, and Polish phases
- Exact file paths included in every task

---

## Phase 1: Setup (Database Schema & RPC Migration)

**Purpose**: Create the single PostgreSQL migration adding encrypted chat background columns, storage delete RLS hardening, and atomic activity-notice RPCs shared by US1 and US2.

- [X] T001 Create migration `supabase/migrations/0015_chat_customization_controls.sql` adding nullable `bg_id` (`uuid`), `bg_epoch` (`integer`, CHECK `>= 1`), `bg_updated_by` (`uuid` FK `public.profiles(id)`), `bg_object_path` (`text`, CHECK no `..` and `= id::text || '/bg_' || bg_id::text || '.enc'`), `bg_nonce` (`bytea`, CHECK `octet_length = 12`), `bg_ciphertext` (`bytea`, CHECK `octet_length BETWEEN 1 AND 2048`), `bg_signature` (`bytea`, CHECK `octet_length = 64`), `bg_updated_at` (`timestamptz`) plus all-null-or-all-non-null tuple constraint `conversations_bg_tuple` on `public.conversations`; tightening `chat_media_delete_member` storage RLS with `NOT public.is_direct_conversation_blocked(...)`; adding `SECURITY DEFINER` RPC `public.set_conversation_background(...)` (membership, block, `NOT needs_rekey`, no-op reset guard, notice payload checks 12B/1..=4096B/64B, atomic `conversations` update + `messages` insert with `expires_at = NULL`); and dropping/recreating `public.rename_group_conversation` and `public.update_group_avatar` with trailing `DEFAULT NULL` atomic notice parameters and no-op suppression guards.

---

## Phase 2: Foundational (Blocking Shared Envelopes & DTO Contracts)

**Purpose**: Extend shared system notice envelopes, DTOs, and timeline grouping rules required before US1 and US2 implementation.

**⚠️ CRITICAL**: Complete before starting US1 or US2. (US3, US4, and US5 are client/topic-scoped and have no dependency on Phase 1 or Phase 2.)

- [X] T002 Extend `SystemNoticeEnvelope` in `src-tauri/src/crypto/aead.rs` with `ChatBackgroundChanged { is_reset: bool }`, `GroupNameChanged { new_name: String }`, and `GroupAvatarChanged { is_removed: bool }`, and enforce fail-closed validation in `verify_and_decrypt_message` (`GroupNameChanged.new_name` trimmed, non-empty, no control chars, `1..=80` Unicode chars; all notice variants require `text`, `attachment`, `poll`, `link_preview`, `reply_*`, `expires_at` all `None` and `is_forwarded == false`).
- [X] T003 [P] Extend `SystemNoticeDto` with the three new variants and add `background_url: Option<String>` and `#[serde(default)] background_verification_failed: bool` to `ConversationDto` in `src-tauri/src/commands/dto.rs`.
- [X] T004 [P] Mirror `SystemNoticeDto` union variants (`chat_background_changed`, `group_name_changed`, `group_avatar_changed`) and `ConversationDto` fields (`background_url?: string | null`, `background_verification_failed?: boolean`) in `src/lib/types.ts`.
- [X] T005 Update `system_notice_to_dto` and `system_notice_preview` for all three new variants in `src-tauri/src/commands/messages/mod.rs`, and update `canGroupMessages` (never group rows with `system_notice`) plus `sameMessageSurface` in `src/lib/timeline.ts`.

**Checkpoint**: Shared notice envelopes, DTOs, and SQL migration ready — US1 and US2 can proceed.

---

## Phase 3: User Story 1 - Shared Custom Chat Background Image with Attribution (Priority: P1) 🎯 MVP

**Goal**: Any participant in a direct chat, group chat, or Saved Notes can set a custom E2EE local image (`PNG`/`JPEG`/`WEBP`/`GIF`, <= 10 MiB) as the shared conversation background or reset to default, synced in real time with an authenticated timeline notice, readability scrim, focus-loss privacy blur, and strict fail-closed verification.

**Independent Test**: Pick a valid local image in a 2-participant conversation, verify both participants see the updated background with readable contrast and an attributed timeline notice (respecting local nicknames), confirm background isolation across conversations and focus-loss blur coverage, confirm invalid/oversized files fail without emitting notices, then reset to default and verify revert + reset notice.

### Backend & Crypto Implementation for User Story 1

- [X] T006 [US1] Implement `EncryptedChatBackgroundEnvelope` (`mime_type` allowlist `image/png|image/jpeg|image/webp|image/gif`, `size_bytes` `1..=10_485_760`, 12B base64 `media_nonce`, 32B base64 `media_sha256`), domain-separated HKDF/AAD/Ed25519 helpers (`privatetalk-bg-meta-aead-v1`, `privatetalk-bg-media-aead-v1`, `privatetalk-bg-sig-v1`), `encrypt_and_sign_chat_background`, `verify_and_decrypt_chat_background_meta`, and `decrypt_chat_background_media` (Ed25519 before metadata AEAD; SHA-256 before blob AEAD; exact `size_bytes` match) in `src-tauri/src/crypto/aead.rs`.
- [X] T007 [P] [US1] Add the eight nullable `bg_*` fields (`#[serde(default)]`) to `ConversationRow` in `src-tauri/src/supabase/mod.rs` and `RemoteConversationDto` (with `pg_bytea_to_vec` conversion) in `src-tauri/src/supabase/postgrest/mod.rs`, updating struct initializers in `src-tauri/src/commands/conversations.rs`.
- [X] T008 [US1] Implement `rpc_set_conversation_background` (PostgREST RPC + `LocalLoopbackStore` parity enforcing membership, direct-chat block check, `NOT needs_rekey`, no-op reset when `bg_id` already `None`, path validation `<conv_id>/bg_<bg_id>.enc`, bytea length checks, and atomic `conversations` update + `messages` notice insert) in `src-tauri/src/supabase/postgrest/conversations.rs`.
- [X] T009 [US1] Implement `conversation_set_background_core`, `conversation_set_background` command, `load_verified_background_bytes` (single-flight via `DecryptedMediaCache.inflight`, post-decrypt magic-byte verification, `Arc<Zeroizing<Vec<u8>>>` RAM caching), file validation (`1..=10_485_760` bytes, magic-byte MIME, `extract_image_dimensions` `1..=16384` px), no-op reset suppression, old blob deletion & cache eviction, and batched `bg_updated_by`/`bg_epoch` metadata verification in `build_conversation_dto_with_unread` & `conversation_list_core` in `src-tauri/src/commands/conversations.rs`.
- [X] T010 [US1] Add `parse_bg_uri_path` and `MediaProtocolSync::FetchBackground(Uuid, Uuid)` for `privatetalk-media://localhost/bg/<conversation_id>/<bg_id>` (enforcing `is_session_unlocked()` `403` before and after async fetch, `Cache-Control: no-store`, fail-closed `404` on error) and register `commands::conversations::conversation_set_background` in `tauri::generate_handler!` in `src-tauri/src/lib.rs`.

### Frontend Implementation for User Story 1

- [X] T011 [P] [US1] Add `conversationSetBackground(conversationId, imageFilePath)` IPC wrapper and `pickBackgroundImageFile()` native dialog filtered to `["png", "jpg", "jpeg", "webp", "gif"]` in `src/lib/tauri-client.ts`.
- [X] T012 [P] [US1] Render `chat_background_changed` system notices (`"${senderDisplay} changed the chat background"` / `"${senderDisplay} reset the chat background to default"`, respecting `contactNicknames`) with crisp pill styling in `src/components/chat/MessageBubble.tsx`.
- [X] T013 [P] [US1] Add `backgroundUrl`, `backgroundVerificationFailed`, and `onBackgroundError` support to `src/components/chat/MessageTimeline.tsx`: render full-bleed `object-cover` `<img>` behind the scroll region with theme contrast scrim (`bg-[var(--bg-canvas)]/70`), translucent pill surfaces on date dividers/empty state when active, hide/blur layer when `!isWindowFocused`, and revert to default with `"Custom chat background failed integrity verification and was blocked."` banner on `backgroundVerificationFailed` or `<img>` `onError`.
- [X] T014 [P] [US1] Add **Chat background** customization section (thumbnail preview when set, Set/Change Background picker button, Reset button when active, inline error alert, available for direct, group, and Saved Notes) in `src/components/chat/VaultInspector.tsx`.
- [X] T015 [US1] Wire `handleSetConversationBackground` and pass `background_url` / `background_verification_failed` props between `VaultInspector` and `MessageTimeline` in `src/App.tsx`.

### Verification & Security Tests for User Story 1

- [X] T016 [US1] Create `src-tauri/tests/chat_customization_security.rs` covering US1 positive & adversarial cases: E2EE background roundtrip across direct/group/Saved Notes, tampered Ed25519 signature / metadata ciphertext / blob SHA-256 / cross-conversation `bg_object_path` fail-closed rejection, `privatetalk-media://localhost/bg/...` locked-session `403` & `Cache-Control: no-store`, unsupported/corrupted/oversized (`> 10_485_760` bytes) file rejection without notice, blocked direct peer rejection, no-op reset suppression, group epoch rotation excluding removed member from new backgrounds, newly added member decrypting active background, and RAM cache purge on group leave.
- [X] T017 [P] [US1] Add Vitest tests for `chat_background_changed` notices (with local nickname), custom background rendering + `onError` / `background_verification_failed` fail-closed fallback banner, and VaultInspector Set/Reset background controls in `src/components/chat/MessageTimeline.test.tsx` and `src/components/chat/VaultInspector.test.tsx`.

**Checkpoint**: User Story 1 (MVP) is complete, E2EE-verified, and independently testable.

---

## Phase 4: User Story 2 - Group Name & Avatar Change Notices (Priority: P1)

**Goal**: Renaming a group or setting/replacing/removing a group avatar atomically emits an authenticated E2EE timeline activity notice naming the actor (respecting local nicknames) and fails closed on verification failure, while suppressing no-ops and initial group creation notices.

**Independent Test**: In a multi-member group, rename the group, submit the unchanged name (verify no duplicate notice), set/replace the group avatar, and remove the group avatar; confirm all members see real-time and post-reload notices naming the actor with local nickname support.

### Implementation for User Story 2

- [X] T018 [US2] Update `rename_group` and `rpc_update_group_avatar` in `src-tauri/src/supabase/postgrest/conversations.rs` (both PostgREST RPC calls and `LocalLoopbackStore` parity) to accept optional encrypted notice payload (`Option<EncryptedNoticeInput>`) and enforce `NOT needs_rekey`, epoch match, payload length bounds (`12B` / `1..=4096B` / `64B`), no-op suppression (unchanged name / removing already-absent avatar), and atomic `messages` insert (`expires_at = NULL`).
- [X] T019 [US2] Update `conversation_rename_group_core` / `conversation_rename_group` and `conversation_update_group_avatar_core` / `conversation_update_group_avatar` in `src-tauri/src/commands/conversations.rs` to check no-op before RPC, call `ensure_group_rekeyed_for_send`, encrypt & Ed25519-sign `SystemNoticeEnvelope::GroupNameChanged { new_name }` or `GroupAvatarChanged { is_removed }`, record `notice_msg_id` in `recent_sent_ids`, emit `realtime:message_upsert` alongside `realtime:conversation_updated`, clean up uploaded avatar on RPC error, and keep `conversation_create_group_with_identity_core` passing `None` notice.
- [X] T020 [P] [US2] Render `group_name_changed` (`${senderDisplay} changed the group name to "${new_name}"`) and `group_avatar_changed` (`${senderDisplay} changed the group avatar` / `${senderDisplay} removed the group avatar`) notices respecting `contactNicknames` in `src/components/chat/MessageBubble.tsx`.

### Verification & Security Tests for User Story 2

- [X] T021 [US2] Extend `src-tauri/tests/chat_customization_security.rs` with US2 tests: group rename notice, group avatar set/replace/remove notices, initial group creation emits zero avatar notices, saving identical group name or removing absent avatar emits zero notices, tampered `GroupNameChanged` (`""`, `> 80` chars, control chars, bad signature) fails closed (`DecryptionStatus::VerificationFailed`), and historical notices retain departed member display name.
- [X] T022 [P] [US2] Add Vitest tests for `group_name_changed` and `group_avatar_changed` notice rendering (including local contact nickname resolution and `verification_failed` fail-closed block) in `src/components/chat/MessageTimeline.test.tsx`.

**Checkpoint**: User Stories 1 and 2 are both independently functional and security-verified.

---

## Phase 5: User Story 3 - Collapsible Left Sidebar (Priority: P2)

**Goal**: Users can completely collapse the left sidebar to reclaim full horizontal conversation width via button or `Ctrl/Cmd + \`, reopen it via an always-visible top-left button (with unread badge when collapsed, including empty state), and persist collapsed state independently of the saved resized sidebar width.

**Independent Test**: Resize sidebar to ~360 px, collapse via button or `Ctrl+\`, verify full-width conversation + top-left expand button + unread badge on incoming message, restart app to verify persisted collapsed state and empty-state expand access, then expand and verify exact ~360 px width restoration.

### Implementation for User Story 3

- [X] T023 [P] [US3] Add `loadSidebarCollapsed(): boolean` and `saveSidebarCollapsed(collapsed: boolean): void` (`bloop:sidebar-collapsed`, never modifying `bloop:sidebar-width`) in `src/lib/preferences.ts`, and add `{ keys: "Ctrl/Cmd + \\", description: "Collapse or expand the left sidebar" }` to `KEYBOARD_SHORTCUTS` in `src/lib/composer.ts`.
- [X] T024 [P] [US3] Add `sidebarCollapsed?: boolean` prop to `src/components/layout/AppShell.tsx` so when collapsed both `<aside>` and the resize separator `<div role="separator">` are cleanly unmounted (zero width, no hidden tab stops) while preserving `sidebarWidth` state on expand.
- [X] T025 [P] [US3] Add top-left sidebar toggle button (`PanelLeftOpen` / `PanelLeftClose`, `aria-expanded={!sidebarCollapsed}`, non-drag button, unread indicator badge `1..99+` when `sidebarCollapsed && unreadConversationCount > 0`) in `src/components/layout/Titlebar.tsx`, and add a matching collapse button in `src/components/layout/Sidebar.tsx` header.
- [X] T026 [US3] Wire `sidebarCollapsed` state (`loadSidebarCollapsed` / `saveSidebarCollapsed`), non-archived unread conversation count (real + manually unread), `Ctrl/Cmd + \` shortcut handler, auto-expand when pressing `/` filter shortcut while collapsed, and `Titlebar`/`AppShell`/`Sidebar` props in `src/App.tsx`.

### Verification Tests for User Story 3

- [X] T027 [P] [US3] Add Vitest unit & component tests for `loadSidebarCollapsed`/`saveSidebarCollapsed`, `bloop:sidebar-width` preservation, `KEYBOARD_SHORTCUTS` entry, `AppShell` collapse/expand unmount behavior, and `Titlebar` expand button + unread badge in `src/lib/ui-polish.test.ts` and `src/components/layout/Sidebar.test.tsx`.

**Checkpoint**: User Story 3 is independently functional and tested.

---

## Phase 6: User Story 4 - Zoom & Drag Pan in Image Viewer (Priority: P2)

**Goal**: Users viewing an image in `MediaLightbox` zoomed above 100% can smoothly press-and-drag to pan within clamped image/viewport bounds without accidentally closing the viewer on pointer release, reset pan on zoom-to-100%/switch/close, re-clamp on window resize, and remain blocked from zooming/panning hidden spoiler images.

**Independent Test**: Open an image in `MediaLightbox`, zoom > 100%, drag to all four corners confirming grab/grabbing cursors, clamping, and no backdrop dismiss on release, reset zoom / switch image confirming pan returns to `{ x: 0, y: 0 }`, and verify hidden spoiler images block all zoom and pan interactions.

### Implementation for User Story 4

- [X] T028 [P] [US4] Add `LightboxPanOffset` interface and pure `clampLightboxPan(offset, zoom, imageWidth, imageHeight, viewportWidth, viewportHeight)` helper (`{ x: 0, y: 0 }` when `zoom <= MIN_LIGHTBOX_ZOOM`; clamps `|x| <= max(0, (imageWidth * zoom - viewportWidth) / 2)` and `|y| <= max(0, (imageHeight * zoom - viewportHeight) / 2)`) in `src/lib/timeline.ts`.
- [X] T029 [US4] Implement pointer drag-to-pan in `src/components/chat/MediaLightbox.tsx`: track `pan` & `isDragging` via Pointer Events (`setPointerCapture`), `draggable={false}`, `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`, disable CSS transition while dragging, `cursor-grab`/`cursor-grabbing` cues, suppress backdrop click after drag (> 3 px movement), re-clamp on zoom & `window` `resize`, reset pan on zoom `<= 1` / reset / item change / spoiler hide / close, and guard keyboard `+`/`-`/`0` plus zoom toolbar when `isLightboxBlurred` is true (FR-018).

### Verification Tests for User Story 4

- [X] T030 [P] [US4] Add Vitest tests for `clampLightboxPan` (unzoomed reset, 4-corner clamping, small/ultra-wide axis clamping, resize re-clamp) in `src/lib/ui-polish.test.ts`, and `MediaLightbox` pointer drag-pan, no-close-on-drag-release, pan reset on `0`/reset/next-item, and spoiler zoom/pan lock in `src/components/chat/MediaViewer.test.tsx`.

**Checkpoint**: User Story 4 is independently functional and tested.

---

## Phase 7: User Story 5 - Group Topic 100-Character Maximum Length (Priority: P3)

**Goal**: Enforce a 100-Unicode-character maximum (after trimming) when creating a group or editing its topic, with `X/100` visual feedback in both drawers, while continuing to decrypt and display pre-existing 101–160-character saved topics without error.

**Independent Test**: Verify `X/100` counter in both New Group Chat and Group Settings drawers, confirm 100 Unicode chars (including multi-byte emojis) save cleanly, confirm 101 chars are blocked with clear error feedback, and confirm a pre-existing 120-char saved topic still decrypts and displays until edited.

### Implementation for User Story 5

- [X] T031 [P] [US5] Define `pub const MAX_GROUP_TOPIC_CHARS: usize = 100` and `const MAX_LEGACY_GROUP_TOPIC_CHARS: usize = 160` in `src-tauri/src/crypto/aead.rs` (`validate_group_topic` enforces `1..=100` for `encrypt_and_sign_group_topic`; `validate_group_topic_for_decrypt` enforces `1..=160` for `verify_and_decrypt_group_topic`), and update `sanitize_and_validate_group_topic_input` error message to `"Group topic must be 100 characters or fewer."` in `src-tauri/src/commands/conversations.rs`.
- [X] T032 [P] [US5] Update create and manage topic fields in `src/components/modals/GroupManageDrawer.tsx` to count Unicode characters via `Array.from(groupTopic.trim()).length`, display `X/100` counter (highlighting red when `> 100`) in both modes without UTF-16 `maxLength` truncation (so pre-existing `> 100`-char topics display intact), and reject submission `> 100` chars with `"Group topic must be 100 characters or fewer."`.

### Verification Tests for User Story 5

- [X] T033 [US5] Update group topic write-limit test (`100` accepted, `101` rejected) and add legacy 120-character encrypted topic decrypt-without-error test in `src-tauri/tests/instant_chat_ux_security.rs`, and add Vitest tests for `X/100` create/manage counters, multi-byte emoji counting, `> 100` rejection, and pre-existing `> 100`-char display in `src/components/modals/GroupManageDrawer.test.tsx`.

**Checkpoint**: All five user stories are complete and independently verified.

---

## Phase 8: Polish & Cross-Cutting Verification

**Purpose**: Sync canonical project contracts and run all automated security, build, and test gates.

- [X] T034 [P] Sync canonical contracts in `specs/001-private-talk-chat/contracts/tauri-ipc.md` and `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` with the new `conversation_set_background` command, `/bg/<conv_id>/<bg_id>` protocol route, extended `SystemNoticeDto`, `0015` schema/RPCs, and 100-char group topic rule per `AGENTS.md`.
- [X] T035 Run full verification suite (`npm test`, `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml`) and verify all checklist scenarios in `specs/018-chat-customization-controls/quickstart.md` pass with zero errors or warnings.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup — T001)**: No dependencies — start immediately.
- **Phase 2 (Foundational — T002–T005)**: Depends on T001 conceptually (schema matches envelopes); **BLOCKS Phase 3 (US1) and Phase 4 (US2)**.
- **Phase 3 (US1 — T006–T017)**: Depends on Phase 1 & Phase 2.
- **Phase 4 (US2 — T018–T022)**: Depends on Phase 1 & Phase 2; shares `conversations.rs`, `MessageBubble.tsx`, and `chat_customization_security.rs` with US1 (sequence edits to those files or coordinate cleanly).
- **Phase 5 (US3 — T023–T027)**: **No backend dependency** — can execute in parallel with Phases 1–4.
- **Phase 6 (US4 — T028–T030)**: **No backend dependency** — can execute in parallel with Phases 1–5.
- **Phase 7 (US5 — T031–T033)**: **No Phase 1/2 dependency** — can execute in parallel with Phases 1–6 (touches only topic validation in `aead.rs`/`conversations.rs` and `GroupManageDrawer.tsx`).
- **Phase 8 (Polish — T034–T035)**: Runs after all desired stories complete.

### Parallel Opportunities

- **Foundational**: `T003` (`dto.rs`) and `T004` (`types.ts`) run in parallel after `T002`.
- **US1**: `T007` (`supabase/mod.rs`, `postgrest/mod.rs`), `T011` (`tauri-client.ts`), `T012` (`MessageBubble.tsx`), `T013` (`MessageTimeline.tsx`), and `T014` (`VaultInspector.tsx`) all touch distinct files and can run in parallel once Phase 2 finishes.
- **Cross-Story Parallelism**: US3 (`T023–T027`), US4 (`T028–T030`), and US5 (`T031–T033`) modify disjoint frontend files (`preferences.ts`, `AppShell.tsx`, `Titlebar.tsx`, `Sidebar.tsx`, `MediaLightbox.tsx`, `GroupManageDrawer.tsx`) and can progress concurrently alongside US1/US2.

### Parallel Example: User Story 1 Frontend Track

```text
T011 [P] [US1] src/lib/tauri-client.ts
T012 [P] [US1] src/components/chat/MessageBubble.tsx
T013 [P] [US1] src/components/chat/MessageTimeline.tsx
T014 [P] [US1] src/components/chat/VaultInspector.tsx
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1 (`T001`) + Phase 2 (`T002–T005`).
2. Complete Phase 3 (`T006–T017`) — E2EE shared chat background + attribution notice + security tests.
3. **STOP and VALIDATE**: Run `cargo test --manifest-path src-tauri/Cargo.toml` and `npm test` to confirm US1 independently.

### Incremental Delivery

1. **MVP**: Phase 1 + Phase 2 + Phase 3 (US1: E2EE Chat Background & Attribution)
2. **Increment 2**: Phase 4 (US2: Group Name & Avatar Change Notices)
3. **Increment 3**: Phase 5 (US3: Collapsible Left Sidebar) + Phase 6 (US4: Image Viewer Zoom & Drag Pan)
4. **Increment 4**: Phase 7 (US5: Group Topic 100-Char Max) + Phase 8 (Contract Sync & Full Gates)


## Phase 9: Convergence

- [X] T036 Reset `suppressBackdropCloseRef` after the pointerup/click turn (e.g. `setTimeout(..., 0)` / `requestAnimationFrame` plus `onPointerDown` clear) in `src/components/chat/MediaLightbox.tsx` and add a drag-pan + subsequent backdrop-click test in `src/components/chat/MediaViewer.test.tsx` so releasing a pan drag over `<img>` does not swallow the user's next backdrop close click per US4/AC3 / FR-017 (partial)
