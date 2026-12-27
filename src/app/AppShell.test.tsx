import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipboardImageInput, DirectoryEntry, DocumentPort, SavedFile, WorkspaceRoot } from "../document/DocumentPort";
import { DocumentPortError } from "../document/DocumentPort";
import {
  MemoryDocumentPort,
  pseudoTranslate,
} from "../document/memoryDocumentPort";
import type { OpenedFile, PendingWriteRequest, PersistedSession, RecoveryDraft, RecoveryDraftInfo, SaveTarget } from "../document/types";
import type { TranslationSettings } from "../translate/types";
import type { TranslationTextRange } from "../translate/translate";
import { checkUpdate, type UpdateCheckResult } from "./updates";
import AppShell, { withAssetScopeForSavedImage } from "./AppShell";
import * as useAppControllerModule from "./useAppController";

vi.mock("./updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./updates")>();
  return {
    ...actual,
    checkUpdate: vi.fn().mockResolvedValue({ status: "unsupported" }),
  };
});

// Records every setTranslationViewportProvider call the shell makes while the
// REAL controller keeps running underneath (all existing behavior — state,
// ports, translation runs — is untouched). The recording function is created
// once so its identity is stable across renders, exactly like the hook's
// useCallback.
type ViewportProvider = (() => TranslationTextRange | null) | null;
vi.mock("./useAppController", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useAppController")>();
  const viewportProviderCalls: ViewportProvider[] = [];
  let currentController: ReturnType<typeof actual.useAppController> | null = null;
  const recordViewportProvider = (provider: ViewportProvider) => {
    viewportProviderCalls.push(provider);
    currentController?.setTranslationViewportProvider(provider);
  };
  return {
    ...actual,
    useAppController: (
      port: Parameters<typeof actual.useAppController>[0],
      subscribeToEvents: Parameters<typeof actual.useAppController>[1],
    ) => {
      currentController = actual.useAppController(port, subscribeToEvents);
      return {
        ...currentController,
        setTranslationViewportProvider: recordViewportProvider,
      };
    },
    __viewportProviderCalls: viewportProviderCalls,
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

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

class InspectablePort implements DocumentPort {
  readonly writes: PendingWriteRequest[] = [];
  readonly chosenTitles: string[] = [];
  writeResult: Promise<SavedFile> | undefined;
  /** Slots the stub credential store holds a key for. */
  readonly translationKeySlots = new Set<string>();

  constructor(
    readonly files: OpenedFile[] = [],
    readonly saveTarget: SaveTarget | null = null,
  ) {}

  async chooseAndOpenFiles() { return this.files; }
  async openPath(path: string) {
    const opened = this.files.find((candidate) => candidate.path === path);
    if (!opened) throw new DocumentPortError("not_found", path);
    return opened;
  }
  async chooseSavePath(title: string) {
    this.chosenTitles.push(title);
    return this.saveTarget;
  }
  write(request: PendingWriteRequest) {
    this.writes.push(request);
    return this.writeResult ?? Promise.resolve({
      path: request.targetPath,
      modifiedUnixMs: 2,
      version: "saved-v2",
    });
  }
  async saveClipboardImage() { return null; }
  async listAssistantSkills() { return []; }
  async listAssistantModels() { return { currentModel: "", models: [] }; }
  async loadAssistantHistory() { return []; }
  async saveAssistantHistory() {}
  async releaseAssistant() {}
  async runAssistant(): Promise<string> { throw new Error("unexpected assistant request"); }
  async translateSegments(_settings: TranslationSettings, segments: string[]) {
    return segments.map(pseudoTranslate);
  }
  async acquireDocumentScope() {}
  async acquireWorkspaceScope() {}
  async releaseAssetScope() {}
  async chooseWorkspace(): Promise<WorkspaceRoot | null> { return null; }
  async openWorkspacePath(path: string) { return { path, title: path.split("/").at(-1) ?? path }; }
      async closeWorkspace() {}
  async listDirectory() { return []; }
  async listReferenceFiles() { return { paths: [], truncated: false }; }
  async readReference(): Promise<string> { throw new Error("No workspace references"); }
  async searchWorkspace() { return { matches: [], truncated: false }; }
  async listTranslationModels() { return []; }
  async createMarkdownFile(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); }
  async createDirectory(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); }
  async renameEntry(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); }
  async renameDocument(): Promise<string> { throw new DocumentPortError("io", "not supported"); }
  async trashEntry() {}
  async watchDocument() {}
  async watchWorkspace() {}
  async unwatch() {}
  async subscribeToDiskEvents() { return () => {}; }
  async listDrafts() { return []; }
  async readDraft(): Promise<RecoveryDraft> { throw new DocumentPortError("not_found", "no drafts"); }
  async writeDraft(): Promise<RecoveryDraftInfo> { throw new DocumentPortError("io", "not supported"); }
  async discardDraft() {}
  sessionToLoad: Promise<PersistedSession | null> | null = null;
  async loadSession() { return this.sessionToLoad; }
  async saveSession() {}
  async flushSession() {}
  async onCloseRequested() { return () => {}; }
  async storeTranslationKey(slot: string) { this.translationKeySlots.add(slot); }
  async deleteTranslationKey(slot: string) { this.translationKeySlots.delete(slot); }
  async hasTranslationKey(slot: string) { return this.translationKeySlots.has(slot); }
  async translationKeyProtection() { return "system" as const; }
}

const editor = () => screen.getByRole("textbox", { name: "Markdown 编辑器" });
const rightSidebarActions = () =>
  within(screen.getByRole("banner", { name: "应用标题栏" })).getByRole("group", { name: "右侧栏工具" });
const tableCell = (index: number) => {
  const cell = document.querySelector<HTMLElement>(
    `.md-table [data-cell-index="${index}"]`,
  );
  if (!cell) throw new Error(`Missing table cell ${index}`);
  return cell;
};
const replaceEditorText = (text: string) => {
  const view = EditorView.findFromDOM(editor());
  if (!view) throw new Error("EditorView not found");
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
};

/** The viewport providers the shell has fed the controller through the mock. */
const viewportProviderCalls = () =>
  (useAppControllerModule as unknown as {
    __viewportProviderCalls: ViewportProvider[];
  }).__viewportProviderCalls;

describe("AppShell", () => {
  it("offers the welcome launch actions in the empty state", () => {
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    const empty = screen.getByRole("region", { name: "空白状态" });
    expect(within(empty).getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();
    expect(within(empty).getByText("新建文件")).toBeVisible();
    expect(within(empty).getByText("打开文件…")).toBeVisible();
    expect(within(empty).getByText("打开文件夹…")).toBeVisible();
    expect(screen.getByRole("button", { name: "新建" })).toBeVisible();
    expect(screen.getByRole("button", { name: "打开文件" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "另存为…" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开右侧栏" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "更多文档操作" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(阅读|编辑)模式$/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("右侧栏工具")).not.toBeInTheDocument();
  });

  it("inserts image files dropped on the window into the active editor", async () => {
    const user = userEvent.setup();
    let dropHandler!: (drop: { paths: string[]; x: number; y: number }) => void;
    const subscribeToImageDrops = vi.fn(
      async (handler: (drop: { paths: string[]; x: number; y: number }) => void) => {
        dropHandler = handler;
        return () => {};
      },
    );
    render(
      <AppShell
        port={new InspectablePort([file("/notes/a.md", "hello")])}
        subscribeToImageDrops={subscribeToImageDrops}
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    act(() => dropHandler({ paths: ["/notes/pic.png"], x: 0, y: 0 }));

    const view = EditorView.findFromDOM(editor());
    expect(view?.state.doc.toString()).toContain("![image](/notes/pic.png)");
    expect(subscribeToImageDrops).toHaveBeenCalledOnce();
  });

  it("switches modes in the same editor with the right sidebar closed", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={new InspectablePort([
          file("/notes/preview.md", "**world** rest\n\n---\n\noutside"),
        ])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const root = view.dom;
    const selection = view.state.selection;
    const toggle = screen.getByRole("button", { name: "编辑模式" });
    const sidebarToggle = screen.getByRole("button", { name: "收起侧栏" });

    expect(toggle).toHaveClass("view-mode-toggle");
    expect(toggle.closest(".editor-area .document-view-actions")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle.querySelector("svg")).toHaveAttribute("width", "20");
    expect(toggle.querySelector("svg")).toHaveAttribute("height", "20");
    expect(sidebarToggle.querySelector("svg")).toHaveAttribute("width", "16");
    expect(sidebarToggle.querySelector("svg")).toHaveAttribute("height", "16");
    expect(root.querySelector(".cm-live-preview-strong")).not.toBeNull();
    expect(root.querySelector(".cm-live-preview-horizontal-rule")).not.toBeNull();
    expect(editor()).not.toHaveTextContent("**");

    await user.click(toggle);
    const readingToggle = screen.getByRole("button", { name: "阅读模式" });
    expect(readingToggle).toHaveAttribute("aria-pressed", "true");
    expect(EditorView.findFromDOM(editor())).toBe(view);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor()).toHaveAttribute("contenteditable", "false");
    expect(root.querySelector(".cm-live-preview-strong")).not.toBeNull();
    expect(root.querySelector(".cm-live-preview-horizontal-rule")).not.toBeNull();

    await user.click(readingToggle);
    expect(screen.getByRole("button", { name: "编辑模式" })).toHaveAttribute("aria-pressed", "false");
    expect(EditorView.findFromDOM(editor())).toBe(view);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(editor()).toHaveAttribute("contenteditable", "true");
    expect(root.querySelector(".cm-live-preview-strong")).not.toBeNull();
    expect(screen.getByRole("button", { name: "展开右侧栏", expanded: false })).toBeVisible();
  });

  it("enters editing and focuses a clicked reading-mode table cell without writing", async () => {
    const user = userEvent.setup();
    const source = [
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | old |",
    ].join("\n");
    const port = new InspectablePort([file("/notes/table.md", source)]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "编辑模式" }));

    await user.click(tableCell(3));

    await waitFor(() => expect(
      screen.getByRole("button", { name: "编辑模式" }),
    ).toHaveAttribute("aria-pressed", "false"));
    expect(tableCell(3)).toHaveFocus();
    expect(EditorView.findFromDOM(editor())?.state.doc.toString()).toBe(source);
    expect(port.writes).toHaveLength(0);
    expect(screen.getByRole("tab", { name: /table\.md/ }))
      .not.toHaveAccessibleName(/未保存/);
  });

  it("does not replay a consumed table-focus request after switching away and back", async () => {
    const user = userEvent.setup();
    const source = [
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | old |",
    ].join("\n");
    const port = new InspectablePort([
      file("/notes/a.md", source),
      file("/notes/b.md", "other document"),
    ]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("tab", { name: /a\.md/ }));
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    await user.click(tableCell(3));
    await waitFor(() => expect(tableCell(3)).toHaveFocus());

    await user.click(screen.getByRole("tab", { name: /b\.md/ }));
    const activeA = screen.getByRole("tab", { name: /a\.md/ });
    await user.click(activeA);

    await waitFor(() => expect(activeA).toHaveAttribute("aria-selected", "true"));
    expect(tableCell(3)).not.toHaveFocus();
    expect(activeA).toHaveFocus();
    expect(EditorView.findFromDOM(editor())?.state.doc.toString()).toBe(source);
    expect(port.writes).toHaveLength(0);
  });

  it("does not replay a consumed table-focus request when closing the other tab returns to it", async () => {
    const user = userEvent.setup();
    const source = [
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | old |",
    ].join("\n");
    const port = new InspectablePort([
      file("/notes/a.md", source),
      file("/notes/b.md", "other document"),
    ]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("tab", { name: /a\.md/ }));
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    await user.click(tableCell(3));
    await waitFor(() => expect(tableCell(3)).toHaveFocus());

    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    focus.mockClear();
    try {
      await user.click(screen.getByRole("tab", { name: /b\.md/ }));
      await user.click(screen.getByRole("button", { name: "关闭 b.md" }));

      const activeA = screen.getByRole("tab", { name: /a\.md/ });
      await waitFor(() => expect(activeA).toHaveAttribute("aria-selected", "true"));
      expect(focus.mock.instances).not.toContain(tableCell(3));
      expect(activeA).toHaveFocus();
      expect(EditorView.findFromDOM(editor())?.state.doc.toString()).toBe(source);
      expect(port.writes).toHaveLength(0);
    } finally {
      focus.mockRestore();
    }
  });

  it("places a launch-collapsed right-sidebar toggle in the header", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha\n## Child")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
          outline: { width: 340 },
        },
      },
    );
    render(<AppShell port={port} fileActionsInHeader={false} />);

    const toggle = await screen.findByRole("button", { name: "展开右侧栏" });
    expect(toggle.closest(".app-header")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "app-outline");
    expect(screen.queryByLabelText("右侧栏工具")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑模式" })).toBeVisible();

    const outline = document.getElementById("app-outline");
    expect(outline).not.toBeNull();
    expect(outline).toHaveAttribute("aria-hidden", "true");
    expect(outline).toHaveAttribute("inert");
    expect(outline).toHaveStyle({ width: "340px" });
    expect(outline?.parentElement).toHaveStyle({ width: "0px" });

    await userEvent.click(toggle);
    const actions = rightSidebarActions();
    expect(actions).toHaveClass("right-sidebar-actions");
    expect(actions).toAppearBefore(toggle);
    expect(screen.getByRole("complementary", { name: "大纲侧栏" })).toBeVisible();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(outline?.parentElement).toHaveStyle({ width: "340px" });

    await userEvent.click(screen.getByRole("button", { name: "收起右侧栏" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("右侧栏工具")).not.toBeInTheDocument();
    expect(document.getElementById("app-outline")).toBe(outline);
    expect(outline).toHaveAttribute("inert");
  });

  it("resizes the outline from its left edge and persists the clamped width", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    expect(outline).toHaveStyle({ width: "300px" });

    const resizer = screen.getByRole("slider", { name: "调整大纲宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 2, button: 0, clientX: 1000 });
    expect(document.body).toHaveClass("outline-resizing");
    // The drag resizes the panel live (dragging left from startX 1000 to 950
    // grows it: 300 + 50); the width is committed once, on pointerup.
    // waitFor flushes the animation frame.
    fireEvent.pointerMove(resizer, { pointerId: 2, clientX: 950, buttons: 1 });
    await waitFor(() => expect(outline).toHaveStyle({ width: "350px" }));
    fireEvent.pointerMove(resizer, { pointerId: 2, clientX: 0, buttons: 1 });
    // The layout cap reserves the activity rail, the explorer (260px) and the
    // 320px editor floor: 1024 - 44 - 260 - 320 = 400px, below the 512px
    // window-fraction cap.
    await waitFor(() => expect(outline).toHaveStyle({ width: "400px" }));
    fireEvent.pointerMove(resizer, { pointerId: 2, clientX: 2000, buttons: 1 });
    await waitFor(() => expect(outline).toHaveStyle({ width: "120px" }));
    fireEvent.pointerUp(resizer, { pointerId: 2 });
    expect(document.body).not.toHaveClass("outline-resizing");
    expect(outline).toHaveStyle({ width: "120px" });

    await waitFor(() => expect(port.session?.outline).toEqual({ width: 120 }));

    fireEvent.keyDown(resizer, { key: "ArrowLeft" });
    expect(outline).toHaveStyle({ width: "136px" });
    await waitFor(() => expect(port.session?.outline).toEqual({ width: 136 }));

    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(outline).toHaveStyle({ width: "120px" });
  });

  it("restores the committed width when an outline drag is cancelled without persisting", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    expect(outline).toHaveStyle({ width: "300px" });

    const resizer = screen.getByRole("slider", { name: "调整大纲宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 3, button: 0, clientX: 1000 });
    fireEvent.pointerMove(resizer, { pointerId: 3, clientX: 950, buttons: 1 });
    await waitFor(() => expect(outline).toHaveStyle({ width: "350px" }));
    fireEvent.pointerCancel(resizer, { pointerId: 3 });

    // Cancelling restores the committed width and nothing persists.
    expect(outline).toHaveStyle({ width: "300px" });
    expect(document.body).not.toHaveClass("outline-resizing");
    expect(port.session?.outline).toEqual({ width: 300 });
  });

  it("commits the width and clears resizing when a pointermove arrives with buttons 0 but no pointerup", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    expect(outline).toHaveStyle({ width: "300px" });

    const resizer = screen.getByRole("slider", { name: "调整大纲宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 4, button: 0, clientX: 1000 });
    fireEvent.pointerMove(resizer, { pointerId: 4, clientX: 950, buttons: 1 });
    await waitFor(() => expect(outline).toHaveStyle({ width: "350px" }));

    // The button is gone (`buttons: 0`) but no pointerup ever arrived. The
    // drag must unstrand itself by committing the current width. (Dragging the
    // outline left from startX 1000 to 950 grows it: 300 + (1000-950) = 350.)
    fireEvent.pointerMove(resizer, { pointerId: 4, clientX: 950, buttons: 0 });

    expect(document.body).not.toHaveClass("outline-resizing");
    expect(outline).toHaveStyle({ width: "350px" });
    expect(port.session?.outline).toEqual({ width: 350 });
  });

  it("cancels an in-flight resize when the window loses focus mid-drag", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    expect(outline).toHaveStyle({ width: "300px" });

    const resizer = screen.getByRole("slider", { name: "调整大纲宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 5, button: 0, clientX: 1000 });
    fireEvent.pointerMove(resizer, { pointerId: 5, clientX: 950, buttons: 1 });
    await waitFor(() => expect(outline).toHaveStyle({ width: "350px" }));

    // Losing focus cancels the drag: the committed width is restored.
    fireEvent(window, new Event("blur"));

    expect(document.body).not.toHaveClass("outline-resizing");
    expect(outline).toHaveStyle({ width: "300px" });
    expect(port.session?.outline).toEqual({ width: 300 });
  });

  it("keeps the outline open and branch state independent across tabs", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", file("/notes/a.md", "# Alpha\n## Alpha child")],
        ["/notes/b.md", file("/notes/b.md", "# Beta\n## Beta child")],
      ]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md", "/notes/b.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);
    await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
    await screen.findByRole("treeitem", { name: "Alpha child" });

    await user.click(screen.getByRole("button", { name: "收起 Alpha" }));
    expect(screen.queryByRole("treeitem", { name: "Alpha child" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /b\.md/ }));
    expect(screen.getByRole("button", { name: "收起右侧栏" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await screen.findByRole("treeitem", { name: "Beta child" });

    await user.click(screen.getByRole("tab", { name: /a\.md/ }));
    await screen.findByRole("treeitem", { name: "Alpha" });
    expect(screen.queryByRole("treeitem", { name: "Alpha child" })).not.toBeInTheDocument();
  });

  it("prunes collapsed heading IDs after live outline changes", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={
          new InspectablePort([
            file("/notes/a.md", "# Alpha\n## Child"),
          ])
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const outline = within(screen.getByRole("complementary", { name: "大纲侧栏" }));
    await outline.findByRole("treeitem", { name: "Child" });
    await user.click(outline.getByRole("button", { name: "收起 Alpha" }));

    act(() => replaceEditorText("# Alpha"));
    await waitFor(() => {
      expect(outline.getByRole("button", { name: "全部折叠" })).toBeDisabled();
      expect(
        outline.queryByRole("button", { name: "展开 Alpha" }),
      ).not.toBeInTheDocument();
      expect(
        outline.queryByRole("button", { name: "收起 Alpha" }),
      ).not.toBeInTheDocument();
    });
    act(() => replaceEditorText("# Alpha\n## Child"));
    await outline.findByRole("treeitem", { name: "Child" });
  });

  it("reading mode renders fully without revealing markers and rejects edits", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={new InspectablePort([file("/notes/read.md", "**world** rest")])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");

    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    // Even with the cursor inside the strong node, markers stay hidden.
    view.dispatch({ selection: { anchor: 4 } });
    expect(editor()).toHaveAttribute("contenteditable", "false");
    expect(editor()).not.toHaveTextContent("**");
    expect(document.querySelector(".cm-live-preview-strong")).not.toBeNull();

    editor().focus();
    await user.keyboard("x");
    expect(view.state.doc.toString()).toBe("**world** rest");
  });

  it("toggles reading mode from the shell when focus is outside the editor", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={new InspectablePort([file("/notes/keys.md", "**world** rest")])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    screen.getByRole("main").focus();
    await user.keyboard("{Control>}e{/Control}");
    expect(
      screen.getByRole("button", { name: "阅读模式" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(editor()).toHaveAttribute("contenteditable", "false");

    await user.keyboard("{Control>}e{/Control}");
    expect(
      screen.getByRole("button", { name: "编辑模式" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(editor()).toHaveAttribute("contenteditable", "true");
  });

  it("remembers the view mode per tab", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={
          new InspectablePort([
            file("/notes/a.md", "**alpha**"),
            file("/notes/b.md", "**bravo**"),
          ])
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const currentMode = () =>
      screen.getByRole("button", { name: /^(阅读|编辑)模式$/ }).getAttribute("aria-label");

    // b.md is active; put it in reading mode.
    expect(screen.getByRole("tab", { name: /b\.md/ })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    expect(currentMode()).toBe("阅读模式");

    // a.md keeps its own default; switching back restores b.md's mode.
    await user.click(screen.getByRole("tab", { name: /a\.md/ }));
    expect(currentMode()).toBe("编辑模式");
    await user.click(screen.getByRole("tab", { name: /b\.md/ }));
    expect(currentMode()).toBe("阅读模式");
  });

  it("keeps the document mode when the right sidebar tools disappear and return", async () => {
    const user = userEvent.setup();
    render(
      <AppShell port={new InspectablePort([file("/notes/a.md", "**world** rest")])} />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const header = screen.getByRole("banner", { name: "应用标题栏" });
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    expect(within(header).queryByRole("button", { name: "编辑模式" })).toBeNull();
    expect(within(outline).queryAllByRole("button", { name: /^(编辑模式|翻译文档|演示模式)$/ })).toHaveLength(0);
    const tools = within(rightSidebarActions());
    expect(tools.getByRole("button", { name: "翻译文档" })).toBeVisible();
    expect(tools.getByRole("button", { name: "演示模式" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    expect(screen.getByRole("button", { name: "阅读模式" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "收起右侧栏" }));
    expect(screen.getByRole("button", { name: "阅读模式", pressed: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "更多文档操作" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "视图状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "翻译文档" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "演示模式" })).not.toBeInTheDocument();

    // Reopening restores them with the per-tab state intact.
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    expect(screen.getByRole("button", { name: "阅读模式" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(rightSidebarActions()).getByRole("button", { name: "翻译文档" })).toBeVisible();
  });

  it("groups the mode and more buttons in the editor before opening the right sidebar", async () => {
    const user = userEvent.setup();
    render(
      <AppShell port={new InspectablePort([file("/notes/a.md", "body")])} />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    expect(screen.getByRole("button", { name: "展开右侧栏" })).toBeInTheDocument();
    const actions = document.querySelector<HTMLElement>(".editor-area .document-view-actions");
    expect(actions).toBeVisible();
    const mode = screen.getByRole("button", { name: "编辑模式", pressed: false });
    const more = screen.getByRole("button", { name: "更多文档操作" });
    expect(actions).toContainElement(mode);
    expect(actions).toContainElement(more);
    expect(mode).toAppearBefore(more);
    expect(screen.queryByRole("button", { name: "阅读模式" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "翻译文档" })).not.toBeInTheDocument();
  });

  it("switches the right sidebar between outline and assistant from the titlebar", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort([file("/notes/a.md", "# Alpha")])} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const rail = within(screen.getByRole("navigation", { name: "活动栏" }));
    const tools = () => within(rightSidebarActions());

    expect(tools().getByRole("button", { name: "大纲", pressed: true })).toBeVisible();
    expect(rail.getByRole("button", { name: "Ask Opus", pressed: false })).toBeVisible();
    await user.click(tools().getByRole("button", { name: "Ask Opus", pressed: false }));

    const assistant = await screen.findByRole("region", { name: "Ask Opus" }, { timeout: 3000 });
    expect(within(assistant).getByRole("heading", { name: "Ask Opus" })).toBeVisible();
    expect(within(assistant).queryByRole("button", { name: "大纲" })).not.toBeInTheDocument();
    expect(tools().getByRole("button", { name: "Ask Opus", pressed: true })).toBeVisible();
    expect(rail.getByRole("button", { name: "Ask Opus", pressed: true })).toBeVisible();
    expect(tools().getByRole("button", { name: "翻译文档" })).toBeVisible();
    expect(tools().getByRole("button", { name: "演示模式" })).toBeVisible();
    expect(screen.getByRole("button", { name: "编辑模式" })).toBeVisible();
    expect(screen.getByRole("button", { name: "更多文档操作" })).toBeVisible();

    await user.click(tools().getByRole("button", { name: "大纲", pressed: false }));
    expect(await screen.findByRole("treeitem", { name: "Alpha" })).toBeVisible();
    expect(tools().getByRole("button", { name: "大纲", pressed: true })).toBeVisible();
    expect(tools().getByRole("button", { name: "Ask Opus", pressed: false })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Ask Opus" })).not.toBeInTheDocument();
  });

  it("opens two files as tabs and focuses an equivalent path instead of duplicating it", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([
      file("/notes/A.md", "alpha"),
      file("/notes/B.md", "bravo"),
    ]);
    const { rerender } = render(<AppShell port={port} />);

    await user.click(screen.getByRole("button", { name: "打开文件" }));
    expect(editor()).not.toHaveFocus();
    const tabs = within(screen.getByRole("tablist")).getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveAttribute("tabindex", "-1");
    expect(tabs[1]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("aria-controls", "document-panel-document-2");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("id", "document-panel-document-2");
    expect(screen.getByRole("tab", { name: /B\.md/ })).toHaveAttribute("aria-selected", "true");
    tabs[1].focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: /A\.md/ })).toHaveAttribute("aria-selected", "true");

    const duplicatePort = new InspectablePort([file("/NOTES/./a.md", "stale duplicate")]);
    rerender(<AppShell port={duplicatePort} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /A\.md/ })).toHaveAttribute("aria-selected", "true");
    expect(editor()).toHaveTextContent("alpha");
  });

  it("marks edits dirty and passes the reducer-owned frozen request directly to one write", async () => {
    const user = userEvent.setup();
    const pending = deferred<SavedFile>();
    const port = new InspectablePort([file("/notes/a.md")]);
    port.writeResult = pending.promise;
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    act(() => replaceEditorText("changed"));
    const dirtyTab = screen.getByRole("tab", { name: /a\.md.*未保存/ });
    expect(dirtyTab).toHaveTextContent("●");
    expect(within(dirtyTab).getByText(/●/)).toHaveAttribute("aria-hidden", "true");

    editor().focus();
    await user.keyboard("{Control>}s{/Control}");
    await user.keyboard("{Control>}s{/Control}");
    expect(port.writes).toHaveLength(1);
    expect(screen.getByRole("button", { name: "关闭 a.md" })).toBeDisabled();
    expect(port.writes[0]).toEqual({
      requestId: "save-1",
      documentId: expect.any(String),
      targetPath: "/notes/a.md",
      text: "changed",
      hasUtf8Bom: false,
      newline: "lf",
      expectedVersion: "version:/notes/a.md",
      pathPlatform: "macos",
    });
    expect(Object.isFrozen(port.writes[0])).toBe(true);

    act(() => replaceEditorText("changed after-save-start"));
    pending.resolve({ path: "/notes/a.md", modifiedUnixMs: 2, version: "v2" });
    await waitFor(() => expect(screen.getByRole("tab", { name: /a\.md/ })).toHaveTextContent("●"));
    expect(editor()).toHaveTextContent("changed after-save-start");
  });

  it("chooses a target for untitled saves, cancels without writing, and blocks collisions", async () => {
    const user = userEvent.setup();
    const cancelled = new InspectablePort([], null);
    const { rerender } = render(<AppShell port={cancelled} />);
    await user.click(screen.getByRole("button", { name: "新建" }));
    act(() => replaceEditorText("draft"));
    editor().focus();
    await user.keyboard("{Control>}s{/Control}");
    expect(cancelled.chosenTitles).toEqual(["未命名"]);
    expect(cancelled.writes).toHaveLength(0);

    const collision = new InspectablePort(
      [file("/notes/taken.md")],
      { path: "/NOTES/taken.md", expectedVersion: "version:/notes/taken.md" },
    );
    rerender(<AppShell port={collision} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("tab", { name: /未命名/ }));
    await user.click(editor());
    await user.keyboard("{Control>}s{/Control}");
    expect(collision.writes).toHaveLength(0);
    expect(await screen.findByRole("alert")).toHaveTextContent(/已打开|冲突/);
  });

  it("saves an existing file through the reachable Save As action", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort(
      [file("/notes/original.md")],
      { path: "/notes/copy.md", expectedVersion: null },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("copy contents"));

    await user.click(screen.getByRole("button", { name: "另存为…" }));

    await waitFor(() => expect(screen.getByRole("tab", { name: /copy\.md/ })).toBeVisible());
    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]).toMatchObject({
      targetPath: "/notes/copy.md",
      text: "copy contents",
      expectedVersion: null,
    });
  });

  it("shows a Chinese conflict error when Save As completes at a different path", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort(
      [file("/notes/original.md")],
      { path: "/notes/copy.md", expectedVersion: null },
    );
    port.writeResult = Promise.resolve({
      path: "/notes/collision.md",
      modifiedUnixMs: 2,
      version: "collision-v1",
    });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("copy contents"));

    await user.click(screen.getByRole("button", { name: "另存为…" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/保存.*路径.*冲突/);
    // The conflicted tab blocks behind its resolution dialog; keeping the
    // local version re-dirties the tab and returns to the shell.
    const conflictDialog = screen.getByRole("dialog", { name: "文件已在磁盘上更改" });
    await user.click(within(conflictDialog).getByRole("button", { name: "保留当前版本" }));
    expect(screen.getByRole("tab", { name: /original\.md.*未保存/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "关闭 original.md" }));
    const dialog = screen.getByRole("dialog", { name: "保存更改" });
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/保存.*路径.*冲突/);
    expect(dialog).toBeVisible();
  });

  it("leaves an existing document unchanged when Save As is cancelled", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/original.md")], null);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("local edit"));

    await user.click(screen.getByRole("button", { name: "另存为…" }));

    expect(port.chosenTitles).toEqual(["original.md"]);
    expect(port.writes).toHaveLength(0);
    expect(screen.getByRole("tab", { name: /original\.md/ })).toHaveTextContent("●");
    expect(editor()).toHaveTextContent("local edit");
  });

  it("blocks Save As to another open tab as a plain error, without a conflict dialog", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort(
      [file("/notes/a.md", "alpha"), file("/notes/b.md", "bravo")],
      { path: "/NOTES/b.md", expectedVersion: "version:/notes/b.md" },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("tab", { name: /a\.md/ }));

    await user.click(screen.getByRole("button", { name: "另存为…" }));

    // Nothing on disk changed, so this is not a conflict: the write is
    // refused with a message and neither tab is dragged into the conflict
    // resolution dialog.
    expect(port.writes).toHaveLength(0);
    expect(await screen.findByRole("alert")).toHaveTextContent(/冲突/);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByRole("tab", { name: /a\.md/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /b\.md/ })).toBeVisible();
  });

  it("dismisses the controller error alert with its close button", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort(
      [file("/notes/a.md", "alpha"), file("/notes/b.md", "bravo")],
      { path: "/NOTES/b.md", expectedVersion: "version:/notes/b.md" },
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("tab", { name: /a\.md/ }));

    await user.click(screen.getByRole("button", { name: "另存为…" }));

    const alert = await screen.findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "关闭错误提示" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("waits for a close-save, closes on success, and retains dirty text after failure", async () => {
    const user = userEvent.setup();
    const pending = deferred<SavedFile>();
    const port = new InspectablePort([file("/notes/a.md")]);
    port.writeResult = pending.promise;
    const successfulView = render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("unsaved"));
    await user.click(screen.getByRole("button", { name: "关闭 a.md" }));

    const dialog = screen.getByRole("dialog", { name: "保存更改" });
    expect(within(dialog).getByRole("button", { name: "保存" })).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "保存" })).toHaveClass(
      "button-primary",
    );
    expect(within(dialog).getByRole("button", { name: "放弃" })).toHaveClass(
      "button-danger",
    );
    expect(screen.getByTestId("app-background")).toHaveAttribute("inert");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(screen.getByRole("dialog", { name: "保存更改" })).toBeVisible();
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "保存中…" })).toBeDisabled();
    await user.tab();
    expect(dialog).toHaveFocus();
    await user.tab({ shift: true });
    expect(dialog).toHaveFocus();
    pending.resolve({ path: "/notes/a.md", modifiedUnixMs: 2, version: "v2" });
    await waitFor(() => expect(screen.queryByRole("tab", { name: /a\.md/ })).not.toBeInTheDocument());
    successfulView.unmount();

    const failedWrite = deferred<SavedFile>();
    const failed = new InspectablePort([file("/notes/fail.md")]);
    failed.writeResult = failedWrite.promise;
    const { unmount } = render(<AppShell port={failed} />);
    await user.click(screen.getAllByRole("button", { name: "打开文件" }).at(-1)!);
    const failEditor = screen.getAllByRole("textbox", { name: "Markdown 编辑器" }).at(-1)!;
    act(() => replaceEditorText("do not lose me"));
    await user.click(screen.getByRole("button", { name: "关闭 fail.md" }));
    await user.click(within(screen.getByRole("dialog", { name: "保存更改" })).getByRole("button", { name: "保存" }));
    failedWrite.reject(new DocumentPortError("io", "disk full"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("disk full"));
    expect(screen.getByRole("dialog", { name: "保存更改" })).toBeVisible();
    expect(screen.getByRole("tab", { hidden: true, name: /fail\.md/ })).toBeInTheDocument();
    expect(failEditor).toHaveTextContent("do not lose me");
    unmount();
  });

  it("traps close-dialog focus, cancels on Escape, and restores the close-button focus", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort([file("/notes/a.md")])} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("dirty"));
    const closeButton = screen.getByRole("button", { name: "关闭 a.md" });
    await user.click(closeButton);
    const dialog = screen.getByRole("dialog", { name: "保存更改" });
    expect(within(dialog).getByRole("button", { name: "保存" })).toHaveFocus();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(within(dialog).getByRole("button", { name: "取消" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(closeButton).toHaveFocus();
  });

  it("keeps an untitled close prompt open when choosing a save path is cancelled", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([], null);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "新建" }));
    act(() => replaceEditorText("draft"));
    await user.click(screen.getByRole("button", { name: "关闭 未命名" }));
    await user.click(within(screen.getByRole("dialog", { name: "保存更改" })).getByRole("button", { name: "保存" }));

    expect(port.chosenTitles).toEqual(["未命名"]);
    expect(port.writes).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "保存更改" })).toBeVisible();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("closes clean tabs to the adjacent tab and reopens once from shell focus", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/a.md", "a"), file("/b.md", "b")]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "关闭 b.md" }));
    const adjacent = screen.getByRole("tab", { name: /a\.md/ });
    expect(adjacent).toHaveAttribute("aria-selected", "true");
    expect(adjacent).toHaveFocus();

    screen.getByRole("main").focus();
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    const reopened = screen.getByRole("tab", { name: /b\.md/ });
    expect(reopened).toHaveAttribute("aria-selected", "true");
    expect(reopened).toHaveFocus();
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);

    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);
  });

  it("focuses an already-open restored path and consumes the reopen focus request", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/a.md", "a"), file("/b.md", "b")]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "关闭 b.md" }));
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const activeB = screen.getByRole("tab", { name: /b\.md/ });
    expect(activeB).toHaveAttribute("aria-selected", "true");

    screen.getByRole("main").focus();
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");

    expect(activeB).toHaveFocus();
    expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(2);
  });

  it("returns to the same welcome screen and focuses its first action after closing the final clean tab", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort([file("/only.md")])} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "关闭 only.md" }));

    const empty = screen.getByRole("region", { name: "空白状态" });
    expect(within(empty).getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();
    expect(
      within(empty).getByRole("button", { name: "打开文件 only.md：/only.md" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "新建" })).toHaveFocus();
  });

  it("focuses a reopened horizontal tab even while the explorer is collapsed", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/a.md", "a"), file("/b.md", "b")]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "关闭 b.md" }));
    await user.click(screen.getByRole("button", { name: "收起侧栏" }));

    screen.getByRole("main").focus();
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");

    expect(screen.getByRole("tablist")).toBeVisible();
    expect(screen.getByRole("tab", { name: /b\.md/ })).toHaveFocus();
  });

  it("disposes an injected event bridge safely after unmount", async () => {
    const ready = vi.fn(async () => {});
    const dispose = vi.fn(async () => {});
    const bridge = vi.fn(async () => ({ ready, dispose }));
    const view = render(<AppShell port={new InspectablePort()} subscribeToEvents={bridge} />);
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    view.unmount();
    await waitFor(() => expect(dispose).toHaveBeenCalledOnce());
  });

  it("under StrictMode handshakes only the active deferred subscription and delivers its payload once", async () => {
    type SubscriberCall = {
      onFiles: (files: ReadonlyArray<OpenedFile>) => void;
      signal: AbortSignal | undefined;
      resolve: (subscription: { ready(): Promise<void>; dispose(): Promise<void> }) => void;
    };
    const calls: SubscriberCall[] = [];
    const bridge = vi.fn((_port, onFiles, _onDirectory, _onError, signal) =>
      new Promise<{ ready(): Promise<void>; dispose(): Promise<void> }>((resolve) => {
        calls.push({ onFiles, signal, resolve });
      }),
    );
    render(
      <StrictMode>
        <AppShell port={new InspectablePort()} subscribeToEvents={bridge} />
      </StrictMode>,
    );
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0].signal?.aborted).toBe(true);
    expect(calls[1].signal?.aborted).toBe(false);
    const first = { ready: vi.fn(async () => {}), dispose: vi.fn(async () => {}) };
    const second = { ready: vi.fn(async () => {}), dispose: vi.fn(async () => {}) };

    calls[0].resolve(first);
    calls[1].resolve(second);
    await waitFor(() => expect(second.ready).toHaveBeenCalledOnce());
    expect(first.ready).not.toHaveBeenCalled();
    expect(first.dispose).toHaveBeenCalledOnce();

    act(() => calls[1].onFiles([file("/notes/launch.md", "startup payload")]));
    expect(screen.getAllByRole("tab", { name: /launch\.md/ })).toHaveLength(1);
    expect(editor()).toHaveTextContent("startup payload");
  });

  it("keeps a launch-time open event focused instead of the restored session tab", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", file("/notes/a.md", "# Alpha")],
        ["/notes/b.md", file("/notes/b.md", "# Beta")],
      ]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    // The open event lands while the previous session is still restoring.
    const bridge = vi.fn(
      async (
        _port: DocumentPort,
        onFiles: (files: ReadonlyArray<OpenedFile>) => void,
      ) => {
        onFiles([await port.openPath("/notes/b.md")]);
        return { ready: async () => {}, dispose: async () => {} };
      },
    );
    render(<AppShell port={port} subscribeToEvents={bridge} />);

    const explicit = await screen.findByRole("tab", { name: /b\.md/ });
    const restored = await screen.findByRole("tab", { name: /a\.md/ });
    await waitFor(() => expect(explicit).toHaveAttribute("aria-selected", "true"));
    expect(restored).toHaveAttribute("aria-selected", "false");
    expect(editor()).toHaveTextContent("Beta");
  });
});

describe("AppShell workspace drawer", () => {
  const workspacePort = () =>
    new MemoryDocumentPort(
      new Map([["/notes/alpha.md", file("/notes/alpha.md")]]),
      { workspace: { path: "/notes", title: "notes" } },
    );

  it("shows an empty explorer at launch and opens the workspace from it", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);

    const empty = screen.getByRole("complementary", { name: "侧栏" });
    expect(within(empty).getByText("尚未打开文件夹。")).toBeInTheDocument();

    await user.click(within(empty).getByRole("button", { name: "打开文件夹（文件列表）" }));

    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(within(sidebar).getByRole("button", { name: "切换文件夹" })).toHaveAttribute("title", "/notes");
    expect(within(sidebar).queryByText("资源管理器")).not.toBeInTheDocument();
    expect(sidebar.querySelector(".sidebar-title")).toBeNull();
    expect(
      await within(sidebar).findByRole("treeitem", { name: "alpha.md" }),
    ).toBeInTheDocument();
  });

  it("keeps the explorer visible for an individually opened file", async () => {
    const user = userEvent.setup();
    render(
      <AppShell
        port={new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md")]]))}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开文件" }));

    expect(screen.getByRole("tab", { name: /a\.md/ })).toBeVisible();
    const sidebar = screen.getByRole("complementary", { name: "侧栏" });
    expect(within(sidebar).getByText("尚未打开文件夹。")).toBeInTheDocument();
    expect(within(sidebar).queryByRole("tab")).not.toBeInTheDocument();
  });

  it("opens a clicked tree file in a tab", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });

    await user.click(
      await within(sidebar).findByRole("treeitem", { name: "alpha.md" }),
    );

    expect(screen.getAllByRole("tab", { name: /alpha\.md/ })).toHaveLength(1);
    expect(editor()).toHaveTextContent("saved");
  });

  it("keeps the file list open on repeat clicks and document tabs visible on collapse", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    await user.click(
      await within(sidebar).findByRole("treeitem", { name: "alpha.md" }),
    );
    expect(screen.getByRole("tab", { name: /alpha\.md/ })).toBeVisible();

    await user.click(within(sidebar).getByRole("button", { name: "文件列表", pressed: true }));
    expect(within(sidebar).getByRole("tree", { name: "工作区文件" })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "快速切换" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(screen.queryByRole("tree", { name: "工作区文件" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /alpha\.md/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    expect(within(sidebar).getByRole("tree", { name: "工作区文件" })).toBeVisible();
  });

  it("remains manually collapsible and expandable", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    const header = screen.getByRole("banner", { name: "应用标题栏" });

    const collapse = within(header).getByRole("button", { name: "收起侧栏", expanded: true });
    expect(collapse).toHaveAttribute("aria-controls", sidebar.id);
    await user.click(collapse);
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    const expand = within(header).getByRole("button", { name: "展开侧栏", expanded: false });
    expect(expand).toHaveAttribute("aria-controls", sidebar.id);
    await user.click(expand);
    expect(screen.getByRole("complementary", { name: "侧栏" })).toBe(sidebar);
  });

  it("keeps the activity rail usable while the explorer is collapsed", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    await screen.findByRole("complementary", { name: "侧栏" });

    const rail = screen.getByRole("navigation", { name: "活动栏" });
    const header = screen.getByRole("banner", { name: "应用标题栏" });
    expect(rail.parentElement).toHaveClass("app-body");
    const collapse = within(header).getByRole("button", { name: "收起侧栏" });
    expect(collapse).toHaveAttribute("aria-controls", "app-sidebar");
    expect(within(screen.getByRole("complementary", { name: "侧栏" })).getByRole("button", { name: "设置" })).toBeEnabled();

    await user.click(collapse);

    expect(rail).toBeVisible();
    expect(within(header).getByRole("button", { name: "展开侧栏" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "设置" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "展开侧栏" })).toHaveLength(1);

    await user.click(within(rail).getByRole("button", { name: "打开快速切换" }));
    const dialog = await screen.findByRole("dialog", { name: "快速切换" });
    expect(within(dialog).getByRole("combobox", { name: "切换或创建文件" })).toHaveFocus();
    await user.click(await within(dialog).findByRole("option", { name: /alpha\.md/ }));
    expect(await screen.findByRole("tab", { name: "alpha.md", selected: true })).toBeVisible();
    expect(screen.queryByRole("complementary", { name: "侧栏" })).not.toBeInTheDocument();
    expect(within(header).getByRole("button", { name: "展开侧栏" })).toBeVisible();
  });

  it("opens settings from the expanded sidebar and restores focus on close", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort()} />);
    const settings = within(
      screen.getByRole("complementary", { name: "侧栏" }),
    ).getByRole("button", { name: "设置" });

    await user.click(settings);
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("button", { name: "关闭设置" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "设置" })).not.toBeInTheDocument(),
    );
    expect(settings).toHaveFocus();
  });

  it("keeps the sidebar mounted in an animated rail while it is collapsed", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    const rail = sidebar.parentElement;

    expect(rail).toHaveClass("sidebar-rail");
    expect(rail).toHaveAttribute("data-collapsed", "false");
    expect(rail).toHaveStyle({ width: "260px" });

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(document.getElementById("app-sidebar")).toBe(sidebar);
    expect(sidebar).toHaveAttribute("aria-hidden", "true");
    expect(sidebar).toHaveAttribute("inert");
    expect(rail).toHaveAttribute("data-collapsed", "true");
    expect(rail).toHaveStyle({ width: "0px" });
  });

  it("closes the workspace from the folder switcher and keeps the sidebar open", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });

    const switcher = within(sidebar).getByRole("button", { name: "切换文件夹" });
    expect(switcher).toHaveAttribute("aria-haspopup", "menu");
    expect(switcher).toHaveAttribute("aria-expanded", "false");
    await user.hover(switcher);
    await user.click(switcher);
    expect(switcher).toHaveAttribute("aria-expanded", "true");
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "关闭文件夹",
      }),
    );

    expect(screen.getByRole("complementary", { name: "侧栏" })).toBeVisible();
    expect(screen.getByText("尚未打开文件夹。")).toBeInTheDocument();
    expect(within(sidebar).getByRole("button", { name: "打开文件夹（文件列表）" })).toBeEnabled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeVisible();
  });

  it("switches folders from search without replacing the dirty document in the editor", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/alpha.md", file("/notes/alpha.md")],
        ["/archive/beta.md", file("/archive/beta.md")],
      ]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/alpha.md"],
          activePath: "/notes/alpha.md",
          workspacePath: "/notes",
          workspaceFolders: ["/notes", "/archive"],
        },
      },
    );
    render(<AppShell port={port} />);
    const sidebar = within(screen.getByRole("complementary", { name: "侧栏" }));
    await sidebar.findByRole("treeitem", { name: "alpha.md" });
    await screen.findByRole("textbox", { name: "Markdown 编辑器" });
    act(() => replaceEditorText("unsaved changes"));
    await user.click(sidebar.getByRole("button", { name: "搜索", pressed: false }));
    await user.click(sidebar.getByRole("button", { name: "切换文件夹" }));
    const menu = screen.getByRole("menu", { name: "切换文件夹" });
    expect(within(menu).getByRole("menuitemradio", { checked: true })).toHaveAccessibleName("notes");
    await user.click(within(menu).getByRole("menuitemradio", { name: "archive", checked: false }));

    expect(await sidebar.findByRole("treeitem", { name: "beta.md" })).toBeVisible();
    expect(sidebar.getByRole("button", { name: "切换文件夹" })).toHaveAttribute("title", "/archive");
    expect(sidebar.queryByRole("treeitem", { name: "alpha.md" })).not.toBeInTheDocument();
    expect(sidebar.getByRole("button", { name: "文件列表", pressed: true })).toBeVisible();
    expect(screen.getByRole("tab", { name: /alpha\.md/, selected: true })).toBeVisible();
    expect(editor()).toHaveTextContent("unsaved changes");
    await expect(port.openPath("/notes/alpha.md")).resolves.toMatchObject({ text: "saved" });
    await waitFor(() => expect(port.session?.workspacePath).toBe("/archive"));
  });

  it("restores whole-sidebar collapse but ignores the obsolete file section preference", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      {
        workspace: { path: "/notes", title: "notes" },
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: "/notes",
          sidebar: {
            collapsed: true,
            tabsSectionCollapsed: true,
            filesSectionCollapsed: true,
            width: 300,
          },
        },
      },
    );
    render(<AppShell port={port} />);

    // Horizontal tabs remain visible even when the restored sidebar is collapsed.
    await screen.findByRole("button", { name: "展开侧栏" });
    expect(screen.getByRole("tab", { name: /a\.md/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(within(sidebar).getByRole("button", { name: "文件列表", pressed: true })).toBeVisible();
    expect(await within(sidebar).findByRole("tree", { name: "工作区文件" })).toBeVisible();
    await waitFor(() =>
      expect(port.session?.sidebar).toEqual({
        collapsed: false,
        tabsSectionCollapsed: true,
        filesSectionCollapsed: true,
        width: 300,
      }),
    );

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    await waitFor(() =>
      expect(port.session?.sidebar?.collapsed).toBe(true),
    );
  });

  it("resizes the sidebar by dragging the slider and clamps to the bounds", async () => {
    const user = userEvent.setup();
    const port = workspacePort();
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(sidebar).toHaveStyle({ width: "260px" });

    const resizer = screen.getByRole("slider", { name: "调整侧栏宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 1, button: 0, clientX: 300 });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(true);

    // Dragging right resizes the panel live from the 260px start; the width
    // is committed (and persisted) only on pointerup. waitFor flushes frames.
    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: 340, buttons: 1 });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: "300px" }));
    expect(screen.getByRole("banner", { name: "应用标题栏" })).toHaveStyle({
      "--header-leading-width": "344px",
    });

    // Out-of-range deltas clamp to [120, window-aware cap (1024px → 512px)].
    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: 3000, buttons: 1 });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: "512px" }));
    fireEvent.pointerMove(resizer, { pointerId: 1, clientX: -500, buttons: 1 });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: "120px" }));

    fireEvent.pointerUp(resizer, { pointerId: 1 });
    expect(document.body.classList.contains("sidebar-resizing")).toBe(false);
    expect(sidebar).toHaveStyle({ width: "120px" });

    // The final width is persisted through the session.
    await waitFor(() => expect(port.session?.sidebar?.width).toBe(120));
  });

  it("caps each panel at half the window width", async () => {
    // 760px window ≈ the macOS minimum; the window-aware clamp caps each
    // panel at 50% (380px) so one panel can never swallow the editor.
    const viewport = vi.spyOn(window, "innerWidth", "get").mockReturnValue(760);
    try {
      const user = userEvent.setup();
      const port = new MemoryDocumentPort(
        new Map([["/notes/alpha.md", file("/notes/alpha.md")]]),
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
      render(<AppShell port={port} />);
      await user.click(screen.getByRole("button", { name: "打开文件夹" }));
      const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
      const sidebarResizer = screen.getByRole("slider", { name: "调整侧栏宽度" });
      expect(sidebarResizer).toHaveAttribute("aria-valuemax", "380");
      fireEvent.pointerDown(sidebarResizer, { pointerId: 6, button: 0, clientX: 300 });
      fireEvent.pointerMove(sidebarResizer, { pointerId: 6, clientX: 3000, buttons: 1 });
      await waitFor(() => expect(sidebar).toHaveStyle({ width: "380px" }));
      fireEvent.pointerUp(sidebarResizer, { pointerId: 6 });
      expect(sidebar).toHaveStyle({ width: "380px" });
      await waitFor(() => expect(port.session?.sidebar?.width).toBe(380));

      // The outline obeys the same window-aware cap and persists it too.
      await user.click(await screen.findByRole("button", { name: "展开右侧栏" }));
      const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
      const outlineResizer = screen.getByRole("slider", { name: "调整大纲宽度" });
      expect(outlineResizer).toHaveAttribute("aria-valuemax", "380");
      fireEvent.pointerDown(outlineResizer, { pointerId: 7, button: 0, clientX: 600 });
      fireEvent.pointerMove(outlineResizer, { pointerId: 7, clientX: 0, buttons: 1 });
      await waitFor(() => expect(outline).toHaveStyle({ width: "380px" }));
      fireEvent.pointerUp(outlineResizer, { pointerId: 7 });
      expect(outline).toHaveStyle({ width: "380px" });
      await waitFor(() => expect(port.session?.outline?.width).toBe(380));
    } finally {
      viewport.mockRestore();
    }
  });

  it("restores the committed width when a sidebar drag is cancelled without persisting", async () => {
    const user = userEvent.setup();
    const port = workspacePort();
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(sidebar).toHaveStyle({ width: "260px" });

    const resizer = screen.getByRole("slider", { name: "调整侧栏宽度" });
    fireEvent.pointerDown(resizer, { pointerId: 4, button: 0, clientX: 300 });
    fireEvent.pointerMove(resizer, { pointerId: 4, clientX: 340, buttons: 1 });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: "300px" }));
    fireEvent.pointerCancel(resizer, { pointerId: 4 });

    // Cancelling restores the committed width and nothing persists.
    expect(sidebar).toHaveStyle({ width: "260px" });
    expect(document.body).not.toHaveClass("sidebar-resizing");
    expect(port.session?.sidebar?.width).toBe(260);
  });

  it("hides the resize slider while the sidebar is collapsed", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    await screen.findByRole("slider", { name: "调整侧栏宽度" });

    await user.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(screen.queryByRole("slider", { name: "调整侧栏宽度" })).not.toBeInTheDocument();
  });

  it("keeps the restored whole-sidebar collapse when the session reopens a workspace", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/alpha.md", file("/notes/alpha.md")]]),
      {
        workspace: { path: "/notes", title: "notes" },
        session: {
          recent: [],
          openPaths: [],
          activePath: null,
          workspacePath: "/notes",
          sidebar: {
            collapsed: true,
            tabsSectionCollapsed: false,
            filesSectionCollapsed: false,
            width: 260,
          },
        },
      },
    );
    render(<AppShell port={port} />);

    // The workspace is restored, but the persisted collapse wins: the
    // auto-reveal only applies to explicit user opens.
    await screen.findByRole("button", { name: "展开侧栏" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    // An explicit header toggle reveals the restored workspace.
    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(
      await within(sidebar).findByRole("treeitem", { name: "alpha.md" }),
    ).toBeInTheDocument();
  });

  it("connects each active sidebar view to its visible panel with aria-controls", async () => {
    const user = userEvent.setup();
    render(<AppShell port={workspacePort()} />);
    await user.click(screen.getByRole("button", { name: "打开文件夹" }));
    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    const views = within(sidebar).getByRole("group", { name: "侧栏视图" });
    const buttons = within(views).getAllByRole("button");
    expect(buttons.map(button => button.textContent)).toEqual(["文件列表", "搜索", "书签"]);
    for (const button of buttons) {
      await user.click(button);
      const panel = document.getElementById(button.getAttribute("aria-controls") ?? "");
      expect(sidebar).toContainElement(panel);
      expect(panel).toBeVisible();
      expect(panel).not.toContainElement(views);
      expect(panel).not.toContainElement(within(sidebar).getByRole("button", { name: "设置" }));
    }
  });
});

describe("AppShell recent items and recovery", () => {
  const recentPort = () =>
    new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "alpha")]]),
      {
        workspace: { path: "/notes", title: "notes" },
        session: {
          recent: [
            { path: "/notes/a.md", kind: "file" },
            { path: "/notes", kind: "folder" },
            { path: "/notes/gone.md", kind: "file" },
          ],
          openPaths: [],
          activePath: null,
          workspacePath: null,
        },
      },
    );

  it("keeps global search out of the titlebar and places document tabs there", async () => {
    const user = userEvent.setup();
    render(<AppShell port={recentPort()} />);

    const recent = screen.getByRole("region", { name: "最近" });
    expect(recent).toBeVisible();
    expect(
      await within(recent).findByRole("button", {
        name: "打开文件 a.md：/notes/a.md",
      }),
    ).toBeVisible();
    expect(
      within(recent).getByRole("button", { name: "打开文件夹 notes：/notes" }),
    ).toBeVisible();
    expect(document.querySelector(".document-tabs-bar")).toBeNull();
    const header = screen.getByRole("banner", { name: "应用标题栏" });
    expect(
      within(header).queryByRole("combobox", { name: "工作区全文搜索" }),
    ).not.toBeInTheDocument();
    // The welcome page carries no old brand lockup or empty-hero wrapper.
    expect(screen.getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();
    expect(screen.queryByText("OPUS · MARKDOWN")).not.toBeInTheDocument();
    expect(document.querySelector(".empty-mark")).toBeNull();
    expect(document.querySelector(".empty-hero")).toBeNull();

    await user.click(screen.getByRole("button", { name: "打开文件" }));
    expect(await screen.findByRole("tab", { name: /a\.md/ })).toBeVisible();
    expect(screen.queryByRole("region", { name: "最近" })).not.toBeInTheDocument();
    const tabRow = document.querySelector(".document-tabs-bar");
    expect(tabRow).not.toBeNull();
    expect(tabRow?.parentElement).toBe(header);
    expect(screen.getByRole("tabpanel").parentElement).toHaveClass("editor-column");
    expect(
      screen.getByRole("navigation", { name: "活动栏" }).contains(tabRow),
    ).toBe(false);
    expect(within(tabRow as HTMLElement).getByRole("tablist")).toBeVisible();
    expect(within(tabRow as HTMLElement).queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      within(header).queryByRole("combobox", { name: "工作区全文搜索" }),
    ).not.toBeInTheDocument();
  });

  it("limits recent items to five, expands 更多…, and opens a recent file", async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 7 }, (_, index) => ({
      path: `/notes/note-${index + 1}.md`,
      kind: "file" as const,
    }));
    const port = new MemoryDocumentPort(
      new Map(items.map((item) => [item.path, file(item.path)])),
      {
        session: {
          recent: items,
          openPaths: [],
          activePath: null,
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);

    const recent = screen.getByRole("region", { name: "最近" });
    await within(recent).findByText("note-1.md");
    const lists = recent.querySelectorAll(".welcome-recent-list");
    expect(lists).toHaveLength(2);
    const primary = lists[0] as HTMLElement;
    expect(primary.querySelectorAll("button")).toHaveLength(5);
    expect(within(primary).getByText("note-1.md")).toHaveClass(
      "welcome-recent-name",
    );
    expect(within(primary).getAllByText("/notes")[0]).toHaveClass(
      "welcome-recent-path",
    );

    const details = recent.querySelector("details");
    expect(details).not.toBeNull();
    await user.click(details!.querySelector("summary") as HTMLElement);
    expect(details).toHaveAttribute("open");
    await user.click(
      within(details as HTMLElement).getByRole("button", { name: /note-6\.md/ }),
    );

    expect(await screen.findByRole("tab", { name: /note-6\.md/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("reveals the explorer when a recent folder is opened", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md")]]),
      {
        session: {
          recent: [{ path: "/notes", kind: "folder" }],
          openPaths: [],
          activePath: null,
          workspacePath: null,
          sidebar: {
            collapsed: true,
            tabsSectionCollapsed: false,
            filesSectionCollapsed: false,
            width: 260,
          },
        },
      },
    );
    render(<AppShell port={port} />);
    await screen.findByRole("button", { name: "展开侧栏" });

    await user.click(
      await screen.findByRole("button", { name: "打开文件夹 notes：/notes" }),
    );

    const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
    expect(within(sidebar).getByRole("button", { name: "切换文件夹" })).toHaveAttribute("title", "/notes");
    expect(within(sidebar).getByRole("button", { name: "文件列表", pressed: true })).toBeVisible();
    expect(
      await within(sidebar).findByRole("treeitem", { name: "a.md" }),
    ).toBeVisible();
  });

  it("restores a leftover draft through the recovery dialog as a dirty tab", async () => {
    const user = userEvent.setup();
    const leftover: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "unsaved recovery",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: "v1",
    };
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "alpha")]]),
      { drafts: [leftover] },
    );
    render(<AppShell port={port} />);

    const dialog = await screen.findByRole("dialog", { name: "恢复未保存的更改" });
    expect(screen.getByTestId("app-background")).toHaveAttribute("inert");

    await user.click(within(dialog).getByRole("button", { name: "查看源码" }));
    expect(await within(dialog).findByText("unsaved recovery")).toBeVisible();
    expect(port.drafts).toHaveLength(1);

    await user.click(within(dialog).getByRole("button", { name: "丢弃" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(port.drafts).toHaveLength(0);
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("restores the draft text into a dirty tab and discards the stored draft", async () => {
    const user = userEvent.setup();
    const leftover: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "unsaved recovery",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: "version:/notes/a.md",
    };
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "alpha")]]),
      { drafts: [leftover] },
    );
    render(<AppShell port={port} />);

    const dialog = await screen.findByRole("dialog", { name: "恢复未保存的更改" });
    await user.click(within(dialog).getByRole("button", { name: "恢复" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /a\.md.*未保存/ })).toBeVisible();
    expect(editor()).toHaveTextContent("unsaved recovery");
    // The leftover draft is replaced by the restored tab's own draft, which
    // is persisted immediately — no 2s debounce window where a crash would
    // lose the recovery copy.
    expect(port.drafts).toHaveLength(1);
    expect(port.drafts[0]).toMatchObject({
      text: "unsaved recovery",
      title: "a.md",
    });
    expect(port.drafts[0].draftId).not.toBe("draft-document-9");
  });

  it("keeps a refused draft listed when its document already holds recovered edits", async () => {
    const user = userEvent.setup();
    const crashDraft = (changes: Partial<RecoveryDraft>): RecoveryDraft => ({
      draftId: "draft-a",
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "recovered first",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: "version:/notes/a.md",
      ...changes,
    });
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "alpha")]]),
      {
        // Two leftovers for one path: restoring the first turns the reopened
        // tab dirty, so the second can no longer merge into it.
        drafts: [
          crashDraft({}),
          crashDraft({ draftId: "draft-b", text: "older crash work" }),
        ],
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);

    const dialog = await screen.findByRole("dialog", { name: "恢复未保存的更改" });
    const restoreButtons = within(dialog).getAllByRole("button", { name: "恢复" });
    expect(restoreButtons).toHaveLength(2);

    // The first draft lands in the clean tab reopened from disk.
    await user.click(restoreButtons[0]);
    await waitFor(() =>
      expect(within(dialog).getAllByRole("button", { name: "恢复" })).toHaveLength(1),
    );
    expect(port.drafts.some((draft) => draft.draftId === "draft-a")).toBe(false);

    // The second targets the same path, which is dirty now: the merge is
    // refused, so its text lands nowhere and both the disk copy and the entry
    // must survive instead of being silently discarded.
    await user.click(within(dialog).getByRole("button", { name: "恢复" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/未合并/);
    expect(port.drafts.some((draft) => draft.draftId === "draft-b")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "恢复" })).toBeVisible();
    // One tab, still showing the first recovered text; the refused draft
    // opened no second tab for itself.
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(document.querySelector(".cm-content")).toHaveTextContent("recovered first");
  });
});

describe("AppShell conflict and save-failure dialogs", () => {
  it("surfaces a conflict dialog on external change and keeps local text on 保留当前版本", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md", "saved")]]));
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("local edits"));

    act(() => port.updateFile("/notes/a.md", "disk edit", "v2", 9));
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 9, version: "v2" }),
    );

    const dialog = await screen.findByRole("dialog", { name: "文件已在磁盘上更改" });
    expect(screen.getByTestId("app-background")).toHaveAttribute("inert");
    expect(within(dialog).getByRole("button", { name: "保留当前版本" })).toHaveFocus();

    await user.click(within(dialog).getByRole("button", { name: "保留当前版本" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(editor()).toHaveTextContent("local edits");
    expect(screen.getByRole("tab", { name: /a\.md.*未保存/ })).toBeVisible();
  });

  it("reloads the disk version through the conflict dialog", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", file("/notes/a.md", "saved")]]));
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("local edits"));
    act(() => port.updateFile("/notes/a.md", "disk edit", "v2", 9));
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 9, version: "v2" }),
    );

    const dialog = await screen.findByRole("dialog", { name: "文件已在磁盘上更改" });
    await user.click(within(dialog).getByRole("button", { name: "载入磁盘版本" }));

    await waitFor(() => expect(editor()).toHaveTextContent("disk edit"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /a\.md/ })).not.toHaveTextContent("●");
  });

  it("offers retry and save-as after a failed save while keeping the dirty tab", async () => {
    const user = userEvent.setup();
    const first = deferred<SavedFile>();
    const port = new InspectablePort([file("/notes/a.md")]);
    port.writeResult = first.promise;
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("do not lose me"));
    editor().focus();
    await user.keyboard("{Control>}s{/Control}");
    expect(port.writes).toHaveLength(1);

    act(() => first.reject(new DocumentPortError("io", "disk full")));
    const dialog = await screen.findByRole("dialog", { name: "保存失败" });
    expect(dialog).toHaveTextContent("disk full");
    expect(within(dialog).getByRole("button", { name: "重试" })).toHaveFocus();
    expect(within(dialog).getByRole("button", { name: "重试" })).toHaveClass(
      "button-primary",
    );
    expect(screen.getByTestId("app-background")).toHaveAttribute("inert");
    expect(screen.getByRole("tab", { hidden: true, name: /a\.md.*未保存/ })).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { hidden: true, name: "Markdown 编辑器" }),
    ).toHaveTextContent("do not lose me");

    const second = deferred<SavedFile>();
    port.writeResult = second.promise;
    await user.click(within(dialog).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(port.writes).toHaveLength(2));
    expect(port.writes[1].text).toBe("do not lose me");

    act(() => second.reject(new DocumentPortError("io", "disk full again")));
    const retried = await screen.findByRole("dialog", { name: "保存失败" });
    expect(retried).toHaveTextContent("disk full again");

    // Save-as cancelled in the picker returns to the still-dirty tab.
    await user.click(within(retried).getByRole("button", { name: "另存为…" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "保存失败" })).not.toBeInTheDocument(),
    );
    expect(port.chosenTitles).toEqual(["a.md"]);
    expect(screen.getByRole("tab", { name: /a\.md.*未保存/ })).toBeVisible();
    expect(editor()).toHaveTextContent("do not lose me");
  });

  it("dismisses the save-failure dialog without touching the dirty tab", async () => {
    const user = userEvent.setup();
    const pending = deferred<SavedFile>();
    const port = new InspectablePort([file("/notes/a.md")]);
    port.writeResult = pending.promise;
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    act(() => replaceEditorText("unsaved"));
    editor().focus();
    await user.keyboard("{Control>}s{/Control}");
    act(() => pending.reject(new DocumentPortError("permission_denied", "read only")));
    await screen.findByRole("dialog", { name: "保存失败" });

    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /a\.md.*未保存/ })).toBeVisible();
    expect(editor()).toHaveTextContent("unsaved");
  });

  describe("large document light mode", () => {
    // Past the line threshold, so the tab opens in light mode. The rich
    // content sits on line 2: inside the initial viewport (jsdom has no
    // layout, so far-down lines never render) and untouched by the cursor,
    // which starts at 0 on line 1.
    const largeText = `intro\n$x$ and **bold**\n${"text\n".repeat(49_999)}tail`;
    const openLargeDocument = async (user: ReturnType<typeof userEvent.setup>) => {
      render(
        <AppShell port={new InspectablePort([file("/notes/big.md", largeText)])} />,
      );
      await user.click(screen.getByRole("button", { name: "打开文件" }));
      await screen.findByRole("tab", { name: /big\.md/ });
    };

    it("shows a banner and 继续完整渲染 restores full rendering for the tab", async () => {
      const user = userEvent.setup();
      await openLargeDocument(user);
      const banner = await screen.findByRole("status");
      expect(banner).toHaveTextContent("轻量模式");
      expect(document.querySelector(".md-math")).toBeNull();
      expect(document.querySelector(".cm-live-preview-strong")).not.toBeNull();

      await user.click(within(banner).getByRole("button", { name: "继续完整渲染" }));

      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      await waitFor(() => expect(document.querySelector(".md-math .katex")).not.toBeNull());
      expect(editor()).toHaveTextContent("text");
    });

    it("dismisses the banner without leaving light mode", async () => {
      const user = userEvent.setup();
      await openLargeDocument(user);
      const banner = await screen.findByRole("status");

      await user.click(within(banner).getByRole("button", { name: "关闭轻量模式提示" }));

      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(document.querySelector(".md-math")).toBeNull();
    });

    it("returns to automatic light mode when the tab is closed and reopened", async () => {
      const user = userEvent.setup();
      await openLargeDocument(user);
      await user.click(
        within(await screen.findByRole("status")).getByRole("button", { name: "继续完整渲染" }),
      );
      await waitFor(() => expect(document.querySelector(".md-math .katex")).not.toBeNull());

      await user.click(screen.getByRole("button", { name: "关闭 big.md" }));
      screen.getByRole("main").focus();
      await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}");

      await screen.findByRole("tab", { name: /big\.md/ });
      expect(await screen.findByRole("status")).toHaveTextContent("轻量模式");
      expect(document.querySelector(".md-math")).toBeNull();
    });

    it("keeps regular documents in full mode without a banner", async () => {
      const user = userEvent.setup();
      render(
        <AppShell port={new InspectablePort([file("/notes/small.md", "plain intro\n\n$x$ and **bold**")])} />,
      );
      await user.click(screen.getByRole("button", { name: "打开文件" }));
      await screen.findByRole("tab", { name: /small\.md/ });

      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      await waitFor(() => expect(document.querySelector(".md-math .katex")).not.toBeNull());
    });
  });

  describe("native menu actions", () => {
    const menuSubscriber = () => {
      let handler!: (action: string) => void;
      const subscribe = vi.fn(async (onAction: (action: string) => void) => {
        handler = onAction;
        return () => {};
      });
      return { subscribe, emit: (action: string) => act(() => handler(action)) };
    };

    it("creates a new document on menu.new", async () => {
      const menu = menuSubscriber();
      render(<AppShell port={new InspectablePort()} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      menu.emit("menu.new");

      expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();
    });

    it("opens files on menu.open_files", async () => {
      const menu = menuSubscriber();
      render(
        <AppShell
          port={new InspectablePort([file("/notes/a.md")])}
          subscribeToMenuActions={menu.subscribe}
        />,
      );
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      menu.emit("menu.open_files");

      expect(await screen.findByRole("tab", { name: /a\.md/ })).toBeVisible();
    });

    it("opens a workspace and reveals the sidebar on menu.open_folder", async () => {
      const menu = menuSubscriber();
      const port = new InspectablePort();
      port.chooseWorkspace = async () => ({ path: "/ws", title: "ws" });
      render(<AppShell port={port} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      menu.emit("menu.open_folder");

      const sidebar = await screen.findByRole("complementary", { name: "侧栏" });
      expect(sidebar).toBeVisible();
      await waitFor(() =>
        expect(within(sidebar).getByRole("button", { name: "切换文件夹" })).toHaveAttribute("title", "/ws"),
      );
    });

    it("saves the active document as on menu.save_as and ignores it without an active tab", async () => {
      const user = userEvent.setup();
      const menu = menuSubscriber();
      const port = new InspectablePort(
        [file("/notes/original.md")],
        { path: "/notes/copy.md", expectedVersion: null },
      );
      render(<AppShell port={port} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      // No active tab yet: the action is ignored.
      menu.emit("menu.save_as");
      expect(port.chosenTitles).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "打开文件" }));
      await screen.findByRole("tab", { name: /original\.md/ });
      menu.emit("menu.save_as");

      await waitFor(() => expect(port.writes).toHaveLength(1));
      expect(port.chosenTitles).toEqual(["original.md"]);
      expect(port.writes[0]).toMatchObject({ targetPath: "/notes/copy.md" });
    });

    it("saves the active document on menu.save and ignores it without an active tab", async () => {
      const user = userEvent.setup();
      const menu = menuSubscriber();
      const port = new InspectablePort([file("/notes/a.md", "saved")]);
      render(<AppShell port={port} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      // No active tab yet: the action is ignored.
      menu.emit("menu.save");
      expect(port.writes).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "打开文件" }));
      await screen.findByRole("tab", { name: /a\.md/ });
      act(() => replaceEditorText("changed"));
      menu.emit("menu.save");

      await waitFor(() => expect(port.writes).toHaveLength(1));
      expect(port.writes[0]).toMatchObject({
        targetPath: "/notes/a.md",
        text: "changed",
      });
    });

    it("closes the active tab on menu.close_tab and prompts for dirty documents", async () => {
      const user = userEvent.setup();
      const menu = menuSubscriber();
      const port = new InspectablePort([
        file("/notes/a.md", "a"),
        file("/notes/b.md", "b"),
      ]);
      render(<AppShell port={port} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      // No active tab yet: the action is ignored.
      menu.emit("menu.close_tab");
      expect(screen.queryByRole("tab")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "打开文件" }));
      // b.md opened last, so it is the active tab.
      expect(screen.getByRole("tab", { name: /b\.md/ })).toHaveAttribute("aria-selected", "true");
      menu.emit("menu.close_tab");
      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: /b\.md/ })).not.toBeInTheDocument(),
      );

      // A dirty active tab routes into the close-confirmation dialog.
      act(() => replaceEditorText("unsaved"));
      menu.emit("menu.close_tab");
      expect(await screen.findByRole("dialog", { name: "保存更改" })).toBeVisible();
      await user.click(
        within(screen.getByRole("dialog", { name: "保存更改" })).getByRole("button", { name: "取消" }),
      );
    });

    it("opens the settings dialog on menu.settings", async () => {
      const menu = menuSubscriber();
      render(<AppShell port={new InspectablePort()} subscribeToMenuActions={menu.subscribe} />);
      await waitFor(() => expect(menu.subscribe).toHaveBeenCalled());

      menu.emit("menu.settings");

      expect(await screen.findByRole("dialog", { name: "设置" })).toBeVisible();
    });

    it("hides the header file actions when fileActionsInHeader is false", async () => {
      const user = userEvent.setup();
      render(
        <AppShell
          port={new InspectablePort([file("/notes/a.md")])}
          fileActionsInHeader={false}
        />,
      );
      // The welcome actions stay; open a file through one of them.
      await user.click(screen.getByRole("button", { name: "打开文件" }));
      await screen.findByRole("tab", { name: /a\.md/ });

      const header = screen.getByRole("banner", { name: "应用标题栏" });
      expect(within(header).queryByRole("button", { name: "新建" })).not.toBeInTheDocument();
      expect(within(header).queryByRole("button", { name: "打开文件" })).not.toBeInTheDocument();
      expect(within(header).queryByRole("button", { name: "打开文件夹" })).not.toBeInTheDocument();
      expect(within(header).queryByRole("button", { name: "另存为…" })).not.toBeInTheDocument();
      expect(
        within(header).queryByRole("button", { name: "设置" }),
      ).not.toBeInTheDocument();
      expect(
        within(header).getByRole("button", { name: "收起侧栏" }),
      ).toBeVisible();
      const rail = screen.getByRole("navigation", { name: "活动栏" });
      expect(within(screen.getByRole("complementary", { name: "侧栏" })).getByRole("button", { name: "设置" })).toBeVisible();
      expect(within(rail).getByRole("button", { name: "打开快速切换" })).toBeVisible();
      expect(within(rail).getByRole("button", { name: "Ask Opus" })).toBeVisible();
      expect(screen.getByRole("button", { name: "编辑模式" })).toBeVisible();
      expect(within(header).queryByRole("button", { name: "翻译文档" })).toBeNull();
      await user.click(within(header).getByRole("button", { name: "展开右侧栏" }));
      expect(within(header).getByRole("button", { name: "翻译文档" })).toBeVisible();
    });
  });
});

describe("AppShell document translation", () => {
  const translateFile = (path: string, text = "saved"): OpenedFile =>
    file(path, text);
  const progressStatus = () =>
    within(screen.getByRole("dialog", { name: "翻译进度" })).getByRole("status");
  const documentPanel = () => within(screen.getByRole("tabpanel"));

  // A configured key so translation starts: the endpoint+model below match no
  // preset, so the settings address the "custom" slot — which is where the
  // credential-store fixture puts the key.
  const keyedPort = (files: Map<string, OpenedFile> | OpenedFile[] = []) =>
    new MemoryDocumentPort(
      files instanceof Map ? files : new Map(files.map((f) => [f.path, f])),
      {
        translationKeys: { custom: "test-key" },
        session: {
          recent: [],
          openPaths: [],
          activePath: null,
          workspacePath: null,
          translationSettings: {
            endpoint: "https://example.com/v1",
            model: "gpt-4o-mini",
            targetLanguage: "中文",
            concurrency: 10,
          },
        },
      },
    );

  it("translates through the toolbar, shows the result read-only, and toggles back without re-calling", async () => {
    const user = userEvent.setup();
    let resolveTranslation!: (value: string[]) => void;
    let calls = 0;
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    port.translateSegments = (_settings: TranslationSettings, segments: string[]) => {
      calls += 1;
      return new Promise<string[]>((resolve) => {
        resolveTranslation = (translated) => resolve(translated);
      });
    };
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    const translate = within(rightSidebarActions()).getByRole("button", { name: "翻译文档" });
    expect(translate).toHaveAttribute("aria-pressed", "false");
    await user.click(translate);

    // In flight: the toolbar offers cancellation and the banner shows progress.
    expect(within(rightSidebarActions()).getByRole("button", { name: "取消翻译" })).toBeVisible();
    expect(progressStatus()).toHaveTextContent("正在翻译…");

    act(() => resolveTranslation(["ｈｅｌｌｏ ｗｏｒｌｄ"]));
    const showOriginal = await within(rightSidebarActions()).findByRole("button", { name: "显示原文" });
    expect(showOriginal).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "阅读模式", pressed: true })).toBeDisabled();
    expect(editor()).toHaveTextContent("ｈｅｌｌｏ ｗｏｒｌｄ");
    expect(editor()).toHaveAttribute("contenteditable", "false");

    // Hide: the original text is restored untouched and editing resumes.
    await user.click(showOriginal);
    const showTranslation = within(rightSidebarActions()).getByRole("button", { name: "显示译文" });
    expect(showTranslation).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "编辑模式", pressed: false })).toBeEnabled();
    expect(editor()).toHaveTextContent("hello world");
    expect(editor()).not.toHaveTextContent("ｈｅｌｌｏ ｗｏｒｌｄ");
    expect(editor()).toHaveAttribute("contenteditable", "true");

    // Re-show: the in-memory result comes back with no new API call.
    await user.click(showTranslation);
    expect(screen.getByRole("button", { name: "显示原文" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(editor()).toHaveTextContent("ｈｅｌｌｏ ｗｏｒｌｄ");
    expect(calls).toBe(1);
  });

  it("shows the partial translation and per-unit progress while translating", async () => {
    const user = userEvent.setup();
    // Each 701-char paragraph subdivides into two chunk requests (600 + 101);
    // 16 chunks pack into two batched requests of 8 units each.
    // Vary both chunks so the interactive duplicate filter keeps all 16.
    const paras = Array.from({ length: 8 }, (_, i) =>
      String(i) + "x".repeat(599) + String(i) + "x".repeat(99) + "\n",
    );
    const doc = paras.join("\n");
    const port = keyedPort([translateFile("/notes/trans.md", doc)]);
    const pending: {
      segments: string[];
      resolve: (value: string[]) => void;
    }[] = [];
    port.translateSegments = (
      _settings: TranslationSettings,
      segments: string[],
    ) =>
      new Promise<string[]>((resolve) => {
        pending.push({ segments, resolve });
      });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));

    // The 16 chunks start as two batched requests; with nothing completed yet
    // the banner shows no counts and the editor stays on the original text.
    expect(pending).toHaveLength(2);
    expect(pending[0].segments).toHaveLength(8);
    expect(pending[1].segments).toHaveLength(8);
    expect(progressStatus()).toHaveTextContent("正在翻译…");
    expect(progressStatus()).not.toHaveTextContent("(");

    // With progress covering the window, the editor stays on the original
    // instead of repainting an invisible partial for every batch.
    await act(async () => {
      pending[0].resolve(pending[0].segments.map(pseudoTranslate));
    });
    await waitFor(() =>
      expect(progressStatus()).toHaveTextContent("正在翻译… (8/16)"),
    );
    expect(editor()).not.toHaveTextContent("ｘ");
    expect(editor()).toHaveAttribute("contenteditable", "false");
    await user.click(screen.getByRole("button", { name: "边译边读" }));
    expect(editor()).toHaveTextContent("ｘ");
    expect(EditorView.findFromDOM(editor())?.state.doc.toString()).toContain(
      "x",
    );
    expect(editor()).toHaveAttribute("contenteditable", "false");

    // The second batch completes: the full translation lands ready.
    await act(async () => {
      pending[1].resolve(pending[1].segments.map(pseudoTranslate));
    });
    const showOriginal = await screen.findByRole("button", { name: "显示原文" });
    expect(showOriginal).toHaveAttribute("aria-pressed", "true");
    expect(editor()).toHaveTextContent("ｘｘ");
    expect(editor().textContent).not.toContain("x");
    expect(editor()).toHaveAttribute("contenteditable", "false");
  });

  it("cancels an in-flight translation from the banner", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    port.translateSegments = () => new Promise<string[]>(() => {});
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));

    const banner = progressStatus();
    expect(banner).toHaveTextContent("正在翻译…");
    await user.click(within(banner).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog", { name: "翻译进度" })).not.toBeInTheDocument();
    expect(documentPanel().queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "翻译文档" })).toBeInTheDocument();
    expect(editor()).toHaveTextContent("hello world");
  });

  it("shows a failure banner with a working retry", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    // The pipeline retries a failed request twice before giving up, so the
    // banner only appears when all three attempts of the first run fail.
    let failures = 3;
    port.translateSegments = async (_settings: TranslationSettings, segments: string[]) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("boom");
      }
      return segments.map(pseudoTranslate);
    };
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));

    // The two automatic retries (300ms + 900ms backoff) must elapse before the
    // run fails and the editor displays the error banner.
    await waitFor(
      () =>
        expect(documentPanel().getByRole("status")).toHaveTextContent("翻译失败：boom"),
      { timeout: 5000 },
    );
    const banner = documentPanel().getByRole("status");
    expect(screen.getByRole("button", { name: "翻译文档" })).toBeInTheDocument();

    await user.click(within(banner).getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "显示原文" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(editor()).toHaveTextContent("ｈｅｌｌｏ ｗｏｒｌｄ");
  });

  it("dismisses a translation failure banner when its close button is clicked", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    port.translateSegments = async () => {
      throw new Error("translation provider returned HTTP 401 Unauthorized");
    };
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));

    const banner = await documentPanel().findByRole("status");
    expect(banner).toHaveTextContent("翻译失败：");
    await user.click(within(banner).getByRole("button", { name: "关闭翻译错误提示" }));
    expect(documentPanel().queryByRole("status")).not.toBeInTheDocument();
  });

  it("asks the user to configure the API when no key is set", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
    );
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    await user.click(screen.getByRole("button", { name: "翻译文档" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("请先在设置中配置翻译 API");
    // A missing key is a setup hint, not a failure: quiet accent tone and a
    // direct route into the settings dialog.
    expect(alert).toHaveAttribute("data-tone", "notice");
    expect(port.translationCallCount).toBe(0);

    await user.click(within(alert).getByRole("button", { name: "打开设置" }));
    expect(await screen.findByRole("dialog", { name: "设置" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("registers a viewport-range provider over the live editor and unregisters it on cleanup", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/a.md", "hello world")]);
    const { unmount } = render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    const calls = viewportProviderCalls();
    const start = calls.length;
    // The provider is registered while the editor view exists.
    await waitFor(() => expect(calls.at(-1)).not.toBeNull());
    const provider = calls.at(-1)!;

    // jsdom reports a zero-sized scroller: the getter must return null, not throw.
    expect(provider()).toBeNull();

    // With a real-sized scroller the getter maps the viewport edges to
    // character offsets through posAtCoords, on demand.
    const scroller = view.scrollDOM;
    const rect: DOMRect = {
      left: 100,
      top: 100,
      right: 700,
      bottom: 500,
      width: 600,
      height: 400,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    };
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rect);
    const coordsSpy = vi.spyOn(view, "posAtCoords");
    coordsSpy.mockImplementation((coords) =>
      coords.y === rect.top + 1 ? 10 : coords.y === rect.bottom - 1 ? 90 : null,
    );
    expect(provider()).toEqual({ from: 10, to: 90 });

    // Inverted positions are swapped into a normalized range.
    coordsSpy.mockImplementation((coords) =>
      coords.y === rect.top + 1 ? 90 : coords.y === rect.bottom - 1 ? 10 : null,
    );
    expect(provider()).toEqual({ from: 10, to: 90 });

    // Null coordinates fall back to the document bounds.
    coordsSpy.mockReturnValue(null);
    expect(provider()).toEqual({ from: 0, to: 11 });

    // Unmount unregisters the provider.
    unmount();
    expect(calls.at(-1)).toBeNull();
  });

  it("keeps the viewport provider registered through a translation run", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    const pending: {
      segments: string[];
      resolve: (value: string[]) => void;
    }[] = [];
    port.translateSegments = (
      _settings: TranslationSettings,
      segments: string[],
    ) =>
      new Promise<string[]>((resolve) => {
        pending.push({ segments, resolve });
      });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    const calls = viewportProviderCalls();
    await waitFor(() => expect(calls.at(-1)).not.toBeNull());
    const provider = calls.at(-1)!;
    const start = calls.length;

    // The run neither unregisters nor replaces the provider: the same getter
    // serves every batch pick, reading the live editor on demand. (The
    // getter itself is only consulted while batches are picked.)
    await user.click(screen.getByRole("button", { name: "翻译文档" }));
    await act(async () => {
      pending[0].resolve(pending[0].segments.map(pseudoTranslate));
    });
    await screen.findByRole("button", { name: "显示原文" });
    // No new registrations through the whole run; the provider is unchanged.
    expect(calls.slice(start)).toEqual([]);
    expect(calls.at(-1)).toBe(provider);
    // The registered getter still answers (jsdom reports zero geometry).
    expect(provider()).toBeNull();
  });

  it("keeps the translation state visible with an exit action after the outline collapses", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    port.translateSegments = async (_settings, segments) =>
      segments.map(pseudoTranslate);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));
    await screen.findByRole("button", { name: "显示原文" });

    await user.click(screen.getByRole("button", { name: "收起右侧栏" }));
    const status = screen.getByRole("group", { name: "视图状态" });
    expect(
      within(status).getByRole("button", { name: "正在查看译文，打开大纲" }),
    ).toBeVisible();

    await user.click(within(status).getByRole("button", { name: "显示原文" }));
    expect(editor()).toHaveTextContent("hello world");
    expect(screen.queryByRole("group", { name: "视图状态" })).not.toBeInTheDocument();
  });

  it("does not duplicate the translating banner's cancel action in the state bar", async () => {
    const user = userEvent.setup();
    const port = keyedPort([translateFile("/notes/trans.md", "hello world")]);
    const pending: {
      segments: string[];
      resolve: (value: string[]) => void;
    }[] = [];
    port.translateSegments = (_settings: TranslationSettings, segments: string[]) =>
      new Promise<string[]>((resolve) => pending.push({ segments, resolve }));
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    await user.click(screen.getByRole("button", { name: "翻译文档" }));
    expect(progressStatus()).toHaveTextContent("正在翻译…");

    // Until the translation finishes only the progress banner offers a cancel action.
    await user.click(screen.getByRole("button", { name: "收起右侧栏" }));
    expect(screen.queryByRole("group", { name: "视图状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读模式，打开大纲" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "取消" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "取消翻译" })).toBeNull();

    act(() => pending[0].resolve(["ｈｅｌｌｏ ｗｏｒｌｄ"]));
    const status = await screen.findByRole("group", { name: "视图状态" });
    expect(within(status).getByRole("button", { name: "显示原文" })).toBeVisible();
    await user.click(within(status).getByRole("button", { name: "正在查看译文，打开大纲" }));
    expect(await screen.findByRole("complementary", { name: "大纲侧栏" })).toBeVisible();
    expect(within(rightSidebarActions()).getByRole("button", { name: "显示原文" })).toBeVisible();
    expect(screen.queryByRole("group", { name: "视图状态" })).not.toBeInTheDocument();
  });
});

describe("AppShell manual update check", () => {
  const updateCheckButton = () =>
    within(screen.getByRole("dialog", { name: "设置" })).getByRole("button", {
      name: "检查更新",
    });
  const updateCheckHint = () =>
    within(screen.getByRole("dialog", { name: "设置" })).getByRole("status");

  it("reports manual update-check outcomes inline in the settings dialog", async () => {
    const user = userEvent.setup();
    const pending = deferred<UpdateCheckResult>();
    render(<AppShell port={new InspectablePort()} />);
    // The startup check has already consumed the default mock result by now.
    vi.mocked(checkUpdate).mockImplementationOnce(() => pending.promise);

    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(screen.getByRole("tab", { name: "关于" }));
    await user.click(updateCheckButton());

    expect(updateCheckButton()).toBeDisabled();
    expect(updateCheckHint()).toHaveTextContent("正在检查…");

    act(() => pending.resolve({ status: "up-to-date" }));
    await waitFor(() =>
      expect(updateCheckHint()).toHaveTextContent("当前已是最新版本"),
    );
    expect(updateCheckButton()).toBeEnabled();
  });

  it("drops a manual update check that resolves after the shell unmounted", async () => {
    const user = userEvent.setup();
    const pending = deferred<UpdateCheckResult>();
    const view = render(<AppShell port={new InspectablePort()} />);
    vi.mocked(checkUpdate).mockImplementationOnce(() => pending.promise);

    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(screen.getByRole("tab", { name: "关于" }));
    await user.click(updateCheckButton());
    view.unmount();

    // Resolving after unmount must not touch state on the dead shell; a
    // fresh mount starts from a clean idle state.
    act(() =>
      pending.resolve({
        status: "update",
        offer: { version: "9.9.9", downloadAndInstall: async () => {} },
      }),
    );

    render(<AppShell port={new InspectablePort()} />);
    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(screen.getByRole("tab", { name: "关于" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(updateCheckButton()).toBeEnabled();
  });
});

describe("AppShell context menus and document title", () => {
  const menuItems = () => {
    const menu = screen.getByRole("menu");
    return within(menu)
      .getAllByRole("menuitem")
      .map((item) => {
        // Shortcuts ride in the same button, so drop the hint span before
        // comparing labels (platform-dependent ⌘/Ctrl rendering).
        item.querySelector(".context-menu-shortcut")?.remove();
        return item.textContent?.trim();
      });
  };
  const menuItem = (name: string | RegExp) => {
    const menu = screen.getByRole("menu");
    const matcher = typeof name === "string" ? new RegExp(name) : name;
    return within(menu).getByRole("menuitem", { name: matcher });
  };

  it("shows selection-specific commands only when the note has a selection", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort([file("/notes/menu.md", "body text")])} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const panel = screen.getByRole("tabpanel");
    const open = () => fireEvent.contextMenu(panel, { clientX: 120, clientY: 120 });
    const close = () => fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const select = (from: number, to = from) => {
      const view = EditorView.findFromDOM(editor())!;
      act(() => view.dispatch({ selection: { anchor: from, head: to } }));
    };
    open();
    expect(menuItems()).toEqual(["撤销", "粘贴", "全选", "添加书签", "翻译文档"]);
    expect(menuItem("撤销")).toBeEnabled();
    close();

    select(0, 4);
    open();
    expect(menuItems()).toEqual(["撤销", "剪切", "复制", "粘贴", "全选", "添加书签（所选内容）", "Ask Opus", "翻译所选内容"]);
    close();
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    open();
    expect(menuItems()).toEqual(["复制", "全选", "添加书签（所选内容）", "Ask Opus", "翻译所选内容"]);
    close();
    select(2);
    open();
    expect(menuItems()).toEqual(["全选", "添加书签", "翻译文档"]);
    close();
    await user.click(screen.getByRole("button", { name: "阅读模式" }));
    expect(screen.getByRole("button", { name: "编辑模式" })).toHaveAttribute("aria-pressed", "false");
  });

  it("translates just a backwards selection in a floating window without changing the document", async () => {
    const user = userEvent.setup();
    const source = "Private 🌊 chosen text outside.";
    const port = new InspectablePort([file("/notes/a.md", source)]);
    port.translationKeySlots.add("custom");
    const keyCheck = vi.spyOn(port, "hasTranslationKey");
    const translate = vi.spyOn(port, "translateSegments");
    render(<StrictMode><AppShell port={port} /></StrictMode>);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const view = EditorView.findFromDOM(editor())!;
    const head = source.indexOf("chosen");
    const anchor = head + "chosen text".length;
    act(() => view.dispatch({ selection: { anchor, head } }));
    const original = view.state.doc;
    fireEvent.contextMenu(screen.getByRole("tabpanel"));
    expect(keyCheck).not.toHaveBeenCalled();
    expect(translate).not.toHaveBeenCalled();
    expect(menuItems()).not.toContain("翻译文档");
    await user.click(menuItem("翻译所选内容"));
    const dialog = await screen.findByRole("dialog", { name: "选区翻译" });
    await within(dialog).findByText("ｃｈｏｓｅｎ ｔｅｘｔ");
    expect(keyCheck).toHaveBeenCalledOnce();
    expect(translate.mock.calls.map(([, texts]) => texts)).toEqual([["chosen text"]]);
    expect(screen.queryByRole("dialog", { name: "翻译进度" })).not.toBeInTheDocument();
    expect(view.state.doc).toBe(original);
    expect(view.state.readOnly).toBe(false);
    await user.keyboard("{Escape}");
    expect(dialog).not.toBeInTheDocument();
    expect(view.state.selection.main).toMatchObject({ anchor, head });
    expect(port.writes).toEqual([]);
  });

  it("translates disjoint selections in order without the intervening text or an empty primary caret", async () => {
    const user = userEvent.setup();
    const source = "first PRIVATE second";
    const port = new InspectablePort([file("/notes/a.md", source)]);
    port.translationKeySlots.add("custom");
    const translate = vi.spyOn(port, "translateSegments");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const view = EditorView.findFromDOM(editor())!;
    const selection = EditorSelection.create([
      EditorSelection.range(0, 5),
      EditorSelection.cursor(8),
      EditorSelection.range(source.length, source.indexOf("second")),
    ], 1);
    act(() => view.dispatch({ selection }));
    fireEvent.contextMenu(screen.getByRole("tabpanel"));
    await user.click(menuItem("翻译所选内容"));
    const popup = await screen.findByRole("dialog", { name: "选区翻译" });
    await within(popup).findByText("ｓｅｃｏｎｄ");
    expect(within(popup).getByText("ｆｉｒｓｔ")).toBeVisible();
    expect(translate.mock.calls.flatMap(([, chunks]) => chunks.map(s => s.trim()))).toEqual(["first", "second"]);
    expect(view.state.selection.eq(selection)).toBe(true);
  });

  it("invalidates a selection translation during key lookup when the source revision changes", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/a.md", "one two three")]);
    const lookup = deferred<boolean>();
    const keyCheck = vi.spyOn(port, "hasTranslationKey").mockReturnValue(lookup.promise);
    const translate = vi.spyOn(port, "translateSegments");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const view = EditorView.findFromDOM(editor())!;
    act(() => view.dispatch({ selection: { anchor: 4, head: 7 } }));
    fireEvent.contextMenu(screen.getByRole("tabpanel"));
    await user.click(menuItem("翻译所选内容"));
    await waitFor(() => expect(keyCheck).toHaveBeenCalledOnce());
    expect(screen.getByRole("dialog", { name: "选区翻译" })).toBeVisible();
    act(() => view.dispatch({ changes: { from: 4, to: 7, insert: "six" } }));
    expect(screen.queryByRole("dialog", { name: "选区翻译" })).toBeNull();
    await act(async () => lookup.resolve(true));
    expect(translate).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("one six three");
  });

  it("does not turn a stale or blank selection into a whole-document request", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/a.md", "one   two")]);
    port.translationKeySlots.add("custom");
    const translate = vi.spyOn(port, "translateSegments");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const view = EditorView.findFromDOM(editor())!;
    act(() => view.dispatch({ selection: { anchor: 3, head: 6 } }));
    fireEvent.contextMenu(screen.getByRole("tabpanel"));
    expect(menuItem("翻译所选内容")).toBeDisabled();
    await user.keyboard("{Escape}");
    act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
    fireEvent.contextMenu(screen.getByRole("tabpanel"));
    act(() => view.dispatch({ changes: { from: 0, to: 3, insert: "six" } }));
    await user.click(menuItem("翻译所选内容"));
    expect(translate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "选区翻译" })).toBeNull();
  });

  it("copies a table cell DOM selection through the editor menu without touching CodeMirror", async () => {
    const user = userEvent.setup();
    const source = [
      "Before untouched",
      "",
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | old |",
      "",
    ].join("\n");
    render(
      <AppShell port={new InspectablePort([file("/notes/table.md", source)])} />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const cell = tableCell(2);
    cell.focus();
    const text = cell.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) {
      throw new Error("Expected a plain-text cell");
    }
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 2);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (value: string) => {
          written.push(value);
        }),
        readText: vi.fn(async () => ""),
      },
    });
    try {
      fireEvent.contextMenu(screen.getByRole("tabpanel"), {
        clientX: 120,
        clientY: 120,
      });
      await user.click(menuItem("复制"));
      await waitFor(() => expect(written).toEqual(["Ad"]));
      // Menu open/close kept the cell DOM selection alive.
      await waitFor(() => expect(cell).toHaveFocus());
      expect(document.getSelection()?.toString()).toBe("Ad");
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("pastes clipboard text into a table cell through the editor menu and commits the source", async () => {
    const user = userEvent.setup();
    const source = [
      "Before untouched",
      "",
      "| Name | Note |",
      "| --- | --- |",
      "| Ada | old |",
      "",
    ].join("\n");
    render(
      <AppShell port={new InspectablePort([file("/notes/table.md", source)])} />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const cell = tableCell(2);
    cell.focus();
    const text = cell.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) {
      throw new Error("Expected a plain-text cell");
    }
    const range = document.createRange();
    range.setStart(text, 1);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn(async () => "XY"),
      },
    });
    try {
      fireEvent.contextMenu(screen.getByRole("tabpanel"), {
        clientX: 120,
        clientY: 120,
      });
      expect(menuItems()).toEqual(["撤销", "粘贴", "全选", "添加书签", "翻译文档"]);
      await user.click(menuItem("粘贴"));
      await waitFor(() => expect(cell.textContent).toBe("AXYda"));
      const view = EditorView.findFromDOM(editor());
      expect(view?.state.doc.toString()).toContain("| AXYda | old |");
    } finally {
      delete (navigator as { clipboard?: unknown }).clipboard;
    }
  });

  it("opens the fallback menu in the empty state with new/open/settings actions", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new InspectablePort()} />);

    fireEvent.contextMenu(
      screen.getByRole("region", { name: "空白状态" }),
      { clientX: 80, clientY: 80 },
    );
    expect(menuItems()).toEqual([
      "新建",
      "打开文件",
      "打开文件夹",
      "设置",
    ]);

    await user.click(menuItem("新建"));
    expect(await screen.findByRole("tab", { name: /未命名/ })).toBeVisible();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("adds translation and presentation only to the active note's more menu", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/a.md"), file("/notes/b.md")]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const first = await screen.findByRole("tab", { name: "a.md" });
    await user.click(first);
    act(() => replaceEditorText("edited alpha"));
    fireEvent.contextMenu(first, { clientX: 100, clientY: 100 });
    const tabActions = menuItems();
    expect(tabActions).toEqual(["重命名", "保存", "加入书签", "关闭标签"]);
    await user.keyboard("{Escape}");

    const more = screen.getByRole("button", { name: "更多文档操作" });
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    expect(more).toHaveAttribute("aria-expanded", "false");
    more.focus();
    await user.keyboard("{Enter}");
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(menuItems()).toEqual(["重命名", "保存", "加入书签", "翻译文档", "演示模式", "关闭标签"]);
    expect(menuItem("保存")).toBeEnabled();
    await user.click(menuItem("保存"));
    await waitFor(() => expect(port.writes).toHaveLength(1));
    expect(port.writes[0]).toMatchObject({ targetPath: "/notes/a.md", text: "edited alpha" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(more).toHaveAttribute("aria-expanded", "false");

    await user.click(screen.getByRole("tab", { name: "b.md" }));
    await user.click(screen.getByRole("button", { name: "更多文档操作" }));
    expect(menuItem("保存")).toBeDisabled();
    await user.click(menuItem("关闭标签"));
    expect(screen.queryByRole("tab", { name: "b.md" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "a.md", selected: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "展开右侧栏" })).toBeVisible();
  });

  it("offers rename, save, bookmark and close on a saved tab and enables save when dirty", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([file("/notes/a.md", "saved")]);
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));

    const tab = screen.getByRole("tab", { name: /a\.md/ });
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 100 });
    expect(menuItems()).toEqual([
      "重命名",
      "保存",
      "加入书签",
      "关闭标签",
    ]);
    // Closing a tab is a normal action, not a destructive one.
    expect(menuItem("关闭标签")).not.toHaveClass("context-menu-item-danger");
    // A clean tab has nothing to save; the command is disabled.
    expect(menuItem("保存")).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    // A dirty tab can save from the menu.
    act(() => replaceEditorText("changed"));
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 100 });
    expect(menuItem("保存")).toBeEnabled();
    await user.click(menuItem("保存"));
    await waitFor(() => expect(port.writes).toHaveLength(1));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Rename routes into the title editor on the active tab.
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 100 });
    await user.click(menuItem("重命名"));
    expect(
      await screen.findByRole("textbox", { name: "文档标题" }),
    ).toHaveValue("a");
  });

  it("names an untitled document through Save As from the tab menu and closes through the menu", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([], {
      path: "/notes/named.md",
      expectedVersion: null,
    });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "新建" }));

    // An untitled document has no file to rename; 重命名 routes to Save As.
    const tab = screen.getByRole("tab", { name: /未命名/ });
    fireEvent.contextMenu(tab, { clientX: 100, clientY: 100 });
    expect(menuItem("重命名")).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: /书签/ })).not.toBeInTheDocument();
    await user.click(menuItem("重命名"));
    await waitFor(() => expect(port.writes).toHaveLength(1));
    expect(port.writes[0]).toMatchObject({ targetPath: "/notes/named.md" });
    const namedTab = await screen.findByRole("tab", { name: /named\.md/ });

    fireEvent.contextMenu(namedTab, { clientX: 100, clientY: 100 });
    expect(menuItem("加入书签")).toBeEnabled();
    await user.click(menuItem("关闭标签"));
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("names an untitled document through Save As from its title button", async () => {
    const user = userEvent.setup();
    const port = new InspectablePort([], {
      path: "/notes/named.md",
      expectedVersion: null,
    });
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "新建" }));

    await user.click(screen.getByRole("button", { name: "未命名" }));
    await waitFor(() => expect(port.writes).toHaveLength(1));
    expect(port.writes[0]).toMatchObject({ targetPath: "/notes/named.md" });
  });

  it("renames the document from the title editor, updating the tab title", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "hello")]]),
    );
    const renameSpy = vi.spyOn(port, "renameDocument");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    // The title drops the .md extension and opens an inline editor on click.
    const title = screen.getByRole("button", { name: "a" });
    expect(title).not.toHaveTextContent(".md");
    await user.click(title);
    const input = screen.getByRole("textbox", { name: "文档标题" });
    expect(input).toHaveValue("a");

    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(renameSpy).toHaveBeenCalledWith("/notes/a.md", "renamed"));
    expect(screen.getByRole("tab", { name: /renamed\.md/ })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "renamed" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("textbox", { name: "文档标题" }),
    ).not.toBeInTheDocument();
  });

  it("cancels a title rename on Escape without touching the document", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "hello")]]),
    );
    const renameSpy = vi.spyOn(port, "renameDocument");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    await user.click(screen.getByRole("button", { name: "a" }));
    const input = screen.getByRole("textbox", { name: "文档标题" });
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: "文档标题" }),
      ).not.toBeInTheDocument(),
    );
    expect(renameSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /a\.md/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "a" })).toBeVisible();
  });

  it("commits a title rename on blur so the editor is never left behind", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "hello")]]),
    );
    const renameSpy = vi.spyOn(port, "renameDocument");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    await user.click(screen.getByRole("button", { name: "a" }));
    const input = screen.getByRole("textbox", { name: "文档标题" });
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.blur(input);

    await waitFor(() => expect(renameSpy).toHaveBeenCalledWith("/notes/a.md", "renamed"));
    expect(
      screen.queryByRole("textbox", { name: "文档标题" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /renamed\.md/ })).toBeVisible();
  });

  it("closes the title editor quietly when blurred without changes", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "hello")]]),
    );
    const renameSpy = vi.spyOn(port, "renameDocument");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    await user.click(screen.getByRole("button", { name: "a" }));
    fireEvent.blur(screen.getByRole("textbox", { name: "文档标题" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: "文档标题" }),
      ).not.toBeInTheDocument(),
    );
    expect(renameSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "a" })).toBeVisible();
  });

  it("remounts and refocuses the title editor when rename is requested again", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "hello")]]),
    );
    const renameSpy = vi.spyOn(port, "renameDocument");
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    await screen.findByRole("tab", { name: /a\.md/ });

    // Open the title editor, then re-request the rename from the tab menu:
    // the editor must remount and retake focus instead of leaving a stale
    // box in place. Blurring into the menu closes the first editor quietly
    // (unchanged name), so no rename hits the backend.
    await user.click(screen.getByRole("button", { name: "a" }));
    const first = screen.getByRole("textbox", { name: "文档标题" });

    fireEvent.contextMenu(screen.getByRole("tab", { name: /a\.md/ }), {
      clientX: 100,
      clientY: 100,
    });
    await user.click(menuItem("重命名"));

    const second = await screen.findByRole("textbox", { name: "文档标题" });
    expect(second).not.toBe(first);
    expect(second).toHaveValue("a");
    await waitFor(() => expect(second).toHaveFocus());
    expect(renameSpy).not.toHaveBeenCalled();
  });
});

describe("withAssetScopeForSavedImage", () => {
  const port = (
    overrides: Partial<{
      savedPath: string | null;
      acquireRejects: boolean;
    }> = {},
  ) => {
    const acquireDocumentScope = vi.fn(async () => {
      if (overrides.acquireRejects) throw new Error("scope denied");
    });
    const saveClipboardImage = vi.fn(async () => overrides.savedPath ?? null);
    return {
      saveClipboardImage,
      acquireDocumentScope,
      wrapper: withAssetScopeForSavedImage(
        { saveClipboardImage, acquireDocumentScope },
        "tab-1",
      ),
    };
  };

  const input = (overrides: Partial<ClipboardImageInput> = {}) => ({
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: "image/png" as const,
    documentPath: "/notes/a.md",
    ...overrides,
  });

  it("acquires a scope for the image's directory when the pick is a subdirectory", async () => {
    const { saveClipboardImage, acquireDocumentScope, wrapper } = port({
      savedPath: "images/paste.png",
    });

    await expect(wrapper(input())).resolves.toBe("images/paste.png");

    expect(saveClipboardImage).toHaveBeenCalledOnce();
    expect(acquireDocumentScope).toHaveBeenCalledWith(
      "tab-1",
      "/notes/images/paste.png",
    );
  });

  it("acquires a scope for an absolute pick outside the document directory", async () => {
    const { acquireDocumentScope, wrapper } = port({
      savedPath: "/tmp/notes/images/paste.png",
    });

    await expect(wrapper(input())).resolves.toBe("/tmp/notes/images/paste.png");

    expect(acquireDocumentScope).toHaveBeenCalledWith(
      "tab-1",
      "/tmp/notes/images/paste.png",
    );
  });

  it("keeps the saved path relative to the document directory", async () => {
    const { wrapper } = port({ savedPath: "image-2026.png" });

    await expect(wrapper(input())).resolves.toBe("image-2026.png");
  });

  it("does not acquire a scope when the save dialog is cancelled", async () => {
    const { saveClipboardImage, acquireDocumentScope, wrapper } = port({
      savedPath: null,
    });

    await expect(wrapper(input())).resolves.toBeNull();

    expect(saveClipboardImage).toHaveBeenCalledOnce();
    expect(acquireDocumentScope).not.toHaveBeenCalled();
  });

  it("cannot resolve a relative pick without a document path and still returns it", async () => {
    const { acquireDocumentScope, wrapper } = port({
      savedPath: "images/paste.png",
    });

    await expect(
      wrapper(input({ documentPath: null })),
    ).resolves.toBe("images/paste.png");

    expect(acquireDocumentScope).not.toHaveBeenCalled();
  });

  it("returns the saved path even when the scope grant fails", async () => {
    const { acquireDocumentScope, wrapper } = port({
      savedPath: "/tmp/notes/images/paste.png",
      acquireRejects: true,
    });

    await expect(wrapper(input())).resolves.toBe("/tmp/notes/images/paste.png");

    expect(acquireDocumentScope).toHaveBeenCalledWith(
      "tab-1",
      "/tmp/notes/images/paste.png",
    );
  });
});

describe("AppShell window layout and scrolling title", () => {
  const originalInnerWidth = window.innerWidth;
  const resizeWindow = (width: number) => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: width,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
  };
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalInnerWidth,
    });
  });

  const openDocument = async (user: ReturnType<typeof userEvent.setup>) => {
    render(
      <AppShell
        port={
          new InspectablePort([
            file("/notes/layout.md", "# Alpha\n\nfirst\n\n## Beta\n\nsecond"),
          ])
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开文件" }));
  };

  it("reclaims the outline before the explorer and restores both when widened", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    expect(screen.getByRole("button", { name: "收起右侧栏" })).toBeInTheDocument();

    // 680px with both panels open: the outline folds away, the explorer and
    // an editor column of 376px remain.
    resizeWindow(680);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "展开右侧栏" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();

    // A little narrower the explorer stays visible but clamped; below 120px
    // of panel room it folds too, rather than crushing the editor.
    resizeWindow(560);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument(),
    );
    resizeWindow(470);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "展开侧栏" })).toBeInTheDocument(),
    );

    // Widening restores the automatically collapsed panels (explorer first).
    resizeWindow(1200);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收起右侧栏" })).toBeInTheDocument(),
    );
  });

  it("makes room for a manually opened outline instead of crushing the editor", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    resizeWindow(680);
    // Wait for the resize frame. The toggle is already visible at 1024px.
    await waitFor(() =>
      expect(screen.getByRole("slider", { name: "调整侧栏宽度" }))
        .toHaveAttribute("aria-valuemax", "316"),
    );

    // Opening the outline here would leave a 76px editor; the explorer gives
    // way instead, and the outline still opens.
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "展开侧栏" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "收起右侧栏" })).toBeInTheDocument();
  });

  it("folds the document title after scrolling and restores it at the top", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    const title = document.querySelector<HTMLElement>(".document-title");
    if (!title) throw new Error("document title not found");

    act(() => {
      view.scrollDOM.scrollTop = 240;
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(title).toHaveAttribute("data-compact", "true"));
    expect(title).toHaveAttribute("inert");

    act(() => {
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() =>
      expect(title).not.toHaveAttribute("data-compact"),
    );
    expect(title).not.toHaveAttribute("inert");
  });

  it("marks the heading at the top of the viewport as the outline's current location", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    // At the document top the first heading owns the viewport.
    await waitFor(() => {
      const row = screen.getByRole("treeitem", { name: "Alpha" });
      expect(row).toHaveAttribute("aria-current", "location");
    });
    expect(
      screen.getByRole("treeitem", { name: "Beta" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("exits reading from the document controls without a separate reading status bar", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await user.click(screen.getByRole("button", { name: "编辑模式" }));
    await user.click(screen.getByRole("button", { name: "收起右侧栏" }));

    expect(screen.queryByRole("group", { name: "视图状态" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读模式，打开大纲" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "返回编辑" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "阅读模式", pressed: true }));
    expect(screen.getByRole("button", { name: "编辑模式", pressed: false })).toBeVisible();
    expect(screen.getByRole("button", { name: "展开右侧栏" })).toBeVisible();
    expect(editor()).toHaveAttribute("contenteditable", "true");
  });

  it("filters the active document's headings from the dedicated outline toolbar", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    const outline = within(screen.getByRole("complementary", { name: "大纲侧栏" }));
    await outline.findByRole("treeitem", { name: "Beta" });
    const toolbar = within(outline.getByRole("toolbar", { name: "大纲工具" }));
    expect(toolbar.getAllByRole("button")).toHaveLength(3);
    expect(toolbar.getByRole("button", { name: "自动滚动至当前章节" })).toBeVisible();
    expect(toolbar.getByRole("button", { name: "全部折叠" })).toBeEnabled();

    await user.click(toolbar.getByRole("button", { name: "筛选" }));
    const filter = outline.getByRole("searchbox", { name: "筛选大纲" });
    await user.type(filter, "No matching heading");
    expect(outline.queryByRole("treeitem", { name: "Beta" })).not.toBeInTheDocument();
    expect(editor()).toHaveTextContent("Beta");
    await user.clear(filter);
    expect(await outline.findByRole("treeitem", { name: "Beta" })).toBeVisible();
  });

  it("clamps a restored 600px explorer at 680px instead of crushing the editor", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 680,
    });
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
          sidebar: {
            collapsed: false,
            tabsSectionCollapsed: false,
            filesSectionCollapsed: false,
            width: 600,
          },
        },
      },
    );
    render(<AppShell port={port} />);
    await screen.findByRole("tab", { name: /a\.md/ });
    const rail = document.querySelector(".sidebar-rail");
    if (!rail) throw new Error("sidebar rail not found");

    // 680 - 44 (activity rail) - 320 (editor floor) = 316px of panel room.
    await waitFor(() => expect(rail).toHaveStyle({ width: "316px" }));
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();
    expect(port.session?.sidebar).toMatchObject({
      collapsed: false,
      width: 600,
    });
  });

  it("re-settles when session preferences arrive after mount", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 680,
    });
    const pending = deferred<PersistedSession | null>();
    const port = new InspectablePort([file("/notes/late.md", "# Late")]);
    port.sessionToLoad = pending.promise;
    const user = userEvent.setup();
    render(<AppShell port={port} />);
    await user.click(screen.getByRole("button", { name: "打开文件" }));
    const rail = document.querySelector(".sidebar-rail");
    if (!rail) throw new Error("sidebar rail not found");
    await waitFor(() => expect(rail).toHaveStyle({ width: "260px" }));

    act(() =>
      pending.resolve({
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        sidebar: {
          collapsed: false,
          tabsSectionCollapsed: false,
          filesSectionCollapsed: false,
          width: 600,
        },
      }),
    );

    // The late 600px preference is clamped to the room, not persisted back
    // and never reduces the editor below its floor.
    await waitFor(() => expect(rail).toHaveStyle({ width: "316px" }));
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();
    expect(port.sessionToLoad).not.toBeNull();
  });

  it("clamps a manually expanded 600px explorer at 680px", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 680,
    });
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
          sidebar: {
            collapsed: true,
            tabsSectionCollapsed: false,
            filesSectionCollapsed: false,
            width: 600,
          },
        },
      },
    );
    const user = userEvent.setup();
    render(<AppShell port={port} />);
    await screen.findByRole("tab", { name: /a\.md/ });

    await user.click(screen.getByRole("button", { name: "展开侧栏" }));
    const rail = document.querySelector(".sidebar-rail");
    if (!rail) throw new Error("sidebar rail not found");
    await waitFor(() => expect(rail).toHaveStyle({ width: "316px" }));
    expect(port.session?.sidebar).toMatchObject({
      collapsed: false,
      width: 600,
    });
  });

  it("clamps a manually opened 600px outline and makes the explorer give way", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 680,
    });
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
          outline: { width: 600 },
        },
      },
    );
    const user = userEvent.setup();
    render(<AppShell port={port} />);
    await screen.findByRole("tab", { name: /a\.md/ });
    const outline = document.querySelector(".outline-sidebar");
    if (!outline) throw new Error("outline not found");
    await waitFor(() => expect(outline).toHaveStyle({ width: "600px" }));

    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    // 600px cannot fit beside the explorer; the explorer yields and the
    // outline displays at the 316px room limit, leaving the 320px floor.
    await waitFor(() => expect(outline).toHaveStyle({ width: "316px" }));
    expect(screen.getByRole("button", { name: "展开侧栏" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起右侧栏" })).toBeInTheDocument();
  });

  it("caps a dragged panel by the other panel and the editor floor", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/drag.md", file("/notes/drag.md", "# Drag")]]),
      {
        workspace: { path: "/notes", title: "notes" },
        session: {
          recent: [],
          openPaths: ["/notes/drag.md"],
          activePath: "/notes/drag.md",
          workspacePath: "/notes",
        },
      },
    );
    render(<AppShell port={port} />);
    await screen.findByRole("tab", { name: /drag\.md/ });
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    const sidebar = screen.getByRole("complementary", { name: "侧栏" });
    const resizer = screen.getByRole("slider", { name: "调整侧栏宽度" });
    // 1024 - 44 - 320 (editor) - 300 (outline) = 360px.
    expect(resizer).toHaveAttribute("aria-valuemax", "360");
    fireEvent.pointerDown(resizer, { pointerId: 12, button: 0, clientX: 300 });
    fireEvent.pointerMove(resizer, { pointerId: 12, clientX: 3000, buttons: 1 });
    await waitFor(() => expect(sidebar).toHaveStyle({ width: "360px" }));
    fireEvent.pointerUp(resizer, { pointerId: 12 });
    await waitFor(() => expect(port.session?.sidebar?.width).toBe(360));
    expect(1024 - 44 - 360 - 300).toBe(320);

    // At the cap the keyboard cannot grow the panel any further, and the
    // outline cannot widen past the room the sidebar leaves it.
    fireEvent.keyDown(resizer, { key: "ArrowRight" });
    expect(sidebar).toHaveStyle({ width: "360px" });
    const outline = screen.getByRole("complementary", { name: "大纲侧栏" });
    const outlineResizer = screen.getByRole("slider", { name: "调整大纲宽度" });
    expect(outlineResizer).toHaveAttribute("aria-valuemax", "300");
    fireEvent.keyDown(outlineResizer, { key: "ArrowLeft" });
    expect(outline).toHaveStyle({ width: "300px" });
  });

  it("does not persist an automatic explorer hide and restores it on a wide restart", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1200,
    });
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
          sidebar: {
            collapsed: false,
            tabsSectionCollapsed: false,
            filesSectionCollapsed: false,
            width: 600,
          },
        },
      },
    );
    const first = render(<AppShell port={port} />);
    await screen.findByRole("tab", { name: /a\.md/ });
    const rail = document.querySelector(".sidebar-rail");
    if (!rail) throw new Error("sidebar rail not found");
    await waitFor(() => expect(rail).toHaveStyle({ width: "600px" }));

    // 470 leaves 106px of panel room, below the 120px explorer minimum.
    resizeWindow(470);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "展开侧栏" })).toBeInTheDocument(),
    );
    expect(port.session?.sidebar).toMatchObject({
      collapsed: false,
      width: 600,
    });

    resizeWindow(1200);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument(),
    );
    await waitFor(() => expect(rail).toHaveStyle({ width: "600px" }));

    first.unmount();
    render(<AppShell port={port} />);
    // The persisted preference was never rewritten to collapsed: a restart
    // at a wide window shows the explorer again.
    await waitFor(() =>
      expect(document.querySelector(".sidebar-rail")).toHaveStyle({
        width: "600px",
      }),
    );
    expect(screen.getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();
  });

  it("keeps a focused document title expanded while the editor scrolls", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    const title = document.querySelector<HTMLElement>(".document-title");
    if (!title) throw new Error("document title not found");
    const titleButton = screen.getByRole("button", { name: "layout" });

    act(() => titleButton.focus());
    expect(titleButton).toHaveFocus();
    act(() => {
      view.scrollDOM.scrollTop = 240;
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(title).not.toHaveAttribute("data-compact"));
    expect(title).not.toHaveAttribute("inert");
    expect(titleButton).toHaveFocus();

    // Once focus leaves the title it may fold again.
    act(() => titleButton.blur());
    act(() => {
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(title).toHaveAttribute("data-compact", "true"));
  });

  it("keeps the title folded across outline republications inside the hysteresis band", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    const view = EditorView.findFromDOM(editor());
    if (!view) throw new Error("EditorView not found");
    const title = document.querySelector<HTMLElement>(".document-title");
    if (!title) throw new Error("document title not found");
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));

    act(() => {
      view.scrollDOM.scrollTop = 240;
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
    await waitFor(() => expect(title).toHaveAttribute("data-compact", "true"));

    // Move into the 72–96px hysteresis band without a scroll event, then
    // edit a heading: the outline republishes, but the title must stay folded.
    act(() => {
      view.scrollDOM.scrollTop = 84;
      replaceEditorText("# Alpha\n\nfirst typed\n\n## Beta\n\nsecond");
    });
    await waitFor(() =>
      expect(screen.getByRole("treeitem", { name: "Alpha" })).toBeInTheDocument(),
    );
    expect(title).toHaveAttribute("data-compact", "true");
  });

  it("refreshes the active outline heading when the outline republishes", async () => {
    const user = userEvent.setup();
    await openDocument(user);
    await user.click(screen.getByRole("button", { name: "展开右侧栏" }));
    await waitFor(() =>
      expect(screen.getByRole("treeitem", { name: "Alpha" })).toHaveAttribute(
        "aria-current",
        "location",
      ),
    );

    act(() =>
      replaceEditorText("# Gamma\n\n# Alpha\n\n## Beta\n\nsecond"),
    );
    await waitFor(() =>
      expect(screen.getByRole("treeitem", { name: "Gamma" })).toHaveAttribute(
        "aria-current",
        "location",
      ),
    );
    expect(
      screen.getByRole("treeitem", { name: "Alpha" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("switches the view-mode button label and icon to the mode a click will reach", async () => {
    const user = userEvent.setup();
    await openDocument(user);

    const editing = screen.getByRole("button", { name: "编辑模式" });
    expect(editing).toHaveAttribute("title", "切换到阅读模式");
    expect(editing.querySelector('[data-view-icon="book"]')).not.toBeNull();

    await user.click(editing);
    const reading = screen.getByRole("button", { name: "阅读模式" });
    expect(reading).toHaveAttribute("title", "切换到编辑模式");
    expect(reading.querySelector('[data-view-icon="pencil"]')).not.toBeNull();
  });

  it("renders reading-column resize handles only with an active document and enough width", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1200,
    });
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    expect(
      screen.queryByRole("slider", { name: "调整正文宽度（左侧）" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("slider", { name: "调整正文宽度（右侧）" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "新建" }));
    const left = screen.getByRole("slider", { name: "调整正文宽度（左侧）" });
    const right = screen.getByRole("slider", { name: "调整正文宽度（右侧）" });
    expect(left).toHaveAttribute("aria-orientation", "vertical");
    expect(right).toHaveAttribute("aria-orientation", "vertical");

    // 440px leaves 440 - 44 (rail) - 260 (sidebar) - 48 (margins) = 88px < 400px min.
    resizeWindow(440);
    await waitFor(() =>
      expect(
        screen.queryByRole("slider", { name: "调整正文宽度（右侧）" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("resizes the reading column by dragging edge handles, cancels cleanly, and resets on double-click", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1400,
    });
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", file("/notes/a.md", "# Alpha\n\nBody text.")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    render(<AppShell port={port} />);

    const right = await screen.findByRole("slider", { name: "调整正文宽度（右侧）" });
    const left = screen.getByRole("slider", { name: "调整正文宽度（左侧）" });

    // Drag right handle 40px outward -> symmetric +80px from 760px -> 840px.
    fireEvent.pointerDown(right, { pointerId: 11, button: 0, clientX: 900 });
    expect(document.body).toHaveClass("content-width-resizing");
    fireEvent.pointerMove(right, { pointerId: 11, clientX: 940, buttons: 1 });
    await waitFor(() => expect(editor().style.maxWidth).toBe("840px"));
    expect(document.documentElement.style.getPropertyValue("--editor-content-width")).toBe("760px");
    expect(document.documentElement.dataset.editorWidthMode).toBeUndefined();
    fireEvent.pointerUp(right, { pointerId: 11 });
    expect(editor().style.maxWidth).toBe("");
    expect(document.documentElement.dataset.editorWidthMode).toBe("fixed");
    expect(document.body).not.toHaveClass("content-width-resizing");

    await waitFor(() =>
      expect(port.session?.editorPreferences).toMatchObject({
        contentWidthPx: 840,
        contentWidthPinned: true,
      }),
    );

    // Drag left handle 30px rightward (inward) -> -60px from 840px -> 780px,
    // committed via lost-up buttons: 0 unstrand guard.
    fireEvent.pointerDown(left, { pointerId: 12, button: 0, clientX: 300 });
    fireEvent.pointerMove(left, { pointerId: 12, clientX: 330, buttons: 1 });
    await waitFor(() => expect(editor().style.maxWidth).toBe("780px"));
    expect(document.documentElement.style.getPropertyValue("--editor-content-width")).toBe("840px");
    fireEvent.pointerMove(left, { pointerId: 12, clientX: 330, buttons: 0 });
    expect(document.body).not.toHaveClass("content-width-resizing");
    await waitFor(() =>
      expect(port.session?.editorPreferences?.contentWidthPx).toBe(780),
    );

    // Cancelling restores the committed width without persisting.
    fireEvent.pointerDown(right, { pointerId: 13, button: 0, clientX: 900 });
    fireEvent.pointerMove(right, { pointerId: 13, clientX: 960, buttons: 1 });
    await waitFor(() => expect(editor().style.maxWidth).toBe("900px"));
    expect(document.documentElement.style.getPropertyValue("--editor-content-width")).toBe("780px");
    fireEvent.pointerCancel(right, { pointerId: 13 });
    expect(editor().style.maxWidth).toBe("");
    expect(document.body).not.toHaveClass("content-width-resizing");
    expect(
      document.documentElement.style.getPropertyValue("--editor-content-width"),
    ).toBe("780px");
    expect(port.session?.editorPreferences?.contentWidthPx).toBe(780);

    // Keyboard arrow adjustments step by 20px.
    fireEvent.keyDown(right, { key: "ArrowRight" });
    await waitFor(() =>
      expect(port.session?.editorPreferences?.contentWidthPx).toBe(800),
    );
    fireEvent.keyDown(left, { key: "ArrowRight" });
    await waitFor(() =>
      expect(port.session?.editorPreferences?.contentWidthPx).toBe(780),
    );

    // Double-clicking resets to default auto-scaling width.
    fireEvent.doubleClick(right);
    await waitFor(() => {
      expect(port.session?.editorPreferences?.contentWidthPx).toBe(760);
      expect(
        port.session?.editorPreferences?.contentWidthPinned,
      ).toBeUndefined();
    });
    expect(document.documentElement.dataset.editorWidthMode).toBeUndefined();
    void user;
  });
});
