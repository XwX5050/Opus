import { Text } from "@codemirror/state";

/** The search port counts Unicode scalars. CodeMirror offsets count UTF-16
 * units. Only walk up to the requested column within the indexed line. */
export const searchMatchOffset = (
  document: Text | string,
  line: number,
  column: number,
): number | null => {
  if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 0) {
    return null;
  }
  const doc = typeof document === "string" ? Text.of(document.split(/\r\n?|\n/)) : document;
  if (line > doc.lines) return null;
  const target = doc.line(line);
  let offset = 0;
  for (const char of target.text) {
    if (column-- === 0) break;
    offset += char.length;
  }
  return target.from + offset;
};
