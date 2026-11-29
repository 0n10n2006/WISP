import { create } from "zustand";
import { host } from "../services/host";
import { toWispError, type WispError } from "../services/errors";
import type { DeepPartial, Settings, SettingsSnapshot } from "../services/types";

interface SettingsState {
  snapshot: SettingsSnapshot | null;
  loadError: WispError | null;
  load(): Promise<void>;
  /** Returns an error instead of throwing so forms can show it inline. */
  update(patch: DeepPartial<Settings>): Promise<WispError | null>;
  /** Like update, but the patch is made from the settings as they are once
   * earlier changes have landed (two quick clicks both count). */
  updateWith(make: (s: Settings) => DeepPartial<Settings> | null): Promise<WispError | null>;
  apply(snapshot: SettingsSnapshot): void;
}

/** Changes go to the host one at a time, in order, so an older answer never
 * overwrites a newer one. */
let queue: Promise<unknown> = Promise.resolve();

export const useSettings = create<SettingsState>((set, get) => {
  const send = (patch: () => DeepPartial<Settings> | null) => {
    const run = queue.then(async (): Promise<WispError | null> => {
      try {
        // Inside the try: a patch that throws mustn't jam the queue.
        const p = patch();
        if (!p) return null;
        set({ snapshot: await host().updateSettings(p) });
        return null;
      } catch (e) {
        return toWispError(e);
      }
    });
    queue = run;
    return run;
  };
  return {
    snapshot: null,
    loadError: null,
    async load() {
      try {
        set({ snapshot: await host().getSettings(), loadError: null });
      } catch (e) {
        set({ loadError: toWispError(e) });
      }
    },
    update(patch) {
      return send(() => patch);
    },
    updateWith(make) {
      return send(() => {
        const current = get().snapshot?.settings;
        return current ? make(current) : null;
      });
    },
    apply(snapshot) {
      set({ snapshot });
    },
  };
});

export function subscribeSettings(): () => void {
  return host().onSettings((s) => useSettings.getState().apply(s));
}
