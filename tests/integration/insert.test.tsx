import { render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { App } from "../../src/App";
import { insertText, useInsertTarget } from "../../src/state/insert";
import { setupMockHost } from "../helpers";

async function openBar() {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole("button", { name: /open wisp/i }));
  return user;
}
const box = () => screen.findByRole("combobox", { name: /ask wisp/i });

describe("Insert into the app I came from", () => {
  beforeEach(() => useInsertTarget.setState({ app: null }));

  it("offers Insert for an answer when an app was saved, keeping Copy", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const insert = vi.spyOn(h, "insertText");
    const copy = vi.spyOn(h, "copyText");
    const user = await openBar();
    await user.type(await box(), "What is a wisp?{Enter}");
    const button = await screen.findByRole("button", { name: /^insert/i }, { timeout: 5000 });
    expect(button).toHaveTextContent("Alt+Enter");
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();

    await user.click(button);
    expect(insert).toHaveBeenCalledWith(expect.stringContaining("What is a wisp?"));
    expect(copy).not.toHaveBeenCalled();

    // Alt+Enter with nothing typed inserts the last answer.
    insert.mockClear();
    await user.click(await box());
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    await waitFor(() =>
      expect(insert).toHaveBeenCalledWith(expect.stringContaining("What is a wisp?")),
    );
  });

  it("shows only Copy when no app was saved", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    vi.spyOn(h, "foregroundApp").mockResolvedValue(null);
    const insert = vi.spyOn(h, "insertText");
    const user = await openBar();
    await user.type(await box(), "What is a wisp?{Enter}");
    await screen.findByRole("button", { name: "Copy" }, { timeout: 5000 });
    expect(screen.queryByRole("button", { name: /^insert/i })).toBeNull();
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    expect(insert).not.toHaveBeenCalled();
  });

  it("Alt+Enter inserts a calculator result; Enter still copies", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const insert = vi.spyOn(h, "insertText");
    const copy = vi.spyOn(h, "copyText");
    const user = await openBar();
    await user.type(await box(), "12*7");
    // Insert shows in the footer for the selected row.
    const footer = screen.getByRole("toolbar", { name: "Result actions" });
    await waitFor(() =>
      expect(within(footer).getByRole("button", { name: /^insert/i })).toBeInTheDocument(),
    );
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    await waitFor(() => expect(insert).toHaveBeenCalledWith("84"));
    expect(copy).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(copy).toHaveBeenCalledWith("84"));
  });

  it("falls back to copying when inserting fails", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    vi.spyOn(h, "insertText").mockRejectedValue({
      code: "invalid",
      message: "No app to insert into",
    });
    const copy = vi.spyOn(h, "copyText");
    const user = await openBar();
    await user.type(await box(), "12*7");
    await screen.findByRole("button", { name: /^insert/i });
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    await waitFor(() => expect(copy).toHaveBeenCalledWith("84"));
    expect(await screen.findByText(/copied instead/i)).toBeInTheDocument();
  });

  it("pastes once when Insert is pressed again before the first finishes", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    let finish = () => {};
    const insert = vi
      .spyOn(h, "insertText")
      .mockImplementation(() => new Promise<void>((done) => (finish = done)));
    const first = insertText("hello");
    void insertText("hello");
    void insertText("hello");
    finish();
    await first;
    expect(insert).toHaveBeenCalledTimes(1);
    // Once it's done, the next one goes through.
    const again = insertText("hello");
    finish();
    await again;
    expect(insert).toHaveBeenCalledTimes(2);
  });
});
