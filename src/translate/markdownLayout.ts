import { GFM, parser } from "@lezer/markdown";
import { highlightMarkdownExtension } from "../editor/highlightExtension";
import { mathMarkdownExtension } from "../editor/mathExtension";
import { hasTranslatableLetters } from "./languageGuess";
import { PLACEHOLDER_OPEN, protectInlineSpans, type InlineSpan, type ProtectedText } from "./placeholders";
import { MAX_TRANSLATABLE_CHUNK_LENGTH, subdivideSegment } from "./segments";

const grammar = parser.configure([GFM, highlightMarkdownExtension, mathMarkdownExtension]);
const syntax = new Set([
  "HeaderMark", "ListMark", "QuoteMark", "TaskMarker", "TableDelimiter", "HorizontalRule",
  "EmphasisMark", "StrikethroughMark", "HighlightMark", "HardBreak", "Escape", "Entity",
  "LinkMark", "LinkLabel", "LinkTitle", "LinkReference", "URL", "Autolink", "HTMLTag", "Comment",
]);
const literals = new Set(["InlineCode", "InlineMath", "InlineDisplayMath", "BlockMath", "FencedCode"]);
const token = /⟪\d+⟫/g;
type ProtectedMarkdown = ProtectedText & { readonly structured?: boolean };
type EmphasisBoundary = "open" | "close";
type LayoutSpan = InlineSpan & { readonly emphasis?: EmphasisBoundary };

/**
 * Translate a paragraph together so the model can use the surrounding prose.
 * Structural markers are ordered slots, unlike freely movable inline formulas.
 * The editor parses LF. Map those offsets back before slicing the actual note.
 */
export function protectMarkdown(text: string): ProtectedMarkdown {
  if (!/[#>*_~|\[<\\=&]|^[ \t]*(?:[-+]|\d+[.)])| {2}\r?\n|https?:\/\/|www\./m.test(text)) {
    return protectInlineSpans(text);
  }
  const cr: number[] = [];
  const normalized = text.replace(/\r\n/g, (_, offset: number) => {
    cr.push(offset - cr.length);
    return "\n";
  });
  let structured = false;
  const ranges: { from: number; to: number; emphasis?: EmphasisBoundary }[] = [];
  grammar.parse(normalized).iterate({
    enter(node) {
      const { name, from, to } = node;
      if (syntax.has(name)) structured = true;
      else if (!literals.has(name)) return;
      const emphasis = name === "EmphasisMark"
        ? (from === node.node.parent?.from ? "open" : "close")
        : undefined;
      ranges.push({ from, to, emphasis });
      return false;
    },
  });
  if (!structured) return protectInlineSpans(text);
  // Keep row boundaries, nested indentation and any user-written tokens out
  // of the model's control. Adjacent delimiters share one placeholder.
  for (const match of normalized.matchAll(/\n|⟪\d+⟫|[⟪⟫]/g)) {
    ranges.push({ from: match.index, to: match.index + match[0].length });
  }
  ranges.sort((a, b) => a.from - b.from);
  let breaks = 0;
  const offset = (pos: number) => {
    while (breaks < cr.length && cr[breaks] < pos) breaks++;
    return pos + breaks;
  };
  const spans: LayoutSpan[] = [];
  let cursor = 0;
  let result = "";
  for (let i = 0; i < ranges.length; i++) {
    const from = offset(ranges[i].from);
    const emphasis = ranges[i].emphasis;
    let end = ranges[i].to;
    while (i + 1 < ranges.length && !normalized.slice(end, ranges[i + 1].from).trim()) {
      end = Math.max(end, ranges[++i].to);
    }
    const to = offset(end);
    const index = spans.length + 1;
    const placeholder = "⟪" + index + "⟫";
    const original = text.slice(from, to);
    spans.push({ index, placeholder, original, emphasis: /^[*_]+$/.test(original) ? emphasis : undefined });
    result += text.slice(cursor, from) + placeholder;
    cursor = to;
  }
  return { text: result + text.slice(cursor), spans, structured: true };
}

/** The original line separators are now tokens. Prefer those boundaries,
 * then a complete delimiter, before splitting an unusually long prose run. */
export function markdownChunks({ text, spans, structured }: ProtectedMarkdown): string[] {
  const limit = MAX_TRANSLATABLE_CHUNK_LENGTH;
  if (!structured || text.length <= limit) return subdivideSegment(text);
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > limit) {
    let rowEnd = 0;
    let markerEnd = 0;
    for (const match of text.slice(start, start + limit).matchAll(token)) {
      markerEnd = start + match.index + match[0].length;
      const span = spans[Number(match[0].slice(1, -1)) - 1];
      if (span.original.includes("\n")) rowEnd = markerEnd;
    }
    if (markerEnd) {
      const end = rowEnd || markerEnd;
      chunks.push(text.slice(start, end));
      start = end;
    } else {
      const next = text.indexOf(PLACEHOLDER_OPEN, start + 1);
      const end = next < 0 ? text.length : next;
      chunks.push(...subdivideSegment(text.slice(start, end)));
      start = end;
    }
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

/** A provider sometimes wraps an entire response in a Markdown code fence.
 * Actual fenced source blocks never enter a translation request. */
export function unwrapTranslation(reply: string) {
  return /^\s*(`{3,}|~{3,})[ \t]*(?:markdown|md|text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n\1\s*$/i
    .exec(reply)?.[2] ?? reply;
}

export function restoreMarkdown(
  chunk: string, spans: readonly LayoutSpan[], reply: string,
): string | null {
  const received = reply.match(token) ?? [];
  if (received.length !== spans.length ||
      spans.some((span, i) => span.placeholder !== received[i])) return null;
  const parts = reply.split(token);
  const source = chunk.split(token);
  for (let i = 0; i < source.length; i++) {
    const original = source[i];
    const value = parts[i].trim();
    if (/[⟪⟫]/.test(value)) return null;
    if (!hasTranslatableLetters(original)) {
      if (!original.trim() && value) return null;
      parts[i] = original;
    } else {
      if (!value) return null;
      // Spaces next to **, #, list markers and similar delimiters determine
      // how CommonMark parses them, especially next to CJK punctuation.
      parts[i] = original.replace(original.trim(), () => value.replace(/\s*\r?\n\s*/g, " "));
    }
  }
  let result = parts[0];
  spans.forEach((span, i) => {
    // In **Alert**Read, translating the label to 注意： makes the closing
    // delimiter invalid. Add a space only outside the affected marker.
    const before = parts[i], after = parts[i + 1];
    if (span.emphasis === "open" && /[\p{L}\p{N}]$/u.test(before) && /^[\p{P}\p{S}]/u.test(after)) {
      result += " ";
    }
    result += span.original;
    if (span.emphasis === "close" && /[\p{P}\p{S}]$/u.test(before) && /^[\p{L}\p{N}]/u.test(after)) {
      result += " ";
    }
    result += after;
  });
  return result;
}

/** A malformed token must never send a link destination or a table rule
 * through an unprotected retry. Retry only the readable runs, in order. */
export async function retryMarkdown(
  chunk: string, spans: readonly InlineSpan[], batchSize: number,
  translate: (texts: string[]) => Promise<readonly (string | undefined)[]>,
) {
  const parts = chunk.split(token);
  const prose = parts.filter(hasTranslatableLetters);
  const results: (string | undefined)[] = [];
  for (let i = 0; i < prose.length; i += batchSize) {
    const group = prose.slice(i, i + batchSize);
    const translated = await translate(group);
    group.forEach((_, j) => results.push(translated[j]));
  }
  let next = 0;
  const reply = parts.map((part, i) => {
    const value = hasTranslatableLetters(part) ? unwrapTranslation(results[next++] ?? "") : part;
    return value + (spans[i]?.placeholder ?? "");
  }).join("");
  return restoreMarkdown(chunk, spans, reply);
}
