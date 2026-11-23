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
