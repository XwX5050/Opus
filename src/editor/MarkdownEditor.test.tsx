import { createRef } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { undoDepth } from "@codemirror/commands";
import { forceParsing, language, syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { beforeAll, describe, expect, it, vi } from "vitest";
import MarkdownEditor, {
  type MarkdownEditorHandle,
} from "./MarkdownEditor";
import { REDUCED_SYNTAX_MIN_LENGTH } from "./performanceMode";
import { loadMathRenderer } from "./mathRender";

// Exercise the synchronous, already-loaded path. Browser tests cover first use.
beforeAll(loadMathRenderer);

const renderEditor = (
  overrides: Partial<React.ComponentProps<typeof MarkdownEditor>> = {},
  ref?: React.Ref<MarkdownEditorHandle>,
) => {
  const props = {
    value: "",
    onChange: vi.fn(),
    onSave: vi.fn(),
    onReopenClosed: vi.fn(),
    onToggleReading: vi.fn(),
    viewMode: "editing" as const,
    documentPath: "/notes/a.md",
    saveClipboardImage: vi.fn(async () => null),
    resolveImageUrl: (path: string) => `asset://localhost${path}`,
    ...overrides,
  };
  return { props, ...render(<MarkdownEditor {...props} ref={ref} />) };
};

const content = () => screen.getByRole("textbox", { name: "Markdown 编辑器" });
const moveToEnd = () => {
  const element = content();
  element.focus();
  const view = EditorView.findFromDOM(element);
  if (!view) throw new Error("EditorView not found");
  view.dispatch({ selection: { anchor: view.state.doc.length } });
};

const editorView = () => {
  const view = EditorView.findFromDOM(content());
  if (!view) throw new Error("EditorView not found");
  return view;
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

const tableSource = [
  "before",
  "",
  "| Name | Note |",
  "| --- | --- |",
  "| Ada | old |",
  "",
  "after",
].join("\n");

const generatedTable = (
  columns: number,
  bodyRows: number,
  prefix: string,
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

const tableCell = (index: number) => {
  const cell = document.querySelector<HTMLElement>(
    `.md-table [data-cell-index="${index}"]`,
  );
  if (!cell) throw new Error(`Missing table cell ${index}`);
  return cell;
};

const dispatchCellInput = (cell: HTMLElement) => {
  cell.dispatchEvent(new InputEvent("input", {
    bubbles: true,
    inputType: "insertText",
  }));
};

describe("MarkdownEditor", () => {
  it("reuses unchanged text branches when emitting consecutive edits", () => {
    const value = "一行 🌿\n\n".repeat(4000);
    const onChange = vi.fn();
    renderEditor({ value, onChange });
    const view = editorView();
    view.dispatch({ changes: { from: value.length, insert: "a" } });
    const untouched = view.state.doc.children![2];
    const read = vi.spyOn(untouched, "sliceString");
    view.dispatch({ changes: { from: value.length + 1, insert: "中" } });
    expect(onChange).toHaveBeenLastCalledWith(value + "a中");
    expect(view.state.doc.children![2]).toBe(untouched);
    expect(read).not.toHaveBeenCalled();
  });

  it("emits CodeMirror text after disjoint edits, external CRLF, undo and redo", () => {
    const onChange = vi.fn();
    const ref = createRef<MarkdownEditorHandle>();
    const rendered = renderEditor({ value: "old", onChange }, ref);
    const value = "🍀abc\r\n\r\n".repeat(1200) + "end\r";
    rendered.rerender(<MarkdownEditor {...rendered.props} value={value} ref={ref} />);
    const view = editorView();
    const original = view.state.doc.toString();
    expect(onChange).not.toHaveBeenCalled();
    view.dispatch({
      changes: [
        { from: 0, to: 2, insert: "开始\n" },
        { from: original.length - 4, insert: "🌲" },
      ],
    });
    const edited = view.state.doc.toString();
    expect(onChange).toHaveBeenLastCalledWith(edited);
    expect(ref.current!.undo()).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(original);
    expect(ref.current!.redo()).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith(edited);
  });

  it.each(["editing", "reading"] as const)(
    "keeps preview scans bounded when selecting the whole document in %s mode",
    (viewMode) => {
      const value = "**bold** $x$ ![photo](a.png)\n\n".repeat(500);
      renderEditor({ value, viewMode });
      const view = editorView();
      expect(forceParsing(view, value.length, 5000)).toBe(true);
      const iterate = vi.spyOn(syntaxTree(view.state), "iterate");
      view.dispatch({ selection: { anchor: value.length, head: 0 } });

      const middle = value.length / 2;
      expect(view.visibleRanges.every(({ to }) => to < middle)).toBe(true);
      expect(iterate).toHaveBeenCalled();
      for (const [range] of iterate.mock.calls) {
        expect((range.to ?? value.length) - (range.from ?? 0)).toBeLessThan(middle);
      }
      expect(view.state.selection.main.to).toBe(value.length);
      expect(view.contentDOM.textContent?.includes("**bold**")).toBe(viewMode === "editing");
      expect(Boolean(view.dom.querySelector(".md-math"))).toBe(viewMode === "reading");
      expect(Boolean(view.dom.querySelector(".md-image"))).toBe(viewMode === "reading");
    },
  );

  describe("interactive Markdown tables", () => {
    it("renders a valid table with editable semantic cells", () => {
      const rendered = renderEditor({ value: tableSource });
      const table = rendered.container.querySelector("table.md-table");
      const cells = [...rendered.container.querySelectorAll<HTMLElement>(
        ".md-table th, .md-table td",
      )];

      expect(table).toHaveAttribute("role", "grid");
      expect(table).toHaveAccessibleName("Markdown 表格");
      expect(cells.map((cell) => cell.getAttribute("role"))).toEqual([
        "columnheader",
        "columnheader",
        "gridcell",
        "gridcell",
      ]);
      expect(cells.every((cell) => cell.contentEditable === "true")).toBe(true);
      expect(cells.every((cell) => cell.tabIndex === 0)).toBe(true);
    });

    it("routes a real cell input event through the controlled onChange path", () => {
      const onChange = vi.fn();
      renderEditor({ value: tableSource, onChange });
      const cell = tableCell(2);

      cell.textContent = "Ada | 林";
      dispatchCellInput(cell);

      const expected = tableSource.replace("Ada", String.raw`Ada \| 林`);
      expect(editorView().state.doc.toString()).toBe(expected);
      expect(onChange).toHaveBeenCalledOnce();
      expect(onChange).toHaveBeenLastCalledWith(expected);
    });

    it("reconfigures one EditorView between editable and native read-only table semantics", () => {
      const onChange = vi.fn();
      const rendered = renderEditor({
        value: tableSource,
        viewMode: "editing",
        onChange,
      });
      const view = editorView();
      const root = rendered.container.querySelector(".cm-editor");
      const cell = tableCell(2);
      cell.textContent = "Grace";
      dispatchCellInput(cell);
      const edited = tableSource.replace("Ada", "Grace");
      expect(undoDepth(view.state)).toBeGreaterThan(0);
      onChange.mockClear();
      view.dispatch({ selection: { anchor: edited.length } });
      const selection = view.state.selection;
      const history = undoDepth(view.state);

      rendered.rerender(
        <MarkdownEditor {...rendered.props} value={edited} viewMode="reading" />,
      );

      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(view.state.doc.toString()).toBe(edited);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(history);
      expect(content()).toHaveAttribute("contenteditable", "false");
      const readingTable = rendered.container.querySelector("table.md-table");
      const readingCells = [...rendered.container.querySelectorAll<HTMLElement>(
        ".md-table th, .md-table td",
      )];
      expect(readingTable).not.toHaveAttribute("role");
      expect(readingTable).toHaveAccessibleName("Markdown 表格");
      expect(readingCells.every((cell) => !cell.hasAttribute("role"))).toBe(true);
      expect(
        readingCells.every((cell) => !cell.hasAttribute("contenteditable")),
      ).toBe(true);
      expect(readingCells.every((cell) => cell.tabIndex === -1)).toBe(true);
      expect(onChange).not.toHaveBeenCalled();

      rendered.rerender(
        <MarkdownEditor {...rendered.props} value={edited} viewMode="editing" />,
      );

      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(view.state.doc.toString()).toBe(edited);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(history);
      expect(tableCell(2)).toHaveAttribute("contenteditable", "true");
      expect(tableCell(2)).toHaveAttribute("role", "gridcell");
      expect(tableCell(2).tabIndex).toBe(0);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("rejects table typing and input events in reading mode", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderEditor({ value: tableSource, viewMode: "reading", onChange });
      const cell = tableCell(2);

      cell.focus();
      await user.keyboard("x");
      dispatchCellInput(cell);

      expect(editorView().state.doc.toString()).toBe(tableSource);
      expect(cell).toHaveTextContent("Ada");
      expect(onChange).not.toHaveBeenCalled();
    });

    it("hands a reading table click into the requested editing cell", async () => {
      const onChange = vi.fn();
      const onRequestTableEdit = vi.fn();
      const rendered = renderEditor({
        value: tableSource,
        viewMode: "reading",
        onChange,
        onRequestTableEdit,
      });
      const request = {
        tableFrom: tableSource.indexOf("| Name"),
        expectedSource: [
          "| Name | Note |",
          "| --- | --- |",
          "| Ada | old |",
        ].join("\n"),
        cellIndex: 3,
        clientX: 140,
        clientY: 220,
      };
      const view = editorView();
      const historyBefore = undoDepth(view.state);

      tableCell(3).dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        button: 0,
        clientX: request.clientX,
        clientY: request.clientY,
      }));

      expect(onRequestTableEdit).toHaveBeenCalledOnce();
      expect(onRequestTableEdit).toHaveBeenCalledWith(request);

      rendered.rerender(
        <MarkdownEditor
          {...rendered.props}
          viewMode="editing"
          tableFocusRequest={{ ...request, sequence: 1 }}
        />,
      );

      await waitFor(() => expect(tableCell(3)).toHaveFocus());
      expect(view.state.doc.toString()).toBe(tableSource);
      expect(undoDepth(view.state)).toBe(historyBefore);
      expect(onChange).not.toHaveBeenCalled();

      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      rendered.rerender(
        <MarkdownEditor
          {...rendered.props}
          viewMode="editing"
          tableFocusRequest={{ ...request, sequence: 1 }}
        />,
      );
      expect(outside).toHaveFocus();
      outside.remove();
    });

    it("acknowledges a replaced table request once without focusing the new table", async () => {
      const onChange = vi.fn();
      const onRequestTableEdit = vi.fn();
      const onTableFocusConsumed = vi.fn();
      const originalTable = [
        "| Name | Note |",
        "| --- | --- |",
        "| Ada | old |",
      ].join("\n");
      const replacementTable = [
        "| Name | Note |",
        "| --- | --- |",
        "| Grace | new |",
      ].join("\n");
      const replacement = tableSource.replace(originalTable, replacementTable);
      const rendered = renderEditor({
        value: tableSource,
        viewMode: "reading",
        onChange,
        onRequestTableEdit,
        onTableFocusConsumed,
      });
      tableCell(3).dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        button: 0,
        clientX: 140,
        clientY: 220,
      }));
      const request = {
        ...onRequestTableEdit.mock.calls[0][0],
        expectedSource: originalTable,
        sequence: 1,
      };
      const outside = document.createElement("button");
      document.body.append(outside);
      outside.focus();
      const view = editorView();
      const historyBefore = undoDepth(view.state);

      rendered.rerender(
        <MarkdownEditor
          {...rendered.props}
          value={replacement}
          viewMode="editing"
          tableFocusRequest={request}
        />,
      );

      await waitFor(() => expect(onTableFocusConsumed).toHaveBeenCalledWith(request));
      expect(outside).toHaveFocus();
      expect(view.state.doc.toString()).toBe(replacement);
      expect(undoDepth(view.state)).toBe(historyBefore);
      expect(onChange).not.toHaveBeenCalled();

      rendered.rerender(
        <MarkdownEditor
          {...rendered.props}
          value={replacement}
          viewMode="editing"
          tableFocusRequest={{ ...request }}
        />,
      );
      expect(onTableFocusConsumed).toHaveBeenCalledOnce();
      expect(outside).toHaveFocus();
      outside.remove();
    });

    it("keeps tables editable and atomic in light mode while optional widgets stay disabled", () => {
      const rich = `${tableSource}\n\n$x$\n\n![img](/p/pic.png)`;
      const onChange = vi.fn();
      const rendered = renderEditor({
        value: rich,
        performanceMode: "light",
        onChange,
      });
      const view = editorView();
      const root = rendered.container.querySelector(".cm-editor");
      const tableFrom = rich.indexOf("| Name");
      const tableTo = rich.indexOf("\n\nafter");

      expect(rendered.container.querySelector(".md-table")).not.toBeNull();
      expect(tableCell(2)).toHaveAttribute("contenteditable", "true");
      expect(rendered.container.querySelector(".md-math")).toBeNull();
      expect(rendered.container.querySelector(".md-image-widget")).toBeNull();
      expect(atomicRanges(view)).toContainEqual({ from: tableFrom, to: tableTo });

      rendered.rerender(
        <MarkdownEditor {...rendered.props} performanceMode="full" />,
      );
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(rendered.container.querySelector(".md-table")).not.toBeNull();
      expect(rendered.container.querySelector(".md-math")).not.toBeNull();
      expect(rendered.container.querySelector(".md-image-widget")).not.toBeNull();
      expect(view.state.doc.toString()).toBe(rich);

      rendered.rerender(
        <MarkdownEditor {...rendered.props} performanceMode="light" />,
      );
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".md-table")).not.toBeNull();
      expect(view.state.doc.toString()).toBe(rich);
      expect(onChange).not.toHaveBeenCalled();

      const cell = tableCell(2);
      cell.textContent = "Grace";
      dispatchCellInput(cell);
      const expected = rich.replace("Ada", "Grace");
      expect(view.state.doc.toString()).toBe(expected);
      expect(onChange).toHaveBeenLastCalledWith(expected);
    });

    it("bounds table cell DOM in light mode and restores oversized tables in full mode", () => {
      const small = generatedTable(2, 1, "small");
      const oversized = generatedTable(10, 100, "large");
      const value = `${small}\n\noutside\n\n${oversized}`;
      const onChange = vi.fn();
      const rendered = renderEditor({
        value,
        performanceMode: "light",
        onChange,
      });
      const view = editorView();
      const root = rendered.container.querySelector(".cm-editor");
      view.dispatch({ selection: { anchor: value.indexOf("outside") } });
      const selection = view.state.selection;
      const history = undoDepth(view.state);

      expect(rendered.container.querySelectorAll("table.md-table"))
        .toHaveLength(1);
      expect(rendered.container.querySelector("table.md-table")?.textContent)
        .toContain("small-row-0-1");
      expect(rendered.container.querySelectorAll(".md-table th, .md-table td").length)
        .toBeLessThanOrEqual(1_000);
      expect(content()).toHaveTextContent("large-header-0");
      expect(content()).toHaveTextContent("---");
      expect(atomicRanges(view)).toEqual([{ from: 0, to: small.length }]);

      rendered.rerender(
        <MarkdownEditor {...rendered.props} performanceMode="full" />,
      );
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(rendered.container.querySelectorAll("table.md-table"))
        .toHaveLength(2);
      expect(rendered.container.querySelectorAll(".md-table th, .md-table td"))
        .toHaveLength(1_014);
      expect(view.state.doc.toString()).toBe(value);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(history);
      expect(onChange).not.toHaveBeenCalled();

      rendered.rerender(
        <MarkdownEditor {...rendered.props} performanceMode="light" />,
      );
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(rendered.container.querySelectorAll("table.md-table"))
        .toHaveLength(1);
      expect(rendered.container.querySelectorAll(".md-table th, .md-table td").length)
        .toBeLessThanOrEqual(1_000);
      expect(view.state.doc.toString()).toBe(value);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(history);
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["- item", "- item\n- "],
    ["> quote", "> quote\n> "],
    ["- ", ""],
  ])("uses Markdown Enter behavior for %s", async (before, after) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderEditor({ value: before, onChange });
    moveToEnd();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(after);
  });

  it("runs save and reopen callbacks exactly once from editor keymaps", async () => {
    const user = userEvent.setup();
    const { props } = renderEditor();
    content().focus();
    await user.keyboard("{Control>}s{/Control}");
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    expect(props.onSave).toHaveBeenCalledOnce();
    expect(props.onReopenClosed).toHaveBeenCalledOnce();
  });

  it("runs the view-mode toggle callback from the editor keymap", async () => {
    const user = userEvent.setup();
    const { props } = renderEditor();
    content().focus();
    await user.keyboard("{Control>}e{/Control}");
    expect(props.onToggleReading).toHaveBeenCalledOnce();
  });

  it("updates callback refs and controlled value without rebuilding or adding undo history", async () => {
    const user = userEvent.setup();
    const firstSave = vi.fn();
    const secondSave = vi.fn();
    const onChange = vi.fn();
    const view = renderEditor({ value: "one", onSave: firstSave, onChange });
    const root = view.container.querySelector(".cm-editor");
    view.rerender(<MarkdownEditor {...view.props} value="external" onSave={secondSave} />);
    expect(view.container.querySelector(".cm-editor")).toBe(root);
    expect(content()).toHaveTextContent("external");
    expect(onChange).not.toHaveBeenCalled();
    content().focus();
    await user.keyboard("{Control>}s{/Control}");
    await user.keyboard("{Control>}z{/Control}");
    expect(firstSave).not.toHaveBeenCalled();
    expect(secondSave).toHaveBeenCalledOnce();
    expect(content()).toHaveTextContent("external");
  });

  it("destroys its EditorView on unmount", () => {
    const destroy = vi.spyOn(EditorView.prototype, "destroy");
    const view = renderEditor();
    view.unmount();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("drives focus, undo and redo through its imperative handle", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const ref = createRef<MarkdownEditorHandle>();
    const rendered = renderEditor({ onChange }, ref);
    const handle = ref.current;
    expect(handle).not.toBeNull();

    moveToEnd();
    await user.keyboard("hello");
    expect(editorView().state.doc.toString()).toBe("hello");

    expect(handle!.undo()).toBe(true);
    expect(editorView().state.doc.toString()).toBe("");
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(handle!.undo()).toBe(false);

    expect(handle!.redo()).toBe(true);
    expect(editorView().state.doc.toString()).toBe("hello");

    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    handle!.focus();
    expect(document.activeElement).toBe(content());
    outside.remove();

    // Once the editor is unmounted there is no view: undo/redo report false.
    rendered.unmount();
    expect(ref.current).toBeNull();
    expect(handle!.undo()).toBe(false);
    expect(handle!.redo()).toBe(false);
  });

  it("publishes the parsed outline through the editor callback", async () => {
    const onOutlineChange = vi.fn();
    renderEditor({ value: "# Alpha\n## Child", onOutlineChange });

    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());

    const headings = onOutlineChange.mock.calls.at(-1)?.[0];
    expect(headings[0].text).toBe("Alpha");
    expect(headings[0].children[0].text).toBe("Child");
  });

  it("resumes a hidden outline on the latest revision without reconfiguring the editor", async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const rendered = renderEditor({ value: "# One" });
    const view = editorView();
    const dispatch = vi.spyOn(view, "dispatch");
    const publish = vi.fn();
    // Let the initial timer expire before opening the outline.
    await vi.advanceTimersByTimeAsync(0);
    rendered.rerender(<MarkdownEditor {...rendered.props} onOutlineChange={publish} />);
    expect(dispatch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.calls[0][0][0].text).toBe("One");

    view.dispatch({ changes: { from: 2, to: 5, insert: "Two" } });
    rendered.rerender(<MarkdownEditor {...rendered.props} value="# Two" />);
    view.dispatch({ changes: { from: 2, to: 5, insert: "Three" } });
    await vi.advanceTimersByTimeAsync(150);
    expect(publish).toHaveBeenCalledOnce();
    rendered.rerender(
      <MarkdownEditor {...rendered.props} value="# Three" onOutlineChange={publish} />,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls[1][0][0].text).toBe("Three");
    expect(publish.mock.calls[1][1]).toBe(view.state.doc);
    expect(editorView()).toBe(view);
  });

  it("moves selection and focus for a new editing-mode outline request", () => {
    const onChange = vi.fn();
    const rendered = renderEditor({
      value: "# Alpha\n\ntext",
      onChange,
      outlineNavigation: null,
    });
    const view = editorView();
    const historyBefore = undoDepth(view.state);
    const doc = view.state.doc;

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        outlineNavigation={{ sequence: 1, id: "alpha", from: 0, textFrom: 2, doc }}
      />,
    );

    expect(view.state.selection.main.head).toBe(2);
    expect(document.activeElement).toBe(content());
    expect(view.state.doc.toString()).toBe("# Alpha\n\ntext");
    expect(undoDepth(view.state)).toBe(historyBefore);
    expect(onChange).not.toHaveBeenCalled();

    view.dispatch({ selection: { anchor: 9 } });
    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        outlineNavigation={{ sequence: 1, id: "alpha", from: 0, textFrom: 2, doc }}
      />,
    );
    expect(view.state.selection.main.head).toBe(9);

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        outlineNavigation={{ sequence: 2, id: "alpha", from: 0, textFrom: 2, doc }}
      />,
    );
    expect(view.state.selection.main.head).toBe(2);
  });

  it("only scrolls for reading-mode outline navigation", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const scrollIntoView = vi.spyOn(EditorView, "scrollIntoView");
    const rendered = renderEditor({
      value: "# Alpha\n\ntext",
      viewMode: "reading",
      outlineNavigation: null,
    });
    const view = editorView();
    view.dispatch({ selection: { anchor: 9 } });
    outside.focus();
    const doc = view.state.doc;

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        viewMode="reading"
        outlineNavigation={{ sequence: 1, id: "alpha", from: 0, textFrom: 2, doc }}
      />,
    );

    expect(scrollIntoView).toHaveBeenCalledWith(0, {
      y: "start",
      yMargin: 24,
    });
    expect(view.state.selection.main.head).toBe(9);
    expect(document.activeElement).toBe(outside);
    expect(view.state.doc.toString()).toBe("# Alpha\n\ntext");

    outside.remove();
    scrollIntoView.mockRestore();
  });

  it("re-locates a stale outline navigation against the current document", async () => {
    const onOutlineChange = vi.fn();
    const onChange = vi.fn();
    const rendered = renderEditor({
      value: "# Alpha\n\ntext",
      onChange,
      onOutlineChange,
    });
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());
    const view = editorView();
    const staleDoc = view.state.doc;
    const stale = onOutlineChange.mock.calls.at(-1)?.[0][0];
    // A structural edit above the heading shifts every downstream offset.
    view.dispatch({ changes: { from: 0, insert: "intro\n\n" } });

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        outlineNavigation={{
          sequence: 1,
          id: stale.id,
          from: stale.from,
          textFrom: stale.textFrom,
          doc: staleDoc,
        }}
      />,
    );

    expect(view.state.doc.toString()).toBe("intro\n\n# Alpha\n\ntext");
    expect(view.state.selection.main.head).toBe(stale.textFrom + "intro\n\n".length);
    expect(onChange).toHaveBeenLastCalledWith("intro\n\n# Alpha\n\ntext");
  });

  it("drops an outline navigation whose heading no longer exists", async () => {
    const onOutlineChange = vi.fn();
    const rendered = renderEditor({
      value: "# Alpha\n\ntext",
      onOutlineChange,
      outlineNavigation: null,
    });
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());
    const view = editorView();
    const staleDoc = view.state.doc;
    const stale = onOutlineChange.mock.calls.at(-1)?.[0][0];
    // Editing the heading text gives it a new id: the stale request cannot
    // be re-located and must not move the selection.
    view.dispatch({ changes: { from: 2, to: 7, insert: "Beta" } });
    view.dispatch({ selection: { anchor: 5 } });

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        outlineNavigation={{
          sequence: 1,
          id: stale.id,
          from: stale.from,
          textFrom: stale.textFrom,
          doc: staleDoc,
        }}
      />,
    );

    expect(view.state.doc.toString()).toBe("# Beta\n\ntext");
    expect(view.state.selection.main.head).toBe(5);
  });

  it("refreshes a stale outline navigation in reading mode", async () => {
    const scrollIntoView = vi.spyOn(EditorView, "scrollIntoView");
    const onOutlineChange = vi.fn();
    const rendered = renderEditor({
      value: "# Alpha\n\ntext",
      viewMode: "reading",
      onOutlineChange,
      outlineNavigation: null,
    });
    await waitFor(() => expect(onOutlineChange).toHaveBeenCalled());
    const view = editorView();
    const staleDoc = view.state.doc;
    const stale = onOutlineChange.mock.calls.at(-1)?.[0][0];
    view.dispatch({ changes: { from: 0, insert: "intro\n\n" } });

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        viewMode="reading"
        outlineNavigation={{
          sequence: 1,
          id: stale.id,
          from: stale.from,
          textFrom: stale.textFrom,
          doc: staleDoc,
        }}
      />,
    );

    expect(scrollIntoView).toHaveBeenCalledWith(
      stale.from + "intro\n\n".length,
      { y: "start", yMargin: 24 },
    );
    scrollIntoView.mockRestore();
  });

  it("toggles between editing and reading in the same view without changing selection or firing onChange", () => {
    const onChange = vi.fn();
    const rendered = renderEditor({ value: "**world** rest", viewMode: "editing", onChange });
    moveToEnd();
    const root = rendered.container.querySelector(".cm-editor");
    const view = editorView();
    const selection = view.state.selection;
    expect(content().textContent).not.toContain("**");
    expect(atomicRanges(view)).not.toHaveLength(0);

    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="reading" />);
    expect(rendered.container.querySelector(".cm-editor")).toBe(root);
    expect(editorView()).toBe(view);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(content()).toHaveAttribute("contenteditable", "false");
    expect(content().textContent).not.toContain("**");
    expect(onChange).not.toHaveBeenCalled();

    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="editing" />);
    expect(editorView()).toBe(view);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(content()).toHaveAttribute("contenteditable", "true");
    expect(content().textContent).not.toContain("**");
    expect(atomicRanges(view)).not.toHaveLength(0);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("preserves undo history across view mode toggles", async () => {
    const user = userEvent.setup();
    const rendered = renderEditor({ value: "text", viewMode: "editing" });
    moveToEnd();
    await user.keyboard("!");
    expect(editorView().state.doc.toString()).toBe("text!");

    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="reading" />);
    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="editing" />);
    await user.keyboard("{Control>}z{/Control}");
    expect(editorView().state.doc.toString()).toBe("text");
  });

  describe("reading mode", () => {
    it("renders fully without revealing markers under the cursor", () => {
      const rendered = renderEditor({
        value: "$x$ and **world** rest\n\n![img](/p/pic.png)",
        viewMode: "reading",
      });
      // Cursor inside the strong node: markers stay hidden anyway.
      const view = editorView();
      view.dispatch({ selection: { anchor: 9 } });
      expect(content().textContent).not.toContain("**");
      expect(rendered.container.querySelector(".cm-live-preview-strong")).not.toBeNull();
      // Widgets still render: reading mode is fully rendered, not light mode.
      expect(rendered.container.querySelector(".md-math")).not.toBeNull();
      expect(rendered.container.querySelector(".md-image-widget")).not.toBeNull();
      expect(rendered.container.querySelector(".markdown-editor")).toHaveAttribute(
        "data-view-mode",
        "reading",
      );
    });

    it("is not editable and rejects typing without firing onChange", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      renderEditor({ value: "**world** rest", viewMode: "reading", onChange });
      expect(content()).toHaveAttribute("contenteditable", "false");
      content().focus();
      await user.keyboard("x");
      expect(editorView().state.doc.toString()).toBe("**world** rest");
      expect(onChange).not.toHaveBeenCalled();
    });

    it("keeps math and image widgets mounted when the selection touches them", () => {
      const rendered = renderEditor({
        value: "$x$ and **world**\n\n![img](/p/pic.png)",
        viewMode: "reading",
      });
      const view = editorView();

      // Cursor inside the formula: the widget must not flip to raw $…$.
      view.dispatch({ selection: { anchor: 1 } });
      expect(rendered.container.querySelector(".md-math")).not.toBeNull();
      expect(content().textContent).not.toContain("$x$");

      // Cursor inside the image syntax: same guarantee for image widgets.
      view.dispatch({ selection: { anchor: 20 } });
      expect(rendered.container.querySelector(".md-image-widget")).not.toBeNull();
      expect(content().textContent).not.toContain("![img]");
    });

    it("switches between both modes in the same view and keeps undo history", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const rendered = renderEditor({ value: "**world** rest", viewMode: "editing", onChange });
      const view = editorView();
      const root = rendered.container.querySelector(".cm-editor");
      moveToEnd();
      await user.keyboard("!");
      expect(view.state.doc.toString()).toBe("**world** rest!");

      rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="reading" />);
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(content()).toHaveAttribute("contenteditable", "false");
      expect(content().textContent).not.toContain("**");

      rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="editing" />);
      expect(editorView()).toBe(view);
      expect(content()).toHaveAttribute("contenteditable", "true");
      expect(content().textContent).not.toContain("**");
      const changeCalls = onChange.mock.calls.length;
      await user.keyboard("{Control>}z{/Control}");
      expect(view.state.doc.toString()).toBe("**world** rest");

      rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="reading" />);
      expect(editorView()).toBe(view);
      // Mode switches reconfigure decorations only; they never emit changes.
      expect(onChange.mock.calls.length).toBe(changeCalls + 1);
    });
  });

  it("toggles math widgets and their atomic ranges in the same view", () => {
    const value = "$x$ and **bold** outside";
    const rendered = renderEditor({ value, viewMode: "editing" });
    moveToEnd();
    const view = editorView();
    const root = rendered.container.querySelector(".cm-editor");

    expect(document.querySelector(".md-math .katex")).not.toBeNull();
    expect(atomicRanges(view)).toContainEqual({ from: 0, to: 3 });
    expect(atomicRanges(view)).toContainEqual({ from: 8, to: 10 });

    rendered.rerender(<MarkdownEditor {...rendered.props} performanceMode="light" />);
    expect(editorView()).toBe(view);
    expect(rendered.container.querySelector(".cm-editor")).toBe(root);
    expect(document.querySelector(".md-math")).toBeNull();
    expect(content()).toHaveTextContent("$x$");
    expect(atomicRanges(view)).not.toContainEqual({ from: 0, to: 3 });

    rendered.rerender(<MarkdownEditor {...rendered.props} performanceMode="full" />);
    expect(editorView()).toBe(view);
    expect(document.querySelector(".md-math .katex")).not.toBeNull();
    expect(atomicRanges(view)).toContainEqual({ from: 0, to: 3 });
    expect(atomicRanges(view)).toContainEqual({ from: 8, to: 10 });
  });

  it("keeps the preview stable when the view mode toggles mid-composition", () => {
    const rendered = renderEditor({ value: "**world** rest", viewMode: "editing" });
    moveToEnd();
    content().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    // The caret sits outside the bold span, so its source stays hidden: the
    // decorations are frozen at compositionstart rather than revealing
    // everything — a mid-composition reveal rebuilds content DOM and breaks
    // the composing caret under WebKitGTK/fcitx5.
    expect(content()).toHaveTextContent("world rest");

    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="reading" />);
    rendered.rerender(<MarkdownEditor {...rendered.props} viewMode="editing" />);
    expect(content()).toHaveTextContent("world rest");

    content().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    // The caret is still outside the bold span, so the preview re-applies
    // and keeps its source hidden.
    expect(content()).not.toHaveTextContent("**");
  });

  it("inserts a native image drop once, escapes it, and reports the change", () => {
    const onChange = vi.fn();
    const rendered = renderEditor({ value: "hello", onChange });
    const drop = { sequence: 1, paths: ["/p/pic one.png"], x: 0, y: 0 };

    rendered.rerender(<MarkdownEditor {...rendered.props} imageDrop={drop} />);
    expect(editorView().state.doc.toString()).toBe("![image](</p/pic one.png>)hello");
    expect(onChange).toHaveBeenCalledWith("![image](</p/pic one.png>)hello");

    // The same drop (same sequence) must not be inserted twice.
    rendered.rerender(<MarkdownEditor {...rendered.props} imageDrop={{ ...drop }} />);
    expect(editorView().state.doc.toString()).toBe("![image](</p/pic one.png>)hello");

    // A newer drop is inserted (jsdom has no layout; posAtCoords yields 0).
    rendered.rerender(
      <MarkdownEditor {...rendered.props} imageDrop={{ sequence: 2, paths: ["/q/x.png"], x: 0, y: 0 }} />,
    );
    expect(editorView().state.doc.toString()).toBe("![image](/q/x.png)![image](</p/pic one.png>)hello");
  });

  it("ignores an image drop that predates the editor mount", () => {
    renderEditor({
      value: "hello",
      imageDrop: { sequence: 1, paths: ["/p/pic.png"], x: 0, y: 0 },
    });
    expect(editorView().state.doc.toString()).toBe("hello");
  });

  it("ignores a native image drop delivered in reading mode and accepts drops after switching back", () => {
    const onChange = vi.fn();
    const rendered = renderEditor({ value: "hello", viewMode: "reading", onChange });

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        imageDrop={{ sequence: 1, paths: ["/p/pic.png"], x: 0, y: 0 }}
      />,
    );
    expect(editorView().state.doc.toString()).toBe("hello");
    expect(onChange).not.toHaveBeenCalled();

    // Drops land again once the same view is editable.
    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        viewMode="editing"
        imageDrop={{ sequence: 2, paths: ["/q/x.png"], x: 0, y: 0 }}
      />,
    );
    expect(editorView().state.doc.toString()).toBe("![image](/q/x.png)hello");
    expect(onChange).toHaveBeenCalledWith("![image](/q/x.png)hello");
  });

  describe("light performance mode", () => {
    // Cursor (moved to the end) must not touch the math/image ranges:
    // widgets reveal their Markdown source while the selection overlaps them.
    const rich = "$x$ and ![img](/p/pic.png)\n\n**bold** tail";

    it("keeps live preview styling but disables math and image widgets without touching text", () => {
      const onChange = vi.fn();
      renderEditor({ value: rich, viewMode: "editing", performanceMode: "light", onChange });
      moveToEnd();
      expect(document.querySelector(".cm-live-preview-strong")).not.toBeNull();
      expect(document.querySelector(".md-math")).toBeNull();
      expect(document.querySelector(".md-image-widget")).toBeNull();
      expect(editorView().state.doc.toString()).toBe(rich);
      expect(onChange).not.toHaveBeenCalled();
    });

    it("switches between light and full in the same view without changing the document", () => {
      const onChange = vi.fn();
      const rendered = renderEditor({ value: rich, viewMode: "editing", performanceMode: "light", onChange });
      moveToEnd();
      const view = editorView();
      const root = rendered.container.querySelector(".cm-editor");
      expect(document.querySelector(".md-math")).toBeNull();

      rendered.rerender(<MarkdownEditor {...rendered.props} performanceMode="full" />);
      expect(editorView()).toBe(view);
      expect(rendered.container.querySelector(".cm-editor")).toBe(root);
      expect(document.querySelector(".md-math")).not.toBeNull();
      expect(document.querySelector(".md-image-widget")).not.toBeNull();
      expect(view.state.doc.toString()).toBe(rich);

      rendered.rerender(<MarkdownEditor {...rendered.props} performanceMode="light" />);
      expect(editorView()).toBe(view);
      expect(document.querySelector(".md-math")).toBeNull();
      expect(document.querySelector(".md-image-widget")).toBeNull();
      expect(view.state.doc.toString()).toBe(rich);
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  describe("extreme-document grammar", () => {
    const syntaxPrefix =
      "---\ntitle: note\n---\n\n# Heading\n\n~~done~~ and $x^2$ and ==重点==\n\n";
    const syntaxTreeText = (view: EditorView) =>
      syntaxTree(view.state).toString();

    it(
      "keeps one view, selection and undo history while composing, then core↔full switches grammar",
      async () => {
        const onChange = vi.fn();
        const large = `${syntaxPrefix}${"x".repeat(REDUCED_SYNTAX_MIN_LENGTH)}`;
        const rendered = renderEditor({
          value: large,
          performanceMode: "light",
          onChange,
        });
        const view = editorView();
        const coreLanguage = view.state.facet(language);

        expect(syntaxTreeText(view)).toContain("FrontMatter");
        expect(syntaxTreeText(view)).not.toContain("SetextHeading");
        expect(syntaxTreeText(view)).not.toContain("Strikethrough");

        // Make undoDepth non-zero, then keep the controlled value in sync so
        // the value-sync effect cannot replace the document on rerender.
        view.dispatch({ changes: { from: 0, insert: "x" } });
        const edited = onChange.mock.calls.at(-1)?.[0] as string;
        expect(edited.length).toBeGreaterThan(REDUCED_SYNTAX_MIN_LENGTH);
        view.dispatch({ selection: { anchor: 17 } });
        const selectedHead = view.state.selection.main.head;
        const beforeUndoDepth = undoDepth(view.state);
        expect(beforeUndoDepth).toBeGreaterThan(0);

        // A language reconfigure requested during an active composition must
        // stay frozen until compositionend.
        content().dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
        (
          view as unknown as { inputState: { composing: number } }
        ).inputState.composing = 1;
        expect(view.composing).toBe(true);

        rendered.rerender(
          <MarkdownEditor
            {...rendered.props}
            value={edited}
            performanceMode="full"
          />,
        );
        await act(async () => {
          await Promise.resolve();
        });
        expect(editorView()).toBe(view);
        expect(view.state.facet(language)).toBe(coreLanguage);
        expect(syntaxTreeText(view)).not.toContain("Strikethrough");
        expect(view.state.selection.main.head).toBe(selectedHead);
        expect(undoDepth(view.state)).toBe(beforeUndoDepth);

        content().dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true }),
        );
        await waitFor(() =>
          expect(syntaxTreeText(view)).toContain("Strikethrough"),
        );
        const fullLanguage = view.state.facet(language);
        expect(fullLanguage).not.toBe(coreLanguage);
        expect(editorView()).toBe(view);
        expect(view.state.selection.main.head).toBe(selectedHead);
        expect(undoDepth(view.state)).toBe(beforeUndoDepth);

        rendered.rerender(
          <MarkdownEditor
            {...rendered.props}
            value={edited}
            performanceMode="light"
          />,
        );
        await waitFor(() =>
          expect(syntaxTreeText(view)).not.toContain("Strikethrough"),
        );
        expect(view.state.facet(language)).not.toBe(fullLanguage);
        expect(editorView()).toBe(view);
        expect(view.state.selection.main.head).toBe(selectedHead);
        expect(undoDepth(view.state)).toBe(beforeUndoDepth);
      },
      20_000,
    );

    it("keeps full grammar for a 2 MiB light document without reconfiguring", async () => {
      const value = `${syntaxPrefix}${"x".repeat(2 * 1024 * 1024)}`;
      const rendered = renderEditor({ value, performanceMode: "light" });
      const view = editorView();
      const grammar = view.state.facet(language);
      expect(syntaxTreeText(view)).toContain("Strikethrough");

      rendered.rerender(
        <MarkdownEditor {...rendered.props} performanceMode="light" />,
      );
      await act(async () => {
        await Promise.resolve();
      });

      expect(editorView()).toBe(view);
      expect(view.state.facet(language)).toBe(grammar);
      expect(syntaxTreeText(view)).toContain("Strikethrough");
    });
  });

  it("moves the caret to a search result without editing or adding undo history", () => {
    const onChange = vi.fn();
    const value = "# 标题\n第一行\n你好 hello\n";
    const rendered = renderEditor({
      value,
      onChange,
      searchNavigation: { sequence: 1, line: 3, column: 3 },
    });
    const view = editorView();
    const expected = value.indexOf("hello");

    expect(view.state.selection.main.head).toBe(expected);
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);

    view.dispatch({ selection: { anchor: 0 } });
    rendered.rerender(<MarkdownEditor {...rendered.props} />);
    expect(view.state.selection.main.head).toBe(0);

    rendered.rerender(
      <MarkdownEditor
        {...rendered.props}
        searchNavigation={{ sequence: 2, line: 2, column: 0 }}
      />,
    );
    expect(view.state.selection.main.head).toBe(value.indexOf("第一行"));
    expect(onChange).not.toHaveBeenCalled();
    expect(undoDepth(view.state)).toBe(0);
  });

  describe("search panel", () => {
    const openPanel = async (
      user: ReturnType<typeof userEvent.setup>,
      value = "alpha beta alpha",
    ) => {
      renderEditor({ value });
      content().focus();
      await user.keyboard("{Control>}f{/Control}");
      const panel = document.querySelector<HTMLElement>(".cm-panel.cm-search");
      if (!panel) throw new Error("search panel not found");
      const field = (name: string) => {
        const input = panel.querySelector<HTMLInputElement>(
          `input[name="${name}"]`,
        );
        if (!input) throw new Error(`search field ${name} not found`);
        return input;
      };
      const button = (name: string) => {
        const control = panel.querySelector<HTMLButtonElement>(
          `button[name="${name}"]`,
        );
        if (!control) throw new Error(`search button ${name} not found`);
        return control;
      };
      return { panel, field, button };
    };

    it("localizes every control and overrides CodeMirror's compact base styles", async () => {
      const user = userEvent.setup();
      const { panel, field, button } = await openPanel(user);

      expect(field("search")).toHaveAttribute("placeholder", "查找");
      expect(field("search")).toHaveAccessibleName("查找");
      expect(field("replace")).toHaveAttribute("placeholder", "替换");
      expect(field("replace")).toHaveAccessibleName("替换");
      expect(button("next")).toHaveTextContent("下一个");
      expect(button("prev")).toHaveTextContent("上一个");
      expect(button("select")).toHaveTextContent("全选");
      expect(button("replace")).toHaveTextContent("替换");
      expect(button("replaceAll")).toHaveTextContent("全部替换");
      expect(button("close")).toHaveAccessibleName("关闭");
      expect(field("case").closest("label")).toHaveTextContent("区分大小写");
      expect(field("re").closest("label")).toHaveTextContent("正则表达式");
      expect(field("word").closest("label")).toHaveTextContent("全字匹配");

      // These assertions compare the computed cascade, not the raw CSS text:
      // CodeMirror's base theme would otherwise leave 70% (≈9 px) field and
      // button text, a white field and gradient buttons in place.
      expect(getComputedStyle(panel).backgroundColor).toBe("var(--surface)");
      expect(getComputedStyle(panel).color).toBe("var(--text-primary)");
      expect(getComputedStyle(panel).fontSize).toBe("13px");
      // The strip wrapper carries CodeMirror's own light/dark panel colors
      // (`.cm-panels`); the theme rule must win over those literals too.
      expect(getComputedStyle(panel.parentElement!).backgroundColor).toBe(
        "var(--surface)",
      );
      expect(getComputedStyle(field("search")).backgroundColor).toBe(
        "var(--canvas)",
      );
      expect(getComputedStyle(field("search")).color).toBe("var(--text-primary)");
      expect(getComputedStyle(field("search")).fontSize).toBe("13px");
      expect(getComputedStyle(field("search")).height).toBe("28px");
      expect(getComputedStyle(button("next")).backgroundColor).toBe(
        "var(--surface-hover)",
      );
      expect(getComputedStyle(button("next")).backgroundImage).toBe("none");
      expect(getComputedStyle(button("next")).fontSize).toBe("12px");
      expect(getComputedStyle(button("next")).height).toBe("26px");
      expect(getComputedStyle(button("next")).minWidth).toBe("26px");
      expect(getComputedStyle(button("close")).width).toBe("26px");
      expect(getComputedStyle(button("close")).height).toBe("26px");
      expect(getComputedStyle(button("close")).fontSize).toBe("18px");
      expect(getComputedStyle(button("close")).color).toBe(
        "var(--text-secondary)",
      );
      expect(getComputedStyle(field("case")).width).toBe("15px");
      expect(getComputedStyle(field("case")).height).toBe("15px");
      expect(getComputedStyle(field("case")).accentColor).toBe("var(--accent)");
      expect(getComputedStyle(field("case").closest("label")!).minHeight).toBe(
        "24px",
      );
    });

    it("uses tokens only, so switching the document theme leaves no stale skin", async () => {
      const user = userEvent.setup();
      const { panel, field } = await openPanel(user);
      const view = editorView();
      await user.keyboard("alpha");
      await waitFor(() =>
        expect(document.querySelectorAll(".cm-searchMatch")).toHaveLength(2),
      );
      const match = document.querySelector<HTMLElement>(".cm-searchMatch");
      if (!match) throw new Error("search match not rendered");
      expect(getComputedStyle(match).backgroundColor).toBe("var(--search-match)");

      // The panel rules must resolve every color through a token and carry no
      // light/dark branch: theme switches repaint through `[data-theme]`
      // without a reconfigure, so a baked color would linger.
      const css = [...document.head.querySelectorAll("style")]
        .map((tag) => tag.textContent ?? "")
        .join("\n");
      const escape = (name: string) =>
        name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rulesFor = (name: string) =>
        css.match(
          new RegExp(`[^{}]*\\.${escape(name)}[^{}]*\\{[^}]*\\}`, "g"),
        ) ?? [];
      const themeClass = view.themeClasses
        .split(/\s+/)
        .find((name) =>
          rulesFor(name).some(
            (rule) =>
              rule.includes(".cm-panel.cm-search") &&
              rule.includes("var(--surface)"),
          ),
        );
      expect(themeClass).toBeDefined();
      const themeRules = rulesFor(themeClass!);
      expect(themeRules.length).toBeGreaterThan(0);
      expect(
        themeRules.some((rule) =>
          /#[0-9a-f]{3,8}\b|rgba?\(|linear-gradient/i.test(rule),
        ),
      ).toBe(false);
      expect(
        themeRules.some((rule) => /\.cm-(?:light|dark)\b/.test(rule)),
      ).toBe(false);

      const root = document.documentElement;
      const previousTheme = root.getAttribute("data-theme");
      try {
        for (const theme of ["light", "dark"]) {
          root.dataset.theme = theme;
          expect(editorView()).toBe(view);
          expect(document.querySelector(".cm-panel.cm-search")).toBe(panel);
          expect(getComputedStyle(panel).backgroundColor).toBe(
            "var(--surface)",
          );
          expect(getComputedStyle(field("search")).backgroundColor).toBe(
            "var(--canvas)",
          );
          expect(getComputedStyle(match).backgroundColor).toBe(
            "var(--search-match)",
          );
        }
      } finally {
        if (previousTheme === null) delete root.dataset.theme;
        else root.dataset.theme = previousTheme;
      }
    });
  });

  it("restores the original selection and history after a shorter translation", () => {
    const source = "This is a test paragraph.\n\nThis is the final sentence.";
    const ref = createRef<MarkdownEditorHandle>();
    const rendered = renderEditor({ value: source }, ref);
    const view = editorView();
    view.dispatch({ changes: { from: 10, insert: "CUSTOM" }, selection: { anchor: 16 } });
    const edited = view.state.doc.toString();
    rendered.rerender(<MarkdownEditor {...rendered.props} ref={ref} value={edited} />);
    for (const value of ["短文\n\nThis is the final sentence.", "短文\n\n末尾"]) {
      rendered.rerender(
        <MarkdownEditor {...rendered.props} ref={ref} value={value} viewMode="reading" translationVisible />,
      );
      expect(view.state.doc.toString()).toBe(value);
    }
    rendered.rerender(<MarkdownEditor {...rendered.props} ref={ref} value={edited} />);
    expect(editorView()).toBe(view);
    expect(view.state.selection.main.head).toBe(16);
    expect(view.state.doc.toString()).toBe(edited);
    expect(ref.current!.undo()).toBe(true);
    expect(view.state.doc.toString()).toBe(source);
    expect(ref.current!.redo()).toBe(true);
    expect(view.state.doc.toString()).toBe(edited);
  });

  it("does not dispatch a translation or preview reconfigure during IME preedit", async () => {
    const rendered = renderEditor({ value: "Hello" });
    const view = editorView();
    content().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const dispatch = vi.spyOn(view, "dispatch");
    rendered.rerender(
      <MarkdownEditor {...rendered.props} value="你好" viewMode="reading" translationVisible />,
    );
    expect(dispatch).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("Hello");
    content().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await waitFor(() => expect(view.state.doc.toString()).toBe("你好"));
    expect(view.state.readOnly).toBe(true);
  });

  it("applies external value updates incrementally without replacing unchanged ranges", () => {
    const initial = "第一段内容\n\n第二段内容\n\n第三段内容\n";
    const rendered = renderEditor({ value: initial, viewMode: "reading" });
    const view = editorView();
    const dispatchSpy = vi.spyOn(view, "dispatch");

    const updated = "第一段内容\n\n第二段译文内容\n\n第三段内容\n";
    rendered.rerender(<MarkdownEditor {...rendered.props} value={updated} />);

    expect(view.state.doc.toString()).toBe(updated);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    const spec = dispatchSpy.mock.calls[0][0] as {
      changes: { from: number; to: number; insert: string };
    };
    expect(spec.changes).toEqual({
      from: initial.indexOf("内容\n\n第三段"),
      to: initial.indexOf("内容\n\n第三段"),
      insert: "译文",
    });
  });
});
