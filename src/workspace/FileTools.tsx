import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { SearchIcon } from "../app/icons";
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

const toolPaths = {
  note: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z",
  folder: "M20 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4a2 2 0 0 1 1.6.8L11.25 6H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2ZM12 10v6m-3-3h6",
  sort: "m3 8 4-4 4 4M7 4v16m4-8h4m-4 4h7m-7 4h10",
  reveal: "M3 2h18M3 22h18M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z",
  collapse: "m7 4 5 5 5-5",
};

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

/** Pass the hovered or keyboard-focused control, or null when it loses both. */
export function ToolHint({ anchor, label }: { anchor: HTMLElement | null; label: string }) {
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    setVisible(false);
    if (!anchor) return;
    const timer = window.setTimeout(() => setVisible(anchor.isConnected), 550);
    const hide = () => {
      window.clearTimeout(timer);
      setVisible(false);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) hide();
    };
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, [anchor, label]);
  useLayoutEffect(() => {
    if (anchor && ref.current) placePopup(anchor, ref.current);
  }, [anchor, visible]);
  return anchor && visible && createPortal(
    <div className="file-tool-tip" ref={ref} role="tooltip">{label}</div>,
    document.body,
  );
}

interface ToolMenu {
  id: string;
  open: boolean;
  onOpen: (anchor: HTMLButtonElement, initial?: "first" | "last") => void;
}

type SidebarTool = {
  id: keyof typeof toolPaths | "filter";
  label: string;
  className?: string;
  disabled?: boolean;
  pressed?: boolean;
  expand?: boolean;
} & ({ onActivate: () => void; menu?: never } | { menu: ToolMenu; onActivate?: never });

function SidebarTools({ kind, tools }: { kind: "file" | "outline"; tools: SidebarTool[] }) {
  const [hint, setHint] = useState<{ anchor: HTMLButtonElement; index: number } | null>(null);
  const [active, setActive] = useState(0);
  const tabStop = tools[active].disabled ? tools.findIndex(tool => !tool.disabled) : active;
  const menuOpen = tools.some(tool => tool.menu?.open);
  return <>
    <div className={kind === "file" ? "sidebar-tools file-tools" : "sidebar-tools outline-toolbar"}
      role="toolbar" aria-label={kind === "file" ? "文件列表工具" : "大纲工具"}
      data-menu-open={menuOpen} onKeyDown={event => moveFocus(event, "ArrowLeft", "ArrowRight")}>
      <div className={`sidebar-tools-actions ${kind}-tools-actions`}>
        {tools.map(({ id, label, className, disabled, pressed, expand, onActivate, menu }, index) => (
          <button key={id} type="button" className={className ? `icon-button ${className}` : "icon-button"}
            aria-label={label} disabled={disabled} tabIndex={index === tabStop ? 0 : -1}
            aria-pressed={pressed}
            aria-haspopup={menu ? "menu" : undefined}
            aria-expanded={menu?.open}
            aria-controls={menu?.open ? menu.id : undefined}
            onFocus={event => {
              setActive(index);
              if (!menuOpen && event.currentTarget.matches(":focus-visible")) {
                setHint({ anchor: event.currentTarget, index });
              }
            }}
            onBlur={() => setHint(null)}
            onPointerEnter={event => {
              if (!menuOpen && event.pointerType === "mouse") {
                setHint({ anchor: event.currentTarget, index });
              }
            }}
            onPointerLeave={() => setHint(null)}
            onKeyDown={event => {
              if (!menu || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
              event.preventDefault();
              setHint(null);
              menu.onOpen(event.currentTarget, event.key === "ArrowUp" ? "last" : "first");
            }}
            onClick={event => {
              // The toggle stays under the pointer but has a new action.
              const anchor = event.currentTarget;
              setHint(id === "collapse" && anchor.matches(":hover") && window.matchMedia?.("(hover: hover)").matches
                ? { anchor, index } : null);
              if (menu) menu.onOpen(anchor);
              else onActivate();
            }}
          >
            {id === "filter" ? <SearchIcon size={16} /> : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                data-expand={expand} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={toolPaths[id]} />
                {id === "collapse" && <path d="M7 20l5-5 5 5" />}
              </svg>
            )}
          </button>
        ))}
      </div>
    </div>
    {hint && !menuOpen && <ToolHint anchor={hint.anchor} label={tools[hint.index].label} />}
  </>;
}

interface OutlineToolsProps {
  filtering: boolean;
  autoScroll: boolean;
  allCollapsed: boolean;
  disabled: boolean;
  onToggleFilter: () => void;
  onToggleScroll: () => void;
  onToggleAll: () => void;
}

export function OutlineTools({
  filtering, autoScroll, allCollapsed, disabled, onToggleFilter, onToggleScroll, onToggleAll,
}: OutlineToolsProps) {
  return <SidebarTools kind="outline" tools={[
    {
      id: "filter", label: "筛选", className: "outline-filter-toggle",
      pressed: filtering, onActivate: onToggleFilter,
    },
    {
      id: "reveal", label: "自动滚动至当前章节", className: "outline-auto-scroll",
      pressed: autoScroll, onActivate: onToggleScroll,
    },
    {
      id: "collapse", label: allCollapsed ? "全部展开" : "全部折叠", className: "outline-collapse-all",
      pressed: allCollapsed, expand: allCollapsed, disabled, onActivate: onToggleAll,
    },
  ]} />;
}

interface SortMenu {
  anchor: HTMLButtonElement;
  initial: number;
}

export default function FileTools({
  sort, autoReveal, onSort, onAutoReveal, onNewNote, onNewFolder, onCollapseAll, onExpandAll,
  disabled = false,
}: FileToolsProps) {
  const [menu, setMenu] = useState<SortMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element || !menu) return;
    placePopup(menu.anchor, element);
    element.querySelectorAll("button")[menu.initial]?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !menu.anchor.contains(target)) close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      menu.anchor.focus();
      close();
    };
    if (disabled) close();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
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
  }, [disabled, menu]);

  return <>
    <SidebarTools kind="file" tools={[
      { id: "note", label: "新建笔记", disabled: !onNewNote, onActivate: () => onNewNote?.() },
      { id: "folder", label: "新建文件夹", disabled, onActivate: onNewFolder },
      {
        id: "sort", label: "排序", disabled,
        menu: {
          id: menuId, open: !!menu,
          onOpen: (anchor, position) => {
            if (menu && !position) return setMenu(null);
            const edge = position === "last" ? sorts.length - 1 : 0;
            setMenu({ anchor, initial: position ? edge : sorts.indexOf(sort) });
          },
        },
      },
      {
        id: "reveal", label: "自动显示当前文件", disabled, pressed: autoReveal,
        onActivate: () => onAutoReveal(!autoReveal),
      },
      {
        id: "collapse", label: onExpandAll ? "全部展开" : "全部折叠", disabled,
        expand: !!onExpandAll, onActivate: onExpandAll ?? onCollapseAll,
      },
    ]} />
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
