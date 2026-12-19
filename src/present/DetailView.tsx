import { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useLayoutEffect, useMemo, useRef } from "react";
import { renderMathElement } from "../editor/mathRender";
import { detailTitle, type Detail } from "./detail";
import { StagePreview, wholeFrame, type PreviewEnvironment } from "./StagePreview";
import { StageIcon } from "./StageIcons";

export interface DetailState {
  detail: Detail;
  zoom: number;
  baseSize: number;
}

function LargeFormula({ source }: { source: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const math = renderMathElement(source, true);
    host.current?.replaceChildren(math);
    return () => math.remove();
  }, [source]);
  return <div className="stage-formula" ref={host} />;
}

interface DetailProps extends DetailState, PreviewEnvironment {
  onLine?(line: number): void;
}

export function DetailView({ detail, zoom, baseSize, onLine, ...env }: DetailProps) {
  const view = useRef<EditorView | null>(null);
  const text = detail.kind === "code" || detail.kind === "table" ? detail.text : "";
  const doc = useMemo(() => Text.of(text.split("\n")), [text]);
  const line = detail.kind === "code" ? doc.line(detail.line) : undefined;

  useLayoutEffect(() => {
    if (!line || !view.current) return;
    const editor = view.current;
    const frame = requestAnimationFrame(() => {
      if (view.current !== editor || editor.compositionStarted) return;
      const rect = editor.coordsAtPos(line.from);
      const box = editor.scrollDOM.getBoundingClientRect();
      if (!rect || rect.top < box.top + 12 || rect.bottom > box.bottom - 12) {
        editor.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [line?.from, zoom]);

  return (
    <div className="stage-detail-body" data-kind={detail.kind}
      style={{ fontSize: Math.max(26, baseSize * 1.24) * zoom }}>
      {detail.kind === "formula" ? (
        <LargeFormula source={detail.source} />
      ) : detail.kind === "image" ? (
        <img src={detail.src} alt={detail.alt}
          style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }} />
      ) : (
        <StagePreview {...env}
          onView={next => { view.current = next; }}
          frame={line ? {
            text, focus: { from: line.from, to: Math.max(line.from + 1, line.to) }, headingEnd: 0,
          } : wholeFrame(text)}
          onClick={(event, editor) => {
            if (!onLine || detail.kind !== "code" || !document.getSelection()?.isCollapsed) return;
            const el = (event.target as Element).closest(".cm-line");
            if (!el) return;
            const number = editor.state.doc.lineAt(editor.posAtDOM(el)).number;
            if (number >= detail.first && number <= detail.last) onLine(number);
          }}
        />
      )}
    </div>
  );
}

export function DetailToolbar({ detail, zoom, scale, close }: DetailState & {
  scale(value: number): void; close(): void;
}) {
  return (
    <div className="stage-detail-bar">
      <strong>{detailTitle[detail.kind]}</strong>
      {detail.kind === "code" && (
        <span>第 {detail.line - detail.first + 1} 行 · ↑ ↓ 切换</span>
      )}
      <div className="stage-scale">
        <button aria-label="缩小内容" disabled={zoom <= .6} onClick={() => scale(zoom - .2)}>−</button>
        <button title="恢复默认大小" onClick={() => scale(1)}>{Math.round(zoom * 100)}%</button>
        <button aria-label="放大内容" disabled={zoom >= 3} onClick={() => scale(zoom + .2)}>+</button>
      </div>
      <button aria-label="关闭放大" onClick={close}><StageIcon name="close" /></button>
    </div>
  );
}
