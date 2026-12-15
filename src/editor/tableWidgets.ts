import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import {
  appendedTableRow,
  extractMarkdownTables,
  findCurrentTable,
  serializeTableCell,
  tableCells,
  type MarkdownTable,
  type MarkdownTableCell,
} from "./markdownTable";
import { renderMathElement } from "./mathRender";
import { type InlineMathMatch, matchInlineMath } from "./mathSyntax";
import {
  attachTableHorizontalScroll,
  type TableHorizontalScrollController,
} from "./tableHorizontalScroll";

export interface TableWidgetsOptions {
  readonly editable: boolean;
  /** Undefined is unlimited; invalid/nonpositive limits render no tables. */
  readonly maxRenderedCells?: number;
  /** Whether to render LaTeX math formulas inside table cells. Default true. */
  readonly renderMath?: boolean;
  readonly onRequestEdit?: (request: TableCellEditRequest) => void;
}

export interface TableCellEditRequest {
  readonly tableFrom: number;
  /** Immutable source snapshot used to reject a replacement at the same offset. */
  readonly expectedSource: string;
  readonly cellIndex: number;
  readonly clientX: number;
  readonly clientY: number;
}

interface TableWidgetContext {
  readonly view: EditorView;
  table: MarkdownTable;
  editable: boolean;
  renderMath: boolean;
  onRequestEdit?: (request: TableCellEditRequest) => void;
  ownedCells: readonly HTMLElement[];
  readonly composing: Map<HTMLElement, CompositionSnapshot>;
}

interface CompositionSnapshot {
  readonly index: number;
  readonly source: string;
}

interface ResolvedCell {
  readonly context: TableWidgetContext;
  readonly element: HTMLElement;
  readonly index: number;
  readonly model: MarkdownTableCell;
  readonly table: MarkdownTable;
}

const widgetContexts = new WeakMap<HTMLElement, TableWidgetContext>();
const horizontalScrollControllers = new WeakMap<
  HTMLElement,
  TableHorizontalScrollController
>();

const normalizeLineBreaks = (text: string) =>
  text.replace(/\r\n|\r|\n/g, " ");

const blockElements = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DIV",
  "DL",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "UL",
]);

const nativeCellPointerEvents = new Set([
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
]);

const nativeCellDeletionKeys = new Set(["Backspace", "Delete"]);
const nativeCellClipboardEvents = new Set(["copy", "cut", "paste"]);

const isNativeCellDeletionEvent = (event: Event) =>
  event instanceof KeyboardEvent && nativeCellDeletionKeys.has(event.key);

const isNativeCellSelectAllKey = (event: Event) =>
  event instanceof KeyboardEvent &&
  !event.altKey &&
  !event.shiftKey &&
  (event.metaKey || event.ctrlKey) &&
  event.key.toLowerCase() === "a";

const currentDomSelectionRange = () => {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  return selection.getRangeAt(0);
};

interface DOMPoint {
  readonly node: Node;
  readonly offset: number;
}

const plainCellText = (
  cell: HTMLElement,
  points: readonly DOMPoint[] = [],
) => {
  let text = "";
  const pointOffsets = points.map<number | null>(() => null);

  const recordPoint = (node: Node, offset: number) => {
    points.forEach((point, index) => {
      if (
        pointOffsets[index] === null &&
        point.node === node &&
        point.offset === offset
      ) {
        pointOffsets[index] = text.length;
      }
    });
  };

  const walkChildren = (parent: Node) => {
    let previousWasBlock = false;
    [...parent.childNodes].forEach((child, index) => {
      recordPoint(parent, index);
      const currentIsBlock = child instanceof Element &&
        blockElements.has(child.tagName);
      if (
        (previousWasBlock || currentIsBlock) &&
        text.length > 0 &&
        !/\s$/.test(text)
      ) {
        text += " ";
      }
      walkNode(child);
      previousWasBlock = currentIsBlock;
    });
    recordPoint(parent, parent.childNodes.length);
  };

  const walkNode = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = node.nodeValue ?? "";
      points.forEach((point, index) => {
        if (pointOffsets[index] === null && point.node === node) {
          pointOffsets[index] = text.length +
            normalizeLineBreaks(data.slice(0, point.offset)).length;
        }
      });
      text += normalizeLineBreaks(data);
    } else if (node instanceof HTMLBRElement) {
      text += " ";
    } else {
      walkChildren(node);
    }
  };

  walkChildren(cell);
  return { text, pointOffsets };
};

const normalizeCellContent = (cell: HTMLElement) => {
  const selection = document.getSelection();
  const selectedRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const selectionInsideCell = selectedRange !== null &&
    cell.contains(selectedRange.startContainer) &&
    cell.contains(selectedRange.endContainer);
  const points = selectionInsideCell
    ? [
        {
          node: selectedRange.startContainer,
          offset: selectedRange.startOffset,
        },
        {
          node: selectedRange.endContainer,
          offset: selectedRange.endOffset,
        },
      ]
    : [];
  const { text, pointOffsets } = plainCellText(cell, points);
  const normalizedText = cell.childNodes.length === 1 &&
      cell.firstChild instanceof HTMLBRElement
    ? ""
    : text;
  if (
    cell.childNodes.length === 1 &&
    cell.firstChild?.nodeType === Node.TEXT_NODE &&
    cell.firstChild.nodeValue === normalizedText
  ) {
    return normalizedText;
  }

  const textNode = document.createTextNode(normalizedText);
  cell.replaceChildren(textNode);
  if (
    selection &&
    pointOffsets[0] !== null &&
    pointOffsets[0] !== undefined &&
    pointOffsets[1] !== null &&
    pointOffsets[1] !== undefined
  ) {
    const range = document.createRange();
    range.setStart(textNode, Math.min(pointOffsets[0], normalizedText.length));
    range.setEnd(textNode, Math.min(pointOffsets[1], normalizedText.length));
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return normalizedText;
};

const cellContainingEvent = (
  root: HTMLElement,
  event: Event,
): HTMLElement | null => {
  const target = event.target;
  const element = target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null;
  const cell = element?.closest<HTMLElement>(
    "th[data-cell-index], td[data-cell-index]",
  ) ?? null;
  return cell && cell.closest(".md-table-scroll") === root ? cell : null;
};

const cellElementForEvent = (
  root: HTMLElement,
  event: Event,
): HTMLElement | null => {
  const cell = cellContainingEvent(root, event);
  return cell && event.target === cell ? cell : null;
};

const resolveCurrentCell = (
  root: HTMLElement,
  event: Event,
): ResolvedCell | null => {
  const context = widgetContexts.get(root);
  const element = cellElementForEvent(root, event);
  if (!context || !element) return null;
  const resolved = resolveCurrentOwnedCell(root, context, element);
  if (
    !resolved ||
    !context.editable ||
    context.view.state.readOnly
  ) {
    return null;
  }
  return resolved;
};

const resolveCurrentOwnedCell = (
  root: HTMLElement,
  context: TableWidgetContext,
  element: HTMLElement,
): ResolvedCell | null => {
  const ownedIndex = context.ownedCells.indexOf(element);

  const currentTable = findCurrentTable(
    context.view.state,
    context.table.from,
    context.table.source,
  );
  if (
    !currentTable ||
    !context.view.dom.contains(root) ||
    ownedIndex < 0 ||
    element.dataset.cellIndex !== String(ownedIndex) ||
    element.dataset.tableFrom !== String(currentTable.from)
  ) {
    return null;
  }

  const cells = tableCells(currentTable);
  if (ownedIndex >= cells.length) {
    return null;
  }

  return {
    context,
    element,
    index: ownedIndex,
    model: cells[ownedIndex],
    table: currentTable,
  };
};

/**
 * The DOM selection is inside a cell (the user selected or is editing that
 * cell) exactly when both range endpoints are inside one owned editable
 * cell. Clipboard commands for rendered tables are decided on this fact,
 * never on CodeMirror's state selection, which may sit elsewhere in the
 * document (e.g. the audit F01 case: cell focused, selection state at the
 * document head).
 */
const resolveOwnedCellAtSelection = (
  root: HTMLElement,
  context: TableWidgetContext,
): ResolvedCell | null => {
  const range = currentDomSelectionRange();
  if (!range) return null;
  const cell = context.ownedCells.find((candidate) =>
    candidate.getAttribute("contenteditable") === "true" &&
    candidate.contains(range.startContainer) &&
    candidate.contains(range.endContainer)
  ) ?? null;
  if (!cell) return null;
  const resolved = resolveCurrentOwnedCell(root, context, cell);
  if (!resolved || resolved.context.composing.has(cell)) return null;
  return resolved;
};

/** Plain-text offsets of a DOM range inside a cell, per `plainCellText`. */
const cellSelectionTextOffsets = (cell: HTMLElement, range: Range) => {
  const { text, pointOffsets } = plainCellText(cell, [
    { node: range.startContainer, offset: range.startOffset },
    { node: range.endContainer, offset: range.endOffset },
  ]);
  if (pointOffsets[0] === null || pointOffsets[1] === null) return null;
  return { text, start: pointOffsets[0], end: pointOffsets[1] };
};

const selectCellContents = (cell: HTMLElement) => {
  const selection = document.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(cell);
  selection.removeAllRanges();
  selection.addRange(range);
};

const handleClick = (root: HTMLElement, event: MouseEvent) => {
  if (event.button !== 0) return;
  const context = widgetContexts.get(root);
  const element = cellContainingEvent(root, event);
  if (!context || !element || context.editable || !context.onRequestEdit) return;
  const resolved = resolveCurrentOwnedCell(root, context, element);
  if (!resolved) return;
  context.onRequestEdit({
    tableFrom: resolved.table.from,
    expectedSource: resolved.table.source,
    cellIndex: resolved.index,
    clientX: event.clientX,
    clientY: event.clientY,
  });
};

const hasTrailingStructuralPipe = (text: string) => {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith("|")) return false;

  let backslashes = 0;
  for (let index = trimmed.length - 2; index >= 0 && trimmed[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
};

const preserveOuterlessEmptyCellBoundaries = (
  resolved: ResolvedCell,
  serialized: string,
) => {
  if (serialized.trim().length > 0) return serialized;

  const line = resolved.context.view.state.doc.lineAt(resolved.model.from);
  const beforeCell = resolved.context.view.state.sliceDoc(
    line.from,
    resolved.model.from,
  );
  const afterCell = resolved.context.view.state.sliceDoc(
    resolved.model.to,
    line.to,
  );
  const cellIndex = resolved.index % resolved.table.columns.length;
  const isFirstCell = cellIndex === 0;
  const isLastCell = cellIndex === resolved.table.columns.length - 1;

  return `${isFirstCell && !hasTrailingStructuralPipe(beforeCell) ? "| " : ""}${serialized}${
    isLastCell && !afterCell.trimStart().startsWith("|") ? " |" : ""
  }`;
};

const commitCell = (resolved: ResolvedCell) => {
  const insert = preserveOuterlessEmptyCellBoundaries(resolved, serializeTableCell(
    normalizeCellContent(resolved.element),
  ));
  if (insert === resolved.model.source) return;
  resolved.context.view.dispatch({
    changes: {
      from: resolved.model.from,
      to: resolved.model.to,
      insert,
    },
    userEvent: "input.type",
  });
};

const insertPlainText = (cell: HTMLElement, text: string) => {
  const textNode = document.createTextNode(text);
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const selectionInsideCell = range !== null &&
    cell.contains(range.startContainer) &&
    cell.contains(range.endContainer);

  if (selectionInsideCell) {
    range.deleteContents();
    range.insertNode(textNode);
  } else {
    cell.append(textNode);
  }

  if (selection) {
    const caret = document.createRange();
    caret.setStartAfter(textNode);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
  }
};

const handleBeforeInput = (root: HTMLElement, event: InputEvent) => {
  if (
    event.inputType !== "insertParagraph" &&
    event.inputType !== "insertLineBreak"
  ) {
    return;
  }
  const resolved = resolveCurrentCell(root, event);
  if (!resolved) return;
  event.preventDefault();
  insertPlainText(resolved.element, " ");
  commitCell(resolved);
};

const handleInput = (root: HTMLElement, event: InputEvent) => {
  const resolved = resolveCurrentCell(root, event);
  if (!resolved || resolved.context.composing.has(resolved.element)) return;
  commitCell(resolved);
};

/**
 * Copy/cut events whose DOM selection lives in a rendered cell are owned by
 * that cell: the clipboard carries the cell selection text and a cut only
 * removes the selected cell content, committing the table change back to the
 * Markdown source. Everything else falls through to CodeMirror's editor-level
 * clipboard handling (whole-document and reading-mode copy keep working).
 */
const handleCellClipboard = (
  root: HTMLElement,
  event: ClipboardEvent,
  action: "copy" | "cut",
) => {
  const context = widgetContexts.get(root);
  if (!context || !context.editable || context.view.state.readOnly) return;
  const resolved = resolveOwnedCellAtSelection(root, context);
  if (!resolved) return;
  event.preventDefault();
  event.stopPropagation();
  const range = currentDomSelectionRange();
  if (!range || range.collapsed) return;
  const offsets = cellSelectionTextOffsets(resolved.element, range);
  if (offsets === null) return;
  if (action === "cut") {
    range.deleteContents();
    commitCell(resolved);
  }
  const data = event.clipboardData;
  if (data) {
    data.clearData();
    data.setData("text/plain", offsets.text.slice(offsets.start, offsets.end));
  }
};

const handlePaste = (root: HTMLElement, event: ClipboardEvent) => {
  const resolved = resolveCurrentCell(root, event);
  if (!resolved) return;
  event.preventDefault();
  event.stopPropagation();
  const text = normalizeLineBreaks(
    event.clipboardData?.getData("text/plain") ?? "",
  );
  if (text.length === 0) return;
  insertPlainText(resolved.element, text);
  commitCell(resolved);
};

const handleCompositionStart = (root: HTMLElement, event: CompositionEvent) => {
  const resolved = resolveCurrentCell(root, event);
  if (resolved) {
    resolved.context.composing.set(resolved.element, {
      index: resolved.index,
      source: resolved.model.source,
    });
  }
};

const handleCompositionEnd = (root: HTMLElement, event: CompositionEvent) => {
  const context = widgetContexts.get(root);
  const element = cellElementForEvent(root, event);
  if (!context || !element) return;
  const snapshot = context.composing.get(element);
  if (!snapshot) return;
  context.composing.delete(element);

  const resolved = resolveCurrentCell(root, event);
  if (!resolved) return;
  if (
    resolved.index !== snapshot.index ||
    resolved.model.source !== snapshot.source
  ) {
    resolved.element.replaceChildren(
      document.createTextNode(resolved.model.displayText),
    );
    return;
  }
  commitCell(resolved);
};

const INLINE_STRONG_CLASS = "cm-live-preview-strong";
const INLINE_HIGHLIGHT_CLASS = "cm-live-preview-highlight";
const INLINE_CODE_CLASS = "cm-live-preview-inline-code";

type InlineMarkerKind = "code" | "strong" | "highlight" | "math";

interface InlineMarker {
  readonly start: number;
  readonly kind: InlineMarkerKind;
  readonly runLength: number;
  readonly mathMatch?: InlineMathMatch;
}

const isMarkerChar = (char: string | undefined) =>
  char === "`" || char === "*" || char === "=" || char === "$";

/**
 * Scans for the next inline marker, treating a backslash-escaped marker char
 * as literal (so `\*\*` never opens a strong span, matching the editor's
 * Lezer-based live preview), while recognizing `\\$` / `\\(` as an escaped
 * backslash followed by a valid math opener and `\(...\)` as math.
 */
const findInlineMarker = (
  text: string,
  from: number,
  to: number,
  renderMath: boolean,
  lastClosedMathEnd: number,
): InlineMarker | null => {
  for (let index = from; index < to; index += 1) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1];
      if (next === "\\") {
        index += 1;
        continue;
      }
      if (renderMath && next === "(") {
        const mathMatch = matchInlineMath(text, index, to, false);
        if (mathMatch) {
          return {
            start: index,
            kind: "math",
            runLength: 2,
            mathMatch,
          };
        }
      }
      if (isMarkerChar(next)) {
        index += 1;
        continue;
      }
    }
    if (char === "`") {
      let runEnd = index + 1;
      while (runEnd < to && text[runEnd] === "`") runEnd += 1;
      return { start: index, kind: "code", runLength: runEnd - index };
    }
    if ((char === "*" || char === "=") && text[index + 1] === char) {
      return {
        start: index,
        kind: char === "*" ? "strong" : "highlight",
        runLength: 2,
      };
    }
    if (renderMath && char === "$") {
      const mathMatch = matchInlineMath(
        text,
        index,
        to,
        lastClosedMathEnd === index,
      );
      if (mathMatch) {
        return {
          start: index,
          kind: "math",
          runLength: mathMatch.delimiter.length,
          mathMatch,
        };
      }
    }
  }
  return null;
};

/**
 * Finds the closing backtick run of exactly `runLength`; runs of another
 * length are literal code content.
 */
const findCodeClose = (
  text: string,
  from: number,
  to: number,
  runLength: number,
): number | null => {
  for (let index = from; index < to; index += 1) {
    if (text[index] !== "`") continue;
    let runEnd = index + 1;
    while (runEnd < to && text[runEnd] === "`") runEnd += 1;
    if (runEnd - index === runLength) return index;
    index = runEnd - 1;
  }
  return null;
};

/**
 * Finds a non-empty closing run for a strong/highlight opener, skipping
 * escaped markers, code spans, and math spans (whose contents are literal).
 */
const findInlineClose = (
  text: string,
  from: number,
  to: number,
  kind: "strong" | "highlight",
  renderMath: boolean,
): number | null => {
  const marker = kind === "strong" ? "*" : "=";
  let index = from;
  let lastClosedMathEnd = -1;
  while (index < to) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1];
      if (next === "\\") {
        index += 2;
        continue;
      }
      if (renderMath && next === "(") {
        const mathMatch = matchInlineMath(text, index, to, false);
        if (mathMatch) {
          lastClosedMathEnd = mathMatch.to;
          index = mathMatch.to;
          continue;
        }
      }
      if (isMarkerChar(next)) {
        index += 2;
        continue;
      }
    }
    if (char === "`") {
      let runEnd = index + 1;
      while (runEnd < to && text[runEnd] === "`") runEnd += 1;
      const codeClose = findCodeClose(text, runEnd, to, runEnd - index);
      index = codeClose === null ? runEnd : codeClose + (runEnd - index);
      continue;
    }
    if (renderMath && char === "$") {
      const mathMatch = matchInlineMath(
        text,
        index,
        to,
        lastClosedMathEnd === index,
      );
      if (mathMatch) {
        lastClosedMathEnd = mathMatch.to;
        index = mathMatch.to;
        continue;
      }
    }
    if (char === marker && text[index + 1] === marker) {
      return index;
    }
    index += 1;
  }
  return null;
};

/**
 * Turns a Markdown cell's display text into DOM built from text nodes,
 * styled spans, and KaTeX math widgets (with `trust: false` and `textContent`
 * error fallback, so cell content cannot inject HTML). Code spans win over
 * math/`**`/`==`; unclosed or escaped markers stay literal.
 */
const buildInlineNodes = (
  text: string,
  renderMath = true,
): (Text | HTMLElement)[] => {
  const nodes: (Text | HTMLElement)[] = [];
  let cursor = 0;
  let lastClosedMathEnd = -1;
  while (cursor < text.length) {
    const marker = findInlineMarker(
      text,
      cursor,
      text.length,
      renderMath,
      lastClosedMathEnd,
    );
    if (!marker) {
      nodes.push(document.createTextNode(text.slice(cursor)));
      break;
    }
    if (marker.start > cursor) {
      nodes.push(document.createTextNode(text.slice(cursor, marker.start)));
    }
    if (marker.kind === "math" && marker.mathMatch) {
      nodes.push(
        renderMathElement(
          marker.mathMatch.source,
          marker.mathMatch.displayMode,
        ),
      );
      lastClosedMathEnd = marker.mathMatch.to;
      cursor = marker.mathMatch.to;
      continue;
    }
    if (marker.kind === "code") {
      const close = findCodeClose(
        text,
        marker.start + marker.runLength,
        text.length,
        marker.runLength,
      );
      if (close === null) {
        nodes.push(document.createTextNode(
          text.slice(marker.start, marker.start + marker.runLength),
        ));
        cursor = marker.start + marker.runLength;
        continue;
      }
      const code = document.createElement("span");
      code.className = INLINE_CODE_CLASS;
      code.append(document.createTextNode(
        text.slice(marker.start + marker.runLength, close),
      ));
      nodes.push(code);
      cursor = close + marker.runLength;
      continue;
    }
    const contentFrom = marker.start + marker.runLength;
    const close = findInlineClose(
      text,
      contentFrom,
      text.length,
      marker.kind === "strong" ? "strong" : "highlight",
      renderMath,
    );
    if (close === null || close === contentFrom) {
      nodes.push(document.createTextNode(
        text.slice(marker.start, marker.start + marker.runLength),
      ));
      cursor = marker.start + marker.runLength;
      continue;
    }
    const span = document.createElement("span");
    span.className = marker.kind === "strong"
      ? INLINE_STRONG_CLASS
      : INLINE_HIGHLIGHT_CLASS;
    span.append(...buildInlineNodes(text.slice(contentFrom, close), renderMath));
    nodes.push(span);
    cursor = close + marker.runLength;
  }
  return nodes;
};

const renderCellInlineMarkdown = (
  element: HTMLElement,
  text: string,
  renderMath = true,
) => {
  element.replaceChildren(...buildInlineNodes(text, renderMath));
};

/**
 * A cell that gains focus is being edited: swap the formatted display back
 * to the raw Markdown source so typing/committing round-trips exactly as
 * before inline rendering existed.
 */
const switchCellToEditingSource = (element: HTMLElement) => {
  if (element.getAttribute("contenteditable") !== "true") return;
  const root = element.closest<HTMLElement>(".md-table-scroll");
  if (!root) return;
  const context = widgetContexts.get(root);
  if (!context || !context.editable || context.view.state.readOnly) return;
  const resolved = resolveCurrentOwnedCell(root, context, element);
  if (!resolved || resolved.context.composing.has(element)) return;
  // The cell already shows the editable plain text: re-rendering it would
  // destroy the live caret/DOM selection (e.g. focus returning after the
  // context menu closes over the cell).
  if (
    element.childNodes.length === 1 &&
    element.firstChild instanceof Text &&
    element.firstChild.nodeValue === resolved.model.displayText
  ) {
    return;
  }
  resolved.element.replaceChildren(
    document.createTextNode(resolved.model.displayText),
  );
};

/**
 * A cell whose focus left the table is no longer being edited: restore the
 * formatted inline-Markdown display from the current cell model. Edited
 * content was already committed by its input events, whose document update
 * re-rendered the widget in `updateDOM` — this only touches DOM and never
 * dispatches or fights the commit flow.
 */
const restoreCellInlineMarkdown = (
  element: HTMLElement,
  event: FocusEvent,
) => {
  if (element.getAttribute("contenteditable") !== "true") return;
  const root = element.closest<HTMLElement>(".md-table-scroll");
  if (!root) return;
  const context = widgetContexts.get(root);
  if (!context || !context.editable || context.view.state.readOnly) return;
  // Focus moving within the same cell (relatedTarget inside it) is not a
  // leave; never clobber caret/selection that is still inside the cell.
  if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) {
    return;
  }
  // Focus handed to the app's own context menu (opened over this cell):
  // defer the formatted re-render until the menu closes and the cell either
  // regains focus (still editing, raw text kept) or loses it for real (the
  // restore runs then). Re-rendering here would detach the DOM range the
  // menu's copy/cut/paste commands rely on.
  if (
    event.relatedTarget instanceof Element &&
    event.relatedTarget.closest(".context-menu")
  ) {
    return;
  }
  const resolved = resolveCurrentOwnedCell(root, context, element);
  if (!resolved || resolved.context.composing.has(element)) return;
  renderCellInlineMarkdown(
    resolved.element,
    resolved.model.displayText,
    context.renderMath,
  );
};

const ownedCellAt = (
  root: HTMLElement,
  context: TableWidgetContext,
  table: MarkdownTable,
  index: number,
) => {
  const element = context.ownedCells[index];
  if (
    !element ||
    !context.view.dom.contains(root) ||
    element.closest(".md-table-scroll") !== root ||
    element.dataset.tableFrom !== String(table.from) ||
    element.dataset.cellIndex !== String(index)
  ) {
    return null;
  }
  return element;
};

const placeCaretInCell = (
  cell: HTMLElement,
  clientX: number,
  clientY: number,
) => {
  const selection = document.getSelection();
  if (!selection) return;
  const caretDocument = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => {
      offsetNode: Node;
      offset: number;
    } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let range: Range | null = null;
  const caretPosition = caretDocument.caretPositionFromPoint?.(clientX, clientY);
  if (caretPosition && cell.contains(caretPosition.offsetNode)) {
    range = document.createRange();
    try {
      range.setStart(caretPosition.offsetNode, caretPosition.offset);
      range.collapse(true);
    } catch {
      range = null;
    }
  }
  if (!range) {
    const caretRange = caretDocument.caretRangeFromPoint?.(clientX, clientY);
    if (caretRange && cell.contains(caretRange.startContainer)) {
      range = caretRange.cloneRange();
      range.collapse(true);
    }
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
};

/**
 * Focuses a rendered editing cell after resolving its table identity against
 * the current document. Requests are transient: this never dispatches a
 * CodeMirror transaction or restores a stale document offset.
 */
export const focusMarkdownTableCell = (
  view: EditorView,
  request: TableCellEditRequest,
): boolean => {
  if (view.state.readOnly || !view.dom.isConnected) return false;
  const roots = view.dom.querySelectorAll<HTMLElement>(".md-table-scroll");
  for (const root of roots) {
    const context = widgetContexts.get(root);
    if (!context || context.view !== view || !context.editable) continue;
    const currentTable = findCurrentTable(
      view.state,
      context.table.from,
      context.table.source,
    );
    if (
      !currentTable ||
      currentTable.from !== request.tableFrom ||
      currentTable.source !== request.expectedSource
    ) {
      continue;
    }
    const cell = ownedCellAt(root, context, currentTable, request.cellIndex);
    if (!cell) continue;
    cell.focus();
    placeCaretInCell(cell, request.clientX, request.clientY);
    return true;
  }
  return false;
};

const editableResolvedCellForSelection = (
  view: EditorView,
): ResolvedCell | null => {
  if (view.state.readOnly || !view.dom.isConnected) return null;
  const roots = view.dom.querySelectorAll<HTMLElement>(".md-table-scroll");
  for (const root of roots) {
    const context = widgetContexts.get(root);
    if (!context || context.view !== view || !context.editable) continue;
    const resolved = resolveOwnedCellAtSelection(root, context);
    if (resolved) return resolved;
  }
  return null;
};

const writeClipboardText = (text: string) => {
  const clipboard = navigator.clipboard;
  if (clipboard?.writeText) {
    // Best-effort: a refused clipboard write must never crash the command.
    void clipboard.writeText(text).catch(() => {});
  }
};

const readClipboardText = async (): Promise<string | null> => {
  const clipboard = navigator.clipboard;
  if (!clipboard?.readText) return null;
  try {
    return await clipboard.readText();
  } catch {
    return null;
  }
};

export type TableCellClipboardCommand = "cut" | "copy" | "paste" | "selectAll";

/**
 * Runs a clipboard/selection menu command against the rendered table cell
 * that owns the current DOM selection (restored by the context menu before
 * the item handler runs). Returns false when no editable cell owns the DOM
 * selection, so the caller can fall back to the CodeMirror-level command.
 * Paste never depends on `document.execCommand("paste")` reading the
 * clipboard: it tries the native paste on the focused cell first and, when
 * the engine refuses it, inserts the async clipboard text itself.
 */
export const runTableCellClipboardCommand = async (
  view: EditorView,
  command: TableCellClipboardCommand,
): Promise<boolean> => {
  const resolved = editableResolvedCellForSelection(view);
  if (!resolved) return false;
  const cell = resolved.element;
  cell.focus();

  if (command === "selectAll") {
    selectCellContents(cell);
    return true;
  }

  const range = currentDomSelectionRange();
  if (
    !range ||
    !cell.contains(range.startContainer) ||
    !cell.contains(range.endContainer)
  ) {
    return false;
  }

  if (command === "paste") {
    if (document.execCommand?.("paste")) return true;
    const text = await readClipboardText();
    if (text === null || text.length === 0) return true;
    insertPlainText(cell, normalizeLineBreaks(text));
    commitCell(resolved);
    return true;
  }

  // copy / cut
  if (range.collapsed) return true;
  const offsets = cellSelectionTextOffsets(cell, range);
  if (offsets === null) return false;
  const text = offsets.text.slice(offsets.start, offsets.end);
  if (document.execCommand?.(command)) return true;
  // execCommand is unavailable or refused (jsdom, restricted engines):
  // perform the same cell-local operation manually. A cut whose range was
  // already consumed by a handled native cut event is skipped.
  if (
    command === "cut" &&
    range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    cell.contains(range.startContainer)
  ) {
    range.deleteContents();
    commitCell(resolved);
  }
  writeClipboardText(text);
  return true;
};

const queueCellFocus = (
  view: EditorView,
  tableFrom: number,
  index: number,
  expectedSource: string,
) => {
  queueMicrotask(() => {
    if (!view.dom.isConnected) return;
    const roots = view.dom.querySelectorAll<HTMLElement>(".md-table-scroll");
    for (const root of roots) {
      const context = widgetContexts.get(root);
      if (!context || context.view !== view) continue;
      const currentTable = findCurrentTable(
        view.state,
        context.table.from,
        context.table.source,
      );
      if (
        !currentTable ||
        currentTable.from !== tableFrom ||
        currentTable.source !== expectedSource
      ) {
        continue;
      }
      const element = ownedCellAt(root, context, currentTable, index);
      if (element) {
        element.focus();
        return;
      }
    }
  });
};

const handleKeyDown = (root: HTMLElement, event: KeyboardEvent) => {
  if (isNativeCellSelectAllKey(event)) {
    // A select-all chord typed inside a rendered cell belongs to that cell:
    // select the cell's own DOM content and keep CodeMirror's document-wide
    // select-all out of the way.
    const resolved = resolveCurrentCell(root, event);
    if (
      resolved &&
      !event.isComposing &&
      !resolved.context.composing.has(resolved.element)
    ) {
      event.preventDefault();
      event.stopPropagation();
      selectCellContents(resolved.element);
    }
    return;
  }
  const isTab = event.key === "Tab";
  const isEscape = event.key === "Escape";
  if (
    (!isTab && !isEscape) ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (isEscape && event.shiftKey)
  ) {
    return;
  }

  const resolved = resolveCurrentCell(root, event);
  if (
    !resolved ||
    event.isComposing ||
    resolved.context.composing.has(resolved.element)
  ) {
    return;
  }

  const cells = tableCells(resolved.table);
  let targetCell: HTMLElement | null = null;
  if (isTab && (event.shiftKey || resolved.index < cells.length - 1)) {
    const targetIndex = event.shiftKey
      ? Math.max(0, resolved.index - 1)
      : resolved.index + 1;
    targetCell = ownedCellAt(
      root,
      resolved.context,
      resolved.table,
      targetIndex,
    );
    if (!targetCell) return;
  }

  event.preventDefault();
  event.stopPropagation();

  if (isEscape) {
    const tableEnd = Math.min(
      resolved.context.view.state.doc.length,
      resolved.table.to,
    );
    resolved.context.view.focus();
    resolved.context.view.dispatch({
      selection: { anchor: tableEnd },
    });
    return;
  }

  if (targetCell) {
    targetCell.focus();
    return;
  }

  const firstNewCellIndex = cells.length;
  const tableFrom = resolved.table.from;
  const appendedRow = appendedTableRow(resolved.table);
  resolved.context.view.dispatch({
    changes: {
      from: resolved.table.to,
      insert: appendedRow,
    },
    annotations: isolateHistory.of("full"),
    userEvent: "input.type",
  });
  queueCellFocus(
    resolved.context.view,
    tableFrom,
    firstNewCellIndex,
    `${resolved.table.source}${appendedRow}`,
  );
};

const addDelegatedListeners = (root: HTMLElement) => {
  root.addEventListener("click", (event) => {
    handleClick(root, event as MouseEvent);
  });
  root.addEventListener("keydown", (event) => {
    handleKeyDown(root, event);
  });
  root.addEventListener("copy", (event) => {
    handleCellClipboard(root, event as ClipboardEvent, "copy");
  });
  root.addEventListener("cut", (event) => {
    handleCellClipboard(root, event as ClipboardEvent, "cut");
  });
  root.addEventListener("beforeinput", (event) => {
    handleBeforeInput(root, event as InputEvent);
  });
  root.addEventListener("input", (event) => {
    handleInput(root, event as InputEvent);
  });
  root.addEventListener("paste", (event) => {
    handlePaste(root, event as ClipboardEvent);
  });
  root.addEventListener("compositionstart", (event) => {
    handleCompositionStart(root, event as CompositionEvent);
  });
  root.addEventListener("compositionend", (event) => {
    handleCompositionEnd(root, event as CompositionEvent);
  });
};

const setCellEditability = (
  element: HTMLElement,
  tagName: "th" | "td",
  editableOption: boolean,
  readOnly: boolean,
) => {
  if (editableOption && !readOnly) {
    element.setAttribute(
      "role",
      tagName === "th" ? "columnheader" : "gridcell",
    );
    element.contentEditable = "true";
    element.setAttribute("contenteditable", "true");
    element.spellcheck = true;
    element.tabIndex = 0;
  } else {
    element.removeAttribute("role");
    element.spellcheck = false;
    element.removeAttribute("spellcheck");
    element.removeAttribute("tabindex");
    if (editableOption) {
      element.contentEditable = "false";
      element.setAttribute("contenteditable", "false");
    } else {
      element.contentEditable = "inherit";
      element.removeAttribute("contenteditable");
    }
  }
};

export class MarkdownTableWidget extends WidgetType {
  constructor(
    readonly table: MarkdownTable,
    readonly editable: boolean,
    readonly readOnly = false,
    readonly onRequestEdit?: (request: TableCellEditRequest) => void,
    readonly renderMath = true,
  ) {
    super();
  }

  eq(other: WidgetType) {
    return (
      other instanceof MarkdownTableWidget &&
      other.table.from === this.table.from &&
      other.table.source === this.table.source &&
      other.editable === this.editable &&
      other.readOnly === this.readOnly &&
      other.onRequestEdit === this.onRequestEdit &&
      other.renderMath === this.renderMath
    );
  }

  toDOM(view?: EditorView) {
    const frame = document.createElement("div");
    frame.className = "md-table-frame";
    frame.contentEditable = "false";
    frame.setAttribute("contenteditable", "false");

    const scroll = document.createElement("div");
    scroll.className = "md-table-scroll";
    scroll.contentEditable = "false";
    scroll.setAttribute("contenteditable", "false");

    const tableElement = document.createElement("table");
    tableElement.className = "md-table";
    tableElement.setAttribute("aria-label", "Markdown 表格");
    const readOnly = this.readOnly || view?.state.readOnly === true;
    if (this.editable && !readOnly) tableElement.setAttribute("role", "grid");
    if (this.table.rows.length === 0) {
      tableElement.classList.add("md-table-no-body");
    }

    let cellIndex = 0;
    const ownedCells: HTMLElement[] = [];
    const appendCell = (
      row: HTMLTableRowElement,
      tagName: "th" | "td",
      cell: MarkdownTableCell,
      columnIndex: number,
    ) => {
      const element = document.createElement(tagName);
      element.dataset.tableFrom = String(this.table.from);
      element.dataset.cellIndex = String(cellIndex);
      element.dataset.alignment = this.table.columns[columnIndex].alignment;
      setCellEditability(element, tagName, this.editable, readOnly);
      renderCellInlineMarkdown(element, cell.displayText, this.renderMath);
      element.addEventListener("focus", () => {
        switchCellToEditingSource(element);
      });
      element.addEventListener("blur", (event) => {
        restoreCellInlineMarkdown(element, event as FocusEvent);
      });
      row.append(element);
      ownedCells.push(element);
      cellIndex += 1;
    };

    const head = document.createElement("thead");
    const headerRow = document.createElement("tr");
    this.table.header.forEach((cell, columnIndex) => {
      appendCell(headerRow, "th", cell, columnIndex);
    });
    head.append(headerRow);
    tableElement.append(head);

    const body = document.createElement("tbody");
    for (const cells of this.table.rows) {
      const row = document.createElement("tr");
      cells.forEach((cell, columnIndex) => {
        appendCell(row, "td", cell, columnIndex);
      });
      body.append(row);
    }
    tableElement.append(body);
    scroll.append(tableElement);
    if (view) {
      widgetContexts.set(scroll, {
        view,
        table: this.table,
        editable: this.editable,
        renderMath: this.renderMath,
        onRequestEdit: this.onRequestEdit,
        ownedCells,
        composing: new Map(),
      });
      addDelegatedListeners(scroll);
    }

    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "md-table-horizontal-slider";
    slider.min = "0";
    slider.max = "0";
    slider.step = "1";
    slider.value = "0";
    slider.setAttribute("aria-label", "横向滚动表格");
    frame.append(scroll, slider);
    horizontalScrollControllers.set(
      frame,
      attachTableHorizontalScroll(scroll, slider),
    );
    return frame;
  }

  updateDOM(dom: HTMLElement, view: EditorView) {
    const scroll = dom.firstElementChild;
    const slider = dom.lastElementChild;
    if (
      !dom.classList.contains("md-table-frame") ||
      !(scroll instanceof HTMLElement) ||
      !scroll.classList.contains("md-table-scroll") ||
      !(scroll.firstElementChild instanceof HTMLTableElement) ||
      !scroll.firstElementChild.classList.contains("md-table") ||
      !(slider instanceof HTMLInputElement) ||
      !slider.classList.contains("md-table-horizontal-slider") ||
      slider.previousElementSibling !== scroll ||
      dom.children.length !== 2 ||
      scroll.children.length !== 1
    ) {
      return false;
    }
    dom.contentEditable = "false";
    dom.setAttribute("contenteditable", "false");

    const tableElement = scroll.firstElementChild;
    const headRows = tableElement.tHead?.rows;
    const bodyRows = tableElement.tBodies.item(0)?.rows;
    if (
      !headRows ||
      headRows.length !== 1 ||
      !bodyRows ||
      bodyRows.length !== this.table.rows.length ||
      headRows[0].cells.length !== this.table.header.length ||
      [...bodyRows].some((row, index) =>
        row.cells.length !== this.table.rows[index].length
      )
    ) {
      return false;
    }

    const elements = [
      ...headRows[0].cells,
      ...[...bodyRows].flatMap((row) => [...row.cells]),
    ] as HTMLElement[];
    const cells = tableCells(this.table);
    if (
      elements.length !== cells.length ||
      elements.some((element, index) =>
        element.tagName !== (index < this.table.header.length ? "TH" : "TD")
      )
    ) {
      return false;
    }

    const previous = widgetContexts.get(scroll);
    const readOnly = this.readOnly || view.state.readOnly;
    const editable = this.editable && !readOnly;
    const composing = editable
      ? previous?.composing ?? new Map()
      : new Map<HTMLElement, CompositionSnapshot>();
    widgetContexts.set(scroll, {
      view,
      table: this.table,
      editable: this.editable,
      renderMath: this.renderMath,
      onRequestEdit: this.onRequestEdit,
      ownedCells: elements,
      composing,
    });

    tableElement.setAttribute("aria-label", "Markdown 表格");
    tableElement.classList.toggle(
      "md-table-no-body",
      this.table.rows.length === 0,
    );
    if (editable) tableElement.setAttribute("role", "grid");
    else tableElement.removeAttribute("role");

    elements.forEach((element, index) => {
      const cell = cells[index];
      const columnIndex = index < this.table.header.length
        ? index
        : index % this.table.columns.length;
      const tagName = index < this.table.header.length ? "th" : "td";
      element.dataset.tableFrom = String(this.table.from);
      element.dataset.cellIndex = String(index);
      element.dataset.alignment = this.table.columns[columnIndex].alignment;
      setCellEditability(element, tagName, this.editable, readOnly);

      const isActive = document.activeElement === element;
      const activeCellMatchesSource = isActive &&
        element.textContent === cell.displayText;
      const isComposing = composing.has(element);
      if (!activeCellMatchesSource && !isComposing) {
        if (isActive) {
          // Never render formatted markup into a cell that is being edited.
          element.replaceChildren(document.createTextNode(cell.displayText));
        } else {
          renderCellInlineMarkdown(element, cell.displayText, this.renderMath);
        }
      }
    });
    horizontalScrollControllers.get(dom)?.sync();
    return true;
  }

  destroy(dom: HTMLElement) {
    horizontalScrollControllers.get(dom)?.destroy();
    horizontalScrollControllers.delete(dom);
  }

  ignoreEvent(event: Event) {
    if (
      event.target instanceof Element &&
      event.target.closest(".md-table-horizontal-slider")
    ) {
      return true;
    }
    return nativeCellPointerEvents.has(event.type) ||
      (this.editable && !this.readOnly &&
        (isNativeCellDeletionEvent(event) ||
          // Clipboard events and cell select-all originate inside the
          // native cell (never in CodeMirror's document selection), so the
          // editor-level clipboard/keymap handling must not claim them.
          nativeCellClipboardEvents.has(event.type) ||
          isNativeCellSelectAllKey(event)));
  }
}

const decorationSetsFor = (
  state: EditorState,
  view: EditorView,
  options: TableWidgetsOptions,
): { decorations: DecorationSet; atomicRanges: DecorationSet } => {
  const replacements: ReturnType<Decoration["range"]>[] = [];
  const atomicRanges: ReturnType<Decoration["range"]>[] = [];

  for (const table of extractMarkdownTables(
    state,
    view.visibleRanges,
    { maxCells: options.maxRenderedCells },
  )) {
    let segmentFrom = table.from;
    let firstLine = true;
    while (segmentFrom < table.to) {
      const line = state.doc.lineAt(segmentFrom);
      const segmentTo = Math.min(line.to, table.to);
      if (!firstLine) {
        replacements.push(
          Decoration.line({
            attributes: { class: "cm-table-continuation" },
          }).range(line.from),
        );
      }
      if (segmentTo > segmentFrom) {
        replacements.push(
          Decoration.replace({
            widget: firstLine
              ? new MarkdownTableWidget(
                  table,
                  options.editable,
                  state.readOnly,
                  options.onRequestEdit,
                  options.renderMath ?? true,
                )
              : undefined,
          }).range(segmentFrom, segmentTo),
        );
      }
      firstLine = false;
      if (segmentTo === table.to) break;
      segmentFrom = line.to + 1;
    }
    atomicRanges.push(Decoration.mark({}).range(table.from, table.to));
  }

  return {
    decorations: Decoration.set(replacements, true),
    atomicRanges: Decoration.set(atomicRanges, true),
  };
};

class TableWidgetsPlugin {
  decorations: DecorationSet;
  atomicRanges: DecorationSet;

  constructor(
    view: EditorView,
    private readonly options: TableWidgetsOptions,
  ) {
    const sets = decorationSetsFor(view.state, view, options);
    this.decorations = sets.decorations;
    this.atomicRanges = sets.atomicRanges;
  }

  update(update: ViewUpdate) {
    const syntaxChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    const readOnlyChanged =
      update.startState.readOnly !== update.state.readOnly;
    if (
      update.docChanged ||
      update.viewportChanged ||
      syntaxChanged ||
      readOnlyChanged
    ) {
      const sets = decorationSetsFor(update.state, update.view, this.options);
      this.decorations = sets.decorations;
      this.atomicRanges = sets.atomicRanges;
    }
  }
}

export const tableWidgetsExtension = (
  options: TableWidgetsOptions,
): Extension => {
  const plugin = ViewPlugin.fromClass(
    class extends TableWidgetsPlugin {
      constructor(view: EditorView) {
        super(view, options);
      }
    },
    {
      decorations: (value) => value.decorations,
      provide: (extension) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(extension)?.atomicRanges ?? Decoration.none,
        ),
    },
  );
  const continuationTheme = EditorView.baseTheme({
    ".cm-table-continuation": {
      height: "0",
      minHeight: "0",
      lineHeight: "0",
      overflow: "hidden",
      padding: "0",
    },
    ".cm-table-continuation.cm-live-preview-quote-line-last": {
      height: "auto",
      minHeight: "0",
      lineHeight: "0",
      overflow: "hidden",
      paddingTop: "0 !important",
      paddingRight: "var(--space-quote-inline) !important",
      paddingBottom: "var(--space-quote-block) !important",
      paddingLeft: "var(--space-quote-inline) !important",
      borderRadius: "0 0 var(--radius-medium) var(--radius-medium)",
    },
    ".md-table-no-body thead tr:last-child > *": {
      borderBottom: "0",
    },
    ".md-table .md-math-inline": {
      display: "inline-block",
      overflowWrap: "normal",
    },
    ".md-table .md-math-block": {
      display: "block",
      maxWidth: "100%",
      overflowX: "auto",
      overflowY: "hidden",
    },
    ".md-table .md-math-block .katex-display": {
      margin: "0.1em 0",
    },
    ".md-table .md-math-error": {
      color: "var(--danger)",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, \"Noto Sans Mono\", Consolas, monospace",
      textDecoration: "underline wavy",
    },
  });
  return [plugin, continuationTheme];
};
