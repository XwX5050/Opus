import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markdownLanguageExtension } from "./editorExtensions";
import type { OutlineHeading } from "./outline";
import { outlinePublisherExtension } from "./outlineExtension";
import type { MarkdownSyntaxMode } from "./performanceMode";

describe("outlinePublisherExtension", () => {
  let host: HTMLDivElement;
  let view: EditorView | null;
  let published: ReadonlyArray<ReadonlyArray<OutlineHeading>>;
  let publishedDocs: Text[];
  let complete: boolean[];
  let languageCompartment!: Compartment;

  beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    view = null;
    published = [];
    publishedDocs = [];
    complete = [];
  });

  afterEach(() => {
    view?.destroy();
    host.remove();
    vi.useRealTimers();
  });

  const createView = (doc: string, syntax: MarkdownSyntaxMode = "full") => {
    languageCompartment = new Compartment();
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          languageCompartment.of(markdownLanguageExtension(syntax)),
          outlinePublisherExtension(
            (headings, revision, done = true) => {
              published = [...published, headings];
              publishedDocs = [...publishedDocs, revision];
              complete.push(done);
            },
            { debounceMs: 120, parseSliceMs: 20 },
          ),
        ],
      }),
    });
    return view;
  };

  it("publishes the initial outline", async () => {
    createView("# One");

    await vi.runAllTimersAsync();

    expect(published).toHaveLength(1);
    expect(published[0].map((heading) => heading.text)).toEqual(["One"]);
  });

  it("publishes a usable prefix before finishing a large outline and discards obsolete work", async () => {
    const editor = createView("# First\n\n" + "paragraph text\n\n".repeat(12_000) + "# Last", "core");
    await vi.advanceTimersByTimeAsync(0);
    expect(complete).toEqual([false]);
    expect(published[0].map((item) => item.text)).toEqual(["First"]);
    expect(publishedDocs[0]).toBe(editor.state.doc);
    editor.dispatch({ changes: { from: 2, to: 7, insert: "Changed" } });
    await vi.runAllTimersAsync();
    expect(complete.at(-1)).toBe(true);
    expect(published.at(-1)?.map((item) => item.text)).toEqual(["Changed", "Last"]);
    expect(publishedDocs.slice(1).every((doc) => doc === editor.state.doc)).toBe(true);
  });

  it("defers parsing a pending outline until composition ends", async () => {
    const editor = createView("# One");
    editor.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(150);
    expect(published).toHaveLength(0);
    editor.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await vi.runAllTimersAsync();
    expect(publishedDocs).toEqual([editor.state.doc]);
  });

  it("recomputes after a core→full language reconfigure without a pseudo Setext heading", async () => {
    const editor = createView(
      "---\ntitle: note\n---\n\n# One",
      "core",
    );
    await vi.runAllTimersAsync();

    expect(published.at(-1)?.map((heading) => heading.text)).toEqual(["One"]);
    published = [];

    editor.dispatch({
      effects: languageCompartment.reconfigure(
        markdownLanguageExtension("full"),
      ),
    });
    await vi.runAllTimersAsync();

    expect(published.length).toBeGreaterThan(0);
    expect(published.at(-1)?.map((heading) => heading.text)).toEqual(["One"]);
  });

  it("coalesces rapid document changes and publishes only the latest tree", async () => {
    const editor = createView("# One");
    await vi.runAllTimersAsync();
    published = [];

    editor.dispatch({ changes: { from: editor.state.doc.length, insert: "\n## Two" } });
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: "\n### Three" } });
    editor.dispatch({ changes: { from: 2, to: 5, insert: "Final" } });
    await vi.advanceTimersByTimeAsync(119);
    expect(published).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);

    expect(published).toHaveLength(1);
    expect(published[0][0].text).toBe("Final");
    expect(published[0][0].children[0].children[0].text).toBe("Three");
  });

  it("stamps every publish with the exact doc revision it was extracted from", async () => {
    const editor = createView("# One");
    await vi.runAllTimersAsync();

    expect(publishedDocs).toHaveLength(1);
    expect(publishedDocs[0]).toBe(editor.state.doc);

    editor.dispatch({ changes: { from: 0, insert: "intro\n" } });
    await vi.runAllTimersAsync();

    const latest = publishedDocs.at(-1);
    expect(latest).toBe(editor.state.doc);
    expect(latest).not.toBe(publishedDocs[0]);
  });

  it("does not publish scheduled work after the editor is destroyed", async () => {
    const editor = createView("# One");
    editor.destroy();
    view = null;

    await vi.runAllTimersAsync();

    expect(published).toHaveLength(0);
  });

  it("publishes an empty outline when the last heading is removed", async () => {
    const editor = createView("# One");
    await vi.runAllTimersAsync();
    published = [];

    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: "plain text" },
    });
    await vi.runAllTimersAsync();

    expect(published).toEqual([[]]);
  });
});
