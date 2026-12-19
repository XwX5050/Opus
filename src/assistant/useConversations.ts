import { useEffect, useRef, useState } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import { contextName, makePrompt, type Context, type Intent, type Reference, type Scope } from "./content";
import { assistantError, type ModelChoice, type Provider } from "./types";

export interface Turn {
  id: number;
  question: string;
  modelName: string;
  answer: string;
  intent: Intent;
  label: string;
  status: "streaming" | "done" | "failed" | "stopped" | "applied";
  error?: string;
  // Only the latest turn holds an editor revision. Archive text, never
  // a chain of historical CodeMirror documents or copies of attachments.
  context?: Context;
}

export interface Chat {
  id: number;
  tab: string;
  provider: Provider;
  turns: Turn[];
}

export interface Draft {
  text: string;
  scope: Scope;
  intent: Intent;
  references: Reference[];
}

export const blank: Draft = { text: "", scope: "auto", intent: "chat", references: [] };
const done = (turn: Turn) => turn.status === "done" || turn.status === "applied";

export function useConversations(port: DocumentPort, tabIds: string) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const runs = useRef(new Map<number, { tab: string; abort: AbortController }>());
  const seq = useRef(0);

  useEffect(() => () => {
    for (const run of runs.current.values()) run.abort.abort();
    runs.current.clear();
  }, []);

  useEffect(() => {
    const open = new Set(["welcome", ...tabIds.split("\n")]);
    for (const [id, run] of runs.current) {
      if (!open.has(run.tab)) {
        run.abort.abort();
        runs.current.delete(id);
      }
    }
    setChats(prev => prev.filter(chat => open.has(chat.tab)));
    setDrafts(prev => new Map([...prev].filter(([tab]) => open.has(tab))));
  }, [tabIds]);

  const updateDraft = (tab: string, change: Partial<Draft>) => {
    setDrafts(prev => new Map(prev).set(tab, { ...(prev.get(tab) ?? blank), ...change }));
  };

  const patch = (id: number, turnId: number, change: Partial<Turn>) => {
    setChats(prev => prev.map(chat => chat.id !== id ? chat : {
      ...chat,
      turns: chat.turns.map(t => t.id === turnId ? { ...t, ...change } : t),
    }));
  };

  const select = (chat: Chat) => setChats(prev => {
    const found = prev.find(c => c.id === chat.id);
    return found ? [found, ...prev.filter(c => c.id !== chat.id)] : prev;
  });

  const fresh = (tab: string, provider: Provider) => {
    const next: Chat = { tab, provider, turns: [], id: ++seq.current };
    setChats(prev => [next, ...prev.filter(c => c.tab !== tab || c.provider !== provider || c.turns.length > 0)]);
    updateDraft(tab, blank);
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
    setChats(prev => prev.filter(c => c.id !== chat.id));
  };

  const send = (
    tab: string, provider: Provider, current: Chat | undefined, draft: Draft, context: Context,
    modelName: string, selection?: ModelChoice,
  ) => {
    if (current && runs.current.has(current.id)) return;
    const question = draft.text.trim();
    if (!question) return;
    const prior = current?.turns ?? [];
    const prompt = makePrompt(question, draft.intent, context, draft.references, prior.filter(done));
    const id = current?.id ?? ++seq.current;
    const turn: Turn = {
      id: ++seq.current, status: "streaming", question, modelName, intent: draft.intent, context, answer: "",
      label: [contextName(context.scope, context.translated), ...draft.references.map(file => file.name)].join(" · "),
    };
    const turns = [...prior.slice(-29).map(t => t.context ? { ...t, context: undefined } : t), turn];
    const abort = new AbortController();
    runs.current.set(id, { tab, abort });
    setChats(prev => {
      let count = 1;
      const remaining = prev.filter(c => c.id !== id && (c.tab !== tab || c.provider !== provider ||
        c.turns.at(-1)?.status === "streaming" || ++count <= 8));
      return [{ tab, id, provider, turns }, ...remaining];
    });
    updateDraft(tab, {
      text: "", references: [], intent: "chat",
      scope: draft.scope === "selection" ? "auto" : draft.scope,
    });

    // Batched deltas are for display only. A final validated string owns
    // history and the prospective edit, even if IPC reorders the last chunk.
    let partial = "";
    let frame: number | undefined;
    const { signal } = abort;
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
        const answer = await port.runAssistant({ prompt, provider, ...selection, signal, onDelta });
        if (!answer.trim()) throw "empty";
        if (!signal.aborted) patch(id, turn.id, { status: "done", answer });
      } catch (error) {
        if (!signal.aborted) patch(id, turn.id, {
          status: "failed", error: assistantError(error), answer: "", context: undefined,
        });
      } finally {
        if (frame !== undefined) cancelAnimationFrame(frame);
        if (runs.current.get(id)?.abort === abort) runs.current.delete(id);
      }
    })();
  };

  return { chats, drafts, updateDraft, send, select, fresh, stop, remove, patch };
}
