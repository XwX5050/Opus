import type { EditorView } from "@codemirror/view";

// Notify the selection consumer directly. The shell does not participate
// in caret movement, and no subscription exists while the panel is hidden.
const subscriptions = new WeakMap<EditorView, () => void>();

export function observeSelection(view: EditorView, update: () => void) {
  subscriptions.set(view, update);
  return () => { subscriptions.delete(view); };
}

export function publishSelection(view: EditorView) {
  subscriptions.get(view)?.();
}
