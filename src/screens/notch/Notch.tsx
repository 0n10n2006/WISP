import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ToastHost } from "../../components/Toast";
import { WispMark } from "../../components/WispMark";
import { useOrbState } from "../../hooks/useOrbState";
import { prefetchCatalogue } from "../../lib/catalogue";
import { lazyWithPreload, whenIdle } from "../../lib/preload";
import { host } from "../../services/host";
import type { HoldEvent, ShortcutAction } from "../../services/types";
import { useClipboardAssist, useDueReminders } from "../../state/assist";
import { useCapture } from "../../state/capture";
import { useConversation } from "../../state/conversation";
import { useNotch } from "../../state/notch";
import { ORB_LABELS } from "../../state/orb";
import { useSettings } from "../../state/settings";
import { toast } from "../../state/toast";
import { MIN_HOLD_MS, useVoice } from "../../state/voice";
import { preloadDashboard } from "../dashboard/load";
import { busy } from "./busy";
import {
  blurCloseAllowed,
  cancelFold,
  changeMode,
  closeBar as close,
  foldThen,
  openBar as open,
  openPending,
} from "./control";
import { Peek } from "./Peek";

/** The open bar is a separate chunk, fetched while idle so opening is instant. */
const Bar = lazyWithPreload(() => import("./Bar"));

/** How long the peek waits after the pointer leaves before folding away
 * (just enough to forgive brushing past the edge). */
export const FOLD_DELAY_MS = 120;
/** Over a maximised app the pointer must rest this long before peeking. */
export const MAXIMISED_PEEK_DELAY_MS = 250;

/** A maximised app gets a deliberate hover so a pointer crossing its tabs
 * cannot accidentally expose the island. */
export function peekDelay(compact: boolean): number {
  return compact ? MAXIMISED_PEEK_DELAY_MS : 0;
}

/** Whether the host placed the compact sliver (an app is maximised). */
let compact = false;

function Idle() {
  const mode = useNotch((n) => n.mode);
  const state = useOrbState();
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sticky = useVoice((v) => v.listening);
  const sliverStyle = useSettings((s) => s.snapshot?.settings.sliverStyle ?? "glow");
  const ball = useSettings((s) => s.snapshot?.settings.notchStyle === "ball");
  // A reminder that came due strengthens the line until it's seen.
  const attention = useDueReminders((r) => r.due.length > 0);

  const peek = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    cancelFold();
    const show = () => {
      leaveTimer.current = null;
      if (useNotch.getState().mode === "sliver") void changeMode("peek");
    };
    const delay = peekDelay(compact);
    if (delay) leaveTimer.current = setTimeout(show, delay);
    else show();
  }, []);
  const unpeek = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      // Not while a click is opening the bar: the UI reads "peek" until the
      // window has grown.
      if (useNotch.getState().mode === "peek" && !sticky && !openPending())
        foldThen(() => {
          if (useNotch.getState().mode === "peek" && !openPending()) void changeMode("sliver");
        });
    }, FOLD_DELAY_MS);
  }, [sticky]);
  useEffect(() => () => void (leaveTimer.current && clearTimeout(leaveTimer.current)), []);

  return (
    <button
      className={`notch-idle notch-${mode}`}
      data-state={state}
      data-attention={attention || undefined}
      data-style={ball ? "ball" : sliverStyle}
      onPointerEnter={peek}
      onPointerLeave={unpeek}
      onFocus={peek}
      onClick={() => {
        // While dictating, a click on the notch stops listening.
        if (useVoice.getState().listening) useVoice.getState().stop();
        else open();
      }}
      aria-label={`Open Wisp — ${ORB_LABELS[state]}`}
      title="Open Wisp"
    >
      {mode === "peek" ? (
        <Peek />
      ) : ball ? (
        <span className="ball" aria-hidden>
          <WispMark state={state} size={22} />
        </span>
      ) : (
        <SliverGlow />
      )}
    </button>
  );
}

/** How long a due reminder shows in the notch before it tucks back. */
const REMINDER_PEEK_MS = 8000;
let reminderTimer: ReturnType<typeof setTimeout> | null = null;

/** Pop the notch down to show a reminder that just came due. */
function showReminder() {
  if (useNotch.getState().mode !== "sliver") return;
  void changeMode("peek");
  if (reminderTimer) clearTimeout(reminderTimer);
  reminderTimer = setTimeout(() => {
    const hovered = document.querySelector(".notch-idle:hover") !== null;
    if (useNotch.getState().mode === "peek" && !hovered && !openPending())
      foldThen(() => {
        if (useNotch.getState().mode === "peek" && !openPending()) void changeMode("sliver");
      });
  }, REMINDER_PEEK_MS);
}

function SliverGlow() {
  const timer = useNotch((n) => n.timer);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timer) return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [timer]);
  const progress = timer
    ? Math.min(1, Math.max(0, (now - timer.startedAt) / (timer.endsAt - timer.startedAt)))
    : null;
  return (
    <span className="sliver" aria-hidden>
      {progress !== null && (
        <span
          className="sliver-progress"
          style={{ "--sliver-progress": progress } as React.CSSProperties}
        />
      )}
    </span>
  );
}

/** Voice keys (Ctrl+Win dictates, Win+Alt asks). Hold them while you talk
 * and let go when you're done; or tap once to start (Wisp stops when you
 * pause) and tap again to stop sooner. */
let heldSince: number | null = null;
function onHold(e: HoldEvent) {
  const v = useVoice.getState();
  const start = () => void (e.chord === "dictate" ? v.dictate() : v.ask());
  if (e.phase === "start") {
    // Holding the keys while Wisp already listens is a way to stop it.
    heldSince = v.listening ? null : Date.now();
    if (!v.listening) start();
  } else if (e.phase === "stop") {
    // A press only a little longer than a tap is still a tap: keep
    // listening, and Wisp stops when you pause.
    const brief = heldSince !== null && Date.now() - heldSince < MIN_HOLD_MS;
    heldSince = null;
    if (v.listening && !brief) v.stop();
  } else if (e.phase === "cancel") {
    heldSince = null;
    // The keys became a Windows shortcut (Ctrl+Win+D…): not voice after all.
    if (v.listening) v.cancel();
  } else if (e.phase === "tap") {
    if (v.listening) v.stop();
    else start();
  }
}

export function Notch() {
  const mode = useNotch((n) => n.mode);
  const accent = useSettings((s) => s.snapshot?.settings.accent ?? "cyan");
  const style = useSettings((s) => s.snapshot?.settings.notchStyle ?? "notch");
  const corner = useSettings((s) => s.snapshot?.settings.ballCorner ?? "bottom-right");

  useEffect(() => {
    document.documentElement.dataset.accent = accent;
  }, [accent]);
  // A notch at the top, or a floating ball in a corner (styled in notch.css).
  useEffect(() => {
    const root = document.documentElement.dataset;
    root.notch = style;
    root.corner = corner;
  }, [style, corner]);

  // Fetch the bar and the dashboard while the PC is idle.
  useEffect(() => {
    whenIdle(() => {
      void Bar.preload();
      preloadDashboard(useNotch.getState().tab);
      prefetchCatalogue();
    });
  }, []);

  useEffect(() => {
    const h = host();
    const setMode = useNotch.getState().setMode;
    const offs = [
      h.onIslandLayout((l) => {
        compact = l.compact ?? false;
        setMode(l.mode);
      }),
      h.onFocusPrompt(() => {
        cancelFold();
        setMode("open");
        h.prewarm();
      }),
      h.onBlur(() => {
        const closeOnBlur = useSettings.getState().snapshot?.settings.closeOnBlur ?? true;
        if (closeOnBlur && blurCloseAllowed() && useNotch.getState().mode === "open" && !busy())
          close();
      }),
      h.onReminderDue((t) => {
        useDueReminders.getState().push(t);
        showReminder();
        if (t.title === "Focus session finished") useNotch.getState().focusReminderDue(t.id);
      }),
      h.onCaptureReady((c) => {
        useCapture.getState().setPending(c);
        open();
      }),
      h.onCaptureError((e) => {
        useConversation.getState().setError(e);
        open();
      }),
      h.onHold(onHold),
      h.onSpeech((s) => useVoice.getState().heard(s)),
      h.onSpeechDone((s) => useVoice.getState().done(s)),
      h.onScheduledRan((r) =>
        toast(
          r.outcome === "done" ? r.message : `Couldn't run "${r.description}": ${r.message}`,
          r.outcome === "done" ? "success" : "warning",
          4000,
        ),
      ),
      h.onShortcut((action: ShortcutAction) => {
        if (action === "selectToAsk") return void h.startCapture();
        if (action === "dictation") return void useVoice.getState().dictate();
        if (action === "voice") return void useVoice.getState().ask();
        open();
        if (action === "clipboardAssist") {
          if (useSettings.getState().snapshot?.settings.clipboardHistory) {
            useNotch.getState().setTab("clipboard");
            useConversation.getState().clear();
          } else void useClipboardAssist.getState().openAssist();
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  // A failed or cancelled question comes back to the bar for editing.
  useEffect(
    () =>
      useConversation.subscribe((c) => {
        if (!c.draft) return;
        const draft = c.draft;
        useConversation.getState().setDraft("");
        if (!useNotch.getState().query) useNotch.getState().setQuery(draft);
      }),
    [],
  );

  // A finished timer clears itself even if no reminder event arrives.
  const timer = useNotch((n) => n.timer);
  useEffect(() => {
    if (!timer) return;
    const left = timer.endsAt - Date.now();
    const t = setTimeout(() => useNotch.getState().finishTimer(), Math.max(0, left));
    return () => clearTimeout(t);
  }, [timer]);

  return (
    <div className={`notch notch-mode-${mode}`}>
      {mode === "open" ? (
        <Suspense fallback={<div className="bar-wrap" aria-busy="true" />}>
          <Bar />
        </Suspense>
      ) : (
        <Idle />
      )}
      <ToastHost />
    </div>
  );
}
