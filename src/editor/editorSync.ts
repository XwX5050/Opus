import { Annotation, type Text, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const externalValueSync = Annotation.define<boolean>();

/** Apply only the most recent React props after CodeMirror releases the IME.
 * The timer covers WebViews that occasionally miss compositionend. */
export function afterComposition(view: EditorView, apply: () => void): (() => void) | undefined {
  if (!view.compositionStarted) {
    apply();
    return;
  }
  let disposed = false;
  let timer: ReturnType<typeof setTimeout>;
  const cleanup = () => {
    disposed = true;
    clearTimeout(timer);
    view.contentDOM.removeEventListener("compositionend", end);
  };
  const check = () => {
    if (disposed) return;
    clearTimeout(timer);
    if (view.compositionStarted) {
      timer = setTimeout(check, 50);
      return;
    }
    cleanup();
    apply();
  };
  const end = () => queueMicrotask(check);
  view.contentDOM.addEventListener("compositionend", end);
  timer = setTimeout(check, 50);
  return cleanup;
}

export function syncExternalText(view: EditorView, previous: string, value: string): void {
  const doc = view.state.doc;
  let from = 0;
  let to = doc.length;
  let insert = value;
  if (previous.length === doc.length) {
    const min = Math.min(previous.length, value.length);
    while (from < min && previous[from] === value[from]) from++;
    let suffix = 0;
    while (
      suffix < min - from &&
      previous[previous.length - 1 - suffix] === value[value.length - 1 - suffix]
    ) suffix++;
    to = previous.length - suffix;
    insert = value.slice(from, value.length - suffix);
  }
  // Count offsets after the editor's newline normalization, including CRLF
  // values received from file reloads or a translation provider.
  const change = insert.includes("\r") ? view.state.toText(insert) : insert;
  const length = doc.length - (to - from) + change.length;
  const { anchor, head } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: change },
    selection: { anchor: Math.min(anchor, length), head: Math.min(head, length) },
    annotations: [Transaction.addToHistory.of(false), externalValueSync.of(true)],
  });
}

/** A translated paragraph often occupies fewer visual rows. Pin the current
 * logical line on each paint, re-reading it each time so scrolling wins. */
export function translationScrollAnchor(view: EditorView) {
  if (!view.scrollDOM.clientHeight || view.scrollDOM.scrollTop <= 0) return null;
  const top = view.scrollDOM.scrollTop - view.documentPadding.top;
  const block = view.lineBlockAtHeight(Math.max(0, top));
  const line = view.state.doc.lineAt(block.from);
  // scrollIntoView aligns the glyph box. Reusing the line box here would
  // accumulate its top leading with every partial translation.
  const caret = view.coordsAtPos(line.from, 1);
  const inset = caret ? caret.top - view.scrollDOM.getBoundingClientRect().top : block.top - top;
  return (doc: Text) => {
    const target = doc.line(Math.min(line.number, doc.lines));
    return EditorView.scrollIntoView(target.from, {
      y: "start",
      yMargin: target.text === line.text ? inset : Math.max(inset, 0),
    });
  };
}
