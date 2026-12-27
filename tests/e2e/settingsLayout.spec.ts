import { expect, test, type Locator, type Page } from "@playwright/test";
import { setVisualMedia } from "./visualMedia";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const seed = async (page: Page, theme?: "dark" | "light") => {
  const fixture: E2eFixtureSpec = {
    files: [{ path: "/docs/note.md", text: "# Note\n" }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      recent: [],
      openPaths: ["/docs/note.md"],
      activePath: "/docs/note.md",
      workspacePath: "/docs",
      ...(theme === undefined ? {} : { theme }),
    },
  };
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
};

/** Horizontal clipping inside the dialog body (the panel that would scroll if
 * a control outgrew the window). */
const bodyHorizontalOverflow = (dialog: Locator) =>
  dialog
    .locator(".settings-body")
    .evaluate((element) => element.scrollWidth - element.clientWidth);

test("keeps a steady dual-pane settings workspace and borderless navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seed(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "设置" });
  const boxes: Array<{ top: number; height: number; navTop: number }> = [];
  const recordBox = async () => {
    const dialogBox = await dialog.boundingBox();
    const navBox = await page.locator(".settings-navigation").boundingBox();
    if (!dialogBox || !navBox) {
      throw new Error("settings dialog has no layout box");
    }
    boxes.push({
      top: dialogBox.y,
      height: dialogBox.height,
      navTop: navBox.y,
    });
  };

  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS("width", "860px");
  await expect(dialog).toHaveCSS("height", "600px");
  await expect(dialog).toHaveCSS("border-radius", "16px");
  await expect(dialog.getByRole("tablist", { name: "设置分类" })).toHaveCSS(
    "flex-direction",
    "column",
  );
  const nav = page.locator(".settings-navigation");
  await expect(nav).toHaveCSS("width", "204px");
  await expect(nav).toHaveCSS("border-right-width", "0px");
  await expect(
    dialog.getByRole("tab", { name: "外观" }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    await dialog
      .getByRole("tab", { name: "外观" })
      .evaluate((el) => getComputedStyle(el, "::after").content),
  ).toBe("none");

  await expect(dialog).toHaveCSS("transform", "none");
  await recordBox();

  for (const name of ["编辑器", "翻译", "Ask Opus", "关于"]) {
    await dialog.getByRole("tab", { name }).click();
    await expect(dialog.getByRole("tabpanel", { name })).toBeVisible();
    await recordBox();
  }

  // Translation body scrolls vertically while keeping zero horizontal overflow.
  await dialog.getByRole("tab", { name: "翻译" }).click();
  const formBody = dialog.locator(".settings-body");
  await expect(formBody).toHaveCSS("overflow-y", "auto");
  expect(
    await formBody.evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeGreaterThan(0);
  expect(await bodyHorizontalOverflow(dialog)).toBe(0);

  // Switching categories keeps one steady height and top position.
  for (const box of boxes) {
    expect(Math.abs(box.height - 600)).toBeLessThanOrEqual(1);
  }
  expect(
    Math.max(...boxes.map((b) => b.top)) - Math.min(...boxes.map((b) => b.top)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.max(...boxes.map((b) => b.navTop)) -
      Math.min(...boxes.map((b) => b.navTop)),
  ).toBeLessThanOrEqual(1);

  await dialog.getByRole("button", { name: "关闭设置" }).click();
  await expect(dialog).toHaveCount(0);

  // 640px: icon rail, steady workspace, zero horizontal clipping.
  await page.setViewportSize({ width: 640, height: 600 });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(page.locator(".settings-navigation")).toHaveCSS("width", "56px");
  await expect(dialog).toHaveCSS("height", "552px");
  expect(await bodyHorizontalOverflow(dialog)).toBe(0);

  await dialog.getByRole("tab", { name: "翻译" }).click();
  expect(await bodyHorizontalOverflow(dialog)).toBe(0);
});

test("uses visual theme cards, soft rounded controls, and adjacent numeric units", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seed(page);
  await setVisualMedia(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });

  // Visual 3-card theme radiogroup on 外观.
  const themeGroup = dialog.getByRole("radiogroup", { name: "主题" });
  await expect(themeGroup).toBeVisible();
  const lightCard = themeGroup.getByRole("radio", { name: "浅色" });
  const darkCard = themeGroup.getByRole("radio", { name: "深色" });
  const systemCard = themeGroup.getByRole("radio", { name: "跟随系统" });
  await expect(darkCard).toHaveAttribute("aria-checked", "true");
  await expect(lightCard).toHaveCSS("height", "86px");
  await expect(lightCard).toHaveCSS("border-radius", "12px");

  await lightCard.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(lightCard).toHaveAttribute("aria-checked", "true");
  await expect(systemCard).toHaveAttribute("aria-checked", "false");
  // The controls stay opaque while the dialog filters the editor behind it.
  await expect(dialog).toHaveCSS("backdrop-filter", /blur\(/);

  await dialog.getByRole("tab", { name: "编辑器" }).click();
  const group = dialog.locator(".settings-group");
  await expect(group).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(dialog.locator(".settings-row").first()).toHaveCSS(
    "min-height",
    "64px",
  );

  // Numeric fields use centered soft rounded boxes with adjacent units.
  const bodySize = dialog.getByLabel("正文字号");
  await expect(bodySize).toHaveCSS("width", "76px");
  await expect(bodySize).toHaveCSS("height", "36px");
  await expect(bodySize).toHaveCSS("border-radius", "10px");
  await expect(bodySize).toHaveCSS("text-align", "center");
  await expect(bodySize).toHaveAttribute(
    "aria-describedby",
    "settings-body-size-description settings-body-size-unit",
  );
  await expect(dialog.locator(".settings-number-unit").nth(0)).toHaveText("px");
  await expect(dialog.locator(".settings-number-unit").nth(1)).toHaveText("倍");
  await expect(dialog.locator(".settings-number-unit").nth(2)).toHaveText("px");

  const font = dialog.getByLabel("字体", { exact: true });
  await expect(font).toHaveCSS("height", "36px");
  await expect(font).toHaveCSS("border-radius", "10px");
  await font.selectOption("custom");
  const customFont = dialog.getByLabel("自定义字体");
  await expect(customFont).toHaveCSS("height", "36px");
  await expect(customFont).toHaveCSS("border-radius", "10px");

  await dialog.getByRole("tab", { name: "翻译" }).click();
  const endpoint = dialog.getByLabel("API 端点");
  await expect(endpoint).toHaveCSS("height", "36px");
  await expect(endpoint).toHaveCSS("border-radius", "10px");
  expect(
    await endpoint.evaluate((el) => el.closest(".settings-row")?.className),
  ).toContain("settings-row-stacked");
  expect(
    await endpoint.evaluate((el) => getComputedStyle(el).fontFamily),
  ).toContain("monospace");

  await expect(dialog.getByLabel("并发数")).toHaveCSS("border-radius", "10px");
  await expect(
    dialog.locator(".settings-number-unit").first(),
  ).toHaveText("个");

  for (const name of ["清除", "获取模型列表", "测试连接"]) {
    const button = dialog.getByRole("button", { name });
    await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(button).toHaveCSS("height", "36px");
    await expect(button).toHaveCSS("border-radius", "10px");
  }

  await dialog.getByRole("tab", { name: "关于" }).click();
  const updateButton = dialog.getByRole("button", { name: "检查更新" });
  await expect(updateButton).toHaveCSS("height", "36px");
  await expect(updateButton).toHaveCSS("border-radius", "10px");
});

test("keeps cohesive surface contrast and zero overflow in both themes", async ({
  page,
}) => {
  for (const theme of ["dark", "light"] as const) {
    await page.setViewportSize({ width: 1280, height: 720 });
    await seed(page, theme);
    await setVisualMedia(page);
    await page.getByRole("button", { name: "设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "设置" });

    await expect(dialog).toHaveCSS("backdrop-filter", /blur\(/);
    const base = await dialog.evaluate(el => getComputedStyle(el).getPropertyValue("--settings-surface").trim());
    expect(base.toLowerCase()).toBe(theme === "dark" ? "#292929" : "#ffffff");

    await dialog.getByRole("tab", { name: "编辑器" }).click();
    const widthInput = dialog.getByRole("spinbutton", { name: "内容宽度" });
    await widthInput.focus();
    const expectedBorder =
      theme === "dark" ? "rgb(145, 145, 145)" : "rgb(115, 115, 115)";
    await expect(widthInput).toHaveCSS("outline-style", "none");
    await expect(widthInput).toHaveCSS("border-top-color", expectedBorder);

    for (const tab of ["外观", "编辑器", "翻译", "Ask Opus", "关于"]) {
      await dialog.getByRole("tab", { name: tab }).click();
      expect(await bodyHorizontalOverflow(dialog)).toBe(0);
    }
  }
});

test("previews a custom accent without clipping its HEX value or recoloring the document", async ({ page }) => {
  await page.setViewportSize({ width: 680, height: 480 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page, "light");
  const sidebar = page.locator(".sidebar");
  const canvas = page.locator(".editor-area");
  await expect(sidebar).toHaveCSS("background-color", "rgb(247, 247, 247)");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  const hex = dialog.getByLabel("主题色 HEX 色值");
  await dialog.getByRole("button", { name: "松绿" }).click();
  await expect(hex).toHaveValue("#397968");
  await expect(sidebar).not.toHaveCSS("background-color", "rgb(247, 247, 247)");
  await expect(canvas).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await hex.fill("#f3ee66");
  await hex.press("Enter");
  await expect(hex).toHaveValue("#F3EE66");
  expect(await hex.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(dialog.getByLabel("自定义主题色")).toHaveValue("#f3ee66");
  expect(await bodyHorizontalOverflow(dialog)).toBe(0);
  await dialog.getByRole("button", { name: "恢复默认" }).click();
  await expect(hex).toHaveValue("");
  await expect(sidebar).toHaveCSS("background-color", "rgb(247, 247, 247)");
});

test("keeps the six agent choices round, keyboard selectable and on one narrow settings pane", async ({ page }) => {
  await page.setViewportSize({width: 680,height: 480});
  await seed(page, "light");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog", {name:"设置"});
  await dialog.getByRole("tab", { name: "Ask Opus" }).click();
  const first = dialog.getByRole("radio", {name:"Codex"});
  expect(await first.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.width === rect.height && rect.width >= 14;
  })).toBe(true);
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("radio", { name:"Claude Code" })).toBeChecked();
  expect(await bodyHorizontalOverflow(dialog)).toBe(0);
  await expect(dialog).not.toContainText(/已安装|未登录|未安装|检查连接/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
