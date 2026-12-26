import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import BookmarkPanel from "./BookmarkPanel";
import type { Bookmark } from "./bookmarks";

const root = "/notes";
const file: Bookmark = { id: "a", root, kind: "file", value: "/notes/A.md" };
const folder: Bookmark = { id: "b", root, kind: "folder", value: "/notes/Journal" };
const search: Bookmark = { id: "c", root, kind: "search", value: "  Monday  ", title: "每周一" };
const group: Bookmark = { id: "d", root, kind: "group", value: "待整理" };

function setup(initial: readonly Bookmark[] = [], activePath: string | null = file.value,
  workspace: string | null = root) {
  const user = userEvent.setup();
  const onOpenFile = vi.fn();
  const onOpenFolder = vi.fn();
  const onOpenSearch = vi.fn();
  function Panel({ current }: { current: string | null }) {
    const [bookmarks, setBookmarks] = useState(initial);
    return <BookmarkPanel root={current} activePath={activePath} bookmarks={bookmarks}
      setBookmarks={setBookmarks} onOpenFile={onOpenFile} onOpenFolder={onOpenFolder}
      onOpenSearch={onOpenSearch} />;
  }
  const view = render(<Panel current={workspace} />);
  return {
    user, onOpenFile, onOpenFolder, onOpenSearch,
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
