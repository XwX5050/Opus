import { EditorState } from "@codemirror/state";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import { captureContext } from "./content";
import { blank, latestModelTurn, useConversations } from "./useConversations";
import type { AssistantRequest, Provider } from "./types";

const model = { label: "Alpha", choice: { model: "alpha" } };
const ctx = () => captureContext(EditorState.create({ doc: "private document text" }), "document", "a.md", false);
const start = (port: MemoryDocumentPort) => renderHook(
  ({ tabs, provider }: { tabs: string; provider: Provider }) => useConversations(port, tabs, null, provider),
  { initialProps: { tabs: "a\nb", provider: "codex" as Provider } },
);
const ready = async ({ result }: ReturnType<typeof start>) => waitFor(() => expect(result.current.ready).toBe(true));

async function send({ result }: ReturnType<typeof start>, text: string, tab = "a", provider: Provider = "codex") {
  await act(async () => {
    const book = result.current;
    book.send(tab, provider, book.chats.find(c => c.provider === provider), { ...blank, text }, ctx(), model, vi.fn());
  });
}

it("keeps one native conversation across tabs and reopens the selected chat after restarting", async () => {
  const port = new MemoryDocumentPort(new Map());
  const run = vi.spyOn(port, "runAssistant").mockImplementation(async request => {
    request.onUsage?.({ usedTokens: 234, contextWindow: 90000 });
    return "ready";
  });
  const first = start(port);
  await ready(first);
  await send(first, "first");
  const id = run.mock.calls[0][0].conversationId;
  expect(id).toBeTruthy();
  first.rerender({ tabs: "b", provider: "codex" });
  expect(first.result.current.chats[0].turns[0].context).toBeUndefined();
  await send(first, "follow up", "b");
  expect(run.mock.calls[1][0].conversationId).toBe(id);
  expect(run.mock.calls[1][0].prompt).not.toContain("first");
  act(() => first.result.current.fresh("b", "codex"));
  await send(first, "another", "b");
  expect(run.mock.calls[2][0].conversationId).not.toBe(id);
  first.rerender({ tabs: "b", provider: "kimi" });
  await send(first, "separate", "b", "kimi");
  expect(run.mock.calls[3][0].conversationId).not.toBe(id);
  act(() => first.result.current.select(first.result.current.chats.find(c => c.id === id)!));
  first.unmount();
  const archive = await port.loadAssistantHistory();
  expect(JSON.stringify(archive)).not.toMatch(/private document text|context"|"doc"|skillIds|references/);
  const restored = start(port);
  await ready(restored);
  const active = restored.result.current.chats[0];
  expect(active.id).toBe(id);
  expect(active.turns.map(t => t.question)).toEqual(["first", "follow up"]);
  expect(active.turns.every(t => !t.context && !t.review && !t.target)).toBe(true);
  expect(latestModelTurn(active, "alpha")?.usage?.usedTokens).toBe(234);
  await send(restored, "after restart");
  expect(run.mock.calls[4][0].conversationId).toBe(id);
  act(() => restored.result.current.fresh("a", "codex"));
  restored.unmount();
  const empty = start(port);
  await ready(empty);
  expect(empty.result.current.chats[0].turns).toEqual([]);
  await send(empty, "new after restart");
  expect(run.mock.calls[5][0].conversationId).not.toBe(id);
});

it("drops edit authority, not the pending answer, when the source tab closes", async () => {
  const port = new MemoryDocumentPort(new Map());
  let finish!: (value: string) => void;
  const run = vi.spyOn(port, "runAssistant").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const view = start(port);
  await ready(view);
  await send(view, "rewrite");
  view.rerender({ tabs: "b", provider: "codex" });
  expect(run.mock.calls[0][0].signal.aborted).toBe(false);
  await act(async () => finish("<opus-replace>suggestion</opus-replace>"));
  const turn = view.result.current.chats[0].turns[0];
  expect(turn.answer).toBe("suggestion");
  expect(turn.context).toBeUndefined();
  expect(turn.review).toBeUndefined();
});

it("retains more than 30 completed turns without reposting old messages and persists no partial answers", async () => {
  const port = new MemoryDocumentPort(new Map());
  let pending!: AssistantRequest;
  const run = vi.spyOn(port, "runAssistant").mockImplementation(async request => {
    if (request.prompt.includes("pending")) {
      pending = request;
      return new Promise(() => {});
    }
    return "response";
  });
  const view = start(port);
  await ready(view);
  for (let i = 0; i < 33; i++) await send(view, "round-" + i);
  await send(view, "pending");
  expect(new Set(run.mock.calls.map(([r]) => r.conversationId)).size).toBe(1);
  expect(pending.prompt).not.toMatch(/round-|response/);
  act(() => view.result.current.stop(view.result.current.chats[0]));
  expect(pending.signal.aborted).toBe(true);
  const [saved] = await port.loadAssistantHistory();
  expect(saved.turns.length).toBe(33);
  expect(saved.turns[0].question).toBe("round-0");
  act(() => view.result.current.remove(view.result.current.chats[0]));
  expect((await port.loadAssistantHistory()).some(chat => chat.id === saved.id)).toBe(false);
});

it.each(["fresh", "rename", "same"] as const)("will only restore a failed reference to its original conversation and scope (%s)", async action => {
  const port = new MemoryDocumentPort(new Map());
  let reject!: (error: string) => void;
  vi.spyOn(port, "runAssistant").mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  const source = { id: "a", path: "/notes/a.md" };
  const view = renderHook(() => useConversations(port, "a\nb", "/notes", "codex", () => [source]));
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  const state = EditorState.create({ doc: "selected other", selection: { anchor: 0, head: 8 } });
  const selected = captureContext(state, "auto", "a.md", false);
  const original = { ...blank, text: "question", references: [{ path: "private.md" }] };
  act(() => view.result.current.send("a", "codex", undefined, original, selected, model, vi.fn(), source.path));
  if (action === "fresh") await act(async () => view.result.current.fresh("b", "codex"));
  if (action === "rename") source.path = "/notes/reused.md";
  await act(async () => reject("referenceRead"));
  const after = view.result.current.drafts.get("a");
  if (action === "same") {
    expect(after?.text).toEqual(original.text);
    expect(after?.references).toEqual(original.references);
    expect(after?.scope).toBe("selection");
  } else {
    expect(after?.text).toBe("");
    expect(after?.references).toEqual([]);
  }
});

it("preserves unrelated unsent text but leaves other tabs' old attachments and skills behind on new chat", async () => {
  const port = new MemoryDocumentPort(new Map());
  const view = start(port);
  await ready(view);
  act(() => view.result.current.updateDraft("a", {
    text: "draft /edit", skills: [{ id: "1", provider: "codex", from: 6, name: "edit" }],
    references: [{ path: "private.md" }],
  }));
  await act(async () => view.result.current.fresh("b", "codex"));
  expect(view.result.current.drafts.get("a")).toMatchObject({ text: "draft ", references: [], skills: [], scope: "none" });
});

it("keeps unsent text and sources in the original draft if storage prevents sending", async () => {
  const port = new MemoryDocumentPort(new Map());
  vi.spyOn(port, "runAssistant").mockRejectedValue("storage");
  const view = start(port);
  await ready(view);
  await send(view, "do not lose me");
  expect(view.result.current.drafts.get("a")?.text).toBe("do not lose me");
  expect(view.result.current.chats[0].turns[0].status).toBe("failed");
});
