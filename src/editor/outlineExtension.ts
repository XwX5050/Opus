import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import {
  type EditorView,
  type ViewUpdate,
  ViewPlugin,
} from "@codemirror/view";
import { extractOutline, type OutlineHeading } from "./outline";

export const DEFAULT_PARSE_SLICE_MS = 20;
const OUTLINE_PREFIX_LENGTH = 64 * 1024;

/**
 * Published alongside the outline tree: the `Text` value is the exact doc
 * revision the offsets were extracted from. Consumers compare it against
 * their current doc to reject stale navigation requests.
 */
export type OutlinePublish = (
  headings: ReadonlyArray<OutlineHeading>,
  doc: Text,
  complete: boolean,
) => void;

export interface OutlinePublisherOptions {
  readonly debounceMs?: number;
  readonly parseSliceMs?: number;
}

type IdleWork =
  | { readonly kind: "idle"; readonly handle: number }
  | { readonly kind: "timeout"; readonly handle: ReturnType<typeof setTimeout> };

class OutlinePublisher {
  readonly #view: EditorView;
  readonly #publish: OutlinePublish;
  readonly #debounceMs: number;
  readonly #parseSliceMs: number;
  #generation = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #idleWork: IdleWork | null = null;
  #destroyed = false;
  #enabled = true;
  #dirty = true;
  #firstPublish = true;

  constructor(
    view: EditorView,
    publish: OutlinePublish,
    options: OutlinePublisherOptions,
  ) {
    this.#view = view;
    this.#publish = publish;
    this.#debounceMs = options.debounceMs ?? 120;
    this.#parseSliceMs = options.parseSliceMs ?? DEFAULT_PARSE_SLICE_MS;
    this.#schedule(0);
  }

  // The shell keeps the editor mounted when the panel closes. Stop forcing
  // a full-document parse, but remember edits and grammar changes so the
  // next open publishes the latest revision without a new transaction.
  setEnabled(enabled: boolean): void {
    if (this.#destroyed || enabled === this.#enabled) return;
    this.#enabled = enabled;
    if (!enabled) {
      this.#generation += 1;
      this.#clearScheduledWork();
    } else if (this.#dirty) {
      this.#schedule(0);
    }
  }

  update(update: ViewUpdate): void {
    // A language compartment reconfigure (core ↔ full) changes the syntax
    // tree without a document edit; the outline must be re-extracted from the
    // new grammar so switching back to full restores advanced headings
    // immediately.
    if (
      update.docChanged ||
      update.transactions.some((transaction) => transaction.reconfigured)
    ) {
      this.#dirty = true;
      if (this.#enabled) this.#schedule(this.#debounceMs);
    }
  }

  #clearScheduledWork(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#idleWork?.kind === "idle") {
      globalThis.cancelIdleCallback(this.#idleWork.handle);
    } else if (this.#idleWork?.kind === "timeout") {
      clearTimeout(this.#idleWork.handle);
    }
    this.#idleWork = null;
  }

  #schedule(delay: number): void {
    this.#generation += 1;
    const generation = this.#generation;
    this.#clearScheduledWork();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#parse(generation);
    }, delay);
  }

  #scheduleIdle(generation: number): void {
    if (typeof globalThis.requestIdleCallback === "function") {
      const handle = globalThis.requestIdleCallback(() => {
        this.#idleWork = null;
        this.#parse(generation);
      }, { timeout: 200 });
      this.#idleWork = { kind: "idle", handle };
      return;
    }
    const handle = setTimeout(() => {
      this.#idleWork = null;
      this.#parse(generation);
    }, 0);
    this.#idleWork = { kind: "timeout", handle };
  }

  #parse(generation: number): void {
    if (this.#destroyed || generation !== this.#generation) return;
    if (this.#view.compositionStarted) {
      this.#schedule(Math.max(50, this.#debounceMs));
      return;
    }
    const { state } = this.#view;
    const large = state.doc.length > OUTLINE_PREFIX_LENGTH * 2;
    if (large && this.#firstPublish) {
      this.#firstPublish = false;
      // Use only parsed headings, never regex guesses inside code fences.
      // Do not briefly replace an existing full outline on every keystroke.
      const end = Math.min(OUTLINE_PREFIX_LENGTH, syntaxTree(state).length);
      const prefix = extractOutline(state, end);
      if (prefix.length > 0) {
        this.#publish(prefix, state.doc, false);
        this.#scheduleIdle(generation);
        return;
      }
    }
    const complete = ensureSyntaxTree(
      state, state.doc.length, large ? Math.min(this.#parseSliceMs, 8) : this.#parseSliceMs,
    );
    if (!complete) {
      this.#scheduleIdle(generation);
      return;
    }
    if (this.#destroyed || generation !== this.#generation) return;
    // Publishing an incomplete parse on every idle slice would trigger a
    // full CodeMirror view update before any new headings could be used.
    if (complete !== syntaxTree(state)) this.#view.dispatch({});
    if (this.#destroyed || generation !== this.#generation || state.doc !== this.#view.state.doc) return;
    this.#firstPublish = false;
    this.#dirty = false;
    this.#publish(extractOutline(this.#view.state), state.doc, true);
  }

  destroy(): void {
    this.#destroyed = true;
    this.#generation += 1;
    this.#clearScheduledWork();
  }
}

export const outlinePublisherExtension = (
  publish: OutlinePublish,
  options: OutlinePublisherOptions = {},
): ViewPlugin<OutlinePublisher> =>
  ViewPlugin.define(
    (view) => new OutlinePublisher(view, publish, options),
  );
