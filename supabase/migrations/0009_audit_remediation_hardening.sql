-- Migration 0009: Full-Repository Audit Remediation & Hardening
-- 1. Status-returning recovery RPCs (fetch_recovery_backup, complete_account_recovery)
--    so failed-attempt counters commit without exception rollback and expired lockouts reset.
-- 2. Atomic change_account_password RPC updating auth.users and profile_key_backups together.
-- 3. Direct-chat block enforcement helper & RLS policies (messages, chat-media, message_reactions).
-- 4. Atomic add_group_member_with_keys RPC enforcing full 1..=current_epoch key coverage.
-- 5. Updated conversation_members_select_member RLS policy for Realtime DELETE delivery.
-- 6. Composite pagination index idx_messages_conv_created_id on public.messages.

-- 1. Status-returning recovery RPCs (FR-001)
DROP FUNCTION IF EXISTS public.fetch_recovery_backup(text, text);
CREATE OR REPLACE FUNCTION public.fetch_recovery_backup(
    p_username text,
    p_recovery_auth_token text
)
RETURNS TABLE (
    status text,
    user_id uuid,
    recovery_wrapped_priv_keys bytea,
    recovery_kdf_salt bytea
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    target_id uuid;
    backup_row public.profile_key_backups%ROWTYPE;
    next_attempts integer;
BEGIN
    IF p_recovery_auth_token IS NULL OR char_length(p_recovery_auth_token) <> 64 THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid, NULL::bytea, NULL::bytea;
        RETURN;
    END IF;

    SELECT p.id
    INTO target_id
    FROM public.profiles p
    WHERE lower(p.username::text) = lower(trim(COALESCE(p_username, '')))
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid, NULL::bytea, NULL::bytea;
        RETURN;
    END IF;

    SELECT *
    INTO backup_row
    FROM public.profile_key_backups pkb
    WHERE pkb.id = target_id
    FOR UPDATE;

    IF NOT FOUND OR backup_row.recovery_auth_hash IS NULL OR backup_row.recovery_wrapped_priv_keys IS NULL THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid, NULL::bytea, NULL::bytea;
        RETURN;
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until > now() THEN
        RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, NULL::bytea, NULL::bytea;
        RETURN;
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until <= now() THEN
        UPDATE public.profile_key_backups
        SET recovery_failed_attempts = 0,
            recovery_locked_until = NULL
        WHERE id = target_id;
        backup_row.recovery_failed_attempts := 0;
        backup_row.recovery_locked_until := NULL;
    END IF;

    IF backup_row.recovery_auth_hash <> extensions.crypt(p_recovery_auth_token, backup_row.recovery_auth_hash) THEN
        next_attempts := backup_row.recovery_failed_attempts + 1;
        IF next_attempts >= 5 THEN
            UPDATE public.profile_key_backups
            SET recovery_failed_attempts = next_attempts,
                recovery_locked_until = now() + interval '15 minutes'
            WHERE id = target_id;
        ELSE
            UPDATE public.profile_key_backups
            SET recovery_failed_attempts = next_attempts
            WHERE id = target_id;
        END IF;
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid, NULL::bytea, NULL::bytea;
        RETURN;
    END IF;

    RETURN QUERY
    SELECT 'ok'::text, target_id, backup_row.recovery_wrapped_priv_keys, backup_row.recovery_kdf_salt;
END;
$$;

REVOKE ALL ON FUNCTION public.fetch_recovery_backup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fetch_recovery_backup(text, text) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.complete_account_recovery(text, text, text, bytea, bytea);
CREATE OR REPLACE FUNCTION public.complete_account_recovery(
    p_username text,
    p_recovery_auth_token text,
    p_new_auth_password text,
    p_new_wrapped_priv_keys bytea,
    p_new_kdf_salt bytea
)
RETURNS TABLE (
    status text,
    user_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
    target_id uuid;
    backup_row public.profile_key_backups%ROWTYPE;
    next_attempts integer;
BEGIN
    IF p_new_auth_password IS NULL OR char_length(p_new_auth_password) <> 64 THEN
        RAISE EXCEPTION 'INVALID_PASSWORD' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_wrapped_priv_keys IS NULL OR octet_length(p_new_wrapped_priv_keys) <> 92 THEN
        RAISE EXCEPTION 'INVALID_KEY_BACKUP' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_kdf_salt IS NULL OR octet_length(p_new_kdf_salt) <> 16 THEN
        RAISE EXCEPTION 'INVALID_KDF_SALT' USING ERRCODE = 'P0001';
    END IF;

    IF p_recovery_auth_token IS NULL OR char_length(p_recovery_auth_token) <> 64 THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid;
        RETURN;
    END IF;

    SELECT p.id
    INTO target_id
    FROM public.profiles p
    WHERE lower(p.username::text) = lower(trim(COALESCE(p_username, '')))
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid;
        RETURN;
    END IF;

    SELECT *
    INTO backup_row
    FROM public.profile_key_backups pkb
    WHERE pkb.id = target_id
    FOR UPDATE;

    IF NOT FOUND OR backup_row.recovery_auth_hash IS NULL OR backup_row.recovery_wrapped_priv_keys IS NULL THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid;
        RETURN;
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until > now() THEN
        RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid;
        RETURN;
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until <= now() THEN
        UPDATE public.profile_key_backups
        SET recovery_failed_attempts = 0,
            recovery_locked_until = NULL
        WHERE id = target_id;
        backup_row.recovery_failed_attempts := 0;
        backup_row.recovery_locked_until := NULL;
    END IF;

    IF backup_row.recovery_auth_hash <> extensions.crypt(p_recovery_auth_token, backup_row.recovery_auth_hash) THEN
        next_attempts := backup_row.recovery_failed_attempts + 1;
        IF next_attempts >= 5 THEN
            UPDATE public.profile_key_backups
            SET recovery_failed_attempts = next_attempts,
                recovery_locked_until = now() + interval '15 minutes'
            WHERE id = target_id;
        ELSE
            UPDATE public.profile_key_backups
            SET recovery_failed_attempts = next_attempts
            WHERE id = target_id;
        END IF;
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid;
        RETURN;
    END IF;

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_new_auth_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = target_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT 'invalid_key'::text, NULL::uuid;
        RETURN;
    END IF;

    UPDATE public.profile_key_backups
    SET wrapped_priv_keys = p_new_wrapped_priv_keys,
        kdf_salt = p_new_kdf_salt,
        recovery_failed_attempts = 0,
        recovery_locked_until = NULL,
        updated_at = now()
    WHERE id = target_id;

    RETURN QUERY SELECT 'ok'::text, target_id;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_account_recovery(text, text, text, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_account_recovery(text, text, text, bytea, bytea) TO anon, authenticated;

-- 2. Atomic password change RPC (FR-002)
CREATE OR REPLACE FUNCTION public.change_account_password(
    p_current_auth_password text,
    p_new_auth_password text,
    p_new_wrapped_priv_keys bytea,
    p_new_kdf_salt bytea
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
    caller_id uuid := auth.uid();
    current_hash text;
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_current_auth_password IS NULL OR char_length(p_current_auth_password) <> 64 THEN
        RAISE EXCEPTION 'INVALID_CURRENT_PASSWORD' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_auth_password IS NULL OR char_length(p_new_auth_password) <> 64 THEN
        RAISE EXCEPTION 'INVALID_NEW_PASSWORD' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_wrapped_priv_keys IS NULL OR octet_length(p_new_wrapped_priv_keys) <> 92 THEN
        RAISE EXCEPTION 'INVALID_KEY_BACKUP' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_kdf_salt IS NULL OR octet_length(p_new_kdf_salt) <> 16 THEN
        RAISE EXCEPTION 'INVALID_KDF_SALT' USING ERRCODE = 'P0001';
    END IF;

    SELECT u.encrypted_password
    INTO current_hash
    FROM auth.users u
    WHERE u.id = caller_id
    FOR UPDATE;

    IF NOT FOUND OR current_hash IS NULL OR current_hash <> extensions.crypt(p_current_auth_password, current_hash) THEN
        RAISE EXCEPTION 'INVALID_CREDENTIALS' USING ERRCODE = '42501';
    END IF;

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_new_auth_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = caller_id;

    UPDATE public.profile_key_backups
    SET wrapped_priv_keys = p_new_wrapped_priv_keys,
        kdf_salt = p_new_kdf_salt,
        updated_at = now()
    WHERE id = caller_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'KEY_BACKUP_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.change_account_password(text, text, bytea, bytea) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_account_password(text, text, bytea, bytea) TO authenticated;

-- 3. Direct-chat block enforcement helper & RLS policies (FR-003)
CREATE OR REPLACE FUNCTION public.is_direct_conversation_blocked(conv_id uuid, uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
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
$$;

REVOKE ALL ON FUNCTION public.is_direct_conversation_blocked(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_direct_conversation_blocked(uuid, uuid) TO authenticated;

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
    );

DROP POLICY IF EXISTS chat_media_insert_member ON storage.objects;
CREATE POLICY chat_media_insert_member ON storage.objects
    FOR INSERT WITH CHECK (
        bucket_id = 'chat-media'
        AND public.is_conversation_member(((storage.foldername(name))[1])::uuid, auth.uid())
        AND NOT public.is_direct_conversation_blocked(((storage.foldername(name))[1])::uuid, auth.uid())
    );

DROP POLICY IF EXISTS message_reactions_insert_own ON public.message_reactions;
CREATE POLICY message_reactions_insert_own ON public.message_reactions
    FOR INSERT
    WITH CHECK (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.needs_rekey = true
        )
        AND EXISTS (
            SELECT 1
            FROM public.messages m
            WHERE m.id = message_id
              AND m.conversation_id = message_reactions.conversation_id
              AND NOT m.is_removed
        )
        AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())
    );

DROP POLICY IF EXISTS message_reactions_update_own ON public.message_reactions;
CREATE POLICY message_reactions_update_own ON public.message_reactions
    FOR UPDATE
    USING (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
    )
    WITH CHECK (
        user_id = auth.uid()
        AND public.is_conversation_member(conversation_id, auth.uid())
        AND NOT EXISTS (
            SELECT 1
            FROM public.conversations c
            WHERE c.id = conversation_id
              AND c.needs_rekey = true
        )
        AND EXISTS (
            SELECT 1
            FROM public.messages m
            WHERE m.id = message_id
              AND m.conversation_id = message_reactions.conversation_id
              AND NOT m.is_removed
        )
        AND NOT public.is_direct_conversation_blocked(conversation_id, auth.uid())
    );

-- 4. Atomic group member add RPC (FR-005)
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
        );
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.add_group_member_with_keys(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_group_member_with_keys(uuid, uuid, jsonb) TO authenticated;

-- 5. Realtime group removal RLS fix (FR-006)
DROP POLICY IF EXISTS conversation_members_select_member ON public.conversation_members;
CREATE POLICY conversation_members_select_member ON public.conversation_members
    FOR SELECT USING (
        user_id = auth.uid()
        OR public.is_conversation_member(conversation_id, auth.uid())
    );

-- 6. Composite pagination index (FR-008)
CREATE INDEX IF NOT EXISTS idx_messages_conv_created_id
    ON public.messages (conversation_id, created_at DESC, id DESC);
