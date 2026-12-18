-- Migration 0018: Two-Way 24-Hour Phone Drop
-- Adds sender direction column, 24h rolling TTL, desktop INSERT RLS,
-- Realtime DELETE/channel revocation support, and two-way phone RPCs.

ALTER TABLE public.phone_drop_items
    ADD COLUMN IF NOT EXISTS sender text NOT NULL DEFAULT 'phone'
    CHECK (sender IN ('phone', 'desktop'));

ALTER TABLE public.phone_drop_items
    ALTER COLUMN expires_at SET DEFAULT (now() + interval '24 hours');

CREATE INDEX IF NOT EXISTS idx_phone_drop_items_channel_created
    ON public.phone_drop_items (channel_id, created_at ASC, id ASC);

GRANT INSERT ON TABLE public.phone_drop_items TO authenticated;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'phone_drop_items'
          AND policyname = 'phone_drop_items_insert_own'
    ) THEN
        CREATE POLICY phone_drop_items_insert_own
            ON public.phone_drop_items
            FOR INSERT
            TO authenticated
            WITH CHECK (
                user_id = auth.uid()
                AND sender = 'desktop'
                AND EXISTS (
                    SELECT 1
                    FROM public.phone_drop_channels c
                    WHERE c.id = channel_id
                      AND c.user_id = auth.uid()
                )
            );
    END IF;
END
$$;

ALTER TABLE public.phone_drop_items REPLICA IDENTITY FULL;
ALTER TABLE public.phone_drop_channels REPLICA IDENTITY FULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'phone_drop_channels'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.phone_drop_channels;
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.submit_phone_drop(
    p_channel_id uuid,
    p_write_token_b64 text,
    p_item_id uuid,
    p_nonce_b64 text,
    p_ciphertext_b64 text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_token bytea;
    v_nonce bytea;
    v_ciphertext bytea;
    v_user_id uuid;
    v_active_count integer;
    v_active_bytes bigint;
BEGIN
    IF p_channel_id IS NULL OR p_item_id IS NULL OR p_write_token_b64 IS NULL OR p_nonce_b64 IS NULL OR p_ciphertext_b64 IS NULL THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    v_token := decode(p_write_token_b64, 'base64');
    v_nonce := decode(p_nonce_b64, 'base64');
    v_ciphertext := decode(p_ciphertext_b64, 'base64');

    IF octet_length(v_token) <> 32 THEN
        RAISE EXCEPTION 'INVALID_WRITE_TOKEN' USING ERRCODE = '22023';
    END IF;

    IF octet_length(v_nonce) <> 12 THEN
        RAISE EXCEPTION 'INVALID_NONCE' USING ERRCODE = '22023';
    END IF;

    IF octet_length(v_ciphertext) < 17 OR octet_length(v_ciphertext) > 4194304 THEN
        RAISE EXCEPTION 'INVALID_CIPHERTEXT_SIZE' USING ERRCODE = '22023';
    END IF;

    SELECT c.user_id
    INTO v_user_id
    FROM public.phone_drop_channels c
    WHERE c.id = p_channel_id
      AND c.write_token_hash = extensions.digest(v_token, 'sha256')
    FOR UPDATE;

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.phone_drop_items
    WHERE channel_id = p_channel_id
      AND expires_at <= now();

    SELECT count(*), COALESCE(sum(octet_length(ciphertext)), 0)
    INTO v_active_count, v_active_bytes
    FROM public.phone_drop_items
    WHERE channel_id = p_channel_id;

    IF v_active_count >= 50 OR (v_active_bytes + octet_length(v_ciphertext)) > 41943040 THEN
        RAISE EXCEPTION 'TOO_MANY_REQUESTS' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.phone_drop_items (id, channel_id, user_id, sender, nonce, ciphertext, expires_at)
    VALUES (p_item_id, p_channel_id, v_user_id, 'phone', v_nonce, v_ciphertext, now() + interval '24 hours');
END;
$$;

REVOKE ALL ON FUNCTION public.submit_phone_drop(uuid, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_phone_drop(uuid, text, uuid, text, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.send_phone_drop_from_desktop(
    p_channel_id uuid,
    p_item_id uuid,
    p_nonce_b64 text,
    p_ciphertext_b64 text
)
RETURNS public.phone_drop_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_uid uuid;
    v_nonce bytea;
    v_ciphertext bytea;
    v_active_count integer;
    v_active_bytes bigint;
    v_row public.phone_drop_items;
BEGIN
    v_uid := auth.uid();
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF p_channel_id IS NULL OR p_item_id IS NULL OR p_nonce_b64 IS NULL OR p_ciphertext_b64 IS NULL THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    v_nonce := decode(p_nonce_b64, 'base64');
    v_ciphertext := decode(p_ciphertext_b64, 'base64');

    IF octet_length(v_nonce) <> 12 THEN
        RAISE EXCEPTION 'INVALID_NONCE' USING ERRCODE = '22023';
    END IF;

    IF octet_length(v_ciphertext) < 17 OR octet_length(v_ciphertext) > 4194304 THEN
        RAISE EXCEPTION 'INVALID_CIPHERTEXT_SIZE' USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.phone_drop_channels c
    WHERE c.id = p_channel_id
      AND c.user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.phone_drop_items
    WHERE channel_id = p_channel_id
      AND expires_at <= now();

    SELECT count(*), COALESCE(sum(octet_length(ciphertext)), 0)
    INTO v_active_count, v_active_bytes
    FROM public.phone_drop_items
    WHERE channel_id = p_channel_id;

    IF v_active_count >= 50 OR (v_active_bytes + octet_length(v_ciphertext)) > 41943040 THEN
        RAISE EXCEPTION 'TOO_MANY_REQUESTS' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.phone_drop_items (id, channel_id, user_id, sender, nonce, ciphertext, expires_at)
    VALUES (p_item_id, p_channel_id, v_uid, 'desktop', v_nonce, v_ciphertext, now() + interval '24 hours')
    RETURNING * INTO v_row;

    RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.send_phone_drop_from_desktop(uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_phone_drop_from_desktop(uuid, uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_phone_drop_items(
    p_channel_id uuid,
    p_write_token_b64 text,
    p_known_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
RETURNS TABLE(
    id uuid,
    sender text,
    byte_size integer,
    nonce_b64 text,
    ciphertext_b64 text,
    created_at timestamptz,
    expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_token bytea;
BEGIN
    IF p_channel_id IS NULL OR p_write_token_b64 IS NULL THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    IF COALESCE(array_length(p_known_ids, 1), 0) > 200 THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    v_token := decode(p_write_token_b64, 'base64');
    IF octet_length(v_token) <> 32 THEN
        RAISE EXCEPTION 'INVALID_WRITE_TOKEN' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.phone_drop_channels c
        WHERE c.id = p_channel_id
          AND c.write_token_hash = extensions.digest(v_token, 'sha256')
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        i.id,
        i.sender,
        octet_length(i.ciphertext)::integer AS byte_size,
        CASE
            WHEN NOT (i.id = ANY(COALESCE(p_known_ids, ARRAY[]::uuid[])))
                 AND octet_length(i.ciphertext) <= 131072
            THEN replace(encode(i.nonce, 'base64'), E'\n', '')
            ELSE NULL
        END AS nonce_b64,
        CASE
            WHEN NOT (i.id = ANY(COALESCE(p_known_ids, ARRAY[]::uuid[])))
                 AND octet_length(i.ciphertext) <= 131072
            THEN replace(encode(i.ciphertext, 'base64'), E'\n', '')
            ELSE NULL
        END AS ciphertext_b64,
        i.created_at,
        i.expires_at
    FROM public.phone_drop_items i
    WHERE i.channel_id = p_channel_id
      AND i.expires_at > now()
    ORDER BY i.created_at ASC, i.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_phone_drop_items(uuid, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_phone_drop_items(uuid, text, uuid[]) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_phone_drop_item(
    p_channel_id uuid,
    p_write_token_b64 text,
    p_item_id uuid
)
RETURNS TABLE(
    id uuid,
    sender text,
    nonce_b64 text,
    ciphertext_b64 text,
    created_at timestamptz,
    expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_token bytea;
BEGIN
    IF p_channel_id IS NULL OR p_write_token_b64 IS NULL OR p_item_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    v_token := decode(p_write_token_b64, 'base64');
    IF octet_length(v_token) <> 32 THEN
        RAISE EXCEPTION 'INVALID_WRITE_TOKEN' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.phone_drop_channels c
        WHERE c.id = p_channel_id
          AND c.write_token_hash = extensions.digest(v_token, 'sha256')
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT
        i.id,
        i.sender,
        replace(encode(i.nonce, 'base64'), E'\n', '') AS nonce_b64,
        replace(encode(i.ciphertext, 'base64'), E'\n', '') AS ciphertext_b64,
        i.created_at,
        i.expires_at
    FROM public.phone_drop_items i
    WHERE i.channel_id = p_channel_id
      AND i.id = p_item_id
      AND i.expires_at > now();
END;
$$;

REVOKE ALL ON FUNCTION public.get_phone_drop_item(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_phone_drop_item(uuid, text, uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.unpair_phone_drop(
    p_channel_id uuid,
    p_write_token_b64 text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_token bytea;
BEGIN
    IF p_channel_id IS NULL OR p_write_token_b64 IS NULL THEN
        RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
    END IF;

    v_token := decode(p_write_token_b64, 'base64');
    IF octet_length(v_token) <> 32 THEN
        RAISE EXCEPTION 'INVALID_WRITE_TOKEN' USING ERRCODE = '22023';
    END IF;

    DELETE FROM public.phone_drop_channels c
    WHERE c.id = p_channel_id
      AND c.write_token_hash = extensions.digest(v_token, 'sha256');

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.unpair_phone_drop(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unpair_phone_drop(uuid, text) TO anon, authenticated;
