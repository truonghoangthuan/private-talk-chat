# Contract: Supabase Security, RLS, RPCs & PostgREST Pagination (`021-remediate-audit-findings`)

**Date**: 2026-12-11 | **Base Contract**: [001 supabase-schema-and-realtime.md](../../001-private-talk-chat/contracts/supabase-schema-and-realtime.md)

---

## 1. Migration `0016_audit_remediation_hardening_v2.sql`

### 1.1 `public.messages` Attachment Path & Update Hardening

1. **Canonical Attachment Constraint**:
   - Pre-clean any legacy non-conforming rows (if any exist in non-prod) or add `ALTER TABLE public.messages ADD CONSTRAINT chk_messages_media_object_path CHECK (media_object_path IS NULL OR media_object_path = conversation_id::text || '/' || id::text || '.enc');`.
2. **`messages_update_sender` Policy Replacement**:
   - `USING` and `WITH CHECK` must both enforce:
     - `sender_id = auth.uid()`
     - `public.is_conversation_member(conversation_id, auth.uid())`
     - `NOT is_removed`
     - `(expires_at IS NULL OR expires_at > now())`
     - `NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())`
     - `NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND c.needs_rekey = true)`
3. **Immutable Columns Trigger (`trg_messages_enforce_immutable_fields`)**:
   - Replaces `trg_messages_prevent_expires_at_change` / `public.messages_prevent_expires_at_change()`.
   - Unconditionally rejects (`42501`) `NEW.id IS DISTINCT FROM OLD.id`, `NEW.conversation_id IS DISTINCT FROM OLD.conversation_id`, `NEW.sender_id IS DISTINCT FROM OLD.sender_id`, `NEW.epoch IS DISTINCT FROM OLD.epoch`, `NEW.created_at IS DISTINCT FROM OLD.created_at`, `NEW.expires_at IS DISTINCT FROM OLD.expires_at`.
   - Rejects (`42501`) changes to `media_object_path`, `is_removed`, or `removed_at` unless `current_setting('privatetalk.allow_message_removal', true) = '1' AND current_user NOT IN ('authenticated', 'anon')`.
   - `public.remove_sent_message(uuid)` and `public.remove_sent_messages_batch(uuid[])` execute `PERFORM set_config('privatetalk.allow_message_removal', '1', true);` immediately before updating `messages` and reset it (`'0'`) right after.

### 1.2 `storage.objects` (`chat-media` Bucket) Policies

- Replace `chat_media_select_member`, `chat_media_insert_member`, and `chat_media_delete_member` so every policy enforces:
  ```sql
  name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'
  ```
  prior to casting `((storage.foldername(name))[1])::uuid` and verifying `public.is_conversation_member(...)` (and `!is_direct_conversation_blocked(...)` on insert/delete).

### 1.3 Group Membership & Epoch Key Write Lockdown

- Drop obsolete direct `INSERT` policies:
  - `DROP POLICY IF EXISTS conversation_members_insert_contact_or_self ON public.conversation_members;`
  - `DROP POLICY IF EXISTS conversation_member_keys_insert_distributor ON public.conversation_member_keys;`
- Update `public.add_group_member_with_keys(uuid, uuid, jsonb)` so inserting into `public.conversation_member_keys` uses `ON CONFLICT (conversation_id, epoch, recipient_id) DO UPDATE` to overwrite stale historical epoch-key rows when re-adding a former member.

### 1.4 `SECURITY DEFINER` Helper Function Privileges

- `public.is_blocked_between(uuid, uuid)`: `REVOKE ALL FROM PUBLIC, anon, authenticated;` (callable only internally by `SECURITY DEFINER` RPCs).
- `public.is_conversation_member(conv_id uuid, uid uuid)`: `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;` and raise `42501` when `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()`.
- `public.is_direct_conversation_blocked(conv_id uuid, uid uuid)`: `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;` and raise `42501` when `auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid()`, plus require `EXISTS (SELECT 1 FROM public.conversation_members self_cm WHERE self_cm.conversation_id = conv_id AND self_cm.user_id = uid)`.

---

## 2. PostgREST Pagination, Storage & `LocalLoopbackStore` Parity

### 2.1 Paginated Queries (`src-tauri/src/supabase/postgrest/mod.rs`)

- All multi-row queries exceeding potential 1,000-row PostgREST caps MUST paginate with `Range: <offset>-<offset + 999>` (`page_size = 1000`) and deterministic primary-key `order=`:
  - `list_message_reads_for_messages` (`order=message_id.asc,user_id.asc`)
  - `list_reactions_for_messages` (`order=message_id.asc,user_id.asc,emoji.asc`)
  - `list_poll_votes_for_messages` (`order=message_id.asc,user_id.asc,option_index.asc`)
  - `list_conversation_members_for_conversations` (`order=conversation_id.asc,user_id.asc`)
  - `list_member_keys_for_conversations` (`order=conversation_id.asc,epoch.asc,recipient_id.asc`)
  - `list_member_keys_for_recipient` (`order=epoch.asc`)
  - `list_conversation_members` (`order=joined_at.asc,user_id.asc`)
  - `list_contacts` (`order=contact_id.asc` + batched `get_profiles_by_ids`)

### 2.2 Storage Path Pre-Flight Validation (`src-tauri/src/supabase/storage.rs`)

- `validate_storage_object_path(object_path)` rejects empty strings, ASCII control chars, `\`, `?`, `#`, leading/trailing `/`, empty segments, `.` and `..` segments before issuing any HTTP or loopback storage operation.
- `is_canonical_message_media_path(conversation_id, message_id, object_path)` enforces exact `<conversation_id>/<message_id>.enc` equality on message attachment download, deletion, expiry sweep (`reconcile_expired_messages_core`), decryption, and descriptor caching.

### 2.3 `LocalLoopbackStore` Parity (`src-tauri/src/supabase/postgrest/`)

- `insert_message` validates canonical `media_object_path` (`<cid>/<mid>.enc`).
- `add_group_member_with_keys` replaces existing `(conversation_id, epoch, recipient_id)` rows on re-add.
- `update_edited_message` rejects edits when blocked in DM, `needs_rekey == true`, `is_removed == true`, or `expires_at <= now()`.
- `pin_message`, `upsert_message_reaction`, `upsert_poll_vote`, `insert_poll_closure`, and `count_unread_messages_after` enforce `expires_at > now()`.
