use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::dpapi::{default_session_path, ConversationAlertMode, TimedMuteEntry};
use super::PlatformError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NotificationPrivacyMode {
    #[default]
    Sealed,
    SenderOnly,
    FullPreview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TaskbarBadgeStyle {
    #[default]
    Count,
    Dot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DesktopPreferences {
    pub notification_privacy: NotificationPrivacyMode,
    pub close_to_tray: bool,
    pub lock_on_windows_lock: bool,
    pub idle_lock_minutes: u32,
    pub notification_sound_enabled: bool,
    #[serde(default)]
    pub launch_at_startup: bool,
    #[serde(default = "default_true")]
    pub send_read_receipts: bool,
    #[serde(default = "default_true")]
    pub show_typing_indicators: bool,
    #[serde(default = "default_true")]
    pub generate_link_previews: bool,
    #[serde(default = "default_true")]
    pub share_last_active: bool,
    #[serde(default)]
    pub taskbar_badge_style: TaskbarBadgeStyle,
    #[serde(default)]
    pub conversation_alert_modes_by_user: HashMap<Uuid, HashMap<Uuid, ConversationAlertMode>>,
    #[serde(default)]
    pub archived_conversations_by_user: HashMap<Uuid, Vec<Uuid>>,
    #[serde(default)]
    pub timed_mutes_by_user: HashMap<Uuid, HashMap<Uuid, TimedMuteEntry>>,
}

fn default_true() -> bool {
    true
}

impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            notification_privacy: NotificationPrivacyMode::Sealed,
            close_to_tray: true,
            lock_on_windows_lock: true,
            idle_lock_minutes: 15,
            notification_sound_enabled: true,
            launch_at_startup: false,
            send_read_receipts: true,
            show_typing_indicators: true,
            generate_link_previews: true,
            share_last_active: true,
            taskbar_badge_style: TaskbarBadgeStyle::Count,
            conversation_alert_modes_by_user: HashMap::new(),
            archived_conversations_by_user: HashMap::new(),
            timed_mutes_by_user: HashMap::new(),
        }
    }
}

pub fn is_valid_idle_lock_minutes(minutes: u32) -> bool {
    matches!(minutes, 0 | 5 | 15 | 30)
}

/// Resolves `%LOCALAPPDATA%\PrivateTalk\<profile_or_default>\preferences.json`.
pub fn default_preferences_path(profile_override: Option<&str>) -> PathBuf {
    default_session_path(profile_override).with_file_name("preferences.json")
}

pub fn load_preferences_from_path(path: &Path) -> DesktopPreferences {
    let Ok(bytes) = fs::read(path) else {
        return DesktopPreferences::default();
    };
    serde_json::from_slice::<DesktopPreferences>(&bytes).unwrap_or_default()
}

pub fn save_preferences_to_path(
    path: &Path,
    prefs: &DesktopPreferences,
) -> Result<(), PlatformError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| PlatformError::IoError)?;
    }
    let json = serde_json::to_vec_pretty(prefs).map_err(|_| PlatformError::IoError)?;
    let tmp_name = format!(
        "{}.tmp.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("preferences.json"),
        Uuid::new_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, json).map_err(|_| PlatformError::IoError)?;
    if let Err(err) = super::atomic_replace_file(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}
