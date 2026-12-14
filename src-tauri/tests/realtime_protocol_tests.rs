use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use private_talk_lib::supabase::realtime::{RealtimeManager, TokenProvider};
use private_talk_lib::supabase::SupabaseConfig;
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio_tungstenite::{accept_async, tungstenite::Message as WsMessage};
use uuid::Uuid;

#[tokio::test]
async fn realtime_protocol_handles_presence_state_rooms_typing_token_push_and_reconnect() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let alice_id = Uuid::new_v4();
    let bob_id = Uuid::new_v4();
    let room_a = Uuid::new_v4();
    let room_b = Uuid::new_v4();

    let connections = Arc::new(AtomicUsize::new(0));
    let conn_srv = Arc::clone(&connections);
    let received_frames = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let frames_srv = Arc::clone(&received_frames);
    let force_drop = Arc::new(Notify::new());
    let drop_srv = Arc::clone(&force_drop);

    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let conn_num = conn_srv.fetch_add(1, Ordering::SeqCst) + 1;
            let frames = Arc::clone(&frames_srv);
            let drop_notify = Arc::clone(&drop_srv);
            tokio::spawn(async move {
                let Ok(ws) = accept_async(stream).await else {
                    return;
                };
                let (mut write, mut read) = ws.split();

                // Hydrate initial online presence on connection via `presence_state`.
                let state_frame = serde_json::json!({
                    "topic": "realtime:presence:global",
                    "event": "presence_state",
                    "payload": {
                        bob_id.to_string(): { "metas": [{ "status": "online" }] }
                    },
                    "ref": null
                })
                .to_string();
                let _ = write.send(WsMessage::Text(state_frame.into())).await;

                // On first connection, also send a typing broadcast from Bob in room_a.
                if conn_num == 1 {
                    let typing_frame = serde_json::json!({
                        "topic": format!("realtime:room:{room_a}"),
                        "event": "broadcast",
                        "payload": {
                            "type": "broadcast",
                            "event": "typing",
                            "payload": {
                                "conversation_id": room_a.to_string(),
                                "user_id": bob_id.to_string(),
                                "display_name": "Bob",
                                "is_typing": true
                            }
                        }
                    })
                    .to_string();
                    let _ = write.send(WsMessage::Text(typing_frame.into())).await;
                }

                loop {
                    tokio::select! {
                        _ = drop_notify.notified(), if conn_num == 1 => {
                            let _ = write.close().await;
                            break;
                        }
                        msg = read.next() => {
                            match msg {
                                Some(Ok(WsMessage::Text(txt))) => {
                                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                                        frames.lock().unwrap().push(v);
                                    }
                                }
                                Some(Ok(WsMessage::Close(_))) | None | Some(Err(_)) => break,
                                _ => {}
                            }
                        }
                    }
                }
            });
        }
    });

    let events = Arc::new(Mutex::new(Vec::<String>::new()));
    let events_cb = Arc::clone(&events);
    let provider: TokenProvider = Arc::new(|| Box::pin(async { Some("jwt-reconnected".to_string()) }));

    let rt = RealtimeManager::new();
    rt.set_active_conversation(Some(room_a));
    rt.connect_remote(
        SupabaseConfig {
            url: format!("http://{addr}"),
            anon_key: "anon".to_string(),
        },
        alice_id,
        "jwt-initial".to_string(),
        Some(provider),
        move |val| {
            if let Some(ev) = val.get("event").and_then(|e| e.as_str()) {
                events_cb.lock().unwrap().push(ev.to_string());
            }
        },
    );

    // Wait for presence_state + typing broadcast on connection #1
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(rt.is_user_online(alice_id));
    assert!(rt.is_user_online(bob_id));
    let typing = rt.prune_and_get_typing(room_a);
    assert_eq!(typing.len(), 1);
    assert_eq!(typing[0].display_name, "Bob");

    // Switching active room emits phx_leave(room_a) + phx_join(room_b)
    rt.set_active_conversation(Some(room_b));
    rt.push_access_token("jwt-pushed");
    tokio::time::sleep(Duration::from_millis(80)).await;

    // Force server disconnect -> client reconnects automatically with provider JWT and rejoins room_b
    force_drop.notify_waiters();
    tokio::time::sleep(Duration::from_millis(1300)).await;

    assert!(
        connections.load(Ordering::SeqCst) >= 2,
        "expected automatic reconnect after server drop"
    );

    let frames = received_frames.lock().unwrap().clone();
    assert!(frames.iter().any(|f| {
        f["topic"] == format!("realtime:room:{room_a}") && f["event"] == "phx_join"
    }));
    assert!(frames.iter().any(|f| {
        f["topic"] == format!("realtime:room:{room_a}") && f["event"] == "phx_leave"
    }));
    assert!(frames.iter().any(|f| {
        f["topic"] == format!("realtime:room:{room_b}")
            && f["event"] == "phx_join"
            && f["payload"]["access_token"] == "jwt-reconnected"
    }));
    assert!(frames.iter().any(|f| {
        f["event"] == "access_token" && f["payload"]["access_token"] == "jwt-pushed"
    }));

    rt.disconnect();
}

#[tokio::test]
async fn presence_retains_online_across_partial_disconnect_and_reconnects_on_phx_error() {
    use tokio::time::timeout;

    let peer_id = Uuid::new_v4();
    let local_id = Uuid::new_v4();
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let conn_count = Arc::new(AtomicUsize::new(0));
    let conn_count_srv = Arc::clone(&conn_count);

    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let idx = conn_count_srv.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let mut ws = accept_async(stream).await.expect("ws accept");
                if idx == 0 {
                    // Send presence_diff with two phx_refs, then one leaves -> peer stays online.
                    let join_two = serde_json::json!({
                        "topic": "realtime:presence:global",
                        "event": "presence_diff",
                        "payload": {
                            "joins": {
                                peer_id.to_string(): {
                                    "metas": [
                                        { "phx_ref": "ref-desktop", "availability": "available" },
                                        { "phx_ref": "ref-mobile", "availability": "busy" }
                                    ]
                                }
                            },
                            "leaves": {}
                        }
                    })
                    .to_string();
                    let _ = ws.send(WsMessage::Text(join_two.into())).await;
                    tokio::time::sleep(Duration::from_millis(80)).await;

                    let leave_one = serde_json::json!({
                        "topic": "realtime:presence:global",
                        "event": "presence_diff",
                        "payload": {
                            "joins": {},
                            "leaves": {
                                peer_id.to_string(): {
                                    "metas": [{ "phx_ref": "ref-mobile", "availability": "busy" }]
                                }
                            }
                        }
                    })
                    .to_string();
                    let _ = ws.send(WsMessage::Text(leave_one.into())).await;
                    tokio::time::sleep(Duration::from_millis(80)).await;

                    // Send phx_error -> RealtimeManager must break and reconnect!
                    let err_frame = serde_json::json!({
                        "topic": "realtime:public",
                        "event": "phx_error",
                        "payload": {}
                    })
                    .to_string();
                    let _ = ws.send(WsMessage::Text(err_frame.into())).await;
                }
                while let Some(Ok(_)) = ws.next().await {}
            });
        }
    });

    let rt = RealtimeManager::new();
    let token_calls = Arc::new(AtomicUsize::new(0));
    let token_calls_p = Arc::clone(&token_calls);
    let provider: private_talk_lib::supabase::realtime::TokenProvider = Arc::new(move || {
        let tc = Arc::clone(&token_calls_p);
        Box::pin(async move {
            tc.fetch_add(1, Ordering::SeqCst);
            Some("jwt-fresh".to_string())
        })
    });

    rt.connect_remote(
        SupabaseConfig {
            url: format!("http://{addr}"),
            anon_key: "anon".to_string(),
        },
        local_id,
        "jwt-initial".to_string(),
        Some(provider),
        |_| {},
    );

    timeout(Duration::from_secs(5), async {
        while conn_count.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("must reconnect after phx_error");

    assert!(rt.is_user_online(peer_id), "peer must remain online while ref-desktop remains");
    assert!(token_calls.load(Ordering::SeqCst) >= 1, "reconnect must invoke token_provider");
    rt.disconnect();
}

#[tokio::test]
async fn realtime_presence_status_edit_expiring_jwt_and_error_frame_reconnects() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use private_talk_lib::platform::dpapi::AvailabilityStatus;
    use tokio::time::timeout;

    let peer_id = Uuid::new_v4();
    let local_id = Uuid::new_v4();
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let conn_count = Arc::new(AtomicUsize::new(0));
    let conn_count_srv = Arc::clone(&conn_count);
    let join_tokens = Arc::new(Mutex::new(Vec::<String>::new()));
    let join_tokens_srv = Arc::clone(&join_tokens);

    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let idx = conn_count_srv.fetch_add(1, Ordering::SeqCst);
            let join_tokens_srv = Arc::clone(&join_tokens_srv);
            tokio::spawn(async move {
                let mut ws = accept_async(stream).await.expect("ws accept");
                // Read first phx_join to capture access_token sent on initial dial / reconnects.
                if let Some(Ok(WsMessage::Text(txt))) = ws.next().await {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                        if let Some(tok) = v.pointer("/payload/access_token").and_then(|s| s.as_str()) {
                            join_tokens_srv.lock().unwrap().push(tok.to_string());
                        }
                    }
                }
                match idx {
                    0 => {
                        // Status-note edit diff: new ref joins while old ref leaves -> stays Online with updated note.
                        let status_edit = serde_json::json!({
                            "topic": "realtime:presence:global",
                            "event": "presence_diff",
                            "payload": {
                                "joins": {
                                    peer_id.to_string(): {
                                        "metas": [{ "phx_ref": "ref-1", "availability": "available" }]
                                    }
                                },
                                "leaves": {}
                            }
                        })
                        .to_string();
                        let _ = ws.send(WsMessage::Text(status_edit.into())).await;
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        let edit_diff = serde_json::json!({
                            "topic": "realtime:presence:global",
                            "event": "presence_diff",
                            "payload": {
                                "joins": {
                                    peer_id.to_string(): {
                                        "metas": [{ "phx_ref": "ref-2", "availability": "dnd", "status_note": "Focusing" }]
                                    }
                                },
                                "leaves": {
                                    peer_id.to_string(): {
                                        "metas": [{ "phx_ref": "ref-1", "availability": "available" }]
                                    }
                                }
                            }
                        })
                        .to_string();
                        let _ = ws.send(WsMessage::Text(edit_diff.into())).await;
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        let _ = ws
                            .send(WsMessage::Text(
                                serde_json::json!({
                                    "topic": "realtime:public",
                                    "event": "phx_close",
                                    "payload": {}
                                })
                                .to_string()
                                .into(),
                            ))
                            .await;
                    }
                    1 => {
                        let _ = ws
                            .send(WsMessage::Text(
                                serde_json::json!({
                                    "topic": "realtime:public",
                                    "event": "phx_reply",
                                    "payload": { "status": "error", "response": {} },
                                    "ref": "1"
                                })
                                .to_string()
                                .into(),
                            ))
                            .await;
                    }
                    2 => {
                        let _ = ws
                            .send(WsMessage::Text(
                                serde_json::json!({
                                    "topic": "realtime:public",
                                    "event": "system",
                                    "payload": { "status": "error", "message": "stale token" }
                                })
                                .to_string()
                                .into(),
                            ))
                            .await;
                    }
                    _ => {}
                }
                while let Some(Ok(_)) = ws.next().await {}
            });
        }
    });

    let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"HS256","typ":"JWT"}"#);
    let exp_payload = URL_SAFE_NO_PAD.encode(r#"{"sub":"u","exp":1}"#);
    let expiring_jwt = format!("{header}.{exp_payload}.sig");

    let rt = RealtimeManager::new();
    let token_calls = Arc::new(AtomicUsize::new(0));
    let token_calls_p = Arc::clone(&token_calls);
    let provider: TokenProvider = Arc::new(move || {
        let tc = Arc::clone(&token_calls_p);
        Box::pin(async move {
            let n = tc.fetch_add(1, Ordering::SeqCst) + 1;
            Some(format!("jwt-refreshed-{n}"))
        })
    });

    rt.connect_remote(
        SupabaseConfig {
            url: format!("http://{addr}"),
            anon_key: "anon".to_string(),
        },
        local_id,
        expiring_jwt,
        Some(provider),
        |_| {},
    );

    timeout(Duration::from_secs(10), async {
        while conn_count.load(Ordering::SeqCst) < 4 {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .expect("must reconnect across phx_close, error phx_reply, and error system");

    assert!(rt.is_user_online(peer_id));
    let state = rt
        .presence_map()
        .get(&peer_id.to_string())
        .cloned()
        .expect("peer presence state");
    assert_eq!(state.availability, AvailabilityStatus::Dnd);
    assert_eq!(state.status_note.as_deref(), Some("Focusing"));

    let tokens = join_tokens.lock().unwrap().clone();
    assert_eq!(
        tokens.first().map(String::as_str),
        Some("jwt-refreshed-1"),
        "expiring initial JWT must refresh via token_provider before initial phx_join"
    );
    assert!(token_calls.load(Ordering::SeqCst) >= 4);
    rt.disconnect();
}
