import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { MarkdownParser } from "@lezer/markdown";
import { DocInput } from "@codemirror/language";
import { describe, expect, it, vi } from "vitest";
import PresentationOverlay from "./PresentationOverlay";

const renderOverlay = (
  overrides: Partial<React.ComponentProps<typeof PresentationOverlay>> = {},
) => {
  const props = {
    markdown: "",
    documentPath: "/notes/deck.md",
    resolveImageUrl: (path: string) => `asset://localhost${path}`,
    onExit: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<PresentationOverlay {...props} />) };
};

const overlayRoot = (container: HTMLElement) => {
  const root = container.querySelector(".presentation-overlay");
  if (!root) throw new Error("PresentationOverlay not mounted");
  return root;
};

const slideText = (container: HTMLElement) => {
  const content = container.querySelector(".presentation-scroller .cm-content");
  return content?.textContent ?? "";
};

const counterOf = (container: HTMLElement) =>
  container.querySelector(".presentation-counter")?.textContent ?? "";

/** Dispatches a bubbling, cancelable keydown through React and returns it. */
const dispatchKey = (
  root: Element,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    root.dispatchEvent(event);
  });
  return event;
};

/** Dispatches a bubbling, cancelable wheel event and returns it. */
const dispatchWheel = (root: Element, deltaY: number): WheelEvent => {
  const event = new WheelEvent("wheel", {
    deltaY,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    root.dispatchEvent(event);
  });
  return event;
};

/** Eight-line paragraph block; ~289px at the jsdom presentation font. */
const paragraphBlock = (n: number) =>
  Array.from({ length: 8 }, (_, line) => `Paragraph ${n} line ${line}`).join(
    "\n",
  );

describe("PresentationOverlay", () => {
  it("renders fenced and inline code through the shared preview classes", async () => {
    const rendered = renderOverlay({
      markdown: [
        "# Code",
        "",
        "Inline `n = 1` and `m = 2`.",
        "",
        "```ts",
        "const answer = 42;",
        "```",
      ].join("\n"),
    });

    const host = rendered.container.querySelector<HTMLElement>(
      ".presentation-scroller .presentation-slide-host",
    )!;
    // The slide host stays a plain preview surface: the code styles are
    // scoped to it directly instead of borrowing the editor layout class.
    expect(host).not.toHaveClass("markdown-editor");
    expect(host).not.toHaveTextContent("const answer");
    dispatchKey(overlayRoot(rendered.container), " ");

    // CodeMirror can paint raw text before its background parse reaches the
    // fence. Wait for the decorated code on the visible slide itself.
    await waitFor(() => {
      const code = host.querySelector(
        ".cm-live-preview-code-line-middle .cm-live-preview-code-block",
      );
      expect(code?.textContent).toBe("const answer = 42;");
      expect(
        host.querySelector(".cm-line.cm-live-preview-code-line-first"),
      ).toBeInTheDocument();
      expect(
        host.querySelector(".cm-line.cm-live-preview-code-line-last"),
      ).toBeInTheDocument();
      const badge = host.querySelector(".cm-live-preview-code-lang-badge");
      expect(badge?.textContent).toBe("ts");
      const inline = host.querySelectorAll(".cm-live-preview-inline-code");
      expect(Array.from(inline, (node) => node.textContent)).toEqual(["n = 1", "m = 2"]);
    });
  });

  it("resumes an interrupted slide parse on the next frame before the idle worker", () => {
    vi.useFakeTimers();
    const createParse = MarkdownParser.prototype.createParse;
    let interrupted = false;
    const spy = vi.spyOn(MarkdownParser.prototype, "createParse").mockImplementation(
      function (this: MarkdownParser, ...args: Parameters<typeof createParse>) {
        // Simulate being descheduled during the first non-empty parse.
        // The real parser and preview plugin do all of the rendering.
        if (!interrupted && args[0] instanceof DocInput && args[0].length > 0) {
          interrupted = true;
          vi.setSystemTime(Date.now() + 35);
        }
        return createParse.apply(this, args);
      },
    );
    try {
      const { container } = renderOverlay({
        markdown: "# Code `value`\n\n```ts\nconst x = 1;\n```",
      });
      const host = container.querySelector(".presentation-scroller")!;
      expect(host).toHaveTextContent("const x = 1;");
      expect(host.querySelector(".cm-live-preview-code-lang-badge")).toBeNull();
      act(() => {
        vi.advanceTimersToNextFrame();
      });
      expect(host.querySelector(".cm-live-preview-code-lang-badge")?.textContent).toBe("ts");
      expect(host.querySelector(".cm-live-preview-inline-code")?.textContent).toBe("value");
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("follows manual `---` slide separators and advances forward on click", async () => {
    const onExit = vi.fn();
    const rendered = renderOverlay({
      markdown: "Slide one\n\n---\n\nSlide two",
      onExit,
    });

    expect(counterOf(rendered.container)).toBe("1 / 2");

    const root = overlayRoot(rendered.container);
    await waitFor(() =>
      expect(slideText(rendered.container)).toContain("Slide one"),
    );

    fireEvent.click(root);
    expect(counterOf(rendered.container)).toBe("2 / 2");
    await waitFor(() =>
      expect(slideText(rendered.container)).toContain("Slide two"),
    );

    // Clicking the last slide neither advances nor exits — leaving the deck
    // is reserved for Escape and the exit button.
    fireEvent.click(root);
    expect(counterOf(rendered.container)).toBe("2 / 2");
    expect(root.classList.contains("presentation-overlay--exiting")).toBe(false);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("calls onExit when Escape is pressed", async () => {
    const onExit = vi.fn();
    const rendered = renderOverlay({
      markdown: "First\n\n---\n\nSecond",
      onExit,
    });

    fireEvent.keyDown(overlayRoot(rendered.container), { key: "Escape" });
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
  });

  it("paginates documents without separators via the auto path and stops on the last slide", async () => {
    const onExit = vi.fn();
    // jsdom has no layout, so the line-count heuristic fallback paginates:
    // each 8-line paragraph measures ~36px per line at the presentation
    // font, fitting two paragraphs per usable-height slide.
    const paragraph = (n: number) =>
      Array.from({ length: 8 }, (_, line) => `Paragraph ${n} line ${line}`).join(
        "\n",
      );
    const markdown = Array.from({ length: 24 }, (_, i) => paragraph(i)).join(
      "\n\n",
    );
    const rendered = renderOverlay({ markdown, onExit });

    expect(counterOf(rendered.container)).toBe("1 / 12");
    await waitFor(() =>
      expect(slideText(rendered.container)).toContain("Paragraph 0 line 0"),
    );

    const root = overlayRoot(rendered.container);
    for (let click = 0; click < 23; click++) {
      fireEvent.click(root);
    }
    expect(counterOf(rendered.container)).toBe("12 / 12");

    // The last slide ignores further clicks: no advance, no exit.
    fireEvent.click(root);
    expect(counterOf(rendered.container)).toBe("12 / 12");
    expect(root.classList.contains("presentation-overlay--exiting")).toBe(false);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("paginates an over-tall manual `---` section while short sections stay single slides", async () => {
    const markdown =
      "Intro\n\n---\n\n" +
      Array.from({ length: 24 }, (_, i) => paragraphBlock(i)).join("\n\n") +
      "\n\n---\n\nOutro";
    const rendered = renderOverlay({ markdown });
    const root = overlayRoot(rendered.container);

    // The tall middle section's 24 paragraph blocks pack two per slide under
    // the jsdom heuristic (12 slides); the short sections keep one slide each.
    expect(counterOf(rendered.container)).toBe("1 / 14");

    // A slide never crosses a `---` boundary: each holds exactly one section.
    for (let index = 0; index < 14; index++) {
      if (index === 0) {
        await waitFor(() =>
          expect(slideText(rendered.container)).toContain("Intro"),
        );
      } else if (index === 13) {
        await waitFor(() =>
          expect(slideText(rendered.container)).toContain("Outro"),
        );
      } else {
        await waitFor(() =>
          expect(slideText(rendered.container)).toContain(
            `Paragraph ${2 * (index - 1)} line 0`,
          ),
        );
      }
      const text = slideText(rendered.container);
      const sectionCount =
        (text.includes("Intro") ? 1 : 0) +
        (text.includes("Outro") ? 1 : 0) +
        (text.includes("Paragraph ") ? 1 : 0);
      expect(sectionCount, `slide ${index + 1}`).toBe(1);
      if (index > 0 && index < 13) fireEvent.click(root); // reveal the second paragraph
      fireEvent.click(root);
    }
  });

  it("paginates a leading over-tall manual section before a short one", async () => {
    const markdown =
      Array.from({ length: 24 }, (_, i) => paragraphBlock(i)).join("\n\n") +
      "\n\n---\n\nTail";
    const rendered = renderOverlay({ markdown });
    const root = overlayRoot(rendered.container);

    expect(counterOf(rendered.container)).toBe("1 / 13");

    for (let index = 0; index < 13; index++) {
      if (index === 12) {
        await waitFor(() =>
          expect(slideText(rendered.container)).toContain("Tail"),
        );
        expect(slideText(rendered.container)).not.toContain("Paragraph");
      } else {
        await waitFor(() =>
          expect(slideText(rendered.container)).toContain(
            `Paragraph ${2 * index} line 0`,
          ),
        );
        expect(slideText(rendered.container)).not.toContain("Tail");
        fireEvent.click(root);
      }
      fireEvent.click(root);
    }
  });

  it("navigates with arrow keys and clamps at the boundaries", () => {
    const markdown = ["One", "Two", "Three", "Four"]
      .map((label) => `${label} slide`)
      .join("\n\n---\n\n");
    const rendered = renderOverlay({ markdown });
    const root = overlayRoot(rendered.container);
    const counter = () => counterOf(rendered.container);

    expect(counter()).toBe("1 / 4");

    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(counter()).toBe("2 / 4");

    fireEvent.keyDown(root, { key: "ArrowDown" });
    expect(counter()).toBe("3 / 4");

    fireEvent.keyDown(root, { key: "ArrowLeft" });
    expect(counter()).toBe("2 / 4");

    fireEvent.keyDown(root, { key: "ArrowUp" });
    expect(counter()).toBe("1 / 4");

    // Boundary no-ops: neither the first nor the last slide wraps around.
    fireEvent.keyDown(root, { key: "ArrowUp" });
    expect(counter()).toBe("1 / 4");

    fireEvent.keyDown(root, { key: "ArrowRight" });
    fireEvent.keyDown(root, { key: "ArrowRight" });
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(counter()).toBe("4 / 4");

    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(counter()).toBe("4 / 4");
  });

  it("navigates by step, topic and endpoint without consuming system shortcuts", () => {
    const markdown = ["One", "Two", "Three", "Four"]
      .map((label) => `${label} slide`)
      .join("\n\n---\n\n");
    const rendered = renderOverlay({ markdown });
    const root = overlayRoot(rendered.container);
    const counter = () => counterOf(rendered.container);

    expect(counter()).toBe("1 / 4");

    // Sanity check that native dispatch reaches the overlay's keydown
    // handler: an arrow key is handled and prevented.
    expect(dispatchKey(root, "ArrowRight").defaultPrevented).toBe(true);
    expect(counter()).toBe("2 / 4");

    for (const [key, page] of [[" ", 3], ["PageDown", 4], ["PageUp", 3], ["Home", 1], ["End", 4]] as const) {
      expect(dispatchKey(root, key).defaultPrevented).toBe(true);
      expect(counter()).toBe(`${page} / 4`);
    }
    dispatchKey(root, " ", { shiftKey: true });
    expect(counter()).toBe("3 / 4");

    const save = dispatchKey(root, "s", { metaKey: true });
    expect(save.defaultPrevented).toBe(false);
    expect(counter()).toBe("3 / 4");
  });

  it("starts at the requested paragraph and returns from a talk to the same reading step", () => {
    const markdown = "# Start\n\nOne\n\n## Topic\n\nFirst\n\nSecond\n\nThird";
    const { container } = renderOverlay({
      markdown, initialMode: "reading", initialPosition: markdown.indexOf("Second"),
    });
    const root = overlayRoot(container);
    expect(root).toHaveAttribute("data-mode", "reading");
    expect(slideText(container)).toContain("Third");
    expect(container.querySelector(".stage-current")).toHaveTextContent("Second");
    dispatchKey(root, "m");
    expect(slideText(container)).toContain("Second");
    expect(slideText(container)).not.toContain("Third");
    dispatchKey(root, " ");
    dispatchKey(root, "m");
    expect(container.querySelector(".stage-current")).toHaveTextContent("Third");
    expect(slideText(container)).toContain("One");
  });

  it("keeps notes private, including when the current slide is copied", () => {
    const { container } = renderOverlay({ markdown: "# Topic\n\n<!-- notes: secret -->\n\nHello" });
    expect(container.textContent).not.toContain("secret");
    const root = overlayRoot(container);
    dispatchKey(root, "n");
    expect(container.querySelector("textarea")).toHaveValue("secret");
    expect(slideText(container)).not.toContain("secret");
    const control = container.querySelector("textarea")!;
    fireEvent.keyDown(control, { key: "m" });
    expect(root).toHaveAttribute("data-mode", "talk");
    fireEvent.keyDown(control, { key: "Escape" });
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("keeps tracking manual reading when a resize overlaps a pending scroll frame", () => {
    vi.useFakeTimers();
    try {
      const { container } = renderOverlay({
        markdown: "First\n\nSecond\n\nLast", initialMode: "reading",
      });
      const scroller = container.querySelector<HTMLElement>(".presentation-scroller .cm-scroller")!;
      const scrollToEnd = () => {
        dispatchWheel(scroller, 200);
        scroller.scrollTop = 200;
        fireEvent.scroll(scroller);
      };
      // The scroll schedules its measurement for the next frame, while
      // this frame's resize causes the viewport effect to be torn down.
      vi.stubGlobal("innerWidth", window.innerWidth + 120);
      requestAnimationFrame(scrollToEnd);
      fireEvent(window, new Event("resize"));
      act(() => { vi.advanceTimersToNextFrame(); });
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(container.querySelector(".stage-current")).toHaveTextContent("Last");
      dispatchWheel(scroller, -200);
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(container.querySelector(".stage-current")).toHaveTextContent("First");
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("does not change the slide on wheel input", async () => {
    // One tall paragraph forms a single vertically scrollable slide.
    const rendered = renderOverlay({ markdown: paragraphBlock(0) });
    const root = overlayRoot(rendered.container);
    await waitFor(() =>
      expect(slideText(rendered.container)).toContain("Paragraph 0 line 0"),
    );
    expect(counterOf(rendered.container)).toBe("1 / 1");

    // The wheel is never intercepted, so a scrollable slide scrolls
    // natively; the deck itself stays put in both directions.
    for (const deltaY of [-120, 120, 40, -40]) {
      const event = dispatchWheel(root, deltaY);
      expect(event.defaultPrevented, `deltaY=${deltaY}`).toBe(false);
      expect(counterOf(rendered.container), `deltaY=${deltaY}`).toBe("1 / 1");
    }
  });
});
