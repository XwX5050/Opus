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
): E2eFixtureSpec["session"] => ({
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

  // The translate/view-mode toggles render only while the outline is open.
  await page.getByRole("button", { name: "展开右侧栏" }).click();

  // Translate: the pseudo-translation full-widths the ASCII letters.
  await page.getByRole("button", { name: "翻译文档", exact: true }).click();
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
  const toggle = page.getByRole("button", { name: "显示原文", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(content).not.toContainText("Ｈｅｌｌｏ");
  await expect(content).toContainText("Hello Opus, 第一段文字。");
  // Frontmatter survived the round trip untranslated.
  await expect(content).toContainText("title: 示例文档");
  await expect(
    page.getByRole("button", { name: "显示译文", exact: true }),
  ).toBeVisible();

  // Showing the translation again reuses the in-memory session result: the
  // same segments hit the cache, so no new calls are issued.
  await page.getByRole("button", { name: "显示译文", exact: true }).click();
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
