import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentPort, WorkspaceSearchResult } from "../document/DocumentPort";
import WorkspaceSearch from "./WorkspaceSearch";

const workspace = { path: "/ws", title: "ws" };
const result: WorkspaceSearchResult = {
  matches: [
    { path: "/ws/a.md", line: 2, column: 0, text: "Hello 世界", matchLength: 5 },
    { path: "/ws/a.md", line: 4, column: 2, text: "再 Hello 一次", matchLength: 5 },
  ],
  truncated: false,
};

const portWith = (searchWorkspace: ReturnType<typeof vi.fn>) =>
  ({ searchWorkspace }) as unknown as DocumentPort;
const input = () => screen.getByRole("combobox", { name: "工作区全文搜索" });
const setQuery = (value: string) => fireEvent.change(input(), { target: { value } });
const finishDebounce = async () => act(async () => {
  vi.advanceTimersByTime(250);
  await Promise.resolve();
});

describe("WorkspaceSearch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("disables workspace search until a folder is open", () => {
    render(<WorkspaceSearch port={portWith(vi.fn())} workspace={null} onOpenResult={vi.fn()} />);
    expect(input()).toBeDisabled();
    expect(screen.getByPlaceholderText("打开文件夹后搜索全文")).toBeInTheDocument();
  });

  it("debounces queries and renders matching lines", async () => {
    const search = vi.fn().mockResolvedValue(result);
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={vi.fn()} />);

    setQuery("Hello");
    expect(search).not.toHaveBeenCalled();
    await finishDebounce();

    expect(search).toHaveBeenCalledWith("/ws", "Hello", expect.any(AbortSignal));
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.getAllByText("Hello")).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent("2 处匹配");
  });

  it("labels results with their file, line and text and marks the hit", async () => {
    const search = vi.fn().mockResolvedValue(result);
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={vi.fn()} />);

    setQuery("Hello");
    await finishDebounce();

    const option = screen.getByRole("option", { name: "a.md 第 2 行：Hello 世界" });
    expect(option.querySelector("mark.workspace-search-hit")).toHaveTextContent("Hello");
    expect(screen.getByRole("group", { name: "a.md" })).toContainElement(option);

    fireEvent.keyDown(input(), { key: "ArrowDown" });
    const active = screen.getAllByRole("option")[1];
    expect(active).toHaveAttribute("aria-selected", "true");
    expect(active.querySelector("mark.workspace-search-hit")).toHaveTextContent("Hello");
  });

  it("rejects stale responses after a newer query", async () => {
    let resolveFirst!: (value: WorkspaceSearchResult) => void;
    const search = vi.fn()
      .mockImplementationOnce(() => new Promise<WorkspaceSearchResult>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ matches: [], truncated: false });
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={vi.fn()} />);

    setQuery("old");
    await finishDebounce();
    setQuery("new");
    await finishDebounce();
    await act(async () => resolveFirst(result));

    expect(screen.queryByText("Hello")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("没有找到匹配内容");
  });

  it("cancels scans immediately on query replacement, Escape and unmount", async () => {
    const search = vi.fn(() => new Promise(() => {}));
    const panel = render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={vi.fn()} />);
    setQuery("one");
    await finishDebounce();
    const signal = (i: number) => (search.mock.calls[i] as unknown as [string, string, AbortSignal])[2];
    expect(signal(0)?.aborted).toBe(false);
    setQuery("two");
    expect(signal(0).aborted).toBe(true);
    await finishDebounce();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(signal(1).aborted).toBe(true);
    setQuery("three");
    await finishDebounce();
    panel.unmount();
    expect(signal(2).aborted).toBe(true);
  });

  it("does not open a previous match on Enter during the next debounce", async () => {
    const search = vi.fn().mockResolvedValue(result);
    const open = vi.fn();
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={open} />);
    setQuery("Hello");
    await finishDebounce();
    setQuery("new");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(open).not.toHaveBeenCalled();
  });

  it("highlights a clipped result without losing its original file column", async () => {
    const match = { ...result.matches[0], text: "…🌿Hello", column: 50_000, previewColumn: 2 };
    const search = vi.fn().mockResolvedValue({ matches: [match], truncated: false });
    const onOpenResult = vi.fn();
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={onOpenResult} />);
    setQuery("Hello");
    await finishDebounce();
    const option = screen.getByRole("option");
    expect(option.querySelector("mark")).toHaveTextContent("Hello");
    fireEvent.click(option);
    expect(onOpenResult).toHaveBeenCalledWith(match);
  });

  it("supports keyboard selection, opens a result, and closes with Escape", async () => {
    const search = vi.fn().mockResolvedValue(result);
    const onOpenResult = vi.fn();
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={onOpenResult} />);

    input().focus();
    setQuery("Hello");
    await finishDebounce();
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpenResult).toHaveBeenCalledWith(result.matches[1]);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input()).toHaveFocus();
  });

  it("reports search errors without replacing the query", async () => {
    const search = vi.fn().mockRejectedValue(new Error("read failed"));
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={vi.fn()} />);

    setQuery("failure");
    await finishDebounce();

    expect(screen.getByRole("alert")).toHaveTextContent("read failed");
    expect(input()).toHaveValue("failure");
  });

  it("does not open results while an IME composition is being confirmed", async () => {
    const search = vi.fn().mockResolvedValue(result);
    const onOpenResult = vi.fn();
    render(<WorkspaceSearch port={portWith(search)} workspace={workspace} onOpenResult={onOpenResult} />);

    setQuery("Hello");
    await finishDebounce();
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(event, "isComposing", { value: true });
    fireEvent(input(), event);

    expect(onOpenResult).not.toHaveBeenCalled();
  });
});

describe("sidebar search bookmarks", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens a saved query, bookmarks its trimmed text, and keeps matches when selecting a line", async () => {
    const search = vi.fn().mockResolvedValue(result);
    const bookmark = vi.fn();
    const open = vi.fn();
    const change = vi.fn();
    render(<WorkspaceSearch dedicated port={portWith(search)} workspace={workspace} onOpenResult={open}
      initialQuery="Hello" onQueryChange={change} onBookmark={bookmark} isBookmarked={text => text === "other"} />);
    expect(input()).toHaveValue("Hello");
    expect(screen.queryByRole("heading", { name: "搜索" })).toBeNull();
    await finishDebounce();
    fireEvent.click(screen.getByRole("button", { name: "将搜索加入书签" }));
    expect(bookmark).toHaveBeenCalledWith("Hello");
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(open).toHaveBeenCalledWith(result.matches[0]);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    setQuery(" other  ");
    expect(change).toHaveBeenCalledWith(" other  ");
    fireEvent.click(screen.getByRole("button", { name: "移除搜索书签" }));
    expect(bookmark).toHaveBeenLastCalledWith("other");
    setQuery("   ");
    expect(screen.queryByRole("button", { name: /书签/ })).toBeNull();
  });
});
