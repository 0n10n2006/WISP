import { create } from "zustand";
import { toWispError } from "../services/errors";
import { host } from "../services/host";
import { toast } from "./toast";

interface InsertState {
  /** The app the bar was opened from (process name), or null: Copy only. */
  app: string | null;
  refresh(): Promise<void>;
}

export const useInsertTarget = create<InsertState>((set) => ({
  app: null,
  async refresh() {
    const app = await host()
      .foregroundApp()
      .catch(() => null);
    set({ app });
  },
}));

/** Paste `text` into the app the user came from; if that fails, copy it. */
export async function insertText(text: string): Promise<void> {
  try {
    await host().insertText(text);
  } catch (e) {
    const why = toWispError(e).message;
    try {
      await host().copyText(text);
      toast(`${why}. Copied instead.`, "warning", 3500);
    } catch {
      toast(why, "warning", 3500);
    }
  }
}
