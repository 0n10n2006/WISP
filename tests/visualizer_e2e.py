"""End-to-end check of the lyrics visualizer in the real Wisp app (debug build + Vite dev server), against a scripted
media session (tests/fakeplayer.ps1: no audio, a test title and timeline).

    python -I tests/visualizer_e2e.py <path to stanza-overlay.exe (packaged folder)>

What it does, through the real user flow inside Wisp's own page (tests/cdp.mjs, WebView2's DevTools protocol on a
localhost port that only this test's Wisp has): click the notch, type "lyrics" + Enter in the command bar to open the
visualizer, "close lyrics" + Enter to close it. No keystroke or click is sent to the desktop, so nothing can reach
another window. It checks the overlay process is Wisp's child, the overlay log (track, lyrics, pause, seek, track change),
that closing leaves no process or window, and that killing Wisp (a crash) takes the overlay with it. No screenshots.
Needs: target/debug/wisp.exe built, node_modules installed, Node 22+ (built-in WebSocket).
"""
import atexit, ctypes, ctypes.wintypes as W, glob, json, os, re, socket, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OVERLAY = os.path.abspath(sys.argv[1])
WISP = os.path.join(ROOT, "target", "debug", "wisp.exe")
u32 = ctypes.WinDLL("user32", use_last_error=True)
u32.FindWindowW.restype = W.HWND
u32.IsWindowVisible.argtypes = [W.HWND]

results, procs = {}, []
def check(name, ok, detail=""):
    results[name] = bool(ok)
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}", flush=True)
def abort(msg):
    print(f"[ABORT] {msg}", flush=True)
    sys.exit(3)
def cleanup():
    for p in procs:
        if p.poll() is None:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
    subprocess.run(["taskkill", "/F", "/IM", "stanza-overlay.exe"], capture_output=True)
atexit.register(cleanup)

def processes(name):
    out = subprocess.run(["powershell", "-NoProfile", "-Command",
                          f"Get-CimInstance Win32_Process -Filter \"Name='{name}'\" | ForEach-Object {{ \"$($_.ProcessId) $($_.ParentProcessId)\" }}"],
                         capture_output=True, text=True, creationflags=0x08000000).stdout.split()
    return [(int(out[i]), int(out[i + 1])) for i in range(0, len(out), 2)]
def wait(sec, f):
    end = time.time() + sec
    while time.time() < end:
        if f(): return True
        time.sleep(0.2)
    return f()

CDP_PORT = 9333
def bar_command(text):
    """Types `text` into Wisp's command bar and presses Enter, inside Wisp's page only."""
    out = subprocess.run(["node", os.path.join(ROOT, "tests", "cdp.mjs"), str(CDP_PORT), "bar", text],
                         capture_output=True, text=True, creationflags=0x08000000, timeout=60)
    if out.returncode: abort(f"driving the command bar failed: {out.stderr.strip()[-300:]}")
    print(f"[INFO] bar: {out.stdout.strip()}", flush=True)

def log_text():
    for path in log_paths():
        try: return open(path, encoding="utf-8", errors="replace").read()
        except OSError: pass
    return ""
def log_paths():
    return glob.glob(os.path.expandvars(r"%APPDATA%\app.wisp.desktop\logs\visualizer.log")) + \
           glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\app.wisp.desktop\logs\visualizer.log"))

for p in log_paths(): os.remove(p)
if processes("stanza-overlay.exe"): abort("a Stanza overlay is already running")
if processes("wisp.exe"): abort("Wisp is already running (single instance): quit it first")

env = dict(os.environ, WISP_VISUALIZER_EXE=OVERLAY,
           WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={CDP_PORT}")
# Vite dev server for the debug build's UI.
NO_WINDOW = 0x08000000  # helpers must not open console windows that take the foreground
vite = subprocess.Popen("npm run dev", cwd=ROOT, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW)
procs.append(vite)
def port_open():
    try: socket.create_connection(("localhost", 1420), 0.5).close(); return True
    except OSError: return False
if not wait(60, port_open): abort("Vite did not start on port 1420")

# The scripted player: song A at 60 s, pause, resume, seek to 150 s, song B, stop.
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
player = subprocess.Popen(["powershell", "-NoProfile", "-File", os.path.join(ROOT, "tests", "fakeplayer.ps1"), "-Schedule", sched],
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, creationflags=NO_WINDOW)
procs.append(player)

wisp = subprocess.Popen([WISP], cwd=ROOT, env=env)
procs.append(wisp)
time.sleep(10)  # startup, UI ready
check("Wisp alone starts no visualizer", not processes("stanza-overlay.exe"))

t0 = time.time()
bar_command("lyrics")
check("\"lyrics\" opens the visualizer as Wisp's child",
      wait(8, lambda: any(parent == wisp.pid for _, parent in processes("stanza-overlay.exe"))), str(processes("stanza-overlay.exe")))
first = [pid for pid, _ in processes("stanza-overlay.exe")]
ov = u32.FindWindowW("StanzaWindowsOverlay", None)
check("its overlay window is shown", wait(5, lambda: u32.IsWindowVisible(u32.FindWindowW("StanzaWindowsOverlay", None))))
check("lyrics found for the playing track", wait(25, lambda: re.search(r"lyrics: \d+ words .* for Bohemian Rhapsody", log_text())))
time.sleep(max(0, 36 - (time.time() - t0)))  # into the pause
check("pause reaches the overlay", wait(6, lambda: re.search(r"sync: \d+\.\d s, paused", log_text())))
time.sleep(max(0, 48 - (time.time() - t0)))  # after the resume and the seek
log = log_text()
check("resume reaches the overlay", re.search(r"paused[\s\S]*sync: \d+\.\d s, playing", log))
check("seek to 150 s reaches the overlay", wait(6, lambda: re.search(r"sync: 15\d\.\d s, playing", log_text())))
check("track change reaches the overlay", wait(14, lambda: "John Lennon — Imagine" in log_text()))
check("lyrics found for the new track", wait(20, lambda: re.search(r"lyrics: \d+ words .* for Imagine", log_text())))

bar_command("close lyrics")
check("\"close lyrics\" ends the overlay process", wait(6, lambda: not processes("stanza-overlay.exe")))
check("no overlay window left", not u32.FindWindowW("StanzaWindowsOverlay", None))
log = log_text()
check("the overlay quit cleanly (stdin closed, exit code 0)", "feed: stdin closed, quitting" in log and "summary: exit code 0" in log)
check("Wisp is still running after closing it", wisp.poll() is None)

bar_command("lyrics")
check("reopens (a new overlay process)", wait(8, lambda: any(pid not in first for pid, _ in processes("stanza-overlay.exe"))))
subprocess.run(["taskkill", "/F", "/PID", str(wisp.pid)], capture_output=True)  # Wisp crashes
check("killing Wisp takes the overlay with it (no orphan)", wait(8, lambda: not processes("stanza-overlay.exe")))
check("no overlay window left after the crash", not u32.FindWindowW("StanzaWindowsOverlay", None))

print("--- overlay log (sync, track and lyrics lines)")
for line in log_text().splitlines():
    if re.search(r"now playing|lyrics:|sync:|nothing playing|embedded|feed:|summary|adapter", line): print("  " + line[24:])
print(f"SUMMARY: {sum(results.values())}/{len(results)} passed")
sys.exit(0 if all(results.values()) else 1)
