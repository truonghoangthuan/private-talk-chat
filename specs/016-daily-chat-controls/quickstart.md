# Quickstart Validation Guide: Daily Chat Controls & Privacy Polish

**Feature**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

Use this guide to validate all five user stories and security invariants end-to-end once implementation is complete. See [data-model.md](data-model.md), [contracts/tauri-ipc.md](contracts/tauri-ipc.md), and [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md) for schema and IPC specifics.

---

## Prerequisites

1. Windows 10/11 desktop environment with Rust toolchain, Node.js/npm, and Tauri v2 prerequisites installed.
2. If validating against a live Supabase instance, apply `supabase/migrations/0013_disappearing_messages.sql`. (Automated Rust tests and local loopback mode run without external Supabase configuration.)

---

## Automated Verification Commands

Run all three test suites before claiming completion:

```powershell
# 1. Frontend TypeScript typecheck + production bundle
npm run build

# 2. Frontend unit & component tests (Vitest)
npm test

# 3. Rust unit, integration & adversarial security tests (including daily_chat_controls_security.rs)
cargo test --manifest-path src-tauri/Cargo.toml
```

**Expected**: Zero TypeScript errors, 100% Vitest pass, 100% Cargo test pass (including negative/adversarial security cases for Constitution Principle V).

---

## End-to-End Manual Validation Scenarios

Launch two isolated desktop profiles (`PRIVATE_TALK_PROFILE=alice` and `PRIVATE_TALK_PROFILE=bob` via `npm run tauri dev`) or validate in a live two-account session.

### Scenario 1: Filtered Local Search (US1 / FR-001..FR-003)

1. Exchange messages between Alice and Bob across two days including a PDF file (`invoice.pdf`), an image, a web URL (`https://example.com`), and a `||secret-code||` spoiler message. Assign Bob a local nickname `"Bobby Ops"` on Alice's device.
2. Open in-conversation search (`Ctrl+F`) on Alice's side:
   - Type `from:"Bobby Ops" has:file` (or toggle the `From` and `File` quick chips).
   - **Expected**: Only Bob's `invoice.pdf` message appears; inline `<mark>` highlights free-text keywords (not filter tokens); spoiler text stays masked as `[Spoiler]`.
3. Open global search (`Ctrl+K` → `Messages` tab):
   - Filter with `has:link after:YYYY-MM-DD` (today's local date) and zero free-text keywords.
   - **Expected**: Only verified messages containing links from today appear.
   - Enter an invalid date token (`after:2026-99-99`) or inverted range (`after:2026-12-10 before:2026-12-01`).
   - **Expected**: Concise inline hint or clean zero-results state; zero crashes and zero network calls containing search terms.

### Scenario 2: Per-Chat Disappearing Messages (US2 / FR-004..FR-006)

1. In a direct chat between Alice and Bob, send one baseline message while timer is `Off`.
2. Open Vault Inspector (or header timer control) and set disappearing messages to `1 hour`.
   - **Expected**: Both Alice and Bob immediately see the persistent timer badge (`1h`) in the header and sidebar plus a timeline notice (`"Alice set disappearing messages to 1 hour"`).
3. Send a new text message and an image attachment; pin the text message and bookmark it.
   - **Expected**: Both new messages show a remaining-time indicator; the baseline message from step 1 stays permanent.
4. Reply to the disappearing message, then verify expiry behavior (tested deterministically via Rust integration tests with past/short deadlines and via live wait):
   - **Expected**: Upon expiration (or immediately upon unlocking/reopening after expiry), the message and encrypted media vanish from timeline, pinned banner, Vault Inspector shared media, Saved bookmarks, and search; the child reply preview degrades to `"Expired message"` with zero leftover plaintext.
5. In a group chat where Alice is host and Bob is a regular member:
   - **Expected**: Alice can change the timer (`Off` / `1h` / `24h` / `7d`); Bob sees the active timer read-only, and any forced RPC call from Bob fails closed (`FORBIDDEN`).

### Scenario 3: Quote-Selected-Text Reply (US3 / FR-007..FR-009)

1. Have Bob send a verified 3-sentence message containing an inline spoiler `||hidden-pin||` in the third sentence.
2. Highlight only the second sentence inside Bob's bubble and click the floating `"Quote & Reply"` action.
   - **Expected**: Composer reply banner shows only the highlighted sentence and focuses the textarea.
3. Send the reply.
   - **Expected**: Both Alice and Bob see the focused quoted excerpt in the reply preview; clicking it jumps to Bob's original message.
4. Try highlighting across two message bubbles, highlighting inside a masked spoiler, or right-clicking a removed message.
   - **Expected**: `"Quote & Reply"` never appears; revealing a spoiler and quoting across it masks the spoiler text as `[Spoiler]`.
5. Have Bob remove the original message.
   - **Expected**: The reply preview degrades to `"Message removed"` and no longer displays the quoted excerpt.

### Scenario 4: Spoiler Media Attachments (US4 / FR-010..FR-012)

1. Stage two images (or one image + one PDF) in the composer.
   - **Expected**: Only inline images/videos show the per-item `"Spoiler"` toggle (PDF does not).
2. Enable `"Spoiler"` on image #1, leave image #2 normal, and send.
   - **Expected**: Image #1 renders behind a heavy blur overlay (`"Spoiler · Click to view"`); image #2 renders normally; sidebar preview, notification, and Vault Inspector thumbnail obscure image #1 (`[Spoiler photo]` on text previews; blurred thumbnail in Shared Media).
3. Click image #1 to reveal it, then click outside the Bloop window to trigger focus loss (or press `Ctrl+L` to Quick Lock, or switch conversations).
   - **Expected**: Image #1 immediately returns to its blurred state (`< 100 ms`).
4. Open the lightbox gallery and step into the spoiler image.
   - **Expected**: Appears blurred until explicitly clicked; stepping away and back resets it to blurred.
5. Forward the verified spoiler image to `Note to Self`.
   - **Expected**: Arrives blurred in `Note to Self` as well.

### Scenario 5: Custom Quick-Send Emoji & Custom Hover Reactions (US5 / FR-013..FR-014)

1. In Conversation A with an empty composer, right-click the `👍` quick-send button and pick `❤️` from the offline emoji picker.
   - **Expected**: Conversation A's button immediately shows `❤️`; Conversation B still shows `👍`. Clicking `❤️` sends an encrypted `❤️` message.
2. Open Settings (`ProfileModal`) → `Quick Reactions`, replace slot 1 with `🚀`, and pick an emoji already present in slot 3 to verify duplicate prevention (swap behavior).
   - **Expected**: Hovering any message shows the updated 6 distinct reaction emojis; clicking `🚀` applies a verified encrypted reaction.
3. Lock the vault (`Ctrl+L`), unlock, then switch to a separate `PRIVATE_TALK_PROFILE` account.
   - **Expected**: Customizations survive lock/unlock for Alice, are hidden while locked, never appear on Bob's account/profile, and generate zero network requests.
4. Use `"Reset to 👍"` and `"Reset to defaults"` and verify defaults return cleanly.
