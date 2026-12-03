# Supabase Schema, RLS, RPC & Realtime Contract: Daily Chat Controls & Privacy Polish

**Feature**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

Only **Feature 2 (Disappearing Messages)** modifies the Supabase PostgreSQL schema. Features 1, 3, 4, and 5 require zero database migrations (Features 3 and 4 extend the E2EE `EncryptedMessageEnvelope` ciphertext JSON; Features 1 and 5 operate 100% locally).

> During implementation, mirror this migration contract into `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md` per `AGENTS.md`.

---

## 1. Migration `supabase/migrations/0013_disappearing_messages.sql`

### Table Alterations

1. **`public.conversations`**:
   - `disappearing_ttl_seconds integer NULL`
   - `disappearing_updated_by uuid NULL REFERENCES public.profiles(id)`
   - `disappearing_updated_at timestamptz NULL`
   - Constraint `conversations_disappearing_ttl_valid`:
     `CHECK (disappearing_ttl_seconds IS NULL OR disappearing_ttl_seconds IN (3600, 86400, 604800))`

2. **`public.messages`**:
   - `expires_at timestamptz NULL`
   - Index `idx_messages_expires_at`:
     `CREATE INDEX IF NOT EXISTS idx_messages_expires_at ON public.messages (expires_at) WHERE expires_at IS NOT NULL;`
   - Ensure `ALTER TABLE public.messages REPLICA IDENTITY FULL;` so Realtime `DELETE` events include `old_record.id` and `old_record.conversation_id`.

### Triggers & RLS Policies

1. **Immutability Trigger (`messages_prevent_expires_at_change`)**:
   - `BEFORE UPDATE ON public.messages FOR EACH ROW`
   - If `NEW.expires_at IS DISTINCT FROM OLD.expires_at` -> `RAISE EXCEPTION 'EXPIRES_AT_IMMUTABLE' USING ERRCODE = '42501';`
   - Guarantees editing a disappearing message can never extend or clear its expiration deadline.

2. **Updated `messages_select_member` Policy**:
   ```sql
   DROP POLICY IF EXISTS messages_select_member ON public.messages;
   CREATE POLICY messages_select_member ON public.messages
       FOR SELECT USING (
           public.is_conversation_member(conversation_id, auth.uid())
           AND (expires_at IS NULL OR expires_at > now())
       );
   ```
   - Fail-closed read wall: expired messages are immediately unreadable via PostgREST even before a purge sweep executes.

3. **Updated `messages_insert_sender` Policy**:
   - Retains existing `sender_id = auth.uid()`, `is_conversation_member`, `NOT needs_rekey`, and `NOT is_direct_conversation_blocked` checks.
   - Adds disappearing timer enforcement:
     ```sql
     AND (
         NOT EXISTS (
             SELECT 1
             FROM public.conversations c
             WHERE c.id = conversation_id
               AND c.disappearing_ttl_seconds IS NOT NULL
         )
         OR (
             expires_at IS NOT NULL
             AND expires_at > now() - interval '60 seconds'
             AND expires_at <= now() + make_interval(
                 secs => (
                     SELECT c.disappearing_ttl_seconds + 300
                     FROM public.conversations c
                     WHERE c.id = conversation_id
                 )
             )
         )
     )
     ```
   - Prevents a tampered or stale client from inserting a non-expiring (`expires_at IS NULL`) or arbitrarily long-lived message into a conversation with an active disappearing timer, while tolerating minor client clock skew (±5 minutes).

---

## 2. `SECURITY DEFINER` RPCs

### `public.set_conversation_disappearing_timer`

Atomically updates a conversation's disappearing timer and inserts the sender's persistent (`expires_at = NULL`), Ed25519-signed encrypted timer-change notice message.

- **Signature**:
  ```sql
  public.set_conversation_disappearing_timer(
      p_conv_id uuid,
      p_ttl_seconds integer,
      p_notice_id uuid,
      p_epoch integer,
      p_nonce bytea,
      p_ciphertext bytea,
      p_signature bytea
  ) RETURNS public.conversations
  ```
- **Security Checks**:
  1. `caller_id := auth.uid()` not null (`NOT_AUTHENTICATED`, `42501`).
  2. `public.is_conversation_member(p_conv_id, caller_id)` (`FORBIDDEN`, `42501`).
  3. `NOT public.is_direct_conversation_blocked(p_conv_id, caller_id)` (`FORBIDDEN`, `42501`).
  4. Lock conversation row `FOR UPDATE`; missing -> `NOT_FOUND` (`P0002`).
  5. If `conv_row.is_group AND conv_row.host_id IS DISTINCT FROM caller_id` -> `FORBIDDEN` (`42501`). (Direct chats & `Note to Self` allow member; groups allow host only.)
  6. If `conv_row.needs_rekey` -> `REKEY_REQUIRED` (`42501`).
  7. `p_ttl_seconds IS NULL OR p_ttl_seconds IN (3600, 86400, 604800)` (`INVALID_TTL`, `22023`).
  8. `p_epoch = conv_row.current_epoch`, `octet_length(p_nonce) = 12`, `octet_length(p_ciphertext) BETWEEN 1 AND 4096`, `octet_length(p_signature) = 64`.
- **Mutations**:
  1. `UPDATE public.conversations SET disappearing_ttl_seconds = p_ttl_seconds, disappearing_updated_by = caller_id, disappearing_updated_at = now(), updated_at = now() WHERE id = p_conv_id RETURNING * INTO conv_row;`
  2. `INSERT INTO public.messages (id, conversation_id, sender_id, epoch, nonce, ciphertext, signature, expires_at) VALUES (p_notice_id, p_conv_id, caller_id, p_epoch, p_nonce, p_ciphertext, p_signature, NULL);`
  3. Returns `conv_row`.
- **Grants**: `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`

### `public.purge_expired_messages`

Permanently deletes expired messages belonging to conversations where `auth.uid()` is an active member, cascading dependent rows (`pinned_messages`, `message_reads`, `message_reactions`, `poll_votes`, `poll_closures`), and returns deleted identifiers plus any `media_object_path` for storage cleanup.

- **Signature**:
  ```sql
  public.purge_expired_messages(
      p_conv_id uuid DEFAULT NULL
  ) RETURNS TABLE (
      id uuid,
      conversation_id uuid,
      media_object_path text
  )
  ```
- **Security Checks**:
  1. `caller_id := auth.uid()` not null (`NOT_AUTHENTICATED`, `42501`).
  2. If `p_conv_id IS NOT NULL` and `NOT public.is_conversation_member(p_conv_id, caller_id)` -> `FORBIDDEN` (`42501`).
- **Mutation**:
  ```sql
  RETURN QUERY
  DELETE FROM public.messages m
  WHERE m.expires_at IS NOT NULL
    AND m.expires_at <= now()
    AND (p_conv_id IS NULL OR m.conversation_id = p_conv_id)
    AND public.is_conversation_member(m.conversation_id, caller_id)
  RETURNING m.id, m.conversation_id, m.media_object_path;
  ```
- **Storage Cleanup**: Caller deletes every returned non-null `media_object_path` from bucket `chat-media` via `SupabaseClient::delete_storage_object` (already authorized by `chat_media_delete_member`).
- **Grants**: `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`

---

## 3. `LocalLoopbackStore` Parity (`src-tauri/src/supabase/`)

The in-memory loopback backend MUST mirror every rule above identically so offline/automated Rust tests verify exact production invariants:
- `ConversationRow` adds `disappearing_ttl_seconds: Option<i32>`, `disappearing_updated_by: Option<Uuid>`, `disappearing_updated_at: Option<DateTime<Utc>>`.
- `MessageRow` adds `expires_at: Option<DateTime<Utc>>`.
- `insert_message`: enforces `disappearing_ttl_seconds` deadline check (rejects `expires_at: None` or out-of-window timestamps with `SupabaseError::Forbidden`).
- `update_message_ciphertext` (edits): rejects any mutation of `expires_at` (`SupabaseError::Forbidden`).
- `list_messages`, `list_messages_around`, `get_message`, `get_messages_by_ids`: filter out rows where `expires_at.is_some_and(|exp| exp <= Utc::now())`.
- `rpc_set_conversation_disappearing_timer`: enforces membership, block check, host-only group check, `needs_rekey`, valid TTL, atomic conversation update + notice insert.
- `rpc_purge_expired_messages`: hard-deletes expired rows for member conversations, cascades `pinned_messages`, `message_reads`, `message_reactions`, `poll_votes`, `poll_closures` in `LocalLoopbackStore`, and returns `(id, conversation_id, media_object_path)` tuples.

---

## 4. Realtime Behavior

- **`conversations` UPDATE**: Existing `postgres_changes` handler refreshes `ConversationDto` (delivering the updated `disappearing_ttl_seconds` to all members in real time) and emits `realtime:conversation_updated`.
- **`messages` INSERT**: Existing `postgres_changes` handler decrypts and emits the signed `DisappearingTimerChanged` notice via `realtime:message_upsert`.
- **`messages` DELETE**: Realtime handler checks `old_record.id` and `old_record.conversation_id`, evicts local RAM caches (`media_cache`, `media_descriptor_cache`, `search_index`), prunes `saved_bookmarks`, emits `realtime:messages_expired`, and refreshes taskbar badge & pins.
- **Independent Local Expiry Enforcement**: Because RLS hides expired rows on `DELETE` evaluation for peers and because clients may be offline when expiry passes, every unlocked client also runs a deterministic local expiry check inside `lib.rs`'s existing 2-second background loop (local RAM/UI eviction immediately at `now >= expires_at`; remote `purge_expired_messages` every 30s or upon local expiry trigger, unlock, or conversation open).
