use std::collections::HashMap;
use std::sync::atomic::Ordering;

use chrono::{DateTime, Utc};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

use crate::platform::dpapi::{ConversationAlertMode, DpapiProtectedSession, TimedMuteEntry};
use crate::platform::preferences::{
    is_valid_idle_lock_minutes, save_preferences_to_path, NotificationPrivacyMode,
    TaskbarBadgeStyle,
};
use crate::platform::taskbar::update_taskbar_unread_badge_with_style;

use super::{compute_total_unread, AppError, AppState, DesktopPreferencesDto, TimedMuteDto};

pub fn preferences_get_core(state: &AppState) -> DesktopPreferencesDto {
    let prefs = state.preferences.lock().expect("preferences mutex");
    DesktopPreferencesDto {
        notification_privacy: prefs.notification_privacy,
        close_to_tray: prefs.close_to_tray,
        lock_on_windows_lock: prefs.lock_on_windows_lock,
        idle_lock_minutes: prefs.idle_lock_minutes,
        notification_sound_enabled: prefs.notification_sound_enabled,
        launch_at_startup: prefs.launch_at_startup,
        send_read_receipts: prefs.send_read_receipts,
        show_typing_indicators: prefs.show_typing_indicators,
        generate_link_previews: prefs.generate_link_previews,
        share_last_active: prefs.share_last_active,
        taskbar_badge_style: prefs.taskbar_badge_style,
    }
}

#[tauri::command]
pub fn preferences_get(state: tauri::State<'_, AppState>) -> Result<DesktopPreferencesDto, AppError> {
    Ok(preferences_get_core(&state))
}

#[derive(Debug, Default)]
pub struct PreferencesUpdatePatch {
    pub notification_privacy: Option<NotificationPrivacyMode>,
    pub close_to_tray: Option<bool>,
    pub lock_on_windows_lock: Option<bool>,
    pub idle_lock_minutes: Option<u32>,
    pub notification_sound_enabled: Option<bool>,
    pub launch_at_startup: Option<bool>,
    pub send_read_receipts: Option<bool>,
    pub show_typing_indicators: Option<bool>,
    pub generate_link_previews: Option<bool>,
    pub share_last_active: Option<bool>,
    pub taskbar_badge_style: Option<TaskbarBadgeStyle>,
    pub muted_conversation_ids: Option<Vec<String>>,
    pub conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
    pub archived_conversation_ids: Option<Vec<String>>,
    pub timed_mutes: Option<HashMap<String, TimedMuteDto>>,
}

pub fn resolve_effective_alert_mode(
    sess: &DpapiProtectedSession,
    cid: Uuid,
    now: DateTime<Utc>,
) -> ConversationAlertMode {
    if let Some(entry) = sess.timed_mutes.get(&cid) {
        if now < entry.muted_until {
            return ConversationAlertMode::Muted;
        }
        return entry.previous_mode;
    }
    sess.conversation_alert_modes
        .get(&cid)
        .copied()
        .unwrap_or_else(|| {
            if sess.muted_conversation_ids.contains(&cid) {
                ConversationAlertMode::Muted
            } else {
                ConversationAlertMode::All
            }
        })
}

pub fn emit_conversation_organization_updated<R: Runtime>(
    app: &AppHandle<R>,
    sess: &DpapiProtectedSession,
) {
    let modes: HashMap<String, ConversationAlertMode> = sess
        .conversation_alert_modes
        .iter()
        .map(|(cid, mode)| (cid.to_string(), *mode))
        .collect();
    let muted: Vec<String> = sess
        .muted_conversation_ids
        .iter()
        .map(ToString::to_string)
        .collect();
    let timed: HashMap<String, TimedMuteDto> = sess
        .timed_mutes
        .iter()
        .map(|(cid, entry)| {
            (
                cid.to_string(),
                TimedMuteDto {
                    muted_until: entry.muted_until,
                    previous_mode: entry.previous_mode,
                },
            )
        })
        .collect();
    let archived: Vec<String> = sess
        .archived_conversation_ids
        .iter()
        .map(ToString::to_string)
        .collect();
    let _ = app.emit(
        "preferences:conversation_organization_updated",
        serde_json::json!({
            "conversation_alert_modes": modes,
            "muted_conversation_ids": muted,
            "timed_mutes": timed,
            "archived_conversation_ids": archived,
        }),
    );
}

pub async fn reconcile_expired_timed_mutes(
    state: &AppState,
    user_id: Uuid,
    now: DateTime<Utc>,
) -> Result<bool, AppError> {
    let has_expired = state
        .inspect_session(|s| s.user_id == user_id && s.timed_mutes.values().any(|e| now >= e.muted_until))
        .unwrap_or(false);
    if !has_expired {
        return Ok(false);
    }

    let changed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let changed_ref = std::sync::Arc::clone(&changed);
    let updated = state
        .mutate_session_if_dirty(user_id, move |cur| {
            let expired_cids: Vec<(Uuid, ConversationAlertMode)> = cur
                .timed_mutes
                .iter()
                .filter(|(_, entry)| now >= entry.muted_until)
                .map(|(cid, entry)| (*cid, entry.previous_mode))
                .collect();
            if expired_cids.is_empty() {
                return false;
            }
            changed_ref.store(true, Ordering::SeqCst);
            for (cid, prev_mode) in expired_cids {
                cur.timed_mutes.remove(&cid);
                cur.conversation_alert_modes.insert(cid, prev_mode);
            }
            cur.muted_conversation_ids = cur
                .conversation_alert_modes
                .iter()
                .filter_map(|(cid, m)| (*m == ConversationAlertMode::Muted).then_some(*cid))
                .collect();
            true
        })
        .await?;

    if !changed.load(Ordering::SeqCst) {
        return Ok(false);
    }

    if let Some(s) = updated {
        let _file_guard = state
            .preferences_file_lock
            .lock()
            .expect("preferences file lock");
        let mut prefs = state.preferences.lock().expect("preferences mutex");
        prefs
            .conversation_alert_modes_by_user
            .insert(user_id, s.conversation_alert_modes.clone());
        prefs
            .timed_mutes_by_user
            .insert(user_id, s.timed_mutes.clone());
        let _ = save_preferences_to_path(&state.preferences_path, &prefs);
    }
    Ok(true)
}

pub async fn preferences_update_extended_core(
    state: &AppState,
    patch: PreferencesUpdatePatch,
) -> Result<DesktopPreferencesDto, AppError> {
    if let Some(mins) = patch.idle_lock_minutes {
        if !is_valid_idle_lock_minutes(mins) {
            return Err(AppError::new(
                "INVALID_PREFERENCE",
                "idle_lock_minutes must be one of 0, 5, 15, or 30.",
            ));
        }
    }

    let parsed_timed_mutes: Option<HashMap<Uuid, TimedMuteEntry>> =
        if let Some(raw_timed) = patch.timed_mutes {
            let mut map = HashMap::with_capacity(raw_timed.len());
            for (raw_cid, dto) in raw_timed {
                if dto.previous_mode == ConversationAlertMode::Muted {
                    return Err(AppError::new(
                        "INVALID_PREFERENCE",
                        "Timed mute previous_mode cannot be Muted.",
                    ));
                }
                let cid = Uuid::parse_str(raw_cid.trim())
                    .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
                map.insert(
                    cid,
                    TimedMuteEntry {
                        muted_until: dto.muted_until,
                        previous_mode: dto.previous_mode,
                    },
                );
            }
            Some(map)
        } else {
            None
        };

    let parsed_archived: Option<Vec<Uuid>> = if let Some(raw_archived) = patch.archived_conversation_ids {
        let mut list = Vec::with_capacity(raw_archived.len());
        for raw_cid in raw_archived {
            let cid = Uuid::parse_str(raw_cid.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
            if !list.contains(&cid) {
                list.push(cid);
            }
        }
        Some(list)
    } else {
        None
    };

    let updated_prefs = {
        let _file_guard = state
            .preferences_file_lock
            .lock()
            .expect("preferences file lock");
        if let Some(launch) = patch.launch_at_startup {
            let is_test_profile = state
                .preferences_path
                .parent()
                .and_then(|p| p.to_str())
                .is_some_and(|s| s.contains("Temp") || s.contains("tmp"));
            if !is_test_profile {
                crate::platform::startup::set_launch_at_startup(launch, None).map_err(|_| {
                    AppError::new(
                        "STARTUP_REGISTRY_ERROR",
                        "Failed to update Windows startup registry entry.",
                    )
                })?;
            }
        }
        let mut prefs = state.preferences.lock().expect("preferences mutex");
        if let Some(np) = patch.notification_privacy {
            prefs.notification_privacy = np;
        }
        if let Some(ctt) = patch.close_to_tray {
            prefs.close_to_tray = ctt;
        }
        if let Some(lowl) = patch.lock_on_windows_lock {
            prefs.lock_on_windows_lock = lowl;
        }
        if let Some(ilm) = patch.idle_lock_minutes {
            prefs.idle_lock_minutes = ilm;
        }
        if let Some(nse) = patch.notification_sound_enabled {
            prefs.notification_sound_enabled = nse;
        }
        if let Some(launch) = patch.launch_at_startup {
            prefs.launch_at_startup = launch;
        }
        if let Some(srr) = patch.send_read_receipts {
            prefs.send_read_receipts = srr;
        }
        if let Some(sti) = patch.show_typing_indicators {
            prefs.show_typing_indicators = sti;
        }
        if let Some(glp) = patch.generate_link_previews {
            prefs.generate_link_previews = glp;
        }
        if let Some(sla) = patch.share_last_active {
            prefs.share_last_active = sla;
        }
        if let Some(tbs) = patch.taskbar_badge_style {
            prefs.taskbar_badge_style = tbs;
        }
        save_preferences_to_path(&state.preferences_path, &prefs)
            .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
        prefs.clone()
    };

    if let Some(share_last) = patch.share_last_active {
        if let Ok(sess) = state.active_session() {
            let _ = state
                .supabase
                .rpc_set_last_active_sharing(&sess.supabase_access_token, sess.user_id, share_last)
                .await;
            state
                .realtime
                .set_share_last_active(sess.user_id, share_last);
        }
    }

    if let Some(modes_raw) = patch.conversation_alert_modes {
        let mut parsed_modes = HashMap::with_capacity(modes_raw.len());
        let mut parsed_muted = Vec::new();
        for (raw_cid, mode) in modes_raw {
            let cid = Uuid::parse_str(raw_cid.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
            parsed_modes.insert(cid, mode);
            if mode == ConversationAlertMode::Muted {
                parsed_muted.push(cid);
            }
        }
        if let Ok(sess) = state.active_session() {
            let persisted_modes = parsed_modes.clone();
            {
                let _file_guard = state
                    .preferences_file_lock
                    .lock()
                    .expect("preferences file lock");
                let mut prefs = state.preferences.lock().expect("preferences mutex");
                prefs
                    .conversation_alert_modes_by_user
                    .insert(sess.user_id, persisted_modes);
                save_preferences_to_path(&state.preferences_path, &prefs)
                    .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
            }
            state
                .mutate_session_if_dirty(sess.user_id, move |cur| {
                    if cur.conversation_alert_modes == parsed_modes
                        && cur.muted_conversation_ids == parsed_muted
                    {
                        return false;
                    }
                    cur.conversation_alert_modes = parsed_modes;
                    cur.muted_conversation_ids = parsed_muted;
                    true
                })
                .await?;
        }
    } else if let Some(muted_raw) = patch.muted_conversation_ids {
        let mut parsed_muted = Vec::with_capacity(muted_raw.len());
        for raw in muted_raw {
            let cid = Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid muted conversation ID"))?;
            if !parsed_muted.contains(&cid) {
                parsed_muted.push(cid);
            }
        }
        if let Ok(sess) = state.active_session() {
            let updated_session = state
                .mutate_session_if_dirty(sess.user_id, move |cur| {
                    let mut next_modes = cur.conversation_alert_modes.clone();
                    for (_, m) in next_modes.iter_mut() {
                        if *m == ConversationAlertMode::Muted {
                            *m = ConversationAlertMode::All;
                        }
                    }
                    for cid in &parsed_muted {
                        next_modes.insert(*cid, ConversationAlertMode::Muted);
                    }
                    if cur.muted_conversation_ids == parsed_muted
                        && cur.conversation_alert_modes == next_modes
                    {
                        return false;
                    }
                    cur.muted_conversation_ids = parsed_muted;
                    cur.conversation_alert_modes = next_modes;
                    true
                })
                .await?;
            if let Some(s) = updated_session {
                let _file_guard = state
                    .preferences_file_lock
                    .lock()
                    .expect("preferences file lock");
                let mut prefs = state.preferences.lock().expect("preferences mutex");
                prefs
                    .conversation_alert_modes_by_user
                    .insert(sess.user_id, s.conversation_alert_modes.clone());
                save_preferences_to_path(&state.preferences_path, &prefs)
                    .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
            }
        }
    }

    if let Ok(sess) = state.active_session() {
        if parsed_archived.is_some() || parsed_timed_mutes.is_some() {
            let archived_for_prefs = parsed_archived.clone();
            let timed_for_prefs = parsed_timed_mutes.clone();
            {
                let _file_guard = state
                    .preferences_file_lock
                    .lock()
                    .expect("preferences file lock");
                let mut prefs = state.preferences.lock().expect("preferences mutex");
                if let Some(arch) = archived_for_prefs {
                    prefs.archived_conversations_by_user.insert(sess.user_id, arch);
                }
                if let Some(tm) = timed_for_prefs {
                    prefs.timed_mutes_by_user.insert(sess.user_id, tm);
                }
                save_preferences_to_path(&state.preferences_path, &prefs)
                    .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
            }
            state
                .mutate_session_if_dirty(sess.user_id, move |cur| {
                    let mut dirty = false;
                    if let Some(arch) = parsed_archived {
                        if cur.archived_conversation_ids != arch {
                            cur.archived_conversation_ids = arch;
                            dirty = true;
                        }
                    }
                    if let Some(tm) = parsed_timed_mutes {
                        if cur.timed_mutes != tm {
                            cur.timed_mutes = tm;
                            dirty = true;
                        }
                    }
                    dirty
                })
                .await?;
        }
    }

    Ok(DesktopPreferencesDto {
        notification_privacy: updated_prefs.notification_privacy,
        close_to_tray: updated_prefs.close_to_tray,
        lock_on_windows_lock: updated_prefs.lock_on_windows_lock,
        idle_lock_minutes: updated_prefs.idle_lock_minutes,
        notification_sound_enabled: updated_prefs.notification_sound_enabled,
        launch_at_startup: updated_prefs.launch_at_startup,
        send_read_receipts: updated_prefs.send_read_receipts,
        show_typing_indicators: updated_prefs.show_typing_indicators,
        generate_link_previews: updated_prefs.generate_link_previews,
        share_last_active: updated_prefs.share_last_active,
        taskbar_badge_style: updated_prefs.taskbar_badge_style,
    })
}

pub async fn preferences_update_core(
    state: &AppState,
    notification_privacy: Option<NotificationPrivacyMode>,
    close_to_tray: Option<bool>,
    lock_on_windows_lock: Option<bool>,
    idle_lock_minutes: Option<u32>,
    notification_sound_enabled: Option<bool>,
    muted_conversation_ids: Option<Vec<String>>,
    conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
) -> Result<DesktopPreferencesDto, AppError> {
    preferences_update_extended_core(
        state,
        PreferencesUpdatePatch {
            notification_privacy,
            close_to_tray,
            lock_on_windows_lock,
            idle_lock_minutes,
            notification_sound_enabled,
            muted_conversation_ids,
            conversation_alert_modes,
            ..Default::default()
        },
    )
    .await
}

#[tauri::command]
pub async fn preferences_update<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    notification_privacy: Option<NotificationPrivacyMode>,
    close_to_tray: Option<bool>,
    lock_on_windows_lock: Option<bool>,
    idle_lock_minutes: Option<u32>,
    notification_sound_enabled: Option<bool>,
    launch_at_startup: Option<bool>,
    send_read_receipts: Option<bool>,
    show_typing_indicators: Option<bool>,
    generate_link_previews: Option<bool>,
    share_last_active: Option<bool>,
    taskbar_badge_style: Option<TaskbarBadgeStyle>,
    muted_conversation_ids: Option<Vec<String>>,
    conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
    archived_conversation_ids: Option<Vec<String>>,
    timed_mutes: Option<HashMap<String, TimedMuteDto>>,
) -> Result<DesktopPreferencesDto, AppError> {
    let dto = preferences_update_extended_core(
        &state,
        PreferencesUpdatePatch {
            notification_privacy,
            close_to_tray,
            lock_on_windows_lock,
            idle_lock_minutes,
            notification_sound_enabled,
            launch_at_startup,
            send_read_receipts,
            show_typing_indicators,
            generate_link_previews,
            share_last_active,
            taskbar_badge_style,
            muted_conversation_ids,
            conversation_alert_modes,
            archived_conversation_ids,
            timed_mutes,
        },
    )
    .await?;
    refresh_taskbar_badge(&app, &state).await;
    Ok(dto)
}

#[tauri::command]
pub fn window_set_theme<R: Runtime>(app: AppHandle<R>, dark: bool) {
    if let Some(window) = app.get_webview_window("main") {
        crate::platform::window::apply_window_frame_attributes(&window, dark);
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), AppError> {
    crate::platform::window::open_external_url_in_browser(&url)
        .map_err(|msg| AppError::new("VALIDATION_ERROR", msg))
}

pub fn message_mentions_user(text: Option<&str>, username: &str) -> bool {
    let Some(body) = text else {
        return false;
    };
    let target = username.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    let body_lower = body.to_ascii_lowercase();
    let bytes = body_lower.as_bytes();
    let needle = format!("@{target}");
    let mut start = 0usize;
    while let Some(rel) = body_lower[start..].find(&needle) {
        let idx = start + rel;
        let before_ok = idx == 0 || bytes[idx - 1].is_ascii_whitespace();
        let after_idx = idx + needle.len();
        let after_ok = after_idx >= bytes.len()
            || !(bytes[after_idx].is_ascii_alphanumeric() || bytes[after_idx] == b'_');
        if before_ok && after_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

pub fn message_mentions_user_or_all(text: Option<&str>, username: &str, is_group: bool) -> bool {
    message_mentions_user(text, username) || (is_group && message_mentions_user(text, "all"))
}

pub fn should_notify_for_message(
    mode: ConversationAlertMode,
    is_locked: bool,
    is_focused: bool,
    sender_id: Uuid,
    current_user_id: Uuid,
    is_mention_or_reply: bool,
    is_dnd: bool,
) -> bool {
    if is_dnd || sender_id == current_user_id || is_focused || mode == ConversationAlertMode::Muted {
        return false;
    }
    match mode {
        ConversationAlertMode::All => true,
        ConversationAlertMode::MentionsOnly => !is_locked && is_mention_or_reply,
        ConversationAlertMode::Muted => false,
    }
}

pub async fn refresh_taskbar_badge<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    let style = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .taskbar_badge_style;
    if let Ok(sess) = state.ensure_active_session().await {
        if let Ok(total) = compute_total_unread(state, &sess).await {
            update_taskbar_unread_badge_with_style(app, total, style);
        }
    } else {
        update_taskbar_unread_badge_with_style(app, 0, style);
    }
}

pub fn schedule_taskbar_badge_refresh<R: Runtime>(app: AppHandle<R>) {
    let st = app.state::<AppState>();
    if st.badge_refresh_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        let st = app.state::<AppState>();
        st.badge_refresh_pending.store(false, Ordering::SeqCst);
        refresh_taskbar_badge(&app, &st).await;
    });
}

pub fn should_dispatch_locked_sealed_notification(
    sender_id: Uuid,
    current_user_id: Uuid,
    is_focused: bool,
    is_muted: bool,
) -> bool {
    sender_id != current_user_id && !is_focused && !is_muted
}

const MAX_CUSTOM_QUICK_SEND_ENTRIES: usize = 500;

fn build_emoji_preferences_dto(
    sess: &DpapiProtectedSession,
) -> super::EmojiPreferencesDto {
    super::EmojiPreferencesDto {
        quick_send_emojis: sess
            .quick_send_emojis
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect(),
        quick_reaction_emojis: sess.quick_reaction_emojis.clone(),
    }
}

async fn persist_emoji_prefs(
    state: &AppState,
    sess: &DpapiProtectedSession,
) -> Result<(), AppError> {
    let payload = crate::platform::dpapi::DpapiProtectedEmojiPreferences {
        version: 1,
        user_id: sess.user_id,
        quick_send_emojis: sess.quick_send_emojis.clone(),
        quick_reaction_emojis: sess.quick_reaction_emojis.clone(),
    };
    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    tokio::task::spawn_blocking(move || {
        let _guard = file_lock.lock().expect("session file lock");
        crate::platform::dpapi::save_emoji_prefs(&session_path, &payload)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to persist emoji preferences."))
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Emoji preferences save task failed"))??;
    Ok(())
}

pub async fn conversation_quick_emoji_set_core(
    state: &AppState,
    conversation_id: &str,
    emoji: Option<String>,
) -> Result<super::EmojiPreferencesDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let cleaned = emoji
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref e) = cleaned {
        if !crate::crypto::emoji_catalog::is_valid_reaction_emoji(e) {
            return Err(AppError::new(
                "VALIDATION_ERROR",
                "Quick-send emoji must come from the offline emoji catalog.",
            ));
        }
        if !sess.quick_send_emojis.contains_key(&cid)
            && sess.quick_send_emojis.len() >= MAX_CUSTOM_QUICK_SEND_ENTRIES
        {
            return Err(AppError::new(
                "VALIDATION_ERROR",
                "Maximum 500 per-conversation quick-send emoji overrides reached.",
            ));
        }
    }

    let updated = state
        .mutate_session_if_dirty(sess.user_id, move |cur| {
            match cleaned {
                Some(val) => {
                    if cur.quick_send_emojis.get(&cid) == Some(&val) {
                        return false;
                    }
                    cur.quick_send_emojis.insert(cid, val);
                    true
                }
                None => cur.quick_send_emojis.remove(&cid).is_some(),
            }
        })
        .await?;
    if let Some(ref updated) = updated {
        persist_emoji_prefs(state, updated).await?;
        return Ok(build_emoji_preferences_dto(updated));
    }
    let cur = state.active_session()?;
    Ok(build_emoji_preferences_dto(&cur))
}

pub async fn quick_reactions_set_core(
    state: &AppState,
    emojis: Option<Vec<String>>,
) -> Result<super::EmojiPreferencesDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let next_list: Vec<String> = match emojis {
        None => Vec::new(),
        Some(raw) => {
            if raw.len() != 6 {
                return Err(AppError::new(
                    "VALIDATION_ERROR",
                    "Hover reaction bar requires exactly 6 emojis.",
                ));
            }
            let mut seen = std::collections::HashSet::with_capacity(6);
            let mut normalized = Vec::with_capacity(6);
            for item in raw {
                let trimmed = item.trim().to_string();
                if !crate::crypto::emoji_catalog::is_valid_reaction_emoji(&trimmed) {
                    return Err(AppError::new(
                        "VALIDATION_ERROR",
                        "Every reaction emoji must come from the offline emoji catalog.",
                    ));
                }
                if !seen.insert(trimmed.clone()) {
                    return Err(AppError::new(
                        "VALIDATION_ERROR",
                        "Hover reaction slots cannot contain duplicate emojis.",
                    ));
                }
                normalized.push(trimmed);
            }
            normalized
        }
    };

    let updated = state
        .mutate_session_if_dirty(sess.user_id, move |cur| {
            if cur.quick_reaction_emojis == next_list {
                return false;
            }
            cur.quick_reaction_emojis = next_list;
            true
        })
        .await?;
    if let Some(ref updated) = updated {
        persist_emoji_prefs(state, updated).await?;
        return Ok(build_emoji_preferences_dto(updated));
    }
    let cur = state.active_session()?;
    Ok(build_emoji_preferences_dto(&cur))
}

#[tauri::command]
pub async fn conversation_quick_emoji_set<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    conversation_id: String,
    emoji: Option<String>,
) -> Result<super::EmojiPreferencesDto, AppError> {
    let dto = conversation_quick_emoji_set_core(&state, &conversation_id, emoji).await?;
    let _ = app.emit("preferences:emoji_preferences_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn quick_reactions_set<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    emojis: Option<Vec<String>>,
) -> Result<super::EmojiPreferencesDto, AppError> {
    let dto = quick_reactions_set_core(&state, emojis).await?;
    let _ = app.emit("preferences:emoji_preferences_updated", &dto);
    Ok(dto)
}
