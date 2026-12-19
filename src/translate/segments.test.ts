import { GFM, parser as markdownParser } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import {
  splitManualSlides,
  splitNaturalBlocks,
} from "../present/presentationPlan";
import {
  MAX_TRANSLATABLE_CHUNK_LENGTH,
  reassembleTranslation,
  splitMarkdownSegments,
  subdivideSegment,
  type Segment,
} from "./segments";

const kinds = (segments: readonly Segment[]): string[] =>
  segments.map((segment) => segment.kind);

const texts = (
  segments: readonly Segment[],
  kind: Segment["kind"],
): string[] =>
  segments.filter((segment) => segment.kind === kind).map((segment) => segment.text);

const joined = (segments: readonly Segment[]): string =>
  segments.map((segment) => segment.text).join("");

/**
 * Sources of every FencedCode node the editor's own parser (lezer markdown
 * with GFM, as `editorExtensions.ts` configures it) finds in `markdown` —
 * the ground truth the two lexical scanners are checked against.
 */
const fencedCodeSources = (markdown: string): string[] => {
  const sources: string[] = [];
  markdownParser.parse(markdown).iterate({
    enter(node) {
      if (node.name === "FencedCode") {
        sources.push(markdown.slice(node.from, node.to));
      }
    },
  });
  return sources;
};

/**
 * Fence lines opened behind list and blockquote markers in any interleaving
 * (`- ```, `> - ```, `- > ```, ...). Every opener below really is a
 * FencedCode node in the editor's parser; `body` is a `---` that would split
 * slides and translate as prose if the fence were missed.
 */
const FENCE_FIXTURES: readonly {
  readonly name: string;
  readonly open: string;
  readonly body: string;
  readonly close: string;
}[] = [
  { name: "a list item", open: "- ```", body: "  ---", close: "  ```" },
  {
    name: "an ordered list item",
    open: "1. ```",
    body: "   ---",
    close: "   ```",
  },
  {
    name: "a nested list item",
    open: "- - ```",
    body: "    ---",
    close: "    ```",
  },
  { name: "a blockquote", open: "> ```", body: "> ---", close: "> ```" },
  {
    name: "nested blockquotes",
    open: "> > ```",
    body: "> > ---",
    close: "> > ```",
  },
  {
    name: "a list item in a blockquote",
    open: "> - ```",
    body: ">   ---",
    close: ">   ```",
  },
  {
    name: "a blockquote in a list item",
    open: "- > ```",
    body: "  > ---",
    close: "  > ```",
  },
  {
    name: "a list item in a blockquote in a list item",
    open: "- > - ```",
    body: "  >   ---",
    close: "  >   ```",
  },
  {
    name: "a list item in nested blockquotes",
    open: "> > - ```",
    body: "> >   ---",
    close: "> >   ```",
  },
  {
    name: "a star-marker list item in a blockquote",
    open: "* > ```",
    body: "  > ---",
    close: "  > ```",
  },
];

/**
 * Backtick fence info strings may not contain a backtick (CommonMark); the
 * editor's parser reads these lines as ordinary prose, and both scanners
 * must too instead of opening a fence that swallows the rest of the
 * document.
 */
const NON_FENCE_LINES = [
  "``` ```",
  "```ts`x`",
  "> ```ts`x`",
  "- ``` ```",
  "- > ``` ```",
  "> - ```ts`x`",
];

describe("splitMarkdownSegments", () => {
  it("splits plain text into paragraph blocks separated by blank lines", () => {
    const doc = "first\nline\n\nsecond para\n";
    const segments = splitMarkdownSegments(doc);
    expect(kinds(segments)).toEqual([
      "translatable",
      "protected",
      "translatable",
    ]);
    expect(texts(segments, "translatable")).toEqual([
      "first\nline\n",
      "second para\n",
    ]);
    expect(texts(segments, "protected")).toEqual(["\n"]);
    expect(joined(segments)).toBe(doc);
  });

  it("returns no segments for an empty document", () => {
    expect(splitMarkdownSegments("")).toEqual([]);
  });

  it("keeps blank-only documents lossless", () => {
    expect(splitMarkdownSegments("\n\n")).toEqual([
      { kind: "protected", text: "\n\n" },
    ]);
  });

  it("protects YAML frontmatter at the document start", () => {
    const doc = "---\ntitle: 标题\ntags: [a, b]\n---\n\nbody\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments).toEqual([
      { kind: "protected", text: "---\ntitle: 标题\ntags: [a, b]\n---\n" },
      { kind: "protected", text: "\n" },
      { kind: "translatable", text: "body\n" },
    ]);
  });

  it("protects an unclosed frontmatter block to the end of the document", () => {
    const doc = "---\ntitle: 标题\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "protected", text: doc },
    ]);
  });

  it("does not treat a mid-document --- line as frontmatter", () => {
    const segments = splitMarkdownSegments("text\n\n---\n");
    expect(texts(segments, "translatable")).toEqual(["text\n", "---\n"]);
  });

  it("protects ``` fenced code blocks including their fences", () => {
    const doc = "```ts\nconst x = 1;\n```\n\nafter\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "```ts\nconst x = 1;\n```\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "after\n" });
    expect(joined(segments)).toBe(doc);
  });

  it("protects ~~~ fenced code blocks", () => {
    const doc = "~~~\ncode\n~~~\nafter\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({ kind: "protected", text: "~~~\ncode\n~~~\n" });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "after\n" });
  });

  it("protects an unclosed fence to the end of the document", () => {
    const doc = "```\ncode line\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "protected", text: doc },
    ]);
  });

  it("requires the closing fence to use the same char and length", () => {
    const shorter = "````\na\n```\nb\n````\n";
    expect(splitMarkdownSegments(shorter)).toEqual([
      { kind: "protected", text: shorter },
    ]);
    const different = "```\n~~~\n```\n";
    expect(splitMarkdownSegments(different)).toEqual([
      { kind: "protected", text: different },
    ]);
  });

  it("does not treat a fence line with trailing content as a closing fence", () => {
    const doc = "~~~text\ncode one\n~~~not-a-closing-fence\ncode two\n~~~\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments).toEqual([{ kind: "protected", text: doc }]);
    expect(joined(segments)).toBe(doc);

    const backticks = "```\ncode\n``` suffix\nmore code\n```\n\nafter\n";
    const tickSegments = splitMarkdownSegments(backticks);
    expect(tickSegments[0]).toEqual({
      kind: "protected",
      text: "```\ncode\n``` suffix\nmore code\n```\n",
    });
    expect(tickSegments.at(-1)).toEqual({
      kind: "translatable",
      text: "after\n",
    });
  });

  it("does not open a backtick fence whose info string contains a backtick", () => {
    // CommonMark forbids backticks in a backtick fence's info string — the
    // rule exists so inline code is not read as a fence opener. These lines
    // are ordinary prose; treating them as fences would swallow (and never
    // translate) the rest of the document.
    const spaced = "``` ```\n后续段落\n";
    expect(splitMarkdownSegments(spaced)).toEqual([
      { kind: "translatable", text: spaced },
    ]);

    const tagged = "```ts`x`\n后续段落\n";
    expect(splitMarkdownSegments(tagged)).toEqual([
      { kind: "translatable", text: tagged },
    ]);

    const quoted = "> ```ts`x`\n> 后续段落\n";
    expect(splitMarkdownSegments(quoted)).toEqual([
      { kind: "translatable", text: quoted },
    ]);
  });

  it("keeps translating after a backtick run with an invalid info string", () => {
    const doc = "``` ```\n\n正文\n\n```ts\nconst x = 1;\n```\n\n尾段\n";
    const segments = splitMarkdownSegments(doc);
    expect(texts(segments, "translatable")).toEqual([
      "``` ```\n",
      "正文\n",
      "尾段\n",
    ]);
    // The genuine fence further down still protects its code.
    expect(texts(segments, "protected")).toContain(
      "```ts\nconst x = 1;\n```\n",
    );
    expect(joined(segments)).toBe(doc);
  });

  it("still opens tilde fences whose info string contains a backtick", () => {
    const doc = "~~~ts`x`\ncode\n~~~\nafter\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "~~~ts`x`\ncode\n~~~\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "after\n" });
    expect(joined(segments)).toBe(doc);
  });

  it("accepts trailing spaces or tabs on a closing fence line", () => {
    const spaces = "```\ncode\n```  \nafter\n";
    const spaceSegments = splitMarkdownSegments(spaces);
    expect(spaceSegments[0]).toEqual({
      kind: "protected",
      text: "```\ncode\n```  \n",
    });
    expect(spaceSegments.at(-1)).toEqual({
      kind: "translatable",
      text: "after\n",
    });

    const tabs = "~~~\ncode\n~~~\t\n";
    expect(splitMarkdownSegments(tabs)).toEqual([
      { kind: "protected", text: tabs },
    ]);
    // A trailing-space close at EOF without a final newline closes too.
    const eof = "```\ncode\n```   ";
    expect(splitMarkdownSegments(eof)).toEqual([
      { kind: "protected", text: eof },
    ]);
  });

  it("protects fenced code inside a blockquote including its markers", () => {
    const doc = "> ~~~text\n> code inside a blockquote\n> ~~~\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments).toEqual([{ kind: "protected", text: doc }]);
    expect(joined(segments)).toBe(doc);
  });

  it("keeps blockquoted fenced code protected, later paragraphs translatable", () => {
    const doc = "> ```ts\n> const x = 1;\n> ```\n\nafter\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "> ```ts\n> const x = 1;\n> ```\n",
    });
    expect(texts(segments, "protected")).toContain("\n");
    expect(texts(segments, "translatable")).toEqual(["after\n"]);
    expect(joined(segments)).toBe(doc);
  });

  it("protects fences nested inside nested blockquotes", () => {
    const doc = "> > ```\n> > code\n> > ```\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "protected", text: doc },
    ]);
  });

  it("closes a quoted fence only at its own blockquote depth", () => {
    // A deeper marker run inside a depth-1 fence is code content, never the
    // close (mirrors the editor's CommonMark parser).
    const deeper = "> ```\n> code\n> > ```\n> more\n> ```\nrest\n";
    const deeperSegments = splitMarkdownSegments(deeper);
    expect(deeperSegments).toEqual([
      {
        kind: "protected",
        text: "> ```\n> code\n> > ```\n> more\n> ```\n",
      },
      { kind: "translatable", text: "rest\n" },
    ]);
    expect(joined(deeperSegments)).toBe(deeper);

    // A shallower marker run does not close a depth-2 fence either: the
    // fence runs on (everything stays code, as in the editor).
    const shallower = "> > ```\n> > code\n> ```\n> rest\n";
    const shallowerSegments = splitMarkdownSegments(shallower);
    expect(shallowerSegments).toEqual([
      { kind: "protected", text: shallower },
    ]);
    expect(joined(shallowerSegments)).toBe(shallower);
  });

  it("translates text after a quoted fence closed at its own depth", () => {
    const doc = "> > ```\n> > code\n> > ```\n> rest\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "> > ```\n> > code\n> > ```\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "> rest\n" });
    expect(joined(segments)).toBe(doc);
  });

  it("keeps a quoted fence-line with trailing content inside the fence", () => {
    const doc = "> ```\n> code\n> ```extra\n> more\n> ```\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "protected", text: doc },
    ]);
  });

  it("does not close a top-level fence with a blockquoted fence-looking line", () => {
    const doc = "```\nx\n> ```\ny\n```\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments).toEqual([{ kind: "protected", text: doc }]);
    expect(joined(segments)).toBe(doc);
  });

  // A fence opened behind a list marker, a blockquote marker, or any
  // interleaving of the two (`- ```, `> - ```, `- > - ```) is a code block
  // inside those containers (CommonMark), so its code must never be
  // translated. presentationPlan.ts shields the same lines from slide
  // splitting; the tests below pin the shared marker-prefix and info-string
  // semantics of the two scanners against the editor's own GFM parser.
  it("protects a fence opened on a list item's marker line", () => {
    const bullet = "- ```python\n  const x = 1\n  ```\n\n后续段落\n";
    const bulletSegments = splitMarkdownSegments(bullet);
    expect(bulletSegments).toEqual([
      { kind: "protected", text: "- ```python\n  const x = 1\n  ```\n" },
      { kind: "protected", text: "\n" },
      { kind: "translatable", text: "后续段落\n" },
    ]);
    expect(joined(bulletSegments)).toBe(bullet);

    const ordered = "1. ```\n   const y = 2\n   ```\n\n尾段\n";
    expect(splitMarkdownSegments(ordered)).toEqual([
      { kind: "protected", text: "1. ```\n   const y = 2\n   ```\n" },
      { kind: "protected", text: "\n" },
      { kind: "translatable", text: "尾段\n" },
    ]);
  });

  it("protects a list-item fence opened under a blockquote prefix", () => {
    const doc = "> - ```\n>   const x = 1\n>   ```\n\n> 后续\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments).toEqual([
      { kind: "protected", text: "> - ```\n>   const x = 1\n>   ```\n" },
      { kind: "protected", text: "\n" },
      { kind: "translatable", text: "> 后续\n" },
    ]);
    expect(joined(segments)).toBe(doc);
  });

  it("keeps a list-item fence whole across blank lines and --- lines", () => {
    // The --- is code inside the fence, not a paragraph to translate.
    const doc = "A\n\n- ```\n\n  ---\n  ```\n\nB\n";
    const segments = splitMarkdownSegments(doc);
    expect(texts(segments, "translatable")).toEqual(["A\n", "B\n"]);
    expect(texts(segments, "protected")).toContain(
      "- ```\n\n  ---\n  ```\n",
    );
    expect(joined(segments)).toBe(doc);
  });

  it("requires whitespace after a list marker before a fence opens", () => {
    // Without a space the line is not a list item (CommonMark), so the text
    // stays translatable; only the dangling fence line is protected.
    const doc = "-```\n  x\n  ```\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "translatable", text: "-```\n  x\n" },
      { kind: "protected", text: "  ```\n" },
    ]);
  });

  it("does not open a list-item backtick fence whose info string contains a backtick", () => {
    const spaced = "- ``` ```\n后续段落\n";
    expect(splitMarkdownSegments(spaced)).toEqual([
      { kind: "translatable", text: spaced },
    ]);

    // Tilde fences allow a backtick in the info string, list prefix included.
    const tilde = "- ~~~ts`x`\n  x\n  ~~~\n";
    expect(splitMarkdownSegments(tilde)).toEqual([
      { kind: "protected", text: tilde },
    ]);
  });

  it.each(FENCE_FIXTURES)(
    "protects a fence opened in $name exactly like presentationPlan and lezer",
    (fixture) => {
      // No trailing newline: presentation blocks are trimmed, protected
      // segments are not, and both must contain this region intact.
      const fenceRegion = `${fixture.open}\n${fixture.body}\n${fixture.close}`;
      const doc = `A\n\n${fenceRegion}\n\n---\n\nB\n`;

      // Ground truth: the editor's parser reads the opener as a fence whose
      // code covers the --- body and ends before the top-level separator.
      const fenced = fencedCodeSources(doc);
      expect(fenced).toHaveLength(1);
      expect(fenced[0]).toContain(fixture.body);
      expect(fenced[0]).not.toContain("B");

      const segments = splitMarkdownSegments(doc);
      expect(
        texts(segments, "protected").filter((text) =>
          text.includes(fenceRegion),
        ),
      ).toHaveLength(1);
      // The translator has no separator concept, so the top-level --- stays an
      // ordinary translatable line; only the fenced region is shielded.
      expect(texts(segments, "translatable")).toEqual(["A\n", "---\n", "B\n"]);
      expect(joined(segments)).toBe(doc);

      // The same document through the slide scanner: one protected block, and
      // the top-level --- still splits.
      expect(
        splitNaturalBlocks(doc).filter((block) =>
          block.includes(fenceRegion),
        ),
      ).toHaveLength(1);
      expect(splitManualSlides(doc)).toEqual([`A\n\n${fenceRegion}`, "B"]);
    },
  );

  it.each(NON_FENCE_LINES)(
    "leaves the info-string line %s as prose in both scanners",
    (line) => {
      const doc = `A\n\n${line}\n后续\n\n---\n\nB\n`;
      expect(fencedCodeSources(doc)).toEqual([]);

      const segments = splitMarkdownSegments(doc);
      expect(texts(segments, "translatable")).toEqual([
        "A\n",
        `${line}\n后续\n`,
        "---\n",
        "B\n",
      ]);
      expect(joined(segments)).toBe(doc);

      // The line stays prose in its own block, and the separator still splits.
      expect(splitNaturalBlocks(doc)).toEqual([
        "A",
        `${line}\n后续`,
        "---",
        "B",
      ]);
      expect(splitManualSlides(doc)).toEqual([`A\n\n${line}\n后续`, "B"]);
    },
  );

  it("protects whole-block display math including the delimiters", () => {
    const doc = "$$\nE = mc^2\n$$\n\ntext\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "$$\nE = mc^2\n$$\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "text\n" });
  });

  it("protects standalone one-line display equations", () => {
    const doc = "$$ E = mc^2 $$\n\nmore\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "$$ E = mc^2 $$\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "more\n" });
  });

  it.each([
    "\\[\n\\text{meaning} = x\n\\]",
    "\\begin{align}\nx &= 1 % \\end{align}\n\\end{align}",
    "> $$\n> \\text{value}\n> $$",
    "$$x=y\n+\\text{value}$$",
  ])("keeps the display block intact in translation and slides: %s", (math) => {
    const doc = "Before\n" + math + "\nAfter\n";
    const segments = splitMarkdownSegments(doc);
    expect(joined(segments)).toBe(doc);
    expect(texts(segments, "translatable")).toEqual(["Before\n", "After\n"]);
    expect(splitNaturalBlocks(doc)).toEqual(["Before", math, "After"]);
  });

  it("does not treat prose such as `$$ 500 元/人` as a math block", () => {
    const doc = "$$ 500 元/人\n\n后面这段也要翻译\n";
    const segments = splitMarkdownSegments(doc);
    expect(texts(segments, "translatable")).toEqual([
      "$$ 500 元/人\n",
      "后面这段也要翻译\n",
    ]);
    expect(joined(segments)).toBe(doc);
  });

  it("protects an unclosed display math block to the end of the document", () => {
    const doc = "$$\nE = mc^2\n";
    expect(splitMarkdownSegments(doc)).toEqual([
      { kind: "protected", text: doc },
    ]);
  });

  it("protects HTML comment blocks", () => {
    const doc = "<!--\n这是注释\n-->\n\ntext\n";
    const segments = splitMarkdownSegments(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "<!--\n这是注释\n-->\n",
    });
    expect(segments.at(-1)).toEqual({ kind: "translatable", text: "text\n" });
  });

  it("protects single-line comments and unclosed comment blocks", () => {
    expect(splitMarkdownSegments("<!-- note -->\n")).toEqual([
      { kind: "protected", text: "<!-- note -->\n" },
    ]);
    const unclosed = "<!--\nnote\n";
    expect(splitMarkdownSegments(unclosed)).toEqual([
      { kind: "protected", text: unclosed },
    ]);
  });

  it("only treats a line-start `<!--` as a comment block opener", () => {
    const doc = "text with <!-- inline marker\n\n<!--\n注释\n-->\n";
    const segments = splitMarkdownSegments(doc);
    expect(texts(segments, "translatable")).toEqual([
      "text with <!-- inline marker\n",
    ]);
    expect(
      segments.some(
        (segment) =>
          segment.kind === "protected" && segment.text.includes("注释"),
      ),
    ).toBe(true);
    expect(joined(segments)).toBe(doc);
  });

  it("splits CRLF documents losslessly", () => {
    const doc = "---\r\ntitle: X\r\n---\r\n\r\nbody\r\n";
    const segments = splitMarkdownSegments(doc);
    expect(joined(segments)).toBe(doc);
    expect(segments[0]).toEqual({
      kind: "protected",
      text: "---\r\ntitle: X\r\n---\r\n",
    });
    expect(texts(segments, "translatable")).toEqual(["body\r\n"]);
  });

  it("handles a document mixing every protected block type", () => {
    const doc =
      [
        "---",
        "title: T",
        "---",
        "",
        "# Heading",
        "",
        "```rust",
        "fn main() {}",
        "```",
        "",
        "$$",
        "a^2 + b^2 = c^2",
        "$$",
        "",
        "<!--",
        "hidden",
        "-->",
        "",
        "tail",
      ].join("\n") + "\n";
    const segments = splitMarkdownSegments(doc);
    expect(kinds(segments)).toEqual([
      "protected", // frontmatter
      "protected", // blank
      "translatable", // heading
      "protected", // blank
      "protected", // fence
      "protected", // blank
      "protected", // math
      "protected", // blank
      "protected", // comment
      "protected", // blank
      "translatable", // tail
    ]);
    expect(texts(segments, "translatable")).toEqual(["# Heading\n", "tail\n"]);
    expect(joined(segments)).toBe(doc);
  });
});

describe("subdivideSegment", () => {
  it("never splits a supplementary character at the request boundary", () => {
    const text = "a".repeat(599) + "💡" + "b".repeat(50);
    const chunks = subdivideSegment(text);
    expect(chunks.join("")).toBe(text);
    expect(chunks[0]).toBe("a".repeat(599));
    expect(chunks[1].startsWith("💡")).toBe(true);
  });
  it("returns the text unchanged when it fits the limit", () => {
    const text = "a\nb\n" + "c".repeat(100) + "\n";
    expect(subdivideSegment(text)).toEqual([text]);
    expect(
      subdivideSegment("x".repeat(MAX_TRANSLATABLE_CHUNK_LENGTH)),
    ).toEqual(["x".repeat(MAX_TRANSLATABLE_CHUNK_LENGTH)]);
  });

  it("splits an over-long paragraph along line boundaries", () => {
    const line = "l".repeat(300) + "\n"; // 301 chars
    const text = line.repeat(6); // 1806 chars
    const chunks = subdivideSegment(text);
    // Two lines (602 chars) no longer fit under the 600-char target, so each
    // 301-char line stays intact as its own chunk.
    expect(chunks).toEqual([
      line,
      line,
      line,
      line,
      line,
      line,
    ]);
    expect(chunks.join("")).toBe(text);
  });

  it("splits an over-long single line at sentence boundaries", () => {
    const sentence = "句".repeat(300) + "。"; // 301 chars
    const text = sentence.repeat(5) + "\n"; // 1506 chars
    const chunks = subdivideSegment(text);
    // Two sentences (602 chars) exceed the 600-char target, so each sentence
    // becomes its own chunk and the last one carries the trailing newline.
    expect(chunks).toEqual([
      sentence,
      sentence,
      sentence,
      sentence,
      sentence + "\n",
    ]);
    expect(chunks.join("")).toBe(text);
    expect(
      chunks.every(
        (chunk) => chunk.length <= MAX_TRANSLATABLE_CHUNK_LENGTH,
      ),
    ).toBe(true);
  });

  it("hard-splits a sentence longer than the limit as a last resort", () => {
    const text = "x".repeat(5000) + "\n";
    const chunks = subdivideSegment(text);
    expect(chunks).toEqual([
      ...Array.from({ length: 8 }, () => "x".repeat(600)),
      "x".repeat(200) + "\n",
    ]);
    expect(chunks.join("")).toBe(text);
    expect(
      chunks.every(
        (chunk) => chunk.length <= MAX_TRANSLATABLE_CHUNK_LENGTH,
      ),
    ).toBe(true);
  });

  it("splits consecutive over-long lines independently", () => {
    const text = "x".repeat(1600) + "\n" + "y".repeat(1700) + "\n";
    expect(subdivideSegment(text)).toEqual([
      "x".repeat(600),
      "x".repeat(600),
      "x".repeat(400) + "\n",
      "y".repeat(600),
      "y".repeat(600),
      "y".repeat(500) + "\n",
    ]);
  });

  it("never hard-splits across a placeholder token", () => {
    // 600-character cuts land inside ⟪1⟫ (positions 595-599) on the first
    // split and directly after ⟫ on the next; both must leave the token whole.
    const text = "x".repeat(598) + "⟪1⟫" + "y".repeat(400);
    const chunks = subdivideSegment(text);
    expect(chunks).toEqual([
      "x".repeat(598),
      "⟪1⟫" + "y".repeat(400),
    ]);
    expect(chunks.join("")).toBe(text);
    // A token ending exactly at the naive cut boundary stays in one chunk too.
    const around = subdivideSegment("x".repeat(597) + "⟪1⟫" + "y".repeat(400));
    expect(around).toEqual([
      "x".repeat(597) + "⟪1⟫",
      "y".repeat(400),
    ]);
    expect(around.join("")).toBe("x".repeat(597) + "⟪1⟫" + "y".repeat(400));
  });

  it("honors an explicit maxLength", () => {
    expect(subdivideSegment("aaaa\nbbbb\ncccc\n", 10)).toEqual([
      "aaaa\nbbbb\n",
      "cccc\n",
    ]);
    expect(subdivideSegment("x".repeat(12), 5)).toEqual([
      "x".repeat(5),
      "x".repeat(5),
      "xx",
    ]);
    expect(subdivideSegment("甲。乙。丙。", 3)).toEqual(["甲。", "乙。", "丙。"]);
  });

  it("is lossless for mixed paragraphs, sentence-split lines and CRLF", () => {
    const text =
      "短行\n" +
      "medium line with text\n".repeat(3) +
      ("句".repeat(600) + "。").repeat(4) +
      "又一段。\n" +
      "结尾\r\n";
    const chunks = subdivideSegment(text);
    expect(chunks.join("")).toBe(text);
    expect(
      chunks.every(
        (chunk) => chunk.length <= MAX_TRANSLATABLE_CHUNK_LENGTH,
      ),
    ).toBe(true);
  });
});

describe("reassembleTranslation", () => {
  it("fills translations into translatable segments in order", () => {
    const doc = "para one\n\n```ts\ncode\n```\n\npara two\n";
    const segments = splitMarkdownSegments(doc);
    const result = reassembleTranslation(segments, ["第一段", "第二段"]);
    // Translations replace the whole block, including its trailing newline;
    // `translateDocument` is responsible for restoring line breaks.
    expect(result).toBe("第一段\n```ts\ncode\n```\n\n第二段");
  });

  it("falls back to the original text when a translation is missing", () => {
    const doc = "one\n\ntwo\n";
    const segments = splitMarkdownSegments(doc);
    expect(reassembleTranslation(segments, ["只译一段"])).toBe(
      "只译一段\ntwo\n",
    );
  });
});
