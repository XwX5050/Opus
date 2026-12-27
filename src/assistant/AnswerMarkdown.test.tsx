import { render, screen, waitFor } from "@testing-library/react";
import { it, expect } from "vitest";
import AnswerMarkdown from "./AnswerMarkdown";

it("renders headings, lists, math, quotes, GFM and inert untrusted content", async () => {
  const { container } = render(<AnswerMarkdown text={[
    "# 计划", "", "- **整理** $a^2$", "- 推导", "", "> 保留引用", "",
    "| 内容 | 日期 |", "| --- | --- |", "| 读书 | 明天 |", "",
    "$$x+3$$", "", "<script>evil()</script>", "",
    "[点我](javascript:evil()) ![像素](https://example.test/x)", "",
    "```js", "const x = \"<script>\";", "```",
  ].join("\n")}/>);
  expect(screen.getByRole("heading")).toHaveTextContent("计划");
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("table")).toHaveTextContent("读书");
  expect(container.querySelector("blockquote")).toHaveTextContent("保留引用");
  expect(container.querySelector("pre")).toHaveTextContent("const x");
  expect(container.querySelector("script,img,iframe,a[href]")).toBeNull();
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(2));
});

it("groups only outer quotes, standalone comments and code into document cards", () => {
  const comment = "<!--\n**literal** <img src=x> `code`\n-->";
  const { container } = render(<AnswerMarkdown text={[
    "Intro <!-- inline --> and `code`", "", "> Note", "> > Nested", "> > <!-- detail -->", "",
    comment, "", "```ts", "const x = 1;", "```", "", "    a", "    b",
  ].join("\n")} />);
  const cards = container.querySelectorAll(".assistant-block-card");
  expect(cards).toHaveLength(4);
  expect(cards[0]).toBe(container.querySelector("blockquote"));
  expect(cards[1].textContent).toBe(comment);
  expect(cards[1].childElementCount).toBe(0);
  expect(cards[2].querySelector(".assistant-code-language")).toHaveTextContent("ts");
  expect(cards[3].querySelector("pre code")?.textContent).toBe("a\nb");
  expect(container.querySelector(".assistant-block-card .assistant-block-card, img")).toBeNull();
  expect(container.querySelector(".cm-live-preview-inline-code")?.closest(".assistant-block-card")).toBeNull();
});

it("keeps quoted examples intact without printing continuation markers or doubling newlines", () => {
  const { container } = render(<AnswerMarkdown text={[
    "> First", "> Second > threshold", ">", "> ```js", "> const x = 2;", ">",
    "> if (x > 1) log(x);", "> ```", ">", "> <!--", "> detail", "> -->",
  ].join("\n")} />);
  expect(container.querySelector("blockquote p")?.textContent).toBe("First\nSecond > threshold");
  expect(container.querySelector("blockquote pre code")?.textContent)
    .toBe("const x = 2;\n\nif (x > 1) log(x);");
  expect(container.querySelector(".assistant-comment")?.textContent).toBe("<!--\ndetail\n-->");
  expect(container.querySelectorAll(".assistant-block-card")).toHaveLength(1);
});

const fence = (label: string, body: string) => ["```" + label, body, "```"].join("\n");

it("reinterprets partial lines and math across blank lines as delimiters arrive", async () => {
  const { container, rerender } = render(<AnswerMarkdown text="标题" partial />);
  const show = (text: string) => rerender(<AnswerMarkdown text={text} partial />);
  const start = "标题\n===\n\n| a | b |\n";
  show(start);
  expect(screen.getByRole("heading")).toHaveTextContent("标题");
  expect(screen.queryByRole("table")).toBeNull();
  const table = start + "|---|---|\n| 1 | 2 |";
  show(table);
  expect(screen.getAllByRole("row")).toHaveLength(2);
  const math = table + "\n\n$$\nx + 1\n\n+ y\n";
  show(math);
  expect(container.querySelector(".md-math-block")).toBeNull();
  show(math + "$$\n\n继续");
  await waitFor(() => expect(container.querySelector(".md-math-block .katex")).toBeInTheDocument());
  show("替代\n===\n\n**重新开始**");
  expect(screen.getByRole("heading")).toHaveTextContent("替代");
  expect(screen.queryByRole("table")).toBeNull();
  expect(container.querySelector(".cm-live-preview-strong")).toHaveTextContent("重新开始");
});

it("keeps the large-reply fallback as literal, inert text while streaming", () => {
  const text = "# heading\n\n<img src=x>" + "x".repeat(48 * 1024);
  const { container } = render(<AnswerMarkdown partial text={text} />);
  expect(container.textContent).toBe(text);
  expect(container.querySelector("h4,img")).toBeNull();
});

it("keeps earlier math in a growing paragraph but revisits ambiguous delimiters", async () => {
  const start = "**先读这里**，$a^2$ + $b$";
  const { container, rerender } = render(<AnswerMarkdown partial text={start} />);
  await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(2));
  const first = container.querySelector(".katex");
  const emphasis = container.querySelector(".cm-live-preview-strong");
  rerender(<AnswerMarkdown partial text={start + "2 后接 *文字"} />);
  expect(container.querySelector(".katex")).toBe(first);
  expect(container.querySelectorAll(".katex")).toHaveLength(1);
  expect(container.querySelector(".cm-live-preview-strong")).toBe(emphasis);
  expect(container).toHaveTextContent("$b$2 后接 *文字");
  rerender(<AnswerMarkdown partial text={start + "2 后接 *文字* 和 <img src=x>"} />);
  expect(container.querySelector(".cm-live-preview-emphasis")).toHaveTextContent("文字");
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector(".katex")).toBe(first);
  rerender(<AnswerMarkdown text="**已校正**，$c$" />);
  expect(container.querySelector(".cm-live-preview-strong")).toHaveTextContent("已校正");
  expect(container.querySelector(".katex")).not.toBe(first);
});

it("does not duplicate the plain prefix when the first formatting marker arrives", () => {
  const plain = "hello@example.org 后续内容";
  const { container, rerender } = render(<AnswerMarkdown text={plain} partial />);
  rerender(<AnswerMarkdown text={plain + " **补充**"} partial />);
  expect(container.textContent).toBe(plain + " 补充");
  expect(container.querySelector("a[href]")).toBeNull();
});

it("uses the document syntax palette on known fences even with no open editor", async () => {
  const body = "const value = '<img src=x>';\n// comment";
  const { container } = render(<div className="assistant-panel">
    <AnswerMarkdown text={fence("JS", body)} />
  </div>);
  const code = container.querySelector("pre code")!;
  expect(code.textContent).toBe(body);
  await waitFor(() => expect(code.querySelector("span")).toHaveTextContent("const"));
  expect(container.querySelector("pre")?.textContent).toBe(body);
  expect(code.querySelector("img")).toBeNull();
  expect(document.head.textContent).toContain("var(--syntax-keyword)");
  expect(container.querySelector(".cm-editor")).toBeNull();
});

it("keeps stale, unrecognized, expensive and selection-translation code plain", async () => {
  const body = "let count = 1;";
  const { container, rerender } = render(<div className="assistant-panel">
    <AnswerMarkdown text={fence("js", "const old = true;")} />
  </div>);
  const first = container.querySelector("pre code");
  const examples = [fence("../js", body), fence("js", "a".repeat(8192) + body),
    fence("js", "let a = 1;\n".repeat(260)), fence("js", body)];
  rerender(<>
    <div className="assistant-panel"><AnswerMarkdown text={examples.join("\n\n")} /></div>
    <div className="selection-translation"><AnswerMarkdown text={fence("js", body)} /></div>
  </>);
  const blocks = container.querySelectorAll("pre code");
  expect(blocks[0]).toBe(first);
  await waitFor(() => expect(blocks[3].querySelector("span")).toHaveTextContent("let"));
  expect(blocks[0].textContent).toBe(body);
  for (const index of [0, 1, 2, 4]) expect(blocks[index].children).toHaveLength(0);
});
