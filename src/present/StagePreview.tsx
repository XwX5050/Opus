import { forceParsing, syntaxTree } from "@codemirror/language";
import { EditorState, StateEffect, Transaction } from "@codemirror/state";
import {
  Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate,
} from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";
import { editorExtensions, markdownLanguageExtension } from "../editor/editorExtensions";
import { afterComposition } from "../editor/editorSync";
import { imageWidgetsExtension } from "../editor/imageWidgets";
import { livePreviewExtension } from "../editor/livePreview";
import { mathWidgetsExtension } from "../editor/mathWidgets";
import { markdownSyntaxFor } from "../editor/performanceMode";
import { tableWidgetsExtension } from "../editor/tableWidgets";
import { MAX_EDITOR_MOTION_TARGETS } from "../motion/motionConfig";
import { prefersReducedMotion } from "../motion/motionRuntime";
import type { Frame } from "./deck";

export interface PreviewEnvironment {
  documentPath: string | null;
  resolveImageUrl(path: string): string;
  light?: boolean;
}

interface PreviewProps extends PreviewEnvironment {
  frame: Frame;
  onView?(view: EditorView | null): void;
  onLayout?(view: EditorView): void;
  onScroll?(view: EditorView): void;
  onClick?(event: React.MouseEvent, view: EditorView): void;
}

const SLIDE_PARSE_SLICE_MS = 4;
const noop = () => {};
const changeFocus = StateEffect.define<Frame["focus"]>();

// A paragraph can occupy thousands of lines. Only add classes to the
// intersection with the viewport. Never move CodeMirror's real selection.
function focusLines(view: EditorView, focus: Frame["focus"]) {
  const { doc } = view.state;
  const from = Math.max(focus.from, view.viewport.from);
  const to = Math.min(view.viewport.to, focus.to, doc.length);
  if (to <= from) return Decoration.none;
  const ranges = [];
  let pos = doc.lineAt(from).from;
  while (pos < to) {
    const line = doc.lineAt(pos);
    ranges.push(Decoration.line({
      class: pos <= focus.from ? "stage-current stage-first" : "stage-current",
    }).range(pos));
    pos = line.to + 1;
  }
  return Decoration.set(ranges);
}

const focusPlugin = (initial: Frame["focus"]) => ViewPlugin.fromClass(class {
  focus = initial;
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = focusLines(view, this.focus);
  }

  update(update: ViewUpdate) {
    let changed = update.docChanged || update.viewportChanged;
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(changeFocus)) {
          this.focus = effect.value;
          changed = true;
        }
      }
    }
    if (changed) this.decorations = focusLines(update.view, this.focus);
  }
}, { decorations: plugin => plugin.decorations });

export function StagePreview(props: PreviewProps) {
  const { illustration } = props.frame;
  return (
    <>
      <PreviewBody {...props} />
      {illustration && (
        <div className="stage-illustration">
          <PreviewBody frame={wholeFrame(illustration)} documentPath={props.documentPath}
            resolveImageUrl={props.resolveImageUrl} onClick={props.onClick} />
        </div>
      )}
    </>
  );
}

function PreviewBody(props: PreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef<EditorView | null>(null);
  const last = useRef<Frame | null>(null);
  const live = useRef(props);
  live.current = props;
  const { frame, light, documentPath } = props;
  const syntax = markdownSyntaxFor(light ? "light" : "full", frame.text.length);

  useLayoutEffect(() => {
    const initial = live.current.frame;
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial.text,
        extensions: editorExtensions(
          { onSave: noop, onToggleReading: noop, onReopenClosed: noop },
          [
            EditorState.readOnly.of(true),
            EditorView.editable.of(false),
            EditorView.contentAttributes.of({ "aria-label": "只读正文" }),
            livePreviewExtension({ revealSelection: false }),
            focusPlugin(initial.focus),
            tableWidgetsExtension({
              editable: false, onRequestEdit: noop,
              renderMath: !light, ...(light && { maxRenderedCells: 1_000 }),
            }),
            ...(light ? [] : [
              mathWidgetsExtension({ revealSelection: false }),
              imageWidgetsExtension({
                getDocumentPath: () => documentPath,
                resolveLocalUrl: path => live.current.resolveImageUrl(path),
              }, { revealSelection: false }),
            ]),
          ],
          markdownLanguageExtension(syntax),
        ),
      }),
    });
    current.current = view;
    last.current = initial;
    live.current.onView?.(view);
    let handle = 0;
    const layout = () => {
      if (handle) return;
      handle = requestAnimationFrame(() => {
        handle = 0;
        live.current.onLayout?.(view);
      });
    };
    const scroll = () => live.current.onScroll?.(view);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(layout) : null;
    observer?.observe(view.contentDOM);
    observer?.observe(view.scrollDOM);
    view.scrollDOM.addEventListener("scroll", scroll, { passive: true });
    view.dom.addEventListener("load", layout, true);
    view.dom.addEventListener("opus-math-ready", layout);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(handle);
      view.scrollDOM.removeEventListener("scroll", scroll);
      view.dom.removeEventListener("load", layout, true);
      view.dom.removeEventListener("opus-math-ready", layout);
      live.current.onView?.(null);
      current.current = null;
      last.current = null;
      view.destroy();
    };
  }, [documentPath, light, syntax]);

  useLayoutEffect(() => {
    const view = current.current!;
    let handle = 0;
    const animations: Animation[] = [];
    const dispose = afterComposition(view, () => {
      const prev = last.current;
      const changed = prev?.text !== frame.text;
      if (changed || prev.focus.from !== frame.focus.from || prev.focus.to !== frame.focus.to) {
        view.dispatch({
          ...(changed && {
            changes: { from: 0, to: view.state.doc.length, insert: frame.text },
            selection: { anchor: 0 },
          }),
          effects: changeFocus.of(frame.focus),
          annotations: Transaction.addToHistory.of(false),
        });
        if (changed) view.scrollDOM.scrollTop = 0;
        last.current = frame;
        if (changed && frame.multiple !== undefined && !light &&
            !prefersReducedMotion() && typeof view.dom.animate === "function") {
          // Keep selection geometry fixed. Only reveal newly added rows.
          const rows = view.contentDOM.querySelectorAll(".stage-current");
          for (let i = 0; i < Math.min(MAX_EDITOR_MOTION_TARGETS, rows.length); i++) {
            animations.push(rows[i].animate([
              { opacity: .08, clipPath: "inset(0 0 14% 0)" },
              { opacity: 1, clipPath: "inset(0 0 0 0)" },
            ], { duration: 220, easing: "ease-out" }));
          }
        }
      }
      // One short pre-paint slice if the first parse yielded. Don't wait
      // for the idle worker to style the first lines of a new slide.
      handle = requestAnimationFrame(() => {
        if (view.compositionStarted) return;
        if (syntaxTree(view.state).length < view.viewport.to) {
          forceParsing(view, view.viewport.to, SLIDE_PARSE_SLICE_MS);
        }
        live.current.onLayout?.(view);
      });
    });
    return () => {
      dispose?.();
      animations.forEach(a => a.cancel());
      cancelAnimationFrame(handle);
    };
  }, [frame.text, frame.focus.from, frame.focus.to, documentPath, light, syntax]);

  return (
    <div
      ref={host}
      className="presentation-slide-host"
      data-badge={frame.badge}
      style={frame.badge ? { "--stage-badge": `"${frame.badge}"` } as React.CSSProperties : undefined}
      onClick={event => {
        if (current.current) live.current.onClick?.(event, current.current);
      }}
    />
  );
}

export const wholeFrame = (text: string): Frame => ({
  text, focus: { from: 0, to: text.length }, headingEnd: 0,
});
