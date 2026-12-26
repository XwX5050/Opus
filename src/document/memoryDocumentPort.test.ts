import { describe, expect, it } from "vitest";
import { MemoryDocumentPort } from "./memoryDocumentPort";
import type { OpenedFile } from "./types";

it("only lists relative paths under the active workspace and clears access on close", async () => {
  const paths = ["/notes/one.md", "/notes/dir/two.markdown", "/notes/.secret/a.md", "/notes/file.txt", "/notes2/one.md"];
  const port = new MemoryDocumentPort(new Map(paths.map(path => [path, {
    path, text: "body:" + path, hasUtf8Bom: false, newline: "lf", modifiedUnixMs: 0, version: "one",
  }])));
  await expect(port.listReferenceFiles("/notes")).rejects.toMatchObject({ code: "permission_denied" });
  await port.openWorkspacePath("/notes");
  expect(await port.listReferenceFiles("/notes")).toEqual({ paths: ["dir/two.markdown", "one.md"], truncated: false });
  expect(await port.readReference("/notes", "dir/two.markdown")).toBe("body:/notes/dir/two.markdown");
  for (const relative of ["../notes2/one.md", ".secret/a.md", "dir/../one.md", "file.txt", "/notes/one.md"]) {
    await expect(port.readReference("/notes", relative)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(port.readReference("/notes", relative, { preview: true })).rejects.toMatchObject({ code: "permission_denied" });
  }
  await port.openWorkspacePath("/notes2");
  await expect(port.readReference("/notes", "one.md")).rejects.toMatchObject({ code: "permission_denied" });
  await port.closeWorkspace();
  await expect(port.readReference("/notes2", "one.md")).rejects.toMatchObject({ code: "permission_denied" });
  await expect(port.readReference("/notes2", "one.md", { preview: true })).rejects.toMatchObject({ code: "permission_denied" });
});

it("limits previews to 8 KiB including a BOM without splitting UTF-8 or shortening full references", async () => {
  const prefix = "文".repeat(2729); // 8187 bytes, leaving two bytes after the BOM.
  const full = prefix + "📘后续";
  const path = "/notes/book.md";
  const port = new MemoryDocumentPort(new Map([[path, {
    path, text: full, hasUtf8Bom: true, newline: "lf", modifiedUnixMs: 0, version: "one",
  }]]));
  await port.openWorkspacePath("/notes");
  expect(await port.readReference("/notes", "book.md", { preview: true })).toBe(prefix);
  expect(await port.readReference("/notes", "book.md")).toBe(full);
});

describe("MemoryDocumentPort clipboard images and asset scopes", () => {
  it("records clipboard image saves with copied bytes and returns the configured path", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      clipboardImagePath: "assets/pasted.png",
    });
    const bytes = new Uint8Array([1, 2, 3]);
    const result = await port.saveClipboardImage({
      bytes,
      mimeType: "image/png",
      documentPath: "/notes/a.md",
    });
    expect(result).toBe("assets/pasted.png");
    expect(port.clipboardImageSaves).toHaveLength(1);
    expect(port.clipboardImageSaves[0]).toMatchObject({
      mimeType: "image/png",
      documentPath: "/notes/a.md",
    });
    bytes[0] = 99;
    expect([...port.clipboardImageSaves[0].bytes]).toEqual([1, 2, 3]);
  });

  it("defaults the clipboard image result to cancel and clones the recorded input", async () => {
    const port = new MemoryDocumentPort(new Map());
    await expect(
      port.saveClipboardImage({
        bytes: new Uint8Array([7]),
        mimeType: "image/jpeg",
        documentPath: null,
      }),
    ).resolves.toBeNull();
    const recorded = port.clipboardImageSaves[0];
    recorded.bytes[0] = 1;
    expect(port.clipboardImageSaves[0].bytes[0]).toBe(7);
  });

  it("records scope acquire and release calls in order", async () => {
    const port = new MemoryDocumentPort(new Map());
    await port.acquireDocumentScope("tab-1", "/notes/a.md");
    await port.acquireDocumentScope("tab-2", "/notes/b.md");
    await port.acquireWorkspaceScope("ws-1", "/notes");
    await port.releaseAssetScope("tab-1");
    expect(port.scopeCalls).toEqual([
      { kind: "document", consumerId: "tab-1", path: "/notes/a.md" },
      { kind: "document", consumerId: "tab-2", path: "/notes/b.md" },
      { kind: "workspace", consumerId: "ws-1", root: "/notes" },
      { kind: "release", consumerId: "tab-1" },
    ]);
  });
});

describe("MemoryDocumentPort disk watching and recovery drafts", () => {
  it("records watch and unwatch calls in order", async () => {
    const port = new MemoryDocumentPort(new Map());
    await port.watchDocument("tab-1", "/notes/a.md");
    await port.watchWorkspace("ws-1", "/notes");
    await port.unwatch("tab-1");
    expect(port.watchCalls).toEqual([
      { kind: "document", consumerId: "tab-1", path: "/notes/a.md" },
      { kind: "workspace", consumerId: "ws-1", root: "/notes" },
      { kind: "unwatch", consumerId: "tab-1" },
    ]);
  });

  it("delivers scripted disk events until unsubscribed", async () => {
    const port = new MemoryDocumentPort(new Map());
    const seen: unknown[] = [];
    const stop = await port.subscribeToDiskEvents((event) => seen.push(event));
    port.emitDiskEvent({ kind: "changed", path: "/notes/a.md", modifiedUnixMs: 5, version: "v" });
    stop();
    port.emitDiskEvent({ kind: "missing", path: "/notes/a.md" });
    expect(seen).toEqual([
      { kind: "changed", path: "/notes/a.md", modifiedUnixMs: 5, version: "v" },
    ]);
  });

  it("round-trips drafts through write, list, read, and discard", async () => {
    const port = new MemoryDocumentPort(new Map());
    const draft = {
      draftId: "document-1",
      originalPath: "/notes/a.md",
      title: "a",
      text: "dirty",
      hasUtf8Bom: true,
      newline: "cr_lf" as const,
      savedTextHash: "h1",
      savedVersion: "v1",
    };
    const info = await port.writeDraft(draft);
    expect(info).toMatchObject({ draftId: "document-1", savedTextHash: "h1" });
    await expect(port.listDrafts()).resolves.toEqual([info]);
    await expect(port.readDraft("document-1")).resolves.toEqual(draft);
    await port.discardDraft("document-1");
    await expect(port.listDrafts()).resolves.toEqual([]);
    await expect(port.discardDraft("document-1")).rejects.toMatchObject({ code: "not_found" });
  });

  it("serves pre-seeded drafts as restart leftovers", async () => {
    const leftover = {
      draftId: "document-9",
      originalPath: null,
      title: "untitled",
      text: "unsaved",
      hasUtf8Bom: false,
      newline: "lf" as const,
      savedTextHash: "h9",
      savedVersion: null,
    };
    const port = new MemoryDocumentPort(new Map(), { drafts: [leftover] });
    await expect(port.readDraft("document-9")).resolves.toEqual(leftover);
    await expect(port.listDrafts()).resolves.toHaveLength(1);
    await expect(port.readDraft("ghost")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("MemoryDocumentPort session and close requests", () => {
  it("returns null before any session is saved and clones what it stores", async () => {
    const port = new MemoryDocumentPort(new Map());
    await expect(port.loadSession()).resolves.toBeNull();

    const session = {
      recent: [{ path: "/notes/a.md", kind: "file" as const }],
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      workspacePath: null,
      workspaceFolders: ["/drafts", "/notes"],
      bookmarks: [
        { id: "a", root: "/notes", kind: "group" as const, value: "Reading" },
        { id: "b", root: "/notes", kind: "file" as const, value: "/notes/a.md", parentId: "a" },
      ],
      sidebar: {
        collapsed: false, tabsSectionCollapsed: true, filesSectionCollapsed: false, width: 300,
        sort: "createdAsc" as const, autoReveal: false,
      },
      outline: { width: 336 },
      assistant: { width: 380, provider: "kimi" as const },
    };
    await port.saveSession(session);

    const loaded = await port.loadSession();
    expect(loaded).toEqual(session);
    expect(loaded).not.toBe(session);
    expect(loaded?.recent).not.toBe(session.recent);
    expect(loaded?.workspaceFolders).not.toBe(session.workspaceFolders);
    expect(loaded?.bookmarks).not.toBe(session.bookmarks);
    expect(loaded?.bookmarks?.[0]).not.toBe(session.bookmarks[0]);
    expect(loaded?.sidebar).not.toBe(session.sidebar);
    expect(loaded?.outline).not.toBe(session.outline);
    expect(loaded?.assistant).not.toBe(session.assistant);
  });

  it("serves a pre-seeded session as a restart leftover", async () => {
    const session = {
      recent: [
        { path: "/notes/a.md", kind: "file" as const },
        { path: "/notes", kind: "folder" as const },
      ],
      openPaths: ["/notes/a.md"],
      activePath: "/notes/a.md",
      workspacePath: "/notes",
    };
    const port = new MemoryDocumentPort(new Map(), { session });
    await expect(port.loadSession()).resolves.toEqual(session);
    expect(port.session).toEqual(session);
  });

  it("exposes the stored session through the session getter as a clone", async () => {
    const port = new MemoryDocumentPort(new Map());
    const session = {
      recent: [],
      openPaths: ["/notes/a.md"],
      activePath: null,
      workspacePath: null,
    };
    await port.saveSession(session);

    const stored = port.session;
    expect(stored).toEqual(session);
    expect(stored?.openPaths).not.toBe(session.openPaths);
  });

  it("clones translation settings when storing and loading a session", async () => {
    const port = new MemoryDocumentPort(new Map());
    const settings = {
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      targetLanguage: "中文",
      concurrency: 10,
    };
    const session = {
      recent: [],
      openPaths: [],
      activePath: null,
      workspacePath: null,
      translationSettings: settings,
    };
    await port.saveSession(session);

    const loaded = await port.loadSession();
    expect(loaded).toEqual(session);
    expect(loaded?.translationSettings).not.toBe(settings);
  });

  it("flushSession resolves immediately without discarding the stored session", async () => {
    const port = new MemoryDocumentPort(new Map());
    const session = {
      recent: [],
      openPaths: ["/notes/a.md"],
      activePath: null,
      workspacePath: null,
    };
    await port.saveSession(session);
    // saveSession stores synchronously, so the explicit flush is a no-op
    // that still resolves and never discards what was saved.
    await expect(port.flushSession()).resolves.toBeUndefined();
    await expect(port.loadSession()).resolves.toEqual(session);
  });

  it("runs close-requested handlers in order until unsubscribed", async () => {
    const port = new MemoryDocumentPort(new Map());
    const calls: string[] = [];
    const stopFirst = await port.onCloseRequested(() => {
      calls.push("first");
    });
    await port.onCloseRequested(async () => {
      await Promise.resolve();
      calls.push("second");
    });

    await port.emitCloseRequested();
    expect(calls).toEqual(["first", "second"]);

    stopFirst();
    await port.emitCloseRequested();
    expect(calls).toEqual(["first", "second", "second"]);
  });
});

describe("MemoryDocumentPort translation", () => {
  const settings = {
    endpoint: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    targetLanguage: "中文",
    concurrency: 10,
  };

  it("fake-translates every requested segment in order", async () => {
    const port = new MemoryDocumentPort(new Map());
    const result = await port.translateSegments(settings, ["Hello", "World"]);
    expect(result).toEqual(["Ｈｅｌｌｏ", "Ｗｏｒｌｄ"]);
    expect(port.translationCallCount).toBe(1);
    expect(port.translationRequestedSegments).toBe(2);
  });

  it("serves repeated batches from cache without counting new requests", async () => {
    const port = new MemoryDocumentPort(new Map());
    const first = await port.translateSegments(settings, ["Hello", "World"]);
    const second = await port.translateSegments(settings, ["Hello", "World"]);
    expect(first).toEqual(second);
    expect(port.translationCallCount).toBe(1);
    expect(port.translationRequestedSegments).toBe(2);
  });

  it("keeps cache entries distinct per model, target language, and text", async () => {
    const port = new MemoryDocumentPort(new Map());
    const chinese = await port.translateSegments(settings, ["Hello"]);
    const japanese = await port.translateSegments(
      { ...settings, targetLanguage: "日本語" },
      ["Hello"],
    );
    const otherModel = await port.translateSegments(
      { ...settings, model: "gpt-4o" },
      ["Hello"],
    );
    const otherText = await port.translateSegments(settings, ["World"]);
    expect(chinese).toEqual(["Ｈｅｌｌｏ"]);
    expect(japanese).toEqual(["Ｈｅｌｌｏ"]);
    expect(otherModel).toEqual(["Ｈｅｌｌｏ"]);
    expect(otherText).toEqual(["Ｗｏｒｌｄ"]);
    expect(port.translationCallCount).toBe(4);
    expect(port.translationRequestedSegments).toBe(4);
  });

  it("returns a clone so callers cannot mutate the cached result", async () => {
    const port = new MemoryDocumentPort(new Map());
    const first = await port.translateSegments(settings, ["Hello"]);
    first[0] = "mutated";
    const second = await port.translateSegments(settings, ["Hello"]);
    expect(second).toEqual(["Ｈｅｌｌｏ"]);
    expect(port.translationCallCount).toBe(1);
  });

  it("records listTranslationModels calls by key slot and serves the fixed model list", async () => {
    const port = new MemoryDocumentPort(new Map());
    const models = await port.listTranslationModels(
      "https://api.openai.com/v1",
      "custom",
    );
    // Deliberately unsorted so dialogs that sort by display are exercised.
    expect(models).toEqual(["gpt-4o-mini", "gpt-4o"]);
    expect(port.translationModelCalls).toEqual([
      { endpoint: "https://api.openai.com/v1", keySlot: "custom" },
    ]);
  });

  it("returns a clone of the model list so callers cannot mutate it", async () => {
    const port = new MemoryDocumentPort(new Map());
    const first = await port.listTranslationModels("https://api.openai.com/v1", "custom");
    first[0] = "mutated";
    const second = await port.listTranslationModels("https://api.openai.com/v1", "custom");
    expect(second).toEqual(["gpt-4o-mini", "gpt-4o"]);
    expect(port.translationModelCalls).toHaveLength(2);
  });

  it("stores, reports and deletes keys per slot", async () => {
    const port = new MemoryDocumentPort(new Map());
    expect(await port.hasTranslationKey("custom")).toBe(false);

    await port.storeTranslationKey("custom", "sk-a");
    await port.storeTranslationKey("glm", "sk-b");
    expect(await port.hasTranslationKey("custom")).toBe(true);
    expect(await port.hasTranslationKey("glm")).toBe(true);
    expect(await port.hasTranslationKey("deepseek")).toBe(false);
    expect(port.translationKeys).toEqual({ custom: "sk-a", glm: "sk-b" });

    await port.storeTranslationKey("custom", "sk-a2");
    expect(port.translationKeys.custom).toBe("sk-a2");

    await port.deleteTranslationKey("custom");
    expect(await port.hasTranslationKey("custom")).toBe(false);
    // Deleting a slot that holds nothing is a no-op, not an error.
    await port.deleteTranslationKey("custom");
    expect(port.translationKeys).toEqual({ glm: "sk-b" });
  });

  it("treats an emptied key as absent", async () => {
    const port = new MemoryDocumentPort(new Map());
    await port.storeTranslationKey("custom", "");
    expect(await port.hasTranslationKey("custom")).toBe(false);
  });

  it("pre-seeds slots from the fixture option", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { glm: "sk-glm" },
    });
    expect(await port.hasTranslationKey("glm")).toBe(true);
    expect(await port.hasTranslationKey("custom")).toBe(false);
  });

  it("reports system protection unless a fixture asks for the file fallback", async () => {
    expect(
      await new MemoryDocumentPort(new Map()).translationKeyProtection(),
    ).toBe("system");
    expect(
      await new MemoryDocumentPort(new Map(), {
        translationKeyProtection: "file",
      }).translationKeyProtection(),
    ).toBe("file");
  });
});

describe("MemoryDocumentPort workspace operations", () => {
  const openedFile = (path: string): OpenedFile => ({
    path,
    text: "saved",
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 100,
    version: "v1",
  });

  it("keeps empty descendants, saved files and timestamps across folder renames", async () => {
    const port = new MemoryDocumentPort(new Map(), { directories: ["/notes", "/notes/submarine"] });
    const sub = await port.createDirectory("/notes", "sub");
    expect(sub).toEqual({
      name: "sub", path: "/notes/sub", isDirectory: true,
      createdUnixMs: expect.any(Number), modifiedUnixMs: expect.any(Number),
    });
    const empty = await port.createDirectory("/notes", "sub/empty");
    const file = await port.createMarkdownFile("/notes", "sub/draft.md");
    const opened = await port.openPath(file.path);
    const saved = await port.write({
      requestId: "save", documentId: "doc", targetPath: file.path, pathPlatform: "macos",
      expectedVersion: opened.version, text: "saved", hasUtf8Bom: true, newline: "cr_lf",
    });
    const renamed = await port.renameEntry("/notes", "sub/draft.md", "final.md");
    expect(renamed.createdUnixMs).toBe(file.createdUnixMs);
    expect(renamed.modifiedUnixMs).toBe(saved.modifiedUnixMs);
    expect(renamed.modifiedUnixMs).toBeGreaterThan(file.modifiedUnixMs!);
    const [before] = await port.listDirectory("/notes", "");
    expect(before.modifiedUnixMs).toBeGreaterThan(sub.modifiedUnixMs!);
    const folder = await port.renameEntry("/notes", "sub", "Archive");
    expect(folder).toEqual({ ...before, path: "/notes/Archive", name: "Archive" });
    await expect(port.listDirectory("/notes", "Archive")).resolves.toEqual([
      { ...empty, path: "/notes/Archive/empty" },
      { ...renamed, path: "/notes/Archive/final.md" },
    ]);
    await expect(port.listDirectory("/notes", "Archive/empty")).resolves.toEqual([]);
    await expect(port.openPath("/notes/Archive/final.md")).resolves.toMatchObject({
      version: saved.version, text: "saved", hasUtf8Bom: true, newline: "cr_lf",
    });
    await expect(port.listDirectory("/notes", "sub")).rejects.toMatchObject({ code: "not_found" });
    await port.trashEntry("/notes", "Archive");
    await expect(port.openPath("/notes/Archive/final.md")).rejects.toMatchObject({ code: "not_found" });
    await expect(port.listDirectory("/notes", "Archive/empty")).rejects.toMatchObject({ code: "not_found" });
    await expect(port.listDirectory("/notes", "submarine")).resolves.toEqual([]);
  });

  it("requires a visible, unused child path under an existing workspace parent", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/sub/a.md", openedFile("/notes/sub/a.md")]]),
      { directories: ["/notes/.hidden", "/outside"] },
    );
    for (const relative of ["", ".", " ", "/absolute", "C:/drive", "a:b", ".hidden/sub", "sub/.hidden", "sub//x", "sub/", "x\\y", "a\nb"]) {
      await expect(port.createDirectory("/notes", relative)).rejects.toMatchObject({ code: "io" });
    }
    for (const relative of ["../outside/x", "sub/../../outside/x"]) {
      await expect(port.createDirectory("/notes", relative)).rejects.toMatchObject({ code: "permission_denied" });
      await expect(port.createMarkdownFile("/notes", relative + ".md")).rejects.toMatchObject({ code: "permission_denied" });
    }
    await expect(port.createDirectory("/notes", "sub/A.md")).rejects.toMatchObject({ code: "conflict" });
    await expect(port.createDirectory("/notes", "SUB")).rejects.toMatchObject({ code: "conflict" });
    await expect(port.createDirectory("/notes", "missing/x")).rejects.toMatchObject({ code: "not_found" });
    await expect(port.createDirectory("/notes", "sub/a.md/x")).rejects.toMatchObject({ code: "not_found" });
    await expect(port.createMarkdownFile("/notes", "sub/.hidden.md")).rejects.toMatchObject({ code: "io" });
    await expect(port.renameEntry("/notes", ".", "other")).rejects.toMatchObject({ code: "permission_denied" });
    await expect(port.trashEntry("/notes", "sub/..")).rejects.toMatchObject({ code: "permission_denied" });
    await expect(port.openPath("/notes/sub/a.md")).resolves.toEqual(openedFile("/notes/sub/a.md"));
    await expect(port.listDirectory("/outside", "")).resolves.toEqual([]);
  });

  it("refuses stale workspace mutations after switching or closing roots", async () => {
    const port = new MemoryDocumentPort(new Map(), { directories: ["/notes", "/drafts"] });
    await port.openWorkspacePath("/notes");
    const folder = await port.createDirectory("/notes", "empty");
    await port.openWorkspacePath("/drafts");
    const denied = { code: "permission_denied" };
    await expect(port.createDirectory("/notes", "other")).rejects.toMatchObject(denied);
    await expect(port.renameEntry("/notes", "empty", "other")).rejects.toMatchObject(denied);
    await expect(port.trashEntry("/notes", "empty")).rejects.toMatchObject(denied);
    await port.closeWorkspace();
    await expect(port.createDirectory("/drafts", "empty")).rejects.toMatchObject(denied);
    await port.openWorkspacePath("/notes");
    await expect(port.listDirectory("/notes", "")).resolves.toEqual([folder]);
  });

  it("resolves slash-separated Windows requests and preserves native paths during case-only renames", async () => {
    const root = "C:\\Notes";
    const port = new MemoryDocumentPort(new Map(), { directories: [root], pathPlatform: "windows" });
    await port.createDirectory(root, "work");
    await port.createDirectory(root, "work/sub");
    const note = await port.createMarkdownFile(root, "work/sub/one.md");
    expect(note.path).toBe("C:\\Notes\\work\\sub\\one.md");
    await expect(port.renameEntry(root, "work", "WORK")).resolves.toMatchObject({ path: "C:\\Notes\\WORK" });
    await expect(port.listDirectory(root, "WORK/sub")).resolves.toEqual([
      { ...note, path: "C:\\Notes\\WORK\\sub\\one.md" },
    ]);
    await expect(port.renameEntry(root, "WORK/sub", "a\\b")).rejects.toMatchObject({ code: "io" });
    await expect(port.createMarkdownFile(root, "D:bad.md")).rejects.toMatchObject({ code: "io" });
    await expect(port.trashEntry(root, "..\\outside")).rejects.toMatchObject({ code: "permission_denied" });
    await port.trashEntry(root, "WORK/sub/one.md");
    await expect(port.listDirectory(root, "WORK/sub")).resolves.toEqual([]);
  });

  it("moves descendants by component when the stored parent has a different Unicode spelling", async () => {
    const path = "/Cafe\u0301/草稿.md";
    const port = new MemoryDocumentPort(
      new Map([[path, { ...openedFile(path), createdUnixMs: 20 }]]),
      { directories: ["/Café"], pathPlatform: "macos" },
    );
    await port.openWorkspacePath("/");
    await port.renameEntry("/", "Café", "笔记");
    await expect(port.listDirectory("/", "笔记")).resolves.toEqual([
      { name: "草稿.md", path: "/笔记/草稿.md", isDirectory: false, createdUnixMs: 20, modifiedUnixMs: 100 },
    ]);
    await expect(port.openPath("/笔记/草稿.md")).resolves.toStrictEqual(openedFile("/笔记/草稿.md"));
    await expect(port.listReferenceFiles("/")).resolves.toEqual({ paths: ["笔记/草稿.md"], truncated: false });
  });

  it("refuses to rename a file onto an existing directory name", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { directories: ["/notes/sub.md"], pathPlatform: "linux" },
    );
    await expect(port.renameEntry("/notes", "a.md", "sub.md")).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("rejects renaming a file out of its Markdown extension", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { pathPlatform: "linux" },
    );
    await expect(port.renameEntry("/notes", "a.md", "a.txt")).rejects.toMatchObject({
      code: "io",
    });
  });

  it("treats renaming a file to its own name as a no-op success", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { pathPlatform: "linux" },
    );
    await expect(port.renameEntry("/notes", "a.md", "a.md")).resolves.toEqual({
      name: "a.md",
      path: "/notes/a.md",
      isDirectory: false,
      modifiedUnixMs: 100,
    });
    await expect(port.openPath("/notes/a.md")).resolves.toMatchObject({ text: "saved" });
  });

  it("treats renaming a directory to its own name as a no-op success", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      directories: ["/notes/sub"],
      pathPlatform: "linux",
    });
    await expect(port.renameEntry("/notes", "sub", "sub")).resolves.toEqual({
      name: "sub",
      path: "/notes/sub",
      isDirectory: true,
    });
  });

  it("renames a document in place and keeps its extension", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.markdown", openedFile("/notes/a.markdown")]]),
      { pathPlatform: "linux" },
    );
    await expect(port.renameDocument("/notes/a.markdown", "renamed")).resolves.toBe(
      "/notes/renamed.markdown",
    );
    await expect(port.openPath("/notes/renamed.markdown")).resolves.toMatchObject({
      path: "/notes/renamed.markdown",
      text: "saved",
    });
    await expect(port.openPath("/notes/a.markdown")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("rejects renaming a document onto an existing file or directory", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/a.md", openedFile("/notes/a.md")],
        ["/notes/b.md", openedFile("/notes/b.md")],
      ]),
      { directories: ["/notes/sub.md"], pathPlatform: "linux" },
    );
    await expect(port.renameDocument("/notes/a.md", "b")).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(port.renameDocument("/notes/a.md", "sub")).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("treats renaming a document to its own base name as a no-op success", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { pathPlatform: "linux" },
    );
    await expect(port.renameDocument("/notes/a.md", "a")).resolves.toBe("/notes/a.md");
    await expect(port.openPath("/notes/a.md")).resolves.toMatchObject({ text: "saved" });
  });

  it("rejects missing, non-Markdown, hidden, and separator-carrying document renames", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { pathPlatform: "linux" },
    );
    await expect(port.renameDocument("/notes/ghost.md", "x")).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(port.renameDocument("/notes/a.txt", "x")).rejects.toMatchObject({
      code: "io",
    });
    await expect(port.renameDocument("/notes/a.md", ".hidden")).rejects.toMatchObject({
      code: "io",
    });
    await expect(port.renameDocument("/notes/a.md", "nested/name")).rejects.toMatchObject({
      code: "io",
    });
    await expect(port.renameDocument("/notes/a.md", "")).rejects.toMatchObject({
      code: "io",
    });
    await expect(port.openPath("/notes/a.md")).resolves.toMatchObject({ text: "saved" });
  });

  it("refuses to create a Markdown file that collides with a directory", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      directories: ["/notes/new.md"],
      pathPlatform: "linux",
    });
    await expect(port.createMarkdownFile("/notes", "new.md")).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("filters hidden entries out of directory listings", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/notes/visible.md", openedFile("/notes/visible.md")],
        ["/notes/.hidden.md", openedFile("/notes/.hidden.md")],
        ["/notes/sub/inside.md", openedFile("/notes/sub/inside.md")],
      ]),
      { directories: ["/notes/.git", "/notes/sub"], pathPlatform: "linux" },
    );
    await expect(port.listDirectory("/notes", "")).resolves.toEqual([
      { name: "sub", path: "/notes/sub", isDirectory: true },
      { name: "visible.md", path: "/notes/visible.md", isDirectory: false, modifiedUnixMs: 100 },
    ]);
  });

  it("rejects trashing the workspace root with permission_denied", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      { workspace: { path: "/notes", title: "notes" }, pathPlatform: "linux" },
    );
    await expect(port.trashEntry("/notes", "")).rejects.toMatchObject({
      code: "permission_denied",
    });
    await expect(port.openPath("/notes/a.md")).resolves.toMatchObject({
      path: "/notes/a.md",
    });
  });

  it("keeps the files that opened and skips missing ones in chooseAndOpenFiles", async () => {
    const port = new MemoryDocumentPort(
      new Map([["/notes/a.md", openedFile("/notes/a.md")]]),
      {
        chosenPaths: ["/notes/a.md", "/notes/missing.md"],
        pathPlatform: "linux",
      },
    );
    await expect(port.chooseAndOpenFiles()).resolves.toEqual([
      expect.objectContaining({ path: "/notes/a.md" }),
    ]);
  });

  it("clones the workspace option instead of holding it by reference", async () => {
    const workspace = { path: "/notes", title: "notes" };
    const port = new MemoryDocumentPort(new Map(), { workspace });
    workspace.title = "mutated";
    const chosen = await port.chooseWorkspace();
    expect(chosen).toEqual({ path: "/notes", title: "notes" });
    Reflect.set(chosen!, "title", "mutated again");
    expect(await port.chooseWorkspace()).toEqual({
      path: "/notes",
      title: "notes",
    });
  });
});


describe("MemoryDocumentPort workspace search", () => {
  const opened = (path: string, text: string): OpenedFile => ({
    path,
    text,
    hasUtf8Bom: false,
    newline: "lf",
    modifiedUnixMs: 1,
    version: `version-${path}`,
  });

  it("searches saved Markdown lines without escaping the workspace", async () => {
    const port = new MemoryDocumentPort(
      new Map([
        ["/ws/a.md", opened("/ws/a.md", "Nothing\nHello 世界\nhello again")],
        ["/ws/.hidden.md", opened("/ws/.hidden.md", "hello hidden")],
        ["/ws/raw.txt", opened("/ws/raw.txt", "hello text")],
        ["/outside/b.md", opened("/outside/b.md", "hello outside")],
      ]),
      { workspace: { path: "/ws", title: "ws" } },
    );

    const result = await port.searchWorkspace("/ws", " HELLO ");

    expect(result.truncated).toBe(false);
    expect(result.matches.map((match) => ({
      path: match.path,
      line: match.line,
      column: match.column,
      matchLength: match.matchLength,
    }))).toEqual([
      { path: "/ws/a.md", line: 2, column: 0, matchLength: 5 },
      { path: "/ws/a.md", line: 3, column: 0, matchLength: 5 },
    ]);
    await expect(port.searchWorkspace("/ws", "  ")).resolves.toEqual({
      matches: [],
      truncated: false,
    });
  });

  it("bounds long previews and keeps source columns across emoji and expanded lowercase", async () => {
    const text = "İ🌿Hello İHELLO\n" + "x".repeat(65_536) + "🌿Hello".repeat(200);
    const port = new MemoryDocumentPort(new Map([["/ws/long.md", opened("/ws/long.md", text)]]));
    const { matches } = await port.searchWorkspace("/ws", "hello");
    expect(matches).toHaveLength(200);
    expect(matches[0].column).toBe(2);
    expect(matches[1].column).toBe(9);
    expect(matches[2].column).toBe(65_537);
    expect(matches[199].column).toBe(65_537 + 197 * 6);
    expect(matches[2].text.length).toBeLessThan(200);
    expect(matches[2].text.startsWith("…")).toBe(true);
    const dotted = await port.searchWorkspace("/ws", "İ");
    expect(dotted.matches[0].matchLength).toBe(1);
    expect(dotted.matches[1].column).toBe(8);
  });

  it("caps result counts and reports truncation", async () => {
    const port = new MemoryDocumentPort(new Map([
      ["/ws/many.md", opened("/ws/many.md", "needle\n".repeat(201))],
    ]));
    const result = await port.searchWorkspace("/ws", "needle");
    expect(result.matches).toHaveLength(200);
    expect(result.truncated).toBe(true);
  });
});
