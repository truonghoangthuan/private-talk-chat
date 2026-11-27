use private_talk_lib::commands::auth::{
    auth_lock_session_core, auth_register_core, auth_restore_session_state_core,
    auth_unlock_session_core, RegisterArgs,
};
use private_talk_lib::commands::contacts::contact_add_by_username_core;
use private_talk_lib::commands::conversations::conversation_start_direct_core;
use private_talk_lib::commands::messages::message_send_core;
use private_talk_lib::commands::{
    compute_total_unread, preferences_update_core, AppState, SessionRestoreStatus,
};
use private_talk_lib::handle_media_protocol;
use private_talk_lib::platform::dpapi::{epoch_cache_key, load_session_from_path};
use private_talk_lib::platform::notifications::format_notification_content;
use private_talk_lib::platform::preferences::NotificationPrivacyMode;
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;
use uuid::Uuid;
use zeroize::Zeroizing;

#[tokio::test]
async fn quick_lock_zeroizes_keys_purges_caches_blocks_ipc_and_persists_across_restart() {
    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("alice.dpapi");
    let supabase = SupabaseClient::new_local();
    let state = AppState::new_for_test(session_path.clone(), supabase.clone());

    let profile = auth_register_core(
        &state,
        RegisterArgs {
            username: "alice_lock".into(),
            password: "Password123!".into(),
            display_name: "Alice Lock".into(),
        },
    )
    .await
    .unwrap();
    let uid = Uuid::parse_str(&profile.id).unwrap();

    // Seed RAM caches + epoch key
    let cid = Uuid::new_v4();
    let mid = Uuid::new_v4();
    state.media_cache.insert(
        cid,
        mid,
        "image/png".into(),
        Zeroizing::new(vec![1, 2, 3, 4]),
    );
    state.avatar_cache.insert(
        format!("{uid}/avatar.png"),
        "image/png".into(),
        vec![0x89, b'P', b'N', b'G'],
    );
    state
        .mutate_session_for_user(uid, move |cur| {
            cur.cached_epoch_keys
                .insert(epoch_cache_key(cid, 1), [0xAB; 32]);
        })
        .await
        .unwrap();

    // Lock session
    let locked_dto = auth_lock_session_core(&state).await.unwrap();
    assert!(matches!(locked_dto.status, SessionRestoreStatus::Locked));
    assert_eq!(locked_dto.locked_username.as_deref(), Some("alice_lock"));

    // Verify RAM keys zeroized & caches purged
    let ram_sess = state.active_session().unwrap();
    assert!(ram_sess.is_locked);
    assert_eq!(ram_sess.x25519_private_key, [0u8; 32]);
    assert_eq!(ram_sess.ed25519_private_key, [0u8; 32]);
    assert!(ram_sess.cached_epoch_keys.is_empty());
    assert!(state.media_cache.get(cid, mid).is_none());
    assert!(state
        .avatar_cache
        .get(&format!("{uid}/avatar.png"))
        .is_none());

    // Verify disk session.dpapi has zeroized keys + is_locked = true
    let disk_sess = load_session_from_path(&session_path).unwrap().unwrap();
    assert!(disk_sess.is_locked);
    assert_eq!(disk_sess.x25519_private_key, [0u8; 32]);
    assert_eq!(disk_sess.ed25519_private_key, [0u8; 32]);
    assert!(disk_sess.cached_epoch_keys.is_empty());

    // Verify ensure_active_session fails with SESSION_LOCKED
    let Err(err) = state.ensure_active_session().await else {
        panic!("expected SESSION_LOCKED");
    };
    assert_eq!(err.code, "SESSION_LOCKED");

    // Verify privatetalk-media:// returns 403 FORBIDDEN while locked
    assert_eq!(
        handle_media_protocol(&state, &format!("/avatar/{uid}/avatar.png"))
            .status()
            .as_u16(),
        403
    );

    // Simulate app restart with fresh AppState pointing to same session.dpapi
    let restarted = AppState::new_for_test(session_path.clone(), supabase);
    let restore_dto = auth_restore_session_state_core(&restarted).await.unwrap();
    assert!(matches!(restore_dto.status, SessionRestoreStatus::Locked));
    assert!(restore_dto.profile.is_none());
    assert_eq!(restore_dto.locked_username.as_deref(), Some("alice_lock"));

    // Wrong password fails closed
    assert!(auth_unlock_session_core(&restarted, "WrongPass123!")
        .await
        .is_err());
    assert!(restarted.ensure_active_session().await.is_err());

    // Valid password unlocks and restores private keys
    let unlocked = auth_unlock_session_core(&restarted, "Password123!")
        .await
        .unwrap();
    assert!(matches!(unlocked.status, SessionRestoreStatus::Unlocked));
    assert_eq!(unlocked.profile.unwrap().username, "alice_lock");
    let active = restarted.ensure_active_session().await.unwrap();
    assert!(!active.is_locked);
    assert_ne!(active.x25519_private_key, [0u8; 32]);
    assert_ne!(active.ed25519_private_key, [0u8; 32]);
}

#[tokio::test]
async fn muted_unread_exclusion_and_locked_sealed_notification_override() {
    // Locked session forces Sealed regardless of FullPreview setting
    let (title, body) = format_notification_content(
        NotificationPrivacyMode::FullPreview,
        true,
        "Bob",
        "Top secret text",
    );
    assert_eq!(title, "Bloop");
    assert_eq!(body, "New encrypted message");

    let (title_unlocked, body_unlocked) = format_notification_content(
        NotificationPrivacyMode::SenderOnly,
        false,
        "Bob",
        "Top secret text",
    );
    assert_eq!(title_unlocked, "Bob");
    assert_eq!(body_unlocked, "New encrypted message");

    // Muted conversation excluded from compute_total_unread
    let dir = tempdir().expect("tempdir");
    let supabase = SupabaseClient::new_local();
    let alice_state = AppState::new_for_test(dir.path().join("alice.dpapi"), supabase.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob.dpapi"), supabase);

    auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_m".into(),
            password: "Password123!".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .unwrap();
    let bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_m".into(),
            password: "Password123!".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .unwrap();
    contact_add_by_username_core(&alice_state, "bob_m")
        .await
        .unwrap();
    let conv = conversation_start_direct_core(&alice_state, &bob.id)
        .await
        .unwrap();
    message_send_core(&bob_state, &conv.id, Some("Unread msg".into()), None, None, None)
        .await
        .unwrap();

    let sess_before = alice_state.ensure_active_session().await.unwrap();
    assert_eq!(compute_total_unread(&alice_state, &sess_before).await.unwrap(), 1);

    preferences_update_core(&alice_state, None, None, Some(vec![conv.id.clone()]))
        .await
        .unwrap();
    let sess_after = alice_state.ensure_active_session().await.unwrap();
    assert_eq!(compute_total_unread(&alice_state, &sess_after).await.unwrap(), 0);
}
