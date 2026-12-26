import { describe, expect, it } from "vitest";
import type { DirectoryEntry, WorkspaceRoot } from "../document/DocumentPort";
import {
  initialTreeState,
  pendingLoads,
  relativeTo,
  treeReducer,
  visibleRows,
} from "./treeReducer";

const root: WorkspaceRoot = { path: "/notes", title: "notes" };

const dir = (path: string): DirectoryEntry => ({
  name: path.split("/").at(-1) ?? path,
  path,
  isDirectory: true,
});

const file = (path: string): DirectoryEntry => ({
  name: path.split("/").at(-1) ?? path,
  path,
  isDirectory: false,
});

const topLevel: DirectoryEntry[] = [
  dir("/notes/archive"),
  dir("/notes/drafts"),
  file("/notes/alpha.md"),
  file("/notes/Beta.markdown"),
];

const draftsChildren: DirectoryEntry[] = [
  dir("/notes/drafts/deep"),
  file("/notes/drafts/gamma.md"),
];

const opened = () => treeReducer(initialTreeState, { type: "workspaceOpened", root });
const loaded = () =>
  treeReducer(opened(), {
    type: "loadSucceeded",
    path: root.path,
    children: topLevel,
    epoch: 0,
  });

describe("treeReducer", () => {
  it("uses natural name ordering and keeps folders first for every sort throughout the tree", () => {
    const children = (parent: string) => [
      { ...file(`${parent}/note10.md`), modifiedUnixMs: 10, createdUnixMs: 20 },
      { ...file(`${parent}/note2.md`), modifiedUnixMs: 30, createdUnixMs: 10 },
      { ...file(`${parent}/note1.md`), modifiedUnixMs: 20, createdUnixMs: 30 },
      dir(`${parent}/drafts`),
    ];
    let state = opened();
    for (const path of [root.path, "/notes/drafts"]) {
      state = treeReducer(state, {
        type: "loadSucceeded", path, children: children(path), epoch: 0,
      });
    }
    for (const [sort, order] of [
      ["nameAsc", [1, 2, 10]],
      ["nameDesc", [10, 2, 1]],
      ["modifiedDesc", [2, 1, 10]],
      ["modifiedAsc", [10, 1, 2]],
      ["createdDesc", [1, 10, 2]],
      ["createdAsc", [2, 10, 1]],
    ] as const) {
      state = treeReducer(state, { type: "sortChanged", sort });
      for (const entries of Object.values(state.children)) {
        expect(entries.map((entry) => entry.name)).toEqual([
          "drafts", ...order.map((number) => `note${number}.md`),
        ]);
      }
    }
  });

  it("sorts fresh and updated listings by known timestamps, then by natural name", () => {
    for (const sort of ["modifiedAsc", "modifiedDesc"] as const) {
      let state = treeReducer(opened(), { type: "sortChanged", sort });
      const entry = { ...file("/notes/note10.md"), modifiedUnixMs: 0 };
      state = treeReducer(state, {
        type: "loadSucceeded", path: root.path, epoch: 0,
        children: [file("/notes/b.md"), file("/notes/a.md"), entry],
      });
      expect(state.children[root.path][0]).toEqual(entry);
      state = treeReducer(state, {
        type: "entryCreated", parentPath: root.path,
        entry: { ...file("/notes/note2.md"), modifiedUnixMs: 0 },
      });
      state = treeReducer(state, {
        type: "entryRenamed", parentPath: root.path, from: "/notes/a.md",
        entry: { ...file("/notes/note3.md"), modifiedUnixMs: 0 },
      });
      expect(state.children[root.path].map(({ name }) => name)).toEqual([
        "note2.md", "note3.md", "note10.md", "b.md",
      ]);
    }
  });

  it("collapses every level and keeps the cache for future expansion", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded", path: "/notes/drafts", children: draftsChildren, epoch: 0,
    });
    state = treeReducer(state, { type: "directoryToggled", path: "/notes/drafts/deep" });
    const collapsed = treeReducer(state, { type: "collapseAll" });
    expect(collapsed.children).toBe(state.children);
    expect(collapsed.expanded.size).toBe(0);
    expect(pendingLoads(collapsed)).toEqual([]);
  });

  it("merges create and rename replies with listings already refreshed by disk events", () => {
    let state = treeReducer(loaded(), {
      type: "entryCreated", parentPath: root.path, entry: file("/notes/alpha.md"),
    });
    expect(state.children[root.path]).toEqual(topLevel);
    state = treeReducer(state, {
      type: "entryRenamed", parentPath: root.path, from: "/notes/old",
      entry: dir("/notes/drafts"),
    });
    expect(state.children[root.path]).toEqual(topLevel);
  });

  it("refreshes in-flight parent listings after a create so old results cannot hide new files", () => {
    const path = "/notes/drafts";
    let state = treeReducer(loaded(), { type: "directoryToggled", path });
    state = treeReducer(state, { type: "loadRequested", path });
    state = treeReducer(state, {
      type: "entryCreated", parentPath: path, entry: file("/notes/drafts/new.md"),
    });
    state = treeReducer(state, { type: "loadSucceeded", path, epoch: 0, children: draftsChildren });
    expect(state.children[path]).toBeUndefined();
    expect(pendingLoads(state)).toEqual([path]);
  });

  it("moves nested Windows paths and ignores late child listings after trash or rename", () => {
    const path = "C:\\notes";
    const from = path + "\\drafts";
    const to = path + "\\new";
    const child = from + "\\deep";
    let state = treeReducer(initialTreeState, {
      type: "workspaceOpened", root: { path, title: "notes" },
    });
    state = treeReducer(state, {
      type: "loadSucceeded", path, epoch: 0, children: [{ ...dir(from), name: "drafts" }],
    });
    state = treeReducer(state, {
      type: "loadSucceeded", path: from, epoch: 0, children: [{ ...dir(child), name: "deep" }],
    });
    state = treeReducer(state, { type: "directoryToggled", path: from });
    state = treeReducer(state, { type: "directoryToggled", path: child });
    state = treeReducer(state, { type: "loadRequested", path: child });
    const moved = treeReducer(state, {
      type: "entryRenamed", parentPath: path, from, entry: { ...dir(to), name: "new" },
    });
    expect(moved.children[to][0].path).toBe(to + "\\deep");
    expect(pendingLoads(moved)).toEqual([to + "\\deep"]);
    const trashed = treeReducer(state, { type: "entryRemoved", parentPath: path, path: from });
    expect(trashed.expanded.size).toBe(0);
    for (const changed of [moved, trashed]) {
      const late = treeReducer(changed, {
        type: "loadSucceeded", path: child, epoch: 0, children: [],
      });
      expect(late.children[child]).toBeUndefined();
    }
  });

  it("starts empty and requests the root listing after a workspace opens", () => {
    expect(initialTreeState.root).toBeNull();
    expect(pendingLoads(initialTreeState)).toEqual([]);

    const state = opened();
    expect(state.root).toEqual(root);
    expect(pendingLoads(state)).toEqual([root.path]);
  });

  it("opening another workspace drops every cached node", () => {
    const state = treeReducer(loaded(), {
      type: "workspaceOpened",
      root: { path: "/other", title: "other" },
    });
    expect(state.children).toEqual({});
    expect(pendingLoads(state)).toEqual(["/other"]);
  });

  it("expanding one directory requests only that directory", () => {
    const expanded = treeReducer(loaded(), {
      type: "directoryToggled",
      path: "/notes/drafts",
    });

    expect(expanded.expanded.has("/notes/drafts")).toBe(true);
    expect(pendingLoads(expanded)).toEqual(["/notes/drafts"]);

    const withChildren = treeReducer(expanded, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });
    expect(pendingLoads(withChildren)).toEqual([]);
  });

  it("collapsing retains cached children and re-expanding issues no new request", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });

    const collapsed = treeReducer(state, { type: "directoryToggled", path: "/notes/drafts" });
    expect(collapsed.expanded.has("/notes/drafts")).toBe(false);
    expect(collapsed.children["/notes/drafts"]).toEqual(draftsChildren);

    const reexpanded = treeReducer(collapsed, { type: "directoryToggled", path: "/notes/drafts" });
    expect(reexpanded.expanded.has("/notes/drafts")).toBe(true);
    expect(pendingLoads(reexpanded)).toEqual([]);
  });

  it("lists visible rows depth-first only through expanded directories", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });

    const rows = visibleRows(state);
    expect(rows.map((row) => [row.entry.path, row.depth] as const)).toEqual([
      ["/notes/archive", 1],
      ["/notes/drafts", 1],
      ["/notes/drafts/deep", 2],
      ["/notes/drafts/gamma.md", 2],
      ["/notes/alpha.md", 1],
      ["/notes/Beta.markdown", 1],
    ]);
    expect(rows[1].isExpanded).toBe(true);
    expect(rows[0].isExpanded).toBe(false);
  });

  it("filtering matches file and directory names case-insensitively", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });

    const filtered = treeReducer(state, { type: "filterChanged", filter: "GAM" });
    expect(visibleRows(filtered).map((row) => row.entry.path)).toEqual([
      "/notes/drafts/gamma.md",
    ]);

    const cleared = treeReducer(filtered, { type: "filterChanged", filter: "" });
    expect(visibleRows(cleared).length).toBe(6);
  });

  it("marks failed loads so they are not retried until the directory is toggled again", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, { type: "loadRequested", path: "/notes/drafts" });
    expect(pendingLoads(state)).toEqual([]);

    state = treeReducer(state, { type: "loadFailed", path: "/notes/drafts", epoch: 0 });
    expect(pendingLoads(state)).toEqual([]);

    state = treeReducer(state, { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, { type: "directoryToggled", path: "/notes/drafts" });
    expect(pendingLoads(state)).toEqual(["/notes/drafts"]);
  });

  it("inserts created entries into a cached listing in sorted position only", () => {
    let state = loaded();
    state = treeReducer(state, {
      type: "entryCreated",
      parentPath: "/notes",
      entry: file("/notes/zeta.md"),
    });
    state = treeReducer(state, {
      type: "entryCreated",
      parentPath: "/notes",
      entry: dir("/notes/middle"),
    });
    state = treeReducer(state, {
      type: "entryCreated",
      parentPath: "/notes/not-loaded",
      entry: file("/notes/not-loaded/x.md"),
    });

    expect(state.children["/notes"].map((entry) => entry.name)).toEqual([
      "archive",
      "drafts",
      "middle",
      "alpha.md",
      "Beta.markdown",
      "zeta.md",
    ]);
    expect(state.children["/notes/not-loaded"]).toBeUndefined();
  });

  it("renames an entry and re-keys its cached subtree", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });

    state = treeReducer(state, {
      type: "entryRenamed",
      parentPath: "/notes",
      from: "/notes/drafts",
      entry: dir("/notes/published"),
    });

    expect(state.children["/notes"].map((entry) => entry.name)).toEqual([
      "archive",
      "published",
      "alpha.md",
      "Beta.markdown",
    ]);
    expect(state.children["/notes/drafts"]).toBeUndefined();
    expect(state.children["/notes/published"]).toEqual([
      dir("/notes/published/deep"),
      file("/notes/published/gamma.md"),
    ]);
    expect(state.expanded.has("/notes/drafts")).toBe(false);
    expect(state.expanded.has("/notes/published")).toBe(true);
  });

  it("removes a trashed entry together with its cached subtree", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });

    state = treeReducer(state, {
      type: "entryRemoved",
      parentPath: "/notes",
      path: "/notes/drafts",
    });

    expect(state.children["/notes"].map((entry) => entry.name)).toEqual([
      "archive",
      "alpha.md",
      "Beta.markdown",
    ]);
    expect(state.children["/notes/drafts"]).toBeUndefined();
    expect(state.expanded.has("/notes/drafts")).toBe(false);
  });

  it("re-requests a cached listing after a disk invalidation, keeping it expanded", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });
    expect(pendingLoads(state)).toEqual([]);

    state = treeReducer(state, { type: "directoryInvalidated", path: "/notes/drafts" });

    // Keep the current display until the replacement arrives so a sibling
    // update cannot remove the focused inline name editor or reset scrolling.
    expect(state.children["/notes/drafts"]).toEqual(draftsChildren);
    expect(state.expanded.has("/notes/drafts")).toBe(true);
    expect(pendingLoads(state)).toEqual(["/notes/drafts"]);
    state = treeReducer(state, {
      type: "loadSucceeded", path: "/notes/drafts", epoch: 1, children: [],
    });
    expect(state.children["/notes/drafts"]).toEqual([]);
    expect(pendingLoads(state)).toEqual([]);
  });

  it("re-requests a previously failed directory after a disk invalidation", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, { type: "loadRequested", path: "/notes/drafts" });
    state = treeReducer(state, { type: "loadFailed", path: "/notes/drafts", epoch: 0 });
    expect(pendingLoads(state)).toEqual([]);

    state = treeReducer(state, { type: "directoryInvalidated", path: "/notes/drafts" });

    expect(state.failed.has("/notes/drafts")).toBe(false);
    expect(pendingLoads(state)).toEqual(["/notes/drafts"]);
  });

  it("discards an in-flight result superseded by a disk invalidation", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, { type: "loadRequested", path: "/notes/drafts" });
    state = treeReducer(state, { type: "directoryInvalidated", path: "/notes/drafts" });
    expect(state.loading.has("/notes/drafts")).toBe(false);

    // The stale request lands with the generation it was issued under.
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });
    expect(state.children["/notes/drafts"]).toBeUndefined();
    expect(pendingLoads(state)).toEqual(["/notes/drafts"]);

    // The replacement request (current generation) applies normally.
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 1,
    });
    expect(state.children["/notes/drafts"]).toEqual(draftsChildren);
    expect(pendingLoads(state)).toEqual([]);
  });

  it("renaming an in-flight directory re-requests it and discards the stale result", () => {
    let state = treeReducer(loaded(), { type: "directoryToggled", path: "/notes/drafts" });
    state = treeReducer(state, { type: "loadRequested", path: "/notes/drafts" });
    expect(pendingLoads(state)).toEqual([]);

    state = treeReducer(state, {
      type: "entryRenamed",
      parentPath: "/notes",
      from: "/notes/drafts",
      entry: dir("/notes/published"),
    });

    // The in-flight mark is dropped instead of remapped, so the renamed
    // directory is requested again rather than leaving `loading` stuck.
    expect(state.loading.has("/notes/drafts")).toBe(false);
    expect(state.loading.has("/notes/published")).toBe(false);
    expect(pendingLoads(state)).toEqual(["/notes/published"]);

    // The stale result for the old path is discarded, not cached.
    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/drafts",
      children: draftsChildren,
      epoch: 0,
    });
    expect(state.children["/notes/drafts"]).toBeUndefined();
    expect(pendingLoads(state)).toEqual(["/notes/published"]);

    state = treeReducer(state, {
      type: "loadSucceeded",
      path: "/notes/published",
      children: draftsChildren,
      epoch: 0,
    });
    expect(state.children["/notes/published"]).toEqual(draftsChildren);
    expect(pendingLoads(state)).toEqual([]);
  });
});

describe("workspace-relative paths", () => {
  it.each([
    ["/", "/notes/a.md", "notes/a.md"],
    ["/notes/", "/notes/a.md", "a.md"],
    ["/notes", "/notes/a/b/", "a/b"],
    ["/notes", "/notes-old/a.md", null],
    ["/notes", "/notes/../notes/a.md", null],
    ["C:\\", "c:/Notes/One.md", "Notes/One.md"],
    ["C:\\Notes", "c:/notes", ""],
    ["\\\\?\\C:\\Notes", "c:/notes/One.md", "One.md"],
    ["\\\\?\\UNC\\Server\\Notes", "\\\\server\\notes\\日记\\a.md", "日记/a.md"],
    ["C:\\Notes", "c:\\notes\\..\\notes\\a.md", null],
    ["C:\\Notes", "C:\\Notes\\D:\\outside.md", null],
  ])("maps %s and %s to %s", (root, path, expected) => {
    expect(relativeTo(root, path)).toBe(expected);
  });
});

it("preserves a watcher's newer metadata when the create reply uses another Windows alias", () => {
  const root = { path: "\\\\?\\C:\\Notes", title: "Notes" };
  const existing = {
    path: root.path + "\\First.md", name: "First.md", isDirectory: false, modifiedUnixMs: 7,
  };
  let state = treeReducer(initialTreeState, { type: "workspaceOpened", root });
  state = treeReducer(state, {
    type: "loadSucceeded", path: root.path, epoch: 0, children: [existing],
  });
  state = treeReducer(state, {
    type: "entryCreated", parentPath: root.path,
    entry: { ...existing, path: "c:/notes/FIRST.md", modifiedUnixMs: 1 },
  });
  expect(state.children[root.path]).toEqual([existing]);
});

it("never renders the same canonical entry twice through a workspace symlink loop", () => {
  const parent = dir("/notes/drafts");
  const link = dir("/notes/drafts/loop");
  const children = {
    "/notes": [parent, file("/notes/readme.md")],
    "/notes/drafts": [link, file("/notes/drafts/example.md")],
    "/notes/drafts/loop": [parent, file("/notes/readme.md")],
  };
  const state = { ...opened(), children, expanded: new Set([parent.path, link.path]) };
  expect(visibleRows(state).map(row => [row.entry.name, row.depth])).toEqual([
    ["drafts", 1], ["loop", 2], ["example.md", 2], ["readme.md", 1],
  ]);
  expect(visibleRows({ ...state, expanded: new Set<string>(), filter: "readme" })).toHaveLength(1);
});

describe("recursive directory expansion", () => {
  it("opens cached branches immediately and discovers new children as each level arrives", () => {
    let state = treeReducer(loaded(), {
      type: "loadSucceeded", path: "/notes/drafts", children: draftsChildren, epoch: 0,
    });
    state = treeReducer(state, { type: "expandAll" });
    expect([...state.expanded]).toEqual(["/notes/archive", "/notes/drafts", "/notes/drafts/deep"]);
    expect(pendingLoads(state)).toEqual(["/notes/archive", "/notes/drafts/deep"]);

    state = treeReducer(state, {
      type: "loadSucceeded", path: "/notes/archive", epoch: 0,
      children: [dir("/notes/archive/2026")],
    });
    expect(state.expanded.has("/notes/archive/2026")).toBe(true);
    state = treeReducer(state, { type: "collapseAll" });
    state = treeReducer(state, {
      type: "loadSucceeded", path: "/notes/drafts/deep", epoch: 0,
      children: [dir("/notes/drafts/deep/late")],
    });
    expect(state.expanded.size).toBe(0);
    expect(pendingLoads(state)).toEqual([]);
    state = treeReducer(state, { type: "expandAll" });
    expect(pendingLoads(state)).toEqual(["/notes/archive/2026", "/notes/drafts/deep/late"]);
  });

  it("only follows actual children and never schedules a parent, sibling alias or escaped path", () => {
    const folder = dir("/notes/sub");
    const loop = dir("/notes/sub/loop");
    let state = treeReducer(opened(), {
      type: "loadSucceeded", path: root.path, epoch: 0, children: [folder],
    });
    state = treeReducer(state, { type: "expandAll" });
    state = treeReducer(state, {
      type: "loadSucceeded", path: folder.path, epoch: 0, children: [loop],
    });
    state = treeReducer(state, {
      type: "loadSucceeded", path: loop.path, epoch: 0,
      children: [folder, dir(root.path), dir("/notes/unrelated"), dir("/outside"), dir("/notes/sub/loop/../other")],
    });
    expect([...state.expanded]).toEqual([folder.path, loop.path]);
    expect(pendingLoads(state)).toEqual([]);
    const cached = treeReducer(treeReducer(state, { type: "collapseAll" }), { type: "expandAll" });
    expect([...cached.expanded]).toEqual([folder.path, loop.path]);
    expect(pendingLoads(cached)).toEqual([]);
  });

  it("respects the concurrency limit, frees slots on failure and stops issuing reads on collapse", () => {
    const folders = Array.from({ length: 40 }, (_, index) => dir("/notes/folder" + index));
    let state = treeReducer(opened(), {
      type: "loadSucceeded", path: root.path, epoch: 0, children: folders,
    });
    state = treeReducer(state, { type: "expandAll" });
    const batch = pendingLoads(state);
    expect(batch).toHaveLength(4);
    for (const path of batch) state = treeReducer(state, { type: "loadRequested", path });
    expect(pendingLoads(state)).toEqual([]);
    state = treeReducer(state, { type: "loadFailed", path: batch[0], epoch: 0 });
    const next = pendingLoads(state);
    expect(next).toHaveLength(1);
    expect(batch).not.toContain(next[0]);
    expect(pendingLoads(treeReducer(state, { type: "collapseAll" }))).toEqual([]);
  });

  it("leaves later filesystem additions collapsed after the one-shot expansion finishes", () => {
    let state = treeReducer(opened(), { type: "expandAll" });
    const folder = dir("/notes/new");
    state = treeReducer(state, {
      type: "loadSucceeded", path: root.path, epoch: 0, children: [folder],
    });
    expect(state.expanded.has(folder.path)).toBe(true);
    state = treeReducer(state, {
      type: "loadSucceeded", path: folder.path, epoch: 0, children: [],
    });
    state = treeReducer(state, { type: "directoryInvalidated", path: folder.path });
    state = treeReducer(state, {
      type: "loadSucceeded", path: folder.path, epoch: 1,
      children: [dir("/notes/new/later")],
    });
    expect(state.expanded.has("/notes/new/later")).toBe(false);
    expect(pendingLoads(state)).toEqual([]);
  });
});

it("cancels discovery only below a manually collapsed folder and leaves siblings running", () => {
  let state = treeReducer(loaded(), { type: "expandAll" });
  state = treeReducer(state, {
    type: "loadSucceeded", path: "/notes/drafts", epoch: 0, children: draftsChildren,
  });
  state = treeReducer(state, { type: "directoryToggled", path: "/notes/drafts" });
  state = treeReducer(state, {
    type: "loadSucceeded", path: "/notes/drafts/deep", epoch: 0,
    children: [dir("/notes/drafts/deep/unwanted")],
  });
  state = treeReducer(state, {
    type: "loadSucceeded", path: "/notes/archive", epoch: 0,
    children: [dir("/notes/archive/wanted")],
  });
  expect(pendingLoads(state)).toEqual(["/notes/archive/wanted"]);
  expect([...state.expanded]).toEqual(["/notes/archive", "/notes/archive/wanted"]);
});
