import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { TranslationViewState } from "../translate/types";
import { TranslateIcon } from "./icons";
import "./translationProgress.css";

interface TranslationProgressProps {
  /** Null means the translated view is ready. An error or cancellation unmounts us. */
  progress: Extract<TranslationViewState, { phase: "translating" }> | null;
  targetLanguage: string;
  onCancel(): void;
  onMinimize(): void;
}

// React detaches the ref before removing the dialog. Closing at that point
// lets the browser return keyboard focus to the invoking control even when
// progress switches to inline mode or a non-interactive reveal.
function showProgressDialog(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  return () => {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  };
}

export default function TranslationProgress({
  progress,
  targetLanguage,
  onCancel,
  onMinimize,
}: TranslationProgressProps) {
  const expanded = progress !== null && !progress.compact;
  // Only sweep away a fully visible veil. Cached translations, fast replies
  // and reduced motion never wait for an entrance or an exit animation.
  const [entered, setEntered] = useState(false);
  const revealing = progress === null && entered;

  useEffect(() => {
    if (!revealing) return;
    // Switching motion preferences or hiding the window can interrupt CSS
    // animation events. Never retain a full-size filter after completion.
    const timeout = window.setTimeout(() => setEntered(false), 1200);
    return () => window.clearTimeout(timeout);
  }, [revealing]);

  const done = progress?.completedBatches;
  const total = progress?.totalBatches;
  const ratio = done !== undefined && total ? done / total : null;
  const label = ratio === null ? "正在翻译…" : `正在翻译… (${done}/${total})`;
  const preview = progress?.preview && (
    <span aria-hidden="true" className="translation-stream-preview" dir="auto">
      {progress.preview}
    </span>
  );
  const cancel = <button type="button" onClick={onCancel}>取消</button>;

  if (progress?.compact) {
    return (
      <div role="status" className="translation-banner">
        <span className="translation-banner-text">{label}</span>
        {preview}
        {cancel}
      </div>
    );
  }
  if (!expanded && !revealing) return null;

  // Outside the filtered shell so fonts and controls stay crisp. A filter
  // on an ancestor would also change the containing block for fixed layers.
  return createPortal(
    <>
      <div className="translation-curtain" aria-hidden="true">
        <div
          className="translation-veil"
          data-revealing={revealing || undefined}
          onAnimationEnd={(event) => {
            setEntered(event.animationName === "translation-enter");
          }}
        />
      </div>
      {expanded && (
        <dialog
          ref={showProgressDialog}
          className="translation-progress"
          aria-label="翻译进度"
          onCancel={(event) => {
            event.preventDefault();
            onCancel();
          }}
          onKeyDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
        >
          <div className="translation-banner" role="status">
            <div className="translation-figure" aria-hidden="true">
              {ratio === null ? <TranslateIcon /> : (
                <>{Math.min(99, Math.round(ratio * 100))}<span>%</span></>
              )}
            </div>
            <span className="translation-banner-text">{label}</span>
            <div
              className="translation-meter"
              role="progressbar"
              aria-label="翻译进度"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
            >
              <span style={ratio === null ? undefined : { transform: `scaleX(${ratio})` }} />
            </div>
            {preview || <span className="translation-destination">译为{targetLanguage}</span>}
            <div className="translation-actions">
              <button type="button" onClick={() => {
                setEntered(false);
                onMinimize();
              }}>
                边译边读
              </button>
              {cancel}
            </div>
          </div>
        </dialog>
      )}
    </>,
    document.body,
  );
}
