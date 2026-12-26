import { expect, test } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

test("keeps compact titlebar icons aligned and tabs flush with the header bottom", async ({
  page,
}) => {
  const fixture: E2eFixtureSpec = {
    files: [{ path: "/docs/aligned.md", text: "# Aligned\n" }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      recent: [],
      openPaths: ["/docs/aligned.md"],
      activePath: "/docs/aligned.md",
      workspacePath: "/docs",
    },
  };
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
  await expect(page.locator(".app-header")).toHaveCSS("transform", "none");

  const metrics = await page.evaluate(() => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    const leftButton = document.querySelector(".app-header .sidebar-toggle")!;
    const rightButton = document.querySelector(".right-sidebar-toggle")!;
    const leftButtonRect = leftButton.getBoundingClientRect();
    const rightButtonRect = rightButton.getBoundingClientRect();
    const leftIcon = leftButton.querySelector("svg")!.getBoundingClientRect();
    const rightIcon = rightButton.querySelector("svg")!.getBoundingClientRect();
    const title = document.querySelector(".app-title")!.getBoundingClientRect();
    const tab = document.querySelector(".tab-item")!.getBoundingClientRect();
    const center = (rect: DOMRect) => rect.top + rect.height / 2;
    return {
      headerCenter: center(header),
      headerBottom: header.bottom,
      leftIconCenter: center(leftIcon),
      rightIconCenter: center(rightIcon),
      leftIconHeight: leftIcon.height,
      rightIconHeight: rightIcon.height,
      leftButtonHeight: leftButtonRect.height,
      rightButtonHeight: rightButtonRect.height,
      titleCenter: center(title),
      tabBottom: tab.bottom,
      activityIconHeights: Array.from(
        document.querySelectorAll(".activity-rail-button svg"),
        (icon) => icon.getBoundingClientRect().height,
      ),
      railShadow: getComputedStyle(document.querySelector(".activity-rail")!).boxShadow,
    };
  });

  expect(metrics.leftIconHeight).toBe(16);
  expect(metrics.rightIconHeight).toBe(16);
  expect(metrics.leftButtonHeight).toBe(32);
  expect(metrics.rightButtonHeight).toBe(32);
  expect(metrics.activityIconHeights).toEqual([18, 18]);
  await expect(page.locator(".sidebar-settings svg")).toHaveCSS("height", "16px");
  expect(metrics.railShadow).toBe("none");
  for (const center of [
    metrics.leftIconCenter,
    metrics.rightIconCenter,
    metrics.titleCenter,
  ]) {
    expect(Math.abs(center - metrics.headerCenter)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(metrics.tabBottom - metrics.headerBottom)).toBeLessThanOrEqual(1);
});


test("keeps the rail and open sidebar on one seamless surface in both themes", async ({
  page,
}) => {
  const fixture: E2eFixtureSpec = {
    files: [{ path: "/docs/aligned.md", text: "# Aligned\n" }],
    workspace: { path: "/docs", title: "docs" },
    session: {
      recent: [],
      openPaths: ["/docs/aligned.md"],
      activePath: "/docs/aligned.md",
      workspacePath: "/docs",
    },
  };
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
  await expect(page.locator(".app-header")).toHaveCSS("transform", "none");
  const quickSwitch = page.getByRole("navigation", { name: "活动栏" })
    .getByRole("button", { name: "打开快速切换" });
  const rightButton = page.locator(".right-sidebar-toggle");
  const rail = page.locator(".activity-rail");

  const expectFlatIconHovers = async () => {
    await quickSwitch.hover();
    await expect(quickSwitch).toHaveCSS("box-shadow", "none");
    await rightButton.hover();
    await expect(rightButton).toHaveCSS("box-shadow", "none");
  };

  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await expect(quickSwitch).toHaveCSS("width", "32px");
  await expect(quickSwitch).toHaveCSS("height", "32px");
  await expect(quickSwitch).toHaveCSS("border-radius", "8px");
  await expect(rail.locator(".activity-rail-top")).toHaveCSS("row-gap", "8px");
  await quickSwitch.hover();
  await expect.poll(() => quickSwitch.evaluate((button) => {
    const tip = getComputedStyle(button, "::after");
    return tip.visibility === "visible" && tip.opacity === "1" ? tip.content : "";
  })).toContain("打开快速切换");
  await expectFlatIconHovers();

  const expectSeamlessRail = async () => {
    const railColor = await rail.evaluate(element => getComputedStyle(element).backgroundColor);
    await expect(page.locator("#app-sidebar")).toHaveCSS("background-color", railColor);
    await expect(rail).toHaveCSS("box-shadow", "none");
    await expect(rail).toHaveCSS("border-right-width", "0px");
    await expect(rail).toHaveCSS("border-left-width", "0px");
    await expect(page.locator("#app-sidebar")).toHaveCSS("border-left-width", "0px");
    expect(await rail.evaluate(element => getComputedStyle(element, "::after").content)).toBe("none");
  };
  await expectSeamlessRail();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expectFlatIconHovers();
  await expectSeamlessRail();
  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(rail).toHaveAttribute("data-sidebar-collapsed", "true");
  expect(await rail.evaluate((element) => getComputedStyle(element, "::after").content)).toBe("none");
});

test("aligns the stacked sidebar views with the quick switcher and preserves the search query", async ({ page }) => {
  const fixture: E2eFixtureSpec = {
    files: [{ path: "/notes/doc.md", text: "The tide turns" }],
    workspace: { path: "/notes", title: "notes" },
    session: { openPaths: ["/notes/doc.md"], activePath: "/notes/doc.md", workspacePath: "/notes", recent: [] },
  };
  await page.addInitScript((spec) => { window.__E2E_FIXTURE__ = spec; }, fixture);
  await page.goto("/");
  const quickSwitch = page.getByRole("navigation", { name: "活动栏" })
    .getByRole("button", { name: "打开快速切换" });
  const sidebar = page.getByRole("complementary", { name: "侧栏", exact: true });
  const views = sidebar.getByRole("group", { name: "侧栏视图" });
  const files = views.getByRole("button", { name: "文件列表" });
  const search = views.getByRole("button", { name: "搜索" });
  const bookmarks = views.getByRole("button", { name: "书签" });
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveAttribute("aria-pressed", "false");
  await expect(bookmarks).toHaveAttribute("aria-pressed", "false");
  await expect(sidebar.getByText("资源管理器", { exact: true })).toHaveCount(0);
  const center = (box: { y: number; height: number }) => box.y + box.height / 2;
  const quickBox = (await quickSwitch.boundingBox())!;
  const fileBox = (await files.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  const bookmarkBox = (await bookmarks.boundingBox())!;
  expect(quickBox.x + quickBox.width / 2).toBe(22);
  expect(Math.abs(center(quickBox) - center(fileBox))).toBeLessThanOrEqual(1);
  expect(searchBox.x).toBe(fileBox.x);
  expect(bookmarkBox.x).toBe(fileBox.x);
  expect(searchBox.y).toBeGreaterThanOrEqual(fileBox.y + fileBox.height);
  expect(bookmarkBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
  await expect(page.locator(".file-tree-row").first()).toHaveCSS("padding-left", "12px");
  await search.click();
  const input = sidebar.getByRole("combobox", { name: "工作区全文搜索" });
  await expect(input).toBeFocused();
  await input.fill("tide");
  await expect(page.locator(".workspace-search-prefix")).toHaveCSS("white-space", "pre");
  expect(await files.boundingBox()).toEqual(fileBox);
  expect(await search.boundingBox()).toEqual(searchBox);
  expect(await bookmarks.boundingBox()).toEqual(bookmarkBox);
  await page.getByRole("button", { name: "收起侧栏" }).click();
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "展开侧栏" }).click();
  await expect(files).toHaveAttribute("aria-pressed", "true");
  await expect(input).toBeHidden();
  await search.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("tide");
});
