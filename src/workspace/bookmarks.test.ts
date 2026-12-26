import { describe, expect, it } from "vitest";
import * as bookmarks from "./bookmarks";
import type { Bookmark } from "./bookmarks";

const root = "/notes";
const file: Bookmark = { id: "a", root, kind: "file", value: "/notes/chapter/A.md" };
const folder: Bookmark = { id: "b", root, kind: "folder", value: "/notes/chapter" };
const search: Bookmark = { id: "c", root, kind: "search", value: "  Chapter  " };
const group: Bookmark = { id: "d", root, kind: "group", value: "Reading" };

describe("persisted bookmarks", () => {
  it("keeps valid entries, exact query text, custom titles and forward group references", () => {
    const named = { ...file, title: "Part one", parentId: group.id };
    const solo = { ...file, id: "solo", root: null, value: "/solo.markdown" };
    expect(bookmarks.normalizeBookmarks([
      { ...named, ignored: true }, folder, search, group, solo, file, { ...folder, id: "dupe" },
    ])).toEqual([named, folder, search, group, solo]);
  });

  it("rejects malformed entries, unsafe paths and records outside their own workspace", () => {
    expect(bookmarks.normalizeBookmarks({})).toEqual([]);
    const invalid = [
      null, false, 4, {}, { ...file, id: "" }, { ...file, value: 5 },
      { ...file, kind: "link" }, { ...search, value: " " }, { ...group, value: "" },
      { ...file, root: "notes" }, { ...file, root: "/notes/../notes" },
      { ...search, root: null }, { ...folder, root: null },
      ...[
        "chapter/A.md", "/notes-2/A.md", "/notes/a.txt", "/notes/../A.md",
        "/notes/A/./B.md", "/notes/..\u005cA.md", "/notes/\u0000A.md",
        "file:///notes/A.md", "/notes//A.md",
      ].map(value => ({ ...file, value })),
      ...[
        "C:notes\\A.md", "C:\\notes\\..\\A.md", "C:\\notes\\A:s.md", "\\\\.\\C:\\A.md",
      ].map(value => ({ ...file, root: null, value })),
    ];
    for (const entry of invalid) expect(bookmarks.normalizeBookmarks([entry, file])).toEqual([file]);
  });

  it("repairs orphaned, cross-workspace and cyclic group links without dropping their contents", () => {
    const other = { ...group, id: "x", root: "/drafts" };
    const result = bookmarks.normalizeBookmarks([
      { ...file, parentId: "gone" }, { ...folder, parentId: search.id },
      { ...search, parentId: other.id }, other, { ...group, parentId: "e" },
      { ...group, id: "e", value: "Review", parentId: group.id },
    ]);
    expect(result.slice(0, 4)).toEqual([file, folder, search, other]);
    expect(result).toHaveLength(6);
    expect(result.slice(4).some(item => !item.parentId)).toBe(true);
    expect(bookmarks.normalizeBookmarks(result)).toEqual(result);
  });

  it("accepts rooted native paths and compares Windows aliases by document identity", () => {
    const drive = { ...file, root: "\\\\?\\C:\\Notes", value: "c:/notes/Reports/A.MD" };
    const network = { ...folder, root: "\\\\?\\UNC\\Srv\\Share", value: "\\\\srv\\share\\Reports" };
    const posix = { ...search, kind: "file", root: "/", value: "/one.Markdown" };
    expect(bookmarks.normalizeBookmarks([drive, network, posix])).toEqual([drive, network, posix]);
    expect(bookmarks.hasBookmark([drive], "C:\\notes", "file", "C:\\Notes\\Reports\\a.md")).toBe(true);
  });
});

describe("bookmark actions", () => {
  it("merges a new bookmark created before session restore without reusing a persisted id", () => {
    const restored = bookmarks.toggleBookmark([], root, "file", file.value);
    const incoming = bookmarks.toggleBookmark([], root, "search", search.value);
    expect(bookmarks.normalizeBookmarks([...incoming, ...restored])).toHaveLength(2);
  });

  it("toggles one target in one workspace, independent of its title and group", () => {
    const saved = bookmarks.toggleBookmark([group, search], root, "file", file.value);
    expect(saved[2]).toEqual({ ...file, id: expect.any(String) });
    expect(bookmarks.hasBookmark(saved, root, "file", file.value)).toBe(true);
    expect(bookmarks.hasBookmark(saved, root, "search", search.value.trim())).toBe(false);
    expect(bookmarks.hasBookmark(saved, null, "file", file.value)).toBe(false);
    const named = { ...saved[2], title: "Part one", parentId: group.id };
    const solo = { ...file, id: "solo", root: null };
    expect(bookmarks.toggleBookmark([group, named, solo], root, "file", file.value)).toEqual([group, solo]);
    expect(bookmarks.toggleBookmark(saved, root, "file", "/outside.md")).toBe(saved);
    expect(bookmarks.toggleBookmark(saved, root, "search", "    ")).toBe(saved);
  });

  it("retargets closed files, folders and nested workspaces while preserving metadata and similar prefixes", () => {
    const named = { ...file, parentId: group.id, title: "Beginning" };
    const neighbor = { ...file, id: "neighbor", value: "/notes/chapters/A.md" };
    const nested = { ...search, id: "nested", root: folder.value, value: folder.value };
    const saved = [group, named, folder, search, neighbor, nested];
    expect(bookmarks.moveBookmarks(saved, folder.value, "/notes/draft")).toEqual([
      group, { ...named, value: "/notes/draft/A.md" }, { ...folder, value: "/notes/draft" },
      search, neighbor, { ...nested, root: "/notes/draft" },
    ]);
    expect(bookmarks.removeBookmarksUnder(saved, folder.value)).toEqual([group, search, neighbor, nested]);
    expect(bookmarks.moveBookmarks(saved, "/other", "/unused")).toBe(saved);
    expect(bookmarks.removeBookmarksUnder(saved, "/other")).toBe(saved);
  });

  it("remaps a path by directory components, preserving descendant spelling and destination separators", () => {
    expect(bookmarks.moveBookmarkPath("\\\\?\\C:\\Notes\\A\\B.md", "c:/notes", "D:\\Library"))
      .toBe("D:\\Library\\A\\B.md");
    expect(bookmarks.moveBookmarkPath("/notes/a.md", "/notes/a.md", "/notes/A.md")).toBe("/notes/A.md");
    expect(bookmarks.moveBookmarkPath("/notes/A.md", "/", "/archive")).toBe("/archive/notes/A.md");
    expect(bookmarks.isBookmarkPathUnder("/notes-other/A.md", root)).toBe(false);
    expect(bookmarks.isBookmarkPathUnder(root, root)).toBe(true);
  });

  it("preserves file metadata when moving out of a workspace into standalone bookmarks", () => {
    const named = { ...file, title: "Reading", parentId: group.id };
    expect(bookmarks.moveBookmarks([group, named], file.value, "/drafts/B.md")).toEqual([
      group, { ...file, root: null, title: "Reading", value: "/drafts/B.md" },
    ]);
  });
});

describe("organizing bookmarks", () => {
  const child = { ...file, parentId: group.id };
  const nested = { ...group, id: "e", parentId: group.id, value: "Review" };
  const other = { ...group, id: "f", root: "/elsewhere" };
  const saved = [child, group, other, folder, nested, search];

  it("creates and renames groups and resets custom titles without changing targets", () => {
    const created = bookmarks.addBookmarkGroup([file], root, "  Next  ");
    expect(created[1]).toEqual({ ...group, id: expect.any(String), value: "Next" });
    const renamed = bookmarks.renameBookmark(created, created[1].id, "Reading");
    expect(renamed[1].value).toBe("Reading");
    const titled = bookmarks.renameBookmark(renamed, file.id, "  First  ");
    expect(titled[0]).toEqual({ ...file, title: "First" });
    expect(bookmarks.renameBookmark(titled, file.id, "")[0]).toEqual(file);
    expect(bookmarks.addBookmarkGroup(renamed, root, "   ")).toBe(renamed);
  });

  it("flattens expanded groups in sibling order and rejects circular and cross-workspace moves", () => {
    const moved = bookmarks.changeBookmarkGroup(saved, search.id, nested.id);
    expect(bookmarks.bookmarkRows(moved, root).map(({ item, depth }) => [item.id, depth])).toEqual([
      [group.id, 0], [file.id, 1], [nested.id, 1], [search.id, 2], [folder.id, 0],
    ]);
    expect(bookmarks.bookmarkRows(moved, root, new Set([group.id])).map(row => row.item))
      .toEqual([group, folder]);
    for (const destination of [group.id, other.id, nested.id, file.id, "removed"]) {
      expect(bookmarks.changeBookmarkGroup(moved, group.id, destination)).toBe(moved);
    }
    expect(bookmarks.changeBookmarkGroup(moved, search.id, undefined).at(-1)).toEqual(search);
  });

  it("moves among siblings only and lifts children in place when a group is dissolved", () => {
    const moved = bookmarks.reorderBookmark(saved, nested.id, -1);
    expect(bookmarks.bookmarkRows(moved, root).map(row => row.item))
      .toEqual([group, nested, child, folder, search]);
    expect(bookmarks.reorderBookmark(moved, nested.id, -1)).toBe(moved);
    expect(bookmarks.reorderBookmark(moved, nested.id, 1)).toEqual(saved);
    const removed = bookmarks.removeBookmark(moved, group.id);
    expect(bookmarks.bookmarkRows(removed, root).map(row => row.item))
      .toEqual([{ ...group, id: "e", value: "Review" }, file, folder, search]);
    expect(removed).toContain(other);
    expect(bookmarks.removeBookmark(removed, file.id)).not.toContainEqual(file);
  });
});
