use private_talk_lib::crypto::phone_drop::{
    decrypt_phone_drop, encrypt_phone_drop, PhoneDropPayload,
};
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
