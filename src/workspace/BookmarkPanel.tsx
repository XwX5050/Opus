import {
  useLayoutEffect, useRef, useState, type CSSProperties, type Dispatch, type KeyboardEvent, type SetStateAction,
} from "react";
import ContextMenu from "../app/ContextMenu";
import InlineNameInput from "../app/InlineNameInput";
import { DisclosureChevronIcon, FileTextIcon, FolderIcon, SearchIcon } from "../app/icons";
import {
  addBookmarkGroup, bookmarkRows, changeBookmarkGroup, hasBookmark, isBookmarkPath,
  isBookmarkPathUnder, removeBookmark, renameBookmark, reorderBookmark, sameBookmarkRoot,
  toggleBookmark, type Bookmark,
} from "./bookmarks";
import "./bookmarkPanel.css";

export interface BookmarkPanelProps {
  root: string | null;
  bookmarks: readonly Bookmark[];
  setBookmarks: Dispatch<SetStateAction<readonly Bookmark[]>>;
  activePath: string | null;
  onOpenFile: (path: string) => void;
  onOpenPassage?: (item: Bookmark) => void;
  onOpenFolder: (path: string) => void;
  onOpenSearch: (query: string) => void;
}

type Editor =
  | { kind: "create"; root: string | null }
  | { kind: "rename" | "move"; id: string };

const fileName = (path: string) => path.split(path.startsWith("/") ? "/" : /[\\/]/).at(-1) || path;

function defaultName(item: Bookmark) {
  if (item.kind === "file" || item.kind === "folder") return fileName(item.value);
  if (item.kind === "passage") {
    const text = item.anchor?.head.trim() || item.anchor?.tail.trim() || "选段";
    return text.replace(/\s+/g, " ");
  }
  return item.value;
}

const label = (item: Bookmark) => item.title || defaultName(item);

function passageDetails(item: Bookmark, name: string) {
  const source = fileName(item.value);
  const line = item.anchor && `第 ${item.anchor.line} 行`;
  const summary = item.title ? defaultName(item) : name;
  const preview = summary === name ? name : `${name}\n${summary}`;
  const location = line ? `${item.value} · ${line}` : item.value;
  return {
    source, line,
    accessibleName: [name, source, line].filter(Boolean).join("，"),
    title: `${preview}\n${location}`,
  };
}

function BookmarkRowIcon({ kind }: { kind: Bookmark["kind"] }) {
  switch (kind) {
    case "group": return <DisclosureChevronIcon />;
    case "search": return <SearchIcon size={15} />;
    case "folder": return <FolderIcon size={15} />;
    case "file": return <FileTextIcon size={15} />;
    case "passage": return (
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M3 4v16M8 6h13M8 12h10M8 18h7" />
      </svg>
    );
  }
}

function destinations(bookmarks: readonly Bookmark[], item: Bookmark) {
  const names: string[] = [];
  return bookmarkRows(bookmarks, item.root, new Set([item.id])).flatMap(row => {
    if (row.item.kind !== "group" || row.item.id === item.id) return [];
    names.length = row.depth;
    names.push(label(row.item));
    return [{ id: row.item.id, name: names.join(" / ") }];
  });
}

function ActionIcon({ action }: { action: "add" | "remove" | "group" | "more" }) {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {action === "group" ? <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM9 13h6m-3-3v6" />
        : action === "more" ? <path strokeWidth="3" d="M5 12h.01M12 12h.01M19 12h.01" />
        : <>
          <path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4ZM9 10h6" />
          {action === "add" && <path d="M12 7v6" />}
        </>}
    </svg>
  );
}

export default function BookmarkPanel(props: BookmarkPanelProps) {
  // Never submit an open editor into a newly selected workspace.
  return <BookmarkView key={props.root} {...props} />;
}

function BookmarkView({
  root, bookmarks, setBookmarks, activePath, onOpenFile, onOpenPassage, onOpenFolder, onOpenSearch,
}: BookmarkPanelProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [editor, setEditor] = useState<Editor | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const restoreRow = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (editor) return;
    restoreRow.current?.querySelector<HTMLButtonElement>(".bookmark-link")?.focus();
    restoreRow.current = null;
  }, [editor]);
  const rows = bookmarkRows(bookmarks, root, collapsed);
  const standalone = root === null ? [] : bookmarkRows(bookmarks, null, collapsed);
  const current = isBookmarkPath(activePath) && /\.(md|markdown)$/i.test(activePath) ? activePath : null;
  const scope = root && current && isBookmarkPathUnder(current, root) ? root : null;
  const marked = !!current && hasBookmark(bookmarks, scope, "file", current);
  const markLabel = marked ? "移除当前文件书签" : "将当前文件加入书签";
  const selected = menu && [...rows, ...standalone].find(row => row.item.id === menu.id);
  const target = selected?.item;

  const expand = (id: string, open: boolean) => {
    setCollapsed(ids => {
      const next = new Set(ids);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const moveTo = (id: string, select: HTMLSelectElement) => {
    restoreRow.current = select.closest(".bookmark-row");
    const parent = select.value || undefined;
    setBookmarks(items => changeBookmarkGroup(items, id, parent));
    if (parent) {
      const parents = new Map(bookmarks.map(item => [item.id, item.parentId]));
      const next = new Set(collapsed);
      for (let group: string | undefined = parent; group; group = parents.get(group)) next.delete(group);
      setCollapsed(next);
    }
    setEditor(null);
  };
  const activate = (item: Bookmark) => {
    switch (item.kind) {
      case "group": return expand(item.id, collapsed.has(item.id));
      case "file": return onOpenFile(item.value);
      case "passage": return onOpenPassage ? onOpenPassage(item) : onOpenFile(item.value);
      case "folder": return onOpenFolder(item.value);
      case "search": return onOpenSearch(item.value);
    }
  };
  const showMenu = (id: string, anchor: HTMLElement) => {
    const { left, bottom } = anchor.getBoundingClientRect();
    setMenu({ id, x: left, y: bottom });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, item: Bookmark) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      showMenu(item.id, event.currentTarget);
    } else if (event.key === "F2") {
      event.preventDefault();
      setEditor({ kind: "rename", id: item.id });
    } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const list = event.currentTarget.closest(".bookmark-content")!;
      const links = [...list.querySelectorAll<HTMLButtonElement>(".bookmark-link")];
      const offset = event.key === "ArrowUp" ? -1 : 1;
      const index = event.key === "Home" ? 0 : event.key === "End" ? links.length - 1
        : links.indexOf(event.currentTarget) + offset;
      links[index]?.focus();
    }
  };
  const newGroup = (workspace: string | null, title = "新建书签组") => (
    <button type="button" className="icon-button" aria-label={title} title={title}
      onClick={() => setEditor({ kind: "create", root: workspace })}>
      <ActionIcon action="group" />
    </button>
  );
  const createInput = (workspace: string | null) => editor?.kind === "create" &&
    editor.root === workspace && (
      <div className="bookmark-row bookmark-create">
        <DisclosureChevronIcon />
        <InlineNameInput ariaLabel="书签组名称" commitOnBlur onCancel={() => setEditor(null)}
          onCommit={name => {
            setBookmarks(items => addBookmarkGroup(items, workspace, name));
            setEditor(null);
          }} />
      </div>
    );
  const renderRows = (entries: typeof rows) => entries.map(({ item, depth, childCount }) => {
    const { id, kind } = item;
    const group = kind === "group";
    const name = label(item);
    const passage = kind === "passage" ? passageDetails(item, name) : null;
    const accessibleName = passage?.accessibleName ?? name;
    const editing = editor && editor.kind !== "create" && editor.id === id;
    const active = kind === "file" && sameBookmarkRoot(item.value, current);
    return (
      <div key={id} className="bookmark-row" data-active={active} style={{ "--depth": depth } as CSSProperties}
        onContextMenu={event => {
          if (editing) return;
          event.preventDefault();
          event.stopPropagation();
          setMenu({ id, x: event.clientX, y: event.clientY });
        }}>
        {editing && editor.kind === "move" ? (
          <select autoFocus aria-label="目标书签组" defaultValue={item.parentId ?? ""}
            onBlur={() => setEditor(null)}
            onKeyDown={event => { if (event.key === "Escape") setEditor(null); }}
            onChange={event => moveTo(id, event.currentTarget)}>
            <option value="">顶层</option>
            {destinations(bookmarks, item).map(option =>
              <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        ) : editing ? (
          <InlineNameInput ariaLabel={group ? "书签组名称" : "书签名称"} defaultValue={name}
            commitOnBlur onCancel={() => setEditor(null)}
            onCommit={title => {
              const custom = !group && title.trim() === defaultName(item) ? "" : title;
              if (title !== name) setBookmarks(items => renameBookmark(items, id, custom));
              setEditor(null);
            }} />
        ) : (
          <>
            <button type="button" className="bookmark-link" title={passage?.title ?? item.value}
              aria-label={accessibleName}
              aria-expanded={group ? !collapsed.has(id) : undefined} aria-current={active ? "page" : undefined}
              onClick={() => activate(item)} onKeyDown={event => onKeyDown(event, item)}>
              <BookmarkRowIcon kind={kind} />
              {passage ? (
                <span className="bookmark-passage">
                  <span className="bookmark-name">{name}</span>
                  <span className="bookmark-location">
                    <span>{passage.source}</span>
                    {passage.line && <span className="bookmark-line">{passage.line}</span>}
                  </span>
                </span>
              ) : <span className="bookmark-name">{name}</span>}
              {group && <span className="bookmark-count" aria-hidden="true">{childCount}</span>}
            </button>
            <button type="button" className="icon-button bookmark-more" aria-label={"书签操作：" + accessibleName}
              aria-haspopup="menu" aria-expanded={target?.id === id} title="更多操作"
              onClick={event => showMenu(id, event.currentTarget)}>
              <ActionIcon action="more" />
            </button>
          </>
        )}
      </div>
    );
  });

  return (
    <section className="sidebar-panel bookmark-panel" aria-label="书签">
      <div className="sidebar-header">
        <strong className="sidebar-title">已收藏</strong>
        <button type="button" className="icon-button" title={current ? markLabel : "保存文件后即可加入书签"}
          aria-label={markLabel} aria-pressed={marked} disabled={!current}
          onClick={() => current && setBookmarks(items => toggleBookmark(items, scope, "file", current))}>
          <ActionIcon action={marked ? "remove" : "add"} />
        </button>
        {newGroup(root)}
      </div>
      <div className="bookmark-content" onKeyDownCapture={event => {
        // The first Enter or Escape may still belong to the IME's candidate list.
        if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
        else if (editor && (event.key === "Enter" || event.key === "Escape") &&
                 event.target instanceof HTMLElement) {
          restoreRow.current = event.target.closest(".bookmark-row");
        }
      }}>
        {createInput(root)}
        {!rows.length && !standalone.length && !editor && (
          <div className="bookmark-empty">
            <strong>还没有书签</strong>
            <p>{current ? "点击上方的书签按钮，收藏当前文件。" : "保存笔记后，点击上方的书签按钮收藏它。"}</p>
            {root && <p>在文件列表中右键添加书签，也可以收藏常用搜索。</p>}
          </div>
        )}
        {renderRows(rows)}
        {standalone.length > 0 && <>
          <div className="sidebar-header bookmark-standalone">
            <strong className="sidebar-title">独立文件</strong>
            {newGroup(null, "新建独立文件书签组")}
          </div>
          {createInput(null)}
          {renderRows(standalone)}
        </>}
      </div>
      {menu && selected && target && (
        <ContextMenu position={menu} onClose={() => setMenu(null)} items={[
          { id: "rename", label: "重命名", onSelect: () => setEditor({ kind: "rename", id: target.id }) },
          { id: "move", label: "移至书签组", disabled: !destinations(bookmarks, target).length,
            onSelect: () => setEditor({ kind: "move", id: target.id }) },
          { id: "up", label: "上移", disabled: selected.first,
            onSelect: () => setBookmarks(items => reorderBookmark(items, target.id, -1)) },
          { id: "down", label: "下移", disabled: selected.last,
            onSelect: () => setBookmarks(items => reorderBookmark(items, target.id, 1)) },
          { type: "separator" },
          { id: "remove", label: target.kind === "group" ? "解散书签组" : "移除书签",
            onSelect: () => setBookmarks(items => removeBookmark(items, target.id)) },
        ]} />
      )}
    </section>
  );
}
