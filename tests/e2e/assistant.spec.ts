import { expect, test, type Page } from "@playwright/test";
import { setVisualMedia } from "./visualMedia";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const path = "/notes/海岸.md";
const other = "/notes/日记.md";
const heading = "# 潮汐笔记";
const initial = heading + "\n\n涨潮时，海水淹没礁石。\n\n## 待补充\n\n内部备注";
const editor = (page: Page) => page.locator(".markdown-editor .cm-content");
const panel = (page: Page) => page.getByRole("complementary", { name: "Ask Opus 侧栏" });
const input = (page: Page) => page.getByRole("textbox", { name: "给 Ask Opus 发消息" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const shortcut = (page: Page) => page.keyboard.press("ControlOrMeta+k");

declare global {
  interface Window {
    modelCalls: string[];
    skillLookups: string[];
    chatCalls: {
      conversationId: string; referenceFollowup?: boolean; skillIds?: readonly string[]; provider: string; prompt: string;
      stopped: boolean; model?: string; effort?: string; fast?: boolean;
    }[];
    completeChat: ((text: string) => void)[];
    streamChat: ((text: string) => void)[];
    usageChat: ((value: { usedTokens: number; contextWindow?: number }) => void)[];
  }
}
async function seed(page: Page, theme: "dark" | "light" = "light", extra: E2eFixtureSpec["files"] = [], opened: string[] = []) {
  const fixture: E2eFixtureSpec = {
    files: [
      { path, text: initial },
      { path: other, text: "另一篇打开的笔记" },
      { path: "/notes/参考/观测.md", text: "日出时间是六点。" },
      ...extra,
    ],
    workspace: { path: "/notes", title: "笔记" },
    session: { theme, openPaths: [path, other, ...opened], activePath: path, workspacePath: "/notes", recent: [] },
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((spec) => { window.__E2E_FIXTURE__ = spec; }, fixture);
  await page.goto("/");
  await expect(editor(page)).toContainText("涨潮");
  await page.evaluate(() => {
    window.chatCalls = [];
    window.completeChat = [];
    window.streamChat = [];
    window.usageChat = [];
    window.modelCalls = [];
    window.__E2E_PORT__!.listAssistantModels = async ({ provider, model }) => {
      window.modelCalls.push(provider + "/" + (model || ""));
      const levels = ["low", "medium", "high"].map(id => ({ id, name: id }));
      if (provider === "codex") return {
        currentModel: "alpha",
        models: [
          { id: "alpha", name: "Alpha", efforts: levels, defaultEffort: "medium", supportsFast: true },
          { id: "beta", name: "Beta", efforts: levels.slice(0, 2), defaultEffort: "low" },
          { id: "fixed", name: "Solo", efforts: [] },
        ],
      };
      if (provider === "kimi") return {
        currentModel: model ?? "k2",
        models: [
          { id: "k2", name: "K2", efforts: levels, defaultEffort: "low", dynamic: model === "k3" },
          { id: "k3", name: "K3", efforts: model === "k3" ? [{ id: "max", name:"Max" }, ...levels] : [],
            defaultEffort: "max", dynamic: model !== "k3" },
        ],
      };
      // Even an unexpected capability flag must never expose Fast on another provider.
      return { currentModel:"abc", models:[{id:"abc",name:"Gamma", efforts:[], supportsFast:true}] };
    };
    window.__E2E_PORT__!.runAssistant = ({
      conversationId, referenceFollowup, provider, prompt, signal, onDelta, onUsage, model, effort, fast, skillIds,
    }) => new Promise((resolve, reject) => {
      const record = { conversationId, referenceFollowup, provider, prompt, stopped: false, model, effort, fast, skillIds };
      window.chatCalls.push(record);
      window.streamChat.push(onDelta);
      window.usageChat.push(value => onUsage?.(value));
      window.completeChat.push(text => {
        if (text === "auth") { reject("auth"); return; }
        resolve(text);
      });
      signal.addEventListener("abort", () => { record.stopped = true; });
    });
  });
}
async function finish(page: Page, text: string, index = 0) {
  await page.evaluate(([i,t]) => window.completeChat[i](t), [index, text] as const);
}
async function requestReferences(page: Page, ids: number[], index = 0) {
  await finish(page, "OPUS_READ " + JSON.stringify(ids), index);
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(index + 2);
  return page.evaluate(i => window.chatCalls[i].prompt, index + 1);
}
const waiting = (page: Page) => panel(page).locator(".assistant-turn").last()
  .getByRole("status", { name: "Thinking" });

async function send(page: Page, question: string) {
  await input(page).fill(question);
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
}
const railButton = (page: Page) => page.getByRole("navigation", { name: "活动栏" })
  .getByRole("button", { name: "Ask Opus", exact: true });
const rightAction = (page: Page, name: string) =>
  page.locator('.app-header .right-sidebar-actions[aria-label="右侧栏工具"]')
    .getByRole("button", { name, exact: true });
async function closeWorkspace(page: Page) {
  await page.locator(".sidebar-settings-row").hover();
  await button(page, "切换文件夹").click();
  await page.getByRole("menuitem", { name: "关闭文件夹" }).click();
}
const modelPicker = (page: Page) => panel(page).getByRole("button", { name: /^选择模型/ });
const meter = (page: Page) => panel(page).getByRole("button", { name: /^上下文用量/ });
const enabledApply = (page: Page) => button(page, "应用修改").and(page.locator(":enabled"));
async function narrowPanel(page: Page) {
  const resize = page.getByRole("slider", { name: "调整 Ask Opus 宽度" });
  for (let i = 0; i < 5; i++) await resize.press("ArrowRight");
  await expect(panel(page)).toHaveCSS("width", "288px");
}
const effortSlider = (page: Page) => panel(page).getByRole("slider", { name: "思考程度" });
const modelLink = (page: Page) => panel(page).getByRole("button", { name: /^切换模型/ });
const openModels = async (page: Page) => {
  if (!await modelLink(page).isVisible()) await modelPicker(page).click();
  await modelLink(page).click();
};
const agents = ["Codex", "Claude Code", "Antigravity", "Kimi Code", "Gemini CLI", "OpenCode"];
async function choose(page: Page, name: string) {
  await button(page, "设置").click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "Ask Opus" }).click();
  await expect(dialog.getByRole("radio")).toHaveCount(6);
  for (const entry of agents) {
    await expect(dialog.getByRole("radio", { name: entry, exact: true })).toBeVisible();
  }
  await dialog.getByRole("radio", { name, exact: true }).click();
  await expect(dialog.getByRole("radio", { name, exact: true })).toBeChecked();
  await button(page, "关闭设置").click();
  await expect(dialog).toHaveCount(0);
}
test("keeps the left chat shortcut in sync with the outline and chat controls in the header", async ({ page }) => {
  await seed(page);
  await expect(railButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(railButton(page)).toHaveAttribute("title", /^Ask Opus \((?:⌘K|Ctrl\+K)\)$/);
  await button(page, "展开右侧栏").click();
  await expect(page.locator(".outline-sidebar").getByRole("button", { name: "Ask Opus" })).toHaveCount(0);
  await expect(rightAction(page, "大纲")).toHaveAttribute("aria-pressed", "true");
  await expect(rightAction(page, "Ask Opus")).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.modelCalls)).toEqual([]);
  await railButton(page).click();
  await expect(railButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(rightAction(page, "Ask Opus")).toHaveAttribute("aria-pressed", "true");
  await expect(rightAction(page, "大纲")).toHaveAttribute("aria-pressed", "false");
  await expect(input(page)).toBeFocused();
  await expect(panel(page).getByRole("heading", { name: "Ask Opus", exact: true })).toBeVisible();
  await expect(input(page)).toHaveAttribute("placeholder", "Ask Opus · @ 引用笔记 · / 选择技能");
  await expect(panel(page)).toHaveCSS("width", "368px");
  await expect(panel(page).getByRole("button", { name: "大纲", exact: true })).toHaveCount(0);
  await expect(panel(page).locator(".outline-document-actions,.outline-tree,.assistant-toggle")).toHaveCount(0);
  await expect(panel(page)).not.toContainText(/Codex|Claude Code|Antigravity|Kimi Code|Gemini CLI|OpenCode|已安装|未登录|可用|扫描/);
  await expect(modelPicker(page)).toContainText("Alpha");
  await choose(page, "Antigravity");
  await expect(modelPicker(page)).toContainText("Gamma");
  await input(page).fill("还没发出去");
  await page.getByRole("slider", { name: "调整 Ask Opus 宽度" }).press("ArrowLeft");
  await expect(panel(page)).toHaveCSS("width", "384px");
  await rightAction(page, "大纲").click();
  await expect(railButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(rightAction(page, "大纲")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("tree", { name: "文档大纲" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "大纲侧栏" })).toHaveCSS("width", "300px");
  await shortcut(page);
  await expect(input(page)).toHaveValue("还没发出去");
  await expect(panel(page)).toHaveCSS("width", "384px");
  await expect.poll(() => page.evaluate(() => window.__E2E_PORT__!.session?.assistant)).toEqual({ width: 384, provider: "antigravity" });
  expect(await page.evaluate(() => [window.chatCalls.length, JSON.stringify(window.__E2E_PORT__!.session).includes("还没发出去")])).toEqual([0, false]);
  await page.setViewportSize({ width: 680, height: 480 });
  await expect(button(page, "展开右侧栏")).toBeVisible();
  await shortcut(page);
  await expect(panel(page)).toBeVisible();
  expect(await page.locator(".editor-column").evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(320);
  expect(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(button(page, "发送")).toBeInViewport();
});

test("reviews an unsaved selection, preserves adjacent text and undoes only the assistant change", async ({ page }) => {
  await seed(page, "dark");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("old draft");
  await page.keyboard.press("Shift+Home");
  await shortcut(page);
  await expect(panel(page).locator(".assistant-choice span")).toHaveText("“old draft”");
  await expect(button(page, "改写")).toHaveCount(0);
  await send(page, "翻译成中文");
  const bubble = panel(page).locator(".assistant-question");
  await expect(bubble).toHaveText("翻译成中文");
  const caption = panel(page).locator(".assistant-question + .assistant-question-caption");
  await expect(caption).toHaveText("“old draft”");
  await expect(caption).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(caption).toHaveCSS("border-style", "none");
  const messageBox = (await bubble.boundingBox())!;
  const captionBox = (await caption.boundingBox())!;
  expect(captionBox.y).toBeGreaterThan(messageBox.y + messageBox.height);
  expect(Math.abs(captionBox.x + captionBox.width - messageBox.x - messageBox.width)).toBeLessThanOrEqual(6);
  const first = await page.evaluate(() => window.chatCalls[0]);
  expect(first.provider).toBe("codex");
  expect(first.prompt).toContain("old draft");
  expect(first.prompt).not.toContain("内部备注");
  expect(first.prompt).not.toContain("/notes/");
  await expect(button(page, "应用修改")).toHaveCount(0);
  await finish(page, "<opus-replace>旧草稿</opus-replace>");
  await expect(panel(page).locator("del")).toContainText("old draft");
  await expect(panel(page).locator("ins")).toContainText("旧草稿");
  await expect(editor(page)).toContainText("old draft");
  await button(page, "应用修改").click();
  await expect(caption).toHaveText("“old draft”");
  await expect(editor(page)).toContainText("旧草稿");
  await expect(editor(page)).toContainText("内部备注");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toContainText("old draft");
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
});

test("opening chat slowly never takes focus back from a newer editor selection", async ({ page }) => {
  let release!: () => void;
  const loading = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/src/assistant/AssistantPanel.tsx*", async route => {
    await loading;
    await route.continue();
  });
  try {
    await seed(page);
    await shortcut(page);
    await expect(panel(page)).toContainText("正在打开 Ask Opus");
    await editor(page).locator(".cm-line").filter({ hasText: "涨潮" }).click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await expect(editor(page)).toBeFocused();
    release();
    await expect(modelPicker(page)).toContainText("Alpha");
    await expect(panel(page).locator(".assistant-choice span")).toHaveText("“涨潮时，海…淹没礁石。”");
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(panel(page).locator(".assistant-choice span")).toHaveText("“涨潮时，海水淹没礁石”");
    await shortcut(page);
    await expect(input(page)).toBeFocused();
  } finally {
    release();
  }
});

test("resizes visible answers live and defers distant tables without losing the reading position", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => window.__E2E_PORT__!.saveAssistantHistory([{
    id: "many", provider: "codex", turns: Array.from({ length: 30 }, (_, i) => ({
      question: "问题 " + i, modelName: "Alpha", status: "done", scope: "none",
      answer: [
        "阅读时需要保留当前的位置。".repeat(28),
        "| 项目 | 值 |\n|---|---|\n| 内容 | 示例 |",
        "```ts\nconst name = 'Opus';\nconsole.log(name);\n```",
      ].join("\n\n"),
    })),
  }]));
  await shortcut(page);
  const feed = panel(page).locator(".assistant-feed");
  const turns = feed.locator("article");
  await expect(turns).toHaveCount(30);
  await expect(turns.last().locator("pre span").first()).toBeVisible();
  const slider = page.getByRole("slider", { name: "调整 Ask Opus 宽度" });
  const start = async (dx: number) => {
    const box = (await slider.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + 120);
    await page.mouse.down();
    await page.mouse.move(x + dx, box.y + 120, { steps: 6 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
  };
  const gap = () => feed.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop));
  await expect.poll(gap).toBeLessThan(2);
  const table = feed.locator(".assistant-table").first();
  // Count layouts via observed widths, without forcing a layout in a skipped subtree.
  const sample = await table.evaluateHandle(el => {
    const initial = el.clientWidth;
    const widths = new Set([initial]);
    const observer = new ResizeObserver(() => widths.add(el.clientWidth));
    observer.observe(el);
    return { widths, observer };
  });
  const before = (await turns.last().boundingBox())!.width;
  await start(-120);
  expect((await turns.last().boundingBox())!.width).toBeCloseTo(before + 120, 0);
  expect(await sample.evaluate(s => s.widths.size)).toBe(1);
  await page.mouse.up();
  await expect.poll(gap).toBeLessThan(2);
  await expect.poll(() => table.evaluate(el => el.clientWidth)).toBeCloseTo(before + 120, 0);
  await sample.evaluate(s => s.observer.disconnect());
  await sample.dispose();
  const anchor = turns.nth(14);
  await anchor.evaluate(el => el.scrollIntoView({ block: "start" }));
  await start(96);
  const y = (await anchor.boundingBox())!.y;
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - y)).toBeLessThan(2);
  await expect(slider).toHaveAttribute("aria-valuenow", "392");
});

test("restores the assistant width when released at the starting point before the next frame", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  const slider = page.getByRole("slider", { name: "调整 Ask Opus 宽度" });
  const widths = await slider.evaluate(async handle => {
    const panel = document.querySelector<HTMLElement>(".outline-sidebar")!;
    const pointer = (target: EventTarget, type: string, clientX: number) =>
      target.dispatchEvent(new PointerEvent(type, { pointerId: 42, button: 0, buttons: 1, clientX, bubbles: true }));
    const start = panel.offsetWidth;
    pointer(handle, "pointerdown", 900);
    pointer(window, "pointermove", 830);
    await new Promise(requestAnimationFrame);
    const live = panel.offsetWidth;
    pointer(window, "pointermove", 900);
    pointer(window, "pointerup", 900);
    await new Promise(requestAnimationFrame);
    return { start, live, end: panel.offsetWidth };
  });
  expect(widths.live).toBe(widths.start + 70);
  expect(widths.end).toBe(widths.start);
});

test("shares document cards with chat for code, quotes and standalone comments", async ({ page }) => {
  await seed(page);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\n\n> 引用\n\n<!-- 提示 -->\n\n```ts\nconst x = 42;\n```\n\n结束");
  const documentCard = editor(page).locator(".cm-block-card-code").first();
  await expect(documentCard).toBeVisible();
  await shortcut(page);
  await narrowPanel(page);
  await send(page, "示例");
  await finish(page, [
    "> 引用", ">", "> ```js", "> const value = 1;", "> ```", "",
    "<!-- 提示 -->", "", "```ts", "const x = " + "1".repeat(80) + ";", "```",
  ].join("\n"));
  const cards = panel(page).locator(".assistant-block-card");
  await expect(cards).toHaveCount(3);
  const surface = (el: Element) => {
    const style = getComputedStyle(el, "::before");
    return [style.backgroundColor, style.borderRadius, style.boxShadow, style.inset];
  };
  const reference = await documentCard.evaluate(surface);
  for (const card of await cards.all()) expect(await card.evaluate(surface)).toEqual(reference);
  await expect(cards.nth(1)).toHaveText("<!-- 提示 -->");
  await expect(cards.first().locator(".assistant-code")).toHaveCSS("box-shadow", "none");
  const code = cards.last();
  const badge = (await code.locator(".assistant-code-language").boundingBox())!;
  const pre = code.locator("pre");
  expect(badge.y + badge.height).toBeLessThanOrEqual((await pre.boundingBox())!.y);
  const keyword = documentCard.getByText("const", { exact: true });
  await expect(keyword).toBeVisible();
  await expect(pre.getByText("const", { exact: true })).toHaveCSS("color",
    await keyword.evaluate(el => getComputedStyle(el).color));
  expect(await pre.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await panel(page).locator(".assistant-feed").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("pans wide answer tables without squeezing Chinese labels or scrolling the chat", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await narrowPanel(page);
  await send(page, "列出复习安排");
  await finish(page, [
    "| 学习安排 | 阅读章节 | 配套练习 | 建议时间 | 复习重点 |",
    "| --- | --- | --- | --- | --- |",
    "| 第一次 | 第 01～04 章 | 编程 2、3、4、7、31、35 | 1～1.5 小时 | 数据结构 |",
    "",
    "| 算法 | 判断标准 |", "| --- | --- |", "| ID3 | 信息增益 |",
  ].join("\n"));
  const tables = panel(page).locator(".assistant-table");
  const wide = tables.first();
  const slider = panel(page).getByRole("slider", { name: "横向滚动表格" });
  await expect(slider).toHaveCount(1);
  await expect(wide).toHaveCSS("cursor", "grab");
  const first = wide.getByRole("columnheader").first();
  await expect(first).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(first).toHaveCSS("border-right-width", "0px");
  await expect(first).toHaveCSS("border-bottom-width", "1px");
  await expect(wide.locator("td").first()).toHaveCSS("border-bottom-width", "0px");
  expect(await wide.locator("th,td").evaluateAll(cells => cells.every(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return range.getBoundingClientRect().height <= parseFloat(getComputedStyle(cell).lineHeight);
  }))).toBe(true);

  const box = (await wide.boundingBox())!;
  const drag = async (from: number, to: number) => {
    await page.mouse.move(box.x + from, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + to, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
  };
  await drag(175, 75);
  await expect(slider).toHaveValue("100");
  expect(await wide.evaluate(el => el.scrollLeft)).toBe(100);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await drag(60, 120);
  await expect(slider).toHaveValue("40");
  await slider.press("End");
  await expect(wide.getByText("数据结构", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(wide).not.toHaveAttribute("data-more-right");
  expect(await tables.last().evaluate(el => el.scrollLeft)).toBe(0);
  expect(await panel(page).locator(".assistant-feed").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await slider.press("Home");
  const label = (await first.locator("span").boundingBox())!;
  await page.keyboard.down("Alt");
  await page.mouse.move(label.x + 1, label.y + label.height / 2);
  await page.mouse.down();
  await page.mouse.move(label.x + label.width - 1, label.y + label.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("学习安排");
  await expect(slider).toHaveValue("0");
});

test("previews both ends of the live selection and keeps the sent quote with its own question", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await expect(input(page)).toBeFocused();
  await narrowPanel(page);
  const passage = "风起时渔船驶出港口，日落后灯塔渐渐亮起。";
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(passage);
  await page.keyboard.press("Shift+Home");
  const label = panel(page).locator(".assistant-choice span");
  const quote = "“风起时渔船…渐渐亮起。”";
  await expect(label).toHaveText(quote);
  await expect(panel(page).locator('option[value="selection"]')).toHaveText(quote);
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.keyboard.press("Shift+ArrowRight");
  await expect(label).toHaveText("“起时渔船驶…渐渐亮起。”");
  await page.keyboard.press("Shift+Home");
  await send(page, "解释这句");
  const caption = panel(page).locator(".assistant-question-caption");
  await expect(caption).toHaveText(quote);
  const payload = await page.evaluate(() => JSON.parse(window.chatCalls[0].prompt.split("\n").at(-1)!));
  expect(payload.正文.内容).toBe(passage);
  await finish(page, "回复");
  await editor(page).click();
  await expect(label).toHaveText("当前文档");
  await send(page, "继续");
  await expect(caption).toHaveText(quote);
  await finish(page, "第二条回复", 1);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("🌊".repeat(12));
  await page.keyboard.press("Shift+Home");
  await expect(label).toHaveText("“🌊🌊🌊🌊…🌊🌊🌊🌊”");
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("plain questions hide the scope and consecutive waits use different phrases", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  const scope = panel(page).getByRole("combobox", { name: "发送范围" });
  const phrases = new Set<string>();
  for (let i = 0; i < 4; i++) {
    await scope.selectOption(i % 2 ? "document" : "none");
    const question = "测试，回复 " + (i + 1);
    await input(page).fill(question);
    await input(page).press("Enter");
    const turn = panel(page).locator(".assistant-turn").nth(i);
    await expect(turn.locator(".assistant-question")).toHaveText(question);
    await expect(turn).not.toContainText(/不附正文|当前文档|当前选区|当前译文/);
    await expect(turn.locator("small")).toHaveCount(0);
    const status = turn.getByRole("status", { name: "Thinking" });
    await expect(status).toHaveCSS("animation-name", "none");
    const phrase = (await status.innerText()).trim();
    expect(phrase).toMatch(/^[A-Z][a-z]+…$/);
    phrases.add(phrase);
    await finish(page, String(i + 1), i);
    await expect(turn.locator(".assistant-markdown")).toHaveText(String(i + 1));
    const payload = await page.evaluate(i => JSON.parse(window.chatCalls[i].prompt.split("\n").at(-1)!), i);
    expect(!!payload.正文).toBe(!!(i % 2));
  }
  expect(phrases.size).toBe(4);
});

test("centers toolbar icons and the model chip on the same line when sending or stopping", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await expect(modelPicker(page)).toContainText("Alpha");
  const bar = panel(page).locator(".assistant-compose-bottom");
  const check = async () => {
    const offsets = await bar.evaluate(row => {
      const center = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return rect.top + rect.height / 2;
      };
      return [".assistant-action path", ".assistant-model-chip", ".assistant-context-track",
        ".assistant-send", ".assistant-send path"].map(selector => Math.abs(center(row.querySelector(selector)!) - center(row)));
    });
    expect(Math.max(...offsets)).toBeLessThan(0.25);
  };
  await check();
  await send(page, "检查布局");
  await check();
  await finish(page, "完成");
});

async function expectUsageInsideInput(page: Page) {
  const field = (await input(page).boundingBox())!;
  const tip = (await page.getByRole("tooltip").boundingBox())!;
  expect(tip.y).toBeGreaterThanOrEqual(field.y);
  expect(tip.x).toBeGreaterThanOrEqual(field.x);
  expect(tip.y + tip.height).toBeLessThanOrEqual(field.y + field.height);
  expect(tip.x + tip.width).toBeLessThanOrEqual(field.x + field.width);
}

test("shows a dark, centered context summary and keeps the exact sample accessible", async ({ page }) => {
  await seed(page);
  await setVisualMedia(page, { motion: "reduce" });
  await shortcut(page);
  const ring = meter(page);
  const tip = page.getByRole("tooltip");
  const pos = await ring.boundingBox();
  await ring.hover();
  await expect(tip).toContainText("背景信息窗口：");
  await expect(tip).not.toContainText("%");
  await expectUsageInsideInput(page);
  expect(await ring.boundingBox()).toEqual(pos);
  await input(page).hover();
  await expect(tip).toHaveCount(0);
  await send(page, "查看这条消息的上下文");
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 32000, contextWindow: 128000 }));
  await expect(ring).toHaveAccessibleName(/25%/);
  await expect(ring.locator(".assistant-context-fill")).toHaveAttribute("stroke-dashoffset", "75");
  await ring.hover();
  await expect(tip).toHaveCSS("background-color", /rgba?\(27, 28, 30/);
  await expect(tip).toHaveCSS("backdrop-filter", /blur\(/);
  await expect(tip).toHaveCSS("text-align", "center");
  await expect(tip.locator(":scope > *")).toHaveText(["背景信息窗口：", "25% 已用（剩余 75%）", "已用 32k 标记，共 128k"]);
  await expect(ring).toHaveAccessibleName(/32,000.*128,000.*本次请求/);
  await expectUsageInsideInput(page);
  for (const [usedTokens, summary] of [
    [0, "0% 已用（剩余 100%）"],
    [1, "<1% 已用（剩余 >99%）"],
    [128000, "100% 已用（剩余 0%）"],
  ] as const) {
    await page.evaluate(used => window.usageChat[0]({ usedTokens: used, contextWindow: 128000 }), usedTokens);
    await expect(tip).toContainText(summary);
  }
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 185000, contextWindow: 828000 }));
  await expect(tip.locator(":scope > *")).toHaveText(["背景信息窗口：", "22% 已用（剩余 78%）", "已用 185k 标记，共 828k"]);
  await expect(ring).toHaveAccessibleName(/185,000.*828,000/);
  await expectUsageInsideInput(page);
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 16000, contextWindow: 128000 }));
  await expect(tip).toContainText("13% 已用（剩余 87%）");
  await expect(waiting(page)).toBeVisible();
  await finish(page, "答复");
  await expect(ring).toHaveAccessibleName(/上次请求/);
  await expect(tip).not.toContainText(/上次请求|本次请求|tokens/);
  await expect(panel(page).locator(".assistant-turn")).not.toContainText(/tokens|上下文用量|12.5%/);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await ring.press("Enter");
  await expect(tip).toContainText("已用 16k 标记，共 128k");
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(ring).toBeFocused();
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 99999, contextWindow: 100000 }));
  await expect(ring).toHaveAccessibleName(/12.5%/);
  expect(await page.evaluate(() => window.chatCalls.length)).toBe(1);
});

test("shares context between documents while separating models, agents and conversations", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "已有记录");
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 10000, contextWindow: 40000 }));
  await finish(page, "结束");
  const ring = meter(page);
  await expect(ring).toHaveAccessibleName(/25%/);
  await openModels(page);
  await page.getByRole("option", { name: "Beta" }).click();
  await expect(ring).not.toHaveAccessibleName(/%/);
  await openModels(page);
  await page.getByRole("option", { name: "Alpha" }).click();
  await page.keyboard.press("Escape");
  await expect(ring).toHaveAccessibleName(/25%/);
  await page.getByRole("tab", { name: /日记/ }).click();
  await expect(ring).toHaveAccessibleName(/25%/);
  await page.getByRole("tab", { name: /海岸/ }).click();
  await expect(ring).toHaveAccessibleName(/25%/);
  await choose(page, "Kimi Code");
  await expect(ring).not.toHaveAccessibleName(/%/);
  await choose(page, "Codex");
  await expect(ring).toHaveAccessibleName(/25%/);
  await button(page, "新对话").click();
  await expect(ring).not.toHaveAccessibleName(/%/);
  await button(page, "最近对话").click();
  await panel(page).getByText("已有记录", { exact: true }).click();
  await expect(ring).toHaveAccessibleName(/25%/);
  expect(await page.evaluate(() => JSON.stringify(window.__E2E_PORT__!.session))).not.toContain("usedTokens");
});

test("keeps the last reported sample across turns until the next report replaces it", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await narrowPanel(page);
  await send(page, "统计");
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 250000, contextWindow: 1000000 }));
  await finish(page, "收到");
  const ring = meter(page);
  await input(page).fill("没有统计");
  await ring.click();
  await input(page).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText("已用 250k 标记，共 1M");
  await input(page).press("Enter");
  await expect(waiting(page)).toBeVisible();
  await expect(tip).toBeVisible();
  await expect(ring).toHaveAccessibleName(/25%.*250,000.*1,000,000.*最近统计.*等待更新/);
  await expect(ring.locator(".assistant-context-fill")).toHaveAttribute("stroke-dashoffset", "75");
  await expect(tip).toContainText("等待更新");
  await expectUsageInsideInput(page);
  await finish(page, "同样收到", 1);
  await expect(tip).toContainText("本次未返回");
  await expect(tip).toContainText("已用 250k 标记，共 1M");
  await expectUsageInsideInput(page);
  await send(page, "模型已压缩");
  await expect(ring).toHaveAccessibleName(/25%.*等待更新/);
  await page.evaluate(() => window.usageChat[2]({ usedTokens: 50000, contextWindow: 1000000 }));
  await expect(ring).toHaveAccessibleName(/5%.*50,000.*1,000,000.*本次请求/);
  await expect(ring.locator(".assistant-context-fill")).toHaveAttribute("stroke-dashoffset", "95");
  await finish(page, "完成", 2);
});

test("a reference follow-up retains the last sample until fresh counters arrive and ignores late events", async ({ page }) => {
  await seed(page, "dark");
  await setVisualMedia(page, { motion: "reduce" });
  await shortcut(page);
  await input(page).fill("读一下 @日记");
  await page.getByRole("option", { name: /日记.md/ }).click();
  await input(page).press("Enter");
  await expect(waiting(page)).toBeVisible();
  const ring = meter(page);
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 8100, contextWindow: 10000 }));
  await expect(ring).toHaveAccessibleName(/81%/);
  await requestReferences(page, [1]);
  await expect(ring).toHaveAccessibleName(/81%.*最近统计.*等待更新/);
  await page.evaluate(() => {
    window.usageChat[1]({ usedTokens: 970 });
    window.usageChat[0]({ usedTokens: 9999, contextWindow: 10000 });
  });
  await ring.click();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText("已用 970 标记");
  await expect(tip).toContainText("圆环显示上次占比");
  await expect(ring.locator(".assistant-context-fill")).toHaveAttribute("stroke-dashoffset", "19");
  await expect(tip).toContainText("总容量未知");
  await expect(tip).toHaveCSS("background-color", /rgba?\(27, 28, 30/);
  await expect(tip).toHaveCSS("backdrop-filter", /blur\(/);
  await expectUsageInsideInput(page);
  await expect(tip).not.toContainText("%");
  await expect(tip).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.usageChat[1]({ usedTokens: 2075, contextWindow: 10000 }));
  await expect(ring).toHaveAccessibleName(/20.8%/);
  await finish(page, "正文", 1);
  await expect(ring).toHaveAccessibleName(/20.8%/);
  await input(page).click();
  await expect(tip).toHaveCount(0);
  await send(page, "终止");
  await button(page, "停止生成").click();
  await page.evaluate(() => window.usageChat[2]({ usedTokens: 1, contextWindow: 1 }));
  await expect(ring).toHaveAccessibleName(/20.8%/);
});

test("renders Markdown before completion and returns to the start of only the new answer", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "第一问");
  await finish(page, "以前的回答。\n\n".repeat(35));
  await expect(button(page, "复制")).toBeVisible();
  await send(page, "分段说明");
  const feed = panel(page).locator(".assistant-feed");
  const turn = feed.locator(".assistant-turn").last();
  const response = turn.locator(".assistant-markdown");
  const first = "## 开头\n\n**先读这里**。\n\n```ts\nconst n = 3;";
  await page.evaluate(chunk => window.streamChat[1](chunk), first);
  await expect(response.getByRole("heading")).toHaveText("开头");
  await expect(response.locator(".cm-live-preview-strong")).toHaveText("先读这里");
  await expect(response.locator("pre")).toHaveText("const n = 3;");
  const more = "\n```\n\n| 符号 | 值 |\n| --- | --- |\n| n | 3 |\n\n$x^2$";
  await page.evaluate(chunk => window.streamChat[1](chunk), more);
  await expect(response.getByRole("table")).toContainText("n3");
  await expect(response.locator(".katex")).toBeVisible();
  await expect(response.locator("pre span").first()).toHaveText("const");
  await expect(turn.locator(".assistant-answer-actions")).toHaveCount(0);
  const tail = "\n\n" + "中间段落。\n\n".repeat(45) + "最后一行";
  await page.evaluate(chunk => window.streamChat[1](chunk), tail);
  await expect(response.getByText("最后一行")).toBeInViewport();
  await expect(response.getByRole("heading")).not.toBeInViewport();
  await finish(page, first + more + tail, 1);
  await expect(turn.getByRole("button", { name: "复制" })).toBeVisible();
  const offset = () => response.evaluate(el => {
    const feed = el.closest(".assistant-feed")!;
    const top = feed.getBoundingClientRect().top + parseFloat(getComputedStyle(feed).paddingTop);
    return Math.abs(el.getBoundingClientRect().top - top);
  });
  await expect.poll(offset).toBeLessThanOrEqual(1);
  await expect(response.getByText("最后一行")).not.toBeInViewport();
  await expect(input(page)).toBeFocused();
  await input(page).fill("下一轮\n换行\n再换行");
  await expect.poll(offset).toBeLessThanOrEqual(1);
  await send(page, "简短回答");
  await expect(waiting(page)).toBeInViewport();
  await finish(page, "简短的结果", 2);
  await expect(turn.getByText("简短的结果")).toBeInViewport();
});

test("keeps following a stream when a pending formula grows after typesetting", async ({ page }) => {
  await seed(page);
  let release!: () => void;
  const loading = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/src/editor/katexRenderer.ts*", async route => {
    await loading;
    await route.continue();
  });
  const feed = panel(page).locator(".assistant-feed");
  try {
    await shortcut(page);
    await send(page, "求平均分");
    await page.evaluate(() => window.streamChat[0]("计算过程。\n\n".repeat(45) + "$$\\frac{86+91+78}{3}=85$$"));
    await expect(feed.locator(".md-math-pending")).toBeInViewport();
  } finally {
    release();
  }
  await expect(feed.locator(".katex")).toBeVisible();
  await expect.poll(() => feed.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop)))
    .toBeLessThan(2);
  await page.evaluate(() => window.streamChat[0]("\n\n" + "继续计算。\n\n".repeat(18) + "最后的结果"));
  await expect(feed.getByText("最后的结果")).toBeInViewport();
});

test("resumes live following after a manual scroll and leaves stopped replies in place", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "继续输出");
  const feed = panel(page).locator(".assistant-feed");
  const scroll = (top: number) => feed.evaluate(async (el, y) => {
    el.scrollTop = y < 0 ? el.scrollHeight : y;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, top);
  await page.evaluate(() => window.streamChat[0]("## 未完成\n\n" + "段落\n\n".repeat(50) + "中间"));
  await expect(feed.getByText("中间", { exact: true })).toBeInViewport();
  await scroll(80);
  await scroll(-1);
  await page.evaluate(() => window.streamChat[0]("\n\n" + "新增\n\n".repeat(20) + "跟随这里"));
  await expect(feed.getByText("跟随这里")).toBeInViewport();
  await scroll(90);
  await page.evaluate(() => window.streamChat[0]("\n\n**已显示**"));
  await expect(feed.locator(".cm-live-preview-strong")).toHaveText("已显示");
  expect(await feed.evaluate(el => el.scrollTop)).toBe(90);
  await button(page, "停止生成").click();
  await finish(page, "不应显示");
  await expect(feed).toContainText("已停止");
  await expect(feed).not.toContainText("不应显示");
  expect(await feed.evaluate(el => el.scrollTop)).toBe(90);
  await expect(feed.locator(".cm-live-preview-strong")).toHaveText("已显示");
});

test("a quiet shimmer gives way to the first answer line without a model header or extra gap", async ({ page }) => {
  await seed(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await railButton(page).click();
  await expect(modelPicker(page)).toContainText("Alpha");
  await send(page, "测试，回复 1");
  const turn = panel(page).locator(".assistant-turn");
  const status = waiting(page);
  const question = turn.locator(".assistant-question");
  await expect(question).toHaveText("测试，回复 1");
  await expect(turn).not.toContainText(/Alpha|正在连接|生成中|正在读取|已读/);
  await expect(status).toHaveCSS("opacity", "1");
  await expect(status).toHaveCSS("animation-name", /assistant-shimmer/);
  await expect(status).toHaveCSS("font-weight", "400");
  const tones = await status.evaluate(el => getComputedStyle(el).backgroundImage.match(/rgb\([^)]+\)/g));
  expect(tones).toEqual(["rgb(138, 138, 138)", "rgb(102, 102, 102)", "rgb(138, 138, 138)"]);
  const position = () => status.evaluate(el => getComputedStyle(el).backgroundPositionX);
  const start = await position();
  await expect.poll(position).not.toBe(start);
  const box = (await status.boundingBox())!;
  const before = await status.textContent();
  // Speed up the existing CSS sweeps without relying on long wall-clock sleeps.
  await status.evaluate(el => el.getAnimations().forEach(animation => {
    if ((animation as CSSAnimation).animationName === "assistant-shimmer") animation.updatePlaybackRate(6);
  }));
  await expect.poll(() => status.textContent()).not.toBe(before);
  const changed = (await status.boundingBox())!;
  expect(changed.y).toBeCloseTo(box.y, 0);
  expect(changed.height).toBeCloseTo(box.height, 0);
  const questionBox = (await question.boundingBox())!;
  expect(box.width).toBeLessThan(100);
  expect(box.y - questionBox.y - questionBox.height).toBeLessThan(20);
  await page.evaluate(() => window.streamChat[0]("1"));
  await expect(status).toHaveCount(0);
  const partial = turn.locator(".assistant-partial");
  await expect(partial).toHaveText("1");
  expect((await partial.boundingBox())!.y).toBeCloseTo(box.y, 0);
  await finish(page, "1");
  const answer = turn.locator(".assistant-question + .assistant-markdown");
  await expect(answer).toHaveText("1");
  expect((await answer.boundingBox())!.y).toBeCloseTo(box.y, 0);
  await expect(turn).not.toContainText(/Alpha|Thinking…|生成中/);
  await expect(button(page, "复制")).toBeVisible();
  await expect(button(page, "插入文末")).toBeVisible();
});

test("keeps one static thinking label with reduced motion, clearing it on failure or cancellation", async ({ page }) => {
  await seed(page, "dark");
  await shortcut(page);
  await send(page, "等待取消");
  const status = waiting(page);
  await expect(status).toHaveCSS("animation-name", "none");
  await expect(status).toHaveCSS("background-image", "none");
  await expect(status).toHaveCSS("color", "rgb(148, 148, 148)");
  await button(page, "停止生成").click();
  await expect(waiting(page)).toHaveCount(0);
  await expect(panel(page)).toContainText("已停止");
  await page.evaluate(() => window.streamChat[0]("晚到的内容"));
  await finish(page, "晚到的内容");
  await expect(panel(page)).not.toContainText("晚到的内容");
  await send(page, "测试失败");
  await finish(page, "auth", 1);
  await expect(panel(page).getByRole("alert")).toContainText("登录");
  await expect(waiting(page)).toHaveCount(0);
});

test("uses one conversation per assistant and resumes it after switching back", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  const ids = new Map<string, string>();
  for (let i = 0; i < agents.length * 2; i++) {
    const agent = agents[i % agents.length];
    if (i) await choose(page, agent);
    await send(page, agent + " 问题 " + i);
    const call = await page.evaluate(index => window.chatCalls[index], i);
    expect(call.conversationId).toBeTruthy();
    if (i < agents.length) ids.set(agent, call.conversationId);
    else expect(call.conversationId).toBe(ids.get(agent));
    expect(call.prompt).not.toContain("专属答复");
    await finish(page, agent + " 专属答复 " + i, i);
    await expect(waiting(page)).toHaveCount(0);
  }
  expect(new Set(ids.values()).size).toBe(agents.length);
});

test("uses a stable conversation past eight turns and 24,576 characters without replaying old text", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("none");
  for (let i = 0; i < 10; i++) {
    await send(page, "第" + i + "条问题");
    await finish(page, "答复编号" + i + (i ? "" : "A".repeat(25000)), i);
    await expect(waiting(page)).toHaveCount(0);
  }
  const calls = await page.evaluate(() => window.chatCalls);
  const id = calls[0].conversationId;
  expect(id).toBeTruthy();
  expect(calls).toHaveLength(10);
  calls.forEach((call, i) => {
    expect(call.conversationId).toBe(id);
    expect(call.prompt).not.toMatch(/答复编号|内部备注/);
    expect(JSON.parse(call.prompt.split("\n").at(-1)!)).toEqual({ 用户请求: "第" + i + "条问题", 引用: [] });
  });
  await expect(panel(page).locator(".assistant-turn")).toHaveCount(10);
  await expect(panel(page)).toContainText("答复编号0");
  await button(page, "新对话").click();
  await expect(panel(page).locator(".assistant-turn")).toHaveCount(0);
  await send(page, "新问题");
  const next = await page.evaluate(() => window.chatCalls[10]);
  expect(next.conversationId).toBeTruthy();
  expect(next.conversationId).not.toBe(id);
  expect(next.prompt).not.toMatch(/条问题|答复编号/);
  await finish(page, "新回复", 10);
  await button(page, "最近对话").click();
  await panel(page).getByText("第0条问题", { exact: true }).click();
  await send(page, "继续原对话");
  expect(await page.evaluate(() => window.chatCalls[11].conversationId)).toBe(id);
  expect(await page.evaluate(() => JSON.stringify(window.__E2E_PORT__!.session))).not.toMatch(/条问题|答复编号|conversationId/);
  await finish(page, "继续", 11);
});

test("streams independent chats, keeps provider context private, and can stop an obsolete reply", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "Codex 专属问题");
  await choose(page, "Kimi Code");
  await expect(panel(page)).not.toContainText("Codex 专属问题");
  await send(page, "Kimi 的问题");
  await finish(page, "## 两个原因\n\n**月球**与太阳，$x^2$。\n\n```js\nlet x = 1;\n```\n\n<img src=x onerror=alert(1)>", 1);
  await expect(panel(page).locator(".katex")).toBeVisible();
  await expect(panel(page).locator("pre")).toContainText("let x");
  await expect(panel(page).locator("img")).toHaveCount(0);
  await finish(page, "Codex 专属答案");
  await expect(panel(page)).not.toContainText("Codex 专属答案");
  await send(page, "继续");
  const prompts = await page.evaluate(() => window.chatCalls);
  expect(prompts[1].conversationId).toBeTruthy();
  expect(prompts[1].conversationId).not.toBe(prompts[0].conversationId);
  expect(prompts[2].conversationId).toBe(prompts[1].conversationId);
  expect(prompts[2].prompt).not.toMatch(/月球|Codex 专属/);
  await button(page, "停止生成").click();
  await finish(page, "陈旧的回复", 2);
  await expect(panel(page)).not.toContainText("陈旧的回复");
  expect(await page.evaluate(() => window.chatCalls[2].stopped)).toBe(true);
  await choose(page, "Codex");
  await expect(panel(page)).toContainText("Codex 专属答案");
  await button(page, "新对话").click();
  await expect(panel(page)).not.toContainText("Codex 专属答案");
  await button(page, "最近对话").click();
  await panel(page).getByText("Codex 专属问题", { exact: true }).click();
  await expect(panel(page)).toContainText("Codex 专属答案");
  await send(page, "接着说");
  expect(await page.evaluate(() => window.chatCalls[3].conversationId)).toBe(prompts[0].conversationId);
  await finish(page, "继续", 3);
});

test("shares the conversation across documents and welcome while keeping drafts and sources local", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "概括海岸");
  await finish(page, "海水涨潮。");
  await input(page).fill("海岸草稿");
  await page.getByRole("tab", { name: /日记/ }).click();
  await expect(panel(page)).toContainText("海水涨潮。");
  await expect(input(page)).toHaveValue("");
  await send(page, "再说说日记");
  await finish(page, "日记内容。", 1);
  await page.getByRole("tab", { name: /海岸/ }).click();
  await expect(input(page)).toHaveValue("海岸草稿");
  await expect(panel(page)).toContainText("日记内容。");
  await button(page, "关闭 日记.md").click();
  await button(page, "关闭 海岸.md").click();
  await expect(page.getByRole("tab")).toHaveCount(0);
  if (!await panel(page).isVisible()) await railButton(page).click();
  await expect(panel(page)).toContainText("日记内容。");
  await expect(input(page)).toHaveValue("");
  await send(page, "继续比较");
  const [coast, diary, welcome] = await page.evaluate(() => window.chatCalls);
  expect(coast.conversationId).toBeTruthy();
  expect(diary.conversationId).toBe(coast.conversationId);
  expect(welcome.conversationId).toBe(coast.conversationId);
  expect(coast.prompt).toContain("内部备注");
  expect(diary.prompt).toContain("另一篇打开的笔记");
  expect(diary.prompt).not.toMatch(/内部备注|海岸草稿|海水涨潮/);
  expect(welcome.prompt).not.toMatch(/内部备注|另一篇打开的笔记|海岸草稿|海水涨潮|日记内容|<opus-/);
  await finish(page, "比较完成。", 2);
});

test("never sends the previous editor when a tab's draft first reappears", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await input(page).fill("概括海岸");
  await page.getByRole("tab", { name: /日记/ }).click();
  await expect(editor(page)).toContainText("另一篇打开的笔记");
  await expect(input(page)).toHaveValue("");

  // Try to submit at the first DOM update, before the new editor's passive
  // mount effect necessarily has time to publish its view to the shell.
  const submitted = await page.getByRole("tab", { name: /海岸/ }).evaluate(tab => new Promise<boolean>(resolve => {
    const observer = new MutationObserver(() => {
      if (document.querySelector<HTMLTextAreaElement>(".assistant-entry textarea")?.value !== "概括海岸") return;
      observer.disconnect();
      const send = document.querySelector<HTMLButtonElement>(".assistant-send")!;
      const enabled = !send.disabled;
      send.click();
      resolve(enabled);
    });
    observer.observe(document.querySelector(".assistant-panel")!, { childList: true, subtree: true });
    (tab as HTMLElement).click();
  }));
  if (!submitted) await button(page, "发送").click();
  await expect(waiting(page)).toBeVisible();
  const [call] = await page.evaluate(() => window.chatCalls);
  expect(call.prompt).not.toContain("另一篇打开的笔记");
  expect(call.prompt).toContain("内部备注");
  await finish(page, "收到。");
});

test("keeps a running chat when the last tab closes with the outline open", async ({ page }) => {
  await seed(page);
  await button(page, "关闭 日记.md").click();
  await shortcut(page);
  await send(page, "概括海岸");
  await rightAction(page, "大纲").click();
  await expect(page.getByRole("tree", { name: "文档大纲" })).toBeVisible();
  await button(page, "关闭 海岸.md").click();
  await expect(page.getByRole("region", { name: "空白状态" })).toBeVisible();
  await expect(page.locator(".outline-rail")).toBeHidden();
  await expect(page.locator(".outline-resizer")).toHaveCount(0);
  expect(await page.evaluate(() => window.chatCalls[0].stopped)).toBe(false);

  await finish(page, "海水涨潮。");
  await railButton(page).click();
  await expect(panel(page)).toContainText("海水涨潮。");
  expect(await page.evaluate(() => window.modelCalls)).toEqual(["codex/"]);
  await send(page, "继续");
  const [coast, welcome] = await page.evaluate(() => window.chatCalls);
  expect(welcome.conversationId).toBe(coast.conversationId);
  expect(welcome.prompt).not.toContain("内部备注");
  await finish(page, "继续完成。", 1);
});

test("rejects stale replacements and preserves a running chat without retargeting it on tab close", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await expect(button(page, "改写")).toHaveCount(0);
  await send(page, "缩短一些");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("NEW");
  await finish(page, "<opus-replace>过时的全文</opus-replace>");
  await expect(panel(page)).toContainText("原文已变化");
  await expect(button(page, "应用修改")).toBeDisabled();
  await expect(editor(page)).toContainText("NEW");
  await rightAction(page, "大纲").click();
  await page.getByRole("tab", { name: /日记/ }).click();
  await shortcut(page);
  await expect(panel(page)).toContainText("缩短一些");
  await expect(enabledApply(page)).toHaveCount(0);
  await send(page, "只在日记");
  await page.getByRole("button", { name: /关闭 日记/ }).click();
  await expect(waiting(page)).toBeVisible();
  expect(await page.evaluate(() => window.chatCalls[1].stopped)).toBe(false);
  await finish(page, "<opus-replace>日记的新内容</opus-replace>", 1);
  await expect(panel(page)).toContainText("日记的新内容");
  await expect(enabledApply(page)).toHaveCount(0);
  await expect(editor(page)).toContainText("NEW");
  await expect(editor(page)).not.toContainText("日记的新内容");
});

test("only approves a cross-tab proposal in the source tab even for identical documents", async ({ page }) => {
  const twin = "/notes/副本.md";
  await seed(page, "light", [{ path: twin, text: initial }], [twin]);
  await shortcut(page);
  await send(page, "改写正文");
  await page.getByRole("tab", { name: /副本/ }).click();
  await finish(page, "<opus-replace>只更新海岸</opus-replace>");
  await expect(panel(page)).toContainText("只更新海岸");
  await expect(enabledApply(page)).toHaveCount(0);
  await expect(editor(page)).toContainText("内部备注");
  await page.getByRole("tab", { name: /海岸/ }).click();
  await button(page, "应用修改").click();
  await expect(editor(page)).toContainText("只更新海岸");
  await page.getByRole("tab", { name: /副本/ }).click();
  await expect(editor(page)).toContainText("内部备注");
  await expect(editor(page)).not.toContainText("只更新海岸");
});

test("only searches the open root, even when tabs from other folders are open", async ({ page }) => {
  const external = ["/notes2/外部.md", "/notes/.hidden/private.md", "/sibling/外部.md"];
  await seed(page, "light", external.map(path => ({ path, text: "private" })), external);
  await shortcut(page);
  await input(page).fill("@");
  const menu = page.getByRole("listbox", { name: "引用笔记" });
  await expect(menu).toContainText("观测.md");
  await expect(menu).toContainText("日记.md");
  await expect(menu).not.toContainText(/外部|private|海岸/);
  await page.getByRole("option", { name: /观测.md/ }).click();
  await expect(button(page, "移除引用 观测.md")).toBeVisible();
  await input(page).fill("不丢失问题");
  await closeWorkspace(page);
  await expect(button(page, "移除引用 观测.md")).toHaveCount(0);
  await expect(input(page)).toHaveValue("不丢失问题");
  await input(page).fill("@");
  await expect(menu).toContainText("打开文件夹");
  await expect(menu.getByRole("option")).toHaveCount(0);
});

test("matches @ at the caret in a Chinese sentence and leaves ordinary email addresses alone", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  const field = input(page);
  await field.fill("请参考，对比时间。");
  await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 3));
  await page.keyboard.insertText("@观测");
  await expect(page.getByRole("option", { name: /观测.md/ })).toBeVisible();
  await field.press("Enter");
  await expect(button(page, "预览引用 观测.md")).toBeVisible();
  await expect(field).toHaveValue("请参考，对比时间。");
  await page.keyboard.insertText("其中的日出记录");
  await expect(field).toHaveValue("请参考其中的日出记录，对比时间。");
  await field.fill("记录邮箱 user@example.com");
  await expect(page.getByRole("listbox", { name: "引用笔记" })).toHaveCount(0);
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
});

test("reuses the path index across queries, including matches beyond the first thousand, without opening any notes", async ({ page }) => {
  await seed(page, "light", Array.from({ length: 1100 }, (_, i) => ({
    path: "/notes/子目录/笔记" + (1000 + i) + ".md", text: "不读取这段",
  })));
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    const list = port.listReferenceFiles.bind(port);
    port.listReferenceFiles = root => { window.modelCalls.push("index"); return list(root); };
    const read = port.readReference.bind(port);
    port.readReference = (root, path) => { window.modelCalls.push("read"); return read(root, path); };
  });
  await shortcut(page);
  for (const query of ["@笔记2099", "@子目录/笔记209", "@2099"]) {
    await input(page).fill(query);
    await expect(page.getByRole("option", { name: /笔记2099.md/ })).toBeVisible();
    await input(page).press("Escape");
  }
  await input(page).fill("比较 @笔记2099");
  await page.getByRole("option", { name: /笔记2099.md/ }).click();
  await expect(button(page, "预览引用 笔记2099.md")).toBeVisible();
  expect(await page.evaluate(() => window.modelCalls.filter(call => call === "index" || call === "read"))).toEqual(["index"]);
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await input(page).fill("比较 @更新后");
  await page.evaluate(async () => {
    const port = window.__E2E_PORT__!;
    await port.createMarkdownFile("/notes", "更新后.md");
    port.emitDiskEvent({ kind: "changed", path: "/notes/更新后.md", modifiedUnixMs: 10, version: "new" });
  });
  await expect(page.getByRole("option", { name: /更新后.md/ })).toBeVisible();
});

test("a turn starts with relative paths only and the agent can request just one of the attached files", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await input(page).fill("对照 @日记");
  await page.getByRole("option", { name: /日记.md/ }).click();
  await input(page).fill("日出在几点 @参考/观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await expect(panel(page).getByRole("combobox", { name: "发送范围" })).toHaveValue("none");
  await input(page).press("Enter");
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(1);
  const first = await page.evaluate(() => window.chatCalls[0].prompt);
  expect(first).not.toMatch(/内部备注|日出时间|另一篇打开|\/notes\//);
  expect(JSON.parse(first.split("\n").at(-1)!).引用).toEqual([{ id: 1, path: "日记.md" }, { id: 2, path: "参考/观测.md" }]);
  await finish(page, "OPUS_READ [2]");
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(2);
  const second = await page.evaluate(() => window.chatCalls[1].prompt);
  expect(second).toContain("日出时间是六点");
  expect(second).not.toMatch(/日出在几点|内部备注|另一篇打开|\/notes\//);
  expect(await page.evaluate(() => window.chatCalls[0].conversationId)).toBeTruthy();
  expect(await page.evaluate(() => window.chatCalls[0].conversationId === window.chatCalls[1].conversationId)).toBe(true);
  await finish(page, "早上六点。", 1);
  await expect(panel(page).locator(".assistant-turn")).toHaveCount(1);
  await expect(panel(page)).toContainText("早上六点。");
  await expect(panel(page)).not.toContainText("OPUS_READ");
});

test("references workspace Markdown only on request and works without the active note", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await choose(page, "Claude Code");
  await input(page).click();
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("none");
  await input(page).fill("@观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await send(page, "日出在几点");
  const call = await page.evaluate(() => window.chatCalls[0]);
  expect(call.prompt).toContain("参考/观测.md");
  expect(call.prompt).not.toContain("日出时间是六点");
  expect(call.prompt).not.toContain("内部备注");
  expect(call.prompt).not.toContain("/notes/");
  expect(call.provider).toBe("claude");
  const followUp = await requestReferences(page, [1]);
  expect(followUp).toContain("日出时间是六点");
  expect(followUp).not.toMatch(/内部备注|\/notes\//);
  await finish(page, "auth", 1);
  await expect(panel(page).getByRole("alert")).toContainText("登录");
  await expect(panel(page)).not.toContainText(/claude/i);
  await expect(editor(page)).toContainText(heading.slice(2));
});

test("closing the workspace during an agent read cancels the follow-up and preserves a newer question", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    const read = port.readReference.bind(port);
    port.readReference = async (root, file) => {
      const text = await read(root, file);
      await new Promise<void>(resume => window.completeChat.push(() => resume()));
      return text;
    };
  });
  await input(page).fill("问一下 @观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await input(page).press("Enter");
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(1);
  await finish(page, "OPUS_READ [1]");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  await expect(panel(page)).not.toContainText("正在读取");
  await expect.poll(() => page.evaluate(() => window.completeChat.length)).toBe(2);
  await input(page).fill("下一条草稿");
  await closeWorkspace(page);
  await expect(panel(page)).toContainText("已停止");
  await finish(page, "resume", 1);
  await expect(input(page)).toHaveValue("下一条草稿");
  await expect(panel(page)).not.toContainText(/OPUS_READ|日出时间/);
  expect(await page.evaluate(() => window.chatCalls.length)).toBe(1);
});

test("keeps one quiet waiting label across reads, with no read counters or control replies", async ({ page }) => {
  await seed(page, "light", [{ path: "/notes/不需要.md", text: "无关内容" }]);
  await shortcut(page);
  for (const file of ["日记", "观测", "不需要"]) {
    await input(page).fill("分别说了什么 @" + file);
    await page.getByRole("option", { name: new RegExp(file + ".md") }).click();
  }
  await input(page).press("Enter");
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(1);
  const status = await waiting(page).elementHandle();
  await page.evaluate(() => window.streamChat[0]("OPUS_READ [1]"));
  const first = await requestReferences(page, [1]);
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  await expect(panel(page)).not.toContainText(/OPUS_READ|正在读取|已读/);
  expect(first).toContain("另一篇打开的笔记");
  expect(first).not.toMatch(/日出时间是六点|无关内容/);
  const second = await requestReferences(page, [2], 1);
  expect(await status!.evaluate(el => el.isConnected)).toBe(true);
  expect(second).toContain("日出时间是六点");
  expect(second).not.toMatch(/另一篇打开|无关内容/);
  await finish(page, "答复结束。", 2);
  await expect(panel(page).locator(".assistant-question")).toHaveText("分别说了什么");
  const note = panel(page).locator(".assistant-question + .assistant-question-caption");
  await expect(note).toHaveText("日记.md · 观测.md · 不需要.md");
  await expect(panel(page).locator(".assistant-question-caption + .assistant-markdown")).toHaveText("答复结束。");
  await expect(panel(page).locator(".assistant-turn")).not.toContainText(/OPUS_READ|正在读取|已读|Alpha|Thinking…/);
  await send(page, "第二个问题");
  const calls = await page.evaluate(() => window.chatCalls);
  expect(new Set(calls.map(call => call.conversationId)).size).toBe(1);
  expect(calls.map(call => !!call.referenceFollowup)).toEqual([false, true, true, false]);
  expect(calls[3].prompt).not.toMatch(/答复结束|OPUS_READ|日出时间是六点|另一篇打开|无关内容|内部备注/);
  await finish(page, "完成", 3);
  await button(page, "新对话").click();
  await expect(panel(page).getByRole("combobox", { name: "发送范围" })).toHaveValue("document");
});

test("previews on demand and reads a long note in successive pages without leaking the root", async ({ page }) => {
  const file = "/notes/参考/长篇.md";
  const text = "# 海岸\n\n" + "日出🌊和潮汐。\n".repeat(11000) + "最后一行";
  await seed(page, "light", [{ path: file, text: "添加时的旧内容" }]);
  await shortcut(page);
  await input(page).fill("读完再说 @长篇");
  await page.getByRole("option", { name: /长篇.md/ }).click();
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  await page.evaluate(([file, text]) => window.__E2E_PORT__!.updateFile(file, text, "v2"), [file, text]);
  await button(page, "预览引用 长篇.md").click();
  const preview = page.getByRole("dialog", { name: "引用预览" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("长篇.md");
  await expect(preview).toContainText("日出");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(input(page)).toHaveValue("读完再说 ");
  expect(await page.evaluate(() => window.chatCalls.length)).toBe(0);
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  expect(await page.evaluate(() => window.chatCalls[0].prompt)).not.toMatch(/日出|旧内容|\/notes\//);
  let body = JSON.parse((await requestReferences(page, [1])).split("\n").at(-1)!);
  expect(body.引用[0].pages).toBeGreaterThan(1);
  expect(body.引用[0].text).not.toContain("最后一行");
  const pages = body.引用[0].pages;
  const parts = [body.引用[0].text];
  for (let i = 1; i < pages; i++) {
    body = JSON.parse((await requestReferences(page, [1], i)).split("\n").at(-1)!);
    expect(body.引用).toHaveLength(1);
    expect(body.引用[0].page).toBe(i + 1);
    parts.push(body.引用[0].text);
  }
  expect(parts.join("") === text).toBe(true);
  expect(body.引用[0].path).toBe("参考/长篇.md");
  await finish(page, "长篇读完", pages);
  await expect(panel(page)).toContainText("长篇读完");
  await expect(panel(page).locator(".assistant-turn")).toHaveCount(1);
});

test("selects long file names and sends multiple complete notes above the old aggregate limit", async ({ page }) => {
  const name = "chapter-".repeat(10) + "end.md";
  await seed(page, "light", [
    { path: "/notes/参考/" + name, text: "a".repeat(40_000) + "第一篇结尾" },
    { path: "/notes/参考/资料.md", text: "b".repeat(40_000) + "第二篇结尾" },
  ]);
  await shortcut(page);
  await input(page).fill("比较 @" + name);
  await expect(page.getByRole("option", { name: new RegExp(name) })).toBeVisible();
  await input(page).press("Enter");
  await expect(button(page, "移除引用 " + name)).toBeVisible();
  await input(page).fill("比较 @资料");
  await page.getByRole("option", { name: /资料.md/ }).click();
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  await requestReferences(page, [1, 2]);
  const prompt = await requestReferences(page, [1, 2], 1);
  expect(prompt).toContain("第一篇结尾");
  expect(prompt).toContain("第二篇结尾");
  expect(prompt).not.toContain("/notes/");
});

test("lets the user select the end of an oversized reference instead of truncating or sending the file", async ({ page }) => {
  const text = "未授权的开头\n" + "大段资料不发送。\n".repeat(40_000) + "应当引用的尾段 🌊";
  await seed(page, "dark", [{ path: "/notes/参考/年鉴.md", text }]);
  await shortcut(page);
  await input(page).fill("解释 @年鉴");
  await page.getByRole("option", { name: /年鉴.md/ }).click();
  await button(page, "预览引用 年鉴.md").click();
  const preview = page.getByRole("dialog", { name: "引用预览" });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("选中");
  await expect(button(page, "引用选区")).toBeDisabled();
  expect(await page.evaluate(() => window.chatCalls.length)).toBe(0);
  const content = preview.getByRole("textbox", { name: "引用内容" });
  await content.press("ControlOrMeta+End");
  await content.press("Shift+Home");
  const selection = preview.locator(".cm-selectionBackground").first();
  await expect(selection).toHaveCSS("background-color", "rgba(255, 255, 255, 0.2)");
  await button(page, "引用选区").click();
  await expect(preview).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(button(page, "预览引用 年鉴.md")).toContainText("片段");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  const initialPrompt = await page.evaluate(() => window.chatCalls[0].prompt);
  expect(initialPrompt).not.toContain("应当引用");
  expect(JSON.parse(initialPrompt.split("\n").at(-1)!).用户请求).toBe("解释");
  const prompt = await requestReferences(page, [1]);
  expect(prompt).toContain("应当引用的尾段 🌊");
  expect(prompt).not.toMatch(/未授权|不发送|\/notes\//);
  expect(JSON.parse(prompt.split("\n").at(-1)!)).not.toHaveProperty("用户请求");
});

test("opens oversized references locally, finds a passage and sends only that excerpt on request", async ({ page }) => {
  const first = "甲".repeat(12_000);
  const filename = "A long file name with spaces.md";
  const second = "乙\n".repeat(170_000) + "末尾的浪花 Wave";
  await page.setViewportSize({ width: 680, height: 480 });
  await seed(page, "light", [
    { path: "/notes/甲.md", text: first }, { path: "/notes/参考/" + filename, text: second },
  ]);
  await shortcut(page);
  await input(page).fill("对比 @甲");
  await page.getByRole("option", { name: /甲.md/ }).click();
  await input(page).fill("对比 @参考/" + filename);
  await page.getByRole("option", { name: /long file/ }).click();
  await button(page, "预览引用 " + filename).click();
  const preview = page.getByRole("dialog", { name: "引用预览" });
  await expect(preview).toBeInViewport({ ratio: 1 });
  const content = preview.getByRole("textbox", { name: "引用内容" });
  await content.press("ControlOrMeta+a");
  await button(page, "引用选区").click();
  await expect(preview).toContainText("选区仍然过长");
  await button(page, "查找引用内容").click();
  const search = preview.getByRole("textbox", { name: "查找" });
  // CodeMirror commits the query on keyup, before the Enter keydown.
  await search.pressSequentially("Wave");
  await search.press("Enter");
  await expect(button(page, "引用选区")).toBeEnabled();
  await button(page, "引用选区").click();
  await expect(button(page, "预览引用 " + filename)).toContainText("片段");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  const initialPrompt = await page.evaluate(() => window.chatCalls[0].prompt);
  expect(JSON.parse(initialPrompt.split("\n").at(-1)!).用户请求).toBe("对比");
  expect(initialPrompt).not.toContain("Wave");
  const data = JSON.parse((await requestReferences(page, [1, 2])).split("\n").at(-1)!);
  expect(data.引用[0].text === first).toBe(true);
  expect(data.引用[1]).toEqual({ id: 2, path: "参考/" + filename, name: filename, text: "Wave", 范围: "片段" });
  expect(data).not.toHaveProperty("用户请求");
});

test("a slow preview cannot replace a newer query or reattach a removed file", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    const open = port.readReference.bind(port);
    port.readReference = async (root, path) => {
      const file = await open(root, path);
      await new Promise<void>(resume => window.completeChat.push(() => resume()));
      return file;
    };
  });
  await input(page).fill("旧问题 @观");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await button(page, "预览引用 观测.md").click();
  await expect.poll(() => page.evaluate(() => window.completeChat.length)).toBe(1);
  await button(page, "移除引用 观测.md").click();
  await input(page).fill("新问题 @观测");
  await finish(page, "resume");
  await expect(page.getByRole("dialog", { name: "引用预览" })).toHaveCount(0);
  await expect(page.getByRole("option", { name: /观测.md/ })).toBeEnabled();
  await expect(input(page)).toHaveValue("新问题 @观测");
  await expect(button(page, "移除引用 观测.md")).toHaveCount(0);
  await input(page).fill("新问题 @日记");
  await input(page).press("Enter");
  await expect(button(page, "预览引用 日记.md")).toBeVisible();
});

test("preview can narrow an attachment, ignores presentation shortcuts and keeps remove separate", async ({ page }) => {
  await seed(page, "light", [{ path: "/notes/资料.md", text: "第一行\n仅这一段\n最后一行" }]);
  await shortcut(page);
  await input(page).fill("请核对 @资料");
  await page.getByRole("option", { name: /资料.md/ }).click();
  await button(page, "预览引用 资料.md").click();
  const preview = page.getByRole("dialog", { name: "引用预览" });
  const content = preview.getByRole("textbox", { name: "引用内容" });
  await content.press("ControlOrMeta+Shift+Enter");
  await expect(page.locator(".presentation-overlay")).toHaveCount(0);
  await expect(preview).toBeVisible();
  await content.press("ControlOrMeta+Home");
  await content.press("ArrowDown");
  await content.press("Shift+End");
  await button(page, "引用选区").click();
  await expect(button(page, "预览引用 资料.md")).toContainText("片段");
  await button(page, "预览引用 资料.md").click();
  await expect(content).toHaveText("仅这一段");
  await button(page, "关闭预览").click();
  await button(page, "移除引用 资料.md").click();
  await expect(button(page, "预览引用 资料.md")).toHaveCount(0);
  await expect(input(page)).toHaveValue("请核对 ");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
});

test("a missing original selection is never reported as an oversized reference", async ({ page }) => {
  await seed(page);
  const line = editor(page).locator(".cm-line").filter({ hasText: "涨潮" });
  await line.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await shortcut(page);
  await input(page).fill("比较两段");
  await line.click();
  await expect(panel(page).locator(".assistant-choice span")).toHaveText("请重新选择");
  await input(page).fill("比较两段 @观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await expect(page.getByRole("dialog", { name: "引用预览" })).toHaveCount(0);
  await expect(button(page, "预览引用 观测.md")).toBeVisible();
  await input(page).press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText("选中");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
});

test("keeps a small attachment when only the active note exceeds the limit, then sends without that note", async ({ page }) => {
  await seed(page, "light", [{ path: "/notes/超长正文.md", text: "正文".repeat(14).concat("\n").repeat(10_000) }]);
  await page.getByRole("treeitem", { name: /超长正文.md/ }).locator(".file-tree-name").click();
  await expect(page.getByRole("tab", { name: /超长正文/ })).toHaveAttribute("aria-selected", "true");
  await shortcut(page);
  await input(page).fill("简单介绍 @观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await expect(button(page, "预览引用 观测.md")).toBeVisible();
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("document");
  await input(page).press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText("不附正文");
  await expect(input(page)).toHaveValue("简单介绍 ");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("none");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  const data = JSON.parse((await requestReferences(page, [1])).split("\n").at(-1)!);
  expect(data.正文).toBeUndefined();
  expect(data.引用).toEqual([{ id: 1, name: "观测.md", path: "参考/观测.md", text: "日出时间是六点。" }]);
});

test("shows separately readable versions of the sentence and ignores composing Enter", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await expect(button(page, "改写")).toHaveCount(0);
  await input(page).fill("压缩为一段");
  await input(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await input(page).press("Shift+Enter");
  await expect(input(page)).toHaveValue("压缩为一段\n");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  await finish(page, "<opus-replace>涨潮时礁石没入水中。</opus-replace>");
  await expect(panel(page).getByLabel("修改前", { exact: true })).toHaveText(initial);
  await expect(panel(page).getByLabel("修改后", { exact: true })).toHaveText("涨潮时礁石没入水中。");
  await button(page, "取消").click();
  await expect(editor(page)).toContainText("内部备注");
  await expect(button(page, "应用修改")).toHaveCount(0);
});

test("opens on the context menu for a selection and forbids applying replies in reading mode", async ({ page }) => {
  await seed(page);
  const line = editor(page).locator(".cm-line").filter({ hasText: "涨潮" });
  await line.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await line.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ask Opus/ }).click();
  await expect(input(page)).toBeFocused();
  await send(page, "给出更好的写法");
  await finish(page, "潮水漫过礁石。");
  await expect(button(page, "替换选区")).toBeVisible();
  const actions = page.locator(".editor-area .document-view-actions");
  await actions.getByRole("button", { name: "编辑模式" }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await expect(button(page, "改写")).toHaveCount(0);
  await expect(button(page, "替换选区")).toHaveCount(0);
  await expect(button(page, "复制")).toBeVisible();
  await expect(actions.getByRole("button", { name: "阅读模式" })).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "返回编辑")).toHaveCount(0);
});

test("asks only about selected cell text without using a previous document selection", async ({ page }) => {
  const table = "/notes/记录.md";
  await seed(page, "light", [{ path: table, text: [
    "第一段不能发送", "", "| 项目 | 备注 |", "| --- | --- |", "| 核对报告 | 另一格不能发送 |", "",
  ].join("\n") }], [table]);
  await page.getByRole("tab", { name: "记录.md" }).click();
  const cell = editor(page).locator(".md-table td").first();
  await cell.click();
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("核对报告");
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ask Opus/ }).click();
  await expect(input(page)).toBeFocused();
  await expect(panel(page).getByRole("combobox", { name: "发送范围" })).toHaveValue("selection");
  await send(page, "解释选区");
  const call = await page.evaluate(() => window.chatCalls[0]);
  expect(call.prompt).toContain("核对报告");
  expect(call.prompt).not.toContain("不能发送");
  await finish(page, "这是选中的单元格。");
  await expect(button(page, "复制")).toBeVisible();
  await expect(button(page, "替换选区")).toHaveCount(0);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("never expands a selected passage to the full note while a question is being drafted", async ({ page }) => {
  await seed(page);
  const line = editor(page).locator(".cm-line").filter({ hasText: "涨潮" });
  await line.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await shortcut(page);
  await input(page).fill("分析这段话");
  await line.click();
  await input(page).press("Enter");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await expect(panel(page).getByRole("alert")).toContainText("选中");
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("document");
  await line.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await line.click({ button: "right" });
  await page.getByRole("menuitem", { name: /Ask Opus/ }).click();
  await expect(input(page)).toHaveValue("分析这段话");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  const call = await page.evaluate(() => window.chatCalls[0]);
  expect(call.prompt).toContain("涨潮");
  expect(call.prompt).not.toContain("内部备注");
});

test("assistant keeps unsent text during provider selection, previous note attachments need an explicit new request", async ({ page }) => {
  await seed(page);
  await page.getByRole("tab", { name: /日记/ }).click();
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("draft_from_other");
  await page.getByRole("tab", { name: /海岸/ }).click();
  await shortcut(page);
  await input(page).fill("找出共同点 @日记");
  await page.getByRole("option", { name: /日记/ }).click();
  await choose(page, "OpenCode");
  await expect(input(page)).toHaveValue("找出共同点 ");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  expect((await page.evaluate(() => window.chatCalls[0])).prompt).not.toContain("draft_from_other");
  expect(await requestReferences(page, [1])).toContain("draft_from_other");
  await finish(page,"两篇笔记都提到海岸。", 1);
  await send(page, "继续");
  expect((await page.evaluate(() => window.chatCalls[2])).prompt).not.toContain("draft_from_other");
  await button(page, "停止生成").click();
  await expect(panel(page)).toContainText("已停止");
});

test("keeps models in the picker and history, stores per-agent choices and resolves each model's levels", async ({ page }) => {
  await seed(page);
  await choose(page, "Codex");
  expect(await page.evaluate(() => window.modelCalls)).toEqual([]);
  await railButton(page).click();
  await expect(modelPicker(page)).toContainText("Alpha");
  await expect(modelPicker(page)).toContainText("medium");
  await modelPicker(page).click();
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "medium");
  await effortSlider(page).press("ArrowRight");
  await expect(modelPicker(page)).toContainText("high");
  await send(page, "分析段落");
  await openModels(page);
  await page.getByRole("option", { name: "Beta" }).click();
  await expect(modelPicker(page)).toContainText("low");
  await finish(page, "这是一份观测记录。");
  await expect(panel(page).locator(".assistant-markdown")).toHaveText("这是一份观测记录。");
  await expect(panel(page).locator(".assistant-feed")).not.toContainText(/Alpha|Beta/);
  await expect(panel(page)).not.toContainText("Codex");
  await send(page, "简短一点");
  await finish(page, "记录。", 1);
  await expect(panel(page).locator(".assistant-markdown").last()).toHaveText("记录。");
  await expect(panel(page).locator(".assistant-feed")).not.toContainText(/Alpha|Beta/);
  const calls = await page.evaluate(() => window.chatCalls);
  expect(calls[0]).toMatchObject({ provider:"codex", model:"alpha", effort:"high" });
  expect(calls[1]).toMatchObject({ provider:"codex", model:"beta", effort:"low" });
  expect(calls[1].conversationId).toBe(calls[0].conversationId);
  await choose(page, "Kimi Code");
  await expect(modelPicker(page)).toContainText("K2");
  await openModels(page);
  await page.getByRole("option", { name: "K3", exact: true }).click();
  await expect(modelPicker(page)).toContainText("max");
  await send(page, "另一个问题");
  expect(await page.evaluate(() => window.chatCalls[2])).toMatchObject({ provider:"kimi", model:"k3", effort:"max" });
  await finish(page, "只属于这里。", 2);
  await button(page, "最近对话").click();
  await expect(panel(page)).toContainText("K3");
  await expect(panel(page)).not.toContainText(/Kimi Code|Codex|分析段落/);
  await choose(page, "Codex");
  await expect(modelPicker(page)).toContainText("Beta");
  await openModels(page);
  await page.getByRole("option", { name: "Solo" }).click();
  await expect(modelPicker(page)).toHaveText("Solo");
  await expect(effortSlider(page)).toHaveCount(0);
  await modelPicker(page).click();
  await expect(page.getByRole("option", { name: "Beta" })).toBeVisible();
  await expect(effortSlider(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await send(page, "再试一次");
  expect(await page.evaluate(() => window.chatCalls[3].effort)).toBeUndefined();
  await button(page,"停止生成").click();
  await railButton(page).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(railButton(page)).toHaveAttribute("aria-pressed","false");
});

test("works from the welcome screen without fabricating a note or attaching an old buffer", async ({ page }) => {
  await seed(page);
  await button(page, "关闭 日记.md").click();
  await button(page, "关闭 海岸.md").click();
  await railButton(page).click();
  await expect(input(page)).toBeFocused();
  await expect(panel(page).getByRole("combobox", { name:"发送范围" })).toHaveCount(0);
  await send(page, "写个提纲");
  expect(await page.evaluate(() => window.chatCalls[0].prompt)).not.toContain("内部备注");
  await narrowPanel(page);
  await page.evaluate(() => window.usageChat[0]({
    usedTokens: Number.MAX_SAFE_INTEGER - 1, contextWindow: Number.MAX_SAFE_INTEGER,
  }));
  await meter(page).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText(">99% 已用（剩余 <1%）");
  await expect(meter(page)).toHaveAccessibleName(/9,007,199,254,740,991/);
  await expectUsageInsideInput(page);
  await input(page).hover();
  await page.evaluate(() => window.usageChat[0]({ usedTokens: 120000, contextWindow: 1000000 }));
  await finish(page, "示例提纲");
  await expect(panel(page)).toContainText("示例提纲");
  await expect(panel(page).getByRole("button", {name:"改写"})).toHaveCount(0);
  await input(page).fill("未发送的草稿");
  await meter(page).hover();
  await expect(tip).toContainText("已用 120k 标记，共 1M");
  await expectUsageInsideInput(page);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("未发送的草稿");
  await input(page).hover();
  await expect(tip).toHaveCount(0);
  await expect(page.getByRole("tab")).toHaveCount(0);
  await railButton(page).click();
  await expect(panel(page)).toHaveCount(0);
});

test("changing agents cancels discovery and ignores late responses without sending any text", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    const query = port.listAssistantModels.bind(port);
    port.listAssistantModels = args => args.provider === "codex"
      ? new Promise(resolve => {
        args.signal.addEventListener("abort", () => window.modelCalls.push("cancelled"));
        window.completeChat.push(() => resolve({ currentModel: "late", models:[{id:"late",name:"Late",efforts:[]}] }));
      }) : query(args);
  });
  await railButton(page).click();
  await expect(modelPicker(page)).toBeDisabled();
  await input(page).fill("还没发");
  await choose(page, "Kimi Code");
  await expect(modelPicker(page)).toContainText("K2");
  await finish(page, "late");
  await expect(modelPicker(page)).toContainText("K2");
  await expect(input(page)).toHaveValue("还没发");
  expect(await page.evaluate(() => window.modelCalls)).toEqual(["cancelled", "kimi/"]);
  expect(await page.evaluate(() => window.chatCalls)).toEqual([]);
});

test("shows a failed switch, preserves the previous model and retries from a keyboard navigable picker", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    const query = port.listAssistantModels.bind(port);
    let fail = true;
    port.listAssistantModels = args => {
      if (args.model === "k3" && fail) {
        fail = false;
        return Promise.reject("secret text from provider");
      }
      return query(args);
    };
  });
  await choose(page, "Kimi Code");
  await railButton(page).click();
  await expect(modelPicker(page)).toContainText("K2");
  await modelPicker(page).press("ArrowDown");
  await expect(page.getByRole("option", {name:"K2",exact:true})).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText("未能切换模型");
  await expect(panel(page)).not.toContainText("secret");
  await expect(modelPicker(page)).toContainText("K2");
  await openModels(page);
  await page.getByRole("option", { name:"K3",exact:true }).click();
  await expect(modelPicker(page)).toContainText("K3");
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  await expect(effortSlider(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modelPicker(page)).toBeFocused();
});

test("filters long model catalogs by text and switches to the filtered result", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    window.__E2E_PORT__!.listAssistantModels = async () => ({
      currentModel: "m0", models: Array.from({ length: 46 }, (_, i) => ({
        id: "m" + i, name: "Writing Model " + i, efforts: [],
      })),
    });
  });
  await railButton(page).click();
  await modelPicker(page).click();
  const filter = page.getByRole("searchbox", {name:"搜索模型"});
  await filter.fill("Model 42");
  await filter.press("Enter");
  await expect(modelPicker(page)).toContainText("Writing Model 42");
  await send(page, "你好");
  expect(await page.evaluate(() => window.chatCalls[0].model)).toBe("m42");
  await button(page,"停止生成").click();
});

test("displays full English reasoning labels even at the minimum chat width", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    window.__E2E_PORT__!.listAssistantModels = async () => ({
      currentModel: "one", models: [{
        id: "one", name: "A model with a long title and context window", defaultEffort: "xhigh", supportsFast: true,
        efforts: ["low","medium","high","xhigh","max","ultra"].map(id => ({ id, name: "本地化名称" })),
      }],
    });
  });
  await railButton(page).click();
  await narrowPanel(page);
  // Resizing moves focus to the divider. Reopen the composer before
  // measuring the effort label, which is hidden in the idle pill.
  await input(page).focus();
  await expect(modelPicker(page)).toContainText("xhigh");
  const label = modelPicker(page).locator(".assistant-chip-effort");
  await expect(label).toBeVisible();
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await modelPicker(page).click();
  const slider = effortSlider(page);
  await expect(panel(page).locator(".assistant-model-chip .assistant-fast")).toHaveCount(0);
  const bolt = panel(page).locator(".effort-heading .assistant-fast");
  await expect(bolt).toHaveAttribute("title", /额度/);
  await bolt.click();
  await expect(panel(page).locator(".assistant-model-chip .assistant-fast")).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "xhigh");
  await expect(slider).toHaveAttribute("max", "5");
  await slider.press("Home");
  for (const name of ["low", "medium", "high", "xhigh", "max", "ultra"]) {
    await expect(slider).toHaveAttribute("aria-valuetext", name);
    await expect(label).toHaveText(name);
    expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (name !== "ultra") await slider.press("ArrowRight");
  }
  await button(page, "恢复默认思考程度").click();
  await expect(slider).toHaveAttribute("aria-valuetext", "xhigh");
  await page.keyboard.press("Escape");
  await send(page, "测试档位");
  expect(await page.evaluate(() => window.chatCalls[0].effort)).toBe("xhigh");
});

test("shows a plain solid Fast bolt on the launcher only while enabled", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  await expect(modelPicker(page)).toContainText("Alpha");
  const bolt = panel(page).locator(".assistant-model-chip").getByRole("button", { name: "Fast 模式" });
  const card = page.getByRole("dialog", { name: "模型与思考程度" });
  const cardBolt = card.getByRole("button", { name: "Fast 模式" });
  await expect(bolt).toHaveCount(0);
  await input(page).fill("保留我的草稿");
  await modelPicker(page).click();
  await expect(cardBolt).toHaveAttribute("aria-pressed", "false");
  await expect(cardBolt).toHaveAccessibleDescription(/额度/);
  await expect(cardBolt.locator("svg")).toHaveCSS("fill", "none");
  await cardBolt.hover();
  await expect(cardBolt).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await cardBolt.click();
  await expect(bolt).toHaveAttribute("aria-pressed", "true");
  for (const control of [cardBolt, bolt]) {
    await control.hover();
    await expect(control).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(control).toHaveCSS("box-shadow", "none");
    await expect(control.locator("svg")).toHaveCSS("fill", "rgb(0, 0, 0)");
  }
  await expect(input(page)).toHaveValue("保留我的草稿");
  await expect(cardBolt).toHaveAttribute("aria-pressed", "true");
  await effortSlider(page).press("End");
  await expect(cardBolt).toHaveAttribute("aria-pressed", "true");
  await cardBolt.press("Space");
  await expect(bolt).toHaveCount(0);
  await expect(cardBolt).toHaveAttribute("aria-pressed", "false");
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "high");
  await cardBolt.click();
  await button(page, "恢复默认思考程度").click();
  await expect(cardBolt).toHaveAttribute("aria-pressed", "true");
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "medium");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await page.keyboard.press("Escape");
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  await bolt.press("Enter");
  await expect(bolt).toHaveCount(0);
  await expect(modelPicker(page)).toBeFocused();
  await expect(card).toHaveCount(0);
  await finish(page, "完成");
  await send(page, "再说一次");
  const requests = await page.evaluate(() => window.chatCalls);
  expect(requests[0]).toMatchObject({ provider: "codex", model: "alpha", effort: "medium", fast: true });
  expect(requests[1]).toMatchObject({ provider: "codex", model: "alpha", effort: "medium", fast: false });
});

test("hides Fast on unsupported models and agents and clears it on model changes", async ({ page }) => {
  await seed(page);
  const bolts = panel(page).getByRole("button", { name: "Fast 模式" });
  await railButton(page).click();
  await modelPicker(page).click();
  await bolts.click();
  await openModels(page);
  await page.getByRole("option", { name: "Beta" }).click();
  await expect(modelLink(page)).toContainText("Beta");
  await expect(bolts).toHaveCount(0);
  await expect(page.locator(".effort-heading > svg, .assistant-model-button > svg")).toHaveCount(0);
  await openModels(page);
  await page.getByRole("option", { name: "Alpha" }).click();
  await expect(bolts).toHaveCount(1);
  await expect(bolts).toHaveAttribute("aria-pressed", "false");
  await bolts.click();
  await page.keyboard.press("Escape");
  for (const other of ["Kimi Code", "Claude Code", "Antigravity", "Gemini CLI", "OpenCode"]) {
    await choose(page, other);
    await expect(modelPicker(page)).toBeEnabled();
    await expect(bolts).toHaveCount(0);
    await modelPicker(page).click();
    await expect(bolts).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await send(page, "普通请求");
  expect(await page.evaluate(() => window.chatCalls[0].fast)).toBeUndefined();
  await finish(page, "普通回答");
  await choose(page, "Codex");
  await expect(bolts).toHaveCount(0);
  await modelPicker(page).click();
  await expect(bolts).toHaveAttribute("aria-pressed", "false");
});

test("Fast works without an effort slider and follows capability changes on refresh", async ({ page }) => {
  await seed(page);
  await page.evaluate(() => {
    let lookups = 0;
    window.__E2E_PORT__!.listAssistantModels = async () => ({
      currentModel: "fixed",
      models: [
        { id: "fixed", name: "Fixed", efforts: [], supportsFast: true },
        { id: "other", name: "Other", efforts: [], supportsFast: ++lookups !== 2 },
      ],
    });
  });
  await railButton(page).click();
  const bolt = page.locator(".assistant-picker").getByRole("button", { name: "Fast 模式" });
  const active = page.locator(".assistant-model-chip .assistant-fast");
  await expect(active).toHaveCount(0);
  await modelPicker(page).click();
  await bolt.click();
  await expect(bolt).toHaveAttribute("aria-pressed", "true");
  await expect(active).toBeVisible();
  await expect(effortSlider(page)).toHaveCount(0);
  await page.getByRole("option", { name: "Other" }).click();
  await expect(active).toHaveCount(0);
  await modelPicker(page).click();
  await expect(bolt).toHaveAttribute("aria-pressed", "false");
  await bolt.press("Enter");
  await expect(bolt).toHaveAttribute("aria-pressed", "true");
  await button(page, "刷新模型列表").click();
  await expect(modelPicker(page)).toHaveText("Other");
  await expect(active).toHaveCount(0);
  await modelPicker(page).click();
  await expect(bolt).toHaveCount(0);
  await page.keyboard.press("Escape");
  await send(page, "测试刷新");
  expect(await page.evaluate(() => window.chatCalls[0].fast)).toBeUndefined();
  await finish(page, "已刷新");
  await modelPicker(page).click();
  await button(page, "刷新模型列表").click();
  await modelPicker(page).click();
  await expect(bolt).toHaveAttribute("aria-pressed", "false");
});

test("the track drifts continuously only when motion is enabled", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  await modelPicker(page).click();
  const track = page.locator(".effort-track");
  const animations = () => track.evaluate(el => el.getAnimations({ subtree: true })
    .filter(a => a.effect?.getTiming().iterations === Infinity && a.playState === "running").length);
  expect(await animations()).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(animations).toBeGreaterThan(0);
  await expect(track.locator(".effort-stars--near")).toHaveCSS("animation-name", "effort-drift");
  const stars = track.locator(".effort-stars").first();
  const position = () => stars.evaluate(el => getComputedStyle(el).transform);
  const initialPosition = await position();
  await expect.poll(position).not.toBe(initialPosition);
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "medium");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(animations).toBe(0);
  await expect(stars).toHaveCSS("transform", "none");
});

test("one chip opens the effort card, supports real dragging, nested model selection and reset", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  const chip = modelPicker(page);
  await expect(chip).toContainText("Alpha");
  await expect(panel(page).locator(".assistant-model-button")).toHaveCount(1);
  await input(page).fill("保留我的问题");
  await chip.click();
  const slider = effortSlider(page);
  await expect(slider).toBeFocused();
  await expect(slider).toHaveAttribute("aria-valuetext", "medium");
  await expect(page.getByRole("listbox", { name: "模型" })).toHaveCount(0);
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 5, y, {steps: 7});
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuetext", "high");
  await expect(chip).toContainText("high");
  await slider.click({position:{x:8, y:box.height/2}});
  await expect(chip).toContainText("low");
  await button(page, "恢复默认思考程度").click();
  await expect(chip).toContainText("medium");
  await modelLink(page).click();
  await expect(slider).toBeVisible();
  const choices = page.getByRole("listbox", { name: "模型" });
  await expect(choices).toBeInViewport();
  await expect(choices.getByRole("option", { name:"Alpha" })).toHaveAttribute("aria-selected","true");
  await page.keyboard.press("Escape");
  await expect(choices).toHaveCount(0);
  await expect(modelLink(page)).toBeFocused();
  await modelLink(page).press("ArrowRight");
  await choices.getByRole("option", {name:"Beta"}).click();
  await expect(modelLink(page)).toContainText("Beta");
  await expect(slider).toHaveAttribute("max", "1");
  await expect(slider).toHaveAttribute("aria-valuetext", "low");
  await slider.press("End");
  await expect(chip).toContainText("medium");
  await panel(page).locator(".assistant-start h3").click();
  await expect(slider).toHaveCount(0);
  await expect(input(page)).toHaveValue("保留我的问题");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await input(page).press("Enter");
  await expect(waiting(page)).toHaveText(/^[A-Z][a-z]+…$/);
  expect(await page.evaluate(() => window.chatCalls[0])).toMatchObject({model:"beta",effort:"medium"});
});

test("the flyout stays in the viewport and clear of the slider at minimum window size", async ({ page }) => {
  await page.setViewportSize({width:680,height:480});
  await seed(page, "dark");
  await railButton(page).click();
  await openModels(page);
  const menu = page.getByRole("listbox", { name: "模型" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(effortSlider(page)).toBeInViewport({ ratio: 1 });
  const models = (await menu.boundingBox())!;
  const slider = (await effortSlider(page).boundingBox())!;
  expect(models.x + models.width).toBeLessThan(slider.x);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(effortSlider(page)).toHaveCount(0);
  await expect(modelPicker(page)).toBeFocused();
});

test("keeps the violet track and plain white knob independent of the user accent", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  const colors = async () => {
    await modelPicker(page).click();
    const knob = page.locator(".effort-thumb");
    await expect(knob).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(knob).toBeEmpty();
    return page.locator(".effort-fill").evaluate(el => ({
      fill: getComputedStyle(el).backgroundImage,
      track: getComputedStyle(el.parentElement!).backgroundColor,
      label: getComputedStyle(document.querySelector(".effort-title strong")!).color,
    }));
  };
  const neutral = await colors();
  expect(neutral.fill).toContain("rgb(86, 57, 144)");
  await page.keyboard.press("Escape");
  await button(page, "设置").click();
  await button(page, "松绿").click();
  await button(page, "关闭设置").click();
  const custom = await colors();
  expect(custom.label).not.toBe(neutral.label);
  expect(custom.fill).toBe(neutral.fill);
  expect(custom.track).toBe(neutral.track);
});

test("thumb follows the pointer between discrete levels then snaps to the chosen level", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  await modelPicker(page).click();
  const thumb = page.locator(".effort-thumb");
  const knob = (await thumb.boundingBox())!;
  const slider = (await effortSlider(page).boundingBox())!;
  const center = knob.x + knob.width / 2;
  const y = knob.y + knob.height / 2;
  const pointer = center + (slider.width - knob.width) * .15;
  await page.mouse.move(center, y);
  await page.mouse.down();
  await page.mouse.move(pointer, y, {steps:8});
  const left = await thumb.evaluate(el => el.getBoundingClientRect().left);
  expect(Math.abs(left + knob.width / 2 - pointer)).toBeLessThan(2);
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "medium");
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await thumb.boundingBox())!.x - knob.x)).toBeLessThan(1);
});

async function removeSkill(page: Page, name: string) {
  const remove = button(page, "移除技能 " + name);
  await remove.locator("..").hover();
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.click();
}

async function skillFixture(page: Page) {
  await seed(page);
  await page.evaluate(() => {
    const port = window.__E2E_PORT__!;
    window.skillLookups = [];
    port.listAssistantSkills = async provider => {
      window.skillLookups.push(provider);
      return [
        { id: provider + "-review", name: "review", description: "审阅文章", global: false },
        { id: "outline", name: "outline", description: "整理写作提纲", global: true },
        { id: "extra", name: "more", description: "更多", global: true },
      ];
    };
  });
  await shortcut(page);
  await expect(input(page)).toBeFocused();
  await expect(modelPicker(page)).toContainText("Alpha");
}

test("collapses the idle composer to one row without losing a multiline draft", async ({ page }) => {
  await skillFixture(page);
  const host = panel(page).locator(".assistant-compose");
  const text = "这是第一行\n这是第二行";
  await input(page).fill(text);
  await editor(page).click();
  await expect(host).toHaveAttribute("data-compact", "true");
  await expect(input(page)).toHaveAttribute("placeholder", "Ask Opus");
  expect(await host.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  expect((await host.boundingBox())!.height).toBeLessThanOrEqual(44);
  await expect(button(page, "发送")).toBeInViewport();
  await expect(modelPicker(page)).toBeInViewport();
  await expect(input(page)).toHaveValue(text);
  await input(page).click();
  await expect(input(page)).toBeFocused();
  await expect(host).toHaveAttribute("data-compact", "false");
  const height = (await host.boundingBox())!.height;
  expect(height).toBeGreaterThan(90);
  expect(height).toBeLessThanOrEqual(112);
  await expect(input(page)).toHaveValue(text);
  expect(await page.evaluate(() => window.skillLookups)).toEqual([]);
});

test("floats the focused prompt above one toolbar without a dark focus border", async ({ page }) => {
  await skillFixture(page);
  const host = panel(page).locator(".assistant-compose");
  const scope = host.getByRole("combobox", { name: "发送范围" });
  const field = input(page);
  await field.fill("请检查这段代码。");
  for (const theme of ["light", "dark"]) {
    await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
    await expect(field).toBeFocused();
    await expect(host).toHaveCSS("border-width", "0px");
    await expect(host).toHaveCSS("outline-style", "none");
    await expect(host).not.toHaveCSS("box-shadow", "none");
    expect((await host.boundingBox())!.height).toBeLessThanOrEqual(112);
  }
  await narrowPanel(page);
  await field.focus();
  await expect(scope).toHaveValue("document");
  const toolbar = host.locator(".assistant-compose-bottom");
  const bar = (await toolbar.boundingBox())!;
  const box = (await field.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(toolbar.getByRole("button", { name: "改写" })).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "发送", exact: true })).toBeInViewport({ ratio: 1 });
  await field.fill("第一行\n第二行\n第三行\n第四行");
  expect((await field.boundingBox())!.height).toBeGreaterThan(box.height);
});

test("animates the composer from the bottom and keeps the reader's scroll position", async ({ page }) => {
  await skillFixture(page);
  await send(page, "写一篇长文");
  await finish(page, "第一行\n\n" + "正文段落。\n\n".repeat(50) + "最后一行");
  const feed = panel(page).locator(".assistant-feed");
  await expect(panel(page).getByText("第一行", { exact: true })).toBeInViewport();
  await expect(panel(page).getByText("最后一行")).not.toBeInViewport();
  // Scrolling back to the bottom opts into following composer resizes.
  await feed.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(panel(page).getByText("最后一行")).toBeInViewport();
  const draft = "第一行\n第二行\n第三行\n第四行\n第五行";
  await input(page).fill(draft);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const trace = (expand: boolean) => page.evaluate(async open => {
    const host = document.querySelector(".assistant-compose")!;
    const feed = document.querySelector(".assistant-feed")!;
    const sample = () => {
      const rect = host.getBoundingClientRect();
      return { height: rect.height, bottom: rect.bottom };
    };
    const frames = [sample()];
    document.querySelector<HTMLElement>(open ? ".assistant-entry textarea" : ".markdown-editor .cm-content")!.focus();
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      frames.push(sample());
    } while (performance.now() - start < 350);
    return { frames, gap: feed.scrollHeight - feed.clientHeight - feed.scrollTop };
  }, expand);
  for (const open of [false, true]) {
    const { frames, gap } = await trace(open);
    const start = frames[0].height, end = frames.at(-1)!.height;
    expect((end - start) * (open ? 1 : -1)).toBeGreaterThan(100);
    expect(frames.some(({ height }) => height > Math.min(start, end) + 1 && height < Math.max(start, end) - 1)).toBe(true);
    expect(frames.every(({ bottom }) => Math.abs(bottom - frames[0].bottom) <= 1)).toBe(true);
    expect(Math.abs(gap)).toBeLessThanOrEqual(1);
  }
  await feed.evaluate(el => { el.scrollTop = 100; });
  await expect(panel(page).getByText("最后一行")).not.toBeInViewport();
  await trace(false);
  await trace(true);
  expect(await feed.evaluate(el => el.scrollTop)).toBe(100);
  await expect(input(page)).toHaveValue(draft);
});

test("inserts slash skills at the caret, removes one and sends only confirmed IDs", async ({ page }) => {
  await skillFixture(page);
  const options = page.getByRole("listbox", { name: "选择技能" });
  const chips = panel(page).locator(".assistant-entry .assistant-skill-chip");
  await input(page).fill("请用审稿");
  await input(page).press("ArrowLeft");
  await input(page).press("ArrowLeft");
  await page.keyboard.insertText("/rev");
  await expect(options.getByRole("option")).toHaveCount(1);
  await input(page).press("Enter");
  await expect(input(page)).toBeFocused();
  await expect(chips).toHaveCount(1);
  await page.keyboard.insertText("和/");
  await expect(options.getByRole("option", { name: "review" })).toHaveCount(0);
  await expect(options.getByRole("option")).toHaveCount(2);
  await input(page).press("ArrowDown");
  await expect(options.getByRole("option", { name: "more" })).toHaveAttribute("aria-selected", "true");
  await input(page).press("ArrowUp");
  await input(page).press("Tab");
  await expect(chips).toHaveCount(2);
  await expect(input(page)).toHaveText("请用review和outline审稿");
  await editor(page).click();
  await expect(panel(page).locator(".assistant-compose")).toHaveAttribute("data-compact", "true");
  await input(page).click();
  await removeSkill(page, "review");
  await expect(input(page)).toBeFocused();
  await expect(chips).toHaveCount(1);
  await input(page).press("Enter");
  await expect(waiting(page)).toBeVisible();
  const first = await page.evaluate(() => window.chatCalls[0]);
  expect(first.skillIds).toEqual(["outline"]);
  expect(JSON.parse(first.prompt.split("\n").at(-1)!).用户请求).toBe("请用和/outline审稿");
  expect(first.prompt).not.toContain("整理写作提纲");
  await expect(chips).toHaveCount(0);
  await expect(panel(page).locator(".assistant-question .assistant-skill-chip")).toHaveText("outline");
  await expect(input(page)).toBeFocused();
  await finish(page, "```java\nint a = 1;\n```");
  await expect(panel(page).locator(".assistant-code-language")).toHaveText("java");
  await expect(panel(page).locator("pre")).toHaveText("int a = 1;");
  await send(page, "继续");
  expect(await page.evaluate(() => window.chatCalls[1].skillIds)).toBeUndefined();
});

test("sends multiple skills once and continues on the same conversation for reference follow-ups", async ({ page }) => {
  await skillFixture(page);
  await narrowPanel(page);
  await input(page).fill("/");
  await page.getByRole("option", { name: "review" }).click();
  await page.keyboard.insertText("/");
  await page.getByRole("option", { name: "outline" }).click();
  await page.keyboard.insertText(" 对比 @日记");
  await page.getByRole("option", { name: /日记.md/ }).click();
  await expect(button(page, "移除引用 日记.md")).toBeVisible();
  expect(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await input(page).press("Enter");
  await requestReferences(page, [1]);
  const calls = await page.evaluate(() => window.chatCalls);
  expect(calls[0].skillIds).toEqual(["codex-review", "outline"]);
  expect(calls[1].skillIds).toBeUndefined();
  expect(calls[1].conversationId).toBe(calls[0].conversationId);
  expect(calls[1].prompt).not.toMatch(/\/review|\/outline/);
  expect(calls[1].prompt).toContain("另一篇打开的笔记");
  await finish(page, "好的", 1);
  await expect(input(page)).toHaveValue("");
});

test("keeps ordinary slashes literal and discards old skill bindings on agent switch", async ({ page }) => {
  await skillFixture(page);
  await input(page).fill("https://example.com/abc 1/2 notes/readme");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  expect(await page.evaluate(() => window.skillLookups)).toEqual([]);
  await input(page).fill("原文 /review");
  await expect(page.getByRole("option", { name: "review" })).toBeVisible();
  await input(page).press("Escape");
  await input(page).press("Enter");
  await expect(waiting(page)).toBeVisible();
  expect(await page.evaluate(() => window.chatCalls[0].skillIds)).toBeUndefined();
  await finish(page, "就绪");
  await input(page).fill("新问题 /");
  await page.getByRole("option", { name: "review" }).click();
  await choose(page, "Kimi Code");
  await expect(input(page)).toHaveValue("新问题 ");
  await expect(button(page, "移除技能 review")).toHaveCount(0);
  await input(page).fill("新问题 /");
  await page.getByRole("option", { name: "review" }).click();
  await input(page).press("Enter");
  await expect.poll(() => page.evaluate(() => window.chatCalls.length)).toBe(2);
  expect(await page.evaluate(() => window.chatCalls[1].skillIds)).toEqual(["kimi-review"]);
});

test("keeps skill chips atomic through keyboard edits, composition, and removing the last chip", async ({ page }) => {
  await skillFixture(page);
  const field = input(page);
  await field.fill("请用/");
  await page.getByRole("option", { name: "review" }).click();
  await page.keyboard.insertText("/");
  await page.getByRole("option", { name: "outline" }).click();
  await field.press("Backspace");
  await expect(button(page, "移除技能 outline")).toHaveCount(0);
  await field.press("ControlOrMeta+z");
  await expect(button(page, "移除技能 outline")).toBeVisible();
  await field.dispatchEvent("compositionstart");
  await field.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
  await field.dispatchEvent("compositionend");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await removeSkill(page, "review");
  await removeSkill(page, "outline");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("请用");
  await page.keyboard.insertText("原文");
  await field.press("Enter");
  await expect(waiting(page)).toBeVisible();
  const [call] = await page.evaluate(() => window.chatCalls);
  expect(call.skillIds).toBeUndefined();
  expect(JSON.parse(call.prompt.split("\n").at(-1)!).用户请求).toBe("请用原文");
});

test("reopens a long skill draft at minimum size and keeps a failed skill available for removal", async ({ page }) => {
  await skillFixture(page);
  await narrowPanel(page);
  await page.setViewportSize({ width: 1050, height: 480 });
  const field = input(page);
  await field.fill("请用/");
  await page.getByRole("option", { name: "review" }).click();
  await page.keyboard.insertText("检查我写的草稿。".repeat(25) + "/");
  await expect(panel(page).locator(".assistant-skills")).toBeInViewport({ ratio: 1 });
  await field.press("Escape");
  await editor(page).click();
  await field.click();
  await expect(field).toBeFocused();
  await expect(panel(page).locator(".assistant-compose")).toHaveAttribute("data-compact", "false");
  await page.evaluate(() => {
    window.__E2E_PORT__!.runAssistant = async () => { throw "skillUnavailable"; };
  });
  await field.press("Backspace");
  await field.press("Enter");
  await expect(panel(page).getByRole("alert")).toContainText("技能已更改");
  await expect(button(page, "移除技能 review")).toHaveCount(1);
  await removeSkill(page, "review");
  await expect(field).toHaveValue("请用" + "检查我写的草稿。".repeat(25));
});

test("proposes an insertion only after a complete answer and keeps control text out of history", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await send(page, "在文末加一段总结");
  const call = await page.evaluate(() => window.chatCalls[0]);
  expect(call.prompt).toContain("<opus-insert>");
  expect(call.prompt).toContain("文末");
  await page.evaluate(() => {
    window.streamChat[0]("<opu");
    window.streamChat[0]("s-insert>没有写完");
  });
  await expect(waiting(page)).toBeVisible();
  await expect(button(page, "应用修改")).toHaveCount(0);
  await expect(panel(page)).not.toContainText("opus-insert");
  await finish(page, "<opus-insert>总结：留意潮汐变化。</opus-insert>");
  await expect(panel(page)).toContainText("插入文末 · 预览");
  await expect(panel(page)).not.toContainText("opus-insert");
  await expect(editor(page)).not.toContainText("留意潮汐变化");
  await button(page, "应用修改").click();
  await expect(editor(page)).toContainText("留意潮汐变化");
  await expect(editor(page)).toContainText("内部备注");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).not.toContainText("留意潮汐变化");
  await send(page, "为什么这样写？");
  const next = await page.evaluate(() => window.chatCalls[1]);
  expect(next.conversationId).toBe(call.conversationId);
  expect(next.prompt).not.toMatch(/在文末加一段总结|留意潮汐变化/);
  const payload = JSON.parse(next.prompt.split("\n").at(-1)!);
  expect(payload).not.toHaveProperty("历史");
  expect(payload.正文.内容).toBe(initial);
  await finish(page, "这样可以概括潮水的影响。", 1);
  await expect(button(page, "应用修改")).toHaveCount(0);
  await button(page, "替换全文").click();
  await expect(panel(page)).toContainText("替换全文 · 预览");
  await button(page, "取消").click();
  await expect(editor(page)).toContainText("内部备注");
});

test("keeps the polish shortcut and never treats a clarification or incomplete proposal as an edit", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await button(page, "润色全文").click();
  await expect(input(page)).toHaveValue(/请直接润色全文/);
  await input(page).press("Enter");
  await expect(waiting(page)).toBeVisible();
  await finish(page, "需要保留引言吗？");
  await expect(panel(page)).toContainText("需要保留引言吗？");
  await expect(button(page, "应用修改")).toHaveCount(0);
  await send(page, "是，保留引言");
  await finish(page, "<opus-replace>没有结束标记", 1);
  await expect(panel(page).getByRole("alert")).toContainText("改稿格式不完整");
  await expect(button(page, "应用修改")).toHaveCount(0);
  await expect(panel(page)).not.toContainText("opus-replace");
  await expect(editor(page)).toContainText("内部备注");
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
});

test("optically centers a skill and blurs the right of its label only while showing the remove control", async ({ page }) => {
  await skillFixture(page);
  await input(page).fill("使用 /");
  await page.getByRole("option", { name: "outline" }).click();
  const chip = panel(page).locator(".assistant-entry .assistant-skill-chip");
  const label = chip.locator("span").first();
  const remove = button(page, "移除技能 outline");
  const blur = chip.locator(".assistant-skill-blur");
  await page.mouse.move(10, 10);
  await expect(remove).toHaveCSS("opacity", "0");
  await expect(blur).toBeHidden();
  const initial = (await chip.boundingBox())!;
  const text = (await label.boundingBox())!;
  expect(Math.abs(text.x + text.width / 2 - initial.x - initial.width / 2)).toBeLessThan(1);
  expect(text.y + text.height / 2 - initial.y - initial.height / 2).toBeCloseTo(-1, 0);
  await chip.hover();
  await expect(remove).toHaveCSS("opacity", "1");
  await expect(blur).toBeVisible();
  expect(await chip.boundingBox()).toEqual(initial);
  expect(await blur.evaluate(el => ["::before", "::after"].map(part => {
    const s = getComputedStyle(el, part);
    return [s.filter, s.maskImage.includes("linear-gradient")];
  }))).toEqual([["blur(1px)", true], ["blur(3px)", true]]);
  await page.mouse.move(10, 10);
  await expect(remove).toHaveCSS("opacity", "0");
  await remove.focus();
  await expect(remove).toHaveCSS("opacity", "1");
  await remove.press("Enter");
  await expect(input(page)).toHaveValue("使用 ");
});
