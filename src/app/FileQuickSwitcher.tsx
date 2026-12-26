import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  DocumentPortError,
  type DirectoryEntry,
  type DocumentPort,
  type ReferenceFiles,
  type WorkspaceRoot,
} from "../document/DocumentPort";
import { detectPathPlatform } from "../document/platform";
import {
  highlightSegments,
  indexSwitcherFiles,
  quickSwitcherShortcuts,
  switcherOptions,
  visibleSwitcherPath,
  type SwitcherOption,
} from "./fileSwitcher";
import "./searchViews.css";
import "./fileQuickSwitcher.css";

interface FileQuickSwitcherProps {
  readonly open: boolean;
  readonly port: DocumentPort;
  readonly workspace: WorkspaceRoot | null;
  readonly additionalPaths: ReadonlyArray<string>;
  onOpenFile(path: string, stillWanted: () => boolean): Promise<unknown>;
  onReveal?(path: string): void;
  onCreated?(entry: DirectoryEntry): void;
  isBookmarked?(path: string): boolean;
  onBookmark?(path: string): void;
  onOpenFolder?(): void;
  onClose(): void;
}

const outside = (event: ReactPointerEvent<HTMLDialogElement>): boolean => {
  const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
};

export default function FileQuickSwitcher(props: FileQuickSwitcherProps) {
  // Keep pending reads and creation results tied to one invocation and root.
  return props.open ? <SwitcherDialog key={props.workspace?.path} {...props} /> : null;
}

function SwitcherDialog({
  port, workspace, additionalPaths, onOpenFile, onClose,
  onReveal, onBookmark, isBookmarked, onOpenFolder, onCreated,
}: FileQuickSwitcherProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const outsidePressRef = useRef(false);
  const current = useRef(false);
  const [query, setQuery] = useState("");
  const [inventory, setInventory] = useState<ReferenceFiles | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [menu, setMenu] = useState<Extract<SwitcherOption, { kind: "open" }> | null>(null);
  const listId = useId();
  const platform = detectPathPlatform();
  const root = workspace?.path;
  const loading = !!root && inventory === undefined;
  const unavailable = inventory === null;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    current.current = true;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    inputRef.current?.focus();
    return () => {
      current.current = false;
      dialog.close?.();
    };
  }, []);

  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    void port.listReferenceFiles(root).then(
      files => { if (!cancelled) setInventory(files); },
      () => { if (!cancelled) setInventory(null); },
    );
    return () => { cancelled = true; };
  }, [port, root]);

  const files = useMemo(
    () => indexSwitcherFiles(workspace, additionalPaths, inventory?.paths ?? [], platform),
    [workspace, additionalPaths, inventory, platform],
  );
  const options = useMemo(
    () => switcherOptions(files, query, workspace, !!inventory),
    [files, query, inventory, workspace],
  );
  const selected = options[activeIndex];
  const [openHint, createHint, menuHint] = quickSwitcherShortcuts(platform === "macos");

  useEffect(() => {
    setActiveIndex(index => Math.min(index, Math.max(0, options.length - 1)));
  }, [options.length]);

  useEffect(() => {
    if (activeIndex >= 6) setMoreOpen(true);
    if (selected && !menu) {
      document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeIndex, listId, moreOpen, selected, menu]);

  const activate = async (option?: SwitcherOption) => {
    if (!option || busy) return;
    setError(null);
    setBusy(true);
    try {
      let path: string;
      if (option.kind === "create") {
        if (!root) return;
        const entry = await port.createMarkdownFile(root, option.relative);
        if (!current.current) return;
        path = entry.path;
        onCreated?.(entry);
        setInventory(index => index && { ...index, paths: [...index.paths, option.relative] });
      } else {
        path = option.path;
      }
      const result = await onOpenFile(path, () => current.current);
      if (!current.current) return;
      if (result === null) setError("无法打开文件，请确认文件仍然存在。");
      else onClose();
    } catch (caught) {
      if (!current.current) return;
      if (caught instanceof DocumentPortError && caught.code === "conflict") {
        setError("同名文件或文件夹已存在，请换个名称。");
      } else if (option.kind === "create") {
        setError("无法创建文件，请确认所在文件夹已存在并允许写入。");
      } else {
        setError("无法打开文件，请检查文件路径和读取权限。");
      }
    } finally {
      if (current.current) setBusy(false);
    }
  };

  const updateQuery = (value: string) => {
    setQuery(value);
    setActiveIndex(0);
    setMoreOpen(false);
    setMenu(null);
    setError(null);
  };

  const dismissMenu = () => {
    setMenu(null);
    inputRef.current?.focus();
  };
  const cancel = () => menu ? dismissMenu() : onClose();

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || busy) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex(index => (index + delta + options.length) % options.length);
      return;
    }
    const box = event.currentTarget;
    if (event.key === "ArrowRight" && selected?.kind === "open" &&
        !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
        box.selectionStart === box.value.length && box.selectionEnd === box.value.length) {
      event.preventDefault();
      setMenu(selected);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (event.shiftKey) void activate(options.find(option => option.kind === "create"));
    else if (selected?.kind === "open" || !(event.metaKey || event.ctrlKey)) void activate(selected);
  };

  const highlightQuery = query.replace(/\.(?:md|markdown)$/i, "");
  const highlight = (text: string) => highlightSegments(text, highlightQuery)
    .map((segment, i) => segment.match
      ? <mark key={i}>{segment.text}</mark>
      : <Fragment key={i}>{segment.text}</Fragment>);

  const renderOption = (option: SwitcherOption, index: number) => {
    const { name, dir } = visibleSwitcherPath(option, workspace);
    return (
      <div
        id={`${listId}-${index}`}
        key={option.kind === "open" ? option.path : option.relative}
        role="option"
        aria-selected={index === activeIndex}
        aria-label={option.label}
        title={option.label}
        className="file-switcher-option"
        onMouseDown={event => event.preventDefault()}
        onMouseMove={() => setActiveIndex(index)}
        onClick={() => void activate(option)}
        onContextMenu={event => {
          if (busy || option.kind !== "open") return;
          event.preventDefault();
          setActiveIndex(index);
          setMenu(option);
        }}
      >
        <span className="file-switcher-option-name">{highlight(name)}</span>
        <span className="file-switcher-option-dir"><bdi dir="ltr">{highlight(dir)}</bdi></span>
      </div>
    );
  };

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      if (current.current) setError("复制路径失败，请检查剪贴板权限。");
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="file-switcher-dialog"
      aria-label="快速切换"
      aria-busy={busy}
      onCancel={event => { event.preventDefault(); cancel(); }}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
      onPointerDown={event => { outsidePressRef.current = outside(event); }}
      onPointerUp={event => {
        if (outsidePressRef.current && outside(event)) onClose();
        outsidePressRef.current = false;
      }}
      onPointerCancel={() => { outsidePressRef.current = false; }}
    >
      <div className="file-switcher-input-row">
        <input
          ref={inputRef}
          type="text"
          autoComplete="off"
          spellCheck={false}
          readOnly={busy}
          placeholder="输入以切换或创建文件…"
          value={query}
          role="combobox"
          aria-label="切换或创建文件"
          aria-expanded={!menu && options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={!menu && selected ? `${listId}-${activeIndex}` : undefined}
          onChange={event => updateQuery(event.target.value)}
          onFocus={() => setMenu(null)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="file-switcher-body">
        {loading && <div role="status" className="file-switcher-state">正在读取文件列表…</div>}
        {unavailable && (
          <div role="alert" className="file-switcher-state">无法读取文件列表，可切换到已打开或最近使用的文件。</div>
        )}
        {error && <div role="alert" className="file-switcher-state">{error}</div>}
        {!loading && !unavailable && !error && !options.length && (
          <div className="file-switcher-state">
            {!workspace && !query ? "没有最近打开的文件" : "没有匹配的文件"}
            {!workspace && onOpenFolder && (
              <button type="button" onClick={() => { onClose(); onOpenFolder(); }}>打开文件夹</button>
            )}
          </div>
        )}
        <div hidden={!!menu || !options.length}>
          <div id={listId} role="listbox" aria-label="文件列表" className="file-switcher-list">
            {options.slice(0, 6).map(renderOption)}
            {options.length > 6 && (
              <details
                className="file-switcher-more"
                open={moreOpen}
                onToggle={event => {
                  setMoreOpen(event.currentTarget.open);
                  if (!event.currentTarget.open && activeIndex >= 6) setActiveIndex(0);
                }}
              >
                <summary>更多…</summary>
                {options.slice(6).map((option, index) => renderOption(option, index + 6))}
              </details>
            )}
          </div>
        </div>
        {menu && (
          <div
            className="file-switcher-menu"
            role="menu"
            aria-label="搜索菜单"
            onKeyDown={event => {
              if (event.key === "ArrowLeft" || event.key === "Tab") {
                event.preventDefault();
                dismissMenu();
                return;
              }
              const items = Array.from(event.currentTarget.querySelectorAll("button"));
              const i = items.indexOf(event.target as HTMLButtonElement);
              const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              items[(next + items.length) % items.length].focus();
            }}
          >
            <button type="button" role="menuitem" autoFocus tabIndex={-1}
              onClick={() => { dismissMenu(); void activate(menu); }}>
              在新标签页中打开
            </button>
            {menu.relative && onReveal && (
              <button type="button" role="menuitem" tabIndex={-1}
                onClick={() => { onClose(); onReveal(menu.path); }}>
                在文件夹中显示
              </button>
            )}
            {onBookmark && (
              <button type="button" role="menuitem" tabIndex={-1}
                onClick={() => { dismissMenu(); onBookmark(menu.path); }}>
                {isBookmarked?.(menu.path) ? "移除书签" : "加入书签"}
              </button>
            )}
            <button type="button" role="menuitem" tabIndex={-1}
              onClick={() => { dismissMenu(); void copyPath(menu.path); }}>
              复制路径
            </button>
          </div>
        )}
        {inventory?.truncated && <div role="status" className="file-switcher-state">文件较多，仅显示部分文件</div>}
      </div>
      <div className="file-switcher-footer">
        {menu ? (
          <button type="button" className="file-switcher-shortcut" onClick={dismissMenu}>
            <kbd>←</kbd>返回文件列表
          </button>
        ) : (
          <>
            {selected?.kind === "open" && (
              <span className="file-switcher-shortcut"><kbd>{openHint.key}</kbd>{openHint.label}</span>
            )}
            {inventory && (
              <span className="file-switcher-shortcut"><kbd>{createHint.key}</kbd>{createHint.label}</span>
            )}
            {selected?.kind === "open" && (
              <button
                type="button"
                className="file-switcher-shortcut"
                aria-label={menuHint.label}
                aria-haspopup="menu"
                onClick={() => setMenu(selected)}
              >
                <kbd>{menuHint.key}</kbd>{menuHint.label}
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
