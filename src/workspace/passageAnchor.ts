/** CodeMirror positions are UTF-16 offsets into the LF-normalized document. */
export interface PassageAnchor {
  readonly from: number;
  readonly to: number;
  readonly line: number;
  readonly head: string;
  readonly tail: string;
  readonly before: string;
  readonly after: string;
  /** A surviving copy alone cannot identify a selection that used to repeat. */
  readonly repeated?: true;
  /** Text consistency check for a selection too long to store in full. */
  readonly checksum?: number;
}

const headLimit = 128;
const tailLimit = 64;
const contextLimit = 48;

const unsigned = (value: unknown): value is number =>
  typeof value === "number" && value === (value >>> 0);

const validSample = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit &&
  !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);

function splitsPair(text: string, at: number) {
  const high = text.charCodeAt(at - 1);
  const low = text.charCodeAt(at);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

function countBreaks(text: string, end: number) {
  let count = 0;
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) count++;
  return count;
}

// A clipped sample can be one code unit shorter to avoid splitting a pair.
const sampleFits = (size: number, available: number, limit: number) =>
  available <= limit ? size === available : size === limit || size === limit - 1;

export function normalizePassageAnchor(value: unknown): PassageAnchor | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return null;
  const { from, to, line, head, tail, before, after, checksum, repeated } = value as Partial<PassageAnchor>;
  if (repeated !== undefined && repeated !== true) return null;
  if (!unsigned(from) || !unsigned(to) || from >= to || !unsigned(line) || line === 0 ||
      !validSample(head, headLimit) || !validSample(tail, tailLimit) ||
      !validSample(before, contextLimit) || !validSample(after, contextLimit)) return null;
  const length = to - from;
  if (!sampleFits(head.length, length, headLimit) ||
      !sampleFits(tail.length, length - head.length, tailLimit) ||
      !sampleFits(before.length, from, contextLimit)) return null;

  const earlierBreaks = line - 1 - countBreaks(before, before.length);
  if (earlierBreaks < 0 || earlierBreaks > from - before.length) return null;
  const anchor: PassageAnchor = { from, to, line, head, tail, before, after, ...(repeated && { repeated }) };
  if (head.length + tail.length === length) return checksum === undefined ? anchor : null;
  return unsigned(checksum) ? { ...anchor, checksum } : null;
}

// A rolling text checksum keeps overlapping long candidates linear in the
// document length, even when the prefix occurs at nearly every position.
const base = 16777619;
function checksumOf(text: string, from: number, to: number) {
  let sum = 0;
  for (let i = from; i < to; i++) sum = Math.imul(sum, base) + text.charCodeAt(i);
  return sum >>> 0;
}

export function capturePassage(text: string, from: number, to: number): PassageAnchor | null {
  if (!unsigned(from) || !unsigned(to) || from >= to || to > text.length ||
      splitsPair(text, from) || splitsPair(text, to)) return null;

  let headEnd = Math.min(to, from + headLimit);
  if (splitsPair(text, headEnd)) headEnd--;
  let tailStart = Math.max(headEnd, to - tailLimit);
  if (splitsPair(text, tailStart)) tailStart++;
  let beforeStart = Math.max(0, from - contextLimit);
  if (splitsPair(text, beforeStart)) beforeStart++;
  let afterEnd = Math.min(text.length, to + contextLimit);
  if (splitsPair(text, afterEnd)) afterEnd--;

  const selected = text.slice(from, to);
  const repeated = selected.length < text.length &&
    (text.indexOf(selected) !== from || text.indexOf(selected, from + 1) !== -1);
  return normalizePassageAnchor({
    from, to, line: 1 + countBreaks(text, from),
    head: text.slice(from, headEnd),
    tail: text.slice(tailStart, to),
    before: text.slice(beforeStart, from),
    after: text.slice(to, afterEnd),
    ...(repeated && { repeated }),
    ...(headEnd < tailStart && { checksum: checksumOf(text, from, to) }),
  });
}

function checksumMatches(text: string, length: number, expected: number) {
  let previous = -1;
  let sum = 0;
  let weight = 0;
  return (from: number) => {
    if (from === previous) return (sum >>> 0) === expected;
    if (previous < 0 || from < previous || from - previous >= length) {
      sum = checksumOf(text, from, from + length);
    } else {
      if (!weight) {
        weight = 1;
        for (let i = 0; i < length; i++) weight = Math.imul(weight, base);
      }
      for (let i = previous; i < from; i++) {
        sum = Math.imul(sum, base) - Math.imul(text.charCodeAt(i), weight) + text.charCodeAt(i + length);
      }
    }
    previous = from;
    return (sum >>> 0) === expected;
  };
}

/** Number of adjacent UTF-16 units retained on both sides of a candidate. */
export function passageContextScore(text: string, from: number, to: number, anchor: PassageAnchor) {
  const { before, after } = anchor;
  let left = 0;
  let right = 0;
  while (left < before.length && before[before.length - left - 1] === text[from - left - 1]) left++;
  while (right < after.length && after[right] === text[to + right]) right++;
  if (left && splitsPair(before, before.length - left)) left--;
  if (right && splitsPair(after, right)) right--;
  return left + right;
}

// Deleting one of two copies can move its sibling to the saved offset. Require
// the surrounding line to agree. For a whole line, check a neighboring side.
function confirmsSurvivor(text: string, at: number, anchor: PassageAnchor) {
  const { before, after } = anchor;
  const end = at + anchor.to - anchor.from;
  const left = before.slice(before.lastIndexOf("\n") + 1);
  const right = after.split("\n", 1)[0];
  const precedes = (part: string) => at >= part.length && text.startsWith(part, at - part.length);
  if (left.trim() || right.trim()) return precedes(left) && text.startsWith(right, end);
  return (!!before.trim() && precedes(before)) || (!!after.trim() && text.startsWith(after, end));
}

export function locatePassage(
  text: string,
  anchor: PassageAnchor,
): { from: number; to: number } | null {
  const saved = normalizePassageAnchor(anchor);
  if (!saved) return null;
  const { from, to, head, tail, before, after, checksum } = saved;
  const length = to - from;
  if (length > text.length) return null;

  const prefix = checksum === undefined ? head + tail : head;
  const verify = checksum === undefined ? null : checksumMatches(text, length, checksum);
  const matches = (at: number) => !verify ||
    (text.startsWith(tail, at + length - tail.length) && verify(at));

  // Fast path for an unchanged selection. A copy at the saved offset alone
  // is insufficient if another occurrence retained the original context.
  if (to <= text.length && text.startsWith(prefix, from) &&
      text.startsWith(before, from - before.length) &&
      (after ? text.startsWith(after, to) : to === text.length) && matches(from)) {
    return { from, to };
  }

  let best = -1;
  let bestScore = -1;
  let tied = false;
  let occurrences = 0;
  for (let at = text.indexOf(prefix); at !== -1 && at <= text.length - length;
    at = text.indexOf(prefix, at + 1)) {
    if (!matches(at)) continue;
    occurrences++;
    const score = passageContextScore(text, at, at + length, saved);
    if (score > bestScore) {
      best = at;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      if (score === before.length + after.length) return null;
      tied = true;
    }
  }
  if (best < 0 || tied) return null;
  if (saved.repeated && occurrences === 1 && !confirmsSurvivor(text, best, saved)) return null;
  return { from: best, to: best + length };
}
