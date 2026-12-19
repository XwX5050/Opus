import { useMemo, useState } from "react";
import type { EditorView } from "@codemirror/view";
import AnswerMarkdown from "./AnswerMarkdown";
import Glyph from "./AssistantGlyph";
import { compareText, proposal, type Change } from "./content";
import type { Turn } from "./useConversations";

function Review({ change, current, onApply, onDismiss }: {
  change: Change; current: boolean; onApply: () => void; onDismiss: () => void;
}) {
  const parts = useMemo(() => compareText(change.before, change.after), [change]);
  const identical = change.before === change.after;
  return (
    <div className="assistant-review">
      {change.before && !identical && <>
        <div className="assistant-review-label">原文</div>
        <div className="assistant-diff assistant-original" role="group" aria-label="修改前">
          {parts.map((part, i) => part.type === "equal" ? part.text : part.type === "remove"
            ? <del key={i}>{part.text}</del> : null)}
        </div>
      </>}
      <div className="assistant-review-label">{change.before ? "改稿" : "插入预览"}</div>
      <div className="assistant-diff" role="group" aria-label="修改后">
        {parts.map((part, i) => part.type === "equal" ? part.text : part.type === "add"
          ? <ins key={i}>{part.text}</ins> : null)}
      </div>
      {identical && <p>回复与原文一致。</p>}
      {!current && <p role="status">原文已变化，请重新生成。</p>}
      <div className="assistant-review-actions">
        <button type="button" onClick={onDismiss}>取消</button>
        <button type="button" className="assistant-apply" disabled={!current || identical} onClick={onApply}>
          <Glyph icon="check" size={15} />应用修改
        </button>
      </div>
    </div>
  );
}

interface Props {
  turn: Turn;
  editor: EditorView | null;
  editable: boolean;
  onApply: (change: Change) => void;
  onRetry: () => void;
  onError: (message: string) => void;
}

export default function Answer({ turn, editor, editable, onApply, onRetry, onError }: Props) {
  const [copied, setCopied] = useState(false);
  const [action, setAction] = useState<"insert" | "replace" | null>(turn.intent === "edit" ? "replace" : null);
  const { status, answer, context, question, label } = turn;
  const target = editable && status === "done" ? context : undefined;
  const change = useMemo(() => action && target && proposal(target, answer, action), [target, action, answer]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(answer);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onError("无法访问剪贴板，请选中回复后复制。");
    }
  };

  return (
    <article className="assistant-turn">
      <div className="assistant-question">
        <small>{label}</small>
        <div>{question}</div>
      </div>
      <div className="assistant-byline">
        <b>{turn.modelName}</b>
        {status === "streaming" && <span role="status" className="assistant-working">{answer ? "生成中" : "正在连接"}</span>}
        {status === "stopped" && <span>已停止</span>}
        {status === "applied" && <span>已应用</span>}
      </div>
      {status === "failed" ? <p className="assistant-problem" role="alert">{turn.error}</p> :
        status === "streaming" || status === "stopped"
          ? <div className="assistant-partial">{answer}</div>
          : change ? <Review change={change} current={!!editor && editor.state.doc.eq(change.doc)}
              onApply={() => onApply(change)} onDismiss={() => setAction(null)} />
          : <AnswerMarkdown text={answer} />}
      {status !== "streaming" && (
        <div className="assistant-answer-actions">
          {!!answer && <button type="button" onClick={() => void copy()} title="复制 Markdown">
            <Glyph icon={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}
          </button>}
          {target && !change && !target.translated && (
            <>
              <button type="button" onClick={() => setAction("insert")}>
                <Glyph icon="insert" size={14} />{target.scope === "document" ? "插入文末" :
                  target.scope === "selection" ? "插入下方" : "插入光标处"}
              </button>
              {target.scope !== "none" && target.text && (
                <button type="button" onClick={() => setAction("replace")}>
                  <Glyph icon="edit" size={14} />{target.scope === "selection" ? "替换选区" : "替换全文"}
                </button>
              )}
            </>
          )}
          {(status === "failed" || status === "stopped") && (
            <button type="button" onClick={onRetry}><Glyph icon="retry" size={14} />重新编辑</button>
          )}
        </div>
      )}
    </article>
  );
}
