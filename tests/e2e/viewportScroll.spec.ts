import { expect, test } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

test("a collapsed right pane cannot scroll the activity rail offscreen when revealing a file", async ({ page }) => {
  const path = "/notes/lesson.md";
  const fixture: E2eFixtureSpec = {
    files: [{ path, text: "# Lesson" }],
    workspace: { path: "/notes", title: "notes" },
    session: { openPaths: [path], activePath: path, workspacePath: "/notes", recent: [] },
  };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  const note = page.getByRole("treeitem", { name: "lesson.md" });
  await expect(note).toBeVisible();
  const check = async () => {
    await expect(page.locator(".outline-rail")).toHaveCSS("width", "0px");
    await note.evaluate(row => row.scrollIntoView({ block: "nearest", inline: "start" }));
    expect(await page.locator(".app-body").evaluate(body => ({
      overflow: body.scrollWidth - body.clientWidth, offset: body.scrollLeft,
    }))).toEqual({ overflow: 0, offset: 0 });
    await expect(page.locator(".activity-rail")).toBeInViewport({ ratio: 1 });
  };
  await check();
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "300px");
  await page.getByRole("button", { name: "收起右侧栏" }).click();
  await check();
});

test("returning to the first line keeps the editor scrollbar and the first line still", async ({ page }) => {
  const path = "/docs/海岸.md";
  const spec: E2eFixtureSpec = {
    files: [{ path, text: "# 海岸\n\n" + "一段正文。\n\n## 记录\n\n".repeat(300) }],
    session: { openPaths: [path], activePath: path, recent: [], workspacePath: null },
  };
  await page.addInitScript(fixture => { window.__E2E_FIXTURE__ = fixture; }, spec);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const scroller = page.locator(".markdown-editor .cm-scroller");
  const title = page.locator(".document-title");
  await expect(title).toBeVisible();
  await title.getByRole("button").click();
  const name = page.getByRole("textbox", { name: "文档标题" });
  await expect(name).toBeFocused();
  await name.fill("不应写入正文");
  await name.press("Escape");
  await expect(title).toHaveText("海岸");
  await expect(page.locator(".cm-content")).not.toContainText("不应写入正文");
  const initial = await scroller.evaluate(el => ({
    top: el.getBoundingClientRect().top,
    first: el.querySelector(".cm-line")!.getBoundingClientRect().top,
  }));
  for (const distance of [540, 12000]) {
    await scroller.evaluate((el, y) => { el.scrollTop = y; }, distance);
    await expect(title).toHaveAttribute("data-compact", "true");
    await expect.poll(() => title.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(1);
    const frames = await scroller.evaluate(async el => {
      // Dragging the thumb to its top stop produces a single jump to zero.
      // Check the physical track as well as scrollTop across the old title transition.
      const trace = [];
      el.scrollTop = 0;
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        const first = el.querySelector(".cm-line");
        trace.push({ top: el.getBoundingClientRect().top, y: el.scrollTop,
          first: first?.textContent?.includes("海岸") ? first.getBoundingClientRect().top : null });
      } while (performance.now() - start < 480);
      return trace;
    });
    await expect(title).toBeVisible();
    expect(Math.max(...frames.map(frame => Math.abs(frame.top - initial.top)))).toBeLessThan(1);
    expect(Math.max(...frames.map(frame => Math.abs(frame.y)))).toBeLessThan(1);
    const visible = frames.filter(frame => frame.first !== null);
    expect(visible.length).toBeGreaterThan(0);
    expect(Math.max(...visible.map(frame => Math.abs(frame.first! - initial.first)))).toBeLessThan(1);
  }
  await title.getByRole("button").click();
  await name.fill("海岸改名");
  await name.press("Enter");
  await expect(title).toHaveText("海岸改名");
  await expect(page.getByRole("tab", { name: "海岸改名.md" })).toBeVisible();
});

test("a table cell has a single neutral focus glow with mouse and keyboard", async ({ page }) => {
  const path = "/docs/table.md";
  const spec: E2eFixtureSpec = {
    files: [{ path, text: "前文\n\n| 天气 | 潮位 |\n|---|---|\n| 多云 | 2.5 m |\n\n后文" }],
    session: { openPaths: [path], activePath: path, recent: [], workspacePath: null,
      theme: "light", accentColor: "#D93270" },
  };
  await page.addInitScript(fixture => { window.__E2E_FIXTURE__ = fixture; }, spec);
  await page.goto("/");
  const cells = page.locator(".md-table td");
  const box = await cells.first().boundingBox();
  await cells.first().click();
  for (let i = 0; i < 2; i++) {
    if (i === 1) await page.keyboard.press("Tab");
    const cell = cells.nth(i);
    await expect(cell).toBeFocused();
    await expect(cell).toHaveCSS("outline-style", "none");
    await expect(cell).toHaveCSS("box-shadow", /inset/);
    const style = await cell.evaluate(el => getComputedStyle(el).boxShadow);
    for (const color of style.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)) {
      expect(color[1]).toBe(color[2]);
      expect(color[2]).toBe(color[3]);
    }
  }
  expect(await cells.first().boundingBox()).toEqual(box);
  await expect(cells.first()).toHaveCSS("box-shadow", "none");
});

test("keeps the webview stationary while the editor, table and tree scroll independently", async ({
  page,
}) => {
  const columns = Array.from({ length: 20 }, (_, i) => "Column" + i);
  const table = [columns, columns.map(() => "---"), columns]
    .map((row) => "| " + row.join(" | ") + " |")
    .join("\n");
  const fixture: E2eFixtureSpec = {
    files: Array.from({ length: 60 }, (_, i) => ({
      path: "/docs/note-" + i + ".md",
      text: i === 0 ? "Introduction\n\n" + table + "\n\nParagraph.\n".repeat(150) : "",
    })),
    workspace: { path: "/docs", title: "docs" },
    session: {
      recent: [],
      workspacePath: "/docs",
      openPaths: ["/docs/note-0.md"],
      activePath: "/docs/note-0.md",
    },
  };
  await page.addInitScript((spec) => { window.__E2E_FIXTURE__ = spec; }, fixture);
  await page.goto("/");
  const scroller = page.locator(".cm-scroller");
  const tableScroll = page.locator(".md-table-scroll");
  const tree = page.locator(".file-tree");
  await expect(tableScroll).toBeVisible();
  await expect(tree).toBeVisible();

  // A desktop wheel in Chromium doesn't simulate WebKit rubber-banding.
  // Assert the policy on the actual scroll roots as well as the wheel behavior.
  for (const selector of ["html", "body", "#root", ".cm-scroller", ".file-tree", ".tab-list"]) {
    const style = await page.locator(selector).evaluate((node) => {
      const css = getComputedStyle(node);
      return [css.overscrollBehaviorX, css.overscrollBehaviorY];
    });
    expect(style, selector).toEqual(["none", "none"]);
  }
  await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
  await expect(tableScroll).toHaveCSS("overscroll-behavior-x", "none");
  await tableScroll.hover();
  await page.mouse.wheel(260, 0);
  await expect.poll(() => tableScroll.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const editorTop = await scroller.evaluate((el) => el.scrollTop);
  await tree.hover();
  await page.mouse.wheel(0, 260);
  await expect.poll(() => tree.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(editorTop);
  expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0]);
});
