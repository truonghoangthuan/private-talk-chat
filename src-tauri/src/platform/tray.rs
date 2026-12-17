use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};

use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::commands::auth::auth_lock_session_core;
use crate::commands::AppState;
use crate::platform::taskbar::{reapply_taskbar_unread_badge, update_taskbar_unread_badge};

const TRAY_ID: &str = "zahoo_tray";
const DEFAULT_TRAY_TOOLTIP: &str = "Zahoo — Encrypted Desktop Chat";

static APPLIED_TRAY_UNREAD: AtomicU32 = AtomicU32::new(u32::MAX);
static APPLIED_TRAY_DOT: AtomicU8 = AtomicU8::new(u8::MAX);

pub fn format_tray_tooltip(unread_count: u32) -> String {
    match unread_count {
        0 => DEFAULT_TRAY_TOOLTIP.to_string(),
        1 => "Zahoo — 1 unread message".to_string(),
        2..=99 => format!("Zahoo — {unread_count} unread messages"),
        _ => "Zahoo — 99+ unread messages".to_string(),
    }
}

/// Composites a high-contrast `#EF4444` unread dot with a subtle white border into the
/// top-right corner of an RGBA tray icon buffer. Returns input unchanged on invalid dimensions.
pub fn composite_tray_unread_dot(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() != expected {
        return rgba.to_vec();
    }

    let mut out = rgba.to_vec();
    let min_dim = width.min(height) as f32;
    let cx = (width as f32) * 0.72;
    let cy = (height as f32) * 0.28;
    let r_fill = (min_dim * 0.23).max(2.5);
    let r_ring = (min_dim * 0.29).max(3.5);

    for y in 0..height {
        for x in 0..width {
            let dx = (x as f32 + 0.5) - cx;
            let dy = (y as f32 + 0.5) - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= r_fill {
                let idx = ((y * width + x) * 4) as usize;
                out[idx] = 239;
                out[idx + 1] = 68;
                out[idx + 2] = 68;
                out[idx + 3] = 255;
            } else if dist <= r_ring {
                let idx = ((y * width + x) * 4) as usize;
                out[idx] = 255;
                out[idx + 1] = 255;
                out[idx + 2] = 255;
                out[idx + 3] = 235;
            }
        }
    }

    out
}

pub fn update_tray_unread_indicator<R: Runtime>(app: &AppHandle<R>, unread_count: u32) {
    let prev_count = APPLIED_TRAY_UNREAD.swap(unread_count, Ordering::SeqCst);
    let want_dot = u8::from(unread_count > 0);
    let prev_dot = APPLIED_TRAY_DOT.load(Ordering::SeqCst);

    if prev_count == unread_count && prev_dot == want_dot {
        return;
    }

    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        APPLIED_TRAY_UNREAD.store(u32::MAX, Ordering::SeqCst);
        return;
    };

    let _ = tray.set_tooltip(Some(format_tray_tooltip(unread_count)));

    if prev_dot != want_dot {
        if let Some(base_icon) = app.default_window_icon() {
            let icon_res = if unread_count > 0 {
                let badged = composite_tray_unread_dot(
                    base_icon.rgba(),
                    base_icon.width(),
                    base_icon.height(),
                );
                tray.set_icon(Some(Image::new_owned(
                    badged,
                    base_icon.width(),
                    base_icon.height(),
                )))
            } else {
                tray.set_icon(Some(base_icon.clone()))
            };
            if icon_res.is_ok() {
                APPLIED_TRAY_DOT.store(want_dot, Ordering::SeqCst);
            }
        }
    }
}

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

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(DEFAULT_TRAY_TOOLTIP)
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
