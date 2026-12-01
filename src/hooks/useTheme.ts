import { useEffect, useState } from "react";
import { host } from "../services/host";
import type { MotionPreference, SystemTheme, ThemePreference } from "../services/types";
import { useSettings } from "../state/settings";

function media(q: string): MediaQueryList | null {
  return typeof window !== "undefined" && window.matchMedia ? window.matchMedia(q) : null;
}

export function resolveTheme(pref: ThemePreference, systemDark: boolean): "dark" | "light" {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref;
}

/** Windows' own app theme when the host told us, else the browser's guess. */
export function systemIsDark(sys: SystemTheme | null, mediaDark: boolean): boolean {
  return sys ? !sys.appsLight : mediaDark;
}

export function resolveMotion(pref: MotionPreference, systemReduced: boolean): "reduced" | "full" {
  if (pref === "system") return systemReduced ? "reduced" : "full";
  return pref;
}

// ---- Accent contrast ----------------------------------------------------
// Mixing a colour with white or black in oklch keeps its hue and moves
// lightness and chroma in a straight line, the same as mixing in oklab.

type Lab = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function hexToLab(hex: string): Lab {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255)) as [
    number,
    number,
    number,
  ];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** WCAG relative luminance of an oklab colour (clipped to sRGB). */
function luminance([L, A, B]: Lab): number {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  const r = clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const b = clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The most of `hex` (in %) that can be mixed with `toward` (white or black)
 *  and still reach 4.5:1 against `bg`. 100 = the colour is fine as it is. */
export function safeMix(hex: string, toward: "white" | "black", bg: string): number {
  const c = hexToLab(hex);
  const t: Lab = toward === "white" ? [1, 0, 0] : [0, 0, 0];
  const bgLum = luminance(hexToLab(bg));
  for (let p = 100; p > 0; p -= 5) {
    const k = p / 100;
    const mixed: Lab = [0, 1, 2].map((i) => c[i]! * k + t[i]! * (1 - k)) as Lab;
    if (contrast(luminance(mixed), bgLum) >= 4.5) return p;
  }
  return 0;
}

/** Mix amounts that keep an accent readable on Wisp's dark and light surfaces. */
export function accentMix(hex: string): { dark: number; light: number } {
  return {
    dark: safeMix(hex, "white", "#1a263b"),
    light: safeMix(hex, "black", "#eef2f8"),
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
const FALLBACK_ACCENT = "#78e4f2";

/** Apply theme + motion preference to <html>, following Windows when set to System. */
export function useThemeEffect(theme: ThemePreference, motion: MotionPreference, scale = 1): void {
  const [sys, setSys] = useState<SystemTheme | null>(null);
  useEffect(() => {
    let live = true;
    void host()
      .systemTheme()
      .then((t) => live && setSys(t))
      .catch(() => {});
    const off = host().onSystemTheme(setSys);
    return () => {
      live = false;
      off();
    };
  }, []);
  useEffect(() => {
    // Zoom scales text, spacing and controls together; the host scales the
    // island window by the same factor so nothing is clipped.
    document.documentElement.style.setProperty("zoom", String(scale));
  }, [scale]);
  useEffect(() => {
    const dark = media("(prefers-color-scheme: dark)");
    const reduced = media("(prefers-reduced-motion: reduce)");
    const apply = () => {
      const root = document.documentElement;
      root.dataset.theme = resolveTheme(theme, systemIsDark(sys, dark?.matches ?? true));
      root.dataset.motion = resolveMotion(motion, reduced?.matches ?? false);
      // Mica only shows where the host put it (the Settings window).
      if (sys?.material) root.dataset.material = "mica";
      else delete root.dataset.material;
    };
    apply();
    dark?.addEventListener("change", apply);
    reduced?.addEventListener("change", apply);
    return () => {
      dark?.removeEventListener("change", apply);
      reduced?.removeEventListener("change", apply);
    };
  }, [theme, motion, sys]);

  // "Windows accent" and "Your colour" can be any colour: lighten or darken
  // them just enough for text on and in the accent to stay readable.
  const accent = useSettings((s) => s.snapshot?.settings.accent);
  const accentColor = useSettings((s) => s.snapshot?.settings.accentColor);
  useEffect(() => {
    const picked = accent === "windows" ? sys?.accent : accentColor;
    const base = picked && HEX.test(picked) ? picked : FALLBACK_ACCENT;
    const mix = accentMix(base);
    const style = document.documentElement.style;
    style.setProperty("--accent-base", base);
    style.setProperty("--accent-mix-dark", `${mix.dark}%`);
    style.setProperty("--accent-mix-light", `${mix.light}%`);
  }, [accent, accentColor, sys]);
}
