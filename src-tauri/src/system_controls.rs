//! Quick controls for the dashboard: volume, media, Wi-Fi/Bluetooth radios and
//! light/dark mode. Windows-only; other platforms report "unsupported".

use serde::{Deserialize, Serialize};
use wisp_core::{ErrorCode, Result, WispError};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    pub app: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioInfo {
    /// "wifi" | "bluetooth"
    pub kind: String,
    pub name: String,
    pub on: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlsState {
    pub supported: bool,
    /// 0–100, or `None` when no output device is available.
    pub volume: Option<u8>,
    pub muted: bool,
    pub now_playing: Option<NowPlaying>,
    pub radios: Vec<RadioInfo>,
    pub dark_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaCommand {
    PlayPause,
    Next,
    Previous,
}

fn unsupported() -> WispError {
    WispError::new(
        ErrorCode::Unsupported,
        "This control isn't available on this system.",
    )
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::Devices::Radios::{Radio, RadioKind, RadioState};
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    use std::cell::RefCell;
    use std::time::{Duration, Instant};

    // These run on the COM worker thread only, so the objects are cached
    // per thread and reused between calls.
    thread_local! {
        static MANAGER: RefCell<Option<Manager>> = const { RefCell::new(None) };
        static ENDPOINT: RefCell<Option<(IAudioEndpointVolume, Instant)>> = const { RefCell::new(None) };
        static RADIOS: RefCell<Option<(Vec<(Radio, String)>, Instant)>> = const { RefCell::new(None) };
        static PLAYING: RefCell<Option<(Option<NowPlaying>, Instant)>> = const { RefCell::new(None) };
    }

    /// Wait for a WinRT async call, but never for long: these run on the one
    /// COM worker thread, and an app that has stopped responding (a
    /// suspended media player) would otherwise block every control behind
    /// it. A call that takes too long is cancelled.
    macro_rules! wait {
        ($op:expr, $ms:expr) => {
            $op.and_then(|op| {
                let deadline = Instant::now() + Duration::from_millis($ms);
                // 0 is "started": still running.
                while op.Status()?.0 == 0 {
                    if Instant::now() >= deadline {
                        let _ = op.Cancel();
                        return Err(windows::core::Error::from_hresult(
                            windows::Win32::Foundation::E_ABORT,
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                op.GetResults()
            })
        };
    }

    fn manager() -> Option<Manager> {
        MANAGER.with(|m| {
            if m.borrow().is_none() {
                *m.borrow_mut() = wait!(Manager::RequestAsync(), 3000).ok();
            }
            m.borrow().clone()
        })
    }

    /// The default output device, re-resolved every few seconds so a
    /// switch to headphones is picked up.
    fn endpoint() -> Option<IAudioEndpointVolume> {
        ENDPOINT.with(|c| {
            if let Some((v, at)) = c.borrow().as_ref() {
                if at.elapsed() < Duration::from_secs(5) {
                    return Some(v.clone());
                }
            }
            let fresh = open_endpoint();
            *c.borrow_mut() = fresh.clone().map(|v| (v, Instant::now()));
            fresh
        })
    }

    fn open_endpoint() -> Option<IAudioEndpointVolume> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let e: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = e.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
            device
                .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
                .ok()
        }
    }

    fn com_err(e: windows::core::Error) -> WispError {
        WispError::new(
            ErrorCode::Internal,
            format!("Windows refused the change ({})", e.code()),
        )
    }

    pub fn set_volume(percent: u8) -> Result<()> {
        let v = endpoint().ok_or_else(|| {
            WispError::new(ErrorCode::Unsupported, "No audio output device found.")
        })?;
        unsafe {
            v.SetMasterVolumeLevelScalar(percent.min(100) as f32 / 100.0, std::ptr::null())
                .map_err(com_err)?;
            if percent > 0 {
                let _ = v.SetMute(false, std::ptr::null());
            }
        }
        Ok(())
    }

    pub fn set_muted(muted: bool) -> Result<()> {
        let v = endpoint().ok_or_else(|| {
            WispError::new(ErrorCode::Unsupported, "No audio output device found.")
        })?;
        unsafe { v.SetMute(muted, std::ptr::null()).map_err(com_err) }
    }

    /// Now playing, cached for 2 s (the notch peek asks often).
    pub fn now_playing() -> Option<NowPlaying> {
        PLAYING.with(|c| {
            if let Some((v, at)) = c.borrow().as_ref() {
                if at.elapsed() < Duration::from_secs(2) {
                    return v.clone();
                }
            }
            let fresh = read_now_playing();
            *c.borrow_mut() = Some((fresh.clone(), Instant::now()));
            fresh
        })
    }

    fn read_now_playing() -> Option<NowPlaying> {
        let mgr = manager()?;
        let session = mgr.GetCurrentSession().ok()?;
        let props = wait!(session.TryGetMediaPropertiesAsync(), 1500).ok()?;
        let playing = session
            .GetPlaybackInfo()
            .and_then(|i| i.PlaybackStatus())
            .map(|s| s == Status::Playing)
            .unwrap_or(false);
        let app = session
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        Some(NowPlaying {
            title: props.Title().map(|s| s.to_string()).unwrap_or_default(),
            artist: props.Artist().map(|s| s.to_string()).unwrap_or_default(),
            playing,
            app: app
                .rsplit(['!', '\\'])
                .next()
                .unwrap_or(&app)
                .trim_end_matches(".exe")
                .to_string(),
        })
    }

    pub fn media(cmd: MediaCommand) -> Result<()> {
        PLAYING.with(|c| *c.borrow_mut() = None);
        let session = manager()
            .and_then(|m| m.GetCurrentSession().ok())
            .ok_or_else(|| {
                WispError::new(ErrorCode::Unsupported, "Nothing is playing right now.")
            })?;
        let op = match cmd {
            MediaCommand::PlayPause => session.TryTogglePlayPauseAsync(),
            MediaCommand::Next => session.TrySkipNextAsync(),
            MediaCommand::Previous => session.TrySkipPreviousAsync(),
        };
        wait!(op, 2000).map(|_| ()).map_err(com_err)
    }

    /// Radios change rarely; the list is cached for 30 s.
    fn radios() -> Vec<(Radio, String)> {
        RADIOS.with(|c| {
            if let Some((v, at)) = c.borrow().as_ref() {
                if at.elapsed() < Duration::from_secs(30) {
                    return v.clone();
                }
            }
            let fresh = list_radios();
            *c.borrow_mut() = Some((fresh.clone(), Instant::now()));
            fresh
        })
    }

    fn list_radios() -> Vec<(Radio, String)> {
        let Ok(list) = wait!(Radio::GetRadiosAsync(), 3000) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for i in 0..list.Size().unwrap_or(0) {
            let Ok(r) = list.GetAt(i) else { continue };
            let kind = match r.Kind() {
                Ok(RadioKind::WiFi) => "wifi",
                Ok(RadioKind::Bluetooth) => "bluetooth",
                _ => continue,
            };
            out.push((r, kind.to_string()));
        }
        out
    }

    pub fn set_radio(kind: &str, on: bool) -> Result<()> {
        let _ = wait!(Radio::RequestAccessAsync(), 3000);
        let target = if on { RadioState::On } else { RadioState::Off };
        let mut found = false;
        for (r, k) in radios() {
            if k == kind {
                found = true;
                wait!(r.SetStateAsync(target), 5000).map_err(com_err)?;
            }
        }
        if found {
            Ok(())
        } else {
            Err(WispError::new(
                ErrorCode::Unsupported,
                "That radio isn't available on this PC.",
            ))
        }
    }

    pub fn state() -> ControlsState {
        let (volume, muted) = endpoint()
            .and_then(|v| unsafe {
                let level = v.GetMasterVolumeLevelScalar().ok()?;
                let muted = v.GetMute().map(|m| m.as_bool()).unwrap_or(false);
                Some((Some((level * 100.0).round() as u8), muted))
            })
            .unwrap_or((None, false));
        ControlsState {
            supported: true,
            volume,
            muted,
            now_playing: now_playing(),
            radios: radios()
                .into_iter()
                .map(|(r, kind)| RadioInfo {
                    name: r
                        .Name()
                        .map(|n| n.to_string())
                        .unwrap_or_else(|_| kind.clone()),
                    on: r.State().map(|s| s == RadioState::On).unwrap_or(false),
                    kind,
                })
                .collect(),
            dark_mode: !crate::system_theme::get().apps_light,
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn set_volume(_p: u8) -> Result<()> {
        Err(unsupported())
    }
    pub fn set_muted(_m: bool) -> Result<()> {
        Err(unsupported())
    }
    pub fn media(_c: MediaCommand) -> Result<()> {
        Err(unsupported())
    }
    pub fn set_radio(_k: &str, _on: bool) -> Result<()> {
        Err(unsupported())
    }
    pub fn now_playing() -> Option<NowPlaying> {
        None
    }
    pub fn state() -> ControlsState {
        ControlsState::default()
    }
}

pub use imp::{media, now_playing, set_muted, set_radio, set_volume, state};

/// Switch Windows between light and dark mode.
/// Same path as the "dark mode" setting change: it also tells the taskbar
/// and open apps, so they switch now rather than on the next sign-in.
pub fn set_dark_mode(dark: bool) -> Result<()> {
    crate::winsettings::apply(&wisp_core::winsettings::WinChange::DarkMode(dark)).map(|_| ())
}
