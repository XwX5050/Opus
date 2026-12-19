import { expect, test } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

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
