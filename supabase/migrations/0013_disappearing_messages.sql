-- 0013_disappearing_messages.sql
-- Adds per-conversation disappearing message timers, immutable message expires_at deadlines,
-- fail-closed RLS read/insert rules, atomic timer-change notice RPC, and expired message purge RPC.

ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS disappearing_ttl_seconds integer NULL,
    ADD COLUMN IF NOT EXISTS disappearing_updated_by uuid NULL REFERENCES public.profiles(id),
    ADD COLUMN IF NOT EXISTS disappearing_updated_at timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversations_disappearing_ttl_valid') THEN
        ALTER TABLE public.conversations
            ADD CONSTRAINT conversations_disappearing_ttl_valid
            CHECK (disappearing_ttl_seconds IS NULL OR disappearing_ttl_seconds IN (3600, 86400, 604800));
    END IF;
END $$;

ALTER TABLE public.messages
    ADD COLUMN IF NOT EXISTS expires_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_messages_expires_at
    ON public.messages (expires_at)
    WHERE expires_at IS NOT NULL;

ALTER TABLE public.messages REPLICA IDENTITY FULL;

CREATE OR REPLACE FUNCTION public.messages_prevent_expires_at_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'EXPIRES_AT_IMMUTABLE' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_prevent_expires_at_change ON public.messages;
CREATE TRIGGER trg_messages_prevent_expires_at_change
    BEFORE UPDATE ON public.messages
    FOR EACH ROW
    EXECUTE FUNCTION public.messages_prevent_expires_at_change();

DROP POLICY IF EXISTS messages_select_member ON public.messages;
CREATE POLICY messages_select_member ON public.messages
    FOR SELECT USING (
        public.is_conversation_member(conversation_id, auth.uid())
        AND (expires_at IS NULL OR expires_at > now())
    );

DROP POLICY IF EXISTS messages_insert_sender ON public.messages;
CREATE POLICY messages_insert_sender ON public.messages
    FOR INSERT WITH CHECK (
        sender_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.needs_rekey = true
        )
        AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())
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
    );

CREATE OR REPLACE FUNCTION public.set_conversation_disappearing_timer(
    p_conv_id uuid,
    p_ttl_seconds integer,
    p_notice_id uuid,
    p_epoch integer,
    p_nonce bytea,
    p_ciphertext bytea,
    p_signature bytea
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

    IF conv_row.is_group AND conv_row.host_id IS DISTINCT FROM caller_id THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF conv_row.needs_rekey THEN
        RAISE EXCEPTION 'REKEY_REQUIRED' USING ERRCODE = '42501';
    END IF;

    IF p_ttl_seconds IS NOT NULL AND p_ttl_seconds NOT IN (3600, 86400, 604800) THEN
        RAISE EXCEPTION 'INVALID_TTL' USING ERRCODE = '22023';
    END IF;

    IF p_epoch IS DISTINCT FROM conv_row.current_epoch
       OR p_nonce IS NULL OR octet_length(p_nonce) <> 12
       OR p_ciphertext IS NULL OR octet_length(p_ciphertext) NOT BETWEEN 1 AND 4096
       OR p_signature IS NULL OR octet_length(p_signature) <> 64 THEN
        RAISE EXCEPTION 'INVALID_NOTICE_PAYLOAD' USING ERRCODE = '22023';
    END IF;

    UPDATE public.conversations
    SET disappearing_ttl_seconds = p_ttl_seconds,
        disappearing_updated_by = caller_id,
        disappearing_updated_at = now(),
        updated_at = now()
    WHERE id = p_conv_id
    RETURNING * INTO conv_row;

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

    RETURN conv_row;
END;
$$;

REVOKE ALL ON FUNCTION public.set_conversation_disappearing_timer(uuid, integer, uuid, integer, bytea, bytea, bytea) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_conversation_disappearing_timer(uuid, integer, uuid, integer, bytea, bytea, bytea) TO authenticated;

CREATE OR REPLACE FUNCTION public.purge_expired_messages(
    p_conv_id uuid DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    conversation_id uuid,
    media_object_path text
)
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

    IF p_conv_id IS NOT NULL AND NOT public.is_conversation_member(p_conv_id, caller_id) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    DELETE FROM public.messages m
    WHERE m.expires_at IS NOT NULL
      AND m.expires_at <= now()
      AND (p_conv_id IS NULL OR m.conversation_id = p_conv_id)
      AND public.is_conversation_member(m.conversation_id, caller_id)
    RETURNING m.id, m.conversation_id, m.media_object_path;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_messages(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_expired_messages(uuid) TO authenticated;
