use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

use crate::platform::dpapi::{ConversationAlertMode, DpapiProtectedSession};
use crate::platform::notifications::dispatch_message_notification;
use crate::platform::preferences::NotificationPrivacyMode;
use crate::supabase::auth::jwt_is_expiring;

use super::{
    conversations, messages, message_mentions_user, outbox, schedule_taskbar_badge_refresh,
    should_notify_for_message, AppState,
};

pub fn connect_realtime_for_session<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    sess: &DpapiProtectedSession,
) {
    state.realtime.set_user_online(sess.user_id, true);
    if let Some(cfg) = state.supabase.config.clone() {
        let app_handle = app.clone();
        let current_user = sess.user_id;
        let provider_app = app.clone();
        let token_provider: crate::supabase::realtime::TokenProvider = Arc::new(move || {
            let h = provider_app.clone();
            Box::pin(async move {
                let st = h.state::<AppState>();
                let sess = st.active_session().ok()?;
                if !jwt_is_expiring(&sess.supabase_access_token, 60) {
                    return Some(sess.supabase_access_token.clone());
                }
                if sess.is_locked {
                    let _guard = st.refresh_lock.lock().await;
                    let latest = st.active_session().ok()?;
                    if !jwt_is_expiring(&latest.supabase_access_token, 60) {
                        return Some(latest.supabase_access_token.clone());
                    }
                    let tokens = st
                        .supabase
                        .auth_refresh(&latest.supabase_refresh_token)
                        .await
                        .ok()?;
                    let new_access = tokens.access_token.clone();
                    let new_refresh = tokens.refresh_token;
                    let updated = st
                        .mutate_session_for_user(latest.user_id, move |cur| {
                            cur.supabase_access_token = new_access;
                            cur.supabase_refresh_token = new_refresh;
                        })
                        .await
                        .ok()??;
                    return Some(updated.supabase_access_token.clone());
                }
                st.ensure_active_session()
                    .await
                    .ok()
                    .map(|s| s.supabase_access_token.clone())
            })
        });
        state.realtime.connect_remote(
            cfg,
            sess.user_id,
            sess.supabase_access_token.clone(),
            Some(token_provider),
            move |val| {
                let event = val.get("event").and_then(|e| e.as_str()).unwrap_or("");
                if event == "realtime_connected" {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let st = app_clone.state::<AppState>();
                        let _ = outbox::outbox_flush_core(&st, Some(&app_clone)).await;
                    });
                } else if event == "presence_state" || event == "presence_diff" {
                    let ids = app_handle
                        .state::<AppState>()
                        .realtime
                        .online_user_ids();
                    let _ = app_handle.emit(
                        "realtime:presence_changed",
                        serde_json::json!({ "online_user_ids": ids }),
                    );
                } else if event == "broadcast" {
                    if let Some(cid_s) = val
                        .pointer("/payload/payload/conversation_id")
                        .and_then(|v| v.as_str())
                    {
                        if let Ok(cid) = Uuid::parse_str(cid_s) {
                            let typing_users = app_handle
                                .state::<AppState>()
                                .realtime
                                .prune_and_get_typing(cid);
                            let _ = app_handle.emit(
                                "realtime:typing_changed",
                                serde_json::json!({
                                    "conversation_id": cid.to_string(),
                                    "typing_users": typing_users,
                                }),
                            );
                        }
                    }
                } else if event == "postgres_changes" {
                    let table = val
                        .pointer("/payload/data/table")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let app_clone = app_handle.clone();
                    match table {
                        "messages" => {
                            let is_insert = val
                                .pointer("/payload/data/type")
                                .and_then(|v| v.as_str())
                                == Some("INSERT");
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let sender_opt = val
                                .pointer("/payload/data/record/sender_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());

                            if is_insert && sender_opt == Some(current_user) {
                                if let Some(mid) = msg_id_opt {
                                    let st = app_handle.state::<AppState>();
                                    let mut guard = st.recent_sent_ids.lock().expect("recent_sent_ids");
                                    if let Some(sent_at) = guard.get(&mid).copied() {
                                        guard.pop(&mid);
                                        if sent_at.elapsed() < std::time::Duration::from_secs(15) {
                                            return;
                                        }
                                    }
                                }
                            }

                            tauri::async_runtime::spawn(async move {
                                let st = app_clone.state::<AppState>();
                                if let Ok(sess) = st.active_session() {
                                    if sess.is_locked {
                                        if is_insert {
                                            if let (Some(cid), Some(sid)) =
                                                (conv_id_opt, sender_opt)
                                            {
                                                let is_focused = app_clone
                                                    .get_webview_window("main")
                                                    .and_then(|w| w.is_focused().ok())
                                                    .unwrap_or(false);
                                                let mode = sess
                                                    .conversation_alert_modes
                                                    .get(&cid)
                                                    .copied()
                                                    .unwrap_or_else(|| {
                                                        if sess.muted_conversation_ids.contains(&cid) {
                                                            ConversationAlertMode::Muted
                                                        } else {
                                                            ConversationAlertMode::All
                                                        }
                                                    });
                                                if should_notify_for_message(
                                                    mode,
                                                    true,
                                                    is_focused,
                                                    sid,
                                                    current_user,
                                                    false,
                                                ) {
                                                    dispatch_message_notification(
                                                        &app_clone,
                                                        cid,
                                                        "",
                                                        "",
                                                        NotificationPrivacyMode::Sealed,
                                                        true,
                                                        &st.toast_conversations,
                                                    );
                                                    let sound_on = st
                                                        .preferences
                                                        .lock()
                                                        .expect("preferences mutex")
                                                        .notification_sound_enabled;
                                                    if sound_on {
                                                        let _ = app_clone.emit(
                                                            "notification:play_sound",
                                                            serde_json::json!({ "conversation_id": cid.to_string() }),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                        return;
                                    }
                                }
                                schedule_taskbar_badge_refresh(app_clone.clone());

                                if let (Some(cid), Some(mid), Some(sid)) =
                                    (conv_id_opt, msg_id_opt, sender_opt)
                                {
                                    if let Ok(dto) = messages::fetch_and_decrypt_single_message(
                                        &st, cid, mid,
                                    )
                                    .await
                                    {
                                        let _ = app_clone.emit("realtime:message_upsert", &dto);
                                        if sid != current_user && !dto.is_removed {
                                            let is_focused = app_clone
                                                .get_webview_window("main")
                                                .and_then(|w| w.is_focused().ok())
                                                .unwrap_or(false);
                                            if !is_focused {
                                                let (mode, is_locked, my_username) = st
                                                    .active_session()
                                                    .map(|s| {
                                                        let m = s
                                                            .conversation_alert_modes
                                                            .get(&cid)
                                                            .copied()
                                                            .unwrap_or_else(|| {
                                                                if s.muted_conversation_ids.contains(&cid) {
                                                                    ConversationAlertMode::Muted
                                                                } else {
                                                                    ConversationAlertMode::All
                                                                }
                                                            });
                                                        (m, s.is_locked, s.username.clone())
                                                    })
                                                    .unwrap_or((ConversationAlertMode::All, false, String::new()));
                                                let is_mention_or_reply =
                                                    message_mentions_user(dto.text.as_deref(), &my_username)
                                                        || dto
                                                            .reply_to
                                                            .as_ref()
                                                            .is_some_and(|r| r.sender_id == current_user.to_string());
                                                if should_notify_for_message(
                                                    mode,
                                                    is_locked,
                                                    is_focused,
                                                    sid,
                                                    current_user,
                                                    is_mention_or_reply,
                                                ) {
                                                    let (privacy, sound_on) = {
                                                        let p = st.preferences.lock().expect("preferences mutex");
                                                        (p.notification_privacy, p.notification_sound_enabled)
                                                    };
                                                    let preview = dto
                                                        .text
                                                        .as_deref()
                                                        .unwrap_or("Sent an encrypted attachment");
                                                    dispatch_message_notification(
                                                        &app_clone,
                                                        cid,
                                                        &dto.sender_display_name,
                                                        preview,
                                                        privacy,
                                                        is_locked,
                                                        &st.toast_conversations,
                                                    );
                                                    if sound_on {
                                                        let _ = app_clone.emit(
                                                            "notification:play_sound",
                                                            serde_json::json!({ "conversation_id": cid.to_string() }),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            });
                        }
                        "message_reads" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            schedule_taskbar_badge_refresh(app_clone.clone());
                            if let (Some(cid), Some(mid)) = (conv_id_opt, msg_id_opt) {
                                let st = app_clone.state::<AppState>();
                                st.pending_seen_batch
                                    .lock()
                                    .expect("pending_seen_batch")
                                    .insert((cid, mid));
                                if !st.seen_batch_scheduled.swap(true, Ordering::SeqCst) {
                                    tauri::async_runtime::spawn(async move {
                                        tokio::time::sleep(std::time::Duration::from_millis(100))
                                            .await;
                                        let st = app_clone.state::<AppState>();
                                        st.seen_batch_scheduled.store(false, Ordering::SeqCst);
                                        let items: Vec<(Uuid, Uuid)> = {
                                            let mut guard = st
                                                .pending_seen_batch
                                                .lock()
                                                .expect("pending_seen_batch");
                                            guard.drain().collect()
                                        };
                                        let mut by_conv: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
                                        for (c, m) in items {
                                            by_conv.entry(c).or_default().push(m);
                                        }
                                        for (c, mids) in by_conv {
                                            if let Ok(seen_map) =
                                                messages::get_seen_receipts_for_messages(
                                                    &st, c, &mids,
                                                )
                                                .await
                                            {
                                                for m in mids {
                                                    let seen_by =
                                                        seen_map.get(&m).cloned().unwrap_or_default();
                                                    let _ = app_clone.emit(
                                                        "realtime:message_seen",
                                                        serde_json::json!({
                                                            "conversation_id": c.to_string(),
                                                            "message_id": m.to_string(),
                                                            "seen_by": seen_by,
                                                        }),
                                                    );
                                                }
                                            }
                                        }
                                    });
                                }
                            }
                        }
                        "pinned_messages" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .or_else(|| val.pointer("/payload/data/old_record/conversation_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .or_else(|| val.pointer("/payload/data/old_record/message_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            if let Some(cid) = conv_id_opt {
                                let _ = app_clone.emit(
                                    "realtime:pins_changed",
                                    serde_json::json!({ "conversation_id": cid.to_string() }),
                                );
                                if let Some(mid) = msg_id_opt {
                                    tauri::async_runtime::spawn(async move {
                                        let st = app_clone.state::<AppState>();
                                        if let Ok(dto) = messages::fetch_and_decrypt_single_message(
                                            &st, cid, mid,
                                        )
                                        .await
                                        {
                                            let _ = app_clone.emit("realtime:message_upsert", &dto);
                                        }
                                    });
                                }
                            }
                        }
                        "message_reactions" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .or_else(|| val.pointer("/payload/data/old_record/conversation_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .or_else(|| val.pointer("/payload/data/old_record/message_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            if let (Some(cid), Some(mid)) = (conv_id_opt, msg_id_opt) {
                                tauri::async_runtime::spawn(async move {
                                    let st = app_clone.state::<AppState>();
                                    let Ok(sess) = st.active_session() else {
                                        return;
                                    };
                                    if sess.is_locked {
                                        return;
                                    }
                                    if let Ok(reactions) =
                                        messages::hydrate_reactions_for_message(&st, &sess, cid, mid)
                                            .await
                                    {
                                        let _ = app_clone.emit(
                                            "realtime:reactions_changed",
                                            serde_json::json!({
                                                "conversation_id": cid.to_string(),
                                                "message_id": mid.to_string(),
                                                "reactions": reactions,
                                            }),
                                        );
                                    }
                                });
                            }
                        }
                        "conversations" | "conversation_members" => {
                            let change_type = val
                                .pointer("/payload/data/type")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let is_delete = change_type == "DELETE";
                            let conv_id_opt = if is_delete {
                                val.pointer("/payload/data/old_record/conversation_id")
                                    .or_else(|| val.pointer("/payload/data/old_record/id"))
                            } else {
                                val.pointer("/payload/data/record/conversation_id")
                                    .or_else(|| val.pointer("/payload/data/record/id"))
                            }
                            .and_then(|v| v.as_str())
                            .and_then(|s| Uuid::parse_str(s).ok());
                            let old_user_opt = val
                                .pointer("/payload/data/old_record/user_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let removed_self = is_delete
                                && (table == "conversations"
                                    || (table == "conversation_members"
                                        && old_user_opt == Some(current_user)));
                            tauri::async_runtime::spawn(async move {
                                let st = app_clone.state::<AppState>();
                                if let Some(cid) = conv_id_opt {
                                    if removed_self {
                                        let outbox_changed =
                                            conversations::purge_local_conversation_state(
                                                &st,
                                                current_user,
                                                cid,
                                            )
                                            .await
                                            .unwrap_or(false);
                                        if outbox_changed {
                                            let _ = app_clone
                                                .emit("outbox:updated", serde_json::json!({}));
                                        }
                                        let _ = app_clone.emit(
                                            "realtime:conversation_removed",
                                            serde_json::json!({ "conversation_id": cid.to_string() }),
                                        );
                                        super::refresh_taskbar_badge(&app_clone, &st).await;
                                    } else if let Ok(conv) =
                                        conversations::load_conversation_dto(&st, cid).await
                                    {
                                        let _ =
                                            app_clone.emit("realtime:conversation_updated", &conv);
                                    }
                                }
                            });
                        }
                        "contacts" | "contact_requests" | "blocked_users" => {
                            let _ = app_clone.emit("realtime:contact_added", serde_json::json!({}));
                        }
                        _ => {}
                    }
                }
            },
        );
    }
}
