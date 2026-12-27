import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { OpenedFile } from "../document/types";
import AppShell from "./AppShell";

const { startDragging } = vi.hoisted(() => ({ startDragging: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    startDragging,
    toggleMaximize: vi.fn(),
    minimize: vi.fn(),
    close: vi.fn(),
  }),
}));

vi.mock("./updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./updates")>();
  return {
    ...actual,
    checkUpdate: vi.fn().mockResolvedValue({ status: "unsupported" }),
  };
});

const file = (path: string, text = "saved"): OpenedFile => ({
  path,
  text,
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

// The header reads the platform from the user agent (see
// src/document/platform.ts); jsdom's UA reflects the host OS, so pin one per
// render to keep the tests platform-independent.
const originalUserAgent = navigator.userAgent;

const stubUserAgent = (value: string) =>
  Object.defineProperty(window.navigator, "userAgent", {
    value,
    configurable: true,
  });

afterEach(() => {
  stubUserAgent(originalUserAgent);
  startDragging.mockClear();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

// The custom file header replaces the native menu bar on non-macOS native
// builds: no header text buttons (fileActionsInHeader is false in
// production), the file menu and window-level shortcuts take over. Linux
// additionally drops the window title (its window is undecorated); Windows
// keeps the standard decorations and the title.
const renderLinuxHeader = (port: MemoryDocumentPort) => {
  stubUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
  return render(
    <AppShell port={port} fileActionsInHeader={false} customFileHeader />,
  );
};

const renderWindowsHeader = (port: MemoryDocumentPort) => {
  stubUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  return render(
    <AppShell port={port} fileActionsInHeader={false} customFileHeader />,
  );
};

const titlebar = () => screen.getByRole("banner", { name: "应用标题栏" });
const fileMenuToggle = () =>
  within(titlebar()).getByRole("button", { name: "文件" });
const activityRail = () =>
  screen.getByRole("navigation", { name: "活动栏" });
const railButton = (name: string) =>
  within(activityRail()).getByRole("button", { name });
const settingsButton = () =>
  within(screen.getByRole("complementary", { name: "侧栏" })).getByRole("button", { name: "设置" });

const editorText = () => screen.getByRole("textbox", { name: "Markdown 编辑器" });
const replaceEditorText = (text: string) => {
  const view = EditorView.findFromDOM(editorText());
  if (!view) throw new Error("EditorView not found");
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
};

describe("AppShell custom file header", () => {
  it("drops the window title and the header text buttons on Linux", () => {
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    expect(within(titlebar()).queryByText("Opus")).not.toBeInTheDocument();
    const toggle = fileMenuToggle();
    expect(toggle).toHaveAttribute("aria-haspopup", "menu");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      within(titlebar()).queryByRole("button", { name: "新建" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "另存为…" }),
    ).not.toBeInTheDocument();
    expect(
      within(titlebar()).queryByRole("button", { name: "设置" }),
    ).not.toBeInTheDocument();
    expect(
      within(titlebar()).getByRole("button", { name: "收起侧栏" }),
    ).toBeVisible();
    expect(settingsButton()).toBeVisible();
    expect(railButton("打开快速切换")).toBeVisible();
    expect(railButton("Ask Opus")).toBeVisible();
    expect(within(activityRail()).queryByRole("button", { name: "文件" })).not.toBeInTheDocument();
    expect(within(activityRail()).queryByRole("button", { name: "搜索" })).not.toBeInTheDocument();
    expect(
      within(activityRail()).queryByRole("button", { name: "收起侧栏" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the window title and the file menu on Windows", async () => {
    const user = userEvent.setup();
    renderWindowsHeader(new MemoryDocumentPort(new Map()));

    // Windows keeps the standard OS decorations, so the title stays.
    expect(within(titlebar()).getByText("Opus")).toBeInTheDocument();

    await user.click(fileMenuToggle());
    const menu = screen.getByRole("menu", { name: "文件" });
    expect(fileMenuToggle()).toHaveAttribute("aria-expanded", "true");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "新建",
      "打开文件",
      "打开文件夹",
      "另存为…",
    ]);
  });

  it("opens the settings dialog from the sidebar on Windows", async () => {
    const user = userEvent.setup();
    renderWindowsHeader(
      new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]])),
    );
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    await screen.findByRole("tab", { name: /a\.md/ });

    await user.click(settingsButton());

    expect(await screen.findByRole("dialog", { name: "设置" })).toBeVisible();
  });

  it("keeps the custom file menu available alongside the expanded sidebar tools", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(
      new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]])),
    );
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));

    const actions = within(titlebar()).getByLabelText("右侧栏工具");
    expect(within(actions).getByRole("button", { name: "Ask Opus" })).toBeVisible();
    expect(railButton("Ask Opus")).toBeVisible();
    expect(within(titlebar()).queryByRole("button", { name: "更多文档操作" })).toBeNull();
    await user.click(fileMenuToggle());
    const fileMenu = within(screen.getByRole("menu", { name: "文件" }));
    expect(fileMenu.getByRole("menuitem", { name: "打开文件" })).toBeVisible();
    expect(fileMenu.queryByRole("menuitem", { name: "关闭标签" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(fileMenuToggle()).toHaveFocus();
  });

  it("opens settings from the sidebar in the empty state", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(settingsButton());

    expect(await screen.findByRole("dialog", { name: "设置" })).toBeVisible();
  });

  it("binds Ctrl+N to 新建 at the window level on Windows", async () => {
    renderWindowsHeader(new MemoryDocumentPort(new Map()));

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });

    expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();
  });

  it("opens the file menu with focus on the first item", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(fileMenuToggle());

    const menu = screen.getByRole("menu", { name: "文件" });
    expect(fileMenuToggle()).toHaveAttribute("aria-expanded", "true");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "新建",
      "打开文件",
      "打开文件夹",
      "另存为…",
    ]);
    expect(items[0]).toHaveFocus();
  });

  it("runs 新建 from the menu, closes it, and keeps focus on the toggle", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(fileMenuToggle());
    await user.click(
      within(screen.getByRole("menu")).getByRole("menuitem", { name: "新建" }),
    );

    expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(fileMenuToggle()).toHaveFocus();
  });

  it("closes on Escape and restores focus to the toggle", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(fileMenuToggle());
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(fileMenuToggle()).toHaveAttribute("aria-expanded", "false");
    expect(fileMenuToggle()).toHaveFocus();
  });

  it("closes on an outside pointerdown", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(fileMenuToggle());
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("supports roving focus with arrow keys", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    await user.click(fileMenuToggle());
    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "End" });
    expect(items[items.length - 1]).toHaveFocus();
    fireEvent.keyDown(menu, { key: "Home" });
    expect(items[0]).toHaveFocus();
  });

  it("opens settings from the sidebar and restores focus on close", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(
      new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]])),
    );
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    await screen.findByRole("tab", { name: /a\.md/ });
    const gear = settingsButton();

    await user.click(gear);

    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(dialog).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "关闭设置" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument(),
    );
    expect(gear).toHaveFocus();
  });

  it("binds Ctrl+N to 新建 and Ctrl+O to 打开文件 at the window level", async () => {
    renderLinuxHeader(
      new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]])),
    );

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();

    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    expect(await screen.findByRole("tab", { name: /a\.md/ })).toBeVisible();
  });

  it("binds Ctrl+Shift+O to 打开文件夹", async () => {
    renderLinuxHeader(
      new MemoryDocumentPort(new Map(), {
        workspace: { path: "/ws", title: "ws" },
      }),
    );

    fireEvent.keyDown(window, { key: "O", ctrlKey: true, shiftKey: true });

    const sidebar = within(await screen.findByRole("complementary", { name: "侧栏" }));
    await waitFor(() =>
      expect(sidebar.getByRole("button", { name: "切换文件夹" })).toHaveAttribute("title", "/ws"),
    );
    expect(sidebar.getByRole("button", { name: "文件列表", pressed: true })).toBeVisible();
  });

  it("blocks file shortcuts while the quick switcher is open without a workspace", async () => {
    const user = userEvent.setup();
    renderLinuxHeader(new MemoryDocumentPort(new Map()));
    await user.click(railButton("打开快速切换"));
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    expect(within(dialog).getByRole("combobox", { name: "切换或创建文件" })).toHaveFocus();

    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "快速切换" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();
  });

  it("binds Ctrl+W to closing the active tab", async () => {
    renderLinuxHeader(
      new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]])),
    );
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    expect(await screen.findByRole("tab", { name: /a\.md/ })).toBeVisible();

    fireEvent.keyDown(window, { key: "w", ctrlKey: true });

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: /a\.md/ })).not.toBeInTheDocument(),
    );
  });

  it("binds Ctrl+, to settings and gates shortcuts while a dialog is open", async () => {
    renderLinuxHeader(new MemoryDocumentPort(new Map()));

    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeVisible();

    // Menu accelerators are gated while a modal dialog is up, like the
    // native menu handler.
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.queryByRole("tab", { name: /未命名/ })).not.toBeInTheDocument();
  });

  it("saves exactly once on Ctrl+S with the editor focused", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "saved")]]),
    );
    renderLinuxHeader(port);
    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    await screen.findByRole("tab", { name: /a\.md/ });
    act(() => replaceEditorText("changed"));

    // The CodeMirror Mod-s keymap handles the chord and preventDefaults it;
    // the window-level binding must not fire a second save.
    editorText().focus();
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(port.writes).toHaveLength(1));
    expect(port.writes[0]).toMatchObject({
      targetPath: "/notes/a.md",
      text: "changed",
    });
  });

  it("ignores chords that were already handled (defaultPrevented)", () => {
    renderLinuxHeader(new MemoryDocumentPort(new Map()));
    const sink = document.createElement("div");
    sink.addEventListener("keydown", (event) => event.preventDefault());
    document.body.appendChild(sink);
    try {
      fireEvent.keyDown(sink, { key: "n", ctrlKey: true });
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    } finally {
      sink.remove();
    }
  });

  it("starts native dragging only from noninteractive top-bar space", () => {
    renderLinuxHeader(new MemoryDocumentPort(new Map()));
    const header = titlebar();

    fireEvent.mouseDown(header, { button: 0 });
    expect(startDragging).not.toHaveBeenCalled();

    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {},
      configurable: true,
    });
    fireEvent.mouseDown(header, { button: 0 });
    expect(startDragging).toHaveBeenCalledOnce();
    fireEvent.mouseDown(fileMenuToggle(), { button: 0 });
    expect(startDragging).toHaveBeenCalledOnce();
  });

  it("keeps the browser-shell header unchanged without the flag", () => {
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    expect(within(titlebar()).getByText("Opus")).toBeInTheDocument();
    expect(
      within(titlebar()).queryByRole("button", { name: "文件" }),
    ).not.toBeInTheDocument();

    // Window-level menu shortcuts stay off outside non-macOS native builds.
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });
});
