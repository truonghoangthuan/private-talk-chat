# Quickstart Validation Guide: Performance, Smoothness & Reliability Fixes

**Feature**: `007-performance-smoothness-fixes`  
**Date**: 2026-11-25  
**References**: [spec.md](spec.md) | [data-model.md](data-model.md) | [contracts/tauri-ipc.md](contracts/tauri-ipc.md) | [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md)

---

## 1. Prerequisites

- Windows 10 / 11 (64-bit) with Rust toolchain (`cargo`), Node.js (`npm`), and Playwright browsers installed.
- Optional for live database verification: Supabase CLI (`supabase db push` or `psql`) pointing at a test/staging instance to apply `supabase/migrations/0005_performance_indexes.sql`.

---

## 2. Automated Verification Commands

Run all four suites from repository root (`c:\work\temp\playground\private-talk-chat`):

```powershell
# 1. Frontend TypeScript strict check + Vite production bundle
npm run build

# 2. Frontend unit tests (Vitest — unread logic, optimistic helpers, merged ui-polish tests)
npm test

# 3. Rust unit, integration, security & negative tests (caches, timeouts, batching, group-leave eviction)
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Playwright frontend E2E tests (drafts, messaging, search, pins, sidebar)
npm run test:e2e
```

**Expected outcomes**:
- Zero TypeScript errors (`strict: true`, `noUnusedLocals`, `noUnusedParameters`) and clean Vite bundle.
- All Vitest suites pass with `src/lib/__tests__/ui-polish.test.ts` removed and 100% of its unique cases preserved in `src/lib/ui-polish.test.ts`.
- All Cargo tests pass, including new negative/security tests:
  - Post-leave `privatetalk-media://` and `load_verified_media_bytes` fail closed with `404`/error after `conversation_leave_group` evicts `DecryptedMediaCache` and `MediaDescriptorCache` (SC-008).
  - Unauthenticated (`403`) and path-traversal/invalid-extension (`400`) requests to `privatetalk-media://localhost/avatar/...` fail closed; `AvatarCache` enforces 64 entries / 32 MiB and clears on sign-out (FR-006).
  - `ProfileCache` evicts oldest entries cleanly at 512 capacity (FR-018).
  - Simulated hung control endpoint aborts within configured timeout and releases `refresh_lock` so subsequent requests succeed; simulated stalled `chat-media` upload and download abort cleanly at the inactivity timeout (SC-007).
  - `message_mark_seen` uses `Prefer: resolution=ignore-duplicates` and sends zero rows for already-read messages (SC-005).
  - `message_load_initial` resolves in-page replies, off-page replies, and pinned messages in `<= 3` sequential HTTP waves while preserving cross-conversation and self-reply fail-closed rejection (SC-002).
  - `message_send` completes in `<= 2` sequential HTTP calls (`get_conversation_by_id` + `insert_message`) without listing all conversations (SC-004).
- All Playwright E2E specs (`auth`, `drafts`, `messaging`, `quick-switcher`, `sidebar-actions`, `sidebar-contacts`) pass.

---

## 3. Database Index Verification (Supabase / PostgreSQL)

Apply migration `supabase/migrations/0005_performance_indexes.sql` and verify indexed plans for `public.get_unread_counts()`:

```sql
-- Confirm all three indexes exist
SELECT indexname, tablename
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
      'idx_conversation_members_user_conv',
      'idx_messages_conv_active_unread',
      'idx_message_reads_user_conv_msg'
  );
```

- **Expected outcome**: All 3 indexes present; `EXPLAIN` on the `get_unread_counts()` query shows index scans on `conversation_members`, `messages`, and `message_reads` rather than sequential table scans (FR-018).

---

## 4. End-to-End Desktop Smoke Validation (`npm run tauri dev`)

Launch the desktop app (`npm run tauri dev`) and validate user-facing scenarios:

1. **Typing & Drafts (SC-001, FR-001..FR-003)**: Open a chat with 100+ loaded messages, type rapidly in the composer -> zero stutter; switch chats immediately before 250 ms -> sidebar shows `"Draft: ..."` and returning restores every character.
2. **Optimistic Text Send & Rollback (SC-004, FR-010)**: Send a text message -> pending bubble appears immediately (<50 ms) and composer unlocks. Disconnect network and send a reply -> pending bubble disappears on failure, text and reply target restore to the composer, and the error banner appears.
3. **In-Conversation Search (FR-019)**: Press `Ctrl+F` and type a multi-character word quickly -> typing stays smooth, highlights appear after ~150 ms pause, timeline scrolls once without jitter, and clicking Clear removes `<mark>` highlights immediately.
4. **Avatars & Group-Leave Eviction (SC-006, SC-008)**: Upload a 2–5 MB avatar in Profile Settings -> updated avatar displays immediately without restart via `privatetalk-media://localhost/avatar/...`. View an image in a group chat, leave the group -> image is purged from local RAM cache and cannot be loaded afterward.
5. **Privacy Blur Shield & Resize Smoothness (FR-014, FR-015)**: Alt-Tab out and back on both login and chat screens -> crisp single-layer full-viewport blur shield. Drag the sidebar divider rapidly -> smooth frame-paced resizing.
6. **Unread Accuracy (SC-009, FR-017)**: Have a peer send a message in an unselected chat (unread = 1), then edit and pin that message -> unread stays 1. Receive the first message of a brand-new conversation -> conversation appears in the sidebar automatically.
