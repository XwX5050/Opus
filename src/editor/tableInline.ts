import type { SyntaxNode } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { highlightMarkdownExtension } from "./highlightExtension";
import { hasLinkTarget, inlineClass } from "./inlinePresentation";
import { InlineDisplayMath, InlineMath, mathMarkdownExtension } from "./mathExtension";
import { renderMathElement } from "./mathRender";
import { extractInlineMathSource } from "./mathSyntax";

const cellParser = parser.configure([GFM, highlightMarkdownExtension, mathMarkdownExtension]);
const inlineTokens = /[\\`*_~=\[$<:]|www\./;

// Only generate known spans and text nodes. In particular a link never
// injects an href and HTML inside a cell remains ordinary editable text.
function appendContent(
  parent: HTMLElement,
  source: string,
  node: SyntaxNode,
  from: number,
  to: number,
  renderMath: boolean,
) {
  let cursor = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < from || child.to > to) continue;
    const { name } = child;
    if (child.from > cursor) parent.append(source.slice(cursor, child.from));
    cursor = child.to;
    const raw = source.slice(child.from, child.to);
    if (name === "Escape") {
      parent.append(raw.slice(1));
      continue;
    }
    if (renderMath && (name === InlineMath || name === InlineDisplayMath)) {
      const math = extractInlineMathSource(raw);
      parent.append(renderMathElement(math.source, math.displayMode));
      continue;
    }
    const className = inlineClass(name);
    if (!className || (name === "Link" && !hasLinkTarget(child, raw.at(-1)!))) {
      parent.append(raw);
      continue;
    }
    const span = document.createElement("span");
    span.className = className;
    const start = child.firstChild?.to ?? child.from;
    const end = name === "Link"
      ? child.getChildren("LinkMark")[1].from
      : child.lastChild?.from ?? child.to;
    const content = source.slice(start, end);
    if (name === "InlineCode") {
      span.textContent = content.startsWith(" ") && content.endsWith(" ") && /[^ ]/.test(content)
        ? content.slice(1, -1)
        : content;
    } else if (name === "URL" || name === "Autolink") {
      span.textContent = content;
    } else {
      appendContent(span, source, child, start, end, renderMath);
    }
    parent.append(span);
  }
  if (cursor < to) parent.append(source.slice(cursor, to));
}

// An appended delimiter can change emphasis or invalidate a formula even
// though the preceding characters match. Only retain complete matching
// nodes and their intervening text, in the order appendContent emits them.
function keepInlinePrefix(element: HTMLElement, paragraph: SyntaxNode, previous: string) {
  let old = cellParser.parse("x " + previous).topNode.firstChild?.firstChild;
  let from = 2;
  let kept = 0;
  for (let next = paragraph.firstChild; next && old; next = next.nextSibling) {
    if (next.type !== old.type || next.from !== old.from || next.to !== old.to) break;
    if (next.from > from) kept++;
    kept++;
    from = next.to;
    old = old.nextSibling;
  }
  while (element.childNodes.length > kept) element.lastChild!.remove();
  return from;
}

export function renderCellInlineMarkdown(element: HTMLElement, text: string, renderMath = true, previous?: string) {
  if (!inlineTokens.test(text)) {
    element.replaceChildren(document.createTextNode(text));
    return;
  }
  // Cells are one logical line. Start in a paragraph so a leading '#',
  // fence-like code span or math delimiter cannot become a block node.
  const source = "x " + text;
  const paragraph = cellParser.parse(source).topNode.firstChild!;
  let from = 2;
  if (previous && inlineTokens.test(previous) && text.startsWith(previous)) {
    from = keepInlinePrefix(element, paragraph, previous);
  } else element.replaceChildren();
  appendContent(element, source, paragraph, from, source.length, renderMath);
}
