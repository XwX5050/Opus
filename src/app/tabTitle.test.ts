import { describe, expect, it } from "vitest";
import { fitTabTitle } from "./tabTitle";

describe("fitTabTitle", () => {
  it("keeps an exact fit unchanged and measures variable-width characters", () => {
    const fits = (name: string) => name.replaceAll("W", "WWW").length <= 12;
    expect(fitTabTitle("iiiiiiiii.md", fits)).toBe("iiiiiiiii.md");
    expect(fitTabTitle("WWWWWWWWW.md", fits)).toBe("W…W.md");
  });

  it("keeps both ends of the stem and the original Markdown extension", () => {
    expect(fitTabTitle("操作系统课程设计实验报告终稿.md", name => name.length <= 10))
      .toBe("操作系统…终稿.md");
    expect(fitTabTitle("Project-revision-2026.MARKDOWN", name => name.length <= 15))
      .toBe("Pro…26.MARKDOWN");
    expect(fitTabTitle("0123456789", name => name.length <= 6)).toBe("012…89");
  });

  it("does not split an emoji sequence or a combining accent", () => {
    const start = "👩🏽‍💻";
    const end = "e\u0301";
    const expected = start + "…" + end + ".md";
    expect(fitTabTitle(start + "文档标题很长" + end + ".md", name => name.length <= expected.length))
      .toBe(expected);
  });
});
