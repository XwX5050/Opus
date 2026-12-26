import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import type { SyntaxNode } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { BlockMath, mathMarkdownExtension } from "../editor/mathExtension";
import { extractBlockMathSource } from "../editor/mathSyntax";
import { renderMathElement } from "../editor/mathRender";
import { renderCellInlineMarkdown } from "../editor/tableInline";
import AnswerTable from "./AnswerTable";
import "./answerMarkdown.css";

const markdown = parser.configure([GFM, mathMarkdownExtension]);

// The editor's inline renderer only creates text and known spans. Never
// resolve a link, load a remote image or insert model-supplied HTML.
function Inline({ text, math = false }: { text: string; math?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (math) ref.current!.replaceChildren(renderMathElement(extractBlockMathSource(text), true));
    else renderCellInlineMarkdown(ref.current!, text);
  }, [text, math]);
  return <span ref={ref} />;
}

function blocks(parent: SyntaxNode, text: string, depth = 0): ReactNode {
  if (depth > 12) return text.slice(parent.from, parent.to);
  const children: ReactNode[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    const { name, from, to } = node;
    const raw = text.slice(from, to);
    const inner = () => blocks(node!, text, depth + 1);
    if (/^(?:ATX|Setext)Heading/.test(name)) {
      children.push(<h4 key={from}><Inline text={raw.replace(/^#+\s*|\s+#+$|\n[=-]+\s*$/g, "")} /></h4>);
      continue;
    }
    switch (name) {
      case "BulletList": children.push(<ul key={from}>{inner()}</ul>); break;
      case "OrderedList": children.push(<ol key={from} start={parseInt(raw, 10) || 1}>{inner()}</ol>); break;
      case "ListItem": children.push(<li key={from}>{inner()}</li>); break;
      case "Blockquote": children.push(<blockquote key={from}>{inner()}</blockquote>); break;
      case "QuoteMark": case "ListMark": case "TableDelimiter": break;
      case "FencedCode": case "CodeBlock": {
        const body = node.getChildren("CodeText").map(t => text.slice(t.from, t.to)).join("\n");
        const info = node.getChild("CodeInfo");
        children.push(<div key={from} className="assistant-code">
          {info && <span className="assistant-code-language">{text.slice(info.from, info.to).trim()}</span>}
          <pre><code>{body}</code></pre>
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
      default: children.push(<p key={from}><Inline text={raw} /></p>);
    }
  }
  return children;
}

export default memo(function AnswerMarkdown({ text }: { text: string }) {
  return <div className="assistant-markdown">{text.length > 48 * 1024
    ? <p>{text}</p> : blocks(markdown.parse(text).topNode, text)}</div>;
});
