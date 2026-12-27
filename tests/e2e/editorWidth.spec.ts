import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

/**
 * Reading-column layout regression coverage (the proportional-scaling change
 * in src/theme/app.css): the .cm-content column is centered inside the
 * .cm-scroller, grows with the window up to a cap (1.6x the base preference),
 * keeps a margin on both edges on narrow windows, and the scroller runs
 * edge-to-edge so the vertical scrollbar rides the window edge instead of
 * the text column.
 *
 * Fixture/seeding mirrors tests/e2e/notepad.spec.ts: the JSON fixture is
 * installed on window.__E2E_FIXTURE__ before the app loads, and the app
 * (VITE_E2E=1) builds a MemoryDocumentPort from it. The fixture shape is the
 * shell's E2eFixtureSpec (type-only import from src/app/e2e.ts). The default
 * "内容宽度" preference (--editor-content-width) is 760px.
 *
 * Geometry is measured with getBoundingClientRect() (border boxes) plus the
 * scroller's clientWidth (excludes the scrollbar gutter), so margins are
 * compared against the scroller's content box — the box the column actually
 * centers within via margin-inline: auto — and stay correct whether or not
 * the vertical scrollbar takes space. Assertions tolerate a few px of slack
 * for scrollbar and rounding differences.
 */

/** Installs the fixture before page scripts run, then loads the shell. */
const seed = async (page: Page, fixture: E2eFixtureSpec) => {
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
};

const sessionWith = (...paths: string[]): NonNullable<E2eFixtureSpec["session"]> => ({
  recent: [],
  openPaths: paths,
  activePath: paths.at(-1) ?? null,
  workspacePath: null,
});

interface ColumnMetrics {
  width: number;
  leftMargin: number;
  rightMargin: number;
  scrollerRight: number;
  editorRight: number;
}

const measureColumn = (page: Page) =>
  page.evaluate((): ColumnMetrics => {
    const editor = document.querySelector<HTMLElement>(".markdown-editor");
    const scroller = document.querySelector<HTMLElement>(
      ".markdown-editor .cm-scroller",
    );
    const content = document.querySelector<HTMLElement>(
      ".markdown-editor .cm-content",
    );
    if (!editor || !scroller || !content) {
      throw new Error("editor layout not ready");
    }
    const scrollerRect = scroller.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const contentBoxRight = scrollerRect.left + scroller.clientWidth;
    return {
      width: contentRect.width,
      leftMargin: contentRect.left - scrollerRect.left,
      rightMargin: contentBoxRight - contentRect.right,
      scrollerRight: scrollerRect.right,
      editorRight: editor.getBoundingClientRect().right,
    };
  });

/** The column is centered: its auto margins are within a few px of equal. */
const expectCentered = (metrics: ColumnMetrics) => {
  expect(Math.abs(metrics.leftMargin - metrics.rightMargin)).toBeLessThanOrEqual(2);
};

/** The scroller runs edge-to-edge, so the scrollbar rides the window edge. */
const expectEdgeToEdgeScroller = (metrics: ColumnMetrics) => {
  expect(Math.abs(metrics.scrollerRight - metrics.editorRight)).toBeLessThanOrEqual(1);
};

const columnDocument = ["# 宽度", "", "内容", ""].join("\n");

test("centers the reading column at the default viewport with at least the base width", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/width.md", text: columnDocument }],
    session: sessionWith("/docs/width.md"),
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  const metrics = await measureColumn(page);

  // The base preference is 760px; at 1280 the 68% share exceeds it, so the
  // column is at least that wide.
  expect(metrics.width).toBeGreaterThanOrEqual(700);
  expectCentered(metrics);
  expectEdgeToEdgeScroller(metrics);
});

test("scales the column up with the window but caps it on ultra-wide viewports", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/width.md", text: columnDocument }],
    session: sessionWith("/docs/width.md"),
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  const defaultMetrics = await measureColumn(page);

  await page.setViewportSize({ width: 2100, height: 900 });
  const wideMetrics = await measureColumn(page);

  // The column grows proportionally with the window...
  expect(wideMetrics.width).toBeGreaterThan(defaultMetrics.width);
  // ...but never above 1.6x the 760px base (1216px); a few px of slack for
  // rounding. This is the proportional-scaling regression guard.
  expect(wideMetrics.width).toBeLessThanOrEqual(1224);
  expectCentered(wideMetrics);
  expectEdgeToEdgeScroller(wideMetrics);
});

test("keeps a margin on both edges at a narrow viewport and keeps the scrollbar at the window edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: columnDocument }],
    session: sessionWith("/docs/width.md"),
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  const metrics = await measureColumn(page);

  // On narrow windows the column shrinks (or falls back to the base width)
  // instead of touching the edges; 24px is the CSS target, allow a few px.
  expect(metrics.leftMargin).toBeGreaterThanOrEqual(19);
  expect(metrics.rightMargin).toBeGreaterThanOrEqual(19);
  expectEdgeToEdgeScroller(metrics);
});

// Snapshot the *first* frame scheduled after the final pointer event. WebKit
// can finish mouse.move before the editor's queued width write. Register this
// observer after pointerdown, behind the shell's own pointermove handler.
async function dragFrame(page: Page, x: number, y: number, delta: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  const handle = await page.evaluateHandle(target => ({
    frame: new Promise<{ sidebarRight: number; tabsLeft: number; railLeft: number; panelRight: number }>(resolve => {
      const sample = (event: PointerEvent) => {
        if (Math.abs(event.clientX - target) > 0.5) return;
        window.removeEventListener("pointermove", sample);
        requestAnimationFrame(() => {
          const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          resolve({
            sidebarRight: bounds(".sidebar").right,
            tabsLeft: bounds(".document-tabs-bar").left,
            railLeft: bounds(".outline-rail").left,
            panelRight: bounds(".outline-sidebar").right,
          });
        });
      };
      window.addEventListener("pointermove", sample);
    }),
  }), x + delta);
  try {
    await page.mouse.move(x + delta, y, { steps: 6 });
    return await handle.evaluate(result => result.frame);
  } finally {
    await page.mouse.up();
    await handle.dispose();
  }
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`moves the tab bar in the same frame as a live sidebar resize (${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await seed(page, {
      files: [{ path: "/docs/width.md", text: columnDocument }],
      workspace: { path: "/docs", title: "docs" },
      session: { ...sessionWith("/docs/width.md"), workspacePath: "/docs" },
    });
    const sidebar = page.getByRole("complementary", { name: "侧栏" });
    const resizer = page.getByRole("slider", { name: "调整侧栏宽度" });
    const tabsBar = page.locator(".document-tabs-bar");
    await expect(resizer).toBeVisible();
    await expect(sidebar).toHaveCSS("width", "260px");
    await expect(page.locator(".app-header")).toHaveCSS("transform", "none");

    const initialTabs = await tabsBar.boundingBox();
    const handle = await resizer.boundingBox();
    if (!initialTabs || !handle) throw new Error("resize layout not ready");
    const rect = await dragFrame(page, handle.x + handle.width / 2, handle.y + 180, 72);
    expect(Math.abs(rect.sidebarRight - rect.tabsLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.tabsLeft - initialTabs.x - 72)).toBeLessThanOrEqual(1);
    await expect(tabsBar).toBeVisible();
    await expect(sidebar).toHaveCSS("width", "332px");
  });
}

test("the chat panel stays flush with the window on the first reduced-motion drag frame", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page, {
    files: [{path:"/docs/width.md", text:columnDocument}],
    session: sessionWith("/docs/width.md"),
  });
  await page.getByRole("navigation", { name: "活动栏" })
    .getByRole("button", { name: "Ask Opus" }).click();
  await expect(page.getByRole("textbox",{name:"给 Ask Opus 发消息"})).toBeVisible();
  const slider = page.getByRole("slider",{name:"调整 Ask Opus 宽度"});
  const handle = await slider.boundingBox();
  if (!handle) throw new Error("assistant not open");
  const x = handle.x + handle.width / 2;
  const rect = await dragFrame(page, x, handle.y + 180, -72);
  expect(Math.abs(rect.railLeft - (x - 72))).toBeLessThanOrEqual(1);
  expect(Math.abs(rect.panelRight - page.viewportSize()!.width)).toBeLessThanOrEqual(1);
  await expect(slider).toHaveAttribute("aria-valuenow", "440");
});

/* ---------- Shell panel layout: editor floor and panel caps ---------- */

const longDocument = [
  "# 宽度",
  "",
  ...Array.from({ length: 80 }, (_, index) => `段落 ${index + 1}：这是一行用于滚动测试的内容。`),
  "",
].join("\n");

const sidebarPreferences = (width: number, collapsed = false) => ({
  collapsed,
  tabsSectionCollapsed: false,
  filesSectionCollapsed: false,
  width,
});

interface ShellMetrics {
  editorWidth: number;
  sidebarWidth: number;
  outlineWidth: number;
  overflow: number;
  titleTextLeft: number;
  lineTextLeft: number;
}

/**
 * Measures the shell's horizontal geometry in the browser: the editor column
 * (the floor under test), both panel rails (the aside keeps its width while
 * the rail is collapsed, so the rail is the visible width), page overflow,
 * and the x of the first body-text glyph vs. the document title's first glyph.
 */
const measureShell = (page: Page): Promise<ShellMetrics> =>
  page.evaluate((): ShellMetrics => {
    const rect = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return null;
      return element.getBoundingClientRect();
    };
    const inlineInset = (element: HTMLElement | null) => {
      if (!element) return 0;
      const style = getComputedStyle(element);
      return parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
    };
    const button = document.querySelector<HTMLElement>(".document-title-button");
    const line = document.querySelector<HTMLElement>(".markdown-editor .cm-line");
    const editor = rect(".editor-column");
    const sidebar = rect(".sidebar-rail");
    const outline = rect(".outline-rail");
    return {
      editorWidth: editor ? Math.round(editor.width) : -1,
      sidebarWidth: sidebar ? Math.round(sidebar.width) : -1,
      outlineWidth: outline ? Math.round(outline.width) : -1,
      overflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      titleTextLeft:
        (button?.getBoundingClientRect().left ?? -1) + inlineInset(button),
      lineTextLeft:
        (line?.getBoundingClientRect().left ?? -1) + inlineInset(line),
    };
  });

test("keeps the editor floor with a restored 600px explorer at 680px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 680, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      ...sessionWith("/docs/width.md"),
      workspacePath: "/docs",
      sidebar: sidebarPreferences(600),
    },
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  // 680 - 44 (activity rail) - 320 (editor floor) = 316px of panel room.
  await expect(page.locator(".sidebar-rail")).toHaveCSS("width", "316px");
  const metrics = await measureShell(page);
  expect(metrics.editorWidth).toBeGreaterThanOrEqual(320);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  // The title text starts on the same vertical line as the body text (both
  // use the .cm-line 2px inline inset).
  expect(Math.abs(metrics.titleTextLeft - metrics.lineTextLeft)).toBeLessThanOrEqual(1);
});

test("reclaims the outline at 680px and restores it when widened", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      ...sessionWith("/docs/width.md"),
      workspacePath: "/docs",
    },
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".right-sidebar-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect((await measureShell(page)).editorWidth).toBeGreaterThanOrEqual(320);

  await page.setViewportSize({ width: 680, height: 800 });
  await expect(page.locator(".right-sidebar-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const narrowed = await measureShell(page);
  expect(narrowed.sidebarWidth).toBe(260);
  expect(narrowed.editorWidth).toBeGreaterThanOrEqual(320);
  expect(narrowed.overflow).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(page.locator(".right-sidebar-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect((await measureShell(page)).editorWidth).toBeGreaterThanOrEqual(320);
});

test("caps a panel drag by the other panel and the editor floor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      ...sessionWith("/docs/width.md"),
      workspacePath: "/docs",
    },
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "300px");
  const resizer = page.getByRole("slider", { name: "调整侧栏宽度" });
  // 1000 - 44 - 320 (editor) - 300 (outline) = 336px.
  await expect(resizer).toHaveAttribute("aria-valuemax", "336");
  const handle = await resizer.boundingBox();
  if (!handle) throw new Error("sidebar resizer not ready");

  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 600, handle.y + 200, {
    steps: 8,
  });
  await page.mouse.up();

  await expect(page.locator(".sidebar-rail")).toHaveCSS("width", "336px");
  await expect(resizer).toHaveAttribute("aria-valuemax", "336");
  const metrics = await measureShell(page);
  expect(metrics.editorWidth).toBeGreaterThanOrEqual(320);
  expect(metrics.editorWidth).toBeLessThanOrEqual(321);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
});

test("keeps a manually opened 600px outline inside the editor floor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 680, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    session: {
      ...sessionWith("/docs/width.md"),
      outline: { width: 600 },
    },
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "316px");
  // Opening the outline made the explorer give way.
  await expect(page.locator(".sidebar-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const metrics = await measureShell(page);
  expect(metrics.editorWidth).toBeGreaterThanOrEqual(320);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
});

test("folds the title, keeps it folded across outline republications, and restores it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    session: sessionWith("/docs/width.md"),
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  // The outline panel is opened up front so its re-publish is observable.
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.getByRole("treeitem", { name: "宽度" })).toBeVisible();
  await expect(page.locator(".document-title")).not.toHaveAttribute(
    "data-compact",
    "true",
  );
  await page.evaluate(() => {
    const scroller = document.querySelector(".cm-scroller");
    if (!scroller) throw new Error("scroller missing");
    scroller.scrollTop = 600;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator(".document-title")).toHaveAttribute(
    "data-compact",
    "true",
  );
  await expect
    .poll(() =>
      page
        .locator(".document-title")
        .evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBeLessThan(2);

  // Move inside the 72–96px hysteresis band (not back to the top), then type
  // a new heading at the visible caret. The outline republish that follows
  // must only refresh the active heading; it must not pop the title back.
  await page.evaluate(() => {
    const scroller = document.querySelector(".cm-scroller");
    if (!scroller) throw new Error("scroller missing");
    scroller.scrollTop = 84;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator(".document-title")).toHaveAttribute(
    "data-compact",
    "true",
  );
  const scrollerBox = await page.locator(".cm-scroller").boundingBox();
  if (!scrollerBox) throw new Error("scroller box missing");
  await page.mouse.click(
    scrollerBox.x + scrollerBox.width / 2,
    scrollerBox.y + 220,
  );
  await page.keyboard.press("Enter");
  await page.keyboard.type("## 滞后测试");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("treeitem", { name: "滞后测试" })).toBeVisible();
  await expect(page.locator(".document-title")).toHaveAttribute(
    "data-compact",
    "true",
  );

  await page.evaluate(() => {
    const scroller = document.querySelector(".cm-scroller");
    if (!scroller) throw new Error("scroller missing");
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(page.locator(".document-title")).not.toHaveAttribute(
    "data-compact",
    "true",
  );
});

test("marks the active file with bold text and a dot while keeping the outline selection filled", async ({
  page,
}) => {
  await seed(page, {
    files: [
      { path: "/docs/a.md", text: "# Alpha\n\n## Beta\n\nBody" },
      { path: "/docs/b.md", text: "# Second" },
    ],
    workspace: { path: "/docs", title: "docs" },
    session: {
      ...sessionWith("/docs/a.md"),
      workspacePath: "/docs",
    },
  });

  const selectedFile = page.getByRole("treeitem", { name: "a.md" });
  await expect(selectedFile).toHaveAttribute("aria-selected", "true");
  await expect(selectedFile).toHaveCSS("box-shadow", "none");
  await expect(selectedFile).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(selectedFile.locator(".file-tree-name")).toHaveCSS("font-weight", "600");
  const dot = await selectedFile.locator(".file-tree-file-spacer").evaluate((spacer) => {
    const style = getComputedStyle(spacer, "::before");
    return { width: parseFloat(style.width), height: parseFloat(style.height), fill: style.backgroundColor };
  });
  expect(dot.width).toBeGreaterThan(0);
  expect(dot.width).toBe(dot.height);
  expect(dot.fill).not.toBe("rgba(0, 0, 0, 0)");

  const contrast = await page.evaluate(() => {
    const canvas = getComputedStyle(document.querySelector(".editor-area")!).backgroundColor;
    const sidebar = getComputedStyle(document.querySelector(".sidebar")!).backgroundColor;
    const header = getComputedStyle(document.querySelector(".app-header")!).backgroundColor;
    return { canvas, sidebar, header };
  });
  expect(contrast.canvas).toBe("rgb(20, 21, 24)");
  expect(contrast.sidebar).toBe("rgb(33, 33, 33)");
  expect(contrast.header).toBe("rgb(33, 33, 33)");

  await page.getByRole("button", { name: "展开右侧栏" }).click();
  const outline = page.getByRole("complementary", { name: "大纲侧栏" });
  await expect(outline).toBeVisible();

  const outlineButton = page.locator(".app-header .right-sidebar-actions .outline-title-button");
  await expect(outlineButton).toHaveAttribute("aria-label", "大纲");
  await expect(outlineButton).toHaveAttribute("aria-pressed", "true");
  await expect(outlineButton.locator("svg")).toBeVisible();
  expect(await outlineButton.innerText()).toBe("");
  await expect(outline.locator(".outline-title-button")).toHaveCount(0);
  await expect(outline.getByRole("heading", { name: "大纲" })).toHaveClass(/visually-hidden/);
  await outlineButton.hover();
  await expect(page.getByRole("tooltip")).toHaveText("大纲");

  const outlineBg = await outline.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(outlineBg).toBe("rgb(33, 33, 33)");

  const activeHeadingRow = outline.locator(".outline-tree-row.outline-heading-active");
  await expect(activeHeadingRow).toBeVisible();
  await expect(activeHeadingRow).toHaveCSS("height", "35px");
  await expect(activeHeadingRow).toHaveCSS("background-color", "rgb(48, 48, 48)");
});

test("leaves text visible in a six-level outline at the minimum panel width", async ({ page }) => {
  const path = "/docs/deep.md";
  const text = Array.from({ length: 6 }, (_, i) =>
    "#".repeat(i + 1) + " Section " + (i + 1),
  ).join("\n\n");
  await seed(page, {
    files: [{ path, text }],
    session: { ...sessionWith(path), outline: { width: 120 }, theme: "light" },
  });
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "120px");
  const outline = page.getByRole("tree", { name: "文档大纲" });
  const first = outline.getByRole("treeitem", { name: "Section 1" });
  const last = outline.getByRole("treeitem", { name: "Section 6" });
  await expect(first).toHaveCSS("font-weight", "500");
  await expect(first.locator("..")).toHaveCSS("background-color", "rgb(237, 237, 237)");
  await expect(last).toHaveAttribute("title", "Section 6");
  expect(await last.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(32);
  expect(await outline.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const toolbar = page.getByRole("toolbar", { name: "大纲工具" });
  await toolbar.hover();
  await expect(toolbar.getByRole("button")).toHaveCount(3);
  await expect.poll(() => toolbar.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    return [...el.querySelectorAll("button")].every((button) => {
      const rect = button.getBoundingClientRect();
      return rect.width >= 32 && rect.left >= bounds.left && rect.right <= bounds.right;
    });
  })).toBe(true);
});

test("previews a large table resize locally and clears it on cancellation", async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 879 });
  const path = "/docs/large-table.md";
  const text = [
    "# 课程进度", "", "内容随拖动实时换行。".repeat(8), "",
    "| 章节 | 题目 | 用时 | 进度 |", "| --- | --- | --- | --- |",
    ...Array.from({ length: 350 }, (_, i) => "| 第 " + i + " 讲 | 平面运动与相对运动 | 25:39 | 已完成 |"),
  ].join("\n");
  await seed(page, { files: [{ path, text }], session: sessionWith(path) });
  const table = page.locator(".markdown-editor .md-table");
  await expect(table.locator("tbody tr")).toHaveCount(350);
  const handle = page.locator(".editor-width-handle-left");
  const box = (await handle.boundingBox())!;
  const initial = await measureColumn(page);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  const monitor = await page.evaluateHandle(() => {
    const writes: string[] = [];
    const root = document.documentElement;
    const observer = new MutationObserver(records => {
      for (const record of records) writes.push(record.attributeName!);
    });
    observer.observe(root, { attributeFilter: ["style", "data-editor-width-mode"] });
    return { writes, observer, table: document.querySelector(".md-table") };
  });
  try {
    await page.mouse.down();
    await page.mouse.move(x + 92, y, { steps: 12 });
    const target = Math.round(initial.width) - 184;
    await expect.poll(async () => (await measureColumn(page)).width).toBeCloseTo(target, 0);
    for (const selector of [".document-title", ".editor-width-frame"]) {
      expect((await page.locator(selector).boundingBox())!.width).toBeCloseTo(target, 0);
    }
    expect(await monitor.evaluate(state => state.table === document.querySelector(".md-table"))).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect.poll(async () => (await measureColumn(page)).width).toBeCloseTo(initial.width, 0);
    expect(await monitor.evaluate(state => state.writes)).toEqual([]);
    await expect(page.locator("body")).not.toHaveClass(/content-width-resizing/);
    await expect(page.locator(".tab-dirty")).toHaveCount(0);
  } finally {
    await page.mouse.up();
    await monitor.evaluate(state => state.observer.disconnect());
    await monitor.dispose();
  }
});

test("resizes the reading column with hover-revealed edge handles, persists, and resets on double-click", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    session: sessionWith("/docs/width.md"),
  });

  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  const rightHandle = page.getByRole("slider", { name: "调整正文宽度（右侧）" });
  const leftHandle = page.getByRole("slider", { name: "调整正文宽度（左侧）" });
  await expect(rightHandle).toBeVisible();
  await expect(leftHandle).toBeVisible();

  // Hidden at rest.
  const restOpacity = await rightHandle.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el, "::after").opacity),
  );
  expect(restOpacity).toBe(0);

  // Appears as a luminous short line on hover.
  await rightHandle.hover();
  await expect
    .poll(() =>
      rightHandle.evaluate((el) => ({
        opacity: Number.parseFloat(getComputedStyle(el, "::after").opacity),
        glow: getComputedStyle(el, "::after").boxShadow,
      })),
    )
    .toMatchObject({ opacity: 1 });

  const initial = await measureColumn(page);
  const rightBox = await rightHandle.boundingBox();
  if (!rightBox) throw new Error("right handle missing");

  // Drag right handle 60px outward -> symmetric +120px.
  await page.mouse.move(rightBox.x + rightBox.width / 2, rightBox.y + rightBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rightBox.x + rightBox.width / 2 + 60, rightBox.y + rightBox.height / 2, {
    steps: 6,
  });
  await page.mouse.up();

  const widened = await measureColumn(page);
  expect(Math.abs(widened.width - (initial.width + 120))).toBeLessThanOrEqual(4);
  expectCentered(widened);

  const titleWidth = await page
    .locator(".document-title")
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(Math.abs(titleWidth - widened.width)).toBeLessThanOrEqual(2);

  // Drag left handle inward 140px -> symmetric -280px (allows narrowing below 68%).
  const leftBox = await leftHandle.boundingBox();
  if (!leftBox) throw new Error("left handle missing");
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + leftBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftBox.x + leftBox.width / 2 + 140, leftBox.y + leftBox.height / 2, {
    steps: 6,
  });
  await page.mouse.up();

  const narrowed = await measureColumn(page);
  expect(Math.abs(narrowed.width - (widened.width - 280))).toBeLessThanOrEqual(4);
  expectCentered(narrowed);

  // Persists in the session store and restores as a pinned width on relaunch.
  await expect
    .poll(() =>
      page.evaluate(() => window.__E2E_PORT__?.session?.editorPreferences),
    )
    .toMatchObject({
      contentWidthPinned: true,
    });
  const savedSession = await page.evaluate(() => window.__E2E_PORT__?.session);
  if (!savedSession) throw new Error("saved session missing");
  expect(
    Math.abs(savedSession.editorPreferences!.contentWidthPx - narrowed.width),
  ).toBeLessThanOrEqual(4);

  await seed(page, {
    files: [{ path: "/docs/width.md", text: longDocument }],
    session: savedSession,
  });
  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
  const reloaded = await measureColumn(page);
  expect(Math.abs(reloaded.width - narrowed.width)).toBeLessThanOrEqual(4);
  expect(
    await page.evaluate(() => document.documentElement.dataset.editorWidthMode),
  ).toBe("fixed");

  // Double-click resets back to auto-scaling width.
  await rightHandle.dblclick();
  await expect
    .poll(async () => (await measureColumn(page)).width)
    .toBeGreaterThanOrEqual(initial.width - 4);
  const reset = await measureColumn(page);
  expect(Math.abs(reset.width - initial.width)).toBeLessThanOrEqual(4);
  expect(
    await page.evaluate(() => document.documentElement.dataset.editorWidthMode),
  ).toBeUndefined();
});
