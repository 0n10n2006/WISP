import { useEffect, useState } from "react";
import { toWispError } from "../../services/errors";
import { host } from "../../services/host";
import type { VisualizerStatus } from "../../services/types";
import { StatusLine, Toggle, useStatus } from "./common";

/** Settings → General: the lyrics visualizer, and which Stanza overlay it runs. */
export function VisualizerSection() {
  const [st, setSt] = useState<VisualizerStatus | null>(null);
  const { status, fail, clear } = useStatus();

  useEffect(() => {
    let live = true;
    const load = () =>
      void host()
        .visualizerStatus()
        .then((v) => live && setSt(v))
        .catch(() => {});
    load();
    // Opened or closed elsewhere (bar, tray, Controls) or ended by itself.
    const off = host().onVisualizer(load);
    return () => {
      live = false;
      off();
    };
  }, []);

  if (!st) return null;
  const run = async (fn: () => Promise<VisualizerStatus>) => {
    clear();
    try {
      setSt(await fn());
    } catch (e) {
      fail(toWispError(e));
    }
  };
  const where = st.custom
    ? "The overlay you chose:"
    : st.bundled
      ? "The overlay bundled with Wisp:"
      : st.exe
        ? "The overlay set for development:"
        : null;

  return (
    <section className="group">
      <h3>Lyrics visualizer</h3>
      <Toggle
        id="visualizer"
        label="Show synced lyrics over the desktop"
        description="For whatever is playing, in Stanza's Constellation style. It stays on the next time Wisp starts. While it's on, the song's title and artist are looked up at NetEase and LRCLIB."
        checked={st.open}
        disabled={!st.open && !st.exe}
        onChange={(open) =>
          void run(async () => {
            await host().setVisualizer(open);
            return host().visualizerStatus();
          })
        }
      />
      <p className="setting-desc">
        {where ?? "Not installed: choose stanza-overlay.exe from a Stanza overlay package."}{" "}
        {where && <span className="cell-mono">{st.exe}</span>}
      </p>
      {st.problem && st.custom && (
        <p className="field-error" role="alert">
          {st.problem}
        </p>
      )}
      <div className="row-start">
        <button className="btn" onClick={() => void run(() => host().visualizerChoose())}>
          Choose stanza-overlay.exe…
        </button>
        {st.custom && (
          <button className="btn" onClick={() => void run(() => host().visualizerUseBundled())}>
            Use the bundled one
          </button>
        )}
      </div>
      <StatusLine status={status} />
    </section>
  );
}
