import type { Input, PartialParse } from "@lezer/common";
import type {
  BlockContext,
  Element,
  InlineContext,
  Line,
  MarkdownExtension,
} from "@lezer/markdown";
import {
  RAW_DISPLAY_MATH_ENVS,
  countBlockquoteDepth,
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
const RAW_ENV_OPEN_RE = /^\\begin\{([A-Za-z]+\*?)\}/;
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

/**
 * Reads one logical line from `input` starting at `lineStart` without copying
 * the entire remaining document. Returns the line text without its trailing
 * line break, plus `nextLineStart` (past `\r\n` or `\n`, or `input.length` at EOF).
 */
const readLineFromInput = (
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

const findUnescapedToken = (
  text: string,
  from: number,
  token: string,
): number => {
  for (let cursor = from; cursor < text.length; cursor += 1) {
    if (text.charCodeAt(cursor) === backslash) {
      if (text.startsWith(token, cursor)) {
        return cursor;
      }
      cursor += 1;
      continue;
    }
    if (text.startsWith(token, cursor)) {
      return cursor;
    }
  }
  return -1;
};

const findFirstUnescapedDollarPair = (text: string, from: number): number => {
  for (let cursor = from; cursor < text.length; cursor += 1) {
    const ch = text.charCodeAt(cursor);
    if (ch === backslash) {
      cursor += 1;
      continue;
    }
    if (ch === dollar && text.charCodeAt(cursor + 1) === dollar) {
      return cursor;
    }
  }
  return -1;
};

const findUnescapedBracketClose = (text: string, from: number): number => {
  for (let cursor = from; cursor < text.length; cursor += 1) {
    if (text.charCodeAt(cursor) === backslash) {
      if (text[cursor + 1] === "]") return cursor;
      cursor += 1;
    }
  }
  return -1;
};

interface BlockMatcher {
  readonly openLength: number;
  findSingleLineClose(rest: string): number | null;
  findMultiLineClose(strippedLine: string): number | null;
}

const blockMatcherFor = (rest: string): BlockMatcher | null => {
  if (rest.startsWith("$$") && !rest.startsWith("$$$")) {
    return {
      openLength: 2,
      findSingleLineClose(text) {
        const closeIdx = findFirstUnescapedDollarPair(text, 2);
        if (closeIdx === -1) return null;
        if (
          text.slice(2, closeIdx).trim().length > 0 &&
          TRAILING_WS_RE.test(text.slice(closeIdx + 2))
        ) {
          return closeIdx + 2;
        }
        return null;
      },
      findMultiLineClose(strippedLine) {
        const closeIdx = findFirstUnescapedDollarPair(strippedLine, 0);
        if (closeIdx === -1) return null;
        return TRAILING_WS_RE.test(strippedLine.slice(closeIdx + 2))
          ? closeIdx + 2
          : null;
      },
    };
  }

  if (rest.startsWith("\\[")) {
    return {
      openLength: 2,
      findSingleLineClose(text) {
        const closeIdx = findUnescapedBracketClose(text, 2);
        if (closeIdx === -1) return null;
        if (
          text.slice(2, closeIdx).trim().length > 0 &&
          TRAILING_WS_RE.test(text.slice(closeIdx + 2))
        ) {
          return closeIdx + 2;
        }
        return null;
      },
      findMultiLineClose(strippedLine) {
        const closeIdx = findUnescapedBracketClose(strippedLine, 0);
        if (closeIdx === -1) return null;
        return TRAILING_WS_RE.test(strippedLine.slice(closeIdx + 2))
          ? closeIdx + 2
          : null;
      },
    };
  }

  const rawEnv = RAW_ENV_OPEN_RE.exec(rest);
  if (rawEnv && RAW_DISPLAY_MATH_ENVS.has(rawEnv[1])) {
    const closeToken = `\\end{${rawEnv[1]}}`;
    const openLength = rawEnv[0].length;
    return {
      openLength,
      findSingleLineClose(text) {
        const closeIdx = findUnescapedToken(text, openLength, closeToken);
        if (closeIdx === -1) return null;
        const closeEnd = closeIdx + closeToken.length;
        return TRAILING_WS_RE.test(text.slice(closeEnd)) ? closeEnd : null;
      },
      findMultiLineClose(strippedLine) {
        const closeIdx = findUnescapedToken(strippedLine, 0, closeToken);
        if (closeIdx === -1) return null;
        const closeEnd = closeIdx + closeToken.length;
        return TRAILING_WS_RE.test(strippedLine.slice(closeEnd)) ? closeEnd : null;
      },
    };
  }

  return null;
};

const resolveBlockMath = (
  cx: BlockContext,
  line: Line,
): ResolvedBlockMath | null => {
  const rest = line.text.slice(line.pos);
  const matcher = blockMatcherFor(rest);
  if (!matcher) return null;

  const from = cx.lineStart + line.pos;
  const singleCloseEnd = matcher.findSingleLineClose(rest);
  if (singleCloseEnd !== null) {
    return {
      from,
      to: from + singleCloseEnd,
      closingLineStart: cx.lineStart,
      singleLine: true,
    };
  }

  // If the opening line already had a closer with trailing non-whitespace text
  // (e.g. `$$a$$ after` or `\[1\] text`), don't scan into later lines.
  if (
    matcher.openLength === 2 &&
    rest.startsWith("$$") &&
    findFirstUnescapedDollarPair(rest, 2) !== -1
  ) {
    return null;
  }
  if (
    matcher.openLength === 2 &&
    rest.startsWith("\\[") &&
    findUnescapedBracketClose(rest, 2) !== -1
  ) {
    return null;
  }

  const input = activeInputs.at(-1);
  if (!input) return null;

  const quoteDepth = countBlockquoteDepth(line.text.slice(0, line.basePos));
  const openingHasContent = rest.slice(matcher.openLength).trim().length > 0;
  let pos = nextLineOffsetAfterCurrent(input, cx, line);
  let fenceChar = "";
  let fenceLen = 0;

  for (let count = 0; count < MAX_BLOCK_LOOKAHEAD_LINES; count += 1) {
    const lineStart = pos;
    const read = readLineFromInput(input, lineStart);
    if (!read) return null;
    pos = read.nextLineStart;

    const strippedResult = stripBlockquotePrefix(read.text, quoteDepth);
    if (!strippedResult) return null;
    const stripped = strippedResult.content;

    if (fenceLen > 0) {
      const closeFence = FENCE_CLOSE_RE.exec(stripped);
      if (
        closeFence &&
        closeFence[1][0] === fenceChar &&
        closeFence[1].length >= fenceLen
      ) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(stripped);
    if (fenceMatch) {
      const run = fenceMatch[1] ?? fenceMatch[2];
      fenceChar = run[0];
      fenceLen = run.length;
      continue;
    }

    if (openingHasContent && stripped.trim().length === 0) {
      return null;
    }

    const closeEnd = matcher.findMultiLineClose(stripped);
    if (closeEnd !== null) {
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
