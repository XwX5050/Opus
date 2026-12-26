import { syntaxTree } from "@codemirror/language";
import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import {
  BlockWrapper,
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import gsap from "gsap";
import { MOTION } from "../motion/motionConfig";
import { prefersReducedMotion } from "../motion/motionRuntime";
import { hasLinkTarget, inlineClass } from "./inlinePresentation";
import { FrontMatter } from "./frontmatterExtension";
import { Highlight, HighlightMark } from "./highlightExtension";
import { normalizeRanges, planningRanges, selectionIntersects } from "./previewRanges";
import "./livePreviewRefinements.css";

export type PlannedDecorationKind =
  | "mark"
  | "line"
  | "block"
  | "replace"
  | "horizontal-rule"
  | "list-marker"
  | "task-checkbox"
  | "code-lang-badge";

export interface PlannedDecoration {
  from: number;
  to: number;
  kind: PlannedDecorationKind;
  className?: string;
  displayText?: string;
  checked?: boolean;
}

export interface LivePreviewRange {
  from: number;
  to: number;
}

export interface LivePreviewDiagnostics {
  visitedNodes: number;
}

interface Structure {
  node: SyntaxNode;
  revealed: boolean;
}

interface MarkerNode {
  from: number;
  to: number;
  name: string;
}

const markerRangeForPreview = (
  state: EditorState,
  owner: Structure,
  node: MarkerNode,
): MarkerNode => {
  if (!owner.node.name.startsWith("ATXHeading") || node.name !== "HeaderMark") {
    return node;
  }
  const line = state.doc.lineAt(node.to);
  let from = node.from;
  if (node.from > owner.node.from) {
    // The space separating a closing hash run belongs to the delimiter.
    while (from > line.from && /[ \t]/.test(line.text[from - line.from - 1])) from -= 1;
  }
  let to = node.to;
  while (to < line.to && /[ \t]/.test(line.text[to - line.from])) to += 1;
  return { from, to, name: node.name };
};

const structureNames = new Set([
  "Emphasis",
  "StrongEmphasis",
  "Strikethrough",
  "Escape",
  "HardBreak",
  "InlineCode",
  "Link",
  "Autolink",
  "LinkReference",
  "Blockquote",
  "ListItem",
  "Task",
  "FencedCode",
  "CodeBlock",
  "HorizontalRule",
  "FrontMatter",
  Highlight,
]);

const isHeading = (name: string) =>
  name.startsWith("ATXHeading") || name.startsWith("SetextHeading");

const linkContainerNames = new Set(["Link", "Autolink", "LinkReference"]);

const isStructure = (node: SyntaxNode, ancestorNames: readonly string[]) =>
  structureNames.has(node.name) ||
  isHeading(node.name) ||
  (node.name === "URL" &&
    !ancestorNames.some((name) => linkContainerNames.has(name)));

const classNameFor = (node: SyntaxNode): string | undefined => {
  if (node.name.startsWith("ATXHeading")) {
    return `cm-live-preview-heading-${node.name.slice("ATXHeading".length)}`;
  }
  if (node.name.startsWith("SetextHeading")) {
    return `cm-live-preview-heading-${node.name.slice("SetextHeading".length)}`;
  }
  switch (node.name) {
    case "LinkReference":
      return "cm-live-preview-reference-definition";
    case "Blockquote":
      return "cm-live-preview-quote";
    case "CodeBlock":
    case "FencedCode":
      return "cm-live-preview-code-block";
    case "FrontMatter":
      return "cm-live-preview-frontmatter";
    default:
      return inlineClass(node.name);
  }
};

const shouldReplace = (owner: Structure, node: SyntaxNode) => {
  switch (owner.node.name) {
    case "Emphasis":
    case "StrongEmphasis":
      return node.name === "EmphasisMark";
    case "Strikethrough":
      return node.name === "StrikethroughMark";
    case Highlight:
      return node.name === HighlightMark;
    case "InlineCode":
      return node.name === "CodeMark";
    case "Link":
      // Preview shows the readable label and hides both punctuation and destination.
      return (
        node.name === "LinkMark" ||
        node.name === "URL" ||
        node.name === "LinkTitle" ||
        node.name === "LinkLabel"
      );
    case "Autolink":
      // An autolink's URL is also its label, so only its angle brackets disappear.
      return node.name === "LinkMark";
    case "Blockquote":
    case "CodeBlock":
      return node.name === "QuoteMark";
    case "ListItem":
      return node.name === "ListMark";
    case "Task":
      return node.name === "TaskMarker";
    case "FencedCode":
      // The parser puts continuation quote markers inside a nested fence.
      // A literal comparison operator in the code remains CodeText.
      return node.name === "CodeMark" || node.name === "CodeInfo" || node.name === "QuoteMark";
    default:
      return isHeading(owner.node.name) && node.name === "HeaderMark";
  }
};

type BlockLinePosition = "single" | "first" | "middle" | "last";

const blockLinePlans = (
  state: EditorState,
  structure: Structure,
  requestedRanges: readonly LivePreviewRange[],
  classNameForPosition: (position: BlockLinePosition) => string,
): PlannedDecoration[] => {
  const blockFirst = state.doc.lineAt(structure.node.from);
  const blockLast = state.doc.lineAt(
    Math.max(structure.node.from, structure.node.to - 1),
  );
  const plans: PlannedDecoration[] = [];
  for (const range of requestedRanges) {
    const overlapFrom = Math.max(structure.node.from, range.from);
    const overlapTo = Math.min(structure.node.to, range.to);
    if (overlapFrom >= overlapTo) continue;
    const visibleFirst = state.doc.lineAt(overlapFrom);
    const visibleLast = state.doc.lineAt(
      Math.max(overlapFrom, overlapTo - 1),
    );
    for (
      let number = visibleFirst.number;
      number <= visibleLast.number;
      number += 1
    ) {
      const line = state.doc.line(number);
      const position: BlockLinePosition =
        blockFirst.number === blockLast.number
          ? "single"
          : number === blockFirst.number
            ? "first"
            : number === blockLast.number
              ? "last"
              : "middle";
      plans.push({
        from: line.from,
        to: line.to,
        kind: "line",
        className: classNameForPosition(position),
      });
    }
  }
  return plans;
};

const quoteLinePlans = (
  state: EditorState,
  structure: Structure,
  requestedRanges: readonly LivePreviewRange[],
): PlannedDecoration[] =>
  blockLinePlans(
    state,
    structure,
    requestedRanges,
    (position) =>
      `cm-live-preview-quote-line cm-live-preview-quote-line-${position}`,
  );

const codeLinePlans = (
  state: EditorState,
  structure: Structure,
  requestedRanges: readonly LivePreviewRange[],
): PlannedDecoration[] =>
  blockLinePlans(
    state,
    structure,
    requestedRanges,
    (position) =>
      `cm-live-preview-code-line cm-live-preview-code-line-${position}`,
  );

export interface LivePreviewOptions {
  /**
   * When false, the selection never reveals source markers — used by reading
   * mode, which stays fully rendered wherever the cursor sits. Default true.
   */
  readonly revealSelection?: boolean;
  /** Use one surface per document block. Slides keep their own line styling. */
  readonly blockCards?: boolean;
}

function cardKind(name: string) {
  switch (name) {
    case "FencedCode":
    case "CodeBlock": return "code";
    case "Blockquote": return "quote";
    case "CommentBlock": return "comment";
  }
}

export const planLivePreview = (
  state: EditorState,
  ranges?: readonly LivePreviewRange[],
  diagnostics?: LivePreviewDiagnostics,
  options?: LivePreviewOptions,
): PlannedDecoration[] => {
  const structures: Structure[] = [];
  const markerCandidates: { owner: Structure; node: MarkerNode }[] = [];
  const tree = syntaxTree(state);
  const requestedRanges = normalizeRanges(state.doc.length, ranges);
  const planned: PlannedDecoration[] = [];

  for (const range of requestedRanges) {
    const nodeNames: string[] = [];
    const structureStack: Structure[] = [];
    const createdStructure: boolean[] = [];
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(nodeRef) {
        if (diagnostics) diagnostics.visitedNodes += 1;
        const node = nodeRef.node;
        // Wrap the outer block once, even if the viewport only intersects
        // its middle. Indented blocks start partway into their first line.
        const card = options?.blockCards && cardKind(node.name);
        if (card && !nodeNames.some(cardKind)) {
          planned.push({
            kind: "block",
            className: `cm-block-card cm-block-card-${card}`,
            from: state.doc.lineAt(node.from).from,
            to: state.doc.lineAt(Math.max(node.from, node.to - 1)).to,
          });
        }
        const createsStructure = isStructure(node, nodeNames) &&
          (node.name !== "Link" || hasLinkTarget(node, state.sliceDoc(node.to - 1, node.to)));
        nodeNames.push(node.name);
        createdStructure.push(createsStructure);
        if (createsStructure) {
          // A selected structure reveals all its descendants. A selection
          // touching a child already intersects its enclosing structure, so
          // we never need a second pass comparing every pair of nodes.
          const structure: Structure = {
            node,
            revealed: structureStack.at(-1)?.revealed ??
              (options?.revealSelection !== false && selectionIntersects(state, node)),
          };
          structures.push(structure);
          structureStack.push(structure);
        }
        const current = structureStack.at(-1);
        if (current && shouldReplace(current, node)) {
          markerCandidates.push({ owner: current, node });
        }
      },
      leave() {
        nodeNames.pop();
        if (createdStructure.pop()) structureStack.pop();
      },
    });
  }

  for (const structure of structures) {
    const { node, revealed } = structure;
    if (node.name === "Escape" || node.name === "HardBreak") {
      if (!revealed) {
        // Lezer already distinguishes escaped punctuation from literal
        // backslashes in code. Leave the actual line break in the editor.
        const to = node.name === "Escape" ? node.from + 1 : state.doc.lineAt(node.from).to;
        if (to > node.from) planned.push({ from: node.from, to, kind: "replace" });
      }
      continue;
    }
    if (node.name.startsWith("SetextHeading") && !revealed) {
      const underline = state.doc.lineAt(node.to);
      planned.push({
        from: underline.from, to: underline.to,
        kind: "line", className: "cm-setext-underline-hidden",
      });
    }
    if (structure.node.name === "Blockquote") {
      planned.push(...quoteLinePlans(state, structure, requestedRanges));
    }
    if (structure.node.name.startsWith("ATXHeading")) {
      // The heading line stays at least one heading line tall even when its
      // only content is the hanging marker run. The revealed class reserves
      // the marker row only on the heading the cursor is actually editing.
      const firstLine = state.doc.lineAt(structure.node.from);
      planned.push({
        from: firstLine.from,
        to: firstLine.to,
        kind: "line",
        className: structure.revealed
          ? "cm-live-preview-heading-line cm-live-preview-heading-line-revealed"
          : "cm-live-preview-heading-line",
      });
    }
    const className = classNameFor(structure.node);
    if (className) {
      planned.push({
        from: structure.node.from,
        to: structure.node.to,
        kind: "mark",
        className,
      });
    }
    if (structure.node.name === "HorizontalRule" && !structure.revealed) {
      const ruleLine = state.doc.lineAt(structure.node.from);
      planned.push({
        from: ruleLine.from,
        to: ruleLine.to,
        kind: "line",
        className: "cm-live-preview-rule-line",
      });
      planned.push({
        from: structure.node.from,
        to: structure.node.to,
        kind: "horizontal-rule",
        className: "cm-live-preview-horizontal-rule",
      });
    }
    if (node.name === "CodeBlock") {
      planned.push(...codeLinePlans(state, structure, requestedRanges));
    }
    if (structure.node.name === "FencedCode") {
      // The fence lines carry the block's quiet surface while the language
      // label sits in the top-right corner. The label disappears once the
      // cursor reveals the source for editing.
      const info = structure.node.getChild("CodeInfo");
      const language = info
        ? state.sliceDoc(info.from, info.to).trim()
        : "";
      const showBadge = !structure.revealed && language !== "";
      planned.push(...codeLinePlans(state, structure, requestedRanges));
      if (showBadge) {
        const firstLine = state.doc.lineAt(structure.node.from);
        planned.push({
          from: firstLine.to,
          to: firstLine.to,
          kind: "code-lang-badge",
          displayText: language,
        });
      }
    }
  }
  const markersByOwner = new Map<Structure, MarkerNode[]>();
  for (const { owner, node } of markerCandidates) {
    const markers = markersByOwner.get(owner) ?? [];
    markers.push(node);
    markersByOwner.set(owner, markers);
  }
  const effectiveMarkerCandidates: { owner: Structure; node: MarkerNode }[] = [];
  for (const [owner, markers] of markersByOwner) {
    if (owner.node.name === "InlineCode" && !owner.revealed && markers.length === 2) {
      const [open, close] = markers;
      if (
        state.sliceDoc(open.to, open.to + 1) === " " &&
        state.sliceDoc(close.from - 1, close.from) === " " &&
        /[^ ]/.test(state.sliceDoc(open.to, close.from))
      ) {
        effectiveMarkerCandidates.push(
          { owner, node: { name: open.name, from: open.from, to: open.to + 1 } },
          { owner, node: { name: close.name, from: close.from - 1, to: close.to } },
        );
        continue;
      }
    }
    if (owner.node.name === "Link") {
      const opening = markers.find(
        (node) => node.name === "LinkMark" && state.sliceDoc(node.from, node.to) === "(",
      );
      const closing = markers.find(
        (node) => node.name === "LinkMark" && state.sliceDoc(node.from, node.to) === ")",
      );
      if (opening && closing) {
        for (const node of markers) {
          if (node.to <= opening.from || node.from >= closing.to) {
            effectiveMarkerCandidates.push({ owner, node });
          }
        }
        effectiveMarkerCandidates.push({
          owner,
          node: { from: opening.from, to: closing.to, name: "LinkDestination" },
        });
        continue;
      }
    }
    for (const node of markers) effectiveMarkerCandidates.push({ owner, node });
  }

  for (const { owner, node } of effectiveMarkerCandidates) {
    if (!owner.revealed) {
      const previewNode = markerRangeForPreview(state, owner, node);
      const source = state.sliceDoc(previewNode.from, previewNode.to);
      if (owner.node.name === "ListItem") {
        if (owner.node.getChild("Task")) {
          // Task items render only the checkbox: hide the dash and the
          // whitespace between it and the TaskMarker.
          let to = previewNode.to;
          const line = state.doc.lineAt(previewNode.from);
          while (to < line.to && /[ \t]/.test(state.sliceDoc(to, to + 1))) to += 1;
          planned.push({ from: previewNode.from, to, kind: "replace" });
          continue;
        }
        planned.push({
          from: previewNode.from,
          to: previewNode.to,
          kind: "list-marker",
          className: "cm-live-preview-list-marker",
          displayText: source === "-" || source === "+" || source === "*" ? "•" : source,
        });
      } else if (owner.node.name === "Task") {
        const checked = source === "[x]" || source === "[X]";
        planned.push({
          from: previewNode.from,
          to: previewNode.to,
          kind: "task-checkbox",
          className: "cm-live-preview-task-checkbox",
          checked,
        });
        if (checked) {
          // Struck-through task text, ending at the hard line break: a
          // visual soft-wrap stays on one document line, while an explicit
          // Enter starts a new line that must stay plain. Skip the
          // whitespace between the checkbox and the text.
          let from = previewNode.to;
          const lineEnd = state.doc.lineAt(from).to;
          while (from < lineEnd && /[ \t]/.test(state.sliceDoc(from, from + 1))) {
            from += 1;
          }
          if (from < lineEnd) {
            planned.push({
              from,
              to: lineEnd,
              kind: "mark",
              className: "cm-live-preview-task-done",
            });
          }
        }
      } else {
        planned.push({
          from: previewNode.from,
          to: previewNode.to,
          kind: "replace",
        });
      }
    } else if (
      owner.node.name.startsWith("ATXHeading") &&
      node.name === "HeaderMark" &&
      node.from === owner.node.from
    ) {
      // Only the opening marker run hangs into the margin; a closing marker
      // stays in flow at the end of the line.
      const previewNode = markerRangeForPreview(state, owner, node);
      planned.push({
        from: previewNode.from,
        to: previewNode.to,
        kind: "mark",
        className: "cm-live-preview-heading-mark",
      });
    }
  }

  // Quote and code blocks can nest (a fence inside a blockquote), so their
  // line decorations land on the same line. Combine the classes into one
  // decoration per line so both surfaces survive.
  const mergedLine = new Map<number, PlannedDecoration>();
  const mergedPlanned: PlannedDecoration[] = [];
  for (const item of planned) {
    if (item.kind !== "line") {
      mergedPlanned.push(item);
      continue;
    }
    const existing = mergedLine.get(item.from);
    if (!existing) {
      const copy = { ...item };
      mergedLine.set(item.from, copy);
      mergedPlanned.push(copy);
      continue;
    }
    const classes = new Set(
      `${existing.className ?? ""} ${item.className ?? ""}`
        .split(" ")
        .filter(Boolean),
    );
    existing.className = [...classes].join(" ");
  }

  const unique = new Map<string, PlannedDecoration>();
  for (const item of mergedPlanned) {
    // The language badge is a zero-width widget at the fence line's end.
    if (item.from >= 0 && item.to >= item.from && item.to <= state.doc.length) {
      unique.set(
        `${item.kind}:${item.from}:${item.to}:${item.className ?? ""}:${item.displayText ?? ""}:${item.checked ?? ""}`,
        item,
      );
    }
  }
  return [...unique.values()].sort(
    (left, right) =>
      left.from - right.from ||
      left.to - right.to ||
      left.kind.localeCompare(right.kind),
  );
};

class HorizontalRuleWidget extends WidgetType {
  eq(other: WidgetType) {
    return other instanceof HorizontalRuleWidget;
  }

  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-live-preview-horizontal-rule";
    rule.setAttribute("role", "separator");
    rule.setAttribute("aria-label", "分隔线");
    return rule;
  }

  destroy(_dom: HTMLElement) {
    // The widget owns no external resources. CodeMirror removes its DOM node.
  }

  ignoreEvent() {
    return true;
  }
}

class ListMarkerWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  eq(other: WidgetType) {
    return other instanceof ListMarkerWidget && other.text === this.text;
  }

  toDOM() {
    const marker = document.createElement("span");
    marker.className = "cm-live-preview-list-marker";
    marker.textContent = this.text;
    marker.setAttribute("role", "listitem");
    marker.setAttribute(
      "aria-label",
      this.text === "•" ? "项目符号" : `列表序号 ${this.text}`,
    );
    return marker;
  }

  destroy(_dom: HTMLElement) {}

  ignoreEvent() {
    return true;
  }
}

class CodeLangBadgeWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  eq(other: WidgetType) {
    return other instanceof CodeLangBadgeWidget && other.text === this.text;
  }

  toDOM() {
    const badge = document.createElement("span");
    badge.className = "cm-live-preview-code-lang-badge";
    // The label comes from the CodeInfo node verbatim — never markup, so a
    // language string cannot inject HTML into the preview.
    badge.textContent = this.text;
    return badge;
  }

  destroy(_dom: HTMLElement) {}

  ignoreEvent() {
    return true;
  }
}

const syncTaskCheckboxDom = (dom: HTMLElement, checked: boolean): void => {
  if (!(dom instanceof HTMLInputElement)) return;
  dom.checked = checked;
  dom.setAttribute("aria-checked", String(checked));
  dom.setAttribute("aria-label", checked ? "已完成任务" : "未完成任务");
};

// Keep the checkbox response small and quick; the native checkmark is already
// visible when this runs. Skipped when the user prefers reduced motion.
const animateTaskCheckboxPop = (checkbox: HTMLInputElement): void => {
  if (prefersReducedMotion()) return;
  gsap.fromTo(
    checkbox,
    { scale: 0.94 },
    {
      scale: 1,
      duration: 0.1,
      ease: MOTION.easing,
      overwrite: "auto",
    },
  );
};

class TaskCheckboxWidget extends WidgetType {
  constructor(
    private readonly from: number,
    private readonly to: number,
    private readonly checked: boolean,
  ) {
    super();
  }

  eq(other: WidgetType) {
    // A same-position widget is only reused untouched when its state
    // matches; a flipped check must fail eq so CodeMirror calls
    // updateDOM instead of silently keeping the stale DOM.
    return (
      other instanceof TaskCheckboxWidget &&
      other.from === this.from &&
      other.to === this.to &&
      other.checked === this.checked
    );
  }

  updateDOM(dom: HTMLElement, _view: EditorView, from: TaskCheckboxWidget): boolean {
    // Only an in-place swap is safe: the click listener captured this
    // widget's from/to, so a widget that moved must be rebuilt with a
    // fresh listener.
    if (from.from !== this.from || from.to !== this.to) return false;
    syncTaskCheckboxDom(dom, this.checked);
    return true;
  }

  toDOM(view: EditorView) {
    const checkbox = document.createElement("input");
    checkbox.className = "cm-live-preview-task-checkbox";
    checkbox.type = "checkbox";
    checkbox.setAttribute("role", "checkbox");
    syncTaskCheckboxDom(checkbox, this.checked);
    const toggle = (event: Event) => {
      // Widget handlers bypass CodeMirror's editing pipeline, so the toggle
      // must honor read-only views (reading mode, translation preview) itself.
      if (view.state.readOnly) {
        event.preventDefault();
        return;
      }
      // A double-click fires two clicks; ignore the second one so the
      // checkbox does not toggle back in place.
      if ((event as MouseEvent).detail > 1) {
        event.preventDefault();
        return;
      }
      const source = view.state.sliceDoc(this.from, this.to);
      if (source !== "[ ]" && source !== "[x]" && source !== "[X]") {
        event.preventDefault();
        return;
      }
      const checked = source === "[x]" || source === "[X]";
      view.dispatch({
        changes: {
          from: this.from,
          to: this.to,
          insert: checked ? "[ ]" : "[x]",
        },
      });
      // The browser's native click has already flipped the checkbox. Keep
      // that immediate feedback; canceling this click would flip it back.
      // The dispatch may rebuild the widget and detach this node.
      if (!checkbox.isConnected) return;
      animateTaskCheckboxPop(checkbox);
    };
    // Keep focus and the cursor where they are; the click still fires.
    checkbox.addEventListener("mousedown", (event) => event.preventDefault());
    checkbox.addEventListener("click", toggle);
    return checkbox;
  }

  destroy(dom: HTMLElement) {
    gsap.killTweensOf(dom);
  }

  ignoreEvent() {
    return true;
  }
}

const decorationSetsFor = (
  state: EditorState,
  ranges?: readonly LivePreviewRange[],
  options?: LivePreviewOptions,
) => {
  const decorations: ReturnType<Decoration["range"]>[] = [];
  const atomicRanges: ReturnType<Decoration["range"]>[] = [];
  const wrappers: ReturnType<BlockWrapper["range"]>[] = [];
  for (const item of planLivePreview(state, ranges, undefined, options)) {
    let decoration: ReturnType<Decoration["range"]>;
    if (item.kind === "block") {
      wrappers.push(BlockWrapper.create({
        tagName: "div",
        attributes: { class: item.className ?? "" },
      }).range(item.from, item.to));
      continue;
    }
    if (item.kind === "line") {
      decorations.push(
        Decoration.line({
          attributes: { class: item.className ?? "" },
        }).range(item.from),
      );
      continue;
    } else if (item.kind === "mark") {
      decorations.push(
        Decoration.mark({ class: item.className }).range(item.from, item.to),
      );
      continue;
    } else if (item.kind === "horizontal-rule") {
      decoration = Decoration.replace({ widget: new HorizontalRuleWidget() }).range(
        item.from,
        item.to,
      );
    } else if (item.kind === "list-marker") {
      decoration = Decoration.replace({
        widget: new ListMarkerWidget(item.displayText ?? "•"),
      }).range(item.from, item.to);
    } else if (item.kind === "code-lang-badge") {
      decoration = Decoration.widget({
        widget: new CodeLangBadgeWidget(item.displayText ?? ""),
      }).range(item.from);
    } else if (item.kind === "task-checkbox") {
      decoration = Decoration.replace({
        widget: new TaskCheckboxWidget(item.from, item.to, item.checked ?? false),
      }).range(item.from, item.to);
    } else {
      let from = item.from;
      while (from < item.to) {
        const line = state.doc.lineAt(from);
        const to = Math.min(item.to, line.to);
        if (to > from) {
          const segment = Decoration.replace({}).range(from, to);
          decorations.push(segment);
          atomicRanges.push(segment);
        }
        if (to === item.to) break;
        from = line.to + 1;
      }
      continue;
    }
    decorations.push(decoration);
    atomicRanges.push(decoration);
  }
  return {
    decorations: Decoration.set(decorations, true),
    atomicRanges: Decoration.set(atomicRanges, true),
    wrappers: BlockWrapper.set(wrappers),
  };
};

const refreshLivePreview = StateEffect.define<null>();

// Reading mode hides frontmatter entirely, like Obsidian's reading view.
// A replace decoration that spans line breaks is forbidden in a view
// plugin, so the hiding lives in a state field (same mechanism as code
// folding). The trailing newline is swallowed too, leaving no blank line.
export const hiddenFrontmatterDecorations = (state: EditorState): DecorationSet => {
  // Frontmatter can only start at offset zero. getChild would walk every
  // sibling, including on each background parse of a long document.
  const node = syntaxTree(state).topNode.firstChild;
  if (node?.name !== FrontMatter) return Decoration.none;
  // Swallow the line break after the closing delimiter (LF, or CRLF one
  // unit at a time) so reading mode leaves no blank line behind.
  let to = node.to;
  if (to < state.doc.length) {
    to += 1;
    if (state.doc.sliceString(node.to, to) === "\r" && to < state.doc.length) to += 1;
  }
  return Decoration.set([Decoration.replace({}).range(node.from, to)]);
};

const hiddenFrontmatterField = StateField.define<DecorationSet>({
  create: (state) => hiddenFrontmatterDecorations(state),
  update: (value, transaction) =>
    transaction.docChanged ||
    syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
      ? hiddenFrontmatterDecorations(transaction.state)
      : value,
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.from(field, (decorations) => () => decorations),
  ],
});

class LivePreviewPlugin {
  sets: ReturnType<typeof decorationSetsFor>;
  private composing: boolean;

  constructor(view: EditorView, private readonly options?: LivePreviewOptions) {
    this.composing = view.compositionStarted;
    this.sets = decorationSetsFor(view.state, planningRanges(view), this.options);
  }

  update(update: ViewUpdate) {
    if (this.composing) {
      // While an IME composition is active the decorations are frozen:
      // recomputing or clearing them rebuilds content DOM and forces a
      // selection reset, which breaks the composing caret under WebKitGTK
      // (fcitx5 pins it after the first letter). Mapping through the
      // document changes keeps the frozen set at the right offsets
      // without touching the DOM.
      if (update.docChanged) {
        this.sets = {
          decorations: this.sets.decorations.map(update.changes),
          atomicRanges: this.sets.atomicRanges.map(update.changes),
          wrappers: this.sets.wrappers.map(update.changes),
        };
      }
      return;
    }
    const syntaxChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
    const explicitlyRefreshed = update.transactions.some((transaction) =>
      transaction.effects.some((effect) => effect.is(refreshLivePreview)),
    );
    if (
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      syntaxChanged ||
      explicitlyRefreshed
    ) {
      this.sets = decorationSetsFor(update.state, planningRanges(update.view), this.options);
    }
  }

  startComposition() {
    // Deliberately no view.dispatch here: a synchronous update during
    // compositionstart rebuilds content DOM and resets the selection,
    // which WebKitGTK's IME integration cannot tolerate mid-composition.
    // The source around the caret is already revealed by the selection,
    // so the frozen decorations are safe to compose into.
    this.composing = true;
  }

  endComposition(view: EditorView) {
    this.composing = false;
    view.dispatch({ effects: refreshLivePreview.of(null) });
  }
}

const livePreviewPlugin = (options?: LivePreviewOptions) =>
  ViewPlugin.fromClass(
    class extends LivePreviewPlugin {
      constructor(view: EditorView) {
        super(view, options);
      }
    },
    {
      decorations: (plugin) => plugin.sets.decorations,
      provide: (plugin) => [
        EditorView.atomicRanges.of(
          (view) => view.plugin(plugin)?.sets.atomicRanges ?? Decoration.none,
        ),
        EditorView.blockWrappers.of(
          (view) => view.plugin(plugin)?.sets.wrappers ?? RangeSet.empty,
        ),
      ],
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

const livePreviewTheme = EditorView.baseTheme({
  ".cm-line.cm-setext-underline-hidden": {
    height: "0",
    minHeight: "0",
    lineHeight: "0",
    overflow: "hidden",
    padding: "0 !important",
  },
  ".cm-live-preview-heading-1": { fontSize: "1.6em", fontWeight: "700" },
  ".cm-live-preview-heading-2": { fontSize: "1.4em", fontWeight: "700" },
  ".cm-live-preview-heading-3": { fontSize: "1.2em", fontWeight: "700" },
  ".cm-live-preview-heading-4, .cm-live-preview-heading-5, .cm-live-preview-heading-6": {
    fontWeight: "700",
  },
  ".cm-live-preview-strong": { fontWeight: "700" },
  ".cm-live-preview-emphasis": { fontStyle: "italic" },
  ".cm-live-preview-strikethrough": { textDecoration: "line-through" },
  // Code blocks, inline code, frontmatter, and the language badge are styled
  // in livePreviewRefinements.css so they can override the global shell
  // styles by specificity instead of injection order.
  ".cm-live-preview-link": { textDecoration: "underline" },
  ".cm-live-preview-reference-definition": { opacity: "0.75" },
  ".cm-live-preview-list-marker": {
    display: "inline-block",
    minWidth: "1em",
  },
  ".cm-live-preview-task-checkbox": {
    margin: "0 0.25em 0 0",
  },
});

export const livePreviewExtension = (options?: LivePreviewOptions): Extension => [
  livePreviewPlugin(options),
  livePreviewTheme,
  ...(options?.revealSelection === false ? [hiddenFrontmatterField] : []),
];
