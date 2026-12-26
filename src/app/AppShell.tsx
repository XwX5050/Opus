import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useGSAP } from "@gsap/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { EditorView } from "@codemirror/view";
import type { ClipboardImageInput, DirectoryEntry, DocumentPort } from "../document/DocumentPort";
import { detectPathPlatform } from "../document/platform";
import { findTabByPath } from "../document/externalChanges";
import { tauriImagePreviewUrl, type ImageDrop } from "../document/tauriDocumentPort";
import {
  SIDEBAR_MIN_WIDTH,
  type DocumentSnapshot,
  type RecentItem,
} from "../document/types";
import ConflictDialog from "../conflict/ConflictDialog";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";
import InlineNameInput from "./InlineNameInput";
import MarkdownEditor, {
  type EditorImageDrop,
  type MarkdownEditorHandle,
  type TableFocusRequest,
} from "../editor/MarkdownEditor";
import { ASSISTANT_MIN, defaultAssistant } from "../assistant/types";
import OutlinePanel, { type OutlinePanelHandle } from "../editor/OutlinePanel";
import { DocumentViewActions, RightSidebarActions } from "./RightSidebarActions";
import { useDocumentOutline } from "./useDocumentOutline";
import { REDUCED_SYNTAX_MIN_LENGTH } from "../editor/performanceMode";
import { useAutomaticPerformanceMode } from "./usePerformanceMode";
import RecoveryDialog from "../recovery/RecoveryDialog";
import {
  DEFAULT_EDITOR_PREFERENCES,
  EDITOR_PREFERENCE_LIMITS,
} from "../theme/preferences";
import { useTheme } from "../theme/useTheme";
import WorkspaceSidebar, { type RevealEntry, type SidebarView } from "../workspace/WorkspaceSidebar";
import { hasBookmark, isBookmarkPathUnder, toggleBookmark } from "../workspace/bookmarks";
import {
  AssistantIcon,
  BookOpenIcon,
  FileTextIcon,
  PanelLeftIcon,
  PanelRightIcon,
  QuickSwitchIcon,
} from "./icons";
import SettingsDialog from "./SettingsDialog";
import TabList from "./TabList";
import TranslationProgress from "./TranslationProgress";
import SelectionTranslationPopover, { type SelectionAnchor } from "./SelectionTranslationPopover";
import WelcomeScreen from "./WelcomeScreen";
import { useDocumentBookmarks } from "./useDocumentBookmarks";
import { useSearchNavigation } from "./useSearchNavigation";
import WindowControls, {
  isWindowsNative,
  WindowResizeHandles,
} from "./WindowControls";
import {
  checkUpdate,
  relaunchApp,
  type UpdateCheckState,
  type UpdateOffer,
} from "./updates";
import { type EventSubscriber, useAppController } from "./useAppController";
import type { TranslationTextRange } from "../translate/translate";
import { TRANSLATION_KEY_MISSING_MESSAGE } from "../translate/access";
import { tableSelectionForMenu, type TableCellEditRequest } from "../editor/tableWidgets";
import type { TableQuote } from "../assistant/content";
import {
  animateDialogIntro,
  animatePanelIntro,
  bindButtonHoverMotion,
  bindPanelDividerHover,
  bindTranslateHover,
  bindViewModeHover,
  setPanelDividerState,
} from "../motion/motionRuntime";
import type { StageMode } from "../present/presentationSource";
import {
  clampContentResizeWidth,
  clampPanelResizeWidth,
  contentWidthMax,
  editorColumnWidthOf,
  panelMaxWidth,
  resolvePanelDisplayWidths,
  SHELL_ACTIVITY_RAIL_WIDTH,
  useEditorScrollState,
  usePanelLayoutGuard,
  useWindowWidth,
} from "./shellLayout";
import "./shellRefinements.css";

export type ImageDropSubscriber = (
  onImages: (drop: ImageDrop) => void,
  signal?: AbortSignal,
) => Promise<() => void>;

// Live drag-resize state for the sidebar/outline handles. `frame` holds the
// pending rAF id that coalesces width writes (null when no flush is queued);
// `cleanup` detaches the window listeners, for unmount safety.
type PanelDragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
  lastWidth: number;
  frame: number | null;
  cleanup: () => void;
};

// Live drag-resize state for the reading-column edge handles. Snapshots the
// previous root CSS state so cancelling a drag restores auto/fixed sizing cleanly.
type ContentWidthDragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
  lastWidth: number;
  previousCssWidth: string;
  previousWidthMode: string | undefined;
  frame: number | null;
  cleanup: () => void;
};

export type MenuActionSubscriber = (
  onAction: (action: string) => void,
  signal?: AbortSignal,
) => Promise<() => void>;

export interface AppShellProps {
  port: DocumentPort;
  subscribeToEvents?: EventSubscriber | null;
  subscribeToImageDrops?: ImageDropSubscriber | null;
  subscribeToMenuActions?: MenuActionSubscriber | null;
  /**
   * Renders the file-action text buttons (新建/打开文件/打开文件夹/另存为)
   * in the header. Browser shells have no native menu bar and keep them;
   * production moves those actions into the macOS menu instead. Settings
   * stay at the bottom of the expanded sidebar.
   */
  fileActionsInHeader?: boolean;
  /**
   * Non-macOS native builds have no native menu bar: the header shows a
   * compact file-menu dropdown and owns the menu keyboard shortcuts at the
   * window level (routed through the same handler the macOS native menu
   * drives). Linux also drops the "Opus" title (its window is undecorated);
   * Windows keeps the title and draws its own caption buttons
   * (WindowControls) because its window is undecorated too.
   */
  customFileHeader?: boolean;
  externalError?: string | null;
  onDismissExternalError?: () => void;
}

const loadQuickSwitcher = () => import("./FileQuickSwitcher");
const FileQuickSwitcher = lazy(loadQuickSwitcher);
const AssistantPanel = lazy(() => import("../assistant/AssistantPanel"));
const PresentationOverlay = lazy(() => import("../present/PresentationOverlay"));

const ACTIVITY_RAIL_WIDTH = SHELL_ACTIVITY_RAIL_WIDTH;

interface PendingTableFocus extends TableFocusRequest {
  readonly tabId: string;
}

type ShellMenu = { x: number; y: number } & (
  | { kind: "context"; items: readonly ContextMenuItem[] }
  | { kind: "editor"; tabId: string; items: readonly ContextMenuItem[]; selectionAction?: ContextMenuItem }
  | { kind: "document"; tabId: string }
);

/** A click on the toolbar can move focus away from the editor. Prefer the
 * caret if still in sight. After scrolling away, start at the reading line. */
function startPosition(view: EditorView | null) {
  if (!view) return 0;
  const { head } = view.state.selection.main;
  const { scrollTop, clientHeight } = view.scrollDOM;
  if (!clientHeight) return head;
  const top = scrollTop - view.documentPadding.top;
  if (head) {
    const block = view.lineBlockAt(head);
    if (block.top >= top && block.top < top + clientHeight) return head;
  }
  if (scrollTop < 2) return 0;
  return view.lineBlockAtHeight(Math.max(0, top + clientHeight * .35)).from;
}

/**
 * Computes the character range of an editor's visible viewport (offsets into
 * the text currently displayed) for viewport-priority translation scheduling.
 * Called on demand at every scheduler pick, so it always reflects the current
 * document and scroll position. A zero-sized scroller (jsdom, hidden editors)
 * or any coordinate failure yields null → the scheduler falls back to
 * document order.
 */
const visibleTextRangeOf = (
  view: EditorView,
): TranslationTextRange | null => {
  try {
    const scroller = view.scrollDOM;
    const rect = scroller.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const contentRect = view.contentDOM.getBoundingClientRect();
    const x =
      contentRect.width > 0
        ? contentRect.left + Math.min(4, contentRect.width / 2)
        : rect.left + 4;
    const from = view.posAtCoords({ x, y: rect.top + 1 });
    const to = view.posAtCoords({ x, y: rect.bottom - 1 });
    const start = from ?? 0;
    const end = to ?? view.state.doc.length;
    return start <= end ? { from: start, to: end } : { from: end, to: start };
  } catch {
    return null;
  }
};

/**
 * Resolves the on-disk location of a saved clipboard image. The save dialog
 * returns paths relative to the document's parent directory when the pick
 * stays inside it; the asset scope needs the absolute location.
 */
const resolveImageSavePath = (
  input: ClipboardImageInput,
  savedPath: string,
): string | null => {
  if (savedPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(savedPath)) {
    return savedPath;
  }
  if (input.documentPath === null) return null;
  const normalized = input.documentPath.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return null;
  const directory = normalized.slice(0, index);
  return directory === "" ? `/${savedPath}` : `${directory}/${savedPath}`;
};

/**
 * Wraps the clipboard-image save so the pasted image always lands inside an
 * asset scope held by the tab. The save dialog defaults to the document's
 * parent directory (already scoped non-recursively at open), but the pick
 * can land in a subdirectory or anywhere else; without a scope the webview's
 * asset protocol refuses the URL and the image breaks permanently. The
 * backend grants a non-recursive scope over the saved file's own parent
 * directory, and the tab's close flow releases every scope it holds.
 */
export const withAssetScopeForSavedImage = (
  port: Pick<DocumentPort, "saveClipboardImage" | "acquireDocumentScope">,
  consumerId: string,
): ((input: ClipboardImageInput) => Promise<string | null>) => {
  return async (input) => {
    const path = await port.saveClipboardImage(input);
    if (path === null) return null;
    const absolute = resolveImageSavePath(input, path);
    if (absolute !== null) {
      try {
        await port.acquireDocumentScope(consumerId, absolute);
      } catch {
        // Best-effort: a failed scope grant must not drop the pasted image.
      }
    }
    return path;
  };
};

export default function AppShell({
  port,
  subscribeToEvents = null,
  subscribeToImageDrops = null,
  subscribeToMenuActions = null,
  fileActionsInHeader = true,
  customFileHeader = false,
  externalError = null,
  onDismissExternalError,
}: AppShellProps) {
  const controller = useAppController(port, subscribeToEvents);
  const search = useSearchNavigation(controller);
  // Latest controller for the native E2E runner: the runner reads through a
  // callback, so it always sees the current render's state instead of the
  // state captured when the runner effect started.
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const resolvedTheme = useTheme(
    controller.theme, controller.editorPreferences, controller.accentColor,
  );
  const sidebar = controller.sidebarPreferences;
  const setSidebar = controller.setSidebarPreferences;
  const outline = controller.outlinePreferences;
  const setOutline = controller.setOutlinePreferences;
  const sidebarAvailable = true;
  // Horizontal tabs stay visible above the editor regardless of sidebar state.
  const activeTabVisible = true;
  // Sidebar tab rows render titles and status flags only. Handing them whole
  // document snapshots would push every open document's text through a React
  // prop on each keystroke, and React's development build then stringifies
  // changed string props in its per-commit component-performance track — an
  // O(document size) cost per keystroke (see docs/performance.md). The
  // signature covers every field the rows render, so the summary keeps a
  // stable identity while nothing visible changes.
  const tabItemsKey = controller.state.tabs
    .map(
      (tab) =>
        `${tab.id}\u0000${tab.title}\u0000${tab.status}\u0000${tab.pendingSave?.requestId ?? ""}`,
    )
    .join("\u0001");
  const tabItems = useMemo(
    () =>
      controller.state.tabs.map(({ id, title, status, pendingSave }) => ({
        id,
        title,
        status,
        pendingSave,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabItemsKey],
  );
  const fileSwitcherPaths = useMemo(
    () => [
      ...new Set([
        ...controller.state.tabs.flatMap((tab) => tab.path ? [tab.path] : []),
        ...controller.recent.filter((item) => item.kind === "file").map((item) => item.path),
      ]),
    ],
    [controller.state.tabs, controller.recent],
  );
  const [settingsRequested, setSettingsRequested] = useState(false);
  const [sidebarView, setSidebarView] = useState<SidebarView>("files");
  const [revealEntry, setRevealEntry] = useState<RevealEntry>();
  const [fileSwitcherOpen, setFileSwitcherOpen] = useState(false);
  const [quickEntry, setQuickEntry] = useState<DirectoryEntry>();
  const [focusOpenedTab, setFocusOpenedTab] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ShellMenu | null>(null);
  const [selectionTranslation, setSelectionTranslation] = useState<{
    tab: DocumentSnapshot;
    doc: EditorView["state"]["doc"];
    text: string;
    anchor: SelectionAnchor;
  } | null>(null);
  const closeSelectionTranslation = useCallback(() => setSelectionTranslation(null), []);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  // Document-title rename (Obsidian-style): the title opens an inline editor
  // on click; the tab menu's 重命名 routes through `titleEditRequest` so the
  // target tab is activated before the editor opens. `sequence` lets a second
  // request on the same tab re-trigger the effect after the first was consumed,
  // and keys the input so every request remounts it (remount re-runs the
  // focus/select effect — reusing a mounted editor would look like nothing
  // happened).
  const [titleEditing, setTitleEditing] = useState<{
    tabId: string;
    sequence: number;
  } | null>(null);
  const [titleEditRequest, setTitleEditRequest] = useState<{
    tabId: string;
    sequence: number;
  } | null>(null);
  const titleEditSequenceRef = useRef(0);
  // Rename failures surface through the same app-alert channel, dismissible
  // like external errors.
  const [documentError, setDocumentError] = useState<string | null>(null);
  // Startup update check result; non-null only while the update prompt is
  // still pending or downloading.
  const [updateOffer, setUpdateOffer] = useState<UpdateOffer | null>(null);
  const [updateDownloading, setUpdateDownloading] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  // Manual update-check state surfaced in the settings dialog; the startup
  // check does not touch it (a startup offer opens the update dialog).
  const [updateCheckState, setUpdateCheckState] =
    useState<UpdateCheckState>("idle");
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [followOutline, setFollowOutline] = useState(true);
  const outlinePanelRef = useRef<OutlinePanelHandle>(null);
  const [showAssistant, setShowAssistant] = useState(false);
  const [assistantAutofocus, setAssistantAutofocus] = useState<AbortController | null>(null);
  const [tableQuote, setTableQuote] = useState<TableQuote>();
  const assistant = controller.assistantPreferences ?? defaultAssistant;
  const rightMin = showAssistant ? ASSISTANT_MIN : SIDEBAR_MIN_WIDTH;
  const [outlineResizing, setOutlineResizing] = useState(false);
  const [contentWidthResizing, setContentWidthResizing] = useState(false);
  // Runtime-only space hide for the explorer. It never writes the persisted
  // collapse preference, so a restart at a wide window shows the sidebar
  // again even if the previous session ended on a narrow window.
  const [sidebarAutoHidden, setSidebarAutoHidden] = useState(false);
  const windowWidth = useWindowWidth();
  const assistantWidth = Math.min(assistant.width, panelMaxWidth(windowWidth, 0));
  const rightWidth = showAssistant ? assistantWidth : outline.width;
  const panelDisplay = resolvePanelDisplayWidths({
    windowWidth,
    sidebarWidth: sidebar.width,
    sidebarCollapsed: sidebar.collapsed,
    sidebarAutoHidden,
    outlineWidth: rightWidth,
    outlineOpen,
  });
  const sidebarPanelVisible = panelDisplay.sidebarVisible;
  const headerLeadingWidth = ACTIVITY_RAIL_WIDTH + (sidebarPanelVisible ? panelDisplay.sidebarWidth : 0);
  // Browser shells have four file actions in place of the native menu. Use
  // the same compact menu as Windows/Linux when they would displace the tabs.
  const compactFiles = fileActionsInHeader && windowWidth - headerLeadingWidth < (outlineOpen ? 672 : 528);
  const inlineFiles = fileActionsInHeader && !compactFiles;
  useLayoutEffect(() => {
    if (!sidebarPanelVisible) {
      setSidebarView("files");
      setRevealEntry(undefined);
    }
  }, [sidebarPanelVisible]);
  // Window-width guard: a narrow window reclaims the outline first and then
  // the explorer so the reading column never drops below a usable width.
  // Wide persisted panel preferences are displayed clamped by the resolver
  // above instead of being persisted back or crushing the editor.
  const panelLayoutGuard = usePanelLayoutGuard({
    windowWidth,
    sidebarWidth: sidebar.width,
    sidebarCollapsed: sidebar.collapsed,
    sidebarAutoHidden,
    outlineWidth: rightWidth,
    outlineOpen,
    hideSidebar: () => setSidebarAutoHidden(true),
    showSidebar: () => setSidebarAutoHidden(false),
    openOutline: () => setOutlineOpen(true),
    closeOutline: () => setOutlineOpen(false),
  });
  // User-initiated panel changes respect the editor floor too: opening the
  // outline makes the explorer give way when both preferred widths no longer
  // fit. Expanding the explorer lets the guard close (and remember) the
  // outline through the same space rule.
  const openRightPanel = (chat: boolean, quote?: TableQuote) => {
    panelLayoutGuard.noteManualOutlineToggle();
    const width = chat ? assistantWidth : outline.width;
    if (!sidebar.collapsed) setSidebarAutoHidden(sidebar.width + width > panelDisplay.room);
    setShowAssistant(chat);
    setTableQuote(quote);
    if (chat) setAssistantAutofocus(new AbortController());
    setOutlineOpen(true);
  };
  const openOutlinePanel = () => openRightPanel(false);
  const openAssistant = () => openRightPanel(true);
  const revealSidebarPanel = (entry?: RevealEntry) => {
    setSidebarView("files");
    setRevealEntry(entry);
    setSidebarAutoHidden(false);
    setSidebar((current) =>
      current.collapsed ? { ...current, collapsed: false } : current,
    );
  };
  const toggleSidebarPanel = () => {
    if (sidebarPanelVisible) {
      setSidebarAutoHidden(false);
      setSidebar((current) => ({ ...current, collapsed: true }));
      return;
    }
    revealSidebarPanel();
  };
  const toggleOutlinePanel = () => {
    if (outlineOpen) {
      panelLayoutGuard.noteManualOutlineToggle();
      setOutlineOpen(false);
      if (sidebarAutoHidden && panelDisplay.room >= SIDEBAR_MIN_WIDTH) setSidebarAutoHidden(false);
      return;
    }
    openRightPanel(showAssistant);
  };
  // Drag-resize writes the live width straight to the panel and header instead
  // of re-rendering the whole shell on every pointermove; the final width is
  // committed to the preferences (which persist the session) once, on
  // pointerup, and the committed width is restored on pointercancel.
  const headerRef = useRef<HTMLElement>(null);
  const sidebarRailRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarResizeRef = useRef<PanelDragState | null>(null);
  const outlineRailRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLElement>(null);
  const outlineResizeRef = useRef<PanelDragState | null>(null);
  const contentWidthResizeRef = useRef<ContentWidthDragState | null>(null);
  // Move/up/cancel are tracked on window listeners registered at pointerdown
  // rather than on the handle element: WebKitGTK under Wayland cannot be
  // relied on to keep pointer capture, and a lost capture must never strand
  // the resizing state (a stranded `*-resizing` body class freezes the UI).
  //
  // Width writes go straight to the rail/panel DOM (React stays out of the
  // per-frame path) and are coalesced into one animation frame so a high-rate
  // Wayland pointer cannot queue redundant layouts. Because the panel edge
  // itself follows the pointer, the drag reads as a real resize rather than a
  // detached divider floating over the editor.
  const beginPanelResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    options: {
      dragRef: RefObject<PanelDragState | null>;
      railRef: RefObject<HTMLDivElement | null>;
      panelRef: RefObject<HTMLElement | null>;
      startWidth: number;
      /** Widest this panel may become without breaking the editor floor. */
      maxWidth: number;
      minWidth?: number;
      direction: 1 | -1;
      setResizing: (resizing: boolean) => void;
      onLiveWidthChange?: (width: number) => void;
      commit: (width: number) => void;
    },
  ) => {
    if (event.button !== 0) return;
    if (options.maxWidth < SIDEBAR_MIN_WIDTH) return;
    // Without this the press can start a text-selection gesture in WebKit
    // before the resizing body class lands; selecting editor text mid-drag is
    // never desirable on a resize handle. (Focus still reaches the handle
    // via keyboard; pointer focus is unnecessary.)
    event.preventDefault();
    const applyWidth = (width: number) => {
      const rail = options.railRef.current;
      const panel = options.panelRef.current;
      if (rail !== null) rail.style.width = `${width}px`;
      if (panel !== null) panel.style.width = `${width}px`;
      options.onLiveWidthChange?.(width);
    };
    const drag: PanelDragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: options.startWidth,
      lastWidth: options.startWidth,
      frame: null,
      cleanup: () => {},
    };
    const flush = () => {
      drag.frame = null;
      applyWidth(drag.lastWidth);
    };
    const scheduleFlush = () => {
      if (drag.frame !== null) return;
      if (typeof requestAnimationFrame === "function") {
        drag.frame = requestAnimationFrame(flush);
      } else {
        flush();
      }
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("lostpointercapture", onCancel);
      window.removeEventListener("blur", onBlur);
      if (drag.frame !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(drag.frame);
      }
      options.dragRef.current = null;
      options.setResizing(false);
      if (commit && drag.lastWidth !== drag.startWidth) {
        options.commit(drag.lastWidth);
      } else if (!commit) {
        // A cancelled drag puts the committed width back: the live writes
        // went straight to the DOM, so React never knew about them.
        applyWidth(drag.startWidth);
      }
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== drag.pointerId) return;
      // `buttons === 0` means the button was released but the matching
      // pointerup never arrived — a real failure mode where XWayland loses
      // the grab mid-drag and motion/up events vanish (the grab transfer
      // tears down the GTK seat, stranding the resizing state). Rather than
      // leave the app frozen, unstrand by committing the current width.
      if (move.buttons === 0) {
        finish(true);
        return;
      }
      drag.lastWidth = Math.max(options.minWidth ?? SIDEBAR_MIN_WIDTH, clampPanelResizeWidth(
        drag.startWidth + options.direction * (move.clientX - drag.startX),
        options.maxWidth,
      ));
      scheduleFlush();
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== drag.pointerId) return;
      finish(true);
    };
    const onCancel = (cancel: Event) => {
      if (
        cancel instanceof PointerEvent &&
        cancel.pointerId !== drag.pointerId
      ) {
        return;
      }
      finish(false);
    };
    // Losing window focus mid-drag (Alt-Tab, an OS-level overlay, a Wayland
    // window that steals the seat) can swallow the remaining pointer events
    // too; cancel so the resizing state never strands the UI.
    const onBlur = () => {
      finish(false);
    };
    drag.cleanup = () => finish(false);
    options.dragRef.current = drag;
    // No setPointerCapture on purpose: WebKitGTK on wlroots compositors
    // (niri) wedges the GTK seat grab when the webview captures the pointer,
    // freezing all input. The window listeners above make capture redundant.
    options.setResizing(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("lostpointercapture", onCancel);
    window.addEventListener("blur", onBlur);
  };
  // If the shell unmounts mid-drag, release the listeners so nothing leaks.
  useEffect(() => {
    const sidebarDrag = sidebarResizeRef;
    const outlineDrag = outlineResizeRef;
    const contentWidthDrag = contentWidthResizeRef;
    return () => {
      sidebarDrag.current?.cleanup();
      outlineDrag.current?.cleanup();
      contentWidthDrag.current?.cleanup();
    };
  }, []);
  const sidebarResizeLimit = (): number =>
    panelMaxWidth(
      window.innerWidth,
      outlineOpen ? panelDisplay.outlineWidth : 0,
    );
  const outlineResizeLimit = (): number =>
    panelMaxWidth(
      window.innerWidth,
      sidebarPanelVisible ? panelDisplay.sidebarWidth : 0,
    );
  const startSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const maxWidth = sidebarResizeLimit();
    if (maxWidth < SIDEBAR_MIN_WIDTH) return;
    beginPanelResize(event, {
      dragRef: sidebarResizeRef,
      railRef: sidebarRailRef,
      panelRef: sidebarRef,
      startWidth: panelDisplay.sidebarWidth,
      maxWidth,
      direction: 1,
      setResizing: setSidebarResizing,
      onLiveWidthChange: (width) => {
        headerRef.current?.style.setProperty(
          "--header-leading-width",
          `${ACTIVITY_RAIL_WIDTH + width}px`,
        );
      },
      commit: (width) => {
        setSidebar((current) =>
          current.width === width ? current : { ...current, width },
        );
      },
    });
  };
  const onSidebarResizerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = 16;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const maxWidth = sidebarResizeLimit();
    if (maxWidth < SIDEBAR_MIN_WIDTH) return;
    const delta = event.key === "ArrowRight" ? step : -step;
    const next = clampPanelResizeWidth(
      panelDisplay.sidebarWidth + delta,
      maxWidth,
    );
    if (next === panelDisplay.sidebarWidth) return;
    setSidebar((current) => ({ ...current, width: next }));
  };
  const commitRightWidth = (width: number) => {
    if (showAssistant) {
      controller.setAssistantPreferences(previous => ({ ...(previous ?? defaultAssistant), width }));
    } else {
      setOutline(current => current.width === width ? current : { width });
    }
  };
  const startOutlineResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const maxWidth = outlineResizeLimit();
    if (maxWidth < rightMin) return;
    beginPanelResize(event, {
      dragRef: outlineResizeRef,
      railRef: outlineRailRef,
      panelRef: outlineRef,
      startWidth: panelDisplay.outlineWidth,
      minWidth: rightMin,
      maxWidth,
      direction: -1,
      setResizing: setOutlineResizing,
      onLiveWidthChange: width => headerRef.current?.style.setProperty("--header-right-width", width + "px"),
      commit: commitRightWidth,
    });
  };
  const onOutlineResizerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const maxWidth = outlineResizeLimit();
    if (maxWidth < rightMin) return;
    const delta = event.key === "ArrowLeft" ? 16 : -16;
    const next = Math.max(rightMin, clampPanelResizeWidth(panelDisplay.outlineWidth + delta, maxWidth));
    if (next !== panelDisplay.outlineWidth) commitRightWidth(next);
  };
  // The resizers' ARIA max follows the same layout-aware cap used while
  // dragging: the activity rail, the other visible panel and the editor floor
  // all constrain what a drag or key press can reach.
  const sidebarResizeMaxWidth = panelMaxWidth(
    windowWidth,
    outlineOpen ? panelDisplay.outlineWidth : 0,
  );
  const outlineResizeMaxWidth = panelMaxWidth(
    windowWidth,
    sidebarPanelVisible ? panelDisplay.sidebarWidth : 0,
  );
  // While dragging, force the resize cursor and block text selection
  // anywhere under the pointer.
  useEffect(() => {
    if (!sidebarResizing) return;
    document.body.classList.add("sidebar-resizing");
    return () => document.body.classList.remove("sidebar-resizing");
  }, [sidebarResizing]);
  useEffect(() => {
    if (!outlineResizing) return;
    document.body.classList.add("outline-resizing");
    return () => document.body.classList.remove("outline-resizing");
  }, [outlineResizing]);
  useEffect(() => {
    if (!contentWidthResizing) return;
    document.body.classList.add("content-width-resizing");
    return () => document.body.classList.remove("content-width-resizing");
  }, [contentWidthResizing]);
  const workspacePath = controller.workspace?.path ?? null;
  const fileRoot = (path: string) => workspacePath && isBookmarkPathUnder(path, workspacePath) ? workspacePath : null;
  const fileBookmarked = (path: string) => hasBookmark(controller.bookmarks, fileRoot(path), "file", path);
  const bookmarkFile = (path: string) =>
    controller.setBookmarks(current => toggleBookmark(current, fileRoot(path), "file", path));
  useLayoutEffect(() => {
    setSidebarView("files");
    setRevealEntry(undefined);
    setQuickEntry(undefined);
  }, [workspacePath]);
  const [imageDrop, setImageDrop] = useState<EditorImageDrop | null>(null);
  const imageDropSequenceRef = useRef(0);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const updateButtonRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLElement>(null);
  const editorAreaRef = useRef<HTMLDivElement>(null);
  // The live EditorView of the active tab, fed by MarkdownEditor's
  // onEditorView prop; the translation viewport provider reads it on demand.
  const activeEditorViewRef = useRef<EditorView | null>(null);
  // MarkdownEditor reports its view from a passive effect. During a tab
  // switch the next draft can render before the previous view is released.
  const [mountedEditor, setMountedEditor] = useState<{ tabId: string; view: EditorView } | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pendingTabFocusRef = useRef<"close" | "reopen" | null>(null);
  const active = controller.state.tabs.find(
    (tab) => tab.id === controller.state.activeId,
  );
  const activeEditorView = mountedEditor && mountedEditor.tabId === active?.id ? mountedEditor.view : null;
  const rightPanelAvailable = Boolean(active) || showAssistant;
  const contentWidthEditorSpan = editorColumnWidthOf(
    windowWidth,
    sidebarPanelVisible ? panelDisplay.sidebarWidth : 0,
    outlineOpen ? panelDisplay.outlineWidth : 0,
  );
  const contentWidthResizeMax =
    windowWidth > 0
      ? contentWidthMax(contentWidthEditorSpan)
      : EDITOR_PREFERENCE_LIMITS.contentWidthPx.max;
  const showContentWidthHandles =
    Boolean(active) &&
    contentWidthResizeMax >= EDITOR_PREFERENCE_LIMITS.contentWidthPx.min;
  const contentWidthAriaValueNow = Math.min(
    contentWidthResizeMax,
    Math.max(
      EDITOR_PREFERENCE_LIMITS.contentWidthPx.min,
      controller.editorPreferences.contentWidthPx,
    ),
  );
  const contentWidthLiveLimit = (): number => {
    const scrollerWidth =
      activeEditorViewRef.current?.scrollDOM.clientWidth ||
      editorAreaRef.current?.clientWidth ||
      0;
    return scrollerWidth > 0
      ? contentWidthMax(scrollerWidth)
      : contentWidthResizeMax;
  };
  const measuredContentColumnWidth = (maxWidth: number): number => {
    const measured =
      activeEditorViewRef.current?.contentDOM.getBoundingClientRect().width ||
      editorAreaRef.current
        ?.querySelector<HTMLElement>(".cm-content")
        ?.getBoundingClientRect().width ||
      0;
    if (measured > 0) {
      return clampContentResizeWidth(measured, maxWidth);
    }
    return clampContentResizeWidth(
      controllerRef.current.editorPreferences.contentWidthPx,
      maxWidth,
    );
  };
  const startContentWidthResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    direction: 1 | -1,
  ) => {
    if (event.button !== 0) return;
    const maxWidth = contentWidthLiveLimit();
    if (maxWidth < EDITOR_PREFERENCE_LIMITS.contentWidthPx.min) return;
    const startWidth = measuredContentColumnWidth(maxWidth);
    event.preventDefault();
    const root = document.documentElement;
    const previousCssWidth = root.style.getPropertyValue(
      "--editor-content-width",
    );
    const previousWidthMode = root.dataset.editorWidthMode;
    const applyWidth = (width: number) => {
      root.dataset.editorWidthMode = "fixed";
      root.style.setProperty("--editor-content-width", `${width}px`);
    };
    const drag: ContentWidthDragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth,
      lastWidth: startWidth,
      previousCssWidth,
      previousWidthMode,
      frame: null,
      cleanup: () => {},
    };
    const flush = () => {
      drag.frame = null;
      applyWidth(drag.lastWidth);
    };
    const scheduleFlush = () => {
      if (drag.frame !== null) return;
      if (typeof requestAnimationFrame === "function") {
        drag.frame = requestAnimationFrame(flush);
      } else {
        flush();
      }
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("lostpointercapture", onCancel);
      window.removeEventListener("blur", onBlur);
      if (drag.frame !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(drag.frame);
      }
      contentWidthResizeRef.current = null;
      setContentWidthResizing(false);
      if (commit && drag.lastWidth !== drag.startWidth) {
        applyWidth(drag.lastWidth);
        const currentPrefs = controllerRef.current.editorPreferences;
        controllerRef.current.setEditorPreferences({
          ...currentPrefs,
          contentWidthPx: drag.lastWidth,
          contentWidthPinned: true,
        });
      } else {
        if (drag.previousCssWidth) {
          root.style.setProperty(
            "--editor-content-width",
            drag.previousCssWidth,
          );
        } else {
          root.style.removeProperty("--editor-content-width");
        }
        if (drag.previousWidthMode === undefined) {
          delete root.dataset.editorWidthMode;
        } else {
          root.dataset.editorWidthMode = drag.previousWidthMode;
        }
      }
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== drag.pointerId) return;
      if (move.buttons === 0) {
        finish(true);
        return;
      }
      drag.lastWidth = clampContentResizeWidth(
        drag.startWidth + direction * 2 * (move.clientX - drag.startX),
        maxWidth,
      );
      scheduleFlush();
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== drag.pointerId) return;
      finish(true);
    };
    const onCancel = (cancel: Event) => {
      if (
        cancel instanceof PointerEvent &&
        cancel.pointerId !== drag.pointerId
      ) {
        return;
      }
      finish(false);
    };
    const onBlur = () => {
      finish(false);
    };
    drag.cleanup = () => finish(false);
    contentWidthResizeRef.current = drag;
    // No setPointerCapture for WebKitGTK/Wayland seat safety.
    setContentWidthResizing(true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("lostpointercapture", onCancel);
    window.addEventListener("blur", onBlur);
  };
  const resetContentWidth = () => {
    const { contentWidthPinned: _pinned, ...rest } =
      controllerRef.current.editorPreferences;
    controllerRef.current.setEditorPreferences({
      ...rest,
      contentWidthPx: DEFAULT_EDITOR_PREFERENCES.contentWidthPx,
    });
  };
  const onContentWidthKeyDown = (
    event: KeyboardEvent<HTMLDivElement>,
    direction: 1 | -1,
  ) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const maxWidth = contentWidthLiveLimit();
    if (maxWidth < EDITOR_PREFERENCE_LIMITS.contentWidthPx.min) return;
    const step = 20;
    const delta = (event.key === "ArrowRight" ? step : -step) * direction;
    const baseWidth = measuredContentColumnWidth(maxWidth);
    const next = clampContentResizeWidth(baseWidth + delta, maxWidth);
    if (next === baseWidth) return;
    const currentPrefs = controllerRef.current.editorPreferences;
    controllerRef.current.setEditorPreferences({
      ...currentPrefs,
      contentWidthPx: next,
      contentWidthPinned: true,
    });
  };
  const viewMode = controller.viewModeOf(active?.id);
  const presenting = controller.presentationOpenOf(active?.id);
  const presentation = active && controller.presentationTabs.get(active.id);
  const activeTranslation = controller.translationOf(active?.id);
  const translationProgress = activeTranslation?.state.phase === "translating"
    ? activeTranslation.state
    : null;
  // Keep the source still behind the blur. Only live reading needs the
  // intermediate text, syntax trees, outline and scroll measurements.
  const translatingPartial = translationProgress?.compact
    ? translationProgress.translatedText
    : undefined;
  // A translation on screen — finished or partial — freezes the editor:
  // value is the (partial) translated text, the view mode is forced to
  // reading, and save/change are no-ops.
  const translationReady =
    activeTranslation?.state.phase === "ready" &&
    activeTranslation.visible === true;
  const translationShown = translationReady || translatingPartial !== undefined;
  // Don't retain a table's document revision after leaving the note.
  useEffect(() => {
    if (tableQuote && (!outlineOpen || activeEditorView?.state.doc !== tableQuote.source)) {
      setTableQuote(undefined);
    }
  }, [tableQuote, outlineOpen, activeEditorView, active?.text, translationShown]);
  const presentationInvoker = useRef<HTMLElement | null>(null);
  const startPresentation = (initialMode: StageMode, selected = false) => {
    const view = activeEditorViewRef.current;
    if (!active || translationProgress || view?.compositionStarted) return;
    const range = selected ? view?.state.selection.main : null;
    if (selected && (!range || range.empty)) return;
    presentationInvoker.current = document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body ? document.activeElement : view?.contentDOM ?? null;
    controller.openPresentation(active.id, {
      initialMode,
      initialPosition: selected ? 0 : startPosition(view),
      ...(range && { selection: { from: range.from, to: range.to } }),
    });
  };
  let translationLabel = "翻译文档";
  if (translationProgress) translationLabel = "取消翻译";
  else if (translationReady) translationLabel = "显示原文";
  else if (activeTranslation?.state.phase === "ready") translationLabel = "显示译文";
  const toggleDocumentTranslation = () => {
    if (active) controller.toggleTranslation(active.id);
  };
  const presentDocument = (selected = false) => startPresentation("talk", selected);
  // The reading control is always reachable. A translated document still
  // needs a way back to its source when the titlebar tools are hidden.
  const showEditorStateBar = translationShown && !outlineOpen;
  // The translation scheduler picks batches nearest the visible character
  // range of the active editor. The range is provided on demand — the getter
  // is read fresh at every batch pick, so no scroll listener is needed — and
  // the EditorView instance is stable across translation toggles (keyed by
  // tab). Registered while the view exists (reading it outside a run is
  // harmless) and unregistered when the view is destroyed or the tab changes.
  useEffect(() => {
    const view = activeEditorViewRef.current;
    if (!view) return;
    controller.setTranslationViewportProvider(() => visibleTextRangeOf(view));
    return () => controller.setTranslationViewportProvider(null);
  }, [controller.setTranslationViewportProvider, activeEditorView, active?.id]);
  const [tableFocusRequest, setTableFocusRequest] = useState<
    PendingTableFocus | null
  >(null);
  const tableFocusSequenceRef = useRef(0);
  // Per-tab light-mode UI state: "继续完整渲染" overrides and banner
  // dismissals are tab-scoped, so they are pruned as soon as a tab closes —
  // a closed-and-reopened document always returns to automatic mode.
  const [forceFullTabs, setForceFullTabs] = useState<ReadonlySet<string>>(new Set());
  const [dismissedPerfTabs, setDismissedPerfTabs] = useState<ReadonlySet<string>>(new Set());
  const tabIdsKey = controller.state.tabs.map((tab) => tab.id).join("\n");
  useEffect(() => {
    const open = new Set(controller.state.tabs.map((tab) => tab.id));
    const prune = (current: ReadonlySet<string>) => {
      if ([...current].every((id) => open.has(id))) return current;
      return new Set([...current].filter((id) => open.has(id)));
    };
    setForceFullTabs(prune);
    setDismissedPerfTabs(prune);
    setTableFocusRequest((current) =>
      current && !open.has(current.tabId) ? null : current
    );
    // Keyed on the open tab ids; the reducer's tab list is the source of truth.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabIdsKey]);
  const documentOutline = useDocumentOutline(active?.id, tabIdsKey);
  // Scroll-derived shell state: the title folds away once the document is
  // scrolled, and the outline highlights the section holding the viewport.
  // An open inline title editor pins the title expanded.
  const editorScrollState = useEditorScrollState(
    activeEditorView,
    outlineOpen && !showAssistant ? documentOutline.headings : null,
    documentOutline.navigation,
  );
  // The title must never be made inert/aria-hidden while it owns focus: a
  // wheel scroll with the title button focused would otherwise drop focus to
  // the body and strand the user. Focus inside the title keeps it expanded.
  const titleRef = useRef<HTMLDivElement>(null);
  const [titleHasFocus, setTitleHasFocus] = useState(false);
  const titleCompact =
    editorScrollState.titleCompact && titleEditing === null && !titleHasFocus;
  // The title and controls share a fixed slot. Only the title follows the
  // document scroll, leaving the buttons clear of CodeMirror's text and caret.
  useLayoutEffect(() => {
    const title = titleRef.current;
    const scroller = activeEditorView?.scrollDOM;
    if (!title || !scroller || titleCompact) return;
    const follow = () => {
      title.style.translate = titleEditing || titleHasFocus ? "" : `0 ${-scroller.scrollTop}px`;
    };
    follow();
    scroller.addEventListener("scroll", follow, { passive: true });
    return () => scroller.removeEventListener("scroll", follow);
  }, [activeEditorView, titleCompact, titleEditing, titleHasFocus]);
  // Closing the inline title editor removes the focused input; browsers move
  // focus to the body without a React blur in that case, so clear the flag
  // unless focus really stayed inside the title.
  useEffect(() => {
    if (titleEditing !== null) return;
    if (!titleRef.current?.contains(document.activeElement)) {
      setTitleHasFocus(false);
    }
  }, [titleEditing]);
  const requestTableEdit = (request: TableCellEditRequest) => {
    if (!active) return;
    const tabId = active.id;
    tableFocusSequenceRef.current += 1;
    setTableFocusRequest({
      ...request,
      tabId,
      sequence: tableFocusSequenceRef.current,
    });
    controller.setViewMode(tabId, "editing");
  };
  const consumeTableFocus = (
    tabId: string,
    request: TableFocusRequest,
  ) => {
    setTableFocusRequest((current) =>
      current?.tabId === tabId && current.sequence === request.sequence
        ? null
        : current
    );
  };
  const activeText = active?.text ?? null;
  // Bounded per keystroke: O(1) for out-of-band documents, one synchronous
  // scan per tab switch, debounced re-evaluation for in-band edits.
  const automaticMode = useAutomaticPerformanceMode(active?.id ?? null, activeText);
  const forceFull = active !== undefined && forceFullTabs.has(active.id);
  const lightMode = automaticMode === "light" && !forceFull;
  const reducedSyntaxLightMode =
    lightMode && (activeText?.length ?? 0) >= REDUCED_SYNTAX_MIN_LENGTH;
  const showPerfBanner = Boolean(
    active && automaticMode === "light" && !forceFull && !dismissedPerfTabs.has(active.id),
  );
  const closing = controller.state.tabs.find(
    (tab) => tab.id === controller.closeDocumentId,
  );
  // Only one modal at a time, in priority order: the close confirmation, the
  // save-failure dialog, the launch recovery flow, a per-tab conflict, then
  // settings (the only user-triggered one, so it yields to everything else).
  // The auto update prompt comes last and yields to every other modal.
  const conflictTab =
    !closing && !controller.saveError && active?.status === "conflict"
      ? active
      : null;
  const recoveryOpen =
    !closing && !controller.saveError && !conflictTab &&
    Boolean(controller.recoveryDrafts?.length);
  const saveErrorOpen = !closing && Boolean(controller.saveError);
  const settingsOpen =
    settingsRequested && !closing && !saveErrorOpen && !recoveryOpen && !conflictTab;
  const updateOpen =
    updateOffer !== null &&
    !closing &&
    !saveErrorOpen &&
    !recoveryOpen &&
    !conflictTab &&
    !settingsOpen;
  const anyDialogOpen = Boolean(
    closing || saveErrorOpen || recoveryOpen || conflictTab || settingsOpen || updateOpen,
  );
  const showTranslationProgress =
    activeTranslation?.visible && !anyDialogOpen && !fileSwitcherOpen && !presenting;
  const stageOpen = presenting && !anyDialogOpen && !fileSwitcherOpen;
  const selectionOpen = selectionTranslation !== null &&
    active?.id === selectionTranslation.tab.id && active.path === selectionTranslation.tab.path &&
    active.text === selectionTranslation.tab.text && activeEditorView?.state.doc === selectionTranslation.doc &&
    !anyDialogOpen && !fileSwitcherOpen && !presenting && !translationProgress && !contextMenu;
  useEffect(() => {
    if (selectionTranslation && !selectionOpen) setSelectionTranslation(null);
  }, [selectionTranslation, selectionOpen]);
  useLayoutEffect(() => {
    if (presenting || anyDialogOpen || !presentationInvoker.current) return;
    const el = presentationInvoker.current;
    presentationInvoker.current = null;
    if (el.isConnected && !el.closest("[inert]")) el.focus({ preventScroll: true });
    else activeEditorViewRef.current?.focus();
  }, [presenting, anyDialogOpen]);
  // The app-wide alert channel. A missing translation key is a setup hint,
  // not a failure: it gets a quieter accent tone and a direct settings action.
  const alertMessage = documentError ?? controller.error ?? externalError;
  const translationKeyHint = alertMessage === TRANSLATION_KEY_MISSING_MESSAGE;

  useGSAP(
    () => {
      const root = shellRef.current;
      if (!root) return;
      const header = root.querySelector<HTMLElement>(".app-header");
      if (header) animatePanelIntro(header);
    },
    { scope: shellRef },
  );

  // Elastic scale hover applies to header actions, not tab controls; the
  // activity rail stays fixed-scale. Rebinds when conditionally rendered
  // buttons change; cleanup removes listeners and in-flight transforms.
  // Panel toggles additionally animate the icon's divider line on hover as
  // a preview of the collapse/expand they trigger.
  const panelDividerStateRef = useRef({ leftCollapsed: true, rightCollapsed: true });
  panelDividerStateRef.current = {
    leftCollapsed: !sidebarPanelVisible,
    rightCollapsed: !outlineOpen,
  };
  useGSAP(
    () => {
      const root = shellRef.current;
      if (!root) return;
      const header = root.querySelector<HTMLElement>(".app-header");
      if (!header) return;
      const cleanups = [
        bindButtonHoverMotion(
          header,
          "button:not(:disabled):not(.tab):not(.tab-close):not(.tab-create)",
        ),
      ];
      // Rail buttons keep a fixed scale so their panel dividers stay stable.
      const leftToggle = root.querySelector<HTMLElement>(".sidebar-toggle");
      if (leftToggle) {
        cleanups.push(
          bindPanelDividerHover(
            leftToggle,
            "left",
            () => panelDividerStateRef.current.leftCollapsed,
          ),
        );
      }
      const rightToggle = header.querySelector<HTMLElement>(".right-sidebar-toggle");
      if (rightToggle) {
        cleanups.push(
          bindPanelDividerHover(
            rightToggle,
            "right",
            () => panelDividerStateRef.current.rightCollapsed,
          ),
        );
      }
      const viewModeToggle = root.querySelector<HTMLElement>(".view-mode-toggle");
      if (viewModeToggle) cleanups.push(bindViewModeHover(viewModeToggle));
      const translateToggle = root.querySelector<HTMLElement>(".translate-toggle");
      if (translateToggle) cleanups.push(bindTranslateHover(translateToggle));
      return () => {
        cleanups.forEach((cleanup) => cleanup());
      };
    },
    {
      scope: shellRef,
      dependencies: [
        sidebarAvailable,
        controller.state.tabs.length > 0,
        Boolean(active),
        outlineOpen,
        showAssistant,
        inlineFiles,
      ],
      revertOnUpdate: true,
    },
  );

  // Keep each panel toggle icon's divider in sync with the panel state;
  // tweened, so clicking the toggle animates the icon along with the panel.
  useGSAP(
    () => {
      const root = shellRef.current;
      if (!root) return;
      const leftToggle = root.querySelector<HTMLElement>(".sidebar-toggle");
      if (leftToggle) setPanelDividerState(leftToggle, "left", !sidebarPanelVisible);
      const rightToggle = root.querySelector<HTMLElement>(".right-sidebar-toggle");
      if (rightToggle) setPanelDividerState(rightToggle, "right", !outlineOpen);
    },
    {
      scope: shellRef,
      dependencies: [
        sidebarPanelVisible,
        outlineOpen,
        sidebarAvailable,
        Boolean(active),
      ],
    },
  );

  useGSAP(
    () => {
      const banner = shellRef.current?.querySelector<HTMLElement>(
        '[data-motion-panel="perf-banner"]',
      );
      if (banner) animatePanelIntro(banner);
    },
    {
      scope: shellRef,
      dependencies: [showPerfBanner],
      revertOnUpdate: true,
    },
  );

  useGSAP(
    () => {
      const root = shellRef.current;
      if (!root) return;
      root
        .querySelectorAll<HTMLElement>("[data-motion-dialog]")
        .forEach((dialog) => animateDialogIntro(dialog));
    },
    {
      scope: shellRef,
      dependencies: [
        settingsOpen,
        closing?.id,
        saveErrorOpen,
        recoveryOpen,
        conflictTab?.id,
        updateOpen,
      ],
      revertOnUpdate: true,
    },
  );

  // Set by explicit user open actions (picker buttons, recent-folder items);
  // only those reveal the drawer — session restores keep the persisted
  // collapse state.
  const revealSidebarOnOpenRef = useRef(false);

  // Opening a workspace through an explicit user action always reveals the
  // drawer; it stays manually collapsible afterwards.
  useEffect(() => {
    if (!workspacePath || !revealSidebarOnOpenRef.current) return;
    revealSidebarOnOpenRef.current = false;
    revealSidebarPanel();
    // The reveal helper is recreated with the current panel widths; the ref
    // guard above keeps the effect from acting on anything but an explicit
    // workspace open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath, setSidebar]);

  useEffect(() => {
    if (!subscribeToImageDrops) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void subscribeToImageDrops((drop) => {
      if (disposed || controllerRef.current.presentationOpenOf(controllerRef.current.state.activeId)) return;
      imageDropSequenceRef.current += 1;
      setImageDrop({ sequence: imageDropSequenceRef.current, ...drop });
    }).then((created) => {
      if (disposed) created();
      else unlisten = created;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [subscribeToImageDrops]);

  // One best-effort update check at startup; only an available update is
  // acted on, so launching never depends on the update channel.
  useEffect(() => {
    let disposed = false;
    void checkUpdate().then((result) => {
      if (disposed || result.status !== "update") return;
      setUpdateOffer(result.offer);
    });
    return () => {
      disposed = true;
    };
  }, []);

  // Native E2E scenario runner. The dynamic import is compiled only into the
  // dedicated test build (`MODE === "native-e2e"` plus the `native-e2e`
  // Cargo feature); normal production builds have MODE "production" and
  // never include the runner chunk. It drives the real controller, the real
  // CodeMirror view, and the real TauriDocumentPort — nothing here is
  // exercised by the browser-shell E2E mode.
  useEffect(() => {
    if (import.meta.env.MODE !== "native-e2e") return;
    let disposed = false;
    void import("./nativeE2e")
      .then(({ runNativeE2e }) => {
        if (disposed) return undefined;
        return runNativeE2e({
          port,
          controller: () => controllerRef.current,
          editorView: () => activeEditorViewRef.current,
        });
      })
      .catch((error: unknown) => {
        // The runner writes its own failure report through the marker/report
        // channel; this only keeps an unexpected load/startup failure visible
        // in the native log.
        console.error("native E2E runner failed", error);
      });
    return () => {
      disposed = true;
    };
  }, [port]);

  // Manual check from the settings dialog. An available update hands off to
  // the existing update dialog (which yields to the open settings dialog and
  // appears after it closes); the other outcomes are reported inline in the
  // settings dialog through updateCheckState. A result resolving after the
  // shell unmounted is dropped, mirroring the startup check's guard.
  const updateCheckDisposedRef = useRef(false);
  useEffect(() => {
    updateCheckDisposedRef.current = false;
    return () => {
      updateCheckDisposedRef.current = true;
    };
  }, []);
  const checkForUpdates = () => {
    if (updateCheckState === "checking") return;
    setUpdateCheckState("checking");
    void checkUpdate().then((result) => {
      if (updateCheckDisposedRef.current) return;
      if (result.status === "update") {
        setUpdateCheckState("idle");
        setUpdateOffer(result.offer);
        return;
      }
      setUpdateCheckState(result.status);
    });
  };

  const reopenClosed = () => {
    if (controller.state.recentlyClosed.length === 0) return;
    pendingTabFocusRef.current = "reopen";
    controller.reopenClosed();
  };

  // Resolve open tabs before reading from disk. A newer click wins even
  // if the first file read finishes before the second one.
  const navigation = useRef(0);
  const openSidebarFile = useCallback(async (path: string, valid?: () => boolean) => {
    const ticket = ++navigation.current;
    const current = controllerRef.current;
    const wanted = () => ticket === navigation.current &&
      current.workspace === controllerRef.current.workspace && (!valid || valid());
    const tab = findTabByPath(current.state, path, detectPathPlatform());
    if (!tab) return current.openPath(path, wanted);
    if (!wanted()) return null;
    current.activate(tab.id);
    return tab.id;
  }, []);

  const documentBookmarks = useDocumentBookmarks({
    active, view: activeEditorView, controller, navigation,
    openFile: openSidebarFile, report: setDocumentError,
    translated: translationShown, translating: !!translationProgress,
  });

  // Enter in the switcher or a new note field should lead straight to
  // typing. Wait for the newly activated tab's own CodeMirror instance.
  const openForEditing = useCallback(async (path: string, valid?: () => boolean) => {
    const id = await openSidebarFile(path, valid);
    if (id) setFocusOpenedTab(id);
    return id;
  }, [openSidebarFile]);
  useEffect(() => {
    if (!focusOpenedTab || fileSwitcherOpen) return;
    if (active?.id === focusOpenedTab && !activeEditorView) return;
    setFocusOpenedTab(null);
    if (anyDialogOpen || stageOpen || active?.id !== focusOpenedTab) return;
    const focused = document.activeElement;
    // WebKit restores focus to the shell after closing a native dialog.
    if (focused === document.body || focused === shellRef.current || focused?.closest(".quick-switch-button")) {
      activeEditorView?.focus();
    }
  }, [focusOpenedTab, active?.id, activeEditorView, fileSwitcherOpen, anyDialogOpen, stageOpen]);

  const openWorkspaceFromUser = () => {
    revealSidebarOnOpenRef.current = true;
    void controller.openWorkspace();
  };

  const openRecentFromUser = (item: RecentItem) => {
    if (item.kind === "folder") revealSidebarOnOpenRef.current = true;
    void controller.openRecent(item);
  };

  const closeTab = (id: string) => {
    const document = controller.state.tabs.find((tab) => tab.id === id);
    if (document?.status === "clean" && !document.pendingSave) {
      pendingTabFocusRef.current = "close";
    }
    controller.close(id);
  };

  const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  /** The document title shown above the editor: file name without its
   *  Markdown extension (the default 未命名 title carries no extension). */
  const titleBaseName = (title: string): string =>
    title.replace(/\.(md|markdown)$/i, "");

  // The title editor is open while the active document can still be
  // renamed; leaving the tab, losing editability, or a rename (success or
  // failure) closes it again.
  const titleEditableFor = (tab: DocumentSnapshot): boolean =>
    tab.path !== null &&
    tab.pendingSave === undefined &&
    tab.status !== "missing" &&
    tab.status !== "conflict";

  const openSettingsFrom = (invoker: HTMLElement) => {
    // Same pattern as the header button: remember the invoker so the dialog
    // can restore focus on close.
    previousFocusRef.current = invoker;
    setSettingsRequested(true);
  };

  const submitDocumentRename = async (newBaseName: string) => {
    if (!active || active.path === null) {
      setTitleEditing(null);
      return;
    }
    // Blur commits too, so an unchanged or empty name must close quietly
    // instead of round-tripping a no-op rename through the backend.
    const trimmed = newBaseName.trim();
    if (trimmed === "" || trimmed === titleBaseName(active.title)) {
      setTitleEditing(null);
      return;
    }
    const tabId = active.id;
    try {
      await controller.renameDocument(tabId, trimmed);
      setTitleEditing(null);
    } catch (caught) {
      // The title falls back to the still-valid old name; the error message
      // explains why through the app-alert channel.
      setDocumentError(errorMessage(caught));
      setTitleEditing(null);
    }
  };

  // A tab-menu 重命名 requests the title editor; when the requested tab is
  // not active yet, activate it and wait for the next render before editing.
  useEffect(() => {
    if (!titleEditRequest) return;
    if (!controller.state.tabs.some((tab) => tab.id === titleEditRequest.tabId)) {
      setTitleEditRequest(null);
      return;
    }
    if (titleEditRequest.tabId !== active?.id) {
      controller.activate(titleEditRequest.tabId);
      return;
    }
    setTitleEditRequest(null);
    setTitleEditing({
      tabId: titleEditRequest.tabId,
      sequence: titleEditRequest.sequence,
    });
    // Keyed on the request and the active tab; activate() is recreated each
    // render, so it is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleEditRequest, active?.id]);

  // Close the title editor when the document stops being editable (status,
  // pending save, translation shown) or the tab swaps underneath it.
  useEffect(() => {
    if (!titleEditing) return;
    if (
      !active ||
      active.id !== titleEditing.tabId ||
      !titleEditableFor(active) ||
      translationShown
    ) {
      setTitleEditing(null);
    }
  }, [titleEditing, active, translationShown]);

  // Fallback context menu for anything that does not handle right-clicks
  // itself (header, empty state, banners, outline panel).
  const openShellContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    setContextMenu({
      kind: "context",
      x: event.clientX,
      y: event.clientY,
      items: [
        {
          id: "new",
          label: "新建",
          onSelect: () => controller.newDocument(),
        },
        {
          id: "open-files",
          label: "打开文件",
          onSelect: () => void controller.openFiles(),
        },
        {
          id: "open-folder",
          label: "打开文件夹",
          onSelect: openWorkspaceFromUser,
        },
        { type: "separator" },
        {
          id: "settings",
          label: "设置",
          onSelect: () => {
            // Like the native menu's menu.settings: remember the current
            // focus so the dialog can restore it on close.
            previousFocusRef.current = document.activeElement as HTMLElement | null;
            setSettingsRequested(true);
          },
        },
      ],
    });
  };

  const openEditorAreaContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!active) return; // The welcome screen uses the shell's file commands.
    event.stopPropagation();
    // Native text controls own their selection and undo stack. Opening a
    // document menu on a title field would also commit the rename on blur.
    if (event.target instanceof Element && event.target.closest("input, textarea")) return;
    event.preventDefault();

    const view = activeEditorView;
    if (!view) return;
    const { doc, selection: { main, ranges } } = view.state;
    // The browser can collapse the selection on right-click one event
    // before CodeMirror receives selectionchange. Never reuse that old range.
    const dom = view.dom.ownerDocument.getSelection();
    const inDocument = view.contentDOM.contains(event.target as Node);
    const blank = event.button === 2 && !inDocument;
    const cleared = inDocument && dom?.isCollapsed && view.contentDOM.contains(dom.anchorNode);
    const table = !blank ? tableSelectionForMenu(view) : null;
    const selected = table ? table.hasText : !blank && !cleared && !main.empty;
    const editing = viewMode === "editing" && !translationShown && !translationProgress;
    const writable = editing && (!table || table.editable);
    const mod = detectPathPlatform() === "macos" ? "⌘" : "Ctrl+";
    const isCurrent = () => activeEditorViewRef.current === view && view.state.doc === doc;
    const run = async (command: "cut" | "copy" | "paste" | "selectAll") => {
      if (!isCurrent()) return;
      if (table) {
        if (table.editable) {
          await editorRef.current?.runTableCellClipboardCommand(command);
          return;
        }
        // Rendered table text may omit markup. Copy the restored DOM range,
        // never a previous selection in the surrounding editor.
        if (command === "copy") {
          const selection = view.dom.ownerDocument.getSelection();
          if (selection && !selection.isCollapsed && tableSelectionForMenu(view)?.hasText) {
            await navigator.clipboard?.writeText(selection.toString()).catch(() => {});
          }
          return;
        }
      }
      if (view.compositionStarted) return;
      view.focus();
      if (command === "selectAll") view.dispatch({ selection: { anchor: 0, head: doc.length } });
      else document.execCommand?.(command);
    };
    const ask = () => {
      if (!isCurrent() || view.compositionStarted) return;
      if (table) {
        const range = document.getSelection();
        if (!range || range.isCollapsed || !tableSelectionForMenu(view)?.hasText) return;
        const text = range.toString();
        openRightPanel(true, { source: doc, text, from: table.from, to: table.to });
      } else if (view.state.selection.main.eq(main)) {
        openAssistant();
      }
    };

    const items: ContextMenuItem[] = [];
    if (editing) {
      items.push({
        id: "undo", label: "撤销", shortcut: mod + "Z",
        onSelect: () => { if (isCurrent()) editorRef.current?.undo(); },
      }, { type: "separator" });
    }
    if (selected) {
      if (writable) items.push({ id: "cut", label: "剪切", shortcut: mod + "X", onSelect: () => void run("cut") });
      items.push({ id: "copy", label: "复制", shortcut: mod + "C", onSelect: () => void run("copy") });
    }
    if (writable) items.push({ id: "paste", label: "粘贴", shortcut: mod + "V", onSelect: () => void run("paste") });
    items.push({ id: "select-all", label: "全选", shortcut: mod + "A", onSelect: () => void run("selectAll") });
    const range = !selected ? undefined : !table ? main :
      table.from !== undefined && table.to !== undefined ? { from: table.from, to: table.to } : null;
    items.push({ type: "separator" }, documentBookmarks.menuItem(range));
    if (selected && !translationProgress && !view.compositionStarted) {
      items.push({
        id: "assistant", label: "询问 AI", shortcut: mod + "K", onSelect: ask,
      });
    }
    const x = event.clientX, y = event.clientY;
    let selectionAction: ContextMenuItem | undefined;
    // The primary range can be an empty caret beside other selections.
    // Keep separate passages separate, without sending the text between them.
    const passages = table || blank || (cleared && !main.empty) ? [] : ranges.filter(range => !range.empty);
    if (table?.hasText || passages.length) {
      // Capture before the menu takes focus. A table's rendered text can
      // differ from its source and from CodeMirror's previous selection.
      const text = table ? dom?.toString() ?? ""
        : passages.map(range => doc.sliceString(range.from, range.to)).join("\n\n");
      const rect = dom?.rangeCount && !dom.isCollapsed
        ? dom.getRangeAt(0).getBoundingClientRect?.() : null;
      const anchor = rect?.height ? rect : { left: x, right: x, top: y, bottom: y };
      selectionAction = {
        id: "translate-selection",
        label: "翻译所选内容",
        disabled: !text.trim() || view.compositionStarted,
        onSelect: () => {
          if (!isCurrent() || view.compositionStarted || !text.trim()) return;
          setSelectionTranslation({ tab: active, doc, text, anchor });
        },
      };
    }
    setContextMenu({ kind: "editor", tabId: active.id, x, y, items, selectionAction });
  };

  const translationItem: ContextMenuItem = {
    id: "translate", label: translationLabel, onSelect: toggleDocumentTranslation,
  };

  const tabMenuItems = (tab: DocumentSnapshot, includeTools = false): ContextMenuItem[] => {
    const tabId = tab.id;
    const items: ContextMenuItem[] = [
      {
        id: "rename",
        label: "重命名",
        onSelect: () => {
          if (tab.path === null) {
            void controller.saveAs(tabId);
            return;
          }
          controller.activate(tabId);
          titleEditSequenceRef.current += 1;
          setTitleEditRequest({
            tabId,
            sequence: titleEditSequenceRef.current,
          });
        },
      },
      {
        id: "save",
        label: "保存",
        disabled: tab.status !== "dirty" || Boolean(tab.pendingSave),
        onSelect: () => void controller.save(tabId),
      },
      ...(tab.path ? [{
        id: "bookmark",
        label: fileBookmarked(tab.path) ? "移除书签" : "加入书签",
        onSelect: () => {
          const path = controllerRef.current.state.tabs.find(candidate => candidate.id === tabId)?.path;
          if (path === tab.path && path) bookmarkFile(path);
        },
      }] : []),
    ];
    if (includeTools) {
      items.push(
        { type: "separator" },
        translationItem,
        {
          id: "present",
          label: "演示模式",
          disabled: !!translationProgress,
          onSelect: presentDocument,
          onShiftSelect: () => presentDocument(true),
        },
      );
    }
    items.push({ type: "separator" }, { id: "close", label: "关闭标签", onSelect: () => closeTab(tabId) });
    return items;
  };

  const openTabContextMenu = (tabId: string, event: ReactMouseEvent) => {
    const tab = controller.state.tabs.find(candidate => candidate.id === tabId);
    if (tab) setContextMenu({ kind: "context", x: event.clientX, y: event.clientY, items: tabMenuItems(tab) });
  };

  const documentMenuOpen = contextMenu?.kind === "document" && contextMenu.tabId === active?.id;
  const toggleDocumentMenu = (button: HTMLButtonElement) => {
    if (!active) return;
    if (documentMenuOpen) {
      setContextMenu(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    button.focus({ preventScroll: true });
    setContextMenu({ kind: "document", x: rect.right, y: rect.bottom + 4, tabId: active.id });
  };

  // Preserve the selection captured on right-click, but keep translation and
  // presentation actions in sync if a background translation finishes.
  const staleMenu = contextMenu !== null && contextMenu.kind !== "context" && contextMenu.tabId !== active?.id;
  const currentMenuItems = () => {
    if (!contextMenu || staleMenu) return null;
    switch (contextMenu.kind) {
      case "document": return active && tabMenuItems(active, true);
      case "editor": return [...contextMenu.items,
        translationProgress ? translationItem : contextMenu.selectionAction ?? translationItem];
      case "context": return contextMenu.items;
    }
  };
  const menuItems = currentMenuItems();
  useEffect(() => {
    if (staleMenu) setContextMenu(null);
  }, [staleMenu]);

  const installUpdate = () => {
    if (updateOffer === null || updateDownloading) return;
    setUpdateError(null);
    setUpdateDownloading(true);
    void updateOffer
      .downloadAndInstall()
      .then(async () => {
        // relaunch() is a hard process restart that never emits the window
        // close event, so flush any pending debounced session save first —
        // the latest preference change (e.g. a translation API key) would
        // otherwise be lost. The flush is best-effort and must never block
        // the restart.
        await port.flushSession();
        return relaunchApp();
      })
      .catch((error: unknown) => {
        // Keep the dialog open so the user can retry or dismiss.
        setUpdateError(
          error === "local-signing-failed"
            ? "本机签名失败，已保留当前版本。请检查钥匙串中的 Opus Local Development 证书后重试。"
            : "更新未完成，请稍后重试。",
        );
        setUpdateDownloading(false);
      });
  };

  const dismissUpdate = () => {
    if (updateDownloading) return;
    setUpdateError(null);
    setUpdateOffer(null);
  };

  // The menu subscription registers once per subscriber identity; routing
  // through a ref keeps the handler in sync with the latest controller state
  // without re-subscribing on every render.
  const menuActionHandlerRef = useRef<(action: string) => void>(() => {});
  menuActionHandlerRef.current = (action: string) => {
    // Menu accelerators bypass the inert background, so gate them like the
    // shell keyboard shortcuts: no file actions while a modal dialog is up.
    if (anyDialogOpen || fileSwitcherOpen || document.querySelector("dialog[open]")) return;
    if (presenting) {
      if (action === "menu.close_tab" && active) controller.closePresentation(active.id);
      return;
    }
    switch (action) {
      case "menu.new":
        controller.newDocument();
        break;
      case "menu.open_files":
        void controller.openFiles();
        break;
      case "menu.open_folder":
        openWorkspaceFromUser();
        break;
      case "menu.save":
        if (active) void controller.save(active.id);
        break;
      case "menu.save_as":
        if (active) void controller.saveAs(active.id);
        break;
      case "menu.close_tab":
        if (active) closeTab(active.id);
        break;
      case "menu.settings":
        // Like the header button, remember the current focus so the dialog
        // can restore it on close.
        previousFocusRef.current = document.activeElement as HTMLElement | null;
        setSettingsRequested(true);
        break;
      default:
        break;
    }
  };

  useEffect(() => {
    if (!subscribeToMenuActions) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void subscribeToMenuActions((action) => {
      if (disposed) return;
      menuActionHandlerRef.current(action);
    }).then((created) => {
      if (disposed) created();
      else unlisten = created;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [subscribeToMenuActions]);

  // Custom file header (non-macOS native builds): a compact dropdown
  // standing in for the absent native menu bar. It closes on Escape, on an outside pointerdown, and
  // after choosing an item; focus moves into the menu on open and returns
  // to the toggle on dismiss.
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const fileMenuAnchorRef = useRef<HTMLDivElement>(null);
  const fileMenuButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!compactFiles && !customFileHeader) setFileMenuOpen(false);
  }, [compactFiles, customFileHeader]);

  useEffect(() => {
    if (!fileMenuOpen) return;
    fileMenuAnchorRef.current
      ?.querySelector<HTMLElement>('[role="menuitem"]')
      ?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!fileMenuAnchorRef.current?.contains(event.target as Node)) {
        setFileMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [fileMenuOpen]);

  // Entry motion for the file menu; the helper honors prefers-reduced-motion.
  useGSAP(
    () => {
      const root = shellRef.current;
      if (!root || !fileMenuOpen) return;
      const menu = root.querySelector<HTMLElement>(".file-menu");
      if (menu) animatePanelIntro(menu);
    },
    { scope: shellRef, dependencies: [fileMenuOpen] },
  );

  const runFileMenuAction = (action: () => void) => {
    setFileMenuOpen(false);
    fileMenuButtonRef.current?.focus();
    action();
  };

  const onFileMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [
      ...(fileMenuAnchorRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]',
      ) ?? []),
    ];
    if (event.key === "Escape") {
      event.preventDefault();
      setFileMenuOpen(false);
      fileMenuButtonRef.current?.focus();
      return;
    }
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      items[(current + delta + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  };

  // Non-macOS native builds install no native menu bar, so its accelerators
  // are re-bound at the window level and routed through the same handler the
  // macOS menu drives (which gates them while a modal dialog is open).
  // Chords the editor already owns — CodeMirror's Mod-s keymap calls
  // preventDefault — are left to it, so nothing double-fires.
  useEffect(() => {
    if (!customFileHeader) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      let action: string | null = null;
      if (event.shiftKey) {
        if (key === "o") action = "menu.open_folder";
        else if (key === "s") action = "menu.save_as";
      } else if (key === "n") action = "menu.new";
      else if (key === "o") action = "menu.open_files";
      else if (key === "s") action = "menu.save";
      else if (key === "w") action = "menu.close_tab";
      else if (key === ",") action = "menu.settings";
      if (action === null) return;
      event.preventDefault();
      setFileMenuOpen(false);
      menuActionHandlerRef.current(action);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [customFileHeader]);

  // A panel switch can unmount the focused button and leave focus on
  // document.body. Capture at the window just as native menu shortcuts do.
  const onAssistantShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" ||
        stageOpen || anyDialogOpen || fileSwitcherOpen || contextMenu ||
        translationProgress || activeEditorViewRef.current?.compositionStarted ||
        document.querySelector("dialog[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) openAssistant();
  });
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => onAssistantShortcut(event);
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, []);

  const onShellKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (anyDialogOpen || fileSwitcherOpen || presenting) return;
    if (!(event.metaKey || event.ctrlKey)) return;
    if ((event.target as HTMLElement).closest(".cm-editor")) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey && key === "t") {
      event.preventDefault();
      reopenClosed();
      return;
    }
    if (!active) return;
    if (!event.shiftKey && key === "e") {
      event.preventDefault();
      controller.toggleReading(active.id);
    }
  };

  useEffect(() => {
    if (!pendingTabFocusRef.current) return;
    pendingTabFocusRef.current = null;
    // The tab button may not be rendered (sidebar or its tabs section
    // collapsed); fall back to the editor, then the shell, like the
    // dialog-restore path below.
    const target =
      (controller.state.activeId
        ? document.getElementById(`document-tab-${controller.state.activeId}`)
        : document.querySelector<HTMLElement>('[aria-label="空白状态"] button')) ??
      document.querySelector<HTMLElement>('[role="textbox"]') ??
      shellRef.current;
    target?.focus();
  }, [
    controller.state.activeId,
    controller.state.recentlyClosed.length,
    controller.state.tabs.length,
  ]);

  // Move focus as the background becomes inert. A passive effect can
  // leave keyboard input on the editor for the first frame of a dialog.
  useLayoutEffect(() => {
    if (closing) {
      if (!previousFocusRef.current) {
        previousFocusRef.current = document.activeElement as HTMLElement | null;
      }
      if (controller.closeSaving) dialogRef.current?.focus();
      else saveButtonRef.current?.focus();
      return;
    }
    if (saveErrorOpen) {
      if (!previousFocusRef.current) {
        previousFocusRef.current = document.activeElement as HTMLElement | null;
      }
      retryButtonRef.current?.focus();
      return;
    }
    if (recoveryOpen || conflictTab || settingsOpen) {
      // These dialogs focus their own primary control on mount; the shell
      // only remembers where to return afterwards.
      if (!previousFocusRef.current) {
        previousFocusRef.current = document.activeElement as HTMLElement | null;
      }
      return;
    }
    if (updateOpen) {
      if (!previousFocusRef.current) {
        previousFocusRef.current = document.activeElement as HTMLElement | null;
      }
      updateButtonRef.current?.focus();
      return;
    }
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    const fallback = document.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"], [role="textbox"]',
    );
    if (previous?.isConnected) previous.focus();
    else (fallback ?? shellRef.current)?.focus();
  }, [closing, controller.closeSaving, saveErrorOpen, recoveryOpen, conflictTab, settingsOpen, updateOpen]);

  const onDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !controller.closeSaving) {
      event.preventDefault();
      void controller.confirmClose("cancel");
      return;
    }
    if (event.key !== "Tab") return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const first = buttons[0];
    const last = buttons.at(-1);
    if (!first || !last) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const trapDialogFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const first = buttons[0];
    const last = buttons.at(-1);
    if (!first || !last) {
      event.preventDefault();
      event.currentTarget.focus();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const onSaveErrorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      controller.dismissSaveError();
      return;
    }
    if (event.key !== "Tab") return;
    trapDialogFocus(event);
  };

  const onUpdateDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !updateDownloading) {
      event.preventDefault();
      dismissUpdate();
      return;
    }
    if (event.key !== "Tab") return;
    trapDialogFocus(event);
  };

  // The undecorated Windows window has no native titlebar double-click
  // handling: double-clicking empty header space toggles maximization.
  // Buttons (window controls, toggles) keep their own double-click behavior.
  const onHeaderDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!isWindowsNative()) return;
    if ((event.target as HTMLElement).closest("button")) return;
    void getCurrentWindow().toggleMaximize();
  };

  const onHeaderMouseDown = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || !("__TAURI_INTERNALS__" in window)) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "button, input, select, [role='slider'], .tab-item, .window-controls",
      )
    ) {
      return;
    }
    event.preventDefault();
    void getCurrentWindow().startDragging();
  };

  const fileMenu = (customFileHeader || compactFiles) && (
    <div className="file-menu-anchor" ref={fileMenuAnchorRef}>
      <button
        ref={fileMenuButtonRef}
        type="button"
        className="icon-button file-menu-toggle"
        aria-haspopup="menu"
        aria-expanded={fileMenuOpen}
        aria-controls="file-menu"
        aria-label="文件"
        title="文件"
        onClick={() => setFileMenuOpen((open) => !open)}
      >
        <FileTextIcon size={16} />
      </button>
      {fileMenuOpen && (
        <div
          id="file-menu"
          role="menu"
          aria-label="文件"
          className="file-menu"
          onKeyDown={onFileMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => runFileMenuAction(() => controller.newDocument())}
          >
            新建
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => runFileMenuAction(() => void controller.openFiles())}
          >
            打开文件
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => runFileMenuAction(openWorkspaceFromUser)}
          >
            打开文件夹
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => runFileMenuAction(() => void controller.saveAs(active?.id))}
          >
            另存为…
          </button>
        </div>
      )}
    </div>
  );

  return (
    <main
      ref={shellRef}
      tabIndex={-1}
      className="app-shell"
      data-translating={showTranslationProgress && translationProgress && !translationProgress.compact ? "true" : undefined}
      data-motion-shell="true"
      // The lazy chat may still be loading when the user returns to the
      // editor. A newer interaction takes precedence over its focus request.
      onPointerDownCapture={() => assistantAutofocus?.abort()}
      onKeyDownCapture={event => {
        assistantAutofocus?.abort();
        if (!active || stageOpen || anyDialogOpen || fileSwitcherOpen || contextMenu ||
            event.nativeEvent.isComposing || event.altKey || translationProgress) return;
        const modified = (event.metaKey || event.ctrlKey) && event.shiftKey;
        const key = event.key.toLowerCase();
        if (!modified || (key !== "enter" && key !== "e") || document.querySelector("dialog[open]")) return;
        event.preventDefault();
        event.stopPropagation();
        startPresentation(key === "e" ? "reading" : "talk");
      }}
      onKeyDown={onShellKeyDown}
      onContextMenu={openShellContextMenu}
    >
      <div
        data-testid="app-background"
        inert={anyDialogOpen || stageOpen ? true : undefined}
        aria-hidden={anyDialogOpen || stageOpen ? true : undefined}
        className="app-background"
      >
      <header
        ref={headerRef}
        aria-label="应用标题栏"
        className="app-header"
        data-sidebar-collapsed={sidebarPanelVisible ? "false" : "true"}
        data-file-actions={inlineFiles}
        data-tauri-drag-region
        onMouseDown={onHeaderMouseDown}
        onDoubleClick={onHeaderDoubleClick}
        style={{
          "--header-right-width": panelDisplay.outlineWidth + "px",
          "--header-leading-width": headerLeadingWidth + "px",
        } as CSSProperties}
      >
        <div className="app-header-leading">
          {customFileHeader && fileMenu}
        {sidebarAvailable && (
          <button
            type="button"
            className="icon-button sidebar-toggle"
            aria-expanded={sidebarPanelVisible}
            aria-controls="app-sidebar"
            aria-label={sidebarPanelVisible ? "收起侧栏" : "展开侧栏"}
            title={sidebarPanelVisible ? "收起侧栏" : "展开侧栏"}
            onClick={toggleSidebarPanel}
          >
            <PanelLeftIcon />
          </button>
        )}
        {!(customFileHeader && detectPathPlatform() === "linux") && (
          <strong className="app-title" data-tauri-drag-region>
            Opus
          </strong>
        )}
        </div>
        {controller.state.tabs.length > 0 ? (
          <div className="document-tabs-bar">
            <TabList
              tabs={tabItems}
              activeId={controller.state.activeId}
              onActivate={controller.activate}
              onClose={closeTab}
              onCreate={controller.newDocument}
              onTabContextMenu={openTabContextMenu}
            />
          </div>
        ) : (
          <div />
        )}
        <div className="app-header-actions">
        {controller.state.tabs.length > 0 && (
          <>
            {compactFiles && fileMenu}
            {inlineFiles && (
              <>
                <button type="button" onClick={controller.newDocument}>新建</button>
                <button type="button" onClick={() => void controller.openFiles()}>打开文件</button>
                <button type="button" onClick={openWorkspaceFromUser}>打开文件夹</button>
                <button type="button" onClick={() => void controller.saveAs(active?.id)}>另存为…</button>
              </>
            )}
            {active && outlineOpen && (
              <RightSidebarActions
                assistant={showAssistant}
                translationLabel={translationLabel}
                translated={translationReady}
                translating={!!translationProgress}
                presenting={presenting}
                onTranslate={toggleDocumentTranslation}
                onPresent={presentDocument}
                onOutline={() => showAssistant ? openOutlinePanel() : outlinePanelRef.current?.focusCurrent()}
                onAssistant={openAssistant}
              />
            )}
            {rightPanelAvailable && (
              <button
                type="button"
                className="icon-button right-sidebar-toggle"
                aria-expanded={outlineOpen}
                aria-pressed={outlineOpen}
                aria-controls="app-outline"
                aria-label={outlineOpen ? "收起右侧栏" : "展开右侧栏"}
                title={outlineOpen ? "收起右侧栏" : "展开右侧栏"}
                onClick={toggleOutlinePanel}
              >
                <PanelRightIcon />
              </button>
            )}
          </>
        )}
        <WindowControls />
        </div>
      </header>

      <WindowResizeHandles />

      <section className="app-body">
        <nav
          className="activity-rail"
          aria-label="活动栏"
          data-sidebar-collapsed={sidebarPanelVisible ? "false" : "true"}
        >
          <div className="activity-rail-top">
            <button
              type="button"
              className="icon-button activity-rail-button quick-switch-button"
              aria-label="打开快速切换"
              aria-haspopup="dialog"
              aria-expanded={fileSwitcherOpen && !anyDialogOpen}
              onPointerEnter={() => void loadQuickSwitcher()}
              onFocus={() => void loadQuickSwitcher()}
              onClick={() => { navigation.current++; setFileSwitcherOpen(true); }}
            >
              <QuickSwitchIcon />
            </button>
            <button
              type="button"
              className="icon-button activity-rail-button"
              aria-label="AI 助手"
              title={detectPathPlatform() === "macos" ? "侧边聊天 (⌘K)" : "侧边聊天 (Ctrl+K)"}
              aria-keyshortcuts="Meta+K Control+K"
              aria-controls="app-outline"
              aria-pressed={showAssistant && outlineOpen}
              onClick={showAssistant && outlineOpen ? toggleOutlinePanel : openAssistant}
            >
              <AssistantIcon />
            </button>
          </div>
        </nav>
        {sidebarAvailable && (
          <>
          <div
            ref={sidebarRailRef}
            className="sidebar-rail"
            data-motion-panel="sidebar"
            data-collapsed={sidebarPanelVisible ? "false" : "true"}
            style={{ width: sidebarPanelVisible ? panelDisplay.sidebarWidth : 0 }}
          >
          <aside
            ref={sidebarRef}
            id="app-sidebar"
            aria-label="侧栏"
            aria-hidden={!sidebarPanelVisible ? true : undefined}
            inert={!sidebarPanelVisible ? true : undefined}
            className="sidebar"
            style={{
              width: sidebarPanelVisible ? panelDisplay.sidebarWidth : sidebar.width,
            }}
          >
            <WorkspaceSidebar
              key={workspacePath ?? "no-workspace"}
              port={port} root={controller.workspace} visible={sidebarPanelVisible} view={sidebarView}
              preferences={sidebar} setPreferences={setSidebar}
              bookmarks={controller.bookmarks} setBookmarks={controller.setBookmarks}
              folders={controller.workspaceFolders} activePath={active?.path ?? null}
              documents={() => controllerRef.current.state.tabs}
              reveal={revealEntry} onReveal={revealSidebarPanel}
              onView={view => { setRevealEntry(undefined); setSidebarView(view); }}
              onOpenFile={openSidebarFile}
              onOpenPassage={documentBookmarks.openPassage}
              onOpenCreatedNote={openForEditing} createdEntry={quickEntry}
              onSearchResult={match => { navigation.current++; void search.openResult(match); }}
              onNewNote={controller.newDocument}
              onChoose={path => openRecentFromUser({ kind: "folder", path })}
              onOpen={openWorkspaceFromUser} onClose={controller.closeWorkspace}
              onForget={controller.forgetWorkspace}
              onMoved={controller.workspaceEntryMoved} onTrashed={controller.workspaceEntryTrashed}
              onSettings={openSettingsFrom}
            />
          </aside>
          </div>
          {sidebarPanelVisible && (
          <div
            role="slider"
            aria-orientation="vertical"
            aria-label="调整侧栏宽度"
            aria-valuenow={panelDisplay.sidebarWidth}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={sidebarResizeMaxWidth}
            tabIndex={0}
            className="sidebar-resizer"
            onPointerDown={startSidebarResize}
            onKeyDown={onSidebarResizerKeyDown}
          />
          )}
          </>
        )}
        <div className="editor-column">
        <div
          role={active ? "tabpanel" : "region"}
          aria-label={active ? undefined : "空白状态"}
          id={active ? `document-panel-${active.id}` : undefined}
          aria-labelledby={
            active && activeTabVisible ? `document-tab-${active.id}` : undefined
          }
          ref={editorAreaRef}
          className="editor-area"
          onContextMenu={openEditorAreaContextMenu}
        >
        {active && (
          <div className="document-view-bar">
            <div
              ref={titleRef}
              className="document-title"
              data-compact={titleCompact ? "true" : undefined}
              inert={titleCompact ? true : undefined}
              aria-hidden={titleCompact ? true : undefined}
              onFocus={() => setTitleHasFocus(true)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setTitleHasFocus(false);
                }
              }}
            >
              {titleEditing?.tabId === active.id && titleEditableFor(active) ? (
                <InlineNameInput
                  key={titleEditing.sequence}
                  ariaLabel="文档标题"
                  defaultValue={titleBaseName(active.title)}
                  commitOnBlur
                  onCommit={(name) => void submitDocumentRename(name)}
                  onCancel={() => setTitleEditing(null)}
                />
              ) : titleEditableFor(active) && !translationShown ? (
                <button
                  type="button"
                  className="document-title-button"
                  title="重命名"
                  onClick={() => {
                    titleEditSequenceRef.current += 1;
                    setTitleEditing({
                      tabId: active.id,
                      sequence: titleEditSequenceRef.current,
                    });
                  }}
                >
                  {titleBaseName(active.title)}
                </button>
              ) : active.path === null &&
                active.pendingSave === undefined &&
                !translationShown ? (
                // An untitled document has no file to rename; clicking its
                // title names it by saving it.
                <button
                  type="button"
                  className="document-title-button"
                  title="命名并保存"
                  onClick={() => void controller.saveAs(active.id)}
                >
                  {active.title}
                </button>
              ) : (
                <span className="document-title-static">
                  {titleBaseName(active.title)}
                </span>
              )}
            </div>
            <DocumentViewActions
              reading={translationShown || viewMode === "reading"}
              translated={translationShown || !!translationProgress}
              menuOpen={documentMenuOpen}
              onToggleReading={() => controller.toggleReading(active.id)}
              onMenu={toggleDocumentMenu}
            />
          </div>
        )}
        {showEditorStateBar && active && (
          <div className="editor-state-bar" role="group" aria-label="视图状态">
            <button
              type="button"
              className="editor-state-chip"
              title="展开大纲"
              aria-label="正在查看译文，打开大纲"
              onClick={openOutlinePanel}
            >
              <BookOpenIcon />
              <span>正在查看译文</span>
            </button>
            {!translationProgress && (
              <button
                type="button"
                className="editor-state-exit"
                onClick={() => controller.toggleTranslation(active.id)}
              >
                显示原文
              </button>
            )}
          </div>
        )}
        {showPerfBanner && active && (
          <div role="status" className="perf-banner" data-motion-panel="perf-banner">
            <span className="perf-banner-text">
              {reducedSyntaxLightMode
                ? "大文档已切换到轻量模式：图片与公式渲染已暂停；极端大文档使用精简 Markdown 语法。文本内容不受影响。"
                : "大文档已切换到轻量模式：图片与公式渲染已暂停，文本内容不受影响。"}
            </span>
            <button
              type="button"
              onClick={() =>
                setForceFullTabs((current) => new Set(current).add(active.id))
              }
            >
              继续完整渲染
            </button>
            <button
              type="button"
              aria-label="关闭轻量模式提示"
              onClick={() =>
                setDismissedPerfTabs((current) => new Set(current).add(active.id))
              }
            >
              ×
            </button>
          </div>
        )}
        {active && showTranslationProgress && (
          <TranslationProgress
            key={`progress-${active.id}`}
            progress={translationProgress}
            targetLanguage={controller.translationSettings.targetLanguage}
            onCancel={() => controller.toggleTranslation(active.id)}
            onMinimize={() => controller.minimizeTranslation(active.id)}
          />
        )}
        {active && activeTranslation?.state.phase === "error" && (
          <div role="status" className="translation-banner">
            <span className="translation-banner-text">
              翻译失败：{activeTranslation.state.error}
            </span>
            <button
              type="button"
              onClick={() => controller.toggleTranslation(active.id)}
            >
              重试
            </button>
            <button
              type="button"
              aria-label="关闭翻译错误提示"
              onClick={() => controller.dismissTranslationError(active.id)}
            >
              ×
            </button>
          </div>
        )}
        {active ? (
          <MarkdownEditor
            key={active.id}
            ref={editorRef}
            translationVisible={translationShown || translationProgress !== null}
            searchNavigation={search.navigation}
            onSearchNavigationConsumed={search.consume}
            value={
              translationReady
                ? activeTranslation.state.translatedText
                : translatingPartial ?? active.text
            }
            onChange={
              translationShown
                ? () => {}
                : (text) => controller.changeText(active.id, text)
            }
            onSave={
              translationShown
                ? () => {}
                : () => void controller.save(active.id)
            }
            onReopenClosed={reopenClosed}
            onToggleReading={() => controller.toggleReading(active.id)}
            viewMode={translationShown || translationProgress ? "reading" : viewMode}
            documentPath={active.path}
            saveClipboardImage={withAssetScopeForSavedImage(port, active.id)}
            resolveImageUrl={tauriImagePreviewUrl}
            imageDrop={imageDrop}
            onOutlineChange={outlineOpen && !showAssistant ? documentOutline.publish : undefined}
            outlineNavigation={documentOutline.navigation}
            onRequestTableEdit={requestTableEdit}
            tableFocusRequest={
              tableFocusRequest?.tabId === active.id
                ? tableFocusRequest
                : null
            }
            onTableFocusConsumed={(request) =>
              consumeTableFocus(active.id, request)
            }
            performanceMode={lightMode ? "light" : "full"}
            onEditorView={(view) => {
              activeEditorViewRef.current = view;
              setMountedEditor(view && { tabId: active.id, view });
            }}
          />
        ) : (
          <WelcomeScreen
            recent={controller.recent}
            onNewDocument={controller.newDocument}
            onOpenFiles={() => void controller.openFiles()}
            onOpenWorkspace={openWorkspaceFromUser}
            onOpenRecent={openRecentFromUser}
          />
        )}
        {showContentWidthHandles && (
          <div className="editor-width-handles">
            <div className="editor-width-frame">
              <div
                role="slider"
                aria-orientation="vertical"
                aria-label="调整正文宽度（左侧）"
                aria-valuenow={contentWidthAriaValueNow}
                aria-valuemin={EDITOR_PREFERENCE_LIMITS.contentWidthPx.min}
                aria-valuemax={contentWidthResizeMax}
                tabIndex={0}
                title="拖动调整正文宽度（双击恢复默认）"
                className="editor-width-handle editor-width-handle-left"
                onPointerDown={(event) => startContentWidthResize(event, -1)}
                onDoubleClick={resetContentWidth}
                onKeyDown={(event) => onContentWidthKeyDown(event, -1)}
              />
              <div
                role="slider"
                aria-orientation="vertical"
                aria-label="调整正文宽度（右侧）"
                aria-valuenow={contentWidthAriaValueNow}
                aria-valuemin={EDITOR_PREFERENCE_LIMITS.contentWidthPx.min}
                aria-valuemax={contentWidthResizeMax}
                tabIndex={0}
                title="拖动调整正文宽度（双击恢复默认）"
                className="editor-width-handle editor-width-handle-right"
                onPointerDown={(event) => startContentWidthResize(event, 1)}
                onDoubleClick={resetContentWidth}
                onKeyDown={(event) => onContentWidthKeyDown(event, 1)}
              />
            </div>
          </div>
        )}
        </div>
        </div>
        {/* After the first chat opens, keep its requests alive even when
            closing the last tab removes the outline from the layout. */}
        {(rightPanelAvailable || assistantAutofocus) && (
          <>
            {rightPanelAvailable && outlineOpen && (
              <div
                role="slider"
                aria-orientation="vertical"
                aria-label={showAssistant ? "调整助手宽度" : "调整大纲宽度"}
                aria-valuenow={panelDisplay.outlineWidth}
                aria-valuemin={rightMin}
                aria-valuemax={outlineResizeMaxWidth}
                tabIndex={0}
                className="outline-resizer"
                onPointerDown={startOutlineResize}
                onKeyDown={onOutlineResizerKeyDown}
              />
            )}
            <div
              ref={outlineRailRef}
              className="outline-rail"
              hidden={!rightPanelAvailable}
              data-motion-panel="outline"
              data-collapsed={!outlineOpen}
              style={{
                width: outlineOpen ? panelDisplay.outlineWidth : 0,
              }}
            >
              <aside
                ref={outlineRef}
                id="app-outline"
                aria-label={showAssistant ? "助手侧栏" : "大纲侧栏"}
                aria-hidden={!outlineOpen ? true : undefined}
                inert={!outlineOpen ? true : undefined}
                className="outline-sidebar"
                style={{
                  width: outlineOpen ? panelDisplay.outlineWidth : rightWidth,
                }}
              >
                {assistantAutofocus && (
                  <Suspense fallback={showAssistant ? <div role="status" className="outline-message">正在打开助手…</div> : null}>
                    <AssistantPanel
                      visible={showAssistant && outlineOpen}
                      focusRequest={assistantAutofocus.signal}
                      tableQuote={tableQuote}
                      port={port}
                      tabId={active?.id ?? "welcome"}
                      tabIds={tabIdsKey}
                      title={active?.title ?? ""}
                      editor={activeEditorView}
                      standalone={!active}
                      workspace={workspacePath}
                      documents={() => controllerRef.current.state.tabs}
                      translated={translationShown}
                      editable={!!active && viewMode === "editing" && !translationShown && !translationProgress && active.status !== "conflict"}
                      blocked={!!translationProgress || anyDialogOpen || stageOpen}
                      preferences={assistant}
                      onChoice={choice => controller.setAssistantPreferences(previous => ({
                        ...(previous ?? assistant),
                        selections: { ...previous?.selections, [assistant.provider]: choice },
                      }))}
                    />
                  </Suspense>
                )}
                {!showAssistant && active && <OutlinePanel
                  ref={outlinePanelRef}
                  documentId={active.id}
                  autoScroll={followOutline}
                  onAutoScrollChange={setFollowOutline}
                  headings={documentOutline.headings}
                  partial={documentOutline.partial}
                  activeId={editorScrollState.activeHeadingId}
                  collapsedIds={documentOutline.collapsedIds}
                  onToggle={documentOutline.toggle}
                  onCollapseAll={documentOutline.collapseAll}
                  onExpandAll={documentOutline.expandAll}
                  onNavigate={documentOutline.navigate}
                />}
              </aside>
            </div>
          </>
        )}
      </section>
      </div>

      {(controller.error || externalError || documentError) && (
        <div
          role="alert"
          className="app-alert"
          data-motion-panel="alert"
          data-tone={translationKeyHint ? "notice" : "danger"}
        >
          <span>{alertMessage}</span>
          {translationKeyHint && (
            <button
              type="button"
              className="app-alert-action"
              onClick={(event) => {
                controller.dismissError();
                openSettingsFrom(event.currentTarget);
              }}
            >
              打开设置
            </button>
          )}
          {documentError ? (
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={() => setDocumentError(null)}
            >
              ×
            </button>
          ) : controller.error ? (
            // The controller's own message is dismissible too; a rename error
            // and a host-supplied external error each own their own state.
            <button
              type="button"
              aria-label="关闭错误提示"
              onClick={controller.dismissError}
            >
              ×
            </button>
          ) : (
            externalError && onDismissExternalError && (
              <button type="button" aria-label="关闭错误提示" onClick={onDismissExternalError}>×</button>
            )
          )}
        </div>
      )}

      {fileSwitcherOpen && !anyDialogOpen && (
        <Suspense fallback={null}>
          <FileQuickSwitcher
            open
            port={port}
            workspace={controller.workspace}
            additionalPaths={fileSwitcherPaths}
            onOpenFile={openForEditing}
            onCreated={setQuickEntry}
            onReveal={path => revealSidebarPanel({ path, file: true })}
            isBookmarked={fileBookmarked}
            onBookmark={bookmarkFile}
            onOpenFolder={openWorkspaceFromUser}
            onClose={() => setFileSwitcherOpen(false)}
          />
        </Suspense>
      )}

      {closing && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <div
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-busy={controller.closeSaving}
          aria-labelledby="close-dialog-title"
          onKeyDown={onDialogKeyDown}
        >
          <h2 id="close-dialog-title">保存更改</h2>
          <p>是否保存对 {closing.title} 的更改？</p>
          <div className="dialog-actions">
          <button
            ref={saveButtonRef}
            type="button"
            className="button-primary"
            disabled={controller.closeSaving}
            onClick={() => void controller.confirmClose("save")}
          >
            {controller.closeSaving ? "保存中…" : "保存"}
          </button>
          <button
            type="button"
            className="button-danger"
            disabled={controller.closeSaving}
            onClick={() => void controller.confirmClose("discard")}
          >
            放弃
          </button>
          <button type="button" disabled={controller.closeSaving} onClick={() => void controller.confirmClose("cancel")}>取消</button>
          </div>
        </div>
        </div>
      )}

      {saveErrorOpen && controller.saveError && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <div
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-labelledby="save-error-dialog-title"
          onKeyDown={onSaveErrorKeyDown}
        >
          <h2 id="save-error-dialog-title">保存失败</h2>
          <p>{controller.saveError.message}</p>
          <div className="dialog-actions">
          <button
            ref={retryButtonRef}
            type="button"
            className="button-primary"
            onClick={controller.retrySave}
          >
            重试
          </button>
          <button type="button" onClick={controller.saveErrorSaveAs}>另存为…</button>
          <button type="button" onClick={controller.dismissSaveError}>取消</button>
          </div>
        </div>
        </div>
      )}

      {recoveryOpen && controller.recoveryDrafts && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <RecoveryDialog
          drafts={controller.recoveryDrafts}
          onRestore={(info) => void controller.restoreDraft(info)}
          onDiscard={(info) => void controller.discardRecoveryDraft(info)}
          readSource={async (draftId) => (await port.readDraft(draftId)).text}
        />
        </div>
      )}

      {conflictTab && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <ConflictDialog
          title={conflictTab.title}
          path={conflictTab.path}
          onLoadDisk={() => void controller.loadDiskVersion(conflictTab.id)}
          onKeepLocal={() => controller.keepLocalVersion(conflictTab.id)}
          onSaveAs={() => void controller.saveAs(conflictTab.id)}
        />
        </div>
      )}

      {settingsOpen && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <SettingsDialog
          theme={controller.theme}
          accentColor={controller.accentColor}
          onAccentColorChange={controller.setAccentColor}
          editorPreferences={controller.editorPreferences}
          translationSettings={controller.translationSettings}
          assistantProvider={assistant.provider}
          onAssistantProviderChange={provider => controller.setAssistantPreferences(previous => ({
            ...(previous ?? defaultAssistant), provider,
          }))}
          port={port}
          onThemeChange={controller.setTheme}
          onEditorPreferencesChange={controller.setEditorPreferences}
          onTranslationSettingsChange={controller.setTranslationSettings}
          onClose={() => setSettingsRequested(false)}
          onCheckForUpdates={checkForUpdates}
          updateCheckState={updateCheckState}
        />
        </div>
      )}

      {updateOpen && updateOffer && (
        <div className="dialog-overlay" data-motion-dialog="true">
        <div
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-busy={updateDownloading}
          aria-labelledby="update-dialog-title"
          onKeyDown={onUpdateDialogKeyDown}
        >
          <h2 id="update-dialog-title">发现新版本 v{updateOffer.version}</h2>
          <p>下载并安装新版本后，应用将自动重启。</p>
          {updateError && <p role="alert">{updateError}</p>}
          <div className="dialog-actions">
          <button
            ref={updateButtonRef}
            type="button"
            className="button-primary"
            disabled={updateDownloading}
            onClick={installUpdate}
          >
            {updateDownloading ? "正在下载更新…" : "立即更新"}
          </button>
          <button type="button" disabled={updateDownloading} onClick={dismissUpdate}>稍后</button>
          </div>
        </div>
        </div>
      )}

      {selectionOpen && (
        <SelectionTranslationPopover
          text={selectionTranslation.text}
          anchor={selectionTranslation.anchor}
          port={port}
          settings={controller.translationSettings}
          onClose={closeSelectionTranslation}
          onSettings={() => openSettingsFrom(activeEditorView.contentDOM)}
        />
      )}
      {contextMenu && menuItems && (
        <ContextMenu
          position={{ x: contextMenu.x, y: contextMenu.y, alignEnd: documentMenuOpen }}
          items={menuItems}
          onClose={() => setContextMenu(null)}
        />
      )}

      {stageOpen && active && presentation && (
        <Suspense fallback={
          <button className="stage-loading" autoFocus
            onKeyDown={event => {
              if (event.key === " ") event.preventDefault();
              if (event.key === "Escape") controller.closePresentation(active.id);
            }}
            onClick={() => controller.closePresentation(active.id)}>正在打开演示… 取消</button>
        }>
          <PresentationOverlay
            key={active.id}
            {...presentation.start}
            title={presentation.start.selection ? "选中内容" : active.title}
            markdown={presentation.start.selection && translationReady ? activeTranslation.state.translatedText : active.text}
            translation={!presentation.start.selection && activeTranslation?.state.phase === "ready"
              ? activeTranslation.state.translatedText : undefined}
            initialTranslated={!presentation.start.selection && translationReady}
            alignment={controller.translationAlignmentOf(active.id)}
            theme={resolvedTheme}
            light={lightMode}
            documentPath={active.path}
            resolveImageUrl={tauriImagePreviewUrl}
            onExit={() => controller.closePresentation(active.id)}
          />
        </Suspense>
      )}
    </main>
  );
}
