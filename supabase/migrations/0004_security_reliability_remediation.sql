-- Migration 0004: Security, Reliability & Scalability Remediation
-- 1. Isolate encrypted private key backups in owner-only public.profile_key_backups
-- 2. Harden conversations, conversation_members, conversation_member_keys, and messages RLS
-- 3. Enforce canonical direct_pair_key, post-leave needs_rekey, atomic rotate_group_epoch_key,
--    narrow rename_group_conversation, and server-side get_unread_counts()

-- 1. Private Key Backups (FR-001)
CREATE TABLE IF NOT EXISTS public.profile_key_backups (
    id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    wrapped_priv_keys bytea NOT NULL CHECK (octet_length(wrapped_priv_keys) = 92),
    kdf_salt bytea NOT NULL CHECK (octet_length(kdf_salt) = 16),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.profile_key_backups (id, wrapped_priv_keys, kdf_salt, updated_at)
SELECT id, wrapped_priv_keys, kdf_salt, updated_at
FROM public.profiles
WHERE wrapped_priv_keys IS NOT NULL
  AND kdf_salt IS NOT NULL
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.profiles
    DROP COLUMN IF EXISTS wrapped_priv_keys,
    DROP COLUMN IF EXISTS kdf_salt;

ALTER TABLE public.profile_key_backups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profile_key_backups_select_own ON public.profile_key_backups;
CREATE POLICY profile_key_backups_select_own ON public.profile_key_backups
    FOR SELECT USING (auth.uid() = id);

DROP POLICY IF EXISTS profile_key_backups_insert_own ON public.profile_key_backups;
CREATE POLICY profile_key_backups_insert_own ON public.profile_key_backups
    FOR INSERT WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS profile_key_backups_update_own ON public.profile_key_backups;
CREATE POLICY profile_key_backups_update_own ON public.profile_key_backups
    FOR UPDATE USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

-- 2. Group Post-Leave Rekey State (FR-005)
ALTER TABLE public.conversations
    ADD COLUMN IF NOT EXISTS needs_rekey boolean NOT NULL DEFAULT false;

-- 3. Drop Overly Permissive Policies & Bootstrap Helper (FR-003, FR-006)
DROP POLICY IF EXISTS conversations_insert_creator ON public.conversations;
DROP POLICY IF EXISTS conversations_update_member ON public.conversations;

DROP POLICY IF EXISTS conversations_select_member ON public.conversations;
CREATE POLICY conversations_select_member ON public.conversations
    FOR SELECT USING (public.is_conversation_member(id, auth.uid()));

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
    );

DROP FUNCTION IF EXISTS public.can_bootstrap_conversation_member(uuid, uuid);

DROP POLICY IF EXISTS conversation_member_keys_insert_distributor ON public.conversation_member_keys;
CREATE POLICY conversation_member_keys_insert_distributor ON public.conversation_member_keys
    FOR INSERT WITH CHECK (
        distributor_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND public.is_conversation_member(conversation_id, recipient_id)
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
    );

-- 4. Hardened Conversation Creation RPC (FR-006)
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

-- 5. Hardened Group Member Leave / Removal RPC (FR-002, FR-005)
DROP FUNCTION IF EXISTS public.remove_or_leave_group_member(uuid, uuid, integer, jsonb);
CREATE OR REPLACE FUNCTION public.remove_or_leave_group_member(
    conv_id uuid,
    target_user_id uuid,
    new_epoch integer DEFAULT NULL,
    new_wrapped_keys jsonb DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    conv_record public.conversations%ROWTYPE;
    next_host_id uuid;
    remaining_ids uuid[];
    key_item jsonb;
    rec_id uuid;
    seen_recipients uuid[] := ARRAY[]::uuid[];
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT *
    INTO conv_record
    FROM public.conversations
    WHERE id = conv_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT conv_record.is_group THEN
        RAISE EXCEPTION 'NOT_A_GROUP_CONVERSATION' USING ERRCODE = 'P0001';
    END IF;

    IF caller_id <> target_user_id AND caller_id <> conv_record.host_id THEN
        RAISE EXCEPTION 'FORBIDDEN_HOST_ONLY' USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.conversation_members
    WHERE conversation_id = conv_id
      AND user_id = target_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_A_MEMBER' USING ERRCODE = '42501';
    END IF;

    SELECT ARRAY(
        SELECT user_id
        FROM public.conversation_members
        WHERE conversation_id = conv_id
        ORDER BY joined_at ASC, user_id ASC
    )
    INTO remaining_ids;

    IF COALESCE(array_length(remaining_ids, 1), 0) = 0 THEN
        DELETE FROM public.conversations WHERE id = conv_id;
        RETURN;
    END IF;

    IF target_user_id = conv_record.host_id THEN
        next_host_id := remaining_ids[1];
    ELSE
        next_host_id := conv_record.host_id;
    END IF;

    IF caller_id = target_user_id THEN
        -- Departing member must NEVER supply post-leave keys or advance epoch.
        IF new_epoch IS NOT NULL
           OR (new_wrapped_keys IS NOT NULL AND jsonb_typeof(new_wrapped_keys) = 'array' AND jsonb_array_length(new_wrapped_keys) > 0)
           OR (new_wrapped_keys IS NOT NULL AND jsonb_typeof(new_wrapped_keys) <> 'array') THEN
            RAISE EXCEPTION 'LEAVER_CANNOT_SUPPLY_KEYS' USING ERRCODE = '42501';
        END IF;

        UPDATE public.conversations
        SET host_id = next_host_id,
            needs_rekey = true,
            updated_at = now()
        WHERE id = conv_id;
        RETURN;
    END IF;

    IF new_epoch IS NULL OR new_epoch <> conv_record.current_epoch + 1 THEN
        RAISE EXCEPTION 'INVALID_EPOCH_INCREMENT' USING ERRCODE = 'P0001';
    END IF;

    IF jsonb_typeof(new_wrapped_keys) <> 'array' THEN
        RAISE EXCEPTION 'INVALID_WRAPPED_KEYS' USING ERRCODE = 'P0001';
    END IF;

    FOR key_item IN SELECT * FROM jsonb_array_elements(new_wrapped_keys)
    LOOP
        rec_id := (key_item->>'recipient_id')::uuid;
        IF NOT (rec_id = ANY(remaining_ids)) THEN
            RAISE EXCEPTION 'RECIPIENT_NOT_MEMBER' USING ERRCODE = '42501';
        END IF;
        IF rec_id = ANY(seen_recipients) THEN
            RAISE EXCEPTION 'DUPLICATE_RECIPIENT_KEY' USING ERRCODE = 'P0001';
        END IF;
        seen_recipients := array_append(seen_recipients, rec_id);
    END LOOP;

    IF COALESCE(array_length(seen_recipients, 1), 0) <> array_length(remaining_ids, 1) THEN
        RAISE EXCEPTION 'INCOMPLETE_KEY_COVERAGE' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.conversations
    SET host_id = next_host_id,
        current_epoch = new_epoch,
        needs_rekey = false,
        updated_at = now()
    WHERE id = conv_id;

    FOR key_item IN SELECT * FROM jsonb_array_elements(new_wrapped_keys)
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
            new_epoch,
            (key_item->>'recipient_id')::uuid,
            caller_id,
            decode(key_item->>'ephemeral_pub_key_b64', 'base64'),
            decode(key_item->>'nonce_b64', 'base64'),
            decode(key_item->>'wrapped_key_b64', 'base64'),
            decode(key_item->>'signature_b64', 'base64')
        );
    END LOOP;
END;
$$;

-- 6. Narrow Group Rename RPC (FR-003)
CREATE OR REPLACE FUNCTION public.rename_group_conversation(
    conv_id uuid,
    new_name text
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

    UPDATE public.conversations
    SET name = trimmed,
        updated_at = now()
    WHERE id = conv_id
      AND is_group = true
    RETURNING * INTO conv_record;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_A_GROUP_CONVERSATION' USING ERRCODE = 'P0001';
    END IF;

    RETURN conv_record;
END;
$$;

-- 7. Atomic Remaining-Member Epoch Rekey RPC (FR-005)
CREATE OR REPLACE FUNCTION public.rotate_group_epoch_key(
    conv_id uuid,
    expected_epoch integer,
    new_wrapped_keys jsonb
)
RETURNS public.conversations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    conv_record public.conversations%ROWTYPE;
    member_ids uuid[];
    key_item jsonb;
    rec_id uuid;
    seen_recipients uuid[] := ARRAY[]::uuid[];
    next_epoch integer;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    SELECT *
    INTO conv_record
    FROM public.conversations
    WHERE id = conv_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT conv_record.is_group THEN
        RAISE EXCEPTION 'NOT_A_GROUP_CONVERSATION' USING ERRCODE = 'P0001';
    END IF;

    IF NOT public.is_conversation_member(conv_id, caller_id) THEN
        RAISE EXCEPTION 'NOT_A_MEMBER' USING ERRCODE = '42501';
    END IF;

    -- Idempotent return when a concurrent sender already rotated this group.
    IF NOT conv_record.needs_rekey OR conv_record.current_epoch <> expected_epoch THEN
        RETURN conv_record;
    END IF;

    SELECT ARRAY(
        SELECT user_id
        FROM public.conversation_members
        WHERE conversation_id = conv_id
    )
    INTO member_ids;

    IF jsonb_typeof(new_wrapped_keys) <> 'array' THEN
        RAISE EXCEPTION 'INVALID_WRAPPED_KEYS' USING ERRCODE = 'P0001';
    END IF;

    FOR key_item IN SELECT * FROM jsonb_array_elements(new_wrapped_keys)
    LOOP
        rec_id := (key_item->>'recipient_id')::uuid;
        IF NOT (rec_id = ANY(member_ids)) THEN
            RAISE EXCEPTION 'RECIPIENT_NOT_MEMBER' USING ERRCODE = '42501';
        END IF;
        IF rec_id = ANY(seen_recipients) THEN
            RAISE EXCEPTION 'DUPLICATE_RECIPIENT_KEY' USING ERRCODE = 'P0001';
        END IF;
        seen_recipients := array_append(seen_recipients, rec_id);
    END LOOP;

    IF COALESCE(array_length(seen_recipients, 1), 0) <> COALESCE(array_length(member_ids, 1), 0) THEN
        RAISE EXCEPTION 'INCOMPLETE_KEY_COVERAGE' USING ERRCODE = 'P0001';
    END IF;

    next_epoch := expected_epoch + 1;

    UPDATE public.conversations
    SET current_epoch = next_epoch,
        needs_rekey = false,
        updated_at = now()
    WHERE id = conv_id
    RETURNING * INTO conv_record;

    FOR key_item IN SELECT * FROM jsonb_array_elements(new_wrapped_keys)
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
            next_epoch,
            (key_item->>'recipient_id')::uuid,
            caller_id,
            decode(key_item->>'ephemeral_pub_key_b64', 'base64'),
            decode(key_item->>'nonce_b64', 'base64'),
            decode(key_item->>'wrapped_key_b64', 'base64'),
            decode(key_item->>'signature_b64', 'base64')
        );
    END LOOP;

    RETURN conv_record;
END;
$$;

-- 8. Exact Server-Side Unread Counts RPC (FR-014)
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

-- 9. Bump conversations.updated_at on new messages without open UPDATE policy
CREATE OR REPLACE FUNCTION public.bump_conversation_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.conversations
    SET updated_at = NEW.created_at
    WHERE id = NEW.conversation_id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_bump_conversation_updated_at ON public.messages;
CREATE TRIGGER trg_messages_bump_conversation_updated_at
    AFTER INSERT ON public.messages
    FOR EACH ROW
    EXECUTE FUNCTION public.bump_conversation_updated_at();

-- 10. Permissions on RPCs
REVOKE ALL ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_conversation_with_keys(uuid, boolean, text, text, uuid[], jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.remove_or_leave_group_member(uuid, uuid, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_or_leave_group_member(uuid, uuid, integer, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.rename_group_conversation(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rename_group_conversation(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.rotate_group_epoch_key(uuid, integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rotate_group_epoch_key(uuid, integer, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.get_unread_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_unread_counts() TO authenticated;

-- 11. Idempotent Realtime Publication Registration
DO $$
DECLARE
    tbl text;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH tbl IN ARRAY ARRAY[
            'messages',
            'message_reads',
            'pinned_messages',
            'conversations',
            'conversation_members',
            'contacts'
        ]
        LOOP
            IF NOT EXISTS (
                SELECT 1
                FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime'
                  AND schemaname = 'public'
                  AND tablename = tbl
            ) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
            END IF;
        END LOOP;
    END IF;
END;
$$;
