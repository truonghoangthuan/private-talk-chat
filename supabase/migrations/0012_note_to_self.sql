-- Migration 0012: Support 1-member personal "Note to Self" encrypted space in create_conversation_with_keys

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
        IF array_length(dedup_member_ids, 1) = 1 THEN
            -- Single-member "Note to Self": caller_id membership was already verified above.
            canonical_dpk := caller_id::text || ':' || caller_id::text;
        ELSIF array_length(dedup_member_ids, 1) = 2 THEN
            canonical_dpk := LEAST(dedup_member_ids[1]::text, dedup_member_ids[2]::text)
                || ':' || GREATEST(dedup_member_ids[1]::text, dedup_member_ids[2]::text);
        ELSE
            RAISE EXCEPTION 'INVALID_DIRECT_MEMBERS' USING ERRCODE = 'P0001';
        END IF;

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

REVOKE ALL ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) TO authenticated;
