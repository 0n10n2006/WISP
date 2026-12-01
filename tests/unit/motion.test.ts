import { describe, expect, it } from "vitest";
import { MAXIMISED_PEEK_DELAY_MS, peekDelay } from "../../src/screens/notch/Notch";

describe("island motion choices", () => {
  it("waits over a maximised app but keeps ordinary peeks instant", () => {
    expect(peekDelay(false)).toBe(0);
    expect(peekDelay(true)).toBe(MAXIMISED_PEEK_DELAY_MS);
  });
});
