use tauri::{AppHandle, Runtime};

use super::preferences::TaskbarBadgeStyle;

/// Formats the taskbar unread count (`1`..`99+`). Returns `None` when count is 0.
pub fn format_badge_label(unread_count: u32) -> Option<String> {
    if unread_count == 0 {
        None
    } else if unread_count > 99 {
        Some("99+".to_string())
    } else {
        Some(unread_count.to_string())
    }
}

pub fn format_badge_accessibility_description(
    unread_count: u32,
    style: TaskbarBadgeStyle,
) -> Option<String> {
    if unread_count == 0 {
        return None;
    }
    match style {
        TaskbarBadgeStyle::Dot => Some("Unread messages".to_string()),
        TaskbarBadgeStyle::Count => {
            format_badge_label(unread_count).map(|label| format!("{label} unread messages"))
        }
    }
}

/// Renders a 32x32 BGRA bitmap badge for Windows `ITaskbarList3::SetOverlayIcon`.
pub fn render_unread_badge_bgra(unread_count: u32) -> Option<[u8; 32 * 32 * 4]> {
    render_unread_badge_bgra_with_style(unread_count, TaskbarBadgeStyle::Count)
}

pub fn render_unread_badge_bgra_with_style(
    unread_count: u32,
    style: TaskbarBadgeStyle,
) -> Option<[u8; 32 * 32 * 4]> {
    if unread_count == 0 {
        return None;
    }
    if style == TaskbarBadgeStyle::Dot {
        let mut pixels = [0u8; 32 * 32 * 4];
        for y in 0..32i32 {
            for x in 0..32i32 {
                let dx = (x as f32) - 15.5;
                let dy = (y as f32) - 15.5;
                let dist = (dx * dx + dy * dy).sqrt();
                let idx = ((y * 32 + x) * 4) as usize;
                if dist <= 11.0 {
                    // BGRA for #EF4444 (R=239, G=68, B=68)
                    pixels[idx] = 68;
                    pixels[idx + 1] = 68;
                    pixels[idx + 2] = 239;
                    pixels[idx + 3] = 255;
                } else if dist <= 12.5 {
                    pixels[idx] = 220;
                    pixels[idx + 1] = 220;
                    pixels[idx + 2] = 220;
                    pixels[idx + 3] = 220;
                }
            }
        }
        return Some(pixels);
    }
    let label = format_badge_label(unread_count)?;
    let mut pixels = [0u8; 32 * 32 * 4];

    // Draw filled #EF4444 circle (radius 15.5 centered at 15.5, 15.5) with premultiplied alpha.
    for y in 0..32i32 {
        for x in 0..32i32 {
            let dx = (x as f32) - 15.5;
            let dy = (y as f32) - 15.5;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * 32 + x) * 4) as usize;
            if dist <= 14.0 {
                // BGRA for #EF4444 (R=239, G=68, B=68)
                pixels[idx] = 68;
                pixels[idx + 1] = 68;
                pixels[idx + 2] = 239;
                pixels[idx + 3] = 255;
            } else if dist <= 15.5 {
                // Premultiplied white subtle border (alpha=220)
                pixels[idx] = 220;
                pixels[idx + 1] = 220;
                pixels[idx + 2] = 220;
                pixels[idx + 3] = 220;
            }
        }
    }

    let draw_pixel = |pixels: &mut [u8; 32 * 32 * 4], px: i32, py: i32| {
        if (0..32).contains(&px) && (0..32).contains(&py) {
            let idx = ((py * 32 + px) * 4) as usize;
            pixels[idx] = 255;
            pixels[idx + 1] = 255;
            pixels[idx + 2] = 255;
            pixels[idx + 3] = 255;
        }
    };

    if label == "99+" {
        // Compact 2x-scaled 4x6 '9' + '9' + 3x5 '+' (24x12px) so "99+" stays crisp when scaled to 16x16.
        let glyph_9: [u8; 6] = [0b0110, 0b1001, 0b1001, 0b0111, 0b0001, 0b0110];
        let glyph_plus: [u8; 5] = [0b000, 0b010, 0b111, 0b010, 0b000];
        let scale = 2i32;
        let start_x = 4i32;
        let start_y = 10i32;
        for gx in [start_x, start_x + 9] {
            for (row, bits) in glyph_9.iter().enumerate() {
                for col in 0..4i32 {
                    if (bits >> (3 - col)) & 1 == 1 {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                draw_pixel(
                                    &mut pixels,
                                    gx + col * scale + sx,
                                    start_y + (row as i32) * scale + sy,
                                );
                            }
                        }
                    }
                }
            }
        }
        let plus_x = start_x + 18;
        let plus_y = start_y + 1;
        for (row, bits) in glyph_plus.iter().enumerate() {
            for col in 0..3i32 {
                if (bits >> (2 - col)) & 1 == 1 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            draw_pixel(
                                &mut pixels,
                                plus_x + col * scale + sx,
                                plus_y + (row as i32) * scale + sy,
                            );
                        }
                    }
                }
            }
        }
    } else {
        // Bold 3x scale for single digit (15x21) and 2x scale for two digits (22x14).
        let chars: Vec<char> = label.chars().collect();
        let scale = if chars.len() == 1 { 3i32 } else { 2i32 };
        let char_w = 5 * scale;
        let char_h = 7 * scale;
        let gap = if chars.len() == 1 { 0 } else { 2 };
        let total_w = (chars.len() as i32) * char_w + ((chars.len() as i32) - 1) * gap;
        let start_x = (32 - total_w) / 2;
        let start_y = (32 - char_h) / 2;

        for (ci, ch) in chars.iter().enumerate() {
            let glyph = glyph_5x7(*ch);
            let gx = start_x + (ci as i32) * (char_w + gap);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5i32 {
                    if (bits >> (4 - col)) & 1 == 1 {
                        for sy in 0..scale {
                            for sx in 0..scale {
                                draw_pixel(
                                    &mut pixels,
                                    gx + col * scale + sx,
                                    start_y + (row as i32) * scale + sy,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    Some(pixels)
}

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch {
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
        '+' => [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
        _ => [0; 7],
    }
}

#[cfg(windows)]
static DESIRED_BADGE_COUNT: std::sync::atomic::AtomicU32 =
    std::sync::atomic::AtomicU32::new(0);

#[cfg(windows)]
static APPLIED_BADGE_COUNT: std::sync::atomic::AtomicU32 =
    std::sync::atomic::AtomicU32::new(u32::MAX);

#[cfg(windows)]
static DESIRED_BADGE_STYLE: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(0);

#[cfg(windows)]
static APPLIED_BADGE_STYLE: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(u8::MAX);

#[cfg(windows)]
fn style_to_u8(style: TaskbarBadgeStyle) -> u8 {
    match style {
        TaskbarBadgeStyle::Count => 0,
        TaskbarBadgeStyle::Dot => 1,
    }
}

#[cfg(windows)]
fn u8_to_style(val: u8) -> TaskbarBadgeStyle {
    match val {
        1 => TaskbarBadgeStyle::Dot,
        _ => TaskbarBadgeStyle::Count,
    }
}

#[cfg(windows)]
pub struct OwnedHicon(pub windows::Win32::UI::WindowsAndMessaging::HICON);

#[cfg(windows)]
impl Drop for OwnedHicon {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = windows::Win32::UI::WindowsAndMessaging::DestroyIcon(self.0);
            }
        }
    }
}

/// Builds a 32-bpp alpha `HICON` via `CreateDIBSection` (`BITMAPV5HEADER` + `BI_BITFIELDS`)
/// and a matching 1-bpp AND mask so Windows taskbar overlays preserve alpha transparency.
#[cfg(windows)]
pub fn create_badge_hicon(bgra: &[u8; 32 * 32 * 4]) -> windows::core::Result<OwnedHicon> {
    use windows::Win32::Graphics::Gdi::{
        CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPV5HEADER, BI_BITFIELDS,
        DIB_RGB_COLORS, HDC,
    };
    use windows::Win32::UI::WindowsAndMessaging::{CreateIconIndirect, ICONINFO};

    let mut header = BITMAPV5HEADER::default();
    header.bV5Size = std::mem::size_of::<BITMAPV5HEADER>() as u32;
    header.bV5Width = 32;
    header.bV5Height = -32;
    header.bV5Planes = 1;
    header.bV5BitCount = 32;
    header.bV5Compression = BI_BITFIELDS;
    header.bV5RedMask = 0x00FF_0000;
    header.bV5GreenMask = 0x0000_FF00;
    header.bV5BlueMask = 0x0000_00FF;
    header.bV5AlphaMask = 0xFF00_0000;
    header.bV5CSType = 0x7352_4742; // LCS_sRGB

    let mut mask = [0u8; 32 * 4];
    for y in 0..32usize {
        for x in 0..32usize {
            if bgra[(y * 32 + x) * 4 + 3] == 0 {
                mask[y * 4 + x / 8] |= 1 << (7 - (x % 8));
            }
        }
    }

    unsafe {
        let mut bits_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let hbm_color = CreateDIBSection(
            HDC::default(),
            &header as *const BITMAPV5HEADER as *const BITMAPINFO,
            DIB_RGB_COLORS,
            &mut bits_ptr,
            None,
            0,
        )?;
        if hbm_color.is_invalid() || bits_ptr.is_null() {
            if !hbm_color.is_invalid() {
                let _ = DeleteObject(hbm_color);
            }
            return Err(windows::core::Error::from_win32());
        }
        std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits_ptr as *mut u8, bgra.len());

        let hbm_mask = CreateBitmap(32, 32, 1, 1, Some(mask.as_ptr() as *const _));
        if hbm_mask.is_invalid() {
            let _ = DeleteObject(hbm_color);
            return Err(windows::core::Error::from_win32());
        }

        let icon_info = ICONINFO {
            fIcon: true.into(),
            xHotspot: 0,
            yHotspot: 0,
            hbmMask: hbm_mask,
            hbmColor: hbm_color,
        };
        let icon_res = CreateIconIndirect(&icon_info);
        let _ = DeleteObject(hbm_color);
        let _ = DeleteObject(hbm_mask);
        icon_res.map(OwnedHicon)
    }
}

#[cfg(windows)]
fn apply_taskbar_unread_badge<R: Runtime>(
    app: &AppHandle<R>,
    unread_count: u32,
    style: TaskbarBadgeStyle,
    force: bool,
) {
    use std::sync::atomic::Ordering;
    use tauri::Manager;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{ITaskbarList3, TaskbarList};
    use windows::Win32::UI::WindowsAndMessaging::HICON;

    let style_u8 = style_to_u8(style);
    if !force
        && APPLIED_BADGE_COUNT.load(Ordering::SeqCst) == unread_count
        && APPLIED_BADGE_STYLE.load(Ordering::SeqCst) == style_u8
    {
        return;
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd_raw = hwnd.0 as isize;

    let badge = render_unread_badge_bgra_with_style(unread_count, style);
    let desc_text = format_badge_accessibility_description(unread_count, style);

    let _ = window.run_on_main_thread(move || unsafe {
        if DESIRED_BADGE_COUNT.load(Ordering::SeqCst) != unread_count
            || DESIRED_BADGE_STYLE.load(Ordering::SeqCst) != style_u8
        {
            return;
        }
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let com_init = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        match CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER) {
            Ok(taskbar) => {
                if let Err(err) = taskbar.HrInit() {
                    tracing::warn!("ITaskbarList3::HrInit failed: {:?}", err);
                } else {
                    let result = match (badge, desc_text) {
                        (Some(bgra), Some(text)) => match create_badge_hicon(&bgra) {
                            Ok(owned_hicon) => {
                                let desc: Vec<u16> =
                                    format!("{text}\0").encode_utf16().collect();
                                taskbar.SetOverlayIcon(hwnd, owned_hicon.0, PCWSTR(desc.as_ptr()))
                            }
                            Err(err) => Err(err),
                        },
                        _ => taskbar.SetOverlayIcon(hwnd, HICON::default(), PCWSTR::null()),
                    };
                    match result {
                        Ok(()) => {
                            APPLIED_BADGE_COUNT.store(unread_count, Ordering::SeqCst);
                            APPLIED_BADGE_STYLE.store(style_u8, Ordering::SeqCst);
                        }
                        Err(err) => {
                            tracing::warn!("ITaskbarList3::SetOverlayIcon failed: {:?}", err);
                        }
                    }
                }
            }
            Err(err) => {
                tracing::warn!("CoCreateInstance(TaskbarList) failed: {:?}", err);
            }
        }
        if com_init.is_ok() {
            CoUninitialize();
        }
    });
}

#[cfg(windows)]
pub fn update_taskbar_unread_badge_with_style<R: Runtime>(
    app: &AppHandle<R>,
    unread_count: u32,
    style: TaskbarBadgeStyle,
) {
    use std::sync::atomic::Ordering;

    DESIRED_BADGE_COUNT.store(unread_count, Ordering::SeqCst);
    DESIRED_BADGE_STYLE.store(style_to_u8(style), Ordering::SeqCst);
    super::tray::update_tray_unread_indicator(app, unread_count);
    apply_taskbar_unread_badge(app, unread_count, style, false);
}

#[cfg(windows)]
pub fn update_taskbar_unread_badge<R: Runtime>(app: &AppHandle<R>, unread_count: u32) {
    use std::sync::atomic::Ordering;

    let style = u8_to_style(DESIRED_BADGE_STYLE.load(Ordering::SeqCst));
    DESIRED_BADGE_COUNT.store(unread_count, Ordering::SeqCst);
    super::tray::update_tray_unread_indicator(app, unread_count);
    apply_taskbar_unread_badge(app, unread_count, style, false);
}

#[cfg(windows)]
pub fn reapply_taskbar_unread_badge<R: Runtime>(app: &AppHandle<R>) {
    use std::sync::atomic::Ordering;

    let unread_count = DESIRED_BADGE_COUNT.load(Ordering::SeqCst);
    let style = u8_to_style(DESIRED_BADGE_STYLE.load(Ordering::SeqCst));
    super::tray::update_tray_unread_indicator(app, unread_count);
    apply_taskbar_unread_badge(app, unread_count, style, true);
}

#[cfg(not(windows))]
pub fn update_taskbar_unread_badge_with_style<R: Runtime>(
    app: &AppHandle<R>,
    unread_count: u32,
    _style: TaskbarBadgeStyle,
) {
    super::tray::update_tray_unread_indicator(app, unread_count);
}

#[cfg(not(windows))]
pub fn update_taskbar_unread_badge<R: Runtime>(app: &AppHandle<R>, unread_count: u32) {
    super::tray::update_tray_unread_indicator(app, unread_count);
}

#[cfg(not(windows))]
pub fn reapply_taskbar_unread_badge<R: Runtime>(_app: &AppHandle<R>) {}

#[cfg(windows)]
pub fn apply_main_window_icons<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Manager;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_SHARED,
        SM_CXICON, SM_CXSMICON, SM_CYICON, SM_CYSMICON, WM_SETICON,
    };

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd_raw = hwnd.0 as isize;

    let _ = window.run_on_main_thread(move || unsafe {
        let Ok(hmod) = GetModuleHandleW(None) else {
            return;
        };
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let res_id = PCWSTR(32512usize as *const u16);

        let load_and_set = |wparam: u32, cx_metric, cy_metric| {
            let cx = GetSystemMetrics(cx_metric);
            let cy = GetSystemMetrics(cy_metric);
            if let Ok(handle) = LoadImageW(hmod, res_id, IMAGE_ICON, cx, cy, LR_SHARED) {
                if !handle.is_invalid() {
                    SendMessageW(
                        hwnd,
                        WM_SETICON,
                        WPARAM(wparam as usize),
                        LPARAM(handle.0 as isize),
                    );
                }
            }
        };

        load_and_set(ICON_BIG, SM_CXICON, SM_CYICON);
        load_and_set(ICON_SMALL, SM_CXSMICON, SM_CYSMICON);
    });
}

#[cfg(not(windows))]
pub fn apply_main_window_icons<R: Runtime>(_app: &AppHandle<R>) {}
