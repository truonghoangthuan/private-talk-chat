-- Migration 0010: E2EE group quick polls (poll_votes, poll_closures, RLS,
-- Realtime publication, and updated remove_sent_message cleanup).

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

DROP POLICY IF EXISTS poll_votes_select_member ON public.poll_votes;
CREATE POLICY poll_votes_select_member ON public.poll_votes
    FOR SELECT
    USING (public.is_conversation_member(conversation_id, auth.uid()));

DROP POLICY IF EXISTS poll_votes_insert_own ON public.poll_votes;
CREATE POLICY poll_votes_insert_own ON public.poll_votes
    FOR INSERT
    WITH CHECK (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.is_group = true
              AND c.needs_rekey = false
        )
        AND EXISTS (
            SELECT 1
            FROM public.messages m
            WHERE m.id = message_id
              AND m.conversation_id = poll_votes.conversation_id
              AND NOT m.is_removed
        )
        AND NOT EXISTS (
            SELECT 1
            FROM public.poll_closures pc
            WHERE pc.conversation_id = poll_votes.conversation_id
              AND pc.message_id = poll_votes.message_id
        )
    );

DROP POLICY IF EXISTS poll_votes_update_own ON public.poll_votes;
CREATE POLICY poll_votes_update_own ON public.poll_votes
    FOR UPDATE
    USING (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
    )
    WITH CHECK (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.is_group = true
              AND c.needs_rekey = false
        )
        AND EXISTS (
            SELECT 1
            FROM public.messages m
            WHERE m.id = message_id
              AND m.conversation_id = poll_votes.conversation_id
              AND NOT m.is_removed
        )
        AND NOT EXISTS (
            SELECT 1
            FROM public.poll_closures pc
            WHERE pc.conversation_id = poll_votes.conversation_id
              AND pc.message_id = poll_votes.message_id
        )
    );

DROP POLICY IF EXISTS poll_votes_delete_own ON public.poll_votes;
CREATE POLICY poll_votes_delete_own ON public.poll_votes
    FOR DELETE
    USING (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.poll_closures pc
            WHERE pc.conversation_id = poll_votes.conversation_id
              AND pc.message_id = poll_votes.message_id
        )
    );

DROP POLICY IF EXISTS poll_closures_select_member ON public.poll_closures;
CREATE POLICY poll_closures_select_member ON public.poll_closures
    FOR SELECT
    USING (public.is_conversation_member(conversation_id, auth.uid()));

DROP POLICY IF EXISTS poll_closures_insert_creator_or_host ON public.poll_closures;
CREATE POLICY poll_closures_insert_creator_or_host ON public.poll_closures
    FOR INSERT
    WITH CHECK (
        closed_by = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND EXISTS (
            SELECT 1
            FROM public.conversations c
            INNER JOIN public.messages m
                ON m.conversation_id = c.id
               AND m.id = poll_closures.message_id
            WHERE c.id = poll_closures.conversation_id
              AND c.is_group = true
              AND c.needs_rekey = false
              AND NOT m.is_removed
              AND (m.sender_id = auth.uid() OR c.host_id = auth.uid())
        )
    );

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'poll_votes'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.poll_votes;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = 'poll_closures'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.poll_closures;
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.remove_sent_message(msg_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    old_media_path text;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT media_object_path
    INTO old_media_path
    FROM public.messages
    WHERE id = msg_id
      AND sender_id = caller_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORBIDDEN_OR_NOT_FOUND' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.pinned_messages
    WHERE message_id = msg_id;

    DELETE FROM public.message_reactions
    WHERE message_id = msg_id;

    DELETE FROM public.poll_votes
    WHERE message_id = msg_id;

    DELETE FROM public.poll_closures
    WHERE message_id = msg_id;

    UPDATE public.messages
    SET ciphertext = NULL,
        nonce = NULL,
        signature = NULL,
        media_object_path = NULL,
        is_removed = true,
        removed_at = now()
    WHERE id = msg_id
      AND sender_id = caller_id;

    RETURN old_media_path;
END;
$$;
