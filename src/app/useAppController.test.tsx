import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DirectoryEntry, DocumentPort, SavedFile } from "../document/DocumentPort";
import { DocumentPortError } from "../document/DocumentPort";
import {
  MemoryDocumentPort,
  pseudoTranslate,
} from "../document/memoryDocumentPort";
import type { DiskEvent, OpenedFile, PendingWriteRequest, PersistedSession, RecoveryDraft, RecoveryDraftInfo, SaveTarget } from "../document/types";
import type { TranslationSettings } from "../translate/types";
import { DEFAULT_TRANSLATION_SETTINGS } from "../translate/types";
import { TRANSLATION_PRESETS } from "../translate/presets";
import { translateDocument } from "../translate/translate";
import { draftIdForTab } from "../recovery/drafts";
import { useAppController } from "./useAppController";

// Pass-through wrapper: the real pipeline runs underneath (existing tests keep
// their exact behavior — port calls, retries, partials), while startTranslation
// calls can be inspected for the options it passes (viewport priority).
vi.mock("../translate/translate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../translate/translate")>();
  return {
    ...actual,
    translateDocument: vi.fn(
      (...args: Parameters<typeof actual.translateDocument>) =>
        actual.translateDocument(...args),
    ),
  };
});

const file: OpenedFile = {
  path: "/notes/exact.md",
  text: "base",
  hasUtf8Bom: true,
  newline: "cr_lf",
  modifiedUnixMs: 1,
  version: "v1",
};

class InspectableControllerPort implements DocumentPort {
  request: PendingWriteRequest | undefined;
  readonly requests: PendingWriteRequest[] = [];

  constructor(
    private readonly file: OpenedFile,
    private readonly writeResult: Promise<SavedFile>,
    private readonly saveTarget: SaveTarget | null = null,
  ) {}

  async chooseAndOpenFiles() { return [this.file]; }
  async openPath() { return this.file; }
  async chooseSavePath() { return this.saveTarget; }
  write(request: PendingWriteRequest) {
    this.request = request;
    this.requests.push(request);
    return this.writeResult;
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
  async chooseWorkspace() { return null; }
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
  async subscribeToDiskEvents(_handler: (event: DiskEvent) => void) { return () => {}; }
  async listDrafts() { return []; }
  async readDraft(): Promise<RecoveryDraft> { throw new DocumentPortError("not_found", "no drafts"); }
  async writeDraft(): Promise<RecoveryDraftInfo> { throw new DocumentPortError("io", "not supported"); }
  async discardDraft() {}
  async loadSession() { return null; }
  async saveSession() {}
  async flushSession() {}
  async onCloseRequested() { return () => {}; }
  // Stub credential store: translation tests need a key to exist, and none
  // of them cares which slot or its value (the real lookup is exercised in
  // the port and dialog tests).
  async storeTranslationKey() {}
  async deleteTranslationKey() {}
  async hasTranslationKey() { return true; }
  async translationKeyProtection() { return "system" as const; }
}

type ScopeCall =
  | { kind: "acquire"; consumerId: string; path: string }
  | { kind: "release"; consumerId: string };

class ScopeAwareControllerPort implements DocumentPort {
  readonly scopeCalls: ScopeCall[] = [];
  acquireGate: ((consumerId: string) => Promise<void>) | null = null;

  constructor(private readonly files: OpenedFile[]) {}

  async chooseAndOpenFiles() { return [...this.files]; }
  async openPath(path: string) {
    const opened = this.files.find((candidate) => candidate.path === path);
    if (!opened) throw new DocumentPortError("not_found", path);
    return opened;
  }
  async chooseSavePath() { return null; }
  async write(): Promise<SavedFile> { throw new DocumentPortError("io", "not writable"); }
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
  async acquireDocumentScope(consumerId: string, path: string) {
    if (this.acquireGate) await this.acquireGate(consumerId);
    this.scopeCalls.push({ kind: "acquire", consumerId, path });
  }
  async acquireWorkspaceScope(consumerId: string, root: string) {
    if (this.acquireGate) await this.acquireGate(consumerId);
    this.scopeCalls.push({ kind: "acquire", consumerId, path: root });
  }
  async releaseAssetScope(consumerId: string) {
    this.scopeCalls.push({ kind: "release", consumerId });
  }
  workspaceRoot: { path: string; title: string } | null = null;
  async chooseWorkspace() { return this.workspaceRoot; }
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
  async subscribeToDiskEvents(_handler: (event: DiskEvent) => void) { return () => {}; }
  async listDrafts() { return []; }
  async readDraft(): Promise<RecoveryDraft> { throw new DocumentPortError("not_found", "no drafts"); }
  async writeDraft(): Promise<RecoveryDraftInfo> { throw new DocumentPortError("io", "not supported"); }
  async discardDraft() {}
  async loadSession() { return null; }
  async saveSession() {}
  async flushSession() {}
  async onCloseRequested() { return () => {}; }
  async storeTranslationKey() {}
  async deleteTranslationKey() {}
  async hasTranslationKey() { return true; }
  async translationKeyProtection() { return "system" as const; }
}

/**
 * Credential-store fixture for the memory port: a key under the slot the
 * default translation settings address ("custom" — no preset matches them).
 */
const keyedOptions = { translationKeys: { custom: "test-key" } } as const;

const scopedFile = (path: string): OpenedFile => ({
  path,
  text: "text",
  hasUtf8Bom: false,
  newline: "lf",
  modifiedUnixMs: 1,
  version: `version:${path}`,
});

describe("useAppController", () => {
  it("passes the exact frozen reducer request to write and keeps later edits dirty", async () => {
    let resolveWrite!: (value: SavedFile) => void;
    const write = new Promise<SavedFile>((resolve) => { resolveWrite = resolve; });
    const port = new InspectableControllerPort(file, write);
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "snapshot A"));
    let saving!: Promise<boolean>;
    act(() => { saving = hook.result.current.save(id); });

    await waitFor(() => expect(port.request).toBeDefined());
    const pending = hook.result.current.state.tabs[0].pendingSave;
    expect(port.request).toBe(pending);
    expect(Object.isFrozen(port.request)).toBe(true);
    expect(port.request?.text).toBe("snapshot A");

    act(() => hook.result.current.changeText(id, "snapshot B"));
    resolveWrite({ path: file.path, modifiedUnixMs: 2, version: "v2" });
    await act(() => saving);
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "snapshot B",
      savedText: "snapshot A",
      status: "dirty",
    });
  });

  it("supports Save As for an existing document through a reducer-owned target", async () => {
    const port = new InspectableControllerPort(
      file,
      Promise.resolve({ path: "/notes/copy.md", modifiedUnixMs: 2, version: "copy-v1" }),
      { path: "/notes/copy.md", expectedVersion: null },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "copy text"));

    await act(() => hook.result.current.saveAs(id));

    expect(port.request).toMatchObject({
      documentId: id,
      targetPath: "/notes/copy.md",
      text: "copy text",
      expectedVersion: null,
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/copy.md",
      savedText: "copy text",
      status: "clean",
    });
  });

  it("takes the per-tab save lock before the save-path chooser resolves", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", {
        path: "/notes/a.md",
        text: "saved",
        hasUtf8Bom: false,
        newline: "lf" as const,
        modifiedUnixMs: 1,
        version: "v1",
      }]]),
    );
    const chooser = vi.spyOn(port, "chooseSavePath");
    let resolveChooser!: (target: SaveTarget | null) => void;
    chooser.mockImplementationOnce(
      () => new Promise<SaveTarget | null>((resolve) => { resolveChooser = resolve; }),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.activeId!;

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = hook.result.current.saveAs(id);
      second = hook.result.current.saveAs(id);
    });
    // The second attempt is refused synchronously by the flow's per-tab lock,
    // before the first has even chosen a destination.
    await waitFor(() => expect(chooser).toHaveBeenCalledTimes(1));
    resolveChooser({ path: "/notes/copy.md", expectedVersion: null });
    await act(() => Promise.all([first, second]));

    expect(chooser).toHaveBeenCalledTimes(1);
    expect(port.writes).toHaveLength(1);
    expect(hook.result.current.state.tabs[0].path).toBe("/notes/copy.md");
    hook.unmount();
  });

  it("atomically rejects every second close choice while the first save is pending", async () => {
    let resolveWrite!: (value: SavedFile) => void;
    const write = new Promise<SavedFile>((resolve) => { resolveWrite = resolve; });
    const port = new InspectableControllerPort(file, write);
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "dirty"));
    act(() => hook.result.current.close(id));

    let first!: Promise<void>;
    let second!: Promise<void>;
    let discard!: Promise<void>;
    let cancel!: Promise<void>;
    act(() => {
      first = hook.result.current.confirmClose("save");
      second = hook.result.current.confirmClose("save");
      discard = hook.result.current.confirmClose("discard");
      cancel = hook.result.current.confirmClose("cancel");
    });

    await waitFor(() => expect(port.requests).toHaveLength(1));
    expect(hook.result.current.closeSaving).toBe(true);
    expect(hook.result.current.closeDocumentId).toBe(id);
    expect(hook.result.current.state.tabs).toHaveLength(1);

    resolveWrite({ path: file.path, modifiedUnixMs: 2, version: "v2" });
    await act(() => Promise.all([first, second, discard, cancel]));
    expect(port.requests).toHaveLength(1);
    expect(hook.result.current.state.tabs).toHaveLength(0);
    expect(hook.result.current.state.recentlyClosed).toHaveLength(1);
    expect(hook.result.current.closeDocumentId).toBeNull();
    expect(hook.result.current.closeSaving).toBe(false);
  });

  it("settles a deferred open without updating after unmount", async () => {
    let resolveOpen!: (value: ReadonlyArray<OpenedFile>) => void;
    const opening = new Promise<ReadonlyArray<OpenedFile>>((resolve) => { resolveOpen = resolve; });
    const port: DocumentPort = {
      chooseAndOpenFiles: () => opening,
      async openPath() { return file; },
      async chooseSavePath() { return null; },
      async write(request) {
        return { path: request.targetPath, modifiedUnixMs: 2, version: "v2" };
      },
      async saveClipboardImage() { return null; },
      async listAssistantSkills() { return []; },
      async listAssistantModels() { return { currentModel: "", models: [] }; },
      async loadAssistantHistory() { return []; },
      async saveAssistantHistory() {},
      async releaseAssistant() {},
      async runAssistant(): Promise<string> { throw new Error("unexpected assistant request"); },
      async translateSegments() { return []; },
      async acquireDocumentScope() {},
      async acquireWorkspaceScope() {},
      async releaseAssetScope() {},
      async chooseWorkspace() { return null; },
      async openWorkspacePath(path: string) { return { path, title: path.split("/").at(-1) ?? path }; },
      async closeWorkspace() {},
      async listDirectory() { return []; },
      async listReferenceFiles() { return { paths: [], truncated: false }; },
      async readReference(): Promise<string> { throw new Error("No workspace references"); },
      async searchWorkspace() { return { matches: [], truncated: false }; },
      async listTranslationModels() { return []; },
      async createMarkdownFile(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); },
      async createDirectory(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); },
      async renameEntry(): Promise<DirectoryEntry> { throw new DocumentPortError("io", "not supported"); },
      async renameDocument(): Promise<string> { throw new DocumentPortError("io", "not supported"); },
      async trashEntry() {},
      async watchDocument() {},
      async watchWorkspace() {},
      async unwatch() {},
      async subscribeToDiskEvents() { return () => {}; },
      async listDrafts() { return []; },
      async readDraft() { throw new DocumentPortError("not_found", "no drafts"); },
      async writeDraft() { throw new DocumentPortError("io", "not supported"); },
      async discardDraft() {},
      async loadSession() { return null; },
      async saveSession() {},
      async flushSession() {},
      async onCloseRequested() { return () => {}; },
      async storeTranslationKey() {},
      async deleteTranslationKey() {},
      async hasTranslationKey() { return false; },
      async translationKeyProtection() { return "system" as const; },
    };
    const hook = renderHook(() => useAppController(port));
    const openingAction = hook.result.current.openFiles();
    const stateBeforeUnmount = hook.result.current.state;
    hook.unmount();

    resolveOpen([file]);
    await openingAction;
    expect(hook.result.current.state).toBe(stateBeforeUnmount);
  });

  it("settles a deferred save without applying completion after unmount", async () => {
    let resolveWrite!: (value: SavedFile) => void;
    const writing = new Promise<SavedFile>((resolve) => { resolveWrite = resolve; });
    const port = new InspectableControllerPort(file, writing);
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "dirty"));
    let saving!: Promise<boolean>;
    act(() => { saving = hook.result.current.save(id); });
    await waitFor(() => expect(hook.result.current.state.tabs[0].pendingSave).toBeDefined());
    const stateBeforeUnmount = hook.result.current.state;
    hook.unmount();

    resolveWrite({ path: file.path, modifiedUnixMs: 2, version: "v2" });
    await saving;
    expect(hook.result.current.state).toBe(stateBeforeUnmount);
    expect(stateBeforeUnmount.tabs[0].pendingSave).toBeDefined();
  });
});

describe("useAppController asset scopes", () => {
  it("acquires once per genuinely new tab, releases on close, and keeps a same-parent sibling held", async () => {
    const port = new ScopeAwareControllerPort([
      scopedFile("/notes/a.md"),
      scopedFile("/notes/b.md"),
    ]);
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openFiles());
    const [tabA, tabB] = hook.result.current.state.tabs;
    expect(port.scopeCalls).toEqual([
      { kind: "acquire", consumerId: tabA.id, path: "/notes/a.md" },
      { kind: "acquire", consumerId: tabB.id, path: "/notes/b.md" },
    ]);

    act(() => hook.result.current.close(tabA.id));

    // Closing tab A releases only its own consumer ID; tab B, which shares
    // the same parent directory, keeps its access.
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: tabA.id, path: "/notes/a.md" },
        { kind: "acquire", consumerId: tabB.id, path: "/notes/b.md" },
        { kind: "release", consumerId: tabA.id },
      ]),
    );

    hook.unmount();
    await waitFor(() =>
      expect(
        port.scopeCalls
          .filter((call) => call.kind === "release")
          .map((call) => call.consumerId)
          .sort(),
      ).toEqual([tabA.id, tabB.id].sort()),
    );
  });

  it("does not acquire again when opening a duplicate path only focuses the tab", async () => {
    const port = new ScopeAwareControllerPort([scopedFile("/notes/a.md")]);
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openFiles());
    await act(() => hook.result.current.openPath("/notes/a.md"));

    expect(hook.result.current.state.tabs).toHaveLength(1);
    expect(port.scopeCalls.filter((call) => call.kind === "acquire")).toHaveLength(1);
    hook.unmount();
  });

  it("re-acquires when a closed tab is reopened, serialized behind the release", async () => {
    const port = new ScopeAwareControllerPort([scopedFile("/notes/a.md")]);
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openFiles());
    const tab = hook.result.current.state.tabs[0];
    act(() => hook.result.current.close(tab.id));
    act(() => hook.result.current.reopenClosed());

    // The re-acquire reuses the same tab ID, so the backend must observe
    // acquire → release → acquire in order to keep the refcount balanced.
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
        { kind: "acquire", consumerId: tab.id, path: "/notes/a.md" },
      ]),
    );
    hook.unmount();
  });

  it("never acquires a scope for an unsaved document", async () => {
    const port = new ScopeAwareControllerPort([]);
    const hook = renderHook(() => useAppController(port));

    act(() => hook.result.current.newDocument());

    expect(hook.result.current.state.tabs).toHaveLength(1);
    expect(port.scopeCalls).toEqual([]);
    hook.unmount();
  });

  it("serializes release behind a still-pending acquire so the backend sees acquire-then-release", async () => {
    let resolveAcquire!: () => void;
    const port = new ScopeAwareControllerPort([scopedFile("/notes/a.md")]);
    port.acquireGate = () => new Promise<void>((resolve) => { resolveAcquire = resolve; });
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openFiles());
    const tab = hook.result.current.state.tabs[0];

    // Close while the acquire is still in flight: neither call has reached
    // the backend yet, and the release must wait for the acquire.
    act(() => hook.result.current.close(tab.id));
    expect(port.scopeCalls).toEqual([]);

    resolveAcquire();
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
      ]),
    );
    hook.unmount();
  });
});

describe("useAppController workspace scopes", () => {
  it("acquires under a stable workspace consumer id on genuine open and releases on close", async () => {
    const port = new ScopeAwareControllerPort([]);
    port.workspaceRoot = { path: "/notes", title: "notes" };
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openWorkspace());

    expect(hook.result.current.workspace).toEqual({ path: "/notes", title: "notes" });
    expect(port.scopeCalls).toEqual([
      { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
    ]);

    act(() => hook.result.current.closeWorkspace());

    expect(hook.result.current.workspace).toBeNull();
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
        { kind: "release", consumerId: "workspace:/notes" },
      ]),
    );
    hook.unmount();
  });

  it("does nothing when the folder picker is cancelled", async () => {
    const port = new ScopeAwareControllerPort([]);
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openWorkspace());

    expect(hook.result.current.workspace).toBeNull();
    expect(port.scopeCalls).toEqual([]);
    hook.unmount();
  });

  it("replaces the workspace by releasing the old scope and acquiring the new one", async () => {
    const port = new ScopeAwareControllerPort([]);
    port.workspaceRoot = { path: "/notes", title: "notes" };
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());

    await act(() => hook.result.current.openWorkspacePath("/other"));

    expect(hook.result.current.workspace).toEqual({ path: "/other", title: "other" });
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
        { kind: "release", consumerId: "workspace:/notes" },
        { kind: "acquire", consumerId: "workspace:/other", path: "/other" },
      ]),
    );
    hook.unmount();
  });

  it("does not re-acquire when the already-open workspace path is opened again", async () => {
    const port = new ScopeAwareControllerPort([]);
    port.workspaceRoot = { path: "/notes", title: "notes" };
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());

    await act(() => hook.result.current.openWorkspacePath("/notes"));

    expect(port.scopeCalls.filter((call) => call.kind === "acquire")).toHaveLength(1);
    hook.unmount();
  });

  it("re-acquires a closed-then-reopened workspace serialized behind the release", async () => {
    const port = new ScopeAwareControllerPort([]);
    port.workspaceRoot = { path: "/notes", title: "notes" };
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());

    act(() => hook.result.current.closeWorkspace());
    await act(() => hook.result.current.openWorkspace());

    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
        { kind: "release", consumerId: "workspace:/notes" },
        { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
      ]),
    );
    hook.unmount();
  });

  it("releases the workspace scope on unmount", async () => {
    const port = new ScopeAwareControllerPort([]);
    port.workspaceRoot = { path: "/notes", title: "notes" };
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());

    hook.unmount();

    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "acquire", consumerId: "workspace:/notes", path: "/notes" },
        { kind: "release", consumerId: "workspace:/notes" },
      ]),
    );
  });
});

describe("useAppController disk watching", () => {
  const memoryFile = (path: string, text = "saved"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  it("watches a genuinely new tab and unwatches it on close", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      ]),
    );

    act(() => hook.result.current.close(tab.id));
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "unwatch", consumerId: tab.id },
      ]),
    );
    hook.unmount();
  });

  it("watches the workspace under its scope consumer id", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      workspace: { path: "/notes", title: "notes" },
    });
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openWorkspace());
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "workspace", consumerId: "workspace:/notes", root: "/notes" },
      ]),
    );

    act(() => hook.result.current.closeWorkspace());
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "workspace", consumerId: "workspace:/notes", root: "/notes" },
        { kind: "unwatch", consumerId: "workspace:/notes" },
      ]),
    );
    hook.unmount();
  });

  it("reloads a clean tab when the file changes on disk", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    act(() => port.updateFile("/notes/a.md", "external edit", "v2", 42));
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 42, version: "v2" }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "external edit",
        savedText: "external edit",
        version: "v2",
        status: "clean",
      }),
    );
    hook.unmount();
  });

  it("ignores a watcher read whose disk version equals the expected one", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", memoryFile("/notes/a.md", "saved")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const read = vi.spyOn(port, "openPath").mockResolvedValueOnce({
      path: "/notes/a.md",
      text: "same-version disk contents",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 9,
      version: "version:/notes/a.md",
    });

    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/a.md",
        modifiedUnixMs: 9,
        version: "foreign",
      }),
    );
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // A watch read that sees the version it started from is a self-save echo:
    // committing it would overwrite a buffer the user resumed editing after a
    // save, so the adapter ignores it.
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "saved",
      status: "clean",
    });
    hook.unmount();
  });

  it("marks a dirty tab conflicted without overwriting local text", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));

    act(() => port.updateFile("/notes/a.md", "external edit", "v2", 42));
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 42, version: "v2" }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "local edits",
        savedText: "saved",
        version: "v2",
        status: "conflict",
      }),
    );
    hook.unmount();
  });

  it("ignores a changed event whose version matches the tab's last saved version", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));

    act(() => port.updateFile("/notes/a.md", "echo content", "version:/notes/a.md", 7));
    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/a.md",
        modifiedUnixMs: 7,
        version: "version:/notes/a.md",
      }),
    );
    await act(async () => {});

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "saved",
      status: "clean",
    });
    hook.unmount();
  });

  it("keeps the buffer and marks the tab missing when the file vanishes", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));

    act(() => port.removeFile("/notes/a.md"));
    act(() => port.emitDiskEvent({ kind: "missing", path: "/notes/a.md" }));

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "local edits",
        status: "missing",
      }),
    );
    hook.unmount();
  });

  it("follows a moved clean tab and re-watches the new path", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));

    act(() =>
      port.emitDiskEvent({ kind: "moved", from: "/notes/a.md", to: "/notes/renamed.md" }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        path: "/notes/renamed.md",
        title: "renamed.md",
        status: "clean",
      }),
    );
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "unwatch", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
      ]),
    );
    // Same-parent rename: the asset scope already grants the /notes parent
    // directory, so it is neither released nor re-acquired.
    expect(port.scopeCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
    ]);
    hook.unmount();
  });

  it("keeps a dirty tab's path and watch when the file is moved", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));
    act(() => hook.result.current.changeText(tab.id, "local edits"));

    act(() =>
      port.emitDiskEvent({ kind: "moved", from: "/notes/a.md", to: "/notes/renamed.md" }),
    );
    await act(async () => {});

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/a.md",
      text: "local edits",
      status: "dirty",
    });
    expect(port.watchCalls).toHaveLength(1);
    hook.unmount();
  });

  it("ignores changed events while a save is in flight", async () => {
    let resolveWrite!: (value: SavedFile) => void;
    const write = new Promise<SavedFile>((resolve) => { resolveWrite = resolve; });
    class DiskAwarePort extends InspectableControllerPort {
      handler: ((event: DiskEvent) => void) | null = null;
      override async subscribeToDiskEvents(handler: (event: DiskEvent) => void) {
        this.handler = handler;
        return () => {};
      }
    }
    const port = new DiskAwarePort(file, write);
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "local edits"));
    let saving!: Promise<boolean>;
    act(() => { saving = hook.result.current.save(id); });
    await waitFor(() => expect(hook.result.current.state.tabs[0].pendingSave).toBeDefined());
    await waitFor(() => expect(port.handler).not.toBeNull());

    // A changed event with a foreign version arriving mid-save must not
    // conflict the tab: the write's expectedVersion is the real guard here.
    act(() =>
      port.handler!({ kind: "changed", path: file.path, modifiedUnixMs: 9, version: "foreign" }),
    );
    expect(hook.result.current.state.tabs[0].status).toBe("dirty");

    resolveWrite({ path: file.path, modifiedUnixMs: 2, version: "v2" });
    await act(() => saving);
    expect(hook.result.current.state.tabs[0].status).toBe("clean");
    hook.unmount();
  });
});

describe("useAppController renameDocument", () => {
  const memoryFile = (path: string, text = "saved"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  it("renames the file, follows the tab, and re-points recent entries", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", memoryFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    expect(hook.result.current.recent.map((item) => item.path)).toEqual(["/notes/a.md"]);

    await act(async () => {
      await hook.result.current.renameDocument(tab.id, "renamed");
    });

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/renamed.md",
      title: "renamed.md",
      status: "clean",
    });
    expect(hook.result.current.recent.map((item) => item.path)).toEqual([
      "/notes/renamed.md",
    ]);
    // The in-memory file system followed the rename too.
    await expect(port.openPath("/notes/renamed.md")).resolves.toMatchObject({
      text: "saved",
    });
    await expect(port.openPath("/notes/a.md")).rejects.toMatchObject({
      code: "not_found",
    });
    hook.unmount();
  });

  it("moves a dirty tab's path while keeping its unsaved text dirty", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", memoryFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    act(() => hook.result.current.changeText(tab.id, "local edits"));

    await act(async () => {
      await hook.result.current.renameDocument(tab.id, "renamed");
    });

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/renamed.md",
      title: "renamed.md",
      text: "local edits",
      status: "dirty",
    });
    hook.unmount();
  });

  it("rejects on failure without touching the tab or the recent list", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", memoryFile("/notes/a.md")],
        ["/notes/renamed.md", memoryFile("/notes/renamed.md")],
      ]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    expect(hook.result.current.recent.map((item) => item.path)).toEqual(["/notes/a.md"]);

    await act(async () => {
      await expect(hook.result.current.renameDocument(tab.id, "renamed")).rejects.toMatchObject({
        code: "conflict",
      });
    });

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/a.md",
      title: "a.md",
      status: "clean",
    });
    expect(hook.result.current.recent.map((item) => item.path)).toEqual(["/notes/a.md"]);
    await expect(port.openPath("/notes/a.md")).resolves.toMatchObject({ text: "saved" });
    hook.unmount();
  });

  it("throws when the tab has no path to rename", async () => {
    const port = new MemoryDocumentPort(new Map());
    const hook = renderHook(() => useAppController(port));
    hook.result.current.newDocument();
    const id = hook.result.current.state.activeId!;

    await act(async () => {
      await expect(hook.result.current.renameDocument(id, "renamed")).rejects.toThrow();
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: null,
      title: "未命名",
    });
    hook.unmount();
  });
});

describe("useAppController scope and watch retargeting", () => {
  const memoryFile = (path: string, text = "saved"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  it("re-acquires the scope and re-issues the watch when a closed tab is reopened", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));

    act(() => hook.result.current.close(tab.id));
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
      ]),
    );

    act(() => hook.result.current.reopenClosed());

    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      ]),
    );
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      { kind: "unwatch", consumerId: tab.id },
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
    ]);
    hook.unmount();
  });

  it("retargets the asset scope when a clean tab moves across directories", async () => {
    const port = new MemoryDocumentPort(new Map([["/notes/a.md", memoryFile("/notes/a.md")]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));

    act(() =>
      port.emitDiskEvent({ kind: "moved", from: "/notes/a.md", to: "/other/renamed.md" }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        path: "/other/renamed.md",
        status: "clean",
      }),
    );
    // The document crossed a directory boundary, so the scope grant moves
    // from /notes to /other — otherwise images beside the moved file would
    // 403 on the asset protocol.
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/other/renamed.md" },
      ]),
    );
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      { kind: "unwatch", consumerId: tab.id },
      { kind: "document", consumerId: tab.id, path: "/other/renamed.md" },
    ]);
    hook.unmount();
  });

  it("retargets scope and watch to the new path after a successful save-as", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", memoryFile("/notes/a.md")]]),
      { savePath: "/notes/copy.md" },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));
    act(() => hook.result.current.changeText(tab.id, "copy contents"));

    await act(() => hook.result.current.saveAs(tab.id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/copy.md",
      status: "clean",
    });
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "release", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/copy.md" },
      ]),
    );
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      { kind: "unwatch", consumerId: tab.id },
      { kind: "document", consumerId: tab.id, path: "/notes/copy.md" },
    ]);
    hook.unmount();
  });

  it("does not retarget scope or watch when a save keeps the same path", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", scopedFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));
    act(() => hook.result.current.changeText(tab.id, "saved in place"));

    await act(() => hook.result.current.save(tab.id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/a.md",
      status: "clean",
    });
    // Same normalized path: a committed save must not churn the scope or the
    // watch (the flow only calls onRetarget for a real path change).
    expect(port.scopeCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
    ]);
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
    ]);
    hook.unmount();
  });

  it("delivers disk events for the new path after a save-as", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", memoryFile("/notes/a.md")]]),
      { savePath: "/notes/copy.md" },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await act(() => hook.result.current.saveAs(tab.id));
    expect(hook.result.current.state.tabs[0].path).toBe("/notes/copy.md");

    act(() => port.updateFile("/notes/copy.md", "external edit", "foreign", 9));
    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/copy.md",
        modifiedUnixMs: 9,
        version: "foreign",
      }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "external edit",
        status: "clean",
      }),
    );
    hook.unmount();
  });

  it("acquires scope and watch when an untitled document is first saved", async () => {
    const port = new MemoryDocumentPort(new Map(), { savePath: "/notes/new.md" });
    const hook = renderHook(() => useAppController(port));
    act(() => hook.result.current.newDocument());
    const tab = hook.result.current.state.tabs[0];
    expect(port.scopeCalls).toEqual([]);
    act(() => hook.result.current.changeText(tab.id, "fresh content"));

    await act(() => hook.result.current.save(tab.id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/new.md",
      status: "clean",
    });
    await waitFor(() =>
      expect(port.scopeCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/new.md" },
      ]),
    );
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/new.md" },
    ]);
    hook.unmount();
  });
});

describe("useAppController conflict resolution", () => {
  const conflictedController = async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", {
        path: "/notes/a.md",
        text: "saved",
        hasUtf8Bom: false,
        newline: "lf" as const,
        modifiedUnixMs: 1,
        version: "v1",
      }]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));
    act(() => port.updateFile("/notes/a.md", "disk version", "v2", 9));
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 9, version: "v2" }),
    );
    await waitFor(() =>
      expect(hook.result.current.state.tabs[0].status).toBe("conflict"),
    );
    return { port, hook, id };
  };

  it("loadDiskVersion replaces the buffer with the disk content", async () => {
    const { hook, id } = await conflictedController();

    await act(() => hook.result.current.loadDiskVersion(id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "disk version",
      savedText: "disk version",
      version: "v2",
      status: "clean",
    });
    hook.unmount();
  });

  it("commits an explicit disk load even when its version matches the buffer", async () => {
    const opened: OpenedFile = {
      path: "/notes/a.md",
      text: "saved",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    const port = new MemoryDocumentPort(new Map([[opened.path, opened]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath(opened.path));
    const id = hook.result.current.state.tabs[0].id;
    // A disk rewrite can carry the same opaque version (for example a
    // version-preserving external tool edit). The explicit conflict-dialog
    // load must still replace the buffer; only watcher reads ignore an equal
    // version as a self-save echo.
    vi.spyOn(port, "openPath").mockResolvedValueOnce({
      ...opened,
      text: "same-version disk contents",
    });

    await act(() => hook.result.current.loadDiskVersion(id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "same-version disk contents",
      savedText: "same-version disk contents",
      version: "v1",
      status: "clean",
    });
    hook.unmount();
  });

  it("keeps the conflicted tab and reports the read error when the disk file is gone", async () => {
    const { port, hook, id } = await conflictedController();
    act(() => port.removeFile("/notes/a.md"));

    await act(() => hook.result.current.loadDiskVersion(id));

    // Explicit loads keep the old conflict-dialog behavior: a vanished file
    // reports the read error in the banner and leaves the tab conflicted with
    // its local buffer, rather than silently turning it into a missing tab.
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "local edits",
      status: "conflict",
    });
    expect(hook.result.current.error).toContain("/notes/a.md");
    hook.unmount();
  });

  it("keepLocalVersion keeps the buffer and re-dirties the tab", async () => {
    const { hook, id } = await conflictedController();

    act(() => hook.result.current.keepLocalVersion(id));

    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "local edits",
      version: "v2",
      status: "dirty",
    });
    hook.unmount();
  });
});

describe("useAppController save failures", () => {
  it("keeps the tab dirty and exposes the failure for retry or save-as", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", {
        path: "/notes/a.md",
        text: "saved",
        hasUtf8Bom: false,
        newline: "lf" as const,
        modifiedUnixMs: 1,
        version: "v1",
      }]]),
      { savePath: "/notes/copy.md" },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));

    // An external writer invalidates the expected version before our save.
    act(() => port.updateFile("/notes/a.md", "external", "v2", 9));
    await act(() => hook.result.current.save(id));

    expect(hook.result.current.saveError).toEqual({
      id,
      message: expect.stringContaining("/notes/a.md"),
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "local edits",
      status: "dirty",
    });

    // Retry hits the same conflict and resurfaces the failure state.
    await act(() => hook.result.current.retrySave());
    expect(hook.result.current.saveError?.id).toBe(id);
    expect(hook.result.current.state.tabs[0].status).toBe("dirty");

    // Save-as to a fresh target succeeds and clears the failure state.
    await act(() => hook.result.current.saveErrorSaveAs());
    expect(hook.result.current.saveError).toBeNull();
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/copy.md",
      text: "local edits",
      status: "clean",
    });
    hook.unmount();
  });

  it("keeps the close dialog and reports a close-save write failure through the banner", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", {
        path: "/notes/a.md",
        text: "saved",
        hasUtf8Bom: false,
        newline: "lf" as const,
        modifiedUnixMs: 1,
        version: "v1",
      }]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));
    // An external writer invalidates the expected version before the close
    // save, so the write fails inside the close flow.
    act(() => port.updateFile("/notes/a.md", "external", "v2", 9));
    act(() => hook.result.current.close(id));

    await act(() => hook.result.current.confirmClose("save"));

    // The dialog stays open for another choice, the banner carries the error,
    // and the retry dialog (saveError) is not opened for a close-save.
    expect(hook.result.current.closeDocumentId).toBe(id);
    expect(hook.result.current.closeSaving).toBe(false);
    expect(hook.result.current.saveError).toBeNull();
    expect(hook.result.current.error).toContain("/notes/a.md");
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "local edits",
      status: "dirty",
    });
    hook.unmount();
  });

  it("returns to the still-dirty tab when save-as is cancelled after a failure", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", {
        path: "/notes/a.md",
        text: "saved",
        hasUtf8Bom: false,
        newline: "lf" as const,
        modifiedUnixMs: 1,
        version: "v1",
      }]]),
      { savePath: null },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "local edits"));
    act(() => port.updateFile("/notes/a.md", "external", "v2", 9));
    await act(() => hook.result.current.save(id));
    expect(hook.result.current.saveError?.id).toBe(id);

    await act(() => hook.result.current.saveErrorSaveAs());

    expect(hook.result.current.saveError).toBeNull();
    expect(port.writes).toHaveLength(0);
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/a.md",
      text: "local edits",
      status: "dirty",
    });
    hook.unmount();
  });
});

describe("useAppController recovery drafts", () => {
  const draftableFile = (path: string): OpenedFile => ({
    path,
    text: "saved",
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  it("persists a debounced draft while dirty and discards it after a successful save", async () => {
    vi.useFakeTimers();
    try {
      const port = new MemoryDocumentPort(new Map([["/notes/a.md", draftableFile("/notes/a.md")]]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      const id = hook.result.current.state.tabs[0].id;

      act(() => hook.result.current.changeText(id, "unsaved work"));
      expect(port.drafts).toHaveLength(0);

      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(port.drafts).toHaveLength(1);
      expect(port.drafts[0]).toMatchObject({
        draftId: draftIdForTab(id),
        originalPath: "/notes/a.md",
        title: "a.md",
        text: "unsaved work",
        savedVersion: "version:/notes/a.md",
      });
      expect(port.drafts[0].savedTextHash).toMatch(/^[0-9a-f]{8}$/);

      act(() => hook.result.current.changeText(id, "unsaved work v2"));
      await act(async () => { vi.advanceTimersByTime(1999); });
      expect((await port.readDraft(draftIdForTab(id))).text).toBe("unsaved work");
      await act(async () => { vi.advanceTimersByTime(1); });
      expect((await port.readDraft(draftIdForTab(id))).text).toBe("unsaved work v2");

      await act(() => hook.result.current.save(id));
      expect(hook.result.current.state.tabs[0].status).toBe("clean");
      expect(port.drafts).toHaveLength(0);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards the draft when a dirty tab is closed with discard", async () => {
    vi.useFakeTimers();
    try {
      const port = new MemoryDocumentPort(new Map([["/notes/a.md", draftableFile("/notes/a.md")]]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      const id = hook.result.current.state.tabs[0].id;
      act(() => hook.result.current.changeText(id, "unsaved work"));
      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(port.drafts).toHaveLength(1);

      act(() => hook.result.current.close(id));
      await act(() => hook.result.current.confirmClose("discard"));

      expect(hook.result.current.state.tabs).toHaveLength(0);
      expect(port.drafts).toHaveLength(0);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not postpone another tab's draft when typing in a different tab", async () => {
    vi.useFakeTimers();
    try {
      const port = new MemoryDocumentPort(new Map([
        ["/notes/a.md", draftableFile("/notes/a.md")],
        ["/notes/b.md", draftableFile("/notes/b.md")],
      ]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      await act(() => hook.result.current.openPath("/notes/b.md"));
      const [tabA, tabB] = hook.result.current.state.tabs;

      act(() => hook.result.current.changeText(tabA.id, "a-1"));
      act(() => hook.result.current.changeText(tabB.id, "b-1"));
      await act(async () => { vi.advanceTimersByTime(1000); });

      // Typing in A must not reset B's debounce: B's draft lands at its own
      // 2s mark while A's lands 2s after A's last keystroke.
      act(() => hook.result.current.changeText(tabA.id, "a-2"));
      await act(async () => { vi.advanceTimersByTime(999); });
      expect(port.drafts).toHaveLength(0);

      await act(async () => { vi.advanceTimersByTime(1); });
      expect(port.drafts).toHaveLength(1);
      expect(port.drafts[0]).toMatchObject({ draftId: draftIdForTab(tabB.id), text: "b-1" });

      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(port.drafts).toHaveLength(2);
      expect(port.drafts.map((draft) => draft.draftId).sort()).toEqual(
        [draftIdForTab(tabA.id), draftIdForTab(tabB.id)].sort(),
      );
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("forces a draft write at the maximum interval during continuous typing", async () => {
    vi.useFakeTimers();
    try {
      const port = new MemoryDocumentPort(new Map([["/notes/a.md", draftableFile("/notes/a.md")]]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      const id = hook.result.current.state.tabs[0].id;

      // Keystrokes land every 1.5s, so the 2s idle debounce keeps re-arming
      // and would never fire on its own.
      act(() => hook.result.current.changeText(id, "typing-1"));
      await act(async () => { vi.advanceTimersByTime(1500); });
      act(() => hook.result.current.changeText(id, "typing-2"));
      await act(async () => { vi.advanceTimersByTime(1500); });
      act(() => hook.result.current.changeText(id, "typing-3"));
      await act(async () => { vi.advanceTimersByTime(1500); });
      expect(port.drafts).toHaveLength(0);

      // The tab passes 5s of uninterrupted typing: the next change forces
      // the write instead of waiting for a 2s pause that never comes.
      act(() => hook.result.current.changeText(id, "typing-4"));
      await act(async () => { vi.advanceTimersByTime(600); });
      await act(async () => { hook.result.current.changeText(id, "typing-5"); });
      expect(port.drafts).toHaveLength(1);
      expect(port.drafts[0]).toMatchObject({
        draftId: draftIdForTab(id),
        text: "typing-5",
      });
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reschedules a draft write after a transient writeDraft failure", async () => {
    vi.useFakeTimers();
    try {
      class FlakyDraftPort extends MemoryDocumentPort {
        failures = 1;
        override async writeDraft(draft: RecoveryDraft): Promise<RecoveryDraftInfo> {
          if (this.failures > 0) {
            this.failures -= 1;
            throw new DocumentPortError("io", "transient draft failure");
          }
          return super.writeDraft(draft);
        }
      }
      const port = new FlakyDraftPort(new Map([["/notes/a.md", draftableFile("/notes/a.md")]]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      const id = hook.result.current.state.tabs[0].id;
      act(() => hook.result.current.changeText(id, "unsaved work"));

      await act(async () => { vi.advanceTimersByTime(2000); });
      expect(port.drafts).toHaveLength(0);

      // Any later state change must re-arm the debounce even when the tab's
      // text is unchanged; without it the failed write would never retry.
      act(() => hook.result.current.changeText(id, "unsaved work"));
      await act(async () => { vi.advanceTimersByTime(2000); });

      expect(port.drafts).toHaveLength(1);
      expect(port.drafts[0]).toMatchObject({ draftId: draftIdForTab(id), text: "unsaved work" });
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes pending drafts when the window close is requested", async () => {
    vi.useFakeTimers();
    try {
      const port = new MemoryDocumentPort(new Map([["/notes/a.md", draftableFile("/notes/a.md")]]));
      const hook = renderHook(() => useAppController(port));
      await act(() => hook.result.current.openPath("/notes/a.md"));
      const id = hook.result.current.state.tabs[0].id;
      act(() => hook.result.current.changeText(id, "unsaved work"));

      await act(() => port.emitCloseRequested());

      expect(port.drafts).toHaveLength(1);
      expect(port.drafts[0]).toMatchObject({ draftId: draftIdForTab(id), text: "unsaved work" });
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces leftover drafts on launch and restores one as a dirty tab", async () => {
    // A legacy (pre-namespace) draft id, still listable/readable by the port;
    // restore writes the owner's namespaced copy before discarding it.
    const leftover: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "unsaved",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: "v1",
    };
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", draftableFile("/notes/a.md")]]),
      { drafts: [leftover] },
    );
    const hook = renderHook(() => useAppController(port));

    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() => hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]));

    const tab = hook.result.current.state.tabs[0];
    expect(tab).toMatchObject({
      path: "/notes/a.md",
      title: "a.md",
      text: "unsaved",
      version: "v1",
      status: "dirty",
    });
    expect(hook.result.current.recoveryDrafts).toEqual([]);
    // The restored content is backed up under the restored tab's own draft id
    // right away, before the leftover draft is removed — a crash inside the
    // 2s debounce window loses nothing.
    expect(port.drafts).toHaveLength(1);
    expect(port.drafts[0]).toMatchObject({
      draftId: draftIdForTab(tab.id),
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "unsaved",
      savedVersion: "v1",
    });
    await waitFor(() =>
      expect(port.scopeCalls).toContainEqual({
        kind: "document",
        consumerId: tab.id,
        path: "/notes/a.md",
      }),
    );
    hook.unmount();
  });

  it("keeps the leftover draft when the immediate restore write fails", async () => {
    const leftover: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: "/notes/a.md",
      title: "a.md",
      text: "unsaved",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: "v1",
    };
    class FailingRestoreWritePort extends MemoryDocumentPort {
      override async writeDraft(draft: RecoveryDraft): Promise<RecoveryDraftInfo> {
        throw new DocumentPortError("io", "draft write failed");
      }
    }
    const port = new FailingRestoreWritePort(
      new Map([["/notes/a.md", draftableFile("/notes/a.md")]]),
      { drafts: [leftover] },
    );
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() => hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]));

    // The tab is restored in memory, but the leftover draft is still the only
    // disk copy — it must not be discarded until the new write succeeds.
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/a.md",
      text: "unsaved",
      status: "dirty",
    });
    // The restored text is safe, but the user is told the fresh backup failed
    // and that the original leftover was kept for the next launch.
    expect(hook.result.current.error).toContain("已恢复文档");
    expect(hook.result.current.recoveryDrafts).toEqual([]);
    expect(port.drafts).toHaveLength(1);
    expect(port.drafts[0]).toMatchObject({
      draftId: "draft-document-9",
      text: "unsaved",
    });
    hook.unmount();
  });

  it("discards a leftover draft without opening a tab", async () => {
    const leftover: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: null,
      title: "Untitled",
      text: "unsaved",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: null,
    };
    const port = new MemoryDocumentPort(new Map(), { drafts: [leftover] });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() => hook.result.current.discardRecoveryDraft(hook.result.current.recoveryDrafts![0]));

    expect(hook.result.current.recoveryDrafts).toEqual([]);
    expect(hook.result.current.state.tabs).toHaveLength(0);
    expect(port.drafts).toHaveLength(0);
    hook.unmount();
  });
});

describe("useAppController sessions and recent items", () => {
  const sessionFile = (path: string): OpenedFile => ({
    path,
    text: `text:${path}`,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  /** Delays loadSession so tests can act inside the launch window. */
  class GatedSessionPort extends MemoryDocumentPort {
    sessionGate: Promise<void> = Promise.resolve();
    override async loadSession(): Promise<PersistedSession | null> {
      await this.sessionGate;
      return super.loadSession();
    }
  }

  it("restores session tabs, the active tab, and the workspace on launch", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", sessionFile("/notes/a.md")],
        ["/notes/b.md", sessionFile("/notes/b.md")],
      ]),
      {
        workspace: { path: "/notes", title: "notes" },
        session: {
          recent: [],
          openPaths: ["/notes/a.md", "/notes/b.md"],
          activePath: "/notes/a.md",
          workspacePath: "/notes",
        },
      },
    );
    const hook = renderHook(() => useAppController(port));

    await waitFor(() => expect(hook.result.current.state.tabs).toHaveLength(2));

    expect(hook.result.current.state.tabs.map((tab) => tab.path)).toEqual([
      "/notes/a.md",
      "/notes/b.md",
    ]);
    const active = hook.result.current.state.tabs.find(
      (tab) => tab.id === hook.result.current.state.activeId,
    );
    expect(active?.path).toBe("/notes/a.md");
    await waitFor(() => expect(hook.result.current.workspace?.path).toBe("/notes"));
    hook.unmount();
  });

  it("restores and persists the outline width without an open-state preference", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        outline: { width: 348 },
      },
    });
    const hook = renderHook(() => useAppController(port));

    await waitFor(() =>
      expect(hook.result.current.outlinePreferences.width).toBe(348),
    );
    act(() => {
      hook.result.current.setOutlinePreferences({ width: 372 });
    });
    await waitFor(() =>
      expect(port.session?.outline).toEqual({ width: 372 }),
    );
    expect(Object.keys(port.session?.outline ?? {})).toEqual(["width"]);
    hook.unmount();
  });

  it("skips unrestorable session files with a non-blocking message", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/gone.md", "/notes/a.md"],
          activePath: null,
          workspacePath: null,
        },
      },
    );
    const hook = renderHook(() => useAppController(port));

    await waitFor(() => expect(hook.result.current.state.tabs).toHaveLength(1));

    expect(hook.result.current.state.tabs[0].path).toBe("/notes/a.md");
    expect(hook.result.current.error).toContain("/notes/gone.md");
    hook.unmount();
  });

  it("persists tab order, the active tab, and recent items as they change", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", sessionFile("/notes/a.md")],
        ["/notes/b.md", sessionFile("/notes/b.md")],
      ]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    await act(() => hook.result.current.openPath("/notes/b.md"));

    await waitFor(() =>
      expect(port.session?.openPaths).toEqual(["/notes/a.md", "/notes/b.md"]),
    );
    expect(port.session?.activePath).toBe("/notes/b.md");
    expect(port.session?.recent.map((item) => item.path)).toEqual([
      "/notes/b.md",
      "/notes/a.md",
    ]);

    const tabA = hook.result.current.state.tabs[0];
    act(() => hook.result.current.activate(tabA.id));
    await waitFor(() => expect(port.session?.activePath).toBe("/notes/a.md"));
    hook.unmount();
  });

  it("dedupes recent entries by normalized path and caps the list at 10", async () => {
    const seeded = Array.from({ length: 10 }, (_, index) => ({
      path: `/notes/old-${index}.md`,
      kind: "file" as const,
    }));
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
      {
        session: { recent: seeded, openPaths: [], activePath: null, workspacePath: null },
      },
    );
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recent).toHaveLength(10));

    await act(() => hook.result.current.openPath("/notes/a.md"));
    await act(() => hook.result.current.openPath("/NOTES/a.md"));

    const recent = hook.result.current.recent;
    expect(recent).toHaveLength(10);
    // The stored file's canonical path is what gets recorded.
    expect(recent[0]).toEqual({ path: "/notes/a.md", kind: "file" });
    expect(
      recent.filter((item) => item.path.toLowerCase() === "/notes/a.md"),
    ).toHaveLength(1);
    hook.unmount();
  });

  it("opens recent entries and removes them only after a confirmed not_found", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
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
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recent).toHaveLength(3));

    await act(() => hook.result.current.openRecent({ path: "/notes/a.md", kind: "file" }));
    expect(hook.result.current.state.tabs.map((tab) => tab.path)).toEqual(["/notes/a.md"]);
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.recent).toHaveLength(3);

    await act(() => hook.result.current.openRecent({ path: "/notes/gone.md", kind: "file" }));
    expect(hook.result.current.error).toContain("/notes/gone.md");
    expect(hook.result.current.recent.map((item) => item.path)).toEqual([
      "/notes/a.md",
      "/notes",
    ]);

    await act(() => hook.result.current.openRecent({ path: "/notes", kind: "folder" }));
    expect(hook.result.current.workspace?.path).toBe("/notes");
    hook.unmount();
  });

  it("merges recent entries added during the launch window with the session's", async () => {
    let resolveGate!: () => void;
    const port = new GatedSessionPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
      {
        session: {
          recent: [{ path: "/notes/old.md", kind: "file" }],
          openPaths: [],
          activePath: null,
          workspacePath: null,
        },
      },
    );
    port.sessionGate = new Promise<void>((resolve) => { resolveGate = resolve; });
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openPath("/notes/a.md"));
    expect(hook.result.current.recent.map((entry) => entry.path)).toEqual([
      "/notes/a.md",
    ]);

    await act(async () => { resolveGate(); });
    // The session load merges instead of replacing: the launch-window entry
    // survives, deduped, ahead of the persisted history.
    await waitFor(() =>
      expect(hook.result.current.recent.map((entry) => entry.path)).toEqual([
        "/notes/a.md",
        "/notes/old.md",
      ]),
    );
    hook.unmount();
  });

  it("keeps a launch-window new document focused over the restored active tab", async () => {
    let resolveGate!: () => void;
    const port = new GatedSessionPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
      {
        session: {
          recent: [],
          openPaths: ["/notes/a.md"],
          activePath: "/notes/a.md",
          workspacePath: null,
        },
      },
    );
    port.sessionGate = new Promise<void>((resolve) => { resolveGate = resolve; });
    const hook = renderHook(() => useAppController(port));

    await act(() => { hook.result.current.newDocument(); });
    const newId = hook.result.current.state.activeId!;
    expect(hook.result.current.state.tabs.find((tab) => tab.id === newId)?.path).toBeNull();

    await act(async () => { resolveGate(); });
    await waitFor(() => expect(hook.result.current.state.tabs).toHaveLength(2));
    // The restored session's active tab must not steal activation from the
    // document the user created during the launch window.
    expect(hook.result.current.state.activeId).toBe(newId);
    hook.unmount();
  });

  it("keeps a workspace opened during the launch window over the session's", async () => {
    let resolveGate!: () => void;
    const port = new GatedSessionPort(
      new Map([["/notes/a.md", sessionFile("/notes/a.md")]]),
      {
        workspace: { path: "/user", title: "user" },
        session: {
          recent: [],
          openPaths: [],
          activePath: null,
          workspacePath: "/notes",
        },
      },
    );
    port.sessionGate = new Promise<void>((resolve) => { resolveGate = resolve; });
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openWorkspace());
    expect(hook.result.current.workspace?.path).toBe("/user");

    await act(async () => { resolveGate(); });
    // The launch sequence completes and persists the session; neither the
    // live workspace nor the persisted one may be the session's /notes.
    await waitFor(() => expect(port.session?.workspacePath).toBe("/user"));
    expect(hook.result.current.workspace?.path).toBe("/user");
    expect(port.scopeCalls).toEqual([
      { kind: "workspace", consumerId: "workspace:/user", root: "/user" },
    ]);
    hook.unmount();
  });
});

describe("useAppController canonical paths", () => {
  it("matches a canonical disk event to a tab opened through a symlinked path", async () => {
    // The backend returns canonical paths from open_document, so a tab opened
    // via a symlinked directory carries the canonical path and disk events
    // (always canonical) match it.
    const canonicalFile: OpenedFile = {
      path: "/private/tmp/notes/a.md",
      text: "saved",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    class SymlinkAwarePort extends InspectableControllerPort {
      handler: ((event: DiskEvent) => void) | null = null;
      diskText = "external edit";
      override async openPath() {
        return { ...canonicalFile, text: this.diskText };
      }
      override async subscribeToDiskEvents(handler: (event: DiskEvent) => void) {
        this.handler = handler;
        return () => {};
      }
    }
    const port = new SymlinkAwarePort(canonicalFile, Promise.resolve({
      path: canonicalFile.path,
      modifiedUnixMs: 2,
      version: "v2",
    }));
    const hook = renderHook(() => useAppController(port));

    await act(() => hook.result.current.openPath("/tmp/notes/a.md"));
    expect(hook.result.current.state.tabs[0].path).toBe("/private/tmp/notes/a.md");
    await waitFor(() => expect(port.handler).not.toBeNull());

    act(() =>
      port.handler!({
        kind: "changed",
        path: "/private/tmp/notes/a.md",
        modifiedUnixMs: 9,
        version: "v2",
      }),
    );

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "external edit",
        status: "clean",
      }),
    );
    hook.unmount();
  });
});

describe("useAppController per-tab view modes", () => {
  const twoFilePort = () =>
    new ScopeAwareControllerPort([scopedFile("/a.md"), scopedFile("/b.md")]);

  it("defaults to editing and remembers each tab's mode independently", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a, b] = hook.result.current.state.tabs.map((tab) => tab.id);

    expect(hook.result.current.viewModeOf(a)).toBe("editing");
    expect(hook.result.current.viewModeOf(b)).toBe("editing");
    expect(hook.result.current.viewModeOf(null)).toBe("editing");

    act(() => hook.result.current.setViewMode(a, "reading"));
    expect(hook.result.current.viewModeOf(a)).toBe("reading");
    expect(hook.result.current.viewModeOf(b)).toBe("editing");
  });

  it("prunes a closed tab's remembered mode", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a] = hook.result.current.state.tabs.map((tab) => tab.id);
    act(() => hook.result.current.setViewMode(a, "reading"));
    expect(hook.result.current.viewModes.has(a)).toBe(true);

    // The tab is clean, so close() removes it without a confirmation.
    act(() => hook.result.current.close(a));
    expect(hook.result.current.state.tabs.some((tab) => tab.id === a)).toBe(false);
    expect(hook.result.current.viewModes.has(a)).toBe(false);
    expect(hook.result.current.viewModeOf(a)).toBe("editing");
  });

  it("toggleReading switches between reading and editing", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a] = hook.result.current.state.tabs.map((tab) => tab.id);

    act(() => hook.result.current.toggleReading(a));
    expect(hook.result.current.viewModeOf(a)).toBe("reading");
    act(() => hook.result.current.toggleReading(a));
    expect(hook.result.current.viewModeOf(a)).toBe("editing");
  });
});

describe("useAppController per-tab presentation state", () => {
  const twoFilePort = () =>
    new ScopeAwareControllerPort([scopedFile("/a.md"), scopedFile("/b.md")]);

  it("defaults to closed and remembers each tab's presentation independently", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a, b] = hook.result.current.state.tabs.map((tab) => tab.id);

    expect(hook.result.current.presentationOpenOf(a)).toBe(false);
    expect(hook.result.current.presentationOpenOf(b)).toBe(false);
    expect(hook.result.current.presentationOpenOf(null)).toBe(false);

    act(() => hook.result.current.openPresentation(a));
    expect(hook.result.current.presentationOpenOf(a)).toBe(true);
    expect(hook.result.current.presentationOpenOf(b)).toBe(false);
    expect(hook.result.current.presentationOpenOf(undefined)).toBe(false);
  });

  it("prunes a closed tab's presentation state", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a] = hook.result.current.state.tabs.map((tab) => tab.id);
    act(() => hook.result.current.openPresentation(a));
    expect(hook.result.current.presentationTabs.has(a)).toBe(true);

    // The tab is clean, so close() removes it without a confirmation.
    act(() => hook.result.current.close(a));
    expect(hook.result.current.state.tabs.some((tab) => tab.id === a)).toBe(false);
    expect(hook.result.current.presentationTabs.has(a)).toBe(false);
    expect(hook.result.current.presentationOpenOf(a)).toBe(false);
  });

  it("does not reuse presentation offsets after a source replacement", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.openPresentation(id, {
      initialMode: "talk", initialPosition: 0, selection: { from: 0, to: 1 },
    }));
    act(() => hook.result.current.changeText(id, "New contents"));
    expect(hook.result.current.presentationOpenOf(id)).toBe(false);
  });

  it("closePresentation closes an open presentation and is idempotent", async () => {
    const hook = renderHook(() => useAppController(twoFilePort()));
    await act(() => hook.result.current.openFiles());
    const [a] = hook.result.current.state.tabs.map((tab) => tab.id);

    act(() => hook.result.current.openPresentation(a));
    expect(hook.result.current.presentationOpenOf(a)).toBe(true);
    act(() => hook.result.current.closePresentation(a));
    expect(hook.result.current.presentationOpenOf(a)).toBe(false);
    // Closing an already-closed presentation is a no-op.
    act(() => hook.result.current.closePresentation(a));
    expect(hook.result.current.presentationOpenOf(a)).toBe(false);
  });
});

describe("useAppController translations", () => {
  const translateFile = (path: string, text = "hello world"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  /** Counts every translateSegments call, unlike the caching MemoryDocumentPort. */
  class CountingTranslatePort extends InspectableControllerPort {
    calls = 0;
    override async translateSegments(
      _settings: TranslationSettings,
      segments: string[],
    ) {
      this.calls += 1;
      return segments.map(pseudoTranslate);
    }
  }

  it("translates on toggle, remembers the result, and hides/shows with no new API call", async () => {
    const port = new CountingTranslatePort(
      file,
      Promise.resolve({ path: file.path, modifiedUnixMs: 2, version: "v2" }),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;

    // The run starts only after the credential-store lookup answers; the
    // in-memory port then translates within the same tick, so the transient
    // translating phase is not asserted here (only that the run happened).
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() => expect(port.calls).toBe(1));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(hook.result.current.translationOf(id)).toEqual({
      state: { phase: "ready", translatedText: "ｂａｓｅ" },
      visible: true,
    });

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)).toMatchObject({ visible: false });

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)).toEqual({
      state: { phase: "ready", translatedText: "ｂａｓｅ" },
      visible: true,
    });
    expect(port.calls).toBe(1);
    hook.unmount();
  });

  it("surfaces partial translations and per-unit progress while translating", async () => {
    // Each 701-char paragraph subdivides into two chunk requests (600 + 101);
    // 16 chunks pack into two batched requests of 8 units each.
    // Vary both chunks so the interactive duplicate filter keeps all 16.
    const paras = Array.from({ length: 8 }, (_, i) =>
      String(i) + "x".repeat(599) + String(i) + "x".repeat(99) + "\n",
    );
    const doc = paras.join("\n");
    class SteppedTranslatePort extends InspectableControllerPort {
      readonly pending: {
        segments: string[];
        resolve: (value: string[]) => void;
      }[] = [];
      override translateSegments(
        _settings: TranslationSettings,
        segments: string[],
      ) {
        return new Promise<string[]>((resolve) => {
          this.pending.push({ segments, resolve });
        });
      }
    }
    const port = new SteppedTranslatePort(
      { ...file, text: doc },
      Promise.resolve({ path: file.path, modifiedUnixMs: 2, version: "v2" }),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;
    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)?.state).toEqual({
      phase: "translating",
    });
    // The 16 chunks start as two batched requests, eight units each.
    expect(port.pending).toHaveLength(2);
    expect(port.pending[0].segments).toHaveLength(8);
    expect(port.pending[1].segments).toHaveLength(8);

    // The first batch only needs counts while the window is blurred.
    await act(async () => {
      port.pending[0].resolve(port.pending[0].segments.map(pseudoTranslate));
    });
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state).toMatchObject({
        phase: "translating",
        completedBatches: 8,
        totalBatches: 16,
      }),
    );
    expect(hook.result.current.translationOf(id)?.state).not.toHaveProperty("translatedText");
    act(() => hook.result.current.minimizeTranslation(id));
    const partial = hook.result.current.translationOf(id)!.state;
    if (partial.phase !== "translating") throw new Error("unreachable");
    expect(partial.compact).toBe(true);
    expect(partial.translatedText).toBe(
      paras.slice(0, 4).map(pseudoTranslate).join("\n") +
        "\n" +
        paras.slice(4).join("\n"),
    );

    // The second batch completes: the full translation lands ready.
    await act(async () => {
      port.pending[1].resolve(port.pending[1].segments.map(pseudoTranslate));
    });
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(hook.result.current.translationOf(id)).toEqual({
      state: {
        phase: "ready",
        translatedText: paras.map(pseudoTranslate).join("\n"),
      },
      visible: true,
    });
    hook.unmount();
  });

  it("cancels an in-flight translation and discards its late result", async () => {
    class DeferredTranslatePort extends InspectableControllerPort {
      pending: { segments: string[]; resolve: (value: string[]) => void }[] = [];
      override translateSegments(_settings: TranslationSettings, segments: string[]) {
        return new Promise<string[]>((resolve) => {
          this.pending.push({ segments, resolve });
        });
      }
    }
    const port = new DeferredTranslatePort(
      file,
      Promise.resolve({ path: file.path, modifiedUnixMs: 2, version: "v2" }),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openFiles());
    const id = hook.result.current.state.activeId!;

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)?.state.phase).toBe("translating");
    expect(port.pending).toHaveLength(1);

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)).toBeUndefined();

    // The late resolution must not resurrect the entry.
    await act(async () => {
      port.pending[0].resolve(["late result"]);
    });
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    hook.unmount();
  });

  it("drops the entry when the hidden translation's text is edited", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "original")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    // A hidden translation is invalidated by a live edit.
    await act(async () => hook.result.current.toggleTranslation(id));
    act(() => hook.result.current.changeText(id, "edited"));
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    expect(hook.result.current.state.tabs[0].text).toBe("edited");
    hook.unmount();
  });

  it("drops the entry when a disk reload replaces the text", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "original")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    act(() => port.updateFile("/notes/a.md", "disk edit", "v2", 9));
    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/a.md",
        modifiedUnixMs: 9,
        version: "v2",
      }),
    );
    await waitFor(() =>
      expect(hook.result.current.state.tabs[0].text).toBe("disk edit"),
    );
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)).toBeUndefined(),
    );
    hook.unmount();
  });

  it("aborts and drops an in-flight translation when the tab text is replaced", async () => {
    class DeferredTranslateMemoryPort extends MemoryDocumentPort {
      resolvePending: ((value: string[]) => void)[] = [];
      override translateSegments(
        _settings: TranslationSettings,
        segments: string[],
      ): Promise<string[]> {
        return new Promise((resolve) => {
          this.resolvePending.push(resolve);
        });
      }
    }
    const port = new DeferredTranslateMemoryPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "original")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)?.state.phase).toBe("translating");

    act(() => port.updateFile("/notes/a.md", "disk edit", "v2", 9));
    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/a.md",
        modifiedUnixMs: 9,
        version: "v2",
      }),
    );

    await waitFor(() =>
      expect(hook.result.current.translationOf(id)).toBeUndefined(),
    );
    expect(hook.result.current.state.tabs[0].text).toBe("disk edit");
    hook.unmount();
  });

  it("prunes a closed tab's translation state", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    act(() => hook.result.current.close(id));
    expect(hook.result.current.state.tabs).toHaveLength(0);
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    hook.unmount();
  });

  it("makes save and changeText no-ops while a translation is visible", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "original")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "edited"));
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    act(() => hook.result.current.changeText(id, "more edits"));
    expect(hook.result.current.state.tabs[0].text).toBe("edited");

    await act(() => hook.result.current.save(id));
    expect(port.writes).toHaveLength(0);
    expect(hook.result.current.state.tabs[0].status).toBe("dirty");
    hook.unmount();
  });

  it("permits Save As while a translation is visible", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "original")]]),
      { ...keyedOptions, savePath: "/notes/copy.md" },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "edited original"));
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    // Save As picks a new destination, so it is not blocked by the overlay;
    // the write still targets the original buffer the translation overlaid.
    await act(() => hook.result.current.saveAs(id));

    expect(port.writes.at(-1)?.text).toBe("edited original");
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/copy.md",
      status: "clean",
    });
    hook.unmount();
  });

  it("restores and persists translation settings with the session (never a key)", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: {
          endpoint: "https://example.com/v1",
          model: "gpt-4o",
          targetLanguage: "日本語",
          concurrency: 10,
        },
      },
    });
    const hook = renderHook(() => useAppController(port));

    await waitFor(() =>
      expect(hook.result.current.translationSettings).toEqual({
        endpoint: "https://example.com/v1",
        model: "gpt-4o",
        targetLanguage: "日本語",
        concurrency: 10,
      }),
    );

    act(() => {
      hook.result.current.setTranslationSettings({
        endpoint: "https://other.example.com/v1",
        model: "llama",
        targetLanguage: "English",
        concurrency: 10,
      });
    });
    await waitFor(() =>
      expect(port.session?.translationSettings).toEqual({
        endpoint: "https://other.example.com/v1",
        model: "llama",
        targetLanguage: "English",
        concurrency: 10,
      }),
    );
    hook.unmount();
  });

  it("repairs corrupt persisted translation settings", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: { endpoint: 42 } as unknown as TranslationSettings,
      },
    });
    const hook = renderHook(() => useAppController(port));

    await waitFor(() =>
      expect(hook.result.current.translationSettings).toEqual({
        endpoint: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
      }),
    );
    hook.unmount();
  });

  it("surfaces a settings hint instead of translating without a stored key", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    await act(async () => hook.result.current.toggleTranslation(id));

    expect(hook.result.current.error).toContain("翻译 API");
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    expect(port.translationCallCount).toBe(0);
    hook.unmount();
  });

  it("requires the key of the slot the settings address, not just any key", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
      // A key exists, but for another provider: the default settings address
      // the "custom" slot, so translation must not start.
      { translationKeys: { glm: "sk-glm" } },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.error).toContain("翻译 API");
    expect(port.translationCallCount).toBe(0);

    // Switching to the provider whose slot holds the key clears the way.
    const glm = TRANSLATION_PRESETS[0];
    act(() =>
      hook.result.current.setTranslationSettings({
        ...DEFAULT_TRANSLATION_SETTINGS,
        endpoint: glm.endpoint,
        model: glm.model,
      }),
    );
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    hook.unmount();
  });

  it("sees a key stored after mount, without a settings change", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    // The settings dialog writes the key through the port while the
    // controller is mounted; the next toggle must use it.
    await act(() => port.storeTranslationKey("custom", "sk-late"));
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(hook.result.current.error).toBeNull();
    hook.unmount();
  });

  it("treats a failed credential lookup as no key rather than starting a run", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md")]]),
    );
    port.hasTranslationKey = () => Promise.reject(new Error("keychain locked"));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.error).toContain("翻译 API");
    expect(port.translationCallCount).toBe(0);
    hook.unmount();
  });

  /** A memory port whose translation calls stay pending until resolved. */
  class PausedTranslateMemoryPort extends MemoryDocumentPort {
    readonly pending: { segments: string[]; resolve: (value: string[]) => void }[] =
      [];
    override translateSegments(
      _settings: TranslationSettings,
      segments: string[],
    ): Promise<string[]> {
      return new Promise((resolve) => {
        this.pending.push({ segments, resolve });
      });
    }
  }

  it("passes a live viewport-range provider that reflects setTranslationViewportProvider updates", async () => {
    const port = new PausedTranslateMemoryPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "hello world")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    act(() =>
      hook.result.current.setTranslationViewportProvider(() => ({ from: 5, to: 42 })),
    );
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() => expect(port.pending).toHaveLength(1));

    const priority = vi.mocked(translateDocument).mock.calls.at(-1)![3]!.priority;
    if (!priority) throw new Error("translateDocument must receive a priority");
    // The provider registered before the run started is what the scheduler sees.
    expect(priority.visibleRange()).toEqual({ from: 5, to: 42 });

    // The getter reads the ref live, so a viewport change mid-run re-prioritizes.
    act(() =>
      hook.result.current.setTranslationViewportProvider(() => ({ from: 10, to: 60 })),
    );
    expect(priority.visibleRange()).toEqual({ from: 10, to: 60 });

    await act(async () => {
      port.pending[0].resolve(port.pending[0].segments.map(pseudoTranslate));
    });
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    // The end of a run leaves the registration alone: the shell owns it and
    // only re-points it on a tab change, so the getter still answers for the
    // next run of this tab.
    expect(priority.visibleRange()).toEqual({ from: 10, to: 60 });
    hook.unmount();
  });

  it("keeps the translation viewport provider registered when a run ends (dropped, errored, completed)", async () => {
    const port = new PausedTranslateMemoryPort(
      new Map([["/notes/a.md", translateFile("/notes/a.md", "hello world")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    const priorityOfLatest = () => {
      const priority = vi.mocked(translateDocument).mock.calls.at(-1)![3]!.priority;
      if (!priority) throw new Error("translateDocument must receive a priority");
      return priority;
    };

    // Registered once, exactly like the shell does when the tab's editor
    // mounts; nothing below re-registers it.
    act(() =>
      hook.result.current.setTranslationViewportProvider(() => ({ from: 1, to: 7 })),
    );

    // Dropped (cancelled mid-flight) keeps the provider.
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() => expect(port.pending).toHaveLength(1));
    const droppedRun = priorityOfLatest();
    expect(droppedRun.visibleRange()).toEqual({ from: 1, to: 7 });
    await act(async () => hook.result.current.toggleTranslation(id));
    expect(droppedRun.visibleRange()).toEqual({ from: 1, to: 7 });

    // Errored keeps it too.
    vi.mocked(translateDocument).mockRejectedValueOnce(new Error("boom"));
    await act(async () => hook.result.current.toggleTranslation(id));
    const erroredRun = priorityOfLatest();
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("error"),
    );
    expect(erroredRun.visibleRange()).toEqual({ from: 1, to: 7 });

    // The retry started from the error state is the regression case: with no
    // tab change in between, it must still receive viewport priority instead
    // of the null a run-end once wrote into the shared ref.
    await act(async () => hook.result.current.toggleTranslation(id));
    const completedRun = priorityOfLatest();
    await waitFor(() => expect(port.pending).toHaveLength(2));
    expect(completedRun.visibleRange()).toEqual({ from: 1, to: 7 });
    await act(async () => {
      port.pending[1].resolve(port.pending[1].segments.map(pseudoTranslate));
    });
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    // Completed keeps it as well.
    expect(completedRun.visibleRange()).toEqual({ from: 1, to: 7 });
    hook.unmount();
  });
});

describe("useAppController restore transaction order", () => {
  // A leftover draft from this launch's own namespace: the same-id defense is
  // only reachable when the owner's namespaced id equals the leftover's id.
  const sameIdLeftover = (changes: Partial<RecoveryDraft> = {}): RecoveryDraft => ({
    draftId: draftIdForTab("document-1"),
    originalPath: null,
    title: "Unsaved crash note",
    text: "Unique recovered text",
    hasUtf8Bom: false,
    newline: "lf",
    savedTextHash: "811c9dc5",
    savedVersion: null,
    ...changes,
  });

  // A legacy draft id (pre-namespace) as the store still lists it after an
  // upgrade; restore must migrate it to the owner's namespaced copy.
  const leftover = (changes: Partial<RecoveryDraft> = {}): RecoveryDraft => ({
    draftId: "draft-document-9",
    originalPath: null,
    title: "Unsaved crash note",
    text: "Unique recovered text",
    hasUtf8Bom: false,
    newline: "lf",
    savedTextHash: "811c9dc5",
    savedVersion: null,
    ...changes,
  });

  it("keeps a durable copy when restoring an untitled draft whose id the new tab reuses", async () => {
    // The port holds a draft under the current launch namespace for
    // document-1, and the fresh session's first tab id is document-1 again:
    // draftIdForTab(added.id) === info.draftId. The immediate write replaces
    // the leftover in place, and discarding the "leftover" afterwards would
    // delete the freshly written copy — the restored content must survive.
    const port = new MemoryDocumentPort(new Map(), { drafts: [sameIdLeftover()] });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() =>
      hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]),
    );

    expect(hook.result.current.recoveryDrafts).toEqual([]);
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      id: "document-1",
      text: "Unique recovered text",
      status: "dirty",
    });
    expect(port.drafts).toHaveLength(1);
    expect(port.drafts[0]).toMatchObject({
      draftId: draftIdForTab("document-1"),
      text: "Unique recovered text",
    });
    hook.unmount();
  });

  it("adopts a draft only once when the same restore is invoked twice", async () => {
    const port = new MemoryDocumentPort(new Map(), { drafts: [leftover()] });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));
    const info = hook.result.current.recoveryDrafts![0];

    await act(() =>
      Promise.all([
        hook.result.current.restoreDraft(info),
        hook.result.current.restoreDraft(info),
      ]),
    );

    // The draftId guard drops the second click while the first transaction is
    // still reading: one recovered tab, one dialog entry consumed.
    expect(hook.result.current.state.tabs).toHaveLength(1);
    expect(hook.result.current.recoveryDrafts).toEqual([]);
    hook.unmount();
  });

  it("does not adopt a draft whose read settles after unmount", async () => {
    let resolveRead!: (draft: RecoveryDraft) => void;
    class GatedReadPort extends MemoryDocumentPort {
      override readDraft(): Promise<RecoveryDraft> {
        return new Promise<RecoveryDraft>((resolve) => { resolveRead = resolve; });
      }
    }
    const draft: RecoveryDraft = {
      draftId: "draft-document-9",
      originalPath: null,
      title: "Untitled",
      text: "late recovered text",
      hasUtf8Bom: false,
      newline: "lf",
      savedTextHash: "hash",
      savedVersion: null,
    };
    const port = new GatedReadPort(new Map(), { drafts: [draft] });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    let restoring!: Promise<void>;
    act(() => {
      restoring = hook.result.current.restoreDraft(
        hook.result.current.recoveryDrafts![0],
      );
    });
    hook.unmount();
    await act(async () => {
      resolveRead(draft);
      await restoring;
    });

    // The lifecycle generation moved on, so the transaction reports `stale`
    // and neither appends a tab nor touches the (unmounted) draft list.
    expect(hook.result.current.state.tabs).toHaveLength(0);
  });

  it("durably migrates a draft merged into a tab already restored from disk before discarding the leftover", async () => {
    const opened: OpenedFile = {
      path: "/docs/original.md",
      text: "Original English text",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    const port = new MemoryDocumentPort(new Map([[opened.path, opened]]), {
      drafts: [
        leftover({
          draftId: "leftover-9",
          originalPath: opened.path,
          title: "original.md",
          savedVersion: "v1",
        }),
      ],
      session: {
        recent: [],
        openPaths: [opened.path],
        activePath: opened.path,
        workspacePath: null,
      },
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.state.tabs).toHaveLength(1));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() =>
      hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]),
    );

    // The merged tab's own draft now holds the recovered text and the
    // leftover is gone — the copy is persisted before the leftover is
    // discarded, so no crash window loses the only recovery copy.
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "Unique recovered text",
      status: "dirty",
    });
    expect(port.drafts).toHaveLength(1);
    expect(port.drafts[0]).toMatchObject({
      draftId: draftIdForTab(hook.result.current.state.tabs[0].id),
      text: "Unique recovered text",
    });
    hook.unmount();
  });

  it("preserves an intentionally emptied document as an unsaved recovery edit", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      drafts: [
        leftover({
          text: "",
          originalPath: "/docs/deleted-body.md",
          title: "deleted-body.md",
          savedTextHash: "nonempty-before",
          savedVersion: "v-old",
        }),
      ],
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));

    await act(() =>
      hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]),
    );

    // Deleting the whole file body is an unsaved edit: the tab stays dirty so
    // closing asks for confirmation and the empty draft keeps its disk copy.
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "",
      status: "dirty",
    });
    expect(
      port.drafts.some(
        (item) =>
          item.draftId === draftIdForTab(hook.result.current.state.tabs[0].id),
      ),
    ).toBe(true);
    hook.unmount();
  });

  it("keeps the draft and its dialog entry when a dirty tab refuses the merge", async () => {
    // The legacy draft id (draft-document-9) names no tab of this run, and the
    // file is already open with newer local edits: the reducer refuses the
    // merge, so the recovered text lands nowhere. Discarding the leftover
    // would silently destroy the only copy of the crashed work.
    const opened: OpenedFile = {
      path: "/notes/a.md",
      text: "saved",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    const port = new MemoryDocumentPort(new Map([[opened.path, opened]]), {
      drafts: [
        leftover({
          draftId: "draft-document-9",
          originalPath: opened.path,
          title: "a.md",
          text: "unsaved crash work",
        }),
      ],
    });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath(opened.path));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "newer local edits"));

    await act(() =>
      hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]),
    );

    // The only copy survives on disk...
    expect(port.drafts.map((draft) => draft.draftId)).toEqual(["draft-document-9"]);
    // ...and stays listed, so the user can still inspect or discard it.
    expect(hook.result.current.recoveryDrafts).toHaveLength(1);
    // The open tab keeps its buffer, no second tab is opened, and the refusal
    // is reported instead of silently doing nothing.
    expect(hook.result.current.state.tabs).toHaveLength(1);
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      text: "newer local edits",
      status: "dirty",
    });
    expect(hook.result.current.error).toMatch(/未合并/);
    hook.unmount();
  });

  it("drops a recovery entry whose draft no longer exists on disk", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      drafts: [leftover({ draftId: "draft-document-9" })],
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.recoveryDrafts).toHaveLength(1));
    // Another window restored (or discarded) the draft behind this list.
    await act(() => port.discardDraft("draft-document-9"));

    await act(() =>
      hook.result.current.restoreDraft(hook.result.current.recoveryDrafts![0]),
    );

    // A dead entry must not linger and error on every click.
    expect(hook.result.current.recoveryDrafts).toEqual([]);
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.state.tabs).toHaveLength(0);
    hook.unmount();
  });
});

describe("useAppController translation failure and close flows", () => {
  const flowFile = (path: string, text = "Original English text"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: "v1",
  });

  it("accepts edits and saves again after a translation error, and retries from the toggle", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", flowFile("/notes/a.md")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    vi.mocked(translateDocument).mockRejectedValueOnce(new Error("Simulated HTTP 401"));
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("error"),
    );
    // The error never leaves the translation on screen: the editor and the
    // save path stay live.
    expect(hook.result.current.translationOf(id)).toEqual({
      state: { phase: "error", error: "Simulated HTTP 401" },
      visible: false,
    });

    act(() => hook.result.current.changeText(id, "User text after error"));
    expect(hook.result.current.state.tabs[0].text).toBe("User text after error");

    await act(() => hook.result.current.save(id));
    expect(port.writes.at(-1)?.text).toBe("User text after error");
    expect(hook.result.current.state.tabs[0].status).toBe("clean");

    // The existing translate toggle restarts the failed run.
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    hook.unmount();
  });

  it("permits save-and-close of the original dirty text while a ready translation is visible", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", flowFile("/notes/a.md")]]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    act(() => hook.result.current.changeText(id, "New original English text"));
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );

    // The close dialog's save must not be swallowed by the translation guard:
    // the save writes the original buffer the translation only overlaid.
    act(() => hook.result.current.close(id));
    await act(async () => {
      await hook.result.current.confirmClose("save");
    });

    expect(port.writes.at(-1)?.text).toBe("New original English text");
    expect(hook.result.current.state.tabs).toHaveLength(0);
    hook.unmount();
  });
});

describe("useAppController translation settings binding", () => {
  const openDoc = (path: string, text = "hello world"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: "v1",
  });

  it("drops a hidden result when the target language changes and re-translates on show", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        [
          "/notes/a.md",
          {
            path: "/notes/a.md",
            text: "hello world",
            hasUtf8Bom: false,
            newline: "lf",
            modifiedUnixMs: 1,
            version: "v1",
          },
        ],
      ]),
      keyedOptions,
    );
    const translate = vi.spyOn(port, "translateSegments");
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(translate.mock.calls.at(-1)?.[0].targetLanguage).toBe("中文");

    // Hiding keeps the entry; changing the target language invalidates it.
    await act(async () => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)).toMatchObject({ visible: false });
    act(() =>
      hook.result.current.setTranslationSettings({
        ...hook.result.current.translationSettings,
        targetLanguage: "日本語",
      }),
    );
    expect(hook.result.current.translationOf(id)).toBeUndefined();

    // Showing again starts a fresh run under the new settings instead of
    // reusing the stale in-memory result.
    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(translate.mock.calls.at(-1)?.[0].targetLanguage).toBe("日本語");
    hook.unmount();
  });

  it("aborts an in-flight run when a settings-signature field changes", async () => {
    class DeferredTranslateMemoryPort extends MemoryDocumentPort {
      resolvePending: ((value: string[]) => void)[] = [];
      override translateSegments(
        _settings: TranslationSettings,
        segments: string[],
      ): Promise<string[]> {
        return new Promise((resolve) => {
          this.resolvePending.push(resolve);
        });
      }
    }
    const port = new DeferredTranslateMemoryPort(
      new Map([
        [
          "/notes/a.md",
          {
            path: "/notes/a.md",
            text: "hello world",
            hasUtf8Bom: false,
            newline: "lf",
            modifiedUnixMs: 1,
            version: "v1",
          },
        ],
      ]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe(
        "translating",
      ),
    );
    act(() =>
      hook.result.current.setTranslationSettings({
        ...hook.result.current.translationSettings,
        model: "gpt-5",
      }),
    );
    expect(hook.result.current.translationOf(id)).toBeUndefined();

    // The late resolution of the abandoned run must not resurrect the entry.
    await act(async () => {
      port.resolvePending[0](["late result"]);
    });
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    hook.unmount();
  });

  it("allows loopback endpoints without a stored API key", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openDoc("/notes/a.md", "hello world")]]),
      {
        session: {
          recent: [],
          openPaths: [],
          activePath: null,
          workspacePath: null,
          translationSettings: {
            endpoint: "http://localhost:11434/v1",
            model: "qwen2.5",
            targetLanguage: "中文",
            concurrency: 4,
          },
        },
      },
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;
    await waitFor(() =>
      expect(hook.result.current.translationSettings.endpoint).toBe(
        "http://localhost:11434/v1",
      ),
    );

    await act(async () => hook.result.current.toggleTranslation(id));
    await waitFor(() =>
      expect(hook.result.current.translationOf(id)?.state.phase).toBe("ready"),
    );
    expect(hook.result.current.error).toBeNull();
    hook.unmount();
  });

  it("shows progress and allows cancellation while the credential lookup is pending", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openDoc("/notes/a.md", "hello world")]]),
      keyedOptions,
    );
    let resolveKey!: (present: boolean) => void;
    port.hasTranslationKey = () => new Promise((resolve) => { resolveKey = resolve; });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)?.state.phase).toBe("translating");
    act(() => hook.result.current.toggleTranslation(id));
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    await act(async () => resolveKey(true));
    expect(port.translationCallCount).toBe(0);
    hook.unmount();
  });

  it("cancels a pending key-lookup start when settings change before it resolves", async () => {
    let resolveKey!: (present: boolean) => void;
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openDoc("/notes/a.md", "hello world")]]),
      keyedOptions,
    );
    port.hasTranslationKey = () =>
      new Promise<boolean>((resolve) => {
        resolveKey = resolve;
      });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const id = hook.result.current.state.tabs[0].id;

    act(() => hook.result.current.toggleTranslation(id));
    act(() =>
      hook.result.current.setTranslationSettings({
        ...hook.result.current.translationSettings,
        targetLanguage: "日本語",
      }),
    );
    await act(async () => resolveKey(true));
    expect(hook.result.current.translationOf(id)).toBeUndefined();
    expect(port.translationCallCount).toBe(0);
    hook.unmount();
  });

  it("isolates the viewport provider to the active tab only", async () => {
    class DeferredPort extends MemoryDocumentPort {
      readonly pending: { segments: string[]; resolve: (value: string[]) => void }[] =
        [];
      override translateSegments(
        _settings: TranslationSettings,
        segments: string[],
      ): Promise<string[]> {
        return new Promise((resolve) => {
          this.pending.push({ segments, resolve });
        });
      }
    }
    const port = new DeferredPort(
      new Map([
        ["/notes/a.md", openDoc("/notes/a.md", "hello world")],
        ["/notes/b.md", openDoc("/notes/b.md", "second file")],
      ]),
      keyedOptions,
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const firstId = hook.result.current.state.tabs[0].id;
    await act(() => hook.result.current.openPath("/notes/b.md"));
    const secondId = hook.result.current.state.tabs[1].id;
    act(() => hook.result.current.activate(firstId));

    act(() =>
      hook.result.current.setTranslationViewportProvider(() => ({ from: 0, to: 10 })),
    );
    await act(async () => hook.result.current.toggleTranslation(firstId));
    await waitFor(() => expect(port.pending).toHaveLength(1));
    const priority = vi.mocked(translateDocument).mock.calls.at(-1)![3]!.priority!;
    expect(priority.visibleRange()).toEqual({ from: 0, to: 10 });

    // Switching to another tab means the background tab no longer uses the
    // foreground tab's viewport offsets.
    act(() => hook.result.current.activate(secondId));
    expect(priority.visibleRange()).toBeNull();
    hook.unmount();
  });
});

describe("useAppController rename watch retargeting", () => {
  const renameFile = (path: string, text = "saved"): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version:${path}`,
  });

  it("retargets the document watch to the new path and keeps serving its events", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", renameFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));

    await act(async () => {
      await hook.result.current.renameDocument(tab.id, "renamed");
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/renamed.md",
    });

    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "unwatch", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
      ]),
    );

    // An external modification of the renamed file must still reload the tab.
    act(() => port.updateFile("/notes/renamed.md", "external edit", "v2", 9));
    act(() =>
      port.emitDiskEvent({
        kind: "changed",
        path: "/notes/renamed.md",
        modifiedUnixMs: 9,
        version: "v2",
      }),
    );
    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "external edit",
        status: "clean",
      }),
    );
    hook.unmount();
  });

  it("does not double-unwatch when a moved event from the rename already retargeted the watch", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", renameFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    await waitFor(() => expect(port.watchCalls).toHaveLength(1));

    // The backend rename is slow; meanwhile the watcher already delivered the
    // move as a disk event and retargeted the watch to the new path.
    let resolveRename!: (value: string) => void;
    vi.spyOn(port, "renameDocument").mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveRename = resolve; }),
    );
    let renaming!: Promise<void>;
    act(() => {
      renaming = hook.result.current.renameDocument(tab.id, "renamed");
    });
    act(() =>
      port.emitDiskEvent({ kind: "moved", from: "/notes/a.md", to: "/notes/renamed.md" }),
    );
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
        { kind: "unwatch", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
      ]),
    );

    // The rename callback lands afterwards: its own retarget must recognize
    // that the watch already moved and not unwatch the fresh watch.
    await act(async () => {
      resolveRename("/notes/renamed.md");
      await renaming;
    });

    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: tab.id, path: "/notes/a.md" },
      { kind: "unwatch", consumerId: tab.id },
      { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
    ]);
    hook.unmount();
  });

  it("keeps the retargeted watch record when the stale original registration rejects", async () => {
    class GatedWatchPort extends MemoryDocumentPort {
      rejectFirstWatch: ((error: DocumentPortError) => void) | null = null;
      firstWatchGated = false;
      override async watchDocument(consumerId: string, path: string): Promise<void> {
        if (!this.firstWatchGated) {
          this.firstWatchGated = true;
          await new Promise<void>((_resolve, reject) => {
            this.rejectFirstWatch = reject;
          });
        }
        return super.watchDocument(consumerId, path);
      }
    }
    const port = new GatedWatchPort(
      new Map([["/notes/a.md", renameFile("/notes/a.md")]]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    const tab = hook.result.current.state.tabs[0];
    // The open-time watch registration is still in flight on the backend.
    await waitFor(() => expect(port.rejectFirstWatch).not.toBeNull());

    // A moved event retargets the watch to the new path while the original
    // registration is still pending; the retarget's ops queue behind it.
    act(() =>
      port.emitDiskEvent({ kind: "moved", from: "/notes/a.md", to: "/notes/renamed.md" }),
    );
    expect(hook.result.current.state.tabs[0].path).toBe("/notes/renamed.md");

    // The stale registration now fails: its catch must not clear the fresh
    // {renamed.md} record, or the tab's later close would skip the unwatch.
    await act(async () => {
      port.rejectFirstWatch!(new DocumentPortError("io", "watch failed"));
    });
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "unwatch", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
      ]),
    );

    // Closing the tab still releases the (retargeted) watch.
    act(() => hook.result.current.close(tab.id));
    await waitFor(() =>
      expect(port.watchCalls).toEqual([
        { kind: "unwatch", consumerId: tab.id },
        { kind: "document", consumerId: tab.id, path: "/notes/renamed.md" },
        { kind: "unwatch", consumerId: tab.id },
      ]),
    );
    hook.unmount();
  });
});

describe("useAppController reopen from disk", () => {
  it("reopens a closed clean file with the disk content changed while closed", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        [
          "/notes/a.md",
          {
            path: "/notes/a.md",
            text: "saved",
            hasUtf8Bom: false,
            newline: "lf",
            modifiedUnixMs: 1,
            version: "v1",
          },
        ],
      ]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    act(() => hook.result.current.close(hook.result.current.state.activeId!));

    act(() => port.updateFile("/notes/a.md", "External new text", "v2", 42));
    act(() => hook.result.current.reopenClosed());

    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "External new text",
        savedText: "External new text",
        version: "v2",
        status: "clean",
      }),
    );
    hook.unmount();
  });

  it("marks a reopened file missing when it vanished while closed", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        [
          "/notes/a.md",
          {
            path: "/notes/a.md",
            text: "saved",
            hasUtf8Bom: false,
            newline: "lf",
            modifiedUnixMs: 1,
            version: "v1",
          },
        ],
      ]),
    );
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath("/notes/a.md"));
    act(() => hook.result.current.close(hook.result.current.state.activeId!));

    act(() => port.removeFile("/notes/a.md"));
    act(() => hook.result.current.reopenClosed());
    await waitFor(() =>
      expect(hook.result.current.state.tabs[0]).toMatchObject({
        text: "saved",
        status: "missing",
      }),
    );
    hook.unmount();
  });
});

describe("useAppController stale external reads", () => {
  it("rejects a stale external read completed after a Save As retarget", async () => {
    const opened: OpenedFile = {
      path: "/docs/original.md",
      text: "Original English text",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    const port = new MemoryDocumentPort(new Map([[opened.path, opened]]), {
      savePath: "/docs/saved-as.md",
    });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath(opened.path));
    const id = hook.result.current.state.activeId!;

    let resolveRead!: (value: OpenedFile) => void;
    vi.spyOn(port, "openPath").mockImplementationOnce(
      () => new Promise<OpenedFile>((resolve) => { resolveRead = resolve; }),
    );
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: opened.path, modifiedUnixMs: 2, version: "v2" }),
    );
    await act(() => hook.result.current.saveAs());
    expect(hook.result.current.state.tabs[0].path).toBe("/docs/saved-as.md");

    // The old-path read completes after the tab retargeted: its content must
    // not overwrite the new path's buffer.
    await act(async () => {
      resolveRead({ ...opened, text: "Late old-path contents", version: "v2" });
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/docs/saved-as.md",
      text: "Original English text",
    });
    expect(hook.result.current.state.tabs.find((tab) => tab.id === id)?.text).toBe(
      "Original English text",
    );
    hook.unmount();
  });

  it("rejects a stale external read completed after an in-app rename", async () => {
    const opened: OpenedFile = {
      path: "/notes/a.md",
      text: "saved",
      hasUtf8Bom: false,
      newline: "lf",
      modifiedUnixMs: 1,
      version: "v1",
    };
    const port = new MemoryDocumentPort(new Map([[opened.path, opened]]));
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openPath(opened.path));
    const id = hook.result.current.state.activeId!;

    let resolveRead!: (value: OpenedFile) => void;
    vi.spyOn(port, "openPath").mockImplementationOnce(
      () => new Promise<OpenedFile>((resolve) => { resolveRead = resolve; }),
    );
    act(() =>
      port.emitDiskEvent({ kind: "changed", path: opened.path, modifiedUnixMs: 2, version: "v2" }),
    );
    await act(async () => {
      await hook.result.current.renameDocument(id, "renamed");
    });
    expect(hook.result.current.state.tabs[0].path).toBe("/notes/renamed.md");

    await act(async () => {
      resolveRead({ ...opened, text: "Late old-path contents", version: "v2" });
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      path: "/notes/renamed.md",
      text: "saved",
    });
    hook.unmount();
  });
});
