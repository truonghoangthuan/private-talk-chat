use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;

use lru::LruCache;
use tauri::{AppHandle, Manager, Runtime, UserAttentionType};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

use super::preferences::NotificationPrivacyMode;

static NEXT_TOAST_ID: AtomicI32 = AtomicI32::new(1);

// 4-byte aligned static WAV image so Win32 PlaySoundW(SND_MEMORY | SND_ASYNC) never reads
// misaligned or freed memory.
#[repr(align(4))]
struct AlignedWav<const N: usize>([u8; N]);

static CHIME_WAV: AlignedWav<{ include_bytes!("../../../src/assets/notify-chime.wav").len() }> =
    AlignedWav(*include_bytes!("../../../src/assets/notify-chime.wav"));

pub fn notification_chime_wav_bytes() -> &'static [u8] {
    &CHIME_WAV.0
}

/// Plays the embedded notification chime natively on Windows so audio works even when the
/// WebView is hidden in the system tray, minimized, or locked. Returns `true` if played natively.
#[cfg(windows)]
pub fn play_notification_sound_native() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};

    let ptr = CHIME_WAV.0.as_ptr() as *const u16;
    unsafe { PlaySoundW(PCWSTR(ptr), None, SND_MEMORY | SND_ASYNC | SND_NODEFAULT).as_bool() }
}

#[cfg(not(windows))]
pub fn play_notification_sound_native() -> bool {
    false
}

pub fn should_request_window_attention(is_visible: bool, is_focused: bool) -> bool {
    is_visible && !is_focused
}

/// Flashes the taskbar button on Windows (`FlashWindowEx` via Tauri `UserAttentionType::Critical`)
/// when the window is visible (open or minimized) and unfocused.
pub fn request_window_attention_if_unfocused<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let is_visible = window.is_visible().unwrap_or(false);
    let is_focused = window.is_focused().unwrap_or(false);
    if should_request_window_attention(is_visible, is_focused) {
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    }
}

pub fn format_notification_content(
    privacy: NotificationPrivacyMode,
    is_locked: bool,
    sender_display: &str,
    preview: &str,
) -> (String, String) {
    if is_locked || privacy == NotificationPrivacyMode::Sealed {
        return ("Zahoo".to_string(), "New encrypted message".to_string());
    }
    if privacy == NotificationPrivacyMode::SenderOnly {
        return (sender_display.to_string(), "New encrypted message".to_string());
    }
    let body = if preview.trim().is_empty() {
        "Sent an encrypted message".to_string()
    } else {
        preview.chars().take(120).collect()
    };
    (sender_display.to_string(), body)
}

/// Dispatches a native Windows desktop notification without writing plaintext contents to logs.
pub fn dispatch_message_notification<R: Runtime>(
    app: &AppHandle<R>,
    conversation_id: Uuid,
    sender_display: &str,
    preview: &str,
    privacy: NotificationPrivacyMode,
    is_locked: bool,
    toast_conversations: &Mutex<LruCache<i32, Uuid>>,
) {
    let (title, body) = format_notification_content(privacy, is_locked, sender_display, preview);
    let mut toast_id = NEXT_TOAST_ID.fetch_add(1, Ordering::Relaxed);
    if toast_id <= 0 {
        NEXT_TOAST_ID.store(2, Ordering::Relaxed);
        toast_id = 1;
    }
    toast_conversations
        .lock()
        .expect("toast map mutex")
        .put(toast_id, conversation_id);

    if let Err(err) = app
        .notification()
        .builder()
        .id(toast_id)
        .title(title)
        .body(body)
        .show()
    {
        tracing::warn!(
            conversation_id = %conversation_id,
            error = %err,
            "Failed to dispatch desktop notification"
        );
    }

    request_window_attention_if_unfocused(app);

    tracing::info!(
        conversation_id = %conversation_id,
        "Dispatched desktop notification"
    );
}
