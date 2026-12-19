import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { prefersReducedMotion } from "../motion/motionRuntime";
import type { TranslationAlignment } from "../translate/alignment";
import { frameFor, pageOf, pagesFor, sourceOffset, stepAt, type Deck, type Frame } from "./deck";
import { matchingStep, type Editions, type PresentationStart, type StageMode } from "./presentationSource";

export interface NavigationOptions extends Partial<PresentationStart> {
  editions: Editions;
  initialTranslated?: boolean;
  alignment?: TranslationAlignment;
  light?: boolean;
  available?: { width: number; height: number };
}

const sizeOf = () => ({ width: window.innerWidth || 1024, height: window.innerHeight || 720 });

function readingFrame(deck: Deck, at: number): Frame {
  const step = deck.steps[at];
  return {
    text: deck.text,
    focus: step ? { from: step.from, to: step.to } : { from: 0, to: 0 },
    headingEnd: 0,
  };
}

export function useStageNavigation(options: NavigationOptions) {
  const { editions, initialMode = "talk", initialPosition = 0 } = options;
  const [mode, setMode] = useState<StageMode>(initialMode);
  const [useTranslation, setTranslation] = useState(!!options.initialTranslated);
  const translated = !!(useTranslation && editions.translated?.steps.length);
  const deck = translated ? editions.translated! : editions.original;
  const other = translated ? editions.original : editions.translated;
  const [index, setIndex] = useState(() => stepAt(deck, initialPosition));
  const [zoom, setZoom] = useState(1);
  const [dim, setDim] = useState(true);
  const [viewport, setViewport] = useState(sizeOf);
  const [clip, setClip] = useState<{ page: number; at: number } | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const scrollIntent = useRef<"manual" | "center" | "step" | "restored">("center");
  const scrollRaf = useRef(0);
  const saved = useRef<{
    step: number; snapshot: ReturnType<EditorView["scrollSnapshot"]>;
    width: number; height: number; zoom: number; deck: Deck;
  } | null>(null);
  const at = Math.max(0, Math.min(deck.steps.length - 1, index));
  const step = deck.steps[at];
  const topic = step && deck.topics[step.topic];
  const reading = mode === "reading";
  const fontSize = (reading
    ? Math.max(18, Math.min(viewport.width * .0155, 24))
    : Math.max(20, Math.min(viewport.width * .022, 32))) * zoom;

  useLayoutEffect(() => {
    let raf = 0;
    const resize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = sizeOf();
        if (next.width === viewport.width && next.height === viewport.height) return;
        // A trackpad scroll may already be queued for measurement. Let the
        // reader consume it before centering on a potentially stale step.
        if (!scrollRaf.current) scrollIntent.current = "center";
        setViewport(next);
        setClip(null);
      });
    };
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(raf);
    };
  }, [viewport]);

  // A resize replaces the listener, but the pending scroll still belongs
  // to this view. Only cancel it when the presentation is torn down.
  useLayoutEffect(() => () => {
    cancelAnimationFrame(scrollRaf.current);
    scrollRaf.current = 0;
  }, []);

  const width = options.available?.width || viewport.width;
  const height = options.available?.height || viewport.height - 128;
  const pages = useMemo(() => pagesFor(deck, {
    width: Math.min(1100, width * .84),
    height,
    fontSize: Math.max(20, Math.min(viewport.width * .022, 32)) * zoom,
  }), [deck, viewport, zoom, width, height]);
  const page = pageOf(pages, at);
  const first = clip?.page === page && clip.at <= at ? clip.at : pages[page]?.first;
  const wide = width >= 940 && height >= 400 && zoom <= 1.2 && !options.light;
  const frame = useMemo(() => reading
    ? readingFrame(deck, at) : frameFor(deck, pages, at, first, wide),
  [reading, deck, pages, at, first, wide]);
  const parallel = other?.steps.length
    ? matchingStep(deck, other, at, translated, options.alignment) : null;

  const scroll = (view: EditorView, top: number, animate: boolean) => {
    const el = view.scrollDOM;
    const smooth = animate && !options.light && !prefersReducedMotion();
    if (smooth && el.scrollTo) el.scrollTo({ top, behavior: "smooth" });
    else el.scrollTop = Math.max(0, top);
  };

  // Only an explicit reading command should center text. Manual trackpad
  // scrolling changes the focus range without snapping the viewport back.
  const center = (view: EditorView, smooth: boolean) => {
    if (!step || !view.scrollDOM.clientHeight) return;
    const height = view.scrollDOM.clientHeight;
    const line = view.lineBlockAt(Math.min(step.from, view.state.doc.length));
    const offset = line.top + view.documentPadding.top - height * .35;
    scroll(view, at === 0 ? 0 : offset, smooth);
  };

  const onLayout = (view: EditorView) => {
    if (!step || view !== viewRef.current || !view.scrollDOM.clientHeight) return;
    if (reading) {
      if (scrollIntent.current === "center") center(view, false);
      return;
    }
    // Actual fonts, image and KaTeX heights can exceed a preflight estimate.
    // Retain the active step and its heading, never half a previous step.
    const box = view.scrollDOM;
    if (first < at && box.scrollHeight > box.clientHeight + 3) {
      setClip({ page, at });
    }
  };

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !reading || scrollIntent.current === "manual") return;
    if (scrollIntent.current === "restored" && saved.current) {
      // CodeMirror's height map is still switching back from the shorter
      // slide. Let it restore its own anchor after measuring the reader.
      if (!view.compositionStarted) view.dispatch({ effects: saved.current.snapshot });
      return;
    }
    center(view, scrollIntent.current === "step");
  }, [at, mode, deck, zoom, viewport]);

  const manual = () => {
    scrollIntent.current = "manual";
  };
  const onScroll = (view: EditorView) => {
    if (!reading || scrollIntent.current !== "manual" || scrollRaf.current || !step) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      if (scrollIntent.current !== "manual" || viewRef.current !== view || !view.state.selection.main.empty) return;
      const el = view.scrollDOM;
      const y = el.scrollTop - view.documentPadding.top + el.clientHeight * .35;
      const next = el.scrollTop <= 2 ? 0 :
        el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? deck.steps.length - 1 :
        stepAt(deck, sourceOffset(deck, view.lineBlockAtHeight(Math.max(0, y)).from));
      setIndex(next);
    });
  };

  function go(to: number, align = true) {
    const clamped = Math.max(0, Math.min(deck.steps.length - 1, to));
    if (clamped === at && !align) return;
    scrollIntent.current = align ? "step" : "manual";
    if (pageOf(pages, clamped) !== page || clamped < first) setClip(null);
    setIndex(clamped);
    if (at === clamped && align && viewRef.current) {
      if (reading) center(viewRef.current, true);
      else scroll(viewRef.current, 0, false);
    }
  }

  const move = (delta: 1 | -1) => {
    const view = viewRef.current;
    if (view && step && view.scrollDOM.clientHeight) {
      const el = view.scrollDOM;
      const h = el.clientHeight;
      const pad = view.documentPadding.top;
      const top = reading ? view.lineBlockAt(step.from).top + pad : 0;
      const bottom = reading ? view.lineBlockAt(Math.max(step.from, step.to - 1)).bottom + pad : el.scrollHeight;
      const hasMore = delta > 0 ? bottom > el.scrollTop + h + 3 : top < el.scrollTop - 3;
      if (hasMore && bottom - top > h * .85) {
        scrollIntent.current = "step";
        scroll(view, delta > 0 ? Math.min(el.scrollTop + .8 * h, bottom - h)
          : Math.max(el.scrollTop - .8 * h, top), true);
        return;
      }
    }
    if (at + delta >= 0 && at + delta < deck.steps.length) go(at + delta);
  };

  const changeMode = (next: StageMode) => {
    if (next === mode) return;
    const view = viewRef.current;
    if (reading && view) {
      saved.current = { step: at, snapshot: view.scrollSnapshot(), ...viewport, zoom, deck };
    }
    const prev = saved.current;
    scrollIntent.current = next === "reading" && prev?.step === at && prev.deck === deck &&
      prev.width === viewport.width && prev.height === viewport.height && prev.zoom === zoom
      ? "restored" : "center";
    setClip(null);
    setMode(next);
  };

  const switchLanguage = () => {
    if (parallel === null) return;
    scrollIntent.current = "center";
    saved.current = null;
    setClip(null);
    setTranslation(!translated);
    setIndex(parallel);
  };

  function scale(value: number) {
    scrollIntent.current = "center";
    setZoom(Math.max(.75, Math.min(1.6, Math.round(value * 100) / 100)));
    setClip(null);
  }

  return {
    at, mode, reading, translated, deck, step, topic, frame, page, pages, other,
    parallel, switchLanguage, changeMode, scale, zoom, fontSize, dim, setDim,
    viewRef, onLayout, onScroll, manual, move, go,
    goTopic: (delta: number) => {
      if (!step) return;
      const target = deck.topics[step.topic + delta];
      if (target) go(target.first);
      else go(delta < 0 ? 0 : deck.steps.length - 1);
    },
  };
}

export type StageNavigation = ReturnType<typeof useStageNavigation>;
