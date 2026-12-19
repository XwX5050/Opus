import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { extractMarkdownTables } from "../editor/markdownTable";

export type Detail =
  | { kind: "formula"; source: string }
  | { kind: "image"; src: string; alt: string }
  | { kind: "table"; text: string }
  | { kind: "code"; text: string; line: number; first: number; last: number };

export const detailTitle = {
  image: "图片", formula: "公式", table: "表格", code: "代码",
};

export function detailAt(view: EditorView, target: Element): Detail | null {
  const image = target.closest<HTMLImageElement>("img.md-image");
  if (image) return { kind: "image", src: image.src, alt: image.alt };
  const math = target.closest(".md-math, .md-math-pending");
  const formula = math?.getAttribute("aria-label")?.replace(/^LaTeX 公式：/, "");
  if (formula) return { kind: "formula", source: formula };
  const cell = target.closest<HTMLElement>("[data-table-from]");
  if (cell) {
    const from = Number(cell.dataset.tableFrom);
    const table = extractMarkdownTables(view.state, [{ from, to: from + 1 }])
      .find(t => t.from === from);
    if (table) return { kind: "table", text: table.source };
  }
  const line = target.closest(".cm-live-preview-code-line");
  if (!line) return null;
  const pos = view.posAtDOM(line);
  const doc = view.state.doc;
  let node: SyntaxNode | null = syntaxTree(view.state).resolve(pos, 1);
  while (node && node.name !== "FencedCode" && node.name !== "CodeBlock") node = node.parent;
  if (!node) return null;
  const start = doc.lineAt(node.from);
  const end = doc.lineAt(node.to);
  const fenced = node.name === "FencedCode";
  const count = end.number - start.number + 1;
  const first = fenced && count > 1 ? 2 : 1;
  const last = Math.max(first, count - (fenced && node.lastChild?.name === "CodeMark" ? 1 : 0));
  const selected = Math.max(first, Math.min(last, doc.lineAt(pos).number - start.number + 1));
  return { kind: "code", text: view.state.sliceDoc(start.from, end.to), line: selected, first, last };
}

export function moveCodeLine(detail: Detail, delta: number): Detail {
  return detail.kind === "code" ? {
    ...detail, line: Math.max(detail.first, Math.min(detail.last, detail.line + delta)),
  } : detail;
}
