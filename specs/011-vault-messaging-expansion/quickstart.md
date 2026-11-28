# Quickstart & Validation Guide: Vault Messaging Expansion & Desktop Security Suite

**Feature**: `011-vault-messaging-expansion` | **Date**: 2026-11-27

Use this guide after implementation to verify every functional requirement (FR-001 through FR-011), security invariant, and measurable outcome (SC-001 through SC-008).

---

## Prerequisites

- Windows 10 (1903+) or Windows 11 desktop environment.
- Rust toolchain + Node.js 20+ installed.
- Database migration `supabase/migrations/0007_vault_messaging_expansion.sql` applied to target Supabase instance (or run automated suites against `LocalLoopbackStore`).
- Two isolated desktop profiles for interactive two-user tests via `PRIVATE_TALK_PROFILE`:
  - Profile A: `$env:PRIVATE_TALK_PROFILE = "alice"; npm run tauri dev`
  - Profile B: `$env:PRIVATE_TALK_PROFILE = "bob"; npm run tauri dev`

---

## Automated Verification Commands

Run all three test/build gates from repository root:

```powershell
# 1. Frontend TypeScript typecheck + production Vite bundle
npm run build

# 2. Frontend unit & component tests (formatting blocks, alert modes, titlebar, multi-select, search UI)
npm test

# 3. Rust crypto, DPAPI, search index, outbox, contact consent/block, recovery key & negative tests
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected: Zero compiler errors, zero test failures, and all negative/adversarial tests pass (tampered file save rejected, non-media `privatetalk-media://` returns 415, blocked user DM/group/request rejected, wrong recovery key / wrong current password rejected, unverified message forward rejected, locked session search/outbox rejected).

---

## End-to-End Validation Scenarios

### 1. General Encrypted File Attachments (FR-001 / SC-001)
1. In an active chat, attach a `.pdf`, a `.zip`, and a `.ts` source file (<= 50 MB) via picker and drag-and-drop.
2. Confirm each renders as a structured file card (filename, type badge, size, Save button) rather than broken media.
3. Click **Save** on the PDF, pick a destination, and confirm exact byte match without auto-opening.
4. Attach a benign renamed `.bat` or `.exe` test file; click **Save** and confirm an explicit executable safety warning dialog appears before the Save picker opens.
5. Verify in `cargo test` that tampered ciphertext bytes fail closed and never write to disk, and that `privatetalk-media://` returns `415` for non-media MIME types.

### 2. Auto-Lock on Windows Lock & Idle Timeout (FR-002 / SC-002)
1. Open Profile & Settings -> Security. Confirm `"Lock when Windows locks"` is enabled by default and set Idle Auto-Lock to `5 min`.
2. Press `Win+L` to lock Windows, then unlock Windows. Confirm Bloop is already on the Vault Locked screen (`<500 ms` seal time) with all modals/media viewers closed.
3. Unlock with password; leave machine untouched past the idle threshold (or verify `should_idle_lock` boundary tests in `cargo test`) and confirm automatic transition to Vault Locked.

### 3. Contact Requests, Removal & Blocking (FR-003 / SC-003)
1. Profile A sends a contact request to Profile B by exact username. Confirm A sees an outgoing Pending request and cannot start a DM or add B to a group.
2. Profile B sees the incoming request; test **Decline** (disappears, no contact created).
3. Profile A re-requests; Profile B clicks **Accept**. Confirm mutual contacts appear for both and DM/group creation succeeds.
4. Profile B removes Profile A; confirm contact disappears for both and new group addition is rejected.
5. Profile B blocks Profile A; confirm A's future requests, DM starts, and group invites fail closed. Unblock A and confirm A is NOT auto-restored as a contact.

### 4. Encrypted Full-History & Global Search (FR-004 / SC-004)
1. Populate two conversations with >100 messages each (including an old unique keyword in message #10 and an attached filename).
2. Press `Ctrl+F` inside Conversation A, search for message #10's keyword, confirm match returns in `<1s`, and click the match to jump directly to message #10.
3. Open Global Search (`Ctrl+K` / message search tab), search for a keyword present in both conversations and for an attachment filename; click a result to switch chats and scroll to the matched message.
4. Edit a message and remove another; confirm search reflects edited text and never returns removed or `verification_failed` messages.
5. Trigger Quick Lock and Sign Out; confirm no plaintext search files exist under `%LOCALAPPDATA%\PrivateTalk\`.

### 5. Offline Outbox Queue & Retry (FR-005 / SC-005)
1. Disconnect network; send two text messages (one a reply) across two conversations.
2. Confirm both appear inline with Queued/Pending badges and persist when switching between conversations.
3. Reconnect network; confirm both flush automatically in submission order within 5 seconds and transition to verified messages.
4. Queue a local file attachment offline, delete/move the source file before reconnecting, reconnect, and confirm the entry transitions cleanly to **Failed** with working **Retry** and **Cancel** buttons.

### 6. Fenced Code Blocks, Blockquotes & Forwarding / Multi-Select (FR-006, FR-010 / SC-006)
1. Send a message containing a triple-backtick code block (` ```rust `) with indentation and a `> quote` block.
2. Confirm monospace horizontal-scroll rendering, language label, one-click **Copy** (`"Copied"` confirmation), and blockquote styling in both timeline and pinned view.
3. Enter Multi-Select mode, select 2 verified messages (including one with an attachment), click **Forward**, choose another conversation, and confirm arrival encrypted with a `"Forwarded"` label.
4. Confirm `verification_failed` and `removed` messages cannot be selected or forwarded.
5. Select 2 own messages and bulk-**Remove** in one confirmed action.

### 7. Password Change & Offline Recovery Key (FR-007, FR-008 / SC-007)
1. Open Profile & Settings -> Security -> **Generate Offline Recovery Key**; verify current password prompt, one-time display, copy/confirmation step, and that regenerating invalidates the previous key.
2. Change password via **Change Password** (test wrong current password fails closed first); sign out and sign in with the new password; confirm 100% decryption of historical messages.
3. Sign out, click **Recover with Recovery Key** on the Sign-In screen; test an invalid recovery key fails closed; then submit the valid saved recovery key + a new password and confirm immediate sign-in with all prior encrypted chats intact.

### 8. Notification Sounds, Mentions-Only Mode & Custom Titlebar (FR-009, FR-011 / SC-008)
1. Set a group chat's alert mode to **Mentions Only** and enable Notification Sounds in Settings.
2. From Profile B, send a normal message to the group -> confirm zero notification, sound, or toast for Profile A.
3. From Profile B, send `@<profile_a_username>` and a direct reply to Profile A -> confirm notification and subtle chime fire per Notification Privacy settings.
4. Quick Lock Profile A and send `@<profile_a_username>` -> confirm zero alert fires while locked.
5. Inspect the custom frameless titlebar in both Dark and Light modes and at 100%, 150%, and 200% Windows DPI scaling: test drag-move, double-click maximize/restore, Aero Snap, Minimize/Maximize/Close (`close_to_tray`), and verify caption controls remain usable while the focus-loss privacy blur obscures the workspace below.

---

## Reference Links

- Specification: `specs/011-vault-messaging-expansion/spec.md`
- Implementation Plan: `specs/011-vault-messaging-expansion/plan.md`
- Data Model: `specs/011-vault-messaging-expansion/data-model.md`
- Tauri IPC Contract: `specs/011-vault-messaging-expansion/contracts/tauri-ipc.md`
- Supabase Schema & Realtime Contract: `specs/011-vault-messaging-expansion/contracts/supabase-schema-and-realtime.md`
