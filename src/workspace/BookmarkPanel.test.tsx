import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import { DEFAULT_SIDEBAR_PREFERENCES } from "../document/types";
import BookmarkPanel from "./BookmarkPanel";
import WorkspaceSidebar from "./WorkspaceSidebar";
import type { Bookmark } from "./bookmarks";
import { capturePassage } from "./passageAnchor";

const root = "/notes";
const file: Bookmark = { id: "a", root, kind: "file", value: "/notes/A.md" };
const folder: Bookmark = { id: "b", root, kind: "folder", value: "/notes/Journal" };
const search: Bookmark = { id: "c", root, kind: "search", value: "  Monday  ", title: "每周一" };
const group: Bookmark = { id: "d", root, kind: "group", value: "待整理" };
const excerpt = "  角动量\n\t 守恒定律  ";
const source = "引言\n".repeat(11) + excerpt + "\n".repeat(15) + excerpt + "例题";
const passageAt = (from: number): Bookmark => ({
  ...file, id: "p" + from, kind: "passage", anchor: capturePassage(source, from, from + excerpt.length)!,
});
const passage = passageAt(source.indexOf(excerpt));
const passageName = "角动量 守恒定律，A.md，第 12 行";

function setup(initial: readonly Bookmark[] = [], activePath: string | null = file.value,
  workspace: string | null = root) {
  const user = userEvent.setup();
  const onOpenFile = vi.fn();
  const onOpenPassage = vi.fn();
  const onOpenFolder = vi.fn();
  const onOpenSearch = vi.fn();
  function Panel({ current }: { current: string | null }) {
    const [bookmarks, setBookmarks] = useState(initial);
    return <BookmarkPanel root={current} activePath={activePath} bookmarks={bookmarks}
      setBookmarks={setBookmarks} onOpenFile={onOpenFile} onOpenPassage={onOpenPassage} onOpenFolder={onOpenFolder}
      onOpenSearch={onOpenSearch} />;
  }
  const view = render(<Panel current={workspace} />);
  return {
    user, onOpenFile, onOpenPassage, onOpenFolder, onOpenSearch,
    changeRoot: (current: string | null) => view.rerender(<Panel current={current} />),
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const action = (name: string) => screen.getByRole("menuitem", { name });

describe("BookmarkPanel", () => {
  it("explains the empty state and waits for a saved document", () => {
    setup([], null, null);
    expect(screen.getByText("已收藏")).toBeVisible();
    expect(screen.getByText("还没有书签")).toBeVisible();
    expect(screen.getByText(/保存/)).toBeVisible();
    expect(button("将当前文件加入书签")).toBeDisabled();
  });

  it("adds, opens and unmarks the current file without changing another workspace", async () => {
    const other = { ...file, id: "other", root: "/drafts", value: "/drafts/Other.md" };
    const { user, onOpenFile, changeRoot } = setup([other]);
    expect(screen.queryByText("Other.md")).not.toBeInTheDocument();
    await user.click(button("将当前文件加入书签"));
    expect(button("A.md")).toHaveAttribute("aria-current", "page");
    await user.click(button("A.md"));
    expect(onOpenFile).toHaveBeenCalledWith(file.value);
    await user.click(button("移除当前文件书签"));
    expect(screen.queryByText("A.md")).not.toBeInTheDocument();
    changeRoot(other.root);
    expect(button("Other.md")).toBeVisible();
  });

  it("opens repeated passages by their own anchors independently of the whole-file bookmark", async () => {
    const second = passageAt(source.lastIndexOf(excerpt));
    const { user, onOpenFile, onOpenPassage } = setup([file, passage, second]);
    const firstLink = button(passageName);
    const secondLink = button("角动量 守恒定律，A.md，第 28 行");
    expect(within(firstLink).getByText("角动量 守恒定律")).toBeVisible();
    expect(within(firstLink).getByText("A.md")).toBeVisible();
    expect(within(firstLink).getByText("第 12 行")).toBeVisible();
    expect(firstLink).toHaveAttribute("title", "角动量 守恒定律\n/notes/A.md · 第 12 行");
    expect(button("A.md")).toHaveAttribute("aria-current", "page");
    expect(firstLink).not.toHaveAttribute("aria-current");
    expect(secondLink).not.toHaveAttribute("aria-current");
    await user.click(firstLink);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onOpenPassage.mock.calls).toEqual([[passage], [second]]);
    expect(onOpenFile).not.toHaveBeenCalled();
    await user.click(button("移除当前文件书签"));
    expect(screen.queryByRole("button", { name: "A.md" })).not.toBeInTheDocument();
    expect(firstLink).toBeVisible();
    expect(secondLink).toBeVisible();
    expect(button("将当前文件加入书签")).toHaveAttribute("aria-pressed", "false");
  });

  it("renames, reorders, groups and removes a passage while retaining its source", async () => {
    const { user, onOpenPassage } = setup([file, passage, group]);
    button("A.md").focus();
    await user.keyboard("{ArrowDown}{F2}");
    expect(screen.getByRole("textbox", { name: "书签名称" })).toHaveValue("角动量 守恒定律");
    await user.keyboard("期末复习{Enter}");
    const name = "期末复习，A.md，第 12 行";
    expect(button(name)).toHaveFocus();
    expect(button(name)).toHaveAttribute("title", "期末复习\n角动量 守恒定律\n/notes/A.md · 第 12 行");
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await user.click(action("上移"));
    button("A.md").focus();
    await user.keyboard("{ArrowUp}");
    expect(button(name)).toHaveFocus();
    await user.click(button("书签操作：" + name));
    await user.click(action("移至书签组"));
    await user.selectOptions(screen.getByRole("combobox", { name: "目标书签组" }), "待整理");
    expect(button(name)).toHaveFocus();
    await user.click(button("待整理"));
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    await user.click(button("待整理"));
    await user.click(button(name));
    expect(onOpenPassage).toHaveBeenCalledExactlyOnceWith({ ...passage, title: "期末复习", parentId: group.id });
    await user.pointer({ keys: "[MouseRight]", target: button(name) });
    await user.click(action("移除书签"));
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(button("A.md")).toHaveAttribute("aria-current", "page");
  });

  it("uses the selected tail when the opening is blank and shows standalone Windows locations", async () => {
    const before = "背景\n".repeat(11);
    const text = before + " ".repeat(240) + "结论\n与讨论";
    const standalone = {
      ...passage, root: null, value: "C:\\备课\\第二章.markdown",
      anchor: capturePassage(text, before.length, text.length)!,
    };
    const { user, onOpenPassage, changeRoot } = setup([standalone], standalone.value);
    expect(screen.getByText("独立文件")).toBeVisible();
    const name = "结论 与讨论，第二章.markdown，第 12 行";
    expect(button(name)).toHaveAttribute("title", "结论 与讨论\nC:\\备课\\第二章.markdown · 第 12 行");
    changeRoot(null);
    await user.click(button(name));
    expect(onOpenPassage).toHaveBeenCalledExactlyOnceWith(standalone);
  });

  it("forwards the selected passage through the sidebar and falls back to opening its file", async () => {
    const user = userEvent.setup();
    const standalone = { ...passage, root: null };
    const props = {
      port: new MemoryDocumentPort(new Map()), root: null, visible: true, view: "bookmarks" as const,
      preferences: DEFAULT_SIDEBAR_PREFERENCES, setPreferences: vi.fn(),
      bookmarks: [standalone], setBookmarks: vi.fn(), folders: [], activePath: null, documents: () => [],
      onView: vi.fn(), onReveal: vi.fn(), onOpenFile: vi.fn(), onOpenCreatedNote: vi.fn(),
      onSearchResult: vi.fn(), onNewNote: vi.fn(), onChoose: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(),
      onForget: vi.fn(), onMoved: vi.fn(), onTrashed: vi.fn(), onSettings: vi.fn(),
    };
    const onOpenPassage = vi.fn();
    const { rerender } = render(<WorkspaceSidebar {...props} onOpenPassage={onOpenPassage} />);
    await user.click(button(passageName));
    expect(onOpenPassage).toHaveBeenCalledExactlyOnceWith(standalone);
    expect(props.onOpenFile).not.toHaveBeenCalled();
    rerender(<WorkspaceSidebar {...props} />);
    await user.click(button(passageName));
    expect(props.onOpenFile).toHaveBeenCalledExactlyOnceWith(file.value);
  });

  it("keeps standalone files reachable and sends folders and searches to their respective views", async () => {
    const { user, onOpenFile, onOpenSearch, onOpenFolder, changeRoot } =
      setup([search, folder], "/outside/A.markdown");
    await user.click(button("将当前文件加入书签"));
    expect(screen.getByText("独立文件")).toBeVisible();
    await user.click(button("Journal"));
    await user.click(button("每周一"));
    expect(onOpenFolder).toHaveBeenCalledWith(folder.value);
    expect(onOpenSearch).toHaveBeenCalledWith(search.value);
    changeRoot(null);
    expect(screen.queryByText("Journal")).not.toBeInTheDocument();
    await user.click(button("A.markdown"));
    expect(onOpenFile).toHaveBeenCalledWith("/outside/A.markdown");
    await user.click(button("移除当前文件书签"));
    expect(screen.getByText("还没有书签")).toBeVisible();
  });

  it("edits titles from the keyboard without committing an IME confirmation or renaming the file", async () => {
    const { user, onOpenFile } = setup([file]);
    button("A.md").focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(action("重命名")).toHaveFocus();
    await user.keyboard("{Enter}");
    const input = screen.getByRole("textbox", { name: "书签名称" });
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, "读书笔记");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(input).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(button("读书笔记")).toHaveFocus();
    await user.click(button("读书笔记"));
    expect(onOpenFile).toHaveBeenCalledWith(file.value);
    await user.pointer({ keys: "[MouseRight]", target: button("读书笔记") });
    await user.click(action("移除书签"));
    expect(screen.getByText("还没有书签")).toBeVisible();
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });

  it("creates, collapses and dissolves a group while keeping the child accessible", async () => {
    const { user } = setup([file]);
    await user.click(button("新建书签组"));
    await user.type(screen.getByRole("textbox", { name: "书签组名称" }), "本周{Enter}");
    await user.click(button("书签操作：A.md"));
    await user.click(action("移至书签组"));
    const select = screen.getByRole("combobox", { name: "目标书签组" });
    await user.selectOptions(select, within(select).getByRole("option", { name: "本周" }));
    await user.click(button("本周"));
    expect(screen.queryByText("A.md")).not.toBeInTheDocument();
    await user.click(button("书签操作：本周"));
    await user.click(action("解散书签组"));
    expect(button("A.md")).toBeVisible();
    expect(screen.queryByText("本周")).not.toBeInTheDocument();
  });

  it("moves only siblings and disables unavailable moves", async () => {
    const { user } = setup([file, group, { ...folder, parentId: group.id }]);
    await user.click(button("书签操作：A.md"));
    expect(action("上移")).toBeDisabled();
    await user.click(action("下移"));
    const names = screen.getAllByRole("button").map(item => item.textContent).filter(Boolean);
    expect(names.indexOf("Journal")).toBeLessThan(names.indexOf("A.md"));
    await user.click(button("书签操作：Journal"));
    expect(action("上移")).toBeDisabled();
    expect(action("下移")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(button("书签操作：Journal")).toHaveFocus();
  });

  it("keeps keyboard focus after cancelling a rename and reveals moves into collapsed subgroups", async () => {
    const nested = { ...group, id: "nested", value: "本周", parentId: group.id };
    const { user } = setup([group, nested, file]);
    await user.click(button("待整理"));
    await user.keyboard("{ArrowDown}{F2}");
    expect(screen.getByRole("textbox", { name: "书签名称" })).toHaveFocus();
    await user.keyboard("discard{Escape}");
    expect(button("A.md")).toHaveFocus();
    await user.click(button("书签操作：A.md"));
    await user.click(action("移至书签组"));
    await user.selectOptions(screen.getByRole("combobox"), "待整理 / 本周");
    expect(button("待整理")).toHaveAttribute("aria-expanded", "true");
    expect(button("本周")).toHaveAttribute("aria-expanded", "true");
    expect(button("A.md")).toHaveFocus();
  });
});
