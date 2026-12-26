import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import ContextMeter from "./ContextMeter";
import type { Turn } from "./useConversations";

const host = createRef<HTMLDivElement>();
const previousUsage = { usedTokens: 10000, contextWindow: 40000 };
const meter = (turn: Pick<Turn, "status" | "usage" | "previousUsage">) =>
  <ContextMeter host={host} blocked={false} turn={turn} onOpenChange={() => {}} />;

it("identifies the retained sample until a new report replaces it, even if this request never reports usage", () => {
  const { rerender } = render(meter({ status: "streaming", previousUsage }));
  const button = screen.getByRole("button");
  fireEvent.click(button);
  const tooltip = screen.getByRole("tooltip");
  expect(button).toHaveAccessibleName(/25%.*10,000.*40,000.*最近统计.*等待更新/);
  expect(tooltip).toHaveTextContent(/最近统计.*等待更新.*25%/);
  rerender(meter({ status: "done", previousUsage }));
  expect(button).toHaveAccessibleName(/25%.*最近统计.*本次未返回/);
  expect(tooltip).toHaveTextContent(/最近统计.*本次未返回/);
  rerender(meter({ status: "streaming", previousUsage, usage: { usedTokens: 1 } }));
  expect(button).toHaveAccessibleName(/已用 1 标记.*总容量未知.*本次请求/);
  expect(tooltip).not.toHaveTextContent(/最近统计|%|40k/);
  rerender(meter({ status: "done", previousUsage, usage: { usedTokens: 0, contextWindow: 50000 } }));
  expect(button).toHaveAccessibleName(/0%.*已用 0 标记.*50,000/);
  expect(tooltip).toHaveTextContent("0% 已用（剩余 100%）");
});

it("keeps the last measured arc while waiting for capacity without mixing two reports", () => {
  const partial = { usedTokens: 30000 };
  const { rerender } = render(meter({ status: "streaming", previousUsage, usage: partial }));
  const button = screen.getByRole("button");
  const arc = () => button.querySelector(".assistant-context-fill");
  fireEvent.click(button);
  expect(arc()).toHaveAttribute("stroke-dashoffset", "75");
  expect(button).toHaveAccessibleName(/30,000.*总容量未知.*圆环显示上次占比/);
  expect(screen.getByRole("tooltip")).toHaveTextContent(/圆环显示上次占比.*总容量未知.*已用 30k/);
  expect(screen.getByRole("tooltip")).not.toHaveTextContent(/%|40k/);
  rerender(meter({ status: "streaming", previousUsage, usage: { ...partial, contextWindow: 60000 } }));
  expect(arc()).toHaveAttribute("stroke-dashoffset", "50");
  expect(button).toHaveAccessibleName(/50%.*30,000.*60,000.*本次请求/);
  rerender(meter({ status: "done", previousUsage, usage: partial }));
  expect(arc()).toBeNull();
  expect(button).toHaveAccessibleName(/30,000.*总容量未知/);
  expect(button).not.toHaveAccessibleName(/%|上次占比/);
});
