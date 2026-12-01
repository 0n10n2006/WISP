//! Windows look: light/dark, accent colour and whether Mica/Acrylic can show.
//! Read for the tray icon and sent to every window, live, as it changes.

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemTheme {
    /// Apps use the light theme.
    pub apps_light: bool,
    /// Taskbar/Start use the light theme.
    pub system_light: bool,
    /// The Windows accent colour, `#rrggbb`.
    pub accent: Option<String>,
    /// Windows 11 materials can show: Windows 11 with transparency effects on.
    pub material: bool,
}

/// Event every window gets when the Windows look changes.
pub const EVENT: &str = "wisp://system-theme";

/// Mica and the system backdrop need Windows 11 (build 22000+).
pub fn material_allowed(build: u32, transparency: bool) -> bool {
    build >= 22000 && transparency
}

/// DWM stores the accent as 0xAABBGGRR.
pub fn abgr_hex(v: u32) -> String {
    let (r, g, b) = (v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff);
    format!("#{r:02x}{g:02x}{b:02x}")
}

#[cfg(windows)]
mod imp {
    use super::SystemTheme;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD,
        RRF_RT_REG_SZ,
    };

    const PERSONALIZE: PCWSTR =
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    const DWM: PCWSTR = w!("Software\\Microsoft\\Windows\\DWM");
    const VERSION: PCWSTR = w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");

    fn read(key: PCWSTR, name: PCWSTR) -> Option<u32> {
        let mut data: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        let rc = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                RRF_RT_REG_DWORD,
                None,
                Some(&mut data as *mut u32 as *mut core::ffi::c_void),
                Some(&mut size),
            )
        };
        (rc == ERROR_SUCCESS).then_some(data)
    }

    fn build() -> u32 {
        let mut buf = [0u16; 16];
        let mut size = std::mem::size_of_val(&buf) as u32;
        let rc = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                VERSION,
                w!("CurrentBuildNumber"),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
                Some(&mut size),
            )
        };
        if rc != ERROR_SUCCESS {
            return 0;
        }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..n]).parse().unwrap_or(0)
    }

    pub fn get() -> SystemTheme {
        SystemTheme {
            apps_light: read(PERSONALIZE, w!("AppsUseLightTheme")).unwrap_or(1) != 0,
            system_light: read(PERSONALIZE, w!("SystemUsesLightTheme")).unwrap_or(0) != 0,
            accent: read(DWM, w!("AccentColor")).map(super::abgr_hex),
            material: super::material_allowed(
                build(),
                read(PERSONALIZE, w!("EnableTransparency")).unwrap_or(1) != 0,
            ),
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::SystemTheme;
    pub fn get() -> SystemTheme {
        SystemTheme {
            apps_light: false,
            system_light: false,
            accent: None,
            material: false,
        }
    }
}

pub use imp::get;

/// The Windows look, for a window that just opened.
#[tauri::command]
pub fn system_theme() -> SystemTheme {
    get()
}

/// Tell every window when the Windows look changes, and repaint the
/// Settings window's material to match.
// ponytail: polls the registry every 2 s; listen for WM_SETTINGCHANGE if that ever shows up.
pub fn spawn(app: tauri::AppHandle) {
    use tauri::{Emitter, Manager};
    tauri::async_runtime::spawn(async move {
        let mut last = get();
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let now = get();
            if now == last {
                continue;
            }
            last = now.clone();
            let _ = app.emit(EVENT, &now);
            let a = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = a.get_webview_window(crate::windows::SETTINGS) {
                    let theme = a.state::<crate::state::AppState>().settings().theme;
                    crate::chrome::apply_theme(&win, theme);
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn materials_need_windows_11_and_transparency() {
        assert!(material_allowed(22631, true));
        assert!(!material_allowed(22631, false));
        assert!(!material_allowed(19045, true));
    }

    #[test]
    fn dwm_accent_is_abgr() {
        assert_eq!(abgr_hex(0xffd47800), "#0078d4");
    }
}
