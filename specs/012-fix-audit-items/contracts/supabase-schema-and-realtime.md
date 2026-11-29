# Contract: Supabase Schema, RLS & Realtime Extensions (012-fix-audit-items)

**Feature**: `012-fix-audit-items`  
**Date**: 2026-11-28  
**Migration**: `supabase/migrations/0009_audit_remediation_hardening.sql`

This contract extends `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`. Every RPC and RLS rule below MUST be mirrored in `LocalLoopbackStore` (`src-tauri/src/supabase/postgrest/`) and verified in `supabase/tests/rls_security_tests.sql`.

---

## 1. Persistent Recovery Lockout RPCs (FR-001)

Drop and recreate with status-returning signatures (no `RAISE EXCEPTION` after updating `recovery_failed_attempts` / `recovery_locked_until`):

### `public.fetch_recovery_backup(p_username text, p_recovery_auth_token text)`
- **Returns**: `TABLE (status text, user_id uuid, recovery_wrapped_priv_keys bytea, recovery_kdf_salt bytea)`
- **Grants**: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO anon, authenticated;`
- **Semantics**:
  - Invalid format, unknown username, or no recovery backup configured -> return `('invalid_key', NULL, NULL, NULL)`.
  - Lock `profile_key_backups` row `FOR UPDATE`.
  - If `recovery_locked_until IS NOT NULL AND recovery_locked_until > now()` -> return `('rate_limited', NULL, NULL, NULL)` without mutating counters or extending lockout.
  - If `recovery_locked_until IS NOT NULL AND recovery_locked_until <= now()` -> reset `recovery_failed_attempts = 0, recovery_locked_until = NULL`.
  - If `recovery_auth_hash <> extensions.crypt(p_recovery_auth_token, recovery_auth_hash)`:
    - Increment `recovery_failed_attempts`; if `>= 5`, set `recovery_locked_until = now() + interval '15 minutes'`.
    - Return `('invalid_key', NULL, NULL, NULL)` (transaction commits counter update).
  - Otherwise return `('ok', target_id, recovery_wrapped_priv_keys, recovery_kdf_salt)`.

### `public.complete_account_recovery(p_username text, p_recovery_auth_token text, p_new_auth_password text, p_new_wrapped_priv_keys bytea, p_new_kdf_salt bytea)`
- **Returns**: `TABLE (status text, user_id uuid)`
- **Grants**: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO anon, authenticated;`
- **Semantics**:
  - Validates parameter lengths (`p_new_auth_password`: 64 chars, `p_new_wrapped_priv_keys`: 92 bytes, `p_new_kdf_salt`: 16 bytes; raises `P0001` on malformed inputs before modifying state).
  - Applies identical lockout check, expiry reset, and committed failure-counter increment as `fetch_recovery_backup`.
  - On valid token: updates `auth.users.encrypted_password` and `public.profile_key_backups` (`wrapped_priv_keys`, `kdf_salt`, `recovery_failed_attempts = 0`, `recovery_locked_until = NULL`, `updated_at = now()`) atomically and returns `('ok', target_id)`.

---

## 2. Atomic Password Change RPC (FR-002)

### `public.change_account_password(p_current_auth_password text, p_new_auth_password text, p_new_wrapped_priv_keys bytea, p_new_kdf_salt bytea)`
- **Returns**: `void`
- **Security**: `SECURITY DEFINER`, `SET search_path = public, extensions, auth`
- **Grants**: `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;`
- **Semantics**:
  - Requires `auth.uid() IS NOT NULL` (`28000`).
  - Validates `p_current_auth_password` / `p_new_auth_password` (64 chars), `p_new_wrapped_priv_keys` (92 bytes), `p_new_kdf_salt` (16 bytes).
  - Locks `auth.users` row (`WHERE id = auth.uid() FOR UPDATE`) and verifies `encrypted_password = extensions.crypt(p_current_auth_password, encrypted_password)`; raises `INVALID_CREDENTIALS` (`42501`) on mismatch.
  - Updates `auth.users.encrypted_password` AND `public.profile_key_backups` (`wrapped_priv_keys`, `kdf_salt`, `updated_at = now()`) inside one atomic transaction. Raises `KEY_BACKUP_NOT_FOUND` (`P0002`, rolling back both) if backup row is missing.

---

## 3. Direct-Chat Block Enforcement Helper & RLS Policies (FR-003)

### `public.is_direct_conversation_blocked(conv_id uuid, uid uuid)`
- **Returns**: `boolean` (`STABLE SECURITY DEFINER SET search_path = public`)
- **Grants**: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO authenticated;`
- **Logic**: Returns `true` iff `conv_id` has `is_group = false` AND another member `cm.user_id <> uid` in `public.conversation_members` has a row in `public.blocked_users` with `(blocker_id = uid AND blocked_id = cm.user_id)` OR `(blocker_id = cm.user_id AND blocked_id = uid)`.

### Updated Policies
1. `messages_insert_sender` on `public.messages`:
   - Preserves `sender_id = auth.uid()`, `is_conversation_member`, `NOT needs_rekey`, AND adds `AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())`.
2. `chat_media_insert_member` on `storage.objects`:
   - Preserves `bucket_id = 'chat-media'` and `is_conversation_member`, AND adds `AND NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())`.
3. `message_reactions_insert_own` and `message_reactions_update_own` on `public.message_reactions`:
   - Preserve existing checks AND add `AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())`.

---

## 4. Atomic Group Member Add RPC (FR-005)

### `public.add_group_member_with_keys(p_conversation_id uuid, p_target_user_id uuid, p_wrapped_keys jsonb)`
- **Returns**: `void` (`SECURITY DEFINER SET search_path = public`)
- **Grants**: `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE TO authenticated;`
- **Semantics**:
  - Requires `auth.uid() IS NOT NULL`.
  - Locks `public.conversations` row `FOR UPDATE`; verifies `is_group = true`, caller is member, target is in caller's `contacts`, `NOT is_blocked_between(caller_id, p_target_user_id)`, target is not already a member (`CONFLICT` / `23505`), and current member count `< 100` (`GROUP_LIMIT_EXCEEDED`).
  - Validates `p_wrapped_keys` is a JSON array with `recipient_id = p_target_user_id`, exact unique epoch coverage `1..=conv.current_epoch`, and valid base64 key bundle fields.
  - Inserts into `public.conversation_members` AND inserts all wrapped key rows into `public.conversation_member_keys` atomically.

---

## 5. Realtime Group Removal RLS Fix (FR-006)

- Policy `conversation_members_select_member` on `public.conversation_members`:
  ```sql
  CREATE POLICY conversation_members_select_member ON public.conversation_members
      FOR SELECT USING (
          user_id = auth.uid()
          OR public.is_conversation_member(conversation_id, auth.uid())
      );
  ```
- Ensures Supabase Realtime delivers `DELETE` events (`old_record` containing PK `(conversation_id, user_id)`) to the removed user immediately upon host removal or voluntary leave from another session.

---

## 6. Composite Pagination Index (FR-008)

```sql
CREATE INDEX IF NOT EXISTS idx_messages_conv_created_id
    ON public.messages (conversation_id, created_at DESC, id DESC);
```

Supports PostgREST keyset query:
`order=created_at.desc,id.desc&or=(created_at.lt.<ts>,and(created_at.eq.<ts>,id.lt.<id>))`

---

## 7. Transactional RLS Verification Suite (`supabase/tests/rls_security_tests.sql`) (FR-014)

Updated to:
1. Establish contacts via `send_contact_request` + `respond_contact_request(..., 'accept')` (replacing dropped `add_mutual_contact`).
2. Assert direct-chat block enforcement on `messages`, `storage.objects` (`chat-media`), and `message_reactions`, while confirming group chat sends still succeed.
3. Assert 5 failed `fetch_recovery_backup` attempts persist `recovery_failed_attempts = 5` and `recovery_locked_until > now()`, and the 6th attempt (even with the valid token) returns `'rate_limited'`.
4. Assert atomic `change_account_password` and atomic `add_group_member_with_keys` (including negative partial-key rollback tests).
