import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

export type InkTool = "pen" | "laser" | null;
export interface Ink {
  paths: string[];
  dot?: { x: number; y: number };
}
export interface InkHandle {
  undo(): void;
  clear(): void;
}

export function InkDrawing({ paths, dot }: Ink) {
  return (
    <>
      {paths.length > 0 && (
        <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="stage-strokes">
          {paths.map((d, i) => <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
        </svg>
      )}
      {dot && <span className="stage-laser" style={{ left: dot.x / 10 + "%", top: dot.y / 10 + "%" }} />}
    </>
  );
}

// Marks use normalized coordinates in the shared slide rectangle. Only this
// small layer updates during a stroke, never the editor or the document.
export const InkLayer = forwardRef<InkHandle, {
  tool: InkTool; onUpdate?(ink: Ink): void;
}>(function InkLayer({ tool, onUpdate }, ref) {
  const [ink, setInk] = useState<Ink>({ paths: [] });
  const paths = useRef<string[]>([]);
  const pointer = useRef<number | null>(null);
  const dot = useRef<Ink["dot"]>(undefined);
  const pending = useRef(0);
  const notify = useRef(onUpdate);
  notify.current = onUpdate;
  const paint = () => {
    if (pending.current) return;
    pending.current = requestAnimationFrame(() => {
      pending.current = 0;
      const next = { paths: paths.current.slice(), dot: dot.current };
      setInk(next);
      notify.current?.(next);
    });
  };
  useImperativeHandle(ref, () => ({
    undo() {
      paths.current.pop();
      pointer.current = null;
      paint();
    },
    clear() {
      paths.current = [];
      dot.current = undefined;
      pointer.current = null;
      paint();
    },
  }));
  useLayoutEffect(() => {
    pointer.current = null;
    dot.current = undefined;
    paint();
    return () => {
      cancelAnimationFrame(pending.current);
      pending.current = 0;
    };
  }, [tool]);

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000);
    return { x: relative((event.clientX - rect.left) / rect.width),
      y: relative((event.clientY - rect.top) / rect.height) };
  };

  return (
    <div className="stage-ink" data-tool={tool ?? "off"} aria-hidden="true"
      onPointerDown={event => {
        if (!tool || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = event.pointerId;
        const p = point(event);
        if (tool === "laser") dot.current = p;
        else {
          if (paths.current.length === 100) paths.current.shift();
          paths.current.push(`M${p.x} ${p.y}l0 .1`);
        }
        paint();
      }}
      onPointerMove={event => {
        if (tool === "laser") dot.current = point(event);
        else if (tool === "pen" && event.pointerId === pointer.current) {
          const p = point(event);
          const index = paths.current.length - 1;
          if (index < 0 || paths.current[index].length > 24_000) return;
          paths.current[index] += `L${p.x} ${p.y}`;
        } else return;
        paint();
      }}
      onLostPointerCapture={() => { pointer.current = null; }}
      onPointerLeave={() => {
        dot.current = undefined;
        paint();
      }}
    >
      <InkDrawing {...ink} />
    </div>
  );
});
