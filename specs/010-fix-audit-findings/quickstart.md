# Quickstart Validation Guide: Audit Remediation & Quality Hardening

**Feature**: `010-fix-audit-findings`
**Date**: 2026-11-27

## Prerequisites

- Windows 10/11 development environment with Rust toolchain, Node.js, and project dependencies installed (`npm install`).
- For live Supabase validation: apply `supabase/migrations/0007_audit_remediation.sql` to the target Supabase database and set `PRIVATE_TALK_SUPABASE_URL` / `PRIVATE_TALK_SUPABASE_ANON_KEY`. (Automated Rust tests run self-contained via `LocalLoopbackStore` + mock HTTP tests.)

## Automated Verification Commands

Run all three verification suites from repository root:

```powershell
# 1. Rust unit, integration, and security negative tests
cargo test --manifest-path src-tauri/Cargo.toml

# 2. Frontend TypeScript typecheck + production Vite bundle
npm run build

# 3. Frontend unit & component tests (Vitest)
npm test
```

Expected outcome: 100% of tests pass with zero TypeScript errors and zero Rust warnings on modified modules.

---

## End-to-End Validation Scenarios

### Scenario 1 — Privacy, Quick Lock & Notification Integrity (US1: FR-001, FR-002, FR-003, FR-015)
1. Sign in as User A, mute Conversation X, sign out, and sign back in as User A.
2. Have User B send a message in Conversation X while User A's window is unfocused.
   - **Expected**: Zero desktop notifications fire and taskbar unread badge excludes Conversation X without re-toggling mute.
3. Quick-Lock User A (`Ctrl+L`) and unfocus/minimize the window; have User B send a message in an unmuted conversation and another in muted Conversation X.
   - **Expected**: Unmuted chat produces a sealed `"New encrypted message"` notification with zero sender/plaintext details; muted chat stays completely silent.
4. Simulate an expired JWT (or wait past JWT expiry) while locked, then unlock with password.
   - **Expected**: JWT refreshes automatically, User A's profile avatar remains visible, and live messages/typing/presence resume immediately.
5. Sign out or Quick-Lock, then verify no residual conversation selection, drafts, overlays, or stale version placeholders (`0.4.4`) remain.

### Scenario 2 — Contact Consent, Removal & Blocking (US2: FR-005, FR-006)
1. As User A, submit User B's exact username in Contacts.
   - **Expected**: Pending request created; User A cannot start a DM with or add User B to a group.
2. As User B, decline User A's request; verify no mutual contact exists.
3. Have User A re-request and User B accept; verify both users see each other in Contacts and can start a DM and group.
4. As User B, block User A. Have User A attempt a new contact request, DM start, and group addition.
   - **Expected**: All three fail closed with clear plain-text errors; existing shared group epochs remain intact.
5. As User B, unblock User A.
   - **Expected**: User A is NOT auto-re-added as a contact, and can now submit a new contact request.
6. Test simultaneous mutual requests (A requests B and B requests A before either accepts).
   - **Expected**: Cleanly reconciles into one accepted mutual contact.

### Scenario 3 — Connectivity, >100 Unread Backlog, Manual Unread & Group Errors (US3: FR-004, FR-007, FR-008, FR-009)
1. Disconnect network and inspect the offline banner.
   - **Expected**: States messages cannot be sent until connectivity returns (no claim of queued auto-send).
2. Accumulate 150–250 unread messages in one conversation and open it.
   - **Expected**: Single `mark_conversation_read_up_to` RPC clears unread badge to `0` in <1s without downloading message ciphertexts.
3. Mark a conversation manually unread and navigate to it via `Alt+Up/Down`, `Alt+Shift+Up/Down`, Quick Switcher (`Ctrl+K`), and an in-app toast click.
   - **Expected**: Manual unread dot clears immediately on every path.
4. Open Group Settings, trigger failing add/remove/leave actions, and switch conversations while open.
   - **Expected**: Duplicate in-flight clicks are disabled, plain-text error banner renders in the drawer, and switching conversations resets form/error/confirmation state.

### Scenario 4 — Batched Loads, Pinned Sync & Long History Scroll (US4: FR-010, FR-016)
1. Verify automated Rust tests confirm `conversation_list_core` uses a single `get_latest_messages_for_user` batch and group create/remove/post-leave rekey use batched `get_profiles_cached`.
2. Pin a conversation in the sidebar, immediately press `Ctrl+K` (Quick Switcher) and `Alt+Down`.
   - **Expected**: Sidebar, Quick Switcher, and keyboard cycling share identical pinned-first ordering.
3. Load 300+ messages in a conversation and scroll rapidly through history.
   - **Expected**: Smooth scrolling with zero input lag; jump-to-message still highlights target bubble accurately.

### Scenario 5 — Timeline, Vault Inspector & Modal Ergonomics (US5: FR-011, FR-012, FR-013, FR-014, FR-016)
1. Open the message reaction picker and press `Escape` or click outside.
   - **Expected**: Picker dismisses immediately with zero vertical shift of surrounding messages.
2. Send 3 consecutive messages in a burst and edit the first one.
   - **Expected**: `"Edited"` indicator displays on the first message despite burst grouping.
3. Enable 24-hour clock in Profile & Settings.
   - **Expected**: Timeline timestamps, seen-receipt tooltips, and Vault Inspector pinned message timestamps all render in 24-hour format.
4. Load a conversation with >12 verified attachments and open Vault Inspector.
   - **Expected**: `"Show all (N)"` button expands all loaded attachments.
5. Open Keyboard Shortcuts (`?`), inspect dialog ARIA attributes (`role="dialog"`, `aria-modal="true"`, `aria-labelledby`), then press `Ctrl+K`.
   - **Expected**: Quick Switcher replaces Keyboard Shortcuts cleanly with zero stacked overlays.
6. Have a member voluntarily leave a group and open Vault Inspector as a remaining member.
   - **Expected**: Channel Safety Seal subtly indicates key rotation is pending for the next message.
