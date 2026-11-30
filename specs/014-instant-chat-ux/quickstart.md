# Quickstart Validation Guide: Instant Chat UX & Rich Conversation Context

**Feature Branch**: `014-instant-chat-ux`  
**Spec**: [spec.md](spec.md) | **Data Model**: [data-model.md](data-model.md)  
**Contracts**: [contracts/tauri-ipc.md](contracts/tauri-ipc.md) | [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md)

---

## 1. Prerequisites & Automated Test Gates

Run from the repository root (`c:\work\temp\playground\private-talk-chat`) in PowerShell:

```powershell
# 1. Frontend TypeScript strict check + Vite production bundle
npm run build

# 2. Frontend unit & component tests (Vitest)
npm test

# 3. Rust crypto, SSRF, DPAPI, group topic/avatar & presence security tests
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected**: All three commands exit with code `0`, including adversarial fail-closed tests for tampered link previews, SSRF/loopback/private-IP blocking, tampered group topics, non-member group avatar rejection, last-active opt-out suppression, and status auto-expiry.

### Database Migration (Remote Supabase Environments)

Apply `supabase/migrations/0011_group_identity_and_last_active.sql` before testing against a live Supabase project (local loopback mode mirrors the schema automatically when `PRIVATE_TALK_SUPABASE_URL` is unset).

### Dual-Profile Desktop Validation

Launch two isolated Windows profiles side-by-side to validate end-to-end two-user flows:

```powershell
# Terminal 1 (User A)
$env:PRIVATE_TALK_PROFILE = "alice"
npm run tauri dev

# Terminal 2 (User B)
$env:PRIVATE_TALK_PROFILE = "bob"
npm run tauri dev
```

---

## 2. End-to-End Validation Scenarios

### Scenario 1: Delivery Confirmation (`Sent` -> `Seen`), Double-Click Reply & Quick `👍` Send (US1)

1. In User B's Settings (`Profile & Settings`), disable **Send read receipts**.
2. User A sends `"Status check"` to User B.
   - **Expected**: Bubble transitions from `Sending...` to a distinct `Sent` check indicator within 1 second and remains `Sent` even after User B reads it.
3. Re-enable **Send read receipts** for User B and send a second message from User A; open the chat on User B.
   - **Expected**: User A's indicator transitions from `Sent` to `Seen` (avatar receipt).
4. Double-click the text body of User B's incoming verified message bubble.
   - **Expected**: Composer opens the reply banner targeting that message and focuses the textarea immediately.
5. Double-click a hyperlink, reaction pill, media control, or code block inside a bubble.
   - **Expected**: Reply mode does **not** activate.
6. Clear the composer text and staged attachments, then click the quick-reaction `👍` button.
   - **Expected**: An encrypted `👍` message sends immediately (preserving any active reply target). Typing any character switches the button back to standard `Send`.

### Scenario 2: Top Pinned-Message Banner (US2)

1. Close the Vault Inspector side panel in a conversation with 60+ messages.
2. Pin 3 verified messages (including one older than the initial 50-message page).
   - **Expected**: A single-line pinned banner appears directly below the conversation header showing the newest pin's sender, preview text, `1 of 3`, and a button to open all pins.
3. Click the banner 3 times sequentially.
   - **Expected**: Each click scrolls to and highlights the displayed pinned message (loading historical messages automatically for off-page pins) and advances `1 of 3` -> `2 of 3` -> `3 of 3` -> `1 of 3`.
4. Unpin or remove all 3 pinned messages.
   - **Expected**: Removed/unpinned items disappear immediately; the banner hides completely when zero valid pins remain.

### Scenario 3: Composer Formatting Toolbar & Jumbo Emojis (US3)

1. Highlight text in the composer and click each formatting toolbar button (`Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, `Quote`), then test each button at an empty cursor.
   - **Expected**: Markers wrap the selection (or insert at cursor with caret inside) while keeping keyboard focus in the textarea; sent messages render every style cleanly.
2. Send messages containing: `🔥`, `🎉🙌🏽👨‍👩‍👧‍👦`, `😀😀😀😀`, and `🔥 lit`.
   - **Expected**: Only the 1-emoji and 3-emoji (including skin-tone + ZWJ family sequence) messages render at jumbo scale; the 4-emoji and mixed-text messages render at normal size.

### Scenario 4: Privacy-Safe E2EE Link Previews (US4)

1. Verify **Generate link previews when composing** is enabled (default on) in Settings.
2. Paste a reachable public `https://` article URL into the composer.
   - **Expected**: A text-only preview card (site name, title, short description, no remote images) appears within 2 seconds with a dismiss (`×`) button.
3. Dismiss the card and send; verify the sent bubble shows only the URL text without a preview card.
4. Paste the URL again, keep the preview card attached, and send.
   - **Expected**: User B renders the verified preview card strictly from decrypted payload with **zero** outbound requests from User B's device and zero plaintext URLs stored in Supabase `public.messages`.
5. Edit the sent message to remove the URL (or change it to plain text) and save.
   - **Expected**: The stale link preview card disappears.
6. Paste `http://127.0.0.1:8080`, `http://169.254.169.254/latest/meta-data/`, or disable **Generate link previews when composing** in Settings.
   - **Expected**: No preview request executes and message sending succeeds without delay or error.

### Scenario 5: Group Avatars & Encrypted Group Topics (US5)

1. Create a group with User A and User B, selecting a custom PNG/JPG/WEBP avatar (`<= 5 MiB`) and entering a topic (`"Q4 Launch Room — daily sync at 10:00"`).
   - **Expected**: Both members see the custom avatar in the sidebar, Quick Switcher (`Ctrl+K`), chat header, Vault Inspector, and Group Settings, and see the decrypted topic in the header subtitle and Vault Inspector.
2. Inspect `public.conversations` in Supabase (or loopback store).
   - **Expected**: Only `topic_nonce`, `topic_ciphertext`, and `topic_signature` exist — zero plaintext topic text.
3. Remove a member (triggering epoch rotation) and update the group topic in Group Settings.
   - **Expected**: Remaining members see the new topic under the new epoch; the removed member cannot read the updated topic or download the group avatar.
4. Remove the group avatar and clear the topic.
   - **Expected**: Default group icon restores and topic subtitle disappears across all members.

### Scenario 6: "Last Active" Timestamp & Auto-Expiring Status Notes (US6)

1. Keep **Share last active time** enabled (default on) for User A, then close/sign out User A.
   - **Expected**: User B sees `Active just now` (progressing to `Active 1m ago`, etc.) in the direct chat header, Contacts tab, and shared group member list.
2. Sign User A back in, disable **Share last active time** in Settings, and disconnect User A.
   - **Expected**: User B sees plain `Offline` with no timestamp across all surfaces.
3. On User B's status dock, select `Busy`, enter `"Client call"`, and pick an expiration preset (`30 minutes` / `1 hour` / `4 hours` / `Today`).
   - **Expected**: Remaining expiry window displays in the popover; once elapsed (verified via automated Rust time-advance tests and live session/unlock), the status note clears and availability reverts to `Available` automatically for User B and peers.
4. Unfocus the window or press `Ctrl+L` (Quick Lock).
   - **Expected**: Pinned banner, link previews, group topics, and status popovers remain fully shielded by the focus-loss privacy blur and inaccessible while locked.
