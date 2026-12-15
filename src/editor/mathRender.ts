import katex from "katex";
import "katex/dist/katex.min.css";
import "katex/contrib/mhchem";

export const DEFAULT_KATEX_MACROS: Readonly<Record<string, string>> = {
  "\\mbox": "\\text",
  "\\label": "\\@firstoftwo{}{#1}",
  "\\mathbbm": "\\mathbb",
  "\\sp": "^",
  "\\sb": "_",
};

export const normalizeLatexForKatex = (source: string): string =>
  source
    .replace(
      /((?:^|[^\\])(?:\\\\)*)\\(begin|end)\{multline(\*?)\}/g,
      "$1\\$2{gather$3}",
    )
    .replace(
      /((?:^|[^\\])(?:\\\\)*)\\(begin|end)\{flalign(\*?)\}/g,
      "$1\\$2{align$3}",
    )
    .replace(
      /((?:^|[^\\])(?:\\\\)*)\\(begin|end)\{eqnarray(\*?)\}/g,
      "$1\\$2{align$3}",
    );

export const renderMathElement = (
  source: string,
  displayMode: boolean,
): HTMLSpanElement => {
  const dom = document.createElement("span");
  dom.classList.add(displayMode ? "md-math-block" : "md-math-inline");
  dom.setAttribute("aria-label", `LaTeX 公式：${source}`);
  try {
    dom.classList.add("md-math");
    dom.innerHTML = katex.renderToString(normalizeLatexForKatex(source), {
      displayMode,
      strict: "ignore",
      throwOnError: true,
      trust: false,
      macros: { ...DEFAULT_KATEX_MACROS },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    dom.classList.remove("md-math");
    dom.classList.add("md-math-error");
    dom.textContent = source;
    dom.setAttribute("title", detail ? `LaTeX 公式无效：${detail}` : "LaTeX 公式无效");
  }
  return dom;
};
