use base64::{engine::general_purpose::STANDARD as B64, Engine};
use private_talk_lib::commands::auth::{auth_register_core, RegisterArgs};
use private_talk_lib::commands::AppState;
use private_talk_lib::crypto::aead::{
    decrypt_media_attachment, encrypt_and_sign_message, encrypt_media_attachment,
    verify_and_decrypt_message, AttachmentMetadata, DecryptionStatus, EncryptedMessageEnvelope,
};
use private_talk_lib::crypto::keys::{
    compute_channel_fingerprint, compute_identity_fingerprint, generate_epoch_key,
    IdentityKeyPair,
};
use private_talk_lib::handle_media_protocol;
use private_talk_lib::platform::taskbar::{format_badge_label, render_unread_badge_bgra};
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;
use uuid::Uuid;
use zeroize::Zeroizing;

#[test]
fn tampered_ciphertext_nonce_signature_and_wrong_epoch_fail_closed() {
    let sender = IdentityKeyPair::generate();
    let attacker = IdentityKeyPair::generate();
    let conv_id = Uuid::new_v4();
    let msg_id = Uuid::new_v4();
    let epoch_key = generate_epoch_key();
    let wrong_epoch_key = generate_epoch_key();

    let envelope = EncryptedMessageEnvelope {
        text: Some("Confidential roadmap update".to_string()),
        attachment: None,
        reply_to_message_id: None,
        reply_quote_text: None,
        reply_to_expires_at: None,
        is_forwarded: false,
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: None,
    };

    let enc = encrypt_and_sign_message(
        conv_id,
        msg_id,
        1,
        &epoch_key,
        &sender.ed25519_private,
        &envelope,
    )
    .expect("encrypt message");

    // Valid decrypt works
    let ok = verify_and_decrypt_message(
        conv_id,
        msg_id,
        1,
        &epoch_key,
        &sender.ed25519_public,
        &enc.nonce,
        &enc.ciphertext,
        &enc.signature,
    )
    .expect("valid decrypt");
    assert_eq!(ok, envelope);

    // 1. Tampered ciphertext byte -> VerificationFailed
    let mut bad_ct = enc.ciphertext.clone();
    bad_ct[0] ^= 0x40;
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &epoch_key,
            &sender.ed25519_public,
            &enc.nonce,
            &bad_ct,
            &enc.signature,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );

    // 2. Tampered 12-byte nonce -> VerificationFailed
    let mut bad_nonce = enc.nonce;
    bad_nonce[5] ^= 0x01;
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &epoch_key,
            &sender.ed25519_public,
            &bad_nonce,
            &enc.ciphertext,
            &enc.signature,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );

    // 3. Forged / wrong sender Ed25519 signature -> VerificationFailed
    let mut bad_sig = enc.signature;
    bad_sig[10] ^= 0x80;
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &epoch_key,
            &sender.ed25519_public,
            &enc.nonce,
            &enc.ciphertext,
            &bad_sig,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &epoch_key,
            &attacker.ed25519_public,
            &enc.nonce,
            &enc.ciphertext,
            &enc.signature,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );

    // 4. Wrong epoch key -> VerificationFailed
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &wrong_epoch_key,
            &sender.ed25519_public,
            &enc.nonce,
            &enc.ciphertext,
            &enc.signature,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );
}

#[test]
fn corrupted_media_hash_and_ciphertext_fail_closed() {
    let conv_id = Uuid::new_v4();
    let msg_id = Uuid::new_v4();
    let epoch_key = generate_epoch_key();
    let media_bytes = b"\x89PNG\r\n\x1a\nfake-image-payload";

    let enc = encrypt_media_attachment(conv_id, msg_id, 1, &epoch_key, media_bytes)
        .expect("encrypt media");

    let meta = AttachmentMetadata {
        mime_type: "image/png".to_string(),
        file_name: "photo.png".to_string(),
        size_bytes: media_bytes.len() as u64,
        media_nonce: B64.encode(enc.media_nonce),
        media_sha256: B64.encode(enc.media_sha256),
        is_spoiler: false,
        width: None,
        height: None,
    };

    let dec = decrypt_media_attachment(conv_id, msg_id, 1, &epoch_key, &meta, &enc.ciphertext)
        .expect("decrypt media");
    assert_eq!(&*dec, media_bytes);

    // Corrupt SHA-256 metadata
    let mut bad_meta = meta.clone();
    bad_meta.media_sha256 = B64.encode([0u8; 32]);
    assert_eq!(
        decrypt_media_attachment(conv_id, msg_id, 1, &epoch_key, &bad_meta, &enc.ciphertext)
            .err(),
        Some(DecryptionStatus::VerificationFailed)
    );

    // Corrupt ciphertext
    let mut bad_ct = enc.ciphertext.clone();
    bad_ct[0] ^= 0x01;
    assert_eq!(
        decrypt_media_attachment(conv_id, msg_id, 1, &epoch_key, &meta, &bad_ct).err(),
        Some(DecryptionStatus::VerificationFailed)
    );
}

#[tokio::test]
async fn media_protocol_blocks_unauthenticated_and_evicted_requests_and_badge_renders() {
    let dir = tempdir().expect("tempdir");
    let state = AppState::new_for_test(dir.path().join("s.dpapi"), SupabaseClient::new_local());
    let cid = Uuid::new_v4();
    let mid = Uuid::new_v4();

    // Unauthenticated request rejected with 403
    state
        .media_cache
        .insert(cid, mid, "image/png".into(), Zeroizing::new(vec![1, 2, 3]));
    let unauth_resp = handle_media_protocol(&state, &format!("/{cid}/{mid}"));
    assert_eq!(unauth_resp.status().as_u16(), 403);

    // Authenticate
    auth_register_core(
        &state,
        RegisterArgs {
            username: "media_tester".into(),
            password: "strong-password-1".into(),
            display_name: "Media Tester".into(),
        },
    )
    .await
    .expect("register");

    // Register clears prior pre-session caches; re-insert for authenticated 200 check
    assert_eq!(handle_media_protocol(&state, &format!("/{cid}/{mid}")).status().as_u16(), 404);
    state
        .media_cache
        .insert(cid, mid, "image/png".into(), Zeroizing::new(vec![1, 2, 3]));
    let ok_resp = handle_media_protocol(&state, &format!("/{cid}/{mid}"));
    assert_eq!(ok_resp.status().as_u16(), 200);
    assert_eq!(ok_resp.body(), &vec![1u8, 2, 3]);

    // Remove from cache -> 404
    state.media_cache.remove(cid, mid);
    let gone_resp = handle_media_protocol(&state, &format!("/{cid}/{mid}"));
    assert_eq!(gone_resp.status().as_u16(), 404);

    // Taskbar unread badge formatting & RGBA pixel buffer assertions
    assert_eq!(format_badge_label(0), None);
    assert_eq!(format_badge_label(3), Some("3".to_string()));
    assert_eq!(format_badge_label(142), Some("99+".to_string()));
    assert!(render_unread_badge_bgra(0).is_none());

    for (count, min_white_pixels) in [(1u32, 30usize), (12, 50), (142, 45)] {
        let buf = render_unread_badge_bgra(count).expect("badge pixels");
        assert_eq!(buf.len(), 32 * 32 * 4);
        // Corners remain transparent
        assert_eq!(buf[3], 0);
        // Count centered pure-white digit pixels inside circle
        let mut white_count = 0usize;
        for y in 4..28usize {
            for x in 3..29usize {
                let idx = (y * 32 + x) * 4;
                if buf[idx] == 255
                    && buf[idx + 1] == 255
                    && buf[idx + 2] == 255
                    && buf[idx + 3] == 255
                {
                    white_count += 1;
                }
            }
        }
        assert!(
            white_count >= min_white_pixels,
            "expected >= {min_white_pixels} centered white digit pixels for count={count}, got {white_count}"
        );
    }

    #[cfg(windows)]
    {
        for count in [1u32, 12, 142] {
            let buf = render_unread_badge_bgra(count).expect("badge pixels");
            for _ in 0..20 {
                let icon = private_talk_lib::platform::taskbar::create_badge_hicon(&buf)
                    .expect("create_badge_hicon should succeed");
                assert!(!icon.0.is_invalid());
            }
        }
    }
}

#[test]
fn reply_envelope_roundtrip_backward_compat_and_tamper_fail_closed() {
    let sender = IdentityKeyPair::generate();
    let conv_id = Uuid::new_v4();
    let msg_id = Uuid::new_v4();
    let parent_id = Uuid::new_v4();
    let epoch_key = generate_epoch_key();

    // 1. Roundtrip with reply_to_message_id: Some(parent_id)
    let envelope = EncryptedMessageEnvelope {
        text: Some("Replying with verified parent".to_string()),
        attachment: None,
        reply_to_message_id: Some(parent_id),
        reply_quote_text: None,
        reply_to_expires_at: None,
        is_forwarded: false,
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: None,
    };
    let enc = encrypt_and_sign_message(
        conv_id,
        msg_id,
        1,
        &epoch_key,
        &sender.ed25519_private,
        &envelope,
    )
    .expect("encrypt reply envelope");

    let dec = verify_and_decrypt_message(
        conv_id,
        msg_id,
        1,
        &epoch_key,
        &sender.ed25519_public,
        &enc.nonce,
        &enc.ciphertext,
        &enc.signature,
    )
    .expect("decrypt reply envelope");
    assert_eq!(dec.reply_to_message_id, Some(parent_id));

    // 2. Tampered ciphertext containing reply_to_message_id fails closed
    let mut bad_ct = enc.ciphertext.clone();
    let last = bad_ct.len() - 1;
    bad_ct[last] ^= 0x55;
    assert_eq!(
        verify_and_decrypt_message(
            conv_id,
            msg_id,
            1,
            &epoch_key,
            &sender.ed25519_public,
            &enc.nonce,
            &bad_ct,
            &enc.signature,
        ),
        Err(DecryptionStatus::VerificationFailed)
    );

    // 3. Backward compatibility when reply_to_message_id is omitted in JSON
    let legacy_json = br#"{"text":"Legacy message","attachment":null}"#;
    let parsed: EncryptedMessageEnvelope =
        serde_json::from_slice(legacy_json).expect("deserialize legacy envelope");
    assert_eq!(parsed.reply_to_message_id, None);
    assert_eq!(parsed.text.as_deref(), Some("Legacy message"));
}

#[test]
fn authentic_identity_and_channel_fingerprints_are_deterministic_and_key_sensitive() {
    let fp_pattern = |fp: &str| {
        let parts: Vec<&str> = fp.split(" • ").collect();
        parts.len() == 4
            && parts
                .iter()
                .all(|p| p.len() == 4 && p.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F')))
    };

    let k1 = IdentityKeyPair::generate();
    let k2 = IdentityKeyPair::generate();
    let id1 = compute_identity_fingerprint(&k1.x25519_public, &k1.ed25519_public);
    let id1_repeat = compute_identity_fingerprint(&k1.x25519_public, &k1.ed25519_public);
    let id2 = compute_identity_fingerprint(&k2.x25519_public, &k2.ed25519_public);
    let id_swapped = compute_identity_fingerprint(&k1.x25519_public, &k2.ed25519_public);

    assert_eq!(id1, id1_repeat);
    assert!(fp_pattern(&id1), "unexpected identity fingerprint format: {id1}");
    assert_ne!(id1, id2);
    assert_ne!(id1, id_swapped);

    let cid = Uuid::new_v4();
    let cid2 = Uuid::new_v4();
    let ep1 = generate_epoch_key();
    let ep2 = generate_epoch_key();

    let ch1 = compute_channel_fingerprint(cid, 1, &ep1);
    let ch1_repeat = compute_channel_fingerprint(cid, 1, &ep1);
    let ch_epoch2 = compute_channel_fingerprint(cid, 2, &ep1);
    let ch_key2 = compute_channel_fingerprint(cid, 1, &ep2);
    let ch_other_conv = compute_channel_fingerprint(cid2, 1, &ep1);

    assert_eq!(ch1, ch1_repeat);
    assert!(fp_pattern(&ch1), "unexpected channel fingerprint format: {ch1}");
    assert_ne!(ch1, ch_epoch2);
    assert_ne!(ch1, ch_key2);
    assert_ne!(ch1, ch_other_conv);
}

#[test]
fn group_epoch_key_wrap_and_unwrap_reject_all_zero_and_low_order_x25519_keys() {
    use ed25519_dalek::{Signer, SigningKey};
    use private_talk_lib::crypto::keys::{
        unwrap_epoch_key_for_recipient, wrap_epoch_key_for_recipient, WrappedEpochKeyBundle,
    };
    use private_talk_lib::crypto::CryptoError;

    let distributor = IdentityKeyPair::generate();
    let recipient = IdentityKeyPair::generate();
    let distributor_id = Uuid::new_v4();
    let recipient_id = Uuid::new_v4();
    let conv_id = Uuid::new_v4();
    let epoch = 1i32;
    let epoch_key = generate_epoch_key();

    // All-zero and RFC 7748 low-order X25519 points
    let low_order_points: [[u8; 32]; 3] = [
        [0u8; 32],
        {
            let mut p = [0u8; 32];
            p[0] = 1;
            p
        },
        [
            0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae, 0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f,
            0xc4, 0x6a, 0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd, 0x86, 0x62, 0x05, 0x16,
            0x5f, 0x49, 0xb8, 0x00,
        ],
    ];

    let signing_key = SigningKey::from_bytes(&distributor.ed25519_private);
    for bad_pub in low_order_points {
        let wrap_res = wrap_epoch_key_for_recipient(
            conv_id,
            epoch,
            &epoch_key,
            recipient_id,
            &bad_pub,
            distributor_id,
            &distributor.ed25519_private,
        );
        assert!(matches!(wrap_res, Err(CryptoError::VerificationFailed)));

        use chacha20poly1305::{aead::{Aead, Payload}, ChaCha20Poly1305, KeyInit, Nonce};
        use hkdf::Hkdf;
        use sha2::Sha256;

        let nonce = [7u8; 12];
        // Encrypt a valid epoch_key under the all-zero ECDH secret so Ed25519 + AEAD would pass
        // if was_contributory() were omitted.
        let hk = Hkdf::<Sha256>::new(Some(&bad_pub), &[0u8; 32]);
        let mut wrap_aead_key = [0u8; 32];
        hk.expand(b"privatetalk-epoch-wrap-v1", &mut wrap_aead_key)
            .expect("hkdf expand");
        let mut aad = Vec::with_capacity(36);
        aad.extend_from_slice(conv_id.as_bytes());
        aad.extend_from_slice(&epoch.to_be_bytes());
        aad.extend_from_slice(recipient_id.as_bytes());
        let cipher = ChaCha20Poly1305::new_from_slice(&wrap_aead_key).expect("cipher");
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &*epoch_key,
                    aad: &aad,
                },
            )
            .expect("encrypt");
        let mut wrapped_key = [0u8; 48];
        wrapped_key.copy_from_slice(&ct);

        let mut sig_payload = Vec::new();
        sig_payload.extend_from_slice(b"privatetalk-epoch-key-v1");
        sig_payload.extend_from_slice(conv_id.as_bytes());
        sig_payload.extend_from_slice(&epoch.to_be_bytes());
        sig_payload.extend_from_slice(recipient_id.as_bytes());
        sig_payload.extend_from_slice(distributor_id.as_bytes());
        sig_payload.extend_from_slice(&bad_pub);
        sig_payload.extend_from_slice(&nonce);
        sig_payload.extend_from_slice(&wrapped_key);
        let signature = signing_key.sign(&sig_payload).to_bytes();

        let bundle = WrappedEpochKeyBundle {
            ephemeral_pub_key: bad_pub,
            nonce,
            wrapped_key,
            signature,
        };
        let unwrap_res = unwrap_epoch_key_for_recipient(
            conv_id,
            epoch,
            recipient_id,
            &recipient.x25519_private,
            distributor_id,
            &distributor.ed25519_public,
            &bundle,
        );
        assert!(matches!(unwrap_res, Err(CryptoError::VerificationFailed)));
    }
}
