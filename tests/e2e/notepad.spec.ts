import { expect, test, type Locator, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

/**
 * Browser-shell E2E flows (plan Task 13, Step 1).
 *
 * Each test seeds the in-memory DocumentPort by installing a JSON fixture on
 * window.__E2E_FIXTURE__ before the app loads; the app (VITE_E2E=1) builds a
 * MemoryDocumentPort from it and publishes it as window.__E2E_PORT__, so tests
 * can drive test hooks (updateFile/emitDiskEvent) and inspect writes. All
 * interactions go through the real CodeMirror DOM — no reducer calls.
 *
 * The fixture shape and the window.__E2E_FIXTURE__ / __E2E_PORT__ types come
 * from the shell itself (src/app/e2e.ts) via a type-only import: erased at
 * runtime, the fixture still travels as JSON through addInitScript, but the
 * shape can no longer drift from the app's expectations.
 */

/** Installs the fixture before page scripts run, then loads the shell. */
const seed = async (page: Page, fixture: E2eFixtureSpec) => {
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
};

const sessionWith = (...paths: string[]): E2eFixtureSpec["session"] => ({
  recent: [],
  openPaths: paths,
  activePath: paths.at(-1) ?? null,
  workspacePath: null,
});

const editorContent = (page: Page) => page.locator(".cm-content");
const viewModeToggle = (page: Page) =>
  page.locator(".editor-area .document-view-actions .view-mode-toggle");

/**
 * Browser-shell tests run on macOS CI but also on Linux. CodeMirror's `Mod-`
 * prefix maps to Meta on macOS and Control on Linux, so shortcut keys must
 * pick the modifier for the running platform. Pure native contenteditable
 * editing commands (word/line deletion) also differ per platform, so those
 * tests branch their key sequences while asserting the same final document.
 */
const isMac = process.platform === "darwin";
const modKey = isMac ? "Meta" : "Control";
/** `mod+s`, `mod+f`, `mod+v`, ... — the platform's primary shortcut. */
const modShortcut = (key: string) => `${modKey}+${key}`;
/**
 * Redo. CodeMirror binds `Mod-y` everywhere and also `Mod-Shift-z` (mac) /
 * `Ctrl-Shift-z` (linux). The `Ctrl-Shift-z` variant is unreliable in Chromium
 * on Linux (the browser's native editing layer reverts the document past the
 * last undo), so Linux uses the equally-bound `Ctrl+y`.
 */
const redoShortcut = isMac ? "Meta+Shift+z" : "Control+y";
/** Delete the word before the caret (browser-native editing commands). */
const deleteWordBackward = isMac ? "Alt+Backspace" : "Control+Backspace";
/** Delete the word after the caret (browser-native editing commands). */
const deleteWordForward = isMac ? "Alt+Delete" : "Control+Delete";
/** Delete everything before the caret back to the start of the line. */
const deleteToLineStart = isMac ? "Meta+Backspace" : "Control+Shift+Backspace";

const tableDocumentSource = [
  "Before untouched",
  "",
  "| Name | Note |",
  "| --- | --- |",
  "| Ada | old |",
  "",
  "After untouched",
  "",
].join("\n");

const markdownTable = (page: Page) => page.locator("table.md-table");
const markdownTableCell = (page: Page, index: number) =>
  markdownTable(page).locator(`[data-cell-index="${index}"]`);

const clickEditableTableCell = async (cell: Locator) => {
  await cell.click();
  await expect(cell).toBeFocused();
};

const placeTableCaret = async (cell: Locator, offset: number) => {
  await cell.evaluate((element, caretOffset) => {
    const text = element.firstChild;
    if (!text || text.nodeType !== Node.TEXT_NODE) {
      throw new Error("Expected a plain-text Markdown table cell");
    }
    const range = document.createRange();
    range.setStart(text, caretOffset);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, offset);
};

const placeCaretBeforeText = async (line: Locator, text: string) => {
  await line.evaluate((element, marker) => {
    const content = element.closest<HTMLElement>(".cm-content");
    const lineText = element.textContent ?? "";
    const targetOffset = lineText.indexOf(marker);
    if (!content || targetOffset < 0) {
      throw new Error(`Expected line marker: ${marker}`);
    }

    content.focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = targetOffset;
    let node = walker.nextNode();
    while (node && remaining > (node.nodeValue?.length ?? 0)) {
      remaining -= node.nodeValue?.length ?? 0;
      node = walker.nextNode();
    }
    if (!node) throw new Error(`Unable to place caret before: ${marker}`);

    const range = document.createRange();
    range.setStart(node, remaining);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, text);
};

test("keeps successive IME updates in one composition range", async ({
  page,
  context,
}) => {
  await seed(page, {
    files: [{ path: "/docs/ime.md", text: "# 汉堡（番茄蛋）\n" }],
    session: sessionWith("/docs/ime.md"),
  });

  const line = editorContent(page).locator(".cm-line").first();
  await line.click();
  await placeCaretBeforeText(line, "蛋");

  const cdp = await context.newCDPSession(page);
  try {
    for (const composition of ["c", "ch", "cha", "chao"]) {
      await cdp.send("Input.imeSetComposition", {
        text: composition,
        selectionStart: composition.length,
        selectionEnd: composition.length,
      });
      await expect(line).toContainText(`番茄${composition}蛋`);
    }
    await cdp.send("Input.imeSetComposition", {
      text: "cha",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await expect(line).toContainText("番茄cha蛋");

    await cdp.send("Input.insertText", { text: "炒" });
    await expect(line).toContainText("番茄炒蛋");

    await page.keyboard.press(modShortcut("s"));
    const writes = await page.evaluate(() =>
      (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
    );
    expect(writes).toEqual(["# 汉堡（番茄炒蛋）\n"]);
  } finally {
    await cdp.send("Input.imeSetComposition", {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
    await cdp.detach();
  }
});

test("opens two files, switches tabs, edits, and saves with Cmd+S", async ({
  page,
}) => {
  await seed(page, {
    files: [
      { path: "/docs/a.md", text: "# Alpha\n" },
      { path: "/docs/b.md", text: "# Beta\n" },
    ],
    chosenPaths: ["/docs/a.md", "/docs/b.md"],
  });

  await page.getByRole("button", { name: "打开文件", exact: true }).click();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(2);
  await expect(page.locator(".tab-list")).toHaveAttribute("data-motion-list", "tabs");
  await expect(tabs.nth(0)).toHaveAttribute("data-motion-item", "tab");
  // The last opened file is active; switching tabs swaps the editor document.
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(editorContent(page)).toContainText("Beta");
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(editorContent(page)).toContainText("Alpha");

  const selectedItem = tabs.nth(0).locator("..");
  const inactiveItem = tabs.nth(1).locator("..");
  await inactiveItem.hover();
  await expect(inactiveItem).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const curves = await selectedItem.evaluate((element) => ({
    left: getComputedStyle(element, "::before").backgroundImage,
    right: getComputedStyle(element, "::after").backgroundImage,
    accent: getComputedStyle(
      element.querySelector(".tab") as HTMLElement,
      "::after",
    ).content,
  }));
  expect(curves.left).toContain("radial-gradient");
  expect(curves.right).toContain("radial-gradient");
  expect(curves.accent).toBe("none");

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(8, 180);
  await expect(
    selectedItem.getByRole("button", { name: "新建文件" }),
  ).toHaveCount(0);
  const followingLeft = await inactiveItem.evaluate(
    (element) => element.getBoundingClientRect().left,
  );
  await selectedItem.hover();
  await expect(selectedItem).toHaveCSS("margin-right", "0px");
  expect(
    await inactiveItem.evaluate((element) => element.getBoundingClientRect().left),
  ).toBe(followingLeft);
  await page.mouse.move(8, 180);
  const close = inactiveItem.getByRole("button", { name: "关闭 b.md" });
  const create = inactiveItem.getByRole("button", { name: "新建文件" });
  await expect(close).toHaveCSS("opacity", "0");
  await expect(create).toHaveCSS("opacity", "0");
  await inactiveItem.hover();
  await expect(tabs.nth(1)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(close).toHaveCSS("opacity", "1");
  await expect(create).toHaveCSS("opacity", "1");
  await expect(inactiveItem).toHaveCSS("margin-right", "28px");
  await create.click();
  await expect(page.getByRole("tab", { name: "未命名" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await tabs.nth(0).click();
  await editorContent(page).click();
  await page.keyboard.type(" edited");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  await page.keyboard.press(modShortcut("s"));
  await expect(page.locator(".tab-dirty")).toHaveCount(0);

  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes.at(-1)).toContain("# Alpha");
  expect(writes.at(-1)).toContain("edited");
});

test("cancelling a dirty close keeps the tab and the edits", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/notes.md", text: "原始内容\n" }],
    session: sessionWith("/docs/notes.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.type("未保存的修改");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);

  await page.getByRole("button", { name: "关闭 notes.md" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("保存更改");
  await dialog.getByRole("button", { name: "取消" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(1);
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  await expect(content).toContainText("未保存的修改");
});

test("saving on a dirty close persists the edits and drops the recovery draft", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/notes.md", text: "原始内容\n" }],
    session: sessionWith("/docs/notes.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.type(" 已保存的修改");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  // The dirty tab persists a recovery draft after its 2s debounce.
  await page.waitForFunction(() => (window.__E2E_PORT__?.drafts ?? []).length === 1);

  await page.getByRole("button", { name: "关闭 notes.md" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("保存更改");
  await dialog.getByRole("button", { name: "保存" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes.at(-1)).toContain("原始内容");
  expect(writes.at(-1)).toContain("已保存的修改");
  // Saving made the tab clean, so its persisted draft is discarded too.
  await page.waitForFunction(() => (window.__E2E_PORT__?.drafts ?? []).length === 0);
});

test("discarding a dirty close closes the tab and drops its recovery draft", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/notes.md", text: "原始内容\n" }],
    session: sessionWith("/docs/notes.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.type("未保存的修改");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  await page.waitForFunction(() => (window.__E2E_PORT__?.drafts ?? []).length === 1);

  await page.getByRole("button", { name: "关闭 notes.md" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("保存更改");
  await dialog.getByRole("button", { name: "放弃" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  // Discarding the unsaved buffer also discards its persisted draft.
  await page.waitForFunction(() => (window.__E2E_PORT__?.drafts ?? []).length === 0);
});

test("types and pastes plain text into a Markdown table and saves exact source", async ({
  page,
  context,
}) => {
  await seed(page, {
    files: [{ path: "/docs/table.md", text: tableDocumentSource }],
    session: sessionWith("/docs/table.md"),
  });

  const content = editorContent(page);
  const table = markdownTable(page);
  await expect(table).toBeVisible();
  await expect(table).toHaveAttribute("role", "grid");
  await expect(table).toHaveAttribute("aria-label", "Markdown 表格");
  await expect(content).not.toContainText("| --- | --- |");

  await clickEditableTableCell(markdownTableCell(page, 2));
  await page.keyboard.type("|中文");
  await expect(markdownTableCell(page, 2)).toHaveText("Ada|中文");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);

  await context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    { origin: "http://localhost:1421" },
  );
  await page.evaluate(() =>
    navigator.clipboard.writeText("<b>x|y</b>\n下一行"),
  );
  await clickEditableTableCell(markdownTableCell(page, 3));
  await page.keyboard.press(modShortcut("v"));
  await expect(markdownTableCell(page, 3))
    .toHaveText("old<b>x|y</b> 下一行");
  await expect(markdownTableCell(page, 3).locator("*")).toHaveCount(0);

  await markdownTableCell(page, 3).press(modShortcut("s"));
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  const expected = [
    "Before untouched",
    "",
    "| Name | Note |",
    "| --- | --- |",
    String.raw`| Ada\|中文 | old<b>x\|y</b> 下一行 |`,
    "",
    "After untouched",
    "",
  ].join("\n");
  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes).toEqual([expected]);
});

test("deletes table-cell text with browser-supported native shortcuts and saves exact source", async ({
  page,
}) => {
  const deletionDocumentSource = [
    "Before untouched",
    "",
    "| Backspace | Delete | Option backward | Option forward | Command backward | Command forward |",
    "| --- | --- | --- | --- | --- | --- |",
    "| abc | def | alpha | bravo | charlie | delta |",
    "",
    "After untouched",
    "",
  ].join("\n");
  await seed(page, {
    files: [{ path: "/docs/table.md", text: deletionDocumentSource }],
    session: sessionWith("/docs/table.md"),
  });

  await expect(markdownTable(page)).toBeVisible();

  await clickEditableTableCell(markdownTableCell(page, 6));
  await placeTableCaret(markdownTableCell(page, 6), 3);
  await page.keyboard.press("Backspace");
  await expect(markdownTableCell(page, 6)).toHaveText("ab");

  await clickEditableTableCell(markdownTableCell(page, 7));
  await placeTableCaret(markdownTableCell(page, 7), 0);
  await page.keyboard.press("Delete");
  await expect(markdownTableCell(page, 7)).toHaveText("ef");

  await clickEditableTableCell(markdownTableCell(page, 8));
  await placeTableCaret(markdownTableCell(page, 8), 5);
  await page.keyboard.press(deleteWordBackward);
  await expect(markdownTableCell(page, 8)).toHaveText("");

  await clickEditableTableCell(markdownTableCell(page, 9));
  await placeTableCaret(markdownTableCell(page, 9), 0);
  await page.keyboard.press(deleteWordForward);
  await expect(markdownTableCell(page, 9)).toHaveText("");

  await clickEditableTableCell(markdownTableCell(page, 10));
  await placeTableCaret(markdownTableCell(page, 10), 7);
  await page.keyboard.press(deleteToLineStart);
  await expect(markdownTableCell(page, 10)).toHaveText("");

  // Chromium does not natively implement Meta+Delete in contenteditable; the
  // table widget unit contract covers event ownership, and packaged WKWebView
  // acceptance must verify its mutation manually.

  await page.keyboard.press(modShortcut("s"));
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  const expected = [
    "Before untouched",
    "",
    "| Backspace | Delete | Option backward | Option forward | Command backward | Command forward |",
    "| --- | --- | --- | --- | --- | --- |",
    "| ab | ef |  |  |  | delta |",
    "",
    "After untouched",
    "",
  ].join("\n");
  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes).toEqual([expected]);
});

test("clicking a reading-mode Markdown table body cell enters editing and saves exact source", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/table.md", text: tableDocumentSource }],
    session: sessionWith("/docs/table.md"),
  });

  const host = page.locator(".markdown-editor");
  const table = markdownTable(page);
  const bodyCell = markdownTableCell(page, 2);
  await expect(table).toBeVisible();

  await viewModeToggle(page).click();
  await expect(host).toHaveAttribute("data-view-mode", "reading");
  await expect(bodyCell).not.toHaveAttribute("contenteditable");

  await bodyCell.click();
  await expect(host).toHaveAttribute("data-view-mode", "editing");
  await expect(bodyCell).toBeFocused();

  await page.keyboard.type(" updated");
  await expect(bodyCell).toHaveText("Ada updated");
  await page.keyboard.press("Tab");
  await expect(markdownTableCell(page, 3)).toBeFocused();

  await page.keyboard.press(modShortcut("s"));
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  const expected = [
    "Before untouched",
    "",
    "| Name | Note |",
    "| --- | --- |",
    "| Ada updated | old |",
    "",
    "After untouched",
    "",
  ].join("\n");
  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes).toEqual([expected]);
});

test("scrolls an overflowing Markdown table with its dedicated slider", async ({
  page,
}) => {
  const source = [
    "| 标识 | 原处理 | 修正后 | 主要依据 | 补充说明 |",
    "| --- | --- | --- | --- | --- |",
    `| 93 | 多选 A、C、D | 多选 A、D | ${"用于验证横向滚动的主要依据".repeat(8)} | ${"需要完整显示的补充说明".repeat(6)} |`,
    "",
    "| 窄表 | 内容 |",
    "| --- | --- |",
    "| A | B |",
  ].join("\n");
  await seed(page, {
    files: [{ path: "/docs/wide-table.md", text: source }],
    session: sessionWith("/docs/wide-table.md"),
  });

  const frames = page.locator(".md-table-frame");
  await expect(frames).toHaveCount(2);
  const wide = frames.nth(0);
  const narrow = frames.nth(1);
  const slider = wide.getByRole("slider", { name: "横向滚动表格" });
  const scroll = wide.locator(".md-table-scroll");
  await expect(slider).toBeVisible();
  await expect(narrow.locator(".md-table-horizontal-slider")).toBeHidden();

  const maximum = await scroll.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(maximum).toBeGreaterThan(0);
  const bounds = await slider.boundingBox();
  expect(bounds).not.toBeNull();
  await slider.click({ position: { x: bounds!.width * 0.65, y: bounds!.height / 2 } });
  await expect.poll(() => scroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);

  await slider.focus();
  await page.keyboard.press("End");
  await expect.poll(() => scroll.evaluate((element) => element.scrollLeft))
    .toBe(maximum);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => scroll.evaluate((element) => element.scrollLeft))
    .toBe(maximum - 1);

  await scroll.evaluate((element) => {
    element.scrollLeft = 120;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(slider).toHaveValue("120");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("keeps wide tables inside the editor and drags a proportional thumb from either edge", async ({ page }) => {
  const headings = Array.from({ length: 10 }, (_, i) => "栏目 " + (i + 1));
  const source = [headings, headings.map(() => "---"), headings, headings]
    .map(row => "| " + row.join(" | ") + " |").join("\n");
  await page.setViewportSize({ width: 1080, height: 760 });
  await seed(page, {
    files: [{ path: "/docs/columns.md", text: source }],
    session: sessionWith("/docs/columns.md"),
  });
  const table = page.locator(".md-table");
  const slider = page.getByRole("slider", { name: "横向滚动表格" });
  const scroll = page.locator(".md-table-scroll");
  await expect(slider).toBeVisible();
  await expect(slider).toHaveCSS("border-top-width", "0px");
  await expect(table).toHaveCSS("border-left-width", "0px");
  await expect(table).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(table.locator("th").first()).toHaveCSS("border-right-width", "0px");
  await expect(table.locator("td").first()).toHaveCSS("border-bottom-width", "1px");
  await expect(table.locator("td").last()).toHaveCSS("border-bottom-width", "0px");
  const thumb = () => slider.evaluate(el => parseFloat(el.style.getPropertyValue("--table-thumb-width")));
  const fraction = () => scroll.evaluate(el => el.clientWidth / el.scrollWidth);
  const checkSize = async () => {
    await expect.poll(async () => Math.abs(await thumb() -
      await scroll.evaluate(el => el.clientWidth ** 2 / el.scrollWidth))).toBeLessThan(1);
  };
  await checkSize();
  const startWidth = await thumb();
  await page.setViewportSize({ width: 930, height: 760 });
  await expect.poll(thumb).toBeLessThan(startWidth);
  await checkSize();
  expect(await page.locator(".editor-column").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  const box = (await slider.boundingBox())!;
  const drag = async (offset: number, distance: number) => {
    const x = box.x + offset;
    const y = box.y + 3;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + distance, y, { steps: 6 });
    await page.mouse.up();
  };
  await drag(10, 42);
  const expected = 42 / await fraction();
  await expect.poll(async () => Math.abs(await scroll.evaluate(el => el.scrollLeft) - expected))
    .toBeLessThan(2);
  const previous = await scroll.evaluate(el => el.scrollLeft);
  await page.keyboard.down("Shift");
  await drag(42 + await thumb() - 10, 24);
  await page.keyboard.up("Shift");
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBe(previous + 24);
  await expect(slider).toHaveCSS("outline-style", "none");
  await slider.press("ArrowRight");
  await expect(slider).toHaveCSS("outline-style", "solid");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("navigates, appends, undoes, redoes, saves, and reads a Markdown table", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/table.md", text: tableDocumentSource }],
    session: sessionWith("/docs/table.md"),
  });

  const content = editorContent(page);
  const table = markdownTable(page);
  await expect(table).toBeVisible();
  await clickEditableTableCell(markdownTableCell(page, 2));
  await page.keyboard.type("|中文");

  await page.keyboard.press("Tab");
  await expect(markdownTableCell(page, 3)).toBeFocused();
  expect(
    await markdownTableCell(page, 3).evaluate((element) =>
      element.matches(":focus-visible")
    ),
  ).toBe(true);
  expect(
    await markdownTableCell(page, 3).evaluate((element) =>
      getComputedStyle(element).boxShadow
    ),
  ).not.toBe("none");

  await page.keyboard.press("Tab");
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("th, td")).toHaveCount(6);
  await expect(markdownTableCell(page, 4)).toBeFocused();

  await page.keyboard.press(modShortcut("z"));
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.locator("th, td")).toHaveCount(4);
  await expect(markdownTableCell(page, 2)).toHaveText("Ada|中文");
  await expect(markdownTableCell(page, 3)).toHaveText("old");

  await content.focus();
  await page.keyboard.press(redoShortcut);
  await expect(table.locator("tbody tr")).toHaveCount(2);
  await expect(table.locator("th, td")).toHaveCount(6);
  await expect(content).toBeFocused();
  await expect(markdownTableCell(page, 2)).toHaveText("Ada|中文");

  await page.keyboard.press(modShortcut("s"));
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  const expected = [
    "Before untouched",
    "",
    "| Name | Note |",
    "| --- | --- |",
    String.raw`| Ada\|中文 | old |`,
    "|  |  |",
    "",
    "After untouched",
    "",
  ].join("\n");
  const writes = await page.evaluate(() =>
    (window.__E2E_PORT__?.writes ?? []).map((write) => write.text),
  );
  expect(writes).toEqual([expected]);

  await viewModeToggle(page).click();
  await expect(table).toBeVisible();
  await expect(page.getByRole("table", { name: "Markdown 表格" })).toBeVisible();
  await expect(table).not.toHaveAttribute("role");
  await expect(table).toHaveAttribute("aria-label", "Markdown 表格");
  await expect(markdownTableCell(page, 2)).not.toHaveAttribute("role");
  await expect(markdownTableCell(page, 2))
    .not.toHaveAttribute("contenteditable");
  expect(
    await markdownTableCell(page, 2).evaluate((element) =>
      (element as HTMLElement).tabIndex
    ),
  ).toBe(-1);
  const textBeforeReadingInput = await table.textContent();
  // Reading mode intentionally hands primary table-cell clicks back to
  // editing; keep this check outside a cell. The focused view-mode button
  // must not turn ordinary keyboard input into a document change.
  await page.keyboard.type("must-not-land");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  await expect(table).toHaveText(textBeforeReadingInput!);
  expect(await page.evaluate(() => window.__E2E_PORT__?.writes.length ?? 0))
    .toBe(1);

  await viewModeToggle(page).click();
  await expect(table).toHaveAttribute("role", "grid");
  await expect(markdownTableCell(page, 2)).toHaveAttribute("role", "gridcell");
  await expect(markdownTableCell(page, 2))
    .toHaveAttribute("contenteditable", "true");
  expect(
    await markdownTableCell(page, 2).evaluate((element) =>
      (element as HTMLElement).tabIndex
    ),
  ).toBe(0);
});

test("switches between editing and reading modes", async ({
  page,
}) => {
  await seed(page, {
    files: [
      {
        path: "/docs/fmt.md",
        text: "前导语句\n\n**加粗文本** 普通\n\n$E = mc^2$\n",
      },
    ],
    session: sessionWith("/docs/fmt.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  const host = page.locator(".markdown-editor");
  const toggle = viewModeToggle(page);
  await expect(page.getByRole("button", { name: "展开右侧栏" })).toHaveAttribute("aria-expanded", "false");

  // Editing (default): live preview hides markers while the cursor is away.
  await expect(host).toHaveAttribute("data-view-mode", "editing");
  await expect(toggle).toHaveAccessibleName("编辑模式");
  await expect(toggle).toHaveAttribute("title", "切换到阅读模式");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".cm-live-preview-strong")).toBeVisible();
  await expect(content).not.toContainText("**");

  // Reading: fully rendered, markers never revealed, typing is rejected.
  await toggle.click();
  await expect(host).toHaveAttribute("data-view-mode", "reading");
  await expect(toggle).toHaveAccessibleName("阅读模式");
  await expect(toggle).toHaveAttribute("title", "切换到编辑模式");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "视图状态" })).toHaveCount(0);
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".cm-live-preview-strong")).toBeVisible();
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(content).not.toContainText("**");
  await content.click();
  await page.keyboard.type("x");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  await expect(content).not.toContainText("x");

  // Back to editing: editable again.
  await toggle.click();
  await expect(host).toHaveAttribute("data-view-mode", "editing");
  await expect(content).toHaveAttribute("contenteditable", "true");
  // Park the cursor in the first line, away from the strong node — a cursor
  // inside it would reveal the markers by design.
  await content.locator(".cm-line").first().click();
  await expect(content).not.toContainText("**");
});

test("checks task boxes and shows done text in the first click frame", async ({ page }) => {
  await seed(page, {
    files: [{ path: "/docs/tasks.md", text: "outside\n\n- [ ] todo\n\nend" }],
    session: sessionWith("/docs/tasks.md"),
  });

  const checkbox = page.locator(".cm-live-preview-task-checkbox");
  await checkbox.waitFor();
  const content = editorContent(page);
  await content.evaluate((element) => {
    element.addEventListener("click", (event) => {
      const input = event.target as HTMLInputElement;
      const done = input.closest(".cm-line")?.querySelector<HTMLElement>(
        ".cm-live-preview-task-done",
      );
      element.setAttribute("data-task-click-opacity", done ? getComputedStyle(done).opacity : "missing");
      requestAnimationFrame(() => {
        element.setAttribute("data-task-frame-checked", String(input.checked));
      });
    }, { once: true });
  });
  await checkbox.click();
  await expect(content).toHaveAttribute("data-task-frame-checked", "true");
  await expect(content).toHaveAttribute("data-task-click-opacity", "1");
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".cm-live-preview-task-done")).toHaveText("todo");

  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  await expect(page.locator(".cm-live-preview-task-done")).toHaveCount(0);
});

test("keeps a whole-document selection intact across scrolling, replacement and undo", async ({
  page,
}) => {
  const path = "/docs/long.md";
  const text = "# First\n\n" + Array.from(
    { length: 1500 },
    (_, index) => `**中文🌿** and $x$ line ${index}\n\n`,
  ).join("") + "## Last";
  await seed(page, { files: [{ path, text }], session: sessionWith(path) });
  const content = editorContent(page);
  await expect(content.locator(".md-math").first()).toBeVisible();
  await content.focus();
  await page.keyboard.press(modShortcut("a"));
  await expect(content.locator(".md-math")).toHaveCount(0);
  await page.locator(".cm-scroller").evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  // CodeMirror may keep both selection edges mounted offscreen.
  await expect(content).toContainText(/\*\*中文🌿\*\* and \$x\$ line 7\d\d/);
  await page.keyboard.insertText("# New");
  await page.keyboard.press(modShortcut("s"));
  await page.waitForFunction(() => window.__E2E_PORT__?.writes.length === 1);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes[0].text)).toBe("# New");

  await page.keyboard.press(modShortcut("z"));
  await page.keyboard.press(modShortcut("s"));
  await page.waitForFunction(() => window.__E2E_PORT__?.writes.length === 2);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes[1].text)).toBe(text);
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.getByRole("treeitem", { name: "Last" })).toHaveCount(1);
});

test("opens, navigates, collapses, and resizes the document outline", async ({
  page,
}) => {
  await seed(page, {
    files: [
      {
        path: "/docs/outline.md",
        text: [
          "# 第一章",
          "开场",
          "## 第一节",
          "内容",
          "### 细节",
          "更多内容",
          "# 第二章",
          "## 第二节",
          "结尾",
        ].join("\n"),
      },
    ],
    session: {
      ...sessionWith("/docs/outline.md")!,
      outline: { width: 336 },
    },
  });

  const outlineToggle = page.getByRole("button", { name: "展开右侧栏" });
  await expect(outlineToggle).toHaveAttribute("aria-expanded", "false");

  await outlineToggle.click();
  const outline = page.getByRole("complementary", { name: "大纲侧栏" });
  await expect(outline).toBeVisible();
  await expect(viewModeToggle(page)).toBeVisible();
  await expect(page.locator(".app-header .view-mode-toggle")).toHaveCount(0);
  await expect(outline.locator(".view-mode-toggle")).toHaveCount(0);
  await expect(page.locator(".app-header .right-sidebar-toggle")).toBeVisible();
  await expect(outline).toHaveCSS("width", "336px");
  await expect(outline).toHaveCSS("border-top-left-radius", "0px");
  await expect(outline).toHaveCSS("border-bottom-left-radius", "0px");
  const outlineCurves = await outline.locator("..").evaluate((element) => ({
    top: getComputedStyle(element, "::before").backgroundImage,
    bottom: getComputedStyle(element, "::after").backgroundImage,
  }));
  expect(outlineCurves.top).toContain("radial-gradient");
  expect(outlineCurves.bottom).toBe("none");
  await expect(outline.locator(".outline-content")).toHaveAttribute(
    "data-motion-list",
    "outline",
  );
  await expect(outline.getByRole("treeitem")).toHaveCount(5);
  await expect(outline.locator("[data-motion-item]")).toHaveCount(5);

  await outline.getByRole("treeitem", { name: "第一节" }).click();
  await expect(editorContent(page)).toBeFocused();

  const tools = outline.getByRole("toolbar", { name: "大纲工具" });
  await tools.hover();
  await tools.getByRole("button", { name: "全部折叠" }).click();
  await expect(outline.getByRole("treeitem", { name: "第一节" })).toHaveCount(0);
  await expect(outline.getByRole("treeitem", { name: "第二节" })).toHaveCount(0);
  const expandAllButton = tools.getByRole("button", { name: "全部展开" });
  await expect(expandAllButton).toBeEnabled();

  await expandAllButton.click();
  await expect(outline.getByRole("treeitem", { name: "第一节" })).toBeVisible();
  await tools.getByRole("button", { name: "全部折叠" }).click();
  await expect(outline.getByRole("treeitem", { name: "第一节" })).toHaveCount(0);

  await outline.getByRole("button", { name: "展开 第二章" }).click();
  await expect(outline.getByRole("treeitem", { name: "第二节" })).toBeVisible();

  const resizer = page.getByRole("slider", { name: "调整大纲宽度" });
  const box = await resizer.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + 3, box!.y + 60);
  await page.mouse.down();
  await page.mouse.move(box!.x - 41, box!.y + 60);
  await page.mouse.up();
  await expect(outline).toHaveCSS("width", "380px");

  await page.getByRole("button", { name: "收起右侧栏" }).click();
  await expect(outlineToggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#app-outline")).toHaveAttribute("inert", "");
  await expect(viewModeToggle(page)).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "展开右侧栏" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("renders valid LaTeX and flags invalid LaTeX without blocking edits", async ({
  page,
}) => {
  await seed(page, {
    files: [
      {
        path: "/docs/math.md",
        text: [
          "其中$x$是变量，$y$表示输出，还有$面积 = \\pi r^2$与\\(z^2\\)。",
          "",
          "推导如下：",
          "$$E = mc^2$$",
          "",
          "| 公式 | 含义 |",
          "| --- | --- |",
          "| $a^2 + b^2 = c^2$ | 勾股定理 |",
          "| $\\ce{H2O}$ | 水分子 |",
          "",
          "$\\notarealcommand$",
          "",
        ].join("\n"),
      },
    ],
    session: sessionWith("/docs/math.md"),
  });

  await editorContent(page).waitFor();
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.locator(".md-math-block .katex-display")).toHaveCount(1);
  await expect(markdownTable(page).locator(".md-math .katex")).toHaveCount(2);
  await expect(page.locator(".md-math-error")).toHaveCount(1);
  await expect(page.locator(".md-math-error").first()).toBeVisible();

  // Clicking a rendered math cell reveals its raw source for editing, and
  // blurring restores the KaTeX display.
  const mathCell = markdownTableCell(page, 2);
  await clickEditableTableCell(mathCell);
  await expect(mathCell).toContainText("$a^2 + b^2 = c^2$");

  // A broken formula must not block editing or saving the rest of the document.
  await editorContent(page).focus();
  await expect(mathCell.locator(".katex")).toBeVisible();
  await page.keyboard.type("x");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
});

test("finds and replaces text in the current document", async ({ page }) => {
  await seed(page, {
    files: [{ path: "/docs/search.md", text: "foo 一\n\nbar foo\n" }],
    session: sessionWith("/docs/search.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.press(modShortcut("f"));
  const panel = page.locator(".cm-panel.cm-search");
  await panel.waitFor();
  await panel.locator('input[name="search"]').fill("foo");
  await page.keyboard.press("Enter");
  await panel.locator('input[name="replace"]').fill("baz");
  await panel.locator('button[name="replaceAll"]').click();

  await expect(content).toContainText("baz 一");
  await expect(content).toContainText("bar baz");
  await expect(content).not.toContainText("foo");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-panel.cm-search")).toHaveCount(0);
});

test("opens the folder drawer and opens a file from the tree", async ({
  page,
}) => {
  await seed(page, {
    files: [
      { path: "/docs/readme.md", text: "# 说明\n" },
      { path: "/docs/notes/a.md", text: "# 笔记 A\n" },
    ],
    workspace: { path: "/docs", title: "docs" },
  });

  const sidebar = page.locator('aside[aria-label="侧栏"]');
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole("button", { name: "打开文件夹（文件列表）" }).click();
  await expect(sidebar.locator(".file-tree")).toHaveAttribute(
    "data-motion-list",
    "files",
  );

  await sidebar
    .getByRole("treeitem", { name: "notes" })
    .locator(".file-tree-name")
    .click();
  const fileRow = sidebar.getByRole("treeitem", { name: "a.md", exact: true });
  const fileName = fileRow.locator(".file-tree-name");
  await expect(fileName).toHaveText("a");
  await expect(fileName).toHaveAttribute("title", "a.md");
  await fileName.click();
  await expect(page.getByRole("tab", { name: "a.md" })).toHaveCount(1);
  await expect(page.getByRole("tab", { name: "a.md" })).toHaveAttribute(
    "data-motion-item",
    "tab",
  );
  await expect(editorContent(page)).toContainText("笔记 A");

  await fileRow.hover();
  await expect(fileRow.getByRole("button", { name: "重命名" })).toHaveCount(0);
  await expect(fileRow.getByRole("button", { name: "移到废纸篓" })).toHaveCount(0);
  await fileRow.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "重命名" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "移到废纸篓" })).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(sidebar.getByRole("button", { name: "筛选文件" })).toHaveCount(0);
  await expect(fileRow.locator(".file-tree-file-icon")).toHaveCount(0);
  await expect(fileRow).toHaveCSS("padding-left", "36px");
  await expect(fileRow).toHaveCSS("height", "35px");
  await expect(fileRow).toHaveCSS("padding-block", "0px");
  await expect(page.locator(".sidebar-rail")).toHaveCSS("width", "260px");
  await expect(page.locator(".app-header-leading")).toHaveCSS("width", "304px");
  await expect(page.locator(".app-header")).toHaveCSS("transform", "none");

  const layout = await page.evaluate(() => {
    const tabRow = document.querySelector(".document-tabs-bar");
    const editor = document.querySelector(".editor-area");
    const rail = document.querySelector(".activity-rail");
    const sidebar = document.querySelector(".sidebar");
    const panelRail = document.querySelector(".sidebar-rail");
    const header = document.querySelector(".app-header");
    const title = document.querySelector(".document-title");
    const selected = document.querySelector(
      '.tab-item:has(.tab[aria-selected="true"])',
    );
    const list = document.querySelector(".tab-list");
    if (!tabRow || !editor || !rail || !sidebar || !panelRail || !header || !title || !selected || !list) {
      throw new Error("editor tab layout missing");
    }
    return {
      tabLeft: tabRow.getBoundingClientRect().left,
      tabTop: tabRow.getBoundingClientRect().top,
      tabBottom: tabRow.getBoundingClientRect().bottom,
      editorLeft: editor.getBoundingClientRect().left,
      railRight: rail.getBoundingClientRect().right,
      sidebarRight: sidebar.getBoundingClientRect().right,
      headerTop: header.getBoundingClientRect().top,
      headerBottom: header.getBoundingClientRect().bottom,
      titleTop: title.getBoundingClientRect().top,
      curveClearance:
        selected.getBoundingClientRect().left - list.getBoundingClientRect().left,
      selectedBackground: getComputedStyle(selected).backgroundColor,
      editorBackground: getComputedStyle(editor).backgroundColor,
      sidebarTopRadius: getComputedStyle(sidebar).borderTopRightRadius,
      sidebarBottomRadius: getComputedStyle(sidebar).borderBottomRightRadius,
      panelTopCurve: getComputedStyle(panelRail, "::before").backgroundImage,
      panelBottomCurve: getComputedStyle(panelRail, "::after").backgroundImage,
    };
  });
  expect(layout.tabLeft).toBe(layout.editorLeft);
  expect(layout.tabLeft).toBeGreaterThan(layout.railRight);
  expect(layout.tabLeft).toBeGreaterThanOrEqual(layout.sidebarRight);
  expect(layout.tabTop).toBe(layout.headerTop);
  expect(layout.tabBottom).toBe(layout.headerBottom);
  expect(layout.titleTop).toBe(layout.headerBottom);
  expect(layout.curveClearance).toBeGreaterThanOrEqual(12);
  expect(layout.selectedBackground).toBe(layout.editorBackground);
  expect(layout.sidebarTopRadius).toBe("0px");
  expect(layout.sidebarBottomRadius).toBe("0px");
  expect(layout.panelTopCurve).toContain("radial-gradient");
  expect(layout.panelBottomCurve).toBe("none");

  const quickSwitch = page
    .getByRole("navigation", { name: "活动栏" })
    .getByRole("button", { name: "打开快速切换" });
  await quickSwitch.hover();
  await expect(quickSwitch).toHaveCSS("transform", "none");

  // The drawer stays manually collapsible.
  const sidebarRail = sidebar.locator("..");
  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(sidebar).toHaveAttribute("aria-hidden", "true");
  await expect(sidebar).toHaveAttribute("inert", "");
  await expect(sidebarRail).toHaveAttribute("data-collapsed", "true");
  await expect(sidebarRail).toHaveCSS("width", "0px");
  await page.getByRole("button", { name: "展开侧栏" }).click();
  await expect(page.locator('aside[aria-label="侧栏"]')).toBeVisible();
  await expect(sidebarRail).toHaveAttribute("data-collapsed", "false");
  await expect(sidebarRail).toHaveCSS("width", "260px");
});

test("previews folder counts and unsaved notes on hover without switching tabs", async ({ page }) => {
  const notePath = "/docs/drafts/one.markdown";
  const activePath = "/docs/current.md";
  await seed(page, {
    files: [
      { path: activePath, text: "Current note" },
      { path: notePath, text: "Saved version" },
      { path: "/docs/drafts/sub/two.md", text: "Nested note" },
    ],
    workspace: { path: "/docs", title: "docs" },
    session: {
      workspacePath: "/docs",
      activePath: notePath,
      recent: [],
      openPaths: [activePath, notePath],
    },
  });
  const editor = editorContent(page);
  await expect(editor).toContainText("Saved version");
  await editor.click();
  await page.keyboard.press(modShortcut("a"));
  await page.keyboard.insertText("Unsaved version");
  const active = page.getByRole("tab", { name: "current.md", exact: true });
  await active.click();
  await expect(editor).toContainText("Current note");

  const folder = page.getByRole("treeitem", { name: "drafts", exact: true });
  const tooltip = page.getByRole("tooltip");
  await folder.hover();
  await expect(tooltip).toContainText("1 个文件，1 个文件夹");
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await folder.click();
  const note = page.getByRole("treeitem", { name: "one.markdown", exact: true });
  await expect(note.locator(".file-tree-name")).toHaveText("one");
  await note.hover();
  await expect(tooltip).toBeHidden();
  await page.keyboard.down(modKey);
  try {
    await expect(tooltip).toContainText("Unsaved version");
    await expect(tooltip).not.toContainText("Saved version");
    await expect(tooltip).toBeInViewport({ ratio: 1 });
  } finally {
    await page.keyboard.up(modKey);
  }
  await expect(tooltip).toBeHidden();
  await expect(active).toHaveAttribute("aria-selected", "true");
  await expect(editor).toContainText("Current note");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
});

test("surfaces an external conflict and keeps local edits", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/conflict.md", text: "本地版本\n" }],
    session: sessionWith("/docs/conflict.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.type(" 本地修改");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);

  // Another process rewrites the file underneath the dirty tab.
  await page.evaluate(() => {
    window.__E2E_PORT__?.updateFile("/docs/conflict.md", "磁盘版本\n", "disk-v2", 2);
    window.__E2E_PORT__?.emitDiskEvent({
      kind: "changed",
      path: "/docs/conflict.md",
      modifiedUnixMs: 2,
      version: "disk-v2",
    });
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("文件已在磁盘上更改");
  await dialog.getByRole("button", { name: "保留当前版本" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(content).toContainText("本地修改");
  await expect(content).not.toContainText("磁盘版本");
});

test("loads the disk version through the conflict dialog, replacing local edits", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/conflict.md", text: "本地版本\n" }],
    session: sessionWith("/docs/conflict.md"),
  });

  const content = editorContent(page);
  await content.waitFor();
  await content.click();
  await page.keyboard.type(" 本地修改");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);

  // Another process rewrites the file underneath the dirty tab.
  await page.evaluate(() => {
    window.__E2E_PORT__?.updateFile("/docs/conflict.md", "磁盘版本\n", "disk-v2", 2);
    window.__E2E_PORT__?.emitDiskEvent({
      kind: "changed",
      path: "/docs/conflict.md",
      modifiedUnixMs: 2,
      version: "disk-v2",
    });
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("文件已在磁盘上更改");
  await dialog.getByRole("button", { name: "载入磁盘版本" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(content).toContainText("磁盘版本");
  await expect(content).not.toContainText("本地修改");
  // Reloaded from disk, so the buffer matches the saved text again.
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("offers recovery drafts on launch and restores one explicitly", async ({
  page,
}) => {
  await seed(page, {
    drafts: [
      {
        draftId: "draft-1",
        originalPath: "/docs/lost.md",
        title: "lost.md",
        text: "崩溃前未保存的内容\n",
        hasUtf8Bom: false,
        newline: "lf",
        savedTextHash: "hash-1",
        savedVersion: "v1",
      },
    ],
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("恢复未保存的更改");
  await dialog.getByRole("button", { name: "查看源码" }).click();
  await expect(dialog).toContainText("崩溃前未保存的内容");
  await dialog.getByRole("button", { name: "恢复" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(editorContent(page)).toContainText("崩溃前未保存的内容");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
});

test("discarding a recovery draft removes it from the port and closes the dialog", async ({
  page,
}) => {
  await seed(page, {
    drafts: [
      {
        draftId: "draft-1",
        originalPath: "/docs/lost.md",
        title: "lost.md",
        text: "崩溃前未保存的内容\n",
        hasUtf8Bom: false,
        newline: "lf",
        savedTextHash: "hash-1",
        savedVersion: "v1",
      },
    ],
  });

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("恢复未保存的更改");
  await dialog.getByRole("button", { name: "丢弃" }).click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The draft is deleted on the port, not merely hidden in the dialog.
  await page.waitForFunction(() => (window.__E2E_PORT__?.drafts ?? []).length === 0);
  // Nothing was restored, so no tab appears.
  await expect(page.getByRole("tab")).toHaveCount(0);
});
