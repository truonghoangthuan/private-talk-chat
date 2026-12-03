pub mod clipboard;
pub mod dpapi;
pub mod notifications;
pub mod preferences;
pub mod startup;
pub mod taskbar;
pub mod tray;
pub mod window;

use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PlatformError {
    #[error("DPAPI protection failed")]
    DpapiProtectFailed,
    #[error("DPAPI unprotection failed")]
    DpapiUnprotectFailed,
    #[error("session storage error")]
    IoError,
    #[error("taskbar COM update failed")]
    TaskbarError,
    #[error("notification error")]
    NotificationError,
    #[error("clipboard image operation failed")]
    ClipboardError,
    #[error("startup registry operation failed")]
    StartupRegistryError,
}

#[cfg(windows)]
pub(crate) fn atomic_replace_file(src: &Path, dst: &Path) -> Result<(), PlatformError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let src_w: Vec<u16> = src.as_os_str().encode_wide().chain(Some(0)).collect();
    let dst_w: Vec<u16> = dst.as_os_str().encode_wide().chain(Some(0)).collect();
    for attempt in 0..8 {
        let res = unsafe {
            MoveFileExW(
                PCWSTR(src_w.as_ptr()),
                PCWSTR(dst_w.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if res.is_ok() {
            return Ok(());
        }
        if attempt < 7 {
            let delay_ms = 10u64 * (1u64 << attempt.min(4));
            std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        }
    }
    Err(PlatformError::IoError)
}

#[cfg(not(windows))]
pub(crate) fn atomic_replace_file(src: &Path, dst: &Path) -> Result<(), PlatformError> {
    std::fs::rename(src, dst).map_err(|_| PlatformError::IoError)
}
