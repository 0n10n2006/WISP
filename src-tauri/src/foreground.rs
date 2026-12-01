//! Remember which app the user was in before Wisp took focus, so voice
//! typing can go back there. Windows-only; elsewhere nothing is tracked.

/// A window, and the process that owned it when it was saved: Windows reuses
/// window handles, so a handle alone could later name another app's window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Target {
    hwnd: isize,
    pid: u32,
}

impl Target {
    fn of(hwnd: isize) -> Self {
        Target {
            hwnd,
            pid: imp::pid_of(hwnd),
        }
    }
    pub fn from_id(id: i64) -> Self {
        Target::of(id as isize)
    }
    /// The window's id, as `desktop` uses it.
    pub fn id(self) -> i64 {
        self.hwnd as i64
    }
}

/// The last real app window (not Wisp, not the taskbar or desktop) that came
/// to the front, kept up to date by the foreground hook in `desktop`.
static LAST_APP: std::sync::Mutex<Option<Target>> = std::sync::Mutex::new(None);

pub fn remember(t: Target) {
    *LAST_APP.lock().expect("last app") = Some(t);
}

/// The app the user is working in: the real app in front, else the last one
/// that was (Wisp or the shell may be in front right now).
pub fn last_app() -> Option<Target> {
    if let Some(t) = crate::desktop::real_app_in_front() {
        return Some(Target::of(t));
    }
    let t = (*LAST_APP.lock().expect("last app"))?;
    is_valid(t).then_some(t)
}

#[cfg(windows)]
mod imp {
    use super::Target;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsWindow,
    };

    fn hwnd(t: Target) -> HWND {
        HWND(t.hwnd as *mut core::ffi::c_void)
    }

    /// The process that owns a window (0 when it's gone).
    pub fn pid_of(h: isize) -> u32 {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(HWND(h as *mut core::ffi::c_void), Some(&mut pid)) };
        pid
    }

    pub fn current() -> Option<Target> {
        let h = unsafe { GetForegroundWindow() };
        if h.0.is_null() {
            return None;
        }
        // Ignore our own windows.
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
        if pid == std::process::id() {
            return None;
        }
        Some(Target {
            hwnd: h.0 as isize,
            pid,
        })
    }

    /// Still open, and still the same app's window.
    pub fn is_valid(t: Target) -> bool {
        let open = unsafe { IsWindow(Some(hwnd(t))).as_bool() };
        open && t.pid != 0 && pid_of(t.hwnd) == t.pid
    }

    /// Executable name of the window's process, e.g. "code" (local only).
    pub fn process_name(t: Target) -> Option<String> {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd(t), Some(&mut pid)) };
        if pid == 0 {
            return None;
        }
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
        };
        unsafe {
            let _ = CloseHandle(handle);
        }
        ok.ok()?;
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = path.rsplit('\\').next()?.to_lowercase();
        Some(file.trim_end_matches(".exe").to_string())
    }

    pub fn title(t: Target) -> Option<String> {
        let mut buf = [0u16; 256];
        let n = unsafe { GetWindowTextW(hwnd(t), &mut buf) };
        (n > 0).then(|| String::from_utf16_lossy(&buf[..n as usize]))
    }
}

#[cfg(not(windows))]
mod imp {
    use super::Target;
    pub fn pid_of(_h: isize) -> u32 {
        0
    }
    pub fn current() -> Option<Target> {
        None
    }
    pub fn is_valid(_t: Target) -> bool {
        false
    }
    pub fn process_name(_t: Target) -> Option<String> {
        None
    }
    pub fn title(_t: Target) -> Option<String> {
        None
    }
}

pub use imp::{current, is_valid, process_name, title};
