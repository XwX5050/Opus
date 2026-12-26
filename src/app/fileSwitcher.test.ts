import { describe, expect, it } from "vitest";
import {
  highlightSegments,
  indexSwitcherFiles,
  normalizeNewMarkdownPath,
  quickSwitcherShortcuts,
  switcherOptions,
  visibleSwitcherPath,
} from "./fileSwitcher";

const workspace = { path: "/ws", title: "ws" };

describe("file switcher paths", () => {
  it("keeps open and recent Markdown files first and excludes invalid inventory paths", () => {
    const files = indexSwitcherFiles(
      workspace,
      ["/ws/First.md", "/other/note.markdown", "/ws/cover.png", "/ws/book.md.pdf"],
      ["first.md", "nested/Note.MARKDOWN", "file.txt", "../escape.md", "/outside.md", ".git/note.md"],
      "macos",
    );
    expect(files.map(({ path, label, relative }) => ({ path, label, relative }))).toEqual([
      { path: "/ws/First.md", label: "ws/First.md", relative: "First.md" },
      { path: "/other/note.markdown", label: "/other/note.markdown", relative: null },
      { path: "/ws/nested/Note.MARKDOWN", label: "ws/nested/Note.MARKDOWN", relative: "nested/Note.MARKDOWN" },
    ]);
  });

  it("handles drive roots, mixed separators and case without duplicate results", () => {
    const files = indexSwitcherFiles(
      { path: "C:\\", title: "C:" },
      ["c:/Notes/New.md"],
      ["notes/new.md", "Plan/todo.md", "C:/bad.md"],
      "windows",
    );
    expect(files.map(({ path, label }) => [path, label])).toEqual([
      ["c:/Notes/New.md", "C:/Notes/New.md"],
      ["C:\\Plan\\todo.md", "C:/Plan/todo.md"],
    ]);
  });

  it("respects case-sensitive roots and shares no folder actions with sibling paths", () => {
    const files = indexSwitcherFiles(
      workspace,
      ["/ws2/read.md", "/ws/../no.md", "/ws/Case.md", "/ws/case.md"],
      ["case.md"],
      "linux",
    );
    expect(files.map(item => item.relative)).toEqual([null, "Case.md", "case.md"]);
    expect(switcherOptions(files, "Case", workspace)[0].relative).toBe("Case.md");
    expect(switcherOptions(files, "case", workspace)[0].relative).toBe("case.md");
  });

  it("drops invalid recent paths before offering actions", () => {
    const files = indexSwitcherFiles(null, [
      "relative.md", "/notes//broken.md", "/notes/./unsafe.md", "/notes/.md",
      "/notes/ok.markdown", "/notes/other.md.txt", "C:\\folder\\bad:name.md",
    ], [], "macos");
    expect(files.map(item => item.path)).toEqual(["/notes/ok.markdown"]);
  });

  it("matches note paths without matching every file on the common workspace prefix", () => {
    const notes = { path: "/notes", title: "notes" };
    const files = indexSwitcherFiles(notes, ["/notes/MyNote.md"], ["Index.md", "Café.md"], "macos");
    expect(switcherOptions(files, "note", notes).map(item => item.label)).toEqual([
      "notes/MyNote.md", "创建 notes/note.md",
    ]);
    expect(switcherOptions(files, "notes/Cafe\u0301", notes)).toEqual([
      expect.objectContaining({ kind: "open", path: "/notes/Café.md" }),
    ]);
  });

  it("normalizes new Markdown paths and rejects traversal, hidden names and control characters", () => {
    expect(normalizeNewMarkdownPath(" 笔记 ")).toBe("笔记.md");
    expect(normalizeNewMarkdownPath("drafts/new.markdown")).toBe("drafts/new.markdown");
    expect(normalizeNewMarkdownPath("drafts\\new")).toBe("drafts/new.md");
    for (const path of ["../outside", "/absolute", "drafts/", "a//b", "a/./b", "C:file", "a/..\\bad", ".hidden", "a/ . /b", "a/\u0000b"]) {
      expect(normalizeNewMarkdownPath(path)).toBeNull();
    }
  });

  it("matches the displayed path and suppresses creating an existing note even beyond the result cap", () => {
    const files = indexSwitcherFiles(workspace, [], [
      ...Array.from({ length: 55 }, (_, i) => `note-${i}.md`),
      "note.markdown",
      "Drafts/Text.md",
    ], "macos");
    const matches = switcherOptions(files, "note", workspace);
    expect(matches).toHaveLength(50);
    expect(matches.every(item => item.kind === "open")).toBe(true);
    expect(switcherOptions(files, "ws/drafts/text", workspace)).toEqual([
      expect.objectContaining({ kind: "open", path: "/ws/Drafts/Text.md" }),
    ]);
    expect(switcherOptions(files, "drafts\\text.md", workspace)).toEqual([
      expect.objectContaining({ kind: "open", path: "/ws/Drafts/Text.md" }),
    ]);
    expect(switcherOptions(files, "ws/NEW", workspace)).toEqual([
      expect.objectContaining({ kind: "create", relative: "NEW.md", label: "创建 ws/NEW.md" }),
    ]);
    expect(switcherOptions([], "note", null)).toEqual([]);
  });

  it("retains full directory and filename text across workspace and filesystem roots", () => {
    const longName = "学习笔记".repeat(40);
    const files = indexSwitcherFiles(workspace, ["/external.md"], ["root.md", `a.b/子目录/${longName}.MD`], "linux");
    expect(files.map(item => visibleSwitcherPath(item, workspace))).toEqual([
      { name: "external", dir: "/" },
      { name: "root", dir: "ws" },
      { name: longName, dir: "a.b/子目录" },
    ]);
    const external = indexSwitcherFiles(null, ["C:\\root.md", "D:\\笔记\\one.markdown"], [], "windows");
    expect(external.map(item => visibleSwitcherPath(item, null))).toEqual([
      { name: "root", dir: "C:\\" },
      { name: "one", dir: "D:\\笔记" },
    ]);
  });

  it("highlights query characters per path segment", () => {
    expect(highlightSegments("gamma.md", "GAM")).toEqual([
      { text: "gam", match: true },
      { text: "ma.md", match: false },
    ]);
    expect(highlightSegments("drafts/gamma.md", "drafts/gam")).toEqual([
      { text: "drafts", match: true },
      { text: "/", match: false },
      { text: "gam", match: true },
      { text: "ma.md", match: false },
    ]);
  });

  it("treats query characters literally and leaves blank queries plain", () => {
    expect(highlightSegments("aXmd.md", "a.md")).toEqual([
      { text: "aXmd.md", match: false },
    ]);
    expect(highlightSegments("a.md", "a.md")).toEqual([{ text: "a.md", match: true }]);
    expect(highlightSegments("note.md", "  ")).toEqual([
      { text: "note.md", match: false },
    ]);
    expect(highlightSegments("", "note")).toEqual([]);
  });

  it("only advertises supported shortcuts, with platform-specific key names", () => {
    expect(quickSwitcherShortcuts(true)).toEqual([
      { key: "⌘ ↵", label: "在新标签页中打开" },
      { key: "shift ↵", label: "创建" },
      { key: "→", label: "搜索菜单" },
    ]);
    expect(quickSwitcherShortcuts(false)).toEqual([
      { key: "Ctrl+Enter", label: "在新标签页中打开" },
      { key: "Shift+Enter", label: "创建" },
      { key: "→", label: "搜索菜单" },
    ]);
  });
});
