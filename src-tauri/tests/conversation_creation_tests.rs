use private_talk_lib::commands::auth::{
    auth_register_core, auth_restore_session_state_core, RegisterArgs,
};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_respond_request_core,
};
use private_talk_lib::commands::conversations::{
    conversation_create_group_core, conversation_start_direct_core,
};
use private_talk_lib::commands::messages::{message_list_core, message_send_core};
use private_talk_lib::commands::AppState;
use private_talk_lib::crypto::aead::DecryptionStatus;
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;

#[tokio::test]
async fn direct_and_group_conversation_creation_and_fail_closed_non_contact() {
    let dir = tempdir().expect("temp dir");
    let shared_backend = SupabaseClient::new_local();

    let alice_state = AppState::new_for_test(dir.path().join("alice.dpapi"), shared_backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob.dpapi"), shared_backend.clone());
    let charlie_state =
        AppState::new_for_test(dir.path().join("charlie.dpapi"), shared_backend.clone());
    let mallory_state =
        AppState::new_for_test(dir.path().join("mallory.dpapi"), shared_backend.clone());

    let _alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice".into(),
            password: "alice-password-123".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("register alice");

    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob".into(),
            password: "bob-password-123".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .expect("register bob");

    let charlie = auth_register_core(
        &charlie_state,
        RegisterArgs {
            username: "charlie".into(),
            password: "charlie-password-123".into(),
            display_name: "Charlie".into(),
        },
    )
    .await
    .expect("register charlie");

    let mallory = auth_register_core(
        &mallory_state,
        RegisterArgs {
            username: "mallory".into(),
            password: "mallory-password-123".into(),
            display_name: "Mallory".into(),
        },
    )
    .await
    .expect("register mallory");

    // Fail closed when starting direct chat with a non-contact.
    let non_contact_direct = conversation_start_direct_core(&alice_state, &mallory.id)
        .await
        .expect_err("non-contact direct chat must fail closed");
    assert_eq!(non_contact_direct.code, "CONTACT_REQUIRED");

    // Add Bob and Charlie as mutual contacts.
    let alice_id = alice_state.active_session().unwrap().user_id.to_string();
    contact_add_by_username_core(&alice_state, "bob")
        .await
        .expect("add bob");
    contact_respond_request_core(&bob_state, &alice_id, true)
        .await
        .expect("bob accepts");
    contact_add_by_username_core(&alice_state, "charlie")
        .await
        .expect("add charlie");
    contact_respond_request_core(&charlie_state, &alice_id, true)
        .await
        .expect("charlie accepts");

    // Direct chat creation & idempotent re-open.
    let direct_1 = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .expect("start direct chat with bob");
    assert!(!direct_1.is_group);
    assert_eq!(direct_1.members.len(), 2);

    let direct_2 = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .expect("re-open direct chat with bob");
    assert_eq!(direct_1.id, direct_2.id);

    // Fail closed when creating a group including a non-contact.
    let non_contact_group = conversation_create_group_core(
        &alice_state,
        "Blocked Group",
        vec![bob.id.clone(), mallory.id.clone()],
    )
    .await
    .expect_err("group with non-contact must fail closed");
    assert_eq!(non_contact_group.code, "CONTACT_REQUIRED");

    // Valid group creation.
    let group = conversation_create_group_core(
        &alice_state,
        "Dead",
        vec![bob.id.clone(), charlie.id.clone()],
    )
    .await
    .expect("create group");
    assert!(group.is_group);
    assert_eq!(group.name.as_deref(), Some("Dead"));
    assert_eq!(group.members.len(), 3);
}

#[tokio::test]
async fn concurrent_direct_chat_race_does_not_poison_losing_initiator_key_cache() {
    let dir = tempdir().expect("temp dir");
    let shared_backend = SupabaseClient::new_local();

    let alice_dpapi = dir.path().join("alice_dm.dpapi");
    let bob_dpapi = dir.path().join("bob_dm.dpapi");
    let alice_state = AppState::new_for_test(alice_dpapi.clone(), shared_backend.clone());
    let bob_state = AppState::new_for_test(bob_dpapi.clone(), shared_backend.clone());

    let alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_dm_race".into(),
            password: "alice-password-123".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .unwrap();
    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_dm_race".into(),
            password: "bob-password-123".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .unwrap();

    contact_add_by_username_core(&alice_state, "bob_dm_race")
        .await
        .unwrap();
    contact_respond_request_core(&bob_state, &alice.id, true)
        .await
        .unwrap();

    let (alice_conv, bob_conv) = tokio::join!(
        conversation_start_direct_core(&alice_state, &bob.id),
        conversation_start_direct_core(&bob_state, &alice.id)
    );
    let c_a = alice_conv.expect("alice direct");
    let c_b = bob_conv.expect("bob direct");
    assert_eq!(c_a.id, c_b.id);

    // Both users send and decrypt across DPAPI restart.
    message_send_core(&alice_state, &c_a.id, Some("Hello from Alice".into()), None, None, None)
        .await
        .expect("alice send");
    message_send_core(&bob_state, &c_b.id, Some("Hello from Bob".into()), None, None, None)
        .await
        .expect("bob send");

    let alice_restarted = AppState::new_for_test(alice_dpapi, shared_backend.clone());
    let bob_restarted = AppState::new_for_test(bob_dpapi, shared_backend);
    assert!(auth_restore_session_state_core(&alice_restarted).await.unwrap().profile.is_some());
    assert!(auth_restore_session_state_core(&bob_restarted).await.unwrap().profile.is_some());

    let a_msgs = message_list_core(&alice_restarted, &c_a.id, 50, None, None)
        .await
        .unwrap();
    let b_msgs = message_list_core(&bob_restarted, &c_b.id, 50, None, None)
        .await
        .unwrap();
    assert_eq!(a_msgs.len(), 2);
    assert_eq!(b_msgs.len(), 2);
    assert!(a_msgs.iter().all(|m| m.status == DecryptionStatus::Verified));
    assert!(b_msgs.iter().all(|m| m.status == DecryptionStatus::Verified));
}
