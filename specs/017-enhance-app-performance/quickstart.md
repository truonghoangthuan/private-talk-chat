# Quickstart & Validation Guide: Smooth & Fast Application Performance Enhancement

**Feature**: `017-enhance-app-performance` | **Date**: 2026-12-04

Use this guide after implementation to verify every performance target (`SC-001`..`SC-008`), functional requirement (`FR-001`..`FR-018`), and Constitution security invariant end-to-end.

---

## 1. Prerequisites

- Windows 10 (1903+) or Windows 11 64-bit desktop environment
- Rust stable toolchain (`cargo`, `rustc`) + Node.js 20+ (`npm`)
- Optional for live-backend validation: Supabase project with migrations `0001` through `0014_performance_indexes_and_batch_ops.sql` applied (all automated Rust tests run offline via `LocalLoopbackStore`)

---

## 2. Automated Verification Commands

Run all three suites from the repository root (`c:\work\temp\playground\private-talk-chat`):

```powershell
# 1. TypeScript strict check + Vite production bundle (inspect chunk split output)
npm run build

# 2. Frontend Vitest unit & component tests (cache switching, memoization, lazy menu, timer, paste, blur)
npm test

# 3. Rust unit, integration, and adversarial performance-security tests
cargo test --manifest-path src-tauri/Cargo.toml
```

### Expected Automated Outcomes
- `npm run build`: zero TypeScript errors; Vite build report shows lazy-loaded secondary chunks (`ProfileModal`, `VaultInspector`, `MediaLightbox`, `GroupManageDrawer`, `QuickSwitcherModal`, `MessageSearchBar`, `PollCreatorModal`, `EmojiPickerPopover`/`emoji-catalog`) split out of the initial entry bundle (`>= 25%` smaller initial workspace entry JS, `SC-007`).
- `npm test`: 100% pass, including new tests verifying instant cache switch, zero stale-chat flash, live-only entrance animation, lazy context menu, single shared expiry timer, unmounted closed inspector, optimistic reaction/poll/bookmark updates, focus-loss animation pause, and cache wipe on lock/leave/expiry.
- `cargo test`: 100% pass, including `src-tauri/tests/performance_security.rs` verifying:
  - Fail-closed rejection of invalid/spoofed `AttachmentMetadata.{width, height}` (zero, `> 16384`, half-populated, or attached to non-inline files).
  - Zero DPAPI disk writes when `mutate_session_if_dirty` returns `false` and during idle timed-mute / status reconciliation (`SC-004`).
  - `privatetalk-media://` HTTP `Range` (`206 Partial Content`, `416 Range Not Satisfiable`, `Accept-Ranges: bytes`, `Cache-Control: no-store`) and immediate `403 Forbidden` fail-closed rejection when the session locks mid-stream.
  - Concurrent `DecryptedMediaCache` / `AvatarCache` single-flight deduplication and zeroization on lock/sign-out/leave/expiry.
  - `StagedPasteCache` RAM cap enforcement, magic-byte validation, and zeroization on discard/lock/sign-out.
  - `remove_sent_messages_batch` fail-closed rejection of non-sender or cross-conversation message IDs and 100-ID cap enforcement.
  - Expiry-consistent filtering in `rpc_get_unread_counts`, `rpc_get_latest_messages_for_user`, `rpc_mark_conversation_read_up_to`, `rpc_mark_all_conversations_read`, and `count_unread_messages_after`.

---

## 3. End-to-End Manual Validation Scenarios

Launch two isolated profiles if testing live multi-user interactions:

```powershell
# Terminal 1 (User A)
$env:PRIVATE_TALK_PROFILE = "perf-a"; npm run tauri dev

# Terminal 2 (User B, optional for live bursts / read receipts)
$env:PRIVATE_TALK_PROFILE = "perf-b"; npm run tauri dev
```

### Scenario A — Instant Conversation Switching & Stable Media Timelines (US1 / SC-001, SC-002)
1. Open three active conversations: Conv A (with pinned messages + replies + reactions + group polls), Conv B (with newly sent images and videos), and Conv C (200+ messages).
2. Click `Conv A -> Conv B -> Conv A` rapidly.
   - **Expected**: Returning to Conv A displays its messages and pinned banner immediately (`< 50 ms`) with zero flash of Conv B's messages and zero replayed entrance animations on historical bubbles.
3. Click an unvisited Conv D.
   - **Expected**: Prior conversation messages and pinned banner clear immediately on click (zero stale-chat flash); history loads cleanly without multi-second sequential stalls.
4. Open Conv B (newly sent images/videos) and confirm bottom scroll position.
   - **Expected**: Image/video containers hold exact aspect boxes before bytes finish loading (`0 px` post-load vertical jump).
5. Sweep pointer rapidly across 200+ bubbles in Conv C and scroll up/down.
   - **Expected**: Smooth frame pacing; no layout jitter on hover.

### Scenario B — Effortless Typing, Large Paste & Instant Interactions (US2 / SC-005)
1. Open a 150-message group chat while User B toggles typing indicators and presence.
2. Type continuously in the composer and pause repeatedly.
   - **Expected**: Crisp keystrokes (`< 50 ms` frame latency); typing broadcast fires without per-keystroke HTTP stalls.
3. Copy a 10–25 MB PNG/JPEG screenshot and paste (`Ctrl+V`) into the composer, then send.
   - **Expected**: Composer stages preview immediately without UI freeze and sends cleanly without base64 stalls or temp files in `%TEMP%`.
4. Click an emoji reaction, vote in a group poll, toggle a bookmark, and multi-select + delete 5 own messages.
   - **Expected**: Immediate visual reaction/vote/bookmark feedback; bulk delete removes all 5 messages in one batch.

### Scenario C — Fast Unlock, Lazy Startup & Silent Idle (US3 / SC-003, SC-004)
1. Trigger Quick Lock (`Ctrl+L`), disconnect or throttle network (e.g. Windows network offline / DevTools throttle), and unlock with password.
   - **Expected**: Enters workspace in `< 400 ms` after password verification using cached profile; offline background refresh fails silently without returning to Lock Screen and reconciles once online.
2. Leave the unlocked app idle for 5 minutes while monitoring `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` (last-modified timestamp or Process Monitor).
   - **Expected**: `0` writes to `session.dpapi` when no state changes occur.
3. With a peer typing indicator active, `Alt+Tab` away from Bloop.
   - **Expected**: Full-viewport privacy blur activates immediately in one clean transition; underlying typing dots/spinners pause (`animation-play-state: paused`) while unfocused.

### Scenario D — Storm-Free Live Bursts & Video Seeking (US4 / SC-006, SC-007, SC-008)
1. With Conv A selected, have User B send a burst of 15 messages into unselected group Conv B, then mark 15 messages read in Conv A.
   - **Expected**: Sidebar previews/unread badges update cleanly without stalling; read receipts coalesce smoothly.
2. Send a 30 MB `.mp4` video and scrub forward/backward repeatedly in the inline player and Media Lightbox.
   - **Expected**: Immediate byte-range seek (`206 Partial Content`), steady RAM usage (zero 30 MB buffer duplication spikes).
3. Lock the session mid-video playback (`Ctrl+L`), sign out, or leave a group.
   - **Expected**: In-memory timelines, previews, staged pastes, and media references wipe immediately; any in-flight media range request fails closed with `403 Forbidden`.
