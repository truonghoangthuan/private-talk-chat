# Supabase Schema, RPC & Realtime Contracts: Chat Customization & Workspace Controls

**Feature**: `018-chat-customization-controls`  
**Date**: 2026-12-11  
**Migration File**: `supabase/migrations/0015_chat_customization_controls.sql`  
**Baseline Reference**: `specs/001-private-talk-chat/contracts/supabase-schema-and-realtime.md`

---

## 1. Schema Changes

### 1.1 `public.conversations`

Adds encrypted chat background columns with fail-closed CHECK constraints:

```sql
ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS bg_id uuid NULL,
    ADD COLUMN IF NOT EXISTS bg_epoch integer NULL,
    ADD COLUMN IF NOT EXISTS bg_updated_by uuid NULL REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS bg_object_path text NULL,
    ADD COLUMN IF NOT EXISTS bg_nonce bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_ciphertext bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_signature bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_updated_at timestamptz NULL;
```

**Constraints**:
- `conversations_bg_epoch_positive`: `bg_epoch IS NULL OR bg_epoch >= 1`
- `conversations_bg_nonce_len`: `bg_nonce IS NULL OR octet_length(bg_nonce) = 12`
- `conversations_bg_ciphertext_len`: `bg_ciphertext IS NULL OR octet_length(bg_ciphertext) BETWEEN 1 AND 2048`
- `conversations_bg_signature_len`: `bg_signature IS NULL OR octet_length(bg_signature) = 64`
- `conversations_bg_path_valid`: `bg_object_path IS NULL OR (position('..' IN bg_object_path) = 0 AND bg_object_path = id::text || '/bg_' || bg_id::text || '.enc')`
- `conversations_bg_tuple`: all seven fields (`bg_id`, `bg_epoch`, `bg_updated_by`, `bg_object_path`, `bg_nonce`, `bg_ciphertext`, `bg_signature`) are either ALL `NULL` or ALL `NOT NULL`.

---

## 2. Storage Bucket & RLS

### 2.1 `chat-media` Bucket (Reused)

- Encrypted background blobs are stored at `<conversation_id>/bg_<bg_id>.enc` with `Content-Type: application/octet-stream`.
- Existing policies (`chat_media_select_member`, `chat_media_insert_member` from `0009_audit_remediation_hardening.sql`) already enforce:
  - `is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())`
  - `NOT is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())` on INSERT.
- Hardening in `0015_chat_customization_controls.sql`: update `chat_media_delete_member` to also require `NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())`.

---

## 3. `SECURITY DEFINER` RPCs

All RPCs set `SET search_path = public`, revoke execution from `PUBLIC, anon`, and grant execution only to `authenticated`.

### 3.1 `public.set_conversation_background` (New)

```sql
public.set_conversation_background(
    p_conv_id uuid,
    p_bg_id uuid,
    p_bg_epoch integer,
    p_bg_object_path text,
    p_bg_nonce bytea,
    p_bg_ciphertext bytea,
    p_bg_signature bytea,
    p_notice_id uuid,
    p_notice_epoch integer,
    p_notice_nonce bytea,
    p_notice_ciphertext bytea,
    p_notice_signature bytea
) RETURNS public.conversations
```

**Enforcement**:
1. Requires `auth.uid() IS NOT NULL`, `public.is_conversation_member(p_conv_id, caller_id)`, and `NOT public.is_direct_conversation_blocked(p_conv_id, caller_id)`.
2. Locks `public.conversations` row `FOR UPDATE`.
3. **No-op guard**: If `p_bg_id IS NULL AND conv_row.bg_id IS NULL`, returns `conv_row` immediately without modifying `updated_at` or inserting any notice.
4. Requires `NOT conv_row.needs_rekey` (else `REKEY_REQUIRED`).
5. Validates notice payload: `p_notice_id IS NOT NULL`, `p_notice_epoch = conv_row.current_epoch`, `octet_length(p_notice_nonce) = 12`, `octet_length(p_notice_ciphertext) BETWEEN 1 AND 4096`, `octet_length(p_notice_signature) = 64`.
6. When `p_bg_id IS NOT NULL`: validates `p_bg_epoch = conv_row.current_epoch`, `p_bg_object_path = p_conv_id::text || '/bg_' || p_bg_id::text || '.enc'`, `octet_length(p_bg_nonce) = 12`, `octet_length(p_bg_ciphertext) BETWEEN 1 AND 2048`, `octet_length(p_bg_signature) = 64`.
7. Atomically updates `public.conversations` (`bg_*`, `updated_at = now()`) AND inserts the encrypted notice row into `public.messages` (`expires_at = NULL`).

### 3.2 `public.rename_group_conversation` (Replaced with Optional Atomic Notice)

Drop existing 2-parameter overload (`DROP FUNCTION IF EXISTS public.rename_group_conversation(uuid, text)`) to avoid PostgREST overload ambiguity, then create:

```sql
public.rename_group_conversation(
    conv_id uuid,
    new_name text,
    p_notice_id uuid DEFAULT NULL,
    p_epoch integer DEFAULT NULL,
    p_nonce bytea DEFAULT NULL,
    p_ciphertext bytea DEFAULT NULL,
    p_signature bytea DEFAULT NULL
) RETURNS public.conversations
```

**Enforcement**:
1. Requires authenticated group member (`is_group = true`), trims `new_name`, enforces `char_length(trimmed) BETWEEN 1 AND 80`.
2. Locks `public.conversations` row `FOR UPDATE`.
3. **No-op guard**: If `conv_record.name IS NOT DISTINCT FROM trimmed`, returns `conv_record` immediately without inserting a notice.
4. When `p_notice_id IS NOT NULL`: enforces `NOT conv_record.needs_rekey`, `p_epoch = conv_record.current_epoch`, nonce 12B, ciphertext 1..=4096B, signature 64B, and inserts notice into `public.messages` (`expires_at = NULL`) in the same transaction.

### 3.3 `public.update_group_avatar` (Replaced with Optional Atomic Notice)

Drop existing 2-parameter overload (`DROP FUNCTION IF EXISTS public.update_group_avatar(uuid, text)`), then create:

```sql
public.update_group_avatar(
    p_conv_id uuid,
    p_avatar_path text,
    p_notice_id uuid DEFAULT NULL,
    p_epoch integer DEFAULT NULL,
    p_nonce bytea DEFAULT NULL,
    p_ciphertext bytea DEFAULT NULL,
    p_signature bytea DEFAULT NULL
) RETURNS public.conversations
```

**Enforcement**:
1. Requires authenticated group member (`is_group = true`), validates `p_avatar_path` regex `^groups/<p_conv_id>/[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$` when non-null.
2. Locks `public.conversations` row `FOR UPDATE`.
3. **No-op guard**: If `p_avatar_path IS NULL AND conv_row.avatar_path IS NULL`, returns `conv_row` immediately without inserting a notice.
4. When `p_notice_id IS NOT NULL`: enforces `NOT conv_row.needs_rekey`, `p_epoch = conv_row.current_epoch`, nonce 12B, ciphertext 1..=4096B, signature 64B, and inserts notice into `public.messages` (`expires_at = NULL`) in the same transaction.
5. Initial group creation (`conversation_create_group`) invokes with `p_notice_id = NULL` so no avatar-change notice is emitted on creation.

---

## 4. Realtime Delivery

- Both `public.conversations` and `public.messages` are already members of the `supabase_realtime` publication (`0004_security_reliability_remediation.sql`).
- When any RPC above commits:
  - Postgres emits a `conversations` `UPDATE` event -> `commands/realtime.rs` invalidates summary cache, calls `load_conversation_dto`, and emits `realtime:conversation_updated` to the WebView.
  - Postgres emits a `messages` `INSERT` event -> `commands/realtime.rs` decrypts and verifies the `SystemNoticeEnvelope` and emits `realtime:message_upsert` to the WebView.
- No new Realtime channels or publication entries are required.

---

## 5. `LocalLoopbackStore` Parity (`src-tauri/src/supabase/postgrest/conversations.rs`)

`LocalLoopbackStore` MUST mirror all three RPCs identically (membership check, direct-chat block check, `needs_rekey` check, no-op suppression, payload length checks, atomic conversation update + `store.messages.push(notice_row)`) so all offline/integration security tests in `src-tauri/tests/` exercise identical authorization and fail-closed logic.
