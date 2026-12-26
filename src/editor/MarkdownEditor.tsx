import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { redo, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  type Text,
  Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { ClipboardImageInput } from "../document/DocumentPort";
import { reportEditorEditable } from "../document/tauriDocumentPort";
import { publishSelection } from "./selectionUpdates";
import {
  observeEditorWidgets,
  playEditorIntro,
} from "../motion/editorMotion";
import {
  editorExtensions,
  markdownLanguageExtension,
} from "./editorExtensions";
import {
  afterComposition,
  externalValueSync,
  syncExternalText,
  translationScrollAnchor,
} from "./editorSync";
import { imagePasteExtension, insertDroppedImages } from "./imagePaste";
import { imageWidgetsExtension } from "./imageWidgets";
import { livePreviewExtension } from "./livePreview";
import { searchMatchOffset } from "./searchNavigation";
import { mathWidgetsExtension } from "./mathWidgets";
import {
  extractOutline,
  findOutlineHeadingById,
  OUTLINE_SCROLL_INSET,
  type OutlineHeading,
} from "./outline";
import {
  DEFAULT_PARSE_SLICE_MS,
  outlinePublisherExtension,
} from "./outlineExtension";
import {
  markdownSyntaxFor,
  type MarkdownSyntaxMode,
  type PerformanceMode,
} from "./performanceMode";
import {
  focusMarkdownTableCell,
  runTableCellClipboardCommand,
  tableWidgetsExtension,
  type TableCellClipboardCommand,
  type TableCellEditRequest,
} from "./tableWidgets";
import type { EditorViewMode } from "./viewMode";

// CodeMirror shares immutable Text subtrees between revisions. Reuse their
// strings when emitting the next value, without retaining discarded branches.
// As in Text.toString(), siblings have exactly one LF between them, even
// when a child starts or ends with an empty line.
const textByBranch = new WeakMap<Text, string>();
const editorText = (doc: Text): string => {
  if (!doc.children) return doc.toString();
  let result = "";
  for (const [index, child] of doc.children.entries()) {
    let text = textByBranch.get(child);
    if (text === undefined) {
      text = editorText(child);
      textByBranch.set(child, text);
    }
    if (index > 0) result += "\n";
    result += text;
  }
  return result;
};

// Light mode bounds semantic table DOM per table. Oversized tables stay as
// editable raw Markdown until the user opts back into full rendering.
const LIGHT_MODE_TABLE_CELL_LIMIT = 1_000;

/**
 * Resolves the position an outline navigation request points at, or null
 * when the request cannot be honored. A request carrying the current
 * document revision is used as-is; an older revision (the outline publishes
 * on a debounce, so the panel can lag the document) is re-located by heading
 * id against a freshly parsed tree. An incomplete parse or a vanished
 * heading drops the click rather than land on obsolete offsets.
 */
const outlineNavigationTarget = (
  view: EditorView,
  request: OutlineNavigationRequest,
): { from: number; textFrom: number } | null => {
  if (request.doc === view.state.doc) {
    return { from: request.from, textFrom: request.textFrom };
  }
  if (!forceParsing(view, view.state.doc.length, DEFAULT_PARSE_SLICE_MS)) {
    return null;
  }
  const fresh = findOutlineHeadingById(extractOutline(view.state), request.id);
  if (fresh === null) return null;
  return { from: fresh.from, textFrom: fresh.textFrom };
};

export interface EditorImageDrop {
  readonly sequence: number;
  readonly paths: ReadonlyArray<string>;
  readonly x: number;
  readonly y: number;
}

export interface OutlineNavigationRequest {
  readonly sequence: number;
  /**
   * Heading id in the published tree; used to re-locate the heading after
   * edits shifted the stored offsets.
   */
  readonly id: string;
  readonly from: number;
  readonly textFrom: number;
  /**
   * The document revision the offsets were extracted from. A request whose
   * revision no longer matches the editor's doc is stale; it is either
   * re-located against a fresh parse or dropped.
   */
  readonly doc: Text | null;
}

export interface SearchNavigationRequest {
  readonly sequence: number;
  readonly line: number;
  readonly column: number;
  readonly text?: string;
}

export interface TableFocusRequest extends TableCellEditRequest {
  readonly sequence: number;
}

/**
 * Imperative commands exposed to host components (e.g. the AppShell context
 * menu). undo/redo are routed to the live EditorView; both return false when
 * there is nothing to undo/redo or the editor is not mounted.
 */
export interface MarkdownEditorHandle {
  /** Focuses the editor content. */
  focus(): void;
  /** Undoes one history group. */
  undo(): boolean;
  /** Redoes one history group. */
  redo(): boolean;
  /**
   * Applies a clipboard/selection command to the rendered table cell that
   * currently owns the DOM selection (context-menu commands). Resolves to
   * false when no editable cell owns the selection so the caller can fall
   * back to the CodeMirror-level command.
   */
  runTableCellClipboardCommand(
    command: TableCellClipboardCommand,
  ): Promise<boolean>;
}

export interface MarkdownEditorProps {
  value: string;
  translationVisible?: boolean;
  onChange(value: string): void;
  onSave(): void;
  onReopenClosed(): void;
  onToggleReading(): void;
  viewMode: EditorViewMode;
  documentPath: string | null;
  saveClipboardImage(input: ClipboardImageInput): Promise<string | null>;
  resolveImageUrl(path: string): string;
  imageDrop?: EditorImageDrop | null;
  onOutlineChange?(
    headings: ReadonlyArray<OutlineHeading>,
    doc: Text,
    complete: boolean,
  ): void;
  outlineNavigation?: OutlineNavigationRequest | null;
  searchNavigation?: SearchNavigationRequest | null;
  onSearchNavigationConsumed?(sequence: number): void;
  onRequestTableEdit?(request: TableCellEditRequest): void;
  tableFocusRequest?: TableFocusRequest | null;
  onTableFocusConsumed?(request: TableFocusRequest): void;
  /**
   * Large documents open in "light" mode: Markdown parsing, selection,
   * search and visible-range text styling stay active, while offscreen
   * image creation and nonessential block widgets (math, images) are paused.
   * Tables over the per-table cell budget stay as raw Markdown. Light mode
   * never changes the document text.
   */
  performanceMode?: PerformanceMode;
  /**
   * Called with the live EditorView right after it is created and with null
   * when it is destroyed. Additive: hosts that do not need the view can omit
   * it. The view mounts once per document; switching tabs remounts it.
   */
  onEditorView?(view: EditorView | null): void;
}

const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(
  function MarkdownEditor(props, ref) {
    const {
      value,
      translationVisible = false,
      onChange,
      onSave,
      onReopenClosed,
      onToggleReading,
      viewMode,
      documentPath,
      saveClipboardImage,
      resolveImageUrl,
      imageDrop = null,
      onOutlineChange,
      outlineNavigation = null,
      searchNavigation = null,
      onSearchNavigationConsumed,
      onRequestTableEdit,
      tableFocusRequest = null,
      onTableFocusConsumed,
      performanceMode = "full",
      onEditorView,
    } = props;
  const markdownSyntaxRef = useRef<MarkdownSyntaxMode>(
    markdownSyntaxFor(performanceMode, value.length),
  );
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const previewCompartmentRef = useRef(new Compartment());
  const markdownCompartmentRef = useRef(new Compartment());
  const previousPreviewRef = useRef({ viewMode, performanceMode });
  const showingTranslation = useRef(translationVisible);
  const originalEditor = useRef<{
    state: EditorState;
    value: string;
    syntax: MarkdownSyntaxMode;
    preview: { viewMode: EditorViewMode; performanceMode: PerformanceMode };
  } | null>(null);
  const documentPathRef = useRef(documentPath);
  documentPathRef.current = documentPath;
  const callbacksRef = useRef({
    onChange,
    onSave,
    onReopenClosed,
    onToggleReading,
    onOutlineChange,
    onSearchNavigationConsumed,
    onRequestTableEdit,
    onTableFocusConsumed,
  });
  callbacksRef.current = {
    onChange,
    onSave,
    onReopenClosed,
    onToggleReading,
    onOutlineChange,
    onSearchNavigationConsumed,
    onRequestTableEdit,
    onTableFocusConsumed,
  };
  const tableEditRequestHandlerRef = useRef<
    (request: TableCellEditRequest) => void
  >((request) => callbacksRef.current.onRequestTableEdit?.(request));
  const imageSupportRef = useRef({ saveClipboardImage, resolveImageUrl });
  imageSupportRef.current = { saveClipboardImage, resolveImageUrl };
  // Identity of the last value this editor emitted or adopted. Comparing
  // strings by reference lets the controlled-value sync below skip without
  // copying the document — a doc.toString() per keystroke is fine for notes
  // but costs tens of milliseconds on pressure-sized documents.
  const lastSyncedValueRef = useRef(value);
  const previousValueProp = useRef(value);
  // The live view is reported from the mount effect, which runs once; the ref
  // keeps the callback current across renders without re-creating the view.
  const onEditorViewRef = useRef(onEditorView);
  onEditorViewRef.current = onEditorView;
  const [outlinePlugin] = useState(() =>
    outlinePublisherExtension((headings, doc, complete) =>
      callbacksRef.current.onOutlineChange?.(headings, doc, complete),
    ),
  );
  const outlineEnabled = onOutlineChange !== undefined;

  const previewExtensionsFor = (mode: EditorViewMode, perf: PerformanceMode) => {
    const readOnly =
      mode === "reading"
        ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
        : [];
    return [
      ...readOnly,
      // Reading mode never reveals source markers, wherever the cursor sits.
      livePreviewExtension({ revealSelection: mode !== "reading", blockCards: true }),
      tableWidgetsExtension({
        editable: mode === "editing",
        renderMath: perf !== "light",
        onRequestEdit: tableEditRequestHandlerRef.current,
        ...(perf === "light"
          ? { maxRenderedCells: LIGHT_MODE_TABLE_CELL_LIMIT }
          : {}),
      }),
      // Light mode pauses offscreen image creation and nonessential block
      // widgets; visible-range text styling (live preview) stays on.
      ...(perf === "light"
        ? []
        : [
            mathWidgetsExtension({ revealSelection: mode !== "reading" }),
            imageWidgetsExtension(
              {
                getDocumentPath: () => documentPathRef.current,
                resolveLocalUrl: (path) => imageSupportRef.current.resolveImageUrl(path),
              },
              { revealSelection: mode !== "reading" },
            ),
          ]),
    ];
  };

  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          editorExtensions(
            {
              onSave: () => callbacksRef.current.onSave(),
              onReopenClosed: () => callbacksRef.current.onReopenClosed(),
              onToggleReading: () => callbacksRef.current.onToggleReading(),
            },
            previewCompartmentRef.current.of(
              previewExtensionsFor(viewMode, performanceMode),
            ),
            markdownCompartmentRef.current.of(
              markdownLanguageExtension(markdownSyntaxRef.current),
            ),
          ),
          imagePasteExtension({
            saveClipboardImage: (input) =>
              imageSupportRef.current.saveClipboardImage(input),
            getDocumentPath: () => documentPathRef.current,
          }),
          outlinePlugin,
          EditorView.contentAttributes.of({
            "aria-label": "Markdown 编辑器",
            // Keep keyboard focus when reading mode turns contenteditable off.
            tabindex: "0",
          }),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) publishSelection(update.view);
            const isExternal = update.transactions.some(
              (transaction) => transaction.annotation(externalValueSync),
            );
            if (update.docChanged && !isExternal) {
              const text = editorText(update.state.doc);
              lastSyncedValueRef.current = text;
              callbacksRef.current.onChange(text);
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    onEditorViewRef.current?.(view);
    requestAnimationFrame(() => {
      if (import.meta.env.DEV || import.meta.env.MODE === "perf") {
        // Perf harness hooks (scripts/measure-editor.mjs): the first frame
        // after the editor mounts approximates "open to editable", and the
        // view lets the harness prove the platform document-end shortcut
        // really reached the end before it samples input latency. The
        // production perf bundle carries MODE=perf; normal production
        // builds eliminate these branches entirely.
        performance.mark("markdown-edit:editor-editable");
        (window as Window & { __OPUS_PERF_EDITOR_VIEW__?: EditorView })
          .__OPUS_PERF_EDITOR_VIEW__ = view;
      }
      // Process-level hook (scripts/measure-startup.mjs): no-op unless the
      // app was launched with MARKDOWN_EDIT_PERF_MARK set.
      reportEditorEditable();
    });
    return () => {
      viewRef.current = null;
      originalEditor.current = null;
      onEditorViewRef.current?.(null);
      if (import.meta.env.DEV || import.meta.env.MODE === "perf") {
        const perfWindow = window as Window & {
          __OPUS_PERF_EDITOR_VIEW__?: EditorView;
        };
        if (perfWindow.__OPUS_PERF_EDITOR_VIEW__ === view) {
          delete perfWindow.__OPUS_PERF_EDITOR_VIEW__;
        }
      }
      view.destroy();
    };
    // One EditorView owns this mounted document. Prop changes are synchronized below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.plugin(outlinePlugin)?.setEnabled(outlineEnabled);
  }, [outlinePlugin, outlineEnabled]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    return afterComposition(view, () => {
      if (viewRef.current !== view) return;
      const switching = translationVisible !== showingTranslation.current;
      const changing = value !== previousValueProp.current;
      previousValueProp.current = value;
      const restoreScroll = switching || (translationVisible && changing)
        ? translationScrollAnchor(view)
        : null;
      if (switching) {
        showingTranslation.current = translationVisible;
        if (translationVisible) {
          // Applying a shorter translation maps undo ranges through its
          // replacements even with addToHistory=false. Retain the original
          // immutable state until the overlay is dismissed or cancelled.
          originalEditor.current = {
            state: view.state,
            value: lastSyncedValueRef.current,
            syntax: markdownSyntaxRef.current,
            preview: previousPreviewRef.current,
          };
        } else if (originalEditor.current) {
          const saved = originalEditor.current;
          originalEditor.current = null;
          lastSyncedValueRef.current = saved.value;
          previousPreviewRef.current = saved.preview;
          markdownSyntaxRef.current = saved.syntax;
          view.setState(saved.state);
          view.plugin(outlinePlugin)?.setEnabled(outlineEnabled);
        }
      }
      const previous = lastSyncedValueRef.current;
      if ((changing || switching) && value !== previous) {
        lastSyncedValueRef.current = value;
        syncExternalText(view, previous, value);
      }

      const effects = [];
      const preview = previousPreviewRef.current;
      if (preview.viewMode !== viewMode || preview.performanceMode !== performanceMode) {
        previousPreviewRef.current = { viewMode, performanceMode };
        effects.push(previewCompartmentRef.current.reconfigure(
          previewExtensionsFor(viewMode, performanceMode),
        ));
      }
      const syntax = markdownSyntaxFor(performanceMode, value.length, markdownSyntaxRef.current);
      if (syntax !== markdownSyntaxRef.current) {
        markdownSyntaxRef.current = syntax;
        effects.push(markdownCompartmentRef.current.reconfigure(markdownLanguageExtension(syntax)));
      }
      if (restoreScroll) effects.push(restoreScroll(view.state.doc));
      if (effects.length) view.dispatch({ effects });
    });
    // Preview extensions read live refs. A new effect cancels obsolete IME work.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, viewMode, performanceMode, translationVisible, outlineEnabled, outlinePlugin]);

  useEffect(() => {
    const host = hostRef.current;
    // Translation has a single window-level reveal. Starting per-line
    // motion here would compete with it and animate every partial widget.
    if (!host || translationVisible) return;
    let intro: ReturnType<typeof playEditorIntro> | null = null;
    let stopObserving: () => void = () => undefined;
    const frame = requestAnimationFrame(() => {
      if (!host.isConnected) return;
      intro = playEditorIntro(host, performanceMode, viewMode);
      if (viewMode === "reading") {
        stopObserving = observeEditorWidgets(host, performanceMode);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      // Editing can reuse a card while its reading-mode entrance is running.
      // Restore its position before CodeMirror places the editable caret.
      intro?.revert();
      stopObserving();
    };
  }, [performanceMode, viewMode, translationVisible]);

  const consumedOutlineNavigationRef = useRef(0);

  const consumedTableFocusRef = useRef(0);

  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      viewMode !== "editing" ||
      !tableFocusRequest ||
      tableFocusRequest.sequence <= consumedTableFocusRef.current
    ) {
      return;
    }
    consumedTableFocusRef.current = tableFocusRequest.sequence;
    focusMarkdownTableCell(view, tableFocusRequest);
    callbacksRef.current.onTableFocusConsumed?.(tableFocusRequest);
  }, [tableFocusRequest, viewMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      !outlineNavigation ||
      outlineNavigation.sequence <= consumedOutlineNavigationRef.current
    ) {
      return;
    }
    consumedOutlineNavigationRef.current = outlineNavigation.sequence;
    const target = outlineNavigationTarget(view, outlineNavigation);
    if (target === null) return;
    const requestedPosition =
      viewMode === "reading" ? target.from : target.textFrom;
    const position = Math.min(
      view.state.doc.length,
      Math.max(0, requestedPosition),
    );
    view.dispatch({
      ...(viewMode === "editing"
        ? { selection: { anchor: position } }
        : {}),
      effects: EditorView.scrollIntoView(position, {
        y: "start",
        yMargin: OUTLINE_SCROLL_INSET,
      }),
    });
    if (viewMode === "editing") view.focus();
  }, [outlineNavigation, viewMode]);

  const consumedSearchNavigationRef = useRef(0);
  useEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      !searchNavigation ||
      searchNavigation.sequence <= consumedSearchNavigationRef.current
    ) {
      return;
    }
    return afterComposition(view, () => {
      consumedSearchNavigationRef.current = searchNavigation.sequence;
      const { line, column, text } = searchNavigation;
      const position = searchMatchOffset(view.state.doc, line, column);
      if (position !== null) {
        // Search uses the saved text. Never select unrelated characters
        // if the currently open buffer has since been edited.
        const head = text && view.state.sliceDoc(position, position + text.length) === text
          ? position + text.length
          : position;
        view.dispatch({
          selection: { anchor: position, head },
          annotations: [Transaction.addToHistory.of(false)],
          effects: EditorView.scrollIntoView(position, { y: "center" }),
        });
        view.focus();
      }
      callbacksRef.current.onSearchNavigationConsumed?.(searchNavigation.sequence);
    });
  }, [searchNavigation]);

  // A drop delivered before this editor mounted is stale: only drops with a
  // newer sequence are inserted.
  const consumedImageDropRef = useRef(imageDrop?.sequence ?? 0);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !imageDrop || imageDrop.sequence === consumedImageDropRef.current) return;
    // Consume the sequence even when read-only (reading mode): the read-only
    // facet does not filter programmatic dispatches, and skipping without
    // consuming would let the stale drop land when editing resumes.
    consumedImageDropRef.current = imageDrop.sequence;
    if (view.state.readOnly) return;
    insertDroppedImages(
      view,
      imageDrop.paths,
      view.posAtCoords({ x: imageDrop.x, y: imageDrop.y }),
    );
  }, [imageDrop]);

  // Public imperative API for host components: the CodeMirror undo/redo
  // commands already consult the history and read-only state, so the handle
  // only forwards to the mounted EditorView (false when it is gone). No
  // transaction is ever dispatched from here on its own.
  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    undo: () => (viewRef.current ? undo(viewRef.current) : false),
    redo: () => (viewRef.current ? redo(viewRef.current) : false),
    runTableCellClipboardCommand: (command) =>
      viewRef.current
        ? runTableCellClipboardCommand(viewRef.current, command)
        : Promise.resolve(false),
  }), []);

  return (
    <div
      ref={hostRef}
      className="markdown-editor"
      data-document-path={documentPath ?? ""}
      data-view-mode={viewMode}
    />
  );
  },
);

export default MarkdownEditor;
