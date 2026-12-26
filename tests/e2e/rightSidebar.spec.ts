import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const path = "/notes/一份很长的文档标题，用来检查小窗口中的阅读按钮与标题不会互相遮挡.md";
const chapters = Array.from({ length: 36 }, (_, index) => [
  "## 章节 " + (index + 1), "", "### 例题 " + (index + 1), "",
  "这里是示例内容。".repeat(16), "", "### 小结 " + (index + 1), "", "小结正文。", "",
].join("\n")).join("\n");

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const tree = (page: Page) => page.locator(".outline-content");
const tools = (page: Page) => page.getByRole("toolbar", { name: "大纲工具" });
const editor = (page: Page) => page.locator(".markdown-editor .cm-scroller");
const row = (page: Page, name: string) => tree(page).getByRole("treeitem", { name, exact: true });

async function seed(page: Page, text = "# 复习\n\n" + chapters, width = 350) {
  const fixture: E2eFixtureSpec = {
    files: [{ path, text }],
    session: { recent: [], openPaths: [path], activePath: path, workspacePath: null,
      outline: { width }, sidebar: { width: 240, collapsed: true, filesSectionCollapsed: false, tabsSectionCollapsed: false } },
  };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  await expect(editor(page)).toBeVisible();
  await expect(button(page, "编辑模式")).toBeVisible();
}

async function openOutline(page: Page) {
  await button(page, "展开右侧栏").click();
  await expect(tree(page).getByRole("treeitem").first()).toBeVisible();
}

async function pressTool(page: Page, name: string) {
  await tools(page).hover();
  await expect(tools(page)).toHaveCSS("height", "48px");
  await tools(page).getByRole("button", { name, exact: true }).click();
}

test("pins reading and the current note menu below the header without covering scrolling text", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 690 });
  await seed(page);
  const mode = page.locator(".document-view-actions .view-mode-toggle");
  const panel = page.locator(".right-sidebar-toggle");
  const more = button(page, "更多文档操作");
  const bounds = (selector: string) => page.locator(selector).evaluate(e => e.getBoundingClientRect().toJSON());
  const center = (box: { x: number; width: number }) => box.x + box.width / 2;
  await expect.poll(async () => Math.abs(center((await mode.boundingBox())!) - center((await panel.boundingBox())!)))
    .toBeLessThan(1);
  const start = (await mode.boundingBox())!;
  expect(start.y).toBeGreaterThan((await bounds(".app-header")).bottom);
  expect(start.y + start.height).toBeLessThanOrEqual((await bounds(".cm-scroller")).top);
  await expect(page.locator(".right-sidebar-actions")).toHaveCount(0);
  await mode.click();
  await expect(mode).toHaveAccessibleName("阅读模式");
  await editor(page).evaluate(s => { s.scrollTop = 580; });
  await expect(page.locator(".document-title")).toBeHidden();
  await expect(mode).toBeInViewport({ ratio: 1 });
  expect((await mode.boundingBox())!.y).toBeCloseTo(start.y);
  await more.click();
  await expect(page.getByRole("menuitem", { name: "加入书签" })).toBeVisible();
  const menu = await bounds(".context-menu");
  expect(menu.right).toBeLessThanOrEqual((await bounds(".document-more")).right + 1);
  await more.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await more.press("Enter");
  await expect(page.getByRole("menuitem", { name: "关闭标签" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await openOutline(page);
  const controls = page.getByRole("group", { name: "右侧栏工具" });
  await expect(controls.getByRole("button")).toHaveCount(4);
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "350px");
  expect((await bounds(".document-more")).right).toBeLessThan((await bounds(".outline-rail")).left);
  expect((await bounds(".right-sidebar-actions")).right).toBeLessThan((await bounds(".right-sidebar-toggle")).left);
  await editor(page).evaluate(s => { s.scrollTop = 0; });
  await expect(page.locator(".document-title-button")).toBeVisible();
  expect((await bounds(".document-title-button")).right).toBeLessThan((await bounds(".view-mode-toggle")).left);
  await panel.click();
  await expect(controls).toHaveCount(0);
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "0px");
  await expect(mode).toHaveAttribute("aria-pressed", "true");
  await mode.click();
  await expect(page.locator(".markdown-editor")).toHaveAttribute("data-view-mode", "editing");
});

test("filters a collapsed outline and restores its folds without altering the document", async ({ page }) => {
  await seed(page);
  await openOutline(page);
  await expect(tools(page)).toHaveCSS("height", "20px");
  await pressTool(page, "全部折叠");
  await expect(tree(page).getByRole("treeitem")).toHaveCount(1);
  await pressTool(page, "筛选");
  const search = page.getByRole("searchbox", { name: "筛选大纲" });
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await search.fill("例题 27");
  await expect(tree(page).getByRole("treeitem")).toHaveCount(3);
  await expect(row(page, "章节 27")).toBeVisible();
  await expect(row(page, "例题 27").locator("mark")).toHaveText("例题 27");
  await search.fill("[]*");
  await expect(tree(page)).toContainText("没有匹配的标题");
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(tree(page).getByRole("treeitem")).toHaveCount(1);
  await pressTool(page, "全部展开");
  await expect(tree(page).getByRole("treeitem")).toHaveCount(109);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  expect(await editor(page).evaluate(s => s.scrollTop)).toBe(0);
});

test("tracks jumps at the editor inset and can suspend and resume following without stealing focus", async ({ page }) => {
  await seed(page);
  await openOutline(page);
  await row(page, "章节 2").click();
  await expect(row(page, "章节 2")).toHaveAttribute("aria-current", "location");
  await pressTool(page, "自动滚动至当前章节");
  await expect(button(page, "自动滚动至当前章节")).toHaveAttribute("aria-pressed", "false");
  await page.mouse.move(480, 330);
  await expect(tools(page)).toHaveCSS("height", "20px");
  const manualPosition = await tree(page).evaluate(s => s.scrollTop);
  await editor(page).evaluate(s => { s.scrollTop = s.scrollHeight * 0.81; });
  const active = tree(page).locator('[aria-current="location"]');
  await expect(active).toHaveCount(1);
  await expect(active).not.toBeInViewport();
  expect(await tree(page).evaluate(s => s.scrollTop)).toBe(manualPosition);
  await pressTool(page, "自动滚动至当前章节");
  await expect(active).toBeInViewport({ ratio: 0.95 });
  await editor(page).evaluate(s => { s.scrollTop = 0; });
  await expect(row(page, "复习")).toHaveAttribute("aria-current", "location");
  await expect(row(page, "复习")).toBeInViewport();
  await tree(page).evaluate(s => { s.scrollTop = s.scrollHeight; });
  await expect(row(page, "复习")).not.toBeInViewport();
  await button(page, "大纲").click();
  await expect(row(page, "复习")).toBeFocused();
  await row(page, "小结 36").click();
  await expect(row(page, "小结 36")).toHaveAttribute("aria-current", "location");
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("keeps the chosen section highlighted when a short document cannot scroll", async ({ page }) => {
  await seed(page, "# 第一章\n\n## 一\n\n## 二\n\n## 三");
  await openOutline(page);
  for (const name of ["二", "一", "三"]) {
    await row(page, name).click();
    await expect(row(page, name)).toHaveAttribute("aria-current", "location");
  }
  expect(await editor(page).evaluate(s => s.scrollTop)).toBe(0);
});

test("keeps file commands and sidebar tools usable when the browser titlebar is narrow", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 560 });
  await seed(page, "# A\n\n## B\n\n### C", 300);
  await openOutline(page);
  const header = page.locator(".app-header");
  const fileMenu = header.getByRole("button", { name: "文件", exact: true });
  await expect(fileMenu).toBeVisible();
  await expect(header.locator(".right-sidebar-actions button")).toHaveCount(4);
  await expect(header.locator(".tab[aria-selected=true]")).toBeInViewport();
  for (const action of await header.locator(".app-header-actions button").all()) {
    await expect(action).toBeInViewport({ ratio: 1 });
  }
  await fileMenu.click();
  await expect(header.getByRole("menuitem", { name: "打开文件夹" })).toBeInViewport();
  await page.setViewportSize({ width: 1260, height: 740 });
  await expect(header.getByRole("button", { name: "打开文件夹", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 680, height: 560 });
  await expect(fileMenu).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("menu")).toHaveCount(0);
});
