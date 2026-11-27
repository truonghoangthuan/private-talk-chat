-- Migration 0007: Audit Remediation & Quality Hardening
-- 1. Consent-based contact_requests & directional blocked_users tables + RLS
-- 2. Drop legacy add_mutual_contact(text) RPC
-- 3. SECURITY DEFINER RPCs: send_contact_request, respond_contact_request, remove_contact,
--    block_user, unblock_user, updated create_conversation_with_keys,
--    mark_conversation_read_up_to, get_latest_messages_for_user
-- 4. Updated conversation_members_insert_contact_or_self RLS policy & Realtime publication

-- 1. Contact Requests & Blocked Users Tables
CREATE TABLE IF NOT EXISTS public.contact_requests (
    requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (requester_id, recipient_id),
    CHECK (requester_id <> recipient_id)
);

CREATE INDEX IF NOT EXISTS idx_contact_requests_recipient_created
    ON public.contact_requests (recipient_id, created_at DESC);

ALTER TABLE public.contact_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contact_requests_select_participant ON public.contact_requests;
CREATE POLICY contact_requests_select_participant ON public.contact_requests
    FOR SELECT USING (auth.uid() = requester_id OR auth.uid() = recipient_id);

CREATE TABLE IF NOT EXISTS public.blocked_users (
    blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked
    ON public.blocked_users (blocked_id);

ALTER TABLE public.blocked_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS blocked_users_select_own ON public.blocked_users;
CREATE POLICY blocked_users_select_own ON public.blocked_users
    FOR SELECT USING (auth.uid() = blocker_id);

-- 2. Block Helper & Updated Group Member Insert Policy
CREATE OR REPLACE FUNCTION public.is_blocked_between(a uuid, b uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL OR (caller_id <> a AND caller_id <> b) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.blocked_users bu
        WHERE (bu.blocker_id = a AND bu.blocked_id = b)
           OR (bu.blocker_id = b AND bu.blocked_id = a)
    );
END;
$$;

DROP POLICY IF EXISTS conversation_members_insert_contact_or_self ON public.conversation_members;
CREATE POLICY conversation_members_insert_contact_or_self ON public.conversation_members
    FOR INSERT WITH CHECK (
        added_by = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND EXISTS (
            SELECT 1
            FROM public.conversations conv
            WHERE conv.id = conversation_members.conversation_id
              AND conv.is_group = true
        )
        AND EXISTS (
            SELECT 1
            FROM public.contacts c
            WHERE c.user_id = auth.uid()
              AND c.contact_id = conversation_members.user_id
        )
        AND NOT public.is_blocked_between(auth.uid(), conversation_members.user_id)
    );

-- 3. Drop Legacy Mutual Contact Bypass
DROP FUNCTION IF EXISTS public.add_mutual_contact(text);

-- 4. Contact Consent & Blocking RPCs
CREATE OR REPLACE FUNCTION public.send_contact_request(target_username text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    target_profile public.profiles%ROWTYPE;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT *
    INTO target_profile
    FROM public.profiles
    WHERE lower(username::text) = lower(trim(COALESCE(target_username, '')))
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF target_profile.id = caller_id THEN
        RAISE EXCEPTION 'CANNOT_ADD_SELF' USING ERRCODE = 'P0001';
    END IF;

    IF public.is_blocked_between(caller_id, target_profile.id) THEN
        RAISE EXCEPTION 'CONTACT_BLOCKED' USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.contacts c
        WHERE c.user_id = caller_id
          AND c.contact_id = target_profile.id
    ) THEN
        RETURN jsonb_build_object(
            'status', 'accepted',
            'profile', to_jsonb(target_profile)
        );
    END IF;

    -- Simultaneous mutual request reconciliation
    IF EXISTS (
        SELECT 1
        FROM public.contact_requests cr
        WHERE cr.requester_id = target_profile.id
          AND cr.recipient_id = caller_id
    ) THEN
        DELETE FROM public.contact_requests
        WHERE (requester_id = target_profile.id AND recipient_id = caller_id)
           OR (requester_id = caller_id AND recipient_id = target_profile.id);

        INSERT INTO public.contacts (user_id, contact_id)
        VALUES
            (caller_id, target_profile.id),
            (target_profile.id, caller_id)
        ON CONFLICT (user_id, contact_id) DO NOTHING;

        RETURN jsonb_build_object(
            'status', 'accepted',
            'profile', to_jsonb(target_profile)
        );
    END IF;

    INSERT INTO public.contact_requests (requester_id, recipient_id)
    VALUES (caller_id, target_profile.id)
    ON CONFLICT (requester_id, recipient_id) DO NOTHING;

    RETURN jsonb_build_object(
        'status', 'pending',
        'profile', to_jsonb(target_profile)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.respond_contact_request(
    p_requester_id uuid,
    p_action text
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
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_action NOT IN ('accept', 'decline') THEN
        RAISE EXCEPTION 'INVALID_ACTION' USING ERRCODE = 'P0001';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.contact_requests cr
        WHERE cr.requester_id = p_requester_id
          AND cr.recipient_id = caller_id
    ) THEN
        RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    DELETE FROM public.contact_requests
    WHERE (requester_id = p_requester_id AND recipient_id = caller_id)
       OR (requester_id = caller_id AND recipient_id = p_requester_id);

    IF p_action = 'accept' THEN
        IF public.is_blocked_between(caller_id, p_requester_id) THEN
            RAISE EXCEPTION 'CONTACT_BLOCKED' USING ERRCODE = '42501';
        END IF;

        INSERT INTO public.contacts (user_id, contact_id)
        VALUES
            (caller_id, p_requester_id),
            (p_requester_id, caller_id)
        ON CONFLICT (user_id, contact_id) DO NOTHING;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_contact(p_contact_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    DELETE FROM public.contacts
    WHERE (user_id = caller_id AND contact_id = p_contact_id)
       OR (user_id = p_contact_id AND contact_id = caller_id);

    DELETE FROM public.contact_requests
    WHERE (requester_id = caller_id AND recipient_id = p_contact_id)
       OR (requester_id = p_contact_id AND recipient_id = caller_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.block_user(p_target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_target_user_id = caller_id THEN
        RAISE EXCEPTION 'CANNOT_BLOCK_SELF' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.blocked_users (blocker_id, blocked_id)
    VALUES (caller_id, p_target_user_id)
    ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

    DELETE FROM public.contacts
    WHERE (user_id = caller_id AND contact_id = p_target_user_id)
       OR (user_id = p_target_user_id AND contact_id = caller_id);

    DELETE FROM public.contact_requests
    WHERE (requester_id = caller_id AND recipient_id = p_target_user_id)
       OR (requester_id = p_target_user_id AND recipient_id = caller_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.unblock_user(p_target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    DELETE FROM public.blocked_users
    WHERE blocker_id = caller_id
      AND blocked_id = p_target_user_id;
END;
$$;

-- 5. Updated Conversation Creation RPC (adds fail-closed block check)
CREATE OR REPLACE FUNCTION public.create_conversation_with_keys(
    conv_id uuid,
    p_is_group boolean,
    p_name text,
    p_direct_pair_key text,
    p_member_ids uuid[],
    p_wrapped_keys jsonb
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    dedup_member_ids uuid[];
    canonical_dpk text;
    existing_conv public.conversations%ROWTYPE;
    created_conv public.conversations%ROWTYPE;
    uid uuid;
    key_item jsonb;
    rec_id uuid;
    seen_recipients uuid[] := ARRAY[]::uuid[];
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT ARRAY(
        SELECT DISTINCT m
        FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) AS m
        ORDER BY m
    )
    INTO dedup_member_ids;

    IF dedup_member_ids IS NULL OR NOT (caller_id = ANY(dedup_member_ids)) THEN
        RAISE EXCEPTION 'CALLER_MUST_BE_MEMBER' USING ERRCODE = '42501';
    END IF;

    FOREACH uid IN ARRAY dedup_member_ids
    LOOP
        IF uid <> caller_id AND public.is_blocked_between(caller_id, uid) THEN
            RAISE EXCEPTION 'CONTACT_BLOCKED' USING ERRCODE = '42501';
        END IF;

        IF uid <> caller_id AND NOT EXISTS (
            SELECT 1
            FROM public.contacts c
            WHERE c.user_id = caller_id
              AND c.contact_id = uid
        ) THEN
            RAISE EXCEPTION 'CONTACT_REQUIRED' USING ERRCODE = '42501';
        END IF;
    END LOOP;

    IF NOT p_is_group THEN
        IF array_length(dedup_member_ids, 1) <> 2 THEN
            RAISE EXCEPTION 'INVALID_DIRECT_MEMBERS' USING ERRCODE = 'P0001';
        END IF;

        canonical_dpk := LEAST(dedup_member_ids[1]::text, dedup_member_ids[2]::text)
            || ':' || GREATEST(dedup_member_ids[1]::text, dedup_member_ids[2]::text);

        SELECT *
        INTO existing_conv
        FROM public.conversations
        WHERE direct_pair_key = canonical_dpk
        LIMIT 1;
        IF FOUND THEN
            RETURN existing_conv;
        END IF;
    ELSE
        IF p_name IS NULL OR char_length(trim(p_name)) NOT BETWEEN 1 AND 80 THEN
            RAISE EXCEPTION 'INVALID_GROUP_NAME' USING ERRCODE = 'P0001';
        END IF;
        IF array_length(dedup_member_ids, 1) > 100 THEN
            RAISE EXCEPTION 'GROUP_LIMIT_EXCEEDED' USING ERRCODE = 'P0001';
        END IF;
        canonical_dpk := NULL;
    END IF;

    IF jsonb_typeof(p_wrapped_keys) <> 'array' THEN
        RAISE EXCEPTION 'INVALID_WRAPPED_KEYS' USING ERRCODE = 'P0001';
    END IF;

    FOR key_item IN SELECT * FROM jsonb_array_elements(p_wrapped_keys)
    LOOP
        rec_id := (key_item->>'recipient_id')::uuid;
        IF NOT (rec_id = ANY(dedup_member_ids)) THEN
            RAISE EXCEPTION 'RECIPIENT_NOT_MEMBER' USING ERRCODE = '42501';
        END IF;
        IF rec_id = ANY(seen_recipients) THEN
            RAISE EXCEPTION 'DUPLICATE_RECIPIENT_KEY' USING ERRCODE = 'P0001';
        END IF;
        seen_recipients := array_append(seen_recipients, rec_id);
    END LOOP;

    IF COALESCE(array_length(seen_recipients, 1), 0) <> array_length(dedup_member_ids, 1) THEN
        RAISE EXCEPTION 'INCOMPLETE_KEY_COVERAGE' USING ERRCODE = 'P0001';
    END IF;

    IF NOT p_is_group THEN
        INSERT INTO public.conversations (
            id,
            is_group,
            name,
            direct_pair_key,
            host_id,
            current_epoch,
            needs_rekey
        )
        VALUES (
            conv_id,
            false,
            NULL,
            canonical_dpk,
            NULL,
            1,
            false
        )
        ON CONFLICT (direct_pair_key) DO NOTHING
        RETURNING * INTO created_conv;

        IF NOT FOUND THEN
            SELECT *
            INTO existing_conv
            FROM public.conversations
            WHERE direct_pair_key = canonical_dpk
            LIMIT 1;
            RETURN existing_conv;
        END IF;
    ELSE
        INSERT INTO public.conversations (
            id,
            is_group,
            name,
            direct_pair_key,
            host_id,
            current_epoch,
            needs_rekey
        )
        VALUES (
            conv_id,
            true,
            trim(p_name),
            NULL,
            caller_id,
            1,
            false
        )
        RETURNING * INTO created_conv;
    END IF;

    INSERT INTO public.conversation_members (conversation_id, user_id, added_by)
    SELECT conv_id, m_uid, caller_id
    FROM unnest(dedup_member_ids) AS m_uid
    ON CONFLICT (conversation_id, user_id) DO NOTHING;

    FOR key_item IN SELECT * FROM jsonb_array_elements(p_wrapped_keys)
    LOOP
        INSERT INTO public.conversation_member_keys (
            conversation_id,
            epoch,
            recipient_id,
            distributor_id,
            ephemeral_pub_key,
            nonce,
            wrapped_key,
            signature
        )
        VALUES (
            conv_id,
            1,
            (key_item->>'recipient_id')::uuid,
            caller_id,
            decode(key_item->>'ephemeral_pub_key_b64', 'base64'),
            decode(key_item->>'nonce_b64', 'base64'),
            decode(key_item->>'wrapped_key_b64', 'base64'),
            decode(key_item->>'signature_b64', 'base64')
        );
    END LOOP;

    RETURN created_conv;
END;
$$;

-- 6. Single-RPC Read Watermark (>100 unread backlog)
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
      AND (
          m.created_at < cutoff_ts
          OR (m.created_at = cutoff_ts AND m.id <= p_up_to_message_id)
      )
    ON CONFLICT (conversation_id, message_id, user_id) DO NOTHING;

    GET DIAGNOSTICS inserted_count = ROW_COUNT;
    RETURN inserted_count;
END;
$$;

-- 7. Batched Latest Conversation Preview RPC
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
    ORDER BY m.conversation_id, m.created_at DESC, m.id DESC;
END;
$$;

-- 8. RPC Permissions
REVOKE ALL ON FUNCTION public.is_blocked_between(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_blocked_between(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.send_contact_request(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.send_contact_request(text) TO authenticated;

REVOKE ALL ON FUNCTION public.respond_contact_request(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.respond_contact_request(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.remove_contact(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_contact(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.block_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.block_user(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.unblock_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.unblock_user(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.mark_conversation_read_up_to(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read_up_to(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_latest_messages_for_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_latest_messages_for_user() TO authenticated;

-- 9. Idempotent Realtime Publication Registration
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'contact_requests'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.contact_requests;
        END IF;
    END IF;
END;
$$;
