import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import Glyph from "./AssistantGlyph";
import { contextName, type Scope } from "./content";
import References, { type Sources } from "./References";
import ModelPicker from "./ModelPicker";
import type { ModelControls } from "./useModels";
import type { Draft } from "./useConversations";

interface Props {
  source: Sources;
  draft: Draft;
  change: (edits: Partial<Draft>) => void;
  field: RefObject<HTMLTextAreaElement | null>;
  models: ModelControls;
  standalone: boolean;
  hasSelection: boolean;
  translated: boolean;
  editable: boolean;
  busy: boolean;
  blocked: boolean;
  onSend: () => void;
  onStop: () => void;
  onEscape: () => void;
  onError: (message: string) => void;
}

export default function Composer({
  draft, source, field, change, models, standalone, hasSelection, translated,
  editable, busy, blocked, onSend, onStop, onEscape, onError,
}: Props) {
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const scope = draft.scope === "auto" ? (hasSelection ? "selection" : "document") : draft.scope;
  const missingSelection = scope === "selection" && !hasSelection;
  const editing = editable && scope !== "none" && draft.intent === "edit";
  const match = draft.text.match(/(?:^|\s)@([^@\s]{0,64})$/);
  const showFiles = !!match && !dismissed && draft.references.length < 4;
  const ready = !!draft.text.trim() && !blocked && !showFiles && !models.loading;
  const setText = (text: string) => {
    change({ text });
    setDismissed(false);
    setCursor(0);
  };
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [field, draft.text]);
  return (
    <div className="assistant-compose" ref={menu} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setDismissed(true);
    }}>
      {showFiles && (
        <References source={source} query={match[1]} cursor={cursor} onError={message => {
          setDismissed(true);
          onError(message);
        }} onPick={file => {
          change({ references: [...draft.references, file], text: draft.text.slice(0, -match[1].length - 1) });
          field.current?.focus();
        }} />
      )}
      {!standalone && <div className="assistant-options">
        <label className="assistant-choice" title="选择本次发送的正文范围">
          <Glyph icon={scope === "selection" ? "selection" : "doc"} size={14} />
          <span>{missingSelection ? "请重新选择" : contextName(scope, translated)}</span><Glyph icon="down" size={12} />
          <select aria-label="发送范围" value={scope} onChange={e => {
            const value = e.target.value as Scope;
            change({ scope: value, ...(value === "none" && { intent: "chat" }) });
          }}>
            {(hasSelection || scope === "selection") && (
              <option value="selection">{contextName("selection", translated)}</option>
            )}
            <option value="document">{contextName("document", translated)}</option>
            <option value="none">不附正文</option>
          </select>
        </label>
        {editable && scope !== "none" && (
          <button type="button" className="assistant-edit-toggle" aria-pressed={editing}
            title="只生成改稿，可预览后应用"
            onClick={() => { change({ intent: editing ? "chat" : "edit" }); field.current?.focus(); }}>
            <Glyph icon="edit" size={14} />改写
          </button>
        )}
      </div>}
      {draft.references.length > 0 && <div className="assistant-files">
        {draft.references.map((file, i) => (
          <button key={i} type="button" title={file.name} aria-label={`移除引用 ${file.name}`}
            onClick={() => change({ references: draft.references.filter((_, j) => j !== i) })}>
            <span>{file.name}</span><Glyph icon="remove" size={12} />
          </button>
        ))}
      </div>}
      <textarea
        ref={field} aria-label="给助手发消息" value={draft.text} rows={2} maxLength={12000}
        spellCheck={false} placeholder={editing ? "希望怎么改？" : "输入问题，@ 引用笔记"}
        aria-controls={showFiles ? "assistant-references" : undefined}
        aria-activedescendant={showFiles ? "assistant-candidate" : undefined}
        onChange={e => setText(e.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            if (showFiles) setDismissed(true);
            else if (busy) onStop();
            else onEscape();
          }
          if (showFiles && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setCursor(cursor + (event.key === "ArrowDown" ? 1 : -1));
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (showFiles) menu.current?.querySelector<HTMLButtonElement>("#assistant-candidate")?.click();
            else if (ready && !busy && !event.repeat) onSend();
          }
        }}
      />
      <div className="assistant-compose-bottom">
        <button type="button" className="assistant-action" aria-label="引用笔记" title="引用笔记 (@)"
          disabled={draft.references.length >= 4}
          onClick={() => {
            field.current?.focus();
            if (showFiles) { setDismissed(true); return; }
            setText(draft.text + (draft.text && !/\s$/.test(draft.text) ? " @" : "@"));
          }}>
          <Glyph icon="attach" size={17} />
        </button>
        <ModelPicker controls={models} blocked={blocked} dismissReferences={() => setDismissed(true)} />
        <button type="button" className="assistant-send" aria-label={busy ? "停止生成" : "发送"}
          title={busy ? "停止生成 (Esc)" : "发送 (Enter)，换行 (Shift+Enter)"}
          disabled={!busy && !ready} onClick={busy ? onStop : onSend}>
          <Glyph icon={busy ? "stop" : "send"} size={19} />
        </button>
      </div>
    </div>
  );
}
