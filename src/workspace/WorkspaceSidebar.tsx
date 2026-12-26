import { memo, useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import WorkspaceSearch from "../app/WorkspaceSearch";
import { BookmarkIcon, FolderIcon, SearchIcon, SettingsIcon } from "../app/icons";
import type { DirectoryEntry, DocumentPort, WorkspaceRoot, WorkspaceSearchMatch } from "../document/DocumentPort";
import type { DocumentSnapshot, SidebarPreferences } from "../document/types";
import BookmarkPanel from "./BookmarkPanel";
import { hasBookmark, toggleBookmark, type Bookmark } from "./bookmarks";
import FileTree from "./FileSidebar";
import FileTools from "./FileTools";
import TreePreview from "./TreePreview";
import WorkspaceSwitcher from "./WorkspaceSwitcher";
import "./workspaceSidebar.css";

// The editor can update on every keystroke. Reconcile the potentially
// large tree only when its path, data or controls change.
const FileSidebar = memo(FileTree);

const views = [
  { id: "files", label: "文件列表", Icon: FolderIcon },
  { id: "search", label: "搜索", Icon: SearchIcon },
  { id: "bookmarks", label: "书签", Icon: BookmarkIcon },
] as const;

export type SidebarView = typeof views[number]["id"];
export type RevealEntry = { path: string; file?: boolean };

interface Props {
  port: DocumentPort;
  root: WorkspaceRoot | null;
  visible: boolean;
  view: SidebarView;
  preferences: SidebarPreferences;
  setPreferences: Dispatch<SetStateAction<SidebarPreferences>>;
  bookmarks: readonly Bookmark[];
  setBookmarks: Dispatch<SetStateAction<readonly Bookmark[]>>;
  folders: readonly string[];
  activePath: string | null;
  documents(): readonly DocumentSnapshot[];
  reveal?: RevealEntry;
  onView(view: SidebarView): void;
  onReveal(entry: RevealEntry): void;
  onOpenFile(path: string): void;
  onOpenPassage?(item: Bookmark): void;
  onOpenCreatedNote(path: string): void;
  createdEntry?: DirectoryEntry;
  onSearchResult(match: WorkspaceSearchMatch): void;
  onNewNote(): void;
  onChoose(path: string): void;
  onOpen(): void;
  onClose(): void;
  onForget(path: string): void;
  onMoved(from: string, to: string): void;
  onTrashed(path: string): void;
  onSettings(button: HTMLButtonElement): void;
}

export default function WorkspaceSidebar({
  port, root, visible, view, preferences, setPreferences, bookmarks, setBookmarks, folders,
  activePath, documents, reveal, onView, onReveal, onOpenFile, onOpenPassage, onOpenCreatedNote,
  createdEntry, onSearchResult, onNewNote,
  onChoose, onOpen, onClose, onForget, onMoved, onTrashed, onSettings,
}: Props) {
  const files = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLDivElement>(null);
  const query = useRef("");
  const workspace = root?.path ?? null;
  const sort = preferences.sort ?? "nameAsc";
  const autoReveal = preferences.autoReveal ?? false;
  const showFiles = visible && view === "files";
  const remember = useCallback((kind: "file" | "folder" | "search", value: string) =>
    setBookmarks(current => toggleBookmark(current, workspace, kind, value)), [setBookmarks, workspace]);
  const onBookmark = useCallback((path: string, directory: boolean) =>
    remember(directory ? "folder" : "file", path), [remember]);
  const isBookmarked = useCallback((path: string, directory: boolean) =>
    hasBookmark(bookmarks, workspace, directory ? "folder" : "file", path), [bookmarks, workspace]);
  const onSort = useCallback((sort: typeof preferences.sort) =>
    setPreferences(current => ({ ...current, sort })), [setPreferences]);
  const onAutoReveal = useCallback((autoReveal: boolean) =>
    setPreferences(current => ({ ...current, autoReveal })), [setPreferences]);

  return <>
    <div className="workspace-nav" role="group" aria-label="侧栏视图">
      {views.map(({ id, label, Icon }) => (
        <button type="button" key={id} className="workspace-nav-item"
          aria-pressed={view === id} aria-controls={view === id ? "workspace-" + id : undefined}
          onClick={() => {
            if (view === "search" && id === view) search.current?.querySelector("input")?.focus();
            onView(id);
          }}>
          <Icon size={16} /><span>{label}</span>
        </button>
      ))}
    </div>
    {/* Keep expanded nodes and scroll position when visiting another view.
        Search requests and hover previews are active only while visible. */}
    <div ref={files} id="workspace-files" className="workspace-pane workspace-files" hidden={view !== "files"}>
      {root ? <>
        <FileSidebar root={root} port={port} visible={showFiles} activePath={activePath}
          sort={sort} autoReveal={autoReveal} revealFolder={reveal}
          onSort={onSort} onAutoReveal={onAutoReveal}
          onOpenFile={onOpenFile} onCloseWorkspace={onClose}
          onOpenCreatedNote={onOpenCreatedNote} createdEntry={createdEntry}
          onMoved={onMoved} onTrashed={onTrashed}
          isBookmarked={isBookmarked} onBookmark={onBookmark} />
        <TreePreview host={files} port={port} root={root} visible={showFiles} documents={documents} />
      </> : <>
        <FileTools disabled sort={sort} autoReveal={autoReveal} onNewNote={onNewNote}
          onNewFolder={() => {}} onSort={() => {}} onAutoReveal={() => {}} onCollapseAll={() => {}} />
        <div className="explorer-empty">
          <p>尚未打开文件夹。</p>
          <p className="explorer-empty-hint">打开文件夹后，即可浏览和搜索其中的 Markdown 笔记。</p>
          <button type="button" aria-label="打开文件夹（文件列表）" onClick={onOpen}>打开文件夹</button>
        </div>
      </>}
    </div>
    {visible && view === "search" && (
      <div ref={search} id="workspace-search" className="workspace-pane workspace-search-pane">
        <WorkspaceSearch dedicated autoFocus port={port} workspace={root} initialQuery={query.current}
          onQueryChange={value => { query.current = value; }}
          onOpenResult={onSearchResult}
          isBookmarked={text => hasBookmark(bookmarks, workspace, "search", text)}
          onBookmark={text => remember("search", text)} />
        {!root && <button type="button" className="sidebar-open-folder" onClick={onOpen}>打开文件夹…</button>}
      </div>
    )}
    {visible && view === "bookmarks" && (
      <div id="workspace-bookmarks" className="workspace-pane">
        <BookmarkPanel root={workspace} activePath={activePath} bookmarks={bookmarks} setBookmarks={setBookmarks}
          onOpenFile={onOpenFile} onOpenPassage={onOpenPassage} onOpenFolder={path => onReveal({ path })}
          onOpenSearch={text => { query.current = text; onView("search"); }} />
      </div>
    )}
    <div className="sidebar-settings-row">
      {visible && <WorkspaceSwitcher root={root} folders={folders} onChoose={onChoose} onOpen={onOpen}
        onClose={onClose} onForget={onForget} />}
      <button type="button" className="icon-button sidebar-settings" aria-label="设置" title="设置"
        onClick={event => onSettings(event.currentTarget)}>
        <SettingsIcon size={16} />
      </button>
    </div>
  </>;
}
