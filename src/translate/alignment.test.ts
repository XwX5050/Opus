import { describe, expect, it } from "vitest";
import { translateDocument } from "./translate";
import { DEFAULT_TRANSLATION_SETTINGS } from "./types";
import { alignedOffset, translationAlignment, type TranslationAlignment } from "./alignment";
import { splitMarkdownSegments } from "./segments";

describe("translation anchors", () => {
  it("uses the editor's LF offsets for CRLF input and mixed newlines in the reply", () => {
    const text = "One\r\n\r\nTwo\r\n\r\nThree";
    const map = translationAlignment(splitMarkdownSegments(text), ["一\r\n", "第二段\n", "第三段"]);
    expect(alignedOffset(map, "One\n\nTwo\n\n".length, false)).toBe("一\n\n第二段\n\n".length);
    expect(alignedOffset(map, "一\n\n第二段\n\n".length, true)).toBe("One\n\nTwo\n\n".length);
  });

  it("maps both ways using actual provider results and untouched protected blocks", async () => {
    const original = "A longer first paragraph.\n\n```js\nx()\n```\n\nFinal thought.";
    let alignment: TranslationAlignment | undefined;
    const result = await translateDocument({
      translateSegments: async (_, blocks) =>
        blocks.map(block => block.includes("first") ? "短句。\n另起一行。" : "最后。"),
    }, DEFAULT_TRANSLATION_SETTINGS, original, {
      onAlignment: map => { alignment = map; },
    });
    expect(alignment).toBeDefined();
    expect(alignedOffset(alignment!, original.indexOf("x()"), false)).toBe(result.indexOf("x()"));
    expect(alignedOffset(alignment!, original.indexOf("Final"), false)).toBe(result.indexOf("最后"));
    expect(alignedOffset(alignment!, result.indexOf("最后"), true)).toBe(original.indexOf("Final"));
    expect(alignedOffset(alignment!, original.length, false)).toBe(result.length);
  });
});
