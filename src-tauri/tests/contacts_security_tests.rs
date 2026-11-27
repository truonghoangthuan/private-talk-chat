use private_talk_lib::commands::auth::{auth_register_core, RegisterArgs};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_block_core, contact_list_core,
    contact_list_requests_core, contact_remove_core, contact_respond_request_core,
    contact_unblock_core,
};
use private_talk_lib::commands::conversations::{
    conversation_add_group_member_core, conversation_create_group_core,
    conversation_start_direct_core,
};
use private_talk_lib::commands::messages::message_send_core;
use private_talk_lib::commands::{AppState, ContactRequestStatus};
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
async fn pending_request_blocks_dm_and_group_until_accepted_and_decline_clears() {
    let dir = tempdir().unwrap();
    let supabase = SupabaseClient::new_local();
    let (alice, alice_id) = setup_user(&dir, supabase.clone(), "alice_req").await;
    let (bob, bob_id) = setup_user(&dir, supabase.clone(), "bob_req").await;

    let res = contact_add_by_username_core(&alice, "bob_req").await.unwrap();
    assert_eq!(res.status, ContactRequestStatus::Pending);

    // Neither DM nor group creation succeeds while pending
    let dm_err = conversation_start_direct_core(&alice, &bob_id)
        .await
        .unwrap_err();
    assert_eq!(dm_err.code, "CONTACT_REQUIRED");
    let grp_err = conversation_create_group_core(&alice, "Team", vec![bob_id.clone()])
        .await
        .unwrap_err();
    assert_eq!(grp_err.code, "CONTACT_REQUIRED");

    // Bob sees incoming, Alice sees outgoing
    let bob_reqs = contact_list_requests_core(&bob).await.unwrap();
    assert_eq!(bob_reqs.incoming.len(), 1);
    assert_eq!(bob_reqs.incoming[0].user_id, alice_id);
    let alice_reqs = contact_list_requests_core(&alice).await.unwrap();
    assert_eq!(alice_reqs.outgoing.len(), 1);

    // Decline clears request without creating mutual contact
    contact_respond_request_core(&bob, &alice_id, false)
        .await
        .unwrap();
    assert!(contact_list_core(&alice).await.unwrap().is_empty());
    assert!(contact_list_core(&bob).await.unwrap().is_empty());
    assert!(contact_list_requests_core(&bob).await.unwrap().incoming.is_empty());

    // Re-send and accept enables DM
    contact_add_by_username_core(&alice, "bob_req").await.unwrap();
    contact_respond_request_core(&bob, &alice_id, true)
        .await
        .unwrap();
    assert_eq!(contact_list_core(&alice).await.unwrap().len(), 1);
    assert_eq!(contact_list_core(&bob).await.unwrap().len(), 1);
    let conv = conversation_start_direct_core(&alice, &bob_id)
        .await
        .unwrap();
    assert_eq!(conv.members.len(), 2);
}

#[tokio::test]
async fn simultaneous_mutual_requests_reconcile_cleanly() {
    let dir = tempdir().unwrap();
    let supabase = SupabaseClient::new_local();
    let (alice, _) = setup_user(&dir, supabase.clone(), "alice_sim").await;
    let (bob, _) = setup_user(&dir, supabase.clone(), "bob_sim").await;

    let r1 = contact_add_by_username_core(&alice, "bob_sim").await.unwrap();
    assert_eq!(r1.status, ContactRequestStatus::Pending);

    let r2 = contact_add_by_username_core(&bob, "alice_sim").await.unwrap();
    assert_eq!(r2.status, ContactRequestStatus::Accepted);

    assert_eq!(contact_list_core(&alice).await.unwrap().len(), 1);
    assert_eq!(contact_list_core(&bob).await.unwrap().len(), 1);
    assert!(contact_list_requests_core(&alice).await.unwrap().outgoing.is_empty());
    assert!(contact_list_requests_core(&bob).await.unwrap().incoming.is_empty());
}

#[tokio::test]
async fn remove_and_block_enforce_fail_closed_without_breaking_existing_group_epochs() {
    let dir = tempdir().unwrap();
    let supabase = SupabaseClient::new_local();
    let (alice, alice_id) = setup_user(&dir, supabase.clone(), "alice_blk").await;
    let (bob, bob_id) = setup_user(&dir, supabase.clone(), "bob_blk").await;
    let (carol, carol_id) = setup_user(&dir, supabase.clone(), "carol_blk").await;

    // Alice <-> Bob mutual, Alice <-> Carol mutual
    contact_add_by_username_core(&alice, "bob_blk").await.unwrap();
    contact_respond_request_core(&bob, &alice_id, true)
        .await
        .unwrap();
    contact_add_by_username_core(&alice, "carol_blk").await.unwrap();
    contact_respond_request_core(&carol, &alice_id, true)
        .await
        .unwrap();

    // Shared group with Alice + Bob
    let group = conversation_create_group_core(&alice, "Vault", vec![bob_id.clone()])
        .await
        .unwrap();
    let group2 = conversation_create_group_core(&alice, "Other", vec![carol_id.clone()])
        .await
        .unwrap();

    // Remove Bob severs mutual contact
    contact_remove_core(&alice, &bob_id).await.unwrap();
    assert!(contact_list_core(&alice).await.unwrap().iter().all(|c| c.id != bob_id));
    assert!(contact_list_core(&bob).await.unwrap().iter().all(|c| c.id != alice_id));

    // Re-add then block Bob
    contact_add_by_username_core(&alice, "bob_blk").await.unwrap();
    contact_respond_request_core(&bob, &alice_id, true)
        .await
        .unwrap();
    contact_block_core(&alice, &bob_id).await.unwrap();

    // Contact & request cleared, Bob appears in blocked list
    assert!(contact_list_core(&alice).await.unwrap().iter().all(|c| c.id != bob_id));
    let overview = contact_list_requests_core(&alice).await.unwrap();
    assert_eq!(overview.blocked.len(), 1);
    assert_eq!(overview.blocked[0].user_id, bob_id);

    // Blocked user cannot send request, Alice cannot send request, DM or group add fails closed
    let err1 = contact_add_by_username_core(&bob, "alice_blk")
        .await
        .unwrap_err();
    assert_eq!(err1.code, "FORBIDDEN");
    let err2 = contact_add_by_username_core(&alice, "bob_blk")
        .await
        .unwrap_err();
    assert_eq!(err2.code, "FORBIDDEN");
    let err3 = conversation_start_direct_core(&alice, &bob_id)
        .await
        .unwrap_err();
    assert_eq!(err3.code, "CONTACT_REQUIRED");
    let err4 = conversation_add_group_member_core(&alice, &group2.id, &bob_id)
        .await
        .unwrap_err();
    assert_eq!(err4.code, "CONTACT_REQUIRED");

    // Existing group with Bob still preserves epoch keys so messages decrypt
    let msg = message_send_core(&alice, &group.id, Some("Still works".into()), None, None, None)
        .await
        .unwrap();
    assert_eq!(msg.text.as_deref(), Some("Still works"));

    // Unblock does NOT auto-re-add as contact
    contact_unblock_core(&alice, &bob_id).await.unwrap();
    assert!(contact_list_requests_core(&alice).await.unwrap().blocked.is_empty());
    assert!(contact_list_core(&alice).await.unwrap().iter().all(|c| c.id != bob_id));
}
