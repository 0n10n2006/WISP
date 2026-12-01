import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = [
  "base.css",
  "controls.css",
  "components.css",
  "settings-surface.css",
  "capture.css",
  "forms.css",
  "island-shell.css",
  "notch-surface.css",
  "command-bar.css",
  "dashboard.css",
  "notch-actions.css",
  "island-ball.css",
  "island-meta.css",
  "voice.css",
];

const normalize = (css) => css.replace(/\s+/g, " ").trim();
const original = ["src/theme/app.css", "src/theme/notch.css"]
  .map((file) => execFileSync("git", ["show", `HEAD:${file}`], { encoding: "utf8" }))
  .join("\n");
const split = files.map((file) => readFileSync(new URL(`../src/theme/${file}`, import.meta.url), "utf8")).join("\n");

const expected = normalize(original);
const actual = normalize(split);

if (actual !== expected) {
  console.error("CSS split check failed: the concatenated rules differ from HEAD.");
  process.exitCode = 1;
} else {
  console.log(`CSS split check passed (${files.length} files, original cascade preserved).`);
}
