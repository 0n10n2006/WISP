//! Insert: paste an answer, a result or a clipboard item into the app the
//! user came from, then put their clipboard back. Only into the window saved
//! when the bar opened, only while it is in front, never into Wisp itself.

use super::CmdResult;
use crate::state::AppState;
use crate::{desktop, foreground, voicetyping, windows};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use wisp_core::storage::ActionAudit;
use wisp_core::tools::{is_console_process, text_for_insert, MAX_COPY_CHARS};
use wisp_core::{ErrorCode, WispError};

/// Same limit as Copy.
const MAX_INSERT_CHARS: usize = MAX_COPY_CHARS * 5;
/// How long the pasting app gets to read the clipboard before it's restored
/// (SendInput only queues the keys: a busy app may read it late).
// ponytail: fixed wait; watching the clipboard sequence number for the
// app's read would be exact if busy apps still miss it.
const RESTORE_AFTER: Duration = Duration::from_millis(1500);

fn check_len(text: &str) -> CmdResult<()> {
    if text.trim().is_empty() {
        return Err(WispError::invalid("Nothing to insert"));
    }
    if text.chars().count() > MAX_INSERT_CHARS {
        return Err(WispError::invalid("Text is too long to insert"));
    }
    Ok(())
}

/// A saved window is a target only if it still exists, its program can be
/// named, and that program isn't Wisp.
fn target_ok(exists: bool, process: Option<&str>, own: &str) -> bool {
    exists && process.is_some_and(|p| !p.is_empty() && p != own)
}

/// What to write back once the paste is done: the user's text, but only if
/// the clipboard still holds ours (they may have copied something since).
fn to_restore(previous: Option<String>, now: Option<&str>, ours: &str) -> Option<String> {
    previous.filter(|_| now == Some(ours))
}

/// Wisp's own program name, as `process_name` reports it.
fn own_process() -> String {
    std::env::current_exe()
        .map(|p| wisp_core::screen::process_name(&p.to_string_lossy()))
        .unwrap_or_default()
}

fn wait_until(mut ok: impl FnMut() -> bool, limit: Duration) -> bool {
    let start = Instant::now();
    loop {
        if ok() {
            return true;
        }
        if start.elapsed() >= limit {
            return false;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

fn restore_later(app: AppHandle, previous: Option<String>, ours: String) {
    std::thread::spawn(move || {
        std::thread::sleep(RESTORE_AFTER);
        let now = app.clipboard().read_text().ok();
        if let Some(text) = to_restore(previous, now.as_deref(), &ours) {
            let _ = app.clipboard().write_text(text);
        }
    });
}

/// Paste `text` into the saved app. Returns its program name for the log.
fn paste_into(app: &AppHandle, text: &str) -> Result<String, (String, WispError)> {
    let refuse = |name: &str, msg: &str| (name.to_string(), WispError::invalid(msg));
    let saved = *app
        .state::<AppState>()
        .insert_target
        .lock()
        .expect("target");
    let Some(t) = saved else {
        return Err(refuse("", "No app to insert into"));
    };
    let process = foreground::process_name(t);
    if !target_ok(foreground::is_valid(t), process.as_deref(), &own_process()) {
        return Err(refuse("", "That app isn't open any more"));
    }
    let process = process.unwrap_or_default();
    // Terminals get one line, so a paste can never run a command by itself.
    let text = text_for_insert(text, is_console_process(&process));
    if text.trim().is_empty() {
        return Err(refuse(&process, "Nothing to insert"));
    }
    // Alt (from Alt+Enter) must be up first, or the paste becomes
    // Ctrl+Alt+V, or a lone Alt opens the app's menu.
    if !voicetyping::wait_for_release(
        voicetyping::modifiers_down,
        Duration::from_secs(2),
        Duration::from_millis(15),
    ) {
        return Err(refuse(&process, "Let go of the keys to insert"));
    }

    let clipboard = app.clipboard();
    let previous = clipboard.read_text().ok();
    if let Err(e) = clipboard.write_text(text.clone()) {
        let e = WispError::new(ErrorCode::Internal, format!("Couldn't copy: {e}"));
        return Err((process, e));
    }

    windows::close_bar(app);
    let in_front = || foreground::current() == Some(t);
    if !wait_until(in_front, Duration::from_millis(250)) {
        // Focus didn't come back by itself: bring the window up, matched by
        // program and title (the saved handle is checked again below).
        let title = foreground::title(t);
        let open = desktop::open_windows();
        let same_app = |w: &&wisp_core::tools::OpenWindow| w.app == process;
        if let Some(w) = open
            .iter()
            .filter(same_app)
            .find(|w| Some(&w.title) == title.as_ref())
            .or_else(|| open.iter().find(same_app))
        {
            desktop::focus_window(w.id);
        }
    }
    // Only paste while that very window is in front (never into Wisp).
    if wait_until(in_front, Duration::from_millis(500)) && voicetyping::paste() {
        restore_later(app.clone(), previous, text);
        Ok(process)
    } else {
        // The text stays on the clipboard, so it can still be pasted by hand.
        Err(refuse(&process, "Couldn't get back to that app"))
    }
}

/// Insert text into the app the user came from (Alt+Enter / Insert).
#[tauri::command]
pub async fn insert_text(app: AppHandle, text: String) -> CmdResult<()> {
    check_len(&text)?;
    let chars = text.chars().count();
    let a = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || paste_into(&a, &text))
        .await
        .map_err(|e| WispError::internal(e.to_string()))?;
    // The log gets the length and the app, never the text.
    let (process, outcome, err) = match result {
        Ok(p) => (p, "done", None),
        Err((p, e)) => (p, "failed", Some(e)),
    };
    let summary = format!("chars={chars} app={process}");
    let mut audit = ActionAudit::new("insert_text", &summary, outcome, true);
    audit.detail = err.as_ref().map(|e| e.message.clone());
    let _ = app.state::<AppState>().db.log_action(&audit);
    err.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn length_is_capped() {
        assert!(check_len("hi").is_ok());
        assert!(check_len("  \n").is_err());
        assert!(check_len(&"a".repeat(MAX_INSERT_CHARS)).is_ok());
        assert!(check_len(&"a".repeat(MAX_INSERT_CHARS + 1)).is_err());
    }

    #[test]
    fn only_live_other_apps_are_targets() {
        assert!(target_ok(true, Some("notepad"), "wisp"));
        assert!(!target_ok(false, Some("notepad"), "wisp"));
        assert!(!target_ok(true, Some("wisp"), "wisp"));
        assert!(!target_ok(true, None, "wisp"));
        assert!(!target_ok(true, Some(""), "wisp"));
    }

    #[test]
    fn clipboard_is_restored_only_if_still_ours() {
        let prev = || Some("theirs".to_string());
        assert_eq!(to_restore(prev(), Some("ours"), "ours"), prev());
        // They copied something new meanwhile: leave it.
        assert_eq!(to_restore(prev(), Some("newer"), "ours"), None);
        assert_eq!(to_restore(prev(), None, "ours"), None);
        // Nothing (or no text) was there before: nothing to put back.
        assert_eq!(to_restore(None, Some("ours"), "ours"), None);
    }
}
