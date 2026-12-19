import { DocInput, ensureSyntaxTree, language } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { TreeFragment } from "@lezer/common";
import { describe, expect, it, vi } from "vitest";
import {
  codeBlockAutoCloseBackspace,
  codeBlockAutoCloseInput,
} from "./codeBlockAutoClose";
import {
  editorExtensions,
  markdownLanguageExtension,
} from "./editorExtensions";

// These states have no EditorView to finish a time-sliced parse in the
// background. Read the completed tree for each revision under test.
const completeTree = (state: EditorState) => {
  const tree = ensureSyntaxTree(state, state.doc.length, 5_000);
  if (!tree) throw new Error("Markdown fixture did not finish parsing");
  return tree;
};

describe("editorExtensions", () => {
  it("parses GFM, math, and highlights in the single production Markdown tree", () => {
    const state = EditorState.create({
      doc: "~~done~~ and $x^2$ and ==重点==",
      extensions: [
        editorExtensions({ onSave: vi.fn(), onReopenClosed: vi.fn(), onToggleReading: vi.fn() }),
      ],
    });

    const tree = completeTree(state).toString();
    expect(tree).toContain("Strikethrough");
    expect(tree).toContain("InlineMath");
    expect(tree).toContain("Highlight(HighlightMark");
  });

  it("keeps the core grammar free of heavy extensions but parses frontmatter", () => {
    const state = EditorState.create({
      doc: "---\ntitle: note\n---\n\n# Heading\n\n~~done~~ and $x^2$ and ==重点==",
      extensions: [
        editorExtensions(
          { onSave: vi.fn(), onReopenClosed: vi.fn(), onToggleReading: vi.fn() },
          [],
          markdownLanguageExtension("core"),
        ),
      ],
    });

    const tree = completeTree(state).toString();
    expect(tree).toContain("FrontMatter");
    expect(tree).toContain("ATXHeading");
    expect(tree).not.toContain("SetextHeading");
    expect(tree).not.toContain("Strikethrough");
    expect(tree).not.toContain("InlineMath");
    expect(tree).not.toContain("Highlight");
  });

  it("reports incremental core parse progress and preserves HTML when tags appear", () => {
    const state = EditorState.create({
      // Keep enough unchanged text for Lezer to reuse fragments after
      // inserting and deleting the first HTML tag.
      doc: "# Title\n\n" + "plain text\n\n".repeat(40) + "Paragraph\n\n# More",
      extensions: [markdownLanguageExtension("core")],
    });
    const parser = state.facet(language)!.parser;
    const initialTree = completeTree(state);
    const partial = parser.startParse(
      new DocInput(state.doc),
      TreeFragment.addTree(initialTree),
    );
    expect(partial.advance()).toBeNull();
    // The mixed HTML parser cannot report progress until all outer blocks
    // are done. Plain Markdown can report progress as it reuses blocks.
    expect(partial.parsedPos).toBeGreaterThan(0);

    const from = state.doc.line(state.doc.lines - 2).from;
    const insert = "<b>hello</b> ";
    const tagged = state.update({ changes: { from, insert } }).state;
    expect(completeTree(tagged).resolveInner(from + 1, 1).name).toBe("TagName");
    const plain = tagged.update({ changes: { from, to: from + insert.length } }).state;
    expect(completeTree(plain).toString()).toBe(initialTree.toString());
  });

  it("wires the code-block typing assists with Backspace ahead of markdown/default keymaps", () => {
    const state = EditorState.create({
      doc: "",
      extensions: [
        editorExtensions({ onSave: vi.fn(), onReopenClosed: vi.fn(), onToggleReading: vi.fn() }),
      ],
    });

    expect(state.facet(EditorView.inputHandler)).toContain(codeBlockAutoCloseInput);
    // The first Backspace binding must be the code-block pair deletion, not
    // markdownKeymap's deleteMarkupBackward or defaultKeymap's
    // deleteCharBackward — both also bind Backspace.
    expect(
      state
        .facet(keymap)
        .flat()
        .find((binding) => binding.key === "Backspace"),
    ).toEqual({ key: "Backspace", run: codeBlockAutoCloseBackspace });
  });

  it("localizes every search panel phrase, including announcements", () => {
    const state = EditorState.create({
      doc: "",
      extensions: [
        editorExtensions({ onSave: vi.fn(), onReopenClosed: vi.fn(), onToggleReading: vi.fn() }),
      ],
    });

    expect({
      Find: state.phrase("Find"),
      Replace: state.phrase("Replace"),
      next: state.phrase("next"),
      previous: state.phrase("previous"),
      all: state.phrase("all"),
      "match case": state.phrase("match case"),
      regexp: state.phrase("regexp"),
      "by word": state.phrase("by word"),
      replace: state.phrase("replace"),
      "replace all": state.phrase("replace all"),
      close: state.phrase("close"),
      "Go to line": state.phrase("Go to line"),
      go: state.phrase("go"),
    }).toEqual({
      Find: "查找",
      Replace: "替换",
      next: "下一个",
      previous: "上一个",
      all: "全选",
      "match case": "区分大小写",
      regexp: "正则表达式",
      "by word": "全字匹配",
      replace: "替换",
      "replace all": "全部替换",
      close: "关闭",
      "Go to line": "跳转到行",
      go: "转到",
    });
    expect(state.phrase("current match")).toBe("当前匹配");
    expect(state.phrase("on line")).toBe("，行号");
    expect(state.phrase("replaced match on line $", 7)).toBe(
      "已替换第 7 行的匹配",
    );
    expect(state.phrase("replaced $ matches", 3)).toBe("已替换 3 处匹配");
  });
});
