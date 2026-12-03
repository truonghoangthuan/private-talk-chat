# Supabase Schema, RPC & Realtime Contract: Everyday Chat Boosters

**Feature**: `015-everyday-chat-boosters` | **Date**: 2026-12-03 | **Base Contract**: `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`

Features 1 (`:emoji:` autocomplete), 2 (`||spoiler||`), 3 (client-side unread `@` attention scanning), and 5 (local DPAPI contact nicknames) require **zero** Supabase schema, RLS, or Realtime changes—preserving strict Zero Server Plaintext. Only Feature 4 (`Note to Self`) adds one surgical SQL migration updating a single RPC.

---

## 1. Migration `supabase/migrations/0012_note_to_self.sql`

### Modified RPC: `public.create_conversation_with_keys(...)`

Extends the existing `SECURITY DEFINER` RPC (defined in `0007_audit_remediation.sql`) to permit a single-member non-group conversation owned exclusively by `auth.uid()`:

```sql
IF NOT p_is_group THEN
    IF array_length(dedup_member_ids, 1) = 1 THEN
        -- Single-member "Note to Self": caller_id membership was already verified above.
        canonical_dpk := caller_id::text || ':' || caller_id::text;
    ELSIF array_length(dedup_member_ids, 1) = 2 THEN
        canonical_dpk := LEAST(dedup_member_ids[1]::text, dedup_member_ids[2]::text)
            || ':' || GREATEST(dedup_member_ids[1]::text, dedup_member_ids[2]::text);
    ELSE
        RAISE EXCEPTION 'INVALID_DIRECT_MEMBERS' USING ERRCODE = 'P0001';
    END IF;
END IF;
```

### Security Invariants Preserved by `0012_note_to_self.sql`

1. **Caller-Only Ownership**: Because `NOT (caller_id = ANY(dedup_member_ids))` is checked before the branch, `array_length(dedup_member_ids, 1) = 1` strictly guarantees `dedup_member_ids = ARRAY[caller_id]`. A caller can never create a 1-member conversation for another user.
2. **Idempotent Uniqueness**: `INSERT INTO public.conversations ... ON CONFLICT (direct_pair_key) DO NOTHING` followed by `SELECT id FROM public.conversations WHERE direct_pair_key = canonical_dpk` guarantees every user has at most one `Note to Self` conversation even under concurrent requests or reconnect races.
3. **Zero Contact-List Bypass**: The existing contact/block validation loop already skips `IF uid = caller_id THEN CONTINUE; END IF;`, so `Note to Self` needs no contact request while 2-member DMs still enforce accepted contact + non-blocked invariants.
4. **Epoch-1 Key Coverage**: Existing key validation still requires a valid wrapped key row (`epoch = 1`, `distributor_id = caller_id`, `recipient_id = caller_id`) for every member in `dedup_member_ids`.
5. **Existing Table CHECK Constraints**: `is_group = false`, `name = NULL`, `host_id = NULL`, `avatar_path = NULL`, `topic_* = NULL` satisfy every CHECK constraint on `public.conversations`.
6. **Existing RLS & Group/Block Guards**:
   - `messages_insert_sender`, `chat-media` storage RLS, `message_reactions` RLS, `pinned_messages` RLS, `conversation_member_keys` RLS: all pass for sole member `auth.uid()`; `is_direct_conversation_blocked` joins `cm.user_id <> uid` and cleanly returns `false`.
   - `add_group_member_with_keys`, `remove_or_leave_group_member`, `rename_group_conversation`, `update_group_avatar`, `update_group_topic`: all require `is_group = true` and reject `Note to Self` fail-closed.
   - `block_user`: rejects `p_target_user_id = caller_id` (`CANNOT_BLOCK_SELF`).
   - `get_unread_counts`, `mark_conversation_read_up_to`, `mark_all_conversations_read`: all filter `sender_id <> caller_id`, naturally returning `0` unread for `Note to Self`.

---

## 2. `LocalLoopbackStore` Parity (`src-tauri/src/supabase/postgrest/conversations.rs`)

Update `LocalLoopbackStore::rpc_create_conversation_with_keys` to mirror migration `0012_note_to_self.sql` exactly:
- When `!stored_conv.is_group`: accept `members.len() == 1` (requiring `members[0].user_id == caller_id`, setting `direct_pair_key = format!("{caller_id}:{caller_id}")`, returning existing conversation id on conflict without duplicating members or keys) as well as `members.len() == 2`.
- Reject `members.len() == 0` or `members.len() > 2` with `SupabaseError::Conflict("INVALID_DIRECT_MEMBERS")`.
- Ensure `is_direct_conversation_blocked` in `src-tauri/src/supabase/postgrest/mod.rs` returns `false` for 1-member conversations (already true when filtering `m.user_id != user_id`).

---

## 3. Realtime Contract

- **No new Realtime channels or payload fields**.
- `typing_set_status` MUST NOT broadcast `typing` frames for `Note to Self` (`is_self == true`).
- Local contact nicknames MUST NEVER appear in any PostgREST query, Storage upload, or Realtime presence/broadcast payload.
