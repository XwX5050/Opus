import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import type { DocumentState } from "../document/types";
import type { TranslationAlignment } from "../translate/alignment";
import { translateDocument, type TranslationTextRange } from "../translate/translate";
import {
  translationKeySlot,
  translationSettingsSignature,
  type TranslationSettings,
  type TranslationViewState,
} from "../translate/types";

export interface TabTranslation {
  readonly state: TranslationViewState;
  readonly visible: boolean;
}

interface TranslationRun {
  readonly controller: AbortController;
  readonly source: string;
  readonly signature: string;
  alignment?: TranslationAlignment;
  readPartial?: () => string;
}

const isLoopbackEndpoint = (endpoint: string): boolean => {
  try {
    const url = new URL(endpoint.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
};

/** One run token covers key lookup, requests, queued paints and the cached view. */
export function useTabTranslations(
  port: DocumentPort,
  state: DocumentState,
  stateRef: RefObject<DocumentState>,
  settings: TranslationSettings,
  setError: (message: string) => void,
) {
  const [translations, setTranslations] = useState<ReadonlyMap<string, TabTranslation>>(new Map());
  const translationsRef = useRef(translations);
  const runs = useRef(new Map<string, TranslationRun>());
  const viewport = useRef<(() => TranslationTextRange | null) | null>(null);
  const signature = translationSettingsSignature(settings);

  const setTranslationViewportProvider = useCallback((provider: typeof viewport.current) => {
    viewport.current = provider;
  }, []);

  const translationOf = useCallback(
    (id: string | null | undefined) => id ? translations.get(id) : undefined,
    [translations],
  );

  const translationAlignmentOf = useCallback((id: string) => runs.current.get(id)?.alignment, []);

  const publish = useCallback((id: string, value: TabTranslation | null) => {
    if (value === null && !translationsRef.current.has(id)) return;
    const entries = new Map(translationsRef.current);
    if (value === null) entries.delete(id);
    else entries.set(id, value);
    // Save and edit guards also run between a toggle and the React commit.
    translationsRef.current = entries;
    setTranslations(entries);
  }, []);

  const dropTranslation = useCallback((id: string) => {
    const run = runs.current.get(id);
    runs.current.delete(id);
    run?.controller.abort();
    publish(id, null);
  }, [publish]);

  const minimizeTranslation = useCallback((id: string) => {
    const run = runs.current.get(id);
    const active = translationsRef.current.get(id)?.state;
    if (!run || active?.phase !== "translating" || active.compact) return;
    const translatedText = run.readPartial?.();
    run.readPartial = undefined;
    publish(id, { state: { ...active, compact: true, translatedText }, visible: true });
  }, [publish]);

  useLayoutEffect(() => {
    const current = runs.current;
    return () => {
      for (const run of current.values()) run.controller.abort();
      current.clear();
    };
  }, []);

  // Keep the source binding only for translated tabs. In particular, typing
  // in an unrelated document must not walk or copy every open text buffer.
  useLayoutEffect(() => {
    for (const [id, run] of runs.current) {
      const tab = state.tabs.find((candidate) => candidate.id === id);
      if (!tab || tab.text !== run.source || run.signature !== signature) dropTranslation(id);
    }
  }, [state.tabs, signature, dropTranslation]);

  const startTranslation = useCallback(async (id: string) => {
    const tab = stateRef.current.tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    const run: TranslationRun = { controller: new AbortController(), source: tab.text, signature };
    runs.current.get(id)?.controller.abort();
    runs.current.set(id, run);
    const current = () =>
      runs.current.get(id) === run && !run.controller.signal.aborted &&
      stateRef.current.tabs.find((candidate) => candidate.id === id)?.text === run.source;
    publish(id, { state: { phase: "translating" }, visible: true });

    try {
      if (!isLoopbackEndpoint(settings.endpoint)) {
        const present = await port.hasTranslationKey(translationKeySlot(settings)).catch(() => false);
        if (!current()) return;
        if (!present) {
          dropTranslation(id);
          setError("请先在设置中配置翻译 API");
          return;
        }
      }
      const translatedText = await translateDocument(port, settings, run.source, {
        interactive: true,
        signal: run.controller.signal,
        concurrency: settings.concurrency,
        onAlignment: (alignment) => { run.alignment = alignment; },
        onPreview: (preview) => {
          const active = translationsRef.current.get(id)?.state;
          if (!current() || active?.phase !== "translating" ||
              active.completedBatches !== undefined || active.preview === preview) return;
          publish(id, { state: { ...active, preview }, visible: true });
        },
        onProgress: (counts, readText) => {
          if (!current()) return;
          const active = translationsRef.current.get(id)?.state;
          if (active?.phase !== "translating") return;
          if (!active.compact) run.readPartial = readText;
          publish(id, {
            state: {
              phase: "translating", ...counts,
              ...(active.compact && { compact: true, translatedText: readText() }),
            },
            visible: true,
          });
        },
        priority: {
          visibleRange: () =>
            stateRef.current.activeId === id ? viewport.current?.() ?? null : null,
        },
      });
      if (!current()) return;
      publish(id, { state: { phase: "ready", translatedText }, visible: true });
    } catch (error) {
      if (!current()) return;
      publish(id, {
        state: { phase: "error", error: error instanceof Error ? error.message : String(error) },
        visible: false,
      });
    } finally {
      // Completed tabs keep their source binding, never the batch buffers.
      run.readPartial = undefined;
    }
  }, [dropTranslation, port, publish, setError, settings, signature, stateRef]);

  const toggleTranslation = useCallback((id: string) => {
    const current = translationsRef.current.get(id);
    if (current?.state.phase === "translating") {
      dropTranslation(id);
    } else if (current?.state.phase === "ready") {
      publish(id, { ...current, visible: !current.visible });
    } else {
      void startTranslation(id);
    }
  }, [dropTranslation, publish, startTranslation]);

  return {
    translations, translationsRef, translationOf, translationAlignmentOf, toggleTranslation, minimizeTranslation,
    setTranslationViewportProvider, dropTranslation,
  };
}
