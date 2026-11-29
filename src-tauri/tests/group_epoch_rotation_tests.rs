use private_talk_lib::commands::auth::{
    auth_login_core, auth_register_core, auth_restore_session_state_core, profile_update_core,
    LoginArgs, ProfileUpdateArgs, RegisterArgs,
};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_respond_request_core,
};
use private_talk_lib::commands::conversations::{
    conversation_add_group_member_core, conversation_create_group_core,
    conversation_leave_group_core, conversation_remove_group_member_core,
    conversation_start_direct_core,
};
use private_talk_lib::commands::messages::{
    load_verified_media_bytes, message_edit_core, message_list_core, message_mark_seen_core,
    message_remove_core, message_send_core,
};
use private_talk_lib::commands::{compute_total_unread, AppState};
use private_talk_lib::crypto::aead::DecryptionStatus;
use private_talk_lib::handle_media_protocol;
use private_talk_lib::supabase::SupabaseClient;
use std::fs;
use tempfile::tempdir;

#[tokio::test]
async fn group_historical_key_grant_epoch_rotation_host_succession_and_message_lifecycle() {
    let dir = tempdir().expect("temp dir");
    let shared_backend = SupabaseClient::new_local();

    let alice_state = AppState::new_for_test(dir.path().join("alice.dpapi"), shared_backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob.dpapi"), shared_backend.clone());
    let charlie_state =
        AppState::new_for_test(dir.path().join("charlie.dpapi"), shared_backend.clone());

    let alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice".into(),
            password: "alice-password-123".into(),
            display_name: "Alice Vance".into(),
        },
    )
    .await
    .expect("register alice");

    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob".into(),
            password: "bob-password-123".into(),
            display_name: "Bob Stone".into(),
        },
    )
    .await
    .expect("register bob");

    let charlie = auth_register_core(
        &charlie_state,
        RegisterArgs {
            username: "charlie".into(),
            password: "charlie-password-123".into(),
            display_name: "Charlie Wu".into(),
        },
    )
    .await
    .expect("register charlie");

    // Mutual contact addition (case-insensitive exact match)
    contact_add_by_username_core(&alice_state, "BOB")
        .await
        .expect("alice adds bob");
    contact_respond_request_core(&bob_state, &alice.id, true)
        .await
        .expect("bob accepts");
    contact_add_by_username_core(&alice_state, "CHARLIE")
        .await
        .expect("alice adds charlie");
    contact_respond_request_core(&charlie_state, &alice.id, true)
        .await
        .expect("charlie accepts");

    // Alice creates group in epoch 1 with Bob
    let group = conversation_create_group_core(&alice_state, "Project Vault", vec![bob.id.clone()])
        .await
        .expect("create group");
    assert_eq!(group.current_epoch, 1);
    assert_eq!(group.host_id.as_deref(), Some(alice.id.as_str()));

    // Alice sends message in epoch 1
    let msg1 = message_send_core(&alice_state, &group.id, Some("Epoch 1 secret".into()), None, None, None)
        .await
        .expect("send msg1");

    // Non-host Bob cannot remove anyone
    assert!(conversation_remove_group_member_core(&bob_state, &group.id, &alice.id)
        .await
        .is_err());

    // Add Charlie -> Charlie receives historical epoch 1 key and decrypts msg1 (FR-008)
    let updated_group =
        conversation_add_group_member_core(&alice_state, &group.id, &charlie.id)
            .await
            .expect("add charlie");
    assert_eq!(updated_group.current_epoch, 1);

    let charlie_msgs_before = message_list_core(&charlie_state, &group.id, 50, None, None)
        .await
        .expect("charlie reads epoch 1 history");
    assert_eq!(charlie_msgs_before.len(), 1);
    assert_eq!(
        charlie_msgs_before[0].text.as_deref(),
        Some("Epoch 1 secret")
    );
    assert_eq!(charlie_msgs_before[0].status, DecryptionStatus::Verified);

    // Verify unread count and seen receipt flow
    let charlie_unread = compute_total_unread(
        &charlie_state,
        &charlie_state.active_session().expect("session"),
    )
    .await
    .expect("unread");
    assert_eq!(charlie_unread, 1);
    message_mark_seen_core(&charlie_state, &group.id, &msg1.id)
        .await
        .expect("mark seen");
    let charlie_unread_after = compute_total_unread(
        &charlie_state,
        &charlie_state.active_session().expect("session"),
    )
    .await
    .expect("unread after");
    assert_eq!(charlie_unread_after, 0);

    // Host Alice removes Charlie -> epoch rotates to 2, Charlie excluded (FR-009, FR-015)
    let rotated =
        conversation_remove_group_member_core(&alice_state, &group.id, &charlie.id)
            .await
            .expect("host removes charlie");
    assert_eq!(rotated.current_epoch, 2);
    assert!(!rotated.members.iter().any(|m| m.user_id == charlie.id));

    // Alice sends message in epoch 2
    let msg2 = message_send_core(
        &alice_state,
        &group.id,
        Some("Epoch 2 post-removal secret".into()),
        None,
        None,
        None,
    )
    .await
    .expect("send msg2");

    // Bob receives and decrypts epoch 2 message
    let bob_msgs = message_list_core(&bob_state, &group.id, 50, None, None)
        .await
        .expect("bob reads epoch 2");
    assert_eq!(bob_msgs.len(), 2);
    assert_eq!(
        bob_msgs[1].text.as_deref(),
        Some("Epoch 2 post-removal secret")
    );

    // Even if Charlie inspects raw store / queries messages directly, Charlie fails closed on epoch 2
    let charlie_msgs_after = message_list_core(&charlie_state, &group.id, 50, None, None)
        .await
        .expect("charlie list");
    let post_removal_msg = charlie_msgs_after
        .iter()
        .find(|m| m.id == msg2.id)
        .expect("msg2 entry");
    assert_eq!(
        post_removal_msg.status,
        DecryptionStatus::VerificationFailed
    );
    assert!(post_removal_msg.text.is_none());

    // Alice edits msg1 -> Bob sees edited text; Bob cannot edit Alice's message
    assert!(message_edit_core(&bob_state, &msg1.id, "Hacked").await.is_err());
    let edited = message_edit_core(&alice_state, &msg1.id, "Epoch 1 edited")
        .await
        .expect("alice edits msg1");
    assert!(edited.is_edited);
    assert_eq!(edited.text.as_deref(), Some("Epoch 1 edited"));

    // Alice removes msg2 -> ciphertext, nonce, signature wiped in backend & cannot edit after removal
    let removed = message_remove_core(&alice_state, &msg2.id)
        .await
        .expect("alice removes msg2");
    assert!(removed.is_removed);
    assert_eq!(removed.status, DecryptionStatus::Removed);
    assert!(message_edit_core(&alice_state, &msg2.id, "After remove")
        .await
        .is_err());

    {
        let store = shared_backend.local_store.lock().expect("store lock");
        let raw_row = store
            .messages
            .iter()
            .find(|m| m.id.to_string() == msg2.id)
            .expect("raw row");
        assert!(raw_row.is_removed);
        assert!(raw_row.ciphertext.is_none());
        assert!(raw_row.nonce.is_none());
        assert!(raw_row.signature.is_none());
        assert!(raw_row.media_object_path.is_none());
    }

    // Host Alice leaves -> host transfers to earliest-joined remaining member (Bob),
    // leaver does NOT generate epoch 3 key (needs_rekey = true), and Bob auto-rekeys on first send.
    conversation_leave_group_core(&alice_state, &group.id)
        .await
        .expect("alice leaves");
    {
        let store = shared_backend.local_store.lock().expect("store lock");
        let conv = store
            .conversations
            .values()
            .find(|c| c.id.to_string() == group.id)
            .expect("group remains");
        assert_eq!(conv.current_epoch, 2);
        assert!(conv.needs_rekey);
        assert_eq!(conv.host_id.map(|id| id.to_string()), Some(bob.id.clone()));
    }
    let alice_after_leave = alice_state.active_session().expect("alice session");
    assert!(
        !alice_after_leave
            .cached_epoch_keys
            .keys()
            .any(|k| k.starts_with(&format!("{}:", group.id))),
        "leaver must scrub local epoch keys for left group"
    );

    // Non-member Alice and removed Charlie cannot leave again (NOT_A_MEMBER).
    assert!(conversation_leave_group_core(&alice_state, &group.id).await.is_err());
    assert!(conversation_leave_group_core(&charlie_state, &group.id).await.is_err());

    // Bob sends post-leave message -> automatically rotates epoch to 3 and clears needs_rekey.
    let msg3 = message_send_core(
        &bob_state,
        &group.id,
        Some("Epoch 3 post-leave secret".into()),
        None,
        None,
        None,
    )
    .await
    .expect("bob auto-rekeys and sends msg3");
    assert_eq!(msg3.epoch, 3);
    {
        let store = shared_backend.local_store.lock().expect("store lock");
        let conv = store
            .conversations
            .values()
            .find(|c| c.id.to_string() == group.id)
            .expect("group remains");
        assert_eq!(conv.current_epoch, 3);
        assert!(!conv.needs_rekey);
    }

    // Departing Alice fails closed on post-leave epoch 3 message.
    let alice_msgs_post_leave = message_list_core(&alice_state, &group.id, 50, None, None)
        .await
        .expect("alice list");
    let msg3_for_alice = alice_msgs_post_leave
        .iter()
        .find(|m| m.id == msg3.id)
        .expect("msg3 entry");
    assert_eq!(msg3_for_alice.status, DecryptionStatus::VerificationFailed);
    assert!(msg3_for_alice.text.is_none());

    // Bob re-logins fresh and still unwraps historical & epoch 3 keys
    let bob_relogin = AppState::new_for_test(dir.path().join("bob2.dpapi"), shared_backend);
    auth_login_core(
        &bob_relogin,
        LoginArgs {
            username: "bob".into(),
            password: "bob-password-123".into(),
        },
    )
    .await
    .expect("bob relogin");
    let bob_relogin_msgs = message_list_core(&bob_relogin, &group.id, 50, None, None)
        .await
        .expect("bob relogin reads messages");
    assert_eq!(bob_relogin_msgs[0].text.as_deref(), Some("Epoch 1 edited"));
    assert!(bob_relogin_msgs[1].is_removed);
    assert_eq!(
        bob_relogin_msgs[2].text.as_deref(),
        Some("Epoch 3 post-leave secret")
    );
}

#[tokio::test]
async fn concurrent_post_leave_senders_converge_on_single_epoch() {
    let dir = tempdir().expect("temp dir");
    let shared_backend = SupabaseClient::new_local();

    let alice_state = AppState::new_for_test(dir.path().join("a.dpapi"), shared_backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("b.dpapi"), shared_backend.clone());
    let charlie_state = AppState::new_for_test(dir.path().join("c.dpapi"), shared_backend.clone());

    let _alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_race".into(),
            password: "alice-password-123".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .unwrap();
    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_race".into(),
            password: "bob-password-123".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .unwrap();
    let charlie = auth_register_core(
        &charlie_state,
        RegisterArgs {
            username: "charlie_race".into(),
            password: "charlie-password-123".into(),
            display_name: "Charlie".into(),
        },
    )
    .await
    .unwrap();

    let alice_race_id = alice_state.active_session().unwrap().user_id.to_string();
    contact_add_by_username_core(&alice_state, "bob_race")
        .await
        .unwrap();
    contact_respond_request_core(&bob_state, &alice_race_id, true)
        .await
        .unwrap();
    contact_add_by_username_core(&alice_state, "charlie_race")
        .await
        .unwrap();
    contact_respond_request_core(&charlie_state, &alice_race_id, true)
        .await
        .unwrap();

    let group = conversation_create_group_core(
        &alice_state,
        "Concurrent Rekey",
        vec![bob.id.clone(), charlie.id.clone()],
    )
    .await
    .unwrap();

    conversation_leave_group_core(&alice_state, &group.id)
        .await
        .expect("alice leaves");

    let (res_bob, res_charlie) = tokio::join!(
        message_send_core(&bob_state, &group.id, Some("From Bob".into()), None, None, None),
        message_send_core(
            &charlie_state,
            &group.id,
            Some("From Charlie".into()),
            None,
            None,
            None
        )
    );
    let m_bob = res_bob.expect("bob send");
    let m_charlie = res_charlie.expect("charlie send");
    assert_eq!(m_bob.epoch, 2);
    assert_eq!(m_charlie.epoch, 2);

    let bob_view = message_list_core(&bob_state, &group.id, 50, None, None)
        .await
        .unwrap();
    let charlie_view = message_list_core(&charlie_state, &group.id, 50, None, None)
        .await
        .unwrap();
    assert_eq!(bob_view.len(), 2);
    assert_eq!(charlie_view.len(), 2);
    assert!(bob_view.iter().all(|m| m.status == DecryptionStatus::Verified));
    assert!(charlie_view
        .iter()
        .all(|m| m.status == DecryptionStatus::Verified));
}

#[tokio::test]
async fn direct_chat_media_encryption_size_limits_and_dpapi_restore() {
    let dir = tempdir().expect("temp dir");
    let shared_backend = SupabaseClient::new_local();
    let alice_dpapi = dir.path().join("alice_direct.dpapi");

    let alice_state = AppState::new_for_test(alice_dpapi.clone(), shared_backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob_direct.dpapi"), shared_backend.clone());

    let _alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_d".into(),
            password: "alice-password-123".into(),
            display_name: "Alice Direct".into(),
        },
    )
    .await
    .expect("register alice");

    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_d".into(),
            password: "bob-password-123".into(),
            display_name: "Bob Direct".into(),
        },
    )
    .await
    .expect("register bob");

    // Avatar validation (>5 MB rejected, valid PNG accepted)
    let big_avatar = dir.path().join("big_avatar.png");
    fs::write(&big_avatar, vec![0u8; 5 * 1024 * 1024 + 1]).expect("write big avatar");
    assert!(profile_update_core(
        &alice_state,
        ProfileUpdateArgs {
            display_name: None,
            avatar_file_path: Some(big_avatar.to_string_lossy().into()),
        },
    )
    .await
    .is_err());

    let ok_avatar = dir.path().join("ok_avatar.png");
    fs::write(&ok_avatar, b"\x89PNG\r\n\x1a\navatar-bytes").expect("write ok avatar");
    let updated_alice = profile_update_core(
        &alice_state,
        ProfileUpdateArgs {
            display_name: Some("Alice Renamed".into()),
            avatar_file_path: Some(ok_avatar.to_string_lossy().into()),
        },
    )
    .await
    .expect("update profile");
    assert_eq!(updated_alice.display_name, "Alice Renamed");
    assert!(updated_alice.avatar_url.is_some());

    // Self-contact addition rejected; non-contact direct chat rejected
    assert!(contact_add_by_username_core(&alice_state, "ALICE_D").await.is_err());
    assert!(conversation_start_direct_core(&alice_state, &bob.id).await.is_err());

    contact_add_by_username_core(&alice_state, "BOB_D")
        .await
        .expect("mutual contact");
    let alice_d_id = alice_state.active_session().unwrap().user_id.to_string();
    contact_respond_request_core(&bob_state, &alice_d_id, true)
        .await
        .expect("accept");
    let conv1 = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .expect("start direct");
    let conv2 = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .expect("deduplicated direct");
    assert_eq!(conv1.id, conv2.id);

    // Oversized (>50 MB) media blocked before upload
    let oversized = dir.path().join("too_big.mp4");
    {
        let f = fs::File::create(&oversized).expect("create oversized");
        f.set_len(50 * 1024 * 1024 + 1).expect("set len");
    }
    assert!(message_send_core(
        &alice_state,
        &conv1.id,
        None,
        Some(oversized.to_string_lossy().into()),
        None,
        None,
    )
    .await
    .is_err());

    // Valid PNG attachment encrypted, uploaded to chat-media, decrypted by Bob into privatetalk-media://
    let media_file = dir.path().join("clip.png");
    let plain_media = b"\x89PNG\r\n\x1a\nhello-e2ee-media";
    fs::write(&media_file, plain_media).expect("write png");

    let sent = message_send_core(
        &alice_state,
        &conv1.id,
        Some("Photo attached".into()),
        Some(media_file.to_string_lossy().into()),
        None,
        None,
    )
    .await
    .expect("send media msg");
    assert!(sent.attachment.is_some());

    let bob_msgs = message_list_core(&bob_state, &conv1.id, 50, None, None)
        .await
        .expect("bob reads media msg");
    assert_eq!(bob_msgs.len(), 1);
    let url = bob_msgs[0].attachment.as_ref().expect("att").media_url.as_deref().expect("media_url");
    let uri_path = url
        .strip_prefix("http://privatetalk-media.localhost")
        .or_else(|| url.strip_prefix("privatetalk-media://localhost"))
        .expect("valid media_url prefix");
    // Lazy media loading: cache miss until requested, then load_verified_media_bytes populates cache.
    assert_eq!(handle_media_protocol(&bob_state, uri_path).status().as_u16(), 404);
    let cid_uuid = uuid::Uuid::parse_str(&conv1.id).unwrap();
    let mid_uuid = uuid::Uuid::parse_str(&sent.id).unwrap();
    let (loaded_entry, _) = load_verified_media_bytes(&bob_state, cid_uuid, mid_uuid)
        .await
        .expect("lazy load decrypts media");
    assert_eq!(loaded_entry.bytes.as_slice(), plain_media);
    let proto_resp = handle_media_protocol(&bob_state, uri_path);
    assert_eq!(proto_resp.status().as_u16(), 200);
    assert_eq!(proto_resp.body().as_slice(), plain_media);

    // Removing media message deletes storage blob & evicts in-memory cache
    let removed = message_remove_core(&alice_state, &sent.id)
        .await
        .expect("remove media msg");
    assert!(removed.is_removed);
    let bob_after_remove = message_list_core(&bob_state, &conv1.id, 50, None, None)
        .await
        .expect("bob after remove");
    assert!(bob_after_remove[0].is_removed);
    assert_eq!(handle_media_protocol(&bob_state, uri_path).status().as_u16(), 404);

    // Simulate app restart via Windows DPAPI restore
    let restored_state = AppState::new_for_test(alice_dpapi, shared_backend);
    let restored_user = auth_restore_session_state_core(&restored_state)
        .await
        .expect("restore dpapi")
        .profile
        .expect("session exists");
    assert_eq!(restored_user.username, "alice_d");
    assert_eq!(restored_user.display_name, "Alice Renamed");
}

#[tokio::test]
async fn leaving_group_immediately_evicts_media_bytes_and_descriptors_and_fails_closed() {
    let dir = tempdir().expect("tempdir");
    let shared_backend = SupabaseClient::new_local();
    let host_state = AppState::new_for_test(dir.path().join("host_evict.dpapi"), shared_backend.clone());
    let member_state = AppState::new_for_test(dir.path().join("member_evict.dpapi"), shared_backend);

    let _host = auth_register_core(
        &host_state,
        RegisterArgs {
            username: "host_ev".into(),
            password: "host-password-123".into(),
            display_name: "Host".into(),
        },
    )
    .await
    .unwrap();
    let member = auth_register_core(
        &member_state,
        RegisterArgs {
            username: "member_ev".into(),
            password: "member-password-123".into(),
            display_name: "Member".into(),
        },
    )
    .await
    .unwrap();

    contact_add_by_username_core(&host_state, "member_ev")
        .await
        .unwrap();
    let host_ev_id = host_state.active_session().unwrap().user_id.to_string();
    contact_respond_request_core(&member_state, &host_ev_id, true)
        .await
        .unwrap();
    let group = conversation_create_group_core(&host_state, "Evict Group", vec![member.id.clone()])
        .await
        .unwrap();

    let media_file = dir.path().join("group_secret.png");
    let plain_media = b"\x89PNG\r\n\x1a\ngroup-secret-bytes";
    fs::write(&media_file, plain_media).unwrap();
    let sent = message_send_core(
        &host_state,
        &group.id,
        Some("Secret img".into()),
        Some(media_file.to_string_lossy().into()),
        None,
        None,
    )
    .await
    .unwrap();

    let cid = uuid::Uuid::parse_str(&group.id).unwrap();
    let mid = uuid::Uuid::parse_str(&sent.id).unwrap();
    let uri_path = format!("/{cid}/{mid}");

    // Member lists and loads the group image into both descriptor & media caches.
    let _ = message_list_core(&member_state, &group.id, 50, None, None).await.unwrap();
    let (loaded, _) = load_verified_media_bytes(&member_state, cid, mid)
        .await
        .expect("member loads group media before leave");
    assert_eq!(loaded.bytes.as_slice(), plain_media);
    assert_eq!(handle_media_protocol(&member_state, &uri_path).status().as_u16(), 200);

    // Member leaves group -> caches and keys must be purged immediately.
    conversation_leave_group_core(&member_state, &group.id)
        .await
        .expect("member leaves group");

    assert!(member_state.media_cache.get(cid, mid).is_none());
    assert!(member_state.media_descriptor_cache.get(cid, mid).is_none());
    assert_eq!(handle_media_protocol(&member_state, &uri_path).status().as_u16(), 404);
    assert!(
        load_verified_media_bytes(&member_state, cid, mid).await.is_err(),
        "post-leave media fetch must fail closed"
    );
}

#[tokio::test]
async fn pasted_image_attachment_encrypts_valid_images_and_fails_closed_on_invalid_inputs() {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use private_talk_lib::commands::messages::PastedAttachmentInput;

    let dir = tempdir().expect("tempdir");
    let shared_backend = SupabaseClient::new_local();
    let alice_state = AppState::new_for_test(dir.path().join("alice_paste.dpapi"), shared_backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob_paste.dpapi"), shared_backend);

    auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_paste".into(),
            password: "alice-password-123".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .unwrap();
    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_paste".into(),
            password: "bob-password-123".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .unwrap();
    contact_add_by_username_core(&alice_state, "bob_paste")
        .await
        .unwrap();
    let alice_paste_id = alice_state.active_session().unwrap().user_id.to_string();
    contact_respond_request_core(&bob_state, &alice_paste_id, true)
        .await
        .unwrap();
    let conv = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .unwrap();

    // 1. Invalid base64 -> INVALID_ATTACHMENT
    let bad_b64 = message_send_core(
        &alice_state,
        &conv.id,
        None,
        None,
        None,
        Some(PastedAttachmentInput {
            file_name: "clip.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: "not!valid!base64".into(),
        }),
    )
    .await
    .expect_err("invalid base64 must fail");
    assert_eq!(bad_b64.code, "INVALID_ATTACHMENT");

    // 2. Spoofed MIME: HTML/EXE bytes claiming image/png -> UNSUPPORTED_MEDIA
    let spoofed_html = message_send_core(
        &alice_state,
        &conv.id,
        None,
        None,
        None,
        Some(PastedAttachmentInput {
            file_name: "evil.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: B64.encode(b"<html><script>alert(1)</script></html>"),
        }),
    )
    .await
    .expect_err("spoofed HTML claiming PNG must fail");
    assert_eq!(spoofed_html.code, "UNSUPPORTED_MEDIA");

    // 3. Mismatched MIME: JPEG bytes claiming image/png -> UNSUPPORTED_MEDIA
    let mismatched_mime = message_send_core(
        &alice_state,
        &conv.id,
        None,
        None,
        None,
        Some(PastedAttachmentInput {
            file_name: "photo.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: B64.encode(b"\xFF\xD8\xFF\xE0jpeg-payload"),
        }),
    )
    .await
    .expect_err("mismatched MIME must fail");
    assert_eq!(mismatched_mime.code, "UNSUPPORTED_MEDIA");

    // 4. Oversized payload (> 50 MB) -> FILE_TOO_LARGE
    let oversized_b64 = "A".repeat((50 * 1024 * 1024usize).div_ceil(3) * 4 + 4);
    let oversized_err = message_send_core(
        &alice_state,
        &conv.id,
        None,
        None,
        None,
        Some(PastedAttachmentInput {
            file_name: "huge.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: oversized_b64,
        }),
    )
    .await
    .expect_err("oversized pasted image must fail");
    assert_eq!(oversized_err.code, "FILE_TOO_LARGE");

    // 5. Simultaneous attachment_path and pasted_attachment -> INVALID_ATTACHMENT
    let disk_file = dir.path().join("disk.png");
    fs::write(&disk_file, b"\x89PNG\r\n\x1a\ndisk").unwrap();
    let both_err = message_send_core(
        &alice_state,
        &conv.id,
        None,
        Some(disk_file.to_string_lossy().into()),
        None,
        Some(PastedAttachmentInput {
            file_name: "clip.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: B64.encode(b"\x89PNG\r\n\x1a\nclip"),
        }),
    )
    .await
    .expect_err("both attachment_path and pasted_attachment must fail");
    assert_eq!(both_err.code, "INVALID_ATTACHMENT");

    // 6. Positive: valid PNG, JPEG, WEBP, GIF encrypt, upload, cache, and decrypt cleanly
    let cases: [(&str, &str, &[u8]); 4] = [
        ("../../clip.png", "image/png", b"\x89PNG\r\n\x1a\npng-bytes"),
        ("photo.jpg", "image/jpeg", b"\xFF\xD8\xFF\xE0jpg-bytes"),
        ("sticker.webp", "image/webp", b"RIFF\x00\x00\x00\x00WEBPwebp"),
        ("anim.gif", "image/gif", b"GIF89a-gif-bytes"),
    ];
    let cid_uuid = uuid::Uuid::parse_str(&conv.id).unwrap();
    for (fname, mime, payload) in cases {
        let sent = message_send_core(
            &alice_state,
            &conv.id,
            None,
            None,
            None,
            Some(PastedAttachmentInput {
                file_name: fname.into(),
                mime_type: mime.into(),
                bytes_base64: B64.encode(payload),
            }),
        )
        .await
        .expect("valid pasted image must send");
        let att = sent.attachment.expect("attachment present");
        assert_eq!(att.mime_type, mime);
        assert!(!att.file_name.contains(".."));

        let mid_uuid = uuid::Uuid::parse_str(&sent.id).unwrap();
        let (loaded, _) = load_verified_media_bytes(&bob_state, cid_uuid, mid_uuid)
            .await
            .expect("bob decrypts pasted media");
        assert_eq!(loaded.bytes.as_slice(), payload);
        let resp = handle_media_protocol(&bob_state, &format!("/{cid_uuid}/{mid_uuid}"));
        assert_eq!(resp.status().as_u16(), 200);
        assert_eq!(resp.body().as_slice(), payload);
    }
}
