pub mod clipboard;
pub mod dpapi;
pub mod notifications;
pub mod preferences;
pub mod taskbar;
pub mod tray;
pub mod window;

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
}
