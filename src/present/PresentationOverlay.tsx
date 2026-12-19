import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type MouseEvent,
} from "react";
import { prefersReducedMotion } from "../motion/motionRuntime";
import type { TranslationAlignment } from "../translate/alignment";
import { frameFor, sourceOffset, stepAt } from "./deck";
import { type Editions, type PresentationSource, type PresentationStart } from "./presentationSource";
import { useEditions } from "./useEditions";
import { useStageNavigation } from "./useStageNavigation";
import { useStageFullscreen } from "./useStageFullscreen";
import { InkLayer, type InkHandle, type InkTool } from "./InkLayer";
import { StagePreview, type PreviewEnvironment } from "./StagePreview";
import { detailAt, moveCodeLine } from "./detail";
import { DetailToolbar, DetailView, type DetailState } from "./DetailView";
import { useAudience } from "./audience";
import {
  actionForKey, cycleFocus, StageContents, StageFooter, StageHeader, StageHelp, type Action, type Panel,
} from "./StageChrome";
import { Comparison, SpeakerNotes } from "./StagePanels";
import "./presentation.css";

export interface PresentationOverlayProps extends PresentationSource, PreviewEnvironment {
  title?: string;
  initialMode?: PresentationStart["initialMode"];
  initialPosition?: number;
  initialTranslated?: boolean;
  alignment?: TranslationAlignment;
  theme?: "dark" | "light";
  onExit(): void;
}

export default function PresentationOverlay(props: PresentationOverlayProps) {
  const editions = useEditions(props);
  const full = useStageFullscreen();
  if (!editions) return (
    <div className="presentation-overlay" role="dialog" aria-label="演示模式"
      onKeyDown={event => {
        if (event.key === " ") event.preventDefault();
        if (event.key === "Escape") props.onExit();
      }}>
      <div className="stage-empty" role="status">
        正在整理章节…
        <button autoFocus onClick={props.onExit}>退出演示</button>
      </div>
    </div>
  );
  return <Session {...props} {...full} editions={editions} />;
}

interface SessionProps extends PresentationOverlayProps {
  editions: Editions;
  fullscreen: boolean;
  toggleFullscreen(): void;
}

const EXIT_MS = 160;
const CHROME_IDLE_MS = 3500;

function Session(props: SessionProps) {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const nav = useStageNavigation({ ...props, available: box });
  const { deck, at, step, topic, reading, frame, viewRef } = nav;
  const env: PreviewEnvironment = {
    documentPath: props.documentPath, resolveImageUrl: props.resolveImageUrl, light: props.light,
  };
  const root = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const ink = useRef<InkHandle>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [notes, setNotes] = useState(false);
  const [drafts, setDrafts] = useState(new Map<number, string>());
  const [tool, setTool] = useState<InkTool>(null);
  const [detail, setDetail] = useState<DetailState | null>(null);
  const [theme, setTheme] = useState<"dark" | "light" | null>(null);
  const dark = (theme ?? props.theme ?? "dark") === "dark";
  const [faded, setFaded] = useState(false);
  const [exiting, setExiting] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const exitTimer = useRef<number | undefined>(undefined);
  const sourceTopic = nav.translated && nav.parallel !== null
    ? props.editions.original.steps[nav.parallel]?.topic : step?.topic;
  const noteId = sourceTopic ?? 0;

  const display = useMemo(() => ({
    // The continuous reader may contain the rest of the document. The
    // audience always gets just the revealed slide, even in reading mode.
    frame: reading ? frameFor(deck, nav.pages, at) : frame,
    documentPath: props.documentPath,
    fontSize: reading ? Math.max(20, Math.min(box.width * .022, 32)) * nav.zoom : nav.fontSize,
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--editor-body-font"),
    width: box.width || window.innerWidth, height: box.height || window.innerHeight,
    dark, detail, light: !!props.light,
  }), [reading, deck, nav.pages, at, frame, props.documentPath, nav.fontSize,
    nav.zoom, box, dark, detail, props.light]);
  const audience = useAudience(display);

  const wake = useCallback(() => {
    setFaded(false);
    clearTimeout(idleTimer.current);
    if (prefersReducedMotion()) return;
    idleTimer.current = window.setTimeout(() => setFaded(true), CHROME_IDLE_MS);
  }, []);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    root.current?.focus({ preventScroll: true });
    const el = area.current!;
    const measure = () => setBox(prev => prev.width === el.clientWidth && prev.height === el.clientHeight
      ? prev : { width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    wake();
    return () => {
      observer?.disconnect();
      clearTimeout(idleTimer.current);
      clearTimeout(exitTimer.current);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [wake]);

  const dismiss = () => {
    setPanel(null);
    setDetail(null);
    root.current?.focus({ preventScroll: true });
    wake();
  };
  const exit = () => {
    if (exiting) return;
    if (prefersReducedMotion() || props.light) return props.onExit();
    setExiting(true);
    exitTimer.current = window.setTimeout(props.onExit, EXIT_MS);
  };
  const setDetailZoom = (value: number) => setDetail(prev => prev && ({
    ...prev, zoom: Math.min(3, Math.max(.6, Math.round(value * 100) / 100)),
  }));

  useLayoutEffect(() => {
    if (detail) inspector.current?.focus({ preventScroll: true });
  }, [!!detail]);
  useEffect(() => {
    if (!panel && !notes && !detail) wake();
  }, [panel, notes, detail, wake]);

  const run = (action: Action) => {
    if (exiting) return;
    wake();
    if (!["options", "smaller", "larger", "reset", "theme", "focus", "full"].includes(action)) {
      setPanel(null);
      root.current?.focus({ preventScroll: true });
    }
    switch (action) {
      case "exit": exit(); break;
      case "mode": case "read": case "talk":
        nav.changeMode(action === "read" || (action === "mode" && !reading) ? "reading" : "talk");
        setTool(null);
        break;
      case "previous": nav.move(-1); break;
      case "next": nav.move(1); break;
      case "prevTopic": nav.goTopic(-1); break;
      case "nextTopic": nav.goTopic(1); break;
      case "start": nav.go(0); break;
      case "end": nav.go(deck.steps.length - 1); break;
      case "full": props.toggleFullscreen(); break;
      case "theme": setTheme(dark ? "light" : "dark"); break;
      case "smaller": nav.scale(nav.zoom - .1); break;
      case "larger": nav.scale(nav.zoom + .1); break;
      case "reset": nav.scale(1); break;
      case "focus": nav.setDim(!nav.dim); break;
      case "notes": setNotes(value => !value); break;
      case "laser": case "pen": setTool(last => last === action ? null : action); break;
      case "undo": ink.current?.undo(); break;
      case "clear": ink.current?.clear(); break;
      case "screen":
        if (!audience.connected && reading) nav.changeMode("talk");
        void audience.toggle();
        break;
      case "swap": nav.switchLanguage(); break;
      case "compare": if (nav.parallel !== null) setPanel("compare"); break;
      case "options": case "contents": case "shortcuts":
        setPanel(panel === action ? null : action);
        break;
    }
  };

  const escapeDown = useRef(false);
  const escape = () => {
    if (detail || panel) dismiss();
    else if (tool) setTool(null);
    else if (notes) run("notes");
    else if (!reading && props.initialMode === "reading") run("read");
    else exit();
  };

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = event.target as HTMLElement;
    const { key } = event;
    if (key === "Escape") escapeDown.current = true;
    if (event.nativeEvent.isComposing || event.altKey) return;
    if (key === "Tab" && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const popup = event.currentTarget.querySelector<HTMLElement>(
        ".stage-dialog, .stage-inspector, .stage-options",
      );
      cycleFocus(popup ?? event.currentTarget, event.shiftKey);
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) escape();
      return;
    }
    if (el.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.ctrlKey || event.metaKey) {
      if (tool === "pen" && key.toLowerCase() === "z") {
        event.preventDefault();
        run("undo");
      }
      return;
    }
    if (key === " " && el.closest("button")) return;
    if (panel !== null && panel !== "options") return;
    if (detail) {
      if (["+", "=", "-", "0"].includes(key)) {
        setDetailZoom(key === "0" ? 1 : detail.zoom + (key === "-" ? -.2 : .2));
      } else if (detail.detail.kind === "code" && (key === "ArrowUp" || key === "ArrowDown")) {
        setDetail({ ...detail, detail: moveCodeLine(detail.detail, key === "ArrowUp" ? -1 : 1) });
      } else return;
    } else {
      const action = actionForKey(key, event.shiftKey);
      if (!action) return;
      run(action);
    }
    event.stopPropagation();
    event.preventDefault();
  };

  const drag = useRef<{ x: number; y: number } | null>(null);
  const dragging = (event: MouseEvent) => {
    const start = drag.current;
    const selection = document.getSelection();
    return !!(selection && !selection.isCollapsed && root.current?.contains(selection.anchorNode))
      || !!(start && event.detail && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5);
  };

  const modal = panel && panel !== "options";
  const chrome = {
    nav, run, panel, tool, notes, fullscreen: props.fullscreen, dark,
    connected: audience.connected,
    title: props.title ?? props.documentPath?.split(/[/\\]/).pop() ?? "未命名",
    faded: faded && !reading && !tool && !panel && !notes,
  };
  return (
    <div
      ref={root} role="dialog" aria-modal="true" aria-label="演示模式" tabIndex={-1}
      className={`presentation-overlay${exiting ? " presentation-overlay--exiting" : ""}`}
      data-mode={nav.mode} data-theme={dark ? "dark" : "light"}
      data-light={props.light || undefined} data-fullscreen={props.fullscreen}
      data-dim={nav.dim} onKeyDownCapture={handleKey}
      onKeyUpCapture={event => {
        // Fullscreen WebKit sometimes consumes just the keydown. Handle a
        // lone keyup, but never close two layers with one Escape.
        if (event.key !== "Escape") return;
        if (!escapeDown.current && !event.nativeEvent.isComposing) escape();
        escapeDown.current = false;
      }}
      onContextMenu={e => e.stopPropagation()}
      onPointerMove={wake}
      onPointerDownCapture={e => {
        drag.current = { x: e.clientX, y: e.clientY };
        if (panel === "options" && !(e.target as Element).closest(".stage-options,.stage-options-trigger")) dismiss();
      }}
      onClick={e => {
        if (!reading && !panel && !tool && !detail && !dragging(e) && e.target === e.currentTarget) run("next");
      }}
    >
      <div className="stage-shell" inert={!!(modal || detail) || undefined}>
        <StageHeader {...chrome} />
        <div className="stage-middle">
          <div className="presentation-scroller" ref={area}
            data-multiple={frame.multiple}
            data-spread={!!frame.illustration}
            style={{ fontSize: nav.fontSize }}
            onWheelCapture={nav.manual} onTouchStartCapture={nav.manual}
            onPointerDownCapture={nav.manual}
            onClick={e => {
              if (!reading && !tool && !dragging(e) && e.target === e.currentTarget) run("next");
            }}>
            {step ? (
              <StagePreview {...env} frame={frame} onView={view => { viewRef.current = view; }}
                onLayout={nav.onLayout}
                onScroll={view => {
                  nav.onScroll(view);
                  if (audience.connected && !reading) audience.scrollTo(view.scrollDOM.scrollTop);
                }}
                onClick={(event, view) => {
                  const target = event.target as Element;
                  if (tool || dragging(event) || target.closest("button,input,.md-table-horizontal-slider")) return;
                  const media = detailAt(view, target);
                  if (media) {
                    setDetail({ detail: media, zoom: 1, baseSize: nav.fontSize });
                    return;
                  }
                  const line = target.closest(".cm-line");
                  if (reading && line) {
                    nav.go(stepAt(deck, sourceOffset(deck, view.posAtDOM(line))), false);
                  } else if (!reading && (!line || !line.textContent?.trim())) run("next");
                }}
              />
            ) : <div className="stage-empty">这份文档还没有可展示的正文</div>}
            <InkLayer key={`${nav.mode}:${at}:${nav.translated}:${nav.zoom}`}
              ref={ink} tool={tool} onUpdate={audience.draw} />
          </div>
          {notes && <SpeakerNotes nav={nav}
            text={drafts.get(noteId) ?? props.editions.original.topics[noteId]?.notes ?? ""}
            onChange={text => setDrafts(prev => new Map(prev).set(noteId, text))}
            close={() => run("notes")} />}
        </div>
        <StageFooter {...chrome} />
      </div>
      {panel === "contents" && <StageContents nav={nav} close={dismiss} />}
      {panel === "shortcuts" && <StageHelp close={dismiss} />}
      {panel === "compare" && <Comparison nav={nav} env={env} close={dismiss} />}
      {detail && (
        <div className="stage-inspector" role="dialog" aria-modal="true" aria-label="放大内容"
          ref={inspector} tabIndex={-1}>
          <DetailToolbar {...detail} scale={setDetailZoom} close={dismiss} />
          <DetailView {...detail} {...env} onLine={line => {
            if (detail.detail.kind === "code") setDetail({ ...detail, detail: { ...detail.detail, line } });
          }} />
        </div>
      )}
      {audience.error && (
        <button className="stage-message" role="alert" onClick={audience.dismiss}>{audience.error} ×</button>
      )}
    </div>
  );
}
