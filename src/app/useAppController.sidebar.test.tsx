import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import {
  DEFAULT_SIDEBAR_PREFERENCES,
  normalizeSidebarPreferences,
  normalizeWorkspaceFolders,
  type OpenedFile,
  type PersistedSession,
} from "../document/types";
import type { Bookmark } from "../workspace/bookmarks";
import { useAppController } from "./useAppController";

const session: PersistedSession = {
  recent: [], openPaths: [], activePath: null, workspacePath: null,
};
const note = "/project/notes/a.md";
const neighbor = "/project/notes2/b.md";
const bookmarks: readonly Bookmark[] = [
  { id: "a", kind: "file", root: "/project", value: note, title: "A" },
  { id: "b", kind: "file", root: "/project", value: neighbor },
  { id: "notes", kind: "folder", root: "/project", value: "/project/notes" },
  { id: "query", kind: "search", root: "/project", value: note },
];

function createPort(saved?: PersistedSession) {
  const paths = [note, neighbor, ...Array.from({ length: 11 }, (_, i) => `/other/${i}.md`)];
  return new MemoryDocumentPort(
    new Map<string, OpenedFile>(paths.map((path) => [path, {
      path, text: "saved", hasUtf8Bom: true, newline: "cr_lf", version: "v1", modifiedUnixMs: 1,
    }])),
    { session: saved, workspace: { path: "/project", title: "project" } },
  );
}

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

describe("sidebar session fields", () => {
  it("validates absolute workspace roots and deduplicates canonical aliases in order", () => {
    expect(normalizeWorkspaceFolders(null)).toEqual([]);
    expect(normalizeWorkspaceFolders([
      3, null, { path: "/project" }, " ", "../relative", "/notes/../outside", "/x\0y",
      "/notes", "/notes/", "D:\\Work", "d:/work", "/folder.md", "/",
    ])).toEqual(["/notes", "D:\\Work", "/folder.md", "/"]);
  });

  it("preserves each supported sort and false, omitting invalid or absent preferences", () => {
    for (const sort of [
      "nameAsc", "nameDesc", "modifiedDesc", "modifiedAsc", "createdDesc", "createdAsc",
    ]) {
      expect(normalizeSidebarPreferences({ sort, autoReveal: false })).toStrictEqual({
        ...DEFAULT_SIDEBAR_PREFERENCES, sort, autoReveal: false,
      });
    }
    expect(normalizeSidebarPreferences({ sort: "other", autoReveal: 1 }))
      .toStrictEqual(DEFAULT_SIDEBAR_PREFERENCES);
    expect(normalizeSidebarPreferences({})).toStrictEqual(DEFAULT_SIDEBAR_PREFERENCES);
  });

  it("leaves old sessions unchanged until bookmarks or explorer settings are set", async () => {
    const port = createPort(session);
    const first = renderHook(() => useAppController(port));
    await waitFor(() => expect(port.session?.sidebar).toBeDefined());
    expect(port.session).not.toHaveProperty("bookmarks");
    expect(port.session).not.toHaveProperty("workspaceFolders");
    const sidebar = { ...DEFAULT_SIDEBAR_PREFERENCES, sort: "createdDesc" as const, autoReveal: false };
    act(() => {
      first.result.current.setBookmarks(() => bookmarks);
      first.result.current.setSidebarPreferences(sidebar);
    });
    expect(port.session).toMatchObject({ sidebar, bookmarks });
    first.unmount();

    const second = renderHook(() => useAppController(port));
    await waitFor(() => expect(second.result.current.bookmarks).toEqual(bookmarks));
    expect(second.result.current.sidebarPreferences).toEqual(sidebar);
    act(() => second.result.current.setBookmarks([]));
    expect(port.session?.bookmarks ?? []).toEqual([]);
    second.unmount();
  });
});

describe("workspace folder history", () => {
  it("keeps persisted folders and bookmarks intact when loading the session fails", async () => {
    const saved = { ...session, workspaceFolders: ["/project"], bookmarks };
    const port = createPort(saved);
    vi.spyOn(port, "loadSession").mockRejectedValueOnce(new Error("Temporary store failure"));
    const hook = renderHook(() => useAppController(port));
    await act(async () => {});
    expect(port.session).toEqual(saved);
    act(() => hook.result.current.setSidebarPreferences(prev => ({ ...prev, sort: "nameDesc" })));
    await act(async () => { await hook.result.current.openWorkspacePath("/other"); });
    expect(port.session).toEqual(saved);
    hook.unmount();
  });

  it("does not save a partial migration while the current workspace is still opening", async () => {
    const saved: PersistedSession = {
      ...session, workspacePath: "/project", recent: [{ kind: "folder", path: "/other" }],
    };
    const port = createPort(saved);
    const pause = gate();
    const open = port.openWorkspacePath.bind(port);
    const request = vi.spyOn(port, "openWorkspacePath").mockImplementationOnce(async (path) => {
      await pause.ready;
      return open(path);
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(request).toHaveBeenCalledWith("/project"));
    expect(port.session).toEqual(saved);
    await act(async () => { pause.release(); });
    expect(port.session?.workspaceFolders).toEqual(["/project", "/other"]);
    hook.unmount();
  });

  it("migrates only folder recents and keeps them when files fill the recent list", async () => {
    const port = createPort({
      ...session,
      recent: [
        { path: note, kind: "file" },
        { path: "/other", kind: "folder" },
        { path: "/project", kind: "folder" },
        { path: "/project/", kind: "folder" },
      ],
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(hook.result.current.workspaceFolders).toEqual(["/other", "/project"]));
    await act(() => hook.result.current.openRecent({ path: "/project/", kind: "folder" }));
    await act(async () => {
      for (let i = 0; i < 11; i++) await hook.result.current.openPath(`/other/${i}.md`);
    });
    expect(hook.result.current.recent).toHaveLength(10);
    expect(hook.result.current.recent.every((entry) => entry.kind === "file")).toBe(true);
    expect(port.session?.workspaceFolders).toEqual(["/project", "/other"]);
    hook.unmount();
  });

  it("forgets only the folder entry and keeps it forgotten across a workspace restore", async () => {
    const port = createPort({ ...session, bookmarks });
    const first = renderHook(() => useAppController(port));
    await act(() => first.result.current.openWorkspace());
    await act(async () => { await first.result.current.openPath(note); });
    const id = first.result.current.state.activeId!;
    act(() => {
      first.result.current.changeText(id, "local");
      first.result.current.forgetWorkspace("/project/");
    });
    expect(first.result.current.state.tabs[0]).toMatchObject({ id, text: "local", status: "dirty" });
    expect(port.session).toMatchObject({
      workspaceFolders: [], workspacePath: "/project", bookmarks,
      recent: [{ kind: "file", path: note }],
    });
    await expect(port.openPath(note)).resolves.toMatchObject({ text: "saved" });
    await expect(port.listReferenceFiles("/project")).resolves.toBeDefined();
    first.unmount();

    const second = renderHook(() => useAppController(port));
    await waitFor(() => expect(second.result.current.workspace?.path).toBe("/project"));
    expect(second.result.current.workspaceFolders).toEqual([]);
    expect(second.result.current.recent).toEqual([{ kind: "file", path: note }]);
    await act(() => second.result.current.openWorkspace());
    expect(second.result.current.workspaceFolders).toEqual(["/project"]);
    second.unmount();
  });

  it("merges explicit opens and new bookmarks made during a slow session load", async () => {
    const port = createPort({ ...session, workspaceFolders: ["/other"], bookmarks });
    const pause = gate();
    const loadSession = port.loadSession.bind(port);
    vi.spyOn(port, "loadSession").mockImplementationOnce(async () => {
      await pause.ready;
      return loadSession();
    });
    const hook = renderHook(() => useAppController(port));
    const added: Bookmark = { id: "new", root: null, kind: "file", value: "/other/0.md" };
    await act(() => hook.result.current.openWorkspace());
    act(() => hook.result.current.setBookmarks([added]));
    await act(async () => { pause.release(); });
    expect(port.session?.workspaceFolders).toEqual(["/project", "/other"]);
    expect(port.session?.bookmarks).toEqual([added, ...bookmarks]);
    hook.unmount();
  });

  it("keeps the latest folder selection and backend anchor when an older restore finishes", async () => {
    const port = createPort({ ...session, workspacePath: "/project" });
    const pause = gate();
    const open = port.openWorkspacePath.bind(port);
    const request = vi.spyOn(port, "openWorkspacePath").mockImplementationOnce(async (path) => {
      await pause.ready;
      return open(path);
    });
    const hook = renderHook(() => useAppController(port));
    await waitFor(() => expect(request).toHaveBeenCalledWith("/project"));
    await act(() => hook.result.current.openRecent({ kind: "folder", path: "/other" }));
    await act(async () => { pause.release(); });
    expect(hook.result.current.workspace?.path).toBe("/other");
    expect(hook.result.current.workspaceFolders).toEqual(["/other"]);
    expect(port.session?.workspacePath).toBe("/other");
    expect(port.watchCalls).toEqual([
      { kind: "workspace", consumerId: "workspace:/other", root: "/other" },
    ]);
    await expect(port.listReferenceFiles("/other")).resolves.toBeDefined();
    hook.unmount();
  });

  it("keeps a closed workspace closed when a pending switch succeeds", async () => {
    const port = createPort();
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());
    const pause = gate();
    const open = port.openWorkspacePath.bind(port);
    vi.spyOn(port, "openWorkspacePath").mockImplementationOnce(async (path) => {
      await pause.ready;
      return open(path);
    });
    let switching!: Promise<void>;
    act(() => {
      switching = hook.result.current.openWorkspacePath("/other");
      hook.result.current.closeWorkspace();
    });
    await act(async () => {
      pause.release();
      await switching;
    });
    expect(hook.result.current.workspace).toBeNull();
    expect(hook.result.current.workspaceFolders).toEqual(["/project"]);
    await expect(port.listReferenceFiles("/other")).rejects.toMatchObject({ code: "permission_denied" });
    hook.unmount();
  });

  it("reopens the same workspace safely when its earlier close finishes late", async () => {
    const port = createPort();
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());
    const pause = gate();
    const close = port.closeWorkspace.bind(port);
    vi.spyOn(port, "closeWorkspace").mockImplementationOnce(async () => {
      await pause.ready;
      return close();
    });
    await act(async () => {
      hook.result.current.closeWorkspace();
      await hook.result.current.openRecent({ kind: "folder", path: "/project" });
    });
    await act(async () => { pause.release(); });
    expect(hook.result.current.workspace?.path).toBe("/project");
    expect(port.session?.workspacePath).toBe("/project");
    expect(port.session?.workspaceFolders).toEqual(["/project"]);
    expect(port.watchCalls.map((call) => call.kind)).toEqual(["workspace", "unwatch", "workspace"]);
    expect(port.scopeCalls.map((call) => call.kind)).toEqual(["workspace", "release", "workspace"]);
    await expect(port.listReferenceFiles("/project")).resolves.toBeDefined();
    hook.unmount();
  });

  it("releases a reopened root even when the previous scope acquisition failed late", async () => {
    const port = createPort();
    const pause = gate();
    vi.spyOn(port, "acquireWorkspaceScope").mockImplementationOnce(async () => {
      await pause.ready;
      throw new Error("Workspace changed");
    });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());
    await act(async () => {
      hook.result.current.closeWorkspace();
      await hook.result.current.openWorkspacePath("/project");
      pause.release();
    });
    expect(port.scopeCalls.at(-1)).toMatchObject({ kind: "workspace", root: "/project" });
    await act(async () => hook.result.current.closeWorkspace());
    expect(port.scopeCalls.at(-1)).toEqual({ kind: "release", consumerId: "workspace:/project" });
    expect(port.watchCalls.at(-1)).toEqual({ kind: "unwatch", consumerId: "workspace:/project" });
    hook.unmount();
  });

  it("retains an unavailable workspace and its bookmarks until explicitly forgotten", async () => {
    const port = createPort({ ...session, workspaceFolders: ["/offline"], bookmarks });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());
    await act(() => hook.result.current.openRecent({ kind: "folder", path: "/offline" }));
    expect(hook.result.current.error).toContain("/offline");
    expect(hook.result.current.workspace?.path).toBe("/project");
    expect(hook.result.current.workspaceFolders).toEqual(["/project", "/offline"]);
    expect(hook.result.current.bookmarks).toEqual(bookmarks);
    await expect(port.listReferenceFiles("/project")).resolves.toBeDefined();
    hook.unmount();
  });
});

describe("sidebar paths and open documents", () => {
  it("updates only path bookmarks on moves, even with a closed or dirty source", async () => {
    const port = createPort({ ...session, bookmarks });
    const hook = renderHook(() => useAppController(port));
    await act(async () => { await hook.result.current.openPath(note); });
    const id = hook.result.current.state.activeId!;
    act(() => {
      hook.result.current.changeText(id, "local");
      port.emitDiskEvent({ kind: "moved", from: note, to: "/project/notes/new.md" });
      port.emitDiskEvent({ kind: "moved", from: neighbor, to: "/project/other.md" });
      port.emitDiskEvent({ kind: "missing", path: "/project/other.md" });
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({ id, path: note, text: "local", status: "dirty" });
    expect(port.session?.bookmarks).toEqual([
      { ...bookmarks[0], value: "/project/notes/new.md" },
      { ...bookmarks[1], value: "/project/other.md" },
      bookmarks[2], bookmarks[3],
    ]);
    hook.unmount();
  });

  it("remaps a renamed directory and its open drafts, then removes just its trashed paths", async () => {
    const port = createPort({ ...session, workspaceFolders: ["/project/notes"], bookmarks });
    const hook = renderHook(() => useAppController(port));
    await act(() => hook.result.current.openWorkspace());
    await act(async () => { await hook.result.current.openPath(note); });
    const id = hook.result.current.state.activeId!;
    act(() => hook.result.current.changeText(id, "local"));
    const renamed = await port.renameEntry("/project", "notes", "new");
    await act(async () => hook.result.current.workspaceEntryMoved("/project/notes", renamed.path));
    const moved = "/project/new/a.md";
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      id, path: moved, text: "local", savedText: "saved", status: "dirty", hasUtf8Bom: true, newline: "cr_lf",
    });
    expect(port.scopeCalls.at(-1)).toEqual({ kind: "document", consumerId: id, path: moved });
    expect(port.watchCalls.at(-1)).toEqual({ kind: "document", consumerId: id, path: moved });
    expect(port.session?.workspaceFolders).toEqual(["/project", "/project/new"]);
    expect(port.session?.recent[0]).toEqual({ kind: "file", path: moved });
    expect(port.session?.bookmarks).toEqual([
      { ...bookmarks[0], value: moved }, bookmarks[1],
      { ...bookmarks[2], value: "/project/new" }, bookmarks[3],
    ]);
    await act(() => hook.result.current.renameDocument(id, "title"));
    expect(port.session?.bookmarks?.[0]).toEqual({ ...bookmarks[0], value: "/project/new/title.md" });
    await port.trashEntry("/project", "new");
    act(() => hook.result.current.workspaceEntryTrashed(renamed.path));
    expect(port.session?.bookmarks).toEqual([bookmarks[1], bookmarks[3]]);
    expect(port.session?.workspaceFolders).toEqual(["/project"]);
    expect(port.session?.recent).toEqual([{ kind: "folder", path: "/project" }]);
    expect(hook.result.current.state.tabs[0]).toMatchObject({ id, text: "local", status: "dirty" });
    expect(port.writes).toHaveLength(0);
    hook.unmount();
  });

  it("does not retarget a changed tab when the original rename completes late", async () => {
    const port = createPort({ ...session, bookmarks });
    const hook = renderHook(() => useAppController(port));
    await act(async () => { await hook.result.current.openPath(note); });
    const id = hook.result.current.state.activeId!;
    const pause = gate();
    vi.spyOn(port, "renameDocument").mockImplementationOnce(async () => {
      await pause.ready;
      return "/project/renamed.md";
    });
    let renaming!: Promise<void>;
    act(() => {
      renaming = hook.result.current.renameDocument(id, "renamed");
      port.emitDiskEvent({ kind: "moved", from: note, to: "/project/newer.md" });
      hook.result.current.changeText(id, "newer edit");
    });
    await act(async () => {
      pause.release();
      await renaming;
    });
    expect(hook.result.current.state.tabs[0]).toMatchObject({
      id, path: "/project/newer.md", text: "newer edit", status: "dirty",
    });
    expect(port.session?.bookmarks?.[0].value).toBe("/project/newer.md");
    expect(port.watchCalls.at(-1)).toMatchObject({ kind: "document", path: "/project/newer.md" });
    hook.unmount();
  });
});
