import { describe, expect, it } from "vitest";
import { buildDeck, frameFor, pagesFor, stepAt, sourceOffset } from "./deck";
import { matchingStep, prepareEditions } from "./presentationSource";
import { translationAlignment } from "../translate/alignment";
import { splitMarkdownSegments } from "../translate/segments";

const screen = { width: 1280, height: 800, fontSize: 26 };

describe("Markdown presentation structure", () => {
  it("matches list items by structure when a provider translates the whole list as one unit", () => {
    const source = "- A very long sentence that takes up most of this list\n- B\n- C";
    const result = "- 甲\n- 乙\n- 最后一项有更多的文字";
    const map = translationAlignment(splitMarkdownSegments(source), [result]);
    const a = buildDeck(source), b = buildDeck(result);
    expect(matchingStep(a, b, 1, false, map)).toBe(1);
    expect(matchingStep(b, a, 1, true, map)).toBe(1);
  });

  it("never reveals a selection that lies entirely inside a private note", () => {
    const markdown = "# Public\n\n<!-- notes: private -->\n\nNext";
    const from = markdown.indexOf("private");
    const editions = prepareEditions({ markdown, selection: { from, to: from + 7 } });
    expect(editions.original.text).toBe("");
  });
  it("uses chapter headings, anchors the title to its paragraph and reveals each list item", () => {
    const text = "# Notes\n\nIntro\n\n## Chapter\n\n### Why\n\n- first\n  - detail\n- second\n\nDone";
    const deck = buildDeck(text);
    expect(deck.topics.map(t => t.title)).toEqual(["Notes", "Chapter"]);
    expect(deck.steps.map(s => deck.text.slice(s.from, s.to))).toEqual([
      "Intro", "### Why\n\n- first\n  - detail", "- second", "Done",
    ]);
    const pages = pagesFor(deck, screen);
    expect(frameFor(deck, pages, 1).text).toBe("## Chapter\n\n### Why\n\n- first\n  - detail");
    expect(frameFor(deck, pages, 2).text).toContain("- second");
    expect(stepAt(deck, text.indexOf("## Chapter"))).toBe(1);
    expect(stepAt(deck, text.indexOf("second"))).toBe(2);
    expect(stepAt(deck, text.length)).toBe(3);
  });

  it("honors manual boundaries and ignores apparent separators inside protected blocks", () => {
    const text = "---\ntitle: Hidden\n---\n# A\n\n## B\n\nHello\n\n```md\n---\n# fake\n```\n\n$$\nx\n---\ny\n$$\n\n---\n\nTitle\n---\n\n> second";
    const deck = buildDeck(text);
    expect(deck.manual).toBe(true);
    expect(deck.topics.map(t => t.title)).toEqual(["A", "Title"]);
    expect(deck.text).not.toContain("Hidden");
    expect(deck.steps.filter(s => s.kind === "code")).toHaveLength(1);
    expect(deck.steps.filter(s => s.kind === "formula")).toHaveLength(1);
    expect(deck.steps.at(-1)?.kind).toBe("quote");
  });

  it("keeps tables, indented code and display math whole and tracks duplicate paragraphs by offset", () => {
    const text = "Same\n\n| A | B |\n|---|---|\n| a | b |\n\n    a = 1\n    b = 2\n\n$$x$$\n\nSame";
    const deck = buildDeck(text);
    expect(deck.steps.map(s => s.kind)).toEqual(["text", "table", "code", "formula", "text"]);
    expect(deck.text.slice(deck.steps[2].from, deck.steps[2].to)).toContain("    a = 1");
    expect(stepAt(deck, text.lastIndexOf("Same"))).toBe(4);
  });

  it("keeps speaker comments out of the audience text, preserving literal code and original offsets", () => {
    const src = "# A\n\n<!-- notes: remind me -->\nFirst\n\n## B\n\nSecond\n\n<!-- 备注：别忘了 -->\n\n```md\n<!-- notes: code -->\n```";
    const deck = buildDeck(src);
    expect(deck.topics.map(s => s.notes)).toEqual(["remind me", "别忘了"]);
    expect(deck.text).not.toContain("remind me");
    expect(deck.text).not.toContain("别忘了");
    expect(deck.text).toContain("<!-- notes: code -->");
    expect(stepAt(deck, src.indexOf("Second"))).toBe(1);
    expect(sourceOffset(deck, deck.steps[1].from)).toBe(src.indexOf("Second"));
    expect(frameFor(deck, pagesFor(deck, screen), 1).text).toBe("## B\n\nSecond");
  });

  it("does not strand a heading before an oversized block or lose position when repacking", () => {
    const text = "# Code\n\n```ts\n" + "const a = 1;\n".repeat(40) + "```\n\nTail";
    const deck = buildDeck(text);
    const pages = pagesFor(deck, screen);
    expect(pages.length).toBe(2);
    expect(frameFor(deck, pages, 0).text).toContain("# Code\n\n```ts");
    expect(frameFor(deck, pages, 1).text).toBe("# Code\n\nTail");
    expect(stepAt(deck, text.indexOf("Tail"))).toBe(1);
    expect(pagesFor(deck, { ...screen, height: 3600 })).toHaveLength(1);
  });

  it("does not expose metadata or create empty slides", () => {
    expect(buildDeck("---\ntitle: hidden\n---\n").steps).toEqual([]);
    expect(buildDeck("   \n\n").topics).toEqual([]);
    expect(buildDeck("# Standalone").steps).toHaveLength(1);
    expect(buildDeck("A\n\n---\n\n---\n\nB").steps).toHaveLength(2);
  });

  it("fits a short explanation below ten code lines on a desktop display", () => {
    const code = "## 算法\n\n```ts\n" + "const x = 123;\n".repeat(10) + "```\n\n说明。";
    const deck = buildDeck(code);
    expect(pagesFor(deck, { width: 1100, height: 772, fontSize: 31.68 })).toHaveLength(1);
    expect(pagesFor(deck, { width: 610, height: 412, fontSize: 22 })).toHaveLength(2);
  });
});
