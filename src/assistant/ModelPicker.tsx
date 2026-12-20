import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Glyph from "./AssistantGlyph";
import EffortSlider from "./EffortSlider";
import ModelMenu from "./ModelMenu";
import { effortName, effortStops, type ModelOption } from "./types";
import type { ModelControls } from "./useModels";
import "./modelPicker.css";

type Layer = "card" | "preview" | "list" | null;

export default function ModelPicker({ controls, dismissReferences, blocked }: {
  controls: ModelControls;
  dismissReferences: () => void;
  blocked: boolean;
}) {
  const { label, model, choice, loading, selectModel, selectEffort, refresh } = controls;
  const [layer, setLayer] = useState<Layer>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const modelLink = useRef<HTMLButtonElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const hover = useRef<number | undefined>(undefined);
  const id = useId();
  const listId = id + "-models";
  const stops = useMemo(() => effortStops(model), [model]);
  const index = Math.max(0, stops.findIndex(stop => stop.id === (choice?.effort ?? "")));
  const levelName = stops.length ? effortName(stops[index]) : "";
  const adjustable = stops.length > 1;
  const expanded = !!layer && !blocked;
  const cardOpen = expanded && adjustable;
  const listOpen = expanded && (layer === "list" || layer === "preview");
  const summary = levelName && !loading ? label + " " + levelName : label;
  const cancelHover = () => window.clearTimeout(hover.current);
  const fastToggle = (launcher = false) => controls.fast !== undefined && (
    <button type="button" className="assistant-fast" aria-label="Fast 模式"
      aria-pressed={controls.fast} disabled={loading || blocked}
      title={controls.fast ? "关闭 Fast，恢复标准速度" : "开启 Fast，可能消耗更多额度"}
      onMouseDown={event => event.preventDefault()}
      onClick={event => {
        cancelHover();
        dismissReferences();
        if (listOpen && adjustable) setLayer("card");
        // Disabling Fast removes the launcher shortcut. Keep keyboard focus.
        if (launcher && document.activeElement === event.currentTarget) trigger.current?.focus({ preventScroll: true });
        controls.toggleFast();
      }}>
      <Glyph icon="bolt" size={launcher ? 15 : 17} />
    </button>
  );

  const close = () => {
    cancelHover();
    setLayer(null);
    trigger.current?.focus({ preventScroll: true });
  };
  const back = () => {
    if (!adjustable) return close();
    cancelHover();
    setLayer("card");
    modelLink.current?.focus({ preventScroll: true });
  };
  const openList = () => {
    cancelHover();
    dismissReferences();
    setLayer("list");
  };
  const choose = (next: ModelOption) => {
    cancelHover();
    if (next.dynamic || effortStops(next).length > 1) {
      setLayer("card");
    } else {
      close();
    }
    selectModel(next);
  };

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (root.current?.contains(target) || popup.current?.contains(target)) return;
      // WebKit focuses the enclosing tabindex=-1 shell between pointerdown
      // and click, even for an input[type=range]. The original pointerdown
      // already handles a real outside click. Do not unmount the control.
      if (event.type === "focusin" && target.contains(root.current)) return;
      cancelHover();
      setLayer(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      cancelHover();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (blocked) { setLayer(null); return; }
    if (layer !== "card" || loading) return;
    if (!adjustable) { close(); return; }
    if (document.activeElement !== modelLink.current) range.current?.focus({ preventScroll: true });
  }, [layer, loading, adjustable, blocked, model?.id]);

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (expanded && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (listOpen) back();
      else close();
    } else if ((event.target === trigger.current || event.target === modelLink.current) &&
        ["ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      openList();
    }
  };

  return (
    <div className="assistant-model-controls" ref={root} onKeyDown={navigate}>
      <div className="assistant-model-chip">
        {controls.fast && fastToggle(true)}
        <button type="button" className="assistant-model-button" ref={trigger}
          aria-label={`选择模型与思考程度，${summary}`} title={summary}
          aria-haspopup={adjustable ? "dialog" : "listbox"} aria-expanded={expanded}
          aria-controls={expanded ? adjustable ? id : listId : undefined}
          disabled={loading} aria-busy={loading}
          onClick={() => {
            if (expanded) { close(); return; }
            dismissReferences();
            setLayer(adjustable ? "card" : "list");
          }}>
          <span className="assistant-chip-model">{label}</span>
          {levelName && !loading && <span className="assistant-chip-effort">{levelName}</span>}
        </button>
      </div>
      {cardOpen && (
        <div ref={card} className="assistant-effort-card" role="dialog" id={id}
          aria-label="模型与思考程度" aria-busy={loading}>
          <div className="effort-heading">
            {fastToggle()}
            <div className="effort-title">
              <strong>{levelName}</strong>
              <button type="button" className="effort-model-link" title={label} ref={modelLink}
                aria-label={`切换模型，${label}`} aria-haspopup="listbox"
                aria-expanded={listOpen} aria-controls={listOpen ? listId : undefined}
                disabled={loading} onClick={openList}
                onPointerEnter={event => {
                  if (event.pointerType !== "mouse" || layer !== "card" || loading) return;
                  cancelHover();
                  hover.current = window.setTimeout(() => setLayer(old => old === "card" ? "preview" : old), 200);
                }}
                onPointerLeave={cancelHover}>
                <span>{label}</span><Glyph icon="right" size={13} />
              </button>
            </div>
            <button type="button" title="恢复默认思考程度" className="effort-reset" disabled={loading}
              aria-label="恢复默认思考程度" onClick={() => {
                cancelHover();
                setLayer("card");
                selectEffort("");
                range.current?.focus({ preventScroll: true });
              }}>
              <Glyph icon="reset" size={17} />
            </button>
          </div>
          <EffortSlider stops={stops} index={index} input={range} disabled={loading}
            onSelect={selectEffort} onInteract={() => {
              cancelHover();
              if (listOpen) setLayer("card");
            }} />
        </div>
      )}
      {listOpen && (
        <ModelMenu id={listId} controls={controls} anchor={adjustable ? card : trigger}
          popup={popup} nested={adjustable} focus={layer === "list"}
          speedControl={!adjustable && fastToggle()}
          onBack={back} onChoose={choose} onRefresh={() => { close(); refresh(); }} />
      )}
    </div>
  );
}
