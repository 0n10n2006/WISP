r"""End-to-end check of the lyrics visualizer in the real Wisp app (debug build + Vite dev server), against a scripted
media session (tests/fakeplayer.ps1: no audio, a test title and timeline).

    cd src-tauri && TAURI_CONFIG='{"identifier":"app.wisp.e2e"}' CARGO_TARGET_DIR=../target/e2e cargo build -p wisp
    python -I tests/visualizer_e2e.py <path to stanza-overlay.exe (packaged folder)>

Elevated (an administrator shell, CI) WebView2 ignores the DevTools port this test passes through the environment: then
build it in, by adding "additionalBrowserArgs": "--remote-debugging-port=9333" to the island window in TAURI_CONFIG
(stanza-windows' wisp-bundle workflow does).

Or against a release build with the visualizer bundled (scripts/build-with-visualizer.ps1 plus
--config '{"identifier":"app.wisp.e2e"}', in its own CARGO_TARGET_DIR): no Vite, no WISP_VISUALIZER_EXE, and the
overlay must be the one in Wisp's visualizer\ folder.

    python -I tests/visualizer_e2e.py --bundled <path to that wisp.exe>

The build uses its own identifier, so the test has its own data folder, WebView profile and single-instance lock and
never touches your Wisp settings or history (and can run while your Wisp does). Shared by name with your Wisp: the API
keys in Credential Manager (read only if something asks a model; the test never does), and the notification
registration (HKCU AppUserModelId\app.wisp.desktop, which Wisp rewrites at every start: the test puts it back).
What it does, through the real user flow inside that Wisp's own page (tests/cdp.mjs, WebView2's DevTools protocol on a
localhost port that only this test's Wisp has): type "lyrics" + Enter in the command bar to open the visualizer,
"close lyrics" + Enter to close it; Enter is pressed only if the top result is that command. No keystroke or click is
sent to the desktop. It checks the overlay is Wisp's child, the timeline the overlay gets (position, pause, resume,
seek, track change, in order), closing, the overlay ending by itself, quitting Wisp, and a Wisp crash (no orphan).
Only processes it started are ended. Lyrics come from NetEase/LRCLIB, or Stanza's cache after the first run.
Needs: that build, node_modules installed, Node 22+ (built-in WebSocket), ports 1420 and 9333 free. No screenshots.
"""
import atexit, ctypes, ctypes.wintypes as W, glob, json, os, re, socket, subprocess, sys, time, winreg

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUNDLED = sys.argv[1] == "--bundled"
if BUNDLED:
    WISP = os.path.abspath(sys.argv[2])
    OVERLAY = os.path.join(os.path.dirname(WISP), "visualizer", "stanza-overlay.exe")
else:
    OVERLAY = os.path.abspath(sys.argv[1])
    WISP = os.path.join(ROOT, "target", "e2e", "debug", "wisp.exe")
IDENT = "app.wisp.e2e"
CDP_PORT = 9333
NO_WINDOW = 0x08000000  # helpers must not open console windows
u32 = ctypes.WinDLL("user32", use_last_error=True)
u32.FindWindowW.restype = W.HWND
u32.IsWindowVisible.argtypes = [W.HWND]

results, procs, overlays = {}, [], set()
def check(name, ok, detail=""):
    results[name] = bool(ok)
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}", flush=True)
def abort(msg):
    print(f"[ABORT] {msg}", flush=True)
    sys.exit(3)
# Wisp registers its notification icon at every start; the test build would leave it pointing at its own folder.
TOAST_KEY = r"Software\Classes\AppUserModelId\app.wisp.desktop"
def read_toast():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, TOAST_KEY) as k: return winreg.QueryValueEx(k, "IconUri")[0]
    except OSError: return None
toast_before = read_toast()
def cleanup():  # only what this test started: its processes' trees and the overlays its Wisp started
    for p in procs:
        if p.poll() is None:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
    alive = {pid for pid, _ in processes("stanza-overlay.exe")}
    for pid in overlays & alive:
        subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
    if toast_before is not None and read_toast() != toast_before:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, TOAST_KEY, 0, winreg.KEY_SET_VALUE) as k:
            winreg.SetValueEx(k, "IconUri", 0, winreg.REG_SZ, toast_before)
atexit.register(cleanup)

def processes(name):
    out = subprocess.run(["powershell", "-NoProfile", "-Command",
                          f"Get-CimInstance Win32_Process -Filter \"Name='{name}'\" | ForEach-Object {{ \"$($_.ProcessId) $($_.ParentProcessId)\" }}"],
                         capture_output=True, text=True, creationflags=NO_WINDOW).stdout.split()
    return [(int(out[i]), int(out[i + 1])) for i in range(0, len(out), 2)]
def children(wisp):
    pids = [pid for pid, parent in processes("stanza-overlay.exe") if parent == wisp.pid]
    overlays.update(pids)
    return pids
def wait(sec, f):
    end = time.time() + sec
    while time.time() < end:
        if f(): return True
        time.sleep(0.2)
    return f()
def port_open(port):
    try: socket.create_connection(("localhost", port), 0.5).close(); return True
    except OSError: return False

def cdp(*args):
    out = subprocess.run(["node", os.path.join(ROOT, "tests", "cdp.mjs"), str(CDP_PORT), *args],
                         capture_output=True, text=True, creationflags=NO_WINDOW, timeout=120, encoding="utf-8", errors="replace")
    if out.returncode:
        why = [l for l in out.stderr.splitlines() if re.match(r"\w*Error: ", l)] or [out.stderr.strip()[-300:]]
        abort(f"driving Wisp's page failed: {why[0]}; Wisp processes: {processes('wisp.exe')}, page processes: {len(processes('msedgewebview2.exe'))}")
    print(f"[INFO] {out.stdout.strip()}", flush=True)
def bar_command(text, expect):
    """Types `text` into Wisp's command bar and presses Enter (only if the top result matches `expect`)."""
    cdp("bar", expect, text)

def log_path():
    return os.path.expandvars(rf"%LOCALAPPDATA%\{IDENT}\logs\visualizer.log")
def log_text():
    try: return open(log_path(), encoding="utf-8", errors="replace").read()
    except OSError: return ""
def dump_log(title):
    print(f"--- overlay log, {title}")
    for line in log_text().splitlines():
        if re.search(r"now playing|lyrics:|sync:|nothing playing|embedded|feed:|summary", line): print("  " + line[24:])

def exe_of(pid):
    out = subprocess.run(["powershell", "-NoProfile", "-Command", f"(Get-Process -Id {pid}).Path"],
                         capture_output=True, text=True, creationflags=NO_WINDOW).stdout.strip()
    return os.path.normcase(out)

if not os.path.isfile(WISP): abort(f"build the test app first (see the top of this file): {WISP} is missing")
if BUNDLED and not os.path.isfile(OVERLAY): abort(f"no bundled overlay next to that Wisp: {OVERLAY} is missing")
DEV = not BUNDLED  # a debug build loads its UI from Vite
for port in ((1420, CDP_PORT) if DEV else (CDP_PORT,)):
    if port_open(port): abort(f"port {port} is in use: something else would answer for the test's Wisp")
if processes("stanza-overlay.exe"): abort("a Stanza overlay is already running (single instance): close it first")
if os.path.exists(log_path()): os.remove(log_path())
# The test's own settings (its own identifier): start from defaults, so nothing is remembered from a previous run.
SETTINGS = os.path.expandvars(rf"%APPDATA%\{IDENT}\settings.json")
if os.path.exists(SETTINGS): os.remove(SETTINGS)

env = dict(os.environ, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={CDP_PORT}")
env.pop("WISP_VISUALIZER_EXE", None)
if not BUNDLED: env["WISP_VISUALIZER_EXE"] = OVERLAY
if DEV:
    vite = subprocess.Popen("npm run dev", cwd=ROOT, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
    procs.append(vite)
    if not wait(60, lambda: port_open(1420)): abort("Vite did not start on port 1420")

# The scripted player (times from its start): song A from 60 s; pause at 34 s; resume at 42 s; seek to 150 s at 48 s;
# song B from 30 s at 58 s; stop at 74 s.
schedule = [
    {"title": "Bohemian Rhapsody", "artist": "Queen", "duration": 354, "position": 60, "playing": True, "hold": 34},
    {"playing": False, "hold": 8},
    {"playing": True, "hold": 6},
    {"position": 150, "playing": True, "hold": 10},
    {"title": "Imagine", "artist": "John Lennon", "duration": 183, "position": 30, "playing": True, "hold": 16},
    {"playing": False, "hold": 2},
]
sched = os.path.join(os.environ["TEMP"], "wisp-visualizer-schedule.json")
json.dump(schedule, open(sched, "w"))
def start_wisp():
    w = subprocess.Popen([WISP], cwd=ROOT, env=env)
    procs.append(w)
    time.sleep(8)  # startup, UI ready
    return w
wisp = start_wisp()
cdp("ready")
check("Wisp alone starts no visualizer", not processes("stanza-overlay.exe"))
player = subprocess.Popen(["powershell", "-NoProfile", "-File", os.path.join(ROOT, "tests", "fakeplayer.ps1"), "-Schedule", sched],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
procs.append(player)
time.sleep(4)  # PowerShell starts, and the song has been playing for a moment

bar_command("lyrics", "lyrics visualizer")
check("\"lyrics\" opens the visualizer as Wisp's child", wait(8, lambda: children(wisp)), str(children(wisp)))
first = set(children(wisp))
check("it runs the overlay " + ("bundled in Wisp's visualizer folder" if BUNDLED else "WISP_VISUALIZER_EXE names"),
      first and all(exe_of(pid) == os.path.normcase(OVERLAY) for pid in first), str([exe_of(pid) for pid in first]))
check("its overlay window is shown", wait(5, lambda: u32.IsWindowVisible(u32.FindWindowW("StanzaWindowsOverlay", None))))
check("lyrics found for the playing track", wait(25, lambda: re.search(r"lyrics: \d+ words .* for Bohemian Rhapsody", log_text())))
check("lyrics found for the next track", wait(70, lambda: re.search(r"lyrics: \d+ words .* for Imagine", log_text())))
log = log_text()
print("[INFO] lyrics came from", "Stanza's cache" if "cache hit" in log else "the network", flush=True)

# The timeline the overlay saw, in order: (position, state) of each re-anchor, and where song B starts.
syncs = [(m.start(), float(m.group(1)), m.group(2)) for m in re.finditer(r"sync: (\d+\.\d) s, (playing|paused)", log)]
b_at = log.find("John Lennon")
a_syncs = [(p, st) for at, p, st in syncs if b_at < 0 or at < b_at]
b_syncs = [(p, st) for at, p, st in syncs if b_at >= 0 and at > b_at]
check("position on opening is where the player is (60 s + time since)", a_syncs and a_syncs[0][1] == "playing" and 60 <= a_syncs[0][0] <= 80, str(a_syncs[:1]))
paused = next((k for k, (p, st) in enumerate(a_syncs) if st == "paused"), None)
check("pause reaches the overlay, at the paused position", paused is not None and 88 <= a_syncs[paused][0] <= 100, str(a_syncs))
resumed = a_syncs[paused + 1] if paused is not None and paused + 1 < len(a_syncs) else None
check("resume reaches it, from where it paused (time stood still)",
      resumed and resumed[1] == "playing" and abs(resumed[0] - a_syncs[paused][0]) <= 2, str(resumed))
check("seek to 150 s reaches it", any(st == "playing" and 150 <= p <= 153 for p, st in a_syncs[(paused or 0) + 1:]))
check("track change reaches it, at the new song's position", b_syncs and b_syncs[0][1] == "playing" and 30 <= b_syncs[0][0] <= 33, str(b_syncs[:1]))

bar_command("close lyrics", "close the lyrics visualizer")
check("\"close lyrics\" ends the overlay process", wait(6, lambda: not processes("stanza-overlay.exe")))
check("no overlay window left", not u32.FindWindowW("StanzaWindowsOverlay", None))
log = log_text()
check("the overlay quit cleanly (stdin closed, exit code 0)", "feed: stdin closed, quitting" in log and "summary: exit code 0" in log)
check("Wisp is still running after closing it", wisp.poll() is None)
dump_log("first session")

bar_command("lyrics", "lyrics visualizer")
check("reopens: a new overlay, Wisp's child", wait(8, lambda: set(children(wisp)) - first), str(children(wisp)))
second = set(children(wisp))
time.sleep(11)  # past the window in which an exit counts as a failure to start (no error notification)
for pid in second: subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)  # it ends by itself
time.sleep(2)
bar_command("lyrics", "lyrics visualizer")
check("after the overlay ended by itself, opening starts a new one", wait(8, lambda: set(children(wisp)) - first - second), str(children(wisp)))

cdp("invoke", "quit_app")
check("quitting Wisp closes the visualizer", wait(10, lambda: wisp.poll() is not None and not processes("stanza-overlay.exe")))
check("which quit cleanly", "summary: exit code 0" in log_text())

wisp = start_wisp()  # it was open when Wisp quit: it is remembered
check("Wisp opens it again by itself at the next start (remembered)", wait(8, lambda: children(wisp)), str(children(wisp)))
subprocess.run(["taskkill", "/F", "/PID", str(wisp.pid)], capture_output=True)  # Wisp crashes
check("killing Wisp takes the overlay with it (no orphan)", wait(8, lambda: not processes("stanza-overlay.exe")))
check("no overlay window left after the crash", not u32.FindWindowW("StanzaWindowsOverlay", None))

print(f"SUMMARY: {sum(results.values())}/{len(results)} passed")
sys.exit(0 if all(results.values()) else 1)
