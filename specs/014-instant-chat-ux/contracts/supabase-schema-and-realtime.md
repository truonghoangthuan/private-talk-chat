# Supabase Schema, Storage RLS, RPC & Realtime Contract: Instant Chat UX

**Feature Branch**: `014-instant-chat-ux`  
**Migration**: `supabase/migrations/0011_group_identity_and_last_active.sql`  
**Date**: 2026-11-30  
**Spec**: [../spec.md](../spec.md) | **Data Model**: [../data-model.md](../data-model.md)

This migration extends Bloop's PostgreSQL schema and Storage RLS policies strictly for group identity metadata (member-scoped group avatars + ciphertext-only group topics) and privacy-gated `last_active_at` timestamps. Link previews live entirely inside existing `public.messages` ciphertext and require zero schema changes.

---

## 1. Schema Changes (`0011_group_identity_and_last_active.sql`)

### 1.1 `public.conversations`

Add nullable group avatar path and E2EE group topic columns:

```sql
ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS avatar_path text NULL,
    ADD COLUMN IF NOT EXISTS topic_epoch integer NULL,
    ADD COLUMN IF NOT EXISTS topic_updated_by uuid NULL REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS topic_nonce bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_ciphertext bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_signature bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_updated_at timestamptz NULL;
```

Constraints (added idempotently via `DO $$ ... END $$` checking `pg_constraint`):
- `conversations_group_avatar_only`: `avatar_path IS NULL OR is_group = true`
- `conversations_topic_epoch_positive`: `topic_epoch IS NULL OR topic_epoch >= 1`
- `conversations_topic_nonce_len`: `topic_nonce IS NULL OR octet_length(topic_nonce) = 12`
- `conversations_topic_ciphertext_len`: `topic_ciphertext IS NULL OR octet_length(topic_ciphertext) BETWEEN 1 AND 2048`
- `conversations_topic_signature_len`: `topic_signature IS NULL OR octet_length(topic_signature) = 64`
- `conversations_group_topic_tuple`:
  ```sql
  (
      topic_epoch IS NULL AND topic_updated_by IS NULL AND topic_nonce IS NULL
      AND topic_ciphertext IS NULL AND topic_signature IS NULL
  ) OR (
      is_group = true
      AND topic_epoch IS NOT NULL AND topic_updated_by IS NOT NULL AND topic_nonce IS NOT NULL
      AND topic_ciphertext IS NOT NULL AND topic_signature IS NOT NULL
  )
  ```

### 1.2 `public.profiles`

Add privacy-gated activity columns:

```sql
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS share_last_active boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS last_active_at timestamptz NULL;
```

---

## 2. Storage Bucket RLS Hardening (`storage.objects` / `avatars`)

Replace broad `avatars_select_authenticated` and add group-member policies so `groups/<conversation_id>/<filename>` objects are strictly isolated to active group members while keeping `<user_id>/<filename>` user avatars working identically:

- **`avatars_select_authenticated`** (narrowed):
  - `bucket_id = 'avatars' AND auth.role() = 'authenticated' AND (storage.foldername(name))[1] <> 'groups'`
- **`group_avatars_select_member`**:
  - `bucket_id = 'avatars' AND (storage.foldername(name))[1] = 'groups' AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())`
- **`group_avatars_insert_member`**:
  - `FOR INSERT WITH CHECK (bucket_id = 'avatars' AND (storage.foldername(name))[1] = 'groups' AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid()))`
- **`group_avatars_update_member`**:
  - `FOR UPDATE USING (...) WITH CHECK (...)` matching `group_avatars_select_member`
- **`group_avatars_delete_member`**:
  - `FOR DELETE USING (...)` matching `group_avatars_select_member`

---

## 3. Narrow `SECURITY DEFINER` RPCs

All RPCs set `SET search_path = public`, `REVOKE ALL ... FROM PUBLIC, anon`, and `GRANT EXECUTE ... TO authenticated`.

### 3.1 `public.update_group_avatar(p_conv_id uuid, p_avatar_path text)` -> `public.conversations`

- Requires `auth.uid() IS NOT NULL`.
- Requires `public.is_conversation_member(p_conv_id, auth.uid())`.
- Locks row `FOR UPDATE`; requires `is_group = true`.
- If `p_avatar_path IS NOT NULL`: validates exact regex `'^groups/' || p_conv_id::text || '/[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$'` (case-insensitive extension) and rejects `'..'`.
- Updates `avatar_path = p_avatar_path, updated_at = now()` and returns updated row.

### 3.2 `public.update_group_topic(p_conv_id uuid, p_topic_epoch integer, p_topic_nonce bytea, p_topic_ciphertext bytea, p_topic_signature bytea)` -> `public.conversations`

- Requires `auth.uid() IS NOT NULL`.
- Requires `public.is_conversation_member(p_conv_id, auth.uid())`.
- Locks row `FOR UPDATE`; requires `is_group = true`.
- **Clear path** (`p_topic_ciphertext IS NULL`): clears `topic_epoch`, `topic_updated_by`, `topic_nonce`, `topic_ciphertext`, `topic_signature`, `topic_updated_at` to `NULL`, sets `updated_at = now()`, returns row.
- **Set/update path** (`p_topic_ciphertext IS NOT NULL`):
  - Rejects if `needs_rekey = true` (`REKEY_REQUIRED`) or `p_topic_epoch <> current_epoch` (`INVALID_EPOCH`).
  - Validates `octet_length(p_topic_nonce) = 12`, `octet_length(p_topic_ciphertext) BETWEEN 1 AND 2048`, `octet_length(p_topic_signature) = 64`.
  - Sets `topic_epoch = p_topic_epoch`, `topic_updated_by = caller_id`, `topic_nonce`, `topic_ciphertext`, `topic_signature`, `topic_updated_at = now()`, `updated_at = now()`, returns row.

### 3.3 `public.set_last_active_sharing(p_enabled boolean)` -> `void`

- Requires `auth.uid() IS NOT NULL`.
- Updates `public.profiles`:
  - `SET share_last_active = p_enabled, last_active_at = CASE WHEN p_enabled THEN now() ELSE NULL END, updated_at = now() WHERE id = auth.uid()`.

### 3.4 `public.touch_last_active()` -> `void`

- Requires `auth.uid() IS NOT NULL`.
- Updates `public.profiles`:
  - `SET last_active_at = now() WHERE id = auth.uid() AND share_last_active = true`.

---

## 4. PostgREST Bytea Deserialization (`src-tauri/src/supabase/postgrest/mod.rs`)

Because `public.conversations` now contains `bytea` columns (`topic_nonce`, `topic_ciphertext`, `topic_signature`), PostgREST returns them as `\xHEX` strings. Introduce `RemoteConversationDto` (mirroring `RemoteMessageDto`) with `TryFrom<RemoteConversationDto> for ConversationRow` using `pg_bytea_to_vec`, and use it across all remote conversation endpoints (`create_conversation`, `find_direct_conversation`, `list_conversations_for_user`, `get_conversation_by_id`, `rename_group`, `rpc_rotate_group_epoch_key`, `rpc_update_group_avatar`, `rpc_update_group_topic`).

Update `RemoteProfileDto` to include `#[serde(default = "default_true")] share_last_active: bool` and `#[serde(default)] last_active_at: Option<DateTime<Utc>>` so pre-migration or partial payloads deserialize safely.

---

## 5. Realtime Channels & Presence Payload

- **No new `postgres_changes` tables required**: `public.conversations` is already subscribed in `realtime:public` and triggers `load_conversation_dto` -> `realtime:conversation_updated`, immediately propagating group avatar and encrypted group topic changes to all members.
- **`realtime:presence:global` Track Frame Extension**:
  ```json
  {
    "user_id": "<uuid>",
    "status": "online",
    "availability": "available | busy | dnd | away",
    "status_note": "<optional 1..60 chars>",
    "share_last_active": true,
    "online_at": "<RFC 3339>"
  }
  ```
  - When a peer's presence leaves (`presence_diff.leaves`): if their last known `share_last_active` was `true`, record `Utc::now()` in `RealtimeManager`'s in-memory `peer_last_active`; if `false`, record explicit `None` (suppressing any stale cached `last_active_at`).
  - When a peer updates `share_last_active` to `false` while online: clear any cached `peer_last_active` entry for that peer and invalidate `profile_cache` entry so subsequent reads return `last_active_at: None`.

---

## 6. `LocalLoopbackStore` Parity (`src-tauri/src/supabase/`)

Maintain exact offline/integration-test parity without a live Supabase instance:

- **`LocalLoopbackStore`**:
  - `ConversationRow` carries `avatar_path`, `topic_epoch`, `topic_updated_by`, `topic_nonce`, `topic_ciphertext`, `topic_signature`, `topic_updated_at`.
  - `ProfileRow` carries `share_last_active` (default `true`) and `last_active_at` (`None`).
- **Storage enforcement**: `upload_storage_object`, `download_storage_object`, and `delete_storage_object` on `"avatars"` reject non-members (`SupabaseError::Forbidden`) for any `groups/<conv_id>/...` path.
- **RPC methods**: `rpc_update_group_avatar`, `rpc_update_group_topic`, `rpc_set_last_active_sharing`, and `rpc_touch_last_active` enforce the identical membership, `is_group`, `needs_rekey`, `current_epoch`, path-format, byte-length, and `share_last_active` checks locally.
