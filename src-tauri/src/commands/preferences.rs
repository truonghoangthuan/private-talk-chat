use std::collections::HashMap;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager, Runtime};
use uuid::Uuid;

use crate::platform::dpapi::ConversationAlertMode;
use crate::platform::preferences::{
    is_valid_idle_lock_minutes, save_preferences_to_path, NotificationPrivacyMode,
};
use crate::platform::taskbar::update_taskbar_unread_badge;

use super::{compute_total_unread, AppError, AppState, DesktopPreferencesDto};

pub fn preferences_get_core(state: &AppState) -> DesktopPreferencesDto {
    let prefs = state.preferences.lock().expect("preferences mutex");
    DesktopPreferencesDto {
        notification_privacy: prefs.notification_privacy,
        close_to_tray: prefs.close_to_tray,
        lock_on_windows_lock: prefs.lock_on_windows_lock,
        idle_lock_minutes: prefs.idle_lock_minutes,
        notification_sound_enabled: prefs.notification_sound_enabled,
    }
}

#[tauri::command]
pub fn preferences_get(state: tauri::State<'_, AppState>) -> Result<DesktopPreferencesDto, AppError> {
    Ok(preferences_get_core(&state))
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
    if let Some(mins) = idle_lock_minutes {
        if !is_valid_idle_lock_minutes(mins) {
            return Err(AppError::new(
                "INVALID_PREFERENCE",
                "idle_lock_minutes must be one of 0, 5, 15, or 30.",
            ));
        }
    }

    let updated_prefs = {
        let _file_guard = state
            .preferences_file_lock
            .lock()
            .expect("preferences file lock");
        let mut prefs = state.preferences.lock().expect("preferences mutex");
        if let Some(np) = notification_privacy {
            prefs.notification_privacy = np;
        }
        if let Some(ctt) = close_to_tray {
            prefs.close_to_tray = ctt;
        }
        if let Some(lowl) = lock_on_windows_lock {
            prefs.lock_on_windows_lock = lowl;
        }
        if let Some(ilm) = idle_lock_minutes {
            prefs.idle_lock_minutes = ilm;
        }
        if let Some(nse) = notification_sound_enabled {
            prefs.notification_sound_enabled = nse;
        }
        save_preferences_to_path(&state.preferences_path, &prefs)
            .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
        prefs.clone()
    };

    if let Some(modes_raw) = conversation_alert_modes {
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
                .mutate_session_for_user(sess.user_id, move |cur| {
                    cur.conversation_alert_modes = parsed_modes;
                    cur.muted_conversation_ids = parsed_muted;
                })
                .await?;
        }
    } else if let Some(muted_raw) = muted_conversation_ids {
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
                .mutate_session_for_user(sess.user_id, move |cur| {
                    cur.muted_conversation_ids = parsed_muted.clone();
                    for (_, m) in cur.conversation_alert_modes.iter_mut() {
                        if *m == ConversationAlertMode::Muted {
                            *m = ConversationAlertMode::All;
                        }
                    }
                    for cid in parsed_muted {
                        cur.conversation_alert_modes.insert(cid, ConversationAlertMode::Muted);
                    }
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

    Ok(DesktopPreferencesDto {
        notification_privacy: updated_prefs.notification_privacy,
        close_to_tray: updated_prefs.close_to_tray,
        lock_on_windows_lock: updated_prefs.lock_on_windows_lock,
        idle_lock_minutes: updated_prefs.idle_lock_minutes,
        notification_sound_enabled: updated_prefs.notification_sound_enabled,
    })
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
    muted_conversation_ids: Option<Vec<String>>,
    conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
) -> Result<DesktopPreferencesDto, AppError> {
    let dto = preferences_update_core(
        &state,
        notification_privacy,
        close_to_tray,
        lock_on_windows_lock,
        idle_lock_minutes,
        notification_sound_enabled,
        muted_conversation_ids,
        conversation_alert_modes,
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

pub fn should_notify_for_message(
    mode: ConversationAlertMode,
    is_locked: bool,
    is_focused: bool,
    sender_id: Uuid,
    current_user_id: Uuid,
    is_mention_or_reply: bool,
) -> bool {
    if sender_id == current_user_id || is_focused || mode == ConversationAlertMode::Muted {
        return false;
    }
    match mode {
        ConversationAlertMode::All => true,
        ConversationAlertMode::MentionsOnly => !is_locked && is_mention_or_reply,
        ConversationAlertMode::Muted => false,
    }
}

pub async fn refresh_taskbar_badge<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    if let Ok(sess) = state.ensure_active_session().await {
        if let Ok(total) = compute_total_unread(state, &sess).await {
            update_taskbar_unread_badge(app, total);
        }
    } else {
        update_taskbar_unread_badge(app, 0);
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
