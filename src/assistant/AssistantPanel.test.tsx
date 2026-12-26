import { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { DocumentSnapshot } from "../document/types";
import { publishSelection } from "../editor/selectionUpdates";
import AssistantPanel from "./AssistantPanel";
import { defaultAssistant, type Provider, type SavedChat } from "./types";

const input = () => screen.getByLabelText("给助手发消息");
const scope = () => screen.getByLabelText("发送范围");
const button = (name: string) => screen.getByRole("button", { name });
const retry = () => screen.queryByRole("button", { name: "重新编辑" });
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const send = async (text?: string) => {
  if (text) type(text);
  await act(async () => { fireEvent.click(button("发送")); });
};

async function open(records: SavedChat[] = []) {
  const port = new MemoryDocumentPort(new Map());
  await port.saveAssistantHistory(records);
  vi.spyOn(port, "listReferenceFiles").mockResolvedValue({ paths: ["资料.md"], truncated: false });
  vi.spyOn(port, "listAssistantModels").mockResolvedValue({
    currentModel: "alpha", models: [{ id: "alpha", name: "Alpha", efforts: [] }],
  });
  const run = vi.spyOn(port, "runAssistant").mockResolvedValue("已回答");
  const documents: DocumentSnapshot[] = ["a", "b"].map(id => ({
    id, path: "/notes/" + id + ".md", title: id + ".md", text: "节选和隐私", savedText: "节选和隐私",
    hasUtf8Bom: false, newline: "lf", modifiedUnixMs: null, version: null, status: "clean",
  }));
  const editors = documents.map(doc => new EditorView({
    doc: doc.text, extensions: [EditorView.updateListener.of(update => publishSelection(update.view))],
  }));
  onTestFinished(() => editors.forEach(editor => editor.destroy()));
  const signal = new AbortController().signal;
  const panel = (tab: number, provider: Provider = "codex") => (
    <AssistantPanel port={port} documents={() => documents} workspace="/notes" tabId={documents[tab].id}
      tabIds={"a\nb"} title={documents[tab].title} editor={editors[tab]} visible editable
      standalone={false} blocked={false} translated={false} focusRequest={signal}
      preferences={{ ...defaultAssistant, provider }} onChoice={() => {}} onOutline={() => {}} />
  );
  const { rerender, container } = render(panel(0));
  await waitFor(() => expect(button("新对话")).toBeEnabled());
  return {
    run, port, documents, container, editor: editors[0],
    show: async (tab: number, provider?: Provider) => {
      await act(async () => { rerender(panel(tab, provider)); });
    },
  };
}

it("offers re-edit only in the original tab and path with an empty draft", async () => {
  const { run, show, documents } = await open();
  run.mockRejectedValueOnce("auth");
  await send("之前的问题");
  expect(retry()).toBeEnabled();
  await show(1);
  expect(screen.getByText("之前的问题")).toBeVisible();
  expect(retry()).toBeNull();
  type("新草稿");
  await show(0);
  const original = documents[0];
  documents[0] = { ...original, path: "/notes/moved.md" };
  fireEvent.click(retry()!);
  expect(input()).toHaveValue("");
  await show(0);
  expect(retry()).toBeNull();
  documents[0] = original;
  await show(0);
  type("另一个问题");
  expect(retry()).toBeNull();
  fireEvent.focus(input());
  type("@资料");
  fireEvent.click(screen.getByRole("option", { name: /资料.md/ }));
  expect(input()).toHaveValue("");
  expect(button("预览引用 资料.md")).toBeEnabled();
  expect(retry()).toBeNull();
  fireEvent.click(button("移除引用 资料.md"));
  fireEvent.click(retry()!);
  expect(input()).toHaveValue("之前的问题");
  await show(1);
  expect(input()).toHaveValue("新草稿");
  expect(run).toHaveBeenCalledTimes(1);
});

it("keeps a stopped selection scoped to a selection even after the caret moves", async () => {
  const { run, editor } = await open();
  run.mockImplementationOnce(() => new Promise(() => {}));
  act(() => editor.dispatch({ selection: { anchor: 0, head: 2 } }));
  await send("仅概括这段");
  fireEvent.click(button("停止生成"));
  act(() => editor.dispatch({ selection: { anchor: 3 } }));
  fireEvent.click(retry()!);
  expect(scope()).toHaveValue("selection");
  await send();
  expect(screen.getByRole("alert")).toHaveTextContent("选中");
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0][0].prompt).not.toContain("隐私");
});

it("rechecks the source path at approval even for identical documents", async () => {
  const { run, documents, editor, show } = await open();
  run.mockResolvedValueOnce("<opus-replace>修改后的文字</opus-replace>");
  await send("润色全文");
  expect(button("应用修改")).toBeEnabled();
  await show(1);
  expect(screen.queryByRole("button", { name: "应用修改" })).toBeNull();
  expect(screen.getByText("修改后的文字")).toBeVisible();
  await show(0);
  documents[0] = { ...documents[0], path: "/notes/renamed.md" };
  fireEvent.click(button("应用修改"));
  expect(screen.getByRole("alert")).toHaveTextContent("原文已变化");
  expect(editor.state.doc.toString()).toBe("节选和隐私");
});

it("never widens a detached retry after an explicit switch to the whole document", async () => {
  const { run } = await open();
  run.mockRejectedValueOnce("auth");
  fireEvent.change(scope(), { target: { value: "none" } });
  await send("不附正文的问题");
  fireEvent.change(scope(), { target: { value: "document" } });
  fireEvent.click(retry()!);
  expect(scope()).toHaveValue("none");
  await send();
  expect(run.mock.calls[1][0].prompt).not.toContain("隐私");
});

it("keeps a detached follow-up detached across tabs and shared drafts across providers", async () => {
  const { run, show } = await open();
  type("请读 @资料");
  fireEvent.click(screen.getByRole("option", { name: /资料.md/ }));
  await send();
  expect(scope()).toHaveValue("none");
  type("接着说");
  await show(1);
  fireEvent.change(scope(), { target: { value: "document" } });
  await send("读全文");
  expect(run.mock.calls[1][0].prompt).toContain("隐私");
  await show(0, "kimi");
  expect(input()).toHaveValue("接着说");
  expect(scope()).toHaveValue("none");
  await show(0);
  await send();
  expect(run.mock.calls[2][0].prompt).not.toMatch(/隐私|资料.md/);
});

it("prepends earlier turns without shifting the reader or changing the stored chat", async () => {
  const turns = Array.from({ length: 64 }, (_, i) => ({
    question: "第" + i + "问", answer: "第" + i + "答", modelName: "Alpha", status: "done", scope: "none",
  } as const));
  const { container, port, run } = await open([{ id: "history", provider: "codex", turns }]);
  const feed = container.querySelector<HTMLDivElement>(".assistant-feed")!;
  const count = () => feed.querySelectorAll("article").length;
  Object.defineProperty(feed, "scrollHeight", { get: () => count() * 50 });
  feed.scrollTop = 17;
  fireEvent.scroll(feed);
  expect(count()).toBe(30);
  expect(screen.getByText("第63答")).toBeVisible();
  fireEvent.click(button("查看更早的消息"));
  expect(count()).toBe(60);
  expect(feed.scrollTop).toBe(1517);
  fireEvent.click(button("查看更早的消息"));
  expect(feed.scrollTop).toBe(1717);
  expect(screen.getByText("第0问")).toBeVisible();
  expect(screen.queryByText("查看更早的消息")).toBeNull();
  expect((await port.loadAssistantHistory())[0].turns).toHaveLength(64);
  expect(run).not.toHaveBeenCalled();
});

it("respects the reader's scroll position when the same chat continues in another tab", async () => {
  const { run, show, container } = await open();
  run.mockImplementationOnce(() => new Promise(() => {}));
  await send("继续");
  const feed = container.querySelector<HTMLDivElement>(".assistant-feed")!;
  Object.defineProperty(feed, "scrollHeight", { value: 960 });
  Object.defineProperty(feed, "clientHeight", { value: 300 });
  feed.scrollTop = 260;
  fireEvent.scroll(feed);
  await show(1);
  act(() => run.mock.calls[0][0].onUsage?.({ usedTokens: 42 }));
  expect(feed.scrollTop).toBe(260);
});

it("keeps a draft and the last proposal intact until the local history can be saved", async () => {
  const { port, run } = await open();
  vi.spyOn(port, "saveAssistantHistory").mockRejectedValueOnce("storage");
  run.mockResolvedValueOnce("<opus-replace>新版本</opus-replace>");
  await send("润色全文");
  expect(button("应用修改")).toBeEnabled();
  expect(screen.getByRole("alert")).toHaveTextContent("暂停发送");
  type("下一条消息");
  expect(button("发送")).toBeDisabled();
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(input()).toHaveValue("下一条消息");
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => fireEvent.click(button("重试")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input()).toHaveValue("下一条消息");
  expect(button("应用修改")).toBeEnabled();
  expect(button("发送")).toBeEnabled();
});
