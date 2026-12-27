import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import Answer from "./Answer";
import type { Turn } from "./useConversations";

const turn: Turn = {
  id: 1, modelName: "Gemini Hydrogen", question: "测试，回复 1", answer: "",
  scope: "none", status: "streaming",
};
const reply = (changes: Partial<Turn> = {}) => (
  <Answer turn={{ ...turn, ...changes }} editor={null} editable={false}
    onReview={() => {}} onApply={() => {}} onRetry={() => {}} onError={() => {}} />
);

it("only shows the question in the bubble and puts an optional caption underneath", () => {
  const { container, rerender } = render(reply());
  const bubble = screen.getByText(turn.question);
  expect(bubble).toHaveClass("assistant-question");
  expect(container.querySelector("small")).toBeNull();
  rerender(reply({ scope: "selection", caption: "“开头…结尾” · 资料.md" }));
  expect(bubble.textContent).toBe(turn.question);
  expect(bubble.nextElementSibling).toHaveTextContent("“开头…结尾” · 资料.md");
});

it("keeps recovery notices separate from the attachment caption and the answer", () => {
  render(reply({ caption: "资料.md", restored: true, status: "done", answer: "恢复后的回答" }));
  expect(screen.getByText("资料.md")).toHaveAttribute("title", "资料.md");
  expect(screen.getByRole("status")).toHaveTextContent("先前的附件原文需重新引用");
  expect(screen.getByText("恢复后的回答")).toBeVisible();
  expect(screen.getByRole("button", { name: "复制" })).toBeEnabled();
});

it("varies the waiting text on a slow question without remounting or repeating live announcements", () => {
  const { rerender } = render(reply());
  const indicator = screen.getByRole("status", { name: "Thinking" });
  expect(indicator).toHaveAttribute("lang", "en");
  const initial = indicator.textContent;
  const sweep = () => {
    // React listens for the prefixed event in jsdom without AnimationEvent.
    const type = "AnimationEvent" in window ? "animationiteration" : "webkitAnimationIteration";
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, "animationName", { value: "assistant-shimmer" });
    fireEvent(indicator, event);
  };
  sweep();
  expect(indicator.textContent).toBe(initial);
  sweep();
  expect(indicator.textContent).not.toBe(initial);
  const second = indicator.textContent;
  rerender(reply({ answer: "\n" }));
  expect(screen.getByRole("status", { name: "Thinking" })).toBe(indicator);
  expect(indicator.textContent).toBe(second);
  sweep();
  sweep();
  expect(indicator.textContent).not.toBe(second);
  expect(indicator.textContent).not.toBe(initial);
  rerender(reply({ answer: "1" }));
  expect(screen.queryByRole("status")).toBeNull();
});

it("shows one quiet waiting label until the first visible text, with no response heading", () => {
  const { container, rerender } = render(reply());
  const phrase = screen.getByRole("status").textContent;
  expect(phrase).toMatch(/^[A-Z][a-z]+…$/);
  expect(container).not.toHaveTextContent(/Gemini|连接|生成中|正在读取/);
  rerender(reply({ answer: "  \n" }));
  expect(screen.getByRole("status").textContent).toBe(phrase);
  rerender(reply({ answer: "1" }));
  expect(screen.queryByRole("status")).toBeNull();
  expect(container.querySelector(".assistant-question + .assistant-partial")).toHaveTextContent("1");
  rerender(reply({ status: "done", answer: "1" }));
  expect(container.querySelector(".assistant-question + .assistant-markdown")).toHaveTextContent("1");
  expect(container).not.toHaveTextContent(/Gemini|已读|Thinking…|生成中/);
  expect(screen.getByRole("button", { name: "复制" })).toBeEnabled();
});

it("clears the waiting state on cancel, failure or apply and keeps feedback with the actions", () => {
  const { container, rerender } = render(reply());
  rerender(reply({ status: "stopped" }));
  expect(container.querySelector(".assistant-answer-actions")).toHaveTextContent("已停止");
  expect(screen.getByRole("button", { name: "重新编辑" })).toBeEnabled();
  rerender(reply({ status: "failed", error: "请求失败" }));
  expect(screen.getByRole("alert")).toHaveTextContent("请求失败");
  expect(container).not.toHaveTextContent(/Gemini|Thinking…/);
  rerender(reply({ status: "applied", answer: "新段落" }));
  expect(container.querySelector(".assistant-answer-actions")).toHaveTextContent("已应用");
  expect(container.querySelector(".assistant-question + .assistant-markdown")).toHaveTextContent("新段落");
});

it("formats an unfinished reply as it arrives and keeps completed blocks mounted", async () => {
  const start = "## 方法\n\n**步骤一**，计算 $x^2$。\n\n";
  const { container, rerender } = render(reply({ answer: start + "- 第一项" }));
  const heading = screen.getByRole("heading", { name: "方法" });
  const strong = container.querySelector(".cm-live-preview-strong");
  expect(strong).toHaveTextContent("步骤一");
  expect(screen.getByRole("listitem")).toHaveTextContent("第一项");
  expect(screen.queryByRole("button")).toBeNull();
  await waitFor(() => expect(container.querySelector(".katex")).toBeInTheDocument());
  const math = container.querySelector(".katex");
  const table = start + "- 第一项\n- 第二项\n\n| 名称 | 值 |\n| --- | --- |\n| x | 4 |";
  rerender(reply({ answer: table }));
  expect(screen.getByRole("table")).toHaveTextContent("x4");
  const final = table + "\n| y | 6 |\n\n> 结束";
  rerender(reply({ answer: final }));
  expect(screen.getAllByRole("row")).toHaveLength(3);
  expect(container.querySelector("blockquote")).toHaveTextContent("结束");
  expect(screen.getByRole("heading")).toBe(heading);
  expect(container.querySelector(".cm-live-preview-strong")).toBe(strong);
  expect(container.querySelector(".katex")).toBe(math);
  rerender(reply({ answer: final, status: "done" }));
  expect(screen.getByRole("heading")).toBe(heading);
  expect(container.querySelector(".katex")).toBe(math);
  expect(container.querySelector(".assistant-partial")).toBeNull();
  expect(screen.getByRole("button", { name: "复制" })).toBeEnabled();
});

it("shows code immediately, colors the closed fence and accepts a different final answer", async () => {
  const open = "```js\nconst value = '<img src=x>';";
  const { container, rerender } = render(<div className="assistant-panel">{reply({ answer: open })}</div>);
  const code = container.querySelector("pre code")!;
  expect(code).toHaveTextContent("const value");
  expect(code.children).toHaveLength(0);
  const more = open + "\n```\n\nKeep going";
  rerender(<div className="assistant-panel">{reply({ answer: more })}</div>);
  await waitFor(() => expect(code.querySelector("span")).toHaveTextContent("const"));
  expect(container.querySelector("img")).toBeNull();
  rerender(<div className="assistant-panel">{reply({ status: "done", answer: "# 最终答复" })}</div>);
  expect(screen.getByRole("heading")).toHaveTextContent("最终答复");
  expect(container.querySelector("pre")).toBeNull();
});

it("reports recovery only after the local transcript was successfully used", () => {
  const { rerender } = render(reply({ restored: true, status: "streaming" }));
  expect(screen.queryByText(/已用本机问答/)).toBeNull();
  rerender(reply({ restored: true, status: "failed", error: "无法恢复" }));
  expect(screen.queryByText(/已用本机问答/)).toBeNull();
  rerender(reply({ restored: true, status: "done", answer: "已继续" }));
  expect(screen.getByRole("status")).toHaveTextContent(/已用本机问答.*重新引用/);
});
