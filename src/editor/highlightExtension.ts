import { tags } from "@lezer/highlight";
import type { MarkdownExtension } from "@lezer/markdown";
import { matchInlineMath } from "./mathSyntax";

export const Highlight = "Highlight";
export const HighlightMark = "HighlightMark";

const equals = 61;
const backtick = 96;
const dollar = 36;
const openParen = 40;
const backslash = 92;

const isWhitespace = (character: number) =>
  character === 9 || character === 10 || character === 13 || character === 32;

const findCodeSpanClose = (
  text: string,
  from: number,
  runLength: number,
): number => {
  for (let cursor = from; cursor < text.length; cursor += 1) {
    const ch = text.charCodeAt(cursor);
    if (ch === 10 || ch === 13) return -1;
    if (ch !== backtick) continue;
    let runEnd = cursor + 1;
    while (runEnd < text.length && text.charCodeAt(runEnd) === backtick) {
      runEnd += 1;
    }
    if (runEnd - cursor === runLength) return cursor;
    cursor = runEnd - 1;
  }
  return -1;
};

export const highlightMarkdownExtension: MarkdownExtension = {
  defineNodes: [
    Highlight,
    { name: HighlightMark, style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: Highlight,
      after: "Emphasis",
      parse(cx, next, pos) {
        if (
          next !== equals ||
          cx.char(pos - 1) === equals ||
          cx.char(pos + 1) !== equals ||
          cx.char(pos + 2) === equals ||
          isWhitespace(cx.char(pos + 2))
        ) {
          return -1;
        }

        let lastClosedMathEnd = -1;
        for (let cursor = pos + 2; cursor < cx.end - 1; cursor += 1) {
          const character = cx.char(cursor);
          if (character === 10 || character === 13) return -1;
          if (character === backtick) {
            let runEnd = cursor + 1;
            while (runEnd < cx.end && cx.char(runEnd) === backtick) {
              runEnd += 1;
            }
            const close = findCodeSpanClose(
              cx.text,
              runEnd - cx.offset,
              runEnd - cursor,
            );
            if (close !== -1) {
              cursor = cx.offset + close + (runEnd - cursor) - 1;
              continue;
            }
            cursor = runEnd - 1;
            continue;
          }
          if (
            character === dollar ||
            (character === backslash && cx.char(cursor + 1) === openParen)
          ) {
            const match = matchInlineMath(
              cx.text,
              cursor - cx.offset,
              cx.text.length,
              lastClosedMathEnd === cursor,
            );
            if (match) {
              lastClosedMathEnd = cx.offset + match.to;
              cursor = lastClosedMathEnd - 1;
              continue;
            }
          }
          if (character === backslash) {
            cursor += 1;
            continue;
          }
          if (
            character === equals &&
            cx.char(cursor - 1) !== equals &&
            cx.char(cursor + 1) === equals &&
            cx.char(cursor + 2) !== equals &&
            !isWhitespace(cx.char(cursor - 1))
          ) {
            return cx.addElement(
              cx.elt(Highlight, pos, cursor + 2, [
                cx.elt(HighlightMark, pos, pos + 2),
                ...cx.parser.parseInline(cx.slice(pos + 2, cursor), pos + 2),
                cx.elt(HighlightMark, cursor, cursor + 2),
              ]),
            );
          }
        }
        return -1;
      },
    },
  ],
};
