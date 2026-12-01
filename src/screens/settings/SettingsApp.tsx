import { useEffect, useRef, useState, type ComponentType } from "react";
import { Icon, type IconName } from "../../components/Icon";
import { WispMark } from "../../components/WispMark";
import { ToastHost } from "../../components/Toast";
import { host } from "../../services/host";
import type { SettingsSnapshot } from "../../services/types";
import { useSettings } from "../../state/settings";
import { DataTab, HistoryTab } from "./DataTabs";
import { ActionsTab, MemoryTab, RemindersTab } from "./LocalTabs";
import { Onboarding } from "./Onboarding";
import { FocusTab } from "./FocusTab";
import { NotchTab } from "./NotchTab";
import { SearchTab } from "./SearchTab";
import { VoiceTab } from "./VoiceTab";
import { AboutTab, GeneralTab, ModelTab, PrivacyTab, ShortcutsTab } from "./tabs";

export interface TabDef {
  id: string;
  label: string;
  component: ComponentType;
}

interface CategoryDef {
  id: string;
  label: string;
  icon: IconName;
  tabs: TabDef[];
}

/** Later milestones append tabs here (History, Memory, Reminders, …). */
export const EXTRA_TABS: TabDef[] = [];

const BASE_CATEGORIES: CategoryDef[] = [
  {
    id: "general",
    label: "General",
    icon: "settings",
    tabs: [
      { id: "general", label: "General", component: GeneralTab },
      { id: "notch", label: "Notch & personality", component: NotchTab },
      { id: "focus", label: "Games & focus", component: FocusTab },
    ],
  },
  {
    id: "model",
    label: "Model",
    icon: "spark",
    tabs: [{ id: "model", label: "Model", component: ModelTab }],
  },
  {
    id: "voice",
    label: "Voice & shortcuts",
    icon: "mic",
    tabs: [
      { id: "voice", label: "Voice & dictation", component: VoiceTab },
      { id: "shortcuts", label: "Shortcuts", component: ShortcutsTab },
    ],
  },
  {
    id: "search",
    label: "Search & actions",
    icon: "search",
    tabs: [
      { id: "search", label: "Search", component: SearchTab },
      { id: "actions", label: "Actions", component: ActionsTab },
    ],
  },
  {
    id: "reminders",
    label: "Reminders & memory",
    icon: "calendar",
    tabs: [
      { id: "reminders", label: "Reminders", component: RemindersTab },
      { id: "memory", label: "Memory", component: MemoryTab },
    ],
  },
  {
    id: "privacy",
    label: "Privacy & data",
    icon: "lock",
    tabs: [
      { id: "privacy", label: "Privacy", component: PrivacyTab },
      { id: "history", label: "History", component: HistoryTab },
      { id: "data", label: "Data", component: DataTab },
    ],
  },
];

const ABOUT_CATEGORY: CategoryDef = {
  id: "about",
  label: "About",
  icon: "info",
  tabs: [{ id: "about", label: "About", component: AboutTab }],
};

function buildCategories(): CategoryDef[] {
  return [
    ...BASE_CATEGORIES,
    ...EXTRA_TABS.map((t) => ({
      id: t.id,
      label: t.label,
      icon: "layers" as IconName,
      tabs: [t],
    })),
    ABOUT_CATEGORY,
  ];
}

/** Map a category id or legacy flat tab id to its category and target section. */
function resolveTab(
  tabId: string | null,
  categories: CategoryDef[],
): { categoryId: string; sectionId: string | null } {
  if (!tabId) return { categoryId: categories[0]!.id, sectionId: null };
  for (const c of categories) {
    if (c.tabs.some((t) => t.id === tabId)) {
      return { categoryId: c.id, sectionId: tabId };
    }
    if (c.id === tabId) {
      return { categoryId: c.id, sectionId: c.tabs[0]?.id ?? null };
    }
  }
  return { categoryId: categories[0]!.id, sectionId: null };
}

function needsSetup(s: SettingsSnapshot | null): boolean {
  return s ? !s.settings.onboardingComplete : false;
}

export function SettingsApp() {
  const snapshot = useSettings((s) => s.snapshot);
  const categories = buildCategories();
  const initial = host().initialTab();
  const [category, setCategory] = useState<string>(() => {
    const resolved = resolveTab(initial && initial !== "welcome" ? initial : null, categories);
    return resolved.categoryId;
  });
  const [scrollTarget, setScrollTarget] = useState<{ id: string; seq: number } | null>(() => {
    if (!initial || initial === "welcome") return null;
    const resolved = resolveTab(initial, categories);
    return resolved.sectionId ? { id: resolved.sectionId, seq: 0 } : null;
  });
  const [onboarding, setOnboarding] = useState(
    () => initial === "welcome" || needsSetup(useSettings.getState().snapshot),
  );
  const panelRef = useRef<HTMLElement>(null);
  const needsOnboarding = needsSetup(snapshot);
  const hasSnapshot = snapshot !== null;

  useEffect(
    () =>
      host().onSettingsTab((t) => {
        if (t === "welcome") {
          setOnboarding(true);
          setScrollTarget(null);
        } else {
          const resolved = resolveTab(t, buildCategories());
          setOnboarding(false);
          setCategory(resolved.categoryId);
          setScrollTarget((prev) =>
            resolved.sectionId ? { id: resolved.sectionId, seq: (prev?.seq ?? 0) + 1 } : null,
          );
        }
      }),
    [],
  );
  // Open onboarding whenever settings arrive saying setup isn't finished.
  useEffect(
    () =>
      useSettings.subscribe((st) => {
        if (st.snapshot && !st.snapshot.settings.onboardingComplete) setOnboarding(true);
      }),
    [],
  );
  // Scroll to the target section once the category and snapshot have rendered.
  useEffect(() => {
    if (onboarding || !scrollTarget) return;
    const el = document.getElementById(`section-${scrollTarget.id}`);
    el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [scrollTarget, onboarding, hasSnapshot]);

  const active = categories.find((c) => c.id === category) ?? categories[0]!;

  return (
    <div className="settings">
      <nav className="sidebar" aria-label="Settings sections">
        <div className="brand">
          <WispMark size={26} />
          <span>Wisp</span>
        </div>
        <ul
          role="tablist"
          aria-orientation="vertical"
          onKeyDown={(e) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
            const btns = [
              ...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
            ];
            const i = btns.indexOf(document.activeElement as HTMLButtonElement);
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? btns.length - 1
                  : (i + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length;
            e.preventDefault();
            btns[next]?.focus();
            btns[next]?.click();
          }}
        >
          {categories.map((c) => (
            <li key={c.id}>
              <button
                role="tab"
                id={`tab-${c.id}`}
                aria-selected={!onboarding && c.id === active.id}
                tabIndex={c.id === active.id ? 0 : -1}
                aria-controls="settings-panel"
                className={!onboarding && c.id === active.id ? "active" : ""}
                onClick={() => {
                  setOnboarding(false);
                  setCategory(c.id);
                  setScrollTarget(null);
                  if (panelRef.current) panelRef.current.scrollTop = 0;
                }}
                disabled={needsOnboarding}
              >
                <Icon name={c.icon} size={16} />
                <span>{c.label}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main
        ref={panelRef}
        id="settings-panel"
        role="tabpanel"
        aria-labelledby={onboarding ? undefined : `tab-${active.id}`}
      >
        {onboarding ? (
          <Onboarding onFinish={() => setOnboarding(false)} />
        ) : (
          <div className="settings-sections">
            {active.tabs.map((t) => {
              const Section = t.component;
              return (
                <section key={t.id} id={`section-${t.id}`} className="settings-section">
                  <Section />
                </section>
              );
            })}
          </div>
        )}
      </main>
      <ToastHost />
    </div>
  );
}
