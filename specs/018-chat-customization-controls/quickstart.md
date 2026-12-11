# Quickstart Validation Guide: Chat Customization & Workspace Controls

**Feature**: `018-chat-customization-controls`  
**Date**: 2026-12-11  
**Related Artifacts**: [spec.md](./spec.md) · [data-model.md](./data-model.md) · [contracts/tauri-ipc.md](./contracts/tauri-ipc.md) · [contracts/supabase-schema-and-realtime.md](./contracts/supabase-schema-and-realtime.md)

## Prerequisites

- Rust toolchain + Cargo (Windows desktop target)
- Node.js + npm
- For live multi-account verification: Supabase project with `supabase/migrations/0015_chat_customization_controls.sql` applied, and `PRIVATE_TALK_SUPABASE_URL` / `PRIVATE_TALK_SUPABASE_ANON_KEY` configured.

## 1. Automated Verification Commands

```powershell
# 1. Frontend unit & component tests (Vitest)
npm test

# 2. Frontend TypeScript type-check & production bundle
npm run build

# 3. Rust crypto, IPC, security, and negative/adversarial tests
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected: All suites exit 0 with zero warnings or skipped security assertions.

## 2. Manual End-to-End Validation Scenarios

Launch two isolated Windows profiles against a live Supabase project (or one profile for local-only controls):

```powershell
$env:PRIVATE_TALK_PROFILE = "alice"; npm run tauri dev
# In a second terminal:
$env:PRIVATE_TALK_PROFILE = "bob"; npm run tauri dev
```

### Scenario A — E2EE Shared Chat Background & Attribution (US1)
1. Open a direct chat (or group chat) between Alice and Bob. Open **Vault Inspector** and click **Set Background**.
2. Pick a valid PNG/JPG/WEBP/GIF image (<= 10 MiB).
   - **Expected**: Within 2 seconds, both Alice and Bob see the background image behind the timeline with readable contrast in both light and dark themes, and a timeline notice `"Alice changed the chat background"` (using Bob's local nickname for Alice if set).
3. Switch to another conversation without a custom background and back.
   - **Expected**: Backgrounds remain strictly isolated per conversation.
4. Click outside the Bloop window to remove focus.
   - **Expected**: Full-viewport focus-loss privacy shield obscures the custom background along with messages.
5. Attempt to pick an unsupported file (e.g., `.txt` or `.exe`) or an oversized image (> 10 MiB).
   - **Expected**: Clear error message shown; existing background unchanged; no timeline notice emitted.
6. Click **Reset** in Vault Inspector.
   - **Expected**: Both Alice and Bob revert to the default theme background and see `"Alice reset the chat background to default"`. Clicking Reset again (if reachable) produces no duplicate notice.

### Scenario B — Group Name & Avatar Change Notices (US2)
1. In a group chat with Alice and Bob, open **Group Settings**.
2. Rename the group to `"Release Vault"`.
   - **Expected**: Both Alice and Bob immediately see `"Alice changed the group name to \"Release Vault\""` in the timeline (live and after app restart).
3. Submit the exact same group name `"Release Vault"` again.
   - **Expected**: No duplicate notice emitted.
4. Set or replace the group avatar, then remove the group avatar.
   - **Expected**: Timeline displays `"Alice changed the group avatar"` and `"Alice removed the group avatar"`, respecting local contact nicknames.

### Scenario C — Collapsible Left Sidebar (US3)
1. Resize the left sidebar to a custom width (e.g., ~360 px).
2. Click the collapse sidebar button (or press `Ctrl+\`).
   - **Expected**: Left sidebar hides completely, active conversation takes full window width, and the expand button remains visible in the top-left titlebar.
3. Have Bob send a message in another conversation while Alice's sidebar is collapsed.
   - **Expected**: An unread count badge appears on the top-left expand button.
4. Restart the app while collapsed.
   - **Expected**: App reopens with sidebar still collapsed; empty workspace state still displays the top-left expand button.
5. Click the expand button (or press `Ctrl+\`).
   - **Expected**: Left sidebar reopens at the previously saved ~360 px width.

### Scenario D — Image Viewer Zoom & Drag Pan (US4)
1. Open a high-resolution image attachment in the full-screen media viewer.
2. Zoom in (scroll wheel, `+`, or double-click) above 100%, then press and drag across the image to all four corners.
   - **Expected**: Cursor shows grab/grabbing, image pans smoothly and clamps at image/viewport boundaries without leaving the screen, and releasing the drag does not close the viewer.
3. Press `0` (or click Reset Zoom / switch to the next image).
   - **Expected**: Pan offset resets cleanly to center.
4. Open a hidden spoiler image.
   - **Expected**: Zoom controls, keyboard zoom, wheel zoom, double-click zoom, and drag-pan are all disabled until the spoiler is revealed.

### Scenario E — Group Topic 100-Character Maximum (US5)
1. Open **New Group Chat** and **Group Settings** on an existing group.
   - **Expected**: Both display `X/100` character counters counting Unicode characters (including emojis as 1 character each).
2. Enter a 100-character topic and save -> succeeds. Enter 101 characters -> blocked with clear validation error.
3. Open a group whose saved topic predates this change (101–160 characters).
   - **Expected**: Existing topic decrypts and displays without error; attempting to save without shortening to <= 100 characters is rejected with clear validation feedback.
