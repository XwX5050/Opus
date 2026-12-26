import { expect, test, type Page } from "@playwright/test";
import { setVisualMedia } from "./visualMedia";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const name = "/docs/lecture.md";
const stage = (page: Page) => page.locator(".presentation-overlay");
const shown = (page: Page) => page.locator(".presentation-scroller .cm-content");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const key = (page: Page, key: string) => page.keyboard.press(key);

async function seed(page: Page, text: string) {
  const fixture: E2eFixtureSpec = {
    files: [{ path: name, text }],
    session: {
      activePath: name, openPaths: [name], recent: [], workspacePath: null,
      translationSettings: {
        endpoint: "http://localhost:8080/v1", model: "test", targetLanguage: "中文", concurrency: 3,
      },
    },
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(value => { window.__E2E_FIXTURE__ = value; }, fixture);
  await page.goto("/");
  await page.locator(".markdown-editor .cm-content").waitFor();
}

async function open(page: Page) {
  await button(page, "展开右侧栏").click();
  await button(page, "演示模式").click();
  await expect(stage(page)).toHaveAttribute("data-mode", "talk");
  await expect(shown(page)).toBeVisible();
}

const lecture = [
  "# 自然分节", "", "问题", "", "答案", "",
  "## 方法", "", "第一段", "", "- 先观察", "- 再比较", "- 最后验证", "",
  "## 推导", "", "从公式开始", "", "$$x^2 + y^2$$", "", "得出结论", "",
  "## 代码", "", "```ts", "let a = 1;", "const b = a + 2;", "console.log(b);", "```", "",
  "## 结果", "", "| 变量 | 结果 |", "|---|---|", "| a | 1 |", "| b | 3 |",
].join("\n");

test("starts with the visible caret, walks list steps and keeps the same paragraph across mode changes", async ({ page }) => {
  await seed(page, lecture);
  await page.getByText("第一段", { exact: true }).click();
  await key(page, "ControlOrMeta+Shift+e");
  await expect(stage(page)).toHaveAttribute("data-mode", "reading");
  await expect(shown(page).locator(".stage-current")).toContainText("第一段");
  await expect(page.getByTestId("app-background")).toHaveAttribute("inert", "");
  await key(page, "m");
  await expect(shown(page)).toContainText("方法");
  await expect(shown(page)).not.toContainText("再比较");
  await key(page, "Space");
  await expect(shown(page)).toContainText("先观察");
  await expect(shown(page)).not.toContainText("再比较");
  await key(page, "ArrowRight");
  await expect(shown(page)).toContainText("再比较");
  await expect(shown(page)).not.toContainText("最后验证");
  await key(page, "m");
  await expect(shown(page).locator(".stage-current")).toContainText("再比较");
  const reader = stage(page).locator(".cm-scroller");
  const top = await reader.evaluate(el => el.scrollTop);
  await key(page, "m");
  await key(page, "m");
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0);
  await key(page, "t");
  await expect(stage(page)).toHaveAttribute("data-theme", "light");
  await key(page, "Escape");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("focused reading distinguishes the current paragraph and can restore the entire text", async ({ page }) => {
  await seed(page, "# 阅读测试\n\n第一段\n\n第二段\n\n第三段");
  await setVisualMedia(page, { motion: "reduce" });
  await page.getByText("第二段", { exact: true }).click();
  await key(page, "ControlOrMeta+Shift+e");
  const line = (text: string) => shown(page).locator(".cm-line", { hasText: text });
  const current = line("第二段");
  const next = line("第三段");
  await expect(current).toHaveClass(/stage-current/);
  await expect(current).toHaveCSS("opacity", "1");
  await expect(current).toHaveCSS("filter", "none");
  expect(await next.evaluate(el => Number(getComputedStyle(el).opacity))).toBeLessThan(.5);
  await expect(next).toHaveCSS("filter", /blur\(/);
  await key(page, "ArrowRight");
  await expect(next).toHaveClass(/stage-current/);
  await expect(next).toHaveCSS("filter", "none");
  await expect(current).toHaveCSS("filter", /blur\(/);
  await button(page, "演示选项").click();
  await button(page, "减淡其他段落").click();
  await expect(current).toHaveCSS("filter", "none");
  await expect(current).toHaveCSS("opacity", "1");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("keeps surrounding text sharp with increased contrast in focused reading", async ({ page }) => {
  await seed(page, "当前段落\n\n另一段文字");
  await page.emulateMedia({ contrast: "more" });
  await page.locator(".markdown-editor .cm-content").focus();
  await key(page, "ControlOrMeta+Shift+e");
  await expect(shown(page).locator(".stage-current")).toHaveText("当前段落");
  const other = shown(page).locator(".cm-line", { hasText: "另一段文字" });
  await expect(other).toHaveCSS("opacity", "1");
  expect(await other.evaluate(el => getComputedStyle(el).filter)).toBe("none");
});

test("supports chapter jumps, formula, code line and table magnification", async ({ page }) => {
  await seed(page, lecture);
  await open(page);
  await key(page, "g");
  await page.getByRole("dialog", { name: "章节目录" }).getByText("推导").click();
  await expect(shown(page)).toContainText("从公式开始");
  await key(page, "Space");
  await shown(page).locator(".md-math .katex").click();
  const inspector = page.getByRole("dialog", { name: "放大内容" });
  await expect(inspector.locator(".katex")).toBeVisible();
  await key(page, "=");
  await expect(inspector).toContainText("120%");
  await key(page, "Escape");
  await expect(inspector).toHaveCount(0);
  await expect(shown(page)).not.toContainText("得出结论");
  await key(page, "Space");
  await expect(shown(page)).toContainText("得出结论");
  await expect(shown(page).locator(".md-math-block")).toBeVisible();
  await key(page, "PageDown");
  const codeSize = (root: ReturnType<typeof shown>) =>
    root.locator(".cm-live-preview-code-line-middle .cm-live-preview-code-block").first()
      .evaluate(el => Number.parseFloat(getComputedStyle(el).fontSize));
  const normalSize = await codeSize(shown(page));
  await shown(page).locator(".cm-live-preview-code-line-middle").nth(1).click();
  expect(await codeSize(inspector)).toBeGreaterThan(normalSize);
  await expect(inspector.locator(".stage-current")).toHaveText("const b = a + 2;");
  await key(page, "ArrowDown");
  await expect(inspector.locator(".stage-current")).toHaveText("console.log(b);");
  await inspector.locator(".cm-live-preview-code-line-middle").first().click();
  await expect(inspector.locator(".stage-current")).toHaveText("let a = 1;");
  await key(page, "Escape");
  await key(page, "End");
  await shown(page).getByText("变量").click();
  await expect(inspector.locator("table")).toContainText("结果");
  await button(page, "关闭放大").click();
  await key(page, "Home");
  await expect(shown(page)).toContainText("问题");
  await expect(shown(page)).not.toContainText("答案");
});

test("magnifies a rendered illustration without advancing the talk", async ({ page }) => {
  await page.route("https://static.example.org/ranges.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="260"><path stroke="gray" d="M40 90H720"/></svg>',
  }));
  await seed(page, "# 原理\n\n![示意图](https://static.example.org/ranges.svg)\n\n还没有讲到这里");
  await open(page);
  await shown(page).getByRole("img", { name: "示意图" }).click();
  const detail = page.locator(".stage-detail-body");
  await expect(detail.getByRole("img", { name: "示意图" })).toBeVisible();
  const before = await detail.locator("img").boundingBox();
  await key(page, "=");
  await expect.poll(async () => (await detail.locator("img").boundingBox())!.width)
    .toBeGreaterThan(before!.width);
  await key(page, "Escape");
  await expect(detail).toHaveCount(0);
  await expect(shown(page)).not.toContainText("还没有讲到这里");
});

test("pairs a revealed image with its explanation on wide screens and stacks them on narrow screens", async ({ page }) => {
  await page.route("https://static.example.org/plot.svg", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="320"><circle cx="300" cy="120" r="60" fill="gray"/></svg>',
  }));
  await seed(page, "## 对照图\n\n先观察这条曲线。\n\n![曲线](https://static.example.org/plot.svg)\n\n留给下一步的结论。");
  await open(page);
  const area = page.locator(".presentation-scroller");
  await expect(area.getByRole("img", { name: "曲线" })).toHaveCount(0);
  await key(page, "Space");
  const image = area.getByRole("img", { name: "曲线" });
  await expect(image).toBeVisible();
  await expect(area).not.toContainText("留给下一步");
  const paragraph = area.getByText("先观察这条曲线。", { exact: true });
  const box = (await paragraph.boundingBox())!;
  expect((await image.boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width);
  if (await page.evaluate(() => !!document.fullscreenElement)) {
    await key(page, "f");
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  }
  await page.setViewportSize({ width: 720, height: 800 });
  await expect(area).toHaveAttribute("data-spread", "false");
  await expect.poll(() => area.evaluate(element => {
    const img = element.querySelector("img.md-image")!;
    const line = [...element.querySelectorAll(".cm-line")].find(el => el.textContent?.includes("先观察"))!;
    return img.getBoundingClientRect().top >= line.getBoundingClientRect().bottom;
  })).toBe(true);
  await expect(area).not.toContainText("留给下一步");
});

test("opens a talk or only the selection from more actions without opening the sidebar", async ({ page }) => {
  await seed(page, "Intro\n\nChosen\n\nTail");
  const more = button(page, "更多文档操作");
  const present = page.getByRole("menuitem", { name: "演示模式", exact: true });
  await more.click();
  await present.click();
  await expect(stage(page)).toHaveAttribute("data-mode", "talk");
  await expect(shown(page)).toContainText("Intro");
  await button(page, "退出演示").click();
  await expect(more).toBeFocused();
  await page.locator(".cm-content").getByText("Chosen", { exact: true }).dblclick();
  await more.click();
  await present.click({ modifiers: ["Shift"] });
  await expect(shown(page)).toHaveText("Chosen");
  await button(page, "退出演示").click();
  await expect(button(page, "展开右侧栏")).toBeVisible();
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("presents only the selection and preserves undo, document and selection on exit", async ({ page }) => {
  await seed(page, "Intro\n\nExample\n\nTail");
  const content = page.locator(".markdown-editor .cm-content");
  await content.focus();
  await key(page, "ControlOrMeta+a");
  await page.keyboard.insertText("Before\n\nChosen\n\nAfter");
  await content.getByText("Chosen", { exact: true }).dblclick();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain("Chosen");
  await content.getByText("Chosen", { exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /演示|阅读/ })).toHaveCount(0);
  await key(page, "Escape");
  await button(page, "展开右侧栏").click();
  await button(page, "演示模式").click({ modifiers: ["Shift"] });
  await expect(shown(page)).toHaveText("Chosen");
  await key(page, "m");
  await expect(shown(page)).toHaveText("Chosen");
  await button(page, "退出演示").click();
  await expect(stage(page)).toHaveCount(0);
  await expect(content).toContainText("Before");
  await content.focus();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain("Chosen");
  await key(page, "ControlOrMeta+z");
  await expect(content).toContainText("Example");
  await expect(content).not.toContainText("Chosen");
});

test("starts from a completed translation and compares a paragraph without more requests", async ({ page }) => {
  await seed(page, "# Title\n\nFirst paragraph.\n\nSecond paragraph.");
  await button(page, "展开右侧栏").click();
  await button(page, "翻译文档").click();
  await expect(button(page, "显示原文")).toBeVisible();
  await button(page, "演示模式").click();
  await expect(shown(page)).toContainText("Ｆｉｒｓｔ");
  await key(page, "Space");
  await key(page, "v");
  await expect(shown(page).locator(".stage-current")).toContainText("Second paragraph");
  await key(page, "b");
  const compare = page.getByRole("dialog", { name: "当前段落双语对照" });
  await expect(compare).toContainText("Second paragraph");
  await expect(compare).toContainText("Ｓｅｃｏｎｄ");
  await key(page, "Escape");
  await key(page, "Escape");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".markdown-editor")).toContainText("Ｆｉｒｓｔ");
  expect(await page.evaluate(() => window.__E2E_PORT__!.translationCallCount)).toBe(1);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("keeps notes and unrevealed content out of the synced audience window", async ({ page }) => {
  await seed(page, "# Public\n\n<!-- notes: private cue -->\n\nFirst point\n\nSecond point");
  await open(page);
  await key(page, "n");
  const notes = page.getByRole("textbox", { name: "本节备注" });
  await expect(notes).toHaveValue("private cue");
  await notes.fill("private change");
  await key(page, "Escape");
  const popup = page.waitForEvent("popup");
  await button(page, "演示选项").click();
  await stage(page).getByText("打开观众窗口", { exact: true }).click();
  const audience = await popup;
  const body = audience.locator("body");
  await expect(body).toContainText("First point");
  await expect(body).not.toContainText("Second point");
  await expect(body).not.toContainText("private");
  await expect(body.locator(".app-shell")).toHaveCount(0);
  await key(page, "n");
  await expect(notes).toHaveValue("private change");
  await expect(body).not.toContainText("private");
  await key(page, "n");
  await key(page, "Space");
  await expect(body).toContainText("Second point");
  await key(page, "p");
  await page.mouse.move(420, 310);
  await page.mouse.down();
  await page.mouse.move(610, 320, { steps: 6 });
  await page.mouse.up();
  await expect(audience.locator(".stage-strokes path")).toHaveCount(1);
  await button(page, "撤销上一笔").click();
  await expect(audience.locator(".stage-strokes path")).toHaveCount(0);
  await key(page, "l");
  await page.mouse.move(654, 300);
  await expect(audience.locator(".stage-laser")).toBeVisible();
  await key(page, "Escape");
  await expect(audience.locator(".stage-laser")).toHaveCount(0);
  await button(page, "退出演示").click();
  await expect.poll(() => audience.isClosed()).toBe(true);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("advances within long code before moving on and does not detach its heading", async ({ page }) => {
  const lines = Array.from({ length: 90 }, (_, n) => "const item" + n + " = " + n + ";");
  await seed(page, ["## Long example", "", "```js", ...lines, "```", "", "## Next chapter", "", "Done"].join("\n"));
  await page.setViewportSize({ width: 860, height: 560 });
  await open(page);
  await expect(shown(page)).toContainText("Long example");
  await expect(shown(page)).toContainText("item0");
  const scroll = stage(page).locator(".cm-scroller");
  await key(page, "Space");
  await expect.poll(() => scroll.evaluate(e => e.scrollTop)).toBeGreaterThan(20);
  await expect(shown(page)).not.toContainText("Next chapter");
  // WebKit can revise its estimated scrollHeight as code is virtualized.
  // The last line may be mounted well before it is visible to an audience.
  for (let i = 0; i < 14; i++) {
    const remaining = await scroll.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight);
    if (remaining <= 3) break;
    await key(page, "Space");
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  await expect(shown(page).locator(".cm-line", { hasText: "item89" })).toBeInViewport();
  await key(page, "Space");
  await expect(shown(page)).toContainText("Next chapter");
  await expect.poll(() => scroll.evaluate(e => e.scrollTop)).toBe(0);
  await key(page, "PageUp");
  await expect(shown(page)).toContainText("Long example");
});

test("uses the latest visible paragraph after a trackpad scroll and survives a resize", async ({ page }) => {
  const paras = Array.from({ length: 65 }, (_, i) => "第 " + i + " 段，" + "这是需要自然换行的文字。".repeat(3));
  await seed(page, ["# 阅读", ...paras].join("\n\n"));
  await page.locator(".markdown-editor .cm-content").focus();
  await key(page, "ControlOrMeta+Shift+e");
  const focus = shown(page).locator(".stage-current");
  await expect(focus).toHaveText(paras[0]);
  // The first paragraph can be in the DOM while Chromium is still
  // switching fullscreen surfaces. Target the settled scroll owner.
  if (await page.evaluate(() => document.fullscreenEnabled)) {
    await expect(stage(page)).toHaveAttribute("data-fullscreen", "true");
  }
  const reader = stage(page).locator(".cm-scroller");
  await expect.poll(() => reader.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await reader.hover();
  await page.mouse.wheel(0, 1800);
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(focus).not.toHaveText(paras[0]);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
    requestAnimationFrame(() => resolve()))));
  const active = await focus.innerText();
  await key(page, "m");
  await expect(focus).toHaveText(active);
  if (await page.evaluate(() => !!document.fullscreenElement)) {
    await key(page, "f");
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  }
  await page.setViewportSize({ width: 720, height: 550 });
  await key(page, "=");
  await expect(focus).toHaveText(active);
  await key(page, "m");
  await expect(focus).toHaveText(active);
  await expect(focus).toBeInViewport();
});

test("indexes large notes in a worker, searches all sections and exits on the same document", async ({ page }) => {
  const chapters = Array.from({ length: 180 }, (_, i) =>
    "## Chapter " + (i + 1) + "\n\n" + ("Body text " + (i + 1) + ". ").repeat(70));
  await seed(page, chapters.join("\n\n"));
  const worker = page.waitForEvent("worker", w => w.url().includes("deck.worker"));
  await open(page);
  await worker;
  await key(page, "g");
  await page.getByRole("textbox", { name: "搜索章节" }).fill("Chapter 179");
  await key(page, "Enter");
  await expect(shown(page)).toContainText("Body text 179");
  await button(page, "退出演示").click();
  await expect(stage(page)).toHaveCount(0);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("keeps shortcuts inside the overlay and returns keyboard focus to the editor", async ({ page }) => {
  await seed(page, lecture);
  const editor = page.locator(".markdown-editor .cm-content");
  await editor.focus();
  await key(page, "ControlOrMeta+Shift+Enter");
  await expect(stage(page)).toHaveAttribute("data-mode", "talk");
  await key(page, "g");
  const contents = page.getByRole("dialog", { name: "章节目录" });
  const last = contents.getByRole("button", { name: /结果/ });
  await last.focus();
  await expect(last).toBeFocused();
  await key(page, "Tab");
  await expect(contents.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await key(page, "Escape");
  await expect(contents).toHaveCount(0);
  await stage(page).getByRole("button", { name: "跳到第 3 节 推导" }).click();
  await expect(shown(page)).toContainText("从公式开始");
  await button(page, "退出演示").click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("hello");
  await expect(editor).toContainText("hello");
});
