import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import Glyph from "./AssistantGlyph";
import { contextName, referenceLabel, type Reference, type ReferenceLink, type Scope } from "./content";
import References, { referenceReader, type ReferenceIndex, type Sources } from "./References";
import ReferencePreview from "./ReferencePreview";
import ContextMeter from "./ContextMeter";
import ModelPicker from "./ModelPicker";
import SkillField from "./SkillField";
import SkillMenu from "./SkillMenu";
import { menuTrigger, replaceText, type SkillText } from "./skills";
import { assistantInputLabel, assistantTitle, type Provider } from "./types";
import type { ModelControls } from "./useModels";
import type { Draft, Turn } from "./useConversations";
import { useComposerMotion } from "./useComposerMotion";

interface Props {
  source: Sources;
  provider: Provider;
  draft: Draft;
  index: ReferenceIndex;
  scope: Exclude<Scope, "auto">;
  fits: (file: Reference) => boolean;
  change: (edits: Partial<Draft>) => void;
  field: RefObject<HTMLElement | null>;
  models: ModelControls;
  modelTurn?: Turn;
  standalone: boolean;
  selection: string | null;
  translated: boolean;
  busy: boolean;
  blocked: boolean;
  onSend: () => void;
  onStop: () => void;
  onEscape: () => void;
  onError: (message: string) => void;
}

export default function Composer({
  draft, source, provider, field, change, index, scope, fits, models, modelTurn, standalone, selection, translated,
  busy, blocked, onSend, onStop, onEscape, onError,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [inspectingUsage, setInspectingUsage] = useState(false);
  const [composing, setComposing] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [caret, setCaret] = useState<{ text: string; end: number } | null>(null);
  const restoreCaret = useRef<number | null>(null);
  const rich = draft.skills.length > 0;
  const wasRich = useRef(rich);
  const [preview, setPreview] = useState<{ file: Reference; link: ReferenceLink; oversized: boolean } | null>(null);
  const previewId = useRef(0);
  const menu = useRef<HTMLDivElement>(null);
  const selectionLabel = selection ?? "请重新选择";
  const end = caret?.text === draft.text ? caret.end : draft.text.length;
  const trigger = !blocked && !preview && !dismissed && !composing && expanded ? menuTrigger(draft, end) : null;
  const files = trigger?.kind === "file" && draft.references.length < 4 ? trigger : null;
  const skills = trigger?.kind === "skill" ? trigger : null;
  const menuId = files ? "assistant-references" : skills ? "assistant-skills" : undefined;
  const ready = !!draft.text.trim() && !blocked && !preview && !menuId && !composing && !models.loading;
  const compact = !expanded && !preview && !inspectingUsage;
  const setText = (next: SkillText, pos: number) => {
    if (draft.skills.length && !next.skills.length) restoreCaret.current = pos;
    setCaret({ text: next.text, end: pos });
    change(next);
    setDismissed(false);
    setCursor(0);
  };
  const insert = (next: SkillText, pos: number, references = draft.references) => {
    if (next.text.length > 12000) {
      onError("消息过长，请缩短后再添加。");
      return;
    }
    restoreCaret.current = pos;
    setCaret({ text: next.text, end: pos });
    setCursor(0);
    setDismissed(true);
    change({ ...next, references });
  };
  const moveCaret = (pos: number) => {
    if (pos === end) return;
    setCaret({ text: draft.text, end: pos });
    setCursor(0);
  };
  const handleKey = (event: KeyboardEvent) => {
    if (composing || event.nativeEvent.isComposing || event.keyCode === 229) {
      // The IME owns Enter. Do not dispatch CodeMirror's newline command
      // or cancel the browser's native candidate confirmation.
      if (event.key === "Enter") event.stopPropagation();
      return;
    }
    if ((event.target as HTMLElement).closest("button")) return;
    if (event.key === "Escape") {
      if (menuId) setDismissed(true);
      else if (busy) onStop();
      else onEscape();
    } else if (menuId && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      setCursor(i => i + (event.key === "ArrowDown" ? 1 : -1));
    } else if (!event.shiftKey && (event.key === "Enter" || (skills && event.key === "Tab"))) {
      if (menuId) {
        const option = menu.current?.querySelector<HTMLButtonElement>("#assistant-candidate");
        if (event.key === "Tab" && !option) return;
        if (!event.repeat) option?.click();
      } else if (ready && !busy && !event.repeat) onSend();
    } else return;
    event.preventDefault();
    event.stopPropagation();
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
    if (input instanceof HTMLTextAreaElement) {
      input.style.height = "auto";
      input.style.height = input.scrollHeight + "px";
      if (restoreCaret.current !== null) input.setSelectionRange(restoreCaret.current, restoreCaret.current);
    }
    if (restoreCaret.current !== null || (expanded && wasRich.current !== rich)) {
      input.focus({ preventScroll: true });
      restoreCaret.current = null;
    }
    wasRich.current = rich;
  }, [field, draft.text, draft.skills, compact, expanded, rich]);
  const entry = useComposerMotion(compact);
  // A selection preview needs its own row. Ordinary scope controls fit
  // beside the attachment button, leaving the first line for the prompt.
  const options = !standalone && (
    <div className="assistant-options" inert={compact}>
      <label className="assistant-choice" title="选择本次发送的正文范围">
        <Glyph icon={scope === "selection" ? "selection" : "doc"} size={14} />
        <span>{scope === "selection" ? selectionLabel : contextName(scope, translated)}</span>
        {scope === "document" && <small className="assistant-short-scope" aria-hidden="true">{translated ? "译文" : "全文"}</small>}
        <Glyph icon="down" size={12} />
        <select aria-label="发送范围" value={scope} onChange={e => {
          change({ scope: e.target.value as Scope });
        }}>
          {(selection || scope === "selection") && (
            <option value="selection">{selectionLabel}</option>
          )}
          <option value="document">{contextName("document", translated)}</option>
          <option value="none">不附正文</option>
        </select>
      </label>
    </div>
  );
  return (
    <div className="assistant-compose" ref={menu} data-compact={compact}
      onMouseDown={event => {
        // Keep WebKit from blurring the field and moving a control before click.
        const target = event.target as HTMLElement;
        if (target.closest("button")) event.preventDefault();
        else if (compact && target.closest(".assistant-entry")) {
          event.preventDefault();
          field.current?.focus({ preventScroll: true });
        }
      }}
      onClick={event => {
        if (event.target === event.currentTarget) field.current?.focus();
      }}
      onBlur={event => {
        const next = event.relatedTarget as HTMLElement | null;
        if (event.currentTarget.contains(next) || next?.closest(".assistant-picker,.reference-preview")) return;
        setDismissed(true);
        setExpanded(false);
      }}>
      {files && (
        <References source={source} index={index} attached={draft.references} query={files.query}
          cursor={cursor} onPick={file => {
            insert(replaceText(draft, files.from, end, ""), files.from, [...draft.references, file]);
          }} />
      )}
      {skills && (
        <SkillMenu key={provider} port={source.port} provider={provider} selected={draft.skills}
          query={skills.query} cursor={cursor} onPick={({ id, name }) => {
            const token = "/" + name;
            insert(replaceText(draft, skills.from, end, token, { id, name, provider, from: skills.from }),
              skills.from + token.length);
          }} />
      )}
      {preview && !blocked && <ReferencePreview file={preview.file} oversized={preview.oversized}
        onClose={closePreview} onSelect={file => {
          if (!fits({ ...file, path: preview.link.path })) return false;
          change({ references: draft.references.map(link => link === preview.link ? { ...link, excerpt: file.text } : link) });
          return true;
        }} />}
      <div className="assistant-details" inert={compact}>
        <div>
          {scope === "selection" && options}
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
        </div>
      </div>
      <div className="assistant-entry" ref={entry} onKeyDownCapture={handleKey} onFocus={() => setExpanded(true)}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
        {rich ? (
          <SkillField text={draft.text} skills={draft.skills} field={field} caret={end} menuId={menuId}
            focusOnMount={expanded || restoreCaret.current !== null}
            onEdit={setText} onCaret={moveCaret} />
        ) : (
          <textarea
            ref={node => { field.current = node; }} aria-label={assistantInputLabel} value={draft.text} rows={1} maxLength={12000}
            spellCheck={false} placeholder={compact ? assistantTitle : `${assistantTitle} · @ 引用笔记 · / 选择技能`}
            aria-controls={menuId} aria-activedescendant={menuId ? "assistant-candidate" : undefined}
            onChange={event => setText({ text: event.target.value, skills: [] }, event.target.selectionEnd)}
            onSelect={event => moveCaret(event.currentTarget.selectionEnd)}
          />
        )}
      </div>
      <div className="assistant-compose-bottom">
        <button type="button" className="assistant-action" aria-label="引用笔记"
          title={source.workspace ? "引用工作区笔记 (@)" : "请先打开文件夹"}
          disabled={!source.workspace || draft.references.length >= 4}
          onClick={() => {
            field.current?.focus();
            if (files) { setDismissed(true); return; }
            const add = draft.text && !/\s$/.test(draft.text) ? " @" : "@";
            const next = replaceText(draft, draft.text.length, draft.text.length, add);
            if (next.text.length <= 12000) setText(next, next.text.length);
          }}>
          <Glyph icon="attach" size={18} />
          {compact && draft.references.length > 0 && <span className="assistant-file-count">{draft.references.length}</span>}
        </button>
        {scope !== "selection" && options}
        <ModelPicker controls={models} blocked={blocked} dismissReferences={() => setDismissed(true)} />
        <ContextMeter key={modelTurn ? provider + ":" + (modelTurn.modelId ?? "") : "empty"}
          host={menu} turn={modelTurn} onOpenChange={setInspectingUsage}
          blocked={blocked || !!menuId || !!preview} />
        <button type="button" className="assistant-send" aria-label={busy ? "停止生成" : "发送"}
          title={busy ? "停止生成 (Esc)" : "发送 (Enter)，换行 (Shift+Enter)"}
          disabled={!busy && !ready} onClick={busy ? onStop : onSend}>
          <Glyph icon={busy ? "stop" : "send"} size={20} />
        </button>
      </div>
    </div>
  );
}
