use private_talk_lib::commands::auth::{auth_register_core, RegisterArgs};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_respond_request_core,
};
use private_talk_lib::commands::conversations::{
    conversation_create_group_core, conversation_leave_group_core, conversation_list_core,
    conversation_remove_group_member_core, conversation_start_direct_core,
};
use private_talk_lib::commands::messages::{message_mark_seen_core, message_send_core};
use private_talk_lib::commands::AppState;
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;

async fn setup_user(
    dir: &tempfile::TempDir,
    supabase: SupabaseClient,
    username: &str,
) -> (AppState, String) {
    let state = AppState::new_for_test(dir.path().join(format!("{username}.dpapi")), supabase);
    let profile = auth_register_core(
        &state,
        RegisterArgs {
            username: username.into(),
            password: "Password123!".into(),
            display_name: username.into(),
        },
    )
    .await
    .unwrap();
    (state, profile.id)
}

#[tokio::test]
async fn mark_seen_clears_250_unread_messages_in_one_call_and_fails_closed() {
    let dir = tempdir().unwrap();
    let supabase = SupabaseClient::new_local();
    let (alice, alice_id) = setup_user(&dir, supabase.clone(), "alice_250").await;
    let (bob, bob_id) = setup_user(&dir, supabase.clone(), "bob_250").await;
    let (carol, carol_id) = setup_user(&dir, supabase.clone(), "carol_250").await;

    contact_add_by_username_core(&alice, "bob_250").await.unwrap();
    contact_respond_request_core(&bob, &alice_id, true)
        .await
        .unwrap();
    contact_add_by_username_core(&alice, "carol_250").await.unwrap();
    contact_respond_request_core(&carol, &alice_id, true)
        .await
        .unwrap();

    let conv_ab = conversation_start_direct_core(&alice, &bob_id)
        .await
        .unwrap();
    let conv_ac = conversation_start_direct_core(&alice, &carol_id)
        .await
        .unwrap();

    let mut last_msg_id = String::new();
    for i in 0..250 {
        let m = message_send_core(&bob, &conv_ab.id, Some(format!("msg {i}")), None, None, None)
            .await
            .unwrap();
        last_msg_id = m.id;
    }
    let other_msg = message_send_core(&carol, &conv_ac.id, Some("other".into()), None, None, None)
        .await
        .unwrap();

    // Non-member fails closed
    let non_member_err = message_mark_seen_core(&carol, &conv_ab.id, &last_msg_id)
        .await
        .unwrap_err();
    assert_eq!(non_member_err.code, "FORBIDDEN");

    // Cross-conversation up_to_message_id fails closed
    let cross_err = message_mark_seen_core(&alice, &conv_ab.id, &other_msg.id)
        .await
        .unwrap_err();
    assert_eq!(cross_err.code, "NOT_FOUND");

    // Verify 250 unread before, then 0 after single call
    let before = conversation_list_core(&alice).await.unwrap();
    assert_eq!(
        before.iter().find(|c| c.id == conv_ab.id).unwrap().unread_count,
        250
    );

    let marked = message_mark_seen_core(&alice, &conv_ab.id, &last_msg_id)
        .await
        .unwrap();
    assert!(marked);

    let after = conversation_list_core(&alice).await.unwrap();
    assert_eq!(
        after.iter().find(|c| c.id == conv_ab.id).unwrap().unread_count,
        0
    );
}

#[tokio::test]
async fn batched_sidebar_previews_and_50_member_group_ops_succeed() {
    let dir = tempdir().unwrap();
    let supabase = SupabaseClient::new_local();
    let (alice, alice_id) = setup_user(&dir, supabase.clone(), "alice_batch").await;

    let mut member_ids = Vec::new();
    let mut member_states = Vec::new();
    for i in 0..50 {
        let uname = format!("peer_{i}");
        let (peer_state, peer_id) = setup_user(&dir, supabase.clone(), &uname).await;
        contact_add_by_username_core(&alice, &uname).await.unwrap();
        contact_respond_request_core(&peer_state, &alice_id, true)
            .await
            .unwrap();
        let dm = conversation_start_direct_core(&alice, &peer_id)
            .await
            .unwrap();
        message_send_core(
            &peer_state,
            &dm.id,
            Some(format!("Preview {i}")),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        member_ids.push(peer_id);
        member_states.push(peer_state);
    }

    // 50-conversation sidebar load populates all previews via batched RPC
    let list = conversation_list_core(&alice).await.unwrap();
    assert_eq!(list.len(), 50);
    for i in 0..50 {
        assert!(list
            .iter()
            .any(|c| c.latest_preview.as_deref() == Some(&format!("Preview {i}"))));
    }

    // 50-member group create, host removal, and post-leave rekey with batched profile lookups
    let group = conversation_create_group_core(&alice, "Big Group", member_ids.clone())
        .await
        .unwrap();
    assert_eq!(group.members.len(), 51);

    let after_remove =
        conversation_remove_group_member_core(&alice, &group.id, &member_ids[0])
            .await
            .unwrap();
    assert_eq!(after_remove.current_epoch, 2);
    assert_eq!(after_remove.members.len(), 50);

    conversation_leave_group_core(&member_states[1], &group.id)
        .await
        .unwrap();
    let msg = message_send_core(
        &alice,
        &group.id,
        Some("Post-leave rekeyed".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(msg.epoch, 3);
}
