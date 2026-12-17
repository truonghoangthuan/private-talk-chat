-- Migration 0017: Phone Drop (E2EE Companion Web Drop)
-- Adds revocable per-user drop channels, short-lived encrypted drop items,
-- Realtime publication, and write-token authenticated submit_phone_drop RPC.

CREATE TABLE IF NOT EXISTS public.phone_drop_channels (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    write_token_hash bytea NOT NULL CHECK (octet_length(write_token_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.phone_drop_channels ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.phone_drop_channels FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.phone_drop_channels TO authenticated;

CREATE POLICY phone_drop_channels_select_own
    ON public.phone_drop_channels
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

CREATE POLICY phone_drop_channels_insert_own
    ON public.phone_drop_channels
    FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid());

CREATE POLICY phone_drop_channels_update_own
    ON public.phone_drop_channels
    FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

CREATE POLICY phone_drop_channels_delete_own
    ON public.phone_drop_channels
    FOR DELETE
    TO authenticated
    USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.phone_drop_items (
    id uuid PRIMARY KEY,
    channel_id uuid NOT NULL REFERENCES public.phone_drop_channels(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
    ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 17 AND 4194304),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes')
);

CREATE INDEX IF NOT EXISTS idx_phone_drop_items_user_created
    ON public.phone_drop_items (user_id, created_at ASC);

ALTER TABLE public.phone_drop_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.phone_drop_items FROM PUBLIC, anon;
GRANT SELECT, DELETE ON TABLE public.phone_drop_items TO authenticated;

CREATE POLICY phone_drop_items_select_own
    ON public.phone_drop_items
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

CREATE POLICY phone_drop_items_delete_own
    ON public.phone_drop_items
    FOR DELETE
    TO authenticated
    USING (user_id = auth.uid());

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'phone_drop_items'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.phone_drop_items;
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

    SELECT count(*)
    INTO v_active_count
    FROM public.phone_drop_items
    WHERE channel_id = p_channel_id;

    IF v_active_count >= 20 THEN
        RAISE EXCEPTION 'TOO_MANY_REQUESTS' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.phone_drop_items (id, channel_id, user_id, nonce, ciphertext)
    VALUES (p_item_id, p_channel_id, v_user_id, v_nonce, v_ciphertext);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_phone_drop(uuid, text, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_phone_drop(uuid, text, uuid, text, text) TO anon, authenticated;
