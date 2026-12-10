use tauri::{AppHandle, Manager, Runtime};

/// Pure cross-platform helper determining whether the vault should auto-lock for inactivity.
pub fn should_idle_lock(idle_ms: u64, timeout_minutes: u32, is_unlocked: bool) -> bool {
    if !is_unlocked || timeout_minutes == 0 {
        return false;
    }
    let threshold_ms = u64::from(timeout_minutes).saturating_mul(60_000);
    idle_ms >= threshold_ms
}

#[cfg(windows)]
pub fn system_idle_duration_ms() -> u64 {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut lii = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe {
        if GetLastInputInfo(&mut lii).as_bool() {
            let now = GetTickCount();
            return u64::from(now.wrapping_sub(lii.dwTime));
        }
    }
    0
}

#[cfg(not(windows))]
pub fn system_idle_duration_ms() -> u64 {
    0
}

#[cfg(windows)]
pub fn apply_window_frame_attributes<R: Runtime>(window: &tauri::WebviewWindow<R>, dark: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_IMMERSIVE_DARK_MODE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMSBT_MAINWINDOW, DWMWCP_ROUND,
    };

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);
    unsafe {
        let round = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &round as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&round) as u32,
        );
        let dark_val: i32 = if dark { 1 } else { 0 };
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            &dark_val as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&dark_val) as u32,
        );
        // Best-effort Mica backdrop on Windows 11 (gracefully ignored on Windows 10).
        let backdrop = DWMSBT_MAINWINDOW;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            &backdrop as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&backdrop) as u32,
        );
    }
}

#[cfg(not(windows))]
pub fn apply_window_frame_attributes<R: Runtime>(_window: &tauri::WebviewWindow<R>, _dark: bool) {}

#[cfg(windows)]
pub fn register_session_lock_listener<R: Runtime>(app: &AppHandle<R>) {
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, GetWindowLongPtrW, RegisterWindowMessageW, SetWindowLongPtrW,
        GWLP_WNDPROC, PBT_APMSUSPEND, WM_NCDESTROY, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE,
        WNDPROC, WTS_CONSOLE_DISCONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
    };

    struct SubclassState<R: Runtime> {
        app: AppHandle<R>,
        prev_proc: WNDPROC,
        taskbar_created_msg: u32,
    }

    static SUBCLASS_PTR: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    unsafe extern "system" fn session_lock_wndproc<R: Runtime>(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let ptr = SUBCLASS_PTR.load(std::sync::atomic::Ordering::Acquire);
        let prev_proc = if ptr != 0 {
            let state = &*(ptr as *const SubclassState<R>);
            let should_lock = match msg {
                WM_WTSSESSION_CHANGE => matches!(
                    wparam.0 as u32,
                    WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
                ),
                WM_POWERBROADCAST => wparam.0 as u32 == PBT_APMSUSPEND,
                _ => false,
            };
            if should_lock {
                crate::trigger_os_auto_lock(&state.app);
            }
            if state.taskbar_created_msg != 0 && msg == state.taskbar_created_msg {
                crate::platform::taskbar::reapply_taskbar_unread_badge(&state.app);
            }
            let prev = state.prev_proc;
            if msg == WM_NCDESTROY {
                let swapped = SUBCLASS_PTR.swap(0, std::sync::atomic::Ordering::AcqRel);
                if swapped != 0 {
                    let _ = Box::from_raw(swapped as *mut SubclassState<R>);
                }
            }
            prev
        } else {
            None
        };
        CallWindowProcW(prev_proc, hwnd, msg, wparam, lparam)
    }

    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0);

    unsafe {
        if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION).is_ok() {
            let prev_raw = GetWindowLongPtrW(hwnd, GWLP_WNDPROC);
            let prev_proc: WNDPROC = if prev_raw != 0 {
                Some(std::mem::transmute::<isize, unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT>(prev_raw))
            } else {
                None
            };
            let taskbar_created_msg = RegisterWindowMessageW(w!("TaskbarButtonCreated"));
            let boxed = Box::into_raw(Box::new(SubclassState {
                app: app.clone(),
                prev_proc,
                taskbar_created_msg,
            }));
            SUBCLASS_PTR.store(boxed as usize, std::sync::atomic::Ordering::Release);
            SetWindowLongPtrW(hwnd, GWLP_WNDPROC, session_lock_wndproc::<R> as *const () as isize);
        }
    }
}

#[cfg(not(windows))]
pub fn register_session_lock_listener<R: Runtime>(_app: &AppHandle<R>) {}

/// Validates and canonicalizes an external `http://` or `https://` URL before OS shell dispatch.
pub fn validate_external_url(raw: &str) -> Result<String, &'static str> {
    if raw.is_empty() || raw.len() > 2048 {
        return Err("External URL must be between 1 and 2048 characters.");
    }
    if raw
        .chars()
        .any(|c| c == '\0' || c.is_ascii_control() || c.is_whitespace())
    {
        return Err("External URL contains disallowed control or whitespace characters.");
    }
    let parsed = reqwest::Url::parse(raw).map_err(|_| "External URL is malformed.")?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("Only http and https URLs can be opened externally."),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("External URLs with embedded credentials are not allowed.");
    }
    match parsed.host_str() {
        Some(host) if !host.is_empty() => {}
        _ => return Err("External URL must include a valid host."),
    }
    let canonical = parsed.as_str().to_string();
    if canonical.len() > 2048 {
        return Err("External URL exceeds maximum allowed length.");
    }
    Ok(canonical)
}

#[cfg(windows)]
pub fn open_external_url_in_browser(raw: &str) -> Result<(), &'static str> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let canonical = validate_external_url(raw)?;
    let verb_w: Vec<u16> = std::ffi::OsStr::new("open")
        .encode_wide()
        .chain(Some(0))
        .collect();
    let url_w: Vec<u16> = std::ffi::OsStr::new(&canonical)
        .encode_wide()
        .chain(Some(0))
        .collect();
    let result = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb_w.as_ptr()),
            PCWSTR(url_w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (result.0 as isize) <= 32 {
        return Err("Unable to open URL in default browser.");
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn open_external_url_in_browser(raw: &str) -> Result<(), &'static str> {
    let _ = validate_external_url(raw)?;
    Err("External URL opening is only supported on Windows.")
}
