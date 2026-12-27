import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readFileSync } from "node:fs";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import type { Update } from "@tauri-apps/plugin-updater";
import { check as pluginCheck } from "@tauri-apps/plugin-updater";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentPort } from "../document/memoryDocumentPort";
import type { DocumentPort } from "../document/DocumentPort";
import type { PersistedSession } from "../document/types";
import { DEFAULT_EDITOR_PREFERENCES } from "../theme/preferences";
import {
  DEFAULT_TRANSLATION_SETTINGS,
  type TranslationSettings,
} from "../translate/types";
import { TRANSLATION_PRESETS } from "../translate/presets";
import AppShell from "./AppShell";
import SettingsDialog from "./SettingsDialog";

// Every async wait in this file settles a port/bridge promise chain — session
// load/persist, font and model list fetches, update checks. CI runners under
// parallel load exceed the 1s default waitFor/findBy* budget on that class of
// waits, so raise the default for the file with margin (the same budget
// FileSidebar.test.tsx scopes to its disk-event paths).
configure({ asyncUtilTimeout: 3000 });

const tauriMocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauriMocks.invoke }));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(),
}));

const stubTauriBridge = () => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {},
    configurable: true,
  });
};

const unstubTauriBridge = () => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
};

beforeEach(() => {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");
});

describe("settings: category navigation", () => {
  it("waits for the translation panel before accessing the credential store", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { custom: "sk-test" },
    });
    const hasKey = vi.spyOn(port, "hasTranslationKey");
    const protection = vi.spyOn(port, "translationKeyProtection");
    render(<AppShell port={port} />);
    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = within(screen.getByRole("dialog", { name: "设置" }));
    const tab = (name: string) => dialog.getByRole("tab", { name });

    await user.click(dialog.getByRole("radio", { name: "浅色" }));
    await user.click(tab("编辑器"));
    await user.click(tab("关于"));
    expect(hasKey).not.toHaveBeenCalled();
    expect(protection).not.toHaveBeenCalled();

    await user.keyboard("{ArrowUp}");
    expect(tab("Ask Opus")).toHaveFocus();
    expect(dialog.getByRole("radio", { name: "Codex" })).toBeChecked();
    expect(hasKey).not.toHaveBeenCalled();
    expect(protection).not.toHaveBeenCalled();
    await user.keyboard("{ArrowUp}");
    expect(await dialog.findByPlaceholderText("已保存")).toHaveValue("");
    expect(hasKey).toHaveBeenCalledWith("custom");
    await user.click(tab("外观"));
    await user.click(tab("翻译"));
    expect(dialog.getByRole("button", { name: "清除" })).toBeEnabled();
    expect(hasKey).toHaveBeenCalledTimes(1);
    expect(protection).toHaveBeenCalledTimes(1);
  });

  it("shows only the selected category panel", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);
    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    const tablist = within(dialog).getByRole("tablist", { name: "设置分类" });

    expect(within(tablist).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "外观",
      "编辑器",
      "翻译",
      "Ask Opus",
      "关于",
    ]);
    expect(within(dialog).getAllByRole("tabpanel")).toHaveLength(1);
    expect(within(dialog).getByRole("tabpanel", { name: "外观" })).toBeVisible();
    const themeGroup = within(dialog).getByRole("radiogroup", { name: "主题" });
    expect(themeGroup).toBeInTheDocument();
    expect(themeGroup).toHaveAttribute(
      "aria-describedby",
      "settings-theme-description",
    );
    expect(
      within(themeGroup)
        .getAllByRole("radio")
        .map((radio) => radio.textContent),
    ).toEqual(["浅色", "深色", "跟随系统"]);

    await user.click(within(tablist).getByRole("tab", { name: "编辑器" }));
    expect(within(dialog).getByRole("tabpanel", { name: "编辑器" })).toBeVisible();
    expect(within(dialog).getByLabelText("正文字号")).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("radiogroup", { name: "主题" }),
    ).not.toBeInTheDocument();

    await user.click(within(tablist).getByRole("tab", { name: "翻译" }));
    expect(within(dialog).getByRole("tabpanel", { name: "翻译" })).toBeVisible();
    expect(within(dialog).getByLabelText("API 端点")).toBeInTheDocument();

    await user.click(within(tablist).getByRole("tab", { name: "Ask Opus" }));
    const askOpus = within(dialog).getByRole("tabpanel", { name: "Ask Opus" });
    expect(within(askOpus).getByRole("radiogroup", { name: "选择 Agent" })).toBeVisible();
    expect(within(askOpus).getAllByRole("radio")).toHaveLength(6);

    await user.click(within(tablist).getByRole("tab", { name: "关于" }));
    expect(within(dialog).getByRole("tabpanel", { name: "关于" })).toBeVisible();
    expect(within(dialog).getByText(/v\d+\.\d+\.\d+/)).toBeInTheDocument();
  });

  it("moves the selected category with vertical arrow keys, Home and End", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);
    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    const appearance = within(dialog).getByRole("tab", { name: "外观" });
    appearance.focus();

    fireEvent.keyDown(appearance, { key: "ArrowDown" });
    const editor = within(dialog).getByRole("tab", { name: "编辑器" });
    expect(editor).toHaveAttribute("aria-selected", "true");
    expect(editor).toHaveFocus();
    expect(within(dialog).getByRole("tabpanel", { name: "编辑器" })).toBeVisible();

    fireEvent.keyDown(editor, { key: "End" });
    const about = within(dialog).getByRole("tab", { name: "关于" });
    expect(about).toHaveAttribute("aria-selected", "true");
    expect(about).toHaveFocus();

    fireEvent.keyDown(about, { key: "Home" });
    expect(appearance).toHaveAttribute("aria-selected", "true");
    expect(appearance).toHaveFocus();
  });

  it("keeps one steady dialog class across categories without height jumping", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);
    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    const tab = (name: string) => within(dialog).getByRole("tab", { name });

    for (const name of ["外观", "编辑器", "翻译", "Ask Opus", "关于"]) {
      await user.click(tab(name));
      expect(dialog).toHaveClass("settings-dialog");
      expect(dialog).not.toHaveClass("settings-dialog-compact");
    }
  });
});

describe("settings: theme and editor preferences", () => {
  it("applies a persisted theme from the session on startup", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        theme: "light",
      },
    });
    render(<AppShell port={port} />);

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("light"),
    );
  });

  it("defaults to dark without a persisted preference", async () => {
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("dark"),
    );
  });

  it("applies the persisted theme in a single flip after the session resolves", async () => {
    // The persisted theme arrives asynchronously, so the first paint is the
    // dark default; once loadSession resolves, useTheme swaps data-theme in
    // a layout effect (before the next paint) — one full flip, no
    // progressive re-theming.
    const port = new MemoryDocumentPort(new Map());
    let resolveSession!: (session: PersistedSession | null) => void;
    vi.spyOn(port, "loadSession").mockImplementation(
      () =>
        new Promise<PersistedSession | null>((resolve) => {
          resolveSession = resolve;
        }),
    );
    render(<AppShell port={port} />);
    expect(document.documentElement.dataset.theme).toBe("dark");

    await act(async () => {
      resolveSession({
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        theme: "light",
      });
    });

    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("applies persisted editor preferences as root CSS custom properties", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        editorPreferences: {
          bodySizePx: 20,
          lineHeight: 2,
          contentWidthPx: 900,
          fontFamily: "serif",
        },
      },
    });
    render(<AppShell port={port} />);

    await waitFor(() => {
      const style = document.documentElement.style;
      expect(style.getPropertyValue("--editor-body-size")).toBe("20px");
      expect(style.getPropertyValue("--editor-line-height")).toBe("2");
      expect(style.getPropertyValue("--editor-content-width")).toBe("900px");
    });
  });

  it("falls back to defaults for invalid persisted values", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      session: {
        recent: [],
        openPaths: [],
        activePath: null,
        workspacePath: null,
        theme: "solarized" as never,
        editorPreferences: {
          bodySizePx: 99,
          lineHeight: 0.1,
          contentWidthPx: 10,
          fontFamily: "",
        },
      },
    });
    render(<AppShell port={port} />);

    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe("dark"),
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--editor-body-size")).toBe(
      `${DEFAULT_EDITOR_PREFERENCES.bodySizePx}px`,
    );
    expect(style.getPropertyValue("--editor-content-width")).toBe(
      `${DEFAULT_EDITOR_PREFERENCES.contentWidthPx}px`,
    );
  });

  it("shows each numeric preference as a capsule with a semantic unit", async () => {
    const user = userEvent.setup();
    render(<AppShell port={new MemoryDocumentPort(new Map())} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));

    const bodySize = within(dialog).getByLabelText("正文字号");
    expect(bodySize.parentElement).toHaveClass("settings-number");
    expect(bodySize.parentElement).toHaveTextContent("px");
    expect(bodySize).toHaveAttribute(
      "aria-describedby",
      "settings-body-size-description settings-body-size-unit",
    );

    const lineHeight = within(dialog).getByLabelText("行高");
    expect(lineHeight.parentElement).toHaveClass("settings-number");
    expect(lineHeight.parentElement).toHaveTextContent("倍");

    const contentWidth = within(dialog).getByLabelText("内容宽度");
    expect(contentWidth.parentElement).toHaveClass("settings-number");
    expect(contentWidth.parentElement).toHaveTextContent("px");
    // Two pixel preferences share the same visible unit.
    expect(within(dialog).getAllByText("px")).toHaveLength(2);

    expect(within(dialog).getByLabelText("字体")).toHaveAttribute(
      "aria-describedby",
      "settings-font-description",
    );
  });

  it("persists theme changes through the session store", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("radio", { name: "浅色" }));

    expect(document.documentElement.dataset.theme).toBe("light");
    await waitFor(() => expect(port.session?.theme).toBe("light"));
  });

  it("previews accent edits, restores them across launches and resets only the accent", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    const app = render(<AppShell port={port} />);
    const root = document.documentElement;
    const accent = () => root.style.getPropertyValue("--accent");
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(accent()).toBe("");
    const hex = screen.getByLabelText("主题色 HEX 色值");
    const green = screen.getByRole("button", { name: "松绿" });
    await user.click(green);
    expect(green).toHaveAttribute("aria-pressed", "true");
    expect(accent()).toMatch(/^#[\dA-F]{6}$/);
    const previous = port.session?.accentColor;
    expect(hex).toHaveValue(previous);
    await user.clear(hex);
    await user.type(hex, "bad");
    expect(port.session?.accentColor).toBe(previous);
    await user.tab();
    expect(hex).toHaveValue(previous);
    await user.clear(hex);
    await user.type(hex, "de673b");
    await user.keyboard("{Enter}");
    expect(hex).toHaveValue("#DE673B");
    const dark = accent();
    await user.click(screen.getByRole("radio", { name: "浅色" }));
    expect(accent()).not.toBe(dark);
    expect(port.session?.accentColor).toBe("#DE673B");
    const light = accent();
    app.unmount();
    expect(accent()).toBe("");

    render(<AppShell port={port} />);
    await waitFor(() => expect(accent()).toBe(light));
    await user.click(screen.getByRole("button", { name: "设置" }));
    const picker = screen.getByLabelText("自定义主题色");
    expect(picker).toHaveValue("#de673b");
    fireEvent.change(picker, { target: { value: "#a89723" } });
    expect(port.session?.accentColor).toBe("#A89723");
    await user.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(accent()).toBe("");
    expect(root.style.getPropertyValue("--surface-panel")).toBe("");
    expect(port.session?.theme).toBe("light");
    expect(port.session).not.toHaveProperty("accentColor");
  });

  it("persists editor preference changes through the session store", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    const bodySize = within(dialog).getByLabelText("正文字号");
    fireEvent.change(bodySize, { target: { value: "20" } });
    fireEvent.blur(bodySize);

    await waitFor(() =>
      expect(port.session?.editorPreferences?.bodySizePx).toBe(20),
    );
    expect(document.documentElement.style.getPropertyValue("--editor-body-size"))
      .toBe("20px");
  });

  it("lets the user type a multi-digit size without mid-typing clamping", async () => {
    // Regression: committing (and clamping) on every keystroke turned typing
    // "18" into 13→138→24. The draft must survive until blur/Enter.
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    const bodySize = within(dialog).getByLabelText("正文字号");
    await user.clear(bodySize);
    // Enter the draft through a single change event: user.type's per-keystroke
    // dispatch can drop characters into a re-rendering controlled input under
    // heavy CI load, leaving the field empty and the assertion vacuous.
    fireEvent.change(bodySize, { target: { value: "18" } });
    // Nothing committed yet: the field shows the raw draft.
    expect(bodySize).toHaveValue(18);
    expect(port.session?.editorPreferences?.bodySizePx ?? 16).toBe(16);

    // Commit through the field's own Enter handler instead of user.tab():
    // tab depends on the global focus that a starved jsdom can revoke
    // (document.hasFocus() flips false), which would skip the blur commit.
    fireEvent.keyDown(bodySize, { key: "Enter" });
    await waitFor(() =>
      expect(port.session?.editorPreferences?.bodySizePx).toBe(18),
    );
    expect(bodySize).toHaveValue(18);
  });

  it("commits a number field on Enter", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    const width = within(dialog).getByLabelText("内容宽度");
    await user.clear(width);
    // The draft goes in via a single change event: user.type's per-keystroke
    // dispatch can drop characters into a re-rendering controlled input
    // under heavy CI load.
    fireEvent.change(width, { target: { value: "640" } });
    // Enter through the field's own handler: user.keyboard("{Enter}") would
    // depend on the global focus a starved jsdom can revoke.
    fireEvent.keyDown(width, { key: "Enter" });

    await waitFor(() =>
      expect(port.session?.editorPreferences?.contentWidthPx).toBe(640),
    );
    expect(width).toHaveValue(640);
  });

  it("snaps an invalid draft back to the committed value on blur", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    const bodySize = within(dialog).getByLabelText("正文字号");
    await user.clear(bodySize);
    // Blur is dispatched directly so the commit is deterministic: user.tab()
    // would rely on the global focus a starved jsdom can revoke.
    fireEvent.blur(bodySize);

    expect(bodySize).toHaveValue(16);
  });

  it("clamps out-of-range edits instead of persisting them", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    const bodySize = within(dialog).getByLabelText("正文字号");
    fireEvent.change(bodySize, { target: { value: "99" } });
    fireEvent.blur(bodySize);

    await waitFor(() =>
      expect(port.session?.editorPreferences?.bodySizePx).toBe(24),
    );
    expect(bodySize).toHaveValue(24);
  });

  it("stores a custom font name chosen in the dialog", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");
    fireEvent.change(within(dialog).getByLabelText("自定义字体"), {
      target: { value: "LXGW WenKai" },
    });

    await waitFor(() =>
      expect(port.session?.editorPreferences?.fontFamily).toBe("LXGW WenKai"),
    );
    expect(
      document.documentElement.style.getPropertyValue("--editor-body-font"),
    ).toContain("LXGW WenKai");
  });
});

describe("settings: installed font enumeration", () => {
  afterEach(() => {
    unstubTauriBridge();
    tauriMocks.invoke.mockReset();
  });

  it("falls back to a plain text input outside the Tauri webview", async () => {
    // jsdom has no `__TAURI_INTERNALS__`, so the dialog must never call the
    // native command and keeps the manual-entry input without a list.
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    expect(input).not.toHaveAttribute("list");
    expect(input).not.toHaveAttribute("role");
    expect(input).toHaveAttribute(
      "aria-describedby",
      "settings-font-custom-description",
    );
    fireEvent.change(input, { target: { value: "Ping" } });
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();
    expect(tauriMocks.invoke).not.toHaveBeenCalled();
  });

  it("lists installed fonts in a drawn, filterable list inside the webview", async () => {
    // Out of order on purpose: the dialog must sort the names for display.
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(["Songti SC", "PingFang SC", "LXGW WenKai"]);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    expect(tauriMocks.invoke).toHaveBeenCalledWith("list_installed_fonts");
    // The placeholder switches only once the font list is loaded.
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );

    // Focusing the field opens the full, sorted list.
    await user.click(input);
    let listbox = within(dialog).getByRole("listbox", { name: "已安装字体" });
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["LXGW WenKai", "PingFang SC", "Songti SC"]);

    // Typing filters in real time; the char stream is sent as one change
    // event because user.type can drop keystrokes into a re-rendering
    // controlled input under heavy CI load.
    fireEvent.change(input, { target: { value: "wen" } });
    listbox = within(dialog).getByRole("listbox", { name: "已安装字体" });
    expect(within(listbox).getAllByRole("option")).toHaveLength(1);
    expect(
      within(listbox).getByRole("option", { name: "LXGW WenKai" }),
    ).toBeInTheDocument();

    // Choosing the option commits the font and closes the list.
    await user.click(
      within(listbox).getByRole("option", { name: "LXGW WenKai" }),
    );
    await waitFor(() =>
      expect(port.session?.editorPreferences?.fontFamily).toBe("LXGW WenKai"),
    );
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();
    expect(
      document.documentElement.style.getPropertyValue("--editor-body-font"),
    ).toContain("LXGW WenKai");
  });

  it("navigates the font list with the keyboard and keeps the value editable", async () => {
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(["Songti SC", "PingFang SC", "LXGW WenKai"]);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );
    await user.click(input);
    expect(
      within(dialog).getByRole("listbox", { name: "已安装字体" }),
    ).toBeInTheDocument();

    // ArrowDown highlights the second font; Enter commits it. Both are
    // dispatched to the input's own handler — user.keyboard() would depend
    // on the global focus a starved jsdom can revoke.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(port.session?.editorPreferences?.fontFamily).toBe("PingFang SC"),
    );
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();

    // The field stays a plain text input: the picked value is still
    // editable by hand. The typed letter arrives as one change event —
    // user.type can drop keystrokes under heavy CI load.
    fireEvent.change(input, { target: { value: "PingFang SCx" } });
    expect(input).toHaveValue("PingFang SCx");
  });

  it("closes the font list with Escape without closing the dialog", async () => {
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(["PingFang SC"]);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );
    await user.click(input);
    expect(
      within(dialog).getByRole("listbox", { name: "已安装字体" }),
    ).toBeInTheDocument();

    // The input's own Escape handler closes the list (and stops propagation,
    // keeping the dialog open); dispatched directly so it cannot be starved
    // of the global focus.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "设置" })).toBeInTheDocument();
  });

  it("caps the drawn font list at 100 options", async () => {
    const fonts = Array.from({ length: 150 }, (_, index) => `Font ${index}`);
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(fonts);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );
    await user.click(input);

    const listbox = within(dialog).getByRole("listbox", { name: "已安装字体" });
    expect(within(listbox).getAllByRole("option")).toHaveLength(100);
    // Sorted names: "Font 9" sorts last among the 150 and must be cut.
    expect(within(listbox).getByRole("option", { name: "Font 0" })).toBeInTheDocument();
    expect(within(listbox).queryByRole("option", { name: "Font 9" }))
      .not.toBeInTheDocument();
  });

  it("scrolls the highlighted option into view while navigating", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(["Songti SC", "PingFang SC", "LXGW WenKai"]);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );
    await user.click(input);
    expect(scrollIntoView).not.toHaveBeenCalled();

    // ArrowDown moves the highlight to the second option, which must scroll
    // itself into view. Dispatched to the input directly: keyboard events
    // via user.keyboard() depend on the global focus a starved jsdom can
    // revoke under CI load.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("reports the combobox as collapsed when the filter has no matches", async () => {
    tauriMocks.invoke.mockImplementation((command: string) => {
      if (command === "list_installed_fonts") {
        return Promise.resolve(["PingFang SC"]);
      }
      return Promise.reject(new Error(`unmocked command: ${command}`));
    });
    stubTauriBridge();

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "编辑器" }));
    await user.selectOptions(within(dialog).getByLabelText("字体"), "custom");

    const input = within(dialog).getByLabelText("自定义字体");
    await waitFor(() =>
      expect(input).toHaveAttribute("placeholder", "搜索已安装字体…"),
    );
    await user.click(input);
    expect(input).toHaveAttribute("aria-expanded", "true");

    // A filter with no matches draws no listbox, so the combobox must not
    // claim to be expanded. The filter runs off the change event; user.type's
    // per-keystroke dispatch can drop characters under heavy CI load.
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(within(dialog).queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("settings: manual update check", () => {
  beforeEach(() => {
    // The settings dialog probes the native font command on open; give the
    // mock a promise-shaped default so it fails quietly instead of crashing
    // the render when a Tauri bridge is stubbed.
    tauriMocks.invoke.mockImplementation(() =>
      Promise.reject(new Error("unmocked command")),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    unstubTauriBridge();
    tauriMocks.invoke.mockReset();
  });

  it("shows the version and an update entry in the about section", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "关于" }));
    expect(within(dialog).getByText(/v\d+\.\d+\.\d+/)).toBeInTheDocument();
    // Presence, not visibility: the rows are mid intro animation.
    expect(
      within(dialog).getByRole("button", { name: "检查更新" }),
    ).toBeInTheDocument();
  });

  it("reports unsupported outside the Tauri updater environment", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "关于" }));
    await user.click(
      within(dialog).getByRole("button", { name: "检查更新" }),
    );
    expect(
      within(dialog).getByText("当前环境不支持检查更新"),
    ).toBeInTheDocument();
  });

  it("reports checking then up-to-date on a successful manual check", async () => {
    vi.stubEnv("DEV", false);
    stubTauriBridge();
    let resolveManual!: (update: Update | null) => void;
    let call = 0;
    vi.mocked(pluginCheck).mockImplementation(
      () =>
        new Promise<Update | null>((resolve) => {
          // The first call is the startup check; only the manual check is
          // deferred so the "checking" state can be observed.
          if (call++ === 0) {
            resolve(null);
            return;
          }
          resolveManual = resolve;
        }),
    );

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "关于" }));
    const checkButton = within(dialog).getByRole("button", {
      name: "检查更新",
    });
    await user.click(checkButton);
    expect(checkButton).toBeDisabled();
    expect(within(dialog).getByText("正在检查…")).toBeInTheDocument();

    await act(async () => {
      resolveManual(null);
    });
    await waitFor(() =>
      expect(within(dialog).getByText("当前已是最新版本")).toBeInTheDocument(),
    );
    expect(checkButton).toBeEnabled();
  });

  it("reports a failed manual check", async () => {
    vi.stubEnv("DEV", false);
    stubTauriBridge();
    // The check failure is logged for diagnostics; the dialog only shows the
    // generic hint, so silence the log in this test.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let call = 0;
    vi.mocked(pluginCheck).mockImplementation(() => {
      // First call is the startup check; the manual check fails.
      call += 1;
      return call === 1
        ? Promise.resolve(null)
        : Promise.reject(new Error("offline"));
    });

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "关于" }));
    await user.click(
      within(dialog).getByRole("button", { name: "检查更新" }),
    );
    await waitFor(() =>
      expect(within(dialog).getByText("检查失败，请稍后重试")).toBeInTheDocument(),
    );
    errorSpy.mockRestore();
  });

  it("hands a found update to the update dialog after settings closes", async () => {
    vi.stubEnv("DEV", false);
    stubTauriBridge();
    let resolveManual!: (update: Update | null) => void;
    let call = 0;
    vi.mocked(pluginCheck).mockImplementation(
      () =>
        new Promise<Update | null>((resolve) => {
          if (call++ === 0) {
            resolve(null); // startup check: nothing new
            return;
          }
          resolveManual = resolve;
        }),
    );

    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    render(<AppShell port={port} />);

    await user.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "设置" });
    await user.click(within(dialog).getByRole("tab", { name: "关于" }));
    await user.click(
      within(dialog).getByRole("button", { name: "检查更新" }),
    );
    await act(async () => {
      resolveManual({
        version: "2.0.0",
        downloadAndInstall: vi.fn(async () => {}),
      } as unknown as Update);
    });

    // The update prompt yields to the open settings dialog...
    expect(
      screen.queryByRole("dialog", { name: "发现新版本 v2.0.0" }),
    ).not.toBeInTheDocument();

    // ...and appears once settings closes.
    await user.click(within(dialog).getByRole("button", { name: "关闭设置" }));
    expect(
      await screen.findByRole("dialog", { name: "发现新版本 v2.0.0" }),
    ).toBeVisible();
  });
});

describe("settings: translation", () => {
  const renderTranslationDialog = (
    translationSettings: TranslationSettings = DEFAULT_TRANSLATION_SETTINGS,
    onTranslationSettingsChange = vi.fn(),
    port: DocumentPort = new MemoryDocumentPort(new Map()),
  ) => {
    render(
      <SettingsDialog
        theme="dark"
        editorPreferences={DEFAULT_EDITOR_PREFERENCES}
        onThemeChange={vi.fn()}
        onEditorPreferencesChange={vi.fn()}
        onClose={vi.fn()}
        onCheckForUpdates={vi.fn()}
        updateCheckState="idle"
        translationSettings={translationSettings}
        onTranslationSettingsChange={onTranslationSettingsChange}
        port={port}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "翻译" }));
    return {
      dialog: screen.getByRole("dialog", { name: "设置" }),
      onTranslationSettingsChange,
      port,
    };
  };

  /**
   * Renders the dialog with live translation-settings state, mirroring how
   * AppShell owns the setting: the model select and concurrency input are
   * controlled live, so selections commit through a recording spy.
   */
  const renderLiveTranslationDialog = (
    initialSettings: TranslationSettings = DEFAULT_TRANSLATION_SETTINGS,
    port: DocumentPort = new MemoryDocumentPort(new Map()),
  ) => {
    const onTranslationSettingsChange = vi.fn();
    const Wrapper = () => {
      const [settings, setSettings] = useState(initialSettings);
      return (
        <SettingsDialog
          theme="dark"
          editorPreferences={DEFAULT_EDITOR_PREFERENCES}
          onThemeChange={vi.fn()}
          onEditorPreferencesChange={vi.fn()}
          onClose={vi.fn()}
          onCheckForUpdates={vi.fn()}
          updateCheckState="idle"
          translationSettings={settings}
          onTranslationSettingsChange={(next) => {
            onTranslationSettingsChange(next);
            setSettings(next);
          }}
          port={port}
        />
      );
    };
    render(<Wrapper />);
    fireEvent.click(screen.getByRole("tab", { name: "翻译" }));
    return {
      dialog: screen.getByRole("dialog", { name: "设置" }),
      onTranslationSettingsChange,
      port,
    };
  };

  it("shares pending credential checks across quick category changes", async () => {
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { custom: "sk-test" },
      translationKeyProtection: "file",
    });
    const hasKey = vi.spyOn(port, "hasTranslationKey");
    const protection = vi.spyOn(port, "translationKeyProtection");
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      port,
    );

    // Return before either promise has settled.
    fireEvent.click(within(dialog).getByRole("tab", { name: "关于" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "翻译" }));
    expect(hasKey).toHaveBeenCalledTimes(1);
    expect(protection).toHaveBeenCalledTimes(1);
    expect(await within(dialog).findByPlaceholderText("已保存")).toHaveValue("");
    expect(await within(dialog).findByText(/系统凭据存储不可用/)).toBeVisible();
  });

  it("renders the translation category and its fields", () => {
    const { dialog } = renderTranslationDialog();
    expect(
      within(dialog)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["设置"]);
    expect(
      within(dialog).getByRole("tabpanel", { name: "翻译" }),
    ).toBeVisible();
    const endpoint = within(dialog).getByLabelText("API 端点");
    expect(endpoint).toHaveValue(DEFAULT_TRANSLATION_SETTINGS.endpoint);
    expect(endpoint).toHaveAttribute(
      "aria-describedby",
      "settings-translation-endpoint-description",
    );
    expect(within(dialog).getByLabelText("服务商预设")).toHaveAttribute(
      "aria-describedby",
      "settings-translation-preset-description",
    );
    const apiKey = within(dialog).getByLabelText("API Key");
    // Write-only: the field starts empty and never shows a stored key.
    expect(apiKey).toHaveValue("");
    expect(apiKey).toHaveAttribute("type", "password");
    expect(apiKey).toHaveAttribute("placeholder", "sk-...");
    expect(apiKey).toHaveAttribute(
      "aria-describedby",
      "settings-translation-api-key-description settings-translation-api-key-clear-reason",
    );
    const clear = within(dialog).getByRole("button", { name: "清除" });
    expect(clear).toBeDisabled();
    // The disabled reason is exposed as a description, not only as a tooltip
    // on the non-focusable button.
    expect(clear).toHaveAttribute(
      "title",
      "当前服务商尚未保存 API Key，清除按钮不可用",
    );
    expect(clear).toHaveAttribute(
      "aria-describedby",
      "settings-translation-api-key-clear-reason",
    );
    expect(
      within(dialog).getByText("当前服务商尚未保存 API Key，清除按钮不可用"),
    ).toHaveAttribute("id", "settings-translation-api-key-clear-reason");
    expect(within(dialog).getByLabelText("模型")).toHaveValue(
      DEFAULT_TRANSLATION_SETTINGS.model,
    );
    expect(within(dialog).getByLabelText("模型")).toHaveAttribute(
      "aria-describedby",
      "settings-translation-model-description",
    );
    const concurrency = within(dialog).getByLabelText("并发数");
    expect(concurrency).toHaveValue(DEFAULT_TRANSLATION_SETTINGS.concurrency);
    expect(concurrency.parentElement).toHaveClass("settings-number");
    expect(concurrency.parentElement).toHaveTextContent("个");
    expect(concurrency).toHaveAttribute(
      "aria-describedby",
      "settings-translation-concurrency-description settings-translation-concurrency-unit",
    );
    expect(within(dialog).getByLabelText("目标语言")).toHaveValue(
      DEFAULT_TRANSLATION_SETTINGS.targetLanguage,
    );
    expect(within(dialog).getByLabelText("目标语言")).toHaveAttribute(
      "aria-describedby",
      "settings-translation-target-language-description",
    );
    expect(
      within(dialog).getByText("同时翻译的段落数，范围 1-32，默认 10；调太高可能被服务商限流。"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText("翻译结果会缓存在本机，原文不变时不重复调用 API。"),
    ).toBeInTheDocument();
  });

  it("gives the endpoint a full-row monospace field that exposes its complete value", () => {
    const { dialog } = renderTranslationDialog();
    const endpoint = within(dialog).getByLabelText("API 端点");
    expect(endpoint.closest(".settings-row")).toHaveClass(
      "settings-row-stacked",
    );
    expect(endpoint).toHaveClass("settings-control-fill");
    expect(endpoint).toHaveClass("settings-control-mono");
    // The native tooltip carries the whole URL even when the field scrolls.
    expect(endpoint).toHaveAttribute(
      "title",
      DEFAULT_TRANSLATION_SETTINGS.endpoint,
    );
  });

  it("commits endpoint and model edits as settings patches and stores the key", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog(DEFAULT_TRANSLATION_SETTINGS, port);

    const endpoint = within(dialog).getByLabelText("API 端点");
    await user.clear(endpoint);
    // The draft is set via one change event — user.type's per-keystroke
    // dispatch can drop characters into a re-rendering controlled input
    // under heavy CI load.
    fireEvent.change(endpoint, { target: { value: "https://example.com/v1" } });
    // Nothing commits mid-typing; Enter commits the draft. fireEvent.keyDown
    // targets the field directly — user.keyboard depends on the global focus,
    // which flakes under CI load.
    expect(onTranslationSettingsChange).not.toHaveBeenCalled();
    fireEvent.keyDown(endpoint, { key: "Enter" });
    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      endpoint: "https://example.com/v1",
    });

    // The key never becomes a settings patch: it goes to the credential store
    // under the slot the endpoint+model address ("custom" here), and the field
    // clears instead of echoing it back.
    const apiKey = within(dialog).getByLabelText("API Key");
    fireEvent.change(apiKey, { target: { value: "sk-live-000" } });
    fireEvent.blur(apiKey);
    await waitFor(() =>
      expect(port.translationKeys).toEqual({ custom: "sk-live-000" }),
    );
    expect(onTranslationSettingsChange).toHaveBeenCalledTimes(1);
    expect(apiKey).toHaveValue("");
    await waitFor(() =>
      expect(within(dialog).getByLabelText("API Key")).toHaveAttribute(
        "placeholder",
        "已保存",
      ),
    );

    // The model is a native select: fetch the list, then pick a model. The
    // last patch carries every (key-free) edit made so far.
    const model = within(dialog).getByLabelText("模型");
    await user.click(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    );
    await waitFor(() =>
      expect(within(model).getAllByRole("option")).toHaveLength(2),
    );
    await user.selectOptions(model, "gpt-4o");
    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      endpoint: "https://example.com/v1",
      model: "gpt-4o",
    });
  });

  it("commits the selected target language", async () => {
    const user = userEvent.setup();
    const { dialog, onTranslationSettingsChange } = renderTranslationDialog();
    await user.selectOptions(
      within(dialog).getByLabelText("目标语言"),
      "日本語",
    );
    expect(onTranslationSettingsChange).toHaveBeenCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      targetLanguage: "日本語",
    });
  });

  it("offers the full target-language list", () => {
    const { dialog } = renderTranslationDialog();
    const select = within(dialog).getByLabelText("目标语言");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "中文",
      "English",
      "日本語",
      "한국어",
      "Français",
      "Deutsch",
      "Español",
      "Русский",
    ]);
  });

  it("shows persisted settings and keeps untouched fields in patches", async () => {
    const user = userEvent.setup();
    const persisted: TranslationSettings = {
      endpoint: "https://custom.example.com/v1",
      model: "custom-model",
      targetLanguage: "Français",
      concurrency: 7,
    };
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog(persisted);

    expect(within(dialog).getByLabelText("API 端点")).toHaveValue(
      persisted.endpoint,
    );
    expect(within(dialog).getByLabelText("API Key")).toHaveValue("");
    expect(within(dialog).getByLabelText("模型")).toHaveValue(persisted.model);
    expect(within(dialog).getByLabelText("并发数")).toHaveValue(
      persisted.concurrency,
    );
    expect(within(dialog).getByLabelText("目标语言")).toHaveValue(
      persisted.targetLanguage,
    );

    // persisted.model ("custom-model") is not served by the port, so after
    // the fetch it stays as the first selectable option; picking a different
    // model keeps every untouched field in the patch.
    const model = within(dialog).getByLabelText("模型");
    await user.click(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    );
    await waitFor(() =>
      expect(
        within(model)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["custom-model", "gpt-4o", "gpt-4o-mini"]),
    );
    expect(model).toHaveValue("custom-model");
    await user.selectOptions(model, "gpt-4o");
    expect(onTranslationSettingsChange).toHaveBeenCalledWith({
      ...persisted,
      model: "gpt-4o",
    });
  });

  it("renders the model fetch and connection buttons", () => {
    const { dialog } = renderTranslationDialog();
    expect(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "测试连接" }),
    ).toBeInTheDocument();
  });

  it("disables the translation buttons without a port", () => {
    // Both actions need the app's DocumentPort; without it the buttons stay
    // disabled so a click never silently no-ops.
    render(
      <SettingsDialog
        theme="dark"
        editorPreferences={DEFAULT_EDITOR_PREFERENCES}
        onThemeChange={vi.fn()}
        onEditorPreferencesChange={vi.fn()}
        onClose={vi.fn()}
        onCheckForUpdates={vi.fn()}
        updateCheckState="idle"
        translationSettings={DEFAULT_TRANSLATION_SETTINGS}
        onTranslationSettingsChange={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "设置" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "翻译" }));
    expect(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "测试连接" }),
    ).toBeDisabled();
  });

  it("populates the model select from the port and commits a selection", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    const { dialog, onTranslationSettingsChange } = renderLiveTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      port,
    );

    // Before the fetch the select holds only the stored model.
    const model = within(dialog).getByLabelText("模型");
    expect(within(model).getAllByRole("option")).toHaveLength(1);
    expect(model).toHaveValue(DEFAULT_TRANSLATION_SETTINGS.model);

    await user.click(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    );

    await waitFor(() =>
      expect(
        within(model)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["gpt-4o", "gpt-4o-mini"]),
    );
    expect(
      within(dialog).getByText("已加载 2 个模型"),
    ).toBeInTheDocument();
    // The fetch names the slot the configured endpoint+model address; the
    // key itself never leaves the credential store.
    expect(port.translationModelCalls).toEqual([
      {
        endpoint: DEFAULT_TRANSLATION_SETTINGS.endpoint,
        keySlot: "custom",
      },
    ]);

    await user.selectOptions(model, "gpt-4o");
    expect(onTranslationSettingsChange).toHaveBeenCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      model: "gpt-4o",
    });
  });

  it("keeps the stored model selectable when it is missing from the fetched list", async () => {
    const user = userEvent.setup();
    const persisted: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      model: "custom-model",
    };
    const { dialog, onTranslationSettingsChange } = renderLiveTranslationDialog(
      persisted,
      new MemoryDocumentPort(new Map()),
    );

    const model = within(dialog).getByLabelText("模型");
    expect(model).toHaveValue("custom-model");
    await user.click(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    );

    // The stored model stays the first option even though the endpoint never
    // served it, so the controlled select never drops the current value and
    // no settings patch is needed to keep it.
    await waitFor(() =>
      expect(
        within(model)
          .getAllByRole("option")
          .map((option) => option.textContent),
      ).toEqual(["custom-model", "gpt-4o", "gpt-4o-mini"]),
    );
    expect(model).toHaveValue("custom-model");
    expect(onTranslationSettingsChange).not.toHaveBeenCalled();
  });

  it("commits a concurrency value as a settings patch", async () => {
    const user = userEvent.setup();
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog();

    const concurrency = within(dialog).getByLabelText("并发数");
    fireEvent.change(concurrency, { target: { value: "20" } });
    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      concurrency: 20,
    });
    expect(concurrency).toHaveValue(20);
  });

  it("ignores an emptied concurrency input", async () => {
    const user = userEvent.setup();
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog();

    const concurrency = within(dialog).getByLabelText("并发数");
    fireEvent.change(concurrency, { target: { value: "" } });
    expect(onTranslationSettingsChange).not.toHaveBeenCalled();
    expect(concurrency).toHaveValue(
      DEFAULT_TRANSLATION_SETTINGS.concurrency,
    );
  });

  it("reports a failed model fetch inline", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    vi.spyOn(port, "listTranslationModels").mockRejectedValue(
      new Error("network down"),
    );
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      port,
    );

    await user.click(
      within(dialog).getByRole("button", { name: "获取模型列表" }),
    );
    expect(
      await within(dialog).findByText("获取模型失败：network down"),
    ).toBeInTheDocument();
  });

  it("keeps the fetch button disabled while a request is in flight", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    let resolveModels!: (models: string[]) => void;
    vi.spyOn(port, "listTranslationModels").mockReturnValue(
      new Promise<string[]>((resolve) => {
        resolveModels = resolve;
      }),
    );
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      port,
    );

    const fetchButton = within(dialog).getByRole("button", {
      name: "获取模型列表",
    });
    await user.click(fetchButton);
    expect(fetchButton).toBeDisabled();
    expect(
      within(dialog).getByText("正在获取模型…"),
    ).toBeInTheDocument();

    await act(async () => {
      resolveModels(["gpt-4o"]);
    });
    await waitFor(() => expect(fetchButton).toBeEnabled());
    expect(
      within(dialog).getByText("已加载 1 个模型"),
    ).toBeInTheDocument();
  });

  it("reports a successful connection test with the model count", async () => {
    const user = userEvent.setup();
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      new MemoryDocumentPort(new Map()),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "测试连接" }),
    );
    expect(
      await within(dialog).findByText("连接成功（共 2 个模型）"),
    ).toBeInTheDocument();
    // The check only reports; the model select keeps just the stored model
    // until the list is fetched.
    const model = within(dialog).getByLabelText("模型");
    expect(within(model).getAllByRole("option")).toHaveLength(1);
    expect(model).toHaveValue(DEFAULT_TRANSLATION_SETTINGS.model);
  });

  it("shows the testing hint and disables the button while the check runs", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    let resolveModels!: (models: string[]) => void;
    vi.spyOn(port, "listTranslationModels").mockReturnValue(
      new Promise<string[]>((resolve) => {
        resolveModels = resolve;
      }),
    );
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      port,
    );

    const testButton = within(dialog).getByRole("button", {
      name: "测试连接",
    });
    await user.click(testButton);
    expect(testButton).toBeDisabled();
    expect(within(dialog).getByText("正在测试…")).toBeInTheDocument();

    await act(async () => {
      resolveModels(["gpt-4o", "gpt-4o-mini"]);
    });
    await waitFor(() => expect(testButton).toBeEnabled());
    expect(
      await within(dialog).findByText("连接成功（共 2 个模型）"),
    ).toBeInTheDocument();
  });

  it("reports a failed connection test with the reason", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    vi.spyOn(port, "listTranslationModels").mockRejectedValue(
      new Error("401 Unauthorized"),
    );
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      port,
    );

    await user.click(
      within(dialog).getByRole("button", { name: "测试连接" }),
    );
    expect(
      await within(dialog).findByText("连接失败：401 Unauthorized"),
    ).toBeInTheDocument();
  });

  it("shows the preset selector as 自定义 for settings that match no preset", () => {
    const { dialog } = renderTranslationDialog();
    const select = within(dialog).getByLabelText("服务商预设");
    expect(select).toHaveValue("custom");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([...TRANSLATION_PRESETS.map((preset) => preset.label), "自定义"]);
    // No note without a matched preset.
    expect(
      within(dialog).queryByText(TRANSLATION_PRESETS[0].note),
    ).not.toBeInTheDocument();
  });

  it("selecting a preset fills endpoint, model and concurrency without touching keys", async () => {
    const user = userEvent.setup();
    const persisted: TranslationSettings = {
      ...DEFAULT_TRANSLATION_SETTINGS,
      targetLanguage: "Français",
    };
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { custom: "sk-persisted" },
    });
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog(persisted, port);

    const preset = TRANSLATION_PRESETS[0];
    await user.selectOptions(
      within(dialog).getByLabelText("服务商预设"),
      preset.id,
    );

    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith({
      ...persisted,
      endpoint: preset.endpoint,
      model: preset.model,
      concurrency: preset.concurrency,
    });
    expect(within(dialog).getByLabelText("API 端点")).toHaveValue(
      preset.endpoint,
    );
    expect(within(dialog).getByLabelText("模型")).toHaveValue(preset.model);
    expect(within(dialog).getByLabelText("并发数")).toHaveValue(
      preset.concurrency,
    );
    // The target language survives and no key moved: the custom slot still
    // holds the key it held before the switch.
    expect(within(dialog).getByLabelText("目标语言")).toHaveValue("Français");
    expect(port.translationKeys).toEqual({ custom: "sk-persisted" });
    // The selector now identifies the preset and shows its note.
    expect(within(dialog).getByLabelText("服务商预设")).toHaveValue(preset.id);
    expect(within(dialog).getByText(preset.note)).toBeInTheDocument();
  });

  it("addresses each provider's own key slot while switching presets", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { custom: "sk-a" },
    });
    const { dialog, onTranslationSettingsChange } =
      renderLiveTranslationDialog(DEFAULT_TRANSLATION_SETTINGS, port);
    const presetSelect = within(dialog).getByLabelText("服务商预设");
    const apiKey = within(dialog).getByLabelText("API Key");
    const glm = TRANSLATION_PRESETS.find((preset) => preset.id === "glm")!;
    const deepseek = TRANSLATION_PRESETS.find(
      (preset) => preset.id === "deepseek",
    )!;

    // The custom slot's key is acknowledged without being echoed.
    await waitFor(() => expect(apiKey).toHaveAttribute("placeholder", "已保存"));
    expect(apiKey).toHaveValue("");
    await user.selectOptions(presetSelect, glm.id);
    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith({
      ...DEFAULT_TRANSLATION_SETTINGS,
      endpoint: glm.endpoint,
      model: glm.model,
      concurrency: glm.concurrency,
    });
    // GLM holds no key yet, so the acknowledgment goes away.
    await waitFor(() =>
      expect(apiKey).toHaveAttribute("placeholder", "sk-..."),
    );
    expect(within(dialog).getByRole("button", { name: "清除" })).toBeDisabled();

    // A key typed now lands in GLM's own slot.
    fireEvent.change(apiKey, { target: { value: "sk-b" } });
    fireEvent.blur(apiKey);
    await waitFor(() =>
      expect(port.translationKeys).toEqual({ custom: "sk-a", glm: "sk-b" }),
    );
    expect(apiKey).toHaveValue("");
    await waitFor(() => expect(apiKey).toHaveAttribute("placeholder", "已保存"));

    // DeepSeek has no key, and switching back to GLM finds B where it was
    // left — nothing is stashed or restored by the switch itself.
    await user.selectOptions(presetSelect, deepseek.id);
    await waitFor(() =>
      expect(apiKey).toHaveAttribute("placeholder", "sk-..."),
    );
    expect(port.translationKeys).toEqual({ custom: "sk-a", glm: "sk-b" });
    await user.selectOptions(presetSelect, glm.id);
    await waitFor(() => expect(apiKey).toHaveAttribute("placeholder", "已保存"));
    expect(port.translationKeys).toEqual({ custom: "sk-a", glm: "sk-b" });
    // Both logs still carry the same keys; the endpoint fields follow the
    // preset.
    expect(within(dialog).getByLabelText("API 端点")).toHaveValue(
      glm.endpoint,
    );
    expect(onTranslationSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ endpoint: glm.endpoint, model: glm.model }),
    );
  });

  it("clears the key of the addressed slot", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map(), {
      translationKeys: { custom: "sk-a", glm: "sk-b" },
    });
    const { dialog } = renderLiveTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      port,
    );
    const apiKey = within(dialog).getByLabelText("API Key");
    const clear = within(dialog).getByRole("button", { name: "清除" });
    await waitFor(() => expect(clear).toBeEnabled());
    expect(clear).toHaveAttribute(
      "title",
      "当前服务商已保存 API Key，可使用清除按钮删除",
    );
    // The description follows the state, so the button is explained even
    // without hovering its tooltip.
    expect(clear).toHaveAttribute(
      "aria-describedby",
      "settings-translation-api-key-clear-reason",
    );
    expect(
      within(dialog).getByText("当前服务商已保存 API Key，可使用清除按钮删除"),
    ).toHaveAttribute("id", "settings-translation-api-key-clear-reason");

    await user.click(clear);

    // Only the addressed slot loses its key.
    await waitFor(() =>
      expect(port.translationKeys).toEqual({ glm: "sk-b" }),
    );
    expect(apiKey).toHaveAttribute("placeholder", "sk-...");
    expect(within(dialog).getByRole("button", { name: "清除" })).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "清除" }),
    ).toHaveAttribute(
      "title",
      "当前服务商尚未保存 API Key，清除按钮不可用",
    );
    expect(within(dialog).getByText("已清除")).toBeInTheDocument();
  });

  it("reports a failed key save inline and keeps the field empty", async () => {
    const user = userEvent.setup();
    const port = new MemoryDocumentPort(new Map());
    vi.spyOn(port, "storeTranslationKey").mockRejectedValue(
      new Error("keychain locked"),
    );
    const { dialog } = renderLiveTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      port,
    );
    const apiKey = within(dialog).getByLabelText("API Key");

    fireEvent.change(apiKey, { target: { value: "sk-x" } });
    fireEvent.blur(apiKey);

    expect(
      await within(dialog).findByText("保存失败：keychain locked"),
    ).toBeInTheDocument();
    // Nothing was stored, so the field still asks for a key rather than
    // claiming one is saved.
    expect(apiKey).toHaveValue("");
    expect(await within(dialog).findByRole("button", { name: "清除" })).toBeDisabled();
    await user.click(apiKey);
    expect(apiKey).toHaveValue("");
  });

  it("warns when the credential store falls back to a weakly-protected file", async () => {
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      new MemoryDocumentPort(new Map(), { translationKeyProtection: "file" }),
    );
    expect(
      await within(dialog).findByText(
        "系统凭据存储不可用：API Key 以文件形式保存在本机，保护较弱。",
      ),
    ).toBeInTheDocument();
  });

  it("shows no protection warning when the OS credential store is in use", async () => {
    const { dialog } = renderTranslationDialog(
      DEFAULT_TRANSLATION_SETTINGS,
      vi.fn(),
      new MemoryDocumentPort(new Map(), { translationKeyProtection: "system" }),
    );
    // The acknowledgement settles before the assertion, so the warning's
    // absence is not just an unfinished load.
    await waitFor(() =>
      expect(within(dialog).getByLabelText("API Key")).toHaveAttribute(
        "placeholder",
        "sk-...",
      ),
    );
    expect(
      within(dialog).queryByText(
        "系统凭据存储不可用：API Key 以文件形式保存在本机，保护较弱。",
      ),
    ).not.toBeInTheDocument();
  });

  it("shows 自定义 again once a preset's endpoint is edited", async () => {
    const user = userEvent.setup();
    const { dialog } = renderLiveTranslationDialog();

    const preset = TRANSLATION_PRESETS[0];
    await user.selectOptions(
      within(dialog).getByLabelText("服务商预设"),
      preset.id,
    );
    const endpoint = within(dialog).getByLabelText("API 端点");
    expect(endpoint).toHaveValue(preset.endpoint);

    // Editing the endpoint detaches the settings from the preset: the
    // selector flips back to 自定义 and the note disappears.
    fireEvent.change(endpoint, {
      target: { value: "https://custom.example.com/v1" },
    });
    fireEvent.keyDown(endpoint, { key: "Enter" });
    expect(within(dialog).getByLabelText("服务商预设")).toHaveValue("custom");
    expect(
      within(dialog).queryByText(preset.note),
    ).not.toBeInTheDocument();
  });
});

describe("settings: stylesheet contract", () => {
  // jsdom does not resolve the imported stylesheet's layout, so the control
  // geometry and theme-card rules are locked down here.
  const settingsCss = readFileSync("src/app/settingsRefinements.css", "utf8");
  const appCss = readFileSync("src/theme/app.css", "utf8");

  it("uses soft rounded-rectangle controls and visual theme cards", () => {
    expect(settingsCss).toMatch(/--settings-control-height:\s*36px;/);
    expect(settingsCss).toMatch(/--settings-control-radius:\s*10px;/);
    expect(settingsCss).toMatch(/\.settings-dialog \.settings-theme-grid\s*\{/);
    expect(settingsCss).toMatch(/\.settings-dialog \.settings-row \.settings-theme-card\s*\{/);
    expect(settingsCss).toMatch(
      /\.settings-dialog \.settings-row button:not\(\.settings-theme-card\)\s*\{[^}]*height:\s*var\(--settings-control-height\);/s,
    );
  });

  it("uses a unified surface and borderless pill-rounded navigation", () => {
    expect(settingsCss).toMatch(/--settings-surface:\s*var\(--surface\);/);
    expect(settingsCss).toMatch(
      /:root\[data-theme="light"\] \.settings-dialog\s*\{[^}]*--settings-surface:\s*var\(--canvas\);/s,
    );
    expect(appCss).not.toMatch(/\.settings-tab\[aria-selected="true"\]::after/);
    expect(settingsCss).toMatch(/@media \(max-width: 900px\)/);
    expect(settingsCss).toMatch(/@media \(max-width: 700px\)/);
    expect(settingsCss).toMatch(/@media \(max-width: 560px\)/);
  });
});
