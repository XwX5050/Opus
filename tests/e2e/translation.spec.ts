import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

/**
 * Browser-shell E2E flows for the document translation feature.
 *
 * Seeding mirrors tests/e2e/notepad.spec.ts: a JSON fixture is installed on
 * window.__E2E_FIXTURE__ before the app loads; the app (VITE_E2E=1) builds a
 * MemoryDocumentPort from it and publishes it as window.__E2E_PORT__. The
 * memory port's pseudo-translation renders ASCII letters as full-width (no
 * marker characters, Markdown structure untouched) and counts new (uncached)
 * translateSegments calls on translationCallCount, so the spec can verify
 * both the render contract and the "no API calls on re-show" guarantee
 * without a provider.
 *
 * The toolbar button's aria-label contract is fixed: 翻译文档 → 取消翻译
 * (while translating) → 显示原文 (translation shown) → 显示译文 (original
 * shown again).
 *
 * The fixture shape and the window.__E2E_FIXTURE__ / __E2E_PORT__ types come
 * from the shell itself (src/app/e2e.ts) via a type-only import: erased at
 * runtime, the fixture still travels as JSON through addInitScript.
 */

/** Installs the fixture before page scripts run, then loads the shell. */
const seed = async (page: Page, fixture: E2eFixtureSpec) => {
  await page.addInitScript((spec) => {
    window.__E2E_FIXTURE__ = spec;
  }, fixture);
  await page.goto("/");
};

/** Session with the translation provider preconfigured (no key in it). */
const sessionWithTranslation = (
  ...paths: string[]
): NonNullable<E2eFixtureSpec["session"]> => ({
  recent: [],
  openPaths: paths,
  activePath: paths.at(-1) ?? null,
  workspacePath: null,
  translationSettings: {
    endpoint: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    targetLanguage: "中文",
    concurrency: 10,
  },
});

/**
 * Stores the provider key the way the settings dialog does: through the port,
 * under the slot the configured endpoint+model address ("custom" here — the
 * fixture's provider matches no preset). The key lives in the credential
 * store only; a session can no longer carry one.
 */
const seedTranslationKey = async (page: Page, slot = "custom") => {
  await page.waitForFunction(() => window.__E2E_PORT__ !== undefined);
  await page.evaluate(
    ([keySlot]) => window.__E2E_PORT__?.storeTranslationKey(keySlot, "test-key"),
    [slot],
  );
};

const editorHost = (page: Page) => page.locator(".markdown-editor");
const editorContent = (page: Page) => page.locator(".cm-content");

const translationCallCount = (page: Page) =>
  page.evaluate(() => window.__E2E_PORT__?.translationCallCount ?? -1);

const selectionPopup = (page: Page) => page.getByRole("dialog", { name: "选区翻译" });

async function openPassageMenu(page: Page, phrase: string) {
  const point = await editorContent(page).evaluate((root, value) => {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      const start = node.textContent?.indexOf(value) ?? -1;
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + value.length);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: (rect.top + rect.bottom) / 2 };
    }
    throw new Error("Visible text missing");
  }, phrase);
  await page.mouse.move(point.left + 1, point.y);
  await page.mouse.down();
  await page.mouse.move(point.right - 1, point.y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe(phrase);
  await page.mouse.click((point.left + point.right) / 2, point.y, { button: "right" });
  await expect(page.getByRole("menuitem", { name: "翻译文档", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "翻译所选内容", exact: true }).click();
  await expect(selectionPopup(page)).toBeVisible();
}

for (const mode of ["editing", "reading"] as const) {
  test("shows only the selected translation in a glass popup in " + mode, async ({ page }) => {
    const path = "/docs/field.md";
    const phrase = "the sea breeze";
    const source = "Secret note before " + phrase + " and private text after.";
    await seed(page, {
      files: [{ path, text: source }],
      session: { ...sessionWithTranslation(path), theme: mode === "editing" ? "light" : "dark" },
    });
    await seedTranslationKey(page);
    await expect(editorContent(page)).toContainText(source);
    if (mode === "reading") await page.getByRole("button", { name: "编辑模式" }).click();
    await page.evaluate(expected => {
      const port = window.__E2E_PORT__!;
      const translate = port.translateSegments.bind(port);
      port.translateSegments = async (settings, texts, options) => {
        await translate(settings, texts, options);
        if (texts.length !== 1 || texts[0] !== expected) throw new Error("HTTP 403");
        return ["**海风**轻拂"];
      };
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => { document.body.dataset.copied = value; },
      } });
    }, phrase);
    await openPassageMenu(page, phrase);
    const popup = selectionPopup(page);
    await expect(popup.locator(".cm-live-preview-strong")).toHaveText("海风");
    await expect(popup).toContainText("轻拂");
    await expect(popup).not.toContainText("Secret");
    await expect(popup).toHaveCSS("border-radius", "22px");
    await expect(popup).toHaveCSS("outline-style", "none");
    const blur = await popup.evaluate(el => {
      const css = getComputedStyle(el);
      return css.getPropertyValue("backdrop-filter") || css.getPropertyValue("-webkit-backdrop-filter");
    });
    expect(blur).toContain("blur(");
    await expect(editorContent(page)).toHaveText(source);
    await expect(editorHost(page)).toHaveAttribute("data-view-mode", mode);
    await expect(page.locator(".translation-veil, .translation-banner")).toHaveCount(0);
    await popup.getByRole("button", { name: "复制译文" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", "**海风**轻拂");
    if (mode === "editing") await page.keyboard.press("Escape");
    else await page.mouse.click(600, 610);
    await expect(popup).toHaveCount(0);
    await expect(page.locator(".tab-dirty")).toHaveCount(0);
    expect(await page.evaluate(() => window.__E2E_PORT__!.writes)).toEqual([]);
    expect(await translationCallCount(page)).toBe(1);
    await page.getByRole("button", { name: "更多文档操作" }).click();
    await expect(page.getByRole("menuitem", { name: "翻译文档" })).toBeEnabled();
  });
}

test("sends only a rendered table label, with no link destination or previous selection", async ({ page }) => {
  // Use the final cell coordinates throughout the pointer drag.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const path = "/docs/table.md";
  const text = "Other text.\n\n| Place | Note |\n| --- | --- |\n| [Wind atlas](private.md) | Secret |";
  await seed(page, { files: [{ path, text }], session: sessionWithTranslation(path) });
  await seedTranslationKey(page);
  await page.getByRole("button", { name: "编辑模式" }).click();
  await expect(editorContent(page).locator(".md-table td").first()).toHaveText("Wind atlas");
  await page.evaluate(() => {
    window.__E2E_PORT__!.translateSegments = async (_, texts) =>
      texts.length === 1 && texts[0] === "Wind atlas" ? ["风向图"] : ["范围错误"];
  });
  await openPassageMenu(page, "Wind atlas");
  await expect(selectionPopup(page)).toContainText("风向图");
  await selectionPopup(page).getByRole("button", { name: "关闭选区翻译" }).click();
  await expect(selectionPopup(page)).toHaveCount(0);
  await expect(editorContent(page).locator(".md-table td").first()).toHaveText("Wind atlas");
});

test("closing a pending selection popup cancels its request and a late answer cannot reopen it", async ({ page }) => {
  const path = "/docs/pending.md";
  await seed(page, { files: [{ path, text: "Before short phrase after." }], session: sessionWithTranslation(path) });
  await seedTranslationKey(page);
  await page.evaluate(() => {
    window.__E2E_PORT__!.translateSegments = async (_settings, _texts, options) => {
      document.body.dataset.run = "running";
      return new Promise<string[]>(resolve => options?.signal?.addEventListener("abort", () => {
        document.body.dataset.run = "cancelled";
        resolve(["迟到的译文"]);
      }, { once: true }));
    };
  });
  await expect(editorContent(page)).toContainText("short phrase");
  await openPassageMenu(page, "short phrase");
  await expect(page.locator("body")).toHaveAttribute("data-run", "running");
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).toHaveAttribute("data-run", "cancelled");
  await expect(selectionPopup(page)).toHaveCount(0);
  await expect(editorContent(page)).toHaveText("Before short phrase after.");
});

test("keeps a cached document translation independent of a selection popup", async ({ page }) => {
  const path = "/docs/both.md";
  const text = "Before short phrase after.";
  await seed(page, { files: [{ path, text }], session: sessionWithTranslation(path) });
  await seedTranslationKey(page);
  const more = page.getByRole("button", { name: "更多文档操作" });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await more.click();
  await item("翻译文档").click();
  await expect(editorContent(page)).toContainText("Ｂｅｆｏｒｅ");
  await more.click();
  await item("显示原文").click();
  await expect(editorContent(page)).toHaveText(text);
  await openPassageMenu(page, "short phrase");
  await expect(selectionPopup(page)).toContainText("ｓｈｏｒｔ ｐｈｒａｓｅ");
  await expect(editorContent(page)).toHaveText(text);
  await page.keyboard.press("Escape");
  await more.click();
  await item("显示译文").click();
  await expect(editorContent(page)).toHaveText("Ｂｅｆｏｒｅ ｓｈｏｒｔ ｐｈｒａｓｅ ａｆｔｅｒ.");
  expect(await translationCallCount(page)).toBe(2);
});

test("retries just the passage and keeps a long selection popup inside a small viewport", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 430 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const path = "/docs/long-passage.md";
  const text = "Some context.\n\n".repeat(4) + "An evening walk near the coast.";
  await seed(page, {
    files: [{ path, text }],
    session: {
      ...sessionWithTranslation(path),
      translationSettings: { endpoint: "http://localhost:8080/v1", model: "test", targetLanguage: "中文", concurrency: 3 },
    },
  });
  await expect(editorContent(page)).toContainText("near the coast");
  await page.evaluate(() => {
    window.addEventListener("error", event => {
      if (event.message.includes("ResizeObserver")) document.body.dataset.resizeError = event.message;
    });
    let calls = 0;
    window.__E2E_PORT__!.translateSegments = async (_, texts) => {
      if (calls++ === 0 || texts.length !== 1 || texts[0] !== "near the coast") throw new Error("HTTP 401");
      return ["沿着海岸散步，听潮水拍打岩石。".repeat(50)];
    };
  });
  await openPassageMenu(page, "near the coast");
  const popup = selectionPopup(page);
  await expect(popup.getByRole("alert")).toContainText("翻译失败");
  await popup.getByRole("button", { name: "重试" }).click();
  await expect(popup).toContainText("沿着海岸");
  await expect(popup).toBeInViewport({ ratio: 1 });
  await expect(popup).toHaveCSS("animation-name", "none");
  const body = popup.locator(".selection-translation-body");
  expect(await body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 500, height: 325 });
  await expect(popup).toBeInViewport({ ratio: 1 });
  await expect(popup.getByRole("button", { name: "关闭选区翻译" })).toBeInViewport({ ratio: 1 });
  expect(await page.locator("body").getAttribute("data-resize-error")).toBeNull();
});

test("a missing translation key opens settings from the selection popup without a provider call", async ({ page }) => {
  const path = "/docs/no-key.md";
  await seed(page, { files: [{ path, text: "Before short phrase after." }], session: sessionWithTranslation(path) });
  await expect(editorContent(page)).toContainText("short phrase");
  await openPassageMenu(page, "short phrase");
  const popup = selectionPopup(page);
  await expect(popup).toContainText("请先在设置中配置翻译 API");
  await popup.getByRole("button", { name: "打开设置" }).click();
  await expect(popup).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  expect(await translationCallCount(page)).toBe(0);
});

test("translates from the editor menu without losing rendered Markdown or the original note", async ({ page }) => {
  const path = "/docs/tide.md";
  const text = [
    "## Tide", "", "**Note**Observe the water.", "", "> Read the [guide](https://example.org/Guide).", "",
    "| Phase | Level |", "| :--- | ---: |", "| High | 4 |",
  ].join("\n");
  await seed(page, { files: [{ path, text }], session: sessionWithTranslation(path) });
  await seedTranslationKey(page);
  const content = editorContent(page);
  await expect(content).toContainText("Observe the water.");
  await page.evaluate(() => {
    // Emulate a provider that trims whitespace and localizes punctuation.
    window.__E2E_PORT__!.translateSegments = async (_settings, texts) => texts.map(part =>
      part.trim().replaceAll("## ", "##").replaceAll("** ", "**").replaceAll("|", "｜")
        .replace("Tide", "潮汐").replace("Note", "注意：").replace("Observe the water.", "观察水位。")
        .replace("Read the", "阅读").replace("guide", "指南").replace("Phase", "阶段")
        .replace("Level", "水位").replace("High", "高潮"),
    );
  });
  const rightClick = () => content.click({ button: "right", position: { x: 20, y: 10 } });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await rightClick();
  await item("翻译文档").click();
  await expect(content).toContainText("观察水位。");
  await expect(content.locator(".cm-live-preview-heading-2")).toContainText("潮汐");
  await expect(content.locator(".cm-live-preview-strong")).toHaveText("注意：");
  await expect(content.locator(".cm-block-card-quote .cm-live-preview-link")).toContainText("指南");
  await expect(content.locator(".md-table td").first()).toHaveText("高潮");
  await expect(content).not.toContainText("**");
  await expect(content).toHaveAttribute("contenteditable", "false");
  await rightClick();
  await expect(item("演示模式")).toHaveCount(0);
  await item("显示原文").click();
  await expect(content).toContainText("Observe the water.");
  await expect(content).toHaveAttribute("contenteditable", "true");
  await rightClick();
  await item("显示译文").click();
  await expect(content.locator(".md-table td").first()).toHaveText("高潮");
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
  await expect(page.locator(".tab-dirty")).toHaveCount(0);
});

test("shares translation state with the document menu while the right sidebar is closed", async ({ page }) => {
  const path = "/docs/notes.md";
  await seed(page, {
    files: [{ path, text: "Reading this note." }],
    session: sessionWithTranslation(path),
  });
  await seedTranslationKey(page);
  const more = page.getByRole("button", { name: "更多文档操作" });
  const menu = page.getByRole("menu");
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  await more.click();
  await item("翻译文档").click();
  await expect(menu).toHaveCount(0);
  await expect(editorContent(page)).toContainText("Ｒｅａｄｉｎｇ");
  await expect(page.getByRole("button", { name: "展开右侧栏" })).toBeVisible();
  await more.click();
  await item("显示原文").click();
  await expect(editorContent(page)).toHaveText("Reading this note.");
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await page.getByRole("button", { name: "显示译文", exact: true }).click();
  await more.click();
  await item("显示原文").click();
  await expect(page.getByRole("button", { name: "显示译文", exact: true })).toBeVisible();
  expect(await translationCallCount(page)).toBe(1);
});

test("previews the first streamed answer without rewriting the editor or committing after cancel", async ({ page }) => {
  await seed(page, {
    files: [{ path: "/docs/live.md", text: "The original sentence." }],
    session: sessionWithTranslation("/docs/live.md"),
  });
  await seedTranslationKey(page);
  await page.evaluate(() => {
    window.__E2E_PORT__!.translateSegments = async (_settings, _texts, options) => {
      options?.onPreview?.("第一段正在生成");
      return new Promise<string[]>((resolve) => {
        options?.signal?.addEventListener("abort", () => {
          options.onPreview?.("过期内容");
          resolve(["旧翻译"]);
        });
      });
    };
  });
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await page.getByRole("button", { name: "翻译文档", exact: true }).click();
  await expect(page.locator(".translation-banner")).toContainText("第一段正在生成");
  await expect(editorContent(page)).toContainText("The original sentence.");
  await page.locator(".translation-banner").getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".translation-banner")).toHaveCount(0);
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "true");
  await expect(editorContent(page)).toContainText("The original sentence.");
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
});

const startSlowTranslation = async (page: Page) => {
  // Eight units in the first batch and one held back until the test releases it.
  const text = Array.from({ length: 9 }, (_, i) => "Small paragraph " + i).join("\n\n");
  await seed(page, {
    files: [
      { path: "/docs/other.md", text: "A second document." },
      { path: "/docs/slow.md", text },
    ],
    session: sessionWithTranslation("/docs/other.md", "/docs/slow.md"),
  });
  await seedTranslationKey(page);
  await page.evaluate(() => {
    window.__E2E_PORT__!.translateSegments = async (_settings, texts, options) => {
      if (texts.includes("Small paragraph 8")) {
        await new Promise<void>((resolve, reject) => {
          window.addEventListener("finish-translation", () => resolve(), { once: true });
          window.addEventListener("fail-translation", () => reject(new Error("HTTP 401")), { once: true });
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      return texts.map((text) => text.replace("Small paragraph", "小段落"));
    };
  });
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "300px");
  const translate = page.getByRole("button", { name: "翻译文档", exact: true });
  await translate.focus();
  await translate.press("Enter");
  const progress = page.getByRole("dialog", { name: "翻译进度" });
  await expect(progress).toBeVisible();
  await expect(progress.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "8");
  await expect(progress.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "9");
  await expect(progress).toContainText("89%");
  return progress;
};

test("keeps an open document menu current when a background translation finishes", async ({ page }) => {
  const progress = await startSlowTranslation(page);
  await progress.getByRole("button", { name: "边译边读" }).click();
  await page.getByRole("button", { name: "收起右侧栏" }).click();
  await page.getByRole("button", { name: "更多文档操作" }).click();
  const action = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await expect(action("取消翻译")).toBeEnabled();
  await expect(action("演示模式")).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-translation")));
  await expect(action("显示原文")).toBeEnabled();
  await expect(action("演示模式")).toBeEnabled();
  await action("显示原文").click();
  await expect(editorContent(page)).toContainText("Small paragraph 8");
});

test("cancels live reading from the editor menu without leaving translated text behind", async ({ page }) => {
  const progress = await startSlowTranslation(page);
  await progress.getByRole("button", { name: "边译边读" }).click();
  await expect(editorContent(page)).toContainText("小段落 0");
  await editorContent(page).click({ button: "right", position: { x: 26, y: 10 } });
  await page.getByRole("menuitem", { name: "取消翻译" }).click();
  await expect(editorContent(page)).toContainText("Small paragraph 0");
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("button", { name: "翻译文档", exact: true })).toBeVisible();
});

// macOS runners can request reduced transparency independently of motion.
// Pin both preferences so the host's accessibility settings cannot select
// the other rendering path. Playwright has no reduced-transparency option.
const setTranslationMedia = async (page: Page, transparency: "reduce" | "no-preference") => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-transparency", value: transparency },
      { name: "prefers-reduced-motion", value: "no-preference" },
    ],
  });
};

test("blurs one viewport and reveals the completed translation top to bottom once", async ({ page }) => {
  await setTranslationMedia(page, "no-preference");
  const progress = await startSlowTranslation(page);
  const veil = page.locator(".translation-veil");
  await expect(veil).toBeVisible();
  await expect(page.locator(".app-shell")).toHaveCSS("filter", "blur(8px)");
  await expect(progress).toHaveCSS("filter", "none");
  await expect(editorContent(page)).toContainText("Small paragraph 0");
  await expect(veil).toHaveCSS("opacity", "1");
  const cover = await veil.boundingBox();
  expect(cover?.width).toBe(page.viewportSize()!.width);
  expect(cover?.height).toBeGreaterThanOrEqual(page.viewportSize()!.height);
  // Sample a paused animation so a slow CI frame cannot skip its midpoint.
  await page.addStyleTag({
    content: ".translation-veil[data-revealing] { animation-play-state: paused; }",
  });
  await page.evaluate(() => window.dispatchEvent(new Event("finish-translation")));
  await expect(progress).toHaveCount(0);
  await expect(page.locator(".app-shell")).toHaveCSS("filter", "none");
  await expect(editorContent(page)).toContainText("小段落 8");
  await expect(veil).toHaveCSS("animation-name", "translation-reveal");
  await veil.evaluate((el) => {
    const animation = el.getAnimations()[0];
    animation.currentTime = Number(animation.effect!.getTiming().duration) / 2;
  });
  const partial = await veil.boundingBox();
  expect(partial!.y).toBeGreaterThan(0);
  expect(partial!.y).toBeLessThan(page.viewportSize()!.height);
  await expect(veil).toHaveCSS("pointer-events", "none");
  await veil.evaluate((el) => el.getAnimations().forEach((animation) => animation.finish()));
  await expect(veil).toHaveCount(0);
  await expect(page.getByRole("button", { name: "显示原文", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "显示原文", exact: true }).click();
  await expect(editorContent(page)).toContainText("Small paragraph 8");
  await page.getByRole("button", { name: "显示译文", exact: true }).click();
  await expect(veil).toHaveCount(0);
  expect(await page.evaluate(() => window.__E2E_PORT__!.writes.length)).toBe(0);
});

test("uses an opaque canvas instead of blur with reduced transparency", async ({ page }) => {
  await setTranslationMedia(page, "reduce");
  const progress = await startSlowTranslation(page);
  const veil = page.locator(".translation-veil");
  const canvas = await page.locator(".editor-area").evaluate((el) => getComputedStyle(el).backgroundColor);
  await expect(veil).toHaveCSS("opacity", "1");
  await expect(veil).toHaveCSS("background-color", canvas);
  await expect(page.locator(".app-shell")).toHaveCSS("filter", "none");
  await progress.getByRole("button", { name: "取消" }).click();
  await expect(veil).toHaveCount(0);
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "true");
});

test("dismisses the blur on Escape, ignores late results and restores editing", async ({ page }) => {
  await startSlowTranslation(page);
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-translation")));
  await expect(page.locator(".translation-veil, .translation-banner")).toHaveCount(0);
  await expect(page.locator(".app-shell")).toHaveCSS("filter", "none");
  await expect(editorContent(page)).toContainText("Small paragraph 0");
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "true");
  await expect(page.getByRole("button", { name: "翻译文档" })).toBeFocused();
});

test("keeps partial reading available across tab switches without another blur", async ({ page }) => {
  const progress = await startSlowTranslation(page);
  await progress.getByRole("button", { name: "边译边读" }).click();
  await expect(page.locator(".translation-veil")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "取消翻译", exact: true })).toBeFocused();
  await expect(editorContent(page)).toContainText("小段落 0");
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "false");
  await page.getByRole("tab", { name: "other.md" }).click();
  await expect(page.locator(".translation-banner")).toHaveCount(0);
  await page.getByRole("tab", { name: "slow.md" }).click();
  await expect(page.locator(".translation-banner")).toContainText("8/9");
  await expect(page.locator(".translation-veil")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-translation")));
  await expect(editorContent(page)).toContainText("小段落 8");
  await expect(page.locator(".translation-veil, .translation-banner")).toHaveCount(0);
});

test("clears the translation layer on failure and leaves retry accessible", async ({ page }) => {
  await startSlowTranslation(page);
  await page.evaluate(() => window.dispatchEvent(new Event("fail-translation")));
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await expect(page.locator(".translation-veil, .translation-progress")).toHaveCount(0);
  await expect(editorContent(page)).toHaveAttribute("contenteditable", "true");
  await expect(editorContent(page)).toContainText("Small paragraph 0");
});

test("skips the animated reveal with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await startSlowTranslation(page);
  await expect(page.locator(".translation-veil")).toHaveCSS("animation-name", "none");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-translation")));
  await expect(editorContent(page)).toContainText("小段落 8");
  await expect(page.locator(".translation-veil")).toHaveCount(0);
});

test("keeps the same section onscreen as shorter translations replace the paragraphs above", async ({ page }) => {
  const text = Array.from({ length: 90 }, (_, i) =>
    "Section " + i + " " + "This paragraph is long enough to wrap on several lines. ".repeat(7),
  ).join("\n\n");
  await seed(page, {
    files: [{ path: "/docs/long.md", text }],
    session: sessionWithTranslation("/docs/long.md"),
  });
  await seedTranslationKey(page);
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  await expect(page.locator(".outline-rail")).toHaveCSS("width", "300px");
  await page.evaluate(() => {
    window.__E2E_PORT__!.translateSegments = async (_settings, texts) => {
      await new Promise((resolve) => setTimeout(resolve, 70));
      return texts.map((s) => s.replace(/^Section (\d+)[^\n]*/, "Section $1 译文"));
    };
    const scroller = document.querySelector<HTMLElement>(".cm-scroller")!;
    scroller.scrollTop = Math.round(scroller.scrollHeight / 2);
  });
  const section = () => page.locator(".cm-scroller").evaluate((scroller) => {
    const top = scroller.getBoundingClientRect().top;
    const row = [...scroller.querySelectorAll(".cm-line")].find((el) =>
      el.getBoundingClientRect().bottom > top && el.textContent?.startsWith("Section "),
    );
    return Number(row?.textContent?.split(" ")[1]);
  });
  await expect.poll(section).toBeGreaterThan(25);
  const start = await section();
  await page.getByRole("button", { name: "翻译文档", exact: true }).click();
  await expect(editorContent(page)).toContainText("译文");
  await expect(page.locator(".translation-banner")).toHaveCount(0);
  await expect.poll(async () => Math.abs(await section() - start)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "显示原文", exact: true }).click();
  await expect(editorContent(page)).not.toContainText("译文");
  await expect.poll(async () => Math.abs(await section() - start)).toBeLessThanOrEqual(1);
});

/** Frontmatter, ordinary paragraphs, and a fenced code block. */
const documentSource = [
  "---",
  "title: 示例文档",
  "---",
  "",
  "Hello Opus, 第一段文字。",
  "",
  "Second paragraph, 第二段文字。",
  "",
  "```rust",
  "let x = 1;",
  "```",
  "",
].join("\n");

test("translates a document, forces reading mode, and toggles back without new API calls", async ({
  page,
}) => {
  await seed(page, {
    files: [{ path: "/docs/translate.md", text: documentSource }],
    session: sessionWithTranslation("/docs/translate.md"),
  });
  await seedTranslationKey(page);

  const content = editorContent(page);
  await content.waitFor();
  await expect(content).toContainText("Hello Opus, 第一段文字。");
  await expect(content).not.toContainText("Ｈｅｌｌｏ");

  // Translation is a header action while the right sidebar is open.
  await page.getByRole("button", { name: "展开右侧栏" }).click();
  const actions = page.locator('.app-header .right-sidebar-actions[aria-label="右侧栏工具"]');

  // Translate: the pseudo-translation full-widths the ASCII letters.
  await actions.getByRole("button", { name: "翻译文档", exact: true }).click();
  await expect(content).toContainText("Ｈｅｌｌｏ Ｏｐｕｓ, 第一段文字。");
  await expect(content).toContainText("Ｓｅｃｏｎｄ ｐａｒａｇｒａｐｈ, 第二段文字。");

  // The fenced code block and frontmatter are protected segments: verbatim.
  // (Reading mode hides frontmatter entirely — see hiddenFrontmatterField —
  // so its preservation is asserted on the restored original below.)
  const codeBlock = content.locator(".cm-live-preview-code-block", {
    hasText: "let x = 1;",
  });
  await expect(codeBlock).toContainText("let x = 1;");
  await expect(codeBlock).not.toContainText("ｌｅｔ");

  // The translated view is read-only: forced reading mode, editor locked.
  await expect(editorHost(page)).toHaveAttribute("data-view-mode", "reading");
  await expect(content).toHaveAttribute("contenteditable", "false");
  // The success banner clears once the translation completes.
  await expect(page.locator(".translation-banner")).toHaveCount(0);

  // The batched protocol packs every pending chunk into as few calls as
  // possible: both paragraphs fit one batch here (frontmatter and the fenced
  // code block are protected), so exactly one new call is issued.
  expect(await translationCallCount(page)).toBe(1);

  // Back to the original: restored verbatim, no full-width letters anywhere.
  const toggle = actions.getByRole("button", { name: "显示原文", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(content).not.toContainText("Ｈｅｌｌｏ");
  await expect(content).toContainText("Hello Opus, 第一段文字。");
  // Frontmatter survived the round trip untranslated.
  await expect(content).toContainText("title: 示例文档");
  await expect(
    actions.getByRole("button", { name: "显示译文", exact: true }),
  ).toBeVisible();

  // Showing the translation again reuses the in-memory session result: the
  // same segments hit the cache, so no new calls are issued.
  await actions.getByRole("button", { name: "显示译文", exact: true }).click();
  await expect(content).toContainText("Ｈｅｌｌｏ Ｏｐｕｓ, 第一段文字。");
  expect(await translationCallCount(page)).toBe(1);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");

  // The key never entered the session: the frontend addresses it by slot and
  // the secret stays in the credential store.
  const persisted = await page.evaluate(() =>
    JSON.stringify(window.__E2E_PORT__?.session ?? null),
  );
  expect(persisted).not.toContain("test-key");
  expect(persisted).not.toContain("apiKey");
});
