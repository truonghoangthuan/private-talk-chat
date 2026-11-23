# Contract: Supabase Schema, RLS, RPCs & Realtime Protocol Updates

**Feature**: `006-audit-security-reliability-fixes`  
**Date**: 2026-11-23  
**Spec**: [spec.md](spec.md)

This contract specifies all database schema, RLS, RPC, PostgREST query, and Realtime WebSocket changes introduced in migration `supabase/migrations/0004_security_reliability_remediation.sql` and `src-tauri/src/supabase/`.

---

## 1. Table & RLS Policy Changes

### 1.1 `public.profile_key_backups` (New Table)

| Policy | Operation | Expression |
|--------|-----------|------------|
| `profile_key_backups_select_own` | `SELECT` | `auth.uid() = id` |
| `profile_key_backups_insert_own` | `INSERT` | `auth.uid() = id` |
| `profile_key_backups_update_own` | `UPDATE` | `auth.uid() = id` |

`wrapped_priv_keys` and `kdf_salt` are migrated here and dropped from `public.profiles`.

### 1.2 Hardened Policies on Existing Tables

| Table | Change |
|-------|--------|
| `public.conversations` | **DROP** `conversations_insert_creator` (creation only via `create_conversation_with_keys`). **DROP** `conversations_update_member` (renames only via `rename_group_conversation`; `updated_at` maintained by trigger on `messages`). **UPDATE** `conversations_select_member` to `public.is_conversation_member(id, auth.uid())` only (no unauthenticated `direct_pair_key` string check leak). |
| `public.conversation_members` | **DROP** `can_bootstrap_conversation_member` clause; only active members may insert contacts into group conversations (`is_conversation_member(conversation_id, auth.uid())` AND `is_group = true` AND target in `contacts`). |
| `public.conversation_member_keys` | **UPDATE** `conversation_member_keys_insert_distributor` to also require `public.is_conversation_member(conversation_id, recipient_id)`. |
| `public.messages` | **UPDATE** `messages_insert_sender` to also require `NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND c.needs_rekey)` so no client can send messages under a stale pre-leave epoch. |

---

## 2. Updated & Added `SECURITY DEFINER` RPCs

1. **`public.create_conversation_with_keys(conv_id uuid, p_is_group boolean, p_name text, p_direct_pair_key text, p_member_ids uuid[], p_wrapped_keys jsonb) RETURNS public.conversations`**
   - Deduplicates `p_member_ids`, requires `caller_id = ANY(p_member_ids)`, verifies all other members are in `public.contacts` for `caller_id`.
   - For `NOT p_is_group`: requires exactly 2 distinct members, **computes** `canonical_dpk := LEAST(m1::text, m2::text) || ':' || GREATEST(m1::text, m2::text)` (ignores `p_direct_pair_key`), locks/returns existing row if present, and handles concurrent race via `ON CONFLICT (direct_pair_key) DO NOTHING` followed by `SELECT`.
   - Verifies `p_wrapped_keys` covers every member in `p_member_ids` and no non-members.

2. **`public.rename_group_conversation(conv_id uuid, new_name text) RETURNS public.conversations`** *(new)*
   - Verifies `auth.uid() IS NOT NULL`, `is_conversation_member(conv_id, auth.uid())`, `is_group = true`, and `char_length(trim(new_name)) BETWEEN 1 AND 80`.
   - Updates ONLY `name = trim(new_name), updated_at = now()`.

3. **`public.remove_or_leave_group_member(conv_id uuid, target_user_id uuid, new_epoch integer DEFAULT NULL, new_wrapped_keys jsonb DEFAULT '[]'::jsonb) RETURNS void`** *(hardened)*
   - Locks `conversations` row `FOR UPDATE`, verifies `is_group = true` and `(caller_id = target_user_id OR caller_id = conv_record.host_id)`.
   - Deletes `(conv_id, target_user_id)` from `conversation_members`; **raises `NOT_A_MEMBER` (`42501`) if `NOT FOUND`**.
   - If 0 members remain, deletes `conv_id` and returns.
   - Transfers `host_id` to earliest `(joined_at ASC, user_id ASC)` remaining member if target was host.
   - **Self-leave (`caller_id = target_user_id`)**: Rejects non-empty `new_wrapped_keys` or non-null `new_epoch`; sets `host_id = next_host_id, needs_rekey = true, updated_at = now()` without advancing `current_epoch`.
   - **Host removal (`caller_id <> target_user_id`)**: Requires `new_epoch = conv_record.current_epoch + 1`, validates `new_wrapped_keys` contains exactly one key per remaining member and zero non-members, sets `current_epoch = new_epoch, needs_rekey = false, updated_at = now()`, and inserts keys.

4. **`public.rotate_group_epoch_key(conv_id uuid, expected_epoch integer, new_wrapped_keys jsonb) RETURNS public.conversations`** *(new)*
   - Locks `conversations` row `FOR UPDATE`.
   - Verifies `caller_id` is an active member of `conv_id` and `conv_record.is_group = true`.
   - If `NOT conv_record.needs_rekey` or `conv_record.current_epoch <> expected_epoch`, returns `conv_record` immediately (idempotent convergence for concurrent senders).
   - Validates `new_wrapped_keys` has one key per current member and zero non-members, increments `current_epoch = expected_epoch + 1`, clears `needs_rekey = false`, inserts wrapped keys with `distributor_id = caller_id`, and returns updated `conversations`.

5. **`public.get_unread_counts() RETURNS TABLE (conversation_id uuid, unread_count integer)`** *(new)*
   - Requires `auth.uid() IS NOT NULL`.
   - Returns exact unread count per conversation where `auth.uid()` is a member (`m.sender_id <> auth.uid() AND NOT m.is_removed AND NOT EXISTS (SELECT 1 FROM public.message_reads r WHERE r.conversation_id = m.conversation_id AND r.message_id = m.id AND r.user_id = auth.uid())`), bypassing PostgREST's 1,000-row cap.

6. **Trigger `trg_messages_bump_conversation_updated_at`** *(new)*
   - `AFTER INSERT ON public.messages FOR EACH ROW`: updates `public.conversations SET updated_at = NEW.created_at WHERE id = NEW.conversation_id`.

7. **Realtime Publication**
   - Idempotently adds `messages`, `message_reads`, `pinned_messages`, `conversations`, `conversation_members`, and `contacts` to `supabase_realtime` publication if present.

---

## 3. PostgREST Client Query Contract (`src-tauri/src/supabase/postgrest.rs`)

- **Pagination**: `list_messages` formats `before` as `b.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)` (`...Z`, zero raw `+` characters) and sends query parameters via `.query(&[...])`.
- **Batch profile lookup**: `get_profiles_by_ids(&[Uuid])` fetches `/rest/v1/profiles?id=in.(...)` in chunks of 50.
- **Scoped read receipts**: `list_message_reads_for_messages(cid, &[Uuid])` fetches `/rest/v1/message_reads?conversation_id=eq.<cid>&message_id=in.(...)` in chunks of 50 (never unbounded).
- **Private key backup**: `insert_profile_key_backup` / `get_profile_key_backup` target `/rest/v1/profile_key_backups` for `auth.uid()` only.
- **Removed legacy path**: Non-RPC 3-step `create_conversation` fallback removed.

---

## 4. Realtime WebSocket Protocol Contract (`src-tauri/src/supabase/realtime.rs`)

1. **Supervised Reconnect Loop**: Reconnects on socket close/error with exponential backoff (`1s -> 2s -> 4s -> 8s -> 16s -> 30s`, capped at 30s) using fresh access token obtained from `ensure_active_session()`. Stops immediately on `disconnect()`.
2. **Token Refresh Push**: When `ensure_active_session()` refreshes JWT, sends Phoenix `access_token` event (`{ "topic": <topic>, "event": "access_token", "payload": { "access_token": <jwt> }, "ref": <n> }`) to `realtime:public`, `realtime:presence:global`, and active `realtime:room:<cid>`.
3. **Initial Presence Hydration**: Handles both `presence_state` (full snapshot replacing/merging `online_users`) and `presence_diff` (`joins`/`leaves`) on `realtime:presence:global`.
4. **Typing Room Subscription**: Joins `realtime:room:<cid>` via `phx_join` with `"config": { "broadcast": { "self": false } }` when active conversation changes (leaving prior room via `phx_leave`), and auto-rejoins active room on reconnect. Schedules 3.5s expiry sweep on incoming typing events.
