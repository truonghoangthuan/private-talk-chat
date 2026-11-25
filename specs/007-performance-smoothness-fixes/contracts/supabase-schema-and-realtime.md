# Contract Delta: Supabase Schema, Indexes, PostgREST Queries & Storage

**Feature**: `007-performance-smoothness-fixes`  
**Date**: 2026-11-25  
**Base Contract**: `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`

---

## 1. Database Migration (`supabase/migrations/0005_performance_indexes.sql`)

Additive, idempotent (`CREATE INDEX IF NOT EXISTS`) migration with zero schema breaks and zero RLS policy weakenings:

```sql
CREATE INDEX IF NOT EXISTS idx_conversation_members_user_conv
    ON public.conversation_members (user_id, conversation_id);

CREATE INDEX IF NOT EXISTS idx_messages_conv_active_unread
    ON public.messages (conversation_id, sender_id, id)
    WHERE NOT is_removed;

CREATE INDEX IF NOT EXISTS idx_message_reads_user_conv_msg
    ON public.message_reads (user_id, conversation_id, message_id);
```

- **Security Impact**: None. All existing RLS policies, `SECURITY DEFINER` RPCs, and constraints from migrations `0001`–`0004` remain untouched.
- **Performance Impact**: Enables indexed scans and index-only lookups in `public.get_unread_counts()` across `conversation_members`, non-removed `messages`, and `message_reads`.

---

## 2. PostgREST Query & Header Changes (`src-tauri/src/supabase/postgrest.rs`)

All new query helpers MUST have identical semantics in `LocalLoopbackStore`.

| Method | PostgREST Endpoint / Headers | Purpose |
|--------|------------------------------|---------|
| `upsert_message_reads` (Updated) | `POST /rest/v1/message_reads` with `Prefer: resolution=ignore-duplicates` | Converts upsert from `ON CONFLICT DO UPDATE` to `ON CONFLICT DO NOTHING` so already-read rows produce zero WAL/Realtime `UPDATE` broadcasts (FR-004). |
| `list_user_read_message_ids` (New) | `GET /rest/v1/message_reads?conversation_id=eq.{cid}&user_id=eq.{uid}&message_id=in.(...)&select=message_id` (chunked by 50) | Identifies already-read messages before inserting new read receipts so `message_mark_seen` only writes genuinely unread rows. |
| `get_conversation_by_id` (New) | `GET /rest/v1/conversations?id=eq.{cid}` | Single-row target conversation lookup for `message_send_core` instead of listing all user conversations (FR-010). |
| `list_conversation_members_for_conversations` (New) | `GET /rest/v1/conversation_members?conversation_id=in.(...)&order=joined_at.asc,user_id.asc` (chunked by 50) | Single batched membership query across all sidebar conversations in `conversation_list_core` (FR-007). |
| `list_member_keys_for_conversations` (New) | `GET /rest/v1/conversation_member_keys?conversation_id=in.(...)&recipient_id=eq.{uid}&order=epoch.asc` (chunked by 50) | Single batched epoch-key fetch across conversations missing cached epoch keys in `conversation_list_core` (FR-007). |
| `get_messages_by_ids` (New) | `GET /rest/v1/messages?id=in.(...)` (chunked by 50) | Single batched lookup for off-page reply targets and pinned message rows in `message_load_initial_core`, `message_list_core`, and `message_list_pinned_core` (FR-009). |

---

## 3. Supabase Storage Path Convention (`avatars` Bucket)

- **Upload Path**: `{user_id}/avatar-{uuid_v4}.{ext}` where `ext` is `png`, `jpg`, or `webp` (derived from validated magic bytes/extension).
- **RLS Compatibility**: First folder segment remains `{user_id}`, satisfying existing `avatars_insert_own` and `avatars_update_own` policies (`auth.uid()::text = (storage.foldername(name))[1]`) with zero SQL changes.
- **Cleanup**: After `update_profile` commits the new `avatar_path`, the previous `avatar_path` (if present and different) is best-effort deleted from the `avatars` bucket.
- **Backward Compatibility**: Existing profiles with legacy `{user_id}/avatar.{ext}` paths continue to validate and serve seamlessly through `privatetalk-media://localhost/avatar/<user_id>/<filename>`.
