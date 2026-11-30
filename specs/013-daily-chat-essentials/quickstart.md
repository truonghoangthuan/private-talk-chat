# Quickstart Validation Guide: Daily Chat Essentials & Desktop Usability Suite

**Feature**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Plan**: [plan.md](plan.md)

Use this guide to run automated checks and verify all 10 user stories end-to-end against [data-model.md](data-model.md) and the interfaces in [contracts/tauri-ipc.md](contracts/tauri-ipc.md) and [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md).

---

## 1. Prerequisites & Setup

1. **Toolchain**: Windows 10/11 (`x86_64-pc-windows-msvc`), Rust stable (`cargo`), Node.js 20+ (`npm`), WebView2 runtime.
2. **Database Migration** (for live Supabase validation; offline loopback tests run automatically without env vars):
   - Apply `supabase/migrations/0010_group_polls.sql` to your Supabase project after `0009_audit_remediation_hardening.sql`.
   - Confirm `public.poll_votes` and `public.poll_closures` have RLS enabled and appear in `supabase_realtime`.
3. **Install frontend dependencies** (no new packages required):
   ```powershell
   npm install
   ```

---

## 2. Automated Verification Commands

Run all three verification suites before claiming completion:

```powershell
# 1. Frontend TypeScript strict check + Vite production bundle
npm run build

# 2. Frontend unit & component tests (Vitest)
npm test

# 3. Rust unit, integration & fail-closed security tests (includes daily_chat_essentials_security.rs)
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected Outcome**: All TypeScript checks, Vite build, Vitest tests, and Cargo tests exit `0` with zero skipped security gates.

---

## 3. Manual End-to-End Desktop Validation

Launch two isolated Windows profiles side-by-side (`User A` and `User B`, plus optional `User C` for group tests):

```powershell
# Terminal 1 (User A)
$env:PRIVATE_TALK_PROFILE = "alice"
npm run tauri dev

# Terminal 2 (User B)
$env:PRIVATE_TALK_PROFILE = "bob"
npm run tauri dev
```

### Scenario 1 — Multi-File Queue & Pre-Send Image Preview (`US1` / `FR-001`)
1. Open a conversation as `User A`; select 2 images + 1 PDF via the multi-select file picker, then drag-and-drop a 4th image and paste 2 screenshots from clipboard.
2. **Verify**: Pre-send strip displays visual thumbnails for all images, distinct filenames for the 2 clipboard pastes, and a structured size/type chip for the PDF; zero unencrypted temp preview files appear in `%TEMP%`.
3. Drop an oversized file (`>50 MB`) or an 11th file and verify an inline error appears without clearing already-staged files or drafted text.
4. Remove 1 image, type a caption (with an active reply target), and send.
5. **Verify**: Caption + reply target attach to the first delivered message, remaining encrypted attachments deliver sequentially in order, and disconnecting mid-batch queues remaining items cleanly in the offline outbox with Retry/Cancel on failed items.

### Scenario 2 — Shared Files & Shared Links in Vault Inspector (`US2` / `FR-002`)
1. In a chat with `>60` messages, send a PDF, an executable script (`.ps1` or `.exe`), 2 messages containing `https://` URLs, 1 image, and 1 message with a link that you then Remove.
2. Open **Vault Inspector** and switch between `Media`, `Files`, and `Links`.
3. **Verify**:
   - `Media` lists the image; `Files` lists the PDF and script (Save prompts destination path, never auto-opens, and shows executable safety warning before saving the script).
   - `Links` lists both active URLs with open action and working Jump-to-Message navigation (loading historical context if off-page), while excluding the removed message.
   - Network inspection confirms zero plaintext filenames or URLs were sent in queries to Supabase.

### Scenario 3 — Availability Status, Short Note & Do Not Disturb (`US3` / `FR-003`)
1. As `User A`, click the avatar/status badge in `UserStatusDock`, select **Do Not Disturb**, and enter status note `"Deep work"`.
2. **Verify**: `User B` sees `User A`'s red DND indicator and `"Deep work"` note within 2 seconds in the sidebar, chat header, and Vault Inspector member list.
3. Unfocus `User A`'s window and send a normal message plus a group `@all` message from `User B`.
4. **Verify**: Zero Windows desktop notifications, zero in-app toasts, and zero chimes fire on `User A`, while unread counts update normally.
5. Quick-Lock `User A` and confirm `User B` sees `Away` (note hidden); unlock and confirm `DND` + `"Deep work"` restore; clear note or sign out and confirm immediate removal / `Offline` state.

### Scenario 4 — Reaction Details ("Who Reacted") & Offline Emoji Search (`US4` / `FR-004`)
1. Have `User A` and `User B` react with the same emoji on a verified message; hover or focus the reaction pill.
2. **Verify**: Tooltip/popover shows `"You"` and the peer's display name with zero network requests on hover.
3. Open both the composer emoji picker and message reaction picker, search `"rocket"` and `"heart"`, and browse categories while monitoring DevTools Network tab.
4. **Verify**: Instant filtering (`<100 ms`), zero external network requests, recent emojis update, and applying a catalog emoji syncs encrypted/signed to peers.

### Scenario 5 — Saved Messages / Bookmarks (`US5` / `FR-005`)
1. Bookmark 1 DM message and 1 group file message as `User A`; open the sidebar **Saved** tab.
2. **Verify**: Both appear newest-saved first with conversation title, sender, preview, `Jump`, and `Unsave`. Clicking `Jump` navigates directly to the message.
3. Edit the first message and confirm Saved reflects the edited text; remove the second message (or leave the group) and confirm it disappears from Saved.
4. Trigger Quick Lock (`Ctrl+L`) and verify Saved bookmarks are concealed and backend `bookmark_list` fails closed (`SESSION_LOCKED`). Sign out and verify `session.dpapi` is deleted and bookmarks are completely purged.

### Scenario 6 — Chat Archiving, Timed Mute & Sidebar Filters (`US6` / `FR-006`)
1. Archive an unmuted conversation from its sidebar context menu; switch sidebar filter pills across `All`, `Unread`, `Groups`, and `Archived`.
2. **Verify**: Archived chat leaves `All` and appears under `Archived` (pinned ordering preserved in active tabs). Have `User B` send a new message and confirm the unmuted chat auto-unarchives back into `All`.
3. Mute a group chat for `1 hour` (or test shorter expiry via Rust test), verify remaining mute status appears in alert controls, confirm notifications stay silent while active, and confirm closing/reopening Bloop after expiration restores the prior alert mode (`All Messages` or `Mentions Only`).
4. Archive a muted conversation and verify incoming messages keep it archived.

### Scenario 7 — Launch at Windows Startup Minimized to Tray (`US7` / `FR-007`)
1. Open **Profile & Settings** and toggle **Start Bloop when Windows signs in** ON.
2. **Verify**: No UAC admin prompt appears; `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` contains `"Bloop"` (or `"Bloop_alice"` under `PRIVATE_TALK_PROFILE=alice`) pointing to the executable with `--startup-minimized`.
3. Launch the built binary manually with `--startup-minimized`.
4. **Verify**: Window starts hidden in the Windows system tray (no desktop popup flash), honors existing session lock and notification privacy rules, and clicking the tray icon restores and focuses the window.
5. Toggle the setting OFF and verify the HKCU Run value is cleanly removed.

### Scenario 8 — Read-Receipt & Typing Privacy Toggles + Group `@all` (`US8` / `FR-008`, `FR-009`)
1. On `User A`, disable **Send read receipts** and **Show typing indicators** in Settings.
2. Have `User B` send a message; open the chat and type in the composer as `User A`.
3. **Verify**: `User B` receives zero typing indicator and zero seen receipt; `User A`'s local unread badge clears and remains `0` across an app restart, while subsequent new messages from `User B` accurately increment `User A`'s unread badge.
4. Set `User B`'s group alert mode to `Mentions Only` and ensure `User B` is unlocked, unfocused, and `Available`. Have `User A` type `@a` to autocomplete `@all` and send `"@all deployment starting"`.
5. **Verify**: `User B` sees the `@all` highlight and receives the alert/chime (and stays silent when `Muted`, `DND`, or Quick-Locked).

### Scenario 9 — Lightbox Gallery Navigation (`US9` / `FR-010`)
1. Open a conversation with 5 verified images/videos; click the 3rd item from either the timeline or Vault Inspector.
2. **Verify**: Lightbox displays `3 / 5`, Previous/Next buttons, and navigates cleanly via `ArrowLeft`/`ArrowRight`.
3. Zoom in on an image, press `ArrowRight`, and confirm zoom resets to `100%` and Copy/Save target the 4th item. Confirm boundary buttons disable at `1 / 5` and `5 / 5`.
4. Remove the active media item from another client while lightbox is open and confirm the lightbox advances cleanly or closes if none remain.

### Scenario 10 — End-to-End Encrypted Group Quick Polls (`US10` / `FR-011`)
1. In a group chat, click the composer Poll button, enter a question and 3 options (`Single choice`), and send.
2. **Verify**: Raw `public.messages` row contains only encrypted ciphertext (`0` plaintext bytes of question or options).
3. Have `User A` and `User B` vote on different options, then switch and retract votes.
4. **Verify**: Live counts, percentage bars, and voter names update in real time for all members; raw `public.poll_votes` rows contain only ciphertext.
5. Verify a non-creator / non-host member cannot close the poll (`FORBIDDEN`). Have the poll creator (or group host) click **Close Poll** and verify the poll displays `Closed` with final tallies and rejects subsequent vote attempts fail-closed.
