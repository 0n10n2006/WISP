import {
  forwardRef,
  Fragment,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { ContextMenu, type MenuAction } from "../../components/ContextMenu";
import { Icon, type IconName } from "../../components/Icon";
import { WispMark } from "../../components/WispMark";
import { useOrbState } from "../../hooks/useOrbState";
import { calculate } from "../../lib/calc";
import {
  barResults,
  fileQuery,
  fileResults,
  looksLikeQuestion,
  parseTag,
  TAG_LABELS,
  TAG_PREFIX,
  tagForWord,
  type BarExtras,
  type BarResult,
  type SearchTag,
} from "../../lib/commands";
import { invalidateCatalogue, useCatalogue } from "../../lib/catalogue";
import { toWispError } from "../../services/errors";
import { host } from "../../services/host";
import { DEFAULT_SCREEN_PROMPT, useCapture } from "../../state/capture";
import { useConversation } from "../../state/conversation";
import { insertText, useInsertTarget } from "../../state/insert";
import { useNotch } from "../../state/notch";
import { ORB_LABELS } from "../../state/orb";
import { useSettings } from "../../state/settings";
import { toast } from "../../state/toast";
import { spokenQuery, useVoice, voicePhase } from "../../state/voice";
import { VoiceMeter } from "./Peek";
import {
  chordLabel,
  type BrowserItem,
  type BrowserTab,
  type CurrencyRates,
  type FileHit,
  type FilePreview,
  type HoldChord,
  type OpenWindow,
  type ProcInfo,
} from "../../services/types";
import { PROCESSES_CHANGED, runResult } from "./actions";

export interface CommandBarHandle {
  focus(): void;
  /** Submit the current selection (or a pending screen capture). */
  submit(): void;
}

const NO_STARS: string[] = [];
const NO_FILES: FileHit[] = [];
const NO_PAGES: BrowserItem[] = [];
const NO_TABS: BrowserTab[] = [];
const NO_WINDOWS: OpenWindow[] = [];
const NO_SHORTCUTS: never[] = [];
const NO_RATES: CurrencyRates = { base: "EUR", date: "", rates: {} };
/** Wait this long after a keystroke before searching files. */
const FILE_SEARCH_DELAY = 60;
/** Rows PageUp/PageDown move by. */
const PAGE = 5;

/** Section headers over the results. */
const KIND_LABELS: Record<BarResult["kind"], string> = {
  command: "Commands",
  app: "Apps",
  window: "Windows",
  file: "Files",
  calc: "Calculator",
  web: "Web search",
  tab: "Tabs",
  history: "History",
  process: "Programs",
  ask: "Ask Wisp",
};

/** What Enter does to a result, in words. */
function primaryLabel(r: BarResult): string {
  switch (r.kind) {
    case "ask":
      return "Ask Wisp";
    case "calc":
      return "Copy";
    case "window":
    case "tab":
    case "process":
      return "Switch to";
    case "command":
      return "Run";
    default:
      return "Open";
  }
}

/** The text Ctrl+C copies and Insert pastes: a link or an answer. (A
 * file's path stays on the host: see `copyResult`.) */
function copyTextFor(r: BarResult | undefined): string | null {
  switch (r?.kind) {
    case "web":
      return r.url;
    case "history":
      return r.item.url;
    case "calc":
      return r.calc.copy || null;
    default:
      return null;
  }
}

/** Everything that can be done to a result, with its shortcut. */
function actionsFor(r: BarResult, insertApp: string | null): MenuAction[] {
  const list: MenuAction[] = [{ id: "open", label: primaryLabel(r), shortcut: "Enter" }];
  if (r.kind === "ask")
    list.push({ id: "think", label: "Ask, thinking harder", shortcut: "Shift+Enter" });
  if (r.kind === "file" || r.kind === "process")
    list.push({
      id: "alt",
      label: r.kind === "file" ? "Reveal in folder" : "End program",
      shortcut: "Ctrl+Enter",
    });
  const text = copyTextFor(r);
  if ((text && r.kind !== "calc") || r.kind === "file")
    list.push({
      id: "copy",
      label: r.kind === "file" ? "Copy path" : "Copy link",
      shortcut: "Ctrl+C",
    });
  if (text && insertApp)
    list.push({ id: "insert", label: `Insert into ${insertApp}`, shortcut: "Alt+Enter" });
  return list;
}

/** Whether Ctrl+C / Copy has something to copy for this result. */
function canCopy(r: BarResult | undefined): boolean {
  return r?.kind === "file" || copyTextFor(r) !== null;
}

/** Copy a result: a file's full path is copied by the host (the webview
 * never sees it), anything else as text. */
function copyResult(r: BarResult) {
  if (r.kind !== "file") {
    const text = copyTextFor(r);
    if (text) copy(text);
    return;
  }
  host()
    .fileCopyPath(r.file.id)
    .then(
      () => toast(`Copied the path of ${r.file.name}`, "success"),
      (e) => toast(toWispError(e).message, "warning", 3500),
    );
}

function copy(text: string) {
  host()
    .copyText(text)
    .then(
      () => toast(`Copied ${text}`, "success"),
      (e) => toast(toWispError(e).message, "warning", 3500),
    );
}

function fileIcon(kind: FileHit["kind"]): IconName {
  switch (kind) {
    case "folder":
      return "folder";
    case "image":
      return "image";
    case "video":
      return "play";
    case "audio":
      return "headphones";
    default:
      return "file";
  }
}
const holdTitle = (what: string, chord: HoldChord) =>
  chord === "off" ? what : `${what} (or tap ${chordLabel(chord)})`;
function resultIcon(r: BarResult): IconName {
  if (r.kind === "ask") return "spark";
  if (r.kind === "window") return "external";
  if (r.kind === "file") return fileIcon(r.file.kind);
  if (r.kind === "calc") return "grid";
  if (r.kind === "web") return "search";
  if (r.kind === "tab") return "globe";
  if (r.kind === "history") return r.item.kind === "bookmark" ? "star" : "link";
  if (r.kind === "process") return "cpu";
  if (r.kind === "app")
    return r.item.kind === "game" ? "play" : r.item.kind === "system" ? "settings" : "grid";
  switch (r.command.type) {
    case "power":
      return r.command.action === "lock"
        ? "lock"
        : r.command.action === "sleep"
          ? "sleep"
          : "power";
    case "timer":
    case "stopTimer":
      return "timer";
    case "remind":
      return "calendar";
    case "volume":
      return "volume";
    case "mute":
      return r.command.muted ? "mute" : "volume";
    case "media":
      return r.command.command === "next"
        ? "next"
        : r.command.command === "previous"
          ? "prev"
          : "play";
    case "darkMode":
      return r.command.dark ? "moon" : "sun";
    case "radio":
      return r.command.kind === "wifi" ? "wifi" : "bluetooth";
    case "wallpaper":
      return "shuffle";
    case "winSetting":
      switch (r.command.change.setting) {
        case "nightLight":
          return "nightlight";
        case "doNotDisturb":
          return "bell-off";
        case "brightness":
          return "brightness";
        case "powerMode":
          return "gauge";
        case "micMute":
          return "mic-off";
        case "outputDevice":
          return "headphones";
        case "desktopIcons":
          return "desktop";
        case "transparency":
          return "layers";
        case "accentColor":
          return "sun";
        default:
          return "taskbar";
      }
    case "showMe":
      return "target";
    case "research":
    case "replica":
      return "bot";
    case "selectArea":
      return "lasso";
    case "dictate":
      return "mic";
    case "tuck":
      return "chevron-up";
    default:
      return "chevron-right";
  }
}

export const CommandBar = forwardRef<CommandBarHandle, { onClose(): void }>(function CommandBar(
  { onClose },
  ref,
) {
  const input = useRef<HTMLInputElement>(null);
  const submitRef = useRef<() => void>(() => {});
  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    submit: () => submitRef.current(),
  }));
  const query = useNotch((n) => n.query);
  const setQuery = useNotch((n) => n.setQuery);
  // A search tag ("t:", "f:"…) shows as a chip; the input holds the rest.
  // It lives with the query, so it goes when a result runs or voice starts.
  const tag = useNotch((n) => n.tag);
  const setTag = useNotch((n) => n.setTag);
  const full = tag ? `${TAG_PREFIX[tag]} ${query}` : query;
  const chooseTag = (t: SearchTag, rest: string) => {
    bareTag.current = null;
    setTag(t);
    setQuery(rest, true);
    // Running programs and open tabs change: look again when asked for.
    if (t === "processes") setProcs(null);
    if (t === "tabs") setTabs(null);
  };
  // A tag typed as a bare "c:" might be the start of a drive path ("C:\\").
  const bareTag = useRef<string | null>(null);
  /** A file search started by Enter is under way (a second Enter waits). */
  const searching = useRef(false);
  const onInput = (value: string) => {
    if (tag && bareTag.current && !query && /^[\\/]/.test(value)) {
      // "C:" then "\\": a path after all, not the tag.
      const letter = bareTag.current;
      bareTag.current = null;
      setTag(null);
      setQuery(`${letter}:${value}`, true);
      return;
    }
    const parsed = tag ? null : parseTag(value);
    if (parsed?.tag) {
      const bare = /^\s*([a-z]):$/i.exec(value);
      chooseTag(parsed.tag, parsed.rest);
      bareTag.current = bare ? bare[1]! : null;
    } else {
      if (tag && value) bareTag.current = null;
      setQuery(value, true);
    }
  };
  const web = useNotch((n) => n.web);
  const think = useNotch((n) => n.think);
  const setWeb = useNotch((n) => n.setWeb);
  const setThink = useNotch((n) => n.setThink);
  const requestActive = useConversation((c) => c.requestActive);
  const cancel = useConversation((c) => c.cancel);
  const pending = useCapture((c) => c.pending);
  const starred = useSettings((s) => s.snapshot?.settings.starredApps ?? NO_STARS);
  const shortcuts = useSettings((s) => s.snapshot?.settings.globalShortcuts);
  const memoryOn = useSettings((s) => s.snapshot?.settings.useMemory ?? false);
  const memoryForChat = useConversation((c) => c.memoryForChat);
  const setMemoryForChat = useConversation((c) => c.setMemoryForChat);
  const insertApp = useInsertTarget((s) => s.app);
  const state = useOrbState();
  const catalogue = useCatalogue();
  // The highlighted row resets whenever the query changes.
  const [sel, setSel] = useState({ query: "", index: 0 });

  const awareness = useSettings((s) => s.snapshot?.settings.appAwareness ?? true);
  const holdOn = useSettings((s) => s.snapshot?.settings.holdToTalk ?? true);
  const holdDictate = useSettings(
    (s) => (holdOn ? s.snapshot?.settings.holdDictate : "off") ?? "ctrl+win",
  );
  const holdAsk = useSettings((s) => (holdOn ? s.snapshot?.settings.holdAsk : "off") ?? "win+alt");
  // Windows that are open right now, fetched once per bar open.
  const [openWindows, setWindows] = useState<OpenWindow[]>([]);
  const windows = awareness ? openWindows : NO_WINDOWS;
  useEffect(() => {
    if (!awareness) return;
    let live = true;
    host()
      .openWindows()
      .then((w) => live && setWindows(w))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [awareness]);

  // Files whose names match, from the host's index (a few ms per search).
  const indexOn = useSettings((s) => s.snapshot?.settings.indexFiles ?? true);
  const [found, setFound] = useState<{ query: string; files: FileHit[] }>({
    query: "",
    files: NO_FILES,
  });
  const fileText =
    !indexOn || pending
      ? null
      : tag === "files"
        ? query.trim() || null
        : tag
          ? null
          : fileQuery(query);
  useEffect(() => {
    if (!fileText) return;
    let live = true;
    const t = setTimeout(() => {
      host()
        .filesSearch(fileText, 8)
        .then((files) => live && setFound({ query: full, files }))
        .catch(() => {});
    }, FILE_SEARCH_DELAY);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fileText, full]);

  // Browser tabs (once per open), history and bookmarks (as you type),
  // running programs (when asked for) and exchange rates (when converting).
  const browserOn = useSettings((s) => s.snapshot?.settings.browserSearch ?? true);
  const webShortcuts = useSettings((s) => s.snapshot?.settings.webShortcuts ?? NO_SHORTCUTS);
  // Tabs are read from the browsers' windows, which takes a moment: only
  // when they're searched for, once per open (and again on "t:").
  const [openTabs, setTabs] = useState<BrowserTab[] | null>(null);
  const tabs = browserOn && openTabs ? openTabs : NO_TABS;
  const wantTabs = browserOn && (tag === "tabs" || (!tag && query.trim().length >= 3));
  useEffect(() => {
    if (!wantTabs || openTabs) return;
    let live = true;
    host()
      .browserTabs()
      .then((t) => live && setTabs(t))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wantTabs, openTabs]);
  const [pages, setPages] = useState<{ query: string; pages: BrowserItem[] }>({
    query: "",
    pages: NO_PAGES,
  });
  const pageText = !browserOn
    ? null
    : tag === "history"
      ? query.trim() || null
      : !tag && query.trim().length >= 3 && !looksLikeQuestion(query)
        ? query.trim()
        : null;
  useEffect(() => {
    if (!pageText) return;
    let live = true;
    const t = setTimeout(() => {
      host()
        .browserSearch(pageText, 6)
        .then((p) => live && setPages({ query: full, pages: p }))
        .catch(() => {});
    }, FILE_SEARCH_DELAY + 20);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pageText, full]);
  const [procs, setProcs] = useState<ProcInfo[] | null>(null);
  const wantProcs = tag === "processes" || (!tag && query.trim().length >= 3);
  useEffect(() => {
    if (!wantProcs || procs) return;
    let live = true;
    host()
      .processesList()
      .then((p) => live && setProcs(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wantProcs, procs]);
  // A program was ended: the list is out of date.
  useEffect(() => {
    const refresh = () => setProcs(null);
    window.addEventListener(PROCESSES_CHANGED, refresh);
    return () => window.removeEventListener(PROCESSES_CHANGED, refresh);
  }, []);
  const [rates, setRates] = useState<CurrencyRates | null>(null);
  const needRates = !rates && /getting today's rates/.test(calculate(full)?.hint ?? "");
  useEffect(() => {
    if (!needRates) return;
    let live = true;
    host()
      .currencyRates()
      .then((r) => live && setRates(r))
      // No rates (offline): stop waiting, so the bar offers to ask instead.
      .catch(() => live && setRates(NO_RATES));
    return () => {
      live = false;
    };
  }, [needRates]);
  const extras: BarExtras = useMemo(
    () => ({
      tabs,
      history: pages.query === full ? pages.pages : NO_PAGES,
      processes: procs ?? [],
      shortcuts: webShortcuts,
      rates,
    }),
    [tabs, pages, full, procs, webShortcuts, rates],
  );

  // Asking by voice: the words heard fill the input; when Windows hears a
  // pause, the question runs like pressing Enter.
  const listening = useVoice((v) => v.listening && v.target === "bar");
  const finished = useVoice((v) => v.finished);
  useEffect(() => {
    if (listening) input.current?.focus();
  }, [listening]);
  useEffect(() => {
    const spoken = finished === null ? null : useVoice.getState().takeFinished();
    const q = spoken === null ? "" : spokenQuery(spoken);
    if (!q) return;
    setQuery(q);
    // "Open my resume": look the file up first, so the top result is right.
    const fq = indexOn ? fileQuery(q) : null;
    void (fq ? host().filesSearch(fq, 8) : Promise.resolve(NO_FILES))
      .catch(() => NO_FILES)
      .then((files) => {
        const items = catalogue?.items ?? [];
        const recent = catalogue?.recent ?? [];
        const top = barResults(q, items, starred, recent, windows, files, extras)[0];
        if (top) void runResult(top, { web, think });
      });
  }, [finished, catalogue, starred, windows, web, think, setQuery, indexOn, extras]);
  // Only asking by voice belongs to the bar: dictation into an app goes on.
  useEffect(
    () => () => {
      if (useVoice.getState().target === "bar") useVoice.getState().cancel();
    },
    [],
  );

  const results = useMemo(() => {
    if (pending) return [];
    const items = catalogue?.items ?? [];
    const recent = catalogue?.recent ?? [];
    const fresh = indexOn && found.query === full;
    const files = fresh ? found.files : NO_FILES;
    const list = barResults(full, items, starred, recent, windows, files, extras);
    // While the next search runs, the last matches stay at the bottom (no flicker).
    const stale = !fresh && fileText ? found.files : NO_FILES;
    return stale.length ? [...list, ...fileResults(stale)] : list;
  }, [full, catalogue, starred, pending, windows, found, indexOn, fileText, extras]);
  // Rows can shrink under the highlight (a search came back): stay on the list.
  const selected = sel.query === full ? Math.min(sel.index, Math.max(0, results.length - 1)) : 0;

  // A preview of the selected file, a moment after it's selected.
  const current = results[selected];
  const previewId = current?.kind === "file" ? current.file.id : null;
  const [preview, setPreview] = useState<{ id: number; data: FilePreview } | null>(null);
  useEffect(() => {
    if (previewId === null) return;
    let live = true;
    const t = setTimeout(() => {
      host()
        .filePreview(previewId)
        .then((data) => live && setPreview({ id: previewId, data }))
        .catch(() => {});
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [previewId]);
  const shownPreview =
    current?.kind === "file" && preview?.id === current.file.id ? preview.data : null;

  const submit = (r: BarResult | undefined) => {
    if (pending) {
      const prompt = query.trim() || DEFAULT_SCREEN_PROMPT;
      useCapture.getState().setPending(null);
      setQuery("");
      void useConversation.getState().ask(prompt, {
        contextKind: "screen",
        attachments: [{ mimeType: pending.mimeType, dataBase64: pending.dataBase64 }],
        imagePreview: pending.dataUrl,
        web,
        think,
      });
      return;
    }
    if (!r) return;
    // Only the default (top) row waits for files: a row the user picked runs.
    if (fileText && found.query !== full && r === results[0]) {
      if (searching.current) return;
      searching.current = true;
      // Enter before the file search came back: look first, so "open budget"
      // opens the file instead of asking about it.
      const q = full;
      void host()
        .filesSearch(fileText, 8)
        .catch(() => NO_FILES)
        .then((files) => {
          const top = barResults(
            q,
            catalogue?.items ?? [],
            starred,
            catalogue?.recent ?? [],
            windows,
            files,
            extras,
          )[0];
          if (top?.kind === "app") invalidateCatalogue();
          if (top) void runResult(top, { web, think });
        })
        .finally(() => {
          searching.current = false;
        });
      return;
    }
    if (r.kind === "app") invalidateCatalogue();
    void runResult(r, { web, think });
  };

  useEffect(() => {
    submitRef.current = () => submit(results[selected]);
  });

  /** Run one of `actionsFor(r)` (from the footer or the menu). */
  const runAction = (id: string, r: BarResult) => {
    const text = copyTextFor(r);
    if (id === "open") submit(r);
    else if (id === "think") void runResult(r, { web, think: true });
    else if (id === "alt") void runResult(r, { web, think, alt: true });
    else if (id === "copy") copyResult(r);
    else if (id === "insert" && text) void insertText(text);
  };

  // The actions menu (right-click, Shift+F10, the Menu key). It keeps the
  // result itself: rows can move under it while it's open.
  const [menu, setMenu] = useState<{ r: BarResult; x: number; y: number } | null>(null);
  const openMenuAtRow = () => {
    if (!current) return;
    const row = document.getElementById(`bar-r-${selected}`)?.getBoundingClientRect();
    setMenu({ r: current, x: (row?.left ?? 0) + 40, y: row?.bottom ?? 0 });
  };
  const closeMenu = () => {
    setMenu(null);
    input.current?.focus();
  };

  // Keep the highlighted row in view (keys can jump past the visible ones).
  useEffect(() => {
    document.getElementById(`bar-r-${selected}`)?.scrollIntoView?.({ block: "nearest" });
  }, [selected, full]);

  const moveTo = (i: number) =>
    setSel({ query: full, index: Math.max(0, Math.min(results.length - 1, i)) });

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (listening) {
      // Holding the voice keys (Win+Alt) repeats them here: that's not typing.
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        useVoice.getState().cancel();
        return;
      }
      if (e.key === "Enter") {
        // Ask what was said so far, now.
        e.preventDefault();
        useVoice.getState().stop();
        return;
      }
      const typing =
        !e.repeat &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete");
      if (!typing) return;
      // Typing while Wisp listens means editing: stop listening, keep the words.
      useVoice.getState().cancel();
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const plain = !ctrl && !e.altKey && !e.shiftKey;
    const box = e.currentTarget;
    const pick = e.altKey && !ctrl ? /^Digit([1-9])$/.exec(e.code) : null;
    if (ctrl && !e.altKey && e.key.toLowerCase() === "w") {
      // Ctrl+W adds (or removes) the web for this question.
      e.preventDefault();
      setWeb(!web);
    } else if (
      ctrl &&
      e.key.toLowerCase() === "c" &&
      box.selectionStart === box.selectionEnd &&
      current &&
      canCopy(current)
    ) {
      // Ctrl+C with no text selected copies the result's path, link or answer.
      e.preventDefault();
      copyResult(current);
    } else if (pick && results[Number(pick[1]) - 1]) {
      // Alt+1…9 runs that row.
      e.preventDefault();
      submit(results[Number(pick[1]) - 1]);
    } else if (
      current &&
      !pending &&
      ((e.key === "F10" && e.shiftKey && !ctrl && !e.altKey) || e.key === "ContextMenu")
    ) {
      e.preventDefault();
      openMenuAtRow();
    } else if (
      ctrl &&
      !e.shiftKey &&
      !e.altKey &&
      results.length &&
      (e.key === "Home" || e.key === "End")
    ) {
      // Ctrl+Home/End jump in the list; plain Home/End stay with the text.
      e.preventDefault();
      moveTo(e.key === "Home" ? 0 : results.length - 1);
    } else if (plain && results.length && (e.key === "PageUp" || e.key === "PageDown")) {
      e.preventDefault();
      moveTo(selected + (e.key === "PageUp" ? -PAGE : PAGE));
    } else if (e.key === "Backspace" && tag && !query) {
      // Backspace on an empty search removes the tag.
      e.preventDefault();
      bareTag.current = null;
      setTag(null);
    } else if (e.key === "ArrowDown" && results.length) {
      e.preventDefault();
      setSel({ query: full, index: (selected + 1) % results.length });
    } else if (e.key === "ArrowUp" && results.length) {
      e.preventDefault();
      setSel({ query: full, index: (selected - 1 + results.length) % results.length });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[selected];
      // Alt+Enter puts a result (or the last answer) into the app the user came from.
      const toInsert = e.altKey && insertApp && !pending ? insertable(r, query) : "";
      if (toInsert) void insertText(toInsert);
      // Shift+Enter asks with "think harder" for this one question.
      else if (e.shiftKey && r?.kind === "ask") void runResult(r, { web, think: true });
      // Ctrl+Enter: show a file in its folder, or end a program.
      else if ((e.ctrlKey || e.metaKey) && (r?.kind === "file" || r?.kind === "process"))
        void runResult(r, { web, think, alt: true });
      else submit(r);
    } else if (e.key === "Tab" && !tag && tagForWord(query) && !e.shiftKey) {
      // "tabs" + Tab searches tabs only.
      e.preventDefault();
      chooseTag(tagForWord(query)!, "");
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (requestActive) cancel();
      else if (pending) useCapture.getState().setPending(null);
      else onClose();
    }
  };

  const actions = current ? actionsFor(current, insertApp) : [];
  // Headers only help when there's more than one kind of row.
  const grouped = results.some((r) => r.kind !== results[0]!.kind);
  const listId = "bar-results";
  const activeId = results[selected] ? `bar-r-${selected}` : undefined;
  const placeholder = pending
    ? "Ask about this area (optional)"
    : listening
      ? "Speak now…"
      : "Ask or type a command…";

  return (
    <div className="cmd">
      <div className="cmd-row">
        <span className="cmd-mark" title={ORB_LABELS[state]}>
          <WispMark state={state} size={22} />
        </span>
        {tag && (
          <button
            className="cmd-tag"
            onClick={() => {
              setTag(null);
              input.current?.focus();
            }}
            aria-label={`Searching ${TAG_LABELS[tag]}. Remove`}
            title="Remove (Backspace)"
          >
            {TAG_LABELS[tag]}
            <Icon name="close" size={12} />
          </button>
        )}
        <input
          ref={input}
          className="cmd-input"
          value={query}
          onChange={(e) => onInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label="Ask Wisp or search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          spellCheck={false}
          autoComplete="off"
          maxLength={8000}
        />
        <span className="sr-only" aria-live="polite">
          {ORB_LABELS[state]}
        </span>
        {requestActive ? (
          <button
            className="icon-btn stop"
            onClick={cancel}
            aria-label="Stop answer"
            title="Stop (Esc)"
          >
            <Icon name="stop" size={16} />
          </button>
        ) : (
          <div className="cmd-tools" role="toolbar" aria-label="Options">
            <button
              className={`chip-toggle ${web ? "on" : ""}`}
              aria-pressed={web}
              onClick={() => setWeb(!web)}
              title="Search the web for this answer (Ctrl+W)"
            >
              <Icon name="globe" size={15} />
              <span>Web</span>
            </button>
            <button
              className={`chip-toggle ${think ? "on" : ""}`}
              aria-pressed={think}
              onClick={() => setThink(!think)}
              title="Think harder: slower, better for tricky questions (Shift+Enter)"
            >
              <Icon name="spark" size={15} />
              <span>Think</span>
            </button>
            <span className="cmd-sep" aria-hidden />
            <button
              className="icon-btn icon-btn-small"
              onClick={() => void host().startCapture()}
              aria-label="Select an area to ask about"
              title={`Circle or select an area${shortcuts?.selectToAsk ? ` (${shortcuts.selectToAsk})` : ""}`}
            >
              <Icon name="lasso" size={17} />
            </button>
            <button
              className="icon-btn icon-btn-small"
              onClick={() => void useVoice.getState().dictate()}
              aria-label="Dictate"
              title={holdTitle("Dictate", holdDictate)}
            >
              <Icon name="mic" size={17} />
            </button>
            <button
              className="icon-btn icon-btn-small"
              onClick={() => void useVoice.getState().ask()}
              aria-label="Ask by voice"
              title={holdTitle("Ask by voice", holdAsk)}
            >
              <Icon name="talk" size={17} />
            </button>
          </div>
        )}
      </div>
      {listening && <VoiceHint />}
      {results.length > 0 && (
        <div className="cmd-body">
          <ul className="cmd-results" id={listId} role="listbox" aria-label="Results">
            {results.map((r, i) => (
              <Fragment key={`${r.kind}-${r.id}`}>
                {grouped && r.kind !== results[i - 1]?.kind && (
                  <li className="cmd-section" role="presentation" aria-hidden>
                    {KIND_LABELS[r.kind]}
                  </li>
                )}
                <li
                  id={`bar-r-${i}`}
                  role="option"
                  aria-selected={i === selected}
                  className={`cmd-result ${i === selected ? "selected" : ""}`}
                  onMouseMove={() => i !== selected && setSel({ query: full, index: i })}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => submit(r)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setSel({ query: full, index: i });
                    setMenu({ r, x: e.clientX, y: e.clientY });
                  }}
                >
                  <span className={`cmd-result-icon kind-${r.kind}`}>
                    <Icon name={resultIcon(r)} size={16} />
                  </span>
                  <span className="cmd-result-title">{r.title}</span>
                  <span className="cmd-result-hint">
                    {r.kind !== "ask"
                      ? r.hint
                      : web
                        ? "Ask with web"
                        : think
                          ? "Ask, thinking harder"
                          : "Ask Wisp"}
                  </span>
                </li>
              </Fragment>
            ))}
          </ul>
          {current?.kind === "file" && (
            <FilePreviewPane file={current.file} preview={shownPreview} />
          )}
        </div>
      )}
      {/* The selected result's actions, then the bar's own tools. While an
          answer streams, Stop (Esc) stands in for them, as before. */}
      {!requestActive && (
        <div className="cmd-footer" role="toolbar" aria-label="Result actions">
          {current &&
            !pending &&
            actions.slice(0, 3).map((a, n) => (
              <button
                key={a.id}
                className={`cmd-footer-action ${n === 0 ? "primary" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => runAction(a.id, current)}
              >
                {a.label} <kbd>{a.shortcut}</kbd>
              </button>
            ))}
          {current && !pending && (
            <button
              className="cmd-footer-action"
              onMouseDown={(e) => e.preventDefault()}
              onClick={openMenuAtRow}
            >
              Actions <kbd>Shift+F10</kbd>
            </button>
          )}
          <span className="cmd-footer-end">
            {memoryOn && (
              <button
                className={`icon-btn icon-btn-tiny ${memoryForChat ? "icon-btn-on" : ""}`}
                onClick={() => setMemoryForChat(!memoryForChat)}
                aria-label="Use memory in this conversation"
                aria-pressed={memoryForChat}
                title={
                  memoryForChat
                    ? "Memory is used in this conversation. Click to turn off."
                    : "Memory is off for this conversation."
                }
              >
                <Icon name="memory" size={14} />
              </button>
            )}
            <button
              className="icon-btn icon-btn-tiny"
              onClick={() => void host().openSettings()}
              aria-label="Settings"
              title="Settings"
            >
              <Icon name="settings" size={14} />
            </button>
            <button
              className="icon-btn icon-btn-tiny"
              onClick={onClose}
              aria-label="Close"
              title="Close (Esc)"
            >
              <Icon name="chevron-up" size={14} />
            </button>
          </span>
        </div>
      )}
      {menu && (
        <ContextMenu
          label={`Actions for ${menu.r.title}`}
          actions={actionsFor(menu.r, insertApp)}
          onPick={(id) => runAction(id, menu.r)}
          x={menu.x}
          y={menu.y}
          within=".bar"
          onClose={closeMenu}
        />
      )}
    </div>
  );
});

/** What Alt+Enter inserts: the result's path, link or answer, or (nothing typed) the last answer. */
function insertable(r: BarResult | undefined, query: string): string {
  if (r) return copyTextFor(r) ?? "";
  if (query.trim()) return "";
  const last = useConversation.getState().messages.at(-1);
  return last?.role === "model" && last.status !== "streaming" ? last.text : "";
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** What the selected file looks like, beside the results. */
function FilePreviewPane({ file, preview }: { file: FileHit; preview: FilePreview | null }) {
  const date = new Date(file.modified).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return (
    <aside className="cmd-preview" aria-label={`Preview of ${file.name}`}>
      {preview?.kind === "image" && preview.image && (
        <img className="cmd-preview-img" src={preview.image} alt="" />
      )}
      {preview?.kind === "text" && <pre className="cmd-preview-text">{preview.text}</pre>}
      {preview?.kind === "folder" && (
        <ul className="cmd-preview-list">
          {(preview.entries ?? []).map((e) => (
            <li key={e}>{e}</li>
          ))}
          {!preview.entries?.length && <li className="muted">Empty folder</li>}
        </ul>
      )}
      {!preview && <div className="cmd-preview-placeholder" aria-hidden />}
      <p className="cmd-preview-name">{file.name}</p>
      <p className="cmd-preview-meta">
        {file.folder || "Folder"}
        <br />
        {file.kind === "folder" ? date : `${formatSize(file.size)} · ${date}`}
      </p>
    </aside>
  );
}

/** While asking by voice: are you being heard, and how to finish. */
function VoiceHint() {
  const live = useVoice((v) => v.live);
  const heardAt = useVoice((v) => v.heardAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, []);
  const phase = voicePhase({ listening: true, live, heardAt }, now);
  return (
    <p className={`voice-hint voice-${phase}`} role="status">
      <VoiceMeter phase={phase} />
      <span>
        {phase === "waiting"
          ? "Listening — start talking. Tap the keys or click the mic to stop."
          : phase === "hearing"
            ? "Hearing you…"
            : "Pause a moment and Wisp asks. Type to edit instead."}
      </span>
    </p>
  );
}
