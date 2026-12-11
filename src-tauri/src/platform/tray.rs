use std::sync::atomic::Ordering;

use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::auth::auth_lock_session_core;
use crate::commands::AppState;
use crate::platform::taskbar::{reapply_taskbar_unread_badge, update_taskbar_unread_badge};

pub fn setup_system_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open_item = MenuItemBuilder::with_id("tray_open", "Open Zahoo").build(app)?;
    let lock_item = MenuItemBuilder::with_id("tray_lock", "Lock Session").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray_quit", "Quit Zahoo").build(app)?;

    let menu = MenuBuilder::new(app)
        .item(&open_item)
        .item(&lock_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("zahoo_tray")
        .menu(&menu)
        .tooltip("Zahoo — Encrypted Desktop Chat")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_open" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                    reapply_taskbar_unread_badge(app);
                }
            }
            "tray_lock" => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app_handle.state::<AppState>();
                    if let Ok(dto) = auth_lock_session_core(&state).await {
                        update_taskbar_unread_badge(&app_handle, 0);
                        let _ = app_handle.emit("session:locked", &dto);
                    }
                });
            }
            "tray_quit" => {
                let state = app.state::<AppState>();
                state.quitting.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                    reapply_taskbar_unread_badge(app);
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}
