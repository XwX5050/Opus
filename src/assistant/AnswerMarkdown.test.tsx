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
