import type { Segment } from "./segments";

/** Consecutive pairs of original/translated offsets, including the end.
 * Retain only lengths once a translation completes. No extra document copy. */
export type TranslationAlignment = Uint32Array;

// CodeMirror and the deck use one position per line break, including in
// original Windows files and provider replies with a mix of LF and CRLF.
const editorLength = (text: string) => {
  let length = text.length;
  for (let i = text.indexOf("\r\n"); i >= 0; i = text.indexOf("\r\n", i + 2)) length--;
  return length;
};

export function translationAlignment(segments: readonly Segment[], translations: readonly string[]) {
  const map = new Uint32Array(2 * (segments.length + 1));
  let source = 0, target = 0, next = 0;
  segments.forEach((segment, i) => {
    const result = segment.kind === "protected" ? segment.text : translations[next++] ?? segment.text;
    const size = editorLength(segment.text);
    source += size;
    target += result === segment.text ? size : editorLength(result);
    map[2 * i + 2] = source;
    map[2 * i + 3] = target;
  });
  return map;
}

/** Segment boundaries match exactly. Within a translated segment estimate
 * the position proportionally, then let the caller resolve the paragraph. */
export function alignedOffset(map: TranslationAlignment, offset: number, fromTranslated: boolean) {
  const src = fromTranslated ? 1 : 0;
  const dest = 1 - src;
  let low = 0, high = map.length / 2 - 1;
  if (offset >= map[high * 2 + src]) return map[high * 2 + dest];
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (map[2 * mid + src] <= offset) low = mid;
    else high = mid;
  }
  const size = map[2 * high + src] - map[2 * low + src];
  const ratio = Math.max(0, offset - map[2 * low + src]) / Math.max(1, size);
  const start = map[2 * low + dest];
  return start + Math.floor(ratio * (map[2 * high + dest] - start));
}
