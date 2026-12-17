use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::Utc;
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

use private_talk_lib::commands::auth::auth_restore_session_state_core;
use private_talk_lib::commands::contacts::{
    contact_add_by_username_core, contact_respond_request_core,
};
use private_talk_lib::commands::{AppError, AppState, SessionRestoreStatus};
use private_talk_lib::platform::dpapi::{
    load_session_from_path, save_session_to_path, DpapiProtectedSession,
};
use private_talk_lib::supabase::{SupabaseClient, SupabaseConfig, SupabaseError};

fn make_test_jwt(exp: i64) -> String {
    let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"HS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(format!(r#"{{"sub":"test","exp":{exp}}}"#));
    format!("{header}.{payload}.sig")
}

async fn spawn_mock_supabase<F>(handler: F) -> String
where
    F: Fn(&str, &str) -> (u16, String) + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let handler = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let (status, body) = handler(first_line, &req);
                let status_text = match status {
                    200 => "200 OK",
                    400 => "400 Bad Request",
                    401 => "401 Unauthorized",
                    _ => "500 Internal Server Error",
                };
                let resp = format!(
                    "HTTP/1.1 {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });

    format!("http://{addr}")
}

fn sample_session(user_id: Uuid, access_token: String, refresh_token: String) -> DpapiProtectedSession {
    DpapiProtectedSession {
        user_id,
        username: "alice".to_string(),
        display_name: "Alice".to_string(),
        avatar_path: None,
        supabase_access_token: access_token,
        supabase_refresh_token: refresh_token,
        x25519_private_key: [7u8; 32],
        ed25519_private_key: [9u8; 32],
        cached_epoch_keys: HashMap::new(),
        is_locked: false,
        wrapped_priv_keys: None,
        kdf_salt: None,
        muted_conversation_ids: Vec::new(),
        conversation_alert_modes: HashMap::new(),
        outbox: Vec::new(),
        my_availability: Default::default(),
        my_status_note: None,
        my_status_expires_at: None,
        saved_bookmarks: Vec::new(),
        archived_conversation_ids: Vec::new(),
        timed_mutes: HashMap::new(),
        local_read_watermarks: HashMap::new(),
        contact_nicknames: HashMap::new(),
        quick_send_emojis: HashMap::new(),
        quick_reaction_emojis: Vec::new(),
        phone_drop_pairing: None,
    }
}

#[tokio::test]
async fn restore_session_refreshes_expired_jwt_and_persists_new_tokens() {
    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();
    let refresh_calls = Arc::new(AtomicUsize::new(0));
    let refresh_calls_srv = Arc::clone(&refresh_calls);

    let url = spawn_mock_supabase(move |line, req| {
        if line.starts_with("POST /auth/v1/token?grant_type=refresh_token") {
            refresh_calls_srv.fetch_add(1, Ordering::SeqCst);
            assert!(req.contains("refresh-1"));
            return (
                200,
                serde_json::json!({
                    "access_token": fresh_jwt_srv,
                    "refresh_token": "refresh-2",
                    "user": { "id": user_id }
                })
                .to_string(),
            );
        }
        if line.starts_with("GET /rest/v1/profiles") {
            assert!(req.contains(&fresh_jwt_srv));
            return (
                200,
                serde_json::json!([{
                    "id": user_id,
                    "username": "alice",
                    "display_name": "Alice",
                    "avatar_path": null,
                    "public_enc_key": "\\x0102",
                    "public_sign_key": "\\x0304",
                    "created_at": "2026-01-01T00:00:00Z",
                    "updated_at": "2026-01-01T00:00:00Z"
                }])
                .to_string(),
            );
        }
        (404, "{}".to_string())
    })
    .await;

    let initial = sample_session(user_id, expired_jwt, "refresh-1".to_string());
    save_session_to_path(&session_path, &initial).expect("save dpapi");

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url,
        anon_key: "anon".to_string(),
    }));
    let state = AppState::new_for_test(session_path.clone(), client);

    let restored = auth_restore_session_state_core(&state)
        .await
        .expect("restore ok")
        .profile
        .expect("session restored");
    assert_eq!(restored.username, "alice");
    assert_eq!(refresh_calls.load(Ordering::SeqCst), 1);

    let active = state.active_session().expect("active session");
    assert_eq!(active.supabase_access_token, fresh_jwt);
    assert_eq!(active.supabase_refresh_token, "refresh-2");

    let persisted = load_session_from_path(&session_path)
        .expect("load dpapi")
        .expect("dpapi exists");
    assert_eq!(persisted.supabase_access_token, fresh_jwt);
    assert_eq!(persisted.supabase_refresh_token, "refresh-2");
}

#[tokio::test]
async fn restore_session_fails_closed_and_wipes_dpapi_when_refresh_rejected() {
    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);

    let url = spawn_mock_supabase(move |line, _| {
        if line.starts_with("POST /auth/v1/token?grant_type=refresh_token") {
            return (400, r#"{"error":"invalid_grant"}"#.to_string());
        }
        (401, r#"{"code":"PGRST303","message":"JWT expired"}"#.to_string())
    })
    .await;

    let initial = sample_session(user_id, expired_jwt, "revoked-refresh".to_string());
    save_session_to_path(&session_path, &initial).expect("save dpapi");
    assert!(session_path.exists());

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url,
        anon_key: "anon".to_string(),
    }));
    let state = AppState::new_for_test(session_path.clone(), client);

    let restored = auth_restore_session_state_core(&state)
        .await
        .expect("fails closed cleanly");
    assert_eq!(restored.status, SessionRestoreStatus::Unauthenticated);
    assert!(restored.profile.is_none());
    assert!(state.active_session().is_err());
    assert!(!session_path.exists());
}

#[tokio::test]
async fn rpc_add_mutual_contact_maps_401_jwt_expired_to_auth_rejected_and_active_session_refreshes() {
    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let contact_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();

    let url = spawn_mock_supabase(move |line, req| {
        if line.starts_with("POST /auth/v1/token?grant_type=refresh_token") {
            return (
                200,
                serde_json::json!({
                    "access_token": fresh_jwt_srv,
                    "refresh_token": "refresh-new",
                    "user": { "id": user_id }
                })
                .to_string(),
            );
        }
        if line.starts_with("POST /rest/v1/rpc/send_contact_request") {
            if !req.contains(&fresh_jwt_srv) {
                return (
                    401,
                    r#"{"code":"PGRST303","details":null,"hint":null,"message":"JWT expired"}"#
                        .to_string(),
                );
            }
            return (
                200,
                serde_json::json!({
                    "status": "accepted",
                    "profile": {
                        "id": contact_id,
                        "username": "cubu69",
                        "display_name": "Cubu",
                        "avatar_path": null,
                        "public_enc_key": "\\x0102",
                        "public_sign_key": "\\x0304",
                        "created_at": "2026-01-01T00:00:00Z",
                        "updated_at": "2026-01-01T00:00:00Z"
                    }
                })
                .to_string(),
            );
        }
        (404, "{}".to_string())
    })
    .await;

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url,
        anon_key: "anon".to_string(),
    }));

    // Direct RPC call with expired JWT must return AuthRejected (AUTH_REJECTED), not InvalidResponse.
    let err = client
        .rpc_send_contact_request(&expired_jwt, user_id, "cubu69")
        .await
        .expect_err("401 must fail");
    assert!(matches!(err, SupabaseError::AuthRejected(_)));
    let app_err = AppError::from(err);
    assert_eq!(app_err.code, "AUTH_REJECTED");

    // Active session command with expired JWT must refresh transparently and succeed.
    let state = AppState::new_for_test(session_path.clone(), client);
    *state.session.lock().expect("session mutex") =
        Some(sample_session(user_id, expired_jwt, "refresh-old".to_string()));

    let res = contact_add_by_username_core(&state, "cubu69")
        .await
        .expect("contact added after auto-refresh");
    assert_eq!(res.contact.username, "cubu69");
    assert_eq!(
        state.active_session().expect("session").supabase_access_token,
        fresh_jwt
    );
}

#[tokio::test]
async fn profile_key_backups_isolated_from_public_profile_queries() {
    use private_talk_lib::commands::auth::{auth_login_core, auth_register_core, LoginArgs, RegisterArgs};

    let dir = tempdir().expect("tempdir");
    let backend = SupabaseClient::new_local();
    let alice_state = AppState::new_for_test(dir.path().join("alice.dpapi"), backend.clone());
    let bob_state = AppState::new_for_test(dir.path().join("bob.dpapi"), backend.clone());

    let alice = auth_register_core(
        &alice_state,
        RegisterArgs {
            username: "alice_sec".into(),
            password: "alice-password-123".into(),
            display_name: "Alice".into(),
        },
    )
    .await
    .expect("register alice");
    let _bob = auth_register_core(
        &bob_state,
        RegisterArgs {
            username: "bob_sec".into(),
            password: "bob-password-123".into(),
            display_name: "Bob".into(),
        },
    )
    .await
    .expect("register bob");

    let alice_id = Uuid::parse_str(&alice.id).unwrap();
    let bob_sess = bob_state.active_session().unwrap();
    let serialized_profile = serde_json::to_value(
        backend
            .get_profile(&bob_sess.supabase_access_token, alice_id)
            .await
            .expect("public profile"),
    )
    .expect("json");
    assert!(serialized_profile.get("wrapped_priv_keys").is_none());
    assert!(serialized_profile.get("kdf_salt").is_none());

    let res = contact_add_by_username_core(&bob_state, "alice_sec")
        .await
        .expect("add contact");
    assert_eq!(res.contact.id, alice.id);
    contact_respond_request_core(&alice_state, &bob_sess.user_id.to_string(), true)
        .await
        .expect("accept contact");

    // Owner login retrieves key backup and unwraps cleanly.
    let relogin = AppState::new_for_test(dir.path().join("alice2.dpapi"), backend);
    let logged = auth_login_core(
        &relogin,
        LoginArgs {
            username: "alice_sec".into(),
            password: "alice-password-123".into(),
        },
    )
    .await
    .expect("owner login succeeds");
    assert_eq!(logged.id, alice.id);
}

#[tokio::test]
async fn post_logout_mutation_does_not_resurrect_session_and_preserves_refresh_token() {
    use private_talk_lib::commands::auth::auth_logout_core;

    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();

    let url = spawn_mock_supabase(move |line, _| {
        if line.starts_with("POST /auth/v1/token?grant_type=refresh_token") {
            return (
                200,
                serde_json::json!({
                    "access_token": fresh_jwt_srv,
                    "refresh_token": "rotated-refresh-token",
                    "user": { "id": user_id }
                })
                .to_string(),
            );
        }
        (404, "{}".to_string())
    })
    .await;

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url,
        anon_key: "anon".to_string(),
    }));
    let state = AppState::new_for_test(session_path.clone(), client);
    let initial = sample_session(user_id, expired_jwt, "initial-refresh".to_string());
    save_session_to_path(&session_path, &initial).expect("save");
    *state.session.lock().expect("session") = Some(initial);

    // Refresh + targeted mutation preserves both rotated token and added epoch key.
    let active = state.ensure_active_session().await.expect("refreshed");
    assert_eq!(active.supabase_refresh_token, "rotated-refresh-token");
    state
        .mutate_session_for_user(user_id, |cur| {
            cur.cached_epoch_keys
                .insert("conv:1".to_string(), [42u8; 32]);
        })
        .await
        .expect("mutate");

    let persisted = load_session_from_path(&session_path)
        .expect("load")
        .expect("present");
    assert_eq!(persisted.supabase_refresh_token, "rotated-refresh-token");
    assert_eq!(persisted.cached_epoch_keys.get("conv:1"), Some(&[42u8; 32]));

    // After logout, stale background mutate_session_for_user must NOT recreate session.dpapi.
    auth_logout_core(&state).await.expect("logout");
    assert!(!session_path.exists());

    let res = state
        .mutate_session_for_user(user_id, |cur| {
            cur.cached_epoch_keys
                .insert("conv:2".to_string(), [99u8; 32]);
        })
        .await
        .expect("no-op ok");
    assert!(res.is_none());
    assert!(!session_path.exists());
    assert!(state.active_session().is_err());
}

#[tokio::test]
async fn hung_refresh_times_out_releases_refresh_lock_preserves_dpapi_and_recovers() {
    use private_talk_lib::supabase::SupabaseTimeouts;
    use std::time::Duration;

    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();
    let attempt = Arc::new(AtomicUsize::new(0));
    let attempt_srv = Arc::clone(&attempt);

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let attempt_srv = Arc::clone(&attempt_srv);
            let fresh_jwt_srv = fresh_jwt_srv.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let _ = stream.read(&mut buf).await;
                let n = attempt_srv.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    // Hang longer than control_timeout (200 ms)
                    tokio::time::sleep(Duration::from_millis(800)).await;
                    return;
                }
                let body = serde_json::json!({
                    "access_token": fresh_jwt_srv,
                    "refresh_token": "refresh-recovered",
                    "user": { "id": user_id }
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });

    let timeouts = SupabaseTimeouts {
        connect_timeout: Duration::from_millis(500),
        control_timeout: Duration::from_millis(200),
        media_inactivity_timeout: Duration::from_millis(200),
        media_total_timeout: Duration::from_secs(2),
    };
    let client = SupabaseClient::with_timeouts(
        Some(SupabaseConfig {
            url: format!("http://{addr}"),
            anon_key: "anon".to_string(),
        }),
        timeouts,
    );

    let state = AppState::new_for_test(session_path.clone(), client);
    let initial = sample_session(user_id, expired_jwt, "refresh-old".to_string());
    save_session_to_path(&session_path, &initial).expect("save");
    *state.session.lock().expect("session") = Some(initial);

    let Err(err) = state.ensure_active_session().await else {
        panic!("hung refresh must time out");
    };
    assert_eq!(err.code, "NETWORK_ERROR");
    assert!(
        state.refresh_lock.try_lock().is_ok(),
        "refresh_lock must be released after timeout"
    );
    assert!(session_path.exists(), "timeout must preserve DPAPI session");
    assert!(state.active_session().is_ok());

    let recovered = state
        .ensure_active_session()
        .await
        .expect("subsequent refresh must recover cleanly");
    assert_eq!(recovered.supabase_access_token, fresh_jwt);
    assert_eq!(recovered.supabase_refresh_token, "refresh-recovered");
}

#[tokio::test]
async fn lock_mid_refresh_never_resurrects_keys_and_user_a_reject_never_wipes_user_b() {
    use tokio::sync::Notify;

    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_a = Uuid::new_v4();
    let user_b = Uuid::new_v4();
    let expired_jwt = make_test_jwt(1_000);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();

    let refresh_started = Arc::new(Notify::new());
    let release_refresh = Arc::new(Notify::new());
    let refresh_started_srv = Arc::clone(&refresh_started);
    let release_refresh_srv = Arc::clone(&release_refresh);
    let mode = Arc::new(AtomicUsize::new(0)); // 0 = 200 ok, 1 = 400 invalid_grant
    let mode_srv = Arc::clone(&mode);

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let refresh_started_srv = Arc::clone(&refresh_started_srv);
            let release_refresh_srv = Arc::clone(&release_refresh_srv);
            let fresh_jwt_srv = fresh_jwt_srv.clone();
            let mode_srv = Arc::clone(&mode_srv);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                let _ = stream.read(&mut buf).await;
                refresh_started_srv.notify_one();
                release_refresh_srv.notified().await;
                let (status_line, body) = if mode_srv.load(Ordering::SeqCst) == 0 {
                    (
                        "200 OK",
                        serde_json::json!({
                            "access_token": fresh_jwt_srv,
                            "refresh_token": "refresh-new",
                            "user": { "id": user_a }
                        })
                        .to_string(),
                    )
                } else {
                    ("400 Bad Request", r#"{"error":"invalid_grant"}"#.to_string())
                };
                let resp = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url: format!("http://{addr}"),
        anon_key: "anon".to_string(),
    }));
    let state = Arc::new(AppState::new_for_test(session_path.clone(), client));
    let initial_a = sample_session(user_a, expired_jwt.clone(), "refresh-a".to_string());
    save_session_to_path(&session_path, &initial_a).expect("save");
    *state.session.lock().expect("session") = Some(initial_a);

    // 1. Start refresh for User A, then lock before HTTP response returns.
    let st_clone = Arc::clone(&state);
    let task = tokio::spawn(async move { st_clone.ensure_active_session().await });
    refresh_started.notified().await;

    {
        let _fg = state.session_file_lock.lock().expect("file lock");
        let mut guard = state.session.lock().expect("session");
        if let Some(s) = guard.as_mut() {
            use zeroize::Zeroize;
            s.is_locked = true;
            s.x25519_private_key.zeroize();
            s.ed25519_private_key.zeroize();
            s.cached_epoch_keys.clear();
            save_session_to_path(&session_path, s).expect("save locked");
        }
    }
    release_refresh.notify_one();

    let res = task.await.expect("join");
    assert_eq!(res.err().map(|e| e.code), Some("SESSION_LOCKED".to_string()));
    let persisted = load_session_from_path(&session_path).expect("load").expect("exists");
    assert!(persisted.is_locked);
    assert_eq!(persisted.x25519_private_key, [0u8; 32]);
    assert_eq!(persisted.ed25519_private_key, [0u8; 32]);

    // 2. Allowed locked refresh updates tokens in-place without restoring private keys.
    let mut locked_exp = persisted.clone();
    locked_exp.supabase_access_token = expired_jwt.clone();
    *state.session.lock().expect("session") = Some(locked_exp);
    let rt_task = {
        let st = Arc::clone(&state);
        tokio::spawn(async move { st.refresh_session_tokens_coordinated(user_a, true).await })
    };
    refresh_started.notified().await;
    release_refresh.notify_one();
    let refreshed_locked = rt_task.await.expect("join").expect("locked refresh ok");
    assert!(refreshed_locked.is_locked);
    assert_eq!(refreshed_locked.supabase_access_token, fresh_jwt);
    assert_eq!(refreshed_locked.x25519_private_key, [0u8; 32]);

    // 3. User A refresh gets AuthRejected right after User B signed in -> User B untouched.
    mode.store(1, Ordering::SeqCst);
    let mut sess_a_exp = sample_session(user_a, expired_jwt, "refresh-a2".to_string());
    sess_a_exp.is_locked = false;
    *state.session.lock().expect("session") = Some(sess_a_exp);

    let st_clone2 = Arc::clone(&state);
    let task2 = tokio::spawn(async move { st_clone2.ensure_active_session().await });
    refresh_started.notified().await;

    let user_b_sess = sample_session(user_b, fresh_jwt.clone(), "refresh-b".to_string());
    {
        let _fg = state.session_file_lock.lock().expect("file lock");
        save_session_to_path(&session_path, &user_b_sess).expect("save user b");
        *state.session.lock().expect("session") = Some(user_b_sess);
    }
    release_refresh.notify_one();

    let _ = task2.await.expect("join");
    let active_after = state.active_session().expect("user B must remain active");
    assert_eq!(active_after.user_id, user_b);
    let disk_after = load_session_from_path(&session_path).expect("load").expect("exists");
    assert_eq!(disk_after.user_id, user_b);
}

#[tokio::test]
async fn auth_restore_session_mid_restore_lock_returns_locked_not_unlocked() {
    use private_talk_lib::commands::auth::{
        auth_lock_session_core, auth_restore_session_state_core,
    };
    use private_talk_lib::commands::SessionRestoreStatus;
    use tokio::sync::Notify;

    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("session.dpapi");
    let user_id = Uuid::new_v4();
    let expired_jwt = make_test_jwt(Utc::now().timestamp() - 60);
    let fresh_jwt = make_test_jwt(Utc::now().timestamp() + 3600);
    let fresh_jwt_srv = fresh_jwt.clone();

    let refresh_started = Arc::new(Notify::new());
    let release_refresh = Arc::new(Notify::new());
    let refresh_started_srv = Arc::clone(&refresh_started);
    let release_refresh_srv = Arc::clone(&release_refresh);

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf).await;
            refresh_started_srv.notify_one();
            release_refresh_srv.notified().await;
            let body = serde_json::json!({
                "access_token": fresh_jwt_srv,
                "refresh_token": "refresh-new",
                "user": { "id": user_id }
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url: format!("http://{addr}"),
        anon_key: "anon".to_string(),
    }));
    let state = Arc::new(AppState::new_for_test(session_path.clone(), client));
    let initial = sample_session(user_id, expired_jwt, "refresh-mid-lock".to_string());
    save_session_to_path(&session_path, &initial).expect("save");

    let st_restore = Arc::clone(&state);
    let restore_task =
        tokio::spawn(async move { auth_restore_session_state_core(&st_restore).await });
    refresh_started.notified().await;

    auth_lock_session_core(&state)
        .await
        .expect("lock mid-restore");
    release_refresh.notify_one();

    let dto = restore_task
        .await
        .expect("join")
        .expect("restore returns locked dto");
    assert!(
        matches!(dto.status, SessionRestoreStatus::Locked),
        "mid-restore lock must return Locked, not Unlocked"
    );
}
