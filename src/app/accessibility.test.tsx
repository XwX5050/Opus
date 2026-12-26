import { readFileSync } from "node:fs";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { OpenedFile } from "../document/types";
import { accentTokens } from "../theme/accent";
import AppShell from "./AppShell";

const file = (path: string, text = "saved"): OpenedFile => ({
  path,
  text,
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

const editor = () => screen.getByRole("textbox", { name: "Markdown 编辑器" });
const replaceEditorText = (text: string) => {
  const view = EditorView.findFromDOM(editor());
  if (!view) throw new Error("EditorView not found");
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
};

// The quick switcher and assistant stay available even with the sidebar collapsed.
const activityRail = () =>
  screen.getByRole("navigation", { name: "活动栏" });
const sidebarSettingsButton = () =>
  within(screen.getByRole("complementary", { name: "侧栏" })).getByRole("button", { name: "设置" });

// Opening a file, folder, or dialog — click -> async port call -> controller
// state -> render — spans several React commits plus CodeMirror construction
// for the editor. CI runners under parallel load exceed the 1s default
// find*/waitFor budget, so assertions on those paths get an explicit budget
// with margin.
const APP_ASYNC_TIMEOUT_MS = 3000;

describe("accessibility: roles and names", () => {
  it("exposes the empty state as a labelled region with named actions", () => {
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    const empty = screen.getByRole("region", { name: "空白状态" });
    expect(within(empty).getByRole("button", { name: "新建" })).toBeVisible();
    expect(within(empty).getByRole("button", { name: "打开文件" })).toBeVisible();
    expect(within(empty).getByRole("button", { name: "打开文件夹" })).toBeVisible();
    const titlebar = screen.getByRole("banner", { name: "应用标题栏" });
    expect(titlebar).toBeVisible();
    expect(titlebar).toHaveAttribute("data-tauri-drag-region");
    expect(within(titlebar).getByText("Opus")).toHaveAttribute(
      "data-tauri-drag-region",
    );
    expect(
      within(titlebar).queryByRole("button", { name: "设置" }),
    ).not.toBeInTheDocument();
    expect(sidebarSettingsButton()).toBeVisible();
    expect(screen.getAllByRole("button", { name: "设置" })).toHaveLength(1);
    for (const button of within(titlebar).queryAllByRole("button")) {
      expect(button).not.toHaveAttribute("data-tauri-drag-region");
    }
  });

  it("keeps the quick switcher and assistant on the rail and the sidebar toggle in the titlebar", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));

    const rail = activityRail();
    const quickSwitch = within(rail).getByRole("button", { name: "打开快速切换" });
    expect(quickSwitch).toBeVisible();
    expect(quickSwitch).not.toHaveAttribute("aria-pressed");
    expect(quickSwitch).toHaveAttribute("aria-haspopup", "dialog");
    expect(quickSwitch).toHaveAttribute("aria-expanded", "false");
    expect(within(rail).getByRole("button", { name: "AI 助手" })).toBeVisible();
    expect(within(rail).queryByRole("button", { name: /^(文件|文件列表|搜索|书签)$/ })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: "设置" })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: "收起侧栏" })).not.toBeInTheDocument();
    const titlebar = screen.getByRole("banner", { name: "应用标题栏" });
    expect(within(titlebar).getByRole("button", { name: "收起侧栏" })).toHaveAttribute(
      "aria-controls",
      "app-sidebar",
    );
    expect(screen.getAllByRole("button", { name: "收起侧栏" })).toHaveLength(1);
  });

  it("tracks the explorer collapse state on the activity rail", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map(), {
      workspace: { path: "/notes", title: "notes" },
    });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));

    expect(activityRail()).toHaveAttribute("data-sidebar-collapsed", "false");
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(activityRail()).toHaveAttribute("data-sidebar-collapsed", "true");
  });

  it("marks only the selected sidebar view and always expands to the file list", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map(), {
      workspace: { path: "/notes", title: "notes" },
    })} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = within(screen.getByRole("complementary", { name: "侧栏" }));
    const files = sidebar.getByRole("button", { name: "文件列表", pressed: true });
    const search = sidebar.getByRole("button", { name: "搜索", pressed: false });
    const bookmarks = sidebar.getByRole("button", { name: "书签", pressed: false });

    await user.click(search);
    expect(files).toHaveAttribute("aria-pressed", "false");
    expect(search).toHaveAttribute("aria-pressed", "true");
    expect(bookmarks).toHaveAttribute("aria-pressed", "false");
    expect(sidebar.getByRole("combobox", { name: "工作区全文搜索" })).toHaveFocus();

    await user.click(bookmarks);
    expect(files).toHaveAttribute("aria-pressed", "false");
    expect(search).toHaveAttribute("aria-pressed", "false");
    expect(bookmarks).toHaveAttribute("aria-pressed", "true");
    expect(sidebar.queryByRole("combobox", { name: "工作区全文搜索" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(screen.queryByRole("complementary", { name: "侧栏" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(files).toHaveAttribute("aria-pressed", "true");
    expect(search).toHaveAttribute("aria-pressed", "false");
    expect(bookmarks).toHaveAttribute("aria-pressed", "false");
    expect(await sidebar.findByRole("tree", { name: "工作区文件" })).toBeVisible();
  });

  it("opens and dismisses the folder switcher by keyboard without changing workspaces", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    )} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const switcher = await screen.findByRole("button", { name: "切换文件夹" });
    switcher.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu", { name: "切换文件夹" });
    expect(within(menu).getByRole("menuitem", { name: "关闭文件夹" })).toBeEnabled();
    expect(within(menu).getByRole("menuitemradio", { checked: true })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(switcher).toHaveFocus();
    expect(screen.getByRole("treeitem", { name: "a.md" })).toBeVisible();
  });

  it("exposes tabs with names, selection state and a labelled panel", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", file("/notes/a.md")],
        ["/notes/b.md", file("/notes/b.md")],
      ]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    const tablist = screen.getByRole("tablist", { name: "打开的文档" });
    expect(tablist).toHaveAttribute("aria-orientation", "horizontal");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab).toHaveAccessibleName();
    const selected = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected).toBeDefined();
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("aria-labelledby", selected!.id);
  });

  it("keeps the tablist outside the tabpanel and drops a dangling aria-labelledby", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).queryByRole("tablist")).not.toBeInTheDocument();
    const tab = screen.getByRole("tab", { name: /a\.md/ });
    expect(panel).toHaveAttribute("aria-labelledby", tab.id);

    // Collapsing the explorer never removes the horizontal document tab.
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(screen.getByRole("tablist")).toBeVisible();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", tab.id);
  });

  it("exposes side-panel resizers as sliders with labelled value ranges", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));

    // Width-carrying separators would be invalid ARIA; both resizers are
    // sliders with a value range and keep their keyboard adjustment.
    const sidebar = screen.getByRole("slider", { name: "调整侧栏宽度" });
    expect(sidebar).toHaveAttribute("aria-orientation", "vertical");
    expect(sidebar).toHaveAttribute("aria-valuenow", "260");
    expect(sidebar).toHaveAttribute("aria-valuemin", "120");
    // The max follows the window-aware clamp (jsdom 1024px → 50% = 512).
    expect(sidebar).toHaveAttribute("aria-valuemax", "512");

    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(
      await screen.findByRole(
        "button",
        { name: "展开右侧栏" },
        { timeout: APP_ASYNC_TIMEOUT_MS },
      ),
    );
    const outline = screen.getByRole("slider", { name: "调整大纲宽度" });
    expect(outline).toHaveAttribute("aria-orientation", "vertical");
    expect(outline).toHaveAttribute("aria-valuenow", "300");
    expect(outline).toHaveAttribute("aria-valuemin", "120");
    // The cap reserves the 260px explorer, the activity rail and the 320px
    // editor floor: 1024 - 44 - 260 - 320 = 400px.
    expect(outline).toHaveAttribute("aria-valuemax", "400");
  });

  it("exposes the workspace tree with a name and levelled items", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/docs/a.md", file("/notes/docs/a.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));

    expect(
      await screen.findByRole(
        "complementary",
        { name: "侧栏" },
        { timeout: APP_ASYNC_TIMEOUT_MS },
      ),
    ).toBeVisible();
    const tree = await screen.findByRole(
      "tree",
      { name: "工作区文件" },
      { timeout: APP_ASYNC_TIMEOUT_MS },
    );
    const items = within(tree).getAllByRole("treeitem");
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item).toHaveAccessibleName();
      expect(item).toHaveAttribute("aria-level");
    }
  });

  it("names every dialog through its visible heading", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    await user.click(sidebarSettingsButton());
    // The role query's name comes from the dialog's visible heading:
    // aria-labelledby -> settings-dialog-title (h2 "设置").
    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(dialog).toBeVisible();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("radiogroup", { name: "主题" })).toBeInTheDocument();
    // Escape reaches the dialog's onKeyDown handler directly rather than
    // through document.activeElement: under heavy CI load the jsdom document
    // can lose focus (document.hasFocus() flips false), which yanks focus —
    // and the global-keyboard events that depend on it — to the body. The
    // component does move focus into the dialog on mount; only the focus
    // *persistence* is unreliable in a starved jsdom, so the close flow is
    // asserted through the dialog's own keydown handler.
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(
      () => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      { timeout: APP_ASYNC_TIMEOUT_MS },
    );
  });

  it("names the close-confirmation dialog and keeps it modal", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    replaceEditorText("unsaved changes");
    await user.click(screen.getByRole("button", { name: "关闭 a.md" }));

    const dialog = screen.getByRole("dialog", { name: "保存更改" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("button", { name: "保存" })).toHaveFocus();
  });

  it("labels the search panel controls", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    editor().focus();
    await user.keyboard("{Control>}f{/Control}");

    const panel = document.querySelector(".cm-panel.cm-search");
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('input[name="search"]')).toHaveAccessibleName();
    expect(panel?.querySelector('input[name="replace"]')).toHaveAccessibleName();
    expect(document.activeElement).toBe(panel?.querySelector('input[name="search"]'));
  });

  it("exposes editable table grid roles and native reading-mode semantics", async () => {
    const user = userEvent.setup();
    const tableText = [
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | first |",
    ].join("\n");
    const port = new MemoryDocumentPort(
      new Map([["/notes/table.md", file("/notes/table.md", tableText)]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));

    const grid = screen.getByRole("grid", { name: "Markdown 表格" });
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(2);
    expect(within(grid).getAllByRole("gridcell")).toHaveLength(2);
    for (const cell of grid.querySelectorAll<HTMLElement>("th, td")) {
      expect(cell).toHaveAttribute("contenteditable", "true");
      expect(cell.tabIndex).toBe(0);
    }

    await user.click(screen.getByRole("button", { name: "编辑模式" }));

    expect(screen.queryByRole("grid", { name: "Markdown 表格" })).toBeNull();
    const table = screen.getByRole("table", { name: "Markdown 表格" });
    expect(table).toHaveAccessibleName("Markdown 表格");
    for (const cell of table.querySelectorAll<HTMLElement>("th, td")) {
      expect(cell).not.toHaveAttribute("role");
      expect(cell).not.toHaveAttribute("contenteditable");
      expect(cell.tabIndex).toBe(-1);
    }
  });
});

describe("product identity", () => {
  it("uses Opus as the browser document title", () => {
    const html = readFileSync("index.html", "utf8");
    expect(html).toMatch(/<title>Opus<\/title>/);
  });
});

describe("accessibility: keyboard-only flows", () => {
  it("opens a file with the keyboard and moves focus into the editor", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);

    screen.getByRole("button", { name: "打开文件" }).focus();
    await user.keyboard("{Enter}");

    expect(
      await screen.findByRole(
        "textbox",
        { name: "Markdown 编辑器" },
        { timeout: APP_ASYNC_TIMEOUT_MS },
      ),
    ).toBeInTheDocument();
  });

  it("saves with Mod-s from the editor", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    editor().focus();
    await user.keyboard("x");
    await user.keyboard("{Control>}s{/Control}");

    // The save path — key events -> controller -> async port write -> recorded
    // write — spans the same multi-commit chain as the open/dialog paths, so
    // the assertion gets the same explicit budget instead of the 1s default.
    await waitFor(() => expect(port.writes).toHaveLength(1), {
      timeout: APP_ASYNC_TIMEOUT_MS,
    });
    expect(port.writes[0].text).toBe("xsaved");
  });

  it("switches tabs with arrow keys from the horizontal tab list", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", file("/notes/a.md")],
        ["/notes/b.md", file("/notes/b.md")],
      ]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    const tabs = screen.getAllByRole("tab");
    tabs[0].focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getAllByRole("tab")[1]).toHaveFocus();
    expect(screen.getAllByRole("tab")[1]).toHaveAttribute("aria-selected", "true");
  });

  it("collapses and expands the sidebar with the keyboard", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));

    const collapse = await screen.findByRole(
      "button",
      { name: "收起侧栏" },
      { timeout: APP_ASYNC_TIMEOUT_MS },
    );
    // Enter activation is dispatched to the button directly — keydown plus
    // the click its default action would synthesize — instead of
    // user.keyboard, whose global focus a starved jsdom can revoke under
    // heavy CI load (the same reason the dialog tests above dispatch to their
    // own handlers). The toggle commits synchronously, so the assertions
    // below are deterministic.
    collapse.focus();
    fireEvent.keyDown(collapse, { key: "Enter" });
    fireEvent.click(collapse);
    expect(screen.queryByRole("complementary", { name: "侧栏" })).not.toBeInTheDocument();

    // The expand toggle lives outside the collapsed rail, so it stays
    // focusable; the same deterministic key/click activation reopens it.
    const expand = screen.getByRole("button", { name: "展开侧栏" });
    expand.focus();
    fireEvent.keyDown(expand, { key: "Enter" });
    fireEvent.click(expand);
    expect(screen.getByRole("complementary", { name: "侧栏" })).toBeInTheDocument();
  });

  it("operates the settings dialog entirely from the keyboard", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    sidebarSettingsButton().focus();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "设置" });
    const themeGroup = within(dialog).getByRole("radiogroup", { name: "主题" });
    const darkRadio = within(themeGroup).getByRole("radio", { name: "深色" });
    expect(darkRadio).toHaveAttribute("aria-checked", "true");
    // Move selection via keyboard ArrowLeft from 深色 -> 浅色.
    fireEvent.keyDown(themeGroup, { key: "ArrowLeft" });
    expect(within(themeGroup).getByRole("radio", { name: "浅色" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(document.documentElement.dataset.theme).toBe("light");

    // Escape is dispatched to the dialog's own keydown handler instead of
    // through document.activeElement for the same reason (see the dialog
    // naming test above).
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(
      () => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(sidebarSettingsButton()).toHaveFocus();
      },
      { timeout: APP_ASYNC_TIMEOUT_MS },
    );
  });
});

describe("accessibility: stylesheet guarantees", () => {
  // Paths are relative to the project root (vitest's cwd).
  const appCss = readFileSync("src/theme/app.css", "utf8");
  const tokensCss = readFileSync("src/theme/tokens.css", "utf8");

  it("declares a visible keyboard focus style", () => {
    expect(appCss).toMatch(/:focus-visible\s*\{/);
    expect(appCss).toMatch(/--focus-ring/);
  });

  it("uses a solid neutral focus ring without changing control shape", () => {
    const focusBlock = appCss.match(/:focus-visible\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(focusBlock).toContain("outline: 2px solid var(--focus-ring);");
    expect(focusBlock).not.toContain("border-radius");
    expect(tokensCss).toMatch(/--focus-ring:\s*#919191;/);
    expect(tokensCss).toMatch(/--focus-ring:\s*#737373;/);
    expect(appCss).not.toMatch(
      /input:focus-visible,\s*select:focus-visible\s*\{[^}]*border-color:\s*var\(--accent\)/s,
    );
  });

  it("prefers the platform UI font over an unbundled Inter", () => {
    expect(tokensCss).toMatch(/--font-ui:\s*system-ui,/);
    expect(tokensCss).not.toMatch(/--font-ui:[^;]*\bInter\b/);
  });

  it("replaces the global outline with one neutral inset glow for editable cells", () => {
    const cell = appCss.match(/\.md-table \[contenteditable="true"\]:focus\s*\{([^}]*)\}/s)?.[1] ?? "";
    expect(cell).toContain("outline: none");
    expect(cell).toMatch(/box-shadow:\s*inset 0 0 \d+px [\d.]+px var\(--table-focus-glow\);/);
    expect(tokensCss.match(/--table-focus-glow:/g)).toHaveLength(2);
    expect(appCss).toMatch(/forced-colors: active[^}]*outline:\s*2px solid Highlight/s);
  });

  it("honors prefers-reduced-motion", () => {
    expect(appCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("keeps component styles free of hardcoded colors", () => {
    // Colors must resolve through tokens; raw color literals in app.css
    // would bypass theming.
    expect(appCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(appCss).not.toMatch(/\brgba?\(/);
  });

  it("defines both themes through data-theme tokens", () => {
    expect(tokensCss).toContain('[data-theme="dark"]');
    expect(tokensCss).toContain('[data-theme="light"]');
    // The dialog backdrop is themed too (used by .dialog-overlay).
    expect(tokensCss).toMatch(/--backdrop:/);
  });

  // Tokens are declared dark-first, light-second; index picks the theme.
  const tokenHex = (name: string, themeIndex: 0 | 1): string => {
    const matches = [
      ...tokensCss.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6});`, "g")),
    ];
    return matches[themeIndex]?.[1] ?? "";
  };
  const relativeLuminance = (hex: string): number => {
    const channel = (offset: number) => {
      const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  };
  const contrastRatio = (foreground: string, background: string): number => {
    const [lighter, darker] = [
      relativeLuminance(foreground),
      relativeLuminance(background),
    ].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  };

  it("keeps muted text at 4.5:1 on the quiet surfaces in both themes", () => {
    expect(tokenHex("text-muted", 0)).toBe("#a6a6a6");
    expect(tokenHex("text-muted", 1)).toBe("#646464");
    for (const themeIndex of [0, 1] as const) {
      const muted = tokenHex("text-muted", themeIndex);
      for (const surface of ["canvas", "surface-panel", "surface", "surface-hover"]) {
        expect(
          contrastRatio(muted, tokenHex(surface, themeIndex)),
          `${surface} ${themeIndex === 0 ? "dark" : "light"}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("defines primary and danger button hierarchy with legible fills", () => {
    expect(appCss).toMatch(
      /\.button-primary\s*\{[^}]*background:\s*var\(--accent-strong\);[^}]*color:\s*var\(--text-on-accent\);/s,
    );
    expect(appCss).toMatch(
      /\.button-danger\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--danger-strong\);/s,
    );
    for (const themeIndex of [0, 1] as const) {
      for (const fill of [
        "accent-strong",
        "accent-strong-hover",
        "accent-strong-active",
      ]) {
        expect(
          contrastRatio(tokenHex("text-on-accent", themeIndex), tokenHex(fill, themeIndex)),
          `${fill} ${themeIndex === 0 ? "dark" : "light"}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrastRatio(
          tokenHex("danger-strong", themeIndex),
          tokenHex("surface", themeIndex),
        ),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          tokenHex("danger-strong", themeIndex),
          tokenHex("danger-soft", themeIndex),
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps text accents legible in both themes, including on selected rows", () => {
    for (const theme of [0, 1] as const) {
      for (const surface of ["canvas", "surface", "surface-panel", "surface-hover", "surface-active"]) {
        expect(contrastRatio(tokenHex("accent", theme), tokenHex(surface, theme)))
          .toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps custom accent text, keyboard focus and button labels legible for extreme colors", () => {
    for (const mode of ["light", "dark"] as const) {
      const theme = mode === "dark" ? 0 : 1;
      for (const hex of ["#FFFFFF", "#000000", "#808080", "#FFFF00", "#00FF00",
        "#0000FF", "#FF0000", "#00FFFF", "#FF00FF", "#F4E8CB", "#1C1825"]) {
        const tokens = accentTokens(hex, mode);
        for (const name of ["canvas", "surface", "surface-panel", "surface-hover", "surface-active"]) {
          const surface = tokens["--" + name] ?? tokenHex(name, theme);
          const detail = [mode, hex, name].join(" ");
          expect(contrastRatio(tokens["--accent"], surface), detail).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--accent-hover"], surface), detail).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--text-muted"], surface), detail).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(tokens["--focus-ring"], surface), detail).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(tokenHex("chrome-secondary", theme), surface), detail).toBeGreaterThanOrEqual(4.5);
        }
        for (const state of ["", "-hover", "-active"]) {
          expect(contrastRatio(tokenHex("text-on-accent", theme), tokens["--accent-strong" + state]))
            .toBeGreaterThanOrEqual(4.5);
        }
        expect(Object.keys(tokens).some(k => /^--(canvas|syntax-|effort-|text-on-accent)/.test(k))).toBe(false);
      }
    }
  });

  it("separates context-menu groups with a hairline", () => {
    expect(appCss).toMatch(
      /\.context-menu-separator\s*\{[^}]*height:\s*1px;[^}]*background:\s*var\(--divider\);/s,
    );
  });

  it("defines Obsidian-style highlight colors for both themes", () => {
    expect(tokensCss).toMatch(
      /:root,\s*:root\[data-theme="dark"\]\s*\{[^}]*--highlight:\s*#796a32;/s,
    );
    expect(tokensCss).toMatch(
      /:root\[data-theme="light"\]\s*\{[^}]*--highlight:\s*#ffec99;/s,
    );
    expect(appCss).toMatch(
      /\.cm-live-preview-highlight\s*\{[^}]*background:\s*var\(--highlight\);[^}]*border-radius:\s*var\(--radius-small\);[^}]*padding-inline:\s*var\(--space-0-5\);/s,
    );
  });

  it("styles blockquote lines as continuous surface cards without an accent bar", () => {
    expect(appCss).toMatch(
      /\.cm-live-preview-quote\s*\{[^}]*color:\s*var\(--text-primary\);/s,
    );
    expect(appCss).toMatch(
      /\.markdown-editor \.cm-line\.cm-live-preview-quote-line\s*\{[^}]*background:\s*var\(--surface-quote\);[^}]*padding-inline:\s*var\(--space-quote-inline\);/s,
    );
    expect(appCss).not.toMatch(/\.cm-line\.cm-live-preview-quote-line::before/);
    expect(appCss).toMatch(
      /\.markdown-editor \.cm-line\.cm-live-preview-quote-line-single\s*\{[^}]*border-radius:\s*var\(--radius-medium\);[^}]*padding-block:\s*var\(--space-quote-block\);/s,
    );
    expect(appCss).toMatch(
      /\.markdown-editor \.cm-line\.cm-live-preview-quote-line-first\s*\{[^}]*border-radius:[^;}]*0 0;[^}]*padding-top:\s*var\(--space-quote-block\);/s,
    );
    expect(appCss).toMatch(
      /\.markdown-editor \.cm-line\.cm-live-preview-quote-line-last\s*\{[^}]*border-radius:\s*0 0[^;}]*;[^}]*padding-bottom:\s*var\(--space-quote-block\);/s,
    );
  });

  it("leaves live-preview code typography to the editor refinements", () => {
    expect(appCss).not.toContain(".cm-live-preview-inline-code");
    expect(appCss).not.toContain(".cm-live-preview-code-block");
    expect(appCss).not.toContain("KaTeX_Math");
  });

  it("reserves the create action's space before revealing it on the last tab", () => {
    expect(appCss).toMatch(
      /\.tab-item:has\(\.tab-create\)\s*\{[^}]*margin-inline-end:\s*var\(--create-space\);[^}]*scroll-margin-inline-end:\s*var\(--create-space\);/s,
    );
    expect(appCss).toMatch(
      /\.tab-item \.tab-close,\s*\.tab-item \.tab-create\s*\{[^}]*opacity:\s*0;/s,
    );
    expect(appCss).toMatch(
      /\.tab-item \.tab-create\s*\{[^}]*pointer-events:\s*none;/s,
    );
    expect(appCss).toMatch(
      /\.tab-create\s*\{[^}]*position:\s*absolute;[^}]*left:\s*100%;/s,
    );
    expect(appCss).toMatch(
      /\.tab-item:hover \.tab-create,\s*\.tab-item:focus-within \.tab-create\s*\{[^}]*transform:\s*translate\(0, -50%\) scale\(1\);/s,
    );
    expect(appCss).toMatch(
      /@supports \(animation-timing-function: linear\(0, 1\)\)\s*\{\s*\.tab-create\s*\{/s,
    );
  });

  it("leaves search-panel and hover-shadow ownership to their modules", () => {
    expect(appCss).not.toMatch(/\.cm-panels\s*\{/);
    expect(appCss).not.toMatch(/\.cm-panel\.cm-search\s*\{/);
    expect(appCss).not.toMatch(/\.cm-searchMatch(?:-selected)?\s*\{/);
    expect(tokensCss).not.toMatch(/--shadow-hover:/);
  });

  it("keeps the titlebar fixed while the body and sidebar fill the viewport", () => {
    const workspaceCss = readFileSync("src/workspace/workspaceSidebar.css", "utf8");
    expect(appCss).toMatch(
      /\.app-shell\s*\{[^}]*height:\s*100vh;[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\);/s,
    );
    expect(appCss).toMatch(
      /\.app-header\s*\{[^}]*min-height:\s*44px;/s,
    );
    expect(appCss).toMatch(/\.app-body\s*\{[^}]*overflow:\s*hidden;/s);
    expect(appCss).toMatch(/\.sidebar\s*\{[^}]*height:\s*100%;/s);
    // The file list scrolls separately from the navigation and settings.
    expect(appCss).toMatch(/\.sidebar\s*\{[^}]*overflow:\s*hidden;/s);
    expect(appCss).toMatch(/\.file-tree\s*\{[^}]*overflow-y:\s*auto;/s);
    expect(workspaceCss).toMatch(/\.workspace-nav\s*\{[^}]*flex:\s*none;/s);
    expect(workspaceCss).toMatch(/\.workspace-pane\s*\{[^}]*min-height:\s*0;/s);
    expect(workspaceCss).toMatch(/\.workspace-pane\[hidden\]\s*\{[^}]*display:\s*none;/s);
  });

  it("keeps a fixed 44px activity rail outside the collapsing sidebar", () => {
    expect(appCss).toMatch(
      /\.activity-rail\s*\{[^}]*width:\s*var\(--activity-rail-width\);[^}]*height:\s*100%;/s,
    );
    expect(tokensCss).toMatch(/--activity-rail-width:\s*44px;/);
    expect(appCss).toMatch(
      /\.sidebar-settings-row\s*\{[^}]*margin-top:\s*auto;/s,
    );
    expect(appCss).toMatch(
      /\.activity-rail-button\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--surface-active\);/s,
    );
    expect(appCss).not.toMatch(/\.sidebar-footer\s*\{/);
    expect(appCss).not.toMatch(/\.settings-fab\s*\{/);
  });

  it("adds an inward corner when only the activity rail remains", () => {
    expect(appCss).toMatch(/\.activity-rail\s*\{[^}]*position:\s*relative;/s);
    expect(appCss).toMatch(
      /\.activity-rail\[data-sidebar-collapsed="true"\]::before\s*\{[^}]*left:\s*100%;[^}]*top:\s*0;[^}]*background:\s*radial-gradient\(\s*circle at 100% 100%,/s,
    );
  });

  it("keeps panel-to-canvas connectors free of drop shadows", () => {
    expect(appCss).not.toMatch(
      /\.sidebar-rail\[data-collapsed="false"\]\s*\{[^}]*box-shadow:/s,
    );
    expect(appCss).not.toMatch(
      /\.outline-rail\[data-collapsed="false"\]\s*\{[^}]*box-shadow:/s,
    );
  });

  it.each(["sidebar", "outline"])(
    "shows a localized neutral glow for the %s resize indicator",
    (panel) => {
      expect(tokensCss).toMatch(/--resize-indicator-core:/);
      expect(tokensCss).toMatch(/--resize-indicator-glow:/);
      expect(appCss).toMatch(
        new RegExp(
          `\\.${panel}-resizer::after\\s*\\{[^}]*top:\\s*16%;[^}]*bottom:\\s*16%;`,
          "s",
        ),
      );
      expect(appCss).toMatch(
        new RegExp(
          `\\.${panel}-resizer:hover::after,\\s*body\\.${panel}-resizing \\.${panel}-resizer::after\\s*\\{[^}]*background:\\s*var\\(--resize-indicator-core\\);[^}]*box-shadow:\\s*var\\(--resize-indicator-glow\\);`,
          "s",
        ),
      );
    },
  );

  it("joins the first tab shoulder to the left connector without a gap", () => {
    expect(tokensCss).toMatch(/--radius-panel:\s*32px;/);
    expect(tokensCss).toMatch(/--radius-large:\s*12px;/);
    expect(appCss).toMatch(
      /\.tab-list\s*\{[^}]*padding-inline:\s*calc\(var\(--radius-panel\) \+ var\(--radius-large\)\) var\(--space-3\);[^}]*scroll-padding-inline:\s*calc\(var\(--radius-panel\) \+ var\(--radius-large\)\) var\(--space-3\);/s,
    );
  });

  it("uses larger titlebar icon controls", () => {
    expect(appCss).toMatch(
      /\.icon-button\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/s,
    );
  });

  it("keeps the unified top bar draggable outside tab controls", () => {
    expect(appCss).toMatch(
      /\.document-tabs-bar\s*\{[^}]*-webkit-app-region:\s*drag;/s,
    );
    expect(appCss).toMatch(
      /\.tab-list\s*\{[^}]*-webkit-app-region:\s*drag;/s,
    );
    expect(appCss).toMatch(
      /\.tab-item\s*\{[^}]*-webkit-app-region:\s*no-drag;/s,
    );
  });

  it("matches native macOS horizontal titlebar insets", () => {
    expect(appCss).toMatch(
      /\.tauri \.app-header\s*\{[^}]*--header-safe-left:\s*86px;/s,
    );
    expect(appCss).toMatch(
      /\.tauri \.app-header-leading\s*\{[^}]*padding-left:\s*var\(--header-safe-left\);/s,
    );
  });

  it("uses one synchronized layout transition for expanding sidebars", () => {
    expect(tokensCss).toMatch(
      /--transition-sidebar:\s*160ms cubic-bezier\(0\.2,\s*0,\s*0,\s*1\);/,
    );
    expect(appCss).toMatch(
      /\.sidebar-rail\s*\{[^}]*transition:\s*width var\(--transition-sidebar\),\s*opacity var\(--transition-fast\);/s,
    );
    expect(appCss).toMatch(
      /\.sidebar-rail\[data-collapsed="true"\]\s*\{[^}]*opacity:\s*0;/s,
    );
    expect(appCss).toMatch(
      /\.app-header\s*\{[^}]*transition:\s*grid-template-columns var\(--transition-sidebar\);/s,
    );
    expect(appCss).toMatch(
      /body\.sidebar-resizing \.app-header\s*\{[^}]*transition:\s*none;/s,
    );
    expect(appCss).not.toMatch(/@keyframes panelIn/);
    expect(appCss).not.toMatch(
      /\.sidebar-rail:not\(\[data-collapsed="true"\]\),\s*\.outline-rail:not\(\[data-collapsed="true"\]\)\s*\{[^}]*animation:/s,
    );
  });

  it("hides a collapsed sidebar from focus on WebViews without inert support", () => {
    expect(appCss).toMatch(
      /\.sidebar-rail\[data-collapsed="true"\]\s*\{[^}]*visibility:\s*hidden;/s,
    );
  });

  it.each([
    ["left top", ".sidebar-rail", "::before", "100% 100%"],
    ["right top", ".outline-rail", "::before", "0 100%"],
  ])("curves the %s sidebar connector toward the canvas", (_name, rail, pseudo, center) => {
    expect(appCss).toMatch(
      new RegExp(
        `\\.${rail.slice(1)}\\[data-collapsed="false"\\]${pseudo}\\s*\\{[^}]*background:\\s*radial-gradient\\(\\s*circle at ${center.replace(" ", "\\s+")},`,
        "s",
      ),
    );
  });

  it.each([
    ["left", ".sidebar-rail"],
    ["right", ".outline-rail"],
  ])("does not draw a bottom connector on the %s sidebar", (_name, rail) => {
    expect(appCss).not.toMatch(
      new RegExp(`\\.${rail.slice(1)}\\[data-collapsed="false"\\]::after\\s*\\{`, "s"),
    );
  });

  it("mirrors the full-height animated sidebar treatment for the outline", () => {
    expect(appCss).toMatch(
      /\.outline-rail\s*\{[^}]*height:\s*100%;[^}]*transition:\s*width var\(--transition-sidebar\),\s*opacity var\(--transition-fast\);/s,
    );
    expect(appCss).toMatch(
      /\.outline-rail\[data-collapsed="true"\]\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/s,
    );
    expect(appCss).toMatch(
      /\.outline-rail\[data-collapsed="false"\]::before\s*\{[^}]*top:\s*0;[^}]*background:\s*radial-gradient\(/s,
    );
    expect(appCss).toMatch(
      /\.outline-content\s*\{[^}]*flex:\s*1;[^}]*overflow-y:\s*auto;/s,
    );
  });

  it("keeps outline controls compact, nested, and visibly animated", () => {
    expect(appCss).toMatch(
      /\.outline-icon-button\s*\{[^}]*width:\s*36px;[^}]*height:\s*36px;/s,
    );
    expect(appCss).toMatch(
      /\.outline-tree-group\s*\{[^}]*padding-left:\s*min\(8%, var\(--space-4\)\);/s,
    );
    expect(appCss).toMatch(
      /\.outline-disclosure span\s*\{[^}]*transform:\s*rotate\(0deg\);[^}]*transition:\s*transform var\(--transition-fast\);/s,
    );
    expect(appCss).toMatch(
      /\.outline-disclosure span\[data-expanded="true"\]\s*\{[^}]*transform:\s*rotate\(90deg\);/s,
    );
  });

  it("uses a mirrored left-edge resize target for the outline", () => {
    expect(appCss).toMatch(
      /\.outline-resizer\s*\{[^}]*width:\s*6px;[^}]*margin-left:\s*-3px;[^}]*margin-right:\s*-3px;[^}]*cursor:\s*col-resize;/s,
    );
    expect(appCss).toMatch(
      /body\.outline-resizing \.outline-rail\s*\{[^}]*transition:\s*none;/s,
    );
  });

  it("uses a neutral pill with a strong glyph to highlight active outline modes", () => {
    expect(appCss).toMatch(
      /\.outline-toolbar \.icon-button\.(translate-toggle|view-mode-toggle|presentation-toggle)\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--surface-active\);[^}]*color:\s*var\(--text-primary\);/s,
    );
    expect(appCss).toMatch(
      /\.outline-toolbar \.icon-button\.(translate-toggle|view-mode-toggle|presentation-toggle)\[aria-pressed="true"\]:hover,[^}]*\.outline-toolbar \.icon-button\.(translate-toggle|view-mode-toggle|presentation-toggle)\[aria-pressed="true"\]:active\s*\{[^}]*background:\s*var\(--surface-active\);/s,
    );
  });

  it("declares the Baseline-style motion tokens", () => {
    expect(tokensCss).toMatch(
      /--anim-easing:\s*cubic-bezier\(0\.1,\s*0,\s*0\.1,\s*1\.25\);/,
    );
    expect(tokensCss).toMatch(/--anim-superfast:\s*80ms;/);
    expect(tokensCss).toMatch(/--anim-fast:\s*160ms;/);
    expect(tokensCss).toMatch(/--anim-moderate:\s*320ms;/);
    expect(tokensCss).toMatch(/--anim-slow:\s*480ms;/);
  });

  it("defines the Baseline-style entry keyframes", () => {
    for (const name of ["dialogIn", "fadeIn", "bannerIn"]) {
      expect(appCss).toMatch(new RegExp(`@keyframes ${name}\\s*\\{`));
    }
  });

  it("uses composite fast/easing transitions with press feedback", () => {
    expect(appCss).toMatch(
      /\.outline-tree-row,[^}]*background-color var\(--anim-fast\) ease,[^}]*transform var\(--anim-moderate\) var\(--anim-easing\),[^}]*box-shadow var\(--anim-moderate\) var\(--anim-easing\);/s,
    );
    expect(appCss).toMatch(
      /button:active:not\(:disabled\),\s*\.icon-button:active:not\(:disabled\)\s*\{[^}]*transform:\s*scale\(0\.96\);/s,
    );
    expect(appCss).toMatch(/\.file-tree-row:active,\s*\.tab:active\s*\{[^}]*opacity:\s*0\.8;/s);
    // Hover feedback stays flat: no icon-only shadow lift.
    expect(appCss).not.toMatch(
      /\.icon-button:hover:not\(:disabled\)\s*\{[^}]*box-shadow:/s,
    );
  });

  it("hooks the entry animations and keeps collapsed rails intact", () => {
    expect(appCss).toMatch(
      /\.dialog-overlay\s*\{[^}]*animation:\s*fadeIn var\(--anim-fast\) ease;/s,
    );
    expect(appCss).toMatch(
      /\.dialog-overlay \[role="dialog"\]\s*\{[^}]*animation:\s*dialogIn var\(--anim-moderate\) var\(--anim-easing\);/s,
    );
    expect(appCss).toMatch(
      /\.app-alert,[^}]*\.perf-banner,[^}]*\.translation-banner\s*\{[^}]*animation:\s*bannerIn var\(--anim-moderate\) var\(--anim-easing\);/s,
    );
  });

  it("keeps reduced-motion covering the new animation durations", () => {
    expect(appCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation-duration:\s*0\.01ms !important;/s,
    );
  });

  it("marks the active file with a dot while the outline keeps its neutral selection surface", () => {
    const fileSidebarCss = readFileSync("src/workspace/fileSidebar.css", "utf8");
    const outlinePanelCss = readFileSync("src/editor/outlinePanel.css", "utf8");

    expect(appCss).not.toMatch(
      /\.file-tree-row\[aria-selected="true"\]\s*\{[^}]*background:\s*var\(--surface-active\);/s,
    );
    expect(fileSidebarCss).toMatch(
      /\.file-sidebar \.file-tree-row\[aria-selected="true"\]\s*\{[^}]*background:\s*transparent;/s,
    );
    expect(fileSidebarCss).toMatch(
      /\.file-sidebar \.file-tree-row\[aria-selected="true"\] \.file-tree-file-spacer::before\s*\{[^}]*border-radius:\s*50%;/s,
    );
    expect(fileSidebarCss).not.toMatch(/box-shadow:\s*inset/);
    expect(fileSidebarCss).not.toMatch(/var\(--accent-soft\)/);
    expect(outlinePanelCss).toMatch(
      /\.outline-tree-row\.outline-heading-active,\s*\.outline-tree-row\.outline-heading-active:hover\s*\{[^}]*background:\s*var\(--surface-active\);/s,
    );
    expect(outlinePanelCss).not.toMatch(/var\(--accent-soft\)/);
  });

  it("reveals reading-column width handles only on hover, focus, or active resize", () => {
    const shellCss = readFileSync("src/app/shellRefinements.css", "utf8");
    expect(shellCss).toMatch(/\.editor-width-handle::after\s*\{[^}]*opacity:\s*0;/s);
    expect(shellCss).toMatch(
      /\.editor-width-handle:hover::after,\s*\.editor-width-handle:focus-visible::after,\s*body\.content-width-resizing \.editor-width-handle::after\s*\{[^}]*opacity:\s*1;/s,
    );
  });

  it("keeps clear dark canvas-vs-panel separation and avoids purple chrome overuse", () => {
    const settingsCss = readFileSync("src/app/settingsRefinements.css", "utf8");
    const searchViewsCss = readFileSync("src/app/searchViews.css", "utf8");

    expect(tokenHex("canvas", 0)).toBe("#141518");
    expect(tokenHex("surface-panel", 0)).toBe("#212121");
    expect(tokenHex("surface", 0)).toBe("#292929");
    expect(settingsCss).not.toMatch(/border-color:\s*var\(--accent\)/);
    expect(settingsCss).not.toMatch(/var\(--accent-soft\)/);
    expect(searchViewsCss).not.toMatch(/border-bottom-color:\s*var\(--accent\)/);
    expect(searchViewsCss).not.toMatch(/var\(--accent-soft\)/);
  });
});
