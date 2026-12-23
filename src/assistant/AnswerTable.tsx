import { useLayoutEffect, useRef, type ReactNode } from "react";
import { attachTableHorizontalScroll } from "../editor/tableHorizontalScroll";

export default function AnswerTable({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const controller = attachTableHorizontalScroll(viewport.current!, slider.current!, {
      dragContent: true,
    });
    return controller.destroy;
  }, []);

  return (
    <div>
      <div className="assistant-table md-table-scroll" ref={viewport}>
        <table className="md-table"><tbody>{children}</tbody></table>
      </div>
      <input ref={slider} className="md-table-horizontal-slider" type="range"
        min="0" step="1" aria-label="横向滚动表格" hidden />
    </div>
  );
}
