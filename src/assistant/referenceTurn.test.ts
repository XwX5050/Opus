import { EditorState } from "@codemirror/state";
import { expect, it, vi } from "vitest";
import { captureContext } from "./content";
import { prepareTurn, runReferenceTurn } from "./referenceTurn";
import type { AssistantRequest } from "./types";

const context = captureContext(EditorState.create({ doc: "无关的当前文档" }), "none", "a.md", false);
const links = [{ path: "计划/一.md" }, { path: "计划/二.md" }];

function setup(replies: string[]) {
  const abort = new AbortController();
  const read = vi.fn(async (path: string) => "正文 " + path);
  const onDelta = vi.fn();
  const run = vi.fn(async (request: AssistantRequest) => {
    const text = replies.shift() ?? "不应再请求";
    request.onDelta(text.slice(0, 2));
    request.onDelta(text.slice(2));
    return text;
  });
  const ask = (files = links) => runReferenceTurn(
    prepareTurn({ question: "比较两篇", context, history: [], files }),
    { signal: abort.signal, provider: "codex", model: "Alpha", fast: true, effort: "high", onDelta },
    run, read, () => {},
  );
  return { abort, read, run, ask, onDelta };
}

it("answers without any file reads when paths suffice", async () => {
  const { ask, run, read } = setup(["文件名分别是一和二。"]);
  await expect(ask()).resolves.toBe("文件名分别是一和二。");
  expect(run).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  const prompt = run.mock.calls[0][0].prompt;
  expect(JSON.parse(prompt.split("\n").at(-1)!).引用).toEqual([{ id: 1, path: "计划/一.md" }, { id: 2, path: "计划/二.md" }]);
  expect(prompt).not.toContain("无关的当前文档");
});

it("reads exactly the requested ID and never streams the intermediate directive", async () => {
  const { ask, run, read, onDelta } = setup(["OPUS_READ [2]", "答复。"]);
  await expect(ask()).resolves.toBe("答复。");
  expect(read.mock.calls).toEqual([["计划/二.md"]]);
  expect(run).toHaveBeenCalledTimes(2);
  const next = run.mock.calls[1][0];
  expect(next).toMatchObject({ provider: "codex", model: "Alpha", fast: true, effort: "high" });
  expect(next.prompt).toContain("正文 计划/二.md");
  expect(next.prompt).not.toContain("正文 计划/一.md");
  expect(onDelta.mock.calls.flat().join("")).toBe("答复。");
});

it.each(['["../secret.md"]', '[1,0]', '[1,3]', '[1,"1"]', '[]', '[2,2]', '[1] 解释', '{"id":1}', '[1.5]',
  '[1,{"id":2,"page":1,"path":"secret.md"}]', '[{"id":1,"page":-1}]', '[null]'])(
  "rejects an invalid batch before any reads (%s)", async data => {
    const { ask, run, read, onDelta } = setup(["OPUS_READ " + data]);
    await expect(ask()).rejects.toBe("referenceRequest");
    expect(read).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
    expect(onDelta).not.toHaveBeenCalled();
  },
);

it("streams an ordinary fenced code answer even with a reference in scope", async () => {
  const { ask, onDelta, read } = setup(["```ts\nlet value = 5\n```"]);
  const answer = await ask();
  expect(onDelta.mock.calls.flat().join("")).toBe(answer);
  expect(read).not.toHaveBeenCalled();
});

it("consumes a fenced control reply without displaying it or reading unselected notes", async () => {
  const { ask, onDelta, read } = setup(["```text\nOPUS_READ [1]\n```", "答复"]);
  await ask();
  expect(onDelta.mock.calls.flat().join("")).toBe("答复");
  expect(read.mock.calls).toEqual([["计划/一.md"]]);
});

it("never reads the underlying file when only an excerpt was authorized", async () => {
  const { ask, run, read } = setup(["OPUS_READ [1]", "收到"]);
  const files = [{ path: "计划/一.md", excerpt: "仅此片段" }];
  await ask(files);
  expect(run.mock.calls[0][0].prompt).not.toContain("仅此片段");
  expect(run.mock.calls[1][0].prompt).toContain("仅此片段");
  expect(read).not.toHaveBeenCalled();
});

it("allows successive reads of other authorized notes and reuses content already provided", async () => {
  const { ask, run, read, onDelta } = setup(["OPUS_READ [1]", "OPUS_READ [1,2]", "比较结果"]);
  await expect(ask()).resolves.toBe("比较结果");
  expect(run).toHaveBeenCalledTimes(3);
  expect(read.mock.calls).toEqual([["计划/一.md"], ["计划/二.md"]]);
  expect(run.mock.calls[1][0].prompt).not.toContain("正文 计划/二.md");
  expect(run.mock.calls[2][0].prompt).toContain("正文 计划/一.md");
  expect(run.mock.calls[2][0].prompt).toContain("正文 计划/二.md");
  expect(onDelta.mock.calls.flat().join("")).toBe("比较结果");
});

it("stops a no-progress loop without turning a directive into a proposed edit", async () => {
  const { ask, run, read, onDelta } = setup(["OPUS_READ [1]", "OPUS_READ [1]"]);
  await expect(ask()).rejects.toBe("referenceRequest");
  expect(run).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(1);
  expect(onDelta).not.toHaveBeenCalled();
});

it("follows pages of a long note without rereading the disk or splitting a surrogate pair", async () => {
  const { ask, run, read } = setup(["OPUS_READ [1]", "OPUS_READ [1]", "OPUS_READ [1]", "读完"]);
  const text = "a".repeat(32767) + "🌊" + "b".repeat(35000) + "最后一行";
  read.mockResolvedValue(text);
  await expect(ask()).resolves.toBe("读完");
  expect(read).toHaveBeenCalledTimes(1);
  const body = (i: number) => JSON.parse(run.mock.calls[i][0].prompt.split("\n").at(-1)!);
  expect(body(1).引用[0]).toMatchObject({ id: 1, page: 1, pages: 3 });
  expect(body(1).引用[0].text).not.toContain("最后一行");
  const parts = body(3).引用.map((x: { text: string }) => x.text);
  expect(parts.every((part: string) => !/[\ud800-\udfff]/u.test(part))).toBe(true);
  expect(parts.join("") === text).toBe(true);
});

it("can jump straight to the last page of an oversized file without sharing its middle", async () => {
  const { ask, run, read } = setup(["OPUS_READ [1]", 'OPUS_READ [{"id":1,"page":32}]', "结尾"]);
  read.mockResolvedValue("a".repeat(32768) + "不应读取" + "b".repeat(30 * 32768) + "尾段");
  await expect(ask()).resolves.toBe("结尾");
  expect(read).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[2][0].prompt).toContain("尾段");
  expect(run.mock.calls[2][0].prompt).not.toContain("不应读取");
});

it("honors cancellation during a pending read, even if the port still resolves", async () => {
  const { ask, abort, read, run } = setup(["OPUS_READ [1,2]"]);
  read.mockImplementationOnce(async () => { abort.abort(); return "不再发送"; });
  await expect(ask()).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
});

it("holds control tokens split across deltas both with and without references", async () => {
  const frame = "<opus-insert>新增段落</opus-insert>";
  for (const files of [[], links]) {
    const { ask, onDelta } = setup(files.length ? ["OPUS_READ [1]", frame] : [frame]);
    await expect(ask(files)).resolves.toBe(frame);
    expect(onDelta).not.toHaveBeenCalled();
  }
});
