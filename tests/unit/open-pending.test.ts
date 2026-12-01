import { changeMode, openPending } from "../../src/screens/notch/control";
import { createMockHost } from "../../src/services/mockHost";
import { setHost } from "../../src/services/host";
import { useNotch } from "../../src/state/notch";

describe("a bar on its way open", () => {
  it("counts as open until the window has grown, so a hover fold leaves it alone", async () => {
    const h = createMockHost({ persist: false });
    let grown = () => {};
    vi.spyOn(h, "setIslandMode").mockImplementation(
      () => new Promise((done) => (grown = () => done({ mode: "open" } as never))),
    );
    setHost(h);
    useNotch.getState().setMode("peek");
    const opening = changeMode("open");
    // The UI still reads "peek" while the window grows...
    expect(useNotch.getState().mode).toBe("peek");
    expect(openPending()).toBe(true);
    grown();
    await opening;
    // ...and once it has, nothing is pending.
    expect(openPending()).toBe(false);
    expect(useNotch.getState().mode).toBe("open");
  });
});
