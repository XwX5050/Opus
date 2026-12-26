import {
  history,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { forceParsing } from "@codemirror/language";
import {
  Compartment,
  EditorState,
  Transaction,
  type Extension,
} from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../theme/app.css";
import { livePreviewExtension } from "./livePreview";
import { extractMarkdownTables } from "./markdownTable";
import {
  focusMarkdownTableCell,
  MarkdownTableWidget,
  revealTablePassage,
  runTableCellClipboardCommand,
  tableSelectionForMenu,
  type TableWidgetsOptions,
  tableWidgetsExtension,
} from "./tableWidgets";
import { loadMathRenderer } from "./mathRender";

// Exercise the synchronous, already-loaded path. Browser tests cover first use.
beforeAll(loadMathRenderer);

const views: EditorView[] = [];

const createView = (
  doc: string,
  editable = true,
  extraExtensions: Extension = [],
  maxRenderedCells?: number,
  options: Partial<TableWidgetsOptions> = {},
) => {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        markdown({ extensions: [GFM] }),
        history(),
        tableWidgetsExtension({ editable, maxRenderedCells, ...options }),
        extraExtensions,
      ],
    }),
  });
  views.push(view);
  // Synchronous cell assertions run before CodeMirror's idle parser. Finish
  // any work left over when the initial 20 ms parse budget was exhausted.
  expect(forceParsing(view, view.state.doc.length, 5_000)).toBe(true);
  return view;
};

const generatedTable = (
  columns: number,
  bodyRows: number,
  prefix = "cell",
) => {
  const row = (label: string) =>
    `| ${Array.from({ length: columns }, (_, index) => `${label}-${index}`).join(" | ")} |`;
  return [
    row(`${prefix}-header`),
    `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`,
    ...Array.from({ length: bodyRows }, (_, index) =>
      row(`${prefix}-row-${index}`)
    ),
  ].join("\n");
};

const atomicRanges = (view: EditorView) => {
  const ranges: { from: number; to: number }[] = [];
  for (const provider of view.state.facet(EditorView.atomicRanges)) {
    provider(view).between(0, view.state.doc.length, (from, to) => {
      ranges.push({ from, to });
    });
  }
  return ranges;
};

const tableCell = (view: EditorView, index: number) => {
  const cell = view.dom.querySelector<HTMLElement>(
    `[data-cell-index="${index}"]`,
  );
  if (!cell) throw new Error(`Missing table cell ${index}`);
  return cell;
};

const dispatchInput = (cell: HTMLElement) => {
  cell.dispatchEvent(new InputEvent("input", {
    bubbles: true,
    inputType: "insertText",
  }));
};

const selectCellContents = (cell: HTMLElement, collapseToEnd = false) => {
  const selection = document.getSelection()!;
  const range = document.createRange();
  range.selectNodeContents(cell);
  if (collapseToEnd) range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
};

const dispatchPaste = (
  cell: HTMLElement,
  plainText: string,
  html: string,
) => {
  const event = new Event("paste", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => {
        if (type === "text/plain") return plainText;
        if (type === "text/html") return html;
        return "";
      },
    },
  });
  cell.dispatchEvent(event);
  return event;
};

const dispatchKeyDown = (
  cell: HTMLElement,
  key: string,
  init: KeyboardEventInit = {},
) => {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    ...init,
  });
  cell.dispatchEvent(event);
  return event;
};

const flushQueuedFocus = async () => {
  await Promise.resolve();
};

afterEach(() => {
  while (views.length) views.pop()?.destroy();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("tableWidgetsExtension", () => {
  it("renders a valid GFM table semantically without changing its Markdown", () => {
    const doc = [
      "| A | B |",
      "| :--- | ---: |",
      "| one | two |",
    ].join("\n");
    const view = createView(doc);
    const table = view.dom.querySelector<HTMLTableElement>("table.md-table");

    expect(table).not.toBeNull();
    expect(table?.parentElement).toHaveClass("md-table-scroll");
    expect(table).toHaveAttribute("role", "grid");
    expect(table).toHaveAttribute("aria-label", "Markdown 表格");
    expect(table?.querySelectorAll("thead tr")).toHaveLength(1);
    expect(table?.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(table?.querySelectorAll("th")).toHaveLength(2);
    expect(table?.querySelectorAll("td")).toHaveLength(2);
    expect(table?.querySelector("th")?.dataset.alignment).toBe("left");
    expect(table?.querySelector("th:last-child")?.getAttribute("data-alignment"))
      .toBe("right");
    expect(view.contentDOM.textContent).not.toContain("---");
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("places an accessible horizontal slider below the table scroller", () => {
    const view = createView(["| A | B |", "| --- | --- |", "| one | two |"].join("\n"));
    const frame = view.dom.querySelector<HTMLElement>(".md-table-frame");
    const scroll = view.dom.querySelector<HTMLElement>(".md-table-scroll");
    const slider = frame?.querySelector<HTMLInputElement>(
      "input.md-table-horizontal-slider",
    );

    expect(frame).not.toBeNull();
    expect(frame?.firstElementChild).toBe(scroll);
    expect(slider?.previousElementSibling).toBe(scroll);
    expect(slider).toHaveAttribute("type", "range");
    expect(slider).toHaveAttribute("aria-label", "横向滚动表格");
    expect(slider).toHaveAttribute("min", "0");
    expect(slider).toHaveAttribute("step", "1");
    expect(slider?.hidden).toBe(true);
  });

  it("reuses the scroller and slider when table content updates", () => {
    const doc = ["| A | B |", "| --- | --- |", "| one | two |"].join("\n");
    const view = createView(doc);
    const frame = view.dom.querySelector(".md-table-frame");
    const scroll = view.dom.querySelector(".md-table-scroll");
    const slider = view.dom.querySelector(".md-table-horizontal-slider");
    expect(frame).not.toBeNull();
    expect(scroll).not.toBeNull();
    expect(slider).not.toBeNull();

    view.dispatch({ changes: { from: doc.indexOf("one"), to: doc.indexOf("one") + 3, insert: "updated" } });

    expect(view.dom.querySelector(".md-table-frame")).toBe(frame);
    expect(view.dom.querySelector(".md-table-scroll")).toBe(scroll);
    expect(view.dom.querySelector(".md-table-horizontal-slider")).toBe(slider);
    expect(view.state.doc.toString()).toContain("updated");
  });

  it("renders header and body text with stable semantic cell indices", () => {
    const view = createView([
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | First |",
      "| Lin | Second |",
    ].join("\n"));
    const cells = [...view.dom.querySelectorAll<HTMLElement>("th, td")];

    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Name",
      "Note",
      "Ada",
      "First",
      "Lin",
      "Second",
    ]);
    expect(cells.map((cell) => cell.dataset.cellIndex)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
    expect(
      [...view.dom.querySelectorAll("th")]
        .map((cell) => cell.getAttribute("role")),
    ).toEqual(["columnheader", "columnheader"]);
    expect(
      [...view.dom.querySelectorAll("td")]
        .map((cell) => cell.getAttribute("role")),
    ).toEqual(["gridcell", "gridcell", "gridcell", "gridcell"]);
    expect(cells.every((cell) => cell.contentEditable === "true")).toBe(true);
    expect(cells.every((cell) => cell.spellcheck)).toBe(true);
    expect(cells.every((cell) => cell.tabIndex === 0)).toBe(true);
    expect(new Set(cells.map((cell) => cell.dataset.tableFrom))).toEqual(
      new Set(["0"]),
    );
  });

  it("preserves empty cells and decodes escaped pipes as text", () => {
    const doc = [
      "|  | B |",
      "| --- | --- |",
      String.raw`| A\|B |  |`,
    ].join("\n");
    const view = createView(doc);

    expect(
      [...view.dom.querySelectorAll<HTMLElement>("th, td")]
        .map((cell) => cell.textContent),
    ).toEqual(["", "B", "A|B", ""]);
  });

  it("renders a table without outer pipes", () => {
    const view = createView([
      "A | B",
      "--- | ---",
      "one | two",
    ].join("\n"));

    expect(view.dom.querySelectorAll("table.md-table")).toHaveLength(1);
    expect(view.dom.querySelector("thead")?.textContent).toBe("AB");
    expect(view.dom.querySelector("tbody")?.textContent).toBe("onetwo");
  });

  it("exposes default, left, center, and right alignment on every row", () => {
    const view = createView([
      "| Default | Left | Center | Right |",
      "| --- | :--- | :---: | ---: |",
      "| d | l | c | r |",
    ].join("\n"));

    expect(
      [...view.dom.querySelectorAll<HTMLElement>("th")]
        .map((cell) => cell.dataset.alignment),
    ).toEqual(["default", "left", "center", "right"]);
    expect(
      [...view.dom.querySelectorAll<HTMLElement>("td")]
        .map((cell) => cell.dataset.alignment),
    ).toEqual(["default", "left", "center", "right"]);
  });

  it("makes the complete raw table a single atomic range", () => {
    const doc = ["| A |", "| --- |", "| one |"].join("\n");
    const view = createView(doc);

    expect(atomicRanges(view)).toEqual([{ from: 0, to: doc.length }]);
  });

  it("leaves invalid or incomplete table syntax as raw source", () => {
    const doc = ["A | B", "not a delimiter", "one | two"].join("\n");
    const view = createView(doc);

    expect(view.dom.querySelector("table.md-table")).toBeNull();
    expect(view.contentDOM.textContent).toContain("not a delimiter");
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("renders a table whose cell count is exactly the configured limit", () => {
    const doc = generatedTable(4, 2);
    const view = createView(doc, true, [], 12);

    expect(view.dom.querySelectorAll("table.md-table")).toHaveLength(1);
    expect(view.dom.querySelectorAll(".md-table th, .md-table td"))
      .toHaveLength(12);
    expect(atomicRanges(view)).toEqual([{ from: 0, to: doc.length }]);
  });

  it.each([11, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "leaves an over-budget table as non-atomic raw source for limit %s",
    (maxRenderedCells) => {
      const doc = generatedTable(4, 2);
      const view = createView(doc, true, [], maxRenderedCells);

      expect(view.dom.querySelector("table.md-table")).toBeNull();
      expect(view.contentDOM.textContent).toContain("cell-header-0");
      expect(view.contentDOM.textContent).toContain("---");
      expect(atomicRanges(view)).toEqual([]);
      expect(view.state.doc.toString()).toBe(doc);
    },
  );

  it("renders an in-budget table while leaving a later oversized table raw", () => {
    const small = generatedTable(2, 1, "small");
    const huge = generatedTable(5, 4, "huge");
    const doc = `${small}\n\noutside\n\n${huge}`;
    const view = createView(doc, true, [], 4);

    expect(view.dom.querySelectorAll("table.md-table")).toHaveLength(1);
    expect(view.dom.querySelectorAll(".md-table th, .md-table td"))
      .toHaveLength(4);
    expect(view.dom.querySelector("table.md-table")?.textContent)
      .toContain("small-row-0-1");
    expect(view.contentDOM.textContent).toContain("huge-header-0");
    expect(view.contentDOM.textContent).toContain("outside");
    expect(atomicRanges(view)).toEqual([{ from: 0, to: small.length }]);
  });

  it("keeps an edited pressure-sized table raw while extraction stays bounded", () => {
    const doc = generatedTable(2, 10_001, "pressure");
    const view = createView(doc, true, [], 1_000);
    const editFrom = view.state.doc.toString().indexOf("pressure-row-9000-0");

    expect(view.dom.querySelector("table.md-table")).toBeNull();
    expect(atomicRanges(view)).toEqual([]);
    view.dispatch({
      changes: {
        from: editFrom,
        to: editFrom + "pressure".length,
        insert: "updated",
      },
    });

    const diagnostics = {
      materializedRows: 0,
      materializedCells: 0,
      skippedForCellLimit: 0,
    };
    expect(view.dom.querySelector("table.md-table")).toBeNull();
    expect(atomicRanges(view)).toEqual([]);
    expect(extractMarkdownTables(view.state, undefined, {
      maxCells: 1_000,
      diagnostics,
    })).toEqual([]);
    expect(diagnostics).toEqual({
      materializedRows: 499,
      materializedCells: 1_000,
      skippedForCellLimit: 1,
    });
  });

  it("does not make read-only table cells editable or tabbable", () => {
    const view = createView(["A | B", "--- | ---", "one | two"].join("\n"), false);
    const cells = [...view.dom.querySelectorAll<HTMLElement>("th, td")];

    expect(cells).not.toHaveLength(0);
    expect(cells.every((cell) => !cell.hasAttribute("contenteditable"))).toBe(true);
    expect(cells.every((cell) => !cell.hasAttribute("spellcheck"))).toBe(true);
    expect(cells.every((cell) => cell.tabIndex === -1)).toBe(true);
    expect(view.dom.querySelector("table")?.hasAttribute("role")).toBe(false);
    expect(view.dom.querySelector("table")).toHaveAttribute(
      "aria-label",
      "Markdown 表格",
    );
    expect(cells.every((cell) => !cell.hasAttribute("role"))).toBe(true);
  });

  it("isolates table cells behind an explicit non-editable widget root", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const editableView = createView(doc, true);
    const staticView = createView(doc, false);

    for (const view of [editableView, staticView]) {
      const root = view.dom.querySelector<HTMLElement>(".md-table-scroll")!;
      expect(root).toHaveAttribute("contenteditable", "false");
      expect(root.contentEditable).toBe("false");
    }
    expect(tableCell(editableView, 2)).toHaveAttribute(
      "contenteditable",
      "true",
    );
    expect(tableCell(editableView, 2).contentEditable).toBe("true");
    expect(tableCell(staticView, 2)).not.toHaveAttribute("contenteditable");
  });

  it("renders multiple non-overlapping tables in source order", () => {
    const first = ["A | B", "--- | ---", "one | two"].join("\n");
    const second = ["C | D", "--- | ---", "three | four"].join("\n");
    const doc = `${first}\n\nbetween\n\n${second}`;
    const view = createView(doc);
    const tables = [...view.dom.querySelectorAll<HTMLTableElement>("table.md-table")];

    expect(tables).toHaveLength(2);
    expect(tables.map((table) => table.textContent)).toEqual([
      "ABonetwo",
      "CDthreefour",
    ]);
    expect(atomicRanges(view)).toEqual(expect.arrayContaining([
      { from: 0, to: first.length },
      { from: doc.indexOf(second), to: doc.length },
    ]));
  });

  it("coexists with live preview outside the table", () => {
    const doc = [
      "**before**",
      "",
      "| A | B |",
      "| --- | --- |",
      "| one | two |",
      "",
      "*after*",
    ].join("\n");

    expect(() => {
      const view = createView(doc, true, livePreviewExtension({
        revealSelection: false,
      }));
      expect(view.dom.querySelector("table.md-table")).not.toBeNull();
      expect(view.dom.querySelectorAll(".cm-live-preview-strong")).toHaveLength(1);
      expect(view.dom.querySelectorAll(".cm-live-preview-emphasis")).toHaveLength(1);
    }).not.toThrow();
  });

  it("preserves a blockquote shell around a nested table", () => {
    const view = createView([
      "> A | B",
      "> --- | ---",
      "> one | two",
    ].join("\n"), true, livePreviewExtension({ revealSelection: false }));
    const finalLine = view.dom.querySelector<HTMLElement>(
      ".cm-table-continuation.cm-live-preview-quote-line-last",
    );

    expect(view.dom.querySelector("table.md-table")).not.toBeNull();
    expect(finalLine).not.toBeNull();
    expect(finalLine).toHaveClass(
      "cm-table-continuation",
      "cm-live-preview-quote-line",
      "cm-live-preview-quote-line-last",
    );
    expect(getComputedStyle(finalLine!).lineHeight).toBe("0");
    expect(getComputedStyle(finalLine!).height).toBe("auto");
    expect(getComputedStyle(finalLine!).paddingBottom).toBe(
      "var(--space-quote-block)",
    );
    const quoteShellRule = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find((rule): rule is CSSStyleRule =>
        rule instanceof CSSStyleRule &&
        rule.selectorText.endsWith(
          ".cm-table-continuation.cm-live-preview-quote-line-last",
        ),
    );
    expect(quoteShellRule?.style.paddingBottom).toBe("var(--space-quote-block)");
  });

  it("renders a list-contained table without overlapping line decorations", () => {
    const view = createView([
      "- A | B",
      "  --- | ---",
      "  one | two",
    ].join("\n"), true, livePreviewExtension({ revealSelection: false }));
    const firstLine = view.dom.querySelector(".cm-line");

    expect(view.dom.querySelector("table.md-table")).not.toBeNull();
    expect(firstLine?.querySelector(".cm-live-preview-list-marker")).not.toBeNull();
    expect(firstLine?.querySelector(".md-table-scroll")).not.toBeNull();
    expect(view.dom.querySelectorAll(".cm-table-continuation")).toHaveLength(2);
  });

  it("collapses continuation source lines without cross-line replacements", () => {
    const view = createView([
      "| A | B |",
      "| --- | --- |",
      "| one | two |",
    ].join("\n"));
    const continuations = view.dom.querySelectorAll<HTMLElement>(
      ".cm-table-continuation",
    );

    expect(continuations).toHaveLength(2);
    expect(getComputedStyle(continuations[0]).height).toBe("0px");
    expect(getComputedStyle(continuations[0]).lineHeight).toBe("0");
  });

  it("refreshes after document changes", () => {
    const original = ["A | B", "--- | ---", "one | two"].join("\n");
    const updated = ["C | D", "--- | ---", "three | four"].join("\n");
    const view = createView(original);

    view.dispatch({
      changes: { from: 0, to: original.length, insert: updated },
    });

    expect(view.dom.querySelector("table.md-table")?.textContent)
      .toBe("CDthreefour");
    expect(view.state.doc.toString()).toBe(updated);
  });

  it("moves Tab from the header across the header-body boundary", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const first = tableCell(view, 0);
    const second = tableCell(view, 1);
    const firstBody = tableCell(view, 2);
    first.focus();

    const firstEvent = dispatchKeyDown(first, "Tab");
    expect(firstEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(second);

    const boundaryEvent = dispatchKeyDown(second, "Tab");
    expect(boundaryEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(firstBody);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("moves Shift+Tab backward and traps it on the first cell", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const first = tableCell(view, 0);
    const second = tableCell(view, 1);
    second.focus();

    const previousEvent = dispatchKeyDown(second, "Tab", { shiftKey: true });
    expect(previousEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    const trappedEvent = dispatchKeyDown(first, "Tab", { shiftKey: true });
    expect(trappedEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("appends one row from the final body cell and focuses its first cell", async () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const finalCell = tableCell(view, 3);
    finalCell.focus();

    const event = dispatchKeyDown(finalCell, "Tab");
    await flushQueuedFocus();

    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe(`${doc}\n|  |  |`);
    expect(tableCell(view, 4)).toBe(document.activeElement);
    expect(tableCell(view, 4).textContent).toBe("");
    expect(view.dom.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("appends the first body row from a header-only table", async () => {
    const doc = ["| A | B |", "| --- | --- |"].join("\n");
    const view = createView(doc);
    const finalHeader = tableCell(view, 1);
    finalHeader.focus();

    dispatchKeyDown(finalHeader, "Tab");
    await flushQueuedFocus();

    expect(view.state.doc.toString()).toBe(`${doc}\n|  |  |`);
    expect(view.dom.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(tableCell(view, 2)).toBe(document.activeElement);
  });

  it.each([
    {
      container: "blockquote",
      doc: ["> A | B", "> --- | ---", "> one | two"].join("\n"),
      appended: "\n> |  |  |",
    },
    {
      container: "list",
      doc: ["- A | B", "  --- | ---", "  one | two"].join("\n"),
      appended: "\n  |  |  |",
    },
  ])("appends and focuses a row inside a $container table", async ({
    doc,
    appended,
  }) => {
    const view = createView(doc);
    const originalTable = extractMarkdownTables(view.state)[0];
    const finalIndex = originalTable.header.length +
      originalTable.rows.flat().length - 1;

    dispatchKeyDown(tableCell(view, finalIndex), "Tab");
    await flushQueuedFocus();

    const [refreshedTable] = extractMarkdownTables(view.state);
    expect(view.state.doc.toString()).toBe(`${doc}${appended}`);
    expect(refreshedTable.from).toBe(originalTable.from);
    expect(refreshedTable.rows).toHaveLength(2);
    expect(tableCell(view, finalIndex + 1)).toBe(document.activeElement);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    expect(undo(view)).toBe(false);
  });

  it("inserts an appended row in one input.type transaction undone once", async () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const docTransactions: {
      readonly userEvent: string | undefined;
      readonly changeCount: number;
    }[] = [];
    const view = createView(doc, true, EditorView.updateListener.of((update) => {
      for (const transaction of update.transactions) {
        if (!transaction.docChanged) continue;
        let changeCount = 0;
        transaction.changes.iterChanges(() => {
          changeCount += 1;
        });
        docTransactions.push({
          userEvent: transaction.annotation(Transaction.userEvent),
          changeCount,
        });
      }
    }));

    dispatchKeyDown(tableCell(view, 3), "Tab");
    await flushQueuedFocus();

    expect(docTransactions).toEqual([{
      userEvent: "input.type",
      changeCount: 1,
    }]);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    expect(undo(view)).toBe(false);
  });

  it("keeps a final-cell edit separate from the appended-row history event", async () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const edited = ["A | B", "--- | ---", "one | changed"].join("\n");
    const appended = `${edited}\n|  |  |`;
    const view = createView(doc);
    const finalCell = tableCell(view, 3);
    finalCell.textContent = "changed";

    dispatchInput(finalCell);
    dispatchKeyDown(tableCell(view, 3), "Tab");
    await flushQueuedFocus();

    expect(view.state.doc.toString()).toBe(appended);
    expect(undoDepth(view.state)).toBe(2);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(edited);
    expect(undoDepth(view.state)).toBe(1);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    expect(undoDepth(view.state)).toBe(0);
    expect(redoDepth(view.state)).toBe(2);

    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(edited);
    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(appended);
    expect(redo(view)).toBe(false);
  });

  it("preserves surrounding Markdown and existing table spelling when appending", async () => {
    const tableSource = [
      "  Left\t |Right",
      "  :--- | ---:",
      "  old\t | keep  ",
    ].join("\n");
    const doc = `before **untouched**\n\n${tableSource}\n\nafter _untouched_`;
    const view = createView(doc);
    const originalTable = extractMarkdownTables(view.state)[0];
    const finalIndex = originalTable.header.length +
      originalTable.rows.flat().length - 1;

    dispatchKeyDown(tableCell(view, finalIndex), "Tab");
    await flushQueuedFocus();

    expect(view.state.doc.toString()).toBe(
      `before **untouched**\n\n${tableSource}\n  |  |  |\n\nafter _untouched_`,
    );
  });

  it("ignores modified Tab keydowns", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const finalCell = tableCell(view, 3);
    finalCell.focus();

    for (const modifiers of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
    ]) {
      const event = dispatchKeyDown(finalCell, "Tab", modifiers);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(finalCell);
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it("does not navigate or insert for read-only widget options or state", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const optionReadOnly = createView(doc, false);
    const stateReadOnly = createView(
      doc,
      true,
      EditorState.readOnly.of(true),
    );

    for (const view of [optionReadOnly, stateReadOnly]) {
      const event = dispatchKeyDown(tableCell(view, 3), "Tab");
      expect(event.defaultPrevented).toBe(false);
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it("rejects navigation from detached stale and tampered cells", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const staleView = createView(doc);
    const staleCell = tableCell(staleView, 3);
    const replacement = [
      "C | D | E",
      "--- | --- | ---",
      "three | four | five",
    ].join("\n");
    staleView.dispatch({
      changes: { from: 0, to: doc.length, insert: replacement },
    });
    const staleEvent = dispatchKeyDown(staleCell, "Tab");

    expect(staleEvent.defaultPrevented).toBe(false);
    expect(staleCell.isConnected).toBe(false);
    expect(staleView.state.doc.toString()).toBe(replacement);

    const tamperedView = createView(doc);
    const tamperedCell = tableCell(tamperedView, 1);
    tamperedCell.focus();
    tamperedCell.dataset.cellIndex = "2";
    const tamperedEvent = dispatchKeyDown(tamperedCell, "Tab");

    expect(tamperedEvent.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(tamperedCell);
    expect(tamperedView.state.doc.toString()).toBe(doc);
  });

  it("ignores Tab when the adjacent destination cell is tampered", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const origin = tableCell(view, 0);
    const destination = tableCell(view, 1);
    origin.focus();
    destination.dataset.cellIndex = "99";

    const event = dispatchKeyDown(origin, "Tab");

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(origin);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("ignores Tab while a cell composition is active", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const finalCell = tableCell(view, 3);
    finalCell.focus();
    finalCell.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
    }));

    const event = dispatchKeyDown(finalCell, "Tab", { isComposing: true });

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(finalCell);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("focuses CodeMirror at the table end on Escape without changing history", () => {
    const tableSource = ["A | B", "--- | ---", "one | two"].join("\n");
    const doc = `before\n\n${tableSource}\n\nafter`;
    const view = createView(doc);
    const table = extractMarkdownTables(view.state)[0];

    for (const index of [0, 3]) {
      const cell = tableCell(view, index);
      cell.focus();
      const event = dispatchKeyDown(cell, "Escape");

      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.state.selection.main.anchor).toBe(table.to);
      expect(view.state.doc.toString()).toBe(doc);
      expect(undo(view)).toBe(false);
    }
  });

  it("does not append another row for a repeated final-cell Tab", async () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const finalCell = tableCell(view, 3);

    const repeated = dispatchKeyDown(finalCell, "Tab", { repeat: true });
    await flushQueuedFocus();

    expect(repeated.defaultPrevented).toBe(false);
    expect(view.state.doc.toString()).toBe(doc);
    expect(view.dom.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("does not move queued focus into a replacement table at the same position", async () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const replacement = [
      "C | D",
      "--- | ---",
      "three | four",
      "five | six",
    ].join("\n");
    const view = createView(doc);
    const outside = document.createElement("button");
    document.body.append(outside);

    dispatchKeyDown(tableCell(view, 3), "Tab");
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: replacement,
      },
    });
    outside.focus();
    await flushQueuedFocus();

    expect(view.state.doc.toString()).toBe(replacement);
    expect(document.activeElement).toBe(outside);
  });

  it("edits only one body cell source range and preserves surrounding whitespace", () => {
    const doc = [
      "| Left | Right |",
      "| --- | --- |",
      "|  old \t| \tkeep  |",
    ].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);

    cell.textContent = "new|value";
    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(doc.replace(
      "old",
      String.raw`new\|value`,
    ));
  });

  it("inserts edited text into an empty zero-width cell", () => {
    const doc = ["| A | B |", "| --- | --- |", "|  | two |"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);

    cell.textContent = "one";
    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["| A | B |", "| --- | --- |", "|  one| two |"].join("\n"),
    );
  });

  it("records a direct cell edit as one undoable transaction", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);

    cell.textContent = "new";
    dispatchInput(cell);

    expect(view.state.doc.toString()).toContain("new | keep");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    expect(undo(view)).toBe(false);
  });

  it("rejects an event from a detached stale widget after an external change", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const staleCell = tableCell(view, 2);
    const replacement = [
      "C | D | E",
      "--- | --- | ---",
      "fresh | value | third",
    ].join("\n");

    view.dispatch({
      changes: { from: 0, to: doc.length, insert: replacement },
    });
    staleCell.textContent = "must-not-land";
    dispatchInput(staleCell);

    expect(staleCell.isConnected).toBe(false);
    expect(view.state.doc.toString()).toBe(replacement);
  });

  it("rejects a valid-looking cell index tampered onto another owned cell", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.dataset.cellIndex = "3";
    cell.textContent = "must-not-land";

    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(doc);
  });

  it("pastes text/plain as literal single-line text without creating elements", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    selectCellContents(cell);

    const event = dispatchPaste(
      cell,
      "<b>x|y</b>\r\nnext",
      "<img src=x onerror=alert(1)>",
    );

    expect(event.defaultPrevented).toBe(true);
    expect(cell.textContent).toBe("<b>x|y</b> next");
    expect(cell.querySelector("*")).toBeNull();
    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", String.raw`<b>x\|y</b> next | keep`].join("\n"),
    );
  });

  it("commits Chinese composition exactly once at compositionend", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    let docChanges = 0;
    const view = createView(doc, true, EditorView.updateListener.of((update) => {
      if (update.docChanged) docChanges += 1;
    }));
    const cell = tableCell(view, 2);

    cell.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
    }));
    cell.textContent = "中";
    dispatchInput(cell);
    expect(view.state.doc.toString()).toBe(doc);

    cell.textContent = "中文";
    cell.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      data: "中文",
    }));

    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "中文 | keep"].join("\n"),
    );
    expect(tableCell(view, 2).textContent).toBe("中文");
    expect(docChanges).toBe(1);
  });

  it("preserves an active composition across an unrelated table edit", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    cell.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
    }));
    cell.textContent = "中";

    const keepFrom = view.state.doc.toString().indexOf("keep");
    view.dispatch({
      changes: {
        from: keepFrom,
        to: keepFrom + "keep".length,
        insert: "other",
      },
    });

    expect(tableCell(view, 2)).toBe(cell);
    expect(cell.textContent).toBe("中");
    cell.textContent = "中文";
    cell.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      data: "中文",
    }));
    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "中文 | other"].join("\n"),
    );
  });

  it("rejects a composition when the same source cell changed externally", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    cell.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
    }));
    cell.textContent = "候选";

    const oldFrom = view.state.doc.toString().indexOf("old");
    view.dispatch({
      changes: {
        from: oldFrom,
        to: oldFrom + "old".length,
        insert: "external",
      },
    });

    expect(tableCell(view, 2)).toBe(cell);
    expect(cell.textContent).toBe("候选");
    cell.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      data: "候选",
    }));

    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "external | keep"].join("\n"),
    );
    expect(cell.textContent).toBe("external");
  });

  it("normalizes a fallback DOM newline without leaving a multiline cell", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    cell.textContent = "new\nline";
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.setStart(cell.firstChild!, "new\nline".length);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "new line | keep"].join("\n"),
    );
    expect(cell.textContent).toBe("new line");
    expect(cell.textContent).not.toContain("\n");
    expect(selection.anchorOffset).toBe("new line".length);
  });

  it("normalizes a visual BR to one plain-text space", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.replaceChildren(
      document.createTextNode("new"),
      document.createElement("br"),
      document.createTextNode("line"),
    );

    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "new line | keep"].join("\n"),
    );
    expect(cell.childNodes).toHaveLength(1);
    expect(cell.firstChild).toBeInstanceOf(Text);
    expect(cell.textContent).toBe("new line");
  });

  it("normalizes a lone visual BR from native deletion to an empty table cell", () => {
    const doc = ["| A | B |", "| --- | --- |", "| old | keep |"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.replaceChildren(document.createElement("br"));

    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["| A | B |", "| --- | --- |", "|  | keep |"].join("\n"),
    );
    expect(cell.textContent).toBe("");
  });

  it("preserves outerless table boundaries when native deletion empties an edge cell", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const firstCellView = createView(doc);
    const lastCellView = createView(doc);

    const firstCell = tableCell(firstCellView, 2);
    firstCell.replaceChildren(document.createElement("br"));
    dispatchInput(firstCell);

    expect(firstCellView.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "|  | keep"].join("\n"),
    );
    expect(firstCellView.dom.querySelectorAll("table.md-table")).toHaveLength(1);
    expect(tableCell(firstCellView, 2).textContent).toBe("");
    expect(tableCell(firstCellView, 3).textContent).toBe("keep");

    const lastCell = tableCell(lastCellView, 3);
    lastCell.replaceChildren(document.createElement("br"));
    dispatchInput(lastCell);

    expect(lastCellView.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "old |  |"].join("\n"),
    );
    expect(lastCellView.dom.querySelectorAll("table.md-table")).toHaveLength(1);
    expect(tableCell(lastCellView, 2).textContent).toBe("old");
    expect(tableCell(lastCellView, 3).textContent).toBe("");
  });

  it("preserves a space boundary around block children", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    const block = document.createElement("div");
    block.textContent = "line";
    cell.replaceChildren(document.createTextNode("new"), block);

    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "new line | keep"].join("\n"),
    );
    expect(cell.childNodes).toHaveLength(1);
    expect(cell.textContent).toBe("new line");
  });

  it("keeps the active cell node, focus, and caret after committing", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    cell.textContent = "new";
    const text = cell.firstChild!;
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    dispatchInput(cell);

    expect(tableCell(view, 2)).toBe(cell);
    expect(document.activeElement).toBe(cell);
    expect(selection.anchorNode).toBe(text);
    expect(selection.anchorOffset).toBe(2);
  });

  it("turns beforeinput line breaks into a single committed space", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.setStart(cell.firstChild!, 1);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    const event = new InputEvent("beforeinput", {
      bubbles: true,
      cancelable: true,
      inputType: "insertParagraph",
    });

    cell.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(cell.textContent).toBe("o ld");
    expect(view.state.doc.toString()).toBe(
      ["A | B", "--- | ---", "o ld | keep"].join("\n"),
    );
  });

  it("never mutates when the widget option or editor state is read-only", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const optionReadOnly = createView(doc, false);
    const stateReadOnly = createView(doc, true, EditorState.readOnly.of(true));

    for (const view of [optionReadOnly, stateReadOnly]) {
      const cell = tableCell(view, 2);
      cell.textContent = "new";
      dispatchInput(cell);
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it("removes editability when the editor becomes read-only dynamically", () => {
    const doc = ["A | B", "--- | ---", "old | keep"].join("\n");
    const readOnly = new Compartment();
    const view = createView(
      doc,
      true,
      readOnly.of([]),
    );

    expect(view.state.readOnly).toBe(false);
    expect(tableCell(view, 2).contentEditable).toBe("true");
    view.dispatch({
      effects: readOnly.reconfigure(EditorState.readOnly.of(true)),
    });

    const cell = tableCell(view, 2);
    const root = view.dom.querySelector<HTMLElement>(".md-table-scroll")!;
    expect(root).toHaveAttribute("contenteditable", "false");
    expect(root.contentEditable).toBe("false");
    expect(cell).toHaveAttribute("contenteditable", "false");
    expect(cell.contentEditable).toBe("false");
    expect(cell.isContentEditable).not.toBe(true);
    expect(cell).not.toHaveAttribute("role");
    expect(cell.tabIndex).toBe(-1);
    expect(view.dom.querySelector("table")).not.toHaveAttribute("role");

    cell.textContent = "must-not-land";
    dispatchInput(cell);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("requests editing from a static table cell without changing Markdown", () => {
    const doc = ["| Name | Note |", "| --- | --- |", "| Ada | old |"].join("\n");
    const onRequestEdit = vi.fn();
    const view = createView(doc, false, [], undefined, { onRequestEdit });
    const cell = tableCell(view, 3);
    const historyBefore = undoDepth(view.state);

    cell.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      button: 0,
      clientX: 140,
      clientY: 220,
    }));

    expect(onRequestEdit).toHaveBeenCalledOnce();
    expect(onRequestEdit).toHaveBeenCalledWith({
      tableFrom: doc.indexOf("| Name"),
      expectedSource: doc,
      cellIndex: 3,
      clientX: 140,
      clientY: 220,
    });
    cell.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      button: 2,
    }));
    expect(onRequestEdit).toHaveBeenCalledOnce();
    expect(view.state.doc.toString()).toBe(doc);
    expect(undoDepth(view.state)).toBe(historyBefore);
  });

  it("keeps a dragged reading-mode cell selection available for the context menu", () => {
    const doc = "| Name | Note |\n| --- | --- |\n| [Wind atlas](private.md) | old |";
    const onRequestEdit = vi.fn();
    const view = createView(doc, false, [], undefined, { onRequestEdit });
    const cell = tableCell(view, 2);
    selectCellContents(cell);
    cell.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(onRequestEdit).not.toHaveBeenCalled();
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
    expect(document.getSelection()?.toString()).toBe("Wind atlas");
    selectCellContents(cell, true);
    cell.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
    expect(onRequestEdit).toHaveBeenCalledOnce();
  });

  it("does not request editing from a static table without an owner callback", () => {
    const view = createView(
      ["| Name | Note |", "| --- | --- |", "| Ada | old |"].join("\n"),
      false,
    );
    const cell = tableCell(view, 3);

    cell.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      button: 0,
    }));

    expect(document.activeElement).not.toBe(cell);
  });

  it("focuses only a current requested table cell without changing Markdown", () => {
    const doc = ["| Name | Note |", "| --- | --- |", "| Ada | old |"].join("\n");
    const tables = new Compartment();
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [GFM] }),
          history(),
          tables.of(tableWidgetsExtension({ editable: false })),
        ],
      }),
    });
    views.push(view);
    const request = {
      tableFrom: doc.indexOf("| Name"),
      expectedSource: doc,
      cellIndex: 3,
      clientX: 140,
      clientY: 220,
    };
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    const historyBefore = undoDepth(view.state);

    view.dispatch({
      effects: tables.reconfigure(tableWidgetsExtension({ editable: true })),
    });

    expect(focusMarkdownTableCell(view, request)).toBe(true);
    expect(document.activeElement).toBe(tableCell(view, 3));
    expect(document.getSelection()?.getRangeAt(0).startContainer)
      .toBe(tableCell(view, 3));
    expect(document.getSelection()?.getRangeAt(0).startOffset).toBe(
      tableCell(view, 3).childNodes.length,
    );
    expect(view.state.doc.toString()).toBe(doc);
    expect(undoDepth(view.state)).toBe(historyBefore);

    outside.focus();
    expect(focusMarkdownTableCell(view, { ...request, tableFrom: 1 })).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(focusMarkdownTableCell(view, { ...request, cellIndex: 99 })).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(view.state.doc.toString()).toBe(doc);
    expect(undoDepth(view.state)).toBe(historyBefore);
    outside.remove();
  });

  it("rejects a request when a different table replaces its source at the same position", () => {
    const original = ["| Name | Note |", "| --- | --- |", "| Ada | old |"].join("\n");
    const replacement = ["| Name | Note |", "| --- | --- |", "| Grace | new |"].join("\n");
    const onRequestEdit = vi.fn();
    const tables = new Compartment();
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: original,
        extensions: [
          markdown({ extensions: [GFM] }),
          history(),
          tables.of(tableWidgetsExtension({ editable: false, onRequestEdit })),
        ],
      }),
    });
    views.push(view);
    const cell = tableCell(view, 3);
    cell.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      button: 0,
      clientX: 140,
      clientY: 220,
    }));
    const request = {
      ...onRequestEdit.mock.calls[0][0],
      expectedSource: original,
    };
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    const historyBefore = undoDepth(view.state);

    view.dispatch({
      changes: { from: 0, to: original.length, insert: replacement },
      annotations: Transaction.addToHistory.of(false),
    });
    view.dispatch({
      effects: tables.reconfigure(tableWidgetsExtension({ editable: true })),
    });

    expect(focusMarkdownTableCell(view, request)).toBe(false);
    expect(document.activeElement).toBe(outside);
    expect(view.state.doc.toString()).toBe(replacement);
    expect(undoDepth(view.state)).toBe(historyBefore);
    outside.remove();
  });

  it("does not rebuild a table widget for selection-only updates", () => {
    const doc = ["A | B", "--- | ---", "one | two"].join("\n");
    const view = createView(doc);
    const provider = view.state.facet(EditorView.atomicRanges)[0];
    const originalAtomicRanges = provider(view);

    view.dispatch({ selection: { anchor: doc.length } });

    expect(provider(view)).toBe(originalAtomicRanges);
  });

  it("removes the inner header border when the table has no body rows", () => {
    const view = createView(["A | B", "--- | ---"].join("\n"));
    const table = view.dom.querySelector<HTMLTableElement>("table.md-table");
    const header = table?.querySelector<HTMLElement>("th");

    expect(table).toHaveClass("md-table-no-body");
    expect(table?.querySelectorAll("tbody tr")).toHaveLength(0);
    expect(getComputedStyle(header!).borderBottomWidth).toBe("0px");
  });
});

describe("inline Markdown rendering in table cells", () => {
  const formatDoc = (left: string, right = "keep") =>
    ["| A | B |", "| --- | --- |", `| ${left} | ${right} |`].join("\n");

  it("does not accumulate another table stylesheet when tabs remount", () => {
    const countRules = () => [...document.styleSheets].flatMap((sheet) =>
      [...sheet.cssRules].filter((rule) => rule.cssText.includes(".cm-table-continuation")),
    ).length;
    createView(formatDoc("first"));
    const first = countRules();
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) createView(formatDoc(String(i)));
    expect(countRules()).toBe(first);
  });

  it("renders **strong** cells with the strong style and no visible asterisks", () => {
    const view = createView(formatDoc("**x**"));
    const cell = tableCell(view, 2);

    const strong = cell.querySelector(".cm-live-preview-strong");
    expect(strong).not.toBeNull();
    expect(strong?.textContent).toBe("x");
    expect(cell.textContent).toBe("x");
    expect(cell.textContent).not.toContain("*");
  });

  it("renders ==highlight== cells with the highlight style", () => {
    const view = createView(formatDoc("==x=="));
    const cell = tableCell(view, 2);

    const highlight = cell.querySelector(".cm-live-preview-highlight");
    expect(highlight).not.toBeNull();
    expect(highlight?.textContent).toBe("x");
    expect(cell.textContent).toBe("x");
    expect(cell.textContent).not.toContain("=");
  });

  it("renders `code` cells with the inline-code style and literal contents", () => {
    const view = createView(formatDoc("`x`"));
    const cell = tableCell(view, 2);

    const code = cell.querySelector(".cm-live-preview-inline-code");
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe("x");
    expect(cell.textContent).toBe("x");
    expect(cell.textContent).not.toContain("`");
  });

  it("treats code contents as literal, winning over other markers", () => {
    const view = createView(formatDoc("`**y**`"));
    const cell = tableCell(view, 2);

    const code = cell.querySelector(".cm-live-preview-inline-code");
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe("**y**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();
  });

  it("matches multi-backtick code spans so inner backticks stay literal", () => {
    const view = createView(formatDoc("``a`b``"));
    const cell = tableCell(view, 2);

    const code = cell.querySelector(".cm-live-preview-inline-code");
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe("a`b");
  });

  it("keeps unclosed markers literal", () => {
    const view = createView(formatDoc("**x", "y=="));
    const cells = [...view.dom.querySelectorAll("td")];

    expect(cells[0].textContent).toBe("**x");
    expect(cells[0].querySelector("span")).toBeNull();
    expect(cells[1].textContent).toBe("y==");
    expect(cells[1].querySelector("span")).toBeNull();
  });

  it("keeps escaped markers literal like the editor's live preview", () => {
    const escaped = String.raw`\*\*x\*\*`;
    const view = createView(formatDoc(escaped));
    const cell = tableCell(view, 2);

    expect(cell.textContent).toBe("**x**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();
    cell.focus();
    expect(cell.textContent).toBe(escaped);
    expect(view.state.doc.toString()).toBe(formatDoc(escaped));
  });

  it("renders italic, underscore, strikethrough and nested labeled links using Markdown precedence", () => {
    const left = "*italics* __bold__ ~~old~~";
    const right = "[**label** $x$](https://example.org) [12]";
    const view = createView(formatDoc(left, right));
    const cell = tableCell(view, 2);
    expect(cell.textContent).toBe("italics bold old");
    expect(cell.querySelector(".cm-live-preview-emphasis")?.textContent).toBe("italics");
    expect(cell.querySelector(".cm-live-preview-strikethrough")?.textContent).toBe("old");
    const other = tableCell(view, 3);
    expect(other.querySelector(".cm-live-preview-link .cm-live-preview-strong")?.textContent).toBe("label");
    expect(other.querySelector(".cm-live-preview-link .katex")).not.toBeNull();
    expect(other.textContent).not.toContain("example.org");
    expect(other.textContent).toContain("[12]");
    other.focus();
    expect(other.textContent).toBe(right);
    expect(view.state.doc.toString()).toBe(formatDoc(left, right));
  });

  it("does not interpret HTML or math in link destinations as executable cell content", () => {
    const view = createView(formatDoc(
      "[text](https://example.org/$x$)", "<img src=x onerror=alert(1)>",
    ));
    expect(tableCell(view, 2).textContent).toBe("text");
    expect(tableCell(view, 2).querySelector(".md-math")).toBeNull();
    expect(tableCell(view, 3).querySelector("img")).toBeNull();
    expect(tableCell(view, 3).textContent).toContain("<img");
  });

  it("leaves plain cells as a single text node", () => {
    const view = createView(formatDoc("plain"));
    const cell = tableCell(view, 2);

    expect(cell.textContent).toBe("plain");
    expect(cell.childNodes).toHaveLength(1);
    expect(cell.firstChild).toBeInstanceOf(Text);
    expect(cell.querySelector("span")).toBeNull();
  });

  it("renders mixed formatting in one cell", () => {
    const view = createView(formatDoc("a **b** ==c=="));
    const cell = tableCell(view, 2);

    expect(cell.textContent).toBe("a b c");
    expect(cell.querySelector(".cm-live-preview-strong")?.textContent).toBe("b");
    expect(cell.querySelector(".cm-live-preview-highlight")?.textContent)
      .toBe("c");
  });

  it("renders strong inside highlight as a nested span", () => {
    const view = createView(formatDoc("==**a**=="));
    const cell = tableCell(view, 2);

    const highlight = cell.querySelector(".cm-live-preview-highlight");
    expect(highlight).not.toBeNull();
    expect(highlight?.querySelector(".cm-live-preview-strong")?.textContent)
      .toBe("a");
  });

  it("renders formatted cells in a read-only widget", () => {
    const view = createView(formatDoc("**x**"), false);
    const cell = tableCell(view, 2);

    expect(cell.querySelector(".cm-live-preview-strong")?.textContent)
      .toBe("x");
  });

  it("renders inline markers again after the table is refreshed", () => {
    const doc = formatDoc("old");
    const view = createView(doc);
    const oldFrom = view.state.doc.toString().indexOf("old");

    view.dispatch({
      changes: {
        from: oldFrom,
        to: oldFrom + "old".length,
        insert: "**z**",
      },
    });

    const cell = tableCell(view, 2);
    expect(cell.textContent).toBe("z");
    expect(cell.querySelector(".cm-live-preview-strong")?.textContent).toBe("z");
  });

  it("shows raw source text when a rendered cell enters edit mode", () => {
    const view = createView(formatDoc("**x**"));
    const cell = tableCell(view, 2);
    cell.focus();

    expect(document.activeElement).toBe(cell);
    expect(cell.textContent).toBe("**x**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();
  });

  it("keeps a focused cell raw across updates while its source is unchanged", () => {
    const doc = formatDoc("**x**");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();

    const keepFrom = view.state.doc.toString().indexOf("keep");
    view.dispatch({
      changes: {
        from: keepFrom,
        to: keepFrom + "keep".length,
        insert: "other",
      },
    });

    expect(tableCell(view, 2)).toBe(cell);
    expect(cell.textContent).toBe("**x**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();
  });

  it("commits raw source edited in a formatted cell without touching markers", () => {
    const view = createView(formatDoc("**x**"));
    const cell = tableCell(view, 2);
    cell.focus();
    cell.textContent = "**y**";
    dispatchInput(cell);

    expect(view.state.doc.toString()).toBe(
      ["| A | B |", "| --- | --- |", "| **y** | keep |"].join("\n"),
    );
  });

  it("restores formatted rendering when a focused cell blurs outside the table", () => {
    const view = createView(formatDoc("**x**"));
    const cell = tableCell(view, 2);
    const outside = document.createElement("button");
    document.body.append(outside);

    cell.focus();
    expect(document.activeElement).toBe(cell);
    expect(cell.textContent).toBe("**x**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();

    outside.focus();

    expect(document.activeElement).toBe(outside);
    expect(cell.querySelector(".cm-live-preview-strong")?.textContent).toBe("x");
    expect(cell.textContent).toBe("x");
    expect(cell.textContent).not.toContain("*");
  });

  it("restores the blurred cell while the newly focused cell stays raw", () => {
    const view = createView(formatDoc("**x**", "==y=="));
    const first = tableCell(view, 2);
    const second = tableCell(view, 3);

    first.focus();
    expect(first.textContent).toBe("**x**");

    second.focus();

    expect(document.activeElement).toBe(second);
    expect(first.querySelector(".cm-live-preview-strong")?.textContent).toBe("x");
    expect(first.textContent).not.toContain("*");
    expect(second.textContent).toBe("==y==");
    expect(second.querySelector(".cm-live-preview-highlight")).toBeNull();
  });

  it("restores formatting on blur without committing or touching the document", () => {
    const doc = formatDoc("**x**");
    let docChanges = 0;
    const view = createView(doc, true, EditorView.updateListener.of((update) => {
      if (update.docChanged) docChanges += 1;
    }));
    const cell = tableCell(view, 2);
    const outside = document.createElement("button");
    document.body.append(outside);
    cell.focus();
    const historyBefore = undoDepth(view.state);

    outside.focus();

    expect(docChanges).toBe(0);
    expect(undoDepth(view.state)).toBe(historyBefore);
    expect(view.state.doc.toString()).toBe(doc);
    expect(cell.querySelector(".cm-live-preview-strong")?.textContent).toBe("x");
  });

  it("shows committed edits formatted after blur", () => {
    const view = createView(formatDoc("**x**"));
    const cell = tableCell(view, 2);
    const outside = document.createElement("button");
    document.body.append(outside);
    cell.focus();
    cell.textContent = "**y**";
    dispatchInput(cell);
    expect(view.state.doc.toString()).toBe(
      ["| A | B |", "| --- | --- |", "| **y** | keep |"].join("\n"),
    );

    outside.focus();

    const refreshed = tableCell(view, 2);
    expect(refreshed.querySelector(".cm-live-preview-strong")?.textContent)
      .toBe("y");
    expect(refreshed.textContent).not.toContain("*");
    expect(refreshed.textContent).toBe("y");
    expect(view.state.doc.toString()).toBe(
      ["| A | B |", "| --- | --- |", "| **y** | keep |"].join("\n"),
    );
  });

  it("does not crash when the blurred cell's widget was torn down in between", () => {
    const doc = formatDoc("**x**");
    const replacement = ["| Q |", "| --- |", "| z |"].join("\n");
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();

    view.dispatch({
      changes: { from: 0, to: doc.length, insert: replacement },
    });

    expect(cell.isConnected).toBe(false);
    expect(() => {
      cell.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
    }).not.toThrow();
    expect(view.state.doc.toString()).toBe(replacement);
    expect(view.dom.querySelector("td")?.textContent).toBe("z");
  });

  it("renders inline, display, and paren LaTeX formulas inside table headers and cells", () => {
    const view = createView([
      "| $f(x)$ | \\(g(x)\\) |",
      "| --- | --- |",
      "| $E = mc^2$ | $$\\frac{a}{b}$$ |",
    ].join("\n"));

    expect(tableCell(view, 0).querySelector(".md-math-inline .katex")).not.toBeNull();
    expect(tableCell(view, 1).querySelector(".md-math-inline .katex")).not.toBeNull();
    expect(tableCell(view, 2).querySelector(".md-math-inline .katex")).not.toBeNull();
    expect(tableCell(view, 3).querySelector(".md-math-block .katex-display")).not.toBeNull();
    expect(view.dom.querySelectorAll(".md-math-error")).toHaveLength(0);
  });

  it("supports escaped pipes, bare CJK, adjacent CJK prose, and mhchem inside table math", () => {
    const view = createView([
      "| Case | Value |",
      "| --- | --- |",
      String.raw`| $P(A \| B)$ | 当$x>0$时 $面积 = \pi r^2$ 与 $\ce{H2O}$ |`,
    ].join("\n"));

    const left = tableCell(view, 2);
    const right = tableCell(view, 3);
    expect(left.querySelector(".md-math .katex")).not.toBeNull();
    expect(right.querySelectorAll(".md-math .katex")).toHaveLength(3);
    expect(right.textContent).toContain("当");
    expect(right.textContent).toContain("时");
    expect(view.dom.querySelectorAll(".md-math-error")).toHaveLength(0);
  });

  it("respects inline precedence and currency/escape boundaries in table cells", () => {
    const view = createView([
      "| Case | Result |",
      "| --- | --- |",
      String.raw`| \`$x$\` | **$x^2$** ==$a == b$== |`,
      String.raw`| $5 和 $10 | \$x\$ 与 \\$y^2$ |`,
    ].join("\n").replace(/\\`/g, "`"));

    const codeCell = tableCell(view, 2);
    const wrappedCell = tableCell(view, 3);
    const currencyCell = tableCell(view, 4);
    const escapedCell = tableCell(view, 5);

    expect(codeCell.querySelector(".cm-live-preview-inline-code")?.textContent).toBe("$x$");
    expect(codeCell.querySelector(".md-math")).toBeNull();

    expect(wrappedCell.querySelector(".cm-live-preview-strong .md-math .katex")).not.toBeNull();
    expect(wrappedCell.querySelector(".cm-live-preview-highlight .md-math .katex")).not.toBeNull();

    expect(currencyCell.querySelector(".md-math")).toBeNull();
    expect(currencyCell.textContent).toBe("$5 和 $10");

    expect(escapedCell.querySelectorAll(".md-math .katex")).toHaveLength(1);
    expect(escapedCell.textContent).toContain("$x$");
  });

  it("renders invalid table math with .md-math-error and blocks XSS payloads", () => {
    const view = createView(
      formatDoc(
        String.raw`$\notarealcommand$`,
        String.raw`$<img src=x onerror=alert(1)>$ $\href{javascript:alert(1)}{x}$`,
      ),
    );
    const errCell = tableCell(view, 2);
    const xssCell = tableCell(view, 3);

    expect(errCell.querySelector(".md-math-error")?.textContent).toBe(
      String.raw`\notarealcommand`,
    );
    expect(xssCell.querySelector("img")).toBeNull();
    expect(xssCell.querySelector("a")).toBeNull();
    expect(xssCell.querySelectorAll(".md-math .katex")).toHaveLength(2);
  });

  it("reveals raw LaTeX when focusing a table cell, commits edits, and re-renders on blur", () => {
    const doc = formatDoc("$E = mc^2$");
    const view = createView(doc);
    const outside = document.createElement("button");
    document.body.append(outside);
    const cell = tableCell(view, 2);

    expect(cell.querySelector(".md-math .katex")).not.toBeNull();

    cell.focus();
    expect(cell.querySelector(".md-math")).toBeNull();
    expect(cell.textContent).toBe("$E = mc^2$");

    cell.textContent = "$E = mc^2 + p^2c^2$";
    dispatchInput(cell);
    expect(view.state.doc.toString()).toBe(formatDoc("$E = mc^2 + p^2c^2$"));

    outside.focus();
    const updatedCell = tableCell(view, 2);
    expect(updatedCell.querySelector(".md-math .katex")).not.toBeNull();
  });

  it("requests editing when clicking directly on a rendered KaTeX child inside a read-only cell", () => {
    const doc = formatDoc("$E = mc^2$");
    const onRequestEdit = vi.fn();
    const view = createView(doc, false, [], undefined, { onRequestEdit });
    const katexSpan = tableCell(view, 2).querySelector(".katex");
    expect(katexSpan).not.toBeNull();

    katexSpan!.dispatchEvent(new MouseEvent("click", {
      bubbles: true,
      button: 0,
      clientX: 120,
      clientY: 200,
    }));

    expect(onRequestEdit).toHaveBeenCalledOnce();
    expect(onRequestEdit).toHaveBeenCalledWith({
      tableFrom: 0,
      expectedSource: doc,
      cellIndex: 2,
      clientX: 120,
      clientY: 200,
    });
  });

  it("pauses table math when renderMath is false and restores it when switched back to true", () => {
    const doc = formatDoc("$E = mc^2$");
    const tables = new Compartment();
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          markdown({ extensions: [GFM] }),
          tables.of(tableWidgetsExtension({ editable: true, renderMath: false })),
        ],
      }),
    });
    views.push(view);

    expect(tableCell(view, 2).querySelector(".md-math")).toBeNull();
    expect(tableCell(view, 2).textContent).toBe("$E = mc^2$");

    view.dispatch({
      effects: tables.reconfigure(
        tableWidgetsExtension({ editable: true, renderMath: true }),
      ),
    });

    expect(tableCell(view, 2).querySelector(".md-math .katex")).not.toBeNull();
  });
});

describe("MarkdownTableWidget", () => {
  const tableFor = (doc: string) => {
    const state = EditorState.create({
      doc,
      extensions: [markdown({ extensions: [GFM] })],
    });
    return extractMarkdownTables(state)[0];
  };

  it("uses table position, exact source, and editability for equality", () => {
    const source = ["A | B", "--- | ---"].join("\n");
    const table = tableFor(source);
    const sameSourceElsewhere = tableFor(`\n${source}`);

    expect(new MarkdownTableWidget(table, true).eq(
      new MarkdownTableWidget(table, true),
    )).toBe(true);
    expect(new MarkdownTableWidget(table, true).eq(
      new MarkdownTableWidget(table, false),
    )).toBe(false);
    expect(new MarkdownTableWidget(table, true).eq(
      new MarkdownTableWidget(sameSourceElsewhere, true),
    )).toBe(false);
  });

  it("leaves slider keyboard and input events outside editor handling", () => {
    const widget = new MarkdownTableWidget(
      tableFor(["A | B", "--- | ---"].join("\n")),
      true,
    );
    const dom = widget.toDOM();
    const slider = dom.querySelector<HTMLInputElement>(
      ".md-table-horizontal-slider",
    );
    expect(slider).not.toBeNull();

    for (const event of [
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      new Event("input", { bubbles: true }),
    ]) {
      slider!.dispatchEvent(event);
      expect(widget.ignoreEvent(event)).toBe(true);
    }
  });

  it("destroys the horizontal-scroll observer with the widget", () => {
    const disconnect = vi.fn();
    class Observer {
      constructor(_callback: ResizeObserverCallback) {}
      observe = vi.fn();
      disconnect = disconnect;
      unobserve = vi.fn();
    }
    vi.stubGlobal("ResizeObserver", Observer);
    const widget = new MarkdownTableWidget(
      tableFor(["A | B", "--- | ---"].join("\n")),
      true,
    );
    const dom = widget.toDOM();

    widget.destroy(dom);

    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("leaves native pointer, mouse, and deletion-key events to editable table cells", () => {
    const table = tableFor(["A | B", "--- | ---"].join("\n"));
    const widget = new MarkdownTableWidget(table, true);

    expect(widget.ignoreEvent(new MouseEvent("mousedown"))).toBe(true);

    for (const type of [
      "pointerdown",
      "pointerup",
      "mouseup",
      "click",
    ]) {
      expect(widget.ignoreEvent(new Event(type))).toBe(true);
    }

    for (const key of ["Backspace", "Delete"]) {
      expect(widget.ignoreEvent(new KeyboardEvent("keydown", { key })))
        .toBe(true);
      expect(widget.ignoreEvent(new KeyboardEvent("keydown", {
        key,
        altKey: true,
      }))).toBe(true);
      expect(widget.ignoreEvent(new KeyboardEvent("keydown", {
        key,
        metaKey: true,
      }))).toBe(true);
    }

    // Clipboard events and cell select-all chords are owned by the native
    // cell: CodeMirror's editor-level handling must never claim them.
    for (const type of ["copy", "cut", "paste"]) {
      expect(widget.ignoreEvent(new Event(type))).toBe(true);
      expect(new MarkdownTableWidget(table, false).ignoreEvent(
        new Event(type),
      )).toBe(false);
      expect(new MarkdownTableWidget(table, true, true).ignoreEvent(
        new Event(type),
      )).toBe(false);
    }
    expect(widget.ignoreEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true }),
    )).toBe(true);
    expect(widget.ignoreEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true }),
    )).toBe(true);
    expect(widget.ignoreEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, shiftKey: true }),
    )).toBe(false);
    expect(new MarkdownTableWidget(table, true, true).ignoreEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true }),
    )).toBe(false);

    expect(new MarkdownTableWidget(table, false).ignoreEvent(
      new KeyboardEvent("keydown", { key: "Backspace" }),
    )).toBe(false);
    expect(new MarkdownTableWidget(table, true, true).ignoreEvent(
      new KeyboardEvent("keydown", { key: "Delete" }),
    )).toBe(false);

    expect(widget.ignoreEvent(new KeyboardEvent("keydown", { key: "Tab" })))
      .toBe(false);
    expect(widget.ignoreEvent(new InputEvent("input", {
      inputType: "insertText",
    }))).toBe(false);
  });

  it("returns false when compared with another WidgetType", () => {
    class OtherWidget extends WidgetType {
      toDOM() {
        return document.createElement("span");
      }
    }
    const table = tableFor(["A | B", "--- | ---"].join("\n"));

    expect(new MarkdownTableWidget(table, true).eq(new OtherWidget())).toBe(false);
  });

  it("inserts cell content as text rather than HTML", () => {
    const table = tableFor([
      "Value | Safe",
      "--- | ---",
      "<img src=x onerror=alert(1)> | ok",
    ].join("\n"));
    const dom = new MarkdownTableWidget(table, true).toDOM();

    expect(dom.querySelector("img")).toBeNull();
    expect(dom.querySelector("td")?.textContent)
      .toBe("<img src=x onerror=alert(1)>");
  });
});

const selectCellRange = (cell: HTMLElement, start: number, end: number) => {
  const text = cell.firstChild;
  if (!text || text.nodeType !== Node.TEXT_NODE) {
    throw new Error("Expected a plain-text cell");
  }
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, end);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
};

describe("tableSelectionForMenu", () => {
  const tableDoc = (left: string) => [
    "Before", "", "| Name | Note |", "| --- | --- |", "| " + left + " | keep |", "", "After",
  ].join("\n");

  it("prioritizes a cell caret or exact repeated selection over a stale document selection without mutating either", () => {
    const source = tableDoc("甲😀乙甲😀乙");
    const view = createView(source);
    view.dispatch({ selection: { anchor: 0, head: source.length } });
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);
    expect(tableSelectionForMenu(view)).toEqual({ hasText: false, editable: true });
    selectCellRange(cell, 5, 8);
    const state = view.state;
    const from = source.lastIndexOf("😀乙");
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true, editable: true, from, to: from + 3 });
    expect(view.state).toBe(state);
    expect(document.getSelection()?.toString()).toBe("😀乙");
    expect(document.activeElement).toBe(cell);
  });

  it("accounts for earlier pipe escapes without widening a selected pipe into its Markdown encoding", () => {
    const source = tableDoc("one\\|two\\|three");
    const view = createView(source);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 8, 13);
    const from = source.indexOf("three");
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true, editable: true, from, to: from + 5 });
    selectCellRange(cell, 3, 4);
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true, editable: true });
  });

  it("distinguishes a cross-cell selection from whole-document and foreign selections", () => {
    const view = createView(tableDoc("Ada"));
    const other = createView(tableDoc("Ada"));
    const range = document.createRange();
    range.setStart(tableCell(view, 2).firstChild!, 1);
    range.setEnd(tableCell(view, 3).firstChild!, 2);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
    expect(tableSelectionForMenu(other)).toBeNull();
    selectCellContents(view.contentDOM);
    expect(tableSelectionForMenu(view)).toBeNull();
    selection.removeAllRanges();
    expect(tableSelectionForMenu(view)).toBeNull();
  });

  it("only maps literal read-only text, keeping inline markup and link destinations out of selections", () => {
    const source = tableDoc("[Ada](https://example.test/private)");
    for (const view of [createView(source, false), createView(source, true, EditorState.readOnly.of(true))]) {
      selectCellContents(tableCell(view, 2));
      expect(document.getSelection()?.toString()).toBe("Ada");
      expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
      selectCellContents(tableCell(view, 3));
      const from = source.indexOf("keep");
      expect(tableSelectionForMenu(view)).toEqual({ hasText: true, from, to: from + 4 });
      selectCellContents(tableCell(view, 3), true);
      expect(tableSelectionForMenu(view)).toEqual({ hasText: false });
    }
  });

  it("does not trust uncommitted DOM, composing cells, or changed cell identity", () => {
    const source = tableDoc("Ada");
    const view = createView(source);
    const cell = tableCell(view, 2);
    cell.focus();
    cell.textContent = "pending";
    selectCellContents(cell);
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
    cell.textContent = "Ada";
    selectCellContents(cell);
    cell.dataset.cellIndex = "3";
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
    cell.dataset.cellIndex = "2";
    cell.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true });
    expect(view.state.doc.toString()).toBe(source);
    expect(undoDepth(view.state)).toBe(0);
  });
});

describe("revealTablePassage", () => {
  const source = [
    "Before", "", "| Name | Note |", "| --- | --- |",
    "| 甲😀乙\\|甲😀乙 | [Ada](hidden) |", "", "After",
  ].join("\n");
  const selectSource = (view: EditorView, text: string) => {
    const from = source.lastIndexOf(text);
    const to = from + text.length;
    view.dispatch({ selection: { anchor: from, head: to } });
    view.focus();
    return [from, to] as const;
  };

  it("restores the exact repeated text after measuring a scroll and leaves history alone", async () => {
    const view = createView(source);
    const [from, to] = selectSource(view, "😀乙");
    view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "center" }) });
    const state = view.state;
    const restored = await new Promise<boolean>(resolve => {
      view.requestMeasure({
        read: () => view.hasFocus,
        write: focused => resolve(focused && revealTablePassage(view, from, to)),
      });
    });
    expect(restored).toBe(true);
    expect(document.activeElement).toBe(tableCell(view, 2));
    expect(document.getSelection()?.toString()).toBe("😀乙");
    expect(tableSelectionForMenu(view)).toEqual({ hasText: true, editable: true, from, to });
    expect(view.state).toBe(state);
    expect(undoDepth(view.state)).toBe(0);
  });

  it("uses the editable source only after focusing a formatted cell", () => {
    const view = createView(source);
    const cell = tableCell(view, 3);
    expect(cell.textContent).toBe("Ada");
    expect(revealTablePassage(view, ...selectSource(view, "Ada"))).toBe(true);
    expect(document.activeElement).toBe(cell);
    expect(cell.textContent).toBe("[Ada](hidden)");
    expect(document.getSelection()?.toString()).toBe("Ada");
    expect(view.state.doc.toString()).toBe(source);
  });

  it("selects literal read-only text without editing or guessing hidden Markdown offsets", () => {
    const onRequestEdit = vi.fn();
    for (const view of [
      createView(source, false, [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ tabindex: "0" }),
      ], undefined, { onRequestEdit }),
      createView(source, true, EditorState.readOnly.of(true)),
    ]) {
      expect(revealTablePassage(view, ...selectSource(view, "😀乙"))).toBe(true);
      expect(document.getSelection()?.toString()).toBe("😀乙");
      expect(document.activeElement).not.toBe(tableCell(view, 2));
      expect(revealTablePassage(view, ...selectSource(view, "hidden"))).toBe(false);
      expect(tableCell(view, 3).textContent).toBe("Ada");
      expect(view.state.doc.toString()).toBe(source);
    }
    expect(onRequestEdit).not.toHaveBeenCalled();
  });

  it("leaves ordinary text, overlapping cells, partial escapes and superseded selections alone", () => {
    const view = createView(source);
    for (const text of ["Before", "乙 | [Ada", "\\|", "|甲", "---"]) {
      const range = selectSource(view, text);
      expect(revealTablePassage(view, ...range)).toBe(false);
      expect(document.activeElement).toBe(view.contentDOM);
    }
    const old = selectSource(view, "Name");
    selectSource(view, "After");
    expect(revealTablePassage(view, ...old)).toBe(false);
    expect(document.getSelection()?.toString()).toBe("After");
  });

  it("rejects a composing, misidentified or detached cell without overwriting the DOM", () => {
    const view = createView(source);
    const range = selectSource(view, "Name");
    const cell = tableCell(view, 0);
    cell.textContent = "pending";
    expect(revealTablePassage(view, ...range)).toBe(false);
    expect(cell.textContent).toBe("pending");
    cell.textContent = "Name";
    cell.dataset.cellIndex = "1";
    expect(revealTablePassage(view, ...range)).toBe(false);
    cell.dataset.cellIndex = "0";
    cell.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    cell.textContent = "正在输入";
    expect(revealTablePassage(view, ...range)).toBe(false);
    expect(cell.textContent).toBe("正在输入");
    expect(view.state.doc.toString()).toBe(source);
    const other = createView(source);
    const otherRange = selectSource(other, "Name");
    tableCell(other, 0).remove();
    expect(revealTablePassage(other, ...otherRange)).toBe(false);
  });

  it("does not replace a newer selection made by a focus handler", () => {
    const view = createView(source);
    const range = selectSource(view, "Name");
    tableCell(view, 0).addEventListener("focus", () => {
      view.dispatch({ selection: { anchor: 0 } });
    }, { once: true });
    expect(revealTablePassage(view, ...range)).toBe(false);
    expect(view.state.selection.main.head).toBe(0);
    expect(view.state.doc.toString()).toBe(source);
  });
});

describe("table cell clipboard commands", () => {
  const auditDoc = [
    "Before untouched",
    "",
    "| Name | Note |",
    "| --- | --- |",
    "| Ada | old |",
    "",
    "After untouched",
    "",
  ].join("\n");

  const recordingClipboardData = () => {
    const recorded = { cleared: 0, written: [] as string[] };
    const clipboardData = {
      clearData: () => {
        recorded.cleared += 1;
      },
      setData: (type: string, value: string) => {
        if (type === "text/plain") recorded.written.push(value);
      },
      getData: () => "",
    };
    return { recorded, clipboardData };
  };

  const dispatchClipboardEvent = (
    cell: HTMLElement,
    type: "copy" | "cut",
    clipboardData: unknown,
  ) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    cell.dispatchEvent(event);
    return event;
  };

  it("copies a partial cell DOM selection on a copy event, not editor text", () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2);
    const { recorded, clipboardData } = recordingClipboardData();

    const event = dispatchClipboardEvent(cell, "copy", clipboardData);

    expect(event.defaultPrevented).toBe(true);
    expect(recorded.cleared).toBe(1);
    expect(recorded.written).toEqual(["Ad"]);
    expect(view.state.doc.toString()).toBe(auditDoc);
  });

  it("cuts only the selected cell content and commits it back to Markdown", () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2);
    const { recorded, clipboardData } = recordingClipboardData();

    const event = dispatchClipboardEvent(cell, "cut", clipboardData);

    expect(event.defaultPrevented).toBe(true);
    expect(recorded.written).toEqual(["Ad"]);
    expect(tableCell(view, 2).textContent).toBe("a");
    expect(view.state.doc.toString()).toBe([
      "Before untouched",
      "",
      "| Name | Note |",
      "| --- | --- |",
      "| a | old |",
      "",
      "After untouched",
      "",
    ].join("\n"));
    expect(tableCell(view, 3).textContent).toBe("old");
  });

  it("never cuts or copies when the DOM selection lives outside the cell", () => {
    const first = createView(auditDoc);
    const second = createView(auditDoc);
    const foreignCell = tableCell(second, 2);
    foreignCell.focus();
    selectCellRange(foreignCell, 1, 3);
    const { recorded, clipboardData } = recordingClipboardData();

    const event = dispatchClipboardEvent(tableCell(first, 2), "cut", clipboardData);

    expect(event.defaultPrevented).toBe(false);
    expect(recorded.written).toEqual([]);
    expect(first.state.doc.toString()).toBe(auditDoc);
    expect(second.state.doc.toString()).toBe(auditDoc);
  });

  it("swallows caret-only copy and cut without writing or mutating", () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);
    const { recorded, clipboardData } = recordingClipboardData();

    for (const type of ["copy", "cut"] as const) {
      const event = dispatchClipboardEvent(cell, type, clipboardData);
      expect(event.defaultPrevented).toBe(true);
    }

    expect(recorded.written).toEqual([]);
    expect(view.state.doc.toString()).toBe(auditDoc);
  });

  it("selects the whole cell for a select-all chord typed inside the cell", () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);

    const event = dispatchKeyDown(cell, "a", { metaKey: true });

    expect(event.defaultPrevented).toBe(true);
    expect(document.getSelection()?.toString()).toBe("Ada");
    expect(view.state.doc.toString()).toBe(auditDoc);
  });

  it("leaves select-all chords outside a cell to the editor", () => {
    const view = createView(auditDoc);
    const root = view.dom.querySelector<HTMLElement>(".md-table-scroll");
    expect(root).not.toBeNull();

    const event = dispatchKeyDown(root!, "a", { ctrlKey: true });

    expect(event.defaultPrevented).toBe(false);
  });

  it("copies the cell DOM selection for the menu copy command without execCommand", async () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2);
    const written: string[] = [];
    const clipboard = {
      writeText: vi.fn(async (text: string) => {
        written.push(text);
      }),
      readText: vi.fn(async () => ""),
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });

    expect(await runTableCellClipboardCommand(view, "copy")).toBe(true);
    expect(written).toEqual(["Ad"]);
    expect(tableCell(view, 2).textContent).toBe("Ada");
    expect(view.state.doc.toString()).toBe(auditDoc);
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("cuts the cell DOM selection for the menu cut command without execCommand", async () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2);
    const written: string[] = [];
    const clipboard = {
      writeText: vi.fn(async (text: string) => {
        written.push(text);
      }),
      readText: vi.fn(async () => ""),
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });

    expect(await runTableCellClipboardCommand(view, "cut")).toBe(true);
    expect(written).toEqual(["Ad"]);
    expect(tableCell(view, 2).textContent).toBe("a");
    expect(view.state.doc.toString()).toContain("| a | old |");
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("pastes async clipboard text into the cell at the caret for the menu command", async () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);
    const clipboard = {
      readText: vi.fn(async () => "XY\nZ"),
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });

    expect(await runTableCellClipboardCommand(view, "paste")).toBe(true);
    expect(tableCell(view, 2).textContent).toBe("AXY Zda");
    expect(view.state.doc.toString()).toContain("| AXY Zda | old |");
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("replaces a cell selection when the menu paste command inserts text", async () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 3);
    const clipboard = { readText: vi.fn(async () => "XY") };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });

    expect(await runTableCellClipboardCommand(view, "paste")).toBe(true);
    expect(tableCell(view, 2).textContent).toBe("AXY");
    expect(view.state.doc.toString()).toContain("| AXY | old |");
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it("selects the whole cell for the menu select-all command", async () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);

    expect(await runTableCellClipboardCommand(view, "selectAll")).toBe(true);
    expect(document.getSelection()?.toString()).toBe("Ada");
    expect(document.activeElement).toBe(cell);
    expect(view.state.doc.toString()).toBe(auditDoc);
  });

  it("returns false for menu commands when no editable cell owns the selection", async () => {
    const view = createView(auditDoc);
    const line = [...view.contentDOM.querySelectorAll(".cm-line")].find(
      (element) => element.textContent === "Before untouched",
    );
    const text = line?.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) {
      throw new Error("Missing plain line text");
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 7);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(await runTableCellClipboardCommand(view, "copy")).toBe(false);
    expect(await runTableCellClipboardCommand(view, "cut")).toBe(false);
    expect(await runTableCellClipboardCommand(view, "paste")).toBe(false);
    expect(await runTableCellClipboardCommand(view, "selectAll")).toBe(false);
  });

  it("does not delete a cell selection when pasting an empty clipboard", () => {
    const view = createView(auditDoc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2);

    const event = dispatchPaste(cell, "", "");

    expect(event.defaultPrevented).toBe(true);
    expect(cell.textContent).toBe("Ada");
    expect(view.state.doc.toString()).toBe(auditDoc);
  });
});

describe("table cell selection across context-menu focus moves", () => {
  const doc = [
    "| A | B |",
    "| --- | --- |",
    "| **x** | keep |",
  ].join("\n");

  it("keeps the raw cell DOM and its selection while the menu holds focus", () => {
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 0, 2); // "**" in the raw source
    expect(cell.textContent).toBe("**x**");

    const menu = document.createElement("div");
    menu.className = "context-menu";
    const item = document.createElement("button");
    item.type = "button";
    menu.append(item);
    document.body.append(menu);

    cell.dispatchEvent(new FocusEvent("blur", { relatedTarget: item }));

    expect(cell.textContent).toBe("**x**");
    expect(cell.querySelector(".cm-live-preview-strong")).toBeNull();
    expect(document.getSelection()?.toString()).toBe("**");

    // The menu closes and focus moves away for real: formatting returns.
    const outside = document.createElement("button");
    document.body.append(outside);
    cell.dispatchEvent(new FocusEvent("blur", { relatedTarget: outside }));

    expect(cell.querySelector(".cm-live-preview-strong")?.textContent).toBe("x");
    expect(cell.textContent).toBe("x");
    menu.remove();
    outside.remove();
  });

  it("keeps the caret when focus returns to a still-raw cell after the menu", () => {
    const view = createView(doc);
    const cell = tableCell(view, 2);
    cell.focus();
    selectCellRange(cell, 1, 1);

    const menu = document.createElement("div");
    menu.className = "context-menu";
    const item = document.createElement("button");
    item.type = "button";
    menu.append(item);
    document.body.append(menu);
    cell.dispatchEvent(new FocusEvent("blur", { relatedTarget: item }));

    cell.focus();
    const range = document.getSelection()?.getRangeAt(0);
    expect(range?.startContainer).toBe(cell.firstChild);
    expect(range?.startOffset).toBe(1);
    expect(cell.textContent).toBe("**x**");
    menu.remove();
  });

  it("switches an already-raw cell to editing without replacing its text node", () => {
    const view = createView(["| A | B |", "| --- | --- |", "| plain | keep |"].join("\n"));
    const cell = tableCell(view, 2);
    cell.focus();
    expect(cell.firstChild?.nodeValue).toBe("plain");

    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    const afterBlur = cell.firstChild;
    expect(afterBlur?.nodeValue).toBe("plain");

    cell.focus();

    expect(cell.firstChild).toBe(afterBlur);
    expect(cell.textContent).toBe("plain");
    outside.remove();
  });
});
