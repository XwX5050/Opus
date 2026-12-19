import { markdown } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import {
  BlockMath,
  InlineDisplayMath,
  InlineMath,
  mathMarkdownExtension,
} from "./mathExtension";

const parse = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [markdown({ extensions: [GFM, mathMarkdownExtension] })],
  });

const nodesNamed = (state: EditorState, name: string) => {
  const nodes: { from: number; to: number; source: string }[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === name) {
        nodes.push({
          from: node.from,
          to: node.to,
          source: state.sliceDoc(node.from, node.to),
        });
      }
    },
  });
  return nodes;
};

describe("mathMarkdownExtension", () => {
  it("adds real InlineMath nodes with exact ranges for multiple adjacent and Unicode formulas", () => {
    const doc = "中文 $x^2$，$α+β$$y$ end";
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath)).toEqual([
      { from: 3, to: 8, source: "$x^2$" },
      { from: 9, to: 14, source: "$α+β$" },
      { from: 14, to: 17, source: "$y$" },
    ]);
  });

  it("parses inline math immediately followed by CJK ideographs without mis-pairing", () => {
    const doc = "其中$x$是变量，$y$表示输出；当$x > 0$时成立；每件商品$x$元；时间复杂度为$O(n)$的算法";
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath).map(({ source }) => source)).toEqual([
      "$x$",
      "$y$",
      "$x > 0$",
      "$x$",
      "$O(n)$",
    ]);
  });

  it("handles escaped dollars, escaped backslashes, and currency before real math", () => {
    const doc = String.raw`\$5 and \\$x^2$ and $a + \$$ and $\text{\$5}$ and cost $5 then $y$ and $5 then $$z$$`;
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath).map(({ source }) => source)).toEqual([
      "$x^2$",
      String.raw`$a + \$$`,
      String.raw`$\text{\$5}$`,
      "$y$",
    ]);
    expect(nodesNamed(state, InlineDisplayMath).map(({ source }) => source)).toEqual([
      "$$z$$",
    ]);
  });

  it.each([
    ["escaped delimiter", String.raw`price \$x$`],
    ["empty delimiters", "empty $$ here"],
    ["unclosed formula", "before $x^2 after"],
    ["space after opener", "$ x$"],
    ["space before closer", "$x $"],
    ["adjacent currency", "$5 and $6"],
    ["currency suffix", "US$5"],
    ["inline double dollars", "before $$x$$ after"],
    ["leading double dollars", "$$x$$"],
    ["embedded double dollars", "a$$x$$b"],
    ["CJK price list", "价格 $5/件，$6/件"],
    ["CJK price range", "机器$5到$10元"],
    ["CJK price with unit", "价格$5元，优惠到$6元"],
    ["math before digit", "$x$5"],
  ])("does not parse %s as InlineMath", (_label, doc) => {
    expect(nodesNamed(parse(doc), InlineMath)).toEqual([]);
  });

  it("parses inline double-dollar formulas as InlineDisplayMath", () => {
    expect(nodesNamed(parse("before $$x$$ after"), InlineDisplayMath).map((n) => n.source))
      .toEqual(["$$x$$"]);
    expect(nodesNamed(parse("a$$x$$b"), InlineDisplayMath).map((n) => n.source))
      .toEqual(["$$x$$"]);
    expect(nodesNamed(parse("$$a$$ + $$b$$"), InlineDisplayMath).map((n) => n.source))
      .toEqual(["$$a$$", "$$b$$"]);
    expect(nodesNamed(parse("$$$$ and $$   $$"), InlineDisplayMath)).toEqual([]);
  });

  it("parses LaTeX paren inline math while keeping escapes, code spans, and URLs safe", () => {
    const doc = [
      String.raw`Formula \(x^2 + y^2\) and \(\) and \\\(z\) and \`\(a\)\``,
      "`\\(code\\)` and [link](https://example.com/\\(a\\))",
    ].join("\n");
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath).map(({ source }) => source)).toEqual([
      String.raw`\(x^2 + y^2\)`,
      String.raw`\(z\)`,
      String.raw`\(a\)`,
    ]);
  });

  it("parses adjacent formulas with touching delimiters", () => {
    const doc = "$x$$y$";
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath)).toEqual([
      { from: 0, to: 3, source: "$x$" },
      { from: 3, to: 6, source: "$y$" },
    ]);
  });

  it("keeps math closed before CJK punctuation", () => {
    const doc = "$x^2$。好";
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath)).toEqual([
      { from: 0, to: 5, source: "$x^2$" },
    ]);
  });

  it("leaves dollar signs inside code spans and fenced code outside math nodes", () => {
    const doc = ["`$inline$`", "", "```txt", "$fenced$", "```", "", "$real$"].join("\n");
    const state = parse(doc);

    expect(nodesNamed(state, InlineMath).map(({ source }) => source)).toEqual(["$real$"]);
  });

  it("adds a real multiline BlockMath node only for independent delimiter lines", () => {
    const doc = ["before", "", "  $$  ", "x^2 +", "y^2", "\t$$", "", "after"].join("\n");
    const state = parse(doc);
    const from = doc.indexOf("$$");
    const to = doc.indexOf("$$", from + 2) + 2;

    expect(nodesNamed(state, BlockMath)).toEqual([
      { from, to, source: doc.slice(from, to) },
    ]);
  });

  it("parses standalone single-line $$...$$ and opener/closer content blocks as BlockMath", () => {
    expect(nodesNamed(parse("$$E = mc^2$$"), BlockMath)).toEqual([
      { from: 0, to: 12, source: "$$E = mc^2$$" },
    ]);
    expect(nodesNamed(parse("  $$ E = mc^2 $$  "), BlockMath)).toEqual([
      { from: 2, to: 16, source: "$$ E = mc^2 $$" },
    ]);

    const multi = "$$\\begin{aligned}\na &= 1 \\\\\nb &= 2\n\\end{aligned}$$";
    expect(nodesNamed(parse(multi), BlockMath)).toEqual([
      { from: 0, to: multi.length, source: multi },
    ]);

    expect(nodesNamed(parse("$$$$"), BlockMath)).toEqual([]);
    expect(nodesNamed(parse("$$   $$"), BlockMath)).toEqual([]);
  });

  it("allows BlockMath to interrupt paragraphs and lists without a blank line", () => {
    const doc1 = "推导如下：\n$$\nE = mc^2\n$$";
    const doc2 = "推导如下：\n$$E = mc^2$$";
    const doc3 = "- item:\n  $$\n  x^2\n  $$";

    expect(nodesNamed(parse(doc1), BlockMath).map((n) => n.source)).toEqual([
      "$$\nE = mc^2\n$$",
    ]);
    expect(nodesNamed(parse(doc2), BlockMath).map((n) => n.source)).toEqual([
      "$$E = mc^2$$",
    ]);
    expect(nodesNamed(parse(doc3), BlockMath).map((n) => n.source)).toEqual([
      "$$\n  x^2\n  $$",
    ]);
  });

  it("parses BlockMath inside blockquotes while keeping QuoteMark children", () => {
    const quoted = "> $$\n> x^2 + y^2\n> $$";
    const state = parse(quoted);
    expect(nodesNamed(state, BlockMath)).toEqual([
      { from: 2, to: quoted.length, source: "$$\n> x^2 + y^2\n> $$" },
    ]);
    expect(nodesNamed(state, "QuoteMark").length).toBeGreaterThanOrEqual(3);

    const nested = "> > $$\n> > x^2\n> > $$";
    expect(nodesNamed(parse(nested), BlockMath)).toEqual([
      { from: 4, to: nested.length, source: "$$\n> > x^2\n> > $$" },
    ]);
  });

  it.each([
    ["$$", "$$"],
    ["\\[", "\\]"],
    ["\\begin{align}", "\\end{align}"],
  ])("ignores % comments containing a %s closer without swallowing the next block", (open, close) => {
    const first = [open, "x = 1 % comment " + close, "+2", close].join("\n");
    const next = "> $$\n> y^2\n> $$";
    const state = parse(first + "\n\n" + next);
    expect(nodesNamed(state, BlockMath).map((node) => node.source)).toEqual([
      first, next.slice(2),
    ]);
    expect(nodesNamed(parse("$$50\\%$$"), BlockMath)).toHaveLength(1);
  });

  it("does not close across a fenced code example or a different quote", () => {
    const doc = "$$\nunfinished\n\n```text\n$$\n```\n\n> $$\n> y\n> $$";
    expect(nodesNamed(parse(doc), BlockMath).map((node) => node.source)).toEqual([
      "$$\n> y\n> $$",
    ]);
  });

  it.each(["cases", "pmatrix", "bmatrix", "matrix", "split", "alignedat"])(
    "recognizes a complete raw %s environment",
    (name) => {
      const source = `\\begin{${name}}\na & b \\\\\nc & d\n\\end{${name}}`;
      expect(nodesNamed(parse(source), BlockMath).map((n) => n.source)).toEqual([source]);
    },
  );

  it("recognizes closed math fences but never treats ordinary LaTeX examples as math", () => {
    const math = "```math\nx^2 + y^2\n```";
    expect(nodesNamed(parse(math), BlockMath).map((n) => n.source)).toEqual([math]);
    expect(nodesNamed(parse("~~~math\nx^2\n~~~"), BlockMath)).toHaveLength(1);
    expect(nodesNamed(parse("```math\nx^2"), BlockMath)).toEqual([]);
    expect(nodesNamed(parse("```latex\n$x$\n```"), BlockMath)).toEqual([]);
  });

  it("parses LaTeX \\[...\\] and raw display math environments as BlockMath", () => {
    const bracketMulti = "\\[\nE = mc^2\n\\]";
    const bracketSingle = "\\[E = mc^2\\]";
    const rawAlign = "\\begin{align}\nx &= 1 \\\\\ny &= 2\n\\end{align}";

    expect(nodesNamed(parse(bracketMulti), BlockMath)).toEqual([
      { from: 0, to: bracketMulti.length, source: bracketMulti },
    ]);
    expect(nodesNamed(parse(bracketSingle), BlockMath)).toEqual([
      { from: 0, to: bracketSingle.length, source: bracketSingle },
    ]);
    expect(nodesNamed(parse(rawAlign), BlockMath)).toEqual([
      { from: 0, to: rawAlign.length, source: rawAlign },
    ]);
    expect(nodesNamed(parse("\\[link\\](url) and \\[1\\] text"), BlockMath)).toEqual([]);
  });

  it.each([
    ["blank lines", "$$\na\n\nb\n$$"],
    ["list-like lines", "$$\na\n- item\nb\n$$"],
    ["quote-like lines", "$$\na\n> quote\nb\n$$"],
  ])("keeps %s inside one BlockMath node", (_label, doc) => {
    const nodes = nodesNamed(parse(doc), BlockMath);
    expect(nodes).toEqual([{ from: 0, to: doc.length, source: doc }]);
  });

  it("does not let prose opening $$ swallow a later math block or fence delimiter", () => {
    const proseThenMath = "$$ 500 元/人\n\n正文\n\n$$\nE = mc^2\n$$";
    expect(nodesNamed(parse(proseThenMath), BlockMath).map((n) => n.source)).toEqual([
      "$$\nE = mc^2\n$$",
    ]);

    const unclosedBeforeFence = "$$\nnot math\n\n```\n$$\n```";
    expect(nodesNamed(parse(unclosedBeforeFence), BlockMath)).toEqual([]);
  });

  it.each([
    ["unclosed block", "before\n\n$$\nx^2"],
    ["non-independent opener", "before $$\nx^2\n$$"],
    ["non-independent closer", "$$\nx^2\n$$ after"],
    ["fenced block", "```\n$$\nx\n$$\n```"],
  ])("does not create BlockMath for %s", (_label, doc) => {
    expect(nodesNamed(parse(doc), BlockMath)).toEqual([]);
  });
});
