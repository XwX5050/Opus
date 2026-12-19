import { GFM, parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { frontmatterMarkdownExtension } from "../editor/frontmatterExtension";
import { mathMarkdownExtension } from "../editor/mathExtension";
import { packBlocksByHeight } from "./presentationPlan";

// No nested code-language loading is needed to find structural boundaries.
const grammar = parser.configure([GFM, frontmatterMarkdownExtension, mathMarkdownExtension]);
const heading = /^(?:ATX|Setext)Heading([1-6])$/;
type Kind = "text" | "list" | "quote" | "code" | "formula" | "image" | "table";

interface Span {
  from: number;
  to: number;
}

interface Hidden extends Span {
  offset: number;
  note?: string;
}

export interface Topic extends Span {
  title: string;
  headingEnd: number;
  first: number;
  last: number;
  notes: string;
}

export interface Step extends Span {
  kind: Kind;
  topic: number;
  firstRow: number;
  endRow: number;
}

export interface Deck {
  text: string;
  topics: Topic[];
  steps: Step[];
  hidden: Hidden[];
  manual: boolean;
  lineWidths: Float32Array;
}

export interface Frame {
  text: string;
  focus: Span;
  headingEnd: number;
  illustration?: string;
  badge?: string;
  multiple?: boolean;
}

export interface Page {
  first: number;
  last: number;
}

export interface StageSize {
  width: number;
  height: number;
  fontSize: number;
}

/** Index of the last value <= position. Repeated paragraphs are distinct. */
export function preceding<T>(items: readonly T[], position: number, at: (item: T) => number) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (at(items[mid]) <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export function sourceOffset(deck: Deck, visible: number): number {
  const cut = deck.hidden[preceding(deck.hidden, visible, h => h.offset)];
  return cut ? visible + cut.to - cut.offset : visible;
}

export function visibleOffset(deck: Deck, source: number): number {
  const cut = deck.hidden[preceding(deck.hidden, source, h => h.from)];
  return cut ? cut.offset + Math.max(0, source - cut.to) : source;
}

export function stepAt(deck: Deck, source: number): number {
  const offset = visibleOffset(deck, source);
  return Math.max(0, preceding(deck.steps, offset, step => {
    const topic = deck.topics[step.topic];
    return step.from === deck.steps[topic.first].from ? topic.from : step.from;
  }));
}

function hidePrivateText(source: string, root: SyntaxNode) {
  const hidden: Hidden[] = [];
  let end = 0, length = 0;
  const pieces: string[] = [];
  if (source.startsWith("---") || source.includes("<!--")) {
    root.toTree().iterate({
      enter(node) {
        if (node.name === "FencedCode" || node.name === "CodeBlock" ||
            node.name === "InlineCode" || node.name === "BlockMath") return false;
        if (node.name !== "FrontMatter" && node.name !== "CommentBlock" && node.name !== "Comment") return;
        const raw = source.slice(node.from, node.to);
        const note = /^<!--\s*(?:notes?|备注)\s*[:：]\s*([\s\S]*?)(?:-->|$)/i.exec(raw)?.[1]?.trim();
        const saved = source.slice(end, node.from);
        pieces.push(saved);
        length += saved.length;
        end = node.to;
        if (node.name !== "Comment" && source[end] === "\n") end++;
        hidden.push({ from: node.from, to: end, offset: length, note });
        return false;
      },
    });
  }
  return { text: hidden.length ? pieces.join("") + source.slice(end) : source, hidden };
}

function blockKind(node: SyntaxNode): Kind {
  switch (node.name) {
    case "FencedCode":
    case "CodeBlock": return "code";
    case "BlockMath": return "formula";
    case "Blockquote": return "quote";
    case "Table": return "table";
    case "ListItem": return "list";
    default: return node.firstChild?.name === "Image" &&
        node.from === node.firstChild.from && node.to === node.firstChild.to ? "image" : "text";
  }
}

function titleText(deck: Deck, node: SyntaxNode): string {
  const first = node.firstChild, last = node.lastChild;
  const start = first?.name === "HeaderMark" && first.from === node.from ? first.to : node.from;
  const end = last?.name === "HeaderMark" && last.from >= start ? last.from : node.to;
  return deck.text.slice(visibleOffset(deck, start), visibleOffset(deck, end))
    .trim().replace(/\s+/g, " ") || "无标题";
}

export function buildDeck(source: string): Deck {
  const root = grammar.parse(source).topNode;
  const { text, hidden } = hidePrivateText(source, root);
  const steps: Step[] = [];
  const topics: Topic[] = [];
  const widths: number[] = [];
  const deck: Deck = { text, hidden, steps, topics, manual: false, lineWidths: new Float32Array() };
  const divider = (node: SyntaxNode) => node.name === "HorizontalRule" &&
    /^-(?:[ \t]*-){2,}[ \t]*$/.test(source.slice(node.from, node.to));
  for (let n = root.firstChild; n; n = n.nextSibling) {
    if (divider(n)) {
      deck.manual = true;
      break;
    }
  }

  let topic: Topic | null = null;
  let subhead: number | undefined;
  const push = (from: number, to: number, kind: Kind) => {
    if (!topic || to <= from) return;
    // Measure each row once during planning (in the worker for big files).
    // Repacking on a resize must not split and rescan the document.
    const firstRow = widths.length;
    let width = 0;
    for (let i = from; i < to; i++) {
      const ch = text.charCodeAt(i);
      if (ch === 10) {
        widths.push(width);
        width = 0;
      } else if (ch < 128) width += ch === 9 ? 2.16 : .54;
      else if (ch < 0xdc00 || ch > 0xdfff) width++;
    }
    widths.push(width);
    steps.push({ topic: topics.length - 1, from, to, kind, firstRow, endRow: widths.length });
    topic.last = steps.length - 1;
    topic.to = to;
  };
  const finish = () => {
    if (topic && subhead !== undefined) push(subhead, topic.to, "text");
    if (topic && topic.last < topic.first) push(topic.from, topic.headingEnd, "text");
    topic = null;
    subhead = undefined;
  };
  const add = (node: SyntaxNode) => {
    const line = source.lastIndexOf("\n", node.from - 1) + 1;
    const from = visibleOffset(deck, line);
    const to = visibleOffset(deck, node.to);
    if (to <= from || !text.slice(from, to).trim()) return;
    const level = Number(heading.exec(node.name)?.[1] ?? 0);
    if (topic && !deck.manual && level && level <= 2) finish();
    if (!topic) {
      topic = {
        title: level ? titleText(deck, node) : text.slice(from, Math.min(from + 54, to)).split("\n")[0].trim(),
        first: steps.length, last: steps.length - 1,
        from, to, headingEnd: level ? to : from, notes: "",
      };
      topics.push(topic);
      if (level) return;
    }
    if (level) {
      subhead ??= from;
      topic.to = to;
      return;
    }
    push(subhead ?? from, to, blockKind(node));
    subhead = undefined;
  };

  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.name === "FrontMatter" || node.name === "CommentBlock") continue;
    if (divider(node)) {
      finish();
    } else if (node.name === "OrderedList" || node.name === "BulletList") {
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if (item.name === "ListItem") add(item);
      }
    } else {
      add(node);
    }
  }
  finish();
  deck.lineWidths = Float32Array.from(widths);
  for (const cut of hidden) {
    if (!cut.note || !topics.length) continue;
    const owner = topics[Math.max(0, preceding(topics, cut.offset, t => t.from))];
    owner.notes += (owner.notes ? "\n" : "") + cut.note;
  }
  return deck;
}

/** Repacking changes pages, never the step/paragraph that a reader is on. */
export function pagesFor(deck: Deck, size: StageSize): Page[] {
  const { fontSize, height, width } = size;
  const line = fontSize * 1.6;
  const columns = Math.max(8, Math.floor(width / fontSize));
  const estimate = (step: Step) => {
    if (step.kind === "image") return height * (size.width >= 780 ? .42 : .54);
    if (step.kind === "formula") return line * 2.4;
    let count = 0;
    for (let row = step.firstRow; row < step.endRow; row++) {
      count += Math.max(1, Math.ceil(deck.lineWidths[row] / columns));
    }
    if (step.kind === "code") return line * (count * .84 + .4);
    return line * (count + .55);
  };
  const pages: Page[] = [];
  for (const topic of deck.topics) {
    const budget = Math.max(line * 2, height - (topic.headingEnd > topic.from ? line * 2.25 : 0));
    const items = deck.steps.slice(topic.first, topic.last + 1);
    let first = topic.first;
    for (const group of packBlocksByHeight(items, estimate, budget)) {
      pages.push({ first, last: first + group.length - 1 });
      first += group.length;
    }
  }
  return pages;
}

export const pageOf = (pages: Page[], at: number) =>
  Math.max(0, preceding(pages, at, p => p.first));

/** Exclude unrevealed content even from select-all, copy and the audience. */
export function frameFor(deck: Deck, pages: Page[], at: number, start?: number, wide = false): Frame {
  const current = deck.steps[at];
  if (!current) return { text: "", focus: { from: 0, to: 0 }, headingEnd: 0 };
  const topic = deck.topics[current.topic];
  const page = pages[pageOf(pages, at)];
  const firstIndex = start ?? page.first;
  const first = deck.steps[firstIndex];
  const title = first.from === topic.from ? "" : deck.text.slice(topic.from, topic.headingEnd);
  const prefix = title ? title + "\n\n" : "";
  let text = prefix + deck.text.slice(first.from, current.to);
  let focusFrom = prefix.length + current.from - first.from;
  let illustration: string | undefined;
  // Only move a standalone image. Inline images, tables and code keep their
  // document layout. The second column never reveals a future step.
  if (wide && firstIndex < at) {
    const visible = deck.steps.slice(firstIndex, at + 1);
    const images = visible.filter(s => s.kind === "image");
    if (images.length === 1 && visible.every(s => ["image", "text", "quote"].includes(s.kind))) {
      const image = images[0];
      const left = deck.text.slice(first.from, image.from).trimEnd();
      const right = deck.text.slice(image.to, current.to).replace(/^\n+/, "");
      if (left.length + right.length <= 250) {
        illustration = deck.text.slice(image.from, image.to);
        text = prefix + [left, right].filter(Boolean).join("\n\n");
        focusFrom = current === image ? prefix.length : text.length - (current.to - current.from);
      }
    }
  }
  const number = (n: number) => String(n).padStart(2, "0");
  return {
    text,
    focus: { from: focusFrom, to: text.length },
    headingEnd: title.length,
    illustration,
    multiple: page.last > page.first,
    badge: title && deck.topics.length > 1
      ? `${number(current.topic + 1)} / ${number(deck.topics.length)}` : undefined,
  };
}
