import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import InlineNameInput from "./InlineNameInput";

describe("InlineNameInput", () => {
  it("leaves Enter and Escape to the IME while composing", () => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(<InlineNameInput onCommit={onCommit} onCancel={onCancel} defaultValue="日记" />);
    const field = screen.getByRole("textbox");
    fireEvent.keyDown(field, { key: "Escape", isComposing: true });
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("日记");
  });

  it("accepts a correction after an unsuccessful commit and ignores repeated submits until it settles", async () => {
    const user = userEvent.setup();
    let finish!: (saved: boolean) => void;
    const onCommit = vi.fn().mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { finish = resolve; }),
    );
    render(<InlineNameInput onCommit={onCommit} onCancel={vi.fn()} />);
    const field = screen.getByRole("textbox");
    await user.keyboard("daily{Enter}{Enter}");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(field).toHaveAttribute("readonly");
    await act(async () => finish(false));
    expect(field).not.toHaveAttribute("readonly");
    expect(field).toHaveFocus();
    await user.keyboard(" 2{Enter}");
    expect(onCommit).toHaveBeenLastCalledWith("daily 2");
  });

  it("keeps the title editor's Enter and blur sequence a single commit", async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn();
    render(<InlineNameInput onCommit={onCommit} onCancel={vi.fn()} commitOnBlur />);
    await user.keyboard("note{Enter}{Tab}");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("note");
  });
});
