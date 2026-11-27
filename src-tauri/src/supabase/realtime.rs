use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMessage};
use uuid::Uuid;

use super::SupabaseConfig;

pub type TokenProvider = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Option<String>> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TypingUserDto {
    pub user_id: Uuid,
    pub display_name: String,
}

#[derive(Debug, Clone)]
pub struct TypingEntry {
    pub display_name: String,
    pub expires_at: Instant,
}

/// Manages online presence (`presence:global`), ephemeral typing state (`room:<conversation_id>`),
/// supervised reconnection, token refresh push, and Phoenix WebSocket connection to Supabase Realtime.
pub struct RealtimeManager {
    online_users: Arc<Mutex<HashSet<Uuid>>>,
    typing_by_conv: Arc<Mutex<HashMap<Uuid, HashMap<Uuid, TypingEntry>>>>,
    active_room: Arc<Mutex<Option<Uuid>>>,
    current_token: Arc<Mutex<Option<String>>>,
    outbound_tx: Arc<Mutex<Option<mpsc::UnboundedSender<String>>>>,
    shutdown_tx: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    ref_seq: AtomicU64,
}

impl Default for RealtimeManager {
    fn default() -> Self {
        Self::new()
    }
}

impl RealtimeManager {
    pub fn new() -> Self {
        Self {
            online_users: Arc::new(Mutex::new(HashSet::new())),
            typing_by_conv: Arc::new(Mutex::new(HashMap::new())),
            active_room: Arc::new(Mutex::new(None)),
            current_token: Arc::new(Mutex::new(None)),
            outbound_tx: Arc::new(Mutex::new(None)),
            shutdown_tx: Mutex::new(None),
            ref_seq: AtomicU64::new(10),
        }
    }

    fn next_ref(&self) -> String {
        self.ref_seq.fetch_add(1, Ordering::Relaxed).to_string()
    }

    pub fn set_user_online(&self, user_id: Uuid, online: bool) {
        let mut guard = self.online_users.lock().expect("online_users lock");
        if online {
            guard.insert(user_id);
        } else {
            guard.remove(&user_id);
        }
    }

    pub fn is_user_online(&self, user_id: Uuid) -> bool {
        let guard = self.online_users.lock().expect("online_users lock");
        guard.contains(&user_id)
    }

    pub fn online_user_ids(&self) -> Vec<String> {
        let guard = self.online_users.lock().expect("online_users lock");
        guard.iter().map(|id| id.to_string()).collect()
    }

    pub fn prune_and_get_typing(&self, conversation_id: Uuid) -> Vec<TypingUserDto> {
        let now = Instant::now();
        let mut guard = self.typing_by_conv.lock().expect("typing_by_conv lock");
        let Some(conv_map) = guard.get_mut(&conversation_id) else {
            return vec![];
        };
        conv_map.retain(|_, entry| entry.expires_at > now);
        conv_map
            .iter()
            .map(|(uid, entry)| TypingUserDto {
                user_id: *uid,
                display_name: entry.display_name.clone(),
            })
            .collect()
    }

    fn send_frame(&self, frame: String) {
        if let Some(tx) = self.outbound_tx.lock().expect("outbound_tx lock").as_ref() {
            let _ = tx.send(frame);
        }
    }

    fn build_room_join_frame(conv_id: Uuid, access_token: Option<&str>, ref_id: &str) -> String {
        serde_json::json!({
            "topic": format!("realtime:room:{conv_id}"),
            "event": "phx_join",
            "payload": {
                "config": { "broadcast": { "self": false } },
                "access_token": access_token.unwrap_or("")
            },
            "ref": ref_id
        })
        .to_string()
    }

    pub fn set_active_conversation(&self, conversation_id: Option<Uuid>) {
        let prev = {
            let mut guard = self.active_room.lock().expect("active_room lock");
            let prev = *guard;
            *guard = conversation_id;
            prev
        };

        if prev == conversation_id {
            return;
        }

        if let Some(old_cid) = prev {
            let leave = serde_json::json!({
                "topic": format!("realtime:room:{old_cid}"),
                "event": "phx_leave",
                "payload": {},
                "ref": self.next_ref()
            })
            .to_string();
            self.send_frame(leave);
        }

        if let Some(new_cid) = conversation_id {
            let tok = self.current_token.lock().expect("token lock").clone();
            let join = Self::build_room_join_frame(new_cid, tok.as_deref(), &self.next_ref());
            self.send_frame(join);
        }
    }

    pub fn push_access_token(&self, access_token: &str) {
        *self.current_token.lock().expect("token lock") = Some(access_token.to_string());
        let mut topics = vec![
            "realtime:public".to_string(),
            "realtime:presence:global".to_string(),
        ];
        if let Some(cid) = *self.active_room.lock().expect("active_room lock") {
            topics.push(format!("realtime:room:{cid}"));
        }
        for topic in topics {
            let frame = serde_json::json!({
                "topic": topic,
                "event": "access_token",
                "payload": { "access_token": access_token },
                "ref": self.next_ref()
            })
            .to_string();
            self.send_frame(frame);
        }
    }

    pub fn broadcast_typing(
        &self,
        conversation_id: Uuid,
        user_id: Uuid,
        display_name: &str,
        is_typing: bool,
    ) {
        let frame = serde_json::json!({
            "topic": format!("realtime:room:{conversation_id}"),
            "event": "broadcast",
            "payload": {
                "type": "broadcast",
                "event": "typing",
                "payload": {
                    "conversation_id": conversation_id,
                    "user_id": user_id,
                    "display_name": display_name,
                    "is_typing": is_typing
                }
            },
            "ref": self.next_ref()
        })
        .to_string();

        self.send_frame(frame);
    }

    pub fn connect_remote<F>(
        &self,
        cfg: SupabaseConfig,
        user_id: Uuid,
        initial_access_token: String,
        token_provider: Option<TokenProvider>,
        on_event: F,
    ) where
        F: Fn(serde_json::Value) + Send + Sync + 'static,
    {
        let preserved_room = *self.active_room.lock().expect("active_room lock");
        self.disconnect();
        *self.active_room.lock().expect("active_room lock") = preserved_room;
        self.set_user_online(user_id, true);
        *self.current_token.lock().expect("token lock") = Some(initial_access_token.clone());

        let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
        *self.shutdown_tx.lock().expect("shutdown_tx lock") = Some(stop_tx);

        let ws_base = cfg
            .url
            .replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1);
        let ws_url = format!(
            "{ws_base}/realtime/v1/websocket?apikey={}&vsn=1.0.0",
            cfg.anon_key
        );

        let online_users = Arc::clone(&self.online_users);
        let typing_by_conv = Arc::clone(&self.typing_by_conv);
        let active_room = Arc::clone(&self.active_room);
        let current_token = Arc::clone(&self.current_token);
        let outbound_slot = Arc::clone(&self.outbound_tx);
        let on_event = Arc::new(on_event);

        tokio::spawn(async move {
            let mut backoff = Duration::from_secs(1);
            let mut is_first_attempt = true;

            loop {
                if *stop_rx.borrow() {
                    break;
                }

                let token = if is_first_attempt {
                    is_first_attempt = false;
                    initial_access_token.clone()
                } else if let Some(ref provider) = token_provider {
                    match provider().await {
                        Some(fresh) => {
                            *current_token.lock().expect("token lock") = Some(fresh.clone());
                            fresh
                        }
                        None => current_token
                            .lock()
                            .expect("token lock")
                            .clone()
                            .unwrap_or_else(|| initial_access_token.clone()),
                    }
                } else {
                    current_token
                        .lock()
                        .expect("token lock")
                        .clone()
                        .unwrap_or_else(|| initial_access_token.clone())
                };

                let ws_stream = match connect_async(&ws_url).await {
                    Ok((stream, _)) => stream,
                    Err(_) => {
                        tracing::warn!("Supabase Realtime WebSocket connection failed; retrying");
                        tokio::select! {
                            _ = stop_rx.changed() => {
                                if *stop_rx.borrow() { break; }
                            }
                            _ = tokio::time::sleep(backoff) => {}
                        }
                        backoff = (backoff * 2).min(Duration::from_secs(30));
                        continue;
                    }
                };

                backoff = Duration::from_secs(1);
                let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
                *outbound_slot.lock().expect("outbound_tx lock") = Some(out_tx);
                let (mut write, mut read) = ws_stream.split();

                let join_db = serde_json::json!({
                    "topic": "realtime:public",
                    "event": "phx_join",
                    "payload": {
                        "config": {
                            "postgres_changes": [
                                { "event": "*", "schema": "public", "table": "messages" },
                                { "event": "*", "schema": "public", "table": "message_reads" },
                                { "event": "*", "schema": "public", "table": "pinned_messages" },
                                { "event": "*", "schema": "public", "table": "message_reactions" },
                                { "event": "*", "schema": "public", "table": "conversations" },
                                { "event": "*", "schema": "public", "table": "conversation_members" },
                                { "event": "*", "schema": "public", "table": "contacts" },
                                { "event": "*", "schema": "public", "table": "contact_requests" },
                                { "event": "*", "schema": "public", "table": "blocked_users" }
                            ]
                        },
                        "access_token": token
                    },
                    "ref": "1"
                })
                .to_string();
                let _ = write.send(WsMessage::Text(join_db.into())).await;

                let join_presence = serde_json::json!({
                    "topic": "realtime:presence:global",
                    "event": "phx_join",
                    "payload": {
                        "config": { "presence": { "key": user_id.to_string() } },
                        "access_token": token
                    },
                    "ref": "2"
                })
                .to_string();
                let _ = write.send(WsMessage::Text(join_presence.into())).await;

                let track_presence = serde_json::json!({
                    "topic": "realtime:presence:global",
                    "event": "presence",
                    "payload": {
                        "type": "presence",
                        "event": "track",
                        "payload": {
                            "user_id": user_id.to_string(),
                            "status": "online",
                            "online_at": Utc::now().to_rfc3339()
                        }
                    },
                    "ref": "3"
                })
                .to_string();
                let _ = write.send(WsMessage::Text(track_presence.into())).await;
                on_event(serde_json::json!({ "event": "realtime_connected" }));

                let current_room = *active_room.lock().expect("active_room lock");
                if let Some(cid) = current_room {
                    let join_room = Self::build_room_join_frame(cid, Some(&token), "4");
                    let _ = write.send(WsMessage::Text(join_room.into())).await;
                }

                let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
                heartbeat.tick().await;

                let should_stop = loop {
                    tokio::select! {
                        _ = stop_rx.changed() => {
                            if *stop_rx.borrow() {
                                break true;
                            }
                        }
                        _ = heartbeat.tick() => {
                            let hb = serde_json::json!({
                                "topic": "phoenix",
                                "event": "heartbeat",
                                "payload": {},
                                "ref": "hb"
                            }).to_string();
                            if write.send(WsMessage::Text(hb.into())).await.is_err() {
                                break false;
                            }
                        }
                        Some(msg) = out_rx.recv() => {
                            if write.send(WsMessage::Text(msg.into())).await.is_err() {
                                break false;
                            }
                        }
                        incoming = read.next() => {
                            match incoming {
                                Some(Ok(WsMessage::Text(text))) => {
                                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                                        let event = val.get("event").and_then(|e| e.as_str()).unwrap_or("");
                                        if event == "presence_state" {
                                            if let Some(map) = val.get("payload").and_then(|v| v.as_object()) {
                                                let mut guard = online_users.lock().expect("online_users");
                                                guard.clear();
                                                guard.insert(user_id);
                                                for k in map.keys() {
                                                    if let Ok(uid) = Uuid::parse_str(k) {
                                                        guard.insert(uid);
                                                    }
                                                }
                                            }
                                        } else if event == "presence_diff" {
                                            if let Some(joins) = val.pointer("/payload/joins").and_then(|v| v.as_object()) {
                                                let mut guard = online_users.lock().expect("online_users");
                                                for k in joins.keys() {
                                                    if let Ok(uid) = Uuid::parse_str(k) {
                                                        guard.insert(uid);
                                                    }
                                                }
                                            }
                                            if let Some(leaves) = val.pointer("/payload/leaves").and_then(|v| v.as_object()) {
                                                let mut guard = online_users.lock().expect("online_users");
                                                for k in leaves.keys() {
                                                    if let Ok(uid) = Uuid::parse_str(k) {
                                                        guard.remove(&uid);
                                                    }
                                                }
                                            }
                                        } else if event == "broadcast" {
                                            if let Some(payload) = val.pointer("/payload/payload") {
                                                if let (Some(cid_s), Some(uid_s), Some(dn), Some(is_t)) = (
                                                    payload.get("conversation_id").and_then(|v| v.as_str()),
                                                    payload.get("user_id").and_then(|v| v.as_str()),
                                                    payload.get("display_name").and_then(|v| v.as_str()),
                                                    payload.get("is_typing").and_then(|v| v.as_bool()),
                                                ) {
                                                    if let (Ok(cid), Ok(uid)) = (Uuid::parse_str(cid_s), Uuid::parse_str(uid_s)) {
                                                        {
                                                            let mut guard = typing_by_conv.lock().expect("typing_by_conv");
                                                            let m = guard.entry(cid).or_default();
                                                            if is_t {
                                                                m.insert(uid, TypingEntry {
                                                                    display_name: dn.to_string(),
                                                                    expires_at: Instant::now() + Duration::from_millis(3500),
                                                                });
                                                            } else {
                                                                m.remove(&uid);
                                                            }
                                                        }
                                                        if is_t {
                                                            let typing_ref = Arc::clone(&typing_by_conv);
                                                            let on_ev = Arc::clone(&on_event);
                                                            tokio::spawn(async move {
                                                                tokio::time::sleep(Duration::from_millis(3550)).await;
                                                                let now = Instant::now();
                                                                let mut expired = false;
                                                                {
                                                                    let mut guard = typing_ref.lock().expect("typing_by_conv");
                                                                    if let Some(m) = guard.get_mut(&cid) {
                                                                        let before = m.len();
                                                                        m.retain(|_, entry| entry.expires_at > now);
                                                                        expired = m.len() != before;
                                                                    }
                                                                }
                                                                if expired {
                                                                    on_ev(serde_json::json!({
                                                                        "event": "broadcast",
                                                                        "payload": {
                                                                            "payload": {
                                                                                "conversation_id": cid.to_string()
                                                                            }
                                                                        }
                                                                    }));
                                                                }
                                                            });
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        on_event(val);
                                    }
                                }
                                Some(Ok(_)) => {}
                                _ => break false,
                            }
                        }
                    }
                };

                *outbound_slot.lock().expect("outbound_tx lock") = None;
                if should_stop {
                    break;
                }

                tokio::select! {
                    _ = stop_rx.changed() => {
                        if *stop_rx.borrow() { break; }
                    }
                    _ = tokio::time::sleep(backoff) => {}
                }
                backoff = (backoff * 2).min(Duration::from_secs(30));
            }
        });
    }

    pub fn disconnect(&self) {
        if let Some(tx) = self.shutdown_tx.lock().expect("shutdown lock").take() {
            let _ = tx.send(true);
        }
        *self.outbound_tx.lock().expect("outbound lock") = None;
        *self.current_token.lock().expect("token lock") = None;
        *self.active_room.lock().expect("active_room lock") = None;
        self.online_users.lock().expect("online lock").clear();
        self.typing_by_conv.lock().expect("typing lock").clear();
    }
}
