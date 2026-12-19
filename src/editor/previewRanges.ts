import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

interface PreviewRange {
  from: number;
  to: number;
}

/**
 * Keep both selection edges available for cursor movement across atomic
 * decorations. The offscreen interior of a selection can span the entire
 * document. It is planned when it scrolls into view, with the full selection
 * still used to decide which markers to reveal.
 */
export const planningRanges = (view: EditorView): PreviewRange[] => {
  const ranges = [...view.visibleRanges];
  for (const { from, to } of view.state.selection.ranges) {
    ranges.push({ from, to: from });
    if (to !== from) ranges.push({ from: to, to });
  }
  return ranges;
};

// A caret at the closing edge still edits the node. Non-empty selections
// use half-open intervals so an adjacent marker remains hidden.
export const selectionIntersects = (state: EditorState, node: PreviewRange) =>
  state.selection.ranges.some((range) =>
    range.empty
      ? range.from >= node.from && range.from <= node.to
      : range.from < node.to && range.to > node.from,
  );

export const normalizeRanges = (
  docLength: number,
  ranges: readonly PreviewRange[] | undefined,
): PreviewRange[] => {
  if (docLength === 0) return [];
  const requested = ranges ?? [{ from: 0, to: docLength }];
  const normalized = requested
    .map((range) => {
      let from = Math.max(0, Math.min(range.from, range.to, docLength));
      let to = Math.max(0, Math.min(Math.max(range.from, range.to), docLength));
      if (from === to) {
        if (to < docLength) to += 1;
        else from -= 1;
      }
      return { from, to };
    })
    .filter(({ from, to }) => from >= 0 && to > from)
    .sort((left, right) => left.from - right.from || left.to - right.to);

  const merged: PreviewRange[] = [];
  for (const range of normalized) {
    const previous = merged.at(-1);
    if (previous && range.from <= previous.to) {
      previous.to = Math.max(previous.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
};
