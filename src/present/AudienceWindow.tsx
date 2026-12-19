import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { tauriImagePreviewUrl } from "../document/tauriDocumentPort";
import { subscribeToPresenter, type AudienceFrame } from "./audience";
import { InkDrawing, type Ink } from "./InkLayer";
import { StagePreview } from "./StagePreview";
import { DetailView } from "./DetailView";
import "./presentation.css";

/** No controller, document port, saved session, presenter notes or controls. */
export default function AudienceWindow() {
  const [display, setDisplay] = useState<AudienceFrame | null>(null);
  const [ink, setInk] = useState<Ink>({ paths: [] });
  const [size, setSize] = useState(() => [window.innerWidth, window.innerHeight]);
  const view = useRef<EditorView | null>(null);
  const scroll = useRef(0);
  const align = () => {
    if (view.current) view.current.scrollDOM.scrollTop = scroll.current;
  };
  useEffect(() => {
    const resize = () => setSize([window.innerWidth, window.innerHeight]);
    window.addEventListener("resize", resize);
    const stop = subscribeToPresenter(packet => {
      switch (packet.type) {
        case "frame":
          setDisplay(packet.value);
          break;
        case "ink":
          setInk(packet.value);
          break;
        case "scroll":
          scroll.current = packet.value;
          align();
          break;
      }
    });
    return () => {
      stop();
      window.removeEventListener("resize", resize);
    };
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = display?.dark === false ? "light" : "dark";
  }, [display?.dark]);
  useEffect(() => {
    if (import.meta.env.MODE !== "native-e2e" || !display) return;
    const text = document.querySelector(".stage-audience .cm-content")?.textContent ?? "";
    const step = !text.includes("First point") || text.includes("PRIVATE-NOTE")
      ? 0 : text.includes("Second point") ? 2 : 1;
    void invoke("native_e2e_audience", { step });
  }, [display]);

  if (!display) return <div className="stage-empty">正在连接演示…</div>;
  const { width, height, fontSize, fontFamily, frame, detail, documentPath, light } = display;
  const factor = Math.min(size[0] / width, size[1] / height);
  const env = { documentPath, resolveImageUrl: tauriImagePreviewUrl, light };
  return (
    <div className="stage-audience" data-mode="talk" data-multiple={frame.multiple}
      data-spread={!!frame.illustration} style={{
      width, height, fontSize, transform: `translate(-50%,-50%) scale(${factor})`,
      "--editor-body-font": fontFamily,
    } as React.CSSProperties}>
      {detail ? (
        <DetailView {...env} {...detail} />
      ) : (
        <>
          <StagePreview {...env} frame={frame} onView={v => { view.current = v; }} onLayout={align} />
          <InkDrawing {...ink} />
        </>
      )}
    </div>
  );
}
