/**
 * Document translation pipeline: segments the Markdown, protects layout,
 * code and math with placeholders, subdivides over-long paragraphs into
 * provider-friendly chunks, drops chunks already written in the target
 * language, and packs the remainder into static batches — at most
 * TRANSLATION_BATCH_MAX_UNITS units or TRANSLATION_BATCH_MAX_CHARS characters
 * each — so one provider request covers several chunks. Batches run through a
 * bounded pool of port calls ordered by the caller's visible range when a
 * `TranslationPriority` is supplied: every pick re-reads the visible character
 * range of the currently displayed (partially translated) text and takes the
 * pending batch nearest the units it overlaps, so the visible screen
 * translates first, nearby chunks prefetch, and the rest drains in the
 * background. Failed requests are retried with a short backoff and aborts
 * never retry. Interactive runs coalesce notifications per frame and can
 * defer joining the document until it will actually be displayed.
 */
import type { DocumentPort, TranslateSegmentsOptions } from "../document/DocumentPort";
import { translationAlignment, type TranslationAlignment } from "./alignment";
import { hasTranslatableLetters, isLikelyTargetLanguage } from "./languageGuess";
import { markdownChunks, protectMarkdown, restoreMarkdown, retryMarkdown, unwrapTranslation } from "./markdownLayout";
import {
  PLACEHOLDER_OPEN,
  replaceInlineSpans,
  restoreInlineSpans,
  type InlineSpan,
} from "./placeholders";
import {
  MAX_TRANSLATABLE_CHUNK_LENGTH,
  reassembleTranslation,
  splitMarkdownSegments,
} from "./segments";
import type { TranslationSettings } from "./types";

/** Maximum concurrent translateSegments calls for one document. */
const DEFAULT_CONCURRENCY = 10;

/**
 * Upper bounds for one batched provider request. Units are packed greedily in
 * document order; a batch never exceeds either cap, and a single over-limit
 * unit forms a batch of its own.
 */
export const TRANSLATION_BATCH_MAX_UNITS = 8;
export const TRANSLATION_BATCH_MAX_CHARS = 4000;

/**
 * Backoff delay before each retry attempt, in ms — short, escalating pauses
 * that absorb transient network hiccups without stalling the pool for long.
 */
const REQUEST_RETRY_BACKOFFS_MS = [300, 900] as const;

/** Longer escalating cooldowns for HTTP 429 rate-limit responses. */
const RATE_LIMIT_BACKOFFS_MS = [1500, 3000, 6000, 10000] as const;

/** How many times a failed batch request is retried, one per backoff entry. */
const REQUEST_RETRY_COUNT = REQUEST_RETRY_BACKOFFS_MS.length;

let runSequence = 0;

const abortError = (): DOMException =>
  new DOMException("Aborted", "AbortError");

const isAbortError = (caught: unknown): boolean =>
  caught instanceof DOMException
    ? caught.name === "AbortError"
    : caught instanceof Error && caught.name === "AbortError";

const errorText = (caught: unknown): string =>
  caught instanceof Error ? caught.message : String(caught);

const isNonRetryableError = (caught: unknown): boolean => {
  if (isAbortError(caught)) return true;
  const lower = errorText(caught).toLowerCase();
  if (
    lower.startsWith("cancelled:") ||
    lower.includes("missing-key:") ||
    lower.includes("invalid-slot:") ||
    lower.includes("invalid-key:") ||
    lower.includes("not allowed") ||
    lower.includes("invalid url")
  ) {
    return true;
  }
  return /\bhttp\s+(400|401|403|404|422)\b/.test(lower);
};

const isRateLimitError = (caught: unknown): boolean => {
  const lower = errorText(caught).toLowerCase();
  return (
    /\bhttp\s+429\b/.test(lower) ||
    lower.includes("too many requests") ||
    lower.includes("rate limit")
  );
};

const isSplittableBatchError = (caught: unknown): boolean => {
  const lower = errorText(caught).toLowerCase();
  return (
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("truncated") ||
    lower.includes("repetition loop") ||
    lower.includes("exceeded maximum output limit") ||
    lower.includes("error decoding response body")
  );
};

const delay = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(abortError());
  }
  void promise.catch(() => {});
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => {
    if (onAbort !== null) signal.removeEventListener("abort", onAbort);
  });
};

const spansForChunk = (
  chunk: string,
  spans: readonly InlineSpan[],
): readonly InlineSpan[] => {
  if (spans.length === 0 || !chunk.includes(PLACEHOLDER_OPEN)) return [];
  // The generated ids are consecutive. A large table can have tens of
  // thousands of markers, so visit only the ones in this provider unit.
  const present: InlineSpan[] = [];
  for (const match of chunk.matchAll(/⟪(\d+)⟫/g)) {
    const span = spans[Number(match[1]) - spans[0].index];
    if (span) present.push(span);
  }
  return present;
};

export interface TranslationCounts {
  /** Units completed so far, including skipped or reused units. */
  readonly completedBatches: number;
  /** Total units this document was subdivided into. */
  readonly totalBatches: number;
}

export interface TranslationPartial extends TranslationCounts {
  /** Completed units are translated. In-flight units keep the original text. */
  readonly text: string;
}

/** A half-open character range [from, to) of the displayed text. */
export interface TranslationTextRange {
  readonly from: number;
  readonly to: number;
}

/**
 * Viewport priority for batch scheduling, expressed in character offsets of
 * the CURRENTLY DISPLAYED text — the latest partial translation as rendered;
 * before the first partial, the original document. The scheduler calls it
 * fresh every time it picks the next batch and ranks pending batches by
 * distance to the units the range overlaps, so scroll changes take effect
 * immediately. null = no preference → document order.
 */
export interface TranslationPriority {
  visibleRange(): TranslationTextRange | null;
}

export interface TranslateDocumentOptions {
  readonly signal?: AbortSignal;
  /** Final segment boundaries for navigating a completed bilingual document. */
  readonly onAlignment?: (map: TranslationAlignment) => void;
  /** Interactive runs coalesce paints, share duplicate work and prioritize a short first reply. */
  readonly interactive?: boolean;
  /** Plain text for a progress indicator, never a replacement for a validated result. */
  readonly onPreview?: (text: string) => void;
  /** Per unit by default. Interactive callers get snapshots at most once per frame. */
  readonly onPartial?: (partial: TranslationPartial) => void;
  /** Counts alone do not require a full join. While the run is active,
   * readText returns the latest verified text when a reader needs it. */
  readonly onProgress?: (counts: TranslationCounts, readText: () => string) => void;
  /** Maximum concurrent translateSegments calls; defaults to 10. */
  readonly concurrency?: number;
  /**
   * Viewport-aware batch ordering; batches overlapping the visible range go
   * first.
   */
  readonly priority?: TranslationPriority;
}

/** One translation unit: a chunk of a translatable segment. */
interface TranslationUnit {
  /**
   * Chunk text as sent to the provider; protected Markdown spans inside it are
   * replaced with ⟪n⟫ placeholders. A segment's chunks stay contiguous in the
   * unit list and concatenate back to the segment's protected text exactly.
   */
  readonly text: string;
  /**
   * Unprotected chunk text; the fallback used while the chunk is in flight
   * and when the provider yields nothing. Concatenates back to the original
   * segment text byte-for-byte.
   */
  readonly originalText: string;
  /** The segment's inline spans, restored from the provider's reply. */
  readonly spans: readonly InlineSpan[];
  /** Layout delimiters have fixed positions, unlike inline math or code. */
  readonly structured: boolean;
}

/**
 * A pending provider request. Workers remove their units synchronously
 * before waiting for a network slot.
 */
interface TranslationBatch {
  readonly units: TranslationUnit[];
  /**
   * Each unit's index in the full unit list, aligned with `units`. Batch
   * construction skips units already written in the target language, so the
   * indices are not necessarily consecutive — results must map back by
   * identity, never by `first + offset`.
   */
  readonly unitIndices: number[];
}

const trailingLineBreak = (text: string): string => {
  const match = /[\r\n]+$/.exec(text);
  return match ? match[0] : "";
};

/**
 * Models often drop or add line breaks around their output. Normalize the
 * translated block so it keeps exactly the original block's trailing line
 * break; otherwise paragraph separation collapses when a translation omits
 * the trailing newline.
 */
const normalizeTranslatedBlock = (
  original: string,
  translated: string,
): string => {
  const body = translated.replace(/^[\r\n]+/, "").replace(/[\r\n]+$/, "");
  // An empty (or line-break-only / whitespace-only) model response would
  // silently drop the paragraph; fall back to the original block instead.
  if (body.trim().length === 0) return original;
  return body + trailingLineBreak(original);
};

/** First index satisfying a monotonic predicate, or the end of the array. */
function lowerBound<T>(items: readonly T[], test: (item: T) => boolean): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (test(items[mid])) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export async function translateDocument(
  port: Pick<DocumentPort, "translateSegments" | "cancelTranslation">,
  settings: TranslationSettings,
  text: string,
  options: TranslateDocumentOptions = {},
): Promise<string> {
  const { signal, onPartial, onProgress, interactive = false } = options;
  let cancelFrame: (() => void) | undefined;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const large = interactive && text.length >= 256 * 1024;
  let yieldAt = large ? performance.now() + 8 : Infinity;

  const segments = splitMarkdownSegments(text);
  const translatable = segments.filter(
    (segment) => segment.kind === "translatable",
  );
  if (translatable.length === 0) return text;
  if (signal?.aborted) throw abortError();

  const supportsCancel = typeof port.cancelTranslation === "function";
  const runId = supportsCancel
    ? `translate-${++runSequence}-${Date.now()}`
    : undefined;
  const runController = new AbortController();
  let backendCancelled = false;
  const abortRun = (): void => {
    if (!runController.signal.aborted) {
      runController.abort();
    }
    if (supportsCancel && runId !== undefined && !backendCancelled) {
      backendCancelled = true;
      void port.cancelTranslation!(runId).catch(() => {});
    }
  };
  const onExternalAbort = (): void => abortRun();
  signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    // Protect Markdown spans with placeholders *before* subdividing so
    // a chunk boundary can never land inside a span. Each chunk then becomes
    // its own translation unit; a segment's chunks are contiguous in `units`,
    // so their translations join back in order.
    const shouldPause = (index: number) =>
      large && index % 64 === 0 && performance.now() >= yieldAt;
    const pause = async () => {
      await delay(0, runController.signal);
      yieldAt = performance.now() + 8;
    };
    const units: TranslationUnit[] = [];
    const unitStartBySegment: number[] = [];
    const unitCountBySegment: number[] = [];
    const unitSegmentIndex: number[] = [];
    for (let index = 0; index < translatable.length; index++) {
      if (shouldPause(index)) await pause();
      unitStartBySegment.push(units.length);
      const protectedSegment = protectMarkdown(translatable[index].text);
      const spans = protectedSegment.spans;
      const chunks = markdownChunks(protectedSegment);
      unitCountBySegment.push(chunks.length);
      for (const chunk of chunks) {
        const chunkSpans = spansForChunk(chunk, spans);
        units.push({
          text: chunk,
          originalText: replaceInlineSpans(chunk, chunkSpans),
          spans: chunkSpans,
          structured: !!protectedSegment.structured,
        });
        unitSegmentIndex.push(index);
      }
    }

    // Per-unit results; holes mean that unit is still in flight.
    const unitResults: (string | undefined)[] = new Array(units.length);
    // Incremental segment texts so each unit completion only re-joins its own segment.
    const segmentTexts: string[] = translatable.map((segment) => segment.text);
    const totalBatches = units.length;
    let completedBatches = 0;
    // Once a worker fails (abort or port error), the run aborts siblings and rejects.
    let failed = false;
    let firstError: unknown;

    const joinSegmentText = (segmentIndex: number): string => {
      const start = unitStartBySegment[segmentIndex];
      const count = unitCountBySegment[segmentIndex];
      let result = "";
      for (let offset = 0; offset < count; offset++) {
        result +=
          unitResults[start + offset] ?? units[start + offset].originalText;
      }
      return result;
    };

    const duplicates = new Map<number, number[]>();
    const changedSegments = new Set<number>();
    let offsetsDirty = true;
    const setUnitResult = (unitIndex: number, value: string): void => {
      unitResults[unitIndex] = value;
      changedSegments.add(unitSegmentIndex[unitIndex]);
      for (const duplicate of duplicates.get(unitIndex) ?? []) {
        unitResults[duplicate] = value;
        changedSegments.add(unitSegmentIndex[duplicate]);
        completedBatches++;
      }
      if (!interactive) offsetsDirty = true;
    };

    // Build text only for snapshots the UI can display. Joining the entire
    // document for every unit in a burst used to dominate cached runs.
    const assemble = (): string => {
      for (const index of changedSegments) segmentTexts[index] = joinSegmentText(index);
      changedSegments.clear();
      offsetsDirty = true;
      return reassembleTranslation(segments, segmentTexts);
    };

    const emitProgress = (): void => {
      cancelFrame = undefined;
      if (runController.signal.aborted) return;
      onProgress?.({ completedBatches, totalBatches }, assemble);
      onPartial?.({ text: assemble(), completedBatches, totalBatches });
    };

    const completeUnit = (): void => {
      completedBatches++;
      if (!onPartial && !onProgress) return;
      if (!interactive) return emitProgress();
      if (cancelFrame || completedBatches === totalBatches) return;
      if (typeof requestAnimationFrame === "function") {
        const frame = requestAnimationFrame(emitProgress);
        cancelFrame = () => cancelAnimationFrame(frame);
      } else {
        const timer = setTimeout(emitProgress, 16);
        cancelFrame = () => clearTimeout(timer);
      }
    };

    /** Packs the untranslated units into static batches in document order. */
    const batches: TranslationBatch[] = [];
    let openBatch: TranslationBatch | null = null;
    let openBatchChars = 0;
    const firstOccurrence = new Map<string, number>();
    for (let index = 0; index < units.length; index++) {
      if (shouldPause(index)) await pause();
      const unit = units[index];
      if (
        !hasTranslatableLetters(unit.text) ||
        isLikelyTargetLanguage(unit.structured ? unit.text : unit.originalText, settings.targetLanguage)
      ) {
        // Already in the target language or contains no translatable letters
        // (e.g. horizontal rules, pure numbers, standalone code spans): keep
        // verbatim and never send to the provider.
        if (interactive) completedBatches++;
        else completeUnit();
        continue;
      }
      if (interactive) {
        // Compare the original text: the same placeholder token may stand
        // for different formulas or code in different paragraphs.
        const previous = firstOccurrence.get(unit.originalText);
        if (previous !== undefined) {
          const copies = duplicates.get(previous) ?? [];
          copies.push(index);
          duplicates.set(previous, copies);
          continue;
        }
        firstOccurrence.set(unit.originalText, index);
      }
      const unitChars = unit.text.length;
      if (
        openBatch === null ||
        openBatch.units.length >= TRANSLATION_BATCH_MAX_UNITS ||
        openBatchChars + unitChars > TRANSLATION_BATCH_MAX_CHARS
      ) {
        openBatch = { units: [], unitIndices: [] };
        batches.push(openBatch);
        openBatchChars = 0;
      }
      openBatch.units.push(unit);
      openBatch.unitIndices.push(index);
      openBatchChars += unitChars;
    }

    // A single offset index per displayed snapshot. Other workers may
    // complete before the next paint, but the visible range still refers
    // to what was published, not the buffered results.
    const starts = new Array<number>(units.length);
    const ends = new Array<number>(units.length);
    let total = 0;
    const refreshOffsets = () => {
      if (!offsetsDirty) return;
      let cursor = 0;
      let segmentIndex = 0;
      for (const segment of segments) {
        if (segment.kind === "protected") {
          cursor += segment.text.length;
          continue;
        }
        const firstUnit = unitStartBySegment[segmentIndex];
        const count = unitCountBySegment[segmentIndex];
        for (let offset = 0; offset < count; offset++) {
          const unitIndex = firstUnit + offset;
          starts[unitIndex] = cursor;
          cursor += (unitResults[unitIndex] ?? units[unitIndex].originalText)
            .length;
          ends[unitIndex] = cursor;
        }
        segmentIndex += 1;
      }
      total = cursor;
      offsetsDirty = false;
    };

    const visibleUnitInterval = (): { lo: number; hi: number } | null => {
      if (options.priority === undefined) return null;
      const range = options.priority.visibleRange();
      if (range === null) return null;
      let { from, to } = range;
      if (
        !Number.isFinite(from) ||
        !Number.isFinite(to) ||
        from < 0 ||
        to < 0 ||
        from > to
      ) {
        return null;
      }
      refreshOffsets();
      from = Math.min(from, total);
      to = Math.min(to, total);
      const lo = lowerBound(ends, (end) => end > from);
      const hi = lowerBound(starts, (start) => start >= to) - 1;
      if (lo <= hi) return { lo, hi };
      const nearest = Math.min(units.length - 1, lowerBound(starts, (start) => start >= from));
      return { lo: nearest, hi: nearest };
    };

    let firstPick = true;
    const pickBatch = (): TranslationBatch | undefined => {
      if (batches.length === 0) return undefined;
      const visible = visibleUnitInterval();
      let index = 0;
      if (visible) {
        // Pending batches are sorted by document position. The closest
        // candidate is the first reaching the viewport or its predecessor.
        index = lowerBound(batches, (batch) => batch.unitIndices.at(-1)! >= visible.lo);
        if (index === batches.length) index--;
        else if (index > 0 && visible.lo - batches[index - 1].unitIndices.at(-1)! <=
            batches[index].unitIndices[0] - visible.hi) index--;
      }
      const batch = batches[index];
      if (firstPick && interactive && visible && batch.units.length > 1 &&
          batch.units.reduce((sum, unit) => sum + unit.text.length, 0) > MAX_TRANSLATABLE_CHUNK_LENGTH) {
        firstPick = false;
        // A long batch has to finish generating every segment before it
        // can be verified. Isolate a visible unit, keeping the same cap on
        // total concurrent calls and the rest of the batch in the queue.
        const target = Math.min(batch.units.length - 1,
          lowerBound(batch.unitIndices, (unit) => unit >= visible.lo));
        return {
          units: batch.units.splice(target, 1),
          unitIndices: batch.unitIndices.splice(target, 1),
        };
      }
      firstPick = false;
      return batches.splice(index, 1)[0];
    };

    // Adaptive rate-limit governor (AIMD): shared across workers so a 429
    // halves effective concurrency and pauses all workers cleanly rather than
    // hammering the provider.
    let effectiveConcurrency = concurrency;
    let consecutiveSuccesses = 0;
    let cooldownUntil = 0;
    let activeRequests = 0;
    const slotWaiters: (() => void)[] = [];

    const wakeWaiters = (): void => {
      while (slotWaiters.length > 0 && activeRequests < effectiveConcurrency) {
        const next = slotWaiters.shift();
        next?.();
      }
    };

    const acquireRequestSlot = async (): Promise<void> => {
      while (true) {
        if (runController.signal.aborted) throw abortError();
        const now = Date.now();
        if (now < cooldownUntil) {
          await delay(cooldownUntil - now, runController.signal);
          continue;
        }
        if (activeRequests < effectiveConcurrency) {
          activeRequests += 1;
          return;
        }
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            const idx = slotWaiters.indexOf(wake);
            if (idx !== -1) slotWaiters.splice(idx, 1);
            reject(abortError());
          };
          const wake = () => {
            runController.signal.removeEventListener("abort", onAbort);
            resolve();
          };
          slotWaiters.push(wake);
          runController.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    };

    const releaseRequestSlot = (): void => {
      activeRequests = Math.max(0, activeRequests - 1);
      wakeWaiters();
    };

    let firstRequest = true;
    const callPort = (texts: string[]): Promise<string[]> => {
      const preview = firstRequest && texts.length === 1 && !texts[0].includes(PLACEHOLDER_OPEN)
        ? options.onPreview
        : undefined;
      firstRequest = false;
      if (supportsCancel) {
        const opts: TranslateSegmentsOptions = {
          signal: runController.signal,
          runId,
          ...(preview ? { onPreview: (value: string) => {
            if (runController.signal.aborted || /[⟪⟫]|<<<SEG/.test(value)) return;
            preview(value);
          } } : {}),
        };
        return port.translateSegments(settings, texts, opts);
      }
      return port.translateSegments(settings, texts);
    };

    /**
     * Sends one request, retrying transient failures and HTTP 429s with
     * adaptive concurrency control. Aborts and 4xx auth/config errors fail
     * immediately without retrying.
     */
    const translateWithRetry = async (
      texts: string[],
    ): Promise<readonly (string | undefined)[]> => {
      let transientAttempt = 0;
      let rateLimitAttempt = 0;
      while (true) {
        if (runController.signal.aborted) throw abortError();
        let acquired = false;
        try {
          if (
            Date.now() >= cooldownUntil &&
            activeRequests < effectiveConcurrency
          ) {
            activeRequests += 1;
          } else {
            await acquireRequestSlot();
          }
          acquired = true;
          const result = await callPort(texts);
          consecutiveSuccesses += 1;
          if (consecutiveSuccesses >= 4 && effectiveConcurrency < concurrency) {
            effectiveConcurrency += 1;
            consecutiveSuccesses = 0;
          }
          return result;
        } catch (caught) {
          if (signal?.aborted || runController.signal.aborted) {
            throw abortError();
          }
          if (isAbortError(caught) || isNonRetryableError(caught)) {
            throw caught;
          }
          if (texts.length > 1 && isSplittableBatchError(caught)) {
            throw caught;
          }
          if (isRateLimitError(caught)) {
            effectiveConcurrency = Math.max(
              1,
              Math.floor(effectiveConcurrency / 2),
            );
            consecutiveSuccesses = 0;
            if (rateLimitAttempt < RATE_LIMIT_BACKOFFS_MS.length) {
              const waitMs = RATE_LIMIT_BACKOFFS_MS[rateLimitAttempt];
              cooldownUntil = Math.max(cooldownUntil, Date.now() + waitMs);
              rateLimitAttempt += 1;
              releaseRequestSlot();
              acquired = false;
              await delay(waitMs, runController.signal);
              continue;
            }
            throw caught;
          }
          if (transientAttempt < REQUEST_RETRY_COUNT) {
            const waitMs = REQUEST_RETRY_BACKOFFS_MS[transientAttempt];
            transientAttempt += 1;
            releaseRequestSlot();
            acquired = false;
            await delay(waitMs, runController.signal);
            continue;
          }
          throw caught;
        } finally {
          if (acquired) {
            releaseRequestSlot();
          }
        }
      }
    };

    /**
     * Sends a batch with automatic bisection on splittable failures (timeout,
     * truncation, repetition loop, or decode error) so one oversized batch
     * splits cleanly instead of failing the document.
     */
    const translateBatchWithBisect = async (
      texts: string[],
    ): Promise<readonly (string | undefined)[]> => {
      try {
        return await translateWithRetry(texts);
      } catch (caught) {
        if (
          texts.length > 1 &&
          !runController.signal.aborted &&
          isSplittableBatchError(caught)
        ) {
          const mid = Math.ceil(texts.length / 2);
          const [left, right] = await Promise.all([
            translateBatchWithBisect(texts.slice(0, mid)),
            translateBatchWithBisect(texts.slice(mid)),
          ]);
          return [...left, ...right];
        }
        throw caught;
      }
    };

    const restoreUnit = (unit: TranslationUnit, reply: string | undefined) => {
      if (reply === undefined) return unit.originalText;
      const translated = unwrapTranslation(reply);
      // Structural slots already carry the exact line breaks, including a
      // leading newline if a chunk starts at the next row or list item.
      if (unit.structured) return restoreMarkdown(unit.text, unit.spans, translated);
      const restored = unit.spans.length
        ? restoreInlineSpans(unit.text, translated, unit.spans)
        : translated;
      return restored === null ? null : normalizeTranslatedBlock(unit.originalText, restored);
    };

    const retryUnit = async (unit: TranslationUnit) => {
      if (unit.structured) {
        return await retryMarkdown(unit.text, unit.spans, TRANSLATION_BATCH_MAX_UNITS, translateBatchWithBisect)
          ?? unit.originalText;
      }
      const [plain] = await translateWithRetry([unit.originalText]);
      return plain === undefined
        ? unit.originalText
        : normalizeTranslatedBlock(unit.originalText, unwrapTranslation(plain));
    };

    const applyBatchResults = async (
      batch: TranslationBatch,
      results: readonly (string | undefined)[],
    ): Promise<void> => {
      const fallbackUnits: { unit: TranslationUnit; unitIndex: number }[] = [];
      for (let offset = 0; offset < batch.units.length; offset++) {
        if (failed || runController.signal.aborted) return;
        const unit = batch.units[offset];
        const unitIndex = batch.unitIndices[offset];
        const result = restoreUnit(unit, results[offset]);
        if (result === null) {
          fallbackUnits.push({ unit, unitIndex });
        } else {
          setUnitResult(unitIndex, result);
          completeUnit();
        }
      }
      if (fallbackUnits.length > 0) {
        await Promise.all(
          fallbackUnits.map(async ({ unit, unitIndex }) => {
            if (failed || runController.signal.aborted) return;
            const result = await retryUnit(unit);
            if (failed || runController.signal.aborted) return;
            setUnitResult(unitIndex, result);
            completeUnit();
          }),
        );
      }
    };

    const work = async (): Promise<void> => {
      try {
        while (true) {
          if (failed) return;
          if (signal?.aborted || runController.signal.aborted) throw abortError();
          const batch = pickBatch();
          if (batch === undefined) return;
          const results = await translateBatchWithBisect(
            batch.units.map((unit) => unit.text),
          );
          if (failed) return;
          if (signal?.aborted || runController.signal.aborted) throw abortError();
          await applyBatchResults(batch, results);
        }
      } catch (caught) {
        if (!failed) {
          failed = true;
          firstError = signal?.aborted ? abortError() : caught;
          abortRun();
        }
        throw caught;
      }
    };

    const workers = Array.from(
      { length: Math.min(concurrency, batches.length + (interactive ? 1 : 0)) },
      work,
    );
    await raceAbort(Promise.allSettled(workers), runController.signal).catch(
      (caught) => {
        if (!failed) {
          failed = true;
          firstError = caught;
        }
      },
    );
    if (failed) throw firstError;
    if (signal?.aborted) throw abortError();
    const result = assemble();
    options.onAlignment?.(translationAlignment(segments, segmentTexts));
    return result;
  } finally {
    cancelFrame?.();
    signal?.removeEventListener("abort", onExternalAbort);
  }
}
