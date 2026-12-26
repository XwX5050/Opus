import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import { useChatHistory } from "./chatHistory";
import type { SavedChat, SavedTurn } from "./types";
import type { Turn } from "./useConversations";

const message: SavedTurn = {
  question: "question", answer: "answer", modelName: "Model", modelId: "model",
  scope: "none", status: "done", usage: { usedTokens: 10, contextWindow: 1000 },
};

const record = (id: string, ...turns: SavedTurn[]): SavedChat => ({ id, provider: "codex", turns });

async function start(...records: SavedChat[]) {
  const port = new MemoryDocumentPort(new Map());
  await port.saveAssistantHistory(records);
  const save = vi.spyOn(port, "saveAssistantHistory");
  const hook = renderHook(useChatHistory, { initialProps: port });
  await waitFor(() => expect(hook.result.current.ready || hook.result.current.loadFailed).toBe(true));
  return { ...hook, port, save };
}

it("ignores streams, failed attempts and stops while persisting the final answer and its applied state", async () => {
  const { result, save, port } = await start(record("chat", message));
  const [chat] = result.current.chats;
  const update = (...turns: Turn[]) => act(async () => {
    result.current.setChats([{ ...chat, turns: [...chat.turns, ...turns] }]);
  });
  const failed: Turn = { ...message, id: 2, status: "failed", answer: "" };
  const partial: Turn = { ...message, id: 3, status: "streaming", answer: "partial" };
  const stopped: Turn = { ...partial, status: "stopped" };
  await update(failed);
  await update(failed, partial);
  await update(failed, { ...partial, answer: "another chunk" });
  await update(failed, stopped);
  expect(save).not.toHaveBeenCalled();
  const final: Turn = { ...message, id: 4, answer: "complete", review: "insert", target: { tab: "a", path: "private.md" } };
  await update(failed, stopped, final);
  await update(failed, stopped, { ...final, status: "applied" });
  expect(save).toHaveBeenCalledTimes(2);
  expect(await port.loadAssistantHistory()).toEqual([
    record("chat", message, { ...message, status: "applied", answer: "complete" }),
  ]);
});

it("keeps an explicit new selection but never creates history for an aborted first message", async () => {
  const { result, save, port } = await start(record("old", message));
  const [old] = result.current.chats;
  const attempt = { ...message, status: "stopped" as const, answer: "incomplete", id: 2 };
  await act(async () => result.current.setChats([{ id: "aborted", provider: "kimi", turns: [attempt] }, old]));
  expect(save).not.toHaveBeenCalled();
  const fresh = { id: "new", provider: "codex" as const, turns: [] };
  await act(async () => result.current.setChats([fresh, old]));
  await act(async () => result.current.setChats([{ ...fresh, turns: [attempt] }, old]));
  expect(save).toHaveBeenCalledTimes(1);
  expect(await port.loadAssistantHistory()).toEqual([record("new"), record("old", message)]);
});

it("reorders conversations and appends turns without reading every previous answer again", async () => {
  const { result, port } = await start(record("a", message), record("b", message));
  const [a, b] = result.current.chats;
  const read = vi.fn(() => "answer");
  const first = { ...a.turns[0], get answer() { return read(); } };
  const stream: Turn = { ...message, status: "streaming", answer: "partial", id: 3 };
  await act(async () => result.current.setChats([b, { ...a, turns: [first, stream] }]));
  expect(await port.loadAssistantHistory()).toEqual([record("b", message), record("a", message)]);
  await act(async () => result.current.setChats([b, { ...a, turns: [first, { ...message, id: 3 }] }]));
  expect(read).not.toHaveBeenCalled();
  expect(await port.loadAssistantHistory()).toEqual([record("b", message), record("a", message, message)]);
});

it("restores only display data, even when a port returns fields with edit or skill authority", async () => {
  const unsafe = {
    ...message, id: 900, restored: true, review: "replace", context: { editable: true, text: "private" },
    target: { tab: "a", path: "private.md" }, skills: [{ id: "skill" }],
    usage: { ...message.usage!, internal: "private" },
  };
  const { result, port } = await start(record("first", unsafe), record("second", message));
  const [first, second] = result.current.chats;
  expect(first.turns).toEqual([{ ...message, id: 1 }]);
  expect(second.turns[0].id).toBe(2);
  expect(result.current.seq.current).toBe(2);
  await act(async () => result.current.setChats([second, first]));
  expect(await port.loadAssistantHistory()).toEqual([record("second", message), record("first", message)]);
});

it.each([
  { problem: "duplicate IDs", records: [record("duplicate"), record("duplicate")] },
  { problem: "invalid ID", records: [record("../invalid")] },
  { problem: "unknown provider", records: [{ ...record("a"), provider: "unknown" }] },
  { problem: "empty answer", records: [record("a", { ...message, answer: " " })] },
  { problem: "partial answer", records: [{ ...record("a"), turns: [{ ...message, status: "streaming" }] }] },
  { problem: "invalid question", records: [{ ...record("a"), turns: [{ ...message, question: 123 }] }] },
  { problem: "blank model", records: [record("a", { ...message, modelName: " " })] },
  { problem: "invalid usage", records: [record("a", { ...message, usage: { usedTokens: -5 } })] },
  { problem: "invalid window", records: [record("a", { ...message, previousUsage: { usedTokens: 5, contextWindow: 0 } })] },
])("rejects malformed history without replacing the archive ($problem)", async ({ records }) => {
  const { result, save } = await start(...records as SavedChat[]);
  expect(result.current.ready).toBe(false);
  expect(result.current.loadFailed).toBe(true);
  expect(result.current.chats).toEqual([]);
  await act(async () => result.current.setChats([]));
  expect(save).not.toHaveBeenCalled();
});

it("retries a failed read before enabling sends and retries a failed write without reloading", async () => {
  const port = new MemoryDocumentPort(new Map());
  await port.saveAssistantHistory([record("old", message)]);
  const load = vi.spyOn(port, "loadAssistantHistory").mockRejectedValueOnce("storage");
  const save = vi.spyOn(port, "saveAssistantHistory").mockRejectedValueOnce("storage");
  const { result } = renderHook(() => useChatHistory(port));
  await waitFor(() => expect(result.current.loadFailed).toBe(true));
  expect(result.current.ready).toBe(false);
  expect(save).not.toHaveBeenCalled();
  await act(async () => result.current.retryHistory());
  expect(result.current.ready).toBe(true);
  const [old] = result.current.chats;
  await act(async () => result.current.setChats([{ id: "new", provider: "codex", turns: [] }, old]));
  expect(result.current.saveFailed).toBe(true);
  expect(result.current.chats[0].id).toBe("new");
  await act(async () => result.current.retryHistory());
  expect(result.current.saveFailed).toBe(false);
  expect(load).toHaveBeenCalledTimes(2);
  expect(await port.loadAssistantHistory()).toEqual([record("new"), record("old", message)]);
});

it("reports synchronous transport errors and retains the latest deletion for retry", async () => {
  const { result, save, port } = await start(record("old", message));
  save.mockImplementationOnce(() => { throw new Error("storage"); });
  await act(async () => result.current.setChats([]));
  expect(result.current.saveFailed).toBe(true);
  expect(await port.loadAssistantHistory()).toEqual([record("old", message)]);
  await act(async () => result.current.retryHistory());
  expect(await port.loadAssistantHistory()).toEqual([]);
});

it("keeps a synchronous read error inside the history recovery flow", async () => {
  const port = new MemoryDocumentPort(new Map());
  vi.spyOn(port, "loadAssistantHistory").mockImplementationOnce(() => { throw new Error("storage"); });
  const { result } = renderHook(() => useChatHistory(port));
  expect(result.current.loadFailed).toBe(true);
  await act(async () => result.current.retryHistory());
  expect(result.current.ready).toBe(true);
});

it("does not let a late write failure from a previous port affect the new archive", async () => {
  const { result, save, rerender } = await start(record("old", message));
  let fail!: () => void;
  save.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject("storage"); }));
  await act(async () => result.current.setChats([{ id: "other", provider: "codex", turns: [] }]));
  const next = new MemoryDocumentPort(new Map());
  await next.saveAssistantHistory([record("new")]);
  rerender(next);
  expect(result.current.chats).toEqual([]);
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () => fail());
  expect(result.current.saveFailed).toBe(false);
  expect(result.current.chats).toEqual([record("new")]);
});

it("cannot retry a stale save with another port's private transcript", async () => {
  const { result, save, port, rerender } = await start(record("old", message));
  save.mockRejectedValueOnce("storage");
  await act(async () => result.current.setChats([]));
  const retryOldPort = result.current.retryHistory;
  const next = new MemoryDocumentPort(new Map());
  await next.saveAssistantHistory([record("private", message)]);
  rerender(next);
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () => retryOldPort());
  expect(await port.loadAssistantHistory()).toEqual([record("old", message)]);
});
