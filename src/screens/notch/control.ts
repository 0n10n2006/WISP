// Opening and closing the bar. Kept tiny so the always-loaded shell stays small.

import { toWispError } from "../../services/errors";
import { host } from "../../services/host";
import type { NotchMode } from "../../services/types";
import { useNotch } from "../../state/notch";
import { toast } from "../../state/toast";
import { useConfirm } from "./confirm";

/** How long the host may take to resize the notch before we give up. */
const MODE_TIMEOUT_MS = 2500;

const HEIGHT_KEY = "wisp.notch.barHeight";

export function lastHeight(): number | undefined {
  try {
    const v = Number(localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Remember the bar's height so the next open starts at the right size. */
export function rememberBarHeight(h: number): void {
  try {
    localStorage.setItem(HEIGHT_KEY, String(h));
  } catch {
    /* ignore */
  }
}

/**
 * Switch the notch to `mode`: the UI changes at once and the host resizes the
 * window. If the host can't (an error, or no answer), the UI goes back to
 * what is really on screen and says so, instead of silently doing nothing.
 */
const SIZE_RANK: Record<NotchMode, number> = { sliver: 0, peek: 1, open: 2 };
let modeRequest = 0;
/** The mode the newest request is still waiting on, if any. */
let waitingFor: NotchMode | null = null;

/**
 * Whether the bar is on its way open: a growing change waits for the host
 * before the UI switches, so until then the UI still reads "peek" or
 * "sliver", and a hover fold must not take that as the real state.
 */
export function openPending(): boolean {
  return waitingFor === "open";
}

export async function changeMode(mode: NotchMode, height?: number): Promise<boolean> {
  const notch = useNotch.getState();
  const before = notch.mode;
  const request = ++modeRequest;
  waitingFor = mode;
  // Growing: the window resizes first and the surface animates in once it
  // has room. Shrinking: the surface switches now (it already played its
  // fold motion, see `foldThen`) and the window follows.
  const grows = SIZE_RANK[mode] > SIZE_RANK[before];
  if (!grows) notch.setMode(mode);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const layout = await Promise.race([
      height === undefined ? host().setIslandMode(mode) : host().setIslandMode(mode, height),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`The window didn't respond within ${MODE_TIMEOUT_MS} ms`)),
          MODE_TIMEOUT_MS,
        );
      }),
    ]);
    // The host may keep a different mode (e.g. the bar is already open).
    // A newer request wins over this one.
    const shown = layout?.mode ?? mode;
    if (request === modeRequest && useNotch.getState().mode !== shown)
      useNotch.getState().setMode(shown);
    return true;
  } catch (e) {
    const err = toWispError(e);
    host().reportError(`set_island_mode(${mode}) failed: ${err.code}: ${err.message}`);
    if (useNotch.getState().mode === mode) useNotch.getState().setMode(before);
    if (mode === "open")
      toast("Wisp couldn't open. Details are in Settings → Data.", "warning", 4000);
    return false;
  } finally {
    clearTimeout(timer);
    if (request === modeRequest) waitingFor = null;
  }
}

let blurCloseSuspended = false;

/**
 * While on, losing focus doesn't fold the bar away. Only the self-test uses
 * it: headless test displays move focus around unpredictably, and the
 * scripted steps aren't about focus.
 */
export function suspendBlurClose(on: boolean): void {
  blurCloseSuspended = on;
}

export function blurCloseAllowed(): boolean {
  return !blurCloseSuspended;
}

/**
 * Whether the mouse leaving may fold the bar: only when it's idle (nothing
 * typed, no conversation or answer shown). Otherwise only losing focus does.
 */
export function idleForLeave(query: string, messages: number): boolean {
  return !query.trim() && messages === 0;
}

/** How long the peek or bar takes to fold away (matches `notch-out`). */
export const FOLD_MOTION_MS = 120;

let folding: ReturnType<typeof setTimeout> | null = null;

/** Stop a fold that's still playing (the pointer came back). */
export function cancelFold(): void {
  if (folding) clearTimeout(folding);
  folding = null;
  delete document.documentElement.dataset.folding;
}

/**
 * Play the fold-away motion inside the window, then run `then` (which
 * shrinks the window). The window never resizes while the surface moves.
 */
export function foldThen(then: () => void): void {
  cancelFold();
  if (document.documentElement.dataset.motion === "reduced") return then();
  document.documentElement.dataset.folding = "";
  folding = setTimeout(() => {
    cancelFold();
    then();
  }, FOLD_MOTION_MS);
}

export function openBar(): void {
  cancelFold();
  if (useNotch.getState().mode !== "open") void changeMode("open", lastHeight());
  host().prewarm();
}

export function closeBar(): void {
  useConfirm.getState().clear();
  foldThen(() => {
    // Fold back locally too: the host only reports a layout change when its
    // own mode changed, so the UI must never wait on it to leave "open".
    useNotch.getState().setMode("sliver");
    // Dismissed (Esc, mouse away): focus goes back to the app the user came from.
    void host()
      .hideIsland(true)
      .catch((e: unknown) => host().reportError(`hide_island failed: ${toWispError(e).message}`));
  });
}
