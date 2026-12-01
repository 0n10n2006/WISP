import { act, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { App } from "../../src/App";
import { useSettings } from "../../src/state/settings";
import { setupMockHost } from "../helpers";

describe("settings window", () => {
  it("walks through first-run setup", async () => {
    await setupMockHost({ windowKind: "settings" });
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("heading", { name: /meet wisp/i })).toBeInTheDocument();
    expect(screen.getByText(/free tier, google may use prompts/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /continue/i }));

    const input = screen.getByLabelText(/api key/i);
    await user.type(input, "bad-key-000000000000000000");
    await user.click(screen.getByRole("button", { name: /test & save/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/rejected/i);

    await user.clear(input);
    await user.type(input, "AIzaGOOD-key-0000000000000000000");
    await user.click(screen.getByRole("button", { name: /test & save/i }));
    expect(await screen.findByRole("heading", { name: /choose a model/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /finish setup/i }));
    expect(await screen.findByRole("heading", { name: /you're set/i })).toBeInTheDocument();
    expect(useSettings.getState().snapshot?.settings.onboardingComplete).toBe(true);
    expect(useSettings.getState().snapshot?.hasApiKey).toBe(true);
    await user.click(screen.getByRole("button", { name: /done/i }));
    expect(await screen.findByRole("heading", { name: "General" })).toBeInTheDocument();
  });

  it("switches theme immediately", async () => {
    await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("radio", { name: "Light" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
  });

  it("rejects conflicting shortcuts and can reset them", async () => {
    await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Voice & shortcuts" }));
    const dictation = screen.getByRole("button", { name: /^dictation:/i });
    await user.click(dictation);
    await user.keyboard("{Control>}{Alt>}[Space]{/Alt}{/Control}");
    await user.click(screen.getByRole("button", { name: /save shortcuts/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/assigned to both/i);
    await user.click(screen.getByRole("button", { name: /reset to defaults/i }));
    expect(await screen.findByText(/reset to defaults\./i)).toBeInTheDocument();
    expect(
      within(screen.getByRole("button", { name: /^dictation:/i })).getByText("Ctrl+Shift+D"),
    ).toBeInTheDocument();
  });

  it("asks before removing the API key", async () => {
    await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Model" }));
    await user.click(screen.getByRole("button", { name: /remove key/i }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Remove key" }));
    await waitFor(() => expect(useSettings.getState().snapshot?.hasApiKey).toBe(false));
  });

  it("saves an OpenRouter key without ever showing it, and picks a free model", async () => {
    const h = await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const save = vi.spyOn(h, "setOpenrouterKey");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Model" }));
    expect(screen.getByRole("switch", { name: /switch models automatically/i })).toBeChecked();
    const input = screen.getByLabelText(/^openrouter key/i);
    expect(input).toHaveAttribute("type", "password");

    await user.type(input, "not-a-real-key-000000");
    const form = input.closest("form")!;
    await user.click(within(form as HTMLElement).getByRole("button", { name: /test & save/i }));
    expect(await screen.findByText(/starts with sk-or-/i)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "sk-or-v1-0123456789abcdef0123");
    await user.click(within(form as HTMLElement).getByRole("button", { name: /test & save/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("sk-or-v1-0123456789abcdef0123"));
    expect(await screen.findByText(/2 free models available/i)).toBeInTheDocument();
    expect(useSettings.getState().snapshot?.hasOpenrouterKey).toBe(true);
    expect(screen.getByLabelText(/^replace openrouter key/i)).toHaveValue("");
    expect(document.body.textContent).not.toContain("sk-or-v1-0123456789abcdef0123");

    await user.selectOptions(
      screen.getByLabelText(/free model/i),
      "meta-llama/llama-3.3-70b-instruct:free",
    );
    await waitFor(() =>
      expect(useSettings.getState().snapshot?.settings.openrouterModel).toBe(
        "meta-llama/llama-3.3-70b-instruct:free",
      ),
    );
    await user.click(screen.getByRole("switch", { name: /use openrouter for simple jobs/i }));
    await waitFor(() =>
      expect(useSettings.getState().snapshot?.settings.simpleViaOpenrouter).toBe(false),
    );
  });

  it("voice settings point to Windows speech recognition", async () => {
    const h = await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const launch = vi.spyOn(h, "launchItem");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Voice & shortcuts" }));
    expect(screen.getByText(/listens with Windows' speech recognition/i)).toBeInTheDocument();
    expect(screen.queryByText(/whisper/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Windows speech settings" }));
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ target: "ms-settings:privacy-speech" }),
    );
  });

  it("maps old tab ids to their category and moves between categories with arrows", async () => {
    const h = await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const user = userEvent.setup();
    render(<App />);
    const general = await screen.findByRole("tab", { name: "General" });
    expect(general).toHaveAttribute("aria-selected", "true");

    await act(() => h.openSettings("shortcuts"));
    const voice = screen.getByRole("tab", { name: "Voice & shortcuts" });
    expect(voice).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: /save shortcuts/i })).toBeInTheDocument();

    voice.focus();
    await user.keyboard("{ArrowDown}");
    const search = screen.getByRole("tab", { name: "Search & actions" });
    expect(search).toHaveFocus();
    expect(search).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("radio", { name: "Only when it's risky" })).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "About" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Home}");
    expect(general).toHaveAttribute("aria-selected", "true");
  });

  it("chooses when Wisp asks before acting", async () => {
    await setupMockHost({ windowKind: "settings", withKey: true, onboarded: true });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("tab", { name: "Search & actions" }));
    expect(screen.getByRole("radio", { name: "Only when it's risky" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Always" }));
    await waitFor(() =>
      expect(useSettings.getState().snapshot?.settings.confirmActions).toBe("always"),
    );
  });
});
