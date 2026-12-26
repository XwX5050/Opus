import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocumentPortError } from "../document/DocumentPort";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { OpenedFile } from "../document/types";
import FileSidebar, { type FileSidebarProps } from "./FileSidebar";

const root = { path: "/notes", title: "notes" };

const file = (path: string): OpenedFile => ({
  path,
  text: "",
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

const makePort = () =>
  new MemoryDocumentPort(
    new Map([
      ["/notes/alpha.md", file("/notes/alpha.md")],
      ["/notes/Beta.markdown", file("/notes/Beta.markdown")],
      ["/notes/drafts/gamma.md", file("/notes/drafts/gamma.md")],
    ]),
    { workspace: root, directories: ["/notes/archive"] },
  );

const renderSidebar = (
  port = makePort(),
  onOpenFile = vi.fn(),
  activePath: string | null = null,
  props: Partial<FileSidebarProps> = {},
) => {
  const view = render(
    <FileSidebar
      root={root}
      port={port}
      onOpenFile={onOpenFile}
      onCloseWorkspace={vi.fn()}
      activePath={activePath}
      {...props}
    />,
  );
  return { port, onOpenFile, ...view };
};

const rows = () => screen.getAllByRole("treeitem");
const rowNames = () => rows().map((row) => row.getAttribute("aria-label"));

const selectRowAction = async (
  user: ReturnType<typeof userEvent.setup>,
  row: HTMLElement,
  name: "重命名" | "移到废纸篓" | "新建文件夹" | "新建笔记" | "加入书签" | "移除书签",
) => {
  expect(within(row).queryByRole("button", { name })).not.toBeInTheDocument();
  await user.pointer({ keys: "[MouseRight]", target: row });
  const menu = await screen.findByRole("menu");
  await user.click(within(menu).getByRole("menuitem", { name }));
};

const stubScrollIntoView = () => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  const calls: Array<{
    readonly element: Element;
    readonly options?: ScrollIntoViewOptions;
  }> = [];
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value(this: Element, options?: ScrollIntoViewOptions) {
      calls.push({ element: this, options });
    },
  });
  return {
    calls,
    restore: () => {
      if (descriptor) {
        Object.defineProperty(Element.prototype, "scrollIntoView", descriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    },
  };
};

// The disk-event reload path — event -> invalidation -> listing request ->
// render — spans several React commits plus an async listing per event. CI
// runners under parallel load exceed the 1s default find*/waitFor budget, so
// assertions that wait on that path get an explicit budget with margin.
const DISK_EVENT_TIMEOUT_MS = 3000;

describe("FileSidebar", () => {
  it("loads the top-level listing once with directories before files", async () => {
    const { port } = renderSidebar();

    await screen.findByRole("treeitem", { name: "alpha.md" });

    expect(screen.getByRole("tree", { name: "工作区文件" })).toBeInTheDocument();
    expect(rowNames()).toEqual(["archive", "drafts", "alpha.md", "Beta.markdown"]);
    expect(port.listCalls).toEqual([{ root: "/notes", relative: "" }]);
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("treeitem", { name: "alpha.md" })).not.toHaveAttribute(
      "aria-expanded",
    );
  });

  it("marks only the open document row as selected", async () => {
    renderSidebar(makePort(), vi.fn(), "/notes/Beta.markdown");
    await screen.findByRole("treeitem", { name: "alpha.md" });

    expect(screen.getByRole("treeitem", { name: "Beta.markdown" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("treeitem", { name: "alpha.md" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    // Folders are expansion affordances, never the current document.
    expect(screen.getByRole("treeitem", { name: "archive" })).not.toHaveAttribute(
      "aria-selected",
    );
    expect(screen.getByRole("treeitem", { name: "drafts" })).not.toHaveAttribute(
      "aria-selected",
    );
  });

  it("keeps a roving tab stop without selecting the first row when no document is open", async () => {
    renderSidebar();
    const first = await screen.findByRole("treeitem", { name: "archive" });

    expect(first).toHaveAttribute("tabindex", "0");
    expect(first).not.toHaveAttribute("aria-selected");
    expect(rows().some((row) => row.getAttribute("aria-selected") === "true")).toBe(false);
  });

  it("expands a folder on click without making it look like the open document", async () => {
    const user = userEvent.setup();
    renderSidebar();
    const drafts = await screen.findByRole("treeitem", { name: "drafts" });

    await user.click(drafts);
    const child = await screen.findByRole("treeitem", { name: "gamma.md" });

    expect(drafts).toHaveAttribute("aria-expanded", "true");
    expect(drafts).not.toHaveAttribute("aria-selected");
    expect(child).toHaveAttribute("aria-selected", "false");
    expect(rows().some((row) => row.getAttribute("aria-selected") === "true")).toBe(false);
  });

  it("ignores an activePath that points at a directory", async () => {
    renderSidebar(makePort(), vi.fn(), "/notes/drafts");
    const drafts = await screen.findByRole("treeitem", { name: "drafts" });

    expect(drafts).not.toHaveAttribute("aria-selected");
    expect(rows().some((row) => row.getAttribute("aria-selected") === "true")).toBe(false);
  });

  it("moves the selected row when activePath changes", async () => {
    const port = makePort();
    const onOpenFile = vi.fn();
    const view = renderSidebar(port, onOpenFile, "/notes/alpha.md");
    const alpha = await screen.findByRole("treeitem", { name: "alpha.md" });
    expect(alpha).toHaveAttribute("aria-selected", "true");

    view.rerender(
      <FileSidebar
        root={root}
        port={port}
        onOpenFile={onOpenFile}
        onCloseWorkspace={vi.fn()}
        activePath="/notes/Beta.markdown"
      />,
    );

    expect(screen.getByRole("treeitem", { name: "Beta.markdown" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(alpha).toHaveAttribute("aria-selected", "false");
  });

  it("reveals the selected document row when activePath changes", async () => {
    const scroll = stubScrollIntoView();
    try {
      const onOpenFile = vi.fn();
      const { port, rerender } = renderSidebar(
        makePort(),
        onOpenFile,
        "/notes/alpha.md",
        { autoReveal: true },
      );
      const alpha = await screen.findByRole("treeitem", { name: "alpha.md" });
      await waitFor(() =>
        expect(scroll.calls.some((call) => call.element === alpha)).toBe(true),
      );
      expect(scroll.calls.at(-1)?.options).toEqual({ block: "nearest" });

      rerender(
        <FileSidebar
          root={root}
          port={port}
          onOpenFile={onOpenFile}
          onCloseWorkspace={vi.fn()}
          activePath="/notes/Beta.markdown"
          autoReveal
        />,
      );
      const beta = screen.getByRole("treeitem", { name: "Beta.markdown" });
      await waitFor(() => expect(scroll.calls.at(-1)?.element).toBe(beta));
    } finally {
      scroll.restore();
    }
  });

  it("does not scroll to a document whose row is not rendered", async () => {
    const scroll = stubScrollIntoView();
    try {
      renderSidebar(makePort(), vi.fn(), "/notes/drafts/gamma.md");
      await screen.findByRole("treeitem", { name: "alpha.md" });

      expect(
        screen.queryByRole("treeitem", { name: "gamma.md" }),
      ).not.toBeInTheDocument();
      expect(scroll.calls).toHaveLength(0);
    } finally {
      scroll.restore();
    }
  });

  it("keeps keyboard focus independent from the open document selection", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    renderSidebar(makePort(), onOpenFile, "/notes/Beta.markdown");
    const beta = await screen.findByRole("treeitem", { name: "Beta.markdown" });
    // Without a keyboard-focused row, the roving tab stop starts on the
    // selected document.
    expect(beta).toHaveAttribute("tabindex", "0");

    beta.focus();
    await user.keyboard("{ArrowUp}");

    const alpha = screen.getByRole("treeitem", { name: "alpha.md" });
    expect(alpha).toHaveFocus();
    expect(alpha).toHaveAttribute("tabindex", "0");
    expect(alpha).toHaveAttribute("aria-selected", "false");
    expect(beta).toHaveAttribute("tabindex", "-1");
    expect(beta).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{Enter}");
    expect(onOpenFile).toHaveBeenCalledWith("/notes/alpha.md");
    // Selection follows the activePath prop, not keyboard focus.
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(alpha).toHaveAttribute("aria-selected", "false");
  });

  it("expanding one directory requests only that directory and collapsing keeps the cache", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "drafts" });

    await user.click(screen.getByRole("treeitem", { name: "drafts" }));
    await screen.findByRole("treeitem", { name: "gamma.md" });

    expect(port.listCalls).toEqual([
      { root: "/notes", relative: "" },
      { root: "/notes", relative: "drafts" },
    ]);
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await user.click(screen.getByRole("treeitem", { name: "drafts" }));
    expect(screen.queryByRole("treeitem", { name: "gamma.md" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("treeitem", { name: "drafts" }));
    await screen.findByRole("treeitem", { name: "gamma.md" });
    // Re-expanding used the cached listing: no third request.
    expect(port.listCalls).toHaveLength(2);
  });

  it("omits file icons and the old filter while emphasizing nested indentation", async () => {
    const user = userEvent.setup();
    renderSidebar();
    const drafts = await screen.findByRole("treeitem", { name: "drafts" });
    const alpha = screen.getByRole("treeitem", { name: "alpha.md" });

    expect(screen.queryByRole("button", { name: "筛选文件" })).not.toBeInTheDocument();
    expect(drafts.querySelector(".file-tree-chevron")).toBeInTheDocument();
    expect(drafts.querySelector(".file-tree-file-icon")).not.toBeInTheDocument();
    expect(alpha.querySelector(".file-tree-file-icon")).not.toBeInTheDocument();
    expect(alpha.querySelector(".file-tree-chevron")).not.toBeInTheDocument();
    expect(alpha.style.getPropertyValue("--tree-depth")).toBe("0");
    expect(alpha.querySelector(".file-tree-name")).toHaveAttribute("title", "alpha.md");
    expect(alpha).toHaveTextContent(/^alpha$/);
    expect(screen.getByRole("treeitem", { name: "Beta.markdown" })).toHaveTextContent(/^Beta$/);
    expect(drafts).toHaveAttribute("data-entry-path", "/notes/drafts");
    expect(drafts.querySelector("[title]")).toBeNull();

    await user.click(drafts);
    const child = await screen.findByRole("treeitem", { name: "gamma.md" });
    expect(child.style.getPropertyValue("--tree-depth")).toBe("1");
  });

  it("opens a file through onOpenFile when clicked", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    renderSidebar(makePort(), onOpenFile);
    await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.click(screen.getByRole("treeitem", { name: "alpha.md" }));

    expect(onOpenFile).toHaveBeenCalledWith("/notes/alpha.md");
  });

  it("supports tree keyboard navigation and opens files with Enter", async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    renderSidebar(makePort(), onOpenFile);
    const first = await screen.findByRole("treeitem", { name: "archive" });
    first.focus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveFocus();

    await user.keyboard("{ArrowRight}");
    await screen.findByRole("treeitem", { name: "gamma.md" });
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("treeitem", { name: "gamma.md" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onOpenFile).toHaveBeenCalledWith("/notes/drafts/gamma.md");

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("moves an entry to the trash and leaves the tree unchanged when trashing fails", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    port.trashFailure = new DocumentPortError("io", "trash failed");
    const betaRow = screen.getByRole("treeitem", { name: "Beta.markdown" });
    await selectRowAction(user, betaRow, "移到废纸篓");

    expect(await screen.findByRole("alert")).toHaveTextContent("trash failed");
    expect(screen.getByRole("treeitem", { name: "Beta.markdown" })).toBeInTheDocument();

    port.trashFailure = null;
    const alphaRow = screen.getByRole("treeitem", { name: "alpha.md" });
    await selectRowAction(user, alphaRow, "移到废纸篓");

    await waitFor(() =>
      expect(screen.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument(),
    );
    const reloaded = await port.listDirectory("/notes", "");
    expect(reloaded.map((entry) => entry.name)).not.toContain("alpha.md");
  });

  it("creates a markdown file through the inline name input", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("tree") });
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "新建笔记" }),
    );
    const input = screen.getByRole("textbox", { name: "文件名" });
    await user.type(input, "new-note.md{Enter}");

    await screen.findByRole("treeitem", { name: "new-note.md" });
    expect(rowNames()).toEqual([
      "archive",
      "drafts",
      "alpha.md",
      "Beta.markdown",
      "new-note.md",
    ]);
  });

  it("renames an entry through the inline name input", async () => {
    const user = userEvent.setup();
    renderSidebar();
    const alphaRow = await screen.findByRole("treeitem", { name: "alpha.md" });

    await selectRowAction(user, alphaRow, "重命名");
    const input = screen.getByRole("textbox", { name: "文件名" });
    await user.clear(input);
    await user.type(input, "renamed.md{Enter}");

    await screen.findByRole("treeitem", { name: "renamed.md" });
    expect(screen.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["archive", "drafts", "Beta.markdown", "renamed.md"]);
  });

  it("opens a context menu on a file row with rename and trash actions", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("treeitem", { name: "alpha.md" }),
    });

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "移到废纸篓" })).toBeInTheDocument();
    expect(
      within(menu).queryByRole("menuitem", { name: "新建笔记" }),
    ).not.toBeInTheDocument();
  });

  it("renames a file through the context menu", async () => {
    const user = userEvent.setup();
    renderSidebar();
    const alphaRow = await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.pointer({ keys: "[MouseRight]", target: alphaRow });
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "重命名" }),
    );

    const input = screen.getByRole("textbox", { name: "文件名" });
    expect(input).toHaveValue("alpha.md");
    await user.clear(input);
    await user.type(input, "renamed.md{Enter}");

    await screen.findByRole("treeitem", { name: "renamed.md" });
    expect(screen.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["archive", "drafts", "Beta.markdown", "renamed.md"]);
  });

  it("trashes a file through the context menu", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    const trashSpy = vi.spyOn(port, "trashEntry");
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("treeitem", { name: "alpha.md" }),
    });
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "移到废纸篓" }),
    );

    expect(trashSpy).toHaveBeenCalledWith("/notes", "alpha.md");
    await waitFor(() =>
      expect(screen.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument(),
    );
  });

  it("creates a file inside a directory through the context menu", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await screen.findByRole("treeitem", { name: "drafts" });

    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("treeitem", { name: "drafts" }),
    });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "新建笔记" })).toBeInTheDocument();

    await user.click(within(menu).getByRole("menuitem", { name: "新建笔记" }));

    // The inline input appears inside the directory and creates there.
    const input = screen.getByRole("textbox", { name: "文件名" });
    await user.type(input, "notes.md{Enter}");

    const created = await screen.findByRole("treeitem", { name: "notes.md" });
    expect(created).toHaveAttribute("aria-level", "2");
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("offers an aligned name field even when the parent is the last folder in the tree", async () => {
    const user = userEvent.setup();
    renderSidebar(new MemoryDocumentPort(new Map(), {
      workspace: root, directories: ["/notes/last"],
    }));
    const folder = await screen.findByRole("treeitem", { name: "last" });
    await user.pointer({ keys: "[MouseRight]", target: folder });
    await user.click(await screen.findByRole("menuitem", { name: "新建笔记" }));
    const row = screen.getByRole("treeitem", { name: "新建笔记" });
    expect(row.style.getPropertyValue("--tree-depth")).toBe("1");
    expect(row).toHaveAttribute("aria-level", "2");
    await user.type(within(row).getByRole("textbox"), "end.md{Enter}");
    expect(await screen.findByRole("treeitem", { name: "end.md" })).toHaveAttribute("aria-level", "2");
  });

  it("offers a toolbar and a tree whitespace menu without a workspace header", async () => {
    const user = userEvent.setup();
    renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    expect(screen.queryByText("notes")).not.toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "文件列表工具" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建笔记" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建文件夹" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "关闭文件夹" })).not.toBeInTheDocument();

    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("tree") });

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: "新建笔记" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "新建文件夹" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "关闭文件夹" })).toBeInTheDocument();
  });

  it("closes the workspace through the tree whitespace menu", async () => {
    const user = userEvent.setup();
    const onCloseWorkspace = vi.fn();
    render(
      <FileSidebar
        root={root}
        port={makePort()}
        onOpenFile={vi.fn()}
        onCloseWorkspace={onCloseWorkspace}
      />,
    );

    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("tree") });
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "关闭文件夹" }),
    );

    expect(onCloseWorkspace).toHaveBeenCalledOnce();
  });

  it("keeps typed rename text when a background listing update re-renders", async () => {
    const user = userEvent.setup();
    const port = makePort();
    // Hold the "drafts" listing so its loadSucceeded lands while the user is
    // typing in the rename input, simulating a background tree update.
    let releaseListing!: () => void;
    const original = port.listDirectory.bind(port);
    vi.spyOn(port, "listDirectory").mockImplementation(
      async (rootPath: string, relative: string) => {
        if (relative === "drafts") {
          await new Promise<void>((resolve) => {
            releaseListing = resolve;
          });
        }
        return original(rootPath, relative);
      },
    );
    renderSidebar(port);
    const betaRow = await screen.findByRole("treeitem", { name: "Beta.markdown" });

    await user.click(screen.getByRole("treeitem", { name: "drafts" }));
    await selectRowAction(user, betaRow, "重命名");
    const input = screen.getByRole("textbox", { name: "文件名" });
    await user.clear(input);
    await user.type(input, "draf");

    releaseListing();
    await screen.findByRole("treeitem", { name: "gamma.md" });
    expect(input).toHaveFocus();

    // userEvent.keyboard types into the focused element without clicking, so
    // a re-select on re-render would replace the typed text instead of adding.
    await user.keyboard("t");
    expect(input).toHaveValue("draft");
  });

  it("shows a retry row when a listing fails and re-requests on retry", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "drafts" });

    port.listFailure = new DocumentPortError("io", "listing failed");
    await user.click(screen.getByRole("treeitem", { name: "drafts" }));

    expect(await screen.findByText("加载失败：drafts")).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: "gamma.md" })).not.toBeInTheDocument();
    expect(port.listCalls).toEqual([
      { root: "/notes", relative: "" },
      { root: "/notes", relative: "drafts" },
    ]);

    port.listFailure = null;
    await user.click(screen.getByRole("button", { name: "重试" }));

    await screen.findByRole("treeitem", { name: "gamma.md" });
    expect(screen.queryByText(/加载失败/)).not.toBeInTheDocument();
    expect(port.listCalls).toEqual([
      { root: "/notes", relative: "" },
      { root: "/notes", relative: "drafts" },
      { root: "/notes", relative: "drafts" },
    ]);
  });

  it("shows no failure UI for a genuinely empty directory", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "archive" });

    await user.click(screen.getByRole("treeitem", { name: "archive" }));

    await waitFor(() =>
      expect(port.listCalls).toEqual([
        { root: "/notes", relative: "" },
        { root: "/notes", relative: "archive" },
      ]),
    );
    expect(screen.getByRole("treeitem", { name: "archive" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByText(/加载失败/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("re-lists the affected parent when disk events change the workspace", async () => {
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });
    const initialCalls = port.listCalls.length;

    // A file created outside the app appears after a changed event.
    const created = await port.createMarkdownFile("/notes", "delta.md");
    await act(async () => {
      port.emitDiskEvent({ kind: "changed", path: created.path, modifiedUnixMs: 1, version: "v1" });
    });
    await screen.findByRole("treeitem", { name: "delta.md" }, { timeout: DISK_EVENT_TIMEOUT_MS });

    // A file deleted outside the app disappears after a missing event.
    port.removeFile("/notes/alpha.md");
    await act(async () => {
      port.emitDiskEvent({ kind: "missing", path: "/notes/alpha.md" });
    });
    await waitFor(
      () =>
        expect(screen.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument(),
      { timeout: DISK_EVENT_TIMEOUT_MS },
    );

    // A rename reported as moved updates both sides of the listing.
    const renamed = await port.renameEntry("/notes", "Beta.markdown", "renamed.md");
    await act(async () => {
      port.emitDiskEvent({ kind: "moved", from: "/notes/Beta.markdown", to: renamed.path });
    });
    await screen.findByRole(
      "treeitem",
      { name: "renamed.md" },
      { timeout: DISK_EVENT_TIMEOUT_MS },
    );
    expect(screen.queryByRole("treeitem", { name: "Beta.markdown" })).not.toBeInTheDocument();

    // Every event re-listed the affected parent directory.
    expect(port.listCalls.length).toBeGreaterThan(initialCalls);
  });

  it("keeps an expanded directory expanded when a disk event reloads it", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await user.click(await screen.findByRole("treeitem", { name: "drafts" }));
    await screen.findByRole("treeitem", { name: "gamma.md" });
    const callsBefore = port.listCalls.length;

    // A change inside the expanded directory invalidates exactly that
    // listing; the folder stays expanded and its children reload.
    await act(async () => {
      port.updateFile("/notes/drafts/gamma.md", "edited", "v2");
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/drafts/gamma.md",
        modifiedUnixMs: 2,
        version: "v2",
      });
    });

    await waitFor(() => expect(port.listCalls.length).toBeGreaterThan(callsBefore), {
      timeout: DISK_EVENT_TIMEOUT_MS,
    });
    expect(
      await screen.findByRole(
        "treeitem",
        { name: "gamma.md" },
        { timeout: DISK_EVENT_TIMEOUT_MS },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "drafts" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("ignores disk events outside the workspace root", async () => {
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });
    const calls = [...port.listCalls];

    // The subscription registers asynchronously after mount; only emit once
    // the handler is known to be live so the assertion checks a delivered
    // event rather than a not-yet-registered subscriber.
    await waitFor(() => expect(port.diskEventHandlerCount).toBeGreaterThan(0));
    await act(async () => {
      port.emitDiskEvent({ kind: "changed", path: "/other/x.md", modifiedUnixMs: 1, version: "v1" });
    });

    // A wrongly-scoped handler would dispatch an invalidation synchronously,
    // so the act flush above decides the outcome deterministically — no fixed
    // sleep window that a loaded CI worker could slip through.
    expect(port.listCalls).toEqual(calls);
  });

  it("rejects create names containing a path separator", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.pointer({ keys: "[MouseRight]", target: screen.getByRole("tree") });
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "新建笔记" }),
    );
    const input = screen.getByRole("textbox", { name: "文件名" });
    await user.type(input, "sub/deep.md{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent(/路径分隔符/);
    // Nothing landed in the tree or in the backing store.
    expect(screen.queryByRole("treeitem", { name: "sub/deep.md" })).not.toBeInTheDocument();
    const listing = await port.listDirectory("/notes", "");
    expect(listing.map((entry) => entry.name)).not.toContain("sub/deep.md");
    // The input stays open so the user can correct the name.
    expect(screen.getByRole("textbox", { name: "文件名" })).toBeInTheDocument();
  });

  it("reloads a renamed directory whose listing was in flight", async () => {
    const user = userEvent.setup();
    const port = makePort();
    // Hold the "drafts" listing so the rename lands while it is in flight.
    let releaseListing!: () => void;
    const original = port.listDirectory.bind(port);
    vi.spyOn(port, "listDirectory").mockImplementation(
      async (rootPath: string, relative: string) => {
        if (relative === "drafts") {
          await new Promise<void>((resolve) => {
            releaseListing = resolve;
          });
        }
        return original(rootPath, relative);
      },
    );
    renderSidebar(port);
    await screen.findByRole("treeitem", { name: "alpha.md" });

    await user.click(screen.getByRole("treeitem", { name: "drafts" }));
    const draftsRow = screen.getByRole("treeitem", { name: "drafts" });
    await selectRowAction(user, draftsRow, "重命名");
    const input = screen.getByRole("textbox", { name: "文件夹名" });
    await user.clear(input);
    await user.type(input, "published{Enter}");

    // The rename dropped the stale in-flight token, so the renamed directory
    // is re-requested immediately and its listing renders.
    await screen.findByRole("treeitem", { name: "gamma.md" }, { timeout: DISK_EVENT_TIMEOUT_MS });
    expect(screen.queryByRole("treeitem", { name: "drafts" })).not.toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: "published" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // The stale listing settling later is discarded, not applied.
    releaseListing();
    await waitFor(
      () => expect(screen.getByRole("treeitem", { name: "gamma.md" })).toBeInTheDocument(),
      { timeout: DISK_EVENT_TIMEOUT_MS },
    );
  });
});

const sidebarProps = (port = makePort()) => ({
  root, port, onOpenFile: vi.fn(), onCloseWorkspace: vi.fn(),
});

describe("file tools and context actions", () => {
  it("creates a note in the root, appends .md to a bare name and opens the result once", async () => {
    const user = userEvent.setup();
    const { onOpenFile } = renderSidebar();
    await user.click(await screen.findByRole("treeitem", { name: "drafts" }));
    await user.click(screen.getByRole("button", { name: "新建笔记" }));
    expect(screen.getByRole("textbox", { name: "文件名" })).toHaveFocus();
    await user.keyboard("第一篇{Enter}");
    expect(await screen.findByRole("treeitem", { name: "第一篇.md" })).toHaveAttribute("aria-level", "1");
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/notes/第一篇.md");
  });

  it("creates nested folders and an explicitly suffixed note in the chosen folder", async () => {
    const user = userEvent.setup();
    const { onOpenFile } = renderSidebar();
    await user.click(screen.getByRole("button", { name: "新建文件夹" }));
    expect(screen.getByRole("textbox", { name: "文件夹名" })).toHaveFocus();
    await user.keyboard("top.md{Enter}");
    const top = await screen.findByRole("treeitem", { name: "top.md" });
    expect(top).toHaveTextContent("top.md");
    await selectRowAction(user, top, "新建文件夹");
    await user.keyboard("nested{Enter}");
    const folder = await screen.findByRole("treeitem", { name: "nested" });
    expect(folder).toHaveAttribute("aria-level", "2");
    expect(onOpenFile).not.toHaveBeenCalled();
    await selectRowAction(user, folder, "新建笔记");
    await user.keyboard("title.MARKDOWN{Enter}");
    const note = await screen.findByRole("treeitem", { name: "title.MARKDOWN" });
    expect(note).toHaveAttribute("aria-level", "3");
    expect(note).toHaveTextContent(/^title$/);
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/notes/top.md/nested/title.MARKDOWN");
  });

  it("preserves files on collision and allows correcting a duplicate name in place", async () => {
    const user = userEvent.setup();
    const { port, onOpenFile } = renderSidebar();
    port.updateFile("/notes/alpha.md", "keep this", "original");
    await user.click(screen.getByRole("button", { name: "新建笔记" }));
    await user.keyboard("alpha{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("已存在");
    expect((await port.openPath("/notes/alpha.md")).text).toBe("keep this");
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.keyboard(" 2{Enter}");
    await screen.findByRole("treeitem", { name: "alpha 2.md" });
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/notes/alpha 2.md");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("rejects Windows paths, hidden names and traversal before requesting creation", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    const create = vi.spyOn(port, "createDirectory");
    await user.click(screen.getByRole("button", { name: "新建文件夹" }));
    const input = screen.getByRole("textbox");
    for (const name of ["..", "C:folder", "folder\\child", "folder/child", ".hidden", "  "]) {
      await user.clear(input);
      await user.keyboard(name + "{Enter}");
      expect(screen.getByRole("alert")).toBeInTheDocument();
    }
    expect(create).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("updates file and directory bookmarks, reporting moves and removals only after success", async () => {
    const user = userEvent.setup();
    const onBookmark = vi.fn();
    const onMoved = vi.fn();
    const onTrashed = vi.fn();
    const { port } = renderSidebar(makePort(), vi.fn(), null, {
      onBookmark, onMoved, onTrashed, isBookmarked: (path) => path === "/notes/drafts",
    });
    const drafts = await screen.findByRole("treeitem", { name: "drafts" });
    await selectRowAction(user, drafts, "移除书签");
    expect(onBookmark).toHaveBeenCalledWith("/notes/drafts", true);
    const alpha = screen.getByRole("treeitem", { name: "alpha.md" });
    await selectRowAction(user, alpha, "加入书签");
    expect(onBookmark).toHaveBeenCalledWith("/notes/alpha.md", false);
    await selectRowAction(user, alpha, "重命名");
    await user.keyboard("Beta.markdown{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("已存在");
    expect(onMoved).not.toHaveBeenCalled();
    await user.clear(screen.getByRole("textbox"));
    await user.keyboard("renamed{Enter}");
    expect(onMoved).toHaveBeenCalledExactlyOnceWith("/notes/alpha.md", "/notes/renamed.md");
    port.trashFailure = new DocumentPortError("io", "trash failed");
    await selectRowAction(user, drafts, "移到废纸篓");
    expect(onTrashed).not.toHaveBeenCalled();
    port.trashFailure = null;
    await selectRowAction(user, drafts, "移到废纸篓");
    expect(onTrashed).toHaveBeenCalledExactlyOnceWith("/notes/drafts");
  });

  it("forwards toolbar preferences and reorders existing listings without touching disk", async () => {
    const user = userEvent.setup();
    const props = { ...sidebarProps(), onSort: vi.fn(), onAutoReveal: vi.fn() };
    const view = render(<FileSidebar {...props} />);
    await screen.findByRole("treeitem", { name: "drafts" });
    await user.click(screen.getByRole("button", { name: "排序" }));
    await user.click(screen.getByRole("menuitemradio", { name: "文件名降序" }));
    expect(props.onSort).toHaveBeenCalledWith("nameDesc");
    await user.click(screen.getByRole("button", { name: "自动显示当前文件" }));
    expect(props.onAutoReveal).toHaveBeenCalledWith(true);
    view.rerender(<FileSidebar {...props} sort="nameDesc" autoReveal />);
    expect(rowNames()).toEqual(["drafts", "archive", "Beta.markdown", "alpha.md"]);
    expect(props.port.listCalls).toHaveLength(1);
  });

  it("drops the sort and context portals when the file panel is hidden", async () => {
    const user = userEvent.setup();
    const props = sidebarProps();
    const view = render(<FileSidebar {...props} />);
    const drafts = await screen.findByRole("treeitem", { name: "drafts" });
    await user.pointer({ keys: "[MouseRight]", target: drafts });
    expect(screen.getByRole("menu")).toBeVisible();
    view.rerender(<FileSidebar {...props} visible={false} />);
    expect(screen.queryByRole("menu")).toBeNull();
    view.rerender(<FileSidebar {...props} />);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByRole("button", { name: "排序" }));
    expect(screen.getByRole("menu")).toBeVisible();
    view.rerender(<FileSidebar {...props} visible={false} />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(props.port.listCalls).toHaveLength(1);
  });

  it("does not open a late create result after switching workspaces and returning", async () => {
    const user = userEvent.setup();
    const props = sidebarProps();
    const create = props.port.createMarkdownFile.bind(props.port);
    let resolve!: () => void;
    const hold = new Promise<void>((release) => { resolve = release; });
    vi.spyOn(props.port, "createMarkdownFile").mockImplementationOnce(async (...args) => {
      await hold;
      return create(...args);
    });
    const view = render(<FileSidebar {...props} />);
    await user.click(screen.getByRole("button", { name: "新建笔记" }));
    await user.keyboard("delayed{Enter}");
    const other = { path: "/other", title: "other" };
    const port = new MemoryDocumentPort(new Map(), { workspace: other });
    view.rerender(<FileSidebar {...props} port={port} root={other} />);
    view.rerender(<FileSidebar {...props} />);
    await screen.findByRole("treeitem", { name: "alpha.md" });
    await act(async () => resolve());
    expect(props.onOpenFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("treeitem", { name: "delayed.md" })).toBeNull();
  });
});

describe("file tree reveal", () => {
  const deepPort = () => new MemoryDocumentPort(new Map([
    ["/notes/a/b/one.md", file("/notes/a/b/one.md")],
    ["/notes/a/b/two.md", file("/notes/a/b/two.md")],
    ["/notes/z/unused.md", file("/notes/z/unused.md")],
  ]), { workspace: root });

  it("loads only the active ancestors without stealing focus or undoing a manual collapse", async () => {
    const user = userEvent.setup();
    const props = { ...sidebarProps(deepPort()), autoReveal: true, activePath: "/notes/a/b/one.md" };
    const renderTree = (activePath: string) => (
      <><input aria-label="编辑器" autoFocus /><FileSidebar {...props} activePath={activePath} /></>
    );
    const view = render(renderTree(props.activePath));
    const selected = await screen.findByRole("treeitem", { name: "one.md" });
    expect(selected).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "编辑器" })).toHaveFocus();
    expect(props.port.listCalls.map(({ relative }) => relative)).toEqual(["", "a", "a/b"]);
    const parent = screen.getByRole("treeitem", { name: "a" });
    await user.click(parent);
    view.rerender(renderTree(props.activePath));
    expect(parent).toHaveAttribute("aria-expanded", "false");
    view.rerender(renderTree("/notes/a/b/two.md"));
    expect(await screen.findByRole("treeitem", { name: "two.md" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "全部折叠" }));
    expect(parent).toHaveAttribute("aria-expanded", "false");
    await user.click(parent);
    expect(screen.getByRole("treeitem", { name: "b" })).toHaveAttribute("aria-expanded", "false");
    expect(props.port.listCalls).toHaveLength(3);
  });

  it("expands, scrolls and focuses a bookmarked folder, then reveals a file without opening it", async () => {
    const scroll = stubScrollIntoView();
    const props = sidebarProps(deepPort());
    try {
      const view = render(<FileSidebar {...props} revealFolder={{ path: "/notes/a/b" }} />);
      const folder = await screen.findByRole("treeitem", { name: "b" });
      await waitFor(() => expect(folder).toHaveFocus());
      expect(folder).toHaveAttribute("aria-expanded", "true");
      expect(scroll.calls.at(-1)?.element).toBe(folder);
      view.rerender(<FileSidebar {...props} revealFolder={{ path: "/notes/a/b/two.md", file: true }} />);
      const note = await screen.findByRole("treeitem", { name: "two.md" });
      await waitFor(() => expect(note).toHaveFocus());
      expect(scroll.calls.at(-1)?.element).toBe(note);
      expect(note).toHaveAttribute("aria-selected", "false");
      expect(props.onOpenFile).not.toHaveBeenCalled();
    } finally {
      scroll.restore();
    }
  });

  it("never lists an outside path, a path with traversal or a nonexistent folder from a reveal request", async () => {
    const props = sidebarProps(deepPort());
    const view = render(<FileSidebar {...props} autoReveal activePath="/notes-other/a/b/one.md" />);
    await screen.findByRole("treeitem", { name: "a" });
    view.rerender(<FileSidebar {...props} revealFolder={{ path: "/notes/../notes/a" }} />);
    view.rerender(<FileSidebar {...props} revealFolder={{ path: "/notes/missing" }} />);
    expect(props.port.listCalls).toEqual([{ root: root.path, relative: "" }]);
  });

  it("uses native Windows rows with slash-separated relative requests and matching keyboard parents", async () => {
    const user = userEvent.setup();
    const workspace = { path: "C:\\Notes", title: "Notes" };
    const path = "C:\\Notes\\one\\two\\three.md";
    const port = new MemoryDocumentPort(new Map([[path, file(path)]]), {
      workspace, pathPlatform: "windows",
    });
    renderSidebar(port, vi.fn(), "c:/notes/one/two/three.md", { root: workspace, autoReveal: true });
    const note = await screen.findByRole("treeitem", { name: "three.md" });
    expect(note).toHaveAttribute("aria-selected", "true");
    expect(port.listCalls.map(({ relative }) => relative)).toEqual(["", "one", "one/two"]);
    note.focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("treeitem", { name: "two" })).toHaveFocus();
    await selectRowAction(user, screen.getByRole("treeitem", { name: "two" }), "新建笔记");
    await user.keyboard("four{Enter}");
    expect(await screen.findByRole("treeitem", { name: "four.md" })).toHaveAttribute("aria-level", "3");
  });
});

describe("concurrent explorer actions", () => {
  it("keeps a focused rename input when a sibling's disk change reloads the same listing", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    await selectRowAction(user, await screen.findByRole("treeitem", { name: "alpha.md" }), "重命名");
    const field = screen.getByRole("textbox");
    await user.keyboard("unfinished");
    const sibling = await port.createMarkdownFile(root.path, "sibling.md");
    await act(async () => {
      port.emitDiskEvent({ kind: "changed", path: sibling.path, version: "v1", modifiedUnixMs: 1 });
    });
    await screen.findByRole("treeitem", { name: "sibling.md" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue("unfinished");
  });

  it("closes a stale menu as soon as its file disappears from the refreshed listing", async () => {
    const user = userEvent.setup();
    const { port } = renderSidebar();
    const row = await screen.findByRole("treeitem", { name: "alpha.md" });
    await user.pointer({ keys: "[MouseRight]", target: row });
    expect(screen.getByRole("menu")).toBeVisible();
    await act(async () => {
      port.removeFile("/notes/alpha.md");
      port.emitDiskEvent({ kind: "missing", path: "/notes/alpha.md" });
    });
    expect(row).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps a newer creation usable when an earlier create finishes late", async () => {
    const user = userEvent.setup();
    const { port, onOpenFile } = renderSidebar();
    const create = port.createMarkdownFile.bind(port);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(port, "createMarkdownFile").mockImplementationOnce(async (...args) => {
      await hold;
      return create(...args);
    });
    const button = screen.getByRole("button", { name: "新建笔记" });
    await user.click(button);
    await user.keyboard("first{Enter}");
    await user.click(button);
    await user.keyboard("second");
    await act(async () => release());
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(screen.getByRole("textbox")).toHaveValue("second");
    expect(onOpenFile).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/notes/second.md");
    expect(rowNames()).toContain("first.md");
  });

  it("cancels focus when an explicit reveal is withdrawn during loading", async () => {
    const props = sidebarProps();
    const list = props.port.listDirectory.bind(props.port);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(props.port, "listDirectory").mockImplementationOnce(async (...args) => {
      await hold;
      return list(...args);
    });
    const view = render(<FileSidebar {...props} revealFolder={{ path: "/notes/drafts" }} />);
    view.rerender(<FileSidebar {...props} visible={false} />);
    await act(async () => release());
    view.rerender(<FileSidebar {...props} />);
    const drafts = screen.getByRole("treeitem", { name: "drafts" });
    expect(drafts).not.toHaveFocus();
    expect(drafts).toHaveAttribute("aria-expanded", "false");
  });
});

describe("quick switcher and editor integration", () => {
  it("asks the shell to focus a note created in the tree without changing ordinary row opens", async () => {
    const user = userEvent.setup();
    const onOpenCreatedNote = vi.fn();
    const { onOpenFile } = renderSidebar(makePort(), vi.fn(), null, { onOpenCreatedNote });
    await user.click(screen.getByRole("button", { name: "新建笔记" }));
    await user.keyboard("first{Enter}");
    expect(onOpenCreatedNote).toHaveBeenCalledExactlyOnceWith("/notes/first.md");
    expect(onOpenFile).not.toHaveBeenCalled();
    await user.click(screen.getByRole("treeitem", { name: "alpha.md" }));
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("/notes/alpha.md");
    expect(onOpenCreatedNote).toHaveBeenCalledTimes(1);
  });

  it("merges quick switcher creations into a collapsed cache without moving focus or opening the pane", async () => {
    const user = userEvent.setup();
    const props = sidebarProps();
    const view = render(<FileSidebar {...props} />);
    const folder = await screen.findByRole("treeitem", { name: "drafts" });
    await user.click(folder);
    await screen.findByRole("treeitem", { name: "gamma.md" });
    await user.click(folder);
    const created = await props.port.createMarkdownFile(root.path, "drafts/quick.md");
    view.rerender(<FileSidebar {...props} visible={false} createdEntry={created} />);
    expect(screen.queryByRole("tree")).toBeNull();
    view.rerender(<FileSidebar {...props} createdEntry={{ ...created }} />);
    expect(folder).toHaveAttribute("aria-expanded", "false");
    expect(props.onOpenFile).not.toHaveBeenCalled();
    await user.click(folder);
    expect(screen.getAllByRole("treeitem", { name: "quick.md" })).toHaveLength(1);
    expect(props.port.listCalls).toHaveLength(2);
    expect(folder).toHaveFocus();
  });

  it("scrolls to a newly active quick switcher entry before a delayed watch notification", async () => {
    const props = sidebarProps();
    const scroll = stubScrollIntoView();
    try {
      const view = render(<FileSidebar {...props} autoReveal />);
      await screen.findByRole("treeitem", { name: "alpha.md" });
      const created = await props.port.createMarkdownFile(root.path, "new.md");
      view.rerender(<FileSidebar {...props} activePath={created.path} autoReveal createdEntry={created} />);
      const note = screen.getByRole("treeitem", { name: "new.md" });
      expect(note).toHaveAttribute("aria-selected", "true");
      expect(scroll.calls.at(-1)?.element).toBe(note);
      expect(props.port.listCalls).toHaveLength(1);
      view.rerender(<FileSidebar {...props} createdEntry={{
        ...created, name: "outside.md", path: "/notes-other/outside.md",
      }} />);
      expect(screen.queryByRole("treeitem", { name: "outside.md" })).toBeNull();
    } finally {
      scroll.restore();
    }
  });
});

it("does not activate a delayed creation if the user returned to typing in the current editor", async () => {
  const user = userEvent.setup();
  const props = sidebarProps();
  const create = props.port.createMarkdownFile.bind(props.port);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  vi.spyOn(props.port, "createMarkdownFile").mockImplementationOnce(async (...args) => {
    await hold;
    return create(...args);
  });
  render(<><input aria-label="编辑器" /><FileSidebar {...props} activePath="/notes/alpha.md" /></>);
  await user.click(screen.getByRole("button", { name: "新建笔记" }));
  await user.keyboard("late{Enter}");
  const editor = screen.getByRole("textbox", { name: "编辑器" });
  await user.type(editor, "keep writing");
  await act(async () => release());
  expect(screen.getByRole("treeitem", { name: "late.md" })).toBeInTheDocument();
  expect(props.onOpenFile).not.toHaveBeenCalled();
  expect(editor).toHaveFocus();
});

describe("collapse and expand all", () => {
  const tool = (name: "全部折叠" | "全部展开") => screen.getByRole("button", { name });
  const treePort = () => new MemoryDocumentPort(new Map([
    ["/notes/a/b/c/nested.md", file("/notes/a/b/c/nested.md")],
    ["/notes/z/second.md", file("/notes/z/second.md")],
  ]), { workspace: root });

  it("starts with collapse, then expands every lazy level and reuses the cache", async () => {
    const user = userEvent.setup();
    const { port, onOpenFile } = renderSidebar(treePort());
    await screen.findByRole("treeitem", { name: "a" });
    expect(port.listCalls).toHaveLength(1);
    await user.click(tool("全部折叠"));
    expect(tool("全部展开")).toHaveFocus();
    await user.click(tool("全部展开"));
    await screen.findByRole("treeitem", { name: "nested.md" });
    expect(rowNames()).toEqual(["a", "b", "c", "nested.md", "z", "second.md"]);
    expect(port.listCalls.map(({ relative }) => relative).sort()).toEqual(["", "a", "a/b", "a/b/c", "z"]);
    expect(tool("全部折叠")).toHaveFocus();
    await user.click(tool("全部折叠"));
    expect(rowNames()).toEqual(["a", "z"]);
    await user.click(tool("全部展开"));
    expect(rowNames()).toContain("nested.md");
    expect(port.listCalls).toHaveLength(5);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("uses the visible folder state after manual expansion and collapse", async () => {
    const user = userEvent.setup();
    renderSidebar(treePort());
    const folder = await screen.findByRole("treeitem", { name: "a" });
    await user.click(tool("全部折叠"));
    await user.click(folder);
    expect(tool("全部折叠")).toBeInTheDocument();
    await user.click(screen.getByRole("treeitem", { name: "b" }));
    await user.click(folder);
    expect(tool("全部展开")).toBeInTheDocument();
    await user.click(tool("全部展开"));
    await screen.findByRole("treeitem", { name: "nested.md" });
  });

  it("interrupts recursive discovery even when an old listing resolves after collapse", async () => {
    const user = userEvent.setup();
    const port = treePort();
    const list = port.listDirectory.bind(port);
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(port, "listDirectory").mockImplementation(async (base, relative) => {
      if (relative === "a") await delayed;
      return list(base, relative);
    });
    renderSidebar(port);
    await screen.findByRole("treeitem", { name: "a" });
    await user.click(tool("全部折叠"));
    await user.click(tool("全部展开"));
    expect(spy).toHaveBeenCalledWith(root.path, "a");
    await user.click(tool("全部折叠"));
    await act(async () => release());
    expect(rowNames()).toEqual(["a", "z"]);
    expect(spy).not.toHaveBeenCalledWith(root.path, "a/b");
    expect(tool("全部展开")).toBeInTheDocument();
    await user.click(screen.getByRole("treeitem", { name: "a" }));
    expect(screen.getByRole("treeitem", { name: "b" })).toHaveAttribute("aria-expanded", "false");
  });

  it("continues other branches on failure and resumes the failed branch on explicit retry", async () => {
    const user = userEvent.setup();
    const port = treePort();
    const list = port.listDirectory.bind(port);
    let attempts = 0;
    vi.spyOn(port, "listDirectory").mockImplementation(async (base, relative) => {
      if (relative === "a" && ++attempts === 1) throw new Error("inaccessible");
      return list(base, relative);
    });
    renderSidebar(port);
    await screen.findByRole("treeitem", { name: "a" });
    await user.click(tool("全部折叠"));
    await user.click(tool("全部展开"));
    await screen.findByRole("treeitem", { name: "second.md" });
    expect(attempts).toBe(1);
    await user.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("treeitem", { name: "nested.md" });
    expect(attempts).toBe(2);
    expect(tool("全部折叠")).toBeInTheDocument();
  });
});

describe("recursive expansion during asynchronous listings", () => {
  const expand = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "全部折叠" }));
    await user.click(screen.getByRole("button", { name: "全部展开" }));
  };

  it("keeps four reads in flight at most and cancels queued siblings on a second collapse", async () => {
    const user = userEvent.setup();
    const directories = Array.from({ length: 32 }, (_, index) => root.path + "/folder" + index);
    const port = new MemoryDocumentPort(new Map(), { workspace: root, directories });
    const list = port.listDirectory.bind(port);
    const releases: Array<() => void> = [];
    const requests: string[] = [];
    vi.spyOn(port, "listDirectory").mockImplementation(async (base, relative) => {
      if (relative) {
        requests.push(relative);
        await new Promise<void>((resolve) => { releases.push(resolve); });
      }
      return list(base, relative);
    });
    renderSidebar(port);
    await screen.findByRole("treeitem", { name: "folder31" });
    await expand(user);
    expect(requests).toEqual(["folder0", "folder1", "folder2", "folder3"]);
    await act(async () => releases.shift()!());
    expect(requests).toHaveLength(5);
    expect(releases).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "全部折叠" }));
    await act(async () => releases.splice(0).forEach((release) => release()));
    expect(requests).toHaveLength(5);
    expect(rows().every((row) => row.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  it("retires pending branches when a different workspace opens", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map(), {
      workspace: root, directories: ["/notes/old/sub"],
    });
    const list = port.listDirectory.bind(port);
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(port, "listDirectory").mockImplementation(async (base, relative) => {
      if (relative === "old") await delayed;
      return list(base, relative);
    });
    const view = renderSidebar(port);
    await screen.findByRole("treeitem", { name: "old" });
    await expand(user);
    const other = { path: "/other", title: "other" };
    const next = new MemoryDocumentPort(new Map(), { workspace: other, directories: ["/other/new"] });
    view.rerender(<FileSidebar {...sidebarProps(next)} root={other} />);
    await screen.findByRole("treeitem", { name: "new" });
    await act(async () => release());
    expect(rowNames()).toEqual(["new"]);
    expect(next.listCalls).toEqual([{ root: other.path, relative: "" }]);
    expect(spy).not.toHaveBeenCalledWith(root.path, "old/sub");
    expect(screen.getByRole("button", { name: "全部折叠" })).toBeInTheDocument();
  });

  it("retains native Windows spellings, file extensions and natural order when opening every branch", async () => {
    const user = userEvent.setup();
    const workspace = { path: "C:\\Notes", title: "Notes" };
    const paths = ["C:\\Notes\\日记\\第10页\\A.MARKDOWN", "C:\\Notes\\日记\\第2页\\B.Md"];
    const port = new MemoryDocumentPort(new Map(paths.map((path) => [path, file(path)])), {
      workspace, pathPlatform: "windows",
    });
    renderSidebar(port, vi.fn(), null, { root: workspace });
    await screen.findByRole("treeitem", { name: "日记" });
    await expand(user);
    await screen.findByRole("treeitem", { name: "A.MARKDOWN" });
    expect(rowNames()).toEqual(["日记", "第2页", "B.Md", "第10页", "A.MARKDOWN"]);
    expect(rows().map((row) => row.textContent)).toEqual(["日记", "第2页", "B", "第10页", "A"]);
    expect(port.listCalls.map((call) => call.relative)).toEqual(["", "日记", "日记/第2页", "日记/第10页"]);
  });

  it("keeps decomposed macOS paths intact under a composed workspace name", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
    const user = userEvent.setup();
    const workspace = { path: "/notes/Café", title: "Café" };
    const path = "/notes/Cafe\u0301/été/A\u030Angström/书.md";
    const port = new MemoryDocumentPort(new Map([[path, file(path)]]), { workspace, pathPlatform: "macos" });
    renderSidebar(port, vi.fn(), null, { root: workspace });
    await screen.findByRole("treeitem", { name: "été" });
    await expand(user);
    await screen.findByRole("treeitem", { name: "书.md" });
    expect(port.listCalls.map((call) => call.relative)).toEqual(["", "été", "été/A\u030Angström"]);
  });
});
