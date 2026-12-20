import { memo, useId, useLayoutEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { effortName, type ModelOption } from "./types";

// Two tiled depths drift inside the same clip as the gradient. Reusing the
// star group keeps the loop seamless and independent of pointer updates.
const Stars = memo(function Stars({ near = false }: { near?: boolean }) {
  const id = useId();
  return (
    <svg className={near ? "effort-stars effort-stars--near" : "effort-stars"}
      aria-hidden="true" viewBox="0 0 504 26" preserveAspectRatio="none">
      <g id={id}>
        {Array.from({ length: near ? 17 : 35 }, (_, i) => (
          <circle key={i} cx={2 + (i * 137 + (near ? 61 : 0)) % 248}
            cy={2 + (i * i * 17 + 5 * i + (near ? 13 : 7)) % 23}
            r={(near ? .9 : .48) + (i % 4) * .12} opacity={.34 + (i * 13 % 57) / 100} />
        ))}
        {near && <path d="M36 7l.7 2.3L39 10l-2.3.7L36 13l-.7-2.3L33 10l2.3-.7ZM146 14l.6 2 2 .6-2 .6-.6 2-.6-2-2-.6 2-.6Z" />}
      </g>
      <use href={`#${id}`} x="252" />
    </svg>
  );
});

interface Props {
  stops: ModelOption["efforts"];
  index: number;
  disabled: boolean;
  input: RefObject<HTMLInputElement | null>;
  onSelect: (level: string) => void;
  onInteract: () => void;
}

export default function EffortSlider({ stops, index, input, disabled, onSelect, onInteract }: Props) {
  const last = stops.length - 1;
  const ratio = index / last;
  const name = effortName(stops[index]);
  const thumb = useRef<HTMLDivElement>(null);
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => release.current?.(), [stops, disabled]);

  // Keep the native, discrete range as the source of truth. Only the
  // visual thumb and fill follow fractional positions between stops.
  const drag = (event: ReactPointerEvent<HTMLInputElement>) => {
    onInteract();
    if (!event.isPrimary || event.button !== 0 || disabled || !thumb.current) return;
    release.current?.();
    const host = event.currentTarget.parentElement!;
    const track = event.currentTarget.getBoundingClientRect();
    const knob = thumb.current.getBoundingClientRect();
    const distance = track.width - knob.width;
    if (distance <= 0) return;
    const offset = event.clientX >= knob.left && event.clientX <= knob.right
      ? event.clientX - knob.left : knob.width / 2;
    const id = event.pointerId;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      if (!e.buttons) { end(); return; }
      const position = (e.clientX - track.left - offset) / distance;
      host.style.setProperty("--drag-ratio", String(Math.max(0, Math.min(1, position))));
    };
    const end = (e?: Event) => {
      if (e instanceof PointerEvent && e.pointerId !== id) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
      host.style.removeProperty("--drag-ratio");
      delete host.dataset.dragging;
      release.current = null;
    };
    host.dataset.dragging = "true";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    release.current = end;
  };

  return (
    <div className="effort-slider" style={{ "--effort-ratio": ratio } as CSSProperties}
      onPointerEnter={onInteract}>
      <div className="effort-track" aria-hidden="true">
        <div className="effort-fill"><Stars /><Stars near /></div>
        <div className="effort-ticks">
          {stops.map(stop => <i key={stop.id} />)}
        </div>
      </div>
      <div ref={thumb} className="effort-thumb" aria-hidden="true" />
      <input ref={input} disabled={disabled} type="range" min={0} max={last} step={1} value={index}
        aria-label="思考程度" aria-valuetext={name} aria-valuenow={index}
        onPointerDown={drag}
        onPointerUp={event => event.currentTarget.focus({ preventScroll: true })}
        onChange={event => onSelect(stops[event.currentTarget.valueAsNumber].id)} />
    </div>
  );
}
