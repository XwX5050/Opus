import { expect, test, type Locator, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const file = "/notes/A.md";
const other = "/notes/B.md";
const opening = "潮汐观察 🌊";
const repeated = "涨潮时，海水淹没了礁石。";
const passage = "上午开始记录水位。";
const source = [
  opening, "", "东岸观测点", repeated, "东岸记录结束。", "",
  "西岸观测点", repeated, "西岸记录结束。", "", "观察笔记", passage, "备注。",
].join("\n");
const otherText = "另一份笔记的正文。";
const initial = { recent: [], workspacePath: "/notes", openPaths: [file, other], activePath: file };
const editor = (page: Page) => page.locator(".markdown-editor .cm-content");
const line = (page: Page, text: string) => editor(page).getByText(text, { exact: true });
const sidebar = (page: Page) => page.getByRole("complementary", { name: "侧栏", exact: true });
const bookmark = (page: Page, name: string) =>
  sidebar(page).getByRole("region", { name: "书签" }).getByRole("button", { name, exact: true });
const selected = (page: Page) => page.evaluate(() => document.getSelection()?.toString());
const savedSession = (page: Page) => page.evaluate(() => window.__E2E_PORT__!.session);

async function seed(page: Page, session: NonNullable<E2eFixtureSpec["session"]> = initial) {
  const fixture: E2eFixtureSpec = {
    files: [{ path: file, text: source }, { path: other, text: otherText }],
    workspace: session.workspacePath ? { path: "/notes", title: "notes" } : null,
    session,
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  await expect(editor(page)).toContainText(session.activePath === file ? opening : otherText);
}

async function showBookmarks(page: Page) {
  await sidebar(page).getByRole("button", { name: "书签", exact: true }).click();
}

async function selectLine(page: Page, target: Locator, text: string) {
  await target.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await expect.poll(() => selected(page)).toBe(text);
}

async function toggleBookmark(page: Page, target: Locator, label: string) {
  await target.click({ button: "right", position: { x: 28, y: 10 } });
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const action = menu.getByRole("menuitem", { name: /书签/ });
  await expect(action).toHaveCount(1);
  await expect(action).toHaveAccessibleName(label);
  const selectionActions = menu.getByRole("menuitem", { name: /^(剪切|复制|Ask Opus)/ });
  await expect(selectionActions).toHaveCount(label.includes("所选内容") ? 3 : 0);
  await expect(menu.getByRole("menuitem", { name: /重做|阅读|演示/ })).toHaveCount(0);
  await expect(menu).toHaveCSS("width", "164px");
  await action.click();
  await expect(menu).toHaveCount(0);
}

async function savePassage(page: Page) {
  const target = line(page, passage);
  await selectLine(page, target, passage);
  await toggleBookmark(page, target, "添加书签（所选内容）");
  await showBookmarks(page);
  const link = bookmark(page, passage + "，A.md，第 12 行");
  await expect(link).toBeVisible();
  return link;
}

test("offers one bookmark command and keeps the note and both identical passages independent", async ({ page }) => {
  await seed(page);
  const start = line(page, opening);
  await start.click();
  await toggleBookmark(page, start, "添加书签");
  const copies = line(page, repeated);
  for (const target of [copies.first(), copies.last()]) {
    await selectLine(page, target, repeated);
    await toggleBookmark(page, target, "添加书签（所选内容）");
  }
  const anchor = (from: number, lineNumber: number) =>
    ({ from, to: from + repeated.length, line: lineNumber, head: repeated });
  await expect.poll(() => savedSession(page)).toMatchObject({
    bookmarks: [
      { kind: "file", value: file },
      { kind: "passage", value: file, anchor: anchor(source.indexOf(repeated), 4) },
      { kind: "passage", value: file, anchor: anchor(source.lastIndexOf(repeated), 8) },
    ],
  });

  await showBookmarks(page);
  const whole = bookmark(page, "A.md");
  const first = bookmark(page, repeated + "，A.md，第 4 行");
  const second = bookmark(page, repeated + "，A.md，第 8 行");
  await expect(whole).toBeVisible();
  for (const [link, target] of [[first, copies.first()], [second, copies.last()]]) {
    await link.click();
    await expect.poll(() => selected(page)).toBe(repeated);
    await expect.poll(() => target.evaluate(el => el.contains(document.getSelection()?.anchorNode ?? null))).toBe(true);
  }

  await toggleBookmark(page, copies.last(), "移除书签（所选内容）");
  await expect(second).toHaveCount(0);
  await expect(first).toBeVisible();
  await expect(whole).toBeVisible();
  await start.click();
  await toggleBookmark(page, start, "移除书签");
  await expect(whole).toHaveCount(0);
  await expect(first).toBeVisible();
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("restores a renamed passage and opens its closed note from another tab", async ({ page, context }) => {
  await seed(page);
  const link = await savePassage(page);
  await link.press("F2");
  const name = sidebar(page).getByRole("textbox", { name: "书签名称" });
  await name.fill("观测时间");
  await name.press("Enter");
  await page.getByRole("button", { name: "关闭 A.md" }).click();
  await expect.poll(() => savedSession(page)).toMatchObject({
    activePath: other, openPaths: [other],
    bookmarks: [{ kind: "passage", value: file, title: "观测时间", anchor: { head: passage, line: 12 } }],
  });
  const session = await savedSession(page);
  const restored = await context.newPage();
  await seed(restored, session!);
  await showBookmarks(restored);
  await bookmark(restored, "观测时间，A.md，第 12 行").click();
  await expect(restored.getByRole("tab", { selected: true })).toHaveAccessibleName("A.md");
  await expect.poll(() => selected(restored)).toBe(passage);
  await expect(restored.locator(".tab-dirty")).toHaveCount(0);
  expect(await restored.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});

test("finds shifted text in another tab without saving or discarding the edit", async ({ page }) => {
  await seed(page);
  const link = await savePassage(page);
  await line(page, passage).click();
  await page.keyboard.press("Home");
  const prefix = "现场补记 🌱 ";
  await page.keyboard.insertText(prefix);
  await expect(line(page, prefix + passage)).toBeVisible();
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  await page.getByRole("tab", { name: "B.md" }).click();
  await expect(editor(page)).toContainText(otherText);
  await link.click();
  await expect.poll(() => selected(page)).toBe(passage);
  await expect(line(page, prefix + passage)).toBeVisible();
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName("A.md 未保存");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});

test("refreshes a shifted line number without adding an undo step in the open editor", async ({ page }) => {
  await seed(page);
  const link = await savePassage(page);
  await line(page, passage).click();
  await page.keyboard.press("Home");
  await page.keyboard.insertText("补充记录\n");
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  await link.click();
  await expect.poll(() => selected(page)).toBe(passage);
  const moved = bookmark(page, passage + "，A.md，第 13 行");
  await expect(moved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).not.toContainText("补充记录");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  await moved.click();
  await expect.poll(() => selected(page)).toBe(passage);
  await expect(link).toBeVisible();
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});

test("warns instead of selecting different text at the original offset", async ({ page }) => {
  await seed(page);
  const link = await savePassage(page);
  await selectLine(page, line(page, passage), passage);
  const replacement = "下午继续测量水深。";
  await page.keyboard.insertText(replacement);
  await expect(line(page, replacement)).toBeVisible();
  await link.click();
  await expect(page.getByRole("alert")).toContainText("原文已变化，无法确定书签位置");
  expect(await selected(page)).toBe("");
  await expect(line(page, replacement)).toBeVisible();
  await expect(link).toBeVisible();
  await expect(page.locator(".tab-dirty")).toHaveCount(1);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});

test("locates a standalone note passage in reading mode without unlocking the editor", async ({ page }) => {
  await seed(page, { ...initial, workspacePath: null });
  const target = line(page, passage);
  const excerpt = "上午开始";
  await target.click();
  await page.keyboard.press("Home");
  for (let i = 0; i < excerpt.length; i++) await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => selected(page)).toBe(excerpt);
  await toggleBookmark(page, target, "添加书签（所选内容）");
  await showBookmarks(page);
  await line(page, opening).click();
  await page.getByRole("button", { name: "编辑模式", exact: true }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await bookmark(page, excerpt + "，A.md，第 12 行").click();
  await expect.poll(() => selected(page)).toBe(excerpt);
  await expect(editor(page)).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("saves an untitled note before creating its first passage bookmark", async ({ page }) => {
  const saved = "/notes/新文档.md";
  const fixture: E2eFixtureSpec = { files: [], savePath: saved };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await editor(page).focus();
  await page.keyboard.insertText(passage);
  await page.keyboard.press("ControlOrMeta+a");
  await toggleBookmark(page, line(page, passage), "添加书签（所选内容）");
  await expect(page.getByRole("tab", { name: "新文档.md", exact: true })).toBeVisible();
  await expect.poll(() => savedSession(page)).toMatchObject({
    bookmarks: [{ value: saved, root: null, kind: "passage", anchor: { head: passage } }],
  });
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.map(write => write.text))).toEqual([passage]);
});

test("a cancelled first save never leaves a pathless bookmark", async ({ page }) => {
  const fixture: E2eFixtureSpec = { files: [], savePath: null };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await editor(page).focus();
  await page.keyboard.insertText(passage);
  await toggleBookmark(page, line(page, passage), "添加书签");
  await showBookmarks(page);
  await expect(sidebar(page).locator(".bookmark-link")).toHaveCount(0);
  await expect(editor(page)).toContainText(passage);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});

test("a bookmark in an editable table restores exactly the selected part of its cell", async ({ page }) => {
  const doc = ["Intro", "", "| 字段 | 说明 |", "| --- | --- |", "| 核对报告 | 其他内容 |", "", "Tail"].join("\n");
  const fixture: E2eFixtureSpec = {
    files: [{ path: file, text: doc }],
    session: { recent: [], workspacePath: null, openPaths: [file], activePath: file },
  };
  await page.addInitScript(data => { window.__E2E_FIXTURE__ = data; }, fixture);
  await page.goto("/");
  const cell = editor(page).locator(".md-table td").first();
  await cell.click();
  await cell.evaluate(element => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 1);
    range.setEnd(element.firstChild!, 4);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
  });
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加书签（所选内容）" }).click();
  await line(page, "Tail").click();
  await showBookmarks(page);
  await bookmark(page, "对报告，A.md，第 5 行").click();
  await expect.poll(() => selected(page)).toBe("对报告");
  await expect(cell).toBeFocused();
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toHaveLength(0);
});
