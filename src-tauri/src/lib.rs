pub mod commands;
pub mod crypto;
pub mod platform;
pub mod state;
pub mod supabase;
pub mod updater;

use tauri::{
    http::{header, Response, StatusCode},
    Emitter, Manager,
};
use tracing_subscriber::EnvFilter;
use uuid::Uuid;

use crate::commands::AppState;

/// Initializes zero-leakage tracing (logs metadata/events without secret or message payloads).
pub fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();
}

pub fn parse_media_uri_path(uri_path: &str) -> Result<(Uuid, Uuid), StatusCode> {
    let trimmed = uri_path.trim_start_matches('/');
    let mut parts = trimmed.split('/');
    let conv_part = parts.next().unwrap_or("");
    let msg_part = parts.next().unwrap_or("");
    match (Uuid::parse_str(conv_part), Uuid::parse_str(msg_part)) {
        (Ok(c), Ok(m)) => Ok((c, m)),
        _ => Err(StatusCode::BAD_REQUEST),
    }
}

pub fn parse_avatar_uri_path(uri_path: &str) -> Result<String, StatusCode> {
    let trimmed = uri_path.trim_start_matches('/');
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.len() != 3 || parts[0] != "avatar" {
        return Err(StatusCode::BAD_REQUEST);
    }
    let candidate = format!("{}/{}", parts[1], parts[2]);
    let (uid, filename) =
        commands::validate_avatar_object_path(&candidate).ok_or(StatusCode::BAD_REQUEST)?;
    Ok(format!("{uid}/{filename}"))
}

fn is_avatar_uri_path(uri_path: &str) -> bool {
    let trimmed = uri_path.trim_start_matches('/');
    trimmed == "avatar" || trimmed.starts_with("avatar/")
}

/// Handles `privatetalk-media://localhost/<conversation_id>/<message_id>` and
/// `/avatar/<user_id>/<filename>` synchronously from RAM caches.
pub fn handle_media_protocol(
    state: &AppState,
    uri_path: &str,
) -> Response<Vec<u8>> {
    if state.active_session().is_err() {
        return Response::builder()
            .status(StatusCode::FORBIDDEN)
            .body(Vec::new())
            .expect("valid response");
    }

    if is_avatar_uri_path(uri_path) {
        let avatar_key = match parse_avatar_uri_path(uri_path) {
            Ok(k) => k,
            Err(status) => {
                return Response::builder()
                    .status(status)
                    .body(Vec::new())
                    .expect("valid response");
            }
        };
        return match state.avatar_cache.get(&avatar_key) {
            Some(entry) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, entry.mime_type)
                .header(header::CACHE_CONTROL, "no-store")
                .body(entry.bytes)
                .expect("valid response"),
            None => Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Vec::new())
                .expect("valid response"),
        };
    }

    let (conv_id, msg_id) = match parse_media_uri_path(uri_path) {
        Ok(ids) => ids,
        Err(status) => {
            return Response::builder()
                .status(status)
                .body(Vec::new())
                .expect("valid response");
        }
    };

    match state.media_cache.get(conv_id, msg_id) {
        Some(entry) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, entry.mime_type)
            .header(header::CACHE_CONTROL, "no-store")
            .body(entry.bytes.to_vec())
            .expect("valid response"),
        None => Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .expect("valid response"),
    }
}

pub fn run() {
    init_tracing();

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::from_env())
        .setup(|app| {
            platform::taskbar::apply_main_window_icons(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(focused) = event {
                let _ = window.emit(
                    "window:focus_changed",
                    serde_json::json!({ "focused": focused }),
                );
            }
        })
        .register_asynchronous_uri_scheme_protocol("privatetalk-media", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            let state = app_handle.state::<AppState>();
            if state.active_session().is_err() {
                responder.respond(
                    Response::builder()
                        .status(StatusCode::FORBIDDEN)
                        .body(Vec::new())
                        .expect("valid response"),
                );
                return;
            }
            let uri_path = request.uri().path();
            if is_avatar_uri_path(uri_path) {
                let avatar_key = match parse_avatar_uri_path(uri_path) {
                    Ok(k) => k,
                    Err(status) => {
                        responder.respond(
                            Response::builder()
                                .status(status)
                                .body(Vec::new())
                                .expect("valid response"),
                        );
                        return;
                    }
                };
                if let Some(entry) = state.avatar_cache.get(&avatar_key) {
                    responder.respond(
                        Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, entry.mime_type)
                            .header(header::CACHE_CONTROL, "no-store")
                            .body(entry.bytes)
                            .expect("valid response"),
                    );
                    return;
                }
                tauri::async_runtime::spawn(async move {
                    let state = app_handle.state::<AppState>();
                    let resp = match commands::load_verified_avatar_bytes(&state, &avatar_key).await {
                        Ok(entry) => Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, entry.mime_type)
                            .header(header::CACHE_CONTROL, "no-store")
                            .body(entry.bytes)
                            .expect("valid response"),
                        Err(_) => Response::builder()
                            .status(StatusCode::NOT_FOUND)
                            .body(Vec::new())
                            .expect("valid response"),
                    };
                    responder.respond(resp);
                });
                return;
            }
            let (conv_id, msg_id) = match parse_media_uri_path(uri_path) {
                Ok(ids) => ids,
                Err(status) => {
                    responder.respond(
                        Response::builder()
                            .status(status)
                            .body(Vec::new())
                            .expect("valid response"),
                    );
                    return;
                }
            };
            if let Some(entry) = state.media_cache.get(conv_id, msg_id) {
                responder.respond(
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, entry.mime_type)
                        .header(header::CACHE_CONTROL, "no-store")
                        .body(entry.bytes.to_vec())
                        .expect("valid response"),
                );
                return;
            }

            tauri::async_runtime::spawn(async move {
                let state = app_handle.state::<AppState>();
                let resp = match commands::messages::load_verified_media_bytes(&state, conv_id, msg_id).await {
                    Ok((entry, _)) => Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, entry.mime_type)
                        .header(header::CACHE_CONTROL, "no-store")
                        .body(entry.bytes.to_vec())
                        .expect("valid response"),
                    Err(_) => Response::builder()
                        .status(StatusCode::NOT_FOUND)
                        .body(Vec::new())
                        .expect("valid response"),
                };
                responder.respond(resp);
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::auth::auth_register,
            commands::auth::auth_login,
            commands::auth::auth_restore_session,
            commands::auth::auth_logout,
            commands::auth::profile_update,
            commands::contacts::contact_add_by_username,
            commands::contacts::contact_list,
            commands::conversations::conversation_list,
            commands::conversations::conversation_start_direct,
            commands::conversations::conversation_create_group,
            commands::conversations::conversation_rename_group,
            commands::conversations::conversation_add_group_member,
            commands::conversations::conversation_remove_group_member,
            commands::conversations::conversation_leave_group,
            commands::messages::message_load_initial,
            commands::messages::message_list,
            commands::messages::message_send,
            commands::messages::message_edit,
            commands::messages::message_remove,
            commands::messages::message_pin,
            commands::messages::message_unpin,
            commands::messages::message_list_pinned,
            commands::messages::message_mark_seen,
            commands::messages::message_save_attachment,
            commands::messages::message_copy_image,
            commands::messages::typing_set_status,
            commands::messages::realtime_set_active_conversation,
            commands::updater::update_get_status,
            commands::updater::update_check,
            commands::updater::update_install,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bloop application");
}
