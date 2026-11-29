import { act, waitFor } from "@testing-library/preact";
import { useConversation } from "../../src/state/conversation";
import { useNotch } from "../../src/state/notch";
import { useSettings } from "../../src/state/settings";
import { useVoice } from "../../src/state/voice";
import { setupMockHost } from "../helpers";

describe("fixes from the bug hunt", () => {
  it("a new question while one streams replaces it instead of being lost", async () => {
    await setupMockHost({ withKey: true, onboarded: true, tokenDelay: 30 });
    const c = useConversation.getState();
    void c.ask("first question");
    await waitFor(() => expect(useConversation.getState().requestActive).toBe(true));
    await act(() => useConversation.getState().ask("second question"));
    const users = useConversation
      .getState()
      .messages.filter((m) => m.role === "user")
      .map((m) => m.text);
    expect(users.at(-1)).toBe("second question");
    // What was asked first isn't put back into the bar.
    expect(useConversation.getState().draft).toBe("");
  });

  it("New chat while thinking doesn't put the question back in the bar", async () => {
    await setupMockHost({ withKey: true, onboarded: true, tokenDelay: 200 });
    void useConversation.getState().ask("never mind");
    await waitFor(() => expect(useConversation.getState().requestActive).toBe(true));
    act(() => useConversation.getState().clear());
    await waitFor(() => expect(useConversation.getState().requestActive).toBe(false));
    expect(useConversation.getState().draft).toBe("");
  });

  it("speech from an older session can't end a new one", async () => {
    await setupMockHost({ withKey: true, onboarded: true, voice: "one two three four five" });
    await act(() => useVoice.getState().ask());
    expect(useVoice.getState().listening).toBe(true);
    act(() => useVoice.getState().done({ target: "bar", session: -1, text: "stale" }));
    act(() => useVoice.getState().done({ target: "app", text: "other target" }));
    expect(useVoice.getState().listening).toBe(true);
    act(() => useVoice.getState().cancel());
  });

  it("cancelling dictation tucks the notch back", async () => {
    await setupMockHost({ withKey: true, onboarded: true, voice: "a b c d e f g" });
    await act(() => useVoice.getState().dictate());
    expect(useNotch.getState().mode).toBe("peek");
    act(() => useVoice.getState().cancel());
    expect(useNotch.getState().mode).toBe("sliver");
  });

  it("two quick list changes both count", async () => {
    await setupMockHost({ withKey: true, onboarded: true });
    await act(() => useSettings.getState().load());
    const s = useSettings.getState();
    await act(async () => {
      await Promise.all([
        s.updateWith((cur) => ({ neverOverApps: [...cur.neverOverApps, "zoom"] })),
        s.updateWith((cur) => ({ neverOverApps: [...cur.neverOverApps, "teams"] })),
      ]);
    });
    const list = useSettings.getState().snapshot!.settings.neverOverApps;
    expect(list).toEqual(expect.arrayContaining(["zoom", "teams"]));
  });

  it("a focus timer's reminder is only closed once it has been shown", async () => {
    const h = await setupMockHost({ withKey: true, onboarded: true });
    const complete = vi.spyOn(h, "taskComplete");
    await useNotch.getState().startTimer(1);
    const id = useNotch.getState().timer!.taskId!;
    // The countdown in the notch ends first: the reminder must still fire.
    useNotch.getState().finishTimer();
    expect(complete).not.toHaveBeenCalled();
    await useNotch.getState().startTimer(1);
    const next = useNotch.getState().timer!.taskId!;
    // The reminder itself says it's due: now it's done.
    useNotch.getState().focusReminderDue(next);
    expect(complete).toHaveBeenCalledWith(next, true);
    expect(useNotch.getState().timer).toBeNull();
    // Also when the countdown already ended before the reminder arrived.
    useNotch.getState().focusReminderDue(id);
    expect(complete).toHaveBeenCalledWith(id, true);
  });

  it("a stopped focus timer isn't started late by a slow reminder", async () => {
    await setupMockHost({ withKey: true, onboarded: true });
    const n = useNotch.getState();
    const start = n.startTimer(25);
    await n.stopTimer();
    await start;
    expect(useNotch.getState().timer).toBeNull();
  });
});
