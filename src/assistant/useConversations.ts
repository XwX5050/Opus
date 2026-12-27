import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import { PromptError, referenceLabel, selectionPreview, type Context, type ReferenceLink, type Scope } from "./content";
import { completed, conversationId, useChatHistory } from "./chatHistory";
import { parseReply, type ReviewAction } from "./reply";
import { prepareTurn, runReferenceTurn } from "./referenceTurn";
import { withoutSkills, type SkillTag, type SkillText } from "./skills";
import { assistantError, contextUsage, type AssistantRequest, type ContextUsage, type ModelChoice, type Provider } from "./types";

export interface Turn {
  id: number;
  question: string;
  skills?: readonly SkillTag[];
  modelName: string;
  modelId?: string;
  usage?: ContextUsage;
  previousUsage?: ContextUsage;
  restored?: boolean;
  target?: { tab: string; path: string | null };
  answer: string;
  review?: ReviewAction;
  scope: Context["scope"];
  caption?: string;
  status: "streaming" | "done" | "failed" | "stopped" | "applied";
  error?: string;
  // Only the latest turn holds an editor revision. Archive text, never
  // a chain of historical CodeMirror documents or copies of attachments.
  context?: Context;
}

export interface Chat {
  id: string;
  provider: Provider;
  turns: Turn[];
}

export interface Draft extends SkillText {
  scope: Scope;
  references: ReferenceLink[];
}

export const blank: Draft = { text: "", skills: [], scope: "auto", references: [] };

export function latestModelTurn(chat: Chat | undefined, model: string | undefined) {
  if (!chat) return;
  for (let i = chat.turns.length - 1; i >= 0; i--) {
    const turn = chat.turns[i];
    if (turn.modelId === model && (turn.status === "streaming" || completed(turn))) return turn;
  }
}

export function useConversations(
  port: DocumentPort, tabIds: string, workspace: string | null, provider: Provider,
  documents?: () => readonly { id: string; path: string | null }[],
) {
  const history = useChatHistory(port);
  const { chats, setChats, seq } = history;
  const [releaseFailed, setReleaseFailed] = useState(false);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const runs = useRef(new Map<string, { abort: AbortController; root?: string | null }>());
  const previousRoot = useRef(workspace);
  const activeProvider = useRef(provider);
  const selectionVersion = useRef(0);

  // A draft may outlive its active chat when the user is in another tab.
  // Keep their text, but do not silently move references or selected skills.
  const changeConversation = (clear?: string) => {
    selectionVersion.current++;
    setDrafts(previous => {
      const next = new Map(previous);
      for (const [tab, draft] of previous) {
        if (draft.references.length || draft.skills.length) {
          next.set(tab, { ...blank, text: withoutSkills(draft), scope: "none" });
        }
      }
      if (clear !== undefined) next.set(clear, blank);
      return next;
    });
  };

  // A draft is shared across agents, but skill IDs are provider-specific.
  useLayoutEffect(() => {
    if (activeProvider.current === provider) return;
    activeProvider.current = provider;
    selectionVersion.current++;
    setDrafts(prev => new Map([...prev].map(([tab, draft]) => [tab, draft.skills.length
      ? { ...draft, text: withoutSkills(draft), skills: [] } : draft])));
  }, [provider]);

  // A relative path from the previous folder must never resolve in a newly
  // opened workspace, even for inactive tabs and already running requests.
  useLayoutEffect(() => {
    if (previousRoot.current === workspace) return;
    previousRoot.current = workspace;
    const stopped = new Set<string>();
    for (const [id, run] of runs.current) {
      if (run.root === undefined || run.root === workspace) continue;
      run.abort.abort();
      runs.current.delete(id);
      stopped.add(id);
    }
    if (stopped.size) setChats(prev => prev.map(chat => !stopped.has(chat.id) ? chat : {
      ...chat, turns: chat.turns.map(t => t.status === "streaming" ? { ...t, status: "stopped", context: undefined } : t),
    }));
    setDrafts(prev => new Map([...prev].map(([tab, draft]) => [tab, draft.references.length
      ? { ...draft, references: [], scope: draft.scope === "auto" ? "none" : draft.scope } : draft])));
  }, [workspace]);

  useEffect(() => () => {
    for (const run of runs.current.values()) run.abort.abort();
    runs.current.clear();
  }, []);

  useLayoutEffect(() => {
    const open = new Set(["welcome", ...tabIds.split("\n")]);
    // Chat follows the provider, but an edit can never follow the user
    // to another tab, even one containing an identical document.
    setChats(prev => prev.map(chat => {
      const last = chat.turns.at(-1);
      if (!last?.target || open.has(last.target.tab)) return chat;
      return { ...chat, turns: [...chat.turns.slice(0, -1), {
        ...last, context: undefined, target: undefined, review: undefined,
      }] };
    }));
    setDrafts(prev => new Map([...prev].filter(([tab]) => open.has(tab))));
  }, [tabIds]);

  const updateDraft = (tab: string, change: Partial<Draft>) => {
    setDrafts(prev => new Map(prev).set(tab, { ...(prev.get(tab) ?? blank), ...change }));
  };

  const patch = (id: string, turnId: number, change: Partial<Turn>) => {
    setChats(prev => prev.map(chat => chat.id !== id ? chat : {
      ...chat,
      turns: chat.turns.map(t => t.id === turnId
        ? { ...t, ...change, ...(change.review && !t.context && { review: undefined }) } : t),
    }));
  };

  const select = (chat: Chat) => {
    if (chats.find(c => c.provider === chat.provider)?.id === chat.id) return;
    changeConversation();
    setChats(prev => {
      const found = prev.find(c => c.id === chat.id);
      return found ? [found, ...prev.filter(c => c.id !== chat.id)] : prev;
    });
  };

  const fresh = (tab: string, provider: Provider) => {
    if (!history.ready) return;
    const next: Chat = { provider, turns: [], id: conversationId() };
    setChats(prev => [next, ...prev.filter(c => c.provider !== provider || c.turns.length > 0)]);
    changeConversation(tab);
  };

  const stop = (chat: Chat) => {
    const last = chat.turns.at(-1);
    if (!last || last.status !== "streaming") return;
    runs.current.get(chat.id)?.abort.abort();
    runs.current.delete(chat.id);
    patch(chat.id, last.id, { status: "stopped", context: undefined });
  };

  const remove = (chat: Chat) => {
    stop(chat);
    if (chats.find(c => c.provider === chat.provider)?.id === chat.id) changeConversation();
    void port.releaseAssistant(chat.id).catch(() => setReleaseFailed(true));
    setChats(prev => prev.filter(c => c.id !== chat.id));
  };

  const send = (
    tab: string, provider: Provider, current: Chat | undefined, draft: Draft, context: Context,
    { label: modelName, choice, fast }: { label: string; choice?: ModelChoice; fast?: boolean },
    read: (path: string) => Promise<string>, path: string | null = null,
  ) => {
    if (!history.ready || history.saveFailed || (current && (current.provider !== provider || runs.current.has(current.id)))) return;
    const version = selectionVersion.current;
    const question = draft.text.trim();
    if (!question) return;
    if (draft.skills.some(tag => tag.provider !== provider)) throw new PromptError("请重新选择当前 Agent 的技能。");
    const skillIds = draft.skills.map(tag => tag.id);
    const leading = draft.text.length - draft.text.trimStart().length;
    const prior = current?.turns ?? [];
    if (draft.references.length && !workspace) throw new PromptError("请重新选择工作区中的笔记。");
    const input = prepareTurn({ question, context, files: draft.references });
    const id = current?.id ?? conversationId();
    const previous = latestModelTurn(current, choice?.model);
    // Snapshot the short quote at send time so it survives later selection
    // changes and the release of this turn's editor revision.
    const sources = draft.references.map(referenceLabel);
    if (context.scope === "selection") sources.unshift(selectionPreview(context.doc, context.from, context.to));
    const turn: Turn = {
      id: ++seq.current, status: "streaming", question, modelName, modelId: choice?.model,
      ...(skillIds.length && { skills: draft.skills.map(tag => ({ ...tag, from: tag.from - leading })) }),
      scope: context.scope, context, target: { tab, path }, answer: "",
      previousUsage: previous?.usage ?? previous?.previousUsage,
      caption: sources.length ? sources.join(" · ") : undefined,
    };
    const turns = prior.slice();
    const last = turns.at(-1);
    if (last?.context || last?.target) {
      turns[turns.length - 1] = { ...last, context: undefined, target: undefined, review: undefined };
    }
    turns.push(turn);
    const abort = new AbortController();
    runs.current.set(id, { abort, root: draft.references.length ? workspace : undefined });
    setChats(prev => [{ id, provider, turns }, ...prev.filter(c => c.id !== id)]);
    const cleared: Draft = {
      text: "", references: [], skills: [],
      scope: draft.scope === "selection" ? "auto" : draft.scope,
    };
    setDrafts(prev => new Map(prev).set(tab, cleared));

    // Batched deltas are for display only. A final validated string owns
    // history and the prospective edit, even if IPC reorders the last chunk.
    let partial = "";
    let frame: number | undefined;
    const { signal } = abort;
    let lastUsage = turn.previousUsage;
    const run = async (request: AssistantRequest) => {
      let active = true;
      try {
        return await port.runAssistant({
          ...request,
          onRestored() {
            if (active && !signal.aborted) patch(id, turn.id, { restored: true });
          },
          onUsage(value) {
            if (!active || signal.aborted || runs.current.get(id)?.abort !== abort) return;
            const usage = contextUsage(value);
            if (usage) {
              const previousUsage = !usage.contextWindow && lastUsage?.contextWindow ? lastUsage : undefined;
              lastUsage = previousUsage ?? usage;
              patch(id, turn.id, { usage, previousUsage });
            }
          },
        });
      } finally {
        active = false;
      }
    };
    const onDelta = (text: string) => {
      if (signal.aborted || runs.current.get(id)?.abort !== abort) return;
      partial += text;
      if (frame === undefined) frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!signal.aborted) patch(id, turn.id, { answer: partial });
      });
    };
    void (async () => {
      try {
        const answer = await runReferenceTurn(input, {
          ...(skillIds.length && { skillIds }),
          conversationId: id, provider, ...choice, ...(fast !== undefined && { fast }), signal, onDelta,
        }, run, read, () => {
          if (frame !== undefined) cancelAnimationFrame(frame);
          frame = undefined;
          partial = "";
          patch(id, turn.id, { answer: "", usage: undefined, previousUsage: lastUsage });
        });
        if (!signal.aborted) patch(id, turn.id, { status: "done", ...parseReply(answer, context) });
      } catch (error) {
        if (signal.aborted) return;
        patch(id, turn.id, {
          status: "failed", error: error instanceof PromptError ? error.message : assistantError(error),
          answer: "", context: undefined,
        });
        // Let the user revise a failed attachment. A newer draft wins.
        const referenceFailure = draft.references.length && (error instanceof PromptError ||
          error === "referenceRead" || error === "referenceRequest" || error === "contextTooLong");
        if (activeProvider.current === provider && version === selectionVersion.current &&
            (skillIds.length || referenceFailure || error === "storage") &&
            (tab === "welcome" || !documents || documents().find(doc => doc.id === tab)?.path === path)) {
          // Retry only in the original tab and never widen a selection or
          // detached request when its source changes during generation.
          const retry = { ...draft, scope: context.scope };
          setDrafts(prev => prev.get(tab) === cleared ? new Map(prev).set(tab, retry) : prev);
        }
      } finally {
        if (frame !== undefined) cancelAnimationFrame(frame);
        if (runs.current.get(id)?.abort === abort) runs.current.delete(id);
      }
    })();
    return turn.id;
  };

  return {
    chats, drafts, updateDraft, send, select, fresh, stop, remove, patch, releaseFailed,
    ready: history.ready, loadFailed: history.loadFailed, saveFailed: history.saveFailed, retryHistory: history.retryHistory,
  };
}
