import { expect, test, type Page } from "@playwright/test";
import { setVisualMedia } from "./visualMedia";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const file = "/notes/核对报告.md";
const sentence = "选中文字可以复制，也可以直接询问助手。";
const text = [
  "这是一段普通正文。", "", sentence, "", "右键点击这里不应该沿用上一个选区。", "",
  "| 章节 | 状态 |", "| --- | --- |", "| 第一章 | 已核对 |", "",
].join("\n");
const popup = (page: Page) => page.locator(".context-popup");
const paragraph = (page: Page) => page.locator(".cm-content").getByText(sentence, { exact: true });
const labels = async (page: Page) => popup(page).getByRole("menuitem").evaluateAll(items =>
  items.map(item => item.firstChild?.textContent),
);
const editing = ["撤销", "粘贴", "全选", "添加书签", "翻译文档"];
const withSelection = ["撤销", "剪切", "复制", "粘贴", "全选", "添加书签（所选内容）", "Ask Opus", "翻译所选内容"];

async function seed(page: Page, theme: "dark" | "light" = "light") {
  const spec: E2eFixtureSpec = {
    files: [{ path: file, text }],
    session: { recent: [], activePath: file, openPaths: [file], workspacePath: null, theme },
  };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, spec);
  await page.goto("/");
  await expect(paragraph(page)).toBeVisible();
}

async function selectSentence(page: Page) {
  const box = (await paragraph(page).boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain(sentence);
}

async function rightClickLine(page: Page) {
  await paragraph(page).click({ button: "right", position: { x: 64, y: 10 } });
  await expect(popup(page)).toBeVisible();
}

for (const theme of ["light", "dark"] as const) {
  test("title rename uses a single rounded hairline while cells retain the inset glow in " + theme, async ({ page }) => {
    await seed(page, theme);
    const button = page.locator(".document-title-button");
    const origin = (await button.boundingBox())!;
    await button.click();
    const title = page.getByRole("textbox", { name: "文档标题" });
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS("outline-style", "none");
    await expect(title).toHaveCSS("border-width", "1px");
    const field = await title.evaluate(el => {
      const style = getComputedStyle(el);
      return { shadow: style.boxShadow, radius: parseFloat(style.borderRadius),
        left: el.getBoundingClientRect().left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) };
    });
    expect(field.shadow).toBe("none");
    expect(field.radius).toBeGreaterThanOrEqual(14);
    expect(field.left).toBeCloseTo(origin.x, 0);
    await title.press("Escape");
    const cell = page.locator(".markdown-editor .md-table td").first();
    await cell.click();
    await expect(cell).toHaveCSS("box-shadow", /inset/);
    await expect(page.locator(".tab-dirty")).toHaveCount(0);
  });

  test("glass menus show only the pointer or keyboard target in " + theme, async ({ page }) => {
    await seed(page, theme);
    await setVisualMedia(page);
    await selectSentence(page);
    await rightClickLine(page);
    expect(await labels(page)).toEqual(withSelection);
    await expect(popup(page)).toHaveCSS("width", "164px");
    const rows = popup(page).getByRole("menuitem");
    const filled = () => rows.evaluateAll(items => items.filter(item =>
      getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)",
    ).map(item => item.firstChild?.textContent));
    const glass = await popup(page).evaluate(e => {
      const css = getComputedStyle(e);
      return css.getPropertyValue("backdrop-filter") || css.getPropertyValue("-webkit-backdrop-filter");
    });
    expect(glass).toContain("blur(");
    await expect(rows.first()).toHaveCSS("outline-style", "none");
    await rows.nth(2).hover();
    await expect.poll(filled).toEqual(["复制"]);
    await page.keyboard.press("ArrowDown");
    await expect.poll(filled).toEqual(["粘贴"]);
    await rows.nth(4).hover();
    await expect.poll(filled).toEqual(["全选"]);
    await page.mouse.move(4, 4);
    await expect.poll(filled).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(popup(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain(sentence);
  });
}

test("blank space cannot inherit selection actions from the previous right-click", async ({ page }) => {
  await seed(page);
  await rightClickLine(page);
  expect(await labels(page)).toEqual(editing);
  await page.keyboard.press("Escape");
  await selectSentence(page);
  await rightClickLine(page);
  expect(await labels(page)).toEqual(withSelection);
  await page.keyboard.press("Escape");
  const scroller = page.locator(".markdown-editor .cm-scroller");
  const rect = (await scroller.boundingBox())!;
  await page.mouse.click(rect.x + rect.width - 15, rect.y + rect.height - 20, { button: "right" });
  await expect(popup(page)).toBeVisible();
  expect(await labels(page)).toEqual(editing);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "编辑模式" }).click();
  await expect(page.locator(".cm-content")).toHaveAttribute("contenteditable", "false");
  await page.getByText("这是一段普通正文。").click();
  await rightClickLine(page);
  expect(await labels(page)).toEqual(["全选", "添加书签", "翻译文档"]);
  await page.keyboard.press("Escape");
  await selectSentence(page);
  await rightClickLine(page);
  expect(await labels(page)).toEqual(["复制", "全选", "添加书签（所选内容）", "Ask Opus", "翻译所选内容"]);
});
