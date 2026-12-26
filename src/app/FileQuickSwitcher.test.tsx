import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { OpenedFile } from "../document/types";
import FileQuickSwitcher from "./FileQuickSwitcher";

const workspace = { path: "/notes", title: "notes" };

const file = (path: string): OpenedFile => ({
  path,
  text: "",
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

const makePort = (count: number) =>
  new MemoryDocumentPort(
    new Map(
      Array.from({ length: count }, (_, index) => {
        const path = `/notes/note-${index + 1}.md`;
        return [path, file(path)] as const;
      }),
    ),
    { workspace },
  );

type SwitcherProps = ComponentProps<typeof FileQuickSwitcher>;

const renderSwitcher = async (overrides: Partial<SwitcherProps> = {}) => {
  const port = overrides.port ?? makePort(9);
  if (overrides.workspace !== null) await port.chooseWorkspace();
  const props = {
    open: true,
    port,
    workspace,
    additionalPaths: [],
    onOpenFile: vi.fn().mockResolvedValue(undefined),
    onClose: vi.fn(),
    ...overrides,
  };
  const view = await act(async () => render(<FileQuickSwitcher {...props} />));
  return { ...view, props };
};

const input = () => screen.getByRole("combobox", { name: "切换或创建文件" });
const listbox = () => screen.findByRole("listbox", { name: "文件列表" });

describe("FileQuickSwitcher beyond the first six options", () => {
  it("keeps ids, aria-selected and aria-activedescendant global across 更多", async () => {
    const scrolledIds: string[] = [];
    const scrollDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value(this: Element) {
        scrolledIds.push(this.id);
      },
    });

    try {
      await renderSwitcher();
      const list = await listbox();
      await waitFor(() =>
        expect(list.querySelectorAll('[role="option"]')).toHaveLength(9),
      );
      const box = input();
      box.focus();

      for (let step = 0; step < 6; step += 1) {
        fireEvent.keyDown(box, { key: "ArrowDown" });
      }

      const details = list.querySelector("details");
      await waitFor(() => expect(details).toHaveAttribute("open"));

      const seventh = document.getElementById(`${list.id}-6`);
      expect(seventh).not.toBeNull();
      expect(seventh).toHaveAttribute("aria-label", "notes/note-7.md");
      expect(seventh).toHaveAttribute("aria-selected", "true");
      expect(box).toHaveAttribute("aria-activedescendant", `${list.id}-6`);
      await waitFor(() => expect(scrolledIds.at(-1)).toBe(`${list.id}-6`));

      const ids = [...list.querySelectorAll<HTMLElement>('[role="option"]')].map(
        (option) => option.id,
      );
      expect(new Set(ids).size).toBe(ids.length);
      expect(list.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);

      fireEvent.keyDown(box, { key: "ArrowDown" });
      const eighth = document.getElementById(`${list.id}-7`);
      expect(eighth).not.toBeNull();
      expect(eighth).toHaveAttribute("aria-label", "notes/note-8.md");
      expect(eighth).toHaveAttribute("aria-selected", "true");
      expect(seventh).toHaveAttribute("aria-selected", "false");
      expect(box).toHaveAttribute("aria-activedescendant", `${list.id}-7`);
      await waitFor(() => expect(scrolledIds.at(-1)).toBe(`${list.id}-7`));
      expect(details).toHaveAttribute("open");
    } finally {
      if (scrollDescriptor) {
        Object.defineProperty(Element.prototype, "scrollIntoView", scrollDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    }
  });
});

describe("FileQuickSwitcher", () => {
  it("focuses the text field without rendering close or clear controls", async () => {
    const { props } = await renderSwitcher({ port: makePort(1) });
    const box = input();
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("type", "text");
    expect(box.parentElement?.querySelector("button, svg")).toBeNull();
    fireEvent.change(box, { target: { value: "note" } });
    expect(box.parentElement?.querySelector("button, svg")).toBeNull();
    expect(box).toHaveFocus();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("closes on a complete backdrop press but never a drag across the dialog or a cancelled press", async () => {
    const { props } = await renderSwitcher({ port: makePort(1) });
    const dialog = screen.getByRole("dialog", { name: "快速切换" });
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 400, 250));
    const inside = { clientX: 120, clientY: 125 };
    const outside = { clientX: 90, clientY: 130 };
    fireEvent.pointerDown(input(), inside);
    fireEvent.pointerUp(dialog, outside);
    fireEvent.pointerDown(dialog, outside);
    fireEvent.pointerUp(dialog, inside);
    fireEvent.pointerDown(dialog, outside);
    fireEvent.pointerCancel(dialog);
    fireEvent.pointerUp(dialog, outside);
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(dialog, outside);
    fireEvent.pointerUp(dialog, outside);
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onOpenFile).not.toHaveBeenCalled();
  });

  it("puts the file name above the directory and keeps the complete accessible label", async () => {
    await renderSwitcher({
      port: makePort(0),
      additionalPaths: ["/notes/learning/人工智能题库/题目复核记录.markdown", "/notes/chart.png"],
    });
    const label = "notes/learning/人工智能题库/题目复核记录.markdown";
    const item = screen.getByRole("option", { name: label });
    expect(item).toHaveAttribute("title", label);
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(item.firstElementChild).toHaveClass("file-switcher-option-name");
    expect(item.firstElementChild).toHaveTextContent(/^题目复核记录$/);
    expect(item.lastElementChild).toHaveClass("file-switcher-option-dir");
    expect(item.lastElementChild).toHaveTextContent(/^learning\/人工智能题库$/);
    fireEvent.change(input(), { target: { value: "人工智能题库/题目复核" } });
    expect(item.querySelector(".file-switcher-option-name mark")).toHaveTextContent("题目复核");
    expect(item.querySelector(".file-switcher-option-dir mark")).toHaveTextContent("人工智能题库");
    const create = screen.getByRole("option", { name: "创建 notes/人工智能题库/题目复核.md" });
    expect(create.firstElementChild).toHaveTextContent(/^创建 题目复核$/);
    expect(create.lastElementChild).toHaveTextContent(/^人工智能题库$/);
  });

  it("distinguishes same-named files in different folders and opens the selected directory's file", async () => {
    const { props } = await renderSwitcher({
      port: makePort(0),
      additionalPaths: ["/notes/总结.md", "/notes/物理/总结.md", "/tmp/备份/总结.md"],
    });
    const items = screen.getAllByRole("option");
    expect(items.map(row => row.firstElementChild?.textContent)).toEqual(["总结", "总结", "总结"]);
    expect(items.map(row => row.lastElementChild?.textContent)).toEqual(["notes", "物理", "/tmp/备份"]);
    fireEvent.click(items[1].lastElementChild!);
    await waitFor(() => expect(props.onOpenFile).toHaveBeenCalledWith("/notes/物理/总结.md", expect.any(Function)));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("offers a workspace chooser and only saved Markdown paths when there is no open folder", async () => {
    const onOpenFolder = vi.fn();
    const { props } = await renderSwitcher({
      workspace: null,
      onOpenFolder,
      onReveal: vi.fn(),
      additionalPaths: ["/tmp/work.md", "/tmp/img.png"],
    });
    expect(screen.getByRole("option", { name: "/tmp/work.md" })).toBeVisible();
    expect(screen.queryByText("创建")).not.toBeInTheDocument();
    fireEvent.keyDown(input(), { key: "ArrowRight" });
    expect(screen.queryByRole("menuitem", { name: "在文件夹中显示" })).not.toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.change(input(), { target: { value: "unseen" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(props.onOpenFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开文件夹" }));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(onOpenFolder).toHaveBeenCalledOnce();
  });

  it("opens the selected result with Cmd or Ctrl, leaves IME confirmations alone and handles Escape", async () => {
    const { props } = await renderSwitcher({ port: makePort(2) });
    await listbox();
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
    expect(props.onOpenFile).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(props.onOpenFile).toHaveBeenCalledWith("/notes/note-2.md", expect.any(Function));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(2));
    expect(props.onOpenFile).toHaveBeenLastCalledWith("/notes/note-1.md", expect.any(Function));
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(3);
  });

  it("only opens the action menu at the end of input and returns focus on Escape", async () => {
    const user = userEvent.setup();
    const onReveal = vi.fn();
    const onBookmark = vi.fn();
    const { props } = await renderSwitcher({
      port: makePort(2),
      onReveal,
      isBookmarked: path => path === "/notes/note-2.md",
      onBookmark,
    });
    await listbox();
    const box = input() as HTMLInputElement;
    await user.type(box, "note");
    box.setSelectionRange(1, 1);
    await user.keyboard("{ArrowRight}");
    expect(box.selectionStart).toBe(2);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    box.setSelectionRange(0, 4);
    fireEvent.keyDown(box, { key: "ArrowRight" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    box.setSelectionRange(4, 4);
    fireEvent.keyDown(box, { key: "ArrowRight", shiftKey: true });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await act(async () => user.keyboard("{ArrowDown}{ArrowRight}"));
    expect(screen.getByRole("menu", { name: "搜索菜单" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "在新标签页中打开" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "在文件夹中显示" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(box).toHaveFocus();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "搜索菜单" }));
    await user.click(screen.getByRole("menuitem", { name: "移除书签" }));
    expect(onBookmark).toHaveBeenCalledWith("/notes/note-2.md");
    expect(box).toHaveFocus();
    await user.keyboard("{ArrowRight}{End}{Enter}");
    expect(await navigator.clipboard.readText()).toBe("/notes/note-2.md");
    await user.keyboard("{ArrowRight}{ArrowDown}{Enter}");
    expect(onReveal).toHaveBeenCalledWith("/notes/note-2.md");
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("offers bookmark and copy actions on a recent file without revealing it in the active root", async () => {
    const onBookmark = vi.fn();
    await renderSwitcher({
      port: makePort(1),
      additionalPaths: ["/external/saved.md"],
      onBookmark,
      onReveal: vi.fn(),
    });
    fireEvent.contextMenu(screen.getByRole("option", { name: "/external/saved.md" }));
    expect(screen.queryByRole("menuitem", { name: "在文件夹中显示" })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "复制路径" })).toBeEnabled();
    fireEvent.click(screen.getByRole("menuitem", { name: "加入书签" }));
    expect(onBookmark).toHaveBeenCalledWith("/external/saved.md");
    expect(input()).toHaveFocus();
  });

  it("keeps the list failure visible and never creates files from an unavailable index", async () => {
    const port = makePort(1);
    vi.spyOn(port, "listReferenceFiles").mockRejectedValue(new Error("read failed"));
    const create = vi.spyOn(port, "createMarkdownFile");
    const { props } = await renderSwitcher({
      port, additionalPaths: ["/notes/note-1.md"],
    });
    expect(screen.getByRole("alert")).toHaveTextContent("无法读取文件列表");
    expect(screen.queryByText("创建")).not.toBeInTheDocument();
    fireEvent.change(input(), { target: { value: "note" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(create).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Enter" });
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(props.onOpenFile).toHaveBeenCalledWith("/notes/note-1.md", expect.any(Function));
    expect(screen.queryByText("正在读取文件列表…")).not.toBeInTheDocument();
  });

  it("reports a duplicate created after indexing without overwriting or opening it", async () => {
    const port = makePort(0);
    const { props } = await renderSwitcher({ port });
    expect(input()).toHaveAttribute("aria-expanded", "false");
    await port.createMarkdownFile("/notes", "new.md");
    fireEvent.change(input(), { target: { value: "new" } });
    expect(input()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("option", { name: "创建 notes/new.md" })).toHaveTextContent("创建 new");
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(await screen.findByRole("alert")).toHaveTextContent("同名文件或文件夹已存在");
    expect(props.onOpenFile).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(input()).toHaveFocus();
  });

  it("invalidates pending opens and ignores their eventual completion in a new dialog", async () => {
    let finish!: () => void;
    let stillWanted!: () => boolean;
    const { props, rerender } = await renderSwitcher({
      port: makePort(1),
      onOpenFile: (_path, current) => {
        stillWanted = current;
        return new Promise<void>(resolve => { finish = resolve; });
      },
    });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(stillWanted()).toBe(true);
    rerender(<FileQuickSwitcher {...props} open={false} />);
    expect(stillWanted()).toBe(false);
    await act(async () => rerender(<FileQuickSwitcher {...props} />));
    await act(async () => finish());
    expect(stillWanted()).toBe(false);
    expect(screen.getByRole("dialog", { name: "快速切换" })).toHaveAttribute("aria-busy", "false");
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("uses a bounded inventory, allows immediate recent-file selection and delays creation until loaded", async () => {
    const port = makePort(2);
    let finish!: (index: Awaited<ReturnType<typeof port.listReferenceFiles>>) => void;
    const inventory = vi.spyOn(port, "listReferenceFiles").mockImplementation(
      () => new Promise(resolve => { finish = resolve; }),
    );
    const create = vi.spyOn(port, "createMarkdownFile");
    const { props } = await renderSwitcher({ port, additionalPaths: ["/notes/note-1.md"] });
    expect(inventory).toHaveBeenCalledWith("/notes");
    expect(screen.getByText("正在读取文件列表…")).toBeVisible();
    expect(screen.getByRole("option", { name: "notes/note-1.md" })).toBeVisible();
    fireEvent.change(input(), { target: { value: "note-2" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(create).not.toHaveBeenCalled();
    await act(async () => finish({ paths: ["note-1.md", "note-2.md"], truncated: true }));
    expect(screen.getByText(/仅显示部分文件/)).toBeVisible();
    expect(screen.getByRole("option", { name: "notes/note-2.md" })).toBeVisible();
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(input(), { target: { value: "note" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledWith("/notes", "note.md");
    expect(props.onOpenFile).toHaveBeenCalledWith("/notes/note.md", expect.any(Function));
  });

  it("ignores a late file creation after closing and reopening the switcher", async () => {
    const port = makePort(1);
    let finish!: () => void;
    const create = port.createMarkdownFile.bind(port);
    vi.spyOn(port, "createMarkdownFile").mockImplementation(async (...args) => {
      await new Promise<void>(resolve => { finish = resolve; });
      return create(...args);
    });
    const { props, rerender } = await renderSwitcher({ port });
    await listbox();
    fireEvent.change(input(), { target: { value: "created" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    rerender(<FileQuickSwitcher {...props} open={false} />);
    rerender(<FileQuickSwitcher {...props} />);
    await listbox();
    await act(async () => finish());
    expect(props.onOpenFile).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(input()).toHaveFocus();
    expect(input()).toHaveValue("");
  });
});
