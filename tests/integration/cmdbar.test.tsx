import { render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { App } from "../../src/App";
import { useInsertTarget } from "../../src/state/insert";
import { setupMockHost } from "../helpers";

async function openBar() {
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole("button", { name: /open wisp/i }));
  return user;
}
const box = () => screen.findByRole("combobox", { name: /ask wisp/i });
const options = async () =>
  within(await screen.findByRole("listbox", { name: "Results" })).getAllByRole("option");

/** Type "resu" and wait for both résumés to be listed. */
async function resumes(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await box(), "resu");
  await waitFor(async () => expect((await options())[0]).toHaveTextContent("Resume.pdf"));
  await waitFor(async () =>
    expect((await options()).some((o) => o.textContent?.includes("Resume 2023"))).toBe(true),
  );
}

describe("Command bar actions menu", () => {
  beforeEach(() => useInsertTarget.setState({ app: null }));

  it("opens on right-click with every action for a file, and runs one", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const reveal = vi.spyOn(h, "fileReveal");
    vi.spyOn(h, "foregroundApp").mockResolvedValue(null);
    const user = await openBar();
    await resumes(user);
    const row = (await options()).find((o) => o.textContent?.includes("Resume 2023"))!;
    await user.pointer({ keys: "[MouseRight]", target: row });
    const menu = await screen.findByRole("menu", { name: /resume 2023/i });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "OpenEnter",
      "Reveal in folderCtrl+Enter",
      "Copy pathCtrl+C",
    ]);
    // Right-click also highlights that row.
    expect(row).toHaveAttribute("aria-selected", "true");
    await user.click(within(menu).getByRole("menuitem", { name: /reveal in folder/i }));
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(2));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Shift+F10 opens it from the keyboard; arrows + Enter run; Esc gives focus back", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const copyPath = vi.spyOn(h, "fileCopyPath");
    vi.spyOn(h, "foregroundApp").mockResolvedValue("notepad");
    const user = await openBar();
    await resumes(user);
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await screen.findByRole("menu");
    // A file's path stays on the host, so files have no Insert (links and
    // answers do).
    expect(within(menu).queryByRole("menuitem", { name: /insert into/i })).toBeNull();
    expect(within(menu).getAllByRole("menuitem")[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(copyPath).toHaveBeenCalled());
    expect(screen.queryByRole("menu")).toBeNull();

    // The Menu key opens it too; Esc closes it and the bar stays open.
    await user.keyboard("{ContextMenu}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(await box()).toHaveFocus();
    expect(await box()).toHaveValue("resu");
  });
});

describe("Command bar keys", () => {
  beforeEach(() => useInsertTarget.setState({ app: null }));

  it("Ctrl+W toggles Web; Tab no longer does", async () => {
    await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const user = await openBar();
    await user.type(await box(), "weather");
    const web = screen.getByRole("button", { name: "Web" });
    await user.keyboard("{Tab}");
    expect(web).toHaveAttribute("aria-pressed", "false");
    await user.click(await box());
    await user.keyboard("{Control>}w{/Control}");
    expect(web).toHaveAttribute("aria-pressed", "true");
  });

  it("Ctrl+Home/End and PageUp/PageDown move; Alt+N runs row N; Ctrl+C copies the path", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const open = vi.spyOn(h, "fileOpen");
    const copyPath = vi.spyOn(h, "fileCopyPath");
    const user = await openBar();
    await resumes(user);
    const rows = await options();
    const last = rows.length - 1;
    // Plain End stays in the text.
    await user.keyboard("{End}");
    expect((await options())[0]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Control>}{End}{/Control}");
    expect((await options())[last]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Control>}{Home}{/Control}");
    expect((await options())[0]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{PageDown}");
    expect((await options())[Math.min(5, last)]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{PageUp}");
    expect((await options())[0]).toHaveAttribute("aria-selected", "true");

    // Ctrl+C with no text selected has the host copy the file's full path
    // (by id: the path itself never reaches the webview).
    await user.keyboard("{Control>}c{/Control}");
    await waitFor(() => expect(copyPath).toHaveBeenCalledWith(1));

    const n = rows.findIndex((o) => o.textContent?.includes("Resume 2023")) + 1;
    await user.keyboard(`{Alt>}[Digit${n}]{/Alt}`);
    await waitFor(() => expect(open).toHaveBeenCalledWith(2));
  });

  it("rows get kind headers and the footer shows the selected row's actions", async () => {
    await setupMockHost({ withKey: true, onboarded: true, windowKind: "island" });
    const user = await openBar();
    await resumes(user);
    const list = await screen.findByRole("listbox", { name: "Results" });
    expect(within(list).getAllByText("Files")[0]).toHaveClass("cmd-section");
    expect(within(list).getAllByText("Ask Wisp")[0]).toHaveClass("cmd-section");
    const footer = screen.getByRole("toolbar", { name: "Result actions" });
    expect(within(footer).getByRole("button", { name: /^open/i })).toHaveTextContent("Enter");
    expect(within(footer).getByRole("button", { name: /reveal in folder/i })).toBeVisible();
    expect(within(footer).getByRole("button", { name: "Settings" })).toBeVisible();
  });
});
