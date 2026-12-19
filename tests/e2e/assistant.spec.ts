import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const path = "/notes/海岸.md";
const other = "/notes/日记.md";
const heading = "# 潮汐笔记";
const initial = heading + "\n\n涨潮时，海水淹没礁石。\n\n## 待补充\n\n内部备注";
const editor = (page: Page) => page.locator(".markdown-editor .cm-content");
const panel = (page: Page) => page.getByRole("complementary", { name: "助手侧栏" });
const input = (page: Page) => page.getByRole("textbox", { name: "给助手发消息" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const shortcut = (page: Page) => page.keyboard.press("ControlOrMeta+k");

declare global {
  interface Window {
    modelCalls: string[];
    chatCalls: { provider: string; prompt: string; stopped: boolean; model?: string; effort?: string }[];
    completeChat: ((text: string) => void)[];
  }
}
async function seed(page: Page, theme: "dark" | "light" = "light") {
  const fixture: E2eFixtureSpec = {
    files: [
      { path, text: initial },
      { path: other, text: "另一篇打开的笔记" },
      { path: "/notes/参考/观测.md", text: "日出时间是六点。" },
    ],
    workspace: { path: "/notes", title: "笔记" },
    session: { theme, openPaths: [path, other], activePath: path, workspacePath: "/notes", recent: [] },
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((spec) => { window.__E2E_FIXTURE__ = spec; }, fixture);
  await page.goto("/");
  await expect(editor(page)).toContainText("涨潮");
  await page.evaluate(() => {
    window.chatCalls = [];
    window.completeChat = [];
    window.modelCalls = [];
    window.__E2E_PORT__!.listAssistantModels = async ({ provider, model }) => {
      window.modelCalls.push(provider + "/" + (model || ""));
      const levels = ["low", "medium", "high"].map(id => ({ id, name: id }));
      if (provider === "codex") return {
        currentModel: "alpha",
        models: [
          { id: "alpha", name: "Alpha", efforts: levels, defaultEffort: "medium" },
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
      return { currentModel:"abc", models:[{id:"abc",name:"Gamma", efforts:[]}] };
    };
    window.__E2E_PORT__!.runAssistant = ({ provider, prompt, signal, onDelta, model, effort }) => new Promise((resolve, reject) => {
      const record = { provider, prompt, stopped: false, model, effort };
      window.chatCalls.push(record);
      window.completeChat.push(text => {
        if (text === "auth") { reject("auth"); return; }
        onDelta("结束");
        resolve(text);
      });
      onDelta("正在回答");
      signal.addEventListener("abort", () => { record.stopped = true; });
    });
  });
}
async function finish(page: Page, text: string, index = 0) {
  await page.evaluate(([i,t]) => window.completeChat[i](t), [index, text] as const);
}
async function send(page: Page, question: string) {
  await input(page).fill(question);
  await input(page).press("Enter");
  await expect(panel(page)).toContainText("正在回答");
}
const railButton = (page: Page) => page.getByRole("navigation", { name: "活动栏" })
  .getByRole("button", { name: "AI 助手", exact: true });
const modelPicker = (page: Page) => panel(page).getByRole("button", { name: /^选择模型/ });
const effortSlider = (page: Page) => panel(page).getByRole("slider", { name: "思考程度" });
const modelLink = (page: Page) => panel(page).getByRole("button", { name: /^切换模型/ });
const openModels = async (page: Page) => {
  if (!await modelLink(page).isVisible()) await modelPicker(page).click();
  await modelLink(page).click();
};
async function choose(page: Page, name: string) {
  await button(page, "设置").click();
  const dialog = page.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("tab", { name: "侧边聊天" }).click();
  await expect(dialog.getByRole("radio")).toHaveCount(6);
  for (const entry of ["Codex", "Claude Code", "Antigravity", "Kimi Code", "Gemini CLI", "OpenCode"]) {
    await expect(dialog.getByRole("radio", { name: entry, exact: true })).toBeVisible();
  }
  await dialog.getByRole("radio", { name, exact: true }).click();
  await expect(dialog.getByRole("radio", { name, exact: true })).toBeChecked();
  await button(page, "关闭设置").click();
  await expect(dialog).toHaveCount(0);
}
test("places chat in the left rail and keeps only the outline entry, chat and model controls on the right", async ({ page }) => {
  await seed(page);
  await expect(railButton(page)).toHaveAttribute("aria-pressed", "false");
  await button(page, "展开右侧栏").click();
  await expect(page.locator(".outline-sidebar").getByRole("button", { name: "AI 助手" })).toHaveCount(0);
  expect(await page.evaluate(() => window.modelCalls)).toEqual([]);
  await railButton(page).click();
  await expect(railButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(input(page)).toBeFocused();
  await expect(panel(page)).toHaveCSS("width", "368px");
  await expect(panel(page).getByRole("button", { name: "大纲" })).toBeVisible();
  await expect(panel(page).locator(".outline-document-actions,.outline-tree,.assistant-toggle")).toHaveCount(0);
  await expect(panel(page)).not.toContainText(/Codex|Claude Code|Antigravity|Kimi Code|Gemini CLI|OpenCode|已安装|未登录|可用|扫描/);
  await expect(modelPicker(page)).toContainText("Alpha");
  await choose(page, "Antigravity");
  await expect(modelPicker(page)).toContainText("Gamma");
  await input(page).fill("还没发出去");
  await page.getByRole("slider", { name: "调整助手宽度" }).press("ArrowLeft");
  await expect(panel(page)).toHaveCSS("width", "384px");
  await button(page, "大纲").click();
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
  await expect(panel(page)).toContainText("当前选区");
  await button(page, "改写").click();
  await send(page, "翻译成中文");
  const first = await page.evaluate(() => window.chatCalls[0]);
  expect(first.provider).toBe("codex");
  expect(first.prompt).toContain("old draft");
  expect(first.prompt).not.toContain("内部备注");
  expect(first.prompt).not.toContain("/notes/");
  await expect(button(page, "应用修改")).toHaveCount(0);
  await finish(page, "旧草稿");
  await expect(panel(page).locator("del")).toContainText("old draft");
  await expect(panel(page).locator("ins")).toContainText("旧草稿");
  await expect(editor(page)).toContainText("old draft");
  await button(page, "应用修改").click();
  await expect(editor(page)).toContainText("旧草稿");
  await expect(editor(page)).toContainText("内部备注");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toContainText("old draft");
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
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
  expect(prompts[2].prompt).toContain("月球");
  expect(prompts[2].prompt).not.toContain("Codex 专属");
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
});

test("rejects stale replacements after edits and releases runs when tabs close", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await button(page, "改写").click();
  await send(page, "缩短一些");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("NEW");
  await finish(page, "过时的全文");
  await expect(panel(page)).toContainText("原文已变化");
  await expect(button(page, "应用修改")).toBeDisabled();
  await expect(editor(page)).toContainText("NEW");
  await button(page, "大纲").click();
  await page.getByRole("tab", { name: /日记/ }).click();
  await shortcut(page);
  await expect(panel(page)).not.toContainText("过时的全文");
  await send(page, "只在日记");
  await page.getByRole("button", { name: /关闭 日记/ }).click();
  await expect.poll(() => page.evaluate(() => window.chatCalls[1].stopped)).toBe(true);
  await finish(page, "不能出现的文字", 1);
  await expect(editor(page)).toContainText("NEW");
  await expect(panel(page)).not.toContainText("不能出现的文字");
});

test("references workspace Markdown only on request and works without the active note", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await choose(page, "Claude Code");
  await panel(page).getByRole("combobox", { name: "发送范围" }).selectOption("none");
  await input(page).fill("@观测");
  await page.getByRole("option", { name: /观测.md/ }).click();
  await send(page, "日出在几点");
  const call = await page.evaluate(() => window.chatCalls[0]);
  expect(call.prompt).toContain("日出时间是六点");
  expect(call.prompt).not.toContain("内部备注");
  expect(call.prompt).not.toContain("/notes/");
  expect(call.provider).toBe("claude");
  await finish(page, "auth");
  await expect(panel(page).getByRole("alert")).toContainText("登录");
  await expect(panel(page)).not.toContainText(/claude/i);
  await expect(editor(page)).toContainText(heading.slice(2));
});

test("shows separately readable versions of the sentence and ignores composing Enter", async ({ page }) => {
  await seed(page);
  await shortcut(page);
  await button(page, "改写").click();
  await input(page).fill("压缩为一段");
  await input(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await input(page).press("Shift+Enter");
  await expect(input(page)).toHaveValue("压缩为一段\n");
  await input(page).press("Enter");
  await expect(panel(page)).toContainText("正在回答");
  await finish(page, "涨潮时礁石没入水中。");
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
  await page.getByRole("menuitem", { name: /询问选中内容/ }).click();
  await expect(input(page)).toBeFocused();
  await send(page, "给出更好的写法");
  await finish(page, "潮水漫过礁石。");
  await expect(button(page, "替换选区")).toBeVisible();
  await button(page, "大纲").click();
  await button(page, "编辑模式").click();
  await railButton(page).click();
  await expect(button(page, "改写")).toHaveCount(0);
  await expect(button(page, "替换选区")).toHaveCount(0);
  await expect(button(page, "复制")).toBeVisible();
  await expect(button(page, "返回编辑")).toBeVisible();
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
  await page.getByRole("menuitem", { name: /询问选中内容/ }).click();
  await expect(input(page)).toHaveValue("分析这段话");
  await input(page).press("Enter");
  await expect(panel(page)).toContainText("正在回答");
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
  await expect(panel(page)).toContainText("正在回答");
  expect((await page.evaluate(() => window.chatCalls[0])).prompt).toContain("draft_from_other");
  await finish(page,"两篇笔记都提到海岸。");
  await send(page, "继续");
  expect((await page.evaluate(() => window.chatCalls[1])).prompt).not.toContain("draft_from_other");
  await button(page, "停止生成").click();
  await expect(panel(page)).toContainText("已停止");
});

test("pins model labels to turns, stores choices per agent and resolves the new model's own levels", async ({ page }) => {
  await seed(page);
  await choose(page, "Codex");
  expect(await page.evaluate(() => window.modelCalls)).toEqual([]);
  await railButton(page).click();
  await expect(modelPicker(page)).toContainText("Alpha");
  await expect(modelPicker(page)).toContainText("Medium");
  await modelPicker(page).click();
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Medium");
  await effortSlider(page).press("ArrowRight");
  await expect(modelPicker(page)).toContainText("High");
  await send(page, "分析段落");
  await openModels(page);
  await page.getByRole("option", { name: "Beta" }).click();
  await expect(modelPicker(page)).toContainText("Low");
  await finish(page, "这是一份观测记录。");
  await expect(panel(page).locator(".assistant-byline")).toContainText("Alpha");
  await expect(panel(page)).not.toContainText("Codex");
  await send(page, "简短一点");
  await finish(page, "记录。", 1);
  await expect(panel(page).locator(".assistant-byline").last()).toContainText("Beta");
  const calls = await page.evaluate(() => window.chatCalls);
  expect(calls[0]).toMatchObject({ provider:"codex", model:"alpha", effort:"high" });
  expect(calls[1]).toMatchObject({ provider:"codex", model:"beta", effort:"low" });
  await choose(page, "Kimi Code");
  await expect(modelPicker(page)).toContainText("K2");
  await openModels(page);
  await page.getByRole("option", { name: "K3", exact: true }).click();
  await expect(modelPicker(page)).toContainText("Max");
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
  await finish(page, "示例提纲");
  await expect(panel(page)).toContainText("示例提纲");
  await expect(panel(page).getByRole("button", {name:"改写"})).toHaveCount(0);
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
        id: "one", name: "A model with a long title and context window", defaultEffort: "xhigh",
        efforts: ["low","medium","high","xhigh","max","ultra"].map(id => ({ id, name: "本地化名称" })),
      }],
    });
  });
  await railButton(page).click();
  const resize = page.getByRole("slider", { name:"调整助手宽度" });
  for (let i=0; i<5; i++) await resize.press("ArrowRight");
  await expect(panel(page)).toHaveCSS("width","288px");
  await expect(modelPicker(page)).toContainText("XHigh");
  const label = modelPicker(page).locator(".assistant-chip-effort");
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await modelPicker(page).click();
  const slider = effortSlider(page);
  await expect(slider).toHaveAttribute("aria-valuetext", "XHigh");
  await expect(slider).toHaveAttribute("max", "5");
  await slider.press("Home");
  for (const name of ["Low", "Medium", "High", "XHigh", "Max", "Ultra"]) {
    await expect(slider).toHaveAttribute("aria-valuetext", name);
    await expect(label).toHaveText(name);
    expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (name !== "Ultra") await slider.press("ArrowRight");
  }
  await button(page, "恢复默认思考程度").click();
  await expect(slider).toHaveAttribute("aria-valuetext", "XHigh");
  await page.keyboard.press("Escape");
  await send(page, "测试档位");
  expect(await page.evaluate(() => window.chatCalls[0].effort)).toBe("xhigh");
});

test("one chip opens the effort card, supports real dragging, nested model selection and reset", async ({ page }) => {
  await seed(page);
  await railButton(page).click();
  const chip = modelPicker(page);
  await expect(chip).toContainText("Alpha");
  await expect(panel(page).locator(".assistant-model-controls > button")).toHaveCount(1);
  await input(page).fill("保留我的问题");
  await chip.click();
  const slider = effortSlider(page);
  await expect(slider).toBeFocused();
  await expect(slider).toHaveAttribute("aria-valuetext", "Medium");
  await expect(page.getByRole("listbox", { name: "模型" })).toHaveCount(0);
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 5, y, {steps: 7});
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuetext", "High");
  await expect(chip).toContainText("High");
  await slider.click({position:{x:8, y:box.height/2}});
  await expect(chip).toContainText("Low");
  await button(page, "恢复默认思考程度").click();
  await expect(chip).toContainText("Medium");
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
  await expect(slider).toHaveAttribute("aria-valuetext", "Low");
  await slider.press("End");
  await expect(chip).toContainText("Medium");
  await panel(page).locator(".assistant-start h3").click();
  await expect(slider).toHaveCount(0);
  await expect(input(page)).toHaveValue("保留我的问题");
  expect(await page.evaluate(() => window.chatCalls)).toHaveLength(0);
  await input(page).press("Enter");
  await expect(panel(page)).toContainText("正在回答");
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
  await expect(effortSlider(page)).toHaveAttribute("aria-valuetext", "Medium");
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await thumb.boundingBox())!.x - knob.x)).toBeLessThan(1);
});
