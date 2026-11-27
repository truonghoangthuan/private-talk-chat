# Contract: Supabase Schema, RLS, Bulk Read RPC & Realtime (`009-sealed-vault-ux-overhaul`)

**Feature**: `009-sealed-vault-ux-overhaul`  
**Date**: 2026-11-26  
**Migration**: `supabase/migrations/0006_reactions_and_bulk_read.sql`  
**Extends**: `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`  

---

## 1. `public.message_reactions` Table & RLS Policies

All emoji reactions are stored solely as authenticated ciphertexts (`ChaCha20-Poly1305` + `Ed25519`); plaintext emoji strings are never stored or transmitted in cleartext.

### 1.1 Schema
```sql
CREATE TABLE IF NOT EXISTS public.message_reactions (
    conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    epoch integer NOT NULL CHECK (epoch >= 1),
    nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 18 AND 1024),
    signature bytea NOT NULL CHECK (octet_length(signature) = 64),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_message_reactions_conv_msg
    ON public.message_reactions (conversation_id, message_id);
```

### 1.2 Row-Level Security (`ENABLE ROW LEVEL SECURITY`)

| Operation | Policy Name | Expression |
|-----------|-------------|------------|
| `SELECT` | `message_reactions_select_member` | `public.is_conversation_member(conversation_id, auth.uid())` |
| `INSERT` | `message_reactions_insert_own` | `user_id = auth.uid() AND public.is_conversation_member(conversation_id, auth.uid()) AND NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id AND c.needs_rekey = true) AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id AND m.conversation_id = message_reactions.conversation_id AND NOT m.is_removed)` |
| `UPDATE` | `message_reactions_update_own` | `USING (user_id = auth.uid() AND public.is_conversation_member(conversation_id, auth.uid()))` and identical `WITH CHECK` as `INSERT` |
| `DELETE` | `message_reactions_delete_own` | `user_id = auth.uid() AND public.is_conversation_member(conversation_id, auth.uid())` |

---

## 2. RPC Additions & Updates (`SECURITY DEFINER`, `SET search_path = public`)

### 2.1 `public.mark_all_conversations_read() RETURNS integer`
- Verifies `auth.uid() IS NOT NULL` (`28000: NOT_AUTHENTICATED`).
- Inserts missing `public.message_reads (conversation_id, message_id, user_id, seen_at)` rows across all conversations where `auth.uid()` is a member in `public.conversation_members`, `messages.sender_id <> auth.uid()`, and `NOT messages.is_removed`, using `ON CONFLICT (conversation_id, message_id, user_id) DO NOTHING`.
- Returns `GET DIAGNOSTICS inserted_count = ROW_COUNT`.
- Granted exclusively to `authenticated` (`REVOKE ALL ... FROM PUBLIC`).

### 2.2 Updated `public.remove_sent_message(msg_id uuid) RETURNS text`
- Extends existing sender-only message removal RPC (`0002_pinned_messages.sql`) to also execute:
  ```sql
  DELETE FROM public.message_reactions WHERE message_id = msg_id;
  ```
  prior to scrubbing `ciphertext`, `nonce`, `signature`, and `media_object_path` on `public.messages`.

---

## 3. Supabase Realtime Publication & Client Subscriptions

1. **Publication**: Migration `0006_reactions_and_bulk_read.sql` idempotently adds `public.message_reactions` to `supabase_realtime` publication.
2. **Rust Realtime Subscription (`src-tauri/src/supabase/realtime.rs` & `commands/mod.rs`)**:
   - Subscribes to `postgres_changes` (`*`: `INSERT`, `UPDATE`, `DELETE`) on `public.message_reactions`.
   - Extracts `conversation_id` and `message_id` from `record` (or `old_record` on `DELETE`, guaranteed present by the composite primary key), re-hydrates verified reaction counts for `(conversation_id, message_id)` when the session is unlocked, and emits `realtime:reactions_changed` to WebView.

---

## 4. `LocalLoopbackStore` Parity (`src-tauri/src/supabase/`)

`LocalLoopbackStore` MUST mirror all schema and policy invariants for offline mode and automated adversarial tests:
- `reactions: Vec<MessageReactionRow>` keyed by `(conversation_id, message_id, user_id)`.
- Enforces active membership, `NOT needs_rekey`, `NOT message.is_removed`, and same-conversation `message_id` checks on reaction upsert/delete.
- Clears matching `reactions` entries inside `remove_sent_message` and implements single-pass `mark_all_conversations_read`.
