import { idleForLeave } from "../../src/screens/notch/control";

describe("idleForLeave", () => {
  it("folds an empty bar", () => {
    expect(idleForLeave("", 0)).toBe(true);
    expect(idleForLeave("   ", 0)).toBe(true);
  });

  it("keeps a bar with something typed or an answer shown", () => {
    expect(idleForLeave("half a thought", 0)).toBe(false);
    expect(idleForLeave("", 2)).toBe(false);
  });
});
