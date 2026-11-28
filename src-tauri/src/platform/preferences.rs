use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::dpapi::default_session_path;
use super::PlatformError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum NotificationPrivacyMode {
    #[default]
    Sealed,
    SenderOnly,
    FullPreview,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DesktopPreferences {
    pub notification_privacy: NotificationPrivacyMode,
    pub close_to_tray: bool,
    pub lock_on_windows_lock: bool,
    pub idle_lock_minutes: u32,
    pub notification_sound_enabled: bool,
}

impl Default for DesktopPreferences {
    fn default() -> Self {
        Self {
            notification_privacy: NotificationPrivacyMode::Sealed,
            close_to_tray: true,
            lock_on_windows_lock: true,
            idle_lock_minutes: 15,
            notification_sound_enabled: true,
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
    if let Err(err) = atomic_replace_preferences(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }
    Ok(())
}

#[cfg(windows)]
fn atomic_replace_preferences(src: &Path, dst: &Path) -> Result<(), PlatformError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(Some(0)).collect();
    let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
        .map_err(|_| PlatformError::IoError)
    }
}

#[cfg(not(windows))]
fn atomic_replace_preferences(src: &Path, dst: &Path) -> Result<(), PlatformError> {
    fs::rename(src, dst).map_err(|_| PlatformError::IoError)
}
