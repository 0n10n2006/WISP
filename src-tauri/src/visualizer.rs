//! The lyrics visualizer: Stanza's Constellation lyrics, drawn over the
//! desktop by `stanza-overlay.exe` (the Windows port in wisp-music), shown
//! for whatever Wisp sees playing.
//!
//! Wisp owns the media state: one thread reads what's playing and where
//! (`system_controls::playback`) every half second and writes it to the
//! overlay's stdin as a JSON line (its `--feed` mode). The overlay looks up
//! the lyrics itself (Stanza's own lookup: NetEase, then LRCLIB, by title and
//! artist) and times them. It has no tray icon or hotkey of its own in this
//! mode, and it quits when its stdin closes, so it can't outlive Wisp, even
//! if Wisp crashes.
//!
//! Where the overlay is: `WISP_VISUALIZER_EXE`, else
//! `visualizer\stanza-overlay.exe` next to Wisp's exe. It is never started
//! unless the user opens the visualizer.

use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use wisp_core::{ErrorCode, Result, WispError};

/// How often what's playing is sent (Stanza polls its players this often).
const FEED_INTERVAL: Duration = Duration::from_millis(500);

struct Running {
    child: Arc<Mutex<Child>>,
    stop: Arc<AtomicBool>,
    feeder: std::thread::JoinHandle<()>,
}

/// The running overlay. Locked only to put it in or take it out, never across a wait.
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
/// Serialises opening and closing, so a quick close-then-open never starts a
/// second overlay while the first is still quitting.
static LIFECYCLE: Mutex<()> = Mutex::new(());
/// Whether it is open, readable without waiting (the UI and the tray menu ask).
static OPEN: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StateEvent {
    open: bool,
}

pub fn is_open() -> bool {
    OPEN.load(Ordering::SeqCst)
}

fn not_found(searched: &[PathBuf]) -> WispError {
    let list: Vec<String> = searched.iter().map(|p| p.display().to_string()).collect();
    WispError::new(
        ErrorCode::Unsupported,
        format!(
            "The lyrics visualizer isn't installed. Put the Stanza overlay package at {} (or set WISP_VISUALIZER_EXE).",
            list.join(" or ")
        ),
    )
}

fn exe_path() -> Result<PathBuf> {
    let mut searched = Vec::new();
    if let Some(p) = std::env::var_os("WISP_VISUALIZER_EXE").map(PathBuf::from) {
        if p.is_file() {
            return Ok(p);
        }
        searched.push(p);
    }
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.to_path_buf()))
    {
        let p = dir.join("visualizer").join("stanza-overlay.exe");
        if p.is_file() {
            return Ok(p);
        }
        searched.push(p);
    }
    Err(not_found(&searched))
}

/// Tell the UI and the tray menu. The tray update is posted to the main
/// thread rather than waited for, so this never blocks (also not at exit).
fn notify(app: &AppHandle) {
    let open = is_open();
    let _ = app.emit("wisp://visualizer", StateEvent { open });
    let _ = app.run_on_main_thread(move || crate::tray::sync_visualizer(open));
}

/// Open or close the visualizer. Returns whether it is open now.
pub fn set_open(app: &AppHandle, open: bool) -> Result<bool> {
    let result = {
        let _turn = LIFECYCLE.lock().unwrap_or_else(|e| e.into_inner());
        if open {
            start(app)
        } else {
            stop_running();
            Ok(())
        }
    };
    notify(app);
    result.map(|_| is_open())
}

/// Why the overlay ended by itself, in words for the user.
fn exit_message(status: std::process::ExitStatus) -> String {
    if status.code() == Some(1) {
        "Another Stanza overlay is already running. Close it first (its tray icon → Exit).".into()
    } else {
        format!("The lyrics visualizer stopped as it started ({status}). See visualizer.log.")
    }
}

fn start(app: &AppHandle) -> Result<()> {
    if is_open() {
        return Ok(());
    }
    let exe = exe_path()?;
    let log = app.path().app_log_dir().ok().map(|d| {
        let _ = std::fs::create_dir_all(&d);
        d.join("visualizer.log")
    });
    let mut command = Command::new(&exe);
    command.arg("--feed");
    if let Some(log) = &log {
        command.arg("--log").arg(log);
    }
    command
        .current_dir(exe.parent().unwrap_or(std::path::Path::new(".")))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|e| {
        WispError::new(
            ErrorCode::Internal,
            format!("Couldn't start the lyrics visualizer: {e}"),
        )
    })?;
    // It quits at once with 1 if a Stanza overlay is already running on its own.
    // A later failure is reported by the feeder (see `feed`).
    std::thread::sleep(Duration::from_millis(400));
    if let Ok(Some(status)) = child.try_wait() {
        return Err(WispError::new(ErrorCode::Internal, exit_message(status)));
    }
    let stdin = child.stdin.take().expect("stdin is piped");
    let child = Arc::new(Mutex::new(child));
    let stop = Arc::new(AtomicBool::new(false));
    let feeder = {
        let (child, stop, app) = (child.clone(), stop.clone(), app.clone());
        std::thread::Builder::new()
            .name("wisp-visualizer".into())
            .spawn(move || feed(stdin, child, &stop, &app))
            .map_err(|e| WispError::new(ErrorCode::Internal, e.to_string()))?
    };
    *RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running {
        child,
        stop,
        feeder,
    });
    OPEN.store(true, Ordering::SeqCst);
    Ok(())
}

const NOTHING_PLAYING: &str = r#"{"none":true}"#;

/// The feeder thread: what's playing, every half second, until asked to stop,
/// the overlay goes away (its window closed, a crash), or a write fails.
fn feed(mut stdin: ChildStdin, child: Arc<Mutex<Child>>, stop: &AtomicBool, app: &AppHandle) {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let started = Instant::now();
    let mut last_line = String::new();
    let mut last_sent = Instant::now() - FEED_INTERVAL * 10;
    while !stop.load(Ordering::SeqCst) {
        if child
            .lock()
            .map(|mut c| !matches!(c.try_wait(), Ok(None)))
            .unwrap_or(true)
        {
            break;
        }
        let line = match crate::system_controls::playback() {
            Some(p) => serde_json::to_string(&p).unwrap_or_default(),
            None => NOTHING_PLAYING.to_string(),
        };
        // An unchanged "nothing playing" need not be repeated every tick.
        if line != last_line
            || line != NOTHING_PLAYING
            || last_sent.elapsed() > Duration::from_secs(5)
        {
            if writeln!(stdin, "{line}")
                .and_then(|_| stdin.flush())
                .is_err()
            {
                break;
            }
            last_line = line;
            last_sent = Instant::now();
        }
        std::thread::sleep(FEED_INTERVAL);
    }
    drop(stdin); // the overlay quits when its stdin closes
    if stop.load(Ordering::SeqCst) {
        return; // closed on request: `stop_running` reaps it
    }
    // It ended by itself (its window closed, a crash) or the pipe broke.
    let status = reap(&child);
    let ours = {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        let ours = running
            .as_ref()
            .is_some_and(|r| Arc::ptr_eq(&r.child, &child));
        if ours {
            *running = None; // drops our own JoinHandle: the thread detaches
            OPEN.store(false, Ordering::SeqCst);
        }
        ours
    };
    if ours {
        notify(app);
        // Ending soon after opening is a failure to start (e.g. another overlay
        // was still quitting): say so, as the 400 ms check in `start` would.
        if let Some(status) = status.filter(|s| !s.success()) {
            if started.elapsed() < Duration::from_secs(10) {
                report(
                    app,
                    &WispError::new(ErrorCode::Internal, exit_message(status)),
                );
            }
        }
    }
}

/// Wait briefly for the overlay to quit on its own (stdin closed), then end it.
fn reap(child: &Mutex<Child>) -> Option<std::process::ExitStatus> {
    let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match c.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    let _ = c.kill();
    c.wait().ok()
}

fn stop_running() {
    let running = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).take();
    OPEN.store(false, Ordering::SeqCst);
    if let Some(r) = running {
        r.stop.store(true, Ordering::SeqCst);
        let _ = r.feeder.join(); // closes stdin on its way out
        reap(&r.child);
    }
}

/// Close the visualizer, if open, and wait until its process is gone (at exit).
pub fn stop() {
    let _turn = LIFECYCLE.lock().unwrap_or_else(|e| e.into_inner());
    stop_running();
}

/// A failure to open from the tray, where no window can show it: logged and
/// shown as a notification.
pub fn report(app: &AppHandle, error: &WispError) {
    use tauri_plugin_notification::NotificationExt;
    crate::errlog::log("visualizer", &error.message);
    let _ = app
        .notification()
        .builder()
        .title("Lyrics visualizer")
        .body(&error.message)
        .show();
}
