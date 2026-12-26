import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const active = "/study/课程/单元/例题.md";
const base: E2eFixtureSpec = {
  files: [
    { path: active, text: "# 答案\n\n例题讲解。" },
    { path: "/study/课堂2.md", text: "题目" },
    { path: "/study/课堂10.md", text: "课后练习" },
    { path: "/other/其他笔记.md", text: "# 其他" },
  ],
  workspace: { path: "/study", title: "study" },
  session: {
    recent: [], workspacePath: "/study", activePath: active, openPaths: [active],
    workspaceFolders: ["/other", "/study"],
  },
};

async function seed(page: Page, fixture: E2eFixtureSpec = base) {
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  await expect(row(page, "课程")).toBeVisible();
  await expect(page.getByRole("tab", { name: "例题.md" })).toBeVisible();
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "侧栏", exact: true });
const button = (page: Page, name: string) => sidebar(page).getByRole("button", { name, exact: true });
const toolbar = (page: Page) => sidebar(page).getByRole("toolbar", { name: "文件列表工具" });
const row = (page: Page, name: string) => sidebar(page).getByRole("treeitem", { name, exact: true });
const folderMenu = (page: Page) => page.getByRole("menu", { name: "切换文件夹" });
const editor = (page: Page) => page.locator(".markdown-editor .cm-content");

async function useTool(page: Page, name: string) {
  const tools = toolbar(page);
  await tools.hover();
  await expect(tools).toHaveCSS("height", "48px");
  await tools.getByRole("button", { name, exact: true }).click();
}

async function enterName(page: Page, label: string, name: string) {
  const input = sidebar(page).getByRole("textbox", { name: label, exact: true });
  await expect(input).toBeFocused();
  await input.fill(name);
  await input.press("Enter");
}

test("keeps the five tools quiet until hovered, then creates a folder and an editable note", async ({ page }) => {
  await seed(page);
  const tools = toolbar(page);
  await expect(tools).toHaveCSS("height", "20px");
  await expect(tools.locator("svg").first()).toHaveCSS("opacity", "0");
  await expect(tools.getByRole("button")).toHaveCount(5);
  await tools.hover();
  await tools.getByRole("button", { name: "新建文件夹" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("新建文件夹");
  await useTool(page, "新建文件夹");
  await enterName(page, "文件夹名", "本周");
  const folder = row(page, "本周");
  await expect(folder).toBeVisible();
  await folder.click({ button: "right" });
  await page.getByRole("menuitem", { name: "新建笔记" }).click();
  await enterName(page, "文件名", "笔记");
  await expect(row(page, "笔记.md")).toHaveAttribute("aria-selected", "true");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Keep this draft");
  await expect(editor(page)).toContainText("Keep this draft");
  await expect.poll(() => page.evaluate(() => window.__E2E_PORT__!.session?.activePath)).toBe("/study/本周/笔记.md");
  await page.mouse.move(750, 310);
  await expect(tools).toHaveCSS("height", "20px");
  await expect(tools.locator("svg").first()).toHaveCSS("opacity", "0");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("switches sorting and auto reveal independently, and collapse wins until the active file changes", async ({ page }) => {
  await seed(page);
  const names = () => sidebar(page).locator(".file-tree-name").allTextContents();
  expect(await names()).toEqual(["课程", "课堂2", "课堂10"]);
  await useTool(page, "排序");
  await page.getByRole("menuitemradio", { name: "文件名降序" }).click();
  await expect.poll(names).toEqual(["课程", "课堂10", "课堂2"]);
  await useTool(page, "自动显示当前文件");
  await expect(row(page, "例题.md")).toHaveAttribute("aria-selected", "true");
  await expect(button(page, "自动显示当前文件")).toHaveAttribute("aria-pressed", "true");
  await useTool(page, "全部折叠");
  await expect(row(page, "课程")).toHaveAttribute("aria-expanded", "false");
  await expect(row(page, "例题.md")).toHaveCount(0);
  await row(page, "课堂2.md").click();
  await page.getByRole("tab", { name: "例题.md" }).click();
  await expect(row(page, "例题.md")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__E2E_PORT__!.session?.sidebar)).toMatchObject({
    sort: "nameDesc", autoReveal: true,
  });
});

test("spreads the dots into buttons and uses one button for recursive collapse and expansion", async ({ page }) => {
  await seed(page, {
    ...base,
    files: [...base.files!, { path: "/study/专题/附录/练习/答案.md", text: "答案" }],
  });
  await row(page, "课程").click();
  const tools = toolbar(page);
  const geometry = () => tools.evaluate(node => {
    const buttons = [...node.querySelectorAll("button")].map(button => button.getBoundingClientRect());
    const centers = buttons.map(rect => rect.left + rect.width / 2);
    return {
      size: buttons[0].width, spacing: centers[1] - centers[0],
      center: centers[2], height: node.getBoundingClientRect().height,
    };
  });
  const dots = await geometry();
  expect(dots.size).toBeLessThan(4);
  expect(dots.spacing).toBeCloseTo(8);
  const firstY = (await row(page, "课程").boundingBox())!.y;
  await tools.hover();
  await expect(tools).toHaveCSS("height", "48px");
  const buttons = await geometry();
  expect(buttons.size).toBeCloseTo(32);
  expect(buttons.spacing).toBeCloseTo(34);
  expect(buttons.center).toBeCloseTo(dots.center);
  expect((await row(page, "课程").boundingBox())!.y - firstY).toBeCloseTo(buttons.height - dots.height);

  const toggle = tools.getByRole("button").last();
  await expect(toggle).toHaveAccessibleName("全部折叠");
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("全部展开");
  await expect(row(page, "单元")).toHaveCount(0);
  await expect(page.getByRole("tooltip")).toHaveText("全部展开");
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("全部折叠");
  await expect(row(page, "例题.md")).toHaveAttribute("aria-selected", "true");
  await expect(row(page, "答案.md")).toBeVisible();
  const offsets = await Promise.all(["专题", "附录", "练习", "答案.md"].map(async name =>
    (await row(page, name).locator(".file-tree-name").boundingBox())!.x));
  expect(offsets.map(x => x - offsets[0])).toEqual([0, 24, 48, 72]);
  await toggle.click();
  await expect(row(page, "答案.md")).toHaveCount(0);
  await page.mouse.move(720, 360);
  await expect(tools).toHaveCSS("height", "20px");
  expect(await geometry()).toEqual(dots);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("can reverse an unfinished fold without leaving extra gaps or changing the active tab", async ({ page }) => {
  await seed(page);
  await useTool(page, "全部折叠");
  const toggle = toolbar(page).getByRole("button").last();
  await toggle.click();
  await expect(row(page, "例题.md")).toBeVisible();
  await toggle.dblclick({ delay: 25 });
  await expect(toggle).toHaveAccessibleName("全部折叠");
  await expect(row(page, "例题.md")).toHaveAttribute("aria-selected", "true");
  const tree = sidebar(page).locator(".file-tree");
  await expect.poll(() => tree.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
  const positions = await tree.locator(".file-tree-row").evaluateAll(rows =>
    rows.map(row => row.getBoundingClientRect().top));
  expect(positions.map(y => y - positions[0])).toEqual([0, 35, 70, 105, 140]);
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName("例题.md");
});

test("reopens grouped note, folder and search bookmarks after restoring the session", async ({ page }) => {
  await seed(page);
  await row(page, "课程").click();
  await row(page, "单元").click({ button: "right" });
  await page.getByRole("menuitem", { name: "加入书签" }).click();
  await button(page, "搜索").click();
  await sidebar(page).getByRole("combobox").fill("例题讲解");
  await button(page, "将搜索加入书签").click();
  await button(page, "书签").click();
  await button(page, "将当前文件加入书签").click();
  await button(page, "新建书签组").click();
  await enterName(page, "书签组名称", "考试");
  await button(page, "书签操作：例题.md").click();
  await page.getByRole("menuitem", { name: "移至书签组" }).click();
  await sidebar(page).getByRole("combobox", { name: "目标书签组" }).selectOption({ label: "考试" });
  await expect.poll(() => page.evaluate(() => window.__E2E_PORT__!.session?.bookmarks?.find(b => b.kind === "file")?.parentId)).toBeTruthy();
  const session = await page.evaluate(() => window.__E2E_PORT__!.session);
  await page.addInitScript(saved => { window.__E2E_FIXTURE__ = saved; }, { ...base, session });
  await page.reload();
  await button(page, "书签").click();
  await button(page, "考试").click();
  await expect(button(page, "例题.md")).toHaveCount(0);
  await button(page, "考试").click();
  await expect(button(page, "例题.md")).toHaveAttribute("aria-current", "page");
  await button(page, "单元").click();
  await expect(row(page, "单元")).toBeFocused();
  await expect(row(page, "例题.md")).toBeVisible();
  await button(page, "书签").click();
  await button(page, "例题讲解").click();
  await expect(sidebar(page).getByRole("combobox")).toHaveValue("例题讲解");
  await expect(sidebar(page).getByRole("option")).toHaveCount(1);
  await button(page, "移除搜索书签").click();
  await button(page, "书签").click();
  await expect(button(page, "例题讲解")).toHaveCount(0);
});

test("keeps the workspace switcher beside settings and hides it outside the footer", async ({ page }) => {
  await seed(page);
  const trigger = button(page, "切换文件夹");
  const settings = button(page, "设置");
  await expect(trigger).toHaveCSS("opacity", "0");
  await expect(settings).toBeVisible();
  await sidebar(page).locator(".sidebar-settings-row").hover();
  await expect(trigger).toHaveCSS("opacity", "1");
  const box = (await trigger.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual((await settings.boundingBox())!.x);
  await trigger.click();
  await page.mouse.move(800, 410);
  await expect(trigger).toHaveCSS("opacity", "1");
  const menu = folderMenu(page);
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(box.y);
  await expect(menu.getByRole("menuitemradio", { name: "study" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "other" }).click();
  await expect(row(page, "其他笔记.md")).toBeVisible();
  await expect(page.getByRole("tab", { name: "例题.md" })).toBeVisible();
  await page.mouse.move(800, 410);
  await expect(trigger).toHaveCSS("opacity", "0");
  await sidebar(page).locator(".sidebar-settings-row").hover();
  await trigger.click();
  await folderMenu(page).getByRole("menuitem", { name: "管理文件夹…" }).click();
  const manager = page.getByRole("dialog", { name: "管理文件夹" });
  await manager.getByRole("button", { name: "从列表移除 /study" }).click();
  await page.keyboard.press("Escape");
  await expect(manager).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__E2E_PORT__!.session?.workspaceFolders)).toEqual(["/other"]);
  expect(await page.evaluate(async path => (await window.__E2E_PORT__!.openPath(path)).text, active)).toContain("例题讲解");
});

test("shows a quick-created note in the cached file tree without needing a disk event", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "打开快速切换" }).click();
  const input = page.getByRole("combobox", { name: "切换或创建文件" });
  await input.fill("临时课堂");
  await expect(page.getByRole("option", { name: /创建 .*临时课堂/ })).toBeVisible();
  await input.press("Shift+Enter");
  await expect(page.getByRole("tab", { name: "临时课堂.md" })).toBeVisible();
  await expect(row(page, "临时课堂.md")).toHaveAttribute("aria-selected", "true");
  await expect(editor(page)).toBeFocused();
});

test("allows all workspace actions in a narrow sidebar with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 680, height: 520 });
  await seed(page, { ...base, session: { ...base.session!, sidebar: {
    width: 120, collapsed: false, filesSectionCollapsed: false, tabsSectionCollapsed: false,
  } } });
  const aside = sidebar(page);
  await expect(aside).toHaveCSS("width", "120px");
  const overflow = () => aside.evaluate(el => el.scrollWidth - el.clientWidth);
  await toolbar(page).hover();
  for (const tool of await toolbar(page).getByRole("button").all()) await expect(tool).toBeInViewport({ ratio: 1 });
  await useTool(page, "全部折叠");
  await useTool(page, "全部展开");
  await expect(row(page, "例题.md")).toBeInViewport({ ratio: 1 });
  expect(await aside.locator(".file-tree").evaluate(tree => tree.getAnimations({ subtree: true }).length)).toBe(0);
  expect(await overflow()).toBe(0);
  await button(page, "书签").click();
  expect(await overflow()).toBe(0);
  await button(page, "搜索").click();
  await aside.getByRole("combobox").fill("题目");
  await expect(button(page, "将搜索加入书签")).toBeVisible();
  expect(await overflow()).toBe(0);
  await button(page, "切换文件夹").focus();
  await page.keyboard.press("ArrowUp");
  await expect(folderMenu(page)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
});

test("returns to the file list after the right pane temporarily hides the sidebar", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 780, height: 540 });
  await seed(page);
  await button(page, "搜索").click();
  await sidebar(page).getByRole("combobox").fill("例题");
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(sidebar(page)).toBeHidden();
  await page.getByRole("button", { name: "收起右侧栏" }).click();
  await expect(button(page, "文件列表")).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "课程")).toBeVisible();
  await button(page, "搜索").click();
  await expect(sidebar(page).getByRole("combobox")).toHaveValue("例题");
});

test("the macOS sidebar toggle stays fixed beside the window controls as the explorer opens and resizes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page);
  await page.evaluate(() => document.documentElement.classList.add("tauri"));
  const toggle = page.locator(".app-header .sidebar-toggle");
  const center = async (element: ReturnType<Page["locator"]>) => {
    const { x, width } = (await element.boundingBox())!;
    return x + width / 2;
  };
  const expandedCenter = await center(toggle);
  await toggle.click();
  const box = (await toggle.boundingBox())!;
  const first = (await page.getByRole("tab", { name: "例题.md" }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(86);
  expect(box.x + box.width).toBeLessThanOrEqual(first.x);
  expect(await center(toggle)).toBeCloseTo(expandedCenter, 1);
  await toggle.click();
  await expect(button(page, "文件列表")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("slider", { name: "调整侧栏宽度" }).press("ArrowRight");
  expect(await center(toggle)).toBeCloseTo(expandedCenter, 1);
});

test("quick-switch reveal opens just the required ancestors while keeping the active file", async ({ page }) => {
  await seed(page, { ...base, session: { ...base.session!, openPaths: ["/study/课堂2.md", active], activePath: active } });
  await page.getByRole("tab", { name: "课堂2.md" }).click();
  await button(page, "搜索").click();
  await page.getByRole("button", { name: "收起侧栏" }).click();
  await page.getByRole("button", { name: "打开快速切换" }).click();
  const input = page.getByRole("combobox", { name: "切换或创建文件" });
  await input.fill("单元/例题");
  const option = page.getByRole("option", { name: "study/课程/单元/例题.md" });
  await expect(option.locator(".file-switcher-option-name")).toHaveText("例题");
  await expect(option.locator(".file-switcher-option-dir")).toHaveText("课程/单元");
  await input.press("ArrowRight");
  await page.getByRole("menuitem", { name: "在文件夹中显示" }).click();
  await expect(row(page, "例题.md")).toBeFocused();
  await expect(row(page, "课堂2.md")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "课堂2.md" })).toHaveAttribute("aria-selected", "true");
});
