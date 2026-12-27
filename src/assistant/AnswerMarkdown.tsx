import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { TreeFragment, type SyntaxNode, type Tree } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { BlockMath, mathMarkdownExtension } from "../editor/mathExtension";
import { extractBlockMathSource, stripBlockquotePrefix } from "../editor/mathSyntax";
import { renderMathElement } from "../editor/mathRender";
import { renderCellInlineMarkdown } from "../editor/tableInline";
import AnswerCode from "./AnswerCode";
import AnswerTable from "./AnswerTable";
import "../editor/livePreviewRefinements.css";
import "./answerMarkdown.css";

const markdown = parser.configure([GFM, mathMarkdownExtension]);

// The editor's inline renderer only creates text and known spans. Never
// resolve a link, load a remote image or insert model-supplied HTML.
function Inline({ text, math = false }: { text: string; math?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (math) ref.current!.replaceChildren(renderMathElement(extractBlockMathSource(text), true));
    else renderCellInlineMarkdown(ref.current!, text, true, previous.current);
    previous.current = math ? undefined : text;
  }, [text, math]);
  return <span ref={ref} />;
}

// Lezer excludes the first quote prefix from a paragraph or comment, but
// keeps the markers on continuation lines inside the node's source range.
function unquote(raw: string, quoteDepth: number) {
  if (!quoteDepth || !raw.includes("\n")) return raw;
  return raw.split("\n").map((line, i) =>
    i ? stripBlockquotePrefix(line, quoteDepth)?.content ?? line : line,
  ).join("\n");
}

type RenderedBlocks = Map<number, { name: string; to: number; view: ReactNode }>;

function blocks(parent: SyntaxNode, text: string, cache?: RenderedBlocks, depth = 0, quoteDepth = 0): ReactNode {
  if (depth > 12) return text.slice(parent.from, parent.to);
  const children: ReactNode[] = [];
  const cardClass = (kind: string) => quoteDepth ? kind : `${kind} assistant-block-card`;
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const { name, from, to } = node;
    // Within an append-only stream the same block at the same range
    // has identical source. Growing tables and lists can keep earlier rows.
    const reusable = cache && (depth === 0 || name === "TableRow" || (depth === 1 && name === "ListItem"));
    const saved = reusable && cache.get(from);
    if (saved && saved.name === name && saved.to === to) {
      children.push(saved.view);
      continue;
    }
    const raw = text.slice(from, to);
    const inner = (quotes = quoteDepth) => blocks(node!, text, cache, depth + 1, quotes);
    switch (/^(?:ATX|Setext)Heading/.test(name) ? "Heading" : name) {
      case "Heading":
        children.push(<h4 key={from}><Inline text={raw.replace(/^#+\s*|\s+#+$|\n[=-]+\s*$/g, "")} /></h4>);
        break;
      case "BulletList": children.push(<ul key={from}>{inner()}</ul>); break;
      case "OrderedList": children.push(<ol key={from} start={parseInt(raw, 10) || 1}>{inner()}</ol>); break;
      case "ListItem": children.push(<li key={from}>{inner()}</li>); break;
      case "Blockquote":
        children.push(<blockquote key={from} className={cardClass("assistant-quote")}>
          {inner(quoteDepth + 1)}
        </blockquote>);
        break;
      case "CommentBlock":
        children.push(<p key={from} className={cardClass("assistant-comment")}>{unquote(raw, quoteDepth)}</p>);
        break;
      case "QuoteMark": case "ListMark": case "TableDelimiter": continue;
      case "FencedCode": case "CodeBlock": {
        const body = node.getChildren("CodeText").map(t => text.slice(t.from, t.to)).join("");
        const info = node.getChild("CodeInfo");
        const label = info ? text.slice(info.from, info.to).trim() : "";
        // Keep the fence visible, but wait for its closer before loading
        // a language and highlighting a body that is still changing.
        const ready = !cache || node.getChildren("CodeMark").length === 2;
        children.push(<div key={from} className={cardClass("assistant-code")}>
          {label && <span className="assistant-code-language">{label}</span>}
          <AnswerCode label={ready ? label : ""} body={body} />
        </div>);
        break;
      }
      case BlockMath: children.push(<Inline key={from} text={raw} math />); break;
      case "Table": children.push(<AnswerTable key={from}>{inner()}</AnswerTable>); break;
      case "TableHeader": case "TableRow": {
        const Cell = name === "TableHeader" ? "th" : "td";
        children.push(<tr key={from}>{node.getChildren("TableCell").map(n =>
          <Cell key={n.from}><Inline text={text.slice(n.from, n.to)} /></Cell>)}</tr>);
        break;
      }
      case "HorizontalRule": children.push(<hr key={from} />); break;
      default: children.push(<p key={from}><Inline text={unquote(raw, quoteDepth)} /></p>);
    }
    if (reusable) cache.set(from, { name, to, view: children.at(-1) });
  }
  return children;
}

// Only the active preview keeps parser state. A replacement (including
// the authoritative final answer) always starts with a fresh parse.
function streamRenderer() {
  const cache: RenderedBlocks = new Map();
  let previous = "";
  let tree: Tree | undefined;
  return (text: string) => {
    if (!text.startsWith(previous)) {
      cache.clear();
      tree = undefined;
    }
    // A display-math closer can reinterpret several earlier paragraphs.
    // Otherwise Lezer can reuse completed blocks and reparse the open end.
    const fragments = tree && !/\$\$|\\\]|\\end\{/.test(text.slice(previous.lastIndexOf("\n") + 1))
      ? TreeFragment.addTree(tree, [], true) : undefined;
    tree = markdown.parse(text, fragments);
    previous = text;
    return blocks(tree.topNode, text, cache);
  };
}

export default memo(function AnswerMarkdown({ text, partial = false }: { text: string; partial?: boolean }) {
  const plain = text.length > 48 * 1024;
  const preview = useMemo(() => partial && !plain ? streamRenderer() : null, [partial, plain]);
  return <div className={partial ? "assistant-markdown assistant-partial" : "assistant-markdown"}>
    {plain ? <p>{text}</p> : preview ? preview(text) : blocks(markdown.parse(text).topNode, text)}
  </div>;
});
