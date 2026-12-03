# Quickstart Validation Guide: Everyday Chat Boosters

**Feature**: `015-everyday-chat-boosters` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

Use this guide to validate all five capabilities end-to-end once implementation is complete. See [data-model.md](data-model.md) and [contracts/](contracts/) for detailed entity and IPC contracts.

---

## Prerequisites

- Windows 10/11 desktop toolchain (`rustc` / `cargo`, Node.js / `npm`, Tauri v2 prerequisites).
- Dependencies installed (`npm install`).
- Optional: Supabase project with `supabase/migrations/0012_note_to_self.sql` applied (or run offline using the built-in `LocalLoopbackStore` when Supabase env vars are unset).

---

## 1. Automated Verification Gates

Run all three test/build commands from the repository root (`c:\work\temp\playground\private-talk-chat`):

```powershell
# 1. Frontend TypeScript check + production Vite bundle
npm run build

# 2. Frontend Vitest unit & component tests (shortcode ranking, spoiler parser/reset, @ jump pill, Note to Self UI, nicknames)
npm test

# 3. Rust unit, integration & adversarial security tests (Note to Self isolation, DPAPI nicknames, spoiler masking, unread attention)
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected**: All commands exit with code `0`, zero TypeScript errors, zero skipped security assertions.

---

## 2. Manual End-to-End Scenarios (Desktop App)

Launch the desktop app (optionally using two isolated profiles via `PRIVATE_TALK_PROFILE=alice` and `PRIVATE_TALK_PROFILE=bob` to test multi-user interactions):

```powershell
npm run tauri dev
```

### Scenario A — Inline `:emoji:` Shortcode Autocomplete (US1 / SC-001)

1. Open any conversation composer and type `Ship it :roc`.
2. **Expected**: Inline autocomplete popup opens immediately (`< 50 ms`) above the composer with `🚀` (`rocket`) highlighted first.
3. Press `Enter` (or `Tab`).
4. **Expected**: `:roc` is replaced with `🚀 `, composer keeps focus, message is **not** submitted, and `🚀` appears at the front of Recent Emojis.
5. Type `Meet at 12:30 :)`, `https://example.com`, and `` `:roc` ``.
6. **Expected**: Autocomplete popup does **not** open for any of these inputs.

### Scenario B — Inline Spoiler Text `||text||` & Privacy Reset (US2 / SC-002)

1. Highlight a word (e.g., `OTP-9921`) in the composer, click the `Spoiler` button in the formatting toolbar (wraps in `||OTP-9921||`), and send.
2. **Expected**:
   - Message bubble displays an obscured spoiler chip (not clear text).
   - Sidebar preview displays `[Spoiler]` instead of `OTP-9921`.
   - Pinning the message, bookmarking it, replying to it, searching for `OTP`, and receiving an in-app/OS notification all show `[Spoiler]` rather than `OTP-9921`.
3. Send `||🔥||` and `` `a || b` `` and `a || b || c`.
4. **Expected**: `||🔥||` renders as a masked spoiler chip (not jumbo emoji); `` `a || b` `` and `a || b || c` render literally.
5. Click the `||OTP-9921||` spoiler chip (verify double-clicking it does **not** open reply mode).
6. **Expected**: Only that chip reveals `OTP-9921`; clicking outside the app window (focus loss), locking the session, or switching conversations immediately re-masks it (`< 100 ms`).

### Scenario C — Unread `@` Mention & Direct Reply Jump (US3 / SC-003)

1. With Account A viewing another chat, have Account B send 30+ messages in a shared group containing one `@alice` mention (early in the burst) and one direct reply to an earlier Account A message (later in the burst).
2. **Expected**: Account A's sidebar shows both the unread count and a distinct `@` badge on that group row.
3. Open the group conversation on Account A.
4. **Expected**: A floating `@` jump pill appears above the composer showing `2`.
5. Click the `@` jump pill twice.
6. **Expected**: First click scrolls to (loading off-page history if needed) and highlights the `@alice` mention, decrementing pill to `1`; second click jumps to and highlights the direct reply, then both the `@` jump pill and sidebar `@` badge disappear.
7. Repeat with another mention and click `Mark all as read` in the sidebar -> verify the `@` badge and jump pill clear immediately.

### Scenario D — Personal `Note to Self` Space (US4 / SC-004)

1. Press `Ctrl+K` (Quick Switcher), type `note`, and select `Note to Self` (also verify 1-click entry from Sidebar and Contacts tab).
2. **Expected**: Single `Note to Self` conversation opens immediately with distinct personal icon, no presence dot, and no group/block/mute actions.
3. Send a formatted message with a spoiler, attach an image, pin the note, and bookmark it.
4. **Expected**: Zero unread badge, zero desktop/toast notification, zero sound chime, zero typing indicator broadcast.
5. Lock and unlock (and sign out and sign back in), then reopen `Note to Self`.
6. **Expected**: Exactly one `Note to Self` conversation exists; all messages and attachments decrypt cleanly.

### Scenario E — Private Local Contact Nicknames (US5 / SC-005 / SC-006)

1. From the Contacts tab (and verify also from Direct Chat header and Group Member list), set local nickname `Alice (Ops)` for `@a_ng99`.
2. **Expected**: `Alice (Ops)` immediately (`< 100 ms`) replaces their primary name across sidebar, chat header, message bubbles, reply quotes, polls, reactions, typing indicator, search hits, bookmarks, and Quick Switcher, while `@a_ng99` and original display name remain visible in details/tooltips.
3. In a group chat, type `@Alice` in the composer and accept the autocomplete suggestion.
4. **Expected**: Autocomplete matches `Alice (Ops)` and inserts canonical `@a_ng99` into the message text (never `"Alice (Ops)"`).
5. Sign out and sign in with another user account (or another `PRIVATE_TALK_PROFILE`).
6. **Expected**: Zero nickname crossover; signing back into the original user on the original profile restores `Alice (Ops)` from Windows DPAPI `nicknames-<user_id>.dpapi`. Clearing the nickname restores the original profile display name everywhere.
