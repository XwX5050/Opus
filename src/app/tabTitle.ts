const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null;

/** Keep as much of the two ends as fits, including the extension when possible. */
export function fitTabTitle(title: string, fits: (text: string) => boolean): string {
  if (fits(title)) return title;

  const extensionLength = title.match(/\.(?:md|markdown)$/i)?.[0].length ?? 0;
  const parts = segmenter
    ? Array.from(segmenter.segment(title), part => part.segment)
    : Array.from(title);

  // Search by grapheme count, but check actual rendered width. Reserve the
  // extension first and split the remaining characters 60/40 in favor of the head.
  let low = 2;
  let high = parts.length - 1;
  let result = "…";
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const head = Math.max(1, Math.round((count - extensionLength) * 0.6));
    const candidate = parts.slice(0, head).join("") + "…" + parts.slice(head - count).join("");
    if (fits(candidate)) {
      result = candidate;
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  return result;
}
