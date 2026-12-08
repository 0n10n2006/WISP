use crate::windows;
use std::sync::OnceLock;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

/// The "Show notch" tick in the tray menu, kept in step with the setting.
static SHOW_NOTCH: OnceLock<CheckMenuItem<tauri::Wry>> = OnceLock::new();
/// The "Lyrics visualizer" tick, kept in step with whether it is open.
static VISUALIZER: OnceLock<CheckMenuItem<tauri::Wry>> = OnceLock::new();

/// Reflect whether the lyrics visualizer is open in the tray menu.
pub fn sync_visualizer(open: bool) {
    if let Some(item) = VISUALIZER.get() {
        let _ = item.set_checked(open);
    }
}

/// Reflect the notch setting in the tray menu.
pub fn sync_notch(shown: bool) {
    if let Some(item) = SHOW_NOTCH.get() {
        let _ = item.set_checked(shown);
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Open command bar", true, None::<&str>)?;
    let shown = !app.state::<crate::state::AppState>().settings().tucked;
    let tuck = CheckMenuItem::with_id(app, "tuck", "Show notch", true, shown, None::<&str>)?;
    let _ = SHOW_NOTCH.set(tuck.clone());
    let visualizer = CheckMenuItem::with_id(
        app,
        "visualizer",
        "Lyrics visualizer",
        true,
        false,
        None::<&str>,
    )?;
    let _ = VISUALIZER.set(visualizer.clone());
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Wisp", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &toggle,
            &tuck,
            &visualizer,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("wisp-tray")
        .tooltip("Wisp")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => windows::toggle_island(app),
            "tuck" => {
                let tucked = app.state::<crate::state::AppState>().settings().tucked;
                windows::set_tucked(app, !tucked);
            }
            "visualizer" => {
                // Opening waits briefly for the overlay to start: off the menu thread.
                let app = app.clone();
                let open = !crate::visualizer::is_open();
                std::thread::spawn(move || {
                    if let Err(e) = crate::visualizer::set_open(&app, open) {
                        crate::visualizer::report(&app, &e);
                    }
                });
            }
            "settings" => windows::open_settings(app, None),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                // Clicking the tray icon also brings a tucked Wisp back.
                let app = tray.app_handle();
                if app.state::<crate::state::AppState>().settings().tucked {
                    windows::set_tucked(app, false);
                }
                windows::toggle_island(app);
            }
        });
    builder = builder.icon(tray_icon(crate::system_theme::get().system_light));
    builder.build(app)?;
    Ok(())
}

/// Monochrome tray glyph that contrasts with the taskbar.
pub fn tray_icon(light_taskbar: bool) -> Image<'static> {
    let bytes: &'static [u8] = if light_taskbar {
        include_bytes!("../icons/tray-dark-32.png")
    } else {
        include_bytes!("../icons/tray-light-32.png")
    };
    Image::from_bytes(bytes).expect("bundled tray icon is a valid PNG")
}

/// Re-pick the tray glyph after the Windows theme changes.
pub fn refresh(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id("wisp-tray") {
        let _ = tray.set_icon(Some(tray_icon(crate::system_theme::get().system_light)));
    }
}
