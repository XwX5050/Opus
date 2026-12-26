import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import FileTools from "./FileTools";

const setup = () => {
  const props = {
    sort: "modifiedDesc" as const,
    autoReveal: false,
    onSort: vi.fn(),
    onAutoReveal: vi.fn(),
    onNewNote: vi.fn(),
    onNewFolder: vi.fn(),
    onCollapseAll: vi.fn(),
  };
  const view = render(<FileTools {...props} />);
  return { props, ...view };
};

const button = (name: string) => screen.getByRole("button", { name });
const trigger = () => button("排序");

afterEach(() => vi.useRealTimers());

describe("FileTools", () => {
  it("exposes five icon actions and reflects the controlled auto-reveal setting", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup();
    const toolbar = screen.getByRole("toolbar", { name: "文件列表工具" });
    const buttons = within(toolbar).getAllByRole("button");
    expect(buttons.map(item => item.getAttribute("aria-label"))).toEqual([
      "新建笔记", "新建文件夹", "排序", "自动显示当前文件", "全部折叠",
    ]);
    for (const item of buttons) {
      expect(item).toHaveTextContent(/^$/);
      expect(item.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    }
    await user.click(button("新建笔记"));
    await user.click(button("新建文件夹"));
    await user.click(button("全部折叠"));
    expect(props.onNewNote).toHaveBeenCalledOnce();
    expect(props.onNewFolder).toHaveBeenCalledOnce();
    expect(props.onCollapseAll).toHaveBeenCalledOnce();

    const toggle = button("自动显示当前文件");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(props.onAutoReveal).toHaveBeenCalledWith(true);
    rerender(<FileTools {...props} autoReveal />);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    expect(props.onAutoReveal).toHaveBeenLastCalledWith(false);
  });

  it("opens on the current sort and sends each option's distinct value", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    const sorts = [
      ["文件名升序", "nameAsc"], ["文件名降序", "nameDesc"],
      ["修改时间从新到旧", "modifiedDesc"], ["修改时间从旧到新", "modifiedAsc"],
      ["创建时间从新到旧", "createdDesc"], ["创建时间从旧到新", "createdAsc"],
    ];
    for (const [name, value] of sorts) {
      await user.click(trigger());
      expect(trigger()).toHaveAttribute("aria-expanded", "true");
      const menu = screen.getByRole("menu", { name: "排序" });
      expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(6);
      const checked = within(menu).getByRole("menuitemradio", { checked: true });
      expect(checked).toHaveAccessibleName("修改时间从新到旧");
      expect(checked).toHaveFocus();
      await user.click(within(menu).getByRole("menuitemradio", { name }));
      expect(props.onSort).toHaveBeenLastCalledWith(value);
      expect(trigger()).toHaveAttribute("aria-expanded", "false");
      expect(trigger()).toHaveFocus();
      expect(menu).not.toBeInTheDocument();
    }
  });

  it("keeps the same focused button when its action changes to expand all", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup();
    const onExpandAll = vi.fn();
    const toggle = button("全部折叠");
    await user.click(toggle);
    rerender(<FileTools {...props} onExpandAll={onExpandAll} />);
    expect(button("全部展开")).toBe(toggle);
    expect(toggle).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onExpandAll).toHaveBeenCalledOnce();
    expect(props.onCollapseAll).toHaveBeenCalledOnce();
    rerender(<FileTools {...props} />);
    expect(button("全部折叠")).toBe(toggle);
    expect(toggle).toHaveFocus();
  });

  it("uses one tab stop, wraps arrows and returns focus after Escape or selection", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.tab();
    expect(button("新建笔记")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(button("全部折叠")).toHaveFocus();
    await user.keyboard("{Home}{ArrowRight}{ArrowRight}{ArrowUp}");
    const items = screen.getAllByRole("menuitemradio");
    expect(items[5]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(items[0]).toHaveFocus();
    await user.keyboard("{End}{ArrowUp}");
    expect(items[4]).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger()).toHaveFocus();
    expect(props.onSort).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(props.onSort).toHaveBeenCalledWith("nameDesc");
    expect(trigger()).toHaveFocus();
  });

  it("closes on a second press, outside pointer, Tab or window blur without sorting", async () => {
    const user = userEvent.setup();
    const { props } = setup();
    await user.click(trigger());
    await user.click(trigger());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(trigger());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(trigger());
    await user.tab();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(trigger());
    fireEvent.blur(window);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(props.onSort).not.toHaveBeenCalled();
  });

  it("delays hints, cancels stale timers, and dismisses hints on Escape or activation", () => {
    vi.useFakeTimers();
    setup();
    const file = button("新建笔记");
    const folder = button("新建文件夹");
    fireEvent.pointerEnter(file, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.pointerLeave(file);
    fireEvent.pointerEnter(folder, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(549));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip")).toHaveTextContent("新建文件夹");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.pointerEnter(trigger(), { pointerType: "mouse" });
    fireEvent.click(trigger());
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("shows hints on the first and subsequent keyboard focus changes", () => {
    vi.useFakeTimers();
    setup();
    const note = button("新建笔记");
    const folder = button("新建文件夹");
    // jsdom drops :focus-visible when an arrow key moves focus in script.
    for (const item of [note, folder]) {
      const matches = item.matches.bind(item);
      vi.spyOn(item, "matches").mockImplementation(selector => selector === ":focus-visible" || matches(selector));
    }
    act(() => note.focus());
    act(() => vi.advanceTimersByTime(550));
    expect(screen.getByRole("tooltip")).toHaveTextContent("新建笔记");
    fireEvent.keyDown(note, { key: "ArrowRight" });
    expect(folder).toHaveFocus();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(550));
    expect(screen.getByRole("tooltip")).toHaveTextContent("新建文件夹");
    act(() => folder.blur());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps standalone notes available when workspace operations are disabled", async () => {
    const user = userEvent.setup();
    const { props, rerender } = setup();
    await user.click(trigger());
    rerender(<FileTools {...props} disabled />);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    for (const item of screen.getAllByRole("button").slice(1)) expect(item).toBeDisabled();
    await user.pointer({ keys: "[TouchA]", target: button("新建笔记") });
    expect(props.onNewNote).toHaveBeenCalledOnce();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
