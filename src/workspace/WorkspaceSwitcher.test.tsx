import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import WorkspaceSwitcher from "./WorkspaceSwitcher";

const root = { path: "/work/study", title: "study" };
const setup = () => {
  const props = {
    root, folders: ["/docs", "/work/study", "/archive/study"], onChoose: vi.fn(),
    onOpen: vi.fn(), onClose: vi.fn(), onForget: vi.fn(),
  };
  const view = render(<WorkspaceSwitcher {...props} />);
  const trigger = screen.getByRole("button", { name: "切换文件夹" });
  return { trigger, props, ...view };
};

it("offers the active and recent folders exactly once with keyboard switching", async () => {
  const { trigger, props } = setup();
  const user = userEvent.setup();
  expect(trigger).toHaveTextContent("study");
  await user.click(trigger);
  const menu = screen.getByRole("menu", { name: "切换文件夹" });
  expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(3);
  const current = within(menu).getByRole("menuitemradio", { checked: true });
  expect(current).toHaveAccessibleName(/work.*study/);
  expect(current).toHaveFocus();
  await user.keyboard("{Home}{Enter}");
  expect(props.onChoose).toHaveBeenCalledWith("/docs");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
});

it("keeps the switcher dismissible with Escape, a second click, and outside clicks", async () => {
  const { trigger, props } = setup();
  const user = userEvent.setup();
  await user.click(trigger);
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  await user.click(trigger);
  await user.click(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(props.onChoose).not.toHaveBeenCalled();
});

it("removing a location from the list never closes or deletes that folder", async () => {
  const { trigger, props } = setup();
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(screen.getByRole("menuitem", { name: /管理文件夹/ }));
  const dialog = screen.getByRole("dialog", { name: "管理文件夹" });
  await user.click(within(dialog).getByRole("button", { name: /从列表移除.*docs/ }));
  expect(props.onForget).toHaveBeenCalledWith("/docs");
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onOpen).not.toHaveBeenCalled();
});
