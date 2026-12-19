import type { Input, PartialParse } from "@lezer/common";
import type {
  BlockContext,
  Element,
  InlineContext,
  Line,
  MarkdownExtension,
} from "@lezer/markdown";
import { readLineFromInput } from "./markdownInput";
import {
  countBlockquoteDepth,
  displayDelimiter,
  findDisplayClose,
  mathFence,
  matchInlineMath,
  stripBlockquotePrefix,
} from "./mathSyntax";

export const InlineMath = "InlineMath";
export const InlineDisplayMath = "InlineDisplayMath";
export const BlockMath = "BlockMath";

const dollar = 36;
const backslash = 92;
const openParen = 40;
const MAX_BLOCK_LOOKAHEAD_LINES = 2000;
const FENCE_OPEN_RE = /^[\t ]*(?:(`{3,})(?![^\n]*`)|(~{3,}))/;
const FENCE_CLOSE_RE = /^[\t ]*(`{3,}|~{3,})[\t ]*\r?$/;
const TRAILING_WS_RE = /^[\t ]*\r?$/;

interface InlineMathContext extends InlineContext {
  // End offset of the InlineMath/InlineDisplayMath element most recently added
  // on this line, so a "$" immediately following a closing "$" can open the next
  // formula.
  lastClosedMathEnd?: number;
}

interface ResolvedBlockMath {
  readonly from: number;
  readonly to: number;
  readonly closingLineStart: number;
  readonly singleLine: boolean;
}

const activeInputs: Input[] = [];

const nextLineOffsetAfterCurrent = (
  input: Input,
  cx: BlockContext,
  openingLine: Line,
): number => {
  let pos = cx.lineStart + openingLine.text.length;
  if (pos >= input.length) return input.length;
  const sep = input.read(pos, Math.min(input.length, pos + 2));
  if (sep.startsWith("\r\n")) return pos + 2;
  if (sep.startsWith("\n") || sep.startsWith("\r")) return pos + 1;
  return pos + 1;
};

const resolveBlockMath = (
  cx: BlockContext,
  line: Line,
): ResolvedBlockMath | null => {
  const rest = line.text.slice(line.pos);
  const delimiter = displayDelimiter(rest);
  const fence = mathFence(rest);
  if (!delimiter && !fence) return null;
  const from = cx.lineStart + line.pos;
  if (delimiter) {
    const close = findDisplayClose(rest, delimiter.close, delimiter.open.length);
    if (close >= 0) {
      const end = close + delimiter.close.length;
      if (!TRAILING_WS_RE.test(rest.slice(end)) ||
          !rest.slice(delimiter.open.length, close).trim()) return null;
      return { from, to: from + end, closingLineStart: cx.lineStart, singleLine: true };
    }
  }

  const input = activeInputs.at(-1);
  if (!input) return null;

  const quoteDepth = countBlockquoteDepth(line.text.slice(0, line.basePos));
  const openingHasContent = delimiter && rest.slice(delimiter.open.length).trim().length > 0;
  let pos = nextLineOffsetAfterCurrent(input, cx, line);

  for (let count = 0; count < MAX_BLOCK_LOOKAHEAD_LINES; count += 1) {
    const lineStart = pos;
    const read = readLineFromInput(input, lineStart);
    if (!read) return null;
    pos = read.nextLineStart;

    const strippedResult = stripBlockquotePrefix(read.text, quoteDepth);
    if (!strippedResult) return null;
    const stripped = strippedResult.content;

    let closeEnd = -1;
    if (fence) {
      const match = FENCE_CLOSE_RE.exec(stripped);
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) {
        closeEnd = stripped.trimEnd().length;
      }
    } else if (delimiter) {
      // A new Markdown fence must not be consumed by an unfinished equation.
      if (FENCE_OPEN_RE.test(stripped) || (openingHasContent && !stripped.trim())) return null;
      const close = findDisplayClose(stripped, delimiter.close);
      if (close !== -1) {
        closeEnd = close + delimiter.close.length;
        if (!TRAILING_WS_RE.test(stripped.slice(closeEnd))) return null;
      }
    }
    if (closeEnd >= 0) {
      return {
        from,
        to: lineStart + strippedResult.offset + closeEnd,
        closingLineStart: lineStart,
        singleLine: false,
      };
    }
  }

  return null;
};

const parseBlockMath = (cx: BlockContext, line: Line) => {
  const resolved = resolveBlockMath(cx, line);
  if (!resolved) return false;

  if (resolved.singleLine) {
    cx.nextLine();
    cx.addElement(cx.elt(BlockMath, resolved.from, resolved.to));
    return true;
  }

  const children: Element[] = [];
  while (cx.nextLine()) {
    for (const marker of line.markers) {
      if (marker.from >= resolved.from && marker.to <= resolved.to) {
        children.push(marker);
      }
    }
    if (cx.lineStart === resolved.closingLineStart) {
      cx.nextLine();
      cx.addElement(cx.elt(BlockMath, resolved.from, resolved.to, children));
      return true;
    }
  }
  return false;
};

export const mathMarkdownExtension: MarkdownExtension = {
  defineNodes: [InlineMath, InlineDisplayMath, { name: BlockMath, block: true }],
  parseBlock: [
    {
      name: "BlockMath",
      before: "FencedCode",
      endLeaf: (cx, line) => resolveBlockMath(cx, line) !== null,
      parse: parseBlockMath,
    },
  ],
  parseInline: [
    {
      name: "InlineMath",
      before: "Escape",
      parse(cx, next, pos) {
        if (next !== dollar && next !== backslash) return -1;
        if (next === backslash && cx.char(pos + 1) !== openParen) return -1;
        const allowPrecedingDollar =
          (cx as InlineMathContext).lastClosedMathEnd === pos;
        const match = matchInlineMath(
          cx.text,
          pos - cx.offset,
          cx.text.length,
          allowPrecedingDollar,
        );
        if (!match) return -1;

        const from = cx.offset + match.from;
        const to = cx.offset + match.to;
        (cx as InlineMathContext).lastClosedMathEnd = to;
        const nodeName = match.displayMode ? InlineDisplayMath : InlineMath;
        return cx.addElement(cx.elt(nodeName, from, to));
      },
    },
  ],
  wrap(inner: PartialParse, input: Input) {
    return {
      advance() {
        activeInputs.push(input);
        try {
          return inner.advance();
        } finally {
          activeInputs.pop();
        }
      },
      get parsedPos() {
        return inner.parsedPos;
      },
      stopAt(pos: number) {
        inner.stopAt(pos);
      },
      get stoppedAt() {
        return inner.stoppedAt;
      },
    };
  },
};
