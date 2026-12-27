import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const seed = async (page: Page, fixture: E2eFixtureSpec) => {
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
};

const seedWorkspace = (page: Page, files: E2eFixtureSpec["files"], activePath: string | null = null) =>
  seed(page, {
    files,
    workspace: { path: "/docs", title: "docs" },
    session: { recent: [], openPaths: activePath ? [activePath] : [], activePath, workspacePath: "/docs" },
  });

const sidebarFor = (page: Page) =>
  page.getByRole("complementary", { name: "侧栏", exact: true });
const searchButton = (page: Page) =>
  sidebarFor(page).getByRole("button", { name: "搜索", exact: true });

test("shows the single-column welcome screen, limits recent items, and opens a recent file", async ({
  page,
}) => {
  const recent = Array.from({ length: 7 }, (_, index) => ({
    path: `/docs/note-${index + 1}.md`,
    kind: "file" as const,
  }));
  await seed(page, {
    files: recent.map((item, index) => ({
      path: item.path,
      text: `# Note ${index + 1}\n`,
    })),
    session: {
      recent,
      openPaths: [],
      activePath: null,
      workspacePath: null,
    },
  });

  await expect(page.getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();
  await expect(page.getByRole("region", { name: "启动" })).toBeVisible();
  await expect(page.getByRole("region", { name: "最近" })).toBeVisible();
  await expect(page.locator(".welcome-aside")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "快捷键" })).toHaveCount(0);

  const primary = page.locator(".welcome-recent-list").first();
  await expect(primary.getByRole("button")).toHaveCount(5);
  await expect(primary.locator(".welcome-recent-name").first()).toHaveClass(
    /welcome-recent-name/,
  );
  await expect(primary.locator(".welcome-recent-path").first()).toHaveText(
    "/docs",
  );
  await expect(primary.locator(".welcome-recent-icon")).toHaveCount(0);
  await expect(primary.locator(".welcome-recent-text").first()).toHaveCSS(
    "column-gap",
    "24px",
  );
  await expect(primary.locator(".welcome-recent-path").first()).toHaveCSS(
    "text-align",
    "right",
  );

  const details = page.locator(".welcome-more");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await expect(
    details.getByRole("button", { name: /note-6\.md/ }),
  ).toBeVisible();

  await primary.getByRole("button", { name: /note-1\.md/ }).click();
  await expect(page.getByRole("tab", { name: /note-1\.md/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".cm-content")).toContainText("Note 1");
});

test("returns to the same welcome screen after closing 欢迎.md", async ({ page }) => {
  const path = "/docs/欢迎.md";
  await seed(page, {
    files: [{ path, text: "# 欢迎\n\n本地 Markdown。\n" }],
    session: {
      recent: [{ path, kind: "file" }],
      openPaths: [path],
      activePath: path,
      workspacePath: null,
    },
  });

  await expect(page.getByRole("tab", { name: "欢迎.md" })).toBeVisible();
  await page.getByRole("button", { name: "关闭 欢迎.md" }).click();

  await expect(page.getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();
  await expect(page.locator(".welcome-aside")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "快捷键" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "打开文件 欢迎.md：/docs/欢迎.md" }),
  ).toBeVisible();
  await expect(page.locator(".document-tabs-bar")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "工作区全文搜索" })).toHaveCount(0);
});

test("keeps the 44px activity rail and adapts the welcome layout at three widths", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/a.md", text: "saved" }],
    session: {
      recent: [{ path: "/docs/a.md", kind: "file" }],
      openPaths: [],
      activePath: null,
      workspacePath: null,
    },
  });

  await expect(page.getByRole("heading", { level: 1, name: "Opus" })).toBeVisible();

  for (const width of [1280, 1080, 680]) {
    await page.setViewportSize({ width, height: 720 });
    const layout = await page.evaluate(() => {
      const rail = document.querySelector(".activity-rail");
      const main = document.querySelector(".welcome-main");
      const path = document.querySelector(".welcome-recent-path");
      if (!rail || !main || !path) throw new Error("welcome layout missing");
      return {
        pathRight: path.getBoundingClientRect().right,
        shortcutRights: Array.from(document.querySelectorAll(".welcome-action kbd"),
          key => key.getBoundingClientRect().right),
        railWidth: rail.getBoundingClientRect().width,
        mainVisible: main.getBoundingClientRect().width > 0,
        mainWidth: main.getBoundingClientRect().width,
        decorationCount: document.querySelectorAll(".welcome-aside").length,
        horizontalOverflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      };
    });
    expect(layout.railWidth).toBe(44);
    expect(layout.shortcutRights).toHaveLength(3);
    for (const right of layout.shortcutRights) expect(right).toBeCloseTo(layout.pathRight, 0);
    expect(layout.mainVisible).toBe(true);
    expect(layout.decorationCount).toBe(0);
    expect(layout.horizontalOverflow).toBe(0);
    if (width === 1280) expect(layout.mainWidth).toBeGreaterThan(560);
  }

  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(page.locator(".sidebar-rail")).toHaveAttribute(
    "data-collapsed",
    "true",
  );
  const railWidth = await page
    .locator(".activity-rail")
    .evaluate((rail) => rail.getBoundingClientRect().width);
  expect(railWidth).toBe(44);
  await expect(page.locator(".welcome-main")).toBeVisible();
  await expect(page.getByRole("button", { name: "展开侧栏" })).toBeVisible();
});


test("shows the highlighted match in a long Unicode line inside the sidebar", async ({ page }) => {
  await seedWorkspace(page, [
    { path: "/docs/long.md", text: "词".repeat(5000) + "🌿Hello" + "尾".repeat(200) },
  ]);
  await searchButton(page).click();
  await page.getByRole("combobox", { name: "工作区全文搜索" }).fill("hello");
  const hit = page.getByRole("option").locator(".workspace-search-hit");
  await expect(hit).toHaveText("Hello");
  const fits = await hit.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const line = el.closest(".workspace-search-line")!.getBoundingClientRect();
    return { left: rect.left - line.left, right: line.right - rect.right, width: line.width };
  });
  expect(fits.left).toBeGreaterThanOrEqual(0);
  expect(fits.right, JSON.stringify(fits)).toBeGreaterThanOrEqual(0);
  await hit.click();
  await expect(page.locator(".cm-content")).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Hello");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("opens the quick switcher directly without changing search, bookmarks or a collapsed sidebar", async ({
  page,
}) => {
  await seedWorkspace(page, [{ path: "/docs/alpha.md", text: "Hello world\n" }]);
  const actions = page.getByRole("navigation", { name: "活动栏" }).getByRole("button");
  await expect(actions).toHaveCount(2);
  const quickSwitch = actions.first();
  await expect(quickSwitch).toHaveAccessibleName("打开快速切换");
  await expect(quickSwitch).not.toHaveAttribute("aria-pressed");
  await expect(quickSwitch).toHaveAttribute("aria-haspopup", "dialog");
  await expect(actions.last()).toHaveAccessibleName("Ask Opus");

  const dialog = page.getByRole("dialog", { name: "快速切换" });
  const openAndDismiss = async () => {
    await quickSwitch.click();
    await expect(dialog.getByRole("combobox", { name: "切换或创建文件" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  };
  const sidebar = sidebarFor(page);
  await searchButton(page).click();
  const search = sidebar.getByRole("combobox", { name: "工作区全文搜索" });
  await search.fill("world");
  const result = sidebar.getByRole("option", { name: /Hello world/ });
  await expect(result).toBeVisible();
  await openAndDismiss();
  await expect(searchButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue("world");
  await expect(result).toBeVisible();

  const bookmarks = sidebar.getByRole("button", { name: "书签", exact: true });
  await bookmarks.click();
  await openAndDismiss();
  await expect(bookmarks).toHaveAttribute("aria-pressed", "true");

  const header = page.locator(".app-header");
  await header.getByRole("button", { name: "收起侧栏" }).click();
  const collapsed = page.locator(".sidebar-rail");
  await expect(collapsed).toHaveCSS("width", "0px");
  await quickSwitch.click();
  await expect(dialog.getByRole("combobox", { name: "切换或创建文件" })).toBeFocused();
  await expect(collapsed).toHaveAttribute("data-collapsed", "true");
  await dialog.getByRole("option", { name: /alpha\.md/ }).click();
  await expect(page.getByRole("tab", { name: "alpha.md" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog).toHaveCount(0);
  await expect(collapsed).toHaveCSS("width", "0px");

  await header.getByRole("button", { name: "展开侧栏" }).click();
  await expect(sidebar.getByRole("button", { name: "文件列表" })).toHaveAttribute("aria-pressed", "true");
  await expect(sidebar.getByRole("tree", { name: "工作区文件" })).toBeVisible();
});

test("switches workspace views and opens or creates files from the quick switcher", async ({
  page,
}) => {
  await seedWorkspace(page, [
    { path: "/docs/alpha.md", text: "Hello world\n" },
    { path: "/docs/drafts/gamma.md", text: "Draft\n" },
  ]);

  const rail = page.getByRole("navigation", { name: "活动栏" });
  await expect(
    page.locator(".app-header").getByRole("button", { name: "收起侧栏" }),
  ).toBeVisible();
  const quickSwitch = rail.getByRole("button", { name: "打开快速切换" });
  const sidebar = sidebarFor(page);
  const files = sidebar.getByRole("button", { name: "文件列表" });
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".file-tree-file-icon")).toHaveCount(0);

  await searchButton(page).click();
  await expect(searchButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(files).toHaveAttribute("aria-pressed", "false");
  await expect(sidebar.getByRole("heading", { name: "搜索" })).toHaveCount(0);
  const search = sidebar.getByRole("combobox", { name: "工作区全文搜索" });
  await expect(search).toBeFocused();
  await expect(sidebar.getByRole("tree")).toHaveCount(0);
  await search.fill("Hello");
  await sidebar.getByRole("option", { name: /Hello world/ }).click();
  await expect(page.getByRole("tab", { name: "alpha.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await files.click();
  await expect(sidebar.getByRole("tree", { name: "工作区文件" })).toBeVisible();

  await quickSwitch.click();
  const dialog = page.getByRole("dialog", { name: "快速切换" });
  await expect(dialog).toBeVisible();
  const switcher = dialog.getByRole("combobox", { name: "切换或创建文件" });
  await expect(switcher).toBeFocused();
  const draft = dialog.getByRole("option", { name: "docs/drafts/gamma.md" });
  await expect(draft.locator(".file-switcher-option-name")).toHaveText("gamma");
  await expect(draft.locator(".file-switcher-option-dir")).toHaveText("drafts");
  await expect(draft).toHaveAttribute("title", "docs/drafts/gamma.md");
  await switcher.fill("drafts/gamma");
  await switcher.press("Enter");
  await expect(page.getByRole("tab", { name: "gamma.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await quickSwitch.click();
  await switcher.fill("drafts/new-e2e");
  await expect(dialog.getByRole("option", { name: "创建 docs/drafts/new-e2e.md" })).toBeVisible();
  await switcher.press("Shift+Enter");
  await expect(page.getByRole("tab", { name: "new-e2e.md" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog).toHaveCount(0);
  const createdText = await page.evaluate(async () => {
    const file = await window.__E2E_PORT__!.openPath("/docs/drafts/new-e2e.md");
    return file.text;
  });
  expect(createdText).toBe("");

  await quickSwitch.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
});

test("distinguishes identical names by a smaller directory line and dismisses on the backdrop", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 520 });
  await seedWorkspace(page, [
    { path: "/docs/课程/复习/核对报告.md", text: "Current" },
    { path: "/docs/测试/核对报告.md", text: "Other" },
  ], "/docs/课程/复习/核对报告.md");
  const launch = page.getByRole("button", { name: "打开快速切换" });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "快速切换" });
  const field = dialog.getByRole("combobox");
  await expect(dialog.locator(".file-switcher-input-row button")).toHaveCount(0);
  await field.fill("核对报告");
  await expect(dialog.locator(".file-switcher-input-row button")).toHaveCount(0);
  await expect(field).toHaveAttribute("type", "text");
  for (const folder of ["课程/复习", "测试"]) {
    const option = dialog.getByRole("option", { name: "docs/" + folder + "/核对报告.md" });
    const name = option.locator(".file-switcher-option-name");
    const dir = option.locator(".file-switcher-option-dir");
    await expect(name).toHaveText("核对报告");
    await expect(dir).toHaveText(folder);
    const line = (element: HTMLElement | SVGElement) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, top: rect.top, bottom: rect.bottom, size: parseFloat(getComputedStyle(element).fontSize) };
    };
    const [title, path] = await Promise.all([name.evaluate(line), dir.evaluate(line)]);
    expect(path.x).toBeCloseTo(title.x);
    expect(path.top).toBeGreaterThanOrEqual(title.bottom);
    expect(path.size).toBeLessThan(title.size);
  }
  await field.click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(4, 220);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("Current");
});

test("navigates the quick switcher menu by keyboard and returns to the same option", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 520 });
  await seedWorkspace(page, [
    { path: "/docs/current.md", text: "Current" },
    { path: "/docs/drafts/中文记录.markdown", text: "Draft" },
  ], "/docs/current.md");
  await page.getByRole("button", { name: "打开快速切换" }).click();
  const dialog = page.getByRole("dialog", { name: "快速切换" });
  const input = dialog.getByRole("combobox", { name: "切换或创建文件" });
  const draft = dialog.getByRole("option", { name: "docs/drafts/中文记录.markdown" });
  await input.fill("中文记录");
  await expect(draft).toHaveAttribute("aria-selected", "true");
  await expect(draft.locator(".file-switcher-option-name")).toHaveText("中文记录");
  await expect(draft.locator(".file-switcher-option-dir")).toHaveText("drafts");
  await expect(draft.locator("mark")).toHaveText("中文记录");
  const menu = dialog.getByRole("menu", { name: "搜索菜单" });
  await input.press("ArrowLeft");
  await input.press("ArrowRight");
  await expect(menu).toBeHidden();
  await input.press("ArrowRight");
  await expect(menu.getByRole("menuitem", { name: "在新标签页中打开" })).toBeFocused();
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "在文件夹中显示" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("中文记录");
  await expect(draft).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByRole("button", { name: "清空搜索" })).toHaveCount(0);
  await input.clear();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(dialog.getByRole("button", { name: "关闭快速切换" })).toHaveCount(0);
  await input.press("ArrowDown");
  await expect(draft).toHaveAttribute("aria-selected", "true");
  await input.press("ControlOrMeta+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "中文记录.markdown" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "current.md" })).toBeVisible();
});

test("uses one pill-shaped search field without a nested form outline", async ({
  page,
}) => {
  await seedWorkspace(page, [{ path: "/docs/alpha.md", text: "Hello world\n" }], "/docs/alpha.md");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await searchButton(page).click();

  const form = page.locator(".workspace-search-dedicated .workspace-search-form");
  const search = page.getByRole("combobox", { name: "工作区全文搜索" });
  await expect(search).toBeFocused();
  await expect(form).toHaveCSS("border-bottom-width", "0px");
  await expect(form).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(form).toHaveCSS("outline-style", "none");
  await expect(search).toHaveCSS("min-height", "32px");
  await expect(search).toHaveCSS("padding-left", "12px");
  await expect(search).toHaveCSS("padding-right", "12px");
  await expect(search).toHaveCSS("border-radius", "999px");
  await expect(search).toHaveCSS("background-color", "rgb(237, 237, 237)");
  await expect(search).toHaveCSS("outline-style", "solid");
  await expect(search).toHaveCSS("outline-width", "2px");
});
