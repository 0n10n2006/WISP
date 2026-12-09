// The single boundary between the UI and the desktop host.
// `tauriHost` talks to Rust; `mockHost` lets the whole UI run in a browser.

import type { WispError } from "./errors";
import type {
  VisualizerStatus,
  BrowserItem,
  BrowserTab,
  CurrencyRates,
  FilePreview,
  ProcInfo,
  FileHit,
  FilesStatus,
  PcInfo,
  InstalledApp,
  UpdateInfo,
  ActionAudit,
  ActionEvent,
  MemoryCategory,
  MemoryEntry,
  NewTask,
  Task,
  CaptureReady,
  SelectionRect,
  AskRequest,
  DeleteScope,
  RequestLog,
  StorageStats,
  AskResult,
  ConnectionReport,
  ScheduledAction,
  WinChange,
  WinSettingsState,
  FreeModel,
  ModelUsage,
  DeepPartial,
  IslandLayout,
  ModelInfo,
  Settings,
  SettingsSnapshot,
  ShortcutAction,
  AgentJob,
  AgentKind,
  Catalogue,
  ClipEntry,
  ControlsState,
  Highlight,
  HoldEvent,
  LaunchItem,
  MediaCommand,
  NowPlaying,
  OpenWindow,
  Cover,
  NotchMode,
  Point,
  PowerAction,
  SpeedResult,
  StatsSnapshot,
  WallpaperInfo,
  Weather,
  WeatherPlace,
  Heard,
  VoiceTarget,
} from "./types";

export type Unsubscribe = () => void;

export type WindowKind = "island" | "settings" | "overlay" | "highlight";

export interface AskHandle {
  result: Promise<AskResult>;
  cancel(): void;
}

export interface Host {
  readonly kind: "tauri" | "mock";
  windowKind(): WindowKind;
  initialTab(): string | null;

  getSettings(): Promise<SettingsSnapshot>;
  updateSettings(patch: DeepPartial<Settings>): Promise<SettingsSnapshot>;
  resetShortcuts(): Promise<SettingsSnapshot>;
  resetSettings(): Promise<SettingsSnapshot>;
  validateShortcut(accelerator: string): Promise<string>;
  onSettings(cb: (s: SettingsSnapshot) => void): Unsubscribe;

  setApiKey(key: string): Promise<SettingsSnapshot>;
  removeApiKey(): Promise<SettingsSnapshot>;
  testConnection(key?: string, model?: string): Promise<ConnectionReport>;
  /** Check an OpenRouter key (or the saved one); returns its free models. */
  testOpenrouterKey(key?: string): Promise<FreeModel[]>;
  setOpenrouterKey(key: string): Promise<SettingsSnapshot>;
  removeOpenrouterKey(): Promise<SettingsSnapshot>;
  /** Today's requests per model, and which are used up until when. */
  modelUsage(): Promise<ModelUsage[]>;
  listModels(): Promise<ModelInfo[]>;

  ask(
    req: AskRequest,
    onDelta: (text: string) => void,
    onAction?: (e: ActionEvent) => void,
  ): AskHandle;
  /** Answer a confirmation for a model-proposed action. */
  respondAction(id: string, approved: boolean): Promise<void>;

  /** Notch mode; `height` sizes the open bar to its content. */
  setIslandMode(mode: NotchMode, height?: number): Promise<IslandLayout>;
  onIslandLayout(cb: (l: IslandLayout) => void): Unsubscribe;
  /** Close the bar back to the sliver (or hide it when tucked). */
  hideIsland(): Promise<void>;
  setTucked(tucked: boolean): Promise<void>;
  onTucked(cb: (tucked: boolean) => void): Unsubscribe;
  /** The island lost focus (clicked elsewhere). */
  onBlur(cb: () => void): Unsubscribe;
  /** Warm up the connection to Gemini when the bar opens. */
  prewarm(): void;
  /** Hold-to-talk chords from the keyboard hook. */
  onHold(cb: (e: HoldEvent) => void): Unsubscribe;
  openSettings(tab?: string): Promise<void>;
  onSettingsTab(cb: (tab: string) => void): Unsubscribe;
  onFocusPrompt(cb: () => void): Unsubscribe;
  onShortcut(cb: (action: ShortcutAction) => void): Unsubscribe;
  quit(): Promise<void>;

  /** Select to Ask. */
  startCapture(): Promise<void>;
  overlayMonitor(): number;
  /** URL of the frozen screen for this overlay (an object URL on Tauri). */
  capturePreview(monitor: number): Promise<string>;
  /** Reverse image search on Google Lens (only the given PNG is sent). */
  reverseImageSearch(dataBase64: string): Promise<{ opened: boolean; pasted: boolean }>;
  /** The overlay painted its frozen screen; the host shows it. */
  captureOverlayReady(): void;
  /** A new capture reuses this (hidden) overlay. */
  onCaptureSession(cb: () => void): Unsubscribe;
  captureSelect(monitor: number, rect: SelectionRect): Promise<void>;
  captureSelectLasso(
    monitor: number,
    points: Point[],
    viewWidth: number,
    viewHeight: number,
  ): Promise<void>;
  captureCancel(): Promise<void>;
  /** Point at the on-screen element that answers the question. */
  showMe(question: string): Promise<Highlight[]>;
  highlightsGet(): Promise<Highlight[]>;
  onCaptureReady(cb: (c: CaptureReady) => void): Unsubscribe;
  onCaptureError(cb: (e: WispError) => void): Unsubscribe;

  /** Listen with Windows' speech recognizer: dictation is typed into the app
   * you were using; a spoken question fills Wisp's bar. */
  /** `session` comes back on every speech event, so late ones are told apart. */
  voiceStart(target: VoiceTarget, session: number): Promise<void>;
  /** Stop listening now, keeping what was heard. */
  voiceStop(): Promise<void>;
  /** Stop listening and forget what was heard. */
  voiceCancel(): Promise<void>;
  /** The words heard so far. */
  onSpeech(cb: (h: Heard) => void): Unsubscribe;
  /** Listening ended (after a pause, or when stopped). */
  onSpeechDone(cb: (h: Heard) => void): Unsubscribe;

  /** Reminders, memory, clipboard (local). */
  tasksList(includeCompleted: boolean): Promise<Task[]>;
  taskCreate(task: NewTask): Promise<Task>;
  taskUpdate(id: string, task: NewTask): Promise<Task>;
  taskComplete(id: string, completed: boolean): Promise<Task>;
  taskSnooze(id: string, until: string): Promise<Task>;
  taskDelete(id: string): Promise<boolean>;
  onReminderDue(cb: (t: Task) => void): Unsubscribe;
  memoryList(): Promise<MemoryEntry[]>;
  memoryAdd(content: string, category: MemoryCategory): Promise<MemoryEntry>;
  memoryUpdate(
    id: string,
    content: string,
    category: MemoryCategory,
    enabled: boolean,
  ): Promise<MemoryEntry>;
  memoryDelete(id: string): Promise<boolean>;
  /** Reads clipboard text once. Only call on an explicit user action. */
  clipboardRead(): Promise<string | null>;

  /** Start-menu apps that can be added to the allowlist. */
  installedApps(): Promise<InstalledApp[]>;
  /** Manual check against the project's GitHub releases. */
  checkForUpdates(): Promise<UpdateInfo>;
  /** Tell the host the UI booted (used by the packaged self-test). */
  uiReady(): void;
  onIslandVisibility(cb: (visible: boolean) => void): Unsubscribe;

  historyList(limit?: number): Promise<RequestLog[]>;
  actionsList(limit?: number): Promise<ActionAudit[]>;
  dataStats(): Promise<StorageStats>;
  dataDelete(scope: DeleteScope): Promise<StorageStats>;
  onDataChanged(cb: (scope: string) => void): Unsubscribe;
  diagnosticsReport(): Promise<string>;
  /** Saves to Downloads; returns the file path. */
  diagnosticsSave(): Promise<string>;

  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<void>;

  /** Dashboard: controls. */
  controlsState(): Promise<ControlsState>;
  /** What's playing (cheap, cached by the host). */
  nowPlaying(): Promise<NowPlaying | null>;
  setVolume(percent: number): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  mediaCommand(command: MediaCommand): Promise<void>;
  /** The lyrics visualizer (Stanza's Constellation lyrics over the desktop, for what's playing). */
  visualizerOpen(): Promise<boolean>;
  /** Opens or closes it; resolves to whether it is open. Fails if it isn't installed. */
  setVisualizer(open: boolean): Promise<boolean>;
  /** Fires when it opens or closes, including by itself. */
  onVisualizer(cb: (open: boolean) => void): Unsubscribe;
  /** Which overlay it runs and whether it can open (Settings). */
  visualizerStatus(): Promise<VisualizerStatus>;
  /** Choose stanza-overlay.exe in a native file picker; unchanged if cancelled. */
  visualizerChoose(): Promise<VisualizerStatus>;
  /** Forget the chosen overlay and use the bundled one. */
  visualizerUseBundled(): Promise<VisualizerStatus>;
  setRadio(kind: "wifi" | "bluetooth", on: boolean): Promise<void>;
  setDarkMode(dark: boolean): Promise<void>;
  /** Dashboard: stats, weather, network. */
  statsSnapshot(): Promise<StatsSnapshot>;
  speedTest(): Promise<SpeedResult>;
  weatherSearch(query: string): Promise<WeatherPlace[]>;
  weatherGet(): Promise<Weather | null>;
  /** Dashboard: clipboard history. */
  clipsList(kind?: "text" | "link"): Promise<ClipEntry[]>;
  clipPin(id: string, pinned: boolean): Promise<boolean>;
  clipDelete(id: string): Promise<boolean>;
  clipsClear(includePinned: boolean): Promise<number>;
  clipCopy(id: string): Promise<void>;
  /** Dashboard: launcher. */
  /** The launcher catalogue; `refresh` re-scans installed apps and games. */
  launcherList(refresh?: boolean): Promise<Catalogue>;
  launchItem(item: LaunchItem): Promise<void>;
  /** File search: names and places from the index, best first. */
  filesSearch(query: string, limit?: number): Promise<FileHit[]>;
  /** Open an indexed file (or show it in its folder) by id. */
  fileOpen(id: number): Promise<string>;
  fileReveal(id: number): Promise<string>;
  filesStatus(): Promise<FilesStatus>;
  filesRebuild(): Promise<FilesStatus>;
  /** Pick a folder in a native dialog and add it to the index. */
  filesFolderAdd(): Promise<FilesStatus>;
  filesFolderRemove(folder: string): Promise<FilesStatus>;
  onFilesIndex(cb: (s: FilesStatus) => void): Unsubscribe;
  /** A preview of an indexed file: thumbnail, first lines or folder contents. */
  filePreview(id: number): Promise<FilePreview>;
  /** Browsers with a profile on this PC. */
  browsersInstalled(): Promise<string[]>;
  /** Tabs open in browser windows right now. */
  browserTabs(): Promise<BrowserTab[]>;
  browserTabSwitch(id: number): Promise<void>;
  /** History and bookmarks matching `query`, best first. */
  browserSearch(query: string, limit?: number): Promise<BrowserItem[]>;
  browserOpen(id: number): Promise<void>;
  /** Running programs grouped by name. */
  processesList(): Promise<ProcInfo[]>;
  /** End every process with this name (the UI confirms first). */
  processEnd(name: string): Promise<string>;
  /** Exchange rates, fetched at most once a day. */
  currencyRates(): Promise<CurrencyRates>;
  /** Battery, disks, memory and the local address, read on this PC. */
  pcInfo(): Promise<PcInfo>;
  /** Dashboard: power (the UI confirms first). */
  powerAction(action: PowerAction): Promise<void>;
  /** Dashboard: wallpaper. */
  wallpaperInfo(): Promise<WallpaperInfo>;
  wallpaperThumb(path: string): Promise<string>;
  wallpaperPick(): Promise<string | null>;
  wallpaperSet(path: string): Promise<void>;
  /** Images in the user's wallpaper folders. */
  wallpaperList(): Promise<string[]>;
  /** Pick a folder in a native dialog and add it; returns the folders. */
  wallpaperFolderAdd(): Promise<string[]>;
  wallpaperFolderRemove(folder: string): Promise<string[]>;
  /** Set the next (or a random) wallpaper; returns its path. */
  wallpaperNext(shuffle: boolean): Promise<string | null>;
  /** Windows settings for the control centre. */
  winSettings(): Promise<WinSettingsState>;
  winSettingSet(change: WinChange): Promise<{ message: string }>;
  /** The Windows Settings page that covers `change`. */
  winSettingsPage(change: WinChange): Promise<string>;
  /** Confirmed actions waiting for their time. */
  scheduledList(): Promise<ScheduledAction[]>;
  scheduledCancel(id: string): Promise<boolean>;
  /** A delayed action ran. */
  onScheduledRan(
    cb: (r: { description: string; outcome: string; message: string }) => void,
  ): Unsubscribe;
  /** Agents. */
  agentStart(kind: AgentKind): Promise<AgentJob>;
  agentCancel(id: string): Promise<void>;
  agentsList(): Promise<AgentJob[]>;
  agentDelete(id: string): Promise<boolean>;
  agentOpen(id: string): Promise<void>;
  /** Process name of the app Wisp was summoned from (local only). */
  foregroundApp(): Promise<string | null>;
  /** The user's open windows (local only). */
  openWindows(): Promise<OpenWindow[]>;
  switchWindow(id: number): Promise<void>;
  /** Why the notch is hidden right now. */
  screenStatus(): Promise<Cover>;

  /** Release Wisp's shortcuts while the user records a new one. */
  pauseShortcuts(paused: boolean): void;
  /** Keep a redacted note of a script error or failed call in the local log. */
  reportError(message: string): void;
  /** `--self-test`: the host asks this window to run its UI scenario. */
  onSelfTestRun(cb: (section: string) => void): Unsubscribe;
  selfTestProbe(): Promise<SelfTestProbe>;
  selfTestAction(action: "summon" | "close" | "capture" | "capture-cancel"): Promise<void>;
  selfTestReport(section: string, steps: SelfTestStep[]): Promise<void>;
}

/** The island's real window, as the host sees it (self-test only). */
export interface SelfTestProbe {
  mode: "sliver" | "peek" | "open";
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  settingsOpen: boolean;
  overlays: number;
  focused: boolean;
}

export interface SelfTestStep {
  name: string;
  ok: boolean;
  detail?: string;
  optional?: boolean;
}

let current: Host | null = null;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function initHost(): Promise<Host> {
  if (current) return current;
  if (isTauri()) {
    const { createTauriHost } = await import("./tauriHost");
    current = createTauriHost();
  } else {
    const { createMockHost } = await import("./mockHost");
    current = createMockHost();
  }
  return current;
}

export function host(): Host {
  if (!current) throw new Error("Host not initialised");
  return current;
}

/** Test hook. */
export function setHost(h: Host | null): void {
  current = h;
}
