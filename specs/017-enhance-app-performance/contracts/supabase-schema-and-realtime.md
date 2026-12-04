# Supabase Schema, Indexing & RPC Contract: Smooth & Fast Application Performance Enhancement

**Feature**: `017-enhance-app-performance` | **Date**: 2026-12-04

> **Contract Sync Reminder (`AGENTS.md`)**: When implementing, append migration `0014` details to `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`.

---

## 1. Migration `supabase/migrations/0014_performance_indexes_and_batch_ops.sql`

### 1.1 Targeted Performance Indexes (`FR-017`)

Eliminates full-table scans on member-key recipient lookups, message hard-deletes (`ON DELETE CASCADE`), message removals, and ordered conversation listings while dropping duplicate prefix indexes:

```sql
-- Recipient-leading index for RLS (recipient_id = auth.uid()) and batched key fetches
CREATE INDEX IF NOT EXISTS idx_conversation_member_keys_recipient_conv_epoch
  ON public.conversation_member_keys (recipient_id, conversation_id, epoch);

-- Child-table message_id indexes for fast ON DELETE CASCADE & message removal cleanup
CREATE INDEX IF NOT EXISTS idx_message_reads_message_id
  ON public.message_reads (message_id);

CREATE INDEX IF NOT EXISTS idx_pinned_messages_message_id
  ON public.pinned_messages (message_id);

CREATE INDEX IF NOT EXISTS idx_message_reactions_message_id
  ON public.message_reactions (message_id);

CREATE INDEX IF NOT EXISTS idx_poll_votes_message_id
  ON public.poll_votes (message_id);

CREATE INDEX IF NOT EXISTS idx_poll_closures_message_id
  ON public.poll_closures (message_id);

-- Ordered conversation listing support
CREATE INDEX IF NOT EXISTS idx_conversations_updated_at_id
  ON public.conversations (updated_at DESC, id);

-- Drop redundant strict-prefix indexes to reduce write amplification
DROP INDEX IF EXISTS public.idx_messages_conversation_created;
DROP INDEX IF EXISTS public.idx_message_reactions_conv_msg;
DROP INDEX IF EXISTS public.idx_poll_votes_conv_msg;
```

### 1.2 New `SECURITY DEFINER` RPCs

#### `public.list_conversations_for_user()`
- **Returns**: `SETOF public.conversations`
- **Security**: `SECURITY DEFINER`, `SET search_path = public, auth`; requires `auth.uid() IS NOT NULL`.
- **Query Path**: Joins `public.conversation_members cm` (`WHERE cm.user_id = auth.uid()`, using `idx_conversation_members_user_conv`) directly to `public.conversations c` (`ORDER BY c.updated_at DESC, c.id DESC`), eliminating per-row RLS `is_conversation_member(id, auth.uid())` full scans over `public.conversations`.
- **Grant**: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.list_conversations_for_user() TO authenticated;`

#### `public.remove_sent_messages_batch(p_conversation_id uuid, p_message_ids uuid[])`
- **Returns**: `TABLE (id uuid, media_object_path text)`
- **Security**: `SECURITY DEFINER`, `SET search_path = public, auth`.
  1. Requires `auth.uid() IS NOT NULL`.
  2. Rejects empty array or `cardinality(p_message_ids) > 100` (`BATCH_LIMIT_EXCEEDED`).
  3. Verifies `is_conversation_member(p_conversation_id, auth.uid())` (fails closed with `NOT_CONVERSATION_MEMBER`).
  4. Locks matching non-removed messages in `p_conversation_id` where `id = ANY(p_message_ids)`. If any requested non-removed message belongs to another sender or another conversation, fails closed (`FORBIDDEN_MESSAGE_REMOVE`).
- **Atomic Mutation**:
  1. Captures `(id, media_object_path)` for all sender-owned target rows.
  2. Deletes child rows using `(conversation_id, message_id)` predicates across `pinned_messages`, `message_reactions`, `poll_votes`, and `poll_closures`.
  3. Updates `public.messages` setting `is_removed = true`, `removed_at = now()`, `nonce = '\x'::bytea`, `ciphertext = '\x'::bytea`, `signature = '\x'::bytea`, `media_object_path = NULL`.
  4. Returns deleted `(id, media_object_path)` pairs.
- **Grant**: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.remove_sent_messages_batch(uuid, uuid[]) TO authenticated;`

### 1.3 Expiry-Consistent Updated RPCs (`FR-017`, `FR-018`)

All four existing `SECURITY DEFINER` RPCs bypass `messages_select_member` RLS and MUST add `AND (m.expires_at IS NULL OR m.expires_at > now())` so expired disappearing messages never count toward unread badges, never surface in sidebar previews, and are never scanned during bulk mark-read:

1. **`public.get_unread_counts()`**: Filter `m.expires_at IS NULL OR m.expires_at > now()`.
2. **`public.get_latest_messages_for_user()`**: Filter `m.expires_at IS NULL OR m.expires_at > now()` before `DISTINCT ON (m.conversation_id) ORDER BY m.conversation_id, m.created_at DESC, m.id DESC`.
3. **`public.mark_conversation_read_up_to(p_conversation_id uuid, p_up_to_message_id uuid)`**: Filter `m.expires_at IS NULL OR m.expires_at > now()`.
4. **`public.mark_all_conversations_read()`**: Filter `m.expires_at IS NULL OR m.expires_at > now()`.

---

## 2. Rust PostgREST Client & `LocalLoopbackStore` Parity (`src-tauri/src/supabase/`)

1. **`postgrest/conversations.rs`**:
   - Route `list_conversations_for_user` through `POST /rest/v1/rpc/list_conversations_for_user` (matching `LocalLoopbackStore` filter on `members`).
   - Fix `rpc_remove_or_leave_group_member` local empty-group cleanup (`:486-493`) to also prune `reactions`, `poll_votes`, and `poll_closures` for the deleted conversation.
2. **`postgrest/messages.rs`**:
   - Fix `get_conversation_by_id` (`:1049`) to deserialize `Vec<RemoteConversationDto>` -> `ConversationRow` so groups with non-null encrypted `topic_*` bytea columns deserialize cleanly.
   - Add `rpc_remove_sent_messages_batch` with exact `LocalLoopbackStore` parity (membership check, sender ownership fail-closed check, 100-item cap, child-table cascade cleanup, ciphertext/media wipe).
   - Add `expires_at <= now` filtering to `LocalLoopbackStore` branches of `rpc_get_unread_counts`, `count_unread_messages_after`, `rpc_mark_conversation_read_up_to`, and `rpc_mark_all_conversations_read`.
   - Parallelize `.chunks(50)` PostgREST fan-outs (`get_profiles_by_ids`, `list_message_reads_for_messages`, `list_conversation_members_for_conversations`, `list_member_keys_for_conversations`, `get_messages_by_ids`, `list_user_read_message_ids`, `list_reactions_for_messages`, `list_poll_votes_for_messages`, `list_poll_closures_for_messages`) via `futures_util::future::try_join_all` when `chunks.len() > 1`.

---

## 3. Realtime Behavior (`src-tauri/src/commands/realtime.rs`)

- **Subscriptions**: Unchanged (`supabase_realtime` publication tables unchanged; zero new WebSocket channels).
- **Self-Echo Suppression**: `recent_sent_ids` suppresses redundant re-fetches for self-initiated inserts, edits, and removals (including batch removals).
- **Single-Message Fast Path**: `messages` `INSERT` invokes `fetch_and_decrypt_single_message(..., is_new_insert = true)`, skipping pin/read/reaction queries on brand-new messages.
- **Read-Receipt Coalescing**: Incoming `message_reads` Realtime events buffer per `conversation_id` over a 75 ms window and emit a single `realtime:read_receipts_batch` IPC event.
- **Incremental Unread Attention**: Unselected `is_group && alert_mode == MentionsOnly` peer messages inspect only the newly decrypted message for mentions/replies to self and update `ConversationSummaryCache::unread_attention` without invoking `scan_unread_attention_message_ids`.
