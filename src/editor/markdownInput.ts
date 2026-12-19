import type { Input } from "@lezer/common";

/**
 * Reads one logical line from `input` starting at `lineStart` without copying
 * the entire remaining document. Returns the line text without its trailing
 * line break, plus `nextLineStart` (past `\r\n` or `\n`, or `input.length` at EOF).
 */
export const readLineFromInput = (
  input: Input,
  lineStart: number,
): { text: string; nextLineStart: number } | null => {
  if (lineStart >= input.length) return null;
  let text = "";
  let pos = lineStart;
  while (pos < input.length) {
    const chunk = input.chunk(pos);
    if (chunk.length === 0) break;
    const nl = chunk.indexOf("\n");
    if (nl === -1) {
      text += chunk;
      pos += chunk.length;
      continue;
    }
    text += chunk.slice(0, nl);
    const nextLineStart = pos + nl + 1;
    if (text.endsWith("\r")) {
      text = text.slice(0, -1);
    }
    return { text, nextLineStart };
  }
  if (text.endsWith("\r")) {
    text = text.slice(0, -1);
  }
  return { text, nextLineStart: input.length };
};
