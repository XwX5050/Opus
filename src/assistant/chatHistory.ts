import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import type { Chat, Turn } from "./useConversations";
import { contextUsage, providers, type SavedChat, type SavedTurn } from "./types";

export function conversationId() {
  // Do not reuse a counter after restarting the webview or the app.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export const completed = (turn: Turn): turn is Turn & { status: SavedTurn["status"] } =>
  turn.status === "done" || turn.status === "applied";

// A restored message is display-only. Do not serialize CodeMirror state,
// target paths, previews of unapplied operations, skills or partial replies.
function displayTurn(turn: SavedTurn): SavedTurn {
  const { question, answer, modelName, modelId, caption, status, scope, usage, previousUsage } = turn;
  return {
    question, answer, modelName, modelId, caption, status, scope,
    usage: contextUsage(usage), previousUsage: contextUsage(previousUsage),
  };
}

function validUsage(raw: SavedTurn["usage"], parsed: SavedTurn["usage"]) {
  return raw === undefined || (parsed !== undefined && parsed.contextWindow === raw.contextWindow);
}

function restoreTurn(turn: SavedTurn): SavedTurn {
  const item = displayTurn(turn);
  const { question, answer, status, scope, modelName, modelId, caption } = item;
  if (typeof question !== "string" || !question.trim() || typeof answer !== "string" || !answer.trim() ||
      typeof modelName !== "string" || !modelName.trim() || (modelId !== undefined && typeof modelId !== "string") ||
      (caption !== undefined && typeof caption !== "string") ||
      (status !== "done" && status !== "applied") || !["none", "selection", "document"].includes(scope) ||
      !validUsage(turn.usage, item.usage) || !validUsage(turn.previousUsage, item.previousUsage)) {
    throw new Error("Invalid assistant turn");
  }
  return item;
}

interface Snapshot {
  chat: SavedChat;
  // Exclusive end of the committed prefix in the live (unfiltered) array.
  end: number;
  lastId?: number;
}

function restore(records: SavedChat[], nextId: () => number) {
  const snapshots = new Map<string, Snapshot>();
  const chats = records.map(({ id, provider, turns }) => {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,96}$/.test(id) || snapshots.has(id) ||
        !providers.includes(provider) || !Array.isArray(turns)) {
      throw new Error("Invalid assistant chat");
    }
    const messages = turns.map(restoreTurn);
    const live = messages.map(turn => ({ ...turn, id: nextId() }));
    snapshots.set(id, { chat: { id, provider, turns: messages }, end: live.length, lastId: live.at(-1)?.id });
    return { id, provider, turns: live };
  });
  return { chats, snapshots };
}

// Completed text is immutable. Only a new answer or applying the last one
// changes a transcript. The live array also contains failed/stopped turns.
function snapshot({ id, provider, turns }: Chat, previous?: Snapshot): Snapshot | undefined {
  let end = turns.length;
  while (end && !completed(turns[end - 1])) end--;
  const last = turns[end - 1];
  // An explicit new chat has no turns. Preserve that choice while its first
  // request runs, but do not invent an entry for an implicit aborted chat.
  if (!previous && !last && turns.length) return;
  const prior = previous?.end ? turns[previous.end - 1] : undefined;
  const reuse = previous && previous.chat.provider === provider && previous.end <= end && previous.lastId === prior?.id;
  const applied = reuse && previous.chat.turns.at(-1)?.status !== prior?.status;
  if (reuse && previous.end === end && !applied) return previous;
  const messages = reuse ? previous.chat.turns.slice(0, applied ? -1 : undefined) : [];
  const from = reuse ? previous.end - (applied ? 1 : 0) : 0;
  for (let i = from; i < end; i++) {
    const turn = turns[i];
    if (completed(turn)) messages.push(displayTurn(turn));
  }
  return { chat: { id, provider, turns: messages }, end, lastId: last?.id };
}

function archive(chats: Chat[], previous: Map<string, Snapshot>) {
  const next = new Map<string, Snapshot>();
  const order = previous.values();
  let changed = false;
  for (const chat of chats) {
    const item = snapshot(chat, previous.get(chat.id));
    if (!item) continue;
    next.set(chat.id, item);
    if (order.next().value !== item) changed = true;
  }
  return changed || next.size !== previous.size ? next : previous;
}

export function useChatHistory(port: DocumentPort) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [loaded, setLoaded] = useState<{ port: DocumentPort; status: "ready" | "failed" }>();
  const load = loaded?.port === port ? loaded.status : "pending";
  const [failedVersion, setFailedVersion] = useState<number>();
  const [retry, setRetry] = useState(0);
  const saved = useRef(new Map<string, Snapshot>());
  const latest = useRef(0);
  const seq = useRef(0);
  useEffect(() => {
    let cancelled = false;
    setLoaded(undefined);
    setFailedVersion(undefined);
    const read = async () => {
      try {
        const records = await port.loadAssistantHistory();
        if (cancelled) return;
        const restored = restore(records, () => ++seq.current);
        saved.current = restored.snapshots;
        setChats(restored.chats);
        setLoaded({ port, status: "ready" });
      } catch {
        if (cancelled) return;
        setFailedVersion(latest.current);
        setLoaded({ port, status: "failed" });
      }
    };
    void read();
    return () => {
      cancelled = true;
      latest.current++;
    };
  }, [port, retry]);

  // Submit now so the port's ordered write queue is visible to close/relaunch.
  const save = useCallback(async () => {
    const version = ++latest.current;
    try {
      await port.saveAssistantHistory(Array.from(saved.current.values(), item => item.chat));
      if (version === latest.current) setFailedVersion(undefined);
    } catch {
      if (version === latest.current) setFailedVersion(version);
    }
  }, [port]);
  useEffect(() => {
    if (load !== "ready") return;
    const next = archive(chats, saved.current);
    if (next === saved.current) return;
    saved.current = next;
    void save();
  }, [chats, load, save]);

  return {
    chats: load === "ready" ? chats : [], setChats, seq,
    ready: load === "ready", loadFailed: load === "failed", saveFailed: load === "ready" && failedVersion !== undefined,
    retryHistory() {
      // A stale button must never write the new port's transcript to the old one.
      if (failedVersion !== latest.current) return;
      if (load === "failed") setRetry(value => value + 1);
      else if (load === "ready") void save();
    },
  };
}
