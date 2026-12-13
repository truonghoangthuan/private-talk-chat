-- Migration 0016: Audit Remediation Hardening v2
-- Enforces canonical attachment paths, storage.objects regex guards,
-- direct membership/epoch-key insert removal + former-member re-add upsert,
-- messages UPDATE & immutable-column trigger hardening, and helper RPC lockdown.

-- 1. Helper Function Privilege Lockdown & Auth Checks
REVOKE ALL ON FUNCTION public.is_blocked_between(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_conversation_member(conv_id uuid, uid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
    IF auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.conversation_members cm
        WHERE cm.conversation_id = conv_id
          AND cm.user_id = uid
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_conversation_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_conversation_member(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_direct_conversation_blocked(conv_id uuid, uid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
    IF auth.uid() IS NULL OR uid IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.conversation_members self_cm
        WHERE self_cm.conversation_id = conv_id
          AND self_cm.user_id = uid
    ) THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.conversations c
        JOIN public.conversation_members cm
          ON cm.conversation_id = c.id
         AND cm.user_id <> uid
        WHERE c.id = conv_id
          AND c.is_group = false
          AND EXISTS (
              SELECT 1
              FROM public.blocked_users bu
              WHERE (bu.blocker_id = uid AND bu.blocked_id = cm.user_id)
                 OR (bu.blocker_id = cm.user_id AND bu.blocked_id = uid)
          )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.is_direct_conversation_blocked(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_direct_conversation_blocked(uuid, uuid) TO authenticated;

-- 2. public.messages Canonical Attachment Path, UPDATE RLS & Immutable Columns Trigger
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_messages_media_object_path'
    ) THEN
        ALTER TABLE public.messages
            ADD CONSTRAINT chk_messages_media_object_path
            CHECK (
                media_object_path IS NULL
                OR media_object_path = conversation_id::text || '/' || id::text || '.enc'
            );
    END IF;
END $$;

DROP TRIGGER IF EXISTS trg_messages_prevent_expires_at_change ON public.messages;
DROP FUNCTION IF EXISTS public.messages_prevent_expires_at_change();

CREATE OR REPLACE FUNCTION public.messages_enforce_immutable_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    allow_removal boolean := (
        current_setting('privatetalk.allow_message_removal', true) = '1'
        AND current_user NOT IN ('authenticated', 'anon')
    );
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
       OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
       OR NEW.epoch IS DISTINCT FROM OLD.epoch
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
        RAISE EXCEPTION 'IMMUTABLE_MESSAGE_COLUMNS' USING ERRCODE = '42501';
    END IF;

    IF NOT allow_removal AND (
        NEW.media_object_path IS DISTINCT FROM OLD.media_object_path
        OR NEW.is_removed IS DISTINCT FROM OLD.is_removed
        OR NEW.removed_at IS DISTINCT FROM OLD.removed_at
    ) THEN
        RAISE EXCEPTION 'IMMUTABLE_MESSAGE_REMOVAL_COLUMNS' USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_enforce_immutable_fields ON public.messages;
CREATE TRIGGER trg_messages_enforce_immutable_fields
    BEFORE UPDATE ON public.messages
    FOR EACH ROW
    EXECUTE FUNCTION public.messages_enforce_immutable_fields();

DROP POLICY IF EXISTS messages_update_sender ON public.messages;
CREATE POLICY messages_update_sender ON public.messages
    FOR UPDATE USING (
        sender_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT is_removed
        AND (expires_at IS NULL OR expires_at > now())
        AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.needs_rekey = true
        )
    )
    WITH CHECK (
        sender_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT is_removed
        AND (expires_at IS NULL OR expires_at > now())
        AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.needs_rekey = true
        )
    );

CREATE OR REPLACE FUNCTION public.remove_sent_message(msg_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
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

    PERFORM set_config('privatetalk.allow_message_removal', '1', true);
    UPDATE public.messages
    SET ciphertext = NULL,
        nonce = NULL,
        signature = NULL,
        media_object_path = NULL,
        is_removed = true,
        removed_at = now()
    WHERE id = msg_id
      AND sender_id = caller_id;
    PERFORM set_config('privatetalk.allow_message_removal', '0', true);

    RETURN old_media_path;
END;
$$;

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

        PERFORM set_config('privatetalk.allow_message_removal', '1', true);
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
        PERFORM set_config('privatetalk.allow_message_removal', '0', true);
    END IF;

    RETURN QUERY
    SELECT b.id, b.media_object_path
    FROM _batch_removed_msgs b;
END;
$$;

-- 3. storage.objects (chat-media) Canonical Regex Policies
DROP POLICY IF EXISTS chat_media_select_member ON storage.objects;
CREATE POLICY chat_media_select_member ON storage.objects
    FOR SELECT USING (
        bucket_id = 'chat-media'
        AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'
        AND public.is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS chat_media_insert_member ON storage.objects;
CREATE POLICY chat_media_insert_member ON storage.objects
    FOR INSERT WITH CHECK (
        bucket_id = 'chat-media'
        AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'
        AND public.is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())
        AND NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS chat_media_delete_member ON storage.objects;
CREATE POLICY chat_media_delete_member ON storage.objects
    FOR DELETE USING (
        bucket_id = 'chat-media'
        AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(bg_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$'
        AND public.is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())
        AND NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())
    );

-- 4. Group Membership & Epoch Key Write Lockdown + Former-Member Re-Add Upsert
DROP POLICY IF EXISTS conversation_members_insert_contact_or_self ON public.conversation_members;
DROP POLICY IF EXISTS conversation_member_keys_insert_distributor ON public.conversation_member_keys;

CREATE OR REPLACE FUNCTION public.add_group_member_with_keys(
    p_conversation_id uuid,
    p_target_user_id uuid,
    p_wrapped_keys jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    caller_id uuid := auth.uid();
    conv_row public.conversations%ROWTYPE;
    member_count integer;
    key_item jsonb;
    item_epoch integer;
    seen_epochs integer[] := ARRAY[]::integer[];
    expected_epoch integer;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_TARGET_USER' USING ERRCODE = 'P0001';
    END IF;

    SELECT *
    INTO conv_row
    FROM public.conversations c
    WHERE c.id = p_conversation_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF NOT conv_row.is_group THEN
        RAISE EXCEPTION 'NOT_A_GROUP_CONVERSATION' USING ERRCODE = '42501';
    END IF;

    IF NOT public.is_conversation_member(p_conversation_id, caller_id) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.contacts ct
        WHERE ct.user_id = caller_id
          AND ct.contact_id = p_target_user_id
    ) THEN
        RAISE EXCEPTION 'CONTACT_REQUIRED' USING ERRCODE = '42501';
    END IF;

    IF public.is_blocked_between(caller_id, p_target_user_id) THEN
        RAISE EXCEPTION 'USER_BLOCKED' USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.conversation_members cm
        WHERE cm.conversation_id = p_conversation_id
          AND cm.user_id = p_target_user_id
    ) THEN
        RAISE EXCEPTION 'ALREADY_A_MEMBER' USING ERRCODE = '23505';
    END IF;

    SELECT count(*)::integer
    INTO member_count
    FROM public.conversation_members cm
    WHERE cm.conversation_id = p_conversation_id;

    IF member_count >= 100 THEN
        RAISE EXCEPTION 'GROUP_LIMIT_EXCEEDED' USING ERRCODE = 'P0001';
    END IF;

    IF p_wrapped_keys IS NULL OR jsonb_typeof(p_wrapped_keys) <> 'array' THEN
        RAISE EXCEPTION 'INVALID_WRAPPED_KEYS' USING ERRCODE = 'P0001';
    END IF;

    FOR key_item IN SELECT * FROM jsonb_array_elements(p_wrapped_keys)
    LOOP
        IF (key_item->>'recipient_id')::uuid <> p_target_user_id THEN
            RAISE EXCEPTION 'INVALID_KEY_RECIPIENT' USING ERRCODE = '42501';
        END IF;

        item_epoch := (key_item->>'epoch')::integer;
        IF item_epoch IS NULL OR item_epoch < 1 OR item_epoch > conv_row.current_epoch THEN
            RAISE EXCEPTION 'INVALID_KEY_EPOCH' USING ERRCODE = 'P0001';
        END IF;

        IF item_epoch = ANY(seen_epochs) THEN
            RAISE EXCEPTION 'DUPLICATE_KEY_EPOCH' USING ERRCODE = 'P0001';
        END IF;

        IF COALESCE(key_item->>'ephemeral_pub_key_b64', '') = ''
           OR COALESCE(key_item->>'nonce_b64', '') = ''
           OR COALESCE(key_item->>'wrapped_key_b64', '') = ''
           OR COALESCE(key_item->>'signature_b64', '') = '' THEN
            RAISE EXCEPTION 'INVALID_WRAPPED_KEY_FIELDS' USING ERRCODE = 'P0001';
        END IF;

        seen_epochs := array_append(seen_epochs, item_epoch);
    END LOOP;

    IF COALESCE(array_length(seen_epochs, 1), 0) <> conv_row.current_epoch THEN
        RAISE EXCEPTION 'INCOMPLETE_EPOCH_COVERAGE' USING ERRCODE = 'P0001';
    END IF;

    FOR expected_epoch IN 1..conv_row.current_epoch
    LOOP
        IF NOT (expected_epoch = ANY(seen_epochs)) THEN
            RAISE EXCEPTION 'INCOMPLETE_EPOCH_COVERAGE' USING ERRCODE = 'P0001';
        END IF;
    END LOOP;

    INSERT INTO public.conversation_members (conversation_id, user_id, added_by)
    VALUES (p_conversation_id, p_target_user_id, caller_id);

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
            p_conversation_id,
            (key_item->>'epoch')::integer,
            p_target_user_id,
            caller_id,
            decode(key_item->>'ephemeral_pub_key_b64', 'base64'),
            decode(key_item->>'nonce_b64', 'base64'),
            decode(key_item->>'wrapped_key_b64', 'base64'),
            decode(key_item->>'signature_b64', 'base64')
        )
        ON CONFLICT (conversation_id, epoch, recipient_id) DO UPDATE SET
            distributor_id = EXCLUDED.distributor_id,
            ephemeral_pub_key = EXCLUDED.ephemeral_pub_key,
            nonce = EXCLUDED.nonce,
            wrapped_key = EXCLUDED.wrapped_key,
            signature = EXCLUDED.signature,
            created_at = now();
    END LOOP;
END;
$$;
