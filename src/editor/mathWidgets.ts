import { syntaxTree } from "@codemirror/language";
import { StateEffect, type EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { BlockMath, InlineDisplayMath, InlineMath } from "./mathExtension";
import { renderMathElement } from "./mathRender";
import {
  countBlockquoteDepth,
  extractBlockMathSource,
  extractInlineMathSource,
} from "./mathSyntax";
import { normalizeRanges, planningRanges, selectionIntersects } from "./previewRanges";

export interface MathRange {
  from: number;
  to: number;
}

export interface PlannedMathWidget extends MathRange {
  source: string;
  displayMode: boolean;
}

export interface MathWidgetDiagnostics {
  visitedNodes: number;
}

export interface MathWidgetsOptions {
  /**
   * When false, the selection never reveals a formula's source — reading
   * mode keeps widgets mounted wherever the cursor sits. Default true.
   */
  readonly revealSelection?: boolean;
}

const isMathNodeName = (name: string) =>
  name === InlineMath || name === InlineDisplayMath || name === BlockMath;

export const planMathWidgets = (
  state: EditorState,
  ranges?: readonly MathRange[],
  diagnostics?: MathWidgetDiagnostics,
  options?: MathWidgetsOptions,
): PlannedMathWidget[] => {
  const revealSelection = options?.revealSelection ?? true;
  const widgets = new Map<string, PlannedMathWidget>();
  const tree = syntaxTree(state);
  for (const range of normalizeRanges(state.doc.length, ranges)) {
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (diagnostics) diagnostics.visitedNodes += 1;
        if (!isMathNodeName(node.name)) return;
        const nodeRange = { from: node.from, to: node.to };
        if (revealSelection && selectionIntersects(state, nodeRange)) return;
        const raw = state.sliceDoc(node.from, node.to);
        if (node.name === BlockMath) {
          const firstLine = state.doc.lineAt(node.from);
          const quoteDepth = countBlockquoteDepth(
            state.sliceDoc(firstLine.from, node.from),
          );
          widgets.set(`${node.from}:${node.to}`, {
            ...nodeRange,
            source: extractBlockMathSource(raw, quoteDepth),
            displayMode: true,
          });
          return;
        }
        const extracted = extractInlineMathSource(raw);
        widgets.set(`${node.from}:${node.to}`, {
          ...nodeRange,
          source: extracted.source,
          displayMode: extracted.displayMode,
        });
      },
    });
  }
  return [...widgets.values()].sort(
    (left, right) => left.from - right.from || left.to - right.to,
  );
};

export class MathWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly displayMode: boolean,
  ) {
    super();
  }

  eq(other: WidgetType) {
    return (
      other instanceof MathWidget &&
      other.source === this.source &&
      other.displayMode === this.displayMode
    );
  }

  toDOM() {
    return renderMathElement(this.source, this.displayMode);
  }

  destroy(_dom: HTMLElement) {
    // KaTeX output is self-contained and owns no external resources.
  }

  ignoreEvent() {
    return false;
  }
}

const decorationSetsFor = (
  state: EditorState,
  ranges: readonly MathRange[],
  options?: MathWidgetsOptions,
): { decorations: DecorationSet; atomicRanges: DecorationSet } => {
  const replacements: ReturnType<Decoration["range"]>[] = [];
  const atomicRanges: ReturnType<Decoration["range"]>[] = [];
  for (const { from, to, source, displayMode } of planMathWidgets(
    state,
    ranges,
    undefined,
    options,
  )) {
    const isSingleLine =
      state.doc.lineAt(from).number === state.doc.lineAt(to).number;
    if (isSingleLine) {
      const replacement = Decoration.replace({
        widget: new MathWidget(source, displayMode),
      }).range(from, to);
      replacements.push(replacement);
      atomicRanges.push(replacement);
      continue;
    }

    let segmentFrom = from;
    let firstLine = true;
    while (segmentFrom < to) {
      const line = state.doc.lineAt(segmentFrom);
      const segmentTo = Math.min(line.to, to);
      if (!firstLine) {
        replacements.push(
          Decoration.line({
            attributes: { class: "cm-block-math-continuation" },
          }).range(line.from),
        );
      }
      if (segmentTo > segmentFrom) {
        replacements.push(
          Decoration.replace({
            widget: firstLine ? new MathWidget(source, true) : undefined,
          }).range(segmentFrom, segmentTo),
        );
      }
      firstLine = false;
      if (segmentTo === to) break;
      segmentFrom = line.to + 1;
    }
    atomicRanges.push(Decoration.mark({}).range(from, to));
  }
  return {
    decorations: Decoration.set(replacements, true),
    atomicRanges: Decoration.set(atomicRanges, true),
  };
};

const refreshMathWidgets = StateEffect.define<null>();

class MathWidgetsPlugin {
  decorations: DecorationSet;
  atomicRanges: DecorationSet;
  private composing: boolean;

  constructor(
    view: EditorView,
    private readonly options?: MathWidgetsOptions,
  ) {
    this.composing = view.compositionStarted;
    const sets = decorationSetsFor(
      view.state,
      planningRanges(view),
      this.composing ? { revealSelection: true } : this.options,
    );
    this.decorations = sets.decorations;
    this.atomicRanges = sets.atomicRanges;
  }

  update(update: ViewUpdate) {
    if (this.composing) {
      // While an IME composition is active the decorations are frozen:
      // recomputing or clearing them rebuilds content DOM and forces a
      // selection reset, which breaks the composing caret under WebKitGTK
      // (fcitx5 pins it after the first letter). Mapping through the
      // document changes keeps the frozen set at the right offsets without
      // touching the DOM; compositionend recomputes.
      if (update.docChanged) {
        this.decorations = this.decorations.map(update.changes);
        this.atomicRanges = this.atomicRanges.map(update.changes);
      }
      return;
    }
    const syntaxChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    const explicitlyRefreshed = update.transactions.some((transaction) =>
      transaction.effects.some((effect) => effect.is(refreshMathWidgets)),
    );
    if (
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      syntaxChanged ||
      explicitlyRefreshed
    ) {
      const sets = decorationSetsFor(
        update.state,
        planningRanges(update.view),
        this.options,
      );
      this.decorations = sets.decorations;
      this.atomicRanges = sets.atomicRanges;
    }
  }

  startComposition() {
    this.composing = true;
    // Deliberately no refresh dispatch here: a synchronous update during
    // compositionstart rebuilds content DOM and resets the selection,
    // which breaks the composing caret under WebKitGTK (fcitx5). The
    // formula under the caret is already revealed by the selection, so the
    // frozen decorations are safe to compose into.
  }

  endComposition(view: EditorView) {
    this.composing = false;
    view.dispatch({ effects: refreshMathWidgets.of(null) });
  }
}

const mathWidgetsPlugin = (options?: MathWidgetsOptions) =>
  ViewPlugin.fromClass(
    class extends MathWidgetsPlugin {
      constructor(view: EditorView) {
        super(view, options);
      }
    },
    {
      decorations: (plugin) => plugin.decorations,
      provide: (plugin) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(plugin)?.atomicRanges ?? Decoration.none,
        ),
      eventHandlers: {
        compositionstart() {
          this.startComposition();
        },
        compositionupdate() {
          this.startComposition();
        },
        compositionend(_event, view) {
          this.endComposition(view);
        },
      },
    },
  );

const mathWidgetsTheme = EditorView.baseTheme({
  ".md-math-inline": {
    display: "inline-block",
    overflowWrap: "normal",
  },
  ".md-math-block": {
    // A block between CodeMirror's zero-width caret buffers puts both
    // buffers on separate empty lines. Keep them on the formula's line.
    display: "inline-block",
    width: "100%",
    verticalAlign: "middle",
    padding: "0.05em 0",
    maxWidth: "100%",
    overflowX: "auto",
    overflowY: "hidden",
  },
  ".md-math-block .katex-display": { margin: "0.25em 0" },
  ".cm-block-math-continuation": {
    height: "0",
    minHeight: "0",
    lineHeight: "0",
    overflow: "hidden",
    padding: "0 !important",
  },
  ".cm-block-math-continuation.cm-live-preview-quote-line-last": {
    height: "auto",
    minHeight: "0",
    lineHeight: "0",
    overflow: "hidden",
    paddingTop: "0 !important",
    paddingRight: "var(--space-quote-inline) !important",
    paddingBottom: "var(--space-quote-block) !important",
    paddingLeft: "var(--space-quote-inline) !important",
    borderRadius: "0 0 var(--radius-medium) var(--radius-medium)",
  },
  ".md-math-error": {
    color: "var(--danger)",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, \"Noto Sans Mono\", Consolas, monospace",
    textDecoration: "underline wavy",
  },
});

export const mathWidgetsExtension = (options?: MathWidgetsOptions): Extension => [
  mathWidgetsPlugin(options),
  mathWidgetsTheme,
];
