import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import Glyph from "./AssistantGlyph";
import { contextName, referenceLabel, type Reference, type ReferenceLink, type Scope } from "./content";
import References, { referenceReader, type ReferenceIndex, type Sources } from "./References";
import ReferencePreview from "./ReferencePreview";
import ContextMeter from "./ContextMeter";
import ModelPicker from "./ModelPicker";
import type { ModelControls } from "./useModels";
import type { Draft, Turn } from "./useConversations";

interface Props {
  source: Sources;
  draft: Draft;
  index: ReferenceIndex;
  scope: Exclude<Scope, "auto">;
  fits: (file: Reference) => boolean;
  change: (edits: Partial<Draft>) => void;
  field: RefObject<HTMLTextAreaElement | null>;
  models: ModelControls;
  modelTurn?: Turn;
  standalone: boolean;
  selection: string | null;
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
  draft, source, field, change, index, scope, fits, models, modelTurn, standalone, selection, translated,
  editable, busy, blocked, onSend, onStop, onEscape, onError,
}: Props) {
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [caret, setCaret] = useState<{ text: string; end: number } | null>(null);
  const restoreCaret = useRef<number | null>(null);
  const [preview, setPreview] = useState<{ file: Reference; link: ReferenceLink; oversized: boolean } | null>(null);
  const previewId = useRef(0);
  const menu = useRef<HTMLDivElement>(null);
  const selectionLabel = selection ?? "请重新选择";
  const editing = editable && scope !== "none" && draft.intent === "edit";
  const end = caret?.text === draft.text ? caret.end : draft.text.length;
  // A Chinese sentence need not contain a space before @. Keep email
  // addresses literal and leave anything after the caret untouched.
  const match = draft.text.slice(0, end).match(/(?:^|[^\w.+%-])@([^@\r\n]*)$/);
  const showFiles = !!match && !blocked && !preview && !dismissed && draft.references.length < 4;
  const ready = !!draft.text.trim() && !blocked && !preview && !showFiles && !models.loading;
  const setText = (text: string, end = text.length) => {
    setCaret({ text, end });
    change({ text });
    setDismissed(false);
    setCursor(0);
  };
  useLayoutEffect(() => {
    setPreview(null);
    return () => { previewId.current++; };
  }, [blocked, source.workspace, draft.references]);

  const showPreview = async (link: ReferenceLink) => {
    const request = ++previewId.current;
    try {
      const text = link.excerpt ?? await referenceReader(source, [link])(link.path);
      if (request !== previewId.current) return;
      const file: Reference = { name: link.path.split("/").at(-1)!, path: link.path, text, excerpt: link.excerpt !== undefined };
      setPreview({ file, link, oversized: !fits(file) });
    } catch {
      if (request === previewId.current) onError("无法预览引用，请确认文件仍在当前工作区中。");
    }
  };
  const closePreview = () => {
    setPreview(null);
    field.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    if (restoreCaret.current !== null) {
      input.setSelectionRange(restoreCaret.current, restoreCaret.current);
      restoreCaret.current = null;
    }
  }, [field, draft.text]);
  return (
    <div className="assistant-compose" ref={menu} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) setDismissed(true);
    }}>
      {showFiles && (
        <References source={source} index={index} attached={draft.references} query={match[1]}
          cursor={cursor} onPick={file => {
            const start = end - match[1].length - 1;
            restoreCaret.current = start;
            setDismissed(true);
            change({ text: draft.text.slice(0, start) + draft.text.slice(end), references: [...draft.references, file] });
            field.current?.focus();
          }} />
      )}
      {preview && !blocked && <ReferencePreview file={preview.file} oversized={preview.oversized}
        onClose={closePreview} onSelect={file => {
          if (!fits({ ...file, path: preview.link.path })) return false;
          change({ references: draft.references.map(link => link === preview.link ? { ...link, excerpt: file.text } : link) });
          return true;
        }} />}
      {!standalone && <div className="assistant-options">
        <label className="assistant-choice" title="选择本次发送的正文范围">
          <Glyph icon={scope === "selection" ? "selection" : "doc"} size={14} />
          <span>{scope === "selection" ? selectionLabel : contextName(scope, translated)}</span><Glyph icon="down" size={12} />
          <select aria-label="发送范围" value={scope} onChange={e => {
            const value = e.target.value as Scope;
            change({ scope: value, ...(value === "none" && { intent: "chat" }) });
          }}>
            {(selection || scope === "selection") && (
              <option value="selection">{selectionLabel}</option>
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
          <div className="assistant-file" key={file.path}>
            <button type="button" title={file.path} aria-label={`预览引用 ${file.path.split("/").at(-1)}`}
              onClick={() => void showPreview(file)}>
              <span>{referenceLabel(file)}</span>
            </button>
            <button type="button" aria-label={`移除引用 ${file.path.split("/").at(-1)}`}
              onClick={() => change({ references: draft.references.filter((_, j) => j !== i) })}>
              <Glyph icon="remove" size={12} />
            </button>
          </div>
        ))}
      </div>}
      <textarea
        ref={field} aria-label="给助手发消息" value={draft.text} rows={2} maxLength={12000}
        spellCheck={false} placeholder={editing ? "希望怎么改？" : "输入问题，@ 引用笔记"}
        aria-controls={showFiles ? "assistant-references" : undefined}
        aria-activedescendant={showFiles ? "assistant-candidate" : undefined}
        onChange={e => setText(e.target.value, e.target.selectionEnd)}
        onSelect={e => {
          const { value, selectionEnd } = e.currentTarget;
          if (value.includes("@") && selectionEnd !== end) {
            setCaret({ text: value, end: selectionEnd });
            setCursor(0);
          }
        }}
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
        <button type="button" className="assistant-action" aria-label="引用笔记"
          title={source.workspace ? "引用工作区笔记 (@)" : "请先打开文件夹"}
          disabled={!source.workspace || draft.references.length >= 4}
          onClick={() => {
            field.current?.focus();
            if (showFiles) { setDismissed(true); return; }
            setText(draft.text + (draft.text && !/\s$/.test(draft.text) ? " @" : "@"));
          }}>
          <Glyph icon="attach" size={18} />
        </button>
        <ModelPicker controls={models} blocked={blocked} dismissReferences={() => setDismissed(true)} />
        <ContextMeter key={modelTurn?.id ?? "empty"} host={menu} turn={modelTurn}
          blocked={blocked || showFiles || !!preview} />
        <button type="button" className="assistant-send" aria-label={busy ? "停止生成" : "发送"}
          title={busy ? "停止生成 (Esc)" : "发送 (Enter)，换行 (Shift+Enter)"}
          disabled={!busy && !ready} onClick={busy ? onStop : onSend}>
          <Glyph icon={busy ? "stop" : "send"} size={20} />
        </button>
      </div>
    </div>
  );
}
