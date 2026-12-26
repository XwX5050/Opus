import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { WorkspaceSort } from "../document/types";
import "./fileTools.css";

interface FileToolsProps {
  sort: WorkspaceSort;
  autoReveal: boolean;
  onSort: (sort: WorkspaceSort) => void;
  onAutoReveal: (enabled: boolean) => void;
  onNewNote?: () => void;
  onNewFolder: () => void;
  onCollapseAll: () => void;
  onExpandAll?: () => void;
  disabled?: boolean;
}

const sortLabels: Record<WorkspaceSort, string> = {
  nameAsc: "文件名升序",
  nameDesc: "文件名降序",
  modifiedDesc: "修改时间从新到旧",
  modifiedAsc: "修改时间从旧到新",
  createdDesc: "创建时间从新到旧",
  createdAsc: "创建时间从旧到新",
};
const sorts = Object.keys(sortLabels) as WorkspaceSort[];

const tools = [
  { id: "note", label: "新建笔记", path: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z" },
  { id: "folder", label: "新建文件夹", path: "M20 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4a2 2 0 0 1 1.6.8L11.25 6H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2ZM12 10v6m-3-3h6" },
  { id: "sort", label: "排序", path: "m3 8 4-4 4 4M7 4v16m4-8h4m-4 4h7m-7 4h10" },
  { id: "reveal", label: "自动显示当前文件", path: "M3 2h18M3 22h18M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" },
  { id: "collapse", label: "全部折叠", path: "m7 4 5 5 5-5" },
] as const;

function moveFocus(event: KeyboardEvent<HTMLDivElement>, previous: string, next: string) {
  if (![previous, next, "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const offset = event.key === previous ? -1 : 1;
  const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : (current + offset + items.length) % items.length;
  items[index]?.focus();
}

// Both overlays live outside the sidebar's scrolling and clipping containers.
function placePopup(anchor: HTMLElement, popup: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const center = rect.left + rect.width / 2;
  const { offsetWidth: width, offsetHeight: height } = popup;
  const left = Math.max(8, Math.min(center - width / 2, window.innerWidth - width - 8));
  const above = rect.bottom + height + 16 > window.innerHeight && rect.top > window.innerHeight - rect.bottom;
  const top = above ? rect.top - height - 8 : rect.bottom + 8;
  popup.style.left = left + "px";
  popup.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + "px";
  popup.style.setProperty("--file-tip-arrow", (center - left) + "px");
  popup.dataset.above = String(above);
}

function ToolHint({ anchor, label }: { anchor: HTMLButtonElement; label: string }) {
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 550);
    return () => window.clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    if (ref.current) placePopup(anchor, ref.current);
  }, [anchor, visible]);
  return visible && createPortal(
    <div className="file-tool-tip" ref={ref} role="tooltip">{label}</div>,
    document.body,
  );
}

interface SortMenu {
  anchor: HTMLButtonElement;
  initial: number;
}

export default function FileTools({
  sort, autoReveal, onSort, onAutoReveal, onNewNote, onNewFolder, onCollapseAll, onExpandAll,
  disabled = false,
}: FileToolsProps) {
  const [hint, setHint] = useState<{ anchor: HTMLButtonElement; index: number } | null>(null);
  const [menu, setMenu] = useState<SortMenu | null>(null);
  const [active, setActive] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const tabStop = disabled ? 0 : active === 0 && !onNewNote ? 1 : active;
  const label = (index: number) => tools[index].id === "collapse" && onExpandAll ? "全部展开" : tools[index].label;

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element || !menu) return;
    placePopup(menu.anchor, element);
    element.querySelectorAll("button")[menu.initial]?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu && !hint) return;
    const close = () => {
      setMenu(null);
      setHint(null);
    };
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !menu?.anchor.contains(target)) close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      menu?.anchor.focus();
      close();
    };
    if (disabled && menu) close();
    document.addEventListener("pointerdown", outside, true);
    // Hints already close on blur. Listening for focusin while moving between
    // toolbar buttons would also dismiss the newly focused button's hint.
    if (menu) document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [disabled, hint, menu]);

  return <>
    <div className="file-tools" role="toolbar" aria-label="文件列表工具" data-menu-open={!!menu}
      onKeyDown={event => moveFocus(event, "ArrowLeft", "ArrowRight")}>
      <div className="file-tools-actions">
        {tools.map(({ id, path }, index) => (
          <button key={id} type="button" className="icon-button"
            aria-label={label(index)}
            disabled={id === "note" ? !onNewNote : disabled}
            tabIndex={index === tabStop ? 0 : -1}
            aria-pressed={id === "reveal" ? autoReveal : undefined}
            aria-haspopup={id === "sort" ? "menu" : undefined}
            aria-expanded={id === "sort" ? !!menu : undefined}
            aria-controls={id === "sort" && menu ? menuId : undefined}
            onFocus={event => {
              setActive(index);
              if (!menu && event.currentTarget.matches(":focus-visible")) setHint({ anchor: event.currentTarget, index });
            }}
            onBlur={() => setHint(null)}
            onPointerEnter={event => {
              if (!menu && event.pointerType === "mouse") setHint({ anchor: event.currentTarget, index });
            }}
            onPointerLeave={() => setHint(null)}
            onKeyDown={event => {
              if (id !== "sort" || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
              event.preventDefault();
              setHint(null);
              setMenu({ anchor: event.currentTarget, initial: event.key === "ArrowDown" ? 0 : sorts.length - 1 });
            }}
            onClick={event => {
              // The toggle stays under the pointer but has a new action.
              const anchor = event.currentTarget;
              setHint(id === "collapse" && anchor.matches(":hover") && window.matchMedia?.("(hover: hover)").matches
                ? { anchor, index } : null);
              switch (id) {
                case "note": return onNewNote?.();
                case "folder": return onNewFolder();
                case "sort": return setMenu(menu ? null : { anchor: event.currentTarget, initial: sorts.indexOf(sort) });
                case "reveal": return onAutoReveal(!autoReveal);
                case "collapse": return (onExpandAll ?? onCollapseAll)();
              }
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              data-expand={id === "collapse" ? !!onExpandAll : undefined}
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={path} />
              {id === "collapse" && <path d="M7 20l5-5 5 5" />}
            </svg>
          </button>
        ))}
      </div>
    </div>
    {hint && !menu && <ToolHint key={label(hint.index)} anchor={hint.anchor} label={label(hint.index)} />}
    {menu && createPortal(
      <div ref={menuRef} id={menuId} className="context-menu file-tools-sort" role="menu" aria-label="排序"
        onKeyDown={event => {
          if (event.key === "Tab") {
            menu.anchor.focus();
            setMenu(null);
          } else moveFocus(event, "ArrowUp", "ArrowDown");
        }}>
        {sorts.map(value => (
          <button type="button" key={value} role="menuitemradio" className="context-menu-item"
            tabIndex={-1} aria-checked={sort === value}
            onClick={() => {
              menu.anchor.focus();
              setMenu(null);
              onSort(value);
            }}>
            {sortLabels[value]}
            {sort === value && (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m2.5 8.5 3.5 3.5 7.5-8" />
              </svg>
            )}
          </button>
        ))}
      </div>,
      document.body,
    )}
  </>;
}
