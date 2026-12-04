-- Migration 0014: Targeted Performance Indexes, Batch RPCs & Expiry-Consistent Queries
-- Feature: 017-enhance-app-performance (FR-009, FR-017, FR-018)

-- 1. Targeted Performance Indexes (FR-017)
CREATE INDEX IF NOT EXISTS idx_conversation_member_keys_recipient_conv_epoch
    ON public.conversation_member_keys (recipient_id, conversation_id, epoch);

CREATE INDEX IF NOT EXISTS idx_message_reads_message_id
    ON public.message_reads (message_id);

CREATE INDEX IF NOT EXISTS idx_pinned_messages_message_id
    ON public.pinned_messages (message_id);

CREATE INDEX IF NOT EXISTS idx_message_reactions_message_id
    ON public.message_reactions (message_id);

CREATE INDEX IF NOT EXISTS idx_poll_votes_message_id
    ON public.poll_votes (message_id);

CREATE INDEX IF NOT EXISTS idx_poll_closures_message_id
    ON public.poll_closures (message_id);

CREATE INDEX IF NOT EXISTS idx_conversations_updated_at_id
    ON public.conversations (updated_at DESC, id);

-- Drop redundant strict-prefix indexes
DROP INDEX IF EXISTS public.idx_messages_conversation_created;
DROP INDEX IF EXISTS public.idx_message_reactions_conv_msg;
DROP INDEX IF EXISTS public.idx_poll_votes_conv_msg;

-- 2. Indexed Conversation List RPC (eliminates per-row RLS scan)
CREATE OR REPLACE FUNCTION public.list_conversations_for_user()
RETURNS SETOF public.conversations
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    RETURN QUERY
    SELECT c.*
    FROM public.conversations c
    INNER JOIN public.conversation_members cm
        ON cm.conversation_id = c.id
       AND cm.user_id = caller_id
    ORDER BY c.updated_at DESC, c.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_conversations_for_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_conversations_for_user() TO authenticated;

-- 3. Atomic Batch Sent-Message Removal RPC (FR-009, max 100 IDs, fail-closed ownership)
CREATE OR REPLACE FUNCTION public.remove_sent_messages_batch(
    p_conversation_id uuid,
    p_message_ids uuid[]
)
RETURNS TABLE (
    id uuid,
    media_object_path text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    caller_id uuid := auth.uid();
    v_target_ids uuid[];
    v_has_forbidden boolean := false;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_message_ids IS NULL OR cardinality(p_message_ids) < 1 OR cardinality(p_message_ids) > 100 THEN
        RAISE EXCEPTION 'BATCH_LIMIT_EXCEEDED' USING ERRCODE = '22023';
    END IF;

    IF NOT public.is_conversation_member(p_conversation_id, caller_id) THEN
        RAISE EXCEPTION 'NOT_CONVERSATION_MEMBER' USING ERRCODE = '42501';
    END IF;

    -- Lock any matching message rows and fail closed if any belongs to another conversation or another sender.
    PERFORM 1
    FROM public.messages m
    WHERE m.id = ANY(p_message_ids)
    FOR UPDATE;

    SELECT EXISTS (
        SELECT 1
        FROM public.messages m
        WHERE m.id = ANY(p_message_ids)
          AND (
              m.conversation_id <> p_conversation_id
              OR (NOT m.is_removed AND m.sender_id <> caller_id)
          )
    )
    INTO v_has_forbidden;

    IF v_has_forbidden THEN
        RAISE EXCEPTION 'FORBIDDEN_MESSAGE_REMOVE' USING ERRCODE = '42501';
    END IF;

    CREATE TEMP TABLE IF NOT EXISTS _batch_removed_msgs (
        id uuid PRIMARY KEY,
        media_object_path text
    ) ON COMMIT DROP;
    TRUNCATE _batch_removed_msgs;

    INSERT INTO _batch_removed_msgs (id, media_object_path)
    SELECT m.id, m.media_object_path
    FROM public.messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.id = ANY(p_message_ids)
      AND m.sender_id = caller_id
      AND NOT m.is_removed;

    SELECT COALESCE(array_agg(b.id), ARRAY[]::uuid[])
    INTO v_target_ids
    FROM _batch_removed_msgs b;

    IF cardinality(v_target_ids) > 0 THEN
        DELETE FROM public.pinned_messages
        WHERE conversation_id = p_conversation_id
          AND message_id = ANY(v_target_ids);

        DELETE FROM public.message_reactions
        WHERE conversation_id = p_conversation_id
          AND message_id = ANY(v_target_ids);

        DELETE FROM public.poll_votes
        WHERE conversation_id = p_conversation_id
          AND message_id = ANY(v_target_ids);

        DELETE FROM public.poll_closures
        WHERE conversation_id = p_conversation_id
          AND message_id = ANY(v_target_ids);

        UPDATE public.messages
        SET ciphertext = NULL,
            nonce = NULL,
            signature = NULL,
            media_object_path = NULL,
            is_removed = true,
            removed_at = now()
        WHERE conversation_id = p_conversation_id
          AND id = ANY(v_target_ids)
          AND sender_id = caller_id
          AND NOT is_removed;
    END IF;

    RETURN QUERY
    SELECT b.id, b.media_object_path
    FROM _batch_removed_msgs b;
END;
$$;

REVOKE ALL ON FUNCTION public.remove_sent_messages_batch(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_sent_messages_batch(uuid, uuid[]) TO authenticated;

-- 4. Expiry-Consistent Updates to SECURITY DEFINER RPCs (FR-017, FR-018)
CREATE OR REPLACE FUNCTION public.get_unread_counts()
RETURNS TABLE (
    conversation_id uuid,
    unread_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    RETURN QUERY
    SELECT
        cm.conversation_id,
        count(m.id)::integer AS unread_count
    FROM public.conversation_members cm
    LEFT JOIN public.messages m
        ON m.conversation_id = cm.conversation_id
       AND m.sender_id <> caller_id
       AND NOT m.is_removed
       AND (m.expires_at IS NULL OR m.expires_at > now())
       AND NOT EXISTS (
           SELECT 1
           FROM public.message_reads r
           WHERE r.conversation_id = m.conversation_id
             AND r.message_id = m.id
             AND r.user_id = caller_id
       )
    WHERE cm.user_id = caller_id
    GROUP BY cm.conversation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_unread_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_unread_counts() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_latest_messages_for_user()
RETURNS SETOF public.messages
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    RETURN QUERY
    SELECT DISTINCT ON (m.conversation_id) m.*
    FROM public.messages m
    INNER JOIN public.conversation_members cm
        ON cm.conversation_id = m.conversation_id
       AND cm.user_id = caller_id
    WHERE (m.expires_at IS NULL OR m.expires_at > now())
    ORDER BY m.conversation_id, m.created_at DESC, m.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_latest_messages_for_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_messages_for_user() TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_conversation_read_up_to(
    p_conversation_id uuid,
    p_up_to_message_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    cutoff_ts timestamptz;
    inserted_count integer := 0;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF NOT public.is_conversation_member(p_conversation_id, caller_id) THEN
        RAISE EXCEPTION 'NOT_A_MEMBER' USING ERRCODE = '42501';
    END IF;

    SELECT m.created_at
    INTO cutoff_ts
    FROM public.messages m
    WHERE m.id = p_up_to_message_id
      AND m.conversation_id = p_conversation_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'MESSAGE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.message_reads (conversation_id, message_id, user_id, seen_at)
    SELECT m.conversation_id, m.id, caller_id, now()
    FROM public.messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_id <> caller_id
      AND NOT m.is_removed
      AND (m.expires_at IS NULL OR m.expires_at > now())
      AND (
          m.created_at < cutoff_ts
          OR (m.created_at = cutoff_ts AND m.id <= p_up_to_message_id)
      )
    ON CONFLICT (conversation_id, message_id, user_id) DO NOTHING;

    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    RETURN inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_conversation_read_up_to(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read_up_to(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_conversations_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    inserted_count integer := 0;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    INSERT INTO public.message_reads (conversation_id, message_id, user_id, seen_at)
    SELECT m.conversation_id, m.id, caller_id, now()
    FROM public.messages m
    INNER JOIN public.conversation_members cm
        ON cm.conversation_id = m.conversation_id
       AND cm.user_id = caller_id
    WHERE m.sender_id <> caller_id
      AND NOT m.is_removed
      AND (m.expires_at IS NULL OR m.expires_at > now())
    ON CONFLICT (conversation_id, message_id, user_id) DO NOTHING;

    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    RETURN inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_all_conversations_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_all_conversations_read() TO authenticated;
