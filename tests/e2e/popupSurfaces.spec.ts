import { expect, test, type Locator, type Page } from "@playwright/test";
import { setVisualMedia } from "./visualMedia";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const path = "/notes/观察笔记.md";
const draft = {
  draftId: "draft-1", originalPath: "/notes/核对报告.md", title: "核对报告.md",
  text: "临时草稿", hasUtf8Bom: false, newline: "lf" as const, savedTextHash: "hash-1", savedVersion: "v1",
};

async function seed(page: Page, theme: "light" | "dark", recovery = false) {
  const fixture: E2eFixtureSpec = {
    files: [{ path, text: "# 观察记录\n\n" + "记录每次观测的时间和水位。\n\n".repeat(18) }],
    workspace: { path: "/notes", title: "notes" },
    session: { theme, activePath: path, openPaths: [path], workspacePath: "/notes", recent: [] },
    drafts: recovery ? [draft] : [],
  };
  await page.addInitScript(value => { window.__E2E_FIXTURE__ = value; }, fixture);
  await page.goto("/");
  await expect(page.locator(".markdown-editor .cm-content")).toBeVisible();
}

async function expectAcrylic(panel: Locator) {
  await expect(panel).toBeVisible();
  const filter = await panel.evaluate(el => {
    const style = getComputedStyle(el);
    return style.getPropertyValue("backdrop-filter") || style.getPropertyValue("-webkit-backdrop-filter");
  });
  expect(filter).toMatch(/blur\([1-9]/);
}

for (const theme of ["light", "dark"] as const) {
  test("recovery has no outer focus ring and keeps keyboard focus visible in " + theme, async ({ page, browserName }) => {
    await setVisualMedia(page);
    await seed(page, theme, true);
    const panel = page.getByRole("dialog", { name: "恢复未保存的更改" });
    await expect(panel).toBeFocused();
    await expect(panel).toHaveCSS("outline-style", "none");
    await expectAcrylic(panel);
    await page.keyboard.press("Tab");
    // macOS WebKit skips buttons with plain Tab when full keyboard
    // navigation is off. Option+Tab includes them under that preference.
    if (browserName === "webkit" && await page.evaluate(() => document.activeElement === document.body)) {
      await panel.focus();
      await page.keyboard.press("Alt+Tab");
    }
    const restore = panel.getByRole("button", { name: "恢复", exact: true });
    await expect(restore).toBeFocused();
    await expect(restore).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    expect(await page.evaluate(() => window.__E2E_PORT__?.drafts.length)).toBe(1);
  });
}

test("keeps the presentation tooltip concise and uses acrylic on document tools", async ({ page }) => {
  await setVisualMedia(page);
  await seed(page, "light");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("展开右侧栏").click();
  await button("演示模式").hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText("演示模式");
  await expectAcrylic(tip);
  await button("更多文档操作").click();
  await expectAcrylic(page.getByRole("menu"));
  await page.keyboard.press("Escape");
  await button("打开快速切换").click();
  await expectAcrylic(page.locator("dialog.file-switcher-dialog"));
  await page.keyboard.press("Escape");
  await button("设置").click();
  await expectAcrylic(page.getByRole("dialog", { name: "设置" }));
});

test("uses acrylic on the folder switcher, folder management and sort menus", async ({ page }) => {
  await setVisualMedia(page);
  await seed(page, "dark");
  const tools = page.getByRole("toolbar", { name: "文件列表工具" });
  await tools.hover();
  await tools.getByRole("button", { name: "排序", exact: true }).click();
  await expectAcrylic(page.getByRole("menu", { name: "排序" }));
  await page.keyboard.press("Escape");
  const switcher = page.getByRole("button", { name: "切换文件夹", exact: true });
  await switcher.focus();
  await switcher.press("Enter");
  const menu = page.getByRole("menu", { name: "切换文件夹" });
  await expectAcrylic(menu);
  await menu.getByRole("menuitem", { name: /管理文件夹/ }).click();
  await expectAcrylic(page.getByRole("dialog", { name: "管理文件夹" }));
});

test("uses a solid dialog when transparency is reduced", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Media emulation requires CDP");
  await setVisualMedia(page, { transparency: "reduce" });
  await seed(page, "dark", true);
  const dialog = page.getByRole("dialog", { name: "恢复未保存的更改" });
  await expect(dialog).toHaveCSS("backdrop-filter", "none");
  await expect(dialog).toHaveCSS("background-color", "rgb(41, 41, 41)");
});
