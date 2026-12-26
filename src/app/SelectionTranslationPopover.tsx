import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import AnswerMarkdown from "../assistant/AnswerMarkdown";
import Glyph from "../assistant/AssistantGlyph";
import type { DocumentPort } from "../document/DocumentPort";
import { hasTranslationAccess, TRANSLATION_KEY_MISSING_MESSAGE } from "../translate/access";
import { translateDocument, type TranslationCounts } from "../translate/translate";
import type { TranslationSettings } from "../translate/types";
import { TranslateIcon } from "./icons";
import "./selectionTranslation.css";

export type SelectionAnchor = Pick<DOMRect, "top" | "bottom" | "left" | "right">;

interface Props {
  text: string;
  anchor: SelectionAnchor;
  port: DocumentPort;
  settings: TranslationSettings;
  onClose(): void;
  onSettings(): void;
}

type Result =
  | { phase: "loading"; progress?: TranslationCounts }
  | { phase: "ready"; text: string }
  | { phase: "missing" | "failed" };

function place(panel: HTMLElement, anchor: SelectionAnchor) {
  const gap = 12;
  const { innerWidth, innerHeight } = window;
  const { offsetWidth: width, offsetHeight: height } = panel;
  const center = (anchor.left + anchor.right) / 2;
  const below = innerHeight - anchor.bottom;
  const above = below < height + 2 * gap && anchor.top > below;
  const top = above ? anchor.top - height - gap : anchor.bottom + gap;
  panel.style.left = Math.max(gap, Math.min(center - width / 2, innerWidth - width - gap)) + "px";
  panel.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + "px";
}

export default function SelectionTranslationPopover({ text, anchor, port, settings, onClose, onSettings }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>({ phase: "loading" });
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  // The popup owns this request. Never publish the passage as a translated
  // tab or let it cancel a cached whole-document translation.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      try {
        const allowed = await hasTranslationAccess(port, settings);
        if (signal.aborted) return;
        if (!allowed) {
          setResult({ phase: "missing" });
          return;
        }
        const translated = await translateDocument(port, settings, text, {
          signal, interactive: true, concurrency: settings.concurrency,
          onProgress: progress => {
            if (!signal.aborted) setResult({ phase: "loading", progress });
          },
        });
        if (!signal.aborted) setResult({ phase: "ready", text: translated });
      } catch {
        if (!signal.aborted) setResult({ phase: "failed" });
      }
    };
    // An immediate unmount (including StrictMode's effect replay) must not
    // start a second credential-store lookup for the same click.
    queueMicrotask(() => {
      if (!signal.aborted) void run();
    });
    return () => controller.abort();
  }, [port, settings, text, attempt]);

  useLayoutEffect(() => {
    const element = panel.current!;
    const previous = document.activeElement;
    const reposition = () => place(element, anchor);
    reposition();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    observer?.observe(element);
    window.addEventListener("resize", reposition);
    element.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", reposition);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
      if (element.contains(document.activeElement) && previous instanceof HTMLElement &&
          previous.isConnected && !previous.closest("[inert]")) previous.focus({ preventScroll: true });
    };
  }, [anchor, onClose]);

  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1600);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function copy() {
    if (result.phase !== "ready") return;
    try {
      await navigator.clipboard.writeText(result.text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  const progress = result.phase === "loading" && result.progress;
  const copyLabel = copyState === "copied" ? "已复制" : "复制译文";
  return createPortal(
    <div className="selection-translation" role="dialog" aria-label="选区翻译" tabIndex={-1} ref={panel}
      onContextMenu={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <div className="selection-translation-header">
        <TranslateIcon />
        <strong>选区翻译</strong>
        <span className="selection-translation-language">{settings.targetLanguage}</span>
        {result.phase === "ready" && (
          <button type="button" className="icon-button" aria-label={copyLabel} title={copyLabel} onClick={copy}>
            <Glyph icon={copyState === "copied" ? "check" : "copy"} />
          </button>
        )}
        <button type="button" className="icon-button" aria-label="关闭选区翻译" title="关闭 (Esc)" onClick={onClose}>
          <Glyph icon="remove" size={18} />
        </button>
      </div>
      <div className="selection-translation-body" aria-live="polite" dir="auto">
        {result.phase === "loading" && <span role="status">正在翻译…
          {progress && progress.totalBatches > 1 && " " + progress.completedBatches + "/" + progress.totalBatches}
        </span>}
        {result.phase === "ready" && <AnswerMarkdown text={result.text} />}
        {result.phase === "missing" && <div className="selection-translation-notice">
          <span>{TRANSLATION_KEY_MISSING_MESSAGE}</span>
          <button type="button" onClick={onSettings}>打开设置</button>
        </div>}
        {result.phase === "failed" && <div className="selection-translation-notice">
          <span role="alert">翻译失败，请稍后重试。</span>
          <button type="button" onClick={() => { setResult({ phase: "loading" }); setAttempt(value => value + 1); }}>重试</button>
        </div>}
        {copyState === "failed" && <div role="alert">无法访问剪贴板，请选中译文后复制。</div>}
      </div>
    </div>,
    document.body,
  );
}
