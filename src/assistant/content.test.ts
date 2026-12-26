import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { describe, expect, it, vi } from "vitest";
import {
  applyChange, captureContext, captureTableQuote, compareText, makePrompt, makeReferencePrompt, proposal, selectionPreview, type Context,
} from "./content";
import { normalizeAssistantPreferences } from "./types";

const note = "第一段\n**还在写**\n不发出去的注释";
const state = EditorState.create({ doc: note, selection: { anchor: 4, head: 11 } });
const capture = (type: "auto" | "document" | "none" = "auto") => captureContext(state, type, "文章.md", false);

describe("assistant context", () => {
  it("quotes a rendered table label without hidden markup or a writable target", () => {
    const source = EditorState.create({ doc: "| [名称](internal-path) | 其他 |" }).doc;
    const quoted = captureTableQuote({ source, text: "名称" }, "记录.md", false);
    const prompt = makePrompt("说明文字", quoted);
    expect(prompt).toContain("名称");
    expect(prompt).not.toContain("internal-path");
    expect(prompt).not.toContain("其他");
    expect(quoted.doc.sliceString(quoted.from, quoted.to)).toBe("名称");
    expect(proposal(quoted, "new", "replace")).toBeNull();
    const exact = captureTableQuote({ source, text: "名称", from: 3, to: 5 }, "记录.md", false);
    expect(exact.doc).toBe(source);
    expect(exact.editable).toBe(false);
  });

  it("quotes short selections and keeps both ends of longer selections on one line", () => {
    const preview = (text: string) => {
      const doc = EditorState.create({ doc: "外" + text + "外" }).doc;
      return selectionPreview(doc, 1, doc.length - 1);
    };
    expect(preview("  \n风起时\t  去看海。 \n")).toBe("“风起时 去看海。”");
    expect(preview("日落时分👩🏽‍💻先选这段文字，e\u0301天色已晚")).toBe("“日落时分👩🏽‍💻…e\u0301天色已晚”");
    expect(preview("🌊".repeat(12))).toBe("“🌊🌊🌊🌊…🌊🌊🌊🌊”");
    expect(preview(" \n\t ")).toBe("“…”");
  });
  it("only reads bounded edges when previewing a very large selection", () => {
    const doc = EditorState.create({ doc: "一二三四五" + "中间\n".repeat(100_000) + "五四三二一" }).doc;
    const read = vi.spyOn(doc, "sliceString");
    expect(selectionPreview(doc, 0, doc.length)).toBe("“一二三四五…五四三二一”");
    expect(read.mock.calls.reduce((sum, [from, to]) => sum + (to ?? doc.length) - from, 0)).toBeLessThan(512);
  });
  it("passes only the live selection, preserves Markdown, and keeps internal offsets out of prompts", () => {
    const selected = capture();
    const prompt = makePrompt("把语气改得更自然", selected);
    expect(selected.text).toBe("**还在写**");
    expect(prompt).toContain("**还在写**");
    expect(prompt).not.toContain("不发出去");
    expect(prompt).not.toContain("第一段");
    expect(prompt).toContain("Markdown");
    expect(prompt).not.toContain("anchor");
    expect(capture("document").text).toBe(note);
  });
  it("makes detached chat truly independent of the file and refuses implicit truncation", () => {
    const prompt = makePrompt("hi", capture("none"));
    expect(prompt).not.toContain("文章.md");
    expect(prompt).not.toContain("还在写");
    const huge = EditorState.create({ doc: "x".repeat(1000000), selection: { anchor: 50, head: 57 } });
    expect(() => captureContext(huge, "document", "large.md", false)).toThrow(/选/);
    expect(captureContext(huge, "auto", "large.md", false).text).toBe("xxxxxxx");
  });
  it("sends only the current request and sources while scoping edits and skills to this turn", () => {
    const offers = [{ id: 1, path: "附件.md", excerpt: true, text: "尚未授权读取的材料" }];
    const prompt = makePrompt("继续", capture(), offers);
    expect(JSON.parse(prompt.split("\n").at(-1)!)).toEqual({
      用户请求: "继续",
      正文: { 文件名: "文章.md", 范围: "当前选区", 内容: "**还在写**" },
      引用: [{ id: 1, path: "附件.md", 范围: "片段" }],
    });
    expect(prompt).toContain("之前的回答、改稿和附件");
    expect(prompt).toContain("不沿用之前的技能");
    expect(prompt).toContain("只以本轮正文为修改依据");
    expect(prompt).toContain("不调用工具");
  });
  it("preserves complete notes and references above the former 64K cutoff", () => {
    const text = "中文段落🌊\n".repeat(14_000) + "结尾";
    const ctx = captureContext(EditorState.create({ doc: text }), "document", "正文.md", false);
    const refs = [{ name: "很长的参考.md", text }, { name: "English.md", text: "a".repeat(80_000) }];
    const prompt = makePrompt("对比", ctx);
    const body = JSON.parse(prompt.split("\n").at(-1)!);
    expect(body.正文.内容 === text).toBe(true);
    const pages = makeReferencePrompt(refs, []);
    expect(JSON.parse(pages.split("\n").at(-1)!).引用).toEqual(refs);
    expect(new TextEncoder().encode(pages).length).toBeLessThanOrEqual(768 * 1024);
    expect(new TextEncoder().encode(prompt).length).toBeLessThanOrEqual(768 * 1024);
  });
  it("accounts for the final UTF-8 envelope, escaping and the question before starting a turn", () => {
    const promptFor = (text: string, question = "Q") =>
      makePrompt(question, captureContext(EditorState.create({ doc: text }), "document", "doc.md", false));
    // An empty document would omit the replacement instructions.
    const budget = 768 * 1024 - new TextEncoder().encode(promptFor("a")).length + 1;
    const exact = "a".repeat(budget);
    expect(() => promptFor(exact)).not.toThrow();
    expect(() => promptFor(exact, "Q!")).toThrow(/正文/);
    expect(() => promptFor("中".repeat(Math.ceil((budget + 1) / 3)))).toThrow(/正文/);
    expect(() => promptFor("\u0001".repeat(Math.ceil((budget + 1) / 6)))).toThrow(/正文/);
  });
  it("treats translated content as a read-only source", () => {
    const context = captureContext(state, "auto", "a.md", true);
    expect(context.translated).toBe(true);
    expect(proposal(context, "new", "replace")).toBeNull();
  });
  it("persists only a known provider and bounded width", () => {
    expect(normalizeAssistantPreferences({ width: 1, provider: "shell", prompt: "private" })).toEqual({ width: 288, provider: "codex" });
    expect(normalizeAssistantPreferences({ provider: "kimi", width: 420, secret: "no" })).toEqual({ width: 420, provider: "kimi" });
  });
});

describe("assistant edit review", () => {
  const withView = (run: (view: EditorView, ctx: Context) => void) => {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: note, selection: state.selection, extensions: history() }),
    });
    try { run(view, captureContext(view.state, "auto", "a.md", false)); } finally { view.destroy(); }
  };
  it("replaces exactly the original range in an isolated undo step even if the caret moved", () => {
    withView((view, ctx) => {
      const edit = proposal(ctx, "改好了", "replace")!;
      view.dispatch({ selection: { anchor: 0 } });
      expect(applyChange(view, edit)).toBe(true);
      expect(view.state.doc.toString()).toBe("第一段\n改好了\n不发出去的注释");
      expect(undo(view)).toBe(true);
      expect(view.state.doc.toString()).toBe(note);
    });
  });
  it("does not replace unrelated text after a source change or during composition", () => {
    withView((view, ctx) => {
      const edit = proposal(ctx, "改好了", "replace")!;
      Object.defineProperty(view, "compositionStarted", { value: true, configurable: true });
      expect(applyChange(view, edit)).toBe(false);
      Object.defineProperty(view, "compositionStarted", { value: false, configurable: true });
      view.dispatch({ changes: { from: 0, insert: "later" } });
      expect(applyChange(view, edit)).toBe(false);
      expect(view.state.doc.toString()).toBe("later" + note);
    });
  });
  it("inserts after the selection and does not treat code fences as an envelope", () => {
    withView((view, ctx) => {
      const code = "```ts\nlet id = 3\n```";
      const edit = proposal(ctx, code, "insert")!;
      expect(applyChange(view, edit)).toBe(true);
      expect(view.state.doc.toString()).toContain("**还在写**\n\n" + code);
    });
  });
  it("produces a reversible diff for Chinese, Unicode, whitespace and large changes", () => {
    for (const [before, after] of [["今天是雨天。", "今天是晴天。"], ["👩🏽‍💻 e\n", "👩🏽‍💻 是\n"], ["", "hi"], ["\ta", "a\t"], ["a".repeat(65535), "b".repeat(65535)]]) {
      const diff = compareText(before, after);
      expect(diff.filter(x => x.type !== "add").map(x => x.text).join("")).toBe(before);
      expect(diff.filter(x => x.type !== "remove").map(x => x.text).join("")).toBe(after);
    }
    expect(compareText("我爱写作", "我喜欢写作")).toContainEqual({ type:"equal", text:"写作" });
  });
});

describe("inserting next to Markdown boundaries", () => {
  it("preserves the newline separating a selected line from the next block", () => {
    const text = "保留\n要改的内容\n## 标题";
    const doc = EditorState.create({ doc: text, selection: { anchor: 3, head: text.indexOf("#") } });
    const selection = captureContext(doc, "auto", "a.md", false);
    expect(proposal(selection, "修改后", "replace")?.after).toBe("修改后\n");
    expect(proposal(selection, "修改后\r\n", "replace")?.after).toBe("修改后\n");
  });
  it("handles a caret inside a paragraph without adding unwanted blank lines", () => {
    const caret = EditorState.create({ doc: "Hello!", selection: { anchor: 5 } });
    const ctx = captureContext(caret, "none", "a.md", false);
    expect(proposal(ctx, " there", "insert")).toMatchObject({ from: 5, to: 5, after: " there" });
  });
});

it("bounds stored model IDs and drops unrelated options and sensitive metadata", () => {
  expect(normalizeAssistantPreferences({provider:"kimi", width:372, selections: {
    kimi: { model:"a/small", effort:"low", apiKey:"do not store" },
    codex: { model:"--bad" },
    extra: { model:"other" },
  }})).toEqual({provider:"kimi",width:372,selections:{kimi:{model:"a/small",effort:"low"}}});
});
