import { expect, test, type Page } from "@playwright/test";
import type { E2eFixtureSpec } from "../../src/app/e2e";

const documentText = [
  "---",
  "title: Decorations",
  "---",
  "",
  "# Decorations",
  "",
  "> A quiet quote.",
  "",
  "The array is `[4, 2, 7]` here.",
  "",
  "```ts",
  "const answer = 42;",
  "```",
  "",
  "| Col |",
  "| --- |",
  "| cell |",
  "",
  "---",
  "",
  "Tail paragraph.",
  "",
].join("\n");

const fixture: E2eFixtureSpec = {
  files: [{ path: "/docs/decorations.md", text: documentText }],
  workspace: { path: "/docs", title: "docs" },
  session: {
    recent: [],
    openPaths: ["/docs/decorations.md"],
    activePath: "/docs/decorations.md",
    workspacePath: "/docs",
  },
};

const seed = async (page: Page, spec: E2eFixtureSpec = fixture) => {
  await page.addInitScript((seeded) => {
    window.__E2E_FIXTURE__ = seeded;
  }, spec);
  await page.goto("/");
  await page.locator(".cm-content").waitFor();
};

test("standalone equations leave no empty lines for the widget buffers", async ({ page }) => {
  await seed(page, {
    ...fixture,
    files: [{ path: "/docs/decorations.md", text: "Text\n\n$$x+1$$\n\n$$\nx+2\n$$\n\nTail" }],
  });
  await expect(page.locator(".md-math-block .katex")).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
  const padding = await page.locator(".md-math-block").evaluateAll((equations) =>
    equations.map((el) => el.closest(".cm-line")!.clientHeight - el.clientHeight),
  );
  for (const extra of padding) expect(extra).toBeLessThan(12);
});

test("loads math only on first use and ignores widgets removed while the renderer loads", async ({ page }) => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route("**/src/editor/katexRenderer.ts*", async (route) => {
    requests++;
    await hold;
    await route.continue();
  });
  try {
    await seed(page, fixture);
    expect(requests).toBe(0);
    const content = page.locator(".cm-content");
    await content.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("Old $x$ and $y$ end");
    await expect(page.locator(".md-math-pending")).toHaveCount(2);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText("New $\\ce{H2O}$ end");
    release();
    await expect(page.locator(".katex")).toHaveCount(1);
    expect(requests).toBe(1);
    await expect(page.locator(".md-math")).toHaveAttribute("aria-label", "LaTeX 公式：\\ce{H2O}");
    await expect(page.locator(".md-math-error")).toHaveCount(0);
  } finally {
    release();
  }
});

/** Headings on the document's first lines: no margin above to hang into. */
const firstLineHeadingFixture: E2eFixtureSpec = {
  files: [
    {
      path: "/docs/narrow.md",
      text: "# Narrow heading\n\n## Second heading\n\nTail paragraph.\n",
    },
  ],
  workspace: { path: "/docs", title: "docs" },
  session: {
    recent: [],
    openPaths: ["/docs/narrow.md"],
    activePath: "/docs/narrow.md",
    workspacePath: "/docs",
  },
};

/** A short deck with both fenced and inline code on one slide. */
const presentationFixture: E2eFixtureSpec = {
  files: [
    {
      path: "/docs/deck.md",
      text: [
        "# Code",
        "",
        "Inline `n = 1` and `m = 2`.",
        "",
        "```ts",
        "const answer = 42;",
        "```",
        "",
        "Tail.",
        "",
      ].join("\n"),
    },
  ],
  workspace: { path: "/docs", title: "docs" },
  session: {
    recent: [],
    openPaths: ["/docs/deck.md"],
    activePath: "/docs/deck.md",
    workspacePath: "/docs",
  },
};

/** A fence nested in a blockquote: quote and code line classes overlap. */
const nestedQuoteCodeFixture: E2eFixtureSpec = {
  files: [
    {
      path: "/docs/nested.md",
      text: "> A quote.\n>\n> ```ts\n> const nested = 1;\n> ```\n",
    },
  ],
  workspace: { path: "/docs", title: "docs" },
  session: {
    recent: [],
    openPaths: ["/docs/nested.md"],
    activePath: "/docs/nested.md",
    workspacePath: "/docs",
  },
};

test("renders a floating code card, a legible corner language label, and monospace inline code", async ({
  page,
}) => {
  await seed(page);

  const inlineCode = page.locator(".cm-live-preview-inline-code");
  await expect(inlineCode).toHaveText("[4, 2, 7]");
  const inlineStyle = await inlineCode.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      fontFamily: style.fontFamily,
      fontStyle: style.fontStyle,
      backgroundColor: style.backgroundColor,
      paddingInline: Number.parseFloat(style.paddingInlineStart),
    };
  });
  expect(inlineStyle.fontFamily).toContain("monospace");
  expect(inlineStyle.fontFamily).not.toContain("KaTeX");
  expect(inlineStyle.fontStyle).toBe("normal");
  expect(inlineStyle.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(inlineStyle.paddingInline).toBeGreaterThan(0);

  const frontmatter = await page
    .locator(".cm-live-preview-frontmatter")
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        fontSize: Number.parseFloat(style.fontSize),
        opacity: Number.parseFloat(style.opacity),
        backgroundColor: style.backgroundColor,
      };
    });
  const bodySize = await page
    .locator(".cm-content")
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  expect(frontmatter.fontSize).toBeLessThan(bodySize);
  expect(frontmatter.opacity).toBeLessThan(1);
  expect(frontmatter.backgroundColor).toBe("rgba(0, 0, 0, 0)");

  const codeBlock = page.locator(".cm-live-preview-code-block", {
    hasText: "const answer = 42;",
  });
  await expect(codeBlock).toBeVisible();

  const geometry = await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>(
      ".cm-line.cm-live-preview-code-line-first",
    )!;
    const badge = document.querySelector<HTMLElement>(
      ".cm-live-preview-code-lang-badge",
    )!;
    const lineRect = line.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    const card = getComputedStyle(line.closest(".cm-block-card")!, "::before");
    return {
      surface: card.backgroundColor,
      corner: parseFloat(card.borderTopLeftRadius),
      shadow: card.boxShadow,
      edgeTop: parseFloat(card.top),
      firstStatement: document.querySelector(".cm-live-preview-code-line-middle")!.getBoundingClientRect().top,
      lineRect: {
        left: lineRect.left,
        right: lineRect.right,
        top: lineRect.top,
      },
      badgeRect: {
        left: badgeRect.left,
        right: badgeRect.right,
        top: badgeRect.top,
        bottom: badgeRect.bottom,
        width: badgeRect.width,
      },
      badgeFontSize: Number.parseFloat(getComputedStyle(badge).fontSize),
      badgeText: badge.textContent,
      lineBorderWidth: getComputedStyle(line).borderTopWidth,
    };
  });

  expect(geometry.corner).toBe(22);
  expect(geometry.shadow).not.toBe("none");
  expect(geometry.surface).not.toBe("rgba(0, 0, 0, 0)");
  expect(await page.locator(".cm-block-card-code .cm-line").evaluateAll(lines =>
    lines.every(line => getComputedStyle(line).boxShadow === "none" &&
      getComputedStyle(line).backgroundColor === "rgba(0, 0, 0, 0)"),
  )).toBe(true);

  // The label sits inside the block's top-right inset.
  expect(geometry.badgeText).toBe("ts");
  expect(geometry.badgeFontSize).toBeGreaterThanOrEqual(13);
  expect(geometry.badgeRect.width).toBeGreaterThan(0);
  expect(geometry.badgeRect.left).toBeGreaterThanOrEqual(
    geometry.lineRect.left,
  );
  expect(geometry.lineRect.right - geometry.badgeRect.right).toBeLessThanOrEqual(24);
  expect(geometry.badgeRect.top - geometry.lineRect.top - geometry.edgeTop).toBeGreaterThanOrEqual(8);
  expect(geometry.badgeRect.bottom).toBeLessThanOrEqual(geometry.firstStatement);
  expect(geometry.badgeRect.right).toBeLessThan(geometry.lineRect.right);
  expect(geometry.lineBorderWidth).toBe("0px");

  const rhythm = await page.evaluate(() => {
    const quote = document.querySelector<HTMLElement>(
      ".cm-live-preview-quote-line-single",
    )!;
    const ruleLine = document.querySelector<HTMLElement>(
      ".cm-live-preview-rule-line",
    )!;
    const table = document.querySelector<HTMLElement>(".md-table-frame")!;
    const firstCodeLine = document.querySelector<HTMLElement>(
      ".cm-line.cm-live-preview-code-line-first",
    )!;
    const lastCodeLine = document.querySelector<HTMLElement>(
      ".cm-line.cm-live-preview-code-line-last",
    )!;
    const style = (element: HTMLElement) => getComputedStyle(element);
    return {
      quotePadding: Number.parseFloat(style(quote).paddingTop),
      rulePadding: Number.parseFloat(style(ruleLine).paddingTop),
      tableMargin: Number.parseFloat(style(table).marginBlockStart),
      codeTop: Number.parseFloat(style(firstCodeLine).paddingTop),
      codeBottom: Number.parseFloat(style(lastCodeLine).paddingBottom),
    };
  });
  // Extra space belongs to the card. Tables and rules keep their original rhythm.
  expect(rhythm.quotePadding).toBeCloseTo(rhythm.codeTop, 0);
  expect(rhythm.codeBottom).toBeCloseTo(rhythm.codeTop, 0);
  expect(rhythm.rulePadding).toBe(12);
  expect(rhythm.tableMargin).toBe(8);

  await expect(page.locator(".cm-live-preview-quote-line")).toHaveCount(1);
  expect(
    await page
      .locator(".cm-live-preview-quote-line")
      .evaluate((element) => getComputedStyle(element, "::before").content),
  ).toBe("none");
});

test("keeps independent cards editable through reading mode, save and undo", async ({ page }) => {
  const path = "/docs/cards.md";
  const text = [
    "Intro <!-- inline -->", "", "> Note", "> Second line",
    "```ts", "const size = 10;", "```", "<!--", "check size", "-->", "", "Tail",
  ].join("\n");
  await page.setViewportSize({ width: 720, height: 760 });
  await seed(page, {
    files: [{ path, text }],
    session: { recent: [], openPaths: [path], activePath: path, workspacePath: null, theme: "light" },
  });
  const editor = page.locator(".markdown-editor");
  const cards = editor.locator(".cm-block-card");
  await expect(cards).toHaveCount(3);
  await expect(editor.locator(".cm-block-card-comment .cm-line")).toHaveCount(3);
  await expect(editor.locator(".cm-block-card-quote .cm-line")).toHaveCount(2);
  const styles = await cards.evaluateAll(blocks => blocks.map(block => {
    const style = getComputedStyle(block, "::before");
    const { left, right } = block.getBoundingClientRect();
    const scroller = block.closest(".cm-scroller")!.getBoundingClientRect();
    return {
      radius: style.borderTopLeftRadius, shadow: style.boxShadow !== "none",
      fits: left > scroller.left && right < scroller.right,
      gap: parseFloat(style.top) + parseFloat(style.bottom),
    };
  }));
  for (const style of styles) {
    expect(style).toMatchObject({ radius: "22px", shadow: true, fits: true });
    expect(style.gap).toBeGreaterThan(0);
  }
  const code = editor.locator(".cm-live-preview-code-line-middle");
  const rect = (await code.boundingBox())!;
  await page.mouse.click(rect.x + rect.width - 40, rect.y + rect.height / 2);
  await page.keyboard.insertText(" // OK");
  await expect(code).toHaveText("const size = 10; // OK");
  const saved = () => page.evaluate(() => window.__E2E_PORT__!.writes.at(-1)?.text);
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(saved).toBe(text.replace("10;", "10; // OK"));
  await page.keyboard.press("ControlOrMeta+e");
  await expect(editor).toHaveAttribute("data-view-mode", "reading");
  await expect(editor.locator(".cm-content")).toBeFocused();
  await expect(cards).toHaveCount(3);
  await expect(editor.locator(".cm-live-preview-code-lang-badge")).toHaveText("ts");
  await page.keyboard.press("ControlOrMeta+e");
  await expect(editor).toHaveAttribute("data-view-mode", "editing");
  await expect.poll(() => cards.evaluateAll(blocks => blocks.every(block =>
    getComputedStyle(block).transform === "none",
  ))).toBe(true);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(code).toHaveText("const size = 10;");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(saved).toBe(text);
});

test("keeps one continuous card and virtualizes the middle of a long code block", async ({ page }) => {
  const path = "/docs/long.md";
  const text = ["Intro", "", "```", ...Array.from({ length: 1200 }, (_, i) => "row " + i), "```", "", "Tail"].join("\n");
  await seed(page, {
    files: [{ path, text }],
    session: { recent: [], openPaths: [path], activePath: path, workspacePath: null },
  });
  const card = page.locator(".markdown-editor .cm-block-card-code");
  const scroller = page.locator(".markdown-editor .cm-scroller");
  await expect(card).toHaveCount(1);
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight / 2; });
  await expect(card.getByText(/^row 6\d\d$/).first()).toBeAttached();
  const geometry = await card.evaluate(block => {
    const bounds = block.getBoundingClientRect();
    const viewport = block.closest(".cm-scroller")!.getBoundingClientRect();
    return { count: block.querySelectorAll(".cm-line").length, covers: bounds.top < viewport.top && bounds.bottom > viewport.bottom };
  });
  expect(geometry.covers).toBe(true);
  expect(geometry.count).toBeLessThan(300);
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(card.getByText("row 1199", { exact: true })).toBeInViewport();
  await expect(page.getByText("Tail", { exact: true })).toBeInViewport();
});

test("keeps the code surface on a fence nested inside a blockquote", async ({
  page,
}) => {
  await seed(page, nestedQuoteCodeFixture);
  const codeLine = page.locator(
    ".cm-line.cm-live-preview-code-line-middle",
    { hasText: "const nested = 1;" },
  );
  await expect(codeLine).toHaveClass(/cm-live-preview-quote-line/);

  const backgrounds = await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>(
      ".cm-line.cm-live-preview-code-line-middle",
    )!;
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--surface-code)";
    document.body.append(probe);
    const surface = getComputedStyle(probe).backgroundColor;
    const quote = getComputedStyle(line.closest(".cm-block-card-quote")!, "::before").backgroundColor;
    probe.remove();
    return {
      code: getComputedStyle(line, "::after").backgroundColor,
      surface,
      quote,
    };
  });

  await expect(page.locator(".cm-block-card")).toHaveCount(1);
  expect(backgrounds.code).toBe(backgrounds.surface);
  expect(backgrounds.code).not.toBe(backgrounds.quote);
});

for (const mode of ["editing", "reading", "presentation"] as const) {
  test(`shows mouse selections over quotes and code comments in ${mode} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const path = "/docs/selection.md";
    await seed(page, {
      files: [{
        path,
        text: [
          "Intro",
          "",
          "> Quote before selected words and after",
          "",
          "```ts",
          "/* Comment before selected words and after */",
          "```",
          "",
          "---",
          "",
          "Next slide",
        ].join("\n"),
      }],
      session: {
        recent: [], openPaths: [path], activePath: path, workspacePath: null,
        theme: mode === "reading" ? "light" : "dark",
      },
    });
    const presenting = mode === "presentation";
    if (mode !== "editing") {
      await page.getByRole("button", { name: "展开右侧栏" }).click();
      await page.getByRole("button", { name: presenting ? "演示模式" : "编辑模式" }).click();
    }
    const host = page.locator(presenting ? ".presentation-scroller" : ".markdown-editor");
    if (!presenting) await expect(host).toHaveAttribute("data-view-mode", mode);
    const selectionText = () => page.evaluate(() => window.getSelection()?.toString());
    const highlight = host.locator(".cm-selectionBackground");
    const counter = page.locator(".presentation-counter");
    if (presenting) {
      // Intro, quote and comment are separate reveal steps on slide one.
      await expect(host.getByText("Intro", { exact: true })).toBeVisible();
      await page.keyboard.press("Space");
      await expect(host.locator(".cm-live-preview-quote")).toBeVisible();
      await page.keyboard.press("Space");
    }
    await page.evaluate(() => document.fonts.ready);
    for (const selector of [".cm-live-preview-quote", ".cm-live-preview-code-block"]) {
      const text = host.locator(selector, { hasText: "selected words" });
      await expect(text).toBeVisible();
      const box = (await text.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * 0.15, y);
      await page.mouse.down();
      try {
        // Mouse-down reveals source markers. Sample the same central strip
        // after that change, clear of the caret and both selection edges.
        await expect(highlight).toHaveCount(0);
        const clip = {
          x: box.x + box.width * 0.4, y: y - 5, width: box.width * 0.2, height: 10,
        };
        const before = await page.screenshot({ clip });
        await page.mouse.move(box.x + box.width * 0.85, y, { steps: 5 });
        await expect(highlight).toHaveCount(1);
        expect(await selectionText()).toContain("selected words");
        const selectedWidth = await page.evaluate(
          () => window.getSelection()!.getRangeAt(0).getBoundingClientRect().width,
        );
        // CodeMirror draws the latest mousemove in the next measure pass.
        await expect.poll(async () => (await highlight.boundingBox())?.width)
          .toBeCloseTo(selectedWidth, 0);
        // The selection rectangle can be present but completely covered by
        // an opaque line. Check painted pixels without a font-specific golden.
        const during = await page.screenshot({ clip });
        expect(during.equals(before), selector).toBe(false);
      } finally {
        await page.mouse.up();
      }
      if (presenting) await expect(counter).toHaveText("1 / 2");
      expect(await selectionText()).toContain("selected words");
    }
    await host.getByText("Intro", { exact: true }).click();
    if (presenting) {
      await expect(counter).toHaveText("1 / 2");
      await page.getByRole("button", { name: "下一步", exact: true }).click();
      await expect(counter).toHaveText("2 / 2");
    }
    await expect(highlight).toHaveCount(0);
  });
}

test("hangs the heading marker while editing without shifting the heading text", async ({
  page,
}) => {
  await seed(page);

  // Start with the caret away from the heading so its marker is hidden.
  await page.getByText("Tail paragraph.").click();
  const heading = page.locator(".cm-live-preview-heading-1");
  await expect(heading).toHaveText("Decorations");
  const before = await heading.evaluate((element) => {
    const headingRect = element.getBoundingClientRect();
    const contentRect = element
      .closest(".cm-content")!
      .getBoundingClientRect();
    return headingRect.left - contentRect.left;
  });

  await heading.click();
  const marker = page.locator(".cm-live-preview-heading-mark");
  await expect(marker).toBeAttached();
  const after = await heading.evaluate((element) => {
    const headingRect = element.getBoundingClientRect();
    const contentRect = element
      .closest(".cm-content")!
      .getBoundingClientRect();
    return {
      headingOffset: headingRect.left - contentRect.left,
      headingLeft: headingRect.left,
      textContent: element.textContent,
    };
  });
  expect(after.textContent).toBe("# Decorations");
  expect(after.headingOffset).toBeCloseTo(before, 1);

  const markerGeometry = await marker.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      text: element.textContent,
      left: rect.left,
      right: rect.right,
      width: rect.width,
    };
  });
  expect(markerGeometry.text).toBe("# ");
  expect(markerGeometry.width).toBeGreaterThan(0);
  // The whole marker run hangs left of the heading text.
  expect(markerGeometry.right).toBeLessThanOrEqual(after.headingLeft + 1);

  // The resizer glow contract is unrelated to typography but shares this
  // shell; keep it pinned against accidental style regressions.
  const resizer = page.getByRole("slider", { name: "调整侧栏宽度" });
  await resizer.hover();
  const indicator = await resizer.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    const height = element.getBoundingClientRect().height;
    return {
      color: style.backgroundColor,
      glow: style.boxShadow,
      top: Number.parseFloat(style.top) / height,
      height: Number.parseFloat(style.height) / height,
    };
  });
  expect(indicator.color).toBe("rgb(208, 208, 208)");
  expect(indicator.glow).not.toBe("none");
  expect(indicator.top).toBeCloseTo(0.16, 2);
  expect(indicator.height).toBeCloseTo(0.68, 2);
});

test("keeps the heading source visible and unshifted in a narrow window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 680, height: 800 });
  await seed(page, firstLineHeadingFixture);
  await page.getByText("Tail paragraph.").click();

  const heading = page.locator(".cm-live-preview-heading-1");
  await expect(heading).toHaveText("Narrow heading");
  const before = await heading.evaluate((element) => {
    const headingRect = element.getBoundingClientRect();
    const contentRect = element
      .closest(".cm-content")!
      .getBoundingClientRect();
    return headingRect.left - contentRect.left;
  });

  const linePadding = () =>
    page.evaluate(() => {
      const first = document
        .querySelector<HTMLElement>(".cm-live-preview-heading-1")!
        .closest<HTMLElement>(".cm-line")!;
      const second = document
        .querySelector<HTMLElement>(".cm-live-preview-heading-2")!
        .closest<HTMLElement>(".cm-line")!;
      return {
        first: Number.parseFloat(getComputedStyle(first).paddingTop),
        second: Number.parseFloat(getComputedStyle(second).paddingTop),
        firstRevealed: first.classList.contains(
          "cm-live-preview-heading-line-revealed",
        ),
        secondRevealed: second.classList.contains(
          "cm-live-preview-heading-line-revealed",
        ),
      };
    });

  // No heading reserves marker space until it is actually edited.
  expect(await linePadding()).toEqual({
    first: 0,
    second: 0,
    firstRevealed: false,
    secondRevealed: false,
  });

  await heading.click();
  await expect(
    page.locator(".cm-line.cm-live-preview-heading-line-revealed"),
  ).toHaveCount(1);
  const marker = page.locator(".cm-live-preview-heading-mark");
  await expect(marker).toBeVisible();
  const geometry = await page.evaluate(() => {
    const headingElement =
      document.querySelector<HTMLElement>(".cm-live-preview-heading-1")!;
    const markerElement =
      document.querySelector<HTMLElement>(".cm-live-preview-heading-mark")!;
    const content = document.querySelector<HTMLElement>(".cm-content")!;
    const secondLine = document
      .querySelector<HTMLElement>(".cm-live-preview-heading-2")!
      .closest<HTMLElement>(".cm-line")!;
    return {
      heading: headingElement.getBoundingClientRect().toJSON(),
      marker: markerElement.getBoundingClientRect().toJSON(),
      content: content.getBoundingClientRect().toJSON(),
      secondPadding: Number.parseFloat(
        getComputedStyle(secondLine).paddingTop,
      ),
      secondRevealed: secondLine.classList.contains(
        "cm-live-preview-heading-line-revealed",
      ),
    };
  });

  // The marker sits inside the reading column, above the heading text (the
  // top-left corner has no margin to hang into at this width), and the
  // heading's left edge does not move.
  expect(geometry.marker.left).toBeGreaterThanOrEqual(
    geometry.content.left - 0.5,
  );
  expect(geometry.marker.right).toBeLessThanOrEqual(
    geometry.content.right + 0.5,
  );
  expect(geometry.marker.bottom).toBeLessThanOrEqual(
    geometry.heading.top + 1,
  );
  expect(geometry.heading.left - geometry.content.left).toBeCloseTo(
    before,
    1,
  );
  // Only the edited heading reserves the marker row.
  expect(geometry.secondPadding).toBe(0);
  expect(geometry.secondRevealed).toBe(false);

  // Leaving the heading restores its normal spacing.
  await page.getByText("Tail paragraph.").click();
  await expect(
    page.locator(".cm-line.cm-live-preview-heading-line-revealed"),
  ).toHaveCount(0);
  expect((await linePadding()).first).toBe(0);
});

test("keeps the flat code treatment in presentation mode", async ({
  page,
}) => {
  await seed(page, presentationFixture);

  const expandOutline = page.getByRole("button", { name: "展开右侧栏" });
  if (await expandOutline.isVisible().catch(() => false)) {
    await expandOutline.click();
  }
  await page.getByRole("button", { name: "演示模式" }).click();

  const host = page.locator(".presentation-scroller .presentation-slide-host");
  await expect(host.locator(".cm-live-preview-inline-code")).toHaveText(["n = 1", "m = 2"]);
  await expect(host).not.toContainText("const answer");
  await page.keyboard.press("Space");
  await expect(
    host.locator(".cm-live-preview-code-line-middle .cm-live-preview-code-block"),
  ).toHaveText("const answer = 42;");
  await expect(host.locator(".cm-live-preview-code-lang-badge")).toHaveText("ts");
  await expect(host.locator(".cm-live-preview-inline-code")).toHaveText(["n = 1", "m = 2"]);

  const styles = await host.evaluate((slideHost) => {
    const codeLine = slideHost.querySelector<HTMLElement>(
      ".cm-line.cm-live-preview-code-line-middle",
    )!;
    const badge = slideHost.querySelector<HTMLElement>(
      ".cm-live-preview-code-lang-badge",
    )!;
    const inline = slideHost.querySelector<HTMLElement>(
      ".cm-live-preview-inline-code",
    )!;
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--surface-code)";
    document.body.append(probe);
    const surface = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const lineRect = codeLine.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    const badgeStyle = getComputedStyle(badge);
    const inlineStyle = getComputedStyle(inline);
    return {
      hostHasEditorLayout: slideHost.classList.contains("markdown-editor"),
      canvas: getComputedStyle(document.body).backgroundColor,
      code: getComputedStyle(codeLine).backgroundColor,
      surface,
      badge: {
        position: badgeStyle.position,
        fontSize: Number.parseFloat(badgeStyle.fontSize),
        left: badgeRect.left,
        right: badgeRect.right,
        top: badgeRect.top,
        lineLeft: lineRect.left,
        lineRight: lineRect.right,
        lineTop: lineRect.top,
      },
      inline: {
        fontFamily: inlineStyle.fontFamily,
        fontStyle: inlineStyle.fontStyle,
        backgroundColor: inlineStyle.backgroundColor,
      },
    };
  });

  expect(styles.hostHasEditorLayout).toBe(false);
  expect(styles.code).toBe(styles.surface);
  expect(styles.code).not.toBe(styles.canvas);
  expect(styles.badge.position).toBe("absolute");
  expect(styles.badge.fontSize).toBeGreaterThanOrEqual(13);
  expect(styles.badge.left).toBeGreaterThanOrEqual(styles.badge.lineLeft);
  expect(styles.badge.lineRight - styles.badge.right).toBeLessThan(40);
  expect(styles.badge.top - styles.badge.lineTop).toBeLessThan(24);
  expect(styles.badge.right).toBeLessThan(styles.badge.lineRight);
  expect(styles.inline.fontFamily).toContain("monospace");
  expect(styles.inline.fontFamily).not.toContain("KaTeX");
  expect(styles.inline.fontStyle).toBe("normal");
  expect(styles.inline.backgroundColor).toBe(styles.surface);
});
