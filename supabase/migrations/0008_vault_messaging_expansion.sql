-- Migration 0008: Vault Messaging Expansion & Desktop Security Suite
-- Builds on 0007_audit_remediation.sql (contact_requests, blocked_users, contact RPCs).
-- 1. Add cancel_contact_request RPC and blocked_users Realtime publication
-- 2. Extend public.profile_key_backups with offline recovery key columns
-- 3. Add SECURITY DEFINER recovery RPCs (set_recovery_key_backup, get_recovery_key_status,
--    fetch_recovery_backup, complete_account_recovery) with 5-attempt / 15-min lockout

-- 1. Cancel outgoing contact request RPC
CREATE OR REPLACE FUNCTION public.cancel_contact_request(p_recipient_id uuid)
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

    DELETE FROM public.contact_requests
    WHERE requester_id = caller_id
      AND recipient_id = p_recipient_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'REQUEST_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_contact_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_contact_request(uuid) TO authenticated;

-- Idempotently add blocked_users to supabase_realtime publication
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1
            FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime'
              AND schemaname = 'public'
              AND tablename = 'blocked_users'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.blocked_users;
        END IF;
    END IF;
END;
$$;

-- 2. Profile key backups: offline recovery columns
ALTER TABLE public.profile_key_backups
    ADD COLUMN IF NOT EXISTS recovery_wrapped_priv_keys bytea NULL,
    ADD COLUMN IF NOT EXISTS recovery_kdf_salt bytea NULL,
    ADD COLUMN IF NOT EXISTS recovery_auth_hash text NULL,
    ADD COLUMN IF NOT EXISTS recovery_updated_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS recovery_failed_attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS recovery_locked_until timestamptz NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'profile_key_backups_recovery_wrapped_len'
          AND conrelid = 'public.profile_key_backups'::regclass
    ) THEN
        ALTER TABLE public.profile_key_backups
            ADD CONSTRAINT profile_key_backups_recovery_wrapped_len
            CHECK (recovery_wrapped_priv_keys IS NULL OR octet_length(recovery_wrapped_priv_keys) = 92);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'profile_key_backups_recovery_salt_len'
          AND conrelid = 'public.profile_key_backups'::regclass
    ) THEN
        ALTER TABLE public.profile_key_backups
            ADD CONSTRAINT profile_key_backups_recovery_salt_len
            CHECK (recovery_kdf_salt IS NULL OR octet_length(recovery_kdf_salt) = 16);
    END IF;
END;
$$;

-- 3. Offline Recovery RPCs
CREATE OR REPLACE FUNCTION public.set_recovery_key_backup(
    p_recovery_wrapped_priv_keys bytea,
    p_recovery_kdf_salt bytea,
    p_recovery_auth_token text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    caller_id uuid := auth.uid();
    now_ts timestamptz := now();
BEGIN
    IF caller_id IS NULL THEN
        RAISE EXCEPTION 'NOT_AUTHENTICATED' USING ERRCODE = '28000';
    END IF;

    IF p_recovery_wrapped_priv_keys IS NULL OR octet_length(p_recovery_wrapped_priv_keys) <> 92 THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_BACKUP' USING ERRCODE = 'P0001';
    END IF;

    IF p_recovery_kdf_salt IS NULL OR octet_length(p_recovery_kdf_salt) <> 16 THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_SALT' USING ERRCODE = 'P0001';
    END IF;

    IF p_recovery_auth_token IS NULL OR char_length(p_recovery_auth_token) <> 64 THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_TOKEN' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.profile_key_backups
    SET recovery_wrapped_priv_keys = p_recovery_wrapped_priv_keys,
        recovery_kdf_salt = p_recovery_kdf_salt,
        recovery_auth_hash = extensions.crypt(p_recovery_auth_token, extensions.gen_salt('bf', 10)),
        recovery_updated_at = now_ts,
        recovery_failed_attempts = 0,
        recovery_locked_until = NULL
    WHERE id = caller_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'KEY_BACKUP_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    RETURN now_ts;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_recovery_key_status()
RETURNS TABLE (
    has_recovery_key boolean,
    updated_at timestamptz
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
        (pkb.recovery_auth_hash IS NOT NULL AND pkb.recovery_wrapped_priv_keys IS NOT NULL) AS has_recovery_key,
        pkb.recovery_updated_at AS updated_at
    FROM public.profile_key_backups pkb
    WHERE pkb.id = caller_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.fetch_recovery_backup(
    p_username text,
    p_recovery_auth_token text
)
RETURNS TABLE (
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
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    SELECT p.id
    INTO target_id
    FROM public.profiles p
    WHERE lower(p.username::text) = lower(trim(COALESCE(p_username, '')))
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    SELECT *
    INTO backup_row
    FROM public.profile_key_backups pkb
    WHERE pkb.id = target_id
    FOR UPDATE;

    IF NOT FOUND OR backup_row.recovery_auth_hash IS NULL OR backup_row.recovery_wrapped_priv_keys IS NULL THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until > now() THEN
        RAISE EXCEPTION 'RECOVERY_RATE_LIMITED' USING ERRCODE = '42501';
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
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT target_id, backup_row.recovery_wrapped_priv_keys, backup_row.recovery_kdf_salt;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_account_recovery(
    p_username text,
    p_recovery_auth_token text,
    p_new_auth_password text,
    p_new_wrapped_priv_keys bytea,
    p_new_kdf_salt bytea
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
    target_id uuid;
    backup_row public.profile_key_backups%ROWTYPE;
    next_attempts integer;
BEGIN
    IF p_recovery_auth_token IS NULL OR char_length(p_recovery_auth_token) <> 64 THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    IF p_new_auth_password IS NULL OR char_length(p_new_auth_password) <> 64 THEN
        RAISE EXCEPTION 'INVALID_PASSWORD' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_wrapped_priv_keys IS NULL OR octet_length(p_new_wrapped_priv_keys) <> 92 THEN
        RAISE EXCEPTION 'INVALID_KEY_BACKUP' USING ERRCODE = 'P0001';
    END IF;

    IF p_new_kdf_salt IS NULL OR octet_length(p_new_kdf_salt) <> 16 THEN
        RAISE EXCEPTION 'INVALID_KDF_SALT' USING ERRCODE = 'P0001';
    END IF;

    SELECT p.id
    INTO target_id
    FROM public.profiles p
    WHERE lower(p.username::text) = lower(trim(COALESCE(p_username, '')))
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    SELECT *
    INTO backup_row
    FROM public.profile_key_backups pkb
    WHERE pkb.id = target_id
    FOR UPDATE;

    IF NOT FOUND OR backup_row.recovery_auth_hash IS NULL OR backup_row.recovery_wrapped_priv_keys IS NULL THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    IF backup_row.recovery_locked_until IS NOT NULL AND backup_row.recovery_locked_until > now() THEN
        RAISE EXCEPTION 'RECOVERY_RATE_LIMITED' USING ERRCODE = '42501';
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
        RAISE EXCEPTION 'INVALID_RECOVERY_KEY' USING ERRCODE = '42501';
    END IF;

    UPDATE auth.users
    SET encrypted_password = extensions.crypt(p_new_auth_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = target_id;

    UPDATE public.profile_key_backups
    SET wrapped_priv_keys = p_new_wrapped_priv_keys,
        kdf_salt = p_new_kdf_salt,
        recovery_failed_attempts = 0,
        recovery_locked_until = NULL,
        updated_at = now()
    WHERE id = target_id;

    RETURN target_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_recovery_key_backup(bytea, bytea, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_recovery_key_backup(bytea, bytea, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_recovery_key_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recovery_key_status() TO authenticated;

REVOKE ALL ON FUNCTION public.fetch_recovery_backup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fetch_recovery_backup(text, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.complete_account_recovery(text, text, text, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_account_recovery(text, text, text, bytea, bytea) TO anon, authenticated;
