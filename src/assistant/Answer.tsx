import { useMemo, useRef, useState, type ReactNode } from "react";
import type { EditorView } from "@codemirror/view";
import AnswerMarkdown from "./AnswerMarkdown";
import Glyph from "./AssistantGlyph";
import { compareText, proposal, type Change } from "./content";
import type { Turn } from "./useConversations";
import { skillEnd, skillLabelClass } from "./skills";
import { reviewLabel, type ReviewAction } from "./reply";

function questionText({ question, skills }: Turn) {
  if (!skills?.length) return question;
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const tag of skills) {
    parts.push(question.slice(offset, tag.from));
    parts.push(<span key={tag.id} className={`assistant-skill-chip ${skillLabelClass(tag.name)}`}>
      <span>{tag.name}</span>
    </span>);
    offset = skillEnd(tag);
  }
  parts.push(question.slice(offset));
  return parts;
}

const waitingPhrases = ["Thinking…", "Pondering…", "Considering…", "Reflecting…", "Musing…", "Reasoning…"];

function Thinking({ turnId }: { turnId: number }) {
  const [index, setIndex] = useState(() => (turnId - 1) % waitingPhrases.length);
  const sweeps = useRef(0);
  // Change wording between sweeps, when every letter is the same shade.
  // With reduced motion there are no iterations and no timer to disable.
  return (
    <div role="status" aria-label="Thinking" lang="en" className="assistant-thinking"
      onAnimationIteration={event => {
        if (event.animationName !== "assistant-shimmer") return;
        if (++sweeps.current % 2 === 0) setIndex(i => (i + 1) % waitingPhrases.length);
      }}>
      <span aria-hidden="true">{waitingPhrases[index]}</span>
    </div>
  );
}

function Review({ change, current, label, onApply, onDismiss }: {
  label: string;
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
      <div className="assistant-review-label">{label} · 预览</div>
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
  onReview: (action?: ReviewAction) => void;
  onRetry?: () => void;
  onError: (message: string) => void;
}

export default function Answer({ turn, editor, editable, onApply, onReview, onRetry, onError }: Props) {
  const [copied, setCopied] = useState(false);
  const action = turn.review;
  const { status, answer, context, caption } = turn;
  const target = editable && context?.editable && status === "done" ? context : undefined;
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

  let response: ReactNode;
  if (status === "streaming" && !/\S/.test(answer)) {
    response = <Thinking turnId={turn.id} />;
  } else if (status === "failed") {
    response = <p className="assistant-problem" role="alert">{turn.error}</p>;
  } else if (status === "streaming" || status === "stopped") {
    response = answer && <div className="assistant-partial">{answer}</div>;
  } else if (change && action) {
    response = <Review label={reviewLabel(turn.scope, action)} change={change} current={!!editor && editor.state.doc.eq(change.doc)}
      onApply={() => onApply(change)} onDismiss={() => onReview()} />;
  } else {
    response = <AnswerMarkdown text={answer} />;
  }

  return (
    <article className="assistant-turn">
      <div className="assistant-question">{questionText(turn)}</div>
      {caption && <small className="assistant-question-caption" title={caption}>{caption}</small>}
      {turn.restored && (status === "done" || status === "applied") && <small className="assistant-recovery" role="status">
        已用本机问答恢复上下文，先前的附件原文需重新引用。
      </small>}
      {response}
      {status !== "streaming" && (
        <div className="assistant-answer-actions">
          {status === "stopped" && <span role="status">已停止</span>}
          {status === "applied" && <span role="status">已应用</span>}
          {!!answer && <button type="button" onClick={() => void copy()} title="复制 Markdown">
            <Glyph icon={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}
          </button>}
          {target && !change && !target.translated && (
            <>
              <button type="button" onClick={() => onReview("insert")}>
                <Glyph icon="insert" size={14} />{reviewLabel(target.scope, "insert")}
              </button>
              {target.scope !== "none" && target.text && (
                <button type="button" onClick={() => onReview("replace")}>
                  <Glyph icon="edit" size={14} />{reviewLabel(target.scope, "replace")}
                </button>
              )}
            </>
          )}
          {onRetry && (status === "failed" || status === "stopped") && (
            <button type="button" onClick={onRetry}><Glyph icon="retry" size={14} />重新编辑</button>
          )}
        </div>
      )}
    </article>
  );
}
