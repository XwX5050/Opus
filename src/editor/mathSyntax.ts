export interface InlineMathMatch {
  readonly from: number;
  readonly to: number;
  readonly source: string;
  readonly displayMode: boolean;
  readonly delimiter: "$" | "$$" | "\\(";
}

export const RAW_DISPLAY_MATH_ENVS: ReadonlySet<string> = new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "aligned",
  "gather",
  "gather*",
  "gathered",
  "alignat",
  "alignat*",
  "CD",
  "multline",
  "multline*",
  "eqnarray",
  "eqnarray*",
  "flalign",
  "flalign*",
]);

const dollar = 36;
const backslash = 92;
const openParen = 40;
const closeParen = 41;

export const isDigitCode = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 0xff10 && code <= 0xff19);

export const isMathWhitespace = (code: number): boolean =>
  code === 9 || code === 10 || code === 13 || code === 32;

export const hasOddTrailingBackslashes = (
  text: string,
  end: number,
): boolean => {
  let backslashes = 0;
  for (let index = end - 1; index >= 0 && text.charCodeAt(index) === backslash; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
};

export const countBlockquoteDepth = (prefix: string): number => {
  let depth = 0;
  for (let index = 0; index < prefix.length; index += 1) {
    if (prefix.charCodeAt(index) === 62) depth += 1;
  }
  return depth;
};

export const stripBlockquotePrefix = (
  lineText: string,
  depth: number,
): { offset: number; content: string } | null => {
  if (depth <= 0) return { offset: 0, content: lineText };
  let offset = 0;
  for (let level = 0; level < depth; level += 1) {
    while (
      offset < lineText.length &&
      (lineText[offset] === " " || lineText[offset] === "\t")
    ) {
      offset += 1;
    }
    if (lineText[offset] !== ">") return null;
    offset += 1;
    if (
      offset < lineText.length &&
      (lineText[offset] === " " || lineText[offset] === "\t")
    ) {
      offset += 1;
    }
  }
  return { offset, content: lineText.slice(offset) };
};

export const matchInlineMath = (
  text: string,
  from: number,
  to: number = text.length,
  allowPrecedingDollar = false,
): InlineMathMatch | null => {
  if (from < 0 || from >= to) return null;
  const first = text.charCodeAt(from);

  if (first === backslash && from + 1 < to && text.charCodeAt(from + 1) === openParen) {
    if (hasOddTrailingBackslashes(text, from)) return null;
    for (let cursor = from + 2; cursor < to; cursor += 1) {
      const ch = text.charCodeAt(cursor);
      if (ch === 10 || ch === 13) return null;
      if (ch === backslash) {
        if (cursor + 1 < to && text.charCodeAt(cursor + 1) === closeParen) {
          const interior = text.slice(from + 2, cursor);
          const trimmed = interior.trim();
          if (trimmed.length === 0) return null;
          return {
            from,
            to: cursor + 2,
            source: trimmed,
            displayMode: false,
            delimiter: "\\(",
          };
        }
        cursor += 1;
      }
    }
    return null;
  }

  if (first !== dollar) return null;
  if (hasOddTrailingBackslashes(text, from)) return null;
  if (from > 0 && text.charCodeAt(from - 1) === dollar && !allowPrecedingDollar) {
    return null;
  }

  if (from + 1 < to && text.charCodeAt(from + 1) === dollar) {
    if (from + 2 < to && text.charCodeAt(from + 2) === dollar) return null;
    for (let cursor = from + 2; cursor < to; cursor += 1) {
      const ch = text.charCodeAt(cursor);
      if (ch === 10 || ch === 13) return null;
      if (ch === backslash) {
        cursor += 1;
        continue;
      }
      if (ch === dollar && cursor + 1 < to && text.charCodeAt(cursor + 1) === dollar) {
        const interior = text.slice(from + 2, cursor);
        const trimmed = interior.trim();
        if (trimmed.length === 0) return null;
        return {
          from,
          to: cursor + 2,
          source: trimmed,
          displayMode: true,
          delimiter: "$$",
        };
      }
    }
    return null;
  }

  if (from + 1 >= to || isMathWhitespace(text.charCodeAt(from + 1))) {
    return null;
  }

  for (let cursor = from + 1; cursor < to; cursor += 1) {
    const ch = text.charCodeAt(cursor);
    if (ch === 10 || ch === 13) return null;
    if (ch === backslash) {
      cursor += 1;
      continue;
    }
    if (ch === dollar) {
      const prevCode = text.charCodeAt(cursor - 1);
      const nextCode = cursor + 1 < to ? text.charCodeAt(cursor + 1) : -1;
      if (!isMathWhitespace(prevCode) && !isDigitCode(nextCode)) {
        return {
          from,
          to: cursor + 1,
          source: text.slice(from + 1, cursor),
          displayMode: false,
          delimiter: "$",
        };
      }
      return null;
    }
  }

  return null;
};

export const extractInlineMathSource = (
  raw: string,
): { source: string; displayMode: boolean } => {
  if (raw.startsWith("$$") && raw.endsWith("$$") && raw.length >= 4) {
    return { source: raw.slice(2, -2).trim(), displayMode: true };
  }
  if (raw.startsWith("\\(") && raw.endsWith("\\)") && raw.length >= 4) {
    return { source: raw.slice(2, -2).trim(), displayMode: false };
  }
  return { source: raw.slice(1, -1), displayMode: false };
};

export const extractBlockMathSource = (
  raw: string,
  quoteDepth = 0,
): string => {
  let content = raw;
  if (quoteDepth > 0) {
    const lines = raw.split(/\r?\n/);
    content = lines
      .map((line, index) => {
        if (index === 0) return line;
        return stripBlockquotePrefix(line, quoteDepth)?.content ?? line;
      })
      .join("\n");
  }

  const stripBlockDelimiters = (
    openPattern: RegExp,
    closePattern: RegExp,
  ): string => {
    const hadLeadingNewline = openPattern.test(content);
    const hadTrailingNewline = closePattern.test(content);
    let stripped = hadLeadingNewline
      ? content.replace(openPattern, "")
      : content.slice(2);
    stripped = hadTrailingNewline
      ? stripped.replace(closePattern, "")
      : stripped.slice(0, -2);
    return stripped.includes("\n") ? stripped : stripped.trim();
  };

  if (content.startsWith("$$") && content.endsWith("$$") && content.length >= 4) {
    return stripBlockDelimiters(/^\$\$[\t ]*\r?\n/, /\r?\n[\t ]*\$\$$/);
  }

  if (content.startsWith("\\[") && content.endsWith("\\]") && content.length >= 4) {
    return stripBlockDelimiters(/^\\\[[\t ]*\r?\n/, /\r?\n[\t ]*\\\]$/);
  }

  return content;
};
