import { useState } from "react";
import { normalizeAccentColor } from "../theme/accent";

const swatches = [
  ["中性灰", undefined],
  ["松绿", "#397968"],
  ["海蓝", "#45719B"],
  ["赭石", "#A86B38"],
  ["玫瑰", "#A85465"],
] as const;

interface AccentPickerProps {
  value?: string;
  onChange: (color: string | undefined) => void;
}

export function AccentPicker({ value, onChange }: AccentPickerProps) {
  // Partial typing stays local. Only complete colors enter the session.
  const [draft, setDraft] = useState<string>();
  const choose = (color: string | undefined) => {
    setDraft(undefined);
    onChange(color);
  };
  const current = swatches.find(([, color]) => color === value);
  return (
    <div className="settings-accent" data-settings-row role="group" aria-labelledby="accent-label">
      <div className="accent-heading">
        <span className="settings-field-label">
          <span id="accent-label" className="settings-row-title">主题色</span>
          <span className="settings-field-description">用于侧栏、选中项和主要按钮，可点按色块或输入 HEX 色值</span>
        </span>
        <button type="button" className="accent-reset" disabled={!value}
          onClick={() => choose(undefined)}>
          恢复默认
        </button>
      </div>
      <div className="accent-controls">
        <div className="accent-swatches">
          {swatches.map(([name, color]) => (
            <button key={name} type="button" className="accent-swatch"
              title={name} aria-label={name} aria-pressed={value === color}
              onClick={() => choose(color)}>
              <span style={{ backgroundColor: color ?? "var(--chrome-primary)" }} />
            </button>
          ))}
          <span className="settings-field-description" aria-live="polite">
            {current?.[0] ?? "自定义"}
          </span>
        </div>
        <div className="accent-custom">
          <label className="accent-well" title="自定义主题色"
            style={{ backgroundColor: value ?? "var(--chrome-primary)" }}>
            <input type="color" aria-label="自定义主题色" value={value ?? "#353535"}
              onChange={event => choose(normalizeAccentColor(event.currentTarget.value))} />
          </label>
          <input className="settings-control-mono" type="text" aria-label="主题色 HEX 色值"
            autoComplete="off" spellCheck={false} placeholder="#RRGGBB"
            value={draft ?? value ?? ""}
            onFocus={event => event.currentTarget.select()}
            onChange={event => {
              const raw = event.currentTarget.value;
              setDraft(raw);
              const trimmed = raw.trim();
              const next = normalizeAccentColor(trimmed.startsWith("#") ? trimmed : "#" + trimmed);
              if (next) onChange(next);
            }}
            onBlur={() => setDraft(undefined)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" || (event.key === "Escape" && draft !== undefined)) {
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}
