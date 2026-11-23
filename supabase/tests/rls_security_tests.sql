-- Adversarial Live PostgreSQL RLS & RPC Security Test Suite (FR-001, FR-002, FR-003, FR-005, FR-006, FR-014)
-- Executed inside a rolled-back transaction via scripts/test-rls.ps1

BEGIN;

DO $$
DECLARE
    alice_id uuid := '11111111-1111-4111-8111-111111111111';
    bob_id   uuid := '22222222-2222-4222-8222-222222222222';
    eve_id   uuid := '33333333-3333-4333-8333-333333333333';
    group_id uuid := '44444444-4444-4444-8444-444444444444';
    dm_id    uuid := '55555555-5555-4555-8555-555555555555';
    eve_dm   uuid := '66666666-6666-4666-8666-666666666666';
    cnt integer;
    updated_conv public.conversations%ROWTYPE;
    unread_val integer;
    dummy_key bytea := decode(repeat('11', 32), 'hex');
    dummy_salt bytea := decode(repeat('22', 16), 'hex');
    dummy_wrapped bytea := decode(repeat('33', 92), 'hex');
BEGIN
    -- Seed auth.users + profiles + profile_key_backups
    INSERT INTO auth.users (id, email)
    VALUES
        (alice_id, 'alice_rls@example.test'),
        (bob_id,   'bob_rls@example.test'),
        (eve_id,   'eve_rls@example.test')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.profiles (id, username, display_name, public_enc_key, public_sign_key)
    VALUES
        (alice_id, 'alice_rls', 'Alice', dummy_key, dummy_key),
        (bob_id,   'bob_rls',   'Bob',   dummy_key, dummy_key),
        (eve_id,   'eve_rls',   'Eve',   dummy_key, dummy_key);

    INSERT INTO public.profile_key_backups (id, wrapped_priv_keys, kdf_salt)
    VALUES
        (alice_id, dummy_wrapped, dummy_salt),
        (bob_id,   dummy_wrapped, dummy_salt),
        (eve_id,   dummy_wrapped, dummy_salt);

    -- FR-001: Bob cannot read Alice's profile_key_backups, but reads his own
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', bob_id::text, 'role', 'authenticated')::text, true);

    SELECT count(*) INTO cnt FROM public.profile_key_backups WHERE id = alice_id;
    IF cnt <> 0 THEN
        RAISE EXCEPTION 'FR-001 FAILED: Bob read Alice profile_key_backups row';
    END IF;
    SELECT count(*) INTO cnt FROM public.profile_key_backups WHERE id = bob_id;
    IF cnt <> 1 THEN
        RAISE EXCEPTION 'FR-001 FAILED: Bob could not read own profile_key_backups row';
    END IF;

    -- Mutual contacts: Alice <-> Bob, Alice <-> Eve
    PERFORM set_config('request.jwt.claims', json_build_object('sub', alice_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.add_mutual_contact('bob_rls');
    PERFORM public.add_mutual_contact('eve_rls');

    -- Create Group (Alice host, Bob member)
    PERFORM public.create_conversation_with_keys(
        group_id,
        true,
        'RLS Group',
        NULL,
        ARRAY[alice_id, bob_id],
        jsonb_build_array(
            jsonb_build_object('recipient_id', alice_id, 'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64')),
            jsonb_build_object('recipient_id', bob_id,   'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64'))
        )
    );

    -- FR-002: Outsider Eve cannot leave Group
    PERFORM set_config('request.jwt.claims', json_build_object('sub', eve_id::text, 'role', 'authenticated')::text, true);
    BEGIN
        PERFORM public.remove_or_leave_group_member(group_id, eve_id, NULL, '[]'::jsonb);
        RAISE EXCEPTION 'FR-002 FAILED: Outsider leave should raise NOT_A_MEMBER';
    EXCEPTION WHEN SQLSTATE '42501' THEN
        -- Expected
    END;

    -- FR-003: Non-host Bob cannot directly UPDATE conversations, but CAN rename via RPC
    PERFORM set_config('request.jwt.claims', json_build_object('sub', bob_id::text, 'role', 'authenticated')::text, true);
    BEGIN
        UPDATE public.conversations SET host_id = bob_id, current_epoch = 1 WHERE id = group_id;
        IF FOUND THEN
            RAISE EXCEPTION 'FR-003 FAILED: Bob updated conversations directly';
        END IF;
    EXCEPTION WHEN insufficient_privilege THEN
        -- Expected
    END;

    updated_conv := public.rename_group_conversation(group_id, 'Renamed Group');
    IF updated_conv.name <> 'Renamed Group' OR updated_conv.host_id <> alice_id THEN
        RAISE EXCEPTION 'FR-003 FAILED: rename_group_conversation mutated unexpected fields';
    END IF;

    -- FR-005: Bob self-leaves -> needs_rekey = true, messages blocked until Alice rotates epoch
    PERFORM public.remove_or_leave_group_member(group_id, bob_id, NULL, '[]'::jsonb);

    PERFORM set_config('request.jwt.claims', json_build_object('sub', alice_id::text, 'role', 'authenticated')::text, true);
    BEGIN
        INSERT INTO public.messages (id, conversation_id, sender_id, epoch, nonce, ciphertext, signature)
        VALUES (gen_random_uuid(), group_id, alice_id, 1, decode(repeat('44', 12), 'hex'), '\x01'::bytea, decode(repeat('66', 64), 'hex'));
        RAISE EXCEPTION 'FR-005 FAILED: Send succeeded while needs_rekey = true';
    EXCEPTION WHEN SQLSTATE '42501' THEN
        -- Expected RLS violation
    END;

    -- Reject non-member Bob inside rotate_group_epoch_key
    BEGIN
        PERFORM public.rotate_group_epoch_key(
            group_id,
            1,
            jsonb_build_array(
                jsonb_build_object('recipient_id', bob_id, 'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64'))
            )
        );
        RAISE EXCEPTION 'FR-002/005 FAILED: rotate_group_epoch_key accepted non-member recipient';
    EXCEPTION WHEN SQLSTATE '42501' THEN
        -- Expected
    END;

    -- Valid rotation by Alice for remaining member Alice
    updated_conv := public.rotate_group_epoch_key(
        group_id,
        1,
        jsonb_build_array(
            jsonb_build_object('recipient_id', alice_id, 'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64'))
        )
    );
    IF updated_conv.current_epoch <> 2 OR updated_conv.needs_rekey THEN
        RAISE EXCEPTION 'FR-005 FAILED: rotate_group_epoch_key did not advance epoch and clear needs_rekey';
    END IF;

    -- FR-006: Eve passes Bob:Alice forged direct_pair_key; server ignores it and computes canonical Eve:Alice
    PERFORM set_config('request.jwt.claims', json_build_object('sub', eve_id::text, 'role', 'authenticated')::text, true);
    updated_conv := public.create_conversation_with_keys(
        eve_dm,
        false,
        NULL,
        LEAST(alice_id::text, bob_id::text) || ':' || GREATEST(alice_id::text, bob_id::text),
        ARRAY[eve_id, alice_id],
        jsonb_build_array(
            jsonb_build_object('recipient_id', eve_id,   'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64')),
            jsonb_build_object('recipient_id', alice_id, 'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64'))
        )
    );
    IF updated_conv.direct_pair_key <> (LEAST(alice_id::text, eve_id::text) || ':' || GREATEST(alice_id::text, eve_id::text)) THEN
        RAISE EXCEPTION 'FR-006 FAILED: forged direct_pair_key was not overridden';
    END IF;

    -- FR-014: >1,500 message_reads in a DM still yields exact get_unread_counts()
    PERFORM set_config('request.jwt.claims', json_build_object('sub', alice_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.create_conversation_with_keys(
        dm_id,
        false,
        NULL,
        NULL,
        ARRAY[alice_id, bob_id],
        jsonb_build_array(
            jsonb_build_object('recipient_id', alice_id, 'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64')),
            jsonb_build_object('recipient_id', bob_id,   'ephemeral_pub_key_b64', encode(dummy_key, 'base64'), 'nonce_b64', encode(decode(repeat('44', 12), 'hex'), 'base64'), 'wrapped_key_b64', encode(decode(repeat('55', 48), 'hex'), 'base64'), 'signature_b64', encode(decode(repeat('66', 64), 'hex'), 'base64'))
        )
    );

    WITH inserted AS (
        INSERT INTO public.messages (id, conversation_id, sender_id, epoch, nonce, ciphertext, signature)
        SELECT gen_random_uuid(), dm_id, alice_id, 1, decode(repeat('44', 12), 'hex'), '\x01'::bytea, decode(repeat('66', 64), 'hex')
        FROM generate_series(1, 1505)
        RETURNING id
    )
    INSERT INTO public.message_reads (conversation_id, message_id, user_id)
    SELECT dm_id, id, bob_id FROM inserted;

    -- Add 1 unread message from Alice to Bob
    INSERT INTO public.messages (id, conversation_id, sender_id, epoch, nonce, ciphertext, signature)
    VALUES (gen_random_uuid(), dm_id, alice_id, 1, decode(repeat('44', 12), 'hex'), '\x01'::bytea, decode(repeat('66', 64), 'hex'));

    PERFORM set_config('request.jwt.claims', json_build_object('sub', bob_id::text, 'role', 'authenticated')::text, true);
    SELECT u.unread_count INTO unread_val FROM public.get_unread_counts() u WHERE u.conversation_id = dm_id;
    IF unread_val <> 1 THEN
        RAISE EXCEPTION 'FR-014 FAILED: expected unread_count = 1 after 1505 reads, got %', unread_val;
    END IF;
END;
$$;

ROLLBACK;
