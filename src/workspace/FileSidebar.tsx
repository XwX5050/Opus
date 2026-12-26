import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import {
  DocumentPortError,
  type DirectoryEntry,
  type DocumentPort,
  type WorkspaceRoot,
} from "../document/DocumentPort";
import { normalizePathKey } from "../document/documentReducer";
import type { WorkspaceSort } from "../document/types";
import ContextMenu, { type ContextMenuItem } from "../app/ContextMenu";
import InlineNameInput from "../app/InlineNameInput";
import { DisclosureChevronIcon } from "../app/icons";
import FileTools from "./FileTools";
import { useTreeMotion } from "./useTreeMotion";
import {
  initialTreeState,
  isWindowsPath,
  pendingLoads,
  platformOf,
  relativeTo,
  treeReducer,
  visibleRows,
  type TreeState,
  type VisibleTreeRow,
} from "./treeReducer";
import "./fileSidebar.css";

export interface FileSidebarProps {
  root: WorkspaceRoot;
  port: DocumentPort;
  onOpenFile: (path: string) => void;
  onOpenCreatedNote?: (path: string) => void;
  /** An entry just created outside this tree, before its watch notification. */
  createdEntry?: DirectoryEntry;
  onCloseWorkspace: () => void;
  activePath?: string | null;
  visible?: boolean;
  sort?: WorkspaceSort;
  autoReveal?: boolean;
  onSort?: (sort: WorkspaceSort) => void;
  onAutoReveal?: (enabled: boolean) => void;
  /** A fresh object explicitly requests focus, including for repeated reveals. */
  revealFolder?: { path: string; file?: boolean };
  isBookmarked?: (path: string, isDirectory: boolean) => boolean;
  onBookmark?: (path: string, isDirectory: boolean) => void;
  onMoved?: (from: string, to: string) => void;
  onTrashed?: (path: string) => void;
}

type Editing =
  | { kind: "create"; parent: string; isDirectory: boolean }
  | { kind: "rename"; entry: DirectoryEntry };

interface ContextMenuState {
  x: number;
  y: number;
  entry?: DirectoryEntry;
}

interface Reveal {
  path: string;
  file: boolean;
  focus: boolean;
}

const treeRowStyle = (level: number): CSSProperties =>
  ({ "--tree-depth": level - 1 }) as CSSProperties;

const markdownExtension = /\.(md|markdown)$/i;

const errorMessage = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return (error instanceof DocumentPortError && error.code === "conflict") ||
    /already exists/i.test(message)
    ? "同名文件或文件夹已存在，请换个名称。"
    : message;
};

function parentPathOf(root: string, path: string): string {
  const slash = isWindowsPath(root)
    ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
    : path.lastIndexOf("/");
  return slash <= root.length && path.startsWith(root) ? root : path.slice(0, slash);
}

// Disk events and entries created by the quick switcher can arrive with a
// different native spelling. Use the actual key of the cached parent.
function listedParent(path: string, state: TreeState): string | null {
  if (!state.root) return null;
  const root = state.root.path;
  const relative = relativeTo(root, path);
  if (!relative) return null;
  if (!relative.includes("/")) return root;
  const parent = parentPathOf(root, path);
  if (state.children[parent] || state.loading.has(parent) || state.failed.has(parent)) return parent;
  const platform = platformOf(root);
  const key = normalizePathKey(parent, platform);
  const known = [...Object.keys(state.children), ...state.loading, ...state.failed];
  return known.find((dir) => normalizePathKey(dir, platform) === key) ?? null;
}

/** A workspace switch also retires pending mutations, even on a quick A → B → A. */
export default function FileSidebar(props: FileSidebarProps) {
  return <WorkspaceTree key={props.root.path} {...props} />;
}

function WorkspaceTree({
  root,
  port,
  onOpenFile,
  onOpenCreatedNote = onOpenFile,
  createdEntry,
  onCloseWorkspace,
  activePath = null,
  visible = true,
  sort,
  autoReveal: controlledReveal,
  onSort,
  onAutoReveal,
  revealFolder,
  isBookmarked,
  onBookmark,
  onMoved,
  onTrashed,
}: FileSidebarProps) {
  const [state, dispatch] = useReducer(treeReducer, {
    ...initialTreeState, root, sort: sort ?? "nameAsc",
  });
  const [localReveal, setLocalReveal] = useState(false);
  // The initial view offers collapse even when no folder has been opened.
  const [showExpandWhenClosed, setShowExpandWhenClosed] = useState(false);
  const autoReveal = controlledReveal ?? localReveal;
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [editing, setEditing] = useState<(Editing & { id: number }) | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Map<string, number>());
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const reveal = useRef<Reveal | null>(null);
  const mounted = useRef(false);
  const current = useRef({ state, activePath, editing, visible, onOpenCreatedNote, onMoved, onTrashed });
  const platform = platformOf(root.path);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    current.current = { state, activePath, editing, visible, onOpenCreatedNote, onMoved, onTrashed };
  });

  useEffect(() => {
    if (sort) dispatch({ type: "sortChanged", sort });
  }, [sort]);

  useEffect(() => {
    if (!visible) {
      setMenu(null);
      setEditing(null);
      setError(null);
    }
  }, [visible]);

  const pending = useMemo(() => pendingLoads(state), [state]);
  useEffect(() => {
    for (const path of pending) {
      const epoch = state.epochs[path] ?? 0;
      if (inFlight.current.get(path) === epoch) continue;
      const relative = relativeTo(root.path, path);
      if (relative === null) {
        dispatch({ type: "loadFailed", path, epoch });
        continue;
      }
      inFlight.current.set(path, epoch);
      dispatch({ type: "loadRequested", path });
      // A stale completion must never release a newer listing's token.
      const settled = () => {
        if (!mounted.current || inFlight.current.get(path) !== epoch) return false;
        inFlight.current.delete(path);
        return true;
      };
      port.listDirectory(root.path, relative).then(
        (children) => {
          if (settled()) dispatch({ type: "loadSucceeded", path, children, epoch });
        },
        () => {
          if (settled()) dispatch({ type: "loadFailed", path, epoch });
        },
      );
    }
  }, [state, port, root.path, pending]);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void port.subscribeToDiskEvents((event) => {
      if (disposed) return;
      const paths = event.kind === "moved" ? [event.from, event.to] : [event.path];
      const parents = paths.map((path) => listedParent(path, current.current.state));
      for (const path of new Set(parents)) {
        if (path) dispatch({ type: "directoryInvalidated", path });
      }
    }).then((created) => {
      if (disposed) created();
      else unsubscribe = created;
    }).catch(() => {
      // Listing and manual operations still work without disk notifications.
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [port]);

  useEffect(() => {
    if (!createdEntry) return;
    const parentPath = listedParent(createdEntry.path, current.current.state);
    if (parentPath) dispatch({ type: "entryCreated", parentPath, entry: createdEntry });
  }, [createdEntry]);

  const rows = useMemo(() => visibleRows(state), [state]);
  const beginMotion = useTreeMotion(rows, rowRefs, visible && !editing, !!(pending.length || state.loading.size));
  useEffect(() => {
    const entry = menu?.entry;
    if (entry && !rows.some((row) => row.entry.path === entry.path &&
        row.entry.isDirectory === entry.isDirectory)) {
      setMenu(null);
    }
    if (!editing) return;
    const present = editing.kind === "create"
      ? editing.parent === root.path || rows.some((row) =>
        row.entry.path === editing.parent && row.isExpanded)
      : rows.some((row) => row.entry.path === editing.entry.path);
    if (!present) {
      setEditing(null);
      setError(null);
    }
  }, [rows, menu, editing, root.path]);

  const selectedRow = useMemo(() => {
    if (!activePath) return;
    const activeKey = normalizePathKey(activePath, platform);
    return rows.find(({ entry }) =>
      !entry.isDirectory && normalizePathKey(entry.path, platform) === activeKey,
    );
  }, [rows, activePath, platform]);

  // Selection follows the editor. Keyboard navigation has a separate tab stop.
  const focusedRow = rows.find(({ entry }) => entry.path === focusedPath) ??
    selectedRow ?? rows[0];

  useEffect(() => {
    reveal.current = autoReveal && activePath
      ? { path: activePath, file: true, focus: false }
      : null;
  }, [activePath, autoReveal]);

  useEffect(() => {
    if (revealFolder) {
      reveal.current = { path: revealFolder.path, file: !!revealFolder.file, focus: true };
      setError(null);
    } else if (reveal.current?.focus) reveal.current = null;
  }, [revealFolder]);

  // Descend only through actual directory entries. Each additional level waits
  // for its parent's listing. Manual collapse cancels this one-shot request.
  useEffect(() => {
    const target = reveal.current;
    if (!visible || !target) return;
    const relative = relativeTo(root.path, target.path);
    if (!relative) {
      reveal.current = null;
      return;
    }
    const parts = relative.split("/");
    let parent = root.path;
    for (const [index, part] of parts.entries()) {
      const listing = state.children[parent];
      if (!listing || state.refreshing.has(parent)) return;
      const expectsDirectory = index < parts.length - 1 || !target.file;
      const key = normalizePathKey(part, platform);
      const entry = listing.find((item) => item.name === part ||
        normalizePathKey(item.name, platform) === key);
      // The active tab may update just before its new listing arrives.
      if (!entry && !target.focus) return;
      if (!entry || entry.isDirectory !== expectsDirectory) {
        reveal.current = null;
        if (target.focus) setError("在当前文件夹中找不到这个项目。");
        return;
      }
      if (entry.isDirectory && !state.expanded.has(entry.path)) {
        dispatch({ type: "directoryToggled", path: entry.path });
        return;
      }
      parent = entry.path;
    }
    const row = rowRefs.current.get(parent);
    if (!row) return;
    reveal.current = null;
    if (target.focus) {
      setFocusedPath(parent);
      row.focus({ preventScroll: true });
    }
    row.scrollIntoView?.({ block: "nearest" });
  }, [root.path, platform, state, activePath, autoReveal, revealFolder, visible]);

  const moveFocus = (row: VisibleTreeRow) => {
    setFocusedPath(row.entry.path);
    rowRefs.current.get(row.entry.path)?.focus();
  };

  const toggleDirectory = (path: string) => {
    reveal.current = null;
    beginMotion();
    if (state.expanded.has(path)) setShowExpandWhenClosed(true);
    dispatch({ type: "directoryToggled", path });
  };

  const activate = (entry: DirectoryEntry) => {
    setFocusedPath(entry.path);
    if (entry.isDirectory) toggleDirectory(entry.path);
    else if (relativeTo(root.path, entry.path)) onOpenFile(entry.path);
  };

  const onTreeKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT" || target.closest("button") || !focusedRow) return;
    const index = rows.indexOf(focusedRow);
    const move = (next: VisibleTreeRow | undefined) => {
      if (next) {
        event.preventDefault();
        moveFocus(next);
      }
    };
    switch (event.key) {
      case "ArrowDown":
        move(rows[index + 1]);
        break;
      case "ArrowUp":
        move(rows[index - 1]);
        break;
      case "Home":
        move(rows[0]);
        break;
      case "End":
        move(rows.at(-1));
        break;
      case "ArrowRight":
        event.preventDefault();
        if (focusedRow.entry.isDirectory) {
          if (!focusedRow.isExpanded) toggleDirectory(focusedRow.entry.path);
          else if (rows[index + 1]?.depth > focusedRow.depth) move(rows[index + 1]);
        }
        break;
      case "ArrowLeft": {
        event.preventDefault();
        if (focusedRow.entry.isDirectory && focusedRow.isExpanded) {
          toggleDirectory(focusedRow.entry.path);
          break;
        }
        const parent = parentPathOf(root.path, focusedRow.entry.path);
        move(rows.find((row) => row.entry.path === parent));
        break;
      }
      case "Enter":
        event.preventDefault();
        activate(focusedRow.entry);
        break;
    }
  };

  const edit = (next: Editing | null) => {
    setError(null);
    setEditing((previous) => next ? { ...next, id: (previous?.id ?? 0) + 1 } : null);
  };

  const toggleAll = (type: "collapseAll" | "expandAll") => {
    reveal.current = null;
    beginMotion();
    edit(null);
    setShowExpandWhenClosed(type === "collapseAll");
    dispatch({ type });
  };

  const startCreate = (parent: string, isDirectory: boolean) => {
    reveal.current = null;
    if (parent !== root.path && !state.expanded.has(parent)) toggleDirectory(parent);
    edit({ kind: "create", parent, isDirectory });
  };

  const commitEdit = async (value: string): Promise<boolean> => {
    if (!editing) return false;
    const name = value.trim();
    if (!name || name.startsWith(".")) {
      setError(!name ? "请输入名称。" : "名称不能以点开头。");
      return false;
    }
    if (/[\\/:\u0000-\u001f\u007f-\u009f]/.test(name)) {
      setError("名称不能包含路径分隔符、冒号或控制字符。");
      return false;
    }

    const source = document.activeElement;
    const creating = editing.kind === "create";
    const directory = creating ? editing.isDirectory : editing.entry.isDirectory;
    const suffix = creating ? ".md" : editing.entry.name.match(markdownExtension)?.[0] ?? ".md";
    const filename = directory || markdownExtension.test(name) ? name : name + suffix;
    const path = creating ? editing.parent : editing.entry.path;
    const relative = relativeTo(root.path, path);
    if (relative === null || (!creating && !relative)) {
      setError("只能修改当前文件夹内的项目。");
      return false;
    }
    const destination = relative ? relative + "/" + filename : filename;
    let entry: DirectoryEntry;
    try {
      if (!creating) entry = await port.renameEntry(root.path, relative, filename);
      else if (directory) entry = await port.createDirectory(root.path, destination);
      else entry = await port.createMarkdownFile(root.path, destination);
    } catch (caught) {
      if (mounted.current && current.current.editing === editing) setError(errorMessage(caught));
      return false;
    }
    if (!mounted.current) return true;
    if (creating) {
      dispatch({ type: "entryCreated", parentPath: path, entry });
    } else {
      dispatch({ type: "entryRenamed", parentPath: parentPathOf(root.path, path), from: path, entry });
      if (entry.path !== path) current.current.onMoved?.(path, entry.path);
    }

    // Apply the disk change even if the user moved on to another edit. Only
    // the still-current input may close itself or activate a newly made note.
    const live = current.current;
    if (live.editing !== editing) return true;
    edit(null);
    setFocusedPath(entry.path);
    if (creating && !directory && live.visible && live.activePath === activePath &&
        document.activeElement === source && relativeTo(root.path, entry.path)) {
      live.onOpenCreatedNote(entry.path);
    }
    return true;
  };

  const trash = async (entry: DirectoryEntry) => {
    const relative = relativeTo(root.path, entry.path);
    if (!relative) return;
    try {
      await port.trashEntry(root.path, relative);
    } catch (caught) {
      if (mounted.current) setError(errorMessage(caught));
      return;
    }
    if (!mounted.current) return;
    dispatch({
      type: "entryRemoved",
      parentPath: parentPathOf(root.path, entry.path),
      path: entry.path,
    });
    current.current.onTrashed?.(entry.path);
    setError(null);
  };

  const showMenu = (event: MouseEvent, entry?: DirectoryEntry) => {
    event.stopPropagation();
    if (event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, entry });
  };

  const menuItems = (entry?: DirectoryEntry): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [];
    if (!entry || entry.isDirectory) {
      const parent = entry?.path ?? root.path;
      items.push(
        { id: "new-note", label: "新建笔记", onSelect: () => startCreate(parent, false) },
        { id: "new-folder", label: "新建文件夹", onSelect: () => startCreate(parent, true) },
        { type: "separator" },
      );
    }
    if (!entry) {
      items.push({ id: "close-workspace", label: "关闭文件夹", onSelect: onCloseWorkspace });
      return items;
    }
    if (onBookmark) {
      items.push({
        id: "bookmark",
        label: isBookmarked?.(entry.path, entry.isDirectory) ? "移除书签" : "加入书签",
        onSelect: () => onBookmark(entry.path, entry.isDirectory),
      });
    }
    items.push(
      { id: "rename", label: "重命名", onSelect: () => edit({ kind: "rename", entry }) },
      { id: "trash", label: "移到废纸篓", danger: true, onSelect: () => void trash(entry) },
    );
    return items;
  };

  const createRow = (parent: string, depth: number) => {
    if (editing?.kind !== "create" || parent !== editing.parent) return null;
    return (
      <li
        role="treeitem"
        aria-label={editing.isDirectory ? "新建文件夹" : "新建笔记"}
        aria-level={depth}
        data-motion-item="file"
        className="file-tree-row"
        style={treeRowStyle(depth)}
      >
        <span aria-hidden="true" className="file-tree-file-spacer" />
        <InlineNameInput
          key={editing.id}
          ariaLabel={editing.isDirectory ? "文件夹名" : "文件名"}
          onCommit={commitEdit}
          onCancel={() => edit(null)}
        />
      </li>
    );
  };

  return (
    <div className="sidebar-panel file-sidebar" hidden={!visible}>
      {visible && (
        <FileTools
          sort={state.sort}
          autoReveal={autoReveal}
          onSort={(next) => {
            if (!sort) dispatch({ type: "sortChanged", sort: next });
            onSort?.(next);
          }}
          onAutoReveal={(enabled) => {
            if (controlledReveal === undefined) setLocalReveal(enabled);
            onAutoReveal?.(enabled);
          }}
          onNewNote={() => startCreate(root.path, false)}
          onNewFolder={() => startCreate(root.path, true)}
          onCollapseAll={() => toggleAll("collapseAll")}
          onExpandAll={showExpandWhenClosed && !rows.some((row) => row.isExpanded)
            ? () => toggleAll("expandAll")
            : undefined}
        />
      )}
      {error && <div role="alert">{error}</div>}
      {[...state.failed]
        .filter((path) => path === root.path || state.expanded.has(path))
        .map((path) => (
          <div key={path} className="sidebar-failure">
            <span className="sidebar-failure-text">
              加载失败：{path === root.path ? root.title : relativeTo(root.path, path)}
            </span>
            <button type="button" onClick={() => dispatch({ type: "loadRetried", path })}>
              重试
            </button>
          </div>
        ))}
      <ul
        role="tree"
        aria-label="工作区文件"
        className="file-tree"
        data-motion-list="files"
        onKeyDown={onTreeKeyDown}
        onContextMenu={(event) => showMenu(event)}
      >
        {createRow(root.path, 1)}
        {rows.map((row) => {
          const { entry, depth } = row;
          const renaming = editing?.kind === "rename" && editing.entry.path === entry.path;
          return (
            <Fragment key={entry.path}>
              <li
                role="treeitem"
                aria-label={entry.name}
                aria-level={depth}
                aria-expanded={entry.isDirectory ? row.isExpanded : undefined}
                aria-selected={entry.isDirectory ? undefined : row === selectedRow}
                tabIndex={row === focusedRow ? 0 : -1}
                className="file-tree-row"
                data-entry-path={entry.path}
                data-motion-item="file"
                ref={(element) => {
                  if (element) rowRefs.current.set(entry.path, element);
                  else rowRefs.current.delete(entry.path);
                }}
                onClick={() => {
                  if (!renaming) activate(entry);
                }}
                onContextMenu={(event) => showMenu(event, entry)}
                style={treeRowStyle(depth)}
              >
                {entry.isDirectory ? (
                  <span
                    aria-hidden="true"
                    className={row.isExpanded ? "file-tree-chevron file-tree-chevron-expanded" : "file-tree-chevron"}
                  >
                    <DisclosureChevronIcon />
                  </span>
                ) : (
                  <span aria-hidden="true" className="file-tree-file-spacer" />
                )}
                {renaming ? (
                  <InlineNameInput
                    key={editing.id}
                    defaultValue={entry.name}
                    ariaLabel={entry.isDirectory ? "文件夹名" : "文件名"}
                    onCommit={commitEdit}
                    onCancel={() => edit(null)}
                  />
                ) : (
                  <span className="file-tree-name" title={entry.isDirectory ? undefined : entry.name}>
                    {entry.isDirectory ? entry.name : entry.name.replace(markdownExtension, "")}
                  </span>
                )}
              </li>
              {row.isExpanded && createRow(entry.path, depth + 1)}
            </Fragment>
          );
        })}
      </ul>
      {visible && menu && (
        <ContextMenu
          position={menu}
          onClose={() => setMenu(null)}
          items={menuItems(menu.entry)}
        />
      )}
    </div>
  );
}
