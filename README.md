# Wisp

A small, quick AI companion for Windows 11 that stays out of your way. Wisp rests as a thin glow at the top
of the screen. Hover it for a peek, click it (or press `Ctrl+Alt+Space`) for a command bar that answers
questions, opens apps, runs quick commands and shows a dashboard. It folds away when you click elsewhere and
hides while a fullscreen app is in front.

> **Project WISP** is the repository codename. The product is called **Wisp**.

- **Your key, your data.** Wisp calls the Google Gemini API with your own API key, stored in Windows
  Credential Manager. Settings, history, reminders, memory and clipboard history stay on your PC.
- **Honest about limits.** Free-tier quota and rate limits are shown plainly. Wisp never promises unlimited use.
- **No hidden capture.** Screen, microphone and clipboard are read only when you ask, and only sent after you
  confirm. Clipboard history is off until you turn it on.
- **Quiet.** Wisp answers in text. It never talks back.

See [`docs/PRD.md`](docs/PRD.md) for the product spec, [`docs/PRD_TRACEABILITY.md`](docs/PRD_TRACEABILITY.md)
for how each requirement (and each Hitodama-style feature) is met, [`docs/SECURITY.md`](docs/SECURITY.md) for
the security model, and [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) for testing.

## Status

| Milestone                                                                                | State |
| ---------------------------------------------------------------------------------------- | ----- |
| v0.1: PRD v1.1 complete (island, Gemini, Select to Ask, dictation, voice…)               | ✅    |
| v0.2 "Notch": new brand and installer art                                                | ✅    |
| v0.2: notch (sliver/peek/bar), command bar, fullscreen auto-hide, tuck                   | ✅    |
| v0.2: dashboard (Today, Controls, Stats, Clipboard, Apps, Agents, …)                     | ✅    |
| v0.2: hold-to-talk, circle to ask, dictation clean-up, Show me                           | ✅    |
| v0.2: web answers with sources, fast mode, personality, agents                           | ✅    |
| Text-to-speech removed                                                                   | ✅    |
| v0.2.2: game-safe, app-aware, hands-free voice, deeper customisation                     | ✅    |
| v0.2.3: security hardening (see docs/SECURITY.md)                                        | ✅    |
| v0.2.4: notch opens again; real end-to-end UI test in CI                                 | ✅    |
| v0.2.5: seamless screen select, notch on/off, custom hold keys, clear history on exit    | ✅    |
| v0.2.6: Google Lens and one-click actions on circled areas, fold on leave, floating ball |
| v0.2.8: Windows control centre, folder wallpapers, instant voice, delayed actions        | ✅    |
| v0.2.7: free-model routing (Gemini → Gemma → OpenRouter)                                 | ✅    | ✅  |
| v0.2.9: offline Whisper voice, fewer prompts, no keyboard hook, findable in Start search | ✅    |
| v0.2.10: notifications with Wisp's logo, reminders pop down from the notch, UI polish    | ✅    |
| v0.2.11–12: voice with Windows' own speech recognition, no pop-up                        | ✅    |
| v0.2.13: instant file search, quick PC answers, instant app list                         | ✅    |
| v0.2.14: tags, tabs and history, calculator, programs, web shortcuts, file preview       | ✅    |
| v0.2.15: voice that stops when you do, hold-to-talk, clear listening states              | ✅    |
| v0.2.16: held voice keys no longer drop questions or turn dictation into shortcuts       | ✅    |
| v0.2.17: review fixes: slow taps, questions not hijacked, faster history and file index  | ✅    |
| v0.2.18: Automatic model choice that follows Google's newest Gemini Flash                | ✅    |
| v0.2.19: speed build, ~40 bug fixes from review (voice, bar, calc, settings, security)   | ✅    |

What's left is the manual Windows 11 smoke test in `docs/TEST_PLAN.md`.

## Try it

### Option A: Windows installer from CI (easiest)

1. Open the repository's **Actions** tab, pick the latest green **CI** run, and download the
   `wisp-windows-installer` artifact.
2. Unzip it and run `Wisp_x.y.z_x64-setup.exe`. No admin rights are needed.
3. Wisp opens its setup screen. Paste a Gemini API key from
   [Google AI Studio](https://aistudio.google.com/apikey) and pick a model.

Until the free SignPath code signing is set up (see `docs/SIGNING.md`), the installer is unsigned and Windows
SmartScreen may warn you. Choose _More info → Run anyway_. After installing, type **wisp** in Start to open it.

### Option B: browser preview (any OS, no key needed)

```bash
npm install
npm run dev
# open http://localhost:1420/                  (the notch, with a simulated desktop)
#      http://localhost:1420/?window=settings  (settings & onboarding)
```

The preview uses a simulated host, so nothing leaves your machine. Buttons under the notch simulate the
shortcuts, hold-to-talk and clicking elsewhere. Type `/quota`, `/rate`, `/offline` or `/slow` into a question
to see error states.

### Option C: run the desktop app from source (Windows)

Prerequisites: [Rust](https://rustup.rs), Node.js 22+, and the
[Tauri Windows prerequisites](https://tauri.app/start/prerequisites/) (WebView2 is preinstalled on Windows 11;
you need the MSVC build tools).

```bash
npm install
npm run tauri dev      # run with hot reload
npm run tauri build    # produce installers in target/release/bundle/
```

## The notch

| State  | What you see                                                                              |
| ------ | ----------------------------------------------------------------------------------------- |
| Sliver | A 120 px glow at the top of the screen your cursor is on. A focus timer fills it.         |
| Peek   | Hover: time and date, or what's live — listening, thinking, focus countdown, now playing. |
| Bar    | Click or `Ctrl+Alt+Space`: the command bar, sized to its content, with the dashboard.     |
| Hidden | In games, over fullscreen apps and presentations, over apps you exclude, or when tucked.  |

The bar folds back to the sliver when you press `Esc` (wherever focus is) or the same shortcut that opened it,
when you click elsewhere, and a moment after the mouse leaves it (both can be turned off). It never folds on its
own while you're typing, an answer is streaming, you're recording, or something is waiting for your
confirmation; `Esc` during an answer stops it first.

**Floating ball:** prefer something out of the way? **Settings → Notch & personality → Where Wisp lives →
Floating ball** rests Wisp as a small ball in the corner you pick (above the taskbar). Hovering it peeks and
clicking opens the bar out of that corner. To hide Wisp entirely, turn off **Show the notch** in General (or
untick it in the tray); shortcuts keep working.

### Never in the way

Wisp knows which window is in front and reacts the moment it changes (a Windows event hook, not polling):

- **Games:** detected from Windows' own state (fullscreen DirectX, game mode, "busy"), common engines (Unity,
  Unreal, SDL, GLFW) and game folders (Steam, Epic, Xbox, Riot, GOG, Ubisoft, EA, Battle.net, Rockstar, itch).
  While a game is in front Wisp hides, closes the bar if it was open, pauses hold-to-talk, and releases its
  global shortcuts so no key press is ever stolen (unless you opt in under **Settings → Games & focus**).
- **Fullscreen and presentations:** hidden while a video, slideshow or anything fullscreen covers its monitor.
- **Your list:** add apps (e.g. `obs64`, `photoshop`) Wisp should never appear over, fullscreen or not; pick
  them from what's open right now.
- **Multi-monitor aware:** a game on another screen doesn't hide the notch on yours.

## Command bar

Type anything:

- **A question** — Enter asks Gemini. `Tab` toggles **Web** (Google Search grounding, with numbered source
  chips). `Shift+Enter` asks with **Think** (slower, more careful). Fast mode is on by default.
- **An app or game** — fuzzy search over Start-menu apps, Steam games and Windows settings pages
  (`spo` → Spotify, `vsc` → Visual Studio Code). Starred and recent apps rank first. If the app is already
  open, **Switch to** it comes first; `switch to <app or window title>` jumps straight there.
- **A file or folder** — Wisp keeps an index of the names of the files in your folders, so `resu` shows
  `Resume.pdf` instantly. Enter opens it, `Ctrl+Enter` shows it in Explorer. `open my budget`,
  `open downloads` and `find invoice` work too (also by voice). See [Instant file search](#instant-file-search).
- **A sum or conversion** — `12*7`, `12% of 80`, `5 km in miles`, `72f to c`, `30 usd to eur` (rates from the
  European Central Bank, fetched at most twice a day). Enter copies the answer.
- **A browser tab or page** — open tabs, bookmarks and history from Chrome, Edge, Brave, Vivaldi, Opera and
  Firefox. Enter switches to the tab or opens the page.
- **A running program** — `p: chrome` shows memory and CPU; Enter switches to it, `Ctrl+Enter` ends it
  (asks first; Windows' own processes are never ended).
- **A web search** — `g cats`, `yt lofi`, `wiki rust`, `maps cafe`, `gh tauri`… (edit them in
  **Settings → Search**).
- **A question about this PC** — `battery`, `disk space`, `my ip`, `memory`, `cpu`, `uptime` are answered on
  this PC instantly, without Gemini.
- **A command** — `timer 25`, `stop timer`, `remind me to stretch in 20 min`, `volume 30`, `mute`, `next`,
  `dark mode`, `wifi off`, `bluetooth on`, `lock`, `sleep`, `restart`, `shutdown`, `cancel shutdown`,
  `show me the save button`, `research <topic>`, `replica`, `select`, `dictate`, `tuck`, `stats`, `apps`, …

Sleep, restart and shut down always ask first; restart and shut down wait 10 seconds and can be cancelled.

## Dashboard

| Tab       | What it does                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------ |
| Today     | Clock, this week, reminders (once, daily, weekdays, weekly), focus timer ring, 5-day weather.    |
| Controls  | Volume and mute, now playing with play/pause/next/previous, Wi-Fi, Bluetooth, Windows dark mode. |
| Stats     | CPU and per-core load, memory, disks, network speed, heaviest apps, on-demand speed test.        |
| Clipboard | Opt-in history of your last 100 copies (text and links): search, pin, copy again, ask about it.  |
| Apps      | Starred, recent, Steam games, apps and Windows settings pages. Star with one click.              |
| Agents    | Background jobs: a web-researched Markdown brief, or an HTML replica of the current screen.      |
| Wallpaper | Pick an image to set as the desktop background; switch between recent ones.                      |
| Power     | Lock, sleep, restart, shut down (confirmed), cancel a pending shut down, tuck or quit Wisp.      |

Weather uses [Open-Meteo](https://open-meteo.com) (no account; only the place you choose is sent). The speed
test downloads from `speed.cloudflare.com` only when you press the button. Agent results are saved to
`Documents\Wisp`.

## Shortcuts

| Action                               | Default          |
| ------------------------------------ | ---------------- |
| Open the command bar                 | `Ctrl+Alt+Space` |
| Circle (or box) an area to ask about | `Ctrl+Shift+S`   |
| Dictation (press to start/stop)      | `Ctrl+Shift+D`   |
| Clipboard history / help             | `Ctrl+Shift+C`   |
| Ask by voice (press to start/stop)   | `Ctrl+Alt+V`     |
| Tuck Wisp away / bring it back       | `Ctrl+Alt+H`     |
| **Tap** to dictate into any app      | `Ctrl+Win`       |
| **Tap** to ask by voice              | `Win+Alt`        |

Change them in **Settings → Shortcuts** (or type `shortcuts` in the bar): click a shortcut and press the new
keys; Wisp's own shortcuts pause while you do. The voice keys can be any two of Ctrl, Alt, Shift and Win (or
off), also in **Settings → Shortcuts**; turn them off in **Settings → Voice & dictation**. They're read through
Raw Input, which only looks at modifier keys and never blocks or records typing. If you press any other key
with them, they act as normal Windows shortcuts (e.g. `Ctrl+Win+D`).

## Circle to ask and Show me

Press `Ctrl+Shift+S` (or the lasso button). Wisp hides and freezes your screens. **Circle** what you want to ask
about (or switch to **Box**, `R`/`L`), press Enter for the whole screen, or Esc to cancel. Everything outside the
circle is dimmed in the image. The area is attached to your next question and is sent only when you press
**Send**, or pick a one-click action:

- **Answer it**: answers the question or problem shown (with sources if Web is on).
- **Explain**, **Search the web** (Google Search through Gemini, with sources), **Copy text** (reads the text
  and puts it on your clipboard).
- **Google Lens**: reverse image search. Only the circled area is uploaded to Google Lens and the results open
  in your browser. If that ever fails, the image is put on your clipboard and Lens opens for you to paste it.

**Show me**: type `where is …` or `show me …` and Wisp takes one screenshot of the current screen, asks Gemini
where that is, and rings it with a label for a few seconds (the overlay is click-through).

## Voice and dictation

Wisp listens with Windows' built-in speech recognition, with no pop-up: what you say shows in the notch as
you speak, and listening stops by itself a moment after you pause (or tap the keys again). There's nothing
to download; Wisp never records audio itself.

- **Hold to talk:** hold the voice keys while you speak and let go when you're done; or tap them once and
  Wisp stops when you pause (tap again to stop sooner). The notch says "Listening… start talking", its bars
  move while it hears you, and it shows "Got it" when it's done, with a soft sound at start and end.
- **Dictate:** `Ctrl+Win` (or `Ctrl+Shift+D`, or the mic button): each phrase is typed into the app you're in
  as soon as it's recognised.
- **Ask by voice:** `Win+Alt` (or `Ctrl+Alt+V`, or the talk button): the words fill Wisp's bar and
  the question is asked when you pause. Type to edit instead. Spoken commands like "timer 25" or "night light
  on" run instantly.

Recognition uses Microsoft's speech service: turn on **Settings → Privacy & security → Speech → Online speech
recognition** (**Settings → Voice & dictation** has a button). The language follows Windows' speech language.

## Search tags and previews

Start with a tag to search one thing only: `f:` files, `a:` apps, `w:` windows, `t:` tabs, `h:` history and
bookmarks, `p:` programs, `=` calculator (or type `tabs`, `files`, `history`… and press Tab). The tag shows as
a chip; Backspace removes it. Selecting a file shows a preview beside the results: Windows' own thumbnail for
pictures, PDFs, documents and videos, the first lines of text files, or what's in a folder. Typos are
forgiven (`spotfy`, `resmue`).

## Instant file search

Wisp indexes the **names and places** (not contents) of the files in Desktop, Documents, Downloads, Pictures,
Music, Videos and OneDrive once, in the background at low priority, then keeps the index up to date as files
change. Lookups take a few milliseconds even with hundreds of thousands of files. Add more folders (say, a
projects drive) or turn it off in **Settings → Search**. Programs, scripts and shortcuts are never listed or
opened, hidden folders and things like `node_modules` and `AppData` are skipped, and file names never leave
your PC unless Gemini looks for a file for you (it then sees the names of up to 8 matches). Ask "find my
budget spreadsheet and open it" and Gemini uses the same index.

The app list is saved too, so the launcher is ready the moment Wisp starts and is refreshed quietly in the
background.

## Knows your PC

With **app awareness** on (default; **Settings → Privacy**), each question includes the name of the app you're
in, your open apps and your installed apps, so you can ask "what's using my screen?", "open Steam" or "switch
to Spotify". Only names are sent, never window contents; window titles only if you allow them. Opening an app
runs straight away when you ask for it.

## Actions, reminders, memory, clipboard

- **Actions:** Ask things like "open notepad" or "remind me to stretch at 3pm". Wisp can open allowlisted apps
  (**Settings → Actions**), open http(s) links, copy text, create reminders, change Windows settings and
  remember things. What you ask for directly just happens. Wisp asks first only when it's risky: opening a
  link, anything set for more than an hour ahead, or a request that involves your screen, clipboard, a web
  search or window titles (they can carry instructions you didn't write). Choose **Always** under
  **Settings → Actions → When to ask** to approve everything. Everything is logged in **History**. Wisp has no
  shell or script access.
- **Reminders:** In **Today**, **Settings → Reminders**, the bar (`remind me to … in 10 min`) or by asking.
  They work offline, can repeat, show a Windows notification when due, and can be snoozed from the bar.
- **Memory:** Short notes in **Settings → Memory** that personalise answers. The memory button in the bar
  turns them off for one conversation.
- **Clipboard help:** The chips under the bar summarise, rewrite or explain the text you copied, suggested by
  the app you came from (code, browser, Office, chat). The clipboard is read only when you tap one.

## Personality

**Settings → Notch & personality**: tone (Concise, Friendly, Professional), custom instructions sent with each
question (e.g. "Use British spelling"), an accent colour (Cyan, Lavender, Ember, Mint or any colour you
pick), whether Wisp is a notch (left, centre, right) or a floating ball (any corner), how the notch looks at rest
(glow, subtle, invisible), whether clicking elsewhere or moving the mouse away folds the bar, and which dashboard
tabs show in what order.

## Control centre and Windows settings

The **Controls** tab is a control centre of one-tap buttons: Wi-Fi, Bluetooth, dark mode, night light, Do Not
Disturb, microphone mute, power mode (efficiency → balanced → performance), transparency, taskbar auto-hide,
desktop icons, next wallpaper, circle to ask and lock. Below them: volume and brightness sliders, sound output
(speakers ↔ headphones), now playing, and Appearance (accent colour or "match wallpaper", taskbar icons left or
centre, accent on Start & taskbar, recent items in Start, dark apps / dark taskbar separately).

Type it in the bar instead: `night light on`, `dnd`, `taskbar left`, `hide taskbar`, `brightness 40`,
`best performance`, `use headphones`, `mute mic`, `accent blue`, `hide desktop icons`, `next wallpaper`,
`shuffle wallpaper`. Or just ask ("move the taskbar to the left").

**Wallpapers:** add folders (e.g. Pictures\\Wallpapers) on the Wallpaper tab and flip through them in a
carousel: click one to set it, or use Next and Shuffle (also on the control centre and in the bar).

**Later:** "open Chrome in 20 seconds", "switch to Spotify in 5 minutes", "turn on night light in an hour":
it runs then (anything more than an hour away asks first). Waiting actions show on the Today tab with a cancel button.

## Lyrics visualizer

Synced lyrics for whatever is playing, drawn over your desktop in the Constellation style of
[Stanza](https://github.com/Rayhanson-Git/stanza): the words light up as they're sung. Clicks go straight through
it, and it steps aside for fullscreen apps and games.

- **Open and close:** Settings → General → **Lyrics visualizer**, Controls → Now playing → **Show lyrics visualizer**,
  the tray menu's **Lyrics visualizer**, or type `lyrics` / `close lyrics` in the bar. If it's on when Wisp quits,
  it opens again the next time Wisp starts.
- **Never in the way:** the lyrics stay below Wisp's notch and open bar, and above other programs' windows.
- **Follows Wisp's now playing:** the track, pause and resume, seeking and the next song. It shows nothing when
  the player doesn't report a position (some browser tabs) or no lyrics are found, and fades the lyrics out 5 s after
  playback stops.
- **Your data:** while it's open, the title and artist of the playing song are looked up at music.163.com (NetEase)
  and lrclib.net, as Stanza does. Found lyrics are cached in `%LOCALAPPDATA%\Temp\Stanza\Lyrics`. Nothing is
  looked up while it's closed.
- **Install:** it's a separate program, the Stanza overlay for Windows (`stanza-windows`, built with its
  `package.ps1`). An installer built with it bundled installs it to `visualizer\` next to `wisp.exe`:

  ```powershell
  powershell -NoProfile -File scripts\build-with-visualizer.ps1 -Overlay <stanza-windows>\dist\stanza-overlay
  ```

  It copies the package to `src-tauri\visualizer\` (git-ignored) and builds with
  `src-tauri\tauri.visualizer.conf.json`; plain `npm run tauri build` and CI build Wisp without it.
  Otherwise choose its `stanza-overlay.exe` in Settings → General → Lyrics visualizer (**Use the bundled one** goes
  back). For development, `WISP_VISUALIZER_EXE` overrides both. Without one, opening it says it isn't installed;
  nothing else changes.

- It runs as Wisp's child process only while open, and closes with Wisp (also if Wisp crashes).
  Its log is `visualizer.log` in Wisp's log folder.

## Free models and routing

Google's free tier gives its best Flash models only a few requests a day. Wisp makes the most of it by
picking a model per job and switching when one runs out (**Settings → Model → Free models**).

The model is **Automatic** by default: Wisp asks Google which models your key can use and picks the newest
stable Gemini Flash (and the newest Flash-Lite and Gemma behind it), so new Gemini releases are used as soon
as your key has them and retired ones are dropped by themselves. You can still pick a specific model.

| Job                                                     | Tried in this order                                            |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| Questions and desktop actions                           | Your chosen model → Flash → Flash-Lite → Gemma → OpenRouter    |
| Simple jobs (clipboard help, rewrites, quick questions) | OpenRouter (if added) → Flash-Lite → Gemma → your chosen model |
| Circled areas, screenshots, Show me                     | Your chosen model → Flash → Flash-Lite → Gemma                 |
| Voice and dictation                                     | Your chosen model → Flash → Flash-Lite                         |
| Web answers and research                                | Gemini models that can search, then answered without search    |

- Gemini, Flash-Lite and Gemma all use **your one Gemini key**. Gemma can't run desktop actions or search;
  Wisp says so under the answer when that happens.
- A model that hits its daily limit rests until midnight Pacific time (Gemini's reset) and isn't asked
  again until then; a per-minute limit rests it for about a minute. Settings shows today's requests per model.
- **OpenRouter (optional):** add a free key from [openrouter.ai/keys](https://openrouter.ai/keys) and Wisp
  uses its free models for simple jobs and as a last resort. Free OpenRouter models allow 50 requests a day
  (1,000 after a one-time $10 top-up) and may log prompts. OpenRouter only ever gets text: never screenshots
  or audio. Its key is stored in Windows Credential Manager like the Gemini key.
- Under an answer, "Answered by …" shows when a model other than your chosen one replied.

## Gemini, quotas and your data

- You need your own Gemini API key. Free-tier models, quotas (requests per minute/day) and data-use terms are
  set by Google and **change over time**. Check the current
  [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) and
  [billing & data use](https://ai.google.dev/gemini-api/docs/billing).
- On the free tier, Google may use prompts and responses to improve its products. Don't send sensitive
  information, or use a paid key.
- What's sent: your prompt, recent turns of the current conversation, your custom instructions, and anything
  you explicitly attach (screen area, clipboard text, dictated audio, a Show-me or replica screenshot). Web
  answers and research briefs use Google Search through Gemini.
- What's not sent: settings, reminders, history, clipboard history, your API key (except as the auth header).
- Deleting data in Wisp removes it from your PC only. It doesn't delete anything Google already received.

## Troubleshooting

| Problem                    | Fix                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| "API key rejected"         | Create a new key in AI Studio and paste it in **Settings → Model → Replace key**.                                |
| "Model unavailable"        | Your key can't use that model. Pick another in **Settings → Model**.                                             |
| "Quota used up"            | Every free model is used up: wait for the reset (midnight Pacific), add an OpenRouter key, or enable billing.    |
| "Slow down a moment"       | Per-minute limit hit. Wait a few seconds and press **Try again**.                                                |
| Shortcut doesn't work      | Another app may own it. See the warning in **Settings → Shortcuts** and choose another.                          |
| The notch is gone          | It's tucked or a fullscreen app is in front. Press `Ctrl+Alt+H` or use the tray icon.                            |
| Voice keys do nothing      | Check **Settings → Voice & dictation** and **Settings → Shortcuts**.                                             |
| "Wisp closed unexpectedly" | A redacted crash report is in `%APPDATA%\app.wisp.desktop\logs`. Attach it to an issue.                          |
| Something doesn't react    | **Settings → Data → Preview diagnostics** lists recent errors (also in `logs\errors.log`, kept on this PC only). |
| Voice typing unavailable   | Windows Settings → Time & language → Speech → turn on Online speech recognition; allow microphone access.        |

## Known limitations

- Windows 11 x64 is the only supported platform.
- Installers are code-signed only once SignPath signing is set up (`docs/SIGNING.md`).
- Wi-Fi/Bluetooth toggles need Windows' radio access; some managed PCs block them.
- Insert uses the clipboard. If your clipboard held an image, it isn't restored after inserting.
- The clipboard history records text and links only.
- The lyrics visualizer covers the primary monitor only and follows the player Windows shows as current (when two
  apps play, it follows Windows' choice). Release builds from CI don't bundle it (see Lyrics visualizer → Install).

## Development

```
src/                  React UI (island, settings, overlays)
  services/host.ts    The UI ↔ host boundary (Tauri or browser mock)
  state/              zustand stores (conversation, settings, orb state)
  theme/              design tokens + styles (dark default, light, high contrast)
crates/wisp-core/     Platform-independent Rust: Gemini client, settings, shortcuts, tool validation, redaction
src-tauri/            Thin Tauri 2 shell: windows, tray, global shortcuts, credential storage, commands
tests/                vitest unit/integration + Playwright smoke tests
docs/                 PRD, security model, test plan
```

Useful commands:

```bash
npm run check                 # eslint + tsc + prettier + vitest
cargo test --workspace        # Rust unit + mocked-Gemini integration tests
cargo clippy --workspace --all-targets -- -D warnings
npm run test:e2e              # Playwright against the browser preview
```

On Linux you can compile and test the Tauri shell after installing `libwebkit2gtk-4.1-dev`,
`libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `libpipewire-0.3-dev`, `libgbm-dev`, `libxcb1-dev`, `libxrandr-dev`, `libegl-dev`, `libdbus-1-dev` and `clang`. Windows is the only supported runtime target.

## Self-test

`wisp.exe --self-test` starts Wisp normally and checks setup time, the UI, the database, the credential vault and
the shortcuts. It writes a JSON report (to the path in `WISP_SELFTEST_OUT`, plus stdout) and exits 0 on pass or 1
on fail. CI runs it against the packaged Windows app and headless on Linux.

## Updates

**Settings → About → Check for updates** looks up the latest release on this repository's GitHub page and offers
to open it. Wisp never checks in the background and never downloads or installs anything by itself.

## Releasing

1. Bump the version in `package.json`, `Cargo.toml` (`[workspace.package]`) and `src-tauri/tauri.conf.json`.
2. Push a tag `vX.Y.Z`. The **Release** workflow tests, builds the NSIS and MSI installers, and creates a draft
   GitHub release.
3. Run the manual smoke test in `docs/TEST_PLAN.md` on Windows 11, then publish the draft.

Rollback: keep the previous release published. Users can reinstall it over the newer one. Settings and data are
forward-compatible within a major version, and the database is copied to `wisp.v<N>.bak` before any schema
migration.

## License

MIT
