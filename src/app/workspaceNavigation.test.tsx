import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { OpenedFile } from "../document/types";
import AppShell from "./AppShell";

const file = (path: string, text: string): OpenedFile => ({
  path,
  text,
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

const workspacePort = () =>
  new MemoryDocumentPort(
    new Map([
      ["/notes/alpha.md", file("/notes/alpha.md", "Hello world")],
      ["/notes/drafts/gamma.md", file("/notes/drafts/gamma.md", "Draft")],
    ]),
    {
      workspace: { path: "/notes", title: "notes" },
      session: {
        recent: [],
        openPaths: ["/notes/alpha.md"],
        activePath: "/notes/alpha.md",
        workspacePath: "/notes",
      },
    },
  );

const quickSwitcher = () =>
  within(screen.getByRole("navigation", { name: "活动栏" })).getByRole("button", {
    name: "打开快速切换",
  });

const sidebar = () => within(screen.getByRole("complementary", { name: "侧栏" }));

describe("workspace navigation", () => {
  it("switches between the file tree and a dedicated full-text search view", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await screen.findByRole("tree", { name: "工作区文件" });

    await user.click(sidebar().getByRole("button", { name: "搜索", pressed: false }));
    expect(sidebar().queryByRole("heading", { name: "搜索" })).not.toBeInTheDocument();
    expect(sidebar().getByRole("button", { name: "设置" })).toBeVisible();
    expect(sidebar().queryByRole("tree")).not.toBeInTheDocument();
    const input = sidebar().getByRole("combobox", { name: "工作区全文搜索" });
    expect(input).toHaveFocus();

    await user.type(input, "Draft");
    const option = await sidebar().findByRole("option", { name: /gamma\.md.*Draft/ });
    await user.click(option);
    expect(await screen.findByRole("tab", { name: "gamma.md" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(sidebar().getByRole("button", { name: "文件列表" }));
    expect(await sidebar().findByRole("tree", { name: "工作区文件" })).toBeVisible();
  });

  it("opens files and creates Markdown documents from the quick switcher", async () => {
    const user = userEvent.setup();
    const port = workspacePort();
    render(<AppShell port={port} />);
    await screen.findByRole("tree", { name: "工作区文件" });

    const trigger = quickSwitcher();
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const input = within(dialog).getByRole("combobox", { name: "切换或创建文件" });
    expect(input).toHaveFocus();
    expect(await within(dialog).findByRole("option", { name: /drafts\/gamma\.md/ })).toBeVisible();

    await user.type(input, "drafts/gamma");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("tab", { name: "gamma.md" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    await user.click(trigger);
    const createDialog = await screen.findByRole("dialog", { name: "快速切换" });
    const createInput = within(createDialog).getByRole("combobox", { name: "切换或创建文件" });
    await user.type(createInput, "drafts/new-note");
    await user.keyboard("{Shift>}{Enter}{/Shift}");

    expect(await screen.findByRole("tab", { name: "new-note.md" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(port.openPath("/notes/drafts/new-note.md")).resolves.toMatchObject({
      text: "",
    });
    expect(screen.queryByRole("dialog", { name: "快速切换" })).not.toBeInTheDocument();
  });

  it("switches files directly from search without losing the current query", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await screen.findByRole("tree", { name: "工作区文件" });

    await user.click(sidebar().getByRole("button", { name: "搜索", pressed: false }));
    await user.type(sidebar().getByRole("combobox", { name: "工作区全文搜索" }), "Hello");
    await user.click(quickSwitcher());
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    expect(within(dialog).getByRole("combobox", { name: "切换或创建文件" })).toHaveFocus();
    await user.click(await within(dialog).findByRole("option", { name: /gamma\.md/ }));

    expect(await screen.findByRole("tab", { name: "gamma.md", selected: true })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "快速切换" })).not.toBeInTheDocument();
    expect(sidebar().getByRole("button", { name: "搜索", pressed: true })).toBeVisible();
    expect(sidebar().getByRole("combobox", { name: "工作区全文搜索" })).toHaveValue("Hello");
    expect(sidebar().queryByRole("tree")).not.toBeInTheDocument();
  });

  it("keeps bookmarks selected when the quick switcher opens a file", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await screen.findByRole("tree", { name: "工作区文件" });

    await user.click(sidebar().getByRole("button", { name: "书签" }));
    await user.click(quickSwitcher());
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    await user.click(await within(dialog).findByRole("option", { name: /gamma\.md/ }));

    expect(await screen.findByRole("tab", { name: "gamma.md", selected: true })).toBeVisible();
    expect(sidebar().getByRole("button", { name: "书签", pressed: true })).toBeVisible();
    expect(sidebar().getByRole("button", { name: "设置" })).toBeVisible();
    expect(sidebar().queryByRole("tree", { name: "工作区文件" })).not.toBeInTheDocument();
  });

  it("shares the same bookmark between the tab and file tree menus", async () => {
    const user = userEvent.setup();
    const port = workspacePort();
    render(<AppShell port={port} />);
    await sidebar().findByRole("treeitem", { name: "alpha.md" });
    const tab = await screen.findByRole("tab", { name: "alpha.md" });

    await user.pointer({ keys: "[MouseRight]", target: tab });
    await user.click(screen.getByRole("menuitem", { name: "加入书签" }));
    await waitFor(() => expect(port.session?.bookmarks).toEqual([
      expect.objectContaining({ kind: "file", root: "/notes", value: "/notes/alpha.md" }),
    ]));

    await user.click(sidebar().getByRole("button", { name: "书签" }));
    expect(sidebar().getByRole("button", { name: "alpha.md" })).toHaveAttribute("aria-current", "page");
    await user.click(sidebar().getByRole("button", { name: "文件列表" }));
    const row = await sidebar().findByRole("treeitem", { name: "alpha.md" });
    await user.pointer({ keys: "[MouseRight]", target: row });
    await user.click(screen.getByRole("menuitem", { name: "移除书签" }));
    await waitFor(() => expect(port.session?.bookmarks ?? []).toEqual([]));

    await user.pointer({ keys: "[MouseRight]", target: tab });
    expect(screen.getByRole("menuitem", { name: "加入书签" })).toBeEnabled();
  });

  it("restores a bookmarked search and runs it against the reopened workspace", async () => {
    const user = userEvent.setup();
    const port = workspacePort();
    const view = render(<AppShell port={port} />);
    await screen.findByRole("tree", { name: "工作区文件" });
    await user.click(sidebar().getByRole("button", { name: "搜索", pressed: false }));
    await user.type(sidebar().getByRole("combobox", { name: "工作区全文搜索" }), "Hello");
    await user.click(sidebar().getByRole("button", { name: "将搜索加入书签" }));
    await waitFor(() => expect(port.session?.bookmarks).toEqual([
      expect.objectContaining({ kind: "search", root: "/notes", value: "Hello" }),
    ]));
    view.unmount();

    render(<AppShell port={port} />);
    await screen.findByRole("tree", { name: "工作区文件" });
    await user.click(sidebar().getByRole("button", { name: "书签" }));
    await user.click(sidebar().getByRole("button", { name: "Hello" }));
    expect(sidebar().getByRole("button", { name: "搜索", pressed: true })).toBeVisible();
    expect(sidebar().getByRole("combobox", { name: "工作区全文搜索" })).toHaveValue("Hello");
    expect(await sidebar().findByRole("option", { name: /Hello world/ })).toBeVisible();
    expect(sidebar().getByRole("button", { name: "移除搜索书签", pressed: true })).toBeEnabled();
  });

  it("shows six file options before More and closes on an outside pointer press", async () => {
    const user = userEvent.setup();
    const files = Array.from({ length: 8 }, (_, index) => {
      const path = `/notes/note-${index + 1}.md`;
      return [path, file(path, "note")] as const;
    });
    const port = new MemoryDocumentPort(new Map(files), {
      workspace: { path: "/notes", title: "notes" },
      session: {
        recent: [],
        openPaths: ["/notes/note-1.md"],
        activePath: "/notes/note-1.md",
        workspacePath: "/notes",
      },
    });
    render(<AppShell port={port} />);

    await user.click(quickSwitcher());
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    await within(dialog).findAllByRole("option");
    expect(dialog.querySelectorAll(".file-switcher-list > [role='option']")).toHaveLength(6);
    expect(dialog.querySelector("details")).not.toHaveAttribute("open");
    expect(within(dialog).queryByRole("button", { name: "关闭快速切换" })).not.toBeInTheDocument();
    const current = within(dialog).getByRole("option", { name: "notes/note-1.md" });
    expect(current.querySelector(".file-switcher-option-name")).toHaveTextContent("note-1");
    expect(current.querySelector(".file-switcher-option-dir")).toHaveTextContent("notes");

    await user.click(within(dialog).getByText("更多…"));
    expect(within(dialog).getAllByRole("option")).toHaveLength(8);

    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 100,
      right: 400,
      bottom: 300,
      width: 300,
      height: 200,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(dialog, { clientX: 0, clientY: 0 });
    fireEvent.pointerUp(dialog, { clientX: 0, clientY: 0 });
    expect(screen.queryByRole("dialog", { name: "快速切换" })).not.toBeInTheDocument();
  });
});

it("the latest file click wins even if the earlier request returns first", async () => {
  const port = workspacePort();
  await port.chooseWorkspace();
  await port.createMarkdownFile("/notes", "beta.md");
  const user = userEvent.setup();
  render(<AppShell port={port} />);
  const tree = await sidebar().findByRole("tree", { name: "工作区文件" });
  await user.click(await within(tree).findByRole("treeitem", { name: "drafts" }));
  const target = await within(tree).findByRole("treeitem", { name: "gamma.md" });
  const second = within(tree).getByRole("treeitem", { name: "beta.md" });
  const resolvers: Array<() => void> = [];
  vi.spyOn(port, "openPath").mockImplementation(path => new Promise(resolve => {
    resolvers.push(() => resolve(file(path, "Read from " + path)));
  }));
  await user.click(target);
  await user.click(second);
  expect(resolvers).toHaveLength(2);
  await act(async () => { resolvers.forEach(resolve => resolve()); });
  expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName("beta.md");
  expect(screen.queryByRole("tab", { name: "gamma.md" })).toBeNull();
});

it("can return to an open note in the quick switcher when the original has gone offline", async () => {
  const port = workspacePort();
  const user = userEvent.setup();
  render(<AppShell port={port} />);
  await screen.findByRole("tab", { name: "alpha.md" });
  await user.click(await sidebar().findByRole("treeitem", { name: "drafts" }));
  await user.click(await sidebar().findByRole("treeitem", { name: "gamma.md" }));
  await screen.findByRole("tab", { name: "gamma.md", selected: true });
  port.removeFile("/notes/alpha.md");
  const read = vi.spyOn(port, "openPath");
  await user.click(quickSwitcher());
  const dialog = await screen.findByRole("dialog", { name: "快速切换" });
  await user.click(await within(dialog).findByRole("option", { name: "notes/alpha.md" }));
  expect(read).not.toHaveBeenCalled();
  expect(screen.getByRole("tab", { name: "alpha.md", selected: true })).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "快速切换" })).toBeNull();
});
