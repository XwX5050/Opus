import { EditorView } from "@codemirror/view";

type Typeset = typeof import("./katexRenderer").typeset;
let typeset: Typeset | undefined;
let loading: Promise<void> | undefined;

/** CSS, the typesetter and mhchem share a single lazy import. */
export function loadMathRenderer(): Promise<void> {
  return loading ??= import("./katexRenderer").then(
    (module) => { typeset = module.typeset; },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
}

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

const fillFormula = (
  dom: HTMLSpanElement,
  render: Typeset,
  source: string,
  displayMode: boolean,
): void => {
  try {
    dom.classList.add("md-math");
    dom.innerHTML = render(normalizeLatexForKatex(source), {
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
};

export const renderMathElement = (
  source: string,
  displayMode: boolean,
): HTMLSpanElement => {
  const dom = document.createElement("span");
  dom.classList.add(displayMode ? "md-math-block" : "md-math-inline");
  dom.setAttribute("aria-label", `LaTeX 公式：${source}`);
  if (typeset) {
    fillFormula(dom, typeset, source, displayMode);
    return dom;
  }

  // Render safe text immediately. Only hydrate the original span, never a
  // replacement cell or a newly selected formula in another document.
  dom.textContent = source;
  dom.classList.add("md-math-pending");
  void loadMathRenderer().then(() => {
    if (!dom.isConnected || !typeset) return;
    dom.classList.remove("md-math-pending");
    fillFormula(dom, typeset, source, displayMode);
    EditorView.findFromDOM(dom)?.requestMeasure();
    dom.dispatchEvent(new Event("opus-math-ready", { bubbles: true }));
  }, () => {
    if (!dom.isConnected) return;
    dom.classList.replace("md-math-pending", "md-math-error");
    dom.title = "公式渲染器加载失败，已显示原文";
  });
  return dom;
};
