use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;

use lru::LruCache;
use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

use super::preferences::NotificationPrivacyMode;

static NEXT_TOAST_ID: AtomicI32 = AtomicI32::new(1);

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

    let _ = app
        .notification()
        .builder()
        .id(toast_id)
        .title(title)
        .body(body)
        .show();

    tracing::info!(
        conversation_id = %conversation_id,
        "Dispatched desktop notification"
    );
}
