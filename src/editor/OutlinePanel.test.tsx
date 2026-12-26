import { createRef } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { OutlineHeading } from "./outline";
import OutlinePanel, { type OutlinePanelHandle } from "./OutlinePanel";

const leaf = (
  id: string,
  text: string,
  level: OutlineHeading["level"],
): OutlineHeading => ({
  id,
  text,
  level,
  from: 0,
  textFrom: 2,
  children: [],
});

const tree: ReadonlyArray<OutlineHeading> = [
  {
    ...leaf("alpha", "Alpha", 1),
    children: [
      {
        ...leaf("child", "Child", 2),
        children: [leaf("grandchild", "Grandchild", 3)],
      },
      leaf("second", "Second", 2),
    ],
  },
  leaf("omega", "Omega", 1),
];

const renderPanel = (
  overrides: Partial<React.ComponentProps<typeof OutlinePanel>> = {},
) => {
  const props = {
    headings: tree,
    collapsedIds: new Set<string>(),
    onToggle: vi.fn(),
    onCollapseAll: vi.fn(),
    onExpandAll: vi.fn(),
    onNavigate: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<OutlinePanel {...props} />) };
};

const rowOf = (name: string): HTMLElement => {
  const row = screen
    .getByText(name, { selector: ".outline-heading-button" })
    .closest<HTMLElement>(".outline-tree-row");
  if (!row) throw new Error(`no outline row for ${name}`);
  return row;
};

const rect = (top: number, bottom: number): DOMRect => ({
  x: 0,
  y: top,
  width: 0,
  height: bottom - top,
  top,
  bottom,
  left: 0,
  right: 0,
  toJSON: () => ({}),
});

describe("OutlinePanel", () => {
  it("skips unchanged headings when the toolbar updates", async () => {
    const user = userEvent.setup();
    const heading = leaf("stable", "Stable", 1);
    const readChildren = vi.fn(() => heading.children);
    const headings = [{ ...heading, get children() { return readChildren(); } }];
    const { props, rerender } = renderPanel({ headings });
    expect(screen.getByRole("treeitem", { name: "Stable" })).toBeVisible();
    readChildren.mockClear();
    rerender(<OutlinePanel {...props} autoScroll={false} />);
    expect(screen.getByRole("button", { name: "自动滚动至当前章节" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "筛选" }));
    await user.keyboard("{Escape}");
    expect(readChildren).not.toHaveBeenCalled();
  });

  it("moves the current location across long sibling lists without rerendering unrelated rows", () => {
    const readTitle = vi.fn(() => "Unrelated");
    const siblings = Array.from({ length: 300 }, (_, index) => leaf(String(index), String(index), 2));
    siblings[150] = { ...siblings[150], get text() { return readTitle(); } };
    const headings = [{ ...leaf("parent", "Parent", 1), children: siblings }];
    const { props, rerender, container } = renderPanel({ headings, activeId: "0" });
    expect(container.querySelector('[aria-current="location"]')).toHaveTextContent("0");
    readTitle.mockClear();
    rerender(<OutlinePanel {...props} activeId="299" />);
    expect(container.querySelectorAll('[aria-current="location"]')).toHaveLength(1);
    expect(container.querySelector('[aria-current="location"]')).toHaveTextContent("299");
    expect(readTitle).not.toHaveBeenCalled();
  });

  it("shows loading and empty states", () => {
    const loading = renderPanel({ headings: null });
    expect(screen.getByText("正在生成大纲…")).toBeVisible();
    loading.unmount();

    renderPanel({ headings: [] });
    expect(screen.getByText("当前文档没有标题")).toBeVisible();
  });

  it("keeps headings navigable while the rest of the outline is being generated", async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({ partial: true });
    expect(screen.getByRole("status")).toHaveTextContent("正在生成其余大纲");
    expect(screen.getByRole("button", { name: "全部折叠" })).toBeDisabled();
    await user.click(screen.getByRole("treeitem", { name: "Child" }));
    expect(props.onNavigate).toHaveBeenCalledWith(tree[0].children[0]);
  });

  it("renders an accessible nested document tree", () => {
    renderPanel();

    const outline = screen.getByRole("tree", { name: "文档大纲" });
    expect(within(outline).getAllByRole("treeitem")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "收起 Alpha" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("button", { name: "收起 Child" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("treeitem", { name: "Alpha" })).toHaveAttribute(
      "aria-level",
      "1",
    );
    expect(screen.getByRole("treeitem", { name: "Grandchild" })).toHaveAttribute(
      "aria-level",
      "3",
    );
  });

  it("marks only the active heading as the current location", () => {
    renderPanel({ activeId: "child" });

    const active = screen.getByRole("treeitem", { name: "Child" });
    expect(active).toHaveAttribute("aria-current", "location");
    expect(active.closest(".outline-heading-active")).not.toBeNull();
    expect(document.querySelectorAll(".outline-heading-active")).toHaveLength(1);
    expect(screen.getByRole("treeitem", { name: "Alpha" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByRole("treeitem", { name: "Grandchild" })).not
      .toHaveAttribute("aria-current");
  });

  it("leaves highlighting off when no active heading is supplied", () => {
    renderPanel();

    expect(document.querySelector(".outline-heading-active")).toBeNull();
    for (const item of screen.getAllByRole("treeitem")) {
      expect(item).not.toHaveAttribute("aria-current");
    }
  });

  it("ignores an active id that is not part of the outline", () => {
    renderPanel({ activeId: "stale-heading" });

    expect(document.querySelector(".outline-heading-active")).toBeNull();
    expect(document.querySelector("[data-current-ancestor]")).toBeNull();
  });

  it("marks the visible collapsed ancestor instead of expanding the tree", () => {
    const first = renderPanel({
      activeId: "grandchild",
      collapsedIds: new Set(["child"]),
    });

    // The current row is hidden and no branch expanded on its own.
    expect(screen.getByRole("button", { name: "展开 Child" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("treeitem", { name: "Grandchild" })).not
      .toBeInTheDocument();
    const ancestor = screen.getByRole("treeitem", {
      name: "Child，包含当前标题",
    });
    expect(ancestor).not.toHaveAttribute("aria-current");
    expect(document.querySelectorAll('[aria-current="location"]')).toHaveLength(0);
    expect(rowOf("Child")).toHaveAttribute("data-current-ancestor", "true");
    expect(rowOf("Child")).not.toHaveClass("outline-heading-active");
    // Expanded ancestors of the collapsed branch stay unmarked.
    expect(rowOf("Alpha")).not.toHaveAttribute("data-current-ancestor");
    expect(screen.getByRole("treeitem", { name: "Alpha" })).not.toHaveAttribute(
      "aria-label",
    );
    first.unmount();

    // Only the outermost visible collapsed ancestor is marked; branches
    // hidden beneath it stay hidden.
    renderPanel({
      activeId: "grandchild",
      collapsedIds: new Set(["alpha", "child"]),
    });
    expect(rowOf("Alpha")).toHaveAttribute("data-current-ancestor", "true");
    expect(screen.getByRole("treeitem", { name: "Alpha，包含当前标题" }))
      .toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: "Child" })).not
      .toBeInTheDocument();
  });

  it("reveals an off-screen active heading with a minimal scroll", () => {
    const { props, rerender } = renderPanel();
    const content = document.querySelector<HTMLElement>(".outline-content")!;
    Object.defineProperty(content, "scrollTop", {
      configurable: true,
      writable: true,
      value: 0,
    });
    content.style.paddingTop = "8px";
    content.style.paddingBottom = "8px";
    content.getBoundingClientRect = () => rect(0, 200);

    rowOf("Second").getBoundingClientRect = () => rect(260, 290);
    rerender(<OutlinePanel {...props} activeId="second" />);
    expect(content.scrollTop).toBe(98);

    // The panel never yanks itself back after the reader scrolls elsewhere.
    content.scrollTop = 0;
    rerender(
      <OutlinePanel {...props} activeId="second" headings={[...tree]} />,
    );
    expect(content.scrollTop).toBe(0);

    // Above the viewport, the first row lands on scrollTop 0: the 8px top
    // padding stays visible instead of being consumed by the scroll.
    rowOf("Omega").getBoundingClientRect = () => rect(-42, -12);
    content.scrollTop = 50;
    rerender(<OutlinePanel {...props} activeId="omega" />);
    expect(content.scrollTop).toBe(0);
  });

  it("does not scroll when the active heading is already visible", () => {
    const { props, rerender } = renderPanel();
    const content = document.querySelector<HTMLElement>(".outline-content")!;
    Object.defineProperty(content, "scrollTop", {
      configurable: true,
      writable: true,
      value: 24,
    });
    content.style.paddingTop = "8px";
    content.style.paddingBottom = "8px";
    content.getBoundingClientRect = () => rect(0, 200);
    rowOf("Child").getBoundingClientRect = () => rect(16, 46);

    rerender(<OutlinePanel {...props} activeId="child" />);
    expect(content.scrollTop).toBe(24);
  });

  it("reveals the marked collapsed ancestor when the current heading is hidden", () => {
    const { props, rerender } = renderPanel();
    const content = document.querySelector<HTMLElement>(".outline-content")!;
    Object.defineProperty(content, "scrollTop", {
      configurable: true,
      writable: true,
      value: 0,
    });
    content.style.paddingTop = "8px";
    content.style.paddingBottom = "8px";
    content.getBoundingClientRect = () => rect(0, 200);
    rowOf("Alpha").getBoundingClientRect = () => rect(300, 330);

    rerender(
      <OutlinePanel
        {...props}
        activeId="grandchild"
        collapsedIds={new Set(["alpha"])}
      />,
    );

    // The tree stays collapsed, the ancestor is marked and revealed with
    // the padded visible band (200 - 8 = 192).
    expect(content.scrollTop).toBe(138);
    expect(rowOf("Alpha")).toHaveAttribute("data-current-ancestor", "true");
    expect(screen.getByRole("treeitem", { name: "Alpha，包含当前标题" })).not
      .toHaveAttribute("aria-current");
    expect(screen.queryByRole("treeitem", { name: "Grandchild" })).not
      .toBeInTheDocument();

    // A marked ancestor that is already visible is left alone.
    rowOf("Alpha").getBoundingClientRect = () => rect(16, 46);
    content.scrollTop = 50;
    rerender(
      <OutlinePanel
        {...props}
        activeId="second"
        collapsedIds={new Set(["alpha"])}
      />,
    );
    expect(content.scrollTop).toBe(50);
  });

  it("keeps disclosure and navigation actions separate", async () => {
    const user = userEvent.setup();
    const { props } = renderPanel();

    await user.click(screen.getByRole("button", { name: "收起 Alpha" }));
    expect(props.onToggle).toHaveBeenCalledWith("alpha");
    expect(props.onNavigate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("treeitem", { name: "Alpha" }));
    expect(props.onNavigate).toHaveBeenCalledWith(tree[0]);
    expect(props.onToggle).toHaveBeenCalledOnce();
  });

  it("hides descendants for collapsed branches", () => {
    renderPanel({ collapsedIds: new Set(["alpha"]) });

    expect(screen.getByRole("button", { name: "展开 Alpha" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.queryByRole("treeitem", { name: "Child" })).not.toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "Omega" })).toBeVisible();
  });

  it("toggles between collapsing and expanding every parent", async () => {
    const user = userEvent.setup();
    const first = renderPanel();
    const collapseAll = screen.getByRole("button", { name: "全部折叠" });
    expect(collapseAll).toBeEnabled();
    expect(collapseAll).toHaveAttribute("aria-pressed", "false");
    await user.click(collapseAll);
    expect(first.props.onCollapseAll).toHaveBeenCalledOnce();
    expect(first.props.onExpandAll).not.toHaveBeenCalled();
    first.unmount();

    const second = renderPanel({ collapsedIds: new Set(["alpha", "child"]) });
    const expandAll = screen.getByRole("button", { name: "全部展开" });
    expect(expandAll).toBeEnabled();
    expect(expandAll).toHaveAttribute("aria-pressed", "true");
    await user.click(expandAll);
    expect(second.props.onExpandAll).toHaveBeenCalledOnce();
    expect(second.props.onCollapseAll).not.toHaveBeenCalled();
  });

  it("disables the toggle-all action when there are no parent headings", () => {
    renderPanel({ headings: [leaf("only", "Only", 1)] });

    expect(screen.getByRole("button", { name: "全部折叠" })).toBeDisabled();
  });

  it("exposes the current location to the header without duplicating its title button", () => {
    const ref = createRef<OutlinePanelHandle>();
    const { props, rerender } = renderPanel({ ref, activeId: "child", autoScroll: false });
    expect(screen.queryByRole("button", { name: "大纲" })).toBeNull();
    const tools = screen.getByRole("toolbar", { name: "大纲工具" });
    expect(within(tools).getAllByRole("button")).toHaveLength(3);
    act(() => ref.current!.focusCurrent());
    expect(screen.getByRole("treeitem", { name: "Child" })).toHaveFocus();
    rerender(<OutlinePanel {...props} collapsedIds={new Set(["alpha"])} />);
    act(() => ref.current!.focusCurrent());
    expect(screen.getByRole("treeitem", { name: "Alpha，包含当前标题" })).toHaveFocus();
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onNavigate).not.toHaveBeenCalled();
  });

  it("uses structural depth, even for a document starting at h3 and skipping h4", () => {
    renderPanel({ headings: [{ ...leaf("top", "Top", 3), children: [leaf("nested", "Nested", 5)] }] });
    expect(rowOf("Top").style.getPropertyValue("--outline-depth")).toBe("0");
    expect(rowOf("Nested").style.getPropertyValue("--outline-depth")).toBe("1");
    expect(rowOf("Nested")).toHaveAttribute("data-level", "5");
  });

  it("marks headings without following while disabled, then immediately reveals the current location", async () => {
    const user = userEvent.setup();
    const onAutoScrollChange = vi.fn();
    const { props, rerender } = renderPanel({ onAutoScrollChange });
    const button = screen.getByRole("button", { name: "自动滚动至当前章节" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    await user.click(button);
    expect(onAutoScrollChange).toHaveBeenCalledWith(false);
    expect(button).toHaveAttribute("aria-pressed", "false");
    const content = document.querySelector<HTMLElement>(".outline-content")!;
    content.getBoundingClientRect = () => rect(0, 200);
    rowOf("Omega").getBoundingClientRect = () => rect(255, 290);
    rerender(<OutlinePanel {...props} activeId="omega" />);
    expect(rowOf("Omega")).toHaveClass("outline-heading-active");
    expect(content.scrollTop).toBe(0);
    await user.click(button);
    expect(onAutoScrollChange).toHaveBeenLastCalledWith(true);
    expect(content.scrollTop).toBe(90);
  });

  it("supports keyboard navigation across structural rows and preserves disclosure behavior", async () => {
    const user = userEvent.setup();
    const { props } = renderPanel();
    screen.getByRole("treeitem", { name: "Alpha" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("treeitem", { name: "Child" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("treeitem", { name: "Grandchild" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(props.onToggle).toHaveBeenCalledWith("child");
    await user.keyboard("{End}{Enter}");
    expect(props.onNavigate).toHaveBeenCalledWith(tree[1]);
    await user.keyboard("{Home}");
    expect(screen.getByRole("treeitem", { name: "Alpha" })).toHaveFocus();
  });
});

describe("outline filtering", () => {
  const filterButton = () => screen.getByRole("button", { name: "筛选" });
  const filterInput = () => screen.getByRole("searchbox", { name: "筛选大纲" });
  const labels = () => screen.getAllByRole("treeitem").map((row) => row.textContent);

  it("leaves document folds untouched even when the filter field is still empty", async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({ collapsedIds: new Set(["child"]) });
    await user.click(filterButton());
    expect(labels()).toEqual(["Alpha", "Child", "Second", "Omega"]);
    await user.click(screen.getByRole("button", { name: "全部折叠" }));
    expect(labels()).toEqual(["Alpha", "Omega"]);
    expect(props.onCollapseAll).not.toHaveBeenCalled();
    await user.click(filterButton());
    expect(labels()).toEqual(["Alpha", "Child", "Second", "Omega"]);
  });

  it("restores the reader's manual scroll on clearing or closing a search with follow off", async () => {
    const user = userEvent.setup();
    renderPanel({ autoScroll: false });
    const content = document.querySelector<HTMLElement>(".outline-content")!;
    content.scrollTop = 140;
    await user.click(filterButton());
    await user.keyboard("grand");
    expect(content.scrollTop).toBe(0);
    await user.clear(filterInput());
    expect(content.scrollTop).toBe(140);
    await user.keyboard("omega{Escape}");
    expect(content.scrollTop).toBe(140);
  });

  it("shows matching descendants and ancestors even behind existing folds, and restores folds on Escape", async () => {
    const user = userEvent.setup();
    const { props } = renderPanel({ collapsedIds: new Set(["alpha", "child"]), activeId: "grandchild" });
    await user.click(filterButton());
    expect(filterInput()).toHaveFocus();
    expect(filterInput()).toHaveAttribute("placeholder", "搜索…");
    await user.type(filterInput(), "gRaNd");
    expect(labels()).toEqual(["Alpha", "Child", "Grandchild"]);
    const match = screen.getByRole("treeitem", { name: "Grandchild" });
    expect(match.querySelector("mark")).toHaveTextContent("Grand");
    expect(match).toHaveAttribute("aria-current", "location");
    await user.keyboard("{ArrowDown}");
    expect(match).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith(tree[0].children[0].children[0]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(filterButton()).toHaveFocus();
    expect(labels()).toEqual(["Alpha", "Omega"]);
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onExpandAll).not.toHaveBeenCalled();
  });

  it("treats punctuation as literal text and keeps the original heading when navigating", async () => {
    const user = userEvent.setup();
    const heading = {
      ...leaf("cpp", "C++ [a.b] (1) C++", 1), children: [leaf("other", "Other", 2)],
    };
    const { props } = renderPanel({ headings: [heading, leaf("decoy", "CCCC [azb]", 1)] });
    await user.click(filterButton());
    fireEvent.change(filterInput(), { target: { value: "[a.b] (1)" } });
    expect(labels()).toEqual([heading.text]);
    expect(screen.getByRole("treeitem").querySelector("mark")).toHaveTextContent("[a.b] (1)");
    fireEvent.change(filterInput(), { target: { value: "c++" } });
    expect(screen.getByRole("treeitem").querySelectorAll("mark")).toHaveLength(2);
    await user.keyboard("{Enter}");
    expect(vi.mocked(props.onNavigate).mock.calls[0][0]).toBe(heading);
  });

  it("keeps filtered folds local, reopens matches for a different query, and clears on tab change", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderPanel({ documentId: "one" });
    await user.click(filterButton());
    await user.keyboard("child");
    expect(labels()).toEqual(["Alpha", "Child", "Grandchild"]);
    await user.click(screen.getByRole("button", { name: "全部折叠" }));
    expect(labels()).toEqual(["Alpha"]);
    await user.click(screen.getByRole("button", { name: "全部展开" }));
    await user.click(screen.getByRole("button", { name: "收起 Child" }));
    expect(labels()).toEqual(["Alpha", "Child"]);
    expect(props.onToggle).not.toHaveBeenCalled();
    expect(props.onCollapseAll).not.toHaveBeenCalled();
    expect(props.onExpandAll).not.toHaveBeenCalled();
    await user.clear(filterInput());
    await user.type(filterInput(), "grand");
    expect(labels()).toEqual(["Alpha", "Child", "Grandchild"]);
    rerender(<OutlinePanel {...props} documentId="two" />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(filterButton()).toHaveAttribute("aria-pressed", "false");
    expect(labels()).toHaveLength(5);
  });

  it("preserves IME confirmation keys and updates a partial outline without losing input", async () => {
    const user = userEvent.setup();
    const { props, rerender } = renderPanel({ partial: true });
    await user.click(filterButton());
    await user.keyboard("中文");
    const field = filterInput();
    expect(screen.getByRole("button", { name: "全部折叠" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "自动滚动至当前章节" })).toBeEnabled();
    expect(screen.getByText("正在生成其余大纲…")).toBeVisible();
    fireEvent.keyDown(field, { key: "Escape", isComposing: true });
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(field).toHaveFocus();
    expect(props.onNavigate).not.toHaveBeenCalled();
    rerender(<OutlinePanel {...props} partial={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("没有匹配的标题");
    rerender(<OutlinePanel {...props} headings={[...tree, leaf("cn", "中文标题", 1)]} partial={false} />);
    expect(field).toHaveFocus();
    expect(field).toHaveValue("中文");
    expect(labels()).toEqual(["中文标题"]);
  });

  it("locates the current section from the header when a filter excluded it", async () => {
    const user = userEvent.setup();
    const ref = createRef<OutlinePanelHandle>();
    renderPanel({ ref, activeId: "omega" });
    await user.click(filterButton());
    await user.keyboard("child");
    expect(screen.queryByRole("treeitem", { name: "Omega" })).toBeNull();
    act(() => ref.current!.focusCurrent());
    expect(screen.getByRole("treeitem", { name: "Omega" })).toHaveFocus();
  });
});
