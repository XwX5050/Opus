import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { FolderIcon } from "../app/icons";
import type { WorkspaceRoot } from "../document/DocumentPort";
import { bookmarkPathKey, sameBookmarkRoot } from "./bookmarks";
import "./workspaceSwitcher.css";

interface Props {
  root: WorkspaceRoot | null;
  folders: readonly string[];
  onChoose(path: string): void;
  onOpen(): void;
  onClose(): void;
  onForget(path: string): void;
}

function folderName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;
}

// Real paths disambiguate identically named folders and stay out of the
// compact menu unless there is a collision.
function folderList(root: WorkspaceRoot | null, folders: readonly string[]) {
  const paths = new Map(folders.map(path => [bookmarkPathKey(path), path]));
  if (root) paths.set(bookmarkPathKey(root.path), root.path);
  const names = new Set<string>();
  const duplicates = new Set<string>();
  const items = [...paths.values()].map(path => {
    const label = folderName(path);
    if (names.has(label)) duplicates.add(label);
    names.add(label);
    return { path, label, current: sameBookmarkRoot(path, root?.path ?? null) };
  });
  return items.map(item => duplicates.has(item.label) ? { ...item, label: item.path } : item);
}

function Manager({ folders, onChoose, onForget, onOpen, dismiss }: Omit<Props, "root" | "onClose"> & {
  dismiss(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
  }, []);
  return createPortal(
    <dialog className="folder-manager" aria-label="管理文件夹" ref={dialog}
      onClose={dismiss} onCancel={dismiss} onContextMenu={event => event.stopPropagation()}
      onClick={event => {
        if (event.target === dialog.current) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right ||
              event.clientY < rect.top || event.clientY > rect.bottom) dismiss();
        }
      }}>
      <header>
        <h2>管理文件夹</h2>
        <button type="button" className="icon-button" aria-label="关闭管理文件夹" onClick={dismiss}>×</button>
      </header>
      <p>从列表移除只会清除打开记录，磁盘上的文件会保留。</p>
      <ul>
        {folders.map(path => (
          <li key={path}>
            <button className="folder-manager-open" title={path} type="button" onClick={() => { dismiss(); onChoose(path); }}>
              <FolderIcon />
              <span><strong>{folderName(path)}</strong><small>{path}</small></span>
            </button>
            <button type="button" className="icon-button" aria-label={`从列表移除 ${path}`} title="从列表移除"
              onClick={() => onForget(path)}>×</button>
          </li>
        ))}
      </ul>
      {!folders.length && <p>暂无最近打开的文件夹。</p>}
      <button type="button" className="button-primary" onClick={() => { dismiss(); onOpen(); }}>打开其他文件夹…</button>
    </dialog>, document.body,
  );
}

export default function WorkspaceSwitcher({ root, folders, onChoose, onOpen, onClose, onForget }: Props) {
  const [popup, setPopup] = useState<"folders" | "manage" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const open = popup === "folders";
  const locations = open ? folderList(root, folders) : [];
  const dismiss = (restore = true) => {
    setPopup(null);
    if (restore) trigger.current?.focus({ preventScroll: true });
  };
  const choose = (path: string) => {
    if (!sameBookmarkRoot(path, root?.path ?? null)) onChoose(path);
  };

  useLayoutEffect(() => {
    if (!open) return;
    const target = trigger.current!;
    const el = menu.current!;
    const place = () => {
      const rect = target.getBoundingClientRect();
      el.style.bottom = (window.innerHeight - rect.top + 6) + "px";
      el.style.maxHeight = Math.max(44, rect.top - 14) + "px";
      el.style.left = Math.max(8, Math.min(rect.left + (rect.width - el.offsetWidth) / 2, window.innerWidth - el.offsetWidth - 8)) + "px";
    };
    place();
    (el.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? el.querySelector("button"))?.focus();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    observer?.observe(target);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // showModal moves focus before React removes the old menu listeners.
    // A late focusout from the menu must not dismiss its successor.
    const close = () => setPopup(current => current === "folders" ? null : current);
    const outside = (event: PointerEvent | FocusEvent) => {
      const node = event.target as Node | null;
      if (!menu.current?.contains(node) && !trigger.current?.contains(node)) close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End", "Escape", "Tab"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") return dismiss();
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  return <>
    <button ref={trigger} className="workspace-switcher" type="button" aria-label="切换文件夹"
      aria-controls={open ? menuId : undefined} aria-expanded={open} aria-haspopup="menu"
      title={root?.path ?? "切换文件夹"} onClick={() => setPopup(open ? null : "folders")}
      onKeyDown={event => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          setPopup("folders");
        }
      }}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
        strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m5 5.75 3-3 3 3M5 10.25l3 3 3-3" />
      </svg>
      <span>{root?.title ?? "打开文件夹"}</span>
    </button>
    {open && createPortal(
      <div className="context-menu workspace-menu" ref={menu} role="menu" aria-label="切换文件夹"
        id={menuId} onKeyDown={onMenuKey} onContextMenu={event => event.stopPropagation()}>
        {locations.map(({ path, label, current }) => (
          <button className="context-menu-item" type="button" role="menuitemradio" tabIndex={-1} key={path}
            aria-checked={current} title={path} onClick={() => { dismiss(); choose(path); }}>
            <span>{label}</span>
            {current && <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m3 8 3.5 3.5L13 5" />
            </svg>}
          </button>
        ))}
        {locations.length > 0 && <div className="context-menu-separator" role="separator" />}
        <button className="context-menu-item" type="button" role="menuitem" tabIndex={-1}
          onClick={() => { dismiss(); onOpen(); }}><FolderIcon />{root ? "打开其他文件夹…" : "打开文件夹…"}</button>
        {root && <button className="context-menu-item" type="button" role="menuitem" tabIndex={-1}
          onClick={() => { dismiss(); onClose(); }}>关闭文件夹</button>}
        <button className="context-menu-item" type="button" role="menuitem" tabIndex={-1}
          onClick={() => setPopup("manage")}>管理文件夹…</button>
      </div>, document.body,
    )}
    {popup === "manage" && <Manager folders={folders} onChoose={choose} onOpen={onOpen}
      onForget={onForget} dismiss={dismiss} />}
  </>;
}
