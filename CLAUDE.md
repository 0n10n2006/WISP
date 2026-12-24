# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Wisp is a small AI companion for Windows 11: a Tauri 2 app whose main window is a "notch" at the top of the screen
(called the **island** in code). Windows 11 x64 is the only supported runtime; Linux is used by CI to compile, test and
self-test. `README.md` describes every feature from the user's side.

## Commands

```bash
npm run dev                    # UI in a browser at http://localhost:1420 with a mock host (?window=settings for Settings)
npm run tauri dev              # the real app with hot reload
npm run tauri build            # installers in target/release/bundle/

npm run check                  # eslint + tsc + prettier --check + vitest
npx vitest run tests/unit/commands.test.ts -t "part of a test name"
npm run test:e2e               # Playwright against the mock host (PW_CHROMIUM_PATH picks the browser)

cargo test --workspace
cargo test -p wisp-core routing            # filter by name; -p wisp for the desktop host
cargo test -p wisp-core --test gemini_client
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```

CI (`.github/workflows/ci.yml`) runs all of these except Playwright, then `wisp --self-test`, which drives the packaged
app through a scripted UI scenario (`src/lib/selftest.ts`, `src-tauri/src/selftest.rs`) and writes a JSON report to
`WISP_SELFTEST_OUT`.

## Architecture

Three layers:

- `crates/wisp-core`: platform-independent logic (Gemini and OpenRouter clients, model routing, settings, SQLite
  storage, tool validation, redaction). Nothing here touches windows or the OS, so it is where testable logic belongs.
- `src-tauri`: the desktop host. OS integration (windows, hotkeys, tray, media, capture, speech) in `src/*.rs`, and
  thin IPC commands in `src/commands/*.rs`. Shared state is `AppState` (`state.rs`), built in `lib.rs`.
- `src`: the UI. It is written as React but runs on **Preact** through aliases in `vite.config.ts`, in tests too.
  State is in zustand stores (`src/state`).

### The host boundary

The UI only talks to the desktop through the `Host` interface in `src/services/host.ts`. `tauriHost.ts` implements it
with IPC; `mockHost.ts` simulates the whole desktop for the browser preview, vitest and Playwright. UI tests start from
`setupMockHost()` in `tests/helpers.ts`.

Adding an IPC command means touching all of these (a test in `src-tauri/src/lib.rs` checks the Rust ones agree):

1. the `#[tauri::command]` in `src-tauri/src/commands/`
2. `generate_handler!` in `src-tauri/src/lib.rs`
3. `COMMANDS` in `src-tauri/build.rs`
4. `allow-<command-name>` in `src-tauri/capabilities/main.json` (`overlay.json` and `highlight.json` stay minimal)
5. `Host`, `tauriHost` and `mockHost`

### Windows

One bundle serves every window; `App.tsx` picks the screen from `host().windowKind()`: `island` (sliver, peek and open
bar), `settings`, `overlay-<n>` (one per monitor for Select to Ask) and `highlight` (Show me). `src-tauri/src/windows.rs`
owns size and position. The UI requests a mode with `setIslandMode`, and the host replies with the layout.

### Asking a question

`commands/ask.rs` → `router::classify` picks a task → `routing.rs` tries the candidate models from
`wisp_core::router` in order, remembering used-up ones in `quota.json` → text streams back over a Tauri `Channel`.
Tool calls loop up to `MAX_TOOL_ROUNDS`, and later rounds stay on the model that started.

Actions proposed by the model are validated in `wisp-core/src/tools.rs` and carry an `Origin`. Anything influenced by
content the user didn't write (screenshots, clipboard, web, window titles, file names) is `Origin::Untrusted` and asks
for confirmation. Keep that intact when adding tools or context; `docs/SECURITY.md` has the full model.

### Settings and storage

- `Settings` is defined in `wisp-core/src/settings.rs` and mirrored, with its defaults, in `src/services/types.ts`.
- UI patches go through `Settings::patched`, which restores host-only fields (paths Wisp trusts or runs). A new setting
  of that kind must be added there.
- `storage.rs` uses versioned migrations (`PRAGMA user_version`): add a migration, never edit an old one.
- API keys live in Windows Credential Manager (`secrets.rs`), never in settings.

### Lyrics visualizer

`src-tauri/src/visualizer.rs` runs a separate program, `stanza-overlay.exe`, and feeds it the media timeline as JSON
lines on stdin. The drawing and animation code is in another repository (`stanza-windows`), so smoothness and rendering
changes belong there. Plain builds and CI don't bundle it; `scripts/build-with-visualizer.ps1` does. For development set
`WISP_VISUALIZER_EXE`. `tests/visualizer_e2e.py` tests the two together (setup is described at its top).

## Gotchas

- `freezePrototype` must stay off in `tauri.conf.json`: it breaks every Preact re-render after the first.
- WinRT and COM objects are cached per thread. Quick controls run on the single COM worker (`com_worker.rs`), so a
  blocking call there holds up every other control; use the `wait!` macro in `system_controls.rs` for async calls.
- The version is kept in `package.json`, `Cargo.toml` (`[workspace.package]`) and `src-tauri/tauri.conf.json`. Pushing a
  `vX.Y.Z` tag builds a draft release.
