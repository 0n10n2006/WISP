import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initHost } from "./services/host";
import { PreviewFrame } from "./preview/PreviewFrame";
import "./theme/tokens.css";
import "./theme/base.css";
import "./theme/controls.css";
import "./theme/components.css";
import "./theme/settings-surface.css";
import "./theme/capture.css";
import "./theme/forms.css";
import "./theme/island-shell.css";
import "./theme/notch-surface.css";
import "./theme/command-bar.css";
import "./theme/dashboard.css";
import "./theme/notch-actions.css";
import "./theme/island-ball.css";
import "./theme/island-meta.css";
import "./theme/voice.css";

async function main() {
  const h = await initHost();
  // Nothing fails silently: script errors land in the local error log.
  window.addEventListener("error", (e) => h.reportError(`script error: ${e.message}`));
  window.addEventListener("unhandledrejection", (e) => {
    const r: unknown = e.reason;
    h.reportError(
      `unhandled: ${r instanceof Error ? r.message : typeof r === "object" ? JSON.stringify(r) : String(r)}`,
    );
  });
  const root = createRoot(document.getElementById("root")!);
  root.render(
    <StrictMode>
      {h.kind === "mock" && h.windowKind() === "island" ? (
        <PreviewFrame>
          <App />
        </PreviewFrame>
      ) : (
        <App />
      )}
    </StrictMode>,
  );
  requestAnimationFrame(() => h.uiReady());
}

void main();
