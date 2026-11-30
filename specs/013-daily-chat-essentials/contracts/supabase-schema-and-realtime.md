# Supabase Schema, RLS & Realtime Contract: Daily Chat Essentials

**Feature**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

Of the 10 features in `013-daily-chat-essentials`, 9 require **zero** database schema changes (relying on existing tables, Realtime Presence, client-side `SearchIndex`, Windows DPAPI, and HKCU startup registration). Only **Group Quick Polls (`FR-011`)** introduces a small, zero-plaintext SQL migration (`supabase/migrations/0010_group_polls.sql`).

---

## 1. Migration `0010_group_polls.sql`

### 1.1 `public.poll_votes`
Stores per-member end-to-end encrypted, Ed25519-signed vote payloads (mirroring `public.message_reactions`).

```sql
CREATE TABLE IF NOT EXISTS public.poll_votes (
    conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    epoch integer NOT NULL CHECK (epoch >= 1),
    nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 18 AND 512),
    signature bytea NOT NULL CHECK (octet_length(signature) = 64),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_poll_votes_conv_msg
    ON public.poll_votes (conversation_id, message_id);

ALTER TABLE public.poll_votes ENABLE ROW LEVEL SECURITY;
```

**RLS Policies (`public.poll_votes`)**:
- `poll_votes_select_member` (`FOR SELECT`):
  - `public.is_conversation_member(conversation_id, auth.uid())`
- `poll_votes_insert_own` (`FOR INSERT`):
  - `user_id = auth.uid()`
  - `public.is_conversation_member(conversation_id, auth.uid())`
  - Conversation exists with `c.is_group = true AND c.needs_rekey = false`
  - Message exists in `conversation_id` with `NOT m.is_removed`
  - `NOT EXISTS (SELECT 1 FROM public.poll_closures pc WHERE pc.conversation_id = poll_votes.conversation_id AND pc.message_id = poll_votes.message_id)`
- `poll_votes_update_own` (`FOR UPDATE`):
  - `USING`: `user_id = auth.uid() AND public.is_conversation_member(conversation_id, auth.uid())`
  - `WITH CHECK`: identical to `poll_votes_insert_own` (prevents post-close vote changes and post-leave voting before rekey)
- `poll_votes_delete_own` (`FOR DELETE`):
  - `user_id = auth.uid()`
  - `public.is_conversation_member(conversation_id, auth.uid())`
  - `NOT EXISTS (SELECT 1 FROM public.poll_closures pc WHERE pc.conversation_id = poll_votes.conversation_id AND pc.message_id = poll_votes.message_id)` (prevents post-close retraction)

### 1.2 `public.poll_closures`
Stores immutable, Ed25519-signed poll closure markers authorized only for the poll creator or group host.

```sql
CREATE TABLE IF NOT EXISTS public.poll_closures (
    conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
    closed_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    epoch integer NOT NULL CHECK (epoch >= 1),
    signature bytea NOT NULL CHECK (octet_length(signature) = 64),
    closed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, message_id)
);

ALTER TABLE public.poll_closures ENABLE ROW LEVEL SECURITY;
```

**RLS Policies (`public.poll_closures`)**:
- `poll_closures_select_member` (`FOR SELECT`):
  - `public.is_conversation_member(conversation_id, auth.uid())`
- `poll_closures_insert_creator_or_host` (`FOR INSERT`):
  - `closed_by = auth.uid()`
  - `public.is_conversation_member(conversation_id, auth.uid())`
  - Conversation exists with `c.is_group = true AND c.needs_rekey = false`
  - Message exists in `conversation_id` with `NOT m.is_removed` AND (`m.sender_id = auth.uid()` OR `c.host_id = auth.uid()`)
- `UPDATE` / `DELETE`: **No policies** (denied by default; immutable once closed).

### 1.3 Updated `remove_sent_message` RPC
Extend `public.remove_sent_message(msg_id uuid)` (from `0006_reactions_and_bulk_read.sql`) to also delete:
- `DELETE FROM public.poll_votes WHERE message_id = msg_id;`
- `DELETE FROM public.poll_closures WHERE message_id = msg_id;`
before wiping `messages.ciphertext`, `nonce`, `signature`, `media_object_path`, and setting `is_removed = true`.

### 1.4 Realtime Publication
Idempotently register both tables in `supabase_realtime`:
- `ALTER PUBLICATION supabase_realtime ADD TABLE public.poll_votes;`
- `ALTER PUBLICATION supabase_realtime ADD TABLE public.poll_closures;`

---

## 2. Realtime Protocol Extensions (`src-tauri/src/supabase/realtime.rs`)

### 2.1 `realtime:public` (`postgres_changes`)
Add two subscriptions to the existing `phx_join` `postgres_changes` array:
```json
{ "event": "*", "schema": "public", "table": "poll_votes" },
{ "event": "*", "schema": "public", "table": "poll_closures" }
```

### 2.2 `realtime:presence:global` (`presence` track payload)
Extend the existing `track` payload while retaining `"status": "online"` for backward compatibility:
```json
{
  "user_id": "<uuid>",
  "status": "online",
  "availability": "available | busy | dnd | away",
  "status_note": "In a meeting",
  "online_at": "2026-11-30T11:30:00Z"
}
```
- `status_note` is omitted or `null` when empty or while Quick-Locked (when Quick-Locked, `availability` is `"away"` and `status_note` is `null`).
- On `presence_state` / `presence_diff`, extract `metas[0].availability` (defaulting to `"available"` if absent) and `metas[0].status_note` (sanitized to `<= 60` chars, control chars stripped). On leave (no remaining metas for a user), remove the user so callers resolve `AvailabilityStatus::Offline`.

---

## 3. Existing Query Extensions (No Schema Change)

### 3.1 Local Read-Watermark Unread Counting (`FR-008`)
When `send_read_receipts == false` and a conversation has a local `LocalReadWatermark { created_at, message_id }` older than `latest_timestamp`:
- **Remote PostgREST**: `HEAD /rest/v1/messages` with `Prefer: count=exact`, filtering:
  - `conversation_id=eq.{cid}`
  - `sender_id=neq.{user_id}`
  - `is_removed=eq.false`
  - `or=(created_at.gt.{ts},and(created_at.eq.{ts},id.gt.{mid}))`
  - Parse total from `Content-Range` header (`*/N`). Uses existing composite index `idx_messages_conv_created_id`. Zero database writes.
- **`LocalLoopbackStore`**: Count matching rows in `store.messages` with identical predicate.

---

## 4. `LocalLoopbackStore` Parity Requirements

`src-tauri/src/supabase/postgrest/messages.rs` (and `mod.rs`) MUST implement full loopback parity for:
- `list_poll_votes_for_messages`, `upsert_poll_vote`, `delete_poll_vote` (enforcing group-only, membership, `!needs_rekey`, non-removed message, and not-closed checks).
- `list_poll_closures_for_messages`, `insert_poll_closure` (enforcing group-only, membership, `!needs_rekey`, non-removed message, creator-or-host authorization, and immutability).
- `rpc_remove_sent_message` deleting matching `poll_votes` and `poll_closures`.
- `count_unread_messages_after` matching the PostgREST predicate.
