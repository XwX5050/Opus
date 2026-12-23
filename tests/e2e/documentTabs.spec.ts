import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const longName = "操作系统课程设计实验报告终稿.md";
const englishName = "Meeting minutes - December 2026.markdown";

async function openTabs(page: Page, names: string[], active = 0) {
  const openPaths = names.map(name => `/docs/${name}`);
  const fixture: E2eFixtureSpec = {
    files: openPaths.map(path => ({ path, text: "Document" })),
    session: { recent: [], openPaths, activePath: openPaths[active], workspacePath: null },
  };
  await page.addInitScript(spec => { window.__E2E_FIXTURE__ = spec; }, fixture);
  await page.goto("/");
  await expect(page.getByRole("tab")).toHaveCount(names.length);
  await expect(page.locator(".app-header")).toHaveCSS("transform", "none");
}

test("keeps document tabs equal in width and shows full clipped names only on hover", async ({ page }) => {
  await openTabs(page, ["a.md", longName, englishName]);
  const items = page.locator(".tab-item");
  const short = page.getByRole("tab", { name: "a.md", exact: true });
  const long = page.getByRole("tab", { name: longName });
  const english = page.getByRole("tab", { name: englishName });
  const tooltip = page.getByRole("tooltip");
  const widths = () => items.evaluateAll(nodes => nodes.map(node => node.clientWidth));
  const [width] = await widths();
  expect(await widths()).toEqual([width, width, width]);
  await expect(short).toHaveText("a.md");
  await expect(long).toHaveText(/^操作.+….*终稿\.md$/);
  await expect(english).toHaveText(/^Me.+….*26\.markdown$/);
  await expect(tooltip).toHaveCount(0);

  await long.hover();
  await expect(tooltip).toHaveText(longName);
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await expect(short).toHaveAttribute("aria-selected", "true");
  await short.hover();
  await expect(tooltip).toHaveCount(0);

  await long.click();
  await expect(long).toHaveAttribute("aria-selected", "true");
  await page.locator(".cm-content").click();
  await page.keyboard.type("x");
  await expect(long).toHaveAccessibleName(`${longName} 未保存`);
  await expect(long.locator(".tab-dirty")).toBeVisible();
  await expect(long.locator(".tab-title")).toHaveText(/^操作.*….*稿\.md$/);
  expect(await widths()).toEqual([width, width, width]);
  for (const title of await page.locator(".tab-title").all()) {
    expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test("scrolls fixed-width tabs into view and keeps the full name inside a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 600 });
  const lastName = `Notes-${"revision-".repeat(20)}2026.md`;
  await openTabs(page, ["a.md", "b.md", "c.md", longName, lastName]);
  const first = page.getByRole("tab", { name: "a.md", exact: true });
  const last = page.getByRole("tab", { name: lastName });
  await first.press("End");
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText(lastName);
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await last.press("Home");
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
});

test("restores the last tab with room for close and create before the pointer enters", async ({ page }) => {
  await openTabs(page, ["a.md", "b.md", "c.md", englishName, longName], 4);
  const last = page.getByRole("tab", { name: longName });
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".tab-item").last()).toBeInViewport({ ratio: 1 });
  await last.hover();
  await expect(page.getByRole("tooltip")).toHaveText(longName);
  await expect(page.getByRole("button", { name: `关闭 ${longName}` })).toBeInViewport({ ratio: 1 });
  const create = page.locator(".tab-create");
  await expect(create).toBeInViewport({ ratio: 1 });
  await create.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.setViewportSize({ width: 960, height: 600 });
  await expect(page.locator(".tab-item").last()).toBeInViewport({ ratio: 1 });
  await expect(last).toHaveAttribute("aria-selected", "true");
});
