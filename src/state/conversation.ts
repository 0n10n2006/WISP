import { create } from "zustand";
import { host, type AskHandle } from "../services/host";
import { toWispError, type WispError } from "../services/errors";
import type { Attachment, ChatTurn, ContextKind, Source } from "../services/types";
import { SUCCESS_FLASH_MS } from "./orb";
import { useSettings } from "./settings";
import { toast } from "./toast";

export type MessageStatus = "streaming" | "done" | "stopped" | "failed";

export interface ActionNote {
  /** Present while waiting for the user's decision. */
  confirmId?: string;
  kind: string;
  description: string;
  status: "pending" | "done" | "scheduled" | "declined" | "rejected" | "failed";
  message?: string;
}

export interface Message {
  id: string;
  role: "user" | "model";
  text: string;
  status: MessageStatus;
  contextKind: ContextKind;
  /** Data URL thumbnail for screen-region questions. */
  imagePreview?: string;
  /** The full prompt when `text` shows a shorter label (e.g. clipboard requests). */
  sentText?: string;
  /** Desktop actions the model proposed during this answer. */
  actions?: ActionNote[];
  /** Web pages a grounded answer drew on. */
  sources?: Source[];
  /** The question was answered with Google Search. */
  web?: boolean;
  /** This answer read outside text (file names): what follows isn't only the user's. */
  outside?: boolean;
  /** Another model than the chosen one answered (its readable name). */
  via?: string;
  /** Something to know about this answer (e.g. answered without web search). */
  note?: string;
}

export interface AskOptions {
  contextKind?: ContextKind;
  attachments?: Attachment[];
  imagePreview?: string;
  useMemory?: boolean;
  /** What to show in the user's bubble when the prompt itself is long. */
  displayText?: string;
  /** Ground the answer with Google Search. */
  web?: boolean;
  /** Let the model think longer. */
  think?: boolean;
}

interface Pending {
  prompt: string;
  opts: AskOptions;
}

interface ConversationState {
  messages: Message[];
  requestActive: boolean;
  error: WispError | null;
  draft: string;
  successFlash: boolean;
  lastFailed: Pending | null;
  /** Per-conversation memory opt-out (FR-09). Resets with a new conversation. */
  memoryForChat: boolean;
  setMemoryForChat(v: boolean): void;
  setDraft(d: string): void;
  ask(prompt: string, opts?: AskOptions): Promise<void>;
  /** Show a question answered on this PC (no model involved). */
  localAnswer(question: string, answer: string): void;
  cancel(): void;
  retry(): Promise<void>;
  respondAction(confirmId: string, approved: boolean): void;
  dismissError(): void;
  setError(e: WispError): void;
  clear(): void;
}

let active: AskHandle | null = null;
/** The request in flight, settled once it has fully ended. */
let running: Promise<void> | null = null;
/** Each ask's number, so only the newest of several waiting ones runs. */
let askTurn = 0;
/** Requests stopped by Wisp itself (a new question, New chat): what was
 * typed for them isn't put back in the bar. */
const superseded = new WeakSet<AskHandle>();
const stopQuietly = () => {
  if (active) superseded.add(active);
  active?.cancel();
};

const scheduleFrame = (fn: () => void): number =>
  typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(fn)
    : (setTimeout(fn, 16) as unknown as number);
const cancelFrame = (id: number | null) => {
  if (id === null) return;
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
  else clearTimeout(id);
};
let flashTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

export function newId(prefix = "m"): string {
  seq += 1;
  const rand =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${seq}-${rand}`;
}

function historyFrom(messages: Message[]): ChatTurn[] {
  return messages
    .filter((m) => (m.status === "done" || m.status === "stopped") && m.text.trim())
    .map((m) => ({ role: m.role, text: m.sentText ?? m.text }));
}

export const useConversation = create<ConversationState>((set, get) => ({
  messages: [],
  requestActive: false,
  error: null,
  draft: "",
  successFlash: false,
  lastFailed: null,
  memoryForChat: true,

  setMemoryForChat: (memoryForChat) => set({ memoryForChat }),
  setDraft: (draft) => set({ draft }),

  async ask(prompt, opts = {}) {
    const text = prompt.trim();
    if (!text && !opts.attachments?.length) return;
    // A new question while one streams: stop that one and ask this. With
    // several queued up, the newest wins.
    const turn = ++askTurn;
    while (get().requestActive) {
      stopQuietly();
      await running;
      if (turn !== askTurn) return;
    }
    let ended = () => {};
    running = new Promise<void>((r) => (ended = r));
    const contextKind = opts.contextKind ?? "text";
    const history = historyFrom(get().messages);
    const userMsg: Message = {
      id: newId(),
      role: "user",
      text: opts.displayText ?? text,
      sentText: opts.displayText ? text : undefined,
      status: "done",
      contextKind,
      imagePreview: opts.imagePreview,
    };
    const modelMsg: Message = {
      id: newId(),
      role: "model",
      text: "",
      status: "streaming",
      contextKind,
      web: opts.web,
    };
    if (flashTimer) clearTimeout(flashTimer);
    set((s) => ({
      messages: [...s.messages, userMsg, modelMsg],
      requestActive: true,
      error: null,
      draft: "",
      successFlash: false,
      lastFailed: null,
    }));

    const patchModel = (fn: (m: Message) => Message) =>
      set((s) => ({ messages: s.messages.map((m) => (m.id === modelMsg.id ? fn(m) : m)) }));

    // Streamed text is applied at most once per frame so long answers stay smooth.
    let buffered = "";
    let frame: number | null = null;
    const flush = () => {
      frame = null;
      if (!buffered) return;
      const chunk = buffered;
      buffered = "";
      patchModel((m) => ({ ...m, text: m.text + chunk }));
    };
    const onDelta = (delta: string) => {
      buffered += delta;
      if (frame === null) frame = scheduleFrame(flush);
    };

    let handle: AskHandle;
    try {
      handle = host().ask(
        {
          requestId: newId("req"),
          prompt: text,
          history,
          attachments: opts.attachments ?? [],
          contextKind,
          useMemory: opts.useMemory ?? get().memoryForChat,
          enableTools: true,
          think: opts.think ?? false,
          web: opts.web ?? false,
          // Anything from outside earlier in the chat (a screen, the
          // clipboard, the web, an image, file names) may steer what the
          // model proposes now, so its actions are confirmed.
          outsideContent: get().messages.some(
            (m) =>
              m.contextKind === "screen" ||
              m.contextKind === "clipboard" ||
              m.web ||
              m.outside ||
              !!m.imagePreview,
          ),
        },
        onDelta,
        (ev) =>
          patchModel((m) => {
            if (ev.type === "sawOutside") return { ...m, outside: true };
            const notes = [...(m.actions ?? [])];
            if (ev.type === "actionProposed") {
              notes.push({
                confirmId: ev.id,
                kind: ev.kind,
                description: ev.description,
                status: "pending",
              });
            } else {
              const i = notes.findIndex((n) => n.kind === ev.kind && n.status === "pending");
              const note: ActionNote = {
                kind: ev.kind,
                description: ev.description,
                status: ev.outcome,
                message: ev.message,
              };
              if (i >= 0) notes[i] = note;
              else notes.push(note);
            }
            return { ...m, actions: notes };
          }),
      );
    } catch (e) {
      // The host couldn't even start: nothing is waiting on this one.
      set((s) => ({
        requestActive: false,
        error: toWispError(e),
        messages: s.messages.filter((m) => m.id !== modelMsg.id && m.id !== userMsg.id),
        draft: opts.displayText ? s.draft : text,
      }));
      ended();
      return;
    }
    active = handle;
    try {
      const result = await handle.result;
      cancelFrame(frame);
      flush();
      const chosen = useSettings.getState().snapshot?.settings.selectedModel;
      // With "Automatic" the model varies by design: mention it only when
      // the first choice was used up and another one answered.
      const differs = chosen === "auto" ? result.fellBack : result.model !== chosen;
      const via = result.model && chosen && differs ? result.modelLabel || result.model : undefined;
      patchModel((m) => ({
        ...m,
        text: result.text || m.text,
        status: "done",
        sources: result.sources?.length ? result.sources : undefined,
        via,
        note: result.note || undefined,
        outside: result.sawOutside || undefined,
      }));
      if (result.fellBack && result.skipped?.length)
        toast(
          `${result.skipped.join(", ")} is used up or busy, so ${result.modelLabel || result.model} answered.`,
          "neutral",
          4500,
        );
      set({ requestActive: false, successFlash: true });
      flashTimer = setTimeout(() => set({ successFlash: false }), SUCCESS_FLASH_MS);
    } catch (e) {
      cancelFrame(frame);
      flush();
      const err = toWispError(e);
      const current = get().messages.find((m) => m.id === modelMsg.id);
      const hasText = !!current?.text.trim();
      if (err.code === "cancelled") {
        set((s) => ({
          requestActive: false,
          messages: hasText
            ? s.messages.map((m) => (m.id === modelMsg.id ? { ...m, status: "stopped" } : m))
            : s.messages.filter((m) => m.id !== modelMsg.id && m.id !== userMsg.id),
          // Preserve what the user typed when nothing came back.
          draft: hasText || opts.displayText || superseded.has(handle) ? s.draft : text,
        }));
        return;
      }
      set((s) => ({
        requestActive: false,
        error: err,
        lastFailed: { prompt: text, opts },
        messages: hasText
          ? s.messages.map((m) => (m.id === modelMsg.id ? { ...m, status: "failed" } : m))
          : s.messages.filter((m) => m.id !== modelMsg.id && m.id !== userMsg.id),
        draft: hasText || s.draft || opts.displayText ? s.draft : text,
      }));
    } finally {
      if (active === handle) active = null;
      ended();
    }
  },

  cancel() {
    active?.cancel();
  },

  async retry() {
    const failed = get().lastFailed;
    if (!failed) return;
    set({ draft: "" });
    await get().ask(failed.prompt, failed.opts);
  },

  respondAction(confirmId, approved) {
    set((s) => ({
      messages: s.messages.map((m) => ({
        ...m,
        actions: m.actions?.map((a) =>
          a.confirmId === confirmId
            ? // Pending either way: the host's result replaces this note (a
              // decline that also set "declined" here showed up twice).
              { ...a, confirmId: undefined, status: "pending" }
            : a,
        ),
      })),
    }));
    void host()
      .respondAction(confirmId, approved)
      .catch(() => {
        // The host no longer knows this request (it expired): say so.
        set((s) => ({
          messages: s.messages.map((m) => ({
            ...m,
            actions: m.actions?.map((a) =>
              a.status === "pending" && !a.confirmId ? { ...a, status: "failed" } : a,
            ),
          })),
        }));
      });
  },

  localAnswer(question, answer) {
    if (get().requestActive) stopQuietly();
    const base = { status: "done" as const, contextKind: "text" as const };
    set((s) => ({
      error: null,
      messages: [
        ...s.messages,
        { ...base, id: newId(), role: "user", text: question },
        { ...base, id: newId(), role: "model", text: answer, note: "Answered on this PC" },
      ],
    }));
  },

  dismissError: () => set({ error: null }),
  setError: (error) => set({ error }),

  clear() {
    stopQuietly();
    set({ messages: [], error: null, lastFailed: null, successFlash: false, memoryForChat: true });
  },
}));
