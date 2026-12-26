import { describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import { createTauriDocumentPort } from "../document/tauriDocumentPort";
import * as bookmarks from "./bookmarks";
import type { Bookmark } from "./bookmarks";
import { capturePassage } from "./passageAnchor";

vi.mock("@tauri-apps/plugin-store", () => {
  const store = new Map<string, string>();
  const load = async () => ({
    set: async (key: string, value: unknown) => store.set(key, JSON.stringify(value)),
    get: async (key: string) => JSON.parse(store.get(key) ?? "null"),
    save: async () => {},
  });
  return { Store: { load } };
});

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

describe("passage bookmarks", () => {
  const first = { from: 0, to: 4, line: 1, head: "same", tail: "", before: "", after: "\nsame" };
  const second = { ...first, from: 5, to: 9, line: 2, before: "same\n", after: "" };
  const passage: Bookmark = { ...file, id: "p", kind: "passage", anchor: first };
  const repeated: Bookmark = { ...passage, id: "q", anchor: second };

  it("restores distinct ranges alongside whole files and ignores duplicate targets and extra fields", () => {
    const named = { ...passage, parentId: group.id, title: "Opening" };
    const shorter = { ...passage, id: "r", anchor: { ...first, to: 2, head: "sa", after: "me\nsame" } };
    expect(bookmarks.normalizeBookmarks([
      { ...file, anchor: first }, { ...named, anchor: { ...first, text: "not stored" } },
      repeated, shorter, { ...passage, id: "duplicate" }, group,
    ])).toStrictEqual([file, named, repeated, shorter, group]);
  });

  it("keeps the checksum of a long selection and distinguishes changed text between its ends", () => {
    const padding = "中".repeat(300);
    const text = padding + "A" + padding;
    const long = capturePassage(text, 0, text.length)!;
    const changed = capturePassage(text.replace("A", "B"), 0, text.length)!;
    const saved = bookmarks.togglePassageBookmark([], root, file.value, long);
    const restored = bookmarks.normalizeBookmarks(JSON.parse(JSON.stringify(saved)));
    expect(restored[0]?.anchor).toStrictEqual(long);
    expect(bookmarks.hasPassageBookmark(restored, root, file.value, changed)).toBe(false);
    expect(bookmarks.normalizeBookmarks(
      bookmarks.togglePassageBookmark(restored, root, file.value, changed),
    )).toHaveLength(2);
  });

  it("rejects unsafe paths and invalid anchors without turning them into whole-file bookmarks", () => {
    const malformed = { ...first, to: 0 };
    for (const value of ["A.md", "/other/A.md", "/notes/../A.md", "/notes/A.pdf"]) {
      expect(bookmarks.normalizeBookmarks([{ ...passage, value }])).toEqual([]);
      expect(bookmarks.togglePassageBookmark([], root, value, first)).toEqual([]);
    }
    for (const anchor of [undefined, null, malformed, { ...first, line: 0 }, { ...first, head: 8 }]) {
      expect(bookmarks.normalizeBookmarks([{ ...passage, anchor }, file])).toEqual([file]);
    }
    const saved = [passage, file];
    expect(bookmarks.hasPassageBookmark(saved, root, file.value, malformed)).toBe(false);
    expect(bookmarks.togglePassageBookmark(saved, root, file.value, malformed)).toBe(saved);
  });

  it("toggles one occurrence independently of the document, other ranges and other scopes", () => {
    const saved = bookmarks.togglePassageBookmark([file, group], root, file.value, first);
    const both = bookmarks.togglePassageBookmark(saved, root, file.value, second, "same\nsame");
    expect(both).toEqual([
      file, group, { ...passage, id: expect.any(String) }, { ...repeated, id: expect.any(String) },
    ]);
    expect(bookmarks.hasPassageBookmark(both, root, file.value, first)).toBe(true);
    expect(bookmarks.hasPassageBookmark(both, root, "/notes/other.md", first)).toBe(false);
    expect(bookmarks.hasPassageBookmark(both, null, file.value, first)).toBe(false);
    const grouped = bookmarks.changeBookmarkGroup(both, both[2].id, group.id);
    const named = bookmarks.renameBookmark(grouped, both[2].id, "My selection");
    expect(bookmarks.togglePassageBookmark(named, root, file.value, first)).toEqual([file, group, both[3]]);
    expect(bookmarks.toggleBookmark(both, root, "file", file.value)).toEqual(both.slice(1));
    expect(bookmarks.hasBookmark(both.slice(1), root, "file", file.value)).toBe(false);
  });

  it("recognizes shifted selections without confusing a new copy at the old offset", () => {
    const before = { ...first, from: 2, to: 6, before: "a ", after: " b" };
    const saved = [{ ...passage, anchor: before }];
    const text = "x same y\na same b";
    const copy = { ...before, before: "x ", after: " y\na same b" };
    const shifted = { ...before, from: 11, to: 15, line: 2, before: "x same y\na " };
    expect(bookmarks.hasPassageBookmark(saved, root, file.value, copy, text)).toBe(false);
    expect(bookmarks.hasPassageBookmark(saved, root, file.value, shifted, text)).toBe(true);
    expect(bookmarks.togglePassageBookmark(saved, root, file.value, shifted, text)).toEqual([]);
    const both = bookmarks.togglePassageBookmark(saved, root, file.value, copy, text);
    expect(bookmarks.normalizeBookmarks(both)).toHaveLength(2);
    expect(bookmarks.togglePassageBookmark(both, root, file.value, shifted, text)).toEqual([both[1]]);
  });

  it("keeps the original bookmark names attached to their occurrences when one copy disappears", () => {
    const source = "a same x\nb same y";
    const saved = [
      { ...passage, title: "A", anchor: capturePassage(source, 2, 6)! },
      { ...repeated, title: "B", anchor: capturePassage(source, 11, 15)! },
    ];
    const surviving = "b same y";
    const selection = capturePassage(surviving, 2, 6)!;
    expect(bookmarks.togglePassageBookmark(saved, root, file.value, selection, surviving)).toEqual([saved[0]]);

    const ambiguous = "c same z";
    const unknown = capturePassage(ambiguous, 2, 6)!;
    expect(bookmarks.hasPassageBookmark(saved, root, file.value, unknown, ambiguous)).toBe(false);
    expect(bookmarks.togglePassageBookmark(saved, root, file.value, unknown, ambiguous))
      .toEqual([...saved, { ...passage, id: expect.any(String), anchor: unknown }]);
  });

  it("uses native Windows path identity and keeps standalone passages separate", () => {
    const path = "C:\\Notes\\Chapter\\A.MD";
    const saved = bookmarks.togglePassageBookmark([], "\\\\?\\C:\\Notes", path, first);
    expect(bookmarks.hasPassageBookmark(saved, "c:/notes", "c:/notes/chapter/a.md", first)).toBe(true);
    const standalone = bookmarks.togglePassageBookmark(saved, null, path, first);
    expect(bookmarks.normalizeBookmarks(standalone)).toHaveLength(2);
    expect(bookmarks.togglePassageBookmark(standalone, null, path, first)).toEqual(saved);
  });

  it("keeps anchors and names on rename, unlinks groups outside the root, and removes by path", () => {
    const named = { ...passage, title: "Opening", parentId: group.id };
    const saved = [group, named, repeated, file, search];
    const moved = bookmarks.moveBookmarks(saved, folder.value, "/notes/archive");
    const value = "/notes/archive/A.md";
    expect(moved).toEqual([group, { ...named, value }, { ...repeated, value }, { ...file, value }, search]);
    expect(bookmarks.removeBookmarksUnder(moved, "/notes/archive")).toEqual([group, search]);
    const outside = { value: "/elsewhere/B.markdown", root: null };
    expect(bookmarks.moveBookmarks(moved, value, outside.value)).toStrictEqual([
      group, { ...passage, title: "Opening", ...outside }, { ...repeated, ...outside },
      { ...file, ...outside }, search,
    ]);
  });

  it("round-trips mixed bookmarks through both session ports without retaining mutable anchor references", async () => {
    const text = "same\nsame";
    const session = {
      recent: [], openPaths: [file.value], activePath: file.value, workspacePath: root,
      bookmarks: [
        file, group,
        { ...passage, parentId: group.id, title: "First", anchor: capturePassage(text, 0, 4)! },
        { ...repeated, anchor: capturePassage(text, 5, 9)! },
      ],
    };
    const memory = new MemoryDocumentPort(new Map());
    for (const port of [memory, createTauriDocumentPort()]) {
      const submitted = structuredClone(session);
      await port.saveSession(submitted);
      Object.assign(submitted.bookmarks[2].anchor!, { from: -1 });
      await port.flushSession();
      const restored = await (port === memory ? memory : createTauriDocumentPort()).loadSession();
      expect(restored).toStrictEqual(session);
      expect(restored?.bookmarks?.[2].anchor).not.toBe(submitted.bookmarks[2].anchor);
      expect(restored?.bookmarks?.[2].anchor).toMatchObject({ repeated: true });
    }
  });
});
