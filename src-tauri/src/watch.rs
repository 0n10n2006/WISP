//! Keeps Wisp out of the way. Re-checks what's in front the moment the
//! foreground window changes (and once a second as a fallback): the notch
//! hides over fullscreen apps, games, presentations and apps the user
//! excluded, and hold-to-talk/shortcuts pause while a game is in front.
//! Also keeps the tray icon matched to the taskbar theme.

use crate::state::AppState;
use crate::windows::{self, NotchMode};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;
use wisp_core::screen::{self, Rules};

/// Native handle of the notch window, used to compare monitors.
fn notch_handle(app: &AppHandle) -> Option<isize> {
    #[cfg(windows)]
    {
        windows::island(app)
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

/// Whether an app is fullscreen on the bar's monitor (as of the last check).
static FULLSCREEN_HERE: AtomicBool = AtomicBool::new(false);

/// Whether the open bar should get out of the way: a game always wins; any
/// other app going fullscreen does too, unless an answer is still coming.
pub fn should_close_bar(
    open: bool,
    game_took_over: bool,
    went_fullscreen: bool,
    answering: bool,
) -> bool {
    open && (game_took_over || (went_fullscreen && !answering))
}

/// Re-evaluate what's in front and show or hide the notch accordingly.
pub fn evaluate(app: &AppHandle) {
    let state = app.state::<AppState>();
    let s = state.settings();
    let facts = crate::desktop::facts(notch_handle(app));
    let rules = Rules {
        hide_fullscreen: s.auto_hide_fullscreen,
        hide_in_games: s.hide_in_games,
        never_over: &s.never_over_apps,
    };
    let cover = screen::decide(&facts, &rules);
    let game = screen::game_active(&facts, &rules);
    if state.game_active.swap(game, Ordering::SeqCst) != game {
        crate::shortcuts::set_game_mode(app, game);
    }
    crate::hotkeys::set_paused(game);
    let hidden = cover.hidden();
    let changed = {
        let mut f = state.fullscreen_active.lock().expect("fullscreen");
        let changed = *f != hidden;
        *f = hidden;
        changed
    };
    let prev = std::mem::replace(&mut *state.cover.lock().expect("cover"), cover);
    // Only the moment an app goes fullscreen on the bar's monitor counts, so
    // a bar opened again over it afterwards stays.
    let full_here = facts.fullscreen && facts.same_monitor;
    let was_full_here = FULLSCREEN_HERE.swap(full_here, Ordering::SeqCst);
    let went_fullscreen = full_here && !was_full_here;
    // A maximised app under the notch gets the thin compact sliver. Skip when
    // Wisp itself is in front (no class): that says nothing about the app.
    if !facts.class.is_empty() {
        windows::set_compact(app, facts.maximised && facts.same_monitor);
    }
    if changed || went_fullscreen {
        // Decide on the main thread, where the bar opens and closes, so the
        // mode can't change between reading it and showing/hiding the window.
        let a = app.clone();
        let game_took_over = changed && hidden && game;
        let _ = app.run_on_main_thread(move || {
            let open = a.state::<AppState>().island.lock().expect("island").mode == NotchMode::Open;
            let answering = crate::commands::ask::answering();
            if should_close_bar(open, game_took_over, went_fullscreen, answering) {
                // A game or fullscreen app took over while the bar was open:
                // get out of the way. Focus stays with that app.
                windows::fold_bar(&a, false);
            } else if !open && changed {
                windows::set_island_visible(&a, windows::sliver_wanted(&a));
            }
        });
    }
    if prev != cover {
        let _ = app.emit_to(windows::ISLAND, "wisp://cover", cover);
    }
}

pub fn spawn(app: AppHandle) {
    let wake = Arc::new(Notify::new());
    let w = wake.clone();
    crate::desktop::watch_foreground(move || w.notify_one());
    tauri::async_runtime::spawn(async move {
        let mut last_light = crate::system_theme::get().system_light;
        let mut tick: u64 = 0;
        loop {
            // Wake immediately on a foreground change. On Windows the hook
            // catches every change, so the fallback poll can be lazy.
            let fallback = if cfg!(windows) { 3 } else { 1 };
            let _ = tokio::time::timeout(Duration::from_secs(fallback), wake.notified()).await;
            // Let the new window settle (fullscreen transitions take a frame).
            tokio::time::sleep(Duration::from_millis(60)).await;
            tick += 1;
            evaluate(&app);
            // The taskbar theme rarely changes; check it every few seconds.
            if !tick.is_multiple_of(if cfg!(windows) { 3 } else { 5 }) {
                continue;
            }
            let light = crate::system_theme::get().system_light;
            if light != last_light {
                last_light = light;
                crate::tray::refresh(&app);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::should_close_bar;

    #[test]
    fn fullscreen_closes_the_bar_unless_an_answer_is_coming() {
        // Any app going fullscreen closes the open bar...
        assert!(should_close_bar(true, false, true, false));
        // ...but not while an answer streams in.
        assert!(!should_close_bar(true, false, true, true));
        // A game always does.
        assert!(should_close_bar(true, true, false, true));
        // Nothing to close.
        assert!(!should_close_bar(false, true, true, false));
        assert!(!should_close_bar(true, false, false, false));
    }
}
