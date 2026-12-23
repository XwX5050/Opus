import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import type { DocumentSnapshot } from "../document/types";
import { fitTabTitle } from "./tabTitle";

const statusLabel = { clean: "", dirty: " 未保存", conflict: " 冲突", missing: " 文件缺失" };

type Props = Pick<DocumentSnapshot, "title" | "status"> & ComponentProps<"button">;

let measureContext: CanvasRenderingContext2D | null = null;

function measureTitle(element: HTMLElement, title: string): string {
  const width = element.clientWidth;
  if (!width) return title;
  measureContext ??= document.createElement("canvas").getContext("2d");
  const context = measureContext;
  if (!context) return title;
  const style = getComputedStyle(element);
  context.font = style.font || `${style.fontSize} ${style.fontFamily}`;
  return fitTabTitle(title, value => context.measureText(value).width <= width);
}

export default function TabButton({ title, status, ...props }: Props) {
  const label = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState(title);
  const [hover, setHover] = useState<HTMLButtonElement | null>(null);
  const marked = status !== "clean";

  // The tab has a fixed width. Only the status dot changes the space for text.
  useLayoutEffect(() => {
    setText(measureTitle(label.current!, title));
  }, [title, marked]);

  return (
    <>
      <button
        {...props}
        type="button"
        role="tab"
        className="tab"
        data-motion-item="tab"
        aria-label={title + statusLabel[status]}
        onPointerEnter={event => {
          if (event.pointerType === "mouse" && text !== title) setHover(event.currentTarget);
        }}
        onPointerLeave={() => setHover(null)}
        onPointerDown={() => setHover(null)}
      >
        <span ref={label} className="tab-title">{text}</span>
        {marked && <span aria-hidden="true" className="tab-dirty" data-status={status}>●</span>}
      </button>
      {hover && text !== title && <TabTooltip anchor={hover} title={title} />}
    </>
  );
}

function TabTooltip({ anchor, title }: { anchor: HTMLButtonElement; title: string }) {
  const [visible, setVisible] = useState(false);
  const tip = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 350);
    const hide = () => {
      window.clearTimeout(timer);
      setVisible(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const list = anchor.closest('[role="tablist"]');
    list?.addEventListener("scroll", hide);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      list?.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const element = tip.current;
    if (!element) return;
    const rect = anchor.getBoundingClientRect();
    const width = element.offsetWidth;
    const left = rect.left + (rect.width - width) / 2;
    element.style.left = Math.max(8, Math.min(left, window.innerWidth - width - 8)) + "px";
    element.style.top = rect.bottom + 4 + "px";
  }, [anchor, title, visible]);

  // The scrolling tab strip clips its children, so place the hint outside it.
  return visible && createPortal(
    <div ref={tip} className="tab-tooltip" role="tooltip">{title}</div>,
    anchor.closest(".app-background") ?? document.body,
  );
}
