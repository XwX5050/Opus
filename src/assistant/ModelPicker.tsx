import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import Glyph from "./AssistantGlyph";
import { effortName } from "./types";
import type { ModelControls } from "./useModels";

type Menu = "model" | "effort";

export default function ModelPicker({ controls, dismissReferences }: {
  controls: ModelControls;
  dismissReferences: () => void;
}) {
  const { label, options, model, choice, loading, failed, selectModel, selectEffort, refresh } = controls;
  const [menu, setMenu] = useState<Menu | null>(null);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const levels = model?.efforts ?? [];
  const level = levels.find(e => e.id === choice?.effort);
  const levelName = level ? effortName(level) : "Default";
  const searchable = menu === "model" && options.length > 10;
  const keyword = query.trim().toLowerCase();
  const filtered = !searchable || !keyword ? options : options.filter(item =>
    (item.name + " " + item.id).toLowerCase().includes(keyword));
  const items = menu === "model" ? filtered :
    model?.defaultEffort ? levels : [{ id: "", name: "Default" }, ...levels];
  const selected = menu === "model" ? choice?.model : choice?.effort ?? "";
  const close = () => {
    setMenu(null);
    button.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!menu) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setMenu(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu || !popup.current) return;
    const current = popup.current.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      popup.current.querySelector<HTMLButtonElement>('[role="option"]') ??
      popup.current.querySelector<HTMLButtonElement>("button");
    (popup.current.querySelector("input") ?? current)?.focus({ preventScroll: true });
    current?.scrollIntoView?.({ block: "nearest" });
  }, [menu]);

  const trigger = (type: Menu) => ({
    "aria-haspopup": "listbox" as const,
    "aria-controls": menu === type ? id : undefined,
    "aria-expanded": menu === type,
    disabled: loading,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      dismissReferences();
      setQuery("");
      button.current = event.currentTarget;
      setMenu(menu === type ? null : type);
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.currentTarget.click();
      }
    },
  });

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.target instanceof HTMLInputElement) {
      if (event.key === "Enter") {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLButtonElement>('[role="option"]')?.click();
        return;
      }
      if (event.key === "Home" || event.key === "End") return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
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

  return (
    <div className="assistant-model-controls" ref={root}>
      <button type="button" className="assistant-model-button" {...trigger("model")}
        aria-label={`选择模型，${label}`} title={label} aria-busy={loading}>
        <span>{label}</span><Glyph icon="down" size={13} />
      </button>
      {!!levels.length && !loading && (
        <button type="button" className="assistant-effort-button" {...trigger("effort")}
          aria-label={`思考程度，${levelName}`} title={`思考程度 · ${levelName}`}>
          <Glyph icon="effort" size={14} /><span>{levelName}</span><Glyph icon="down" size={12} />
        </button>
      )}
      {menu && (
        <div className="assistant-menu assistant-picker" ref={popup}
          data-menu={menu} onKeyDown={navigate}>
          <div className="assistant-picker-heading">
            <span>{menu === "model" ? "模型" : "思考程度"}</span>
            {menu === "model" && (
              <button type="button" title="刷新模型列表" aria-label="刷新模型列表"
                onClick={() => { close(); refresh(); }}><Glyph icon="retry" size={14} /></button>
            )}
          </div>
          {searchable && (
            <input type="search" className="assistant-model-search" placeholder="搜索模型" aria-label="搜索模型"
              value={query} onChange={event => setQuery(event.target.value)} />
          )}
          {searchable && !items.length && <p>没有匹配的模型</p>}
          {failed === "list" && menu === "model" && <p role="status">未能读取模型列表，可刷新重试。</p>}
          <div role="listbox" id={id} aria-label={menu === "model" ? "模型" : "思考程度"}>
            {items.map((item, index) => (
              <button key={item.id} type="button" role="option" aria-selected={item.id === selected}
                tabIndex={item.id === selected || (!index && !items.some(row => row.id === selected)) ? 0 : -1}
                onClick={() => {
                  close();
                  if (menu === "model") selectModel(filtered[index]);
                  else selectEffort(item.id);
                }}>
                <span>{menu === "model" ? item.name : effortName(item)}</span>
                {item.id === selected && <Glyph icon="check" size={15} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
