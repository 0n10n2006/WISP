import { create } from "zustand";
import { DASHBOARD_TABS, type DashboardTab, type SearchTag } from "../lib/commands";
import { host } from "../services/host";
import type { NotchMode } from "../services/types";
import { toast } from "./toast";

const TAB_KEY = "wisp.notch.tab";
const TIMER_KEY = "wisp.notch.timer";

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

/** A saved tab, if it still exists. */
function knownTab(t: string): DashboardTab {
  return DASHBOARD_TABS.find((x) => x.id === t)?.id ?? "today";
}

export interface FocusTimer {
  startedAt: number;
  endsAt: number;
  minutes: number;
  /** Reminder that delivers the "done" notification even if the bar is closed. */
  taskId: string | null;
}

interface NotchState {
  mode: NotchMode;
  tab: DashboardTab;
  query: string;
  /** What the bar is scoped to ("t:" tabs, "f:" files…), shown as a chip. */
  tag: SearchTag | null;
  /** Ground the next question with Google Search. */
  web: boolean;
  /** Let the model think longer for the next question. */
  think: boolean;
  timer: FocusTimer | null;
  setMode(mode: NotchMode): void;
  setTab(tab: DashboardTab): void;
  /** Set the bar's text. Emptying it (a result ran, a new question starts)
   * also drops the search tag, unless the user is just deleting text. */
  setQuery(q: string, typing?: boolean): void;
  setTag(tag: SearchTag | null): void;
  setWeb(v: boolean): void;
  setThink(v: boolean): void;
  startTimer(minutes: number): Promise<void>;
  stopTimer(): Promise<void>;
  /** Called by the ticking clock when the timer has run out. */
  /** The timer ran out; `taskId` is its reminder, when that's what said so. */
  finishTimer(taskId?: string): void;
  /** A focus timer's reminder came due (Windows showed it). */
  focusReminderDue(taskId: string): void;
}

/** Each timer start or stop, so an older start can't win a race. */
let timerGen = 0;

export const useNotch = create<NotchState>((set, get) => ({
  mode: "sliver",
  tab: knownTab(load<string>(TAB_KEY, "today")),
  query: "",
  tag: null,
  web: false,
  think: false,
  timer: load<FocusTimer | null>(TIMER_KEY, null),

  setMode: (mode) => set({ mode }),
  setTab(tab) {
    store(TAB_KEY, tab);
    set({ tab });
  },
  setQuery: (query, typing = false) => set(query || typing ? { query } : { query, tag: null }),
  setTag: (tag) => set({ tag }),
  setWeb: (web) => set({ web }),
  setThink: (think) => set({ think }),

  async startTimer(minutes) {
    void get().stopTimer();
    // Taken in the same step as the stop (no waiting between), so a stop
    // that comes while this one waits always wins.
    const mine = ++timerGen;
    const startedAt = Date.now();
    const endsAt = startedAt + Math.round(minutes * 60_000);
    let taskId: string | null = null;
    try {
      const t = await host().taskCreate({
        title: "Focus session finished",
        notes: `${Math.round(minutes)} minute focus timer from Wisp`,
        dueAt: new Date(endsAt).toISOString(),
        notificationEnabled: true,
      });
      taskId = t.id;
      if (mine !== timerGen) {
        // Stopped or replaced while its reminder was being made.
        await host()
          .taskDelete(t.id)
          .catch(() => {});
        return;
      }
    } catch {
      /* the notch still shows the countdown */
    }
    if (mine !== timerGen) return;
    const timer = { startedAt, endsAt, minutes, taskId };
    store(TIMER_KEY, timer);
    set({ timer });
  },

  stopTimer() {
    timerGen++;
    const t = get().timer;
    store(TIMER_KEY, null);
    set({ timer: null });
    if (t?.taskId && t.endsAt > Date.now())
      void host()
        .taskDelete(t.taskId)
        .catch(() => {});
    return Promise.resolve();
  },

  finishTimer(taskId) {
    const t = get().timer;
    if (!t || (taskId !== undefined && t.taskId !== taskId)) return;
    store(TIMER_KEY, null);
    set({ timer: null });
    toast("Focus session finished", "success", 4000);
  },

  focusReminderDue(taskId) {
    get().finishTimer(taskId);
    // Windows has shown it, so it's done: whether the countdown in the notch
    // ended first or not, it isn't left open in the lists.
    void host()
      .taskComplete(taskId, true)
      .catch(() => {});
  },
}));

/** mm:ss (or h:mm:ss) left on the timer. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}
