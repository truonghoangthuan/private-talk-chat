use tauri::{AppHandle, Runtime};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

/// Dispatches a native Windows desktop notification without writing plaintext contents to logs.
pub fn dispatch_message_notification<R: Runtime>(
    app: &AppHandle<R>,
    conversation_id: Uuid,
    sender_display: &str,
    preview: &str,
) {
    let body = if preview.trim().is_empty() {
        "Sent an encrypted message".to_string()
    } else {
        let truncated: String = preview.chars().take(120).collect();
        truncated
    };

    let _ = app
        .notification()
        .builder()
        .title(sender_display)
        .body(body)
        .show();

    tracing::info!(
        conversation_id = %conversation_id,
        "Dispatched desktop notification"
    );
}
