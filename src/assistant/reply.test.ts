import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { captureContext, makePrompt, proposal } from "./content";
import { parseReply, reviewInstructions } from "./reply";

const state = EditorState.create({
  doc: "前文\n原文\n后文",
  selection: { anchor: 3, head: 5 },
});
const selected = captureContext(state, "selection", "笔记.md", false);
const full = captureContext(state, "document", "笔记.md", false);
const detached = captureContext(state, "none", "笔记.md", false);

describe("assistant reply contract", () => {
  it("offers only actions supported by the captured context", () => {
    expect(reviewInstructions(selected).join("")).toContain("完整的选区新文本");
    expect(reviewInstructions(full).join("")).toContain("完整的全文新文本");
    expect(reviewInstructions(detached).join("")).not.toContain("opus-replace");
    expect(reviewInstructions(detached).join("")).toContain("光标处");
    const readOnly = EditorState.create({ doc: "只读内容", extensions: EditorState.readOnly.of(true) });
    for (const ctx of [
      captureContext(readOnly, "document", "笔记.md", false),
      captureContext(state, "selection", "译文.md", true),
      captureContext(state, "none", "", false, false),
    ]) {
      expect(makePrompt("改一下", ctx, [], [])).not.toContain("<opus-");
      expect(() => parseReply("<opus-insert>新文字</opus-insert>", ctx)).toThrow("invalidProposal");
      expect(proposal(ctx, "新文字", "replace")).toBeNull();
    }
  });

  it("does not guess edit intent from keywords, prose, or code samples", () => {
    for (const answer of [
      "可以这样改写。", "你希望保留哪个段落？",
      "比如 <opus-replace>例子</opus-replace>",
      "```xml\n<opus-insert>这是示例</opus-insert>\n```",
    ]) expect(parseReply(answer, selected)).toEqual({ answer });
  });

  it("parses exactly one proposal, preserving Markdown content and indentation", () => {
    const code = "  ```java\n  int x = 2;\n  ```";
    expect(parseReply(" \n<opus-replace>\r\n" + code + "\r\n</opus-replace> ", selected))
      .toEqual({ review: "replace", answer: code });
    expect(parseReply("<opus-insert>  新文字 </opus-insert>", detached))
      .toEqual({ review: "insert", answer: "  新文字 " });
  });

  it("rejects empty, partial, conflicting, and out-of-scope operations", () => {
    for (const raw of [
      "<opus-replace> \n</opus-replace>", "<opus-replace>只返回了一部分",
      "<opus-insert>内容</opus-replace>", "<opus-replace>一</opus-replace><opus-replace>二</opus-replace>",
      "<opus-replace>一</opus-replace>另外", '<opus-insert path="/tmp/foo">写入</opus-insert>',
    ]) expect(() => parseReply(raw, selected)).toThrow("invalidProposal");
    expect(() => parseReply("<opus-replace>全文</opus-replace>", detached)).toThrow("invalidProposal");
  });
});
