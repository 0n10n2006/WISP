import { useEffect, useLayoutEffect, useRef } from "react";

export interface MenuAction {
  id: string;
  label: string;
  /** Shown on the right, e.g. "Ctrl+Enter". */
  shortcut?: string;
}

/**
 * A small menu of actions at a point, moved to stay inside its closest
 * `within` ancestor. Arrows, Home/End and Enter work; Esc, Tab or a click
 * elsewhere close it, and `onClose` gives focus back.
 */
export function ContextMenu({
  label,
  actions,
  x,
  y,
  within,
  onPick,
  onClose,
}: {
  label: string;
  actions: MenuAction[];
  /** An action was chosen (the menu has already closed). */
  onPick(id: string): void;
  /** Where to open, in viewport pixels. */
  x: number;
  y: number;
  /** A selector for the box to stay inside, e.g. ".bar". */
  within?: string;
  onClose(): void;
}) {
  const menu = useRef<HTMLUListElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];

  // Stay inside the bar: shift left or up when the point is near an edge.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const box = within ? el.closest(within)?.getBoundingClientRect() : undefined;
    const own = el.getBoundingClientRect();
    const left = box ? Math.max(box.left + 4, Math.min(x, box.right - own.width - 4)) : x;
    const top = box ? Math.max(box.top + 4, Math.min(y, box.bottom - own.height - 4)) : y;
    // Placed absolutely, so measured from the positioned parent.
    const origin = (el.offsetParent ?? document.body).getBoundingClientRect();
    el.style.left = `${left - origin.left}px`;
    el.style.top = `${top - origin.top}px`;
    if (box) el.style.maxHeight = `${Math.max(0, box.height - 8)}px`;
    items()[0]?.focus();
  }, [x, y, within]);

  // A click anywhere else closes it.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => all[(i + all.length) % all.length]?.focus();
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(all.length - 1);
    else if (e.key === "Escape" || e.key === "Tab") onClose();
    else return;
    // Esc must not also fold the bar.
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <ul
      ref={menu}
      className="ctx-menu"
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {actions.map((a) => (
        <li
          key={a.id}
          role="menuitem"
          tabIndex={-1}
          className="ctx-item"
          onClick={() => {
            onClose();
            onPick(a.id);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            e.stopPropagation();
            onClose();
            onPick(a.id);
          }}
        >
          <span>{a.label}</span>
          {a.shortcut && <kbd>{a.shortcut}</kbd>}
        </li>
      ))}
    </ul>
  );
}
