# Supabase Schema, RLS & Realtime Contract Delta

**Feature**: `010-fix-audit-findings`
**Migration**: `supabase/migrations/0007_audit_remediation.sql`
**Date**: 2026-11-27

Extends `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` and migrations `0001`–`0006`.

---

## 1. New Tables & RLS Policies

### `public.contact_requests`
```sql
CREATE TABLE IF NOT EXISTS public.contact_requests (
    requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (requester_id, recipient_id),
    CHECK (requester_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_contact_requests_recipient_created
    ON public.contact_requests (recipient_id, created_at DESC);
```
- RLS enabled:
  - `contact_requests_select_participant`: `FOR SELECT USING (auth.uid() = requester_id OR auth.uid() = recipient_id)`
  - Direct `INSERT`/`UPDATE`/`DELETE` policies are intentionally omitted; all writes go through `SECURITY DEFINER` RPCs.

### `public.blocked_users`
```sql
CREATE TABLE IF NOT EXISTS public.blocked_users (
    blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked
    ON public.blocked_users (blocked_id);
```
- RLS enabled:
  - `blocked_users_select_own`: `FOR SELECT USING (auth.uid() = blocker_id)`
  - Direct `INSERT`/`UPDATE`/`DELETE` policies are intentionally omitted; all writes go through `SECURITY DEFINER` RPCs.

---

## 2. Helper & Updated RLS Policies

### `public.is_blocked_between(a uuid, b uuid) RETURNS boolean`
`STABLE SECURITY DEFINER SET search_path = public` — returns `true` iff `(blocker_id = a AND blocked_id = b)` or `(blocker_id = b AND blocked_id = a)` exists in `public.blocked_users`.

### Updated `conversation_members_insert_contact_or_self` Policy
Adds `AND NOT public.is_blocked_between(auth.uid(), conversation_members.user_id)` alongside the existing accepted `public.contacts` check so blocked users cannot be added to existing groups.

---

## 3. RPC Functions

All RPCs are `SECURITY DEFINER SET search_path = public`, with `REVOKE ALL ... FROM PUBLIC; GRANT EXECUTE ... TO authenticated;`.

1. **Drop legacy `public.add_mutual_contact(text)`**: Prevents bypassing contact consent via legacy RPC calls.
2. **`public.send_contact_request(target_username text) RETURNS jsonb`**:
   - Validates `auth.uid()`, resolves `target_profile` case-insensitively (`USER_NOT_FOUND`), rejects self (`CANNOT_ADD_SELF`), rejects blocked pairs (`CONTACT_BLOCKED`, ERRCODE `42501`).
   - If already in `public.contacts`, returns `{ "status": "accepted", "profile": ... }`.
   - If reverse request `(target.id, caller_id)` exists in `public.contact_requests`, deletes it, inserts mutual `(caller_id, target.id)` and `(target.id, caller_id)` into `public.contacts`, and returns `{ "status": "accepted", "profile": ... }`.
   - Otherwise inserts `(caller_id, target.id)` into `public.contact_requests` `ON CONFLICT DO NOTHING` and returns `{ "status": "pending", "profile": ... }`.
3. **`public.respond_contact_request(p_requester_id uuid, p_action text) RETURNS void`**:
   - Validates `p_action IN ('accept', 'decline')` and existence of `(p_requester_id, caller_id)` in `public.contact_requests` (`REQUEST_NOT_FOUND`).
   - Deletes pending request(s) between the pair.
   - On `'accept'`: verifies `NOT public.is_blocked_between(caller_id, p_requester_id)` (`CONTACT_BLOCKED`), then inserts mutual rows into `public.contacts`.
4. **`public.remove_contact(p_contact_id uuid) RETURNS void`**:
   - Deletes mutual `public.contacts` rows and any pending `public.contact_requests` rows between `caller_id` and `p_contact_id`.
5. **`public.block_user(p_target_user_id uuid) RETURNS void`**:
   - Rejects self-block (`CANNOT_BLOCK_SELF`), inserts `(caller_id, p_target_user_id)` into `public.blocked_users` `ON CONFLICT DO NOTHING`, and deletes any `public.contacts` or `public.contact_requests` rows between the pair. Leaves existing group memberships intact.
6. **`public.unblock_user(p_target_user_id uuid) RETURNS void`**:
   - Deletes `(caller_id, p_target_user_id)` from `public.blocked_users`.
7. **Updated `public.create_conversation_with_keys(...)`**:
   - Adds `IF uid <> caller_id AND public.is_blocked_between(caller_id, uid) THEN RAISE EXCEPTION 'CONTACT_BLOCKED' USING ERRCODE = '42501'; END IF;` before checking/returning existing DMs or creating DMs/groups.
8. **`public.mark_conversation_read_up_to(p_conversation_id uuid, p_up_to_message_id uuid) RETURNS integer`**:
   - Validates `auth.uid()` and `public.is_conversation_member(p_conversation_id, caller_id)` (`NOT_A_MEMBER`, `42501`).
   - Looks up `(created_at)` of `p_up_to_message_id` where `id = p_up_to_message_id AND conversation_id = p_conversation_id`; if not found, raises `MESSAGE_NOT_FOUND` (`P0002`) so cross-conversation IDs fail closed.
   - Inserts `public.message_reads` for all non-removed messages from other senders in `p_conversation_id` where `(created_at < cutoff_ts OR (created_at = cutoff_ts AND id <= p_up_to_message_id))` with `ON CONFLICT DO NOTHING`, returning `ROW_COUNT`.
9. **`public.get_latest_messages_for_user() RETURNS SETOF public.messages`**:
   - Validates `auth.uid()` and returns `DISTINCT ON (m.conversation_id) m.*` for all conversations where caller is a member, ordered by `m.conversation_id, m.created_at DESC, m.id DESC`.

---

## 4. Realtime Publication & Client Subscriptions

- Migration `0007` idempotently registers `public.contact_requests` in `supabase_realtime` publication (alongside existing `public.contacts`).
- `src-tauri/src/supabase/realtime.rs` updates `postgres_changes` join payload:
  - `{ "event": "*", "schema": "public", "table": "contacts" }` (upgraded from `"INSERT"`)
  - `{ "event": "*", "schema": "public", "table": "contact_requests" }` (added)
- `LocalLoopbackStore` in `src-tauri/src/supabase/postgrest.rs` implements identical fail-closed semantics for all new RPCs so offline/unit test coverage matches production PostgreSQL behavior.
