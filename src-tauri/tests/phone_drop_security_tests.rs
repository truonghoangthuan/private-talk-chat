use private_talk_lib::crypto::phone_drop::{
    decrypt_phone_drop, encrypt_phone_drop, hash_write_token, PhoneDropPayload,
};
use private_talk_lib::supabase::{SupabaseClient, SupabaseError};
use uuid::Uuid;
use zeroize::Zeroizing;

#[test]
fn roundtrips_text_and_png_image() {
    let key = [0x42u8; 32];
    let cid = Uuid::new_v4();
    let iid = Uuid::new_v4();
    let (nonce, ct) =
        encrypt_phone_drop(&key, cid, iid, &PhoneDropPayload::Text("hello".into())).unwrap();
    let out = decrypt_phone_drop(&key, cid, iid, &nonce, &ct).unwrap();
    assert!(matches!(out, PhoneDropPayload::Text(s) if s == "hello"));

    let png_bytes = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
    let img = PhoneDropPayload::Image {
        file_name: "shot.png".into(),
        mime_type: "image/png".into(),
        bytes: Zeroizing::new(png_bytes.clone()),
    };
    let (n2, ct2) = encrypt_phone_drop(&key, cid, iid, &img).unwrap();
    let out2 = decrypt_phone_drop(&key, cid, iid, &n2, &ct2).unwrap();
    assert!(
        matches!(out2, PhoneDropPayload::Image { mime_type, bytes, .. } if mime_type == "image/png" && *bytes == png_bytes)
    );
}

#[test]
fn rejects_cross_channel_aad_replay_and_tampered_ciphertext() {
    let key = [0x11u8; 32];
    let cid = Uuid::new_v4();
    let iid = Uuid::new_v4();
    let (nonce, mut ct) =
        encrypt_phone_drop(&key, cid, iid, &PhoneDropPayload::Text("secret".into())).unwrap();
    assert!(decrypt_phone_drop(&key, Uuid::new_v4(), iid, &nonce, &ct).is_err());
    assert!(decrypt_phone_drop(&key, cid, Uuid::new_v4(), &nonce, &ct).is_err());
    ct[0] ^= 0xFF;
    assert!(decrypt_phone_drop(&key, cid, iid, &nonce, &ct).is_err());
}

#[test]
fn rejects_spoofed_image_mime_magic_bytes() {
    let key = [0x22u8; 32];
    let cid = Uuid::new_v4();
    let iid = Uuid::new_v4();
    let fake_png = PhoneDropPayload::Image {
        file_name: "evil.png".into(),
        mime_type: "image/png".into(),
        bytes: Zeroizing::new(b"<svg onload=alert(1)>".to_vec()),
    };
    let (nonce, ct) = encrypt_phone_drop(&key, cid, iid, &fake_png).unwrap();
    assert!(decrypt_phone_drop(&key, cid, iid, &nonce, &ct).is_err());
}

#[tokio::test]
async fn loopback_write_token_auth_and_repair_revocation() {
    let client = SupabaseClient::new_local();
    let user_id = Uuid::new_v4();
    let ch1 = Uuid::new_v4();
    let token1 = [0xA1u8; 32];
    let hash1 = hash_write_token(&token1);

    client
        .upsert_phone_drop_channel("tok", user_id, ch1, &hash1)
        .await
        .unwrap();

    let item1 = Uuid::new_v4();
    let nonce = [0x55u8; 12];
    let ct = vec![0x99u8; 32];

    client
        .submit_phone_drop(ch1, &token1, item1, &nonce, &ct)
        .await
        .unwrap();

    let items = client.list_phone_drop_items("tok", user_id).await.unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id, item1);

    let wrong_token = [0xBBu8; 32];
    let err = client
        .submit_phone_drop(ch1, &wrong_token, Uuid::new_v4(), &nonce, &ct)
        .await
        .unwrap_err();
    assert!(matches!(err, SupabaseError::Forbidden(_)));

    let ch2 = Uuid::new_v4();
    let token2 = [0xC2u8; 32];
    let hash2 = hash_write_token(&token2);
    client
        .upsert_phone_drop_channel("tok", user_id, ch2, &hash2)
        .await
        .unwrap();

    let err_old = client
        .submit_phone_drop(ch1, &token1, Uuid::new_v4(), &nonce, &ct)
        .await
        .unwrap_err();
    assert!(matches!(err_old, SupabaseError::Forbidden(_)));

    let items_after = client.list_phone_drop_items("tok", user_id).await.unwrap();
    assert!(items_after.is_empty());
}
