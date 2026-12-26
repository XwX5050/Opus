import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), save: vi.fn(), listen: vi.fn(), emit: vi.fn(), convertFileSrc: vi.fn() }));
const { invoke, open } = mocks;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  convertFileSrc: mocks.convertFileSrc,
  Channel: class {
    constructor(public onmessage: (text: string) => void) {}
  },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open, save: mocks.save }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen, emit: mocks.emit }));

const storeMocks = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  load: vi.fn(),
}));
const windowMocks = vi.hoisted(() => ({
  fullscreen: false,
  closeHandler: null as null | ((event: { preventDefault(): void }) => Promise<void>),
  destroyed: 0,
  resized: null as null | (() => void),
  moved: null as null | (() => void),
  setSize: vi.fn(),
  setPosition: vi.fn(),
  unlisten: vi.fn(),
  monitors: [{ position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }],
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  Store: { load: storeMocks.load },
}));

vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => windowMocks.monitors,
  getCurrentWindow: () => ({
    async isFullscreen() { return windowMocks.fullscreen; },
    async onCloseRequested(handler: (event: { preventDefault(): void }) => Promise<void>) {
      windowMocks.closeHandler = handler;
      return windowMocks.unlisten;
    },
    async onResized(handler: () => void) { windowMocks.resized = handler; return windowMocks.unlisten; },
    async onMoved(handler: () => void) { windowMocks.moved = handler; return windowMocks.unlisten; },
    async innerSize() { return { width: 1280, height: 800 }; },
    async outerPosition() { return { x: 10, y: 20 }; },
    setSize: windowMocks.setSize,
    setPosition: windowMocks.setPosition,
    async destroy() { windowMocks.destroyed += 1; },
  }),
  PhysicalSize: class PhysicalSize {
    constructor(readonly width: number, readonly height: number) {}
  },
  PhysicalPosition: class PhysicalPosition {
    constructor(readonly x: number, readonly y: number) {}
  },
}));

import { DocumentPortError } from "./DocumentPort";
import { TRANSLATION_PRESETS } from "../translate/presets";
import { DEFAULT_TRANSLATION_SETTINGS } from "../translate/types";
import { createTauriDocumentPort, restoreWindowGeometry, subscribeToImageDrops, subscribeToMenuActions, subscribeToOpenPaths, tauriImagePreviewUrl } from "./tauriDocumentPort";

describe("tauri document port", () => {
  beforeEach(() => vi.resetAllMocks());

  it("maps open_document's snake case DTO", async () => {
    invoke.mockResolvedValue({ path: "/tmp/a.md", text: "a", has_utf8_bom: true, newline: "cr_lf", modified_unix_ms: 12, version: "hash" });
    const result = await createTauriDocumentPort().openPath("/tmp/a.md");
    expect(invoke).toHaveBeenCalledWith("open_document", { path: "/tmp/a.md" });
    expect(result).toEqual({ path: "/tmp/a.md", text: "a", hasUtf8Bom: true, newline: "cr_lf", modifiedUnixMs: 12, version: "hash" });
  });

  it("maps structured command errors", async () => {
    invoke.mockRejectedValue({ code: "invalid_utf8", message: "bad" });
    await expect(createTauriDocumentPort().openPath("/tmp/a.md")).rejects.toMatchObject({ code: "invalid_utf8", message: "bad" } satisfies Partial<DocumentPortError>);
  });

  it("maps conflict errors", async () => {
    invoke.mockRejectedValue({ code: "conflict", message: "stale" });
    await expect(createTauriDocumentPort().openPath("/tmp/a.md")).rejects.toMatchObject({ code: "conflict" });
  });

  it("returns no files when open dialog is cancelled", async () => {
    open.mockResolvedValue(null);
    await expect(createTauriDocumentPort().chooseAndOpenFiles()).resolves.toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("passes a frozen pending request exactly once", async () => {
    const request = Object.freeze({ requestId: "r", documentId: "d", targetPath: "/tmp/a.md", text: "x", hasUtf8Bom: false, newline: "lf" as const, expectedVersion: "v", pathPlatform: "macos" as const });
    invoke.mockResolvedValue({ path: "/tmp/a.md", modified_unix_ms: 2, version: "v2" });
    await expect(createTauriDocumentPort().write(request)).resolves.toEqual({ path: "/tmp/a.md", modifiedUnixMs: 2, version: "v2" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("save_document", { request: { request_id: "r", document_id: "d", target_path: "/tmp/a.md", text: "x", has_utf8_bom: false, newline: "lf", expected_version: "v", path_platform: "macos" } });
  });

  it("chooses save targets without writing", async () => {
    mocks.save.mockResolvedValueOnce(null).mockResolvedValueOnce("/tmp/new.md").mockResolvedValueOnce("/tmp/old.md");
    invoke.mockRejectedValueOnce({ code: "not_found", message: "missing" }).mockResolvedValueOnce({ path: "/tmp/old.md", text: "", has_utf8_bom: false, newline: "lf", modified_unix_ms: 1, version: "v" });
    const port = createTauriDocumentPort();
    await expect(port.chooseSavePath("a.md")).resolves.toBeNull();
    await expect(port.chooseSavePath("a.md")).resolves.toEqual({ path: "/tmp/new.md", expectedVersion: null });
    await expect(port.chooseSavePath("a.md")).resolves.toEqual({ path: "/tmp/old.md", expectedVersion: "v" });
    expect(invoke.mock.calls.every(([command]) => command === "open_document")).toBe(true);
  });

  it("opens dialog files independently and reports each failure", async () => {
    open.mockResolvedValue(["/tmp/bad.md", "/tmp/good.md"]);
    invoke.mockRejectedValueOnce({ code: "not_found", message: "gone" }).mockResolvedValueOnce({ path: "/tmp/good.md", text: "ok", has_utf8_bom: false, newline: "lf", modified_unix_ms: 1, version: "v" });
    const onError = vi.fn();
    const files = await createTauriDocumentPort(onError).chooseAndOpenFiles();
    expect(files.map(file => file.path)).toEqual(["/tmp/good.md"]);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "not_found" }), { path: "/tmp/bad.md", source: "dialog" });
  });

  it("cleans up a successful listener when handshake emit fails", async () => {
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten); mocks.emit.mockRejectedValue(new Error("emit failed"));
    await expect(subscribeToOpenPaths(createTauriDocumentPort(), vi.fn())).rejects.toThrow("emit failed");
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("isolates event open failures and still delivers later files", async () => {
    let handler!: (event: { payload: { files: string[]; directories: string[] } }) => void;
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return vi.fn(); });
    const port = { ...createTauriDocumentPort(), openPath: vi.fn(async path => {
      if (path.includes("bad")) throw new DocumentPortError("not_found", "gone");
      return { path, text: "", hasUtf8Bom: false, newline: "lf" as const, modifiedUnixMs: 1, version: "v" };
    }) };
    const onFiles = vi.fn(); const onError = vi.fn();
    const subscriptions = await subscribeToOpenPaths(port, onFiles, vi.fn(), onError);
    await subscriptions.ready();
    handler({ payload: { files: ["/tmp/bad.md", "/tmp/good.md"], directories: [] } });
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith([expect.objectContaining({ path: "/tmp/good.md" })]));
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: "not_found" }), { path: "/tmp/bad.md", source: "event" });
    await subscriptions.dispose();
  });

  it("processes event payloads in arrival order", async () => {
    let handler!: (event: { payload: { files: string[]; directories: string[] } }) => void;
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return vi.fn(); });
    let resolveFirst!: (value: { path: string; text: string; hasUtf8Bom: false; newline: "lf"; modifiedUnixMs: number; version: string }) => void;
    const first = new Promise<Parameters<typeof resolveFirst>[0]>(resolve => { resolveFirst = resolve; });
    const openPath = vi.fn((path: string) => path.includes("first") ? first : Promise.resolve({ path, text: "", hasUtf8Bom: false as const, newline: "lf" as const, modifiedUnixMs: 1, version: "v" }));
    const subscriptions = await subscribeToOpenPaths({ ...createTauriDocumentPort(), openPath }, vi.fn()); await subscriptions.ready();
    handler({ payload: { files: ["/tmp/first.md"], directories: [] } });
    handler({ payload: { files: ["/tmp/second.md"], directories: [] } });
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(1));
    expect(openPath).toHaveBeenNthCalledWith(1, "/tmp/first.md");
    resolveFirst({ path: "/tmp/first.md", text: "", hasUtf8Bom: false, newline: "lf", modifiedUnixMs: 1, version: "v" });
    await vi.waitFor(() => expect(openPath).toHaveBeenCalledTimes(2)); await subscriptions.dispose();
  });

  it("dispose during an in-flight open suppresses every callback and is idempotent", async () => {
    let handler!: (event: { payload: { files: string[]; directories: string[] } }) => void;
    const unlisten = vi.fn(); mocks.listen.mockImplementation(async (_name, value) => { handler = value; return unlisten; });
    let resolveOpen!: (value: { path: string; text: string; hasUtf8Bom: false; newline: "lf"; modifiedUnixMs: number; version: string }) => void;
    const pending = new Promise<Parameters<typeof resolveOpen>[0]>(resolve => { resolveOpen = resolve; });
    const port = { ...createTauriDocumentPort(), openPath: vi.fn(() => pending) };
    const onFiles = vi.fn(); const onDirectory = vi.fn(); const onError = vi.fn();
    const subscriptions = await subscribeToOpenPaths(port, onFiles, onDirectory, onError); await subscriptions.ready();
    handler({ payload: { files: ["/tmp/a.md"], directories: [] } }); await vi.waitFor(() => expect(port.openPath).toHaveBeenCalled());
    const disposing = subscriptions.dispose(); subscriptions.dispose();
    resolveOpen({ path: "/tmp/a.md", text: "", hasUtf8Bom: false, newline: "lf", modifiedUnixMs: 1, version: "v" });
    await disposing;
    expect(onFiles).not.toHaveBeenCalled(); expect(onDirectory).not.toHaveBeenCalled(); expect(onError).not.toHaveBeenCalled(); expect(unlisten).toHaveBeenCalledOnce();
  });

  it("dispose during ready flush does not deliver a queued result", async () => {
    let handler!: (event: { payload: { files: string[]; directories: string[] } }) => void;
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return vi.fn(); });
    let resolveOpen!: (value: { path: string; text: string; hasUtf8Bom: false; newline: "lf"; modifiedUnixMs: number; version: string }) => void;
    const pending = new Promise<Parameters<typeof resolveOpen>[0]>(resolve => { resolveOpen = resolve; });
    const port = { ...createTauriDocumentPort(), openPath: vi.fn(() => pending) }; const onFiles = vi.fn();
    const subscriptions = await subscribeToOpenPaths(port, onFiles); handler({ payload: { files: ["/tmp/a.md"], directories: [] } });
    const ready = subscriptions.ready(); await vi.waitFor(() => expect(port.openPath).toHaveBeenCalled()); const disposing = subscriptions.dispose();
    resolveOpen({ path: "/tmp/a.md", text: "", hasUtf8Bom: false, newline: "lf", modifiedUnixMs: 1, version: "v" });
    await Promise.all([ready, disposing]); expect(onFiles).not.toHaveBeenCalled();
  });

  it("listens before handshake, queues until ready, handles typed drop, and disposes", async () => {
    let openHandler!: (event: { payload: { files: string[]; directories: string[] } }) => void;
    const unlistenOpen = vi.fn();
    mocks.listen.mockImplementation(async (_name, handler) => { openHandler = handler; return unlistenOpen; });
    const port = { ...createTauriDocumentPort(), openPath: vi.fn(async path => ({ path, text: "", hasUtf8Bom: false, newline: "lf" as const, modifiedUnixMs: 1, version: "v" })) };
    const files = vi.fn(); const directory = vi.fn();
    const subscriptions = await subscribeToOpenPaths(port, files, directory);
    expect(mocks.listen).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith("frontend-ready");
    openHandler({ payload: { files: ["/tmp/a.md"], directories: ["/tmp/folder.md"] } });
    expect(files).not.toHaveBeenCalled();
    await subscriptions.ready();
    expect(files).toHaveBeenCalledTimes(1); expect(directory).toHaveBeenCalledWith("/tmp/folder.md");
    openHandler({ payload: { files: [], directories: ["/tmp/raw"] } });
    await subscriptions.dispose();
    expect(unlistenOpen).toHaveBeenCalledOnce();
  });

  it("does not handshake when registration finishes after its signal was aborted", async () => {
    let finishListening!: (unlisten: () => void) => void;
    const registered = new Promise<() => void>((resolve) => { finishListening = resolve; });
    const unlisten = vi.fn();
    mocks.listen.mockReturnValue(registered);
    const controller = new AbortController();

    const subscribing = subscribeToOpenPaths(
      createTauriDocumentPort(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      controller.signal,
    );
    controller.abort();
    finishListening(unlisten);
    const subscription = await subscribing;

    expect(unlisten).toHaveBeenCalledOnce();
    expect(mocks.emit).not.toHaveBeenCalled();
    await subscription.ready();
    await subscription.dispose();
    expect(unlisten).toHaveBeenCalledOnce();
  });
});

describe("tauri document port clipboard images and asset scopes", () => {
  beforeEach(() => vi.resetAllMocks());

  it("returns null without writing when the image save dialog is cancelled", async () => {
    mocks.save.mockResolvedValue(null);
    const port = createTauriDocumentPort();
    const result = await port.saveClipboardImage({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      documentPath: "/notes/a.md",
    });
    expect(result).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("defaults the dialog to the document directory with a timestamped png name", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 6, 23, 9, 5, 7));
      mocks.save.mockResolvedValue("/notes/image-20260723-090507.png");
      invoke.mockResolvedValue(undefined);
      const port = createTauriDocumentPort();
      const bytes = new Uint8Array([137, 80, 78, 71]);
      const result = await port.saveClipboardImage({
        bytes,
        mimeType: "image/png",
        documentPath: "/notes/a.md",
      });
      expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
        defaultPath: "/notes/image-20260723-090507.png",
      }));
      expect(invoke).toHaveBeenCalledTimes(1);
      const [command, payload] = invoke.mock.calls[0];
      expect(command).toBe("save_clipboard_image");
      expect(payload).toMatchObject({
        path: "/notes/image-20260723-090507.png",
        mimeType: "image/png",
      });
      // The typed array is forwarded as-is; Tauri's IPC serializes it
      // without an Array.from copy.
      expect(payload.bytes).toBe(bytes);
      expect(result).toBe("image-20260723-090507.png");
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a jpeg extension and returns an absolute path outside the document directory", async () => {
    mocks.save.mockResolvedValue("/elsewhere/pic.jpg");
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    const bytes = new Uint8Array([255, 216]);
    const result = await port.saveClipboardImage({
      bytes,
      mimeType: "image/jpeg",
      documentPath: "/notes/a.md",
    });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      defaultPath: expect.stringMatching(/^\/notes\/image-\d{8}-\d{6}\.jpg$/),
    }));
    const [command, payload] = invoke.mock.calls[0];
    expect(command).toBe("save_clipboard_image");
    expect(payload).toMatchObject({ path: "/elsewhere/pic.jpg", mimeType: "image/jpeg" });
    expect(payload.bytes).toBe(bytes);
    expect(result).toBe("/elsewhere/pic.jpg");
  });

  it("returns a relative path for a Windows pick beside the document", async () => {
    // The dialog reports native separators; the document directory is
    // normalized to `/`. Comparing the raw strings would miss the match and
    // write an absolute backslash path into the markdown instead.
    mocks.save.mockResolvedValue("C:\\Notes\\image-20260723-090507.png");
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    const result = await port.saveClipboardImage({
      bytes: new Uint8Array([1]),
      mimeType: "image/png",
      documentPath: "C:\\Notes\\a.md",
    });
    expect(result).toBe("image-20260723-090507.png");
  });

  it("keeps a Windows pick below the document directory relative with forward slashes", async () => {
    mocks.save.mockResolvedValue("C:\\Notes\\img\\pic.jpg");
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    const result = await port.saveClipboardImage({
      bytes: new Uint8Array([2]),
      mimeType: "image/jpeg",
      documentPath: "C:\\Notes\\a.md",
    });
    expect(result).toBe("img/pic.jpg");
  });

  it("keeps a Windows pick outside the document directory absolute", async () => {
    mocks.save.mockResolvedValue("D:\\Other\\pic.jpg");
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    const result = await port.saveClipboardImage({
      bytes: new Uint8Array([3]),
      mimeType: "image/jpeg",
      documentPath: "C:\\Notes\\a.md",
    });
    expect(result).toBe("D:\\Other\\pic.jpg");
  });

  it("still opens a dialog with a sensible default for an unsaved document", async () => {
    mocks.save.mockResolvedValue("/tmp/image-1.png");
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    const result = await port.saveClipboardImage({
      bytes: new Uint8Array([1]),
      mimeType: "image/png",
      documentPath: null,
    });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      defaultPath: expect.stringMatching(/^image-\d{8}-\d{6}\.png$/),
    }));
    expect(result).toBe("/tmp/image-1.png");
  });

  it("propagates structured write failures from save_clipboard_image", async () => {
    mocks.save.mockResolvedValue("/notes/image.png");
    invoke.mockRejectedValue({ code: "permission_denied", message: "nope" });
    const port = createTauriDocumentPort();
    await expect(port.saveClipboardImage({
      bytes: new Uint8Array([1]),
      mimeType: "image/png",
      documentPath: "/notes/a.md",
    })).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("issues acquire and release scope commands exactly once each", async () => {
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    await port.acquireDocumentScope("tab-1", "/notes/a.md");
    await port.acquireWorkspaceScope("ws-1", "/notes");
    await port.releaseAssetScope("tab-1");
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenNthCalledWith(1, "acquire_document_scope", { consumerId: "tab-1", path: "/notes/a.md" });
    expect(invoke).toHaveBeenNthCalledWith(2, "acquire_workspace_scope", { consumerId: "ws-1", root: "/notes" });
    expect(invoke).toHaveBeenNthCalledWith(3, "release_asset_scope", { consumerId: "tab-1" });
  });

  it("exposes convertFileSrc through the preview URL helper", () => {
    mocks.convertFileSrc.mockReturnValue("asset://localhost/notes/pic.png");
    expect(tauriImagePreviewUrl("/notes/pic.png")).toBe("asset://localhost/notes/pic.png");
    expect(mocks.convertFileSrc).toHaveBeenCalledWith("/notes/pic.png");
  });
});

describe("tauri document port workspace commands", () => {
  beforeEach(() => vi.resetAllMocks());

  it("lists only reference paths and reads only a named workspace-relative note", async () => {
    const port = createTauriDocumentPort();
    const files = { paths: ["folder/one.md", "two.md"], truncated: false };
    invoke.mockResolvedValueOnce(files).mockResolvedValueOnce("text");
    expect(await port.listReferenceFiles("/ws")).toEqual(files);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("list_reference_files", { root: "/ws" });
    expect(await port.readReference("/ws", "folder/one.md")).toBe("text");
    expect(invoke).toHaveBeenLastCalledWith("read_reference", { root: "/ws", relative: "folder/one.md" });
    invoke.mockResolvedValueOnce("excerpt");
    expect(await port.readReference("/ws", "folder/one.md", { preview: true })).toBe("excerpt");
    expect(invoke).toHaveBeenLastCalledWith("read_reference", {
      root: "/ws", relative: "folder/one.md", preview: true,
    });
  });

  it("maps list_directory DTOs to camelCase entries", async () => {
    invoke.mockResolvedValue([
      { name: "notes", path: "/ws/notes", is_directory: true, created_unix_ms: 0, modified_unix_ms: 9 },
      { name: "a.md", path: "/ws/a.md", is_directory: false, created_unix_ms: null, modified_unix_ms: 5 },
      { name: "b.md", path: "/ws/b.md", is_directory: false },
    ]);

    const entries = await createTauriDocumentPort().listDirectory("/ws", "");

    expect(invoke).toHaveBeenCalledWith("list_directory", { root: "/ws", relative: "" });
    expect(entries).toStrictEqual([
      { name: "notes", path: "/ws/notes", isDirectory: true, createdUnixMs: 0, modifiedUnixMs: 9 },
      { name: "a.md", path: "/ws/a.md", isDirectory: false, modifiedUnixMs: 5 },
      { name: "b.md", path: "/ws/b.md", isDirectory: false },
    ]);
  });

  it("creates a directory under the requested parent and maps conflicts", async () => {
    invoke.mockResolvedValueOnce({
      name: "empty", path: "/ws/notes/empty", is_directory: true,
      created_unix_ms: 100, modified_unix_ms: 101,
    }).mockRejectedValueOnce({ code: "conflict", message: "already exists" });
    const port = createTauriDocumentPort();
    await expect(port.createDirectory("/ws", "notes/empty")).resolves.toEqual({
      name: "empty", path: "/ws/notes/empty", isDirectory: true,
      createdUnixMs: 100, modifiedUnixMs: 101,
    });
    expect(invoke).toHaveBeenCalledWith("create_directory", { root: "/ws", relative: "notes/empty" });
    await expect(port.createDirectory("/ws", "notes/empty")).rejects.toMatchObject({
      code: "conflict", message: "already exists",
    });
  });

  it("maps workspace search DTOs and forwards the query", async () => {
    invoke.mockResolvedValue({
      matches: [{
        path: "/ws/a.md",
        line: 3,
        column: 2,
        text: "a match",
        match_length: 5,
      }],
      truncated: true,
    });

    const result = await createTauriDocumentPort().searchWorkspace("/ws", "match");

    expect(invoke).toHaveBeenCalledWith("search_workspace", { root: "/ws", query: "match" });
    expect(result).toEqual({
      matches: [{ path: "/ws/a.md", line: 3, column: 2, text: "a match", matchLength: 5 }],
      truncated: true,
    });
  });

  it("keeps the absolute column separate from a clipped search preview", async () => {
    invoke.mockResolvedValue({
      matches: [{ path: "/ws/a.md", line: 1, column: 500, preview_column: 2, text: "…🌿hello", match_length: 5 }],
      truncated: false,
    });
    const result = await createTauriDocumentPort().searchWorkspace("/ws", "hello");
    expect(result.matches[0]).toMatchObject({ column: 500, previewColumn: 2 });
  });

  it("addresses search cancellation to the pending search only", async () => {
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValueOnce(new Promise((finish) => { resolve = finish; }));
    invoke.mockResolvedValue(undefined);
    const controller = new AbortController();
    const search = createTauriDocumentPort().searchWorkspace("/ws", "one", controller.signal);
    const { searchId } = invoke.mock.calls[0][1];
    expect(searchId).toEqual(expect.any(String));
    controller.abort();
    expect(invoke).toHaveBeenCalledWith("cancel_workspace_search", { searchId });
    resolve({ matches: [], truncated: false });
    await expect(search).rejects.toMatchObject({ name: "AbortError" });
  });

  it("passes rename_entry's new name as camel case toName", async () => {
    invoke.mockResolvedValue({ name: "renamed.md", path: "/ws/renamed.md", is_directory: false });

    const entry = await createTauriDocumentPort().renameEntry("/ws", "old.md", "renamed.md");

    expect(invoke).toHaveBeenCalledWith("rename_entry", { root: "/ws", from: "old.md", toName: "renamed.md" });
    expect(entry).toEqual({ name: "renamed.md", path: "/ws/renamed.md", isDirectory: false });
  });

  it("forwards rename_document's base name and returns the new path", async () => {
    invoke.mockResolvedValue("/ws/renamed.md");

    const path = await createTauriDocumentPort().renameDocument("/ws/old.md", "renamed");

    expect(invoke).toHaveBeenCalledWith("rename_document", { path: "/ws/old.md", newBaseName: "renamed" });
    expect(path).toBe("/ws/renamed.md");
  });

  it("maps rename_document failures to DocumentPortError", async () => {
    invoke.mockRejectedValue({ code: "conflict", message: "/ws/renamed.md already exists" });

    await expect(
      createTauriDocumentPort().renameDocument("/ws/old.md", "renamed"),
    ).rejects.toMatchObject({ code: "conflict", message: "/ws/renamed.md already exists" });
  });

  it("chooseWorkspace picks a directory through the dialog plugin and validates via open_workspace", async () => {
    open.mockResolvedValue("/ws");
    invoke.mockImplementation(async (command: string) => {
      if (command === "open_workspace") return { path: "/ws", title: "ws" };
      throw new Error(`unexpected ${command}`);
    });
    const port = createTauriDocumentPort();

    const root = await port.chooseWorkspace();

    expect(open).toHaveBeenCalledWith({ directory: true, multiple: false });
    expect(invoke).toHaveBeenCalledWith("open_workspace", { root: "/ws" });
    expect(root).toEqual({ path: "/ws", title: "ws" });
  });

  it("chooseWorkspace returns null on cancel without invoking the backend", async () => {
    open.mockResolvedValue(null);

    await expect(createTauriDocumentPort().chooseWorkspace()).resolves.toBeNull();

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("subscribeToImageDrops", () => {
  beforeEach(() => vi.resetAllMocks());

  it("maps native drop payloads to CSS coordinates and cloned paths", async () => {
    let handler!: (event: { payload: { paths: string[]; x: number; y: number } }) => void;
    const unlisten = vi.fn();
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return unlisten; });
    const onImages = vi.fn();

    const stop = await subscribeToImageDrops(onImages);
    expect(mocks.listen).toHaveBeenCalledWith("image-files-dropped", expect.any(Function));
    handler({ payload: { paths: ["/p/pic.png"], x: 200, y: 100 } });

    const scale = window.devicePixelRatio || 1;
    expect(onImages).toHaveBeenCalledWith({
      paths: ["/p/pic.png"],
      x: 200 / scale,
      y: 100 / scale,
    });
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("unlistens without delivering when the signal aborts before registration finishes", async () => {
    let finishListening!: (unlisten: () => void) => void;
    const registered = new Promise<() => void>((resolve) => { finishListening = resolve; });
    mocks.listen.mockReturnValue(registered);
    const unlisten = vi.fn();
    const controller = new AbortController();

    const subscribing = subscribeToImageDrops(vi.fn(), controller.signal);
    controller.abort();
    finishListening(unlisten);

    const stop = await subscribing;
    expect(unlisten).toHaveBeenCalledOnce();
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });
});

describe("subscribeToMenuActions", () => {
  beforeEach(() => vi.resetAllMocks());

  it("delivers menu-action payloads and unlistens on stop", async () => {
    let handler!: (event: { payload: string }) => void;
    const unlisten = vi.fn();
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return unlisten; });
    const onAction = vi.fn();

    const stop = await subscribeToMenuActions(onAction);

    expect(mocks.listen).toHaveBeenCalledWith("menu-action", expect.any(Function));
    handler({ payload: "menu.new" });
    expect(onAction).toHaveBeenCalledWith("menu.new");
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("unlistens without delivering when the signal aborts before registration finishes", async () => {
    let finishListening!: (unlisten: () => void) => void;
    const registered = new Promise<() => void>((resolve) => { finishListening = resolve; });
    mocks.listen.mockReturnValue(registered);
    const unlisten = vi.fn();
    const controller = new AbortController();

    const subscribing = subscribeToMenuActions(vi.fn(), controller.signal);
    controller.abort();
    finishListening(unlisten);

    const stop = await subscribing;
    expect(unlisten).toHaveBeenCalledOnce();
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });
});

describe("tauri document port disk watching and recovery drafts", () => {
  beforeEach(() => vi.resetAllMocks());

  it("issues watch and unwatch commands with snake case consumer ids", async () => {
    invoke.mockResolvedValue(undefined);
    const port = createTauriDocumentPort();
    await port.watchDocument("tab-1", "/notes/a.md");
    await port.watchWorkspace("ws-1", "/notes");
    await port.unwatch("tab-1");
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenNthCalledWith(1, "watch_document", { consumerId: "tab-1", path: "/notes/a.md" });
    expect(invoke).toHaveBeenNthCalledWith(2, "watch_workspace", { consumerId: "ws-1", root: "/notes" });
    expect(invoke).toHaveBeenNthCalledWith(3, "unwatch", { consumerId: "tab-1" });
  });

  it("maps structured watch command errors", async () => {
    invoke.mockRejectedValue({ code: "io", message: "file watching is unavailable" });
    await expect(createTauriDocumentPort().watchDocument("tab-1", "/notes/a.md")).rejects.toMatchObject({ code: "io", message: "file watching is unavailable" });
  });

  it("listens to document-disk-event and maps every payload kind", async () => {
    let handler!: (event: { payload: unknown }) => void;
    const unlisten = vi.fn();
    mocks.listen.mockImplementation(async (_name, value) => { handler = value; return unlisten; });
    const onDiskEvent = vi.fn();

    const stop = await createTauriDocumentPort().subscribeToDiskEvents(onDiskEvent);

    expect(mocks.listen).toHaveBeenCalledWith("document-disk-event", expect.any(Function));
    handler({ payload: { kind: "changed", path: "/notes/a.md", modified_unix_ms: 42, version: "v1" } });
    handler({ payload: { kind: "missing", path: "/notes/b.md" } });
    handler({ payload: { kind: "moved", from: "/notes/c.md", to: "/notes/d.md" } });
    expect(onDiskEvent).toHaveBeenNthCalledWith(1, { kind: "changed", path: "/notes/a.md", modifiedUnixMs: 42, version: "v1" });
    expect(onDiskEvent).toHaveBeenNthCalledWith(2, { kind: "missing", path: "/notes/b.md" });
    expect(onDiskEvent).toHaveBeenNthCalledWith(3, { kind: "moved", from: "/notes/c.md", to: "/notes/d.md" });
    stop();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("maps draft info DTOs from list_recovery_drafts", async () => {
    invoke.mockResolvedValue([
      { draft_id: "document-1", original_path: "/notes/a.md", title: "a", saved_text_hash: "h1", saved_version: "v1", updated_unix_ms: 99 },
      { draft_id: "document-2", original_path: null, title: "untitled", saved_text_hash: "h2", saved_version: null, updated_unix_ms: 100 },
    ]);
    const drafts = await createTauriDocumentPort().listDrafts();
    expect(invoke).toHaveBeenCalledWith("list_recovery_drafts");
    expect(drafts).toEqual([
      { draftId: "document-1", originalPath: "/notes/a.md", title: "a", savedTextHash: "h1", savedVersion: "v1", updatedUnixMs: 99 },
      { draftId: "document-2", originalPath: null, title: "untitled", savedTextHash: "h2", savedVersion: null, updatedUnixMs: 100 },
    ]);
  });

  it("passes write_recovery_draft's record as snake case and maps the info result", async () => {
    invoke.mockResolvedValue({ draft_id: "document-1", original_path: "/notes/a.md", title: "a", saved_text_hash: "h1", saved_version: "v1", updated_unix_ms: 7 });
    const info = await createTauriDocumentPort().writeDraft({
      draftId: "document-1",
      originalPath: "/notes/a.md",
      title: "a",
      text: "dirty text",
      hasUtf8Bom: true,
      newline: "cr_lf",
      savedTextHash: "h1",
      savedVersion: "v1",
    });
    expect(invoke).toHaveBeenCalledWith("write_recovery_draft", {
      request: {
        draft_id: "document-1",
        original_path: "/notes/a.md",
        title: "a",
        text: "dirty text",
        has_utf8_bom: true,
        newline: "cr_lf",
        saved_text_hash: "h1",
        saved_version: "v1",
      },
    });
    expect(info).toEqual({ draftId: "document-1", originalPath: "/notes/a.md", title: "a", savedTextHash: "h1", savedVersion: "v1", updatedUnixMs: 7 });
  });

  it("maps the full record from read_recovery_draft", async () => {
    invoke.mockResolvedValue({ draft_id: "document-1", original_path: null, title: "t", text: "body", has_utf8_bom: false, newline: "lf", saved_text_hash: "h", saved_version: null });
    const draft = await createTauriDocumentPort().readDraft("document-1");
    expect(invoke).toHaveBeenCalledWith("read_recovery_draft", { draftId: "document-1" });
    expect(draft).toEqual({ draftId: "document-1", originalPath: null, title: "t", text: "body", hasUtf8Bom: false, newline: "lf", savedTextHash: "h", savedVersion: null });
  });

  it("invokes discard_recovery_draft and maps not_found errors", async () => {
    invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce({ code: "not_found", message: "no recovery draft: x" });
    const port = createTauriDocumentPort();
    await port.discardDraft("document-1");
    expect(invoke).toHaveBeenCalledWith("discard_recovery_draft", { draftId: "document-1" });
    await expect(port.discardDraft("x")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("tauri document port session, window geometry, and close requests", () => {
  beforeEach(() => {
    storeMocks.values.clear();
    // Other describes in this file call vi.resetAllMocks(), so the store
    // implementation must be re-applied before every test here.
    storeMocks.load.mockReset();
    storeMocks.load.mockImplementation(async () => ({
      async get(key: string) { return storeMocks.values.get(key) ?? null; },
      async set(key: string, value: unknown) { storeMocks.values.set(key, value); },
      async save() {},
    }));
    windowMocks.closeHandler = null;
    windowMocks.fullscreen = false;
    windowMocks.destroyed = 0;
    windowMocks.resized = null;
    windowMocks.moved = null;
    windowMocks.setSize.mockClear();
    windowMocks.setPosition.mockClear();
    windowMocks.unlisten.mockClear();
    windowMocks.monitors = [{ position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } }];
  });

  it("returns null when no session was persisted and round-trips a saved session", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      await expect(port.loadSession()).resolves.toBeNull();

      const session = {
        recent: [{ path: "/notes/a.md", kind: "file" as const }],
        openPaths: ["/notes/a.md"],
        activePath: "/notes/a.md",
        workspacePath: "/notes",
      };
      await port.saveSession(session);
      // Writes are debounced; nothing is persisted until the timer fires.
      expect(storeMocks.values.has("session")).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(storeMocks.values.get("session")).toEqual(session);
      await expect(port.loadSession()).resolves.toEqual(session);
    } finally {
      vi.useRealTimers();
    }
  });

  it("collapses a burst of session saves into one debounced store write", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const sessionFor = (path: string) => ({
        recent: [],
        openPaths: [path],
        activePath: path,
        workspacePath: null,
      });
      await port.saveSession(sessionFor("/notes/a.md"));
      await port.saveSession(sessionFor("/notes/b.md"));
      await port.saveSession(sessionFor("/notes/c.md"));
      // Nothing is written until the burst settles.
      expect(storeMocks.values.has("session")).toBe(false);
      await vi.advanceTimersByTimeAsync(499);
      expect(storeMocks.values.has("session")).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      // The latest snapshot wins and only one store round trip happened,
      // so an older snapshot can never land after a newer one.
      expect(storeMocks.values.get("session")).toEqual(sessionFor("/notes/c.md"));
      expect(storeMocks.load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(storeMocks.load).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes a pending debounced session save before destroying the window", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const stop = await port.onCloseRequested(async () => {});
      const session = { recent: [], openPaths: [], activePath: null, workspacePath: null };
      await port.saveSession(session);
      expect(storeMocks.values.has("session")).toBe(false);

      await windowMocks.closeHandler!({ preventDefault: () => {} });

      expect(storeMocks.values.get("session")).toEqual(session);
      expect(windowMocks.destroyed).toBe(1);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes the pending session save even when the close-requested handler fails", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      await port.onCloseRequested(async () => {
        throw new Error("flush failed");
      });
      const session = { recent: [], openPaths: [], activePath: null, workspacePath: null };
      await port.saveSession(session);

      await windowMocks.closeHandler!({ preventDefault: () => {} });

      expect(storeMocks.values.get("session")).toEqual(session);
      expect(windowMocks.destroyed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushSession persists a pending debounced save without waiting for the timer", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const session = {
        recent: [],
        openPaths: ["/notes/a.md"],
        activePath: "/notes/a.md",
        workspacePath: null,
      };
      await port.saveSession(session);
      expect(storeMocks.values.has("session")).toBe(false);

      await port.flushSession();

      // A fresh port reads the session back from the store immediately.
      expect(storeMocks.values.get("session")).toEqual(session);
      await expect(createTauriDocumentPort().loadSession()).resolves.toEqual(session);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushSession resolves without a store round trip when nothing is pending", async () => {
    storeMocks.load.mockClear();
    const port = createTauriDocumentPort();
    await port.flushSession();
    expect(storeMocks.load).not.toHaveBeenCalled();
  });

  it("flushes immediately when translation settings change, skipping the debounce", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const session = { recent: [], openPaths: [], activePath: null, workspacePath: null };
      await port.saveSession(session);
      expect(storeMocks.values.has("session")).toBe(false);

      const settings = {
        endpoint: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
      };
      const configured = { ...session, translationSettings: settings };
      await port.saveSession(configured);
      // The settings change bypasses the debounce window entirely.
      expect(storeMocks.values.get("session")).toEqual(configured);

      // Unrelated changes with the same settings go back to the debounce.
      const extended = { ...configured, openPaths: ["/notes/b.md"] };
      await port.saveSession(extended);
      expect(storeMocks.values.get("session")).toEqual(configured);
      await vi.advanceTimersByTimeAsync(500);
      expect(storeMocks.values.get("session")).toEqual(extended);

      // A second settings change flushes immediately again.
      const retargeted = {
        ...extended,
        translationSettings: { ...settings, model: "gpt-5" },
      };
      await port.saveSession(retargeted);
      expect(storeMocks.values.get("session")).toEqual(retargeted);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops malformed entries when loading a session", async () => {
    storeMocks.values.set("session", {
      recent: [
        { path: "/notes/a.md", kind: "file" },
        { path: 42, kind: "file" },
        { path: "/notes", kind: "folder" },
        "garbage",
      ],
      openPaths: ["/notes/a.md", 7],
      activePath: 9,
      workspacePath: "/notes",
    });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      recent: [
        { path: "/notes/a.md", kind: "file" },
        { path: "/notes", kind: "folder" },
      ],
      openPaths: ["/notes/a.md"],
      activePath: null,
      workspacePath: "/notes",
    });
  });

  it("keeps only a valid custom accent when restoring native sessions", async () => {
    const session = { recent: [], openPaths: [], activePath: null, workspacePath: null };
    storeMocks.values.set("session", { ...session, accentColor: "#a267b0" });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...session, accentColor: "#A267B0",
    });
    for (const accentColor of ["#fff", "#abcdef12", "red", "var(--danger)", 112233, null]) {
      storeMocks.values.set("session", { ...session, accentColor });
      await expect(createTauriDocumentPort().loadSession()).resolves.toEqual(session);
    }
  });

  it("returns null for a non-object persisted session", async () => {
    storeMocks.values.set("session", "corrupt");
    await expect(createTauriDocumentPort().loadSession()).resolves.toBeNull();
  });

  it("round-trips sidebar preferences and normalizes malformed ones to defaults", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const session = {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        sidebar: {
          collapsed: true, tabsSectionCollapsed: false, filesSectionCollapsed: true, width: 320,
          sort: "modifiedDesc" as const, autoReveal: false,
        },
      };
      await port.saveSession(session);
      await vi.advanceTimersByTimeAsync(500);
      await expect(port.loadSession()).resolves.toEqual(session);

      storeMocks.values.set("session", {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        sidebar: { collapsed: "yes", tabsSectionCollapsed: 1, width: "wide" },
      });
      await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        sidebar: { collapsed: false, tabsSectionCollapsed: false, filesSectionCollapsed: false, width: 260 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps workspace folders and bookmarks separate from recent items across restarts", async () => {
    const port = createTauriDocumentPort();
    const base = { recent: [], openPaths: [], activePath: null, workspacePath: "/notes" };
    const session = {
      ...base,
      workspaceFolders: ["/drafts", "/notes"],
      bookmarks: [
        { id: "a", root: "/notes", kind: "group" as const, value: "Reading" },
        { id: "b", root: "/notes", kind: "file" as const, value: "/notes/tasks.md", parentId: "a" },
      ],
    };
    const submitted = structuredClone(session);
    await port.saveSession(submitted);
    submitted.workspaceFolders.pop();
    submitted.bookmarks[0].value = "changed";
    await port.flushSession();
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual(session);
    storeMocks.values.set("session", {
      ...base,
      workspaceFolders: [false, "/drafts", null, "/notes"],
      bookmarks: [null, ...session.bookmarks, { kind: "invalid" }],
    });
    await expect(port.loadSession()).resolves.toEqual(session);
    for (const saved of [base, { ...base, workspaceFolders: [], bookmarks: [] }]) {
      storeMocks.values.set("session", saved);
      await expect(port.loadSession()).resolves.toStrictEqual(saved);
    }
  });

  it("clamps persisted sidebar width and defaults a missing one", async () => {
    const base = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
    };
    const sidebar = (width?: number) => ({
      collapsed: false,
      tabsSectionCollapsed: false,
      filesSectionCollapsed: false,
      ...(width !== undefined ? { width } : {}),
    });

    storeMocks.values.set("session", { ...base, sidebar: sidebar(40) });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      sidebar: { ...sidebar(120) },
    });

    storeMocks.values.set("session", { ...base, sidebar: sidebar(9999) });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      sidebar: { ...sidebar(1200) },
    });

    storeMocks.values.set("session", { ...base, sidebar: sidebar() });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      sidebar: { ...sidebar(260) },
    });
  });

  it("normalizes the persisted outline width without accepting open state", async () => {
    const base = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
    };
    storeMocks.values.set("session", {
      ...base,
      outline: { width: 40, open: true },
    });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      outline: { width: 120 },
    });

    storeMocks.values.set("session", {
      ...base,
      outline: { width: 9999 },
    });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      outline: { width: 1200 },
    });

    storeMocks.values.set("session", {
      ...base,
      outline: { width: "wide" },
    });
    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      ...base,
      outline: { width: 300 },
    });
  });

  it("round-trips translation settings and normalizes malformed stored ones", async () => {
    vi.useFakeTimers();
    try {
      const port = createTauriDocumentPort();
      const session = {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: {
          endpoint: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          targetLanguage: "中文",
          concurrency: 10,
        },
      };
      await port.saveSession(session);
      await vi.advanceTimersByTimeAsync(500);
      // Reloading through parseSession must recover the exact translation
      // settings the user configured, not the defaults — and never a key,
      // which is not part of the settings anymore.
      await expect(port.loadSession()).resolves.toEqual(session);

      storeMocks.values.set("session", {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: { endpoint: 42, model: "   " },
      });
      await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: {
          endpoint: DEFAULT_TRANSLATION_SETTINGS.endpoint,
          model: DEFAULT_TRANSLATION_SETTINGS.model,
          targetLanguage: DEFAULT_TRANSLATION_SETTINGS.targetLanguage,
          concurrency: DEFAULT_TRANSLATION_SETTINGS.concurrency,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("migrates a pre-slot session's plaintext keys into the credential store and sanitizes the session", async () => {
    const preset = TRANSLATION_PRESETS[0];
    storeMocks.values.set("session", {
      recent: [],
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      workspacePath: null,
      translationSettings: {
        endpoint: preset.endpoint,
        apiKey: "sk-active",
        model: preset.model,
        targetLanguage: "中文",
        concurrency: 2,
        presetApiKeys: { custom: "sk-custom", deepseek: "sk-deepseek" },
      },
    });
    invoke.mockResolvedValue(undefined);

    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      recent: [],
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      workspacePath: null,
      translationSettings: {
        endpoint: preset.endpoint,
        model: preset.model,
        targetLanguage: "中文",
        concurrency: 2,
      },
    });

    // Every key went into the store under its own slot, the active one under
    // the slot its endpoint+model address.
    expect(
      invoke.mock.calls.filter(([command]) => command === "store_translation_key"),
    ).toEqual([
      ["store_translation_key", { slot: "custom", key: "sk-custom" }],
      ["store_translation_key", { slot: "deepseek", key: "sk-deepseek" }],
      ["store_translation_key", { slot: preset.id, key: "sk-active" }],
    ]);

    // The plaintext fields are gone from disk once every key is stored.
    expect(
      (storeMocks.values.get("session") as {
        translationSettings: Record<string, unknown>;
      }).translationSettings,
    ).toEqual({
      endpoint: preset.endpoint,
      model: preset.model,
      targetLanguage: "中文",
      concurrency: 2,
    });
  });

  it("keeps the plaintext fields and retries when a key cannot be stored", async () => {
    const legacySession = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
      translationSettings: {
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-active",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
        presetApiKeys: {},
      },
    };
    storeMocks.values.set("session", legacySession);
    invoke.mockRejectedValue({ code: "io", message: "keychain locked" });

    await expect(createTauriDocumentPort().loadSession()).resolves.toEqual({
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
      translationSettings: {
        endpoint: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
      },
    });

    // Nothing was sanitized: the key is still there for the next launch.
    expect(storeMocks.values.get("session")).toEqual(legacySession);
  });

  it("re-attaches unmigrated plaintext fields to every later session write", async () => {
    vi.useFakeTimers();
    try {
      const legacySettings = {
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-active",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
        presetApiKeys: { glm: "sk-glm" },
      };
      storeMocks.values.set("session", {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        translationSettings: legacySettings,
      });
      invoke.mockRejectedValue({ code: "io", message: "keychain locked" });
      const port = createTauriDocumentPort();
      await port.loadSession();

      // The app persists the (sanitized) session it read back; a save must
      // not be the write that drops the unmigrated key.
      await port.saveSession({
        recent: [],
        openPaths: ["/notes/b.md"],
        activePath: "/notes/b.md",
        workspacePath: null,
        translationSettings: {
          endpoint: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          targetLanguage: "中文",
          concurrency: 10,
        },
      });
      await vi.advanceTimersByTimeAsync(500);

      expect(storeMocks.values.get("session")).toMatchObject({
        openPaths: ["/notes/b.md"],
        translationSettings: legacySettings,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries an idempotent migration on the next launch after a partial failure", async () => {
    const legacySession = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
      translationSettings: {
        endpoint: "https://api.openai.com/v1",
        apiKey: "sk-active",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
        presetApiKeys: {},
      },
    };
    storeMocks.values.set("session", legacySession);
    invoke.mockRejectedValueOnce({ code: "io", message: "keychain locked" });

    await createTauriDocumentPort().loadSession();
    expect(storeMocks.values.get("session")).toEqual(legacySession);

    // Second launch: the store is reachable now, so the same key lands and
    // the plaintext copy is dropped.
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    await createTauriDocumentPort().loadSession();
    expect(invoke).toHaveBeenCalledWith("store_translation_key", {
      slot: "custom",
      key: "sk-active",
    });
    expect(
      (storeMocks.values.get("session") as {
        translationSettings: Record<string, unknown>;
      }).translationSettings,
    ).not.toHaveProperty("apiKey");
  });

  it("leaves a session without legacy key fields untouched", async () => {
    const session = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
      translationSettings: {
        endpoint: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
        concurrency: 10,
      },
    };
    storeMocks.values.set("session", session);
    // The module-level invoke mock is shared with the tests above, so start
    // from a clean call list.
    invoke.mockClear();
    await createTauriDocumentPort().loadSession();
    expect(invoke).not.toHaveBeenCalled();
    expect(storeMocks.values.get("session")).toEqual(session);
  });

  it("flushes on close request before destroying the window", async () => {
    const port = createTauriDocumentPort();
    const stop = await port.onCloseRequested(async () => {
      storeMocks.values.set("flushed", true);
    });
    expect(windowMocks.closeHandler).not.toBeNull();

    let prevented = false;
    await windowMocks.closeHandler!({ preventDefault: () => { prevented = true; } });

    expect(prevented).toBe(true);
    expect(storeMocks.values.get("flushed")).toBe(true);
    expect(windowMocks.destroyed).toBe(1);
    stop();
    expect(windowMocks.unlisten).toHaveBeenCalled();
  });

  it("destroys the window even when the close-requested flush fails", async () => {
    const port = createTauriDocumentPort();
    await port.onCloseRequested(async () => {
      throw new Error("flush failed");
    });
    await windowMocks.closeHandler!({ preventDefault: () => {} });
    expect(windowMocks.destroyed).toBe(1);
  });

  it("does not replace the normal window geometry with a presentation's fullscreen bounds", async () => {
    vi.useFakeTimers();
    try {
      const previous = { width: 900, height: 700, x: 5, y: 6 };
      storeMocks.values.set("windowGeometry", previous);
      const stop = await restoreWindowGeometry();
      windowMocks.fullscreen = true;
      windowMocks.resized!();
      await vi.advanceTimersByTimeAsync(501);
      expect(storeMocks.values.get("windowGeometry")).toEqual(previous);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores saved window geometry and persists changes debounced", async () => {
    vi.useFakeTimers();
    try {
      storeMocks.values.set("windowGeometry", { width: 900, height: 700, x: 5, y: 6 });
      const stop = await restoreWindowGeometry();

      expect(windowMocks.setSize).toHaveBeenCalledWith(
        expect.objectContaining({ width: 900, height: 700 }),
      );
      expect(windowMocks.setPosition).toHaveBeenCalledWith(
        expect.objectContaining({ x: 5, y: 6 }),
      );
      expect(windowMocks.resized).not.toBeNull();
      expect(windowMocks.moved).not.toBeNull();

      windowMocks.resized!();
      windowMocks.moved!();
      storeMocks.values.delete("windowGeometry");
      await vi.advanceTimersByTimeAsync(499);
      expect(storeMocks.values.has("windowGeometry")).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(storeMocks.values.get("windowGeometry")).toEqual({
        width: 1280,
        height: 800,
        x: 10,
        y: 20,
      });

      stop();
      expect(windowMocks.unlisten).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the persisted position when it is off every connected display", async () => {
    storeMocks.values.set("windowGeometry", { width: 900, height: 700, x: 5000, y: 4000 });
    const stop = await restoreWindowGeometry();

    expect(windowMocks.setSize).toHaveBeenCalledWith(
      expect.objectContaining({ width: 900, height: 700 }),
    );
    expect(windowMocks.setPosition).not.toHaveBeenCalled();
    stop();
  });

  it("applies the persisted position when it lands on a connected display", async () => {
    windowMocks.monitors = [
      { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1080 } },
      { position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
    ];
    storeMocks.values.set("windowGeometry", { width: 900, height: 700, x: -100, y: 50 });
    const stop = await restoreWindowGeometry();

    expect(windowMocks.setPosition).toHaveBeenCalledWith(
      expect.objectContaining({ x: -100, y: 50 }),
    );
    stop();
  });
});

describe("tauri document port translation", () => {
  beforeEach(() => vi.resetAllMocks());

  const settings = {
    endpoint: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    targetLanguage: "中文",
    concurrency: 10,
  };

  it("invokes translate_segments with camel case settings and a key slot instead of a key", async () => {
    invoke.mockResolvedValue(["Ｈｅｌｌｏ", "Ｗｏｒｌｄ"]);
    const result = await createTauriDocumentPort().translateSegments(settings, ["Hello", "World"]);
    expect(invoke).toHaveBeenCalledWith("translate_segments", {
      settings: {
        endpoint: "https://api.openai.com/v1",
        // No provider preset matches, so the key slot is "custom".
        keySlot: "custom",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
      },
      segments: ["Hello", "World"],
    });
    expect(result).toEqual(["Ｈｅｌｌｏ", "Ｗｏｒｌｄ"]);
  });

  it("addresses the matched preset's slot when the settings match one", async () => {
    const preset = TRANSLATION_PRESETS[0];
    invoke.mockResolvedValue(["Ｈｅｌｌｏ"]);
    await createTauriDocumentPort().translateSegments(
      { ...settings, endpoint: preset.endpoint, model: preset.model },
      ["Hello"],
    );
    expect(invoke).toHaveBeenCalledWith(
      "translate_segments",
      expect.objectContaining({
        settings: expect.objectContaining({ keySlot: preset.id }),
      }),
    );
  });

  it("maps structured translate_segments failures", async () => {
    invoke.mockRejectedValue({ code: "io", message: "translation failed" });
    await expect(
      createTauriDocumentPort().translateSegments(settings, ["Hello"]),
    ).rejects.toMatchObject({ code: "io", message: "translation failed" });
  });

  it("maps non-structured failures to io DocumentPortError", async () => {
    invoke.mockRejectedValue(new Error("boom"));
    await expect(
      createTauriDocumentPort().translateSegments(settings, ["Hello"]),
    ).rejects.toMatchObject({ code: "io", message: "boom" });
  });

  it("invokes list_translation_models with a camel case key slot", async () => {
    invoke.mockResolvedValue(["gpt-4o", "gpt-4o-mini"]);
    const result = await createTauriDocumentPort().listTranslationModels(
      "https://api.openai.com/v1",
      "glm",
    );
    expect(invoke).toHaveBeenCalledWith("list_translation_models", {
      endpoint: "https://api.openai.com/v1",
      keySlot: "glm",
    });
    expect(result).toEqual(["gpt-4o", "gpt-4o-mini"]);
  });

  it("maps structured list_translation_models failures", async () => {
    invoke.mockRejectedValue({ code: "io", message: "listing failed" });
    await expect(
      createTauriDocumentPort().listTranslationModels(
        "https://api.openai.com/v1",
        "custom",
      ),
    ).rejects.toMatchObject({ code: "io", message: "listing failed" });
  });

  it("stores, deletes and reports keys through the credential-store commands", async () => {
    const port = createTauriDocumentPort();
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    await port.storeTranslationKey("glm", "sk-secret");
    expect(invoke).toHaveBeenNthCalledWith(1, "store_translation_key", {
      slot: "glm",
      key: "sk-secret",
    });
    await port.deleteTranslationKey("glm");
    expect(invoke).toHaveBeenNthCalledWith(2, "delete_translation_key", {
      slot: "glm",
    });

    invoke.mockResolvedValueOnce(true);
    await expect(port.hasTranslationKey("glm")).resolves.toBe(true);
    expect(invoke).toHaveBeenNthCalledWith(3, "has_translation_key", {
      slot: "glm",
    });
    invoke.mockResolvedValueOnce(false);
    await expect(port.hasTranslationKey("custom")).resolves.toBe(false);
  });

  it("maps credential-store command failures to DocumentPortError", async () => {
    const port = createTauriDocumentPort();
    invoke.mockRejectedValue({ code: "io", message: "keychain locked" });
    await expect(port.storeTranslationKey("glm", "k")).rejects.toMatchObject({
      code: "io",
      message: "keychain locked",
    });
    await expect(port.deleteTranslationKey("glm")).rejects.toMatchObject({
      code: "io",
    });
    await expect(port.hasTranslationKey("glm")).rejects.toMatchObject({
      code: "io",
    });
  });

  it("reports the protection level, treating anything but system as the file fallback", async () => {
    const port = createTauriDocumentPort();
    invoke.mockResolvedValueOnce("system");
    await expect(port.translationKeyProtection()).resolves.toBe("system");
    expect(invoke).toHaveBeenCalledWith("translation_key_protection");
    invoke.mockResolvedValueOnce("file");
    await expect(port.translationKeyProtection()).resolves.toBe("file");
    // An unrecognized answer never claims the strong level.
    invoke.mockResolvedValueOnce("something-else");
    await expect(port.translationKeyProtection()).resolves.toBe("file");
  });

  it("accepts stream previews only while a single request is live", async () => {
    let finish!: (value: string[]) => void;
    invoke.mockReturnValueOnce(new Promise<string[]>((resolve) => { finish = resolve; }));
    const onPreview = vi.fn();
    const running = createTauriDocumentPort().translateSegments(settings, ["hello"], { onPreview });
    const channel = invoke.mock.calls[0][1].onPreview;
    expect(channel).toBeDefined();
    channel.onmessage("你");
    finish(["你好"]);
    await expect(running).resolves.toEqual(["你好"]);
    channel.onmessage("stale");
    expect(onPreview.mock.calls).toEqual([["你"]]);
  });

  it("forwards runId, aborts immediately on signal, and invokes cancel_translation", async () => {
    const port = createTauriDocumentPort();
    invoke.mockImplementation((command: string) => {
      if (command === "translate_segments") {
        return new Promise(() => {});
      }
      return Promise.resolve(undefined);
    });
    const controller = new AbortController();
    const running = port.translateSegments(settings, ["Hello"], {
      signal: controller.signal,
      runId: "run-42",
    });
    expect(invoke).toHaveBeenCalledWith("translate_segments", {
      settings: {
        endpoint: "https://api.openai.com/v1",
        keySlot: "custom",
        model: "gpt-4o-mini",
        targetLanguage: "中文",
      },
      segments: ["Hello"],
      runId: "run-42",
    });

    controller.abort();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).toHaveBeenCalledWith("cancel_translation", { runId: "run-42" });

    // Pre-aborted signal rejects without invoking backend.
    invoke.mockClear();
    await expect(
      port.translateSegments(settings, ["Hello"], { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).not.toHaveBeenCalled();

    // Explicit cancelTranslation delegates to cancel_translation and swallows errors.
    invoke.mockRejectedValueOnce(new Error("ignored"));
    await expect(port.cancelTranslation?.("run-99")).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("cancel_translation", { runId: "run-99" });
  });
});

describe("assistant transport", () => {
  beforeEach(() => vi.resetAllMocks());
  it("serializes private chat snapshots, flushes on exit and never exposes native resume IDs", async () => {
    const port = createTauriDocumentPort();
    let finish!: () => void;
    invoke.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(undefined);
    const chats = [{ id: "c1", provider: "kimi" as const, turns: [] }];
    const first = port.saveAssistantHistory(chats);
    const second = port.saveAssistantHistory([]);
    const flushed = vi.fn();
    const end = port.flushSession().then(flushed);
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("save_assistant_history", { chats });
    expect(flushed).not.toHaveBeenCalled();
    finish();
    await Promise.all([first, second, end]);
    expect(invoke).toHaveBeenLastCalledWith("save_assistant_history", { chats: [] });
    invoke.mockResolvedValueOnce(chats);
    expect(await port.loadAssistantHistory()).toEqual(chats);
    expect(invoke).toHaveBeenLastCalledWith("load_assistant_history");
    await port.releaseAssistant("c1");
    expect(invoke).toHaveBeenLastCalledWith("release_assistant", { conversationId: "c1" });
  });

  it("waits for the last durable transcript before a possible recovery, and never sends after cancellation", async () => {
    const port = createTauriDocumentPort();
    let finish!: () => void;
    invoke.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue("answer");
    const writing = port.saveAssistantHistory([]);
    await Promise.resolve();
    const abort = new AbortController();
    const request = { conversationId: "old", provider: "codex" as const, prompt: "go", signal: abort.signal, onDelta() {} };
    const running = port.runAssistant(request);
    expect(invoke).toHaveBeenCalledTimes(1);
    abort.abort();
    finish();
    await writing;
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockRejectedValueOnce("storage");
    await expect(port.saveAssistantHistory([])).rejects.toBe("storage");
    const next = { ...request, signal: new AbortController().signal };
    await expect(port.runAssistant(next)).rejects.toBe("storage");
    expect(invoke).toHaveBeenCalledTimes(2);
    await port.saveAssistantHistory([]);
    await expect(port.runAssistant(next)).resolves.toBe("answer");
  });

  it("waits for a pending conversation deletion before relaunch", async () => {
    const port = createTauriDocumentPort();
    let finish!: () => void;
    invoke.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const removing = port.releaseAssistant("old");
    expect(invoke).toHaveBeenCalledWith("release_assistant", { conversationId: "old" });
    const flushed = vi.fn();
    const end = port.flushSession().then(flushed);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(flushed).not.toHaveBeenCalled();
    finish();
    await Promise.all([removing, end]);
    expect(flushed).toHaveBeenCalledTimes(1);
  });

  it("keeps the recovery notice even if the final reply beats IPC events", async () => {
    invoke.mockResolvedValueOnce({ text: "answer", restored: true });
    const onRestored = vi.fn();
    const request = { conversationId: "old", provider: "codex" as const, prompt: "go",
      signal: new AbortController().signal, onDelta() {}, onRestored };
    await expect(createTauriDocumentPort().runAssistant(request)).resolves.toBe("answer");
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it("lists skill metadata for one provider and passes only selected IDs to a turn", async () => {
    const port = createTauriDocumentPort();
    const list = [{ id: "id-a", name: "review", description: "Review", global: false }];
    invoke.mockResolvedValueOnce(list).mockResolvedValueOnce("ok");
    await expect(port.listAssistantSkills("kimi")).resolves.toEqual(list);
    expect(invoke).toHaveBeenCalledWith("assistant_skills", { provider: "kimi" });
    await port.runAssistant({
      conversationId: "opus-42", provider: "kimi", skillIds: ["id-a"], prompt: "hello", signal: new AbortController().signal, onDelta() {},
    });
    expect(invoke).toHaveBeenLastCalledWith("run_assistant", {
      conversationId: "opus-42", provider: "kimi", skillIds: ["id-a"], prompt: "hello", runId: expect.any(String), onDelta: expect.anything(),
    });
  });
  it("keeps context out of text, reconciles the final counts, and ignores stale packets", async () => {
    let finish!: (data: unknown) => void;
    invoke.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const onUsage = vi.fn();
    const onDelta = vi.fn();
    const result = createTauriDocumentPort().runAssistant({
      conversationId: "opus-42", provider: "codex", prompt: "question", signal: new AbortController().signal, onDelta, onUsage,
    });
    const { onDelta: channel } = invoke.mock.calls[0][1];
    channel.onmessage({ usedTokens: -1, contextWindow: 500 });
    channel.onmessage({ usedTokens: 10, contextWindow: 1000, private: "never forward" });
    channel.onmessage("answer");
    finish({ text: "answer", usage: { usedTokens: 23, contextWindow: 1000 } });
    await expect(result).resolves.toBe("answer");
    channel.onmessage({ usedTokens: 99, contextWindow: 1000 });
    expect(onDelta.mock.calls).toEqual([["answer"]]);
    expect(onUsage.mock.calls).toEqual([[{ usedTokens: 10, contextWindow: 1000 }], [{ usedTokens: 23, contextWindow: 1000 }]]);
  });
  it("runs only on demand, stops a pending request and ignores stale chunks", async () => {
    const port = createTauriDocumentPort();
    expect(invoke).not.toHaveBeenCalled();
    const abort = new AbortController();
    const onDelta = vi.fn();
    let finish!: (answer: string) => void;
    invoke.mockReturnValueOnce(new Promise<string>(res => { finish = res; })).mockResolvedValue(undefined);
    const result = port.runAssistant({ conversationId: "opus-42", provider: "kimi", prompt: "hi", onDelta, signal: abort.signal });
    const [command, payload] = invoke.mock.calls[0];
    expect(command).toBe("run_assistant");
    expect(Object.keys(payload).sort()).toEqual(["conversationId", "onDelta", "prompt", "provider", "runId"]);
    payload.onDelta.onmessage("first");
    abort.abort();
    payload.onDelta.onmessage("late");
    finish("obsolete");
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).toHaveBeenLastCalledWith("cancel_assistant", { runId: payload.runId });
    expect(onDelta.mock.calls).toEqual([["first"]]);
  });

  it("does not start an aborted request", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(createTauriDocumentPort().runAssistant({
      conversationId: "opus-42", provider: "claude", prompt: "test", signal: stop.signal, onDelta() {},
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("side chat model transport", () => {
  beforeEach(() => vi.resetAllMocks());
  it("passes explicit Fast and Standard choices only to Codex", async () => {
    const port = createTauriDocumentPort();
    invoke.mockResolvedValue("answer");
    const request = {
      conversationId: "opus-42", model: "gpt-one", effort: "medium", prompt: "hello",
      signal: new AbortController().signal, onDelta() {},
    };
    for (const fast of [true, false]) {
      await port.runAssistant({ ...request, provider: "codex", fast });
      expect(invoke.mock.calls.at(-1)![1].selection).toEqual({ model: "gpt-one", effort: "medium", fast });
    }
    for (const provider of ["claude", "antigravity", "kimi", "gemini", "opencode"] as const) {
      await port.runAssistant({ ...request, provider, fast: true });
      expect(invoke.mock.calls.at(-1)![1].selection).toEqual({ model: "gpt-one", effort: "medium" });
    }
  });

  it("keeps discovery independent of note data and sends an explicit selection on the next turn", async () => {
    const port = createTauriDocumentPort();
    invoke.mockResolvedValueOnce({ currentModel:"pro", models:[] }).mockResolvedValueOnce("answer");
    const signal = new AbortController().signal;
    await port.listAssistantModels({ provider: "kimi", model:"pro", signal });
    expect(invoke).toHaveBeenCalledWith("assistant_models", { provider:"kimi", model:"pro", runId: expect.any(String) });
    await port.runAssistant({ conversationId: "opus-42", provider: "kimi", model:"pro", effort:"high", prompt:"hello", signal, onDelta() {} });
    expect(invoke.mock.calls[1][1]).toMatchObject({ provider:"kimi", selection:{model:"pro",effort:"high"}, prompt:"hello" });
  });

  it("drops the obsolete catalog and cancels the same native process on provider switch", async () => {
    const stop = new AbortController();
    let finish!: () => void;
    invoke.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValueOnce(undefined);
    const request = createTauriDocumentPort().listAssistantModels({ provider:"codex", signal:stop.signal });
    stop.abort();
    finish();
    await expect(request).rejects.toMatchObject({ name:"AbortError" });
    expect(invoke).toHaveBeenLastCalledWith("cancel_assistant", { runId: invoke.mock.calls[0][1].runId });
  });
});
