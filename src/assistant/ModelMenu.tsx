import { useLayoutEffect, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import Glyph from "./AssistantGlyph";
import type { ModelOption } from "./types";
import type { ModelControls } from "./useModels";

interface Props {
  id: string;
  controls: ModelControls;
  anchor: RefObject<HTMLElement | null>;
  popup: RefObject<HTMLDivElement | null>;
  nested: boolean;
  speedControl: ReactNode;
  focus: boolean;
  onBack: () => void;
  onChoose: (model: ModelOption) => void;
  onRefresh: () => void;
}

const gutter = 10;
const fit = (start: number, size: number, end: number) =>
  Math.max(gutter, Math.min(start, end - size - gutter));

// Escape the outline's clipping boundary, while staying within the shell's
// inert background whenever a modal dialog or presentation takes over.
export default function ModelMenu({
  id, controls, anchor, popup, nested, speedControl, focus, onBack, onChoose, onRefresh,
}: Props) {
  const { options, choice, failed } = controls;
  const [query, setQuery] = useState("");
  const searchable = options.length > 10;
  const keyword = query.trim().toLowerCase();
  const items = keyword ? options.filter(item =>
    (item.name + " " + item.id).toLowerCase().includes(keyword)) : options;
  const selected = items.findIndex(item => item.id === choice?.model);

  useLayoutEffect(() => {
    const element = popup.current;
    const parent = anchor.current;
    if (!element || !parent) return;
    const place = () => {
      const rect = parent.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = element;
      const left = rect.left - width - 6;
      const right = rect.right + 6;
      const alongside = nested && (left >= gutter || right + width <= window.innerWidth - gutter);
      const x = alongside ? (left >= gutter ? left : right) : rect.left + (rect.width - width) / 2;
      const y = alongside ? rect.bottom - height : rect.top - height - 8;
      element.style.left = fit(x, width, window.innerWidth) + "px";
      element.style.top = fit(y, height, window.innerHeight) + "px";
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(parent);
    resize.observe(element);
    const rail = parent.closest(".outline-rail");
    if (rail) resize.observe(rail);
    window.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, popup, nested]);

  useLayoutEffect(() => {
    const root = popup.current;
    if (!root) return;
    const option = root.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      root.querySelector<HTMLButtonElement>('[role="option"]');
    if (focus) (root.querySelector("input") ?? option ?? root.querySelector("button"))?.focus({ preventScroll: true });
    option?.scrollIntoView?.({ block: "nearest" });
  }, [focus, popup]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.target instanceof HTMLInputElement) {
      if (event.key === "Enter") {
        event.preventDefault();
        if (items.length) onChoose(items[0]);
        return;
      }
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    } else if (event.key === "ArrowLeft" && nested) {
      event.preventDefault();
      onBack();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const entries = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    if (!entries.length) return;
    const index = entries.findIndex(item => item === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? entries.length - 1 :
      (Math.max(event.key === "ArrowUp" ? 0 : -1, index) +
        (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
    event.preventDefault();
    entries[next]?.focus();
  };

  return createPortal(
    <div className="assistant-menu assistant-picker" ref={popup} onKeyDown={navigate}>
      <div className="assistant-picker-heading">
        {speedControl}
        {nested && <button type="button" aria-label="返回思考程度" onClick={onBack}>
          <Glyph icon="back" size={14} />
        </button>}
        <span>模型</span>
        <button type="button" title="刷新模型列表" aria-label="刷新模型列表"
          onClick={onRefresh}><Glyph icon="retry" size={14} /></button>
      </div>
      {searchable && (
        <input type="search" className="assistant-model-search" placeholder="搜索模型" aria-label="搜索模型"
          value={query} onChange={event => setQuery(event.target.value)} />
      )}
      {searchable && !items.length && <p>没有匹配的模型</p>}
      {failed === "list" && <p role="status">未能读取模型列表，可刷新重试。</p>}
      <div role="listbox" id={id} aria-label="模型">
        {items.map((item, index) => (
          <button key={item.id} type="button" role="option" aria-selected={index === selected}
            tabIndex={index === Math.max(0, selected) ? 0 : -1} onClick={() => onChoose(item)}>
            <span>{item.name}</span>
            {index === selected && <Glyph icon="check" size={15} />}
          </button>
        ))}
      </div>
    </div>,
    document.querySelector(".app-background") ?? document.body,
  );
}
