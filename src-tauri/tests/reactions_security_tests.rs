use std::collections::HashMap;
use std::sync::Arc;

use private_talk_lib::commands::auth::{auth_login_core, auth_register_core, LoginArgs, RegisterArgs};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_respond_request_core,
};
use private_talk_lib::commands::conversations::{
    conversation_create_group_core, conversation_remove_group_member_core,
};
use private_talk_lib::commands::messages::{
    message_list_core, message_remove_core, message_send_core, message_toggle_reaction_core,
};
use private_talk_lib::commands::AppState;
use private_talk_lib::crypto::aead::{
    encrypt_and_sign_reaction, verify_and_decrypt_reaction, CURATED_REACTION_EMOJIS,
    EncryptedReactionEnvelope,
};
use private_talk_lib::crypto::keys::IdentityKeyPair;
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;
use uuid::Uuid;

#[test]
fn reaction_crypto_rejects_forgery_tamper_replay_and_invalid_allowlist() {
    let alice = IdentityKeyPair::generate();
    let bob = IdentityKeyPair::generate();
    let conv_id = Uuid::new_v4();
    let msg_id = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    let epoch = 1;
    let epoch_key = [0x42u8; 32];

    let env = EncryptedReactionEnvelope {
        emojis: vec!["👍".to_string(), "🔥".to_string()],
    };
    let payload = encrypt_and_sign_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_private,
        &env,
    )
    .expect("valid reaction encrypt");

    // 1. Valid roundtrip
    let dec = verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .expect("valid reaction decrypt");
    assert_eq!(dec.emojis, vec!["👍", "🔥"]);

    // 2. Forged Ed25519 signature (signed by Bob or flipped bit)
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &bob.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());
    let mut bad_sig = payload.signature;
    bad_sig[0] ^= 0x01;
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &bad_sig,
    )
    .is_err());

    // 3. Tampered ciphertext & nonce
    let mut bad_ct = payload.ciphertext.clone();
    bad_ct[0] ^= 0xFF;
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &bad_ct,
        &payload.signature,
    )
    .is_err());
    let mut bad_nonce = payload.nonce;
    bad_nonce[0] ^= 0xFF;
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &bad_nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());

    // 4. Cross-message, cross-conversation, cross-user, cross-epoch AAD replay
    assert!(verify_and_decrypt_reaction(
        Uuid::new_v4(),
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());
    assert!(verify_and_decrypt_reaction(
        conv_id,
        Uuid::new_v4(),
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        Uuid::new_v4(),
        epoch,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());
    assert!(verify_and_decrypt_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch + 1,
        &epoch_key,
        &alice.ed25519_public,
        &payload.nonce,
        &payload.ciphertext,
        &payload.signature,
    )
    .is_err());

    // 5. Empty, unlisted, duplicate, >20 emojis rejected
    assert!(encrypt_and_sign_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_private,
        &EncryptedReactionEnvelope { emojis: vec![] },
    )
    .is_err());
    assert!(encrypt_and_sign_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_private,
        &EncryptedReactionEnvelope {
            emojis: vec!["🦄".to_string()],
        },
    )
    .is_err());
    assert!(encrypt_and_sign_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_private,
        &EncryptedReactionEnvelope {
            emojis: vec!["👍".to_string(), "👍".to_string()],
        },
    )
    .is_err());
    let mut over_20: Vec<String> = CURATED_REACTION_EMOJIS.iter().map(|s| s.to_string()).collect();
    over_20.push("👍".to_string());
    assert!(encrypt_and_sign_reaction(
        conv_id,
        msg_id,
        user_id,
        epoch,
        &epoch_key,
        &alice.ed25519_private,
        &EncryptedReactionEnvelope { emojis: over_20 },
    )
    .is_err());
}

#[tokio::test]
async fn reactions_enforce_removal_cascade_and_epoch_rotation() {
    let dir = tempdir().expect("tempdir");
    let supabase = SupabaseClient::new_local();
    let alice_state = AppState::new_for_test(dir.path().join("alice.dpapi"), supabase.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob.dpapi"), supabase.clone());
    let carol_state = AppState::new_for_test(dir.path().join("carol.dpapi"), supabase.clone());

    let alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_r".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .unwrap();
    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_r".into(),
            password: "Password123!".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .unwrap();
    let carol = auth_register_core(
        &carol_state,
        RegisterArgs {
            username: "carol_r".into(),
            password: "Password123!".into(),
            display_name: "Carol".into(),
        },
    )
    .await
    .unwrap();

    let alice_r_id = alice_state.active_session().unwrap().user_id.to_string();
    contact_add_by_username_core(&alice_state, "bob_r").await.unwrap();
    contact_respond_request_core(&bob_state, &alice_r_id, true).await.unwrap();
    contact_add_by_username_core(&alice_state, "carol_r").await.unwrap();
    contact_respond_request_core(&carol_state, &alice_r_id, true).await.unwrap();

    let group = conversation_create_group_core(
        &alice_state,
        "Reaction Vault",
        vec![bob.id.clone(), carol.id.clone()],
    )
    .await
    .unwrap();

    let msg = message_send_core(&alice_state, &group.id, Some("Epoch 1 msg".into()), None, None, None)
        .await
        .unwrap();

    // Unlisted emoji rejected
    assert!(message_toggle_reaction_core(&bob_state, &group.id, &msg.id, "🦄")
        .await
        .is_err());

    // Bob reacts with 👍
    let res = message_toggle_reaction_core(&bob_state, &group.id, &msg.id, "👍")
        .await
        .unwrap();
    assert_eq!(res.len(), 1);
    assert_eq!(res[0].emoji, "👍");
    assert_eq!(res[0].count, 1);
    assert!(res[0].reacted_by_me);

    // Carol is removed -> epoch rotates to 2
    conversation_remove_group_member_core(&alice_state, &group.id, &carol.id)
        .await
        .unwrap();

    // Carol can no longer react after removal
    assert!(message_toggle_reaction_core(&carol_state, &group.id, &msg.id, "🔥")
        .await
        .is_err());

    // Remaining member Alice still sees Bob's historical reaction and can react at epoch 2
    let list_after_rot = message_list_core(&alice_state, &group.id, 50, None, None)
        .await
        .unwrap();
    assert_eq!(list_after_rot[0].reactions.len(), 1);

    let msg2 = message_send_core(&alice_state, &group.id, Some("Epoch 2 msg".into()), None, None, None)
        .await
        .unwrap();
    let r2 = message_toggle_reaction_core(&alice_state, &group.id, &msg2.id, "🎉")
        .await
        .unwrap();
    assert_eq!(r2[0].emoji, "🎉");

    // Removing message clears its reactions and blocks new reactions
    message_remove_core(&alice_state, &msg2.id).await.unwrap();
    let list_after_rm = message_list_core(&alice_state, &group.id, 50, None, None)
        .await
        .unwrap();
    let removed = list_after_rm.iter().find(|m| m.id == msg2.id).unwrap();
    assert!(removed.reactions.is_empty());
    assert!(message_toggle_reaction_core(&bob_state, &group.id, &msg2.id, "👍")
        .await
        .is_err());

    let _ = (alice, HashMap::<String, String>::new(), Arc::new(()), auth_login_core);
}
