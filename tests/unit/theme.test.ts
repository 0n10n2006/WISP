import {
  accentMix,
  resolveMotion,
  resolveTheme,
  safeMix,
  systemIsDark,
} from "../../src/hooks/useTheme";

describe("theme resolution", () => {
  it("follows the system when set to System", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("prefers Windows' app theme over the browser's guess", () => {
    const sys = { appsLight: true, systemLight: false, accent: null, material: false };
    expect(systemIsDark(sys, true)).toBe(false);
    expect(systemIsDark({ ...sys, appsLight: false }, false)).toBe(true);
    expect(systemIsDark(null, true)).toBe(true);
  });

  it("resolves motion", () => {
    expect(resolveMotion("system", true)).toBe("reduced");
    expect(resolveMotion("system", false)).toBe("full");
    expect(resolveMotion("full", true)).toBe("full");
  });
});

describe("accent contrast", () => {
  it("lightens the default Windows blue on dark surfaces", () => {
    const { dark, light } = accentMix("#0078d4");
    expect(dark).toBeLessThan(100);
    expect(dark).toBeGreaterThan(0);
    // Slightly short of 4.5:1 on #eef2f8, so a touch darker.
    expect(light).toBe(95);
  });

  it("darkens a pale accent for light surfaces", () => {
    const { dark, light } = accentMix("#78e4f2");
    expect(dark).toBe(100);
    expect(light).toBeLessThan(100);
  });

  it("mixes only as far as needed, even from the worst start", () => {
    const black = safeMix("#000000", "white", "#1a263b");
    expect(black).toBeGreaterThan(0);
    expect(black).toBeLessThan(100);
    const white = safeMix("#ffffff", "black", "#eef2f8");
    expect(white).toBeGreaterThan(0);
    expect(white).toBeLessThan(100);
  });
});
