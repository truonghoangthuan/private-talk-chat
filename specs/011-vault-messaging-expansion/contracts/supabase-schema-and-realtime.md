# Supabase Schema, RLS, RPC & Realtime Contract

**Feature**: `011-vault-messaging-expansion` | **Date**: 2026-11-27  
**Migration File**: `supabase/migrations/0007_vault_messaging_expansion.sql`  
**Local Parity**: Every table, RLS invariant, and RPC below MUST have matching behavior in `LocalLoopbackStore` (`src-tauri/src/supabase/`).

---

## 1. Tables & Schema Additions

### 1.1 `public.contact_requests`

- Columns: `id uuid PK`, `requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `created_at timestamptz NOT NULL DEFAULT now()`.
- Constraints: `UNIQUE (requester_id, recipient_id)`, `CHECK (requester_id <> recipient_id)`.
- RLS enabled:
  - `contact_requests_select_participant`: `FOR SELECT USING (auth.uid() = requester_id OR auth.uid() = recipient_id)`
  - Direct `INSERT`/`UPDATE`/`DELETE` denied to clients (all mutations go through hardened `SECURITY DEFINER` RPCs).

### 1.2 `public.user_blocks`

- Columns: `blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`, `created_at timestamptz NOT NULL DEFAULT now()`.
- Constraints: `PRIMARY KEY (blocker_id, blocked_id)`, `CHECK (blocker_id <> blocked_id)`.
- RLS enabled:
  - `user_blocks_select_own`: `FOR SELECT USING (auth.uid() = blocker_id)` (blocked user cannot enumerate who blocked them).
  - Direct `INSERT`/`UPDATE`/`DELETE` denied to clients (all mutations go through `block_user`/`unblock_user` RPCs).

### 1.3 `public.profile_key_backups` Alterations

- Add nullable columns:
  - `recovery_wrapped_priv_keys bytea NULL CHECK (recovery_wrapped_priv_keys IS NULL OR octet_length(recovery_wrapped_priv_keys) = 92)`
  - `recovery_kdf_salt bytea NULL CHECK (recovery_kdf_salt IS NULL OR octet_length(recovery_kdf_salt) = 16)`
  - `recovery_auth_hash text NULL`
  - `recovery_updated_at timestamptz NULL`
  - `recovery_failed_attempts integer NOT NULL DEFAULT 0`
  - `recovery_locked_until timestamptz NULL`
- Owner RLS policies (`auth.uid() = id`) remain unchanged; `anon` has ZERO direct table access to `profile_key_backups`.

---

## 2. Hardened RLS & Security Helper Updates

### 2.1 `public.is_blocked_between(a uuid, b uuid) RETURNS boolean`

- `LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public`
- Returns `EXISTS (SELECT 1 FROM public.user_blocks WHERE (blocker_id = a AND blocked_id = b) OR (blocker_id = b AND blocked_id = a))`.

### 2.2 Updated `conversation_members_insert_contact_or_self` Policy

- Preserves existing accepted-contact and group checks AND adds:
  - `AND NOT public.is_blocked_between(auth.uid(), conversation_members.user_id)`

### 2.3 Updated `create_conversation_with_keys` RPC

- Inside the member-validation loop, checks BOTH:
  - `EXISTS (SELECT 1 FROM public.contacts WHERE user_id = caller_id AND contact_id = uid)`
  - `AND NOT public.is_blocked_between(caller_id, uid)` (raises `USER_BLOCKED`, ERRCODE `42501`).

### 2.4 Legacy Unilateral Contact RPC Revocation

- `REVOKE ALL ON FUNCTION public.add_mutual_contact(text) FROM PUBLIC, authenticated;` so no client can bypass contact consent.

---

## 3. New `SECURITY DEFINER` RPCs

### 3.1 Contact Consent & Blocking RPCs (`GRANT EXECUTE TO authenticated`)

1. `public.send_contact_request(target_username text) RETURNS jsonb`
   - Rejects unauthenticated (`28000`), unknown username (`USER_NOT_FOUND`, `P0002`), self (`CANNOT_ADD_SELF`, `P0001`), blocked either direction (`CONTACT_BLOCKED`, `42501`), already accepted contact (`ALREADY_CONTACTS`, `P0001`), or duplicate outgoing request (`REQUEST_ALREADY_PENDING`, `P0001`).
   - If reciprocal pending request `(target -> caller)` exists: deletes it, inserts both `(caller, target)` and `(target, caller)` into `public.contacts`, returns `{ "status": "accepted", "profile": ... }`.
   - Otherwise inserts into `public.contact_requests` and returns `{ "status": "pending", "request_id": ..., "created_at": ..., "profile": ... }`.

2. `public.respond_contact_request(p_request_id uuid, p_action text) RETURNS void`
   - Locks request row `FOR UPDATE`; verifies `recipient_id = auth.uid()` (else `FORBIDDEN_OR_NOT_FOUND`, `42501`).
   - `p_action = 'accept'`: rejects if `is_blocked_between`, deletes request, inserts mutual rows in `public.contacts`.
   - `p_action = 'decline'`: deletes request.
   - `p_action = 'block'`: deletes request, deletes any reverse request/contacts, inserts `(auth.uid(), requester_id)` into `public.user_blocks`.
   - Any other action raises `INVALID_ACTION` (`P0001`).

3. `public.cancel_contact_request(p_request_id uuid) RETURNS void`
   - Deletes from `public.contact_requests WHERE id = p_request_id AND requester_id = auth.uid()`; raises `NOT_FOUND` if 0 rows.

4. `public.remove_contact(p_target_user_id uuid) RETURNS void`
   - Deletes both `(auth.uid(), p_target_user_id)` and `(p_target_user_id, auth.uid())` from `public.contacts`.

5. `public.block_user(p_target_user_id uuid) RETURNS public.profiles`
   - Rejects self; verifies target profile exists; inserts `(auth.uid(), p_target_user_id)` into `public.user_blocks ON CONFLICT DO NOTHING`; deletes mutual `public.contacts` rows and all `public.contact_requests` between caller and target; returns target profile.

6. `public.unblock_user(p_target_user_id uuid) RETURNS void`
   - Deletes `(auth.uid(), p_target_user_id)` from `public.user_blocks`. Does NOT touch `public.contacts`.

### 3.2 Offline Recovery RPCs

1. `public.set_recovery_key_backup(p_recovery_wrapped_priv_keys bytea, p_recovery_kdf_salt bytea, p_recovery_auth_token text) RETURNS timestamptz`
   - `GRANT EXECUTE TO authenticated` (`REVOKE FROM PUBLIC, anon`).
   - Validates `octet_length(p_recovery_wrapped_priv_keys) = 92`, `octet_length(p_recovery_kdf_salt) = 16`, `char_length(p_recovery_auth_token) = 64`.
   - Updates caller's `public.profile_key_backups` row with `recovery_auth_hash = extensions.crypt(p_recovery_auth_token, extensions.gen_salt('bf', 10))`, resets `recovery_failed_attempts = 0` and `recovery_locked_until = NULL`, sets `recovery_updated_at = now()`, returns `recovery_updated_at`.

2. `public.get_recovery_key_status() RETURNS TABLE (has_recovery_key boolean, updated_at timestamptz)`
   - `GRANT EXECUTE TO authenticated`. Returns `(recovery_auth_hash IS NOT NULL AND recovery_wrapped_priv_keys IS NOT NULL, recovery_updated_at)` for `auth.uid()`. Never exposes `recovery_auth_hash`.

3. `public.fetch_recovery_backup(p_username text, p_recovery_auth_token text) RETURNS TABLE (user_id uuid, recovery_wrapped_priv_keys bytea, recovery_kdf_salt bytea)`
   - `SECURITY DEFINER SET search_path = public, extensions`, `GRANT EXECUTE TO anon, authenticated`.
   - Looks up profile by `lower(username::text) = lower(trim(p_username))` and locks `profile_key_backups` `FOR UPDATE`.
   - If not found, or `recovery_auth_hash IS NULL`, or `recovery_locked_until > now()`: raises uniform `INVALID_RECOVERY_KEY` (`42501`) (or `RECOVERY_RATE_LIMITED` when locked).
   - Verifies `recovery_auth_hash = extensions.crypt(p_recovery_auth_token, recovery_auth_hash)`. On mismatch: increments `recovery_failed_attempts`; if `>= 5`, sets `recovery_locked_until = now() + interval '15 minutes'`; raises `INVALID_RECOVERY_KEY` (`42501`).
   - On match: returns `(id, recovery_wrapped_priv_keys, recovery_kdf_salt)`.

4. `public.complete_account_recovery(p_username text, p_recovery_auth_token text, p_new_auth_password text, p_new_wrapped_priv_keys bytea, p_new_kdf_salt bytea) RETURNS uuid`
   - `SECURITY DEFINER SET search_path = public, extensions, auth`, `GRANT EXECUTE TO anon, authenticated`.
   - Validates byte lengths (`92`, `16`) and `char_length(p_new_auth_password) = 64`.
   - Re-verifies `recovery_auth_hash` under `FOR UPDATE` (same lockout/fail-closed rules).
   - Atomically updates:
     - `auth.users SET encrypted_password = extensions.crypt(p_new_auth_password, extensions.gen_salt('bf', 10)), updated_at = now() WHERE id = target_id`
     - `public.profile_key_backups SET wrapped_priv_keys = p_new_wrapped_priv_keys, kdf_salt = p_new_kdf_salt, recovery_failed_attempts = 0, recovery_locked_until = NULL, updated_at = now() WHERE id = target_id`
   - Returns `target_id`.

---

## 4. Realtime Publication & Storage

- **Realtime**: Idempotently add `public.contact_requests` and `public.user_blocks` to `supabase_realtime` publication and subscribe in `src-tauri/src/supabase/realtime.rs`.
- **Storage**: No changes required; `chat-media` already enforces `52428800` bytes (50 MiB) and `allowed_mime_types = ['application/octet-stream']` for all encrypted attachments.
- **GoTrue Auth HTTP Endpoint (FR-007)**: `SupabaseClient::auth_update_password(access_token, new_derived_auth_password)` calls `PUT {url}/auth/v1/user` with `Authorization: Bearer {access_token}`, `apikey: {anon_key}`, JSON body `{ "password": new_derived_auth_password }` (and matching `LocalLoopbackStore` update).
