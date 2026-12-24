//! The lyrics visualizer: Stanza's Constellation lyrics, drawn over the
//! desktop by `stanza-overlay.exe` (the Windows port in wisp-music), shown
//! for whatever Wisp sees playing.
//!
//! Wisp owns the media state: one thread reads what's playing and where
//! (`system_controls::playback`) when Windows reports a change, and every
//! second, and writes it to the overlay's stdin as a JSON line (its `--feed`
//! mode). The overlay looks up the lyrics itself (Stanza's own lookup:
//! NetEase, then LRCLIB, by title and artist) and times them. It has no tray icon or hotkey of its own in this
//! mode, and it quits when its stdin closes, so it can't outlive Wisp, even
//! if Wisp crashes.
//!
//! Where the overlay is: `WISP_VISUALIZER_EXE` (for development), else the one
//! the user chose in Settings, else the bundled one (`visualizer\` in Wisp's
//! resources, which is next to `wisp.exe`). It is never started unless the
//! user opens the visualizer, or had it open when Wisp last ran.

use crate::state::AppState;
use serde::Serialize;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use wisp_core::{ErrorCode, Result, WispError};

/// How often what's playing is sent. Changes are sent as they happen; this
/// keeps the overlay's timing true, and covers a player that reports none.
const FEED_INTERVAL: Duration = Duration::from_secs(1);

/// How long closing waits for the feeder to finish what it's sending.
const CLOSE_GRACE: Duration = Duration::from_secs(2);

/// One run of the overlay: its process and the thread that feeds it.
struct Running {
    child: Arc<Mutex<Child>>,
    stop: Arc<AtomicBool>,
    feeder: std::thread::JoinHandle<()>,
}

impl Running {
    /// Start `command` and feed it `source`'s lines. `ended` runs (on the
    /// feeder thread) if it goes away without being asked to. An error if it
    /// quits at once.
    fn launch(
        mut command: Command,
        source: impl FnMut() -> String + Send + 'static,
        ended: impl FnOnce(&Arc<Mutex<Child>>, Option<ExitStatus>, Duration) + Send + 'static,
    ) -> Result<Self> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = command.spawn().map_err(|e| {
            WispError::new(
                ErrorCode::Internal,
                format!("Couldn't start the lyrics visualizer: {e}"),
            )
        })?;
        // It quits at once with 1 if a Stanza overlay is already running on its own.
        // A later failure is reported through `ended`.
        std::thread::sleep(Duration::from_millis(400));
        if let Ok(Some(status)) = child.try_wait() {
            return Err(WispError::new(ErrorCode::Internal, exit_message(status)));
        }
        let stdin = child.stdin.take().expect("stdin is piped");
        let child = Arc::new(Mutex::new(child));
        let stop = Arc::new(AtomicBool::new(false));
        let feeder = {
            let (child, stop) = (child.clone(), stop.clone());
            std::thread::Builder::new()
                .name("wisp-visualizer".into())
                .spawn(move || feed(stdin, child, &stop, source, ended))
                .map_err(|e| WispError::new(ErrorCode::Internal, e.to_string()))?
        };
        Ok(Self {
            child,
            stop,
            feeder,
        })
    }

    /// Ask it to quit (its stdin closes) and wait until it's gone. Never
    /// waits for long: an overlay that stopped reading leaves the feeder stuck
    /// in a write once the pipe is full, so then it's ended, which frees it.
    fn close(self) {
        self.stop.store(true, Ordering::SeqCst);
        self.feeder.thread().unpark();
        let deadline = Instant::now() + CLOSE_GRACE;
        while !self.feeder.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if !self.feeder.is_finished() {
            let mut c = self.child.lock().unwrap_or_else(|e| e.into_inner());
            let _ = c.kill();
        }
        let _ = self.feeder.join(); // closes stdin on its way out
        reap(&self.child);
    }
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
            "The lyrics visualizer isn't installed. Put the Stanza overlay package at {}, or choose its stanza-overlay.exe in Settings.",
            list.join(" or ")
        ),
    )
}

/// Where a bundled overlay would be: Wisp's resources, then next to its exe.
fn bundled_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = app.path().resource_dir().into_iter().collect();
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.to_path_buf()))
    {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs.into_iter()
        .map(|d| d.join("visualizer").join("stanza-overlay.exe"))
        .collect()
}

fn bundled(app: &AppHandle) -> Option<PathBuf> {
    bundled_candidates(app).into_iter().find(|p| p.is_file())
}

fn exe_path(app: &AppHandle) -> Result<PathBuf> {
    if let Some(p) = std::env::var_os("WISP_VISUALIZER_EXE").map(PathBuf::from) {
        if p.is_file() {
            return Ok(p);
        }
    }
    if let Some(chosen) = app.state::<AppState>().settings().visualizer_exe {
        let p = PathBuf::from(&chosen);
        // The one the user chose, or a clear error: never quietly another one.
        return if p.is_file() {
            Ok(p)
        } else {
            Err(WispError::new(
                ErrorCode::Unsupported,
                format!("The Stanza overlay you chose is missing ({chosen}). Choose it again in Settings, or use the bundled one."),
            ))
        };
    }
    bundled(app).ok_or_else(|| not_found(&bundled_candidates(app)))
}

/// What Settings shows.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub open: bool,
    /// The overlay that opening would start, if there is one.
    pub exe: Option<String>,
    /// The user's own choice, if any.
    pub custom: Option<String>,
    /// Whether Wisp has one bundled.
    pub bundled: bool,
    /// Why it can't be opened, if it can't.
    pub problem: Option<String>,
}

pub fn status(app: &AppHandle) -> Status {
    let found = exe_path(app);
    Status {
        open: is_open(),
        exe: found.as_ref().ok().map(|p| p.display().to_string()),
        custom: app.state::<AppState>().settings().visualizer_exe,
        bundled: bundled(app).is_some(),
        problem: found.err().map(|e| e.message),
    }
}

/// Remember the choice (it opens again when Wisp starts).
fn remember(app: &AppHandle, open: bool) {
    let state = app.state::<AppState>();
    if state.settings().visualizer_open != open {
        let _ = crate::commands::settings::commit(app, &state, |mut s| {
            s.visualizer_open = open;
            Ok(s)
        });
    }
}

/// Use `exe` (or the bundled overlay, if `None`) from now on; restarts it if open.
pub fn set_exe(app: &AppHandle, exe: Option<String>) -> Result<Status> {
    if let Some(p) = &exe {
        let path = PathBuf::from(p);
        let named = path
            .file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("stanza-overlay.exe"));
        if !named || !path.is_file() || p.starts_with("\\\\") {
            return Err(WispError::invalid(
                "Choose stanza-overlay.exe from a Stanza overlay package on this PC.",
            ));
        }
    }
    let state = app.state::<AppState>();
    crate::commands::settings::commit(app, &state, |mut s| {
        s.visualizer_exe = exe;
        Ok(s)
    })?;
    if is_open() {
        set_open(app, false)?;
        set_open(app, true)?;
    }
    Ok(status(app))
}

/// At startup: open it again if it was open when Wisp last ran. If it can't
/// be, say so once and stop trying at every start.
pub fn restore(app: &AppHandle) {
    if !app.state::<AppState>().settings().visualizer_open {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = set_open(&app, true) {
            report(&app, &e);
            remember(&app, false);
        }
    });
}

/// Tell the UI and the tray menu. The tray update is posted to the main
/// thread rather than waited for, so this never blocks (also not at exit).
fn notify(app: &AppHandle) {
    let open = is_open();
    let _ = app.emit("wisp://visualizer", StateEvent { open });
    let _ = app.run_on_main_thread(move || crate::tray::sync_visualizer(open));
}

/// Open or close the visualizer (and remember it). Returns whether it is open now.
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
    result?;
    remember(app, open);
    Ok(is_open())
}

/// Why the overlay ended by itself, in words for the user.
fn exit_message(status: ExitStatus) -> String {
    if status.code() == Some(1) {
        "Another Stanza overlay is already running. Close it first (its tray icon → Exit).".into()
    } else if status.code() == Some(64) {
        // Its usage error: it doesn't know `--feed`.
        "This Stanza overlay is too old to work with Wisp (it can't follow what's playing). Get a newer one, then choose it in Settings → General → Lyrics visualizer.".into()
    } else {
        format!("The lyrics visualizer stopped as it started ({status}). See visualizer.log.")
    }
}

fn start(app: &AppHandle) -> Result<()> {
    if is_open() {
        return Ok(());
    }
    let exe = exe_path(app)?;
    let log = app.path().app_log_dir().ok().map(|d| {
        let _ = std::fs::create_dir_all(&d);
        d.join("visualizer.log")
    });
    let mut command = Command::new(&exe);
    command.arg("--feed");
    if let Some(log) = &log {
        command.arg("--log").arg(log);
    }
    command.current_dir(exe.parent().unwrap_or(std::path::Path::new(".")));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let ended = {
        let app = app.clone();
        move |child: &Arc<Mutex<Child>>, status, ran| ended_by_itself(&app, child, status, ran)
    };
    let running = Running::launch(command, whats_playing(), ended)?;
    *RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = Some(running);
    OPEN.store(true, Ordering::SeqCst);
    Ok(())
}

const NOTHING_PLAYING: &str = r#"{"none":true}"#;

/// Get the feeder thread ready to read what's playing, and woken when it changes.
fn watch_media() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    crate::system_controls::watch_players();
}

/// The feeder's source: what's playing, read on the thread that calls it.
fn whats_playing() -> impl FnMut() -> String + Send + 'static {
    let mut watching = false;
    move || {
        if !std::mem::replace(&mut watching, true) {
            watch_media();
        }
        line_for(crate::system_controls::playback().as_ref())
    }
}

/// What the overlay is told about what's playing: one JSON line.
fn line_for(playback: Option<&crate::system_controls::Playback>) -> String {
    playback
        .and_then(|p| serde_json::to_string(p).ok())
        .unwrap_or_else(|| NOTHING_PLAYING.to_string())
}

/// The feeder thread: `source`'s line, now and as it changes, until asked to stop,
/// the overlay goes away (its window closed, a crash), or a write fails.
fn feed(
    mut stdin: ChildStdin,
    child: Arc<Mutex<Child>>,
    stop: &AtomicBool,
    mut source: impl FnMut() -> String,
    ended: impl FnOnce(&Arc<Mutex<Child>>, Option<ExitStatus>, Duration),
) {
    let started = Instant::now();
    let mut last_line = String::new();
    let mut last_sent = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        if child
            .lock()
            .map(|mut c| !matches!(c.try_wait(), Ok(None)))
            .unwrap_or(true)
        {
            break;
        }
        let line = source();
        // Nothing playing, or paused: said once, repeated now and then.
        if line != last_line || last_sent.elapsed() > Duration::from_secs(5) {
            if stdin
                .write_all(format!("{line}\n").as_bytes())
                .and_then(|_| stdin.flush())
                .is_err()
            {
                break;
            }
            last_line = line;
            last_sent = Instant::now();
        }
        std::thread::park_timeout(FEED_INTERVAL);
        // One change comes as several events (a new song's title, then its
        // position): read once they are all in.
        std::thread::sleep(Duration::from_millis(100));
    }
    drop(stdin); // the overlay quits when its stdin closes
    if stop.load(Ordering::SeqCst) {
        return; // closed on request: `Running::close` reaps it
    }
    // It ended by itself (its window closed, a crash) or the pipe broke.
    let status = reap(&child);
    ended(&child, status, started.elapsed());
}

/// The overlay went away without being closed from Wisp.
fn ended_by_itself(
    app: &AppHandle,
    child: &Arc<Mutex<Child>>,
    status: Option<ExitStatus>,
    ran: Duration,
) {
    let ours = {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        let ours = running
            .as_ref()
            .is_some_and(|r| Arc::ptr_eq(&r.child, child));
        if ours {
            *running = None; // drops our own JoinHandle: the thread detaches
            OPEN.store(false, Ordering::SeqCst);
        }
        ours
    };
    if ours {
        notify(app);
        // Ending soon after opening is a failure to start (e.g. another overlay
        // was still quitting): say so, as the check in `launch` would, and
        // don't try (and fail) again at every start of Wisp.
        if let Some(status) = status.filter(|s| !s.success()) {
            if ran < Duration::from_secs(10) {
                report(
                    app,
                    &WispError::new(ErrorCode::Internal, exit_message(status)),
                );
                remember(app, false);
            } else {
                crate::errlog::log("visualizer", &format!("the overlay ended: {status}"));
            }
        }
    }
}

/// Wait briefly for the overlay to quit on its own (stdin closed), then end it.
fn reap(child: &Mutex<Child>) -> Option<ExitStatus> {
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
        r.close();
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

#[cfg(test)]
mod tests {
    //! The process handling, against a stand-in overlay: this test program
    //! run again as `stand_in`, behaving as `WISP_STAND_IN` says.
    use super::*;
    use std::io::BufRead;
    use std::sync::mpsc;

    #[test]
    fn stand_in() {
        let Ok(mode) = std::env::var("WISP_STAND_IN") else {
            return; // an ordinary test run
        };
        let out = std::env::var("WISP_STAND_IN_OUT").ok();
        let (mode, arg) = mode.split_once(':').unwrap_or((&mode, "0"));
        let arg: u64 = arg.parse().unwrap();
        match mode {
            "exit" => std::process::exit(arg as i32),
            "exit-later" => {
                std::thread::sleep(Duration::from_millis(arg));
                std::process::exit(3);
            }
            // Hung: alive, never reads, ignores its stdin closing.
            "hang" => std::thread::sleep(Duration::from_secs(600)),
            // A well-behaved overlay: reads until stdin closes, then takes
            // `arg` ms to go.
            _ => {
                let mut lines = String::new();
                for line in std::io::stdin().lock().lines() {
                    lines += &(line.unwrap() + "\n");
                }
                std::thread::sleep(Duration::from_millis(arg));
                if let Some(out) = out {
                    std::fs::write(out, lines).unwrap();
                }
                std::process::exit(0);
            }
        }
    }

    fn command(mode: &str) -> Command {
        let mut c = Command::new(std::env::current_exe().unwrap());
        c.args(["--exact", "visualizer::tests::stand_in", "--nocapture"])
            .env("WISP_STAND_IN", mode);
        c
    }

    type Ended = mpsc::Receiver<(Option<ExitStatus>, Duration)>;
    fn launch(
        c: Command,
        source: impl FnMut() -> String + Send + 'static,
    ) -> (Result<Running>, Ended) {
        let (tx, rx) = mpsc::channel();
        let r = Running::launch(c, source, move |_, status, ran| {
            let _ = tx.send((status, ran));
        });
        (r, rx)
    }

    /// Run `f` on a thread; its time, or None if it isn't done in `limit`.
    fn within(limit: Duration, f: impl FnOnce() + Send + 'static) -> Option<Duration> {
        let (tx, rx) = mpsc::channel();
        let from = Instant::now();
        std::thread::spawn(move || {
            f();
            let _ = tx.send(());
        });
        rx.recv_timeout(limit).ok().map(|_| from.elapsed())
    }

    fn tick() -> impl FnMut() -> String + Send {
        let mut n = 0;
        move || {
            n += 1;
            format!("{{\"n\":{n}}}")
        }
    }

    #[test]
    fn closing_never_hangs_on_an_overlay_that_stopped_reading() {
        // Lines big enough to fill the pipe, so the feeder is stuck writing.
        let (r, ended) = launch(command("hang"), || "x".repeat(1 << 20));
        let r = r.unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let took = within(Duration::from_secs(12), move || r.close());
        assert!(took.is_some(), "close() is still waiting after 12 s");
        assert!(
            ended.try_recv().is_err(),
            "closed on request, not by itself"
        );
    }

    #[test]
    fn closing_ends_an_overlay_that_ignores_it() {
        let (r, _) = launch(command("hang"), tick());
        let r = r.unwrap();
        let child = r.child.clone();
        let took = within(Duration::from_secs(12), move || r.close());
        assert!(took.is_some(), "close() is still waiting after 12 s");
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
    }

    #[test]
    fn a_slow_goodbye_is_waited_for() {
        let out = tempfile::NamedTempFile::new().unwrap();
        let mut c = command("read:1200");
        c.env("WISP_STAND_IN_OUT", out.path());
        let (r, ended) = launch(c, tick());
        let r = r.unwrap();
        let child = r.child.clone();
        std::thread::sleep(Duration::from_millis(300));
        r.close();
        let status = child.lock().unwrap().try_wait().unwrap().unwrap();
        assert!(status.success(), "{status}");
        assert!(ended.try_recv().is_err());
        // What it read: whole lines, in order, from the first.
        let got = std::fs::read_to_string(out.path()).unwrap();
        assert!(
            got.starts_with("{\"n\":1}\n") && got.ends_with('\n'),
            "{got}"
        );
    }

    #[test]
    fn failing_to_start_says_why() {
        let why = |mode: &str| launch(command(mode), tick()).0.err().unwrap().message;
        // (The stand-in needs a moment to start: these exit within the check.)
        assert!(why("exit:1").contains("already running"));
        assert!(why("exit:64").contains("too old"));
        assert!(why("exit:7").contains("stopped as it started"));
        let missing = Command::new("no-such-dir/stanza-overlay.exe");
        assert!(launch(missing, tick()).0.is_err());
    }

    #[test]
    fn ending_by_itself_is_noticed_once() {
        let (r, ended) = launch(command("exit-later:900"), tick());
        let _r = r.unwrap();
        let (status, ran) = ended.recv_timeout(Duration::from_secs(8)).unwrap();
        assert_eq!(status.unwrap().code(), Some(3));
        assert!(ran < Duration::from_secs(8));
        assert!(ended.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn a_change_is_sent_at_once_and_a_burst_is_not_a_flood() {
        let out = tempfile::NamedTempFile::new().unwrap();
        let mut c = command("read");
        c.env("WISP_STAND_IN_OUT", out.path());
        let (r, _) = launch(c, tick());
        let r = r.unwrap();
        std::thread::sleep(Duration::from_millis(150));
        // A player that reports a change every few ms, for 2 s.
        let from = Instant::now();
        while from.elapsed() < Duration::from_secs(2) {
            r.feeder.thread().unpark();
            std::thread::sleep(Duration::from_millis(3));
        }
        r.close();
        let n = std::fs::read_to_string(out.path()).unwrap().lines().count();
        // About ten a second: sooner than the once-a-second look, never more.
        assert!((8..=25).contains(&n), "{n} lines in 2 s");
    }

    #[test]
    fn the_same_line_is_not_repeated() {
        let out = tempfile::NamedTempFile::new().unwrap();
        let mut c = command("read");
        c.env("WISP_STAND_IN_OUT", out.path());
        let (r, _) = launch(c, || line_for(None));
        let r = r.unwrap();
        std::thread::sleep(Duration::from_millis(2500));
        r.close();
        let got = std::fs::read_to_string(out.path()).unwrap();
        assert_eq!(got, "{\"none\":true}\n");
    }

    #[test]
    fn opening_and_closing_over_and_over_leaves_nothing_behind() {
        let mut children = Vec::new();
        for _ in 0..8 {
            let (r, ended) = launch(command("read"), tick());
            let r = r.unwrap();
            children.push(r.child.clone());
            r.close();
            assert!(ended.try_recv().is_err());
        }
        for c in children {
            assert!(c.lock().unwrap().try_wait().unwrap().unwrap().success());
        }
    }

    /// The whole chain on real Windows: a scripted player's media session
    /// (tests/fakeplayer.ps1, no audio) through to what the overlay reads.
    /// CI runs it: `cargo test -p wisp -- --ignored follows_a_real_player`.
    #[cfg(windows)]
    #[test]
    #[ignore = "publishes a media session on this PC for 20 s"]
    fn follows_a_real_player() {
        let dir = tempfile::tempdir().unwrap();
        let schedule = dir.path().join("schedule.json");
        let song = |n: u32, hold: u32| {
            serde_json::json!({"title": format!("Song {n}"), "artist": "Wisp test",
                "duration": 100 + n, "position": 10 * n, "playing": true, "hold": hold})
        };
        let mut steps = vec![
            song(1, 3),
            serde_json::json!({"playing": false, "hold": 2}),
            serde_json::json!({"playing": true, "hold": 1}),
            serde_json::json!({"position": 80, "playing": true, "hold": 2}),
        ];
        // Skipping through songs, one a second.
        steps.extend((2..=7).map(|n| song(n, 1)));
        std::fs::write(&schedule, serde_json::to_string(&steps).unwrap()).unwrap();

        let out = dir.path().join("lines.txt");
        let mut c = command("read");
        c.env("WISP_STAND_IN_OUT", &out);
        let r = launch(c, whats_playing()).0.unwrap();
        let script =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fakeplayer.ps1");
        let player = Command::new("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(script)
            .arg("-Schedule")
            .arg(&schedule)
            .output()
            .unwrap();
        std::thread::sleep(Duration::from_millis(1500));
        r.close();
        println!("player: {}", String::from_utf8_lossy(&player.stdout));
        println!("{}", String::from_utf8_lossy(&player.stderr));
        let got = std::fs::read_to_string(&out).unwrap();
        println!("{got}");
        let lines: Vec<serde_json::Value> = got
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let at = |v: &serde_json::Value| v["position"].as_f64().unwrap_or(-1.0);
        let first: Vec<_> = lines.iter().filter(|v| v["title"] == "Song 1").collect();
        let near = |v: &serde_json::Value, a: f64, b: f64| (a..=b).contains(&at(v));
        assert!(
            first
                .iter()
                .any(|v| v["playing"] == true && near(v, 10.0, 12.0)),
            "start"
        );
        let paused: Vec<f64> = first
            .iter()
            .filter(|v| v["playing"] == false)
            .map(|v| at(v))
            .collect();
        assert!(!paused.is_empty(), "the pause");
        assert!(
            paused.iter().all(|p| (p - paused[0]).abs() < 0.01),
            "time stands still while paused: {paused:?}"
        );
        assert!(
            first
                .iter()
                .any(|v| v["playing"] == true && near(v, 80.0, 82.5)),
            "the seek"
        );
        for n in 2..=7 {
            let right = |v: &&serde_json::Value| {
                v["title"] == format!("Song {n}")
                    && v["duration"] == (100 + n) as f64
                    && near(v, 10.0 * n as f64, 10.0 * n as f64 + 2.0)
            };
            assert!(
                lines.iter().any(|v| right(&v)),
                "song {n}, at its own position"
            );
        }
    }

    #[test]
    fn any_title_is_one_line_of_json() {
        let p = crate::system_controls::Playback {
            title: "Line\nbreak \"quoted\" \u{2028} 夜に駆ける 🎵".into(),
            artist: "\0\r\\".into(),
            playing: true,
            duration: Some(f64::INFINITY),
            position: Some(f64::NAN),
            rate: 1.0,
            ..Default::default()
        };
        let line = line_for(Some(&p));
        assert_eq!(line.lines().count(), 1);
        let v: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["title"], p.title);
        assert!(v["position"].is_null() && v["duration"].is_null());
    }
}
