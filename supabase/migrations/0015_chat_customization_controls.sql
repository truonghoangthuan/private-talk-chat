-- 0015_chat_customization_controls.sql
-- Adds encrypted shared chat background columns & constraints on public.conversations,
-- hardens chat-media delete RLS for blocked direct peers, adds atomic set_conversation_background RPC,
-- and extends rename_group_conversation & update_group_avatar with optional atomic activity notices.

ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS bg_id uuid NULL,
    ADD COLUMN IF NOT EXISTS bg_epoch integer NULL,
    ADD COLUMN IF NOT EXISTS bg_updated_by uuid NULL REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS bg_object_path text NULL,
    ADD COLUMN IF NOT EXISTS bg_nonce bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_ciphertext bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_signature bytea NULL,
    ADD COLUMN IF NOT EXISTS bg_updated_at timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_epoch_positive') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_epoch_positive
            CHECK (bg_epoch IS NULL OR bg_epoch >= 1);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_nonce_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_nonce_len
            CHECK (bg_nonce IS NULL OR octet_length(bg_nonce) = 12);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_ciphertext_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_ciphertext_len
            CHECK (bg_ciphertext IS NULL OR octet_length(bg_ciphertext) BETWEEN 1 AND 2048);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_signature_len') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_signature_len
            CHECK (bg_signature IS NULL OR octet_length(bg_signature) = 64);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_path_valid') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_path_valid
            CHECK (
                bg_object_path IS NULL
                OR (
                    position('..' IN bg_object_path) = 0
                    AND bg_object_path = id::text || '/bg_' || bg_id::text || '.enc'
                )
            );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_bg_tuple') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_bg_tuple
            CHECK (
                (
                    bg_id IS NULL
                    AND bg_epoch IS NULL
                    AND bg_updated_by IS NULL
                    AND bg_object_path IS NULL
                    AND bg_nonce IS NULL
                    AND bg_ciphertext IS NULL
                    AND bg_signature IS NULL
                )
                OR (
                    bg_id IS NOT NULL
                    AND bg_epoch IS NOT NULL
                    AND bg_updated_by IS NOT NULL
                    AND bg_object_path IS NOT NULL
                    AND bg_nonce IS NOT NULL
                    AND bg_ciphertext IS NOT NULL
                    AND bg_signature IS NOT NULL
                )
            );
    END IF;
END $$;

-- Harden chat-media DELETE policy so blocked direct peers cannot delete shared media objects.
DROP POLICY IF EXISTS chat_media_delete_member ON storage.objects;
CREATE POLICY chat_media_delete_member ON storage.objects
    FOR DELETE USING (
        bucket_id = 'chat-media'
        AND public.is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())
        AND NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())
    );

-- RPC: set_conversation_background
CREATE OR REPLACE FUNCTION public.set_conversation_background(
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

    IF public.is_direct_conversation_blocked(p_conv_id, caller_id) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    SELECT *
    INTO conv_row
    FROM public.conversations
    WHERE id = p_conv_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    -- No-op reset guard: already default background
    IF p_bg_id IS NULL AND conv_row.bg_id IS NULL THEN
        RETURN conv_row;
    END IF;

    IF conv_row.needs_rekey THEN
        RAISE EXCEPTION 'REKEY_REQUIRED' USING ERRCODE = '42501';
    END IF;

    IF p_notice_id IS NULL
       OR p_notice_epoch IS DISTINCT FROM conv_row.current_epoch
       OR p_notice_nonce IS NULL OR octet_length(p_notice_nonce) <> 12
       OR p_notice_ciphertext IS NULL OR octet_length(p_notice_ciphertext) NOT BETWEEN 1 AND 4096
       OR p_notice_signature IS NULL OR octet_length(p_notice_signature) <> 64 THEN
        RAISE EXCEPTION 'INVALID_NOTICE_PAYLOAD' USING ERRCODE = '22023';
    END IF;

    IF p_bg_id IS NOT NULL THEN
        IF p_bg_epoch IS DISTINCT FROM conv_row.current_epoch
           OR p_bg_object_path IS NULL
           OR position('..' IN p_bg_object_path) > 0
           OR p_bg_object_path <> (p_conv_id::text || '/bg_' || p_bg_id::text || '.enc')
           OR p_bg_nonce IS NULL OR octet_length(p_bg_nonce) <> 12
           OR p_bg_ciphertext IS NULL OR octet_length(p_bg_ciphertext) NOT BETWEEN 1 AND 2048
           OR p_bg_signature IS NULL OR octet_length(p_bg_signature) <> 64 THEN
            RAISE EXCEPTION 'INVALID_BACKGROUND_PAYLOAD' USING ERRCODE = '22023';
        END IF;

        UPDATE public.conversations
        SET bg_id = p_bg_id,
            bg_epoch = p_bg_epoch,
            bg_updated_by = caller_id,
            bg_object_path = p_bg_object_path,
            bg_nonce = p_bg_nonce,
            bg_ciphertext = p_bg_ciphertext,
            bg_signature = p_bg_signature,
            bg_updated_at = now(),
            updated_at = now()
        WHERE id = p_conv_id
        RETURNING * INTO conv_row;
    ELSE
        UPDATE public.conversations
        SET bg_id = NULL,
            bg_epoch = NULL,
            bg_updated_by = NULL,
            bg_object_path = NULL,
            bg_nonce = NULL,
            bg_ciphertext = NULL,
            bg_signature = NULL,
            bg_updated_at = NULL,
            updated_at = now()
        WHERE id = p_conv_id
        RETURNING * INTO conv_row;
    END IF;

    INSERT INTO public.messages (
        id,
        conversation_id,
        sender_id,
        epoch,
        nonce,
        ciphertext,
        signature,
        expires_at
    )
    VALUES (
        p_notice_id,
        p_conv_id,
        caller_id,
        p_notice_epoch,
        p_notice_nonce,
        p_notice_ciphertext,
        p_notice_signature,
        NULL
    );

    RETURN conv_row;
END;
$$;

REVOKE ALL ON FUNCTION public.set_conversation_background(
    uuid, uuid, integer, text, bytea, bytea, bytea, uuid, integer, bytea, bytea, bytea
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_conversation_background(
    uuid, uuid, integer, text, bytea, bytea, bytea, uuid, integer, bytea, bytea, bytea
) TO authenticated;

-- RPC: rename_group_conversation (replaced with optional atomic notice)
DROP FUNCTION IF EXISTS public.rename_group_conversation(uuid, text);
CREATE OR REPLACE FUNCTION public.rename_group_conversation(
    conv_id uuid,
    new_name text,
    p_notice_id uuid DEFAULT NULL,
    p_epoch integer DEFAULT NULL,
    p_nonce bytea DEFAULT NULL,
    p_ciphertext bytea DEFAULT NULL,
    p_signature bytea DEFAULT NULL
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    trimmed text := trim(COALESCE(new_name, ''));
    conv_record public.conversations%ROWTYPE;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF NOT public.is_conversation_member(conv_id, caller_id) THEN
        RAISE EXCEPTION 'NOT_A_MEMBER' USING ERRCODE = '42501';
    END IF;

    IF char_length(trimmed) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'INVALID_GROUP_NAME' USING ERRCODE = 'P0001';
    END IF;

    SELECT *
    INTO conv_record
    FROM public.conversations
    WHERE id = conv_id
    FOR UPDATE;

    IF NOT FOUND OR NOT conv_record.is_group THEN
        RAISE EXCEPTION 'NOT_A_GROUP_CONVERSATION' USING ERRCODE = 'P0001';
    END IF;

    -- No-op guard: unchanged group name emits no update or notice
    IF conv_record.name IS NOT DISTINCT FROM trimmed THEN
        RETURN conv_record;
    END IF;

    IF p_notice_id IS NOT NULL THEN
        IF conv_record.needs_rekey THEN
            RAISE EXCEPTION 'REKEY_REQUIRED' USING ERRCODE = '42501';
        END IF;

        IF p_epoch IS DISTINCT FROM conv_record.current_epoch
           OR p_nonce IS NULL OR octet_length(p_nonce) <> 12
           OR p_ciphertext IS NULL OR octet_length(p_ciphertext) NOT BETWEEN 1 AND 4096
           OR p_signature IS NULL OR octet_length(p_signature) <> 64 THEN
            RAISE EXCEPTION 'INVALID_NOTICE_PAYLOAD' USING ERRCODE = '22023';
        END IF;
    END IF;

    UPDATE public.conversations
    SET name = trimmed,
        updated_at = now()
    WHERE id = conv_id
      AND is_group = true
    RETURNING * INTO conv_record;

    IF p_notice_id IS NOT NULL THEN
        INSERT INTO public.messages (
            id,
            conversation_id,
            sender_id,
            epoch,
            nonce,
            ciphertext,
            signature,
            expires_at
        )
        VALUES (
            p_notice_id,
            conv_id,
            caller_id,
            p_epoch,
            p_nonce,
            p_ciphertext,
            p_signature,
            NULL
        );
    END IF;

    RETURN conv_record;
END;
$$;

REVOKE ALL ON FUNCTION public.rename_group_conversation(uuid, text, uuid, integer, bytea, bytea, bytea) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rename_group_conversation(uuid, text, uuid, integer, bytea, bytea, bytea) TO authenticated;

-- RPC: update_group_avatar (replaced with optional atomic notice)
DROP FUNCTION IF EXISTS public.update_group_avatar(uuid, text);
CREATE OR REPLACE FUNCTION public.update_group_avatar(
    p_conv_id uuid,
    p_avatar_path text,
    p_notice_id uuid DEFAULT NULL,
    p_epoch integer DEFAULT NULL,
    p_nonce bytea DEFAULT NULL,
    p_ciphertext bytea DEFAULT NULL,
    p_signature bytea DEFAULT NULL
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

    SELECT *
    INTO conv_row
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

    -- No-op guard: removing already-absent avatar emits no update or notice
    IF p_avatar_path IS NULL AND conv_row.avatar_path IS NULL THEN
        RETURN conv_row;
    END IF;

    IF p_notice_id IS NOT NULL THEN
        IF conv_row.needs_rekey THEN
            RAISE EXCEPTION 'REKEY_REQUIRED' USING ERRCODE = '42501';
        END IF;

        IF p_epoch IS DISTINCT FROM conv_row.current_epoch
           OR p_nonce IS NULL OR octet_length(p_nonce) <> 12
           OR p_ciphertext IS NULL OR octet_length(p_ciphertext) NOT BETWEEN 1 AND 4096
           OR p_signature IS NULL OR octet_length(p_signature) <> 64 THEN
            RAISE EXCEPTION 'INVALID_NOTICE_PAYLOAD' USING ERRCODE = '22023';
        END IF;
    END IF;

    UPDATE public.conversations
    SET avatar_path = p_avatar_path,
        updated_at = now()
    WHERE id = p_conv_id
    RETURNING * INTO conv_row;

    IF p_notice_id IS NOT NULL THEN
        INSERT INTO public.messages (
            id,
            conversation_id,
            sender_id,
            epoch,
            nonce,
            ciphertext,
            signature,
            expires_at
        )
        VALUES (
            p_notice_id,
            p_conv_id,
            caller_id,
            p_epoch,
            p_nonce,
            p_ciphertext,
            p_signature,
            NULL
        );
    END IF;

    RETURN conv_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_group_avatar(uuid, text, uuid, integer, bytea, bytea, bytea) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_group_avatar(uuid, text, uuid, integer, bytea, bytea, bytea) TO authenticated;
