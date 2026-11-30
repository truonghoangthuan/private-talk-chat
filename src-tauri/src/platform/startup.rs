use std::path::Path;

use super::PlatformError;

pub const STARTUP_MINIMIZED_FLAG: &str = "--startup-minimized";

pub fn startup_value_name(profile_override: Option<&str>) -> String {
    let env_profile = std::env::var("PRIVATE_TALK_PROFILE").ok();
    let profile = profile_override
        .or(env_profile.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match profile {
        Some(p) => {
            let safe: String = p
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if safe.is_empty() {
                "Bloop".to_string()
            } else {
                format!("Bloop_{safe}")
            }
        }
        None => "Bloop".to_string(),
    }
}

pub fn format_startup_command(exe_path: &Path) -> String {
    format!("\"{}\" {STARTUP_MINIMIZED_FLAG}", exe_path.display())
}

pub fn should_start_minimized<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| arg.as_ref().trim() == STARTUP_MINIMIZED_FLAG)
}

#[cfg(windows)]
pub fn set_launch_at_startup_in_subkey(
    subkey_w: &[u16],
    value_name: &str,
    enabled: bool,
    exe_path: &Path,
) -> Result<(), PlatformError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegSetValueExW, HKEY,
        HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    let val_w: Vec<u16> = std::ffi::OsStr::new(value_name)
        .encode_wide()
        .chain(Some(0))
        .collect();

    let mut hkey = HKEY::default();
    let status = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            None,
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut hkey,
            None,
        )
    };
    if status.is_err() {
        return Err(PlatformError::StartupRegistryError);
    }

    let result = if enabled {
        let cmd = format_startup_command(exe_path);
        let cmd_w: Vec<u16> = std::ffi::OsStr::new(&cmd)
            .encode_wide()
            .chain(Some(0))
            .collect();
        let byte_slice = unsafe {
            std::slice::from_raw_parts(cmd_w.as_ptr() as *const u8, cmd_w.len() * 2)
        };
        let set_status = unsafe {
            RegSetValueExW(hkey, PCWSTR(val_w.as_ptr()), 0, REG_SZ, Some(byte_slice))
        };
        if set_status.is_ok() {
            Ok(())
        } else {
            Err(PlatformError::StartupRegistryError)
        }
    } else {
        let del_status = unsafe { RegDeleteValueW(hkey, PCWSTR(val_w.as_ptr())) };
        if del_status.is_ok() || del_status == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err(PlatformError::StartupRegistryError)
        }
    };

    unsafe {
        let _ = RegCloseKey(hkey);
    }
    result
}

#[cfg(windows)]
pub fn is_launch_at_startup_enabled_in_subkey(
    subkey_w: &[u16],
    value_name: &str,
) -> Result<bool, PlatformError> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
    };

    let val_w: Vec<u16> = std::ffi::OsStr::new(value_name)
        .encode_wide()
        .chain(Some(0))
        .collect();

    let mut hkey = HKEY::default();
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey_w.as_ptr()),
            0,
            KEY_QUERY_VALUE,
            &mut hkey,
        )
    };
    if open_status == ERROR_FILE_NOT_FOUND {
        return Ok(false);
    }
    if open_status.is_err() {
        return Err(PlatformError::StartupRegistryError);
    }

    let query_status =
        unsafe { RegQueryValueExW(hkey, PCWSTR(val_w.as_ptr()), None, None, None, None) };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if query_status.is_ok() {
        Ok(true)
    } else if query_status == ERROR_FILE_NOT_FOUND {
        Ok(false)
    } else {
        Err(PlatformError::StartupRegistryError)
    }
}

#[cfg(windows)]
fn run_subkey_w() -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .encode_wide()
        .chain(Some(0))
        .collect()
}

#[cfg(windows)]
pub fn set_launch_at_startup(
    enabled: bool,
    profile_override: Option<&str>,
) -> Result<(), PlatformError> {
    let exe_path = std::env::current_exe().map_err(|_| PlatformError::StartupRegistryError)?;
    let value_name = startup_value_name(profile_override);
    set_launch_at_startup_in_subkey(&run_subkey_w(), &value_name, enabled, &exe_path)
}

#[cfg(windows)]
pub fn is_launch_at_startup_enabled(
    profile_override: Option<&str>,
) -> Result<bool, PlatformError> {
    let value_name = startup_value_name(profile_override);
    is_launch_at_startup_enabled_in_subkey(&run_subkey_w(), &value_name)
}

#[cfg(not(windows))]
pub fn set_launch_at_startup(
    _enabled: bool,
    _profile_override: Option<&str>,
) -> Result<(), PlatformError> {
    Ok(())
}

#[cfg(not(windows))]
pub fn is_launch_at_startup_enabled(
    _profile_override: Option<&str>,
) -> Result<bool, PlatformError> {
    Ok(false)
}
