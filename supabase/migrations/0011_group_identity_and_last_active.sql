-- 0011_group_identity_and_last_active.sql
-- Adds group avatar & E2EE group topic columns on public.conversations,
-- privacy-gated last_active columns on public.profiles,
-- member-only storage RLS policies for avatars/groups/<conversation_id>/*,
-- and narrow SECURITY DEFINER RPCs for group identity & last_active updates.

ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS avatar_path text NULL,
    ADD COLUMN IF NOT EXISTS topic_epoch integer NULL,
    ADD COLUMN IF NOT EXISTS topic_updated_by uuid NULL REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS topic_nonce bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_ciphertext bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_signature bytea NULL,
    ADD COLUMN IF NOT EXISTS topic_updated_at timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_group_avatar_only') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_group_avatar_only
            CHECK (avatar_path IS NULL OR is_group = true);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_topic_epoch_positive') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_topic_epoch_positive
            CHECK (topic_epoch IS NULL OR topic_epoch >= 1);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_topic_nonce_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_topic_nonce_len
            CHECK (topic_nonce IS NULL OR octet_length(topic_nonce) = 12);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_topic_ciphertext_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_topic_ciphertext_len
            CHECK (topic_ciphertext IS NULL OR octet_length(topic_ciphertext) BETWEEN 1 AND 2048);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_topic_signature_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_topic_signature_len
            CHECK (topic_signature IS NULL OR octet_length(topic_signature) = 64);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_group_topic_tuple') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_group_topic_tuple
            CHECK (
                (
                    topic_epoch IS NULL
                    AND topic_updated_by IS NULL
                    AND topic_nonce IS NULL
                    AND topic_ciphertext IS NULL
                    AND topic_signature IS NULL
                )
                OR (
                    is_group = true
                    AND topic_epoch IS NOT NULL
                    AND topic_updated_by IS NOT NULL
                    AND topic_nonce IS NOT NULL
                    AND topic_ciphertext IS NOT NULL
                    AND topic_signature IS NOT NULL
                )
            );
    END IF;
END $$;

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS share_last_active boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS last_active_at timestamptz NULL;

-- Narrow avatars_select_authenticated so groups/<conversation_id>/* objects are only
-- readable by active members of that group conversation.
DROP POLICY IF EXISTS avatars_select_authenticated ON storage.objects;
CREATE POLICY avatars_select_authenticated ON storage.objects
    FOR SELECT USING (
        bucket_id = 'avatars'
        AND auth.role() = 'authenticated'
        AND (storage.foldername(name))[1] <> 'groups'
    );

DROP POLICY IF EXISTS group_avatars_select_member ON storage.objects;
CREATE POLICY group_avatars_select_member ON storage.objects
    FOR SELECT USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = 'groups'
        AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS group_avatars_insert_member ON storage.objects;
CREATE POLICY group_avatars_insert_member ON storage.objects
    FOR INSERT WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = 'groups'
        AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS group_avatars_update_member ON storage.objects;
CREATE POLICY group_avatars_update_member ON storage.objects
    FOR UPDATE USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = 'groups'
        AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())
    )
    WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = 'groups'
        AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS group_avatars_delete_member ON storage.objects;
CREATE POLICY group_avatars_delete_member ON storage.objects
    FOR DELETE USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = 'groups'
        AND (storage.foldername(name))[2] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())
    );

-- RPC: update_group_avatar
CREATE OR REPLACE FUNCTION public.update_group_avatar(
    p_conv_id uuid,
    p_avatar_path text
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    conv_row public.conversations;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_conversation_member(p_conv_id, caller_id) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO conv_row
    FROM public.conversations
    WHERE id = p_conv_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT conv_row.is_group THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF p_avatar_path IS NOT NULL THEN
        IF position('..' IN p_avatar_path) > 0
           OR p_avatar_path !~* ('^groups/' || p_conv_id::text || '/[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$') THEN
            RAISE EXCEPTION 'INVALID_AVATAR_PATH' USING ERRCODE = '22023';
        END IF;
    END IF;

    UPDATE public.conversations
    SET avatar_path = p_avatar_path,
        updated_at = now()
    WHERE id = p_conv_id
    RETURNING * INTO conv_row;

    RETURN conv_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_group_avatar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_group_avatar(uuid, text) TO authenticated;

-- RPC: update_group_topic
CREATE OR REPLACE FUNCTION public.update_group_topic(
    p_conv_id uuid,
    p_topic_epoch integer,
    p_topic_nonce bytea,
    p_topic_ciphertext bytea,
    p_topic_signature bytea
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    conv_row public.conversations;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_conversation_member(p_conv_id, caller_id) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT * INTO conv_row
    FROM public.conversations
    WHERE id = p_conv_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT conv_row.is_group THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF p_topic_ciphertext IS NULL THEN
        UPDATE public.conversations
        SET topic_epoch = NULL,
            topic_updated_by = NULL,
            topic_nonce = NULL,
            topic_ciphertext = NULL,
            topic_signature = NULL,
            topic_updated_at = NULL,
            updated_at = now()
        WHERE id = p_conv_id
        RETURNING * INTO conv_row;

        RETURN conv_row;
    END IF;

    IF conv_row.needs_rekey THEN
        RAISE EXCEPTION 'REKEY_REQUIRED' USING ERRCODE = '42501';
    END IF;

    IF p_topic_epoch IS NULL OR p_topic_epoch <> conv_row.current_epoch THEN
        RAISE EXCEPTION 'INVALID_EPOCH' USING ERRCODE = '22023';
    END IF;

    IF p_topic_nonce IS NULL OR octet_length(p_topic_nonce) <> 12 THEN
        RAISE EXCEPTION 'INVALID_NONCE' USING ERRCODE = '22023';
    END IF;

    IF octet_length(p_topic_ciphertext) < 1 OR octet_length(p_topic_ciphertext) > 2048 THEN
        RAISE EXCEPTION 'INVALID_CIPHERTEXT' USING ERRCODE = '22023';
    END IF;

    IF p_topic_signature IS NULL OR octet_length(p_topic_signature) <> 64 THEN
        RAISE EXCEPTION 'INVALID_SIGNATURE' USING ERRCODE = '22023';
    END IF;

    UPDATE public.conversations
    SET topic_epoch = p_topic_epoch,
        topic_updated_by = caller_id,
        topic_nonce = p_topic_nonce,
        topic_ciphertext = p_topic_ciphertext,
        topic_signature = p_topic_signature,
        topic_updated_at = now(),
        updated_at = now()
    WHERE id = p_conv_id
    RETURNING * INTO conv_row;

    RETURN conv_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_group_topic(uuid, integer, bytea, bytea, bytea) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_group_topic(uuid, integer, bytea, bytea, bytea) TO authenticated;

-- RPC: set_last_active_sharing
CREATE OR REPLACE FUNCTION public.set_last_active_sharing(
    p_enabled boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '42501';
    END IF;

    UPDATE public.profiles
    SET share_last_active = COALESCE(p_enabled, true),
        last_active_at = CASE WHEN COALESCE(p_enabled, true) THEN now() ELSE NULL END,
        updated_at = now()
    WHERE id = caller_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_last_active_sharing(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_last_active_sharing(boolean) TO authenticated;

-- RPC: touch_last_active
CREATE OR REPLACE FUNCTION public.touch_last_active()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '42501';
    END IF;

    UPDATE public.profiles
    SET last_active_at = now()
    WHERE id = caller_id
      AND share_last_active = true;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_last_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touch_last_active() TO authenticated;
