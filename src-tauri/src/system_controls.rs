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

/// What's playing and where in it, for the lyrics visualizer (`visualizer.rs`).
/// Seconds; `position` is as of the moment it was read, and `None` when the
/// player reports no timeline (a browser tab that doesn't publish one).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Playback {
    pub title: String,
    pub artist: String,
    pub player: String,
    pub playing: bool,
    pub duration: Option<f64>,
    pub position: Option<f64>,
    /// Playing speed (1 is normal).
    pub rate: f64,
}

/// The playing position from a media timeline, in seconds. Windows reports
/// where the player was at `updated` (100 ns ticks since 1601); a playing
/// track has moved on since then at `rate`. Clamped to the track, `None`
/// without a usable timeline.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn timeline_position(
    start: i64,
    end: i64,
    position: i64,
    updated: i64,
    now: i64,
    playing: bool,
    rate: f64,
) -> (Option<f64>, Option<f64>) {
    let duration = (end - start) as f64 / 1e7;
    if duration <= 0.0 {
        return (None, None);
    }
    let mut at = (position - start) as f64 / 1e7;
    if playing && updated > 0 && now > updated {
        at += rate * (now - updated) as f64 / 1e7;
    }
    (Some(duration), Some(at.clamp(0.0, duration)))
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

#[cfg(not(windows))]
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
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as Session,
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
    use std::sync::atomic::{AtomicBool, Ordering};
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

    /// Title and artist with the timeline's end they were read at: the
    /// properties are a slower call than the timeline, so they are read again
    /// only when the track may have changed (another app, another length) or
    /// every 2 s.
    type Props = (String, i64, String, String, Instant);
    thread_local! {
        static PROPS: RefCell<Option<Props>> = const { RefCell::new(None) };
        static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
    }

    /// Another player or another track: what `playback` keeps is out of date.
    static STALE: AtomicBool = AtomicBool::new(false);

    /// Windows' own notice of a play, pause, seek or track change, so the
    /// visualizer follows at once instead of at its next look.
    struct Watch {
        app: String,
        session: Session,
        tokens: [i64; 3],
    }

    impl Watch {
        /// Unparks the calling thread whenever `session` changes.
        fn new(app: &str, session: &Session) -> windows::core::Result<Self> {
            let (a, b, c) = (
                std::thread::current(),
                std::thread::current(),
                std::thread::current(),
            );
            Ok(Self {
                app: app.to_string(),
                session: session.clone(),
                tokens: [
                    session.PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                        a.unpark();
                        Ok(())
                    }))?,
                    session.TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                        b.unpark();
                        Ok(())
                    }))?,
                    session.MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                        STALE.store(true, Ordering::SeqCst);
                        c.unpark();
                        Ok(())
                    }))?,
                ],
            })
        }
    }

    impl Drop for Watch {
        fn drop(&mut self) {
            let _ = self.session.RemovePlaybackInfoChanged(self.tokens[0]);
            let _ = self.session.RemoveTimelinePropertiesChanged(self.tokens[1]);
            let _ = self.session.RemoveMediaPropertiesChanged(self.tokens[2]);
        }
    }

    /// Unpark the calling thread when another player takes over. Once per
    /// thread: the handler goes with the thread's media manager.
    pub fn watch_players() {
        let thread = std::thread::current();
        if let Some(m) = manager() {
            let _ = m.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
                STALE.store(true, Ordering::SeqCst);
                thread.unpark();
                Ok(())
            }));
        }
    }

    /// What's playing and where, for the visualizer. It runs on the
    /// visualizer's own thread, which gets its own media manager (they are
    /// per thread), so a slow player never holds up the dashboard controls.
    pub fn playback() -> Option<Playback> {
        if STALE.swap(false, Ordering::SeqCst) {
            PROPS.with(|c| *c.borrow_mut() = None);
            WATCH.with(|c| *c.borrow_mut() = None);
        }
        let session = manager()?.GetCurrentSession().ok()?;
        let app = session
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        WATCH.with(|c| {
            let mut watch = c.borrow_mut();
            if watch.as_ref().is_none_or(|w| w.app != app) {
                *watch = Watch::new(&app, &session).ok();
            }
        });
        // The title first: it may take a while, and the position is as of now.
        let end = session
            .GetTimelineProperties()
            .and_then(|t| t.EndTime())
            .map(|v| v.Duration)
            .unwrap_or(0);
        let cached = PROPS.with(|c| {
            c.borrow()
                .as_ref()
                .filter(|(a, e, _, _, at)| {
                    *a == app && *e == end && at.elapsed() < Duration::from_secs(2)
                })
                .map(|(_, _, t, ar, _)| (t.clone(), ar.clone()))
        });
        let (title, artist) = match cached {
            Some(v) => v,
            None => {
                let props = wait!(session.TryGetMediaPropertiesAsync(), 1500).ok()?;
                let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
                let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
                PROPS.with(|c| {
                    *c.borrow_mut() = Some((
                        app.clone(),
                        end,
                        title.clone(),
                        artist.clone(),
                        Instant::now(),
                    ))
                });
                (title, artist)
            }
        };

        let info = session.GetPlaybackInfo().ok();
        let playing = info.as_ref().and_then(|i| i.PlaybackStatus().ok()) == Some(Status::Playing);
        let rate = info
            .as_ref()
            .and_then(|i| i.PlaybackRate().ok())
            .and_then(|r| r.Value().ok())
            .filter(|r| *r > 0.0)
            .unwrap_or(1.0);
        let timeline = session.GetTimelineProperties().ok();
        let get = |f: &dyn Fn(
            &windows::Media::Control::GlobalSystemMediaTransportControlsSessionTimelineProperties,
        ) -> windows::core::Result<i64>| {
            timeline.as_ref().and_then(|t| f(t).ok()).unwrap_or(0)
        };
        let start = get(&|t| t.StartTime().map(|v| v.Duration));
        let end = get(&|t| t.EndTime().map(|v| v.Duration));
        let position = get(&|t| t.Position().map(|v| v.Duration));
        let updated = get(&|t| t.LastUpdatedTime().map(|v| v.UniversalTime));
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| (d.as_nanos() / 100) as i64 + 116_444_736_000_000_000)
            .unwrap_or(0);
        let (duration, position) =
            timeline_position(start, end, position, updated, now, playing, rate);
        Some(Playback {
            title,
            artist,
            player: short_app(&app),
            playing,
            duration,
            position,
            rate,
        })
    }

    fn short_app(app: &str) -> String {
        app.rsplit(['!', '\\'])
            .next()
            .unwrap_or(app)
            .trim_end_matches(".exe")
            .to_string()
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
            app: short_app(&app),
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
    pub fn playback() -> Option<Playback> {
        None
    }
    pub fn watch_players() {}
    pub fn state() -> ControlsState {
        ControlsState::default()
    }
}

pub use imp::{
    media, now_playing, playback, set_muted, set_radio, set_volume, state, watch_players,
};

/// Switch Windows between light and dark mode.
/// Same path as the "dark mode" setting change: it also tells the taskbar
/// and open apps, so they switch now rather than on the next sign-in.
pub fn set_dark_mode(dark: bool) -> Result<()> {
    crate::winsettings::apply(&wisp_core::winsettings::WinChange::DarkMode(dark)).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::timeline_position;

    const S: i64 = 10_000_000; // one second in 100 ns ticks

    #[test]
    fn timeline_position_extrapolates_only_while_playing() {
        // 30 s in, reported 2 s ago, at normal speed.
        assert_eq!(
            timeline_position(0, 200 * S, 30 * S, 1_000 * S, 1_002 * S, true, 1.0),
            (Some(200.0), Some(32.0))
        );
        assert_eq!(
            timeline_position(0, 200 * S, 30 * S, 1_000 * S, 1_002 * S, false, 1.0),
            (Some(200.0), Some(30.0))
        );
        // Twice the speed.
        assert_eq!(
            timeline_position(0, 200 * S, 30 * S, 1_000 * S, 1_002 * S, true, 2.0).1,
            Some(34.0)
        );
        // A report stamped after "now" (clocks out of step) is taken as is.
        assert_eq!(
            timeline_position(0, 200 * S, 30 * S, 1_002 * S, 1_000 * S, true, 1.0).1,
            Some(30.0)
        );
    }

    #[test]
    fn timeline_position_is_clamped_and_needs_a_timeline() {
        // A stale report far in the past cannot run past the end.
        assert_eq!(
            timeline_position(0, 200 * S, 190 * S, 1_000 * S, 2_000 * S, true, 1.0).1,
            Some(200.0)
        );
        // No timeline (a browser tab without one): nothing to time lyrics by.
        assert_eq!(
            timeline_position(0, 0, 0, 0, 2_000 * S, true, 1.0),
            (None, None)
        );
        // A non-zero start is subtracted.
        assert_eq!(
            timeline_position(5 * S, 205 * S, 35 * S, 0, 0, false, 1.0),
            (Some(200.0), Some(30.0))
        );
    }
}
