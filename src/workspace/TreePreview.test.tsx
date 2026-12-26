import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { DocumentSnapshot } from "../document/types";
import FileSidebar from "./FileSidebar";
import TreePreview from "./TreePreview";

const note = "/notes/Work/Today.md";
const draft = (path = note, text = "# 今天\n\n> 尚未保存"): DocumentSnapshot => ({
  id: "draft", path, title: "Today.md", text, savedText: "", status: "dirty",
  hasUtf8Bom: false, newline: "lf", modifiedUnixMs: 1, version: "1",
});

function setup(path = note, root = "/notes") {
  const port = new MemoryDocumentPort(new Map());
  const list = vi.spyOn(port, "listDirectory").mockResolvedValue([
    { name: "a.md", path: "/notes/Work/a.md", isDirectory: false },
    { name: "b.MARKDOWN", path: "/notes/Work/b.MARKDOWN", isDirectory: false },
    { name: "image.png", path: "/notes/Work/image.png", isDirectory: false },
    { name: "archive", path: "/notes/Work/archive", isDirectory: true },
  ]);
  const read = vi.spyOn(port, "readReference").mockResolvedValue("# 标题\n\n磁盘内容");
  const open = vi.spyOn(port, "openPath");
  const documents = vi.fn<() => readonly DocumentSnapshot[]>(() => []);
  function Tree({ visible = true, workspace = root }) {
    const host = useRef<HTMLDivElement>(null);
    return (
      <div ref={host}>
        <div className="file-tree-row" data-entry-path="/notes/Work" aria-expanded={false}>
          <span>箭头</span><span>目录</span>
        </div>
        <div className="file-tree-row" data-entry-path={path}><span>笔记</span></div>
        <div className="file-tree-row" data-entry-path="/notes/other.md">另一篇</div>
        <TreePreview host={host} root={{ path: workspace, title: "Notes" }}
          port={port} visible={visible} documents={documents} />
      </div>
    );
  }
  const view = render(<Tree />);
  return { list, read, open, documents, Tree, ...view };
}

const wait = async (ms = 700) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const tip = () => screen.queryByRole("tooltip");
const hover = (name: string, options = {}) =>
  fireEvent.pointerOver(screen.getByText(name), { pointerType: "mouse", ...options });

describe("TreePreview", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("previews a real tree entry without opening a tab or changing focus", async () => {
    const root = { path: "/notes", title: "Notes" };
    const path = "/notes/Today.md";
    const port = new MemoryDocumentPort(new Map([[path, {
      path, text: "# 今天\n\n试读内容", newline: "lf", hasUtf8Bom: false, modifiedUnixMs: 1, version: "1",
    }]]), { workspace: root });
    await port.chooseWorkspace();
    const open = vi.fn();
    function Explorer() {
      const host = useRef<HTMLDivElement>(null);
      return (
        <div ref={host}>
          <FileSidebar port={port} root={root} onOpenFile={open} onCloseWorkspace={vi.fn()} />
          <TreePreview host={host} root={root} port={port} visible documents={() => []} />
        </div>
      );
    }
    render(<Explorer />);
    await wait(1);
    const row = screen.getByRole("treeitem", { name: "Today.md" });
    row.focus();
    hover("Today", { ctrlKey: true });
    await wait();
    expect(tip()).toHaveTextContent("试读内容");
    expect(row).toHaveAttribute("aria-describedby", tip()!.id);
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute("aria-selected", "false");
    expect(open).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(tip()).toBeNull();
    expect(row).not.toHaveAttribute("aria-describedby");
  });

  it("counts direct folders and Markdown files after dwelling anywhere on a folder row", async () => {
    const { list, read, open, documents } = setup();
    hover("箭头");
    await wait(500);
    fireEvent.pointerOut(screen.getByText("箭头"), { relatedTarget: screen.getByText("目录") });
    hover("目录");
    await wait(149);
    expect(list).not.toHaveBeenCalled();
    await wait(1);
    expect(list).toHaveBeenCalledExactlyOnceWith("/notes", "Work");
    expect(tip()).toHaveTextContent("2 个文件，1 个文件夹");
    fireEvent.pointerOut(screen.getByText("目录"));
    expect(tip()).toBeNull();
    expect(documents).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("does no passive note reads and prefers the unsaved snapshot on a stationary modifier press", async () => {
    const { read, documents, open } = setup();
    documents.mockReturnValue([draft()]);
    hover("笔记");
    await wait(1500);
    expect(documents).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(tip()).toBeNull();
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    await wait();
    expect(tip()).toHaveTextContent("今天");
    expect(tip()).toHaveTextContent("尚未保存");
    expect(tip()).not.toHaveTextContent("/notes");
    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyUp(window, { key: "Meta" });
    expect(tip()).toBeNull();
    documents.mockReturnValue([draft(note, "")]);
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    await wait();
    expect(tip()).toHaveTextContent("空白笔记");
    expect(read).not.toHaveBeenCalled();
  });

  it("bounds text, renders markup inertly and reads only a root-relative Windows reference", async () => {
    const { read, open } = setup("c:\\Notes\\Work\\Demo.MARKDOWN", "C:/Notes/");
    read.mockResolvedValue("# 预览\n\n<img src='x'> [链接](https://example.test) " + "字".repeat(50_000));
    hover("笔记", { ctrlKey: true });
    await wait();
    expect(read).toHaveBeenCalledExactlyOnceWith("C:/Notes/", "Work/Demo.MARKDOWN", { preview: true });
    expect(tip()).toHaveTextContent("预览");
    expect(tip()).toHaveTextContent("<img");
    expect(tip()?.querySelector("img, a, input, button")).toBeNull();
    expect(tip()!.textContent!.length).toBeLessThan(2000);
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(tip()).toBeNull();
  });

  it("does not split an emoji at the display limit of an open buffer", async () => {
    const { read, documents } = setup();
    const prefix = "x".repeat(1199);
    documents.mockReturnValue([draft(note, prefix + "📘")]);
    hover("笔记", { metaKey: true });
    await wait();
    expect(tip()?.querySelector("div")?.textContent).toBe(prefix);
    expect(read).not.toHaveBeenCalled();
  });

  it("matches a Windows open buffer across path aliases", async () => {
    const { read, documents } = setup("C:/Notes/Today.md", "C:\\Notes");
    documents.mockReturnValue([draft("\\\\?\\c:\\NOTES\\today.md")]);
    hover("笔记", { metaKey: true });
    await wait();
    expect(tip()).toHaveTextContent("尚未保存");
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["/notes-copy/a.md", "/notes/../evil.md", "/notes/.private/a.md", "/notes/test.txt"])(
    "rejects an invalid entry before consulting either source (%s)", async path => {
      const { read, documents } = setup(path);
      hover("笔记", { ctrlKey: true });
      await wait();
      expect(read).not.toHaveBeenCalled();
      expect(documents).not.toHaveBeenCalled();
      expect(tip()).toBeNull();
    },
  );

  it("drops obsolete reads and rechecks open buffers when a disk request finishes", async () => {
    const { read, documents } = setup();
    let first!: (value: string) => void;
    let second!: (value: string) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { second = resolve; }));
    hover("笔记", { metaKey: true });
    await wait();
    hover("另一篇", { metaKey: true });
    await wait();
    documents.mockReturnValue([draft("/notes/other.md", "新内容")]);
    await act(async () => { second("旧内容"); });
    await act(async () => { first("第一篇"); });
    expect(tip()).toHaveTextContent("新内容");
    expect(tip()).not.toHaveTextContent(/旧内容|第一篇/);
    fireEvent.scroll(screen.getByText("另一篇"));
    expect(tip()).toBeNull();
  });

  it("discards late results on modifier release and when an entry disappears", async () => {
    const { read } = setup();
    let finish!: (value: string) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    hover("笔记", { metaKey: true });
    await wait();
    fireEvent.keyUp(window, { key: "Meta" });
    await act(async () => { finish("过期的内容"); });
    expect(tip()).toBeNull();
    hover("另一篇", { ctrlKey: true });
    await wait();
    expect(tip()).toHaveTextContent("磁盘内容");
    await act(async () => { screen.getByText("另一篇").remove(); });
    expect(tip()).toBeNull();
  });

  it("keeps reference errors private and allows another preview afterwards", async () => {
    const { read } = setup();
    read.mockRejectedValueOnce(new Error("Missing /secret/document.md"));
    hover("笔记", { metaKey: true });
    await wait();
    expect(tip()).toBeNull();
    expect(document.body).not.toHaveTextContent("/secret/");
    expect(screen.getByText("笔记").parentElement).not.toHaveAttribute("data-preview-active");
    hover("另一篇", { metaKey: true });
    await wait();
    expect(tip()).toHaveTextContent("磁盘内容");
  });

  it("cancels on release, touch, scroll, hidden panels, root changes and blur", async () => {
    const { read, list, rerender, Tree } = setup();
    hover("笔记", { ctrlKey: true });
    fireEvent.keyUp(window, { key: "Control" });
    await wait();
    hover("目录", { pointerType: "touch" });
    await wait();
    hover("目录");
    fireEvent.scroll(window);
    await wait();
    expect(list).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    hover("笔记", { ctrlKey: true });
    await wait();
    expect(tip()).toHaveTextContent("磁盘内容");
    fireEvent.blur(window);
    expect(tip()).toBeNull();
    hover("笔记", { ctrlKey: true });
    rerender(<Tree visible={false} />);
    await wait();
    rerender(<Tree />);
    hover("笔记", { ctrlKey: true });
    rerender(<Tree workspace="/elsewhere" />);
    await wait();
    expect(read).toHaveBeenCalledOnce();
    expect(tip()).toBeNull();
  });
});
