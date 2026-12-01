import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelFold, FOLD_MOTION_MS, foldThen } from "../../src/screens/notch/control";
import { MAXIMISED_PEEK_DELAY_MS, peekDelay } from "../../src/screens/notch/Notch";

describe("island motion choices", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete document.documentElement.dataset.motion;
  });

  it("waits over a maximised app but keeps ordinary peeks instant", () => {
    expect(peekDelay(false)).toBe(0);
    expect(peekDelay(true)).toBe(MAXIMISED_PEEK_DELAY_MS);
  });

  it("shrinks the window only after the fold motion, and not at all if cancelled", () => {
    vi.useFakeTimers();
    const shrink = vi.fn();
    foldThen(shrink);
    expect(document.documentElement.dataset.folding).toBe("");
    expect(shrink).not.toHaveBeenCalled();
    vi.advanceTimersByTime(FOLD_MOTION_MS);
    expect(shrink).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.folding).toBeUndefined();

    foldThen(shrink);
    cancelFold();
    vi.advanceTimersByTime(FOLD_MOTION_MS);
    expect(shrink).toHaveBeenCalledOnce();
  });

  it("folds at once with reduced motion", () => {
    document.documentElement.dataset.motion = "reduced";
    const shrink = vi.fn();
    foldThen(shrink);
    expect(shrink).toHaveBeenCalledOnce();
  });
});
