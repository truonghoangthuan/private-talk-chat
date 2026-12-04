use chrono::{Duration, Utc};
use tempfile::tempdir;
use uuid::Uuid;

use private_talk_lib::commands::auth::{
    auth_change_password_core, auth_generate_recovery_key_core, auth_login_core,
    auth_recover_account_core, auth_register_core, LoginArgs, RegisterArgs,
};
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_block_core, contact_respond_request_core,
};
use private_talk_lib::commands::conversations::{
    conversation_create_group_core, conversation_start_direct_core,
};
use private_talk_lib::commands::messages::{
    message_send_core, message_toggle_reaction_core, PastedAttachmentInput,
};
use private_talk_lib::commands::AppState;
use private_talk_lib::supabase::SupabaseClient;

#[tokio::test]
async fn us1_recovery_lockout_persists_blocks_valid_key_and_recovers_after_expiry() {
    let dir = tempdir().expect("tempdir");
    let client = SupabaseClient::new_local();
    let state = AppState::new_for_test(dir.path().join("session.dpapi"), client);

    let profile = auth_register_core(
        &state,
        RegisterArgs {
            username: "rec_user".into(),
            password: "Password123!".into(),
            display_name: "Rec User".into(),
        },
    )
    .await
    .expect("register");
    let uid = Uuid::parse_str(&profile.id).expect("uuid");
    let generated = auth_generate_recovery_key_core(&state, "Password123!")
        .await
        .expect("generate recovery key");

    // 5 consecutive invalid recovery attempts -> 6th attempt even with valid key is rate-limited
    for i in 1..=5 {
        let err = auth_recover_account_core(
            &state,
            "rec_user",
            "0000-0000-0000-0000-0000-0000-0000-0000",
            "NewPassword123!",
        )
        .await
        .expect_err("invalid recovery key must fail");
        assert_eq!(err.code, "INVALID_RECOVERY_KEY", "attempt {i} must be rejected");
    }

    let locked_until_before = {
        let store = state.supabase.local_store.lock().expect("store");
        let b = store.profile_key_backups.get(&uid).expect("backup");
        assert_eq!(b.recovery_failed_attempts, 5);
        b.recovery_locked_until.expect("locked_until set")
    };

    // Valid key during active lockout must fail with RECOVERY_RATE_LIMITED and NOT extend cooldown
    let rate_err = auth_recover_account_core(
        &state,
        "rec_user",
        &generated.recovery_key,
        "NewPassword123!",
    )
    .await
    .expect_err("valid key during lockout must be rejected");
    assert_eq!(rate_err.code, "RECOVERY_RATE_LIMITED");

    {
        let store = state.supabase.local_store.lock().expect("store");
        let b = store.profile_key_backups.get(&uid).expect("backup");
        assert_eq!(b.recovery_failed_attempts, 5);
        assert_eq!(b.recovery_locked_until, Some(locked_until_before));
    }

    // Expire lockout and confirm valid key succeeds and resets counter
    {
        let mut store = state.supabase.local_store.lock().expect("store");
        let b = store.profile_key_backups.get_mut(&uid).expect("backup");
        b.recovery_locked_until = Some(Utc::now() - Duration::seconds(1));
    }

    let recovered = auth_recover_account_core(
        &state,
        "rec_user",
        &generated.recovery_key,
        "RecoveredPass123!",
    )
    .await
    .expect("recovery after expiry must succeed");
    assert_eq!(recovered.id, profile.id);

    let store = state.supabase.local_store.lock().expect("store");
    let b = store.profile_key_backups.get(&uid).expect("backup");
    assert_eq!(b.recovery_failed_attempts, 0);
    assert!(b.recovery_locked_until.is_none());
}

#[tokio::test]
async fn us1_atomic_password_change_rejects_mismatch_or_missing_backup_with_zero_divergence() {
    let dir = tempdir().expect("tempdir");
    let client = SupabaseClient::new_local();
    let state = AppState::new_for_test(dir.path().join("session.dpapi"), client);

    let profile = auth_register_core(
        &state,
        RegisterArgs {
            username: "pw_user".into(),
            password: "OldPassword123!".into(),
            display_name: "PW User".into(),
        },
    )
    .await
    .expect("register");
    let uid = Uuid::parse_str(&profile.id).expect("uuid");

    let (orig_pw, orig_wrapped, orig_salt) = {
        let store = state.supabase.local_store.lock().expect("store");
        let (_, pw) = store.auth_passwords.get("pw_user").expect("pw").clone();
        let b = store.profile_key_backups.get(&uid).expect("backup");
        (pw, b.wrapped_priv_keys.clone(), b.kdf_salt.clone())
    };

    // Wrong current password leaves both auth_passwords and key backup untouched
    let err = auth_change_password_core(&state, "WrongPassword!", "NewPassword123!")
        .await
        .expect_err("wrong password must fail");
    assert!(!err.code.is_empty());

    {
        let store = state.supabase.local_store.lock().expect("store");
        let (_, pw) = store.auth_passwords.get("pw_user").expect("pw");
        let b = store.profile_key_backups.get(&uid).expect("backup");
        assert_eq!(pw, &orig_pw);
        assert_eq!(b.wrapped_priv_keys, orig_wrapped);
        assert_eq!(b.kdf_salt, orig_salt);
    }

    // Missing backup simulates server-side failure: auth_passwords must NOT diverge
    let removed_backup = {
        let mut store = state.supabase.local_store.lock().expect("store");
        store.profile_key_backups.remove(&uid).expect("backup")
    };
    let err2 = auth_change_password_core(&state, "OldPassword123!", "NewPassword123!")
        .await
        .expect_err("missing backup must fail atomically");
    assert_eq!(err2.code, "NOT_FOUND");
    {
        let mut store = state.supabase.local_store.lock().expect("store");
        let (_, pw) = store.auth_passwords.get("pw_user").expect("pw");
        assert_eq!(pw, &orig_pw, "auth password must not diverge on failure");
        store.profile_key_backups.insert(uid, removed_backup);
    }

    // Valid password change updates both and allows login with new password
    auth_change_password_core(&state, "OldPassword123!", "NewPassword123!")
        .await
        .expect("valid password change");
    let logged_in = auth_login_core(
        &state,
        LoginArgs {
            username: "pw_user".into(),
            password: "NewPassword123!".into(),
        },
    )
    .await
    .expect("login with new password");
    assert_eq!(logged_in.id, profile.id);
}

#[tokio::test]
async fn us1_direct_chat_block_rejects_send_media_and_reactions_while_group_continues() {
    let dir_a = tempdir().expect("dir_a");
    let dir_b = tempdir().expect("dir_b");
    let client = SupabaseClient::new_local();
    let state_a = AppState::new_for_test(dir_a.path().join("a.dpapi"), client.clone());
    let state_b = AppState::new_for_test(dir_b.path().join("b.dpapi"), client.clone());

    let user_a = auth_register_core(
        &state_a,
        RegisterArgs {
            username: "dm_alice".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("reg a");
    let user_b = auth_register_core(
        &state_b,
        RegisterArgs {
            username: "dm_bob".into(),
            password: "Password123!".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .expect("reg b");

    contact_add_by_username_core(&state_a, "dm_bob")
        .await
        .expect("send req");
    contact_respond_request_core(&state_b, &user_a.id, true)
        .await
        .expect("accept req");

    let dm = conversation_start_direct_core(&state_a, &user_b.id)
        .await
        .expect("create dm");
    let group = conversation_create_group_core(
        &state_a,
        "Shared Group",
        vec![user_b.id.clone()],
    )
    .await
    .expect("create group");

    let pre_block_msg = message_send_core(&state_a, &dm.id, Some("before block".into()), None, None, None)
        .await
        .expect("pre-block dm message");

    // Alice blocks Bob
    contact_block_core(&state_a, &user_b.id)
        .await
        .expect("block bob");

    // 1. Both sides fail closed on DM text send
    let err_a = message_send_core(&state_a, &dm.id, Some("after block".into()), None, None, None)
        .await
        .expect_err("blocker send must fail");
    assert_eq!(err_a.code, "FORBIDDEN");
    let err_b = message_send_core(&state_b, &dm.id, Some("after block".into()), None, None, None)
        .await
        .expect_err("blocked send must fail");
    assert_eq!(err_b.code, "FORBIDDEN");

    // 2. Both sides fail closed on DM media upload (chat-media)
    let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let pasted = PastedAttachmentInput {
        file_name: "dot.png".into(),
        mime_type: "image/png".into(),
        bytes_base64: tiny_png_b64.into(),
    };
    let media_err = message_send_core(&state_b, &dm.id, None, None, None, Some(pasted))
        .await
        .expect_err("blocked media upload must fail");
    assert_eq!(media_err.code, "FORBIDDEN");

    // 3. Both sides fail closed on DM reactions
    let react_err_a = message_toggle_reaction_core(&state_a, &dm.id, &pre_block_msg.id, "👍")
        .await
        .expect_err("blocker reaction must fail");
    assert_eq!(react_err_a.code, "FORBIDDEN");
    let react_err_b = message_toggle_reaction_core(&state_b, &dm.id, &pre_block_msg.id, "👍")
        .await
        .expect_err("blocked reaction must fail");
    assert_eq!(react_err_b.code, "FORBIDDEN");

    // 4. Shared group chat remains unaffected
    let grp_msg = message_send_core(&state_b, &group.id, Some("group still works".into()), None, None, None)
        .await
        .expect("group message must succeed despite DM block");
    assert_eq!(grp_msg.text.as_deref(), Some("group still works"));
}

#[tokio::test]
async fn us2_atomic_group_add_rejects_missing_epoch_coverage_without_keyless_member() {
    let dir_a = tempdir().expect("dir_a");
    let dir_b = tempdir().expect("dir_b");
    let client = SupabaseClient::new_local();
    let state_a = AppState::new_for_test(dir_a.path().join("a.dpapi"), client.clone());
    let state_b = AppState::new_for_test(dir_b.path().join("b.dpapi"), client.clone());

    let user_a = auth_register_core(
        &state_a,
        RegisterArgs {
            username: "grp_alice".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("reg a");
    let user_b = auth_register_core(
        &state_b,
        RegisterArgs {
            username: "grp_bob".into(),
            password: "Password123!".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .expect("reg b");
    let uid_b = Uuid::parse_str(&user_b.id).expect("uid_b");

    contact_add_by_username_core(&state_a, "grp_bob")
        .await
        .expect("send req");
    contact_respond_request_core(&state_b, &user_a.id, true)
        .await
        .expect("accept req");

    let group = conversation_create_group_core(&state_a, "Atomic Group", vec![])
        .await
        .expect("create group");
    let gid = Uuid::parse_str(&group.id).expect("gid");

    // Simulate missing epoch 1 key in caller's cache and no wrapped key on server
    {
        let mut store = state_a.supabase.local_store.lock().expect("store");
        store.member_keys.retain(|k| k.conversation_id != gid);
    }
    let uid_a = Uuid::parse_str(&user_a.id).expect("uid_a");
    state_a
        .mutate_session_for_user(uid_a, move |cur| {
            cur.cached_epoch_keys.clear();
        })
        .await
        .expect("clear keys");

    let err = private_talk_lib::commands::conversations::conversation_add_group_member_core(
        &state_a,
        &group.id,
        &user_b.id,
    )
    .await
    .expect_err("missing epoch key must fail closed");
    assert!(!err.code.is_empty());

    let store = state_a.supabase.local_store.lock().expect("store");
    assert!(
        !store
            .members
            .iter()
            .any(|m| m.conversation_id == gid && m.user_id == uid_b),
        "target must NOT be inserted as a keyless member"
    );
}

#[tokio::test]
async fn us2_group_leave_purges_caches_and_outbox_for_departed_group() {
    use private_talk_lib::commands::conversations::conversation_leave_group_core;
    use private_talk_lib::commands::outbox::outbox_enqueue_core;

    let dir_a = tempdir().expect("dir_a");
    let dir_b = tempdir().expect("dir_b");
    let client = SupabaseClient::new_local();
    let state_a = AppState::new_for_test(dir_a.path().join("a.dpapi"), client.clone());
    let state_b = AppState::new_for_test(dir_b.path().join("b.dpapi"), client.clone());

    let user_a = auth_register_core(
        &state_a,
        RegisterArgs {
            username: "lv_alice".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("reg a");
    let user_b = auth_register_core(
        &state_b,
        RegisterArgs {
            username: "lv_bob".into(),
            password: "Password123!".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .expect("reg b");

    contact_add_by_username_core(&state_a, "lv_bob")
        .await
        .expect("send req");
    contact_respond_request_core(&state_b, &user_a.id, true)
        .await
        .expect("accept req");

    let group = conversation_create_group_core(&state_a, "Leave Group", vec![user_b.id.clone()])
        .await
        .expect("create group");
    let gid = Uuid::parse_str(&group.id).expect("gid");

    let _ = outbox_enqueue_core(&state_b, &group.id, Some("queued before leave".into()), None, None, None)
        .await
        .expect("enqueue");
    assert_eq!(state_b.active_session().unwrap().outbox.len(), 1);

    let outbox_changed = conversation_leave_group_core(&state_b, &group.id)
        .await
        .expect("leave group");
    assert!(outbox_changed);

    let sess_b = state_b.active_session().unwrap();
    assert!(sess_b.outbox.is_empty());
    assert!(!sess_b
        .cached_epoch_keys
        .keys()
        .any(|k| k.starts_with(&format!("{gid}:"))));
}

#[tokio::test]
async fn us2_login_clears_caches_recovery_preserves_outbox_and_mentions_only_persists() {
    use private_talk_lib::commands::auth::auth_logout_core;
    use private_talk_lib::commands::outbox::outbox_enqueue_core;
    use private_talk_lib::commands::preferences_update_core;
    use private_talk_lib::platform::dpapi::ConversationAlertMode;
    use std::collections::HashMap;

    let dir = tempdir().expect("dir");
    let client = SupabaseClient::new_local();
    let state = AppState::new_for_test(dir.path().join("s.dpapi"), client.clone());

    let _user1 = auth_register_core(
        &state,
        RegisterArgs {
            username: "u_one".into(),
            password: "Password123!".into(),
            display_name: "One".into(),
        },
    )
    .await
    .expect("reg 1");
    let cid = Uuid::new_v4();
    let mut modes = HashMap::new();
    modes.insert(cid.to_string(), ConversationAlertMode::MentionsOnly);
    preferences_update_core(&state, None, None, None, None, None, None, Some(modes))
        .await
        .expect("set mentions_only");

    // Seed profile_cache & recovery key
    let rec = auth_generate_recovery_key_core(&state, "Password123!")
        .await
        .expect("gen recovery");
    let stale_id = Uuid::new_v4();
    state.profile_cache.insert(private_talk_lib::supabase::ProfileRow {
        id: stale_id,
        username: "stale".into(),
        display_name: "Stale".into(),
        avatar_path: None,
        public_enc_key: vec![0u8; 32],
        public_sign_key: vec![0u8; 32],
        share_last_active: true,
        last_active_at: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    });
    assert!(state.profile_cache.get(stale_id).is_some());

    // Logout & login again -> MentionsOnly persists and stale cache is cleared
    auth_logout_core(&state).await.expect("logout");
    auth_login_core(
        &state,
        LoginArgs {
            username: "u_one".into(),
            password: "Password123!".into(),
        },
    )
    .await
    .expect("login");
    assert!(state.profile_cache.get(stale_id).is_none());
    let sess = state.active_session().expect("session");
    assert_eq!(
        sess.conversation_alert_modes.get(&cid).copied(),
        Some(ConversationAlertMode::MentionsOnly)
    );

    // Enqueue outbox item and recover account -> same-user outbox preserved
    let _ = outbox_enqueue_core(&state, &cid.to_string(), Some("recover flush me".into()), None, None, None)
        .await
        .expect("enqueue");
    auth_recover_account_core(&state, "u_one", &rec.recovery_key, "RecoveredPass123!")
        .await
        .expect("recover");
    let after_recover = state.active_session().expect("session");
    assert_eq!(after_recover.outbox.len(), 1);
    assert_eq!(after_recover.outbox[0].text.as_deref(), Some("recover flush me"));
}

#[tokio::test]
async fn us3_composite_cursor_pagination_handles_same_millisecond_messages_without_gaps() {
    use private_talk_lib::commands::messages::message_list_core;
    use private_talk_lib::supabase::MessageRow;
    use std::collections::HashSet;

    let dir = tempdir().expect("dir");
    let client = SupabaseClient::new_local();
    let state = AppState::new_for_test(dir.path().join("s.dpapi"), client);

    let user = auth_register_core(
        &state,
        RegisterArgs {
            username: "pg_alice".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("reg");
    let uid = Uuid::parse_str(&user.id).unwrap();
    let conv = conversation_create_group_core(&state, "Burst Group", vec![])
        .await
        .expect("group");
    let cid = Uuid::parse_str(&conv.id).unwrap();

    // Insert 7 messages sharing the exact same millisecond timestamp
    let same_ts = Utc::now();
    {
        let mut store = state.supabase.local_store.lock().expect("store");
        for _ in 0..7 {
            store.messages.push(MessageRow {
                id: Uuid::new_v4(),
                conversation_id: cid,
                sender_id: uid,
                epoch: 1,
                nonce: None,
                ciphertext: None,
                signature: None,
                media_object_path: None,
                is_edited: false,
                edited_at: None,
                is_removed: true,
                removed_at: Some(same_ts),
                expires_at: None,
                created_at: same_ts,
            });
        }
    }

    let page1 = message_list_core(&state, &conv.id, 3, None, None)
        .await
        .expect("page1");
    assert_eq!(page1.len(), 3);
    let page2 = message_list_core(
        &state,
        &conv.id,
        3,
        Some(page1[0].created_at.to_rfc3339()),
        Some(page1[0].id.clone()),
    )
    .await
    .expect("page2");
    assert_eq!(page2.len(), 3);
    let page3 = message_list_core(
        &state,
        &conv.id,
        3,
        Some(page2[0].created_at.to_rfc3339()),
        Some(page2[0].id.clone()),
    )
    .await
    .expect("page3");
    assert_eq!(page3.len(), 1);

    let seen: HashSet<String> = page1
        .into_iter()
        .chain(page2)
        .chain(page3)
        .map(|m| m.id)
        .collect();
    assert_eq!(seen.len(), 7, "all 7 same-ms messages must be returned with zero duplicates");
}

#[tokio::test]
async fn us3_outbox_attachment_kind_and_backoff_delays_and_lock_noop() {
    use private_talk_lib::commands::outbox::{
        compute_outbox_retry_delay, outbox_enqueue_core, schedule_outbox_retry_for_state,
    };
    use private_talk_lib::commands::AttachmentKind;
    use std::sync::Arc;
    use std::time::Duration;

    assert_eq!(compute_outbox_retry_delay(Duration::from_secs(2), 1), Duration::from_secs(2));
    assert_eq!(compute_outbox_retry_delay(Duration::from_secs(2), 2), Duration::from_secs(4));
    assert_eq!(compute_outbox_retry_delay(Duration::from_secs(2), 3), Duration::from_secs(8));

    let dir = tempdir().expect("dir");
    let client = SupabaseClient::new_local();
    let mut state = AppState::new_for_test(dir.path().join("s.dpapi"), client);
    state.outbox_retry_base_delay = Duration::from_millis(10);
    let state = Arc::new(state);

    let _ = auth_register_core(
        &state,
        RegisterArgs {
            username: "ob_user".into(),
            password: "Password123!".into(),
            display_name: "OB".into(),
        },
    )
    .await
    .expect("reg");

    let cid = Uuid::new_v4().to_string();
    let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let img_item = outbox_enqueue_core(
        &state,
        &cid,
        None,
        None,
        None,
        Some(PastedAttachmentInput {
            file_name: "pic.png".into(),
            mime_type: "image/png".into(),
            bytes_base64: tiny_png_b64.into(),
        }),
    )
    .await
    .expect("enqueue image");
    assert_eq!(img_item.attachment_kind, Some(AttachmentKind::Image));
    assert_eq!(img_item.attachment_mime_type.as_deref(), Some("image/png"));

    let vid_path = dir.path().join("clip.mp4");
    std::fs::write(&vid_path, b"ftypmp42").expect("write mp4");
    let vid_item = outbox_enqueue_core(
        &state,
        &cid,
        None,
        Some(vid_path.to_string_lossy().to_string()),
        None,
        None,
    )
    .await
    .expect("enqueue video");
    assert_eq!(vid_item.attachment_kind, Some(AttachmentKind::Video));

    // Lock session, schedule retry, verify it deduplicates and safely no-ops
    private_talk_lib::commands::auth::auth_lock_session_core(&state)
        .await
        .expect("lock");
    schedule_outbox_retry_for_state(Arc::clone(&state), 1);
    schedule_outbox_retry_for_state(Arc::clone(&state), 1);
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(!state
        .outbox_retry_scheduled
        .load(std::sync::atomic::Ordering::SeqCst));
}

#[test]
fn us4_search_index_with_limits_evicts_oldest_and_respects_byte_cap() {
    use private_talk_lib::state::search_index::{IndexedMessage, SearchIndex};
    use zeroize::Zeroizing;

    let idx = SearchIndex::with_limits(3, 1024);
    let cid = Uuid::new_v4();
    let sid = Uuid::new_v4();
    let mut ids = Vec::new();
    for i in 0..5 {
        let mid = Uuid::new_v4();
        ids.push(mid);
        let text = format!("msg-{i}-payload");
        idx.upsert_indexed(IndexedMessage {
            message_id: mid,
            conversation_id: cid,
            sender_id: sid,
            sender_username: "alice".into(),
            sender_username_lower: "alice".into(),
            sender_display_name: "Alice".into(),
            sender_display_name_lower: "alice".into(),
            created_at: Utc::now(),
            text_lower: Zeroizing::new(text.to_lowercase()),
            text: Zeroizing::new(text),
            file_name: None,
            file_name_lower: None,
            attachment_kind: None,
            attachment_mime_type: None,
            attachment_size_bytes: None,
            attachment_is_executable: false,
            attachment_is_spoiler: false,
            attachment_width: None,
            attachment_height: None,
            expires_at: None,
            extracted_urls: Vec::new(),
        });
    }
    assert_eq!(idx.entry_count(), 3);
    assert!(idx.total_bytes() <= 1024);
    // Oldest two (msg-0, msg-1) evicted; newest three remain
    let (hits0, _) = idx.search("msg-0", None, 10);
    assert!(hits0.is_empty());
    let (hits4, _) = idx.search("msg-4", None, 10);
    assert_eq!(hits4.len(), 1);

    idx.clear();
    assert_eq!(idx.entry_count(), 0);
    assert_eq!(idx.total_bytes(), 0);
}

#[tokio::test]
async fn us4_global_search_caps_at_200_and_message_remove_returns_wiped_dto() {
    use private_talk_lib::commands::messages::{
        message_remove_core, search_messages_core,
    };
    use private_talk_lib::crypto::aead::{
        encrypt_and_sign_message, DecryptionStatus, EncryptedMessageEnvelope,
    };
    use private_talk_lib::supabase::MessageRow;

    let dir = tempdir().expect("dir");
    let client = SupabaseClient::new_local();
    let state = AppState::new_for_test(dir.path().join("s.dpapi"), client);

    let user = auth_register_core(
        &state,
        RegisterArgs {
            username: "sr_alice".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("reg");
    let uid = Uuid::parse_str(&user.id).unwrap();
    let conv = conversation_create_group_core(&state, "Large History", vec![])
        .await
        .expect("group");
    let cid = Uuid::parse_str(&conv.id).unwrap();

    // Send one real message and verify message_remove_core returns DecryptionStatus::Removed directly
    let real_msg = message_send_core(&state, &conv.id, Some("remove me".into()), None, None, None)
        .await
        .expect("send");
    let wiped = message_remove_core(&state, &real_msg.id)
        .await
        .expect("remove");
    assert_eq!(wiped.status, DecryptionStatus::Removed);
    assert!(wiped.is_removed);
    assert!(wiped.text.is_none());

    // Seed 250 encrypted messages to verify global search caps initial hydration at 200
    let sess = state.active_session().unwrap();
    let ep_key = *sess.cached_epoch_keys.get(&format!("{cid}:1")).unwrap();
    let base_ts = Utc::now() - Duration::seconds(500);
    {
        let mut store = state.supabase.local_store.lock().expect("store");
        for i in 0..250 {
            let mid = Uuid::new_v4();
            let text = format!("needle-{i}");
            let env = EncryptedMessageEnvelope {
                text: Some(text),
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
                cid,
                mid,
                1,
                &ep_key,
                &sess.ed25519_private_key,
                &env,
            )
            .expect("enc");
            store.messages.push(MessageRow {
                id: mid,
                conversation_id: cid,
                sender_id: uid,
                epoch: 1,
                nonce: Some(enc.nonce.to_vec()),
                ciphertext: Some(enc.ciphertext),
                signature: Some(enc.signature.to_vec()),
                media_object_path: None,
                is_edited: false,
                edited_at: None,
                is_removed: false,
                removed_at: None,
                expires_at: None,
                created_at: base_ts + Duration::seconds(i as i64),
            });
        }
    }

    let res = search_messages_core(&state, "needle-", None, 200)
        .await
        .expect("global search");
    assert_eq!(state.search_index.hydrated_count(cid), 200);
    assert_eq!(res.total_matches, 199);

    // Single-conversation search progressively scans older pages beyond 200
    let single_res = search_messages_core(&state, "needle-0", Some(&conv.id), 50)
        .await
        .expect("single-conv progressive search");
    assert_eq!(single_res.hits.len(), 1);
    assert_eq!(state.search_index.hydrated_count(cid), 251);
}
