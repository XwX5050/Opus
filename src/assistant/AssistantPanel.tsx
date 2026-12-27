import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { observeSelection } from "../editor/selectionUpdates";
import Answer from "./Answer";
import Glyph, { type GlyphName } from "./AssistantGlyph";
import Composer from "./Composer";
import { applyChange, captureContext, captureTableQuote, makeReferencePrompt, PromptError, selectionPreview, type Context, type Reference, type TableQuote } from "./content";
import { referenceReader, type Sources } from "./References";
import { useReferenceIndex } from "./referenceIndex";
import { assistantTitle, type AssistantPreferences, type ModelChoice } from "./types";
import { useModels } from "./useModels";
import { blank, latestModelTurn, useConversations, type Draft, type Turn } from "./useConversations";
import "./assistant.css";

const pageSize = 30;

interface Props extends Sources {
  title: string;
  tabIds: string;
  visible: boolean;
  resizing?: boolean;
  editable: boolean;
  translated: boolean;
  blocked: boolean;
  focusRequest: AbortSignal;
  tableQuote?: TableQuote;
  preferences: AssistantPreferences;
  standalone: boolean;
  editor: EditorView | null;
  onChoice: (choice: ModelChoice) => void;
}

interface Starter {
  icon: GlyphName; label: string; text: string;
}

function suggestions(selected: boolean, edit: boolean, hasText: boolean): Starter[] {
  if (!hasText) return [
    { icon: "summary", label: "列一个写作提纲", text: "请帮我列一份 Markdown 提纲，主题是" },
    { icon: "edit", label: "从想法写出开头", text: "把下面的想法写成一段简短、自然的开头：" },
    { icon: "attach", label: "对比几篇笔记", text: "请对比引用的笔记，找出共识和分歧。 @" },
  ];
  const subject = selected ? "选区" : "全文";
  return [
    { icon: "summary", label: "总结" + subject, text: "请用三句话概括" + subject + "的核心观点。" },
    ...(edit ? [{
      icon: "edit" as const, label: "润色" + subject,
      text: `请直接润色${subject}，保持原意和语气，删去重复的表达，让行文更自然。`,
    }] : []),
    selected
      ? { icon: "explain", label: "解释这段话", text: "请用通俗的话解释选中内容，并举一个例子。" }
      : { icon: "explain", label: "检查文章逻辑", text: "请指出论证中缺少依据、前后矛盾或衔接生硬的地方，并给出建议。" },
  ];
}

export default function AssistantPanel(props: Props) {
  const {
    visible, tabId, tabIds, port, preferences, standalone, editor, title, translated, blocked, editable,
    focusRequest, onChoice,
  } = props;
  const { provider } = preferences;
  const models = useModels(port, visible && !blocked, preferences, onChoice);
  const index = useReferenceIndex(port, props.workspace, visible);
  const book = useConversations(port, tabIds, props.workspace, provider, props.documents);
  const [history, setHistory] = useState(false);
  const [page, setPage] = useState<{ chatId: string; limit: number; bottom: number }>();
  const [message, setMessage] = useState("");
  const [selection, setSelection] = useState<string | null>(null);
  const [cellContext, setCellContext] = useState<Context | null>(null);
  const hasSelection = selection !== null;
  const field = useRef<HTMLElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const pendingStart = useRef<number | undefined>(undefined);
  const follow = useRef(true);
  const pinnedTop = useRef<number | undefined>(undefined);
  const pinToEnd = (el: HTMLElement) => {
    el.scrollTop = el.scrollHeight;
    pinnedTop.current = el.scrollTop;
  };
  const conversations = book.chats.filter(chat => chat.provider === provider);
  const chat = conversations[0];
  const draft = book.drafts.get(tabId) ?? blank;
  const last = chat?.turns.at(-1);
  const busy = last?.status === "streaming";
  // Continuing a reference-only conversation must not start sharing the
  // active document just because the previous message cleared its chips.
  const detached = draft.references.length > 0 || last?.scope === "none";
  const scope = standalone ? "none" : draft.scope !== "auto" ? draft.scope
    : hasSelection ? "selection" : detached ? "none" : "document";
  const chatId = chat?.id;
  const limit = page && page.chatId === chatId ? page.limit : pageSize;
  const documentPath = () => standalone ? null : props.documents().find(doc => doc.id === tabId)?.path;
  const currentPath = documentPath();
  const unavailable = !book.ready || blocked || (!standalone && !editor) || currentPath === undefined;
  const sameSource = (turn: Turn, path: string | null | undefined) =>
    turn.target?.tab === tabId && turn.target.path === path;

  useLayoutEffect(() => {
    if (!editor || !visible) {
      setCellContext(null);
      setSelection(null);
      return;
    }
    const update = () => {
      setCellContext(null);
      const { doc, selection: { main } } = editor.state;
      setSelection(main.empty ? null : selectionPreview(doc, main.from, main.to));
    };
    if (props.tableQuote?.source === editor.state.doc) {
      const context = captureTableQuote(props.tableQuote, title, translated);
      setCellContext(context);
      setSelection(selectionPreview(context.doc, context.from, context.to));
    } else update();
    return observeSelection(editor, update);
  }, [editor, visible, translated, props.tableQuote, title]);

  useLayoutEffect(() => {
    setMessage("");
    setHistory(false);
  }, [tabId, provider, visible, focusRequest]);

  // Opening from a selection is an explicit request to narrow the scope,
  // even if this draft was previously set to include the whole document.
  useLayoutEffect(() => {
    if (visible && editor && (props.tableQuote || (!focusRequest.aborted && !editor.state.selection.main.empty))) {
      book.updateDraft(tabId, { scope: "selection" });
    }
  }, [focusRequest]);

  useEffect(() => {
    if (visible && book.ready && !blocked && !focusRequest.aborted) field.current?.focus({ preventScroll: true });
  }, [visible, focusRequest, book.ready]);

  useLayoutEffect(() => {
    const el = feed.current;
    if (!el || history) return;
    follow.current = true;
    pinToEnd(el);
    // WebKit otherwise leaves the last lines behind the expanding composer.
    // Keep the reader's position when they have scrolled up.
    const repin = () => { if (follow.current) pinToEnd(el); };
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(repin) : null;
    resize?.observe(el);
    if (el.lastElementChild) resize?.observe(el.lastElementChild);
    // WebKit can clamp scrollTop while KaTeX replaces a placeholder.
    // Repin the batch before that scroll event looks like a manual scroll.
    let queued = false;
    const mathReady = () => {
      if (queued || !follow.current) return;
      queued = true;
      queueMicrotask(() => {
        if (queued) repin();
        queued = false;
      });
    };
    el.addEventListener("opus-math-ready", mathReady);
    return () => {
      queued = false;
      resize?.disconnect();
      el.removeEventListener("opus-math-ready", mathReady);
    };
  }, [chatId, history, visible, last?.id]);

  useLayoutEffect(() => {
    const el = feed.current;
    const finished = last?.status === "done" && pendingStart.current === last.id;
    pendingStart.current = el && last?.status === "streaming" ? last.id : undefined;
    if (!el) return;
    // Scroll only the chat, once per successful visible turn. The browser
    // clamps short replies to the bottom so the question stays in view.
    const answer = finished && el.lastElementChild?.querySelector(".assistant-markdown, .assistant-review");
    if (answer) {
      const inset = parseFloat(getComputedStyle(el).paddingTop) || 0;
      el.scrollTop += answer.getBoundingClientRect().top - el.getBoundingClientRect().top - inset;
      pinnedTop.current = el.scrollTop;
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    } else if (follow.current) pinToEnd(el);
  }, [history, visible, chatId, last?.id, last?.status, last?.answer]);

  useLayoutEffect(() => {
    const el = feed.current;
    if (!el || !props.resizing || history) return;
    // Measure once before the first width change. Let the browser skip
    // distant replies and their table observers while preserving scroll range.
    const viewport = el.getBoundingClientRect();
    const turns = Array.from(el.querySelectorAll<HTMLElement>(".assistant-turn"),
      turn => ({ turn, rect: turn.getBoundingClientRect() }));
    const distant = turns.filter(({ rect }) => rect.bottom < viewport.top || rect.top > viewport.bottom);
    if (!distant.length) return;
    const anchor = turns.find(({ rect }) => rect.bottom >= viewport.top)?.turn;
    for (const { turn, rect } of distant) {
      turn.style.containIntrinsicBlockSize = rect.height + "px";
      turn.style.contentVisibility = "auto";
    }
    return () => {
      // Rewrapping earlier messages changes the visible turn's offset.
      const top = !follow.current && anchor ? anchor.getBoundingClientRect().top : null;
      for (const { turn } of distant) {
        turn.style.removeProperty("content-visibility");
        turn.style.removeProperty("contain-intrinsic-block-size");
      }
      if (follow.current) pinToEnd(el);
      else if (anchor && top !== null) el.scrollTop += anchor.getBoundingClientRect().top - top;
    };
  }, [props.resizing, chatId, history, visible]);

  useLayoutEffect(() => {
    setPage(undefined);
  }, [chatId, history, visible]);

  // Prepending older replies must leave the previously visible text in place.
  useLayoutEffect(() => {
    const el = feed.current;
    if (el && page && page.chatId === chatId) el.scrollTop = el.scrollHeight - page.bottom;
  }, [page]);

  if (!visible) return null;

  const change = (delta: Partial<Draft>) => {
    // Another tab or provider can change the last turn while this draft waits.
    const pin = draft.scope === "auto" && scope !== "document" && !!delta.text;
    book.updateDraft(tabId, pin ? { scope, ...delta } : delta);
    setMessage("");
  };
  const prepare = (text: string) => {
    change({ text, skills: [] });
    field.current?.focus();
  };
  const draftEmpty = !draft.text && !draft.skills.length && !draft.references.length;
  const retry = (turn: Turn) => {
    if (!draftEmpty || unavailable || !sameSource(turn, documentPath())) return;
    // Honor both the original restriction and any narrower choice made since.
    const retryScope = scope === "none" || turn.scope === "none" ? "none"
      : scope === "selection" || turn.scope === "selection" ? "selection" : draft.scope;
    change({ ...blank, text: turn.question, skills: turn.skills ?? [], scope: retryScope });
    field.current?.focus();
  };
  const capture = () => {
    if (scope === "selection" && cellContext) {
      if (!editor || props.tableQuote?.source !== editor.state.doc) throw new PromptError("表格已变化，请重新选择文字。");
      return cellContext;
    }
    return captureContext(editor?.state ?? EditorState.create(), scope, title, translated, editable && !!editor);
  };
  const fits = (file: Reference) => {
    try {
      // The CLI receives requested pages in subsequent messages.
      makeReferencePrompt([file], []);
      return true;
    } catch (error) {
      if (error instanceof PromptError) return false;
      throw error;
    }
  };
  const send = () => {
    if (unavailable || book.saveFailed || busy || models.loading || editor?.compositionStarted || currentPath !== documentPath()) return;
    try {
      pendingStart.current = book.send(tabId, provider, chat, draft, capture(), models,
        referenceReader(props, draft.references), currentPath);
      follow.current = true;
      setMessage("");
      field.current?.focus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "请检查本次发送的内容。");
    }
  };
  return (
    <section className="assistant-panel" aria-label={assistantTitle}
      onContextMenu={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key === "Escape" && history) { event.preventDefault(); setHistory(false); }
      }}>
      <header className="assistant-toolbar">
        <h2>{assistantTitle}</h2>
        <button type="button" className="icon-button" aria-label="最近对话" title="最近对话"
          aria-pressed={history} onClick={() => setHistory(!history)}>
          <Glyph icon="history" size={18} />
        </button>
        <button type="button" className="icon-button" aria-label="新对话" title="新对话" disabled={!book.ready}
          onClick={() => { setHistory(false); book.fresh(tabId, provider); setMessage(""); field.current?.focus(); }}>
          <Glyph icon="add" size={20} />
        </button>
      </header>

      {(book.loadFailed || book.saveFailed) && (
        <div role="alert" className="assistant-problem">
          {book.loadFailed ? "无法读取本机对话记录，已暂停发送以保护原对话。" : "本机对话记录未保存，已暂停发送。请重试后再退出。"}
          <button type="button" onClick={book.retryHistory}>重试</button>
        </div>
      )}
      {book.releaseFailed && <div role="alert" className="assistant-problem">未能移除本机的会话关联。</div>}
      {history ? (
        <div className="assistant-history">
          <h3>最近对话</h3>
          <p>同一 Agent 的对话可跨文档继续，重启后也可恢复。删除仅清除 Opus 在本机保存的记录。</p>
          {!conversations.some(c => c.turns.length) && <p>还没有对话</p>}
          {conversations.filter(c => c.turns.length > 0).map(c => (
            <div key={c.id}>
              <button type="button" aria-current={c.id === chatId || undefined}
                onClick={() => { book.select(c); setHistory(false); }}>
                <span>{c.turns[0].question}</span>
                <small>{c.turns.at(-1)?.modelName} · {c.turns.at(-1)?.status === "streaming" ? "生成中" : `${c.turns.length} 轮`}</small>
              </button>
              <button className="icon-button" aria-label="删除对话" title="删除对话" onClick={() => book.remove(c)}>
                <Glyph icon="remove" />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="assistant-feed" ref={feed}
            onScroll={event => {
              const el = event.currentTarget;
              // An automatic scroll can arrive after the composer grew but
              // before ResizeObserver had a chance to pin the new bottom.
              if (el.scrollTop === pinnedTop.current) return;
              pinnedTop.current = undefined;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
            }}>
            {chat && chat.turns.length > limit && (
              <div className="assistant-answer-actions">
                <button type="button" onClick={() => {
                  const el = feed.current!;
                  follow.current = false;
                  setPage({ chatId: chat.id, limit: limit + pageSize, bottom: el.scrollHeight - el.scrollTop });
                }}>查看更早的消息</button>
              </div>
            )}
            {(!chat || !last) ? (
              <div className="assistant-start">
                <h3>{scope === "none" || !editor?.state.doc.length ? "从一个想法开始" :
                  scope === "selection" ? "聊聊这段文字" : "一起读这篇笔记"}</h3>
                {suggestions(scope === "selection", editable && !cellContext, scope !== "none" && !!editor?.state.doc.length)
                  .map(item => <button key={item.label} type="button"
                    // Blurring the composer would recenter the starters before click.
                    onMouseDown={event => event.preventDefault()} onClick={() => prepare(item.text)}>
                    <Glyph icon={item.icon} /><span>{item.label}</span><Glyph icon="arrow" size={14} />
                  </button>)}
              </div>
            ) : chat.turns.slice(-limit).map(turn => (
              <Answer key={turn.id} turn={turn} editor={editor}
                editable={editable && !translated && !unavailable && sameSource(turn, currentPath)}
                onError={setMessage}
                onRetry={draftEmpty && !unavailable && sameSource(turn, currentPath) ? () => retry(turn) : undefined}
                onReview={review => book.patch(chat.id, turn.id, { review })}
                onApply={edit => {
                  if (!editable || translated || unavailable || !editor ||
                      !sameSource(turn, documentPath()) || !applyChange(editor, edit)) {
                    setMessage("原文已变化或正在输入，请确认后重试。");
                    return;
                  }
                  setMessage("");
                  book.patch(chat.id, turn.id, { status: "applied", context: undefined, target: undefined, review: undefined });
                }}
              />
            ))}
          </div>
          {models.failed === "switch" && (
            <div role="alert" className="assistant-problem">未能切换模型，已保留原来的选择。</div>
          )}
          {message && <div role="alert" className="assistant-problem">{message}</div>}
          <Composer key={tabId} source={props} provider={provider} draft={draft} change={change} field={field} fits={fits}
            modelTurn={models.loading ? undefined : latestModelTurn(chat, models.choice?.model)}
            index={index} scope={scope}
            models={models} standalone={standalone} selection={selection}
            translated={translated} busy={busy} blocked={unavailable || book.saveFailed}
            onSend={send} onStop={() => chat && book.stop(chat)}
            onError={setMessage} onEscape={() => editor?.focus()} />
        </>
      )}
    </section>
  );
}
