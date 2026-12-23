import { describe, expect, it } from "vitest";
import { menuTrigger, replaceText, withoutSkills, type SkillTag } from "./skills";

const tag: SkillTag = { id: "abc", name: "style", provider: "codex", from: 2 };

describe("skill mentions", () => {
  it("recognizes a Chinese sentence and preserves text beyond the caret", () => {
    const draft = { text: "请用/st修改后半句", skills: [] };
    expect(menuTrigger(draft, 5)).toEqual({ kind: "skill", query: "st", from: 2 });
    const next = replaceText(draft, 2, 5, "/style", tag);
    expect(next.text).toBe("请用/style修改后半句");
    expect(menuTrigger(next, 8)).toBeNull();
    const again = replaceText(next, 8, 8, "/");
    expect(menuTrigger(again, 9)).toEqual({ kind: "skill", query: "", from: 8 });
  });

  it("keeps ranges in order and drops only confirmed mentions when changing provider", () => {
    const draft = { text: "先/后/style和 /literal", skills: [{ ...tag, from: 3 }] };
    const next = replaceText(draft, 1, 2, "/edit", { ...tag, name: "edit", id: "2", from: 1 });
    expect(next.skills.map(s => s.from)).toEqual([1, 7]);
    expect(withoutSkills(next)).toBe("先后和 /literal");
    expect(replaceText(next, 1, 6, "")).toEqual({ text: "先后/style和 /literal", skills: [tag] });
  });

  it("does not confuse paths, URLs, email, fractions or @ queries with skill requests", () => {
    for (const text of ["https://example.com", "a@b.org", "1/4", "api/route", "/usr/local", "a//b"]) {
      expect(menuTrigger({ text, skills: [] }, text.length)).toBeNull();
    }
    const text = "见 @资料/观测";
    expect(menuTrigger({ text, skills: [] }, text.length)).toEqual({ kind: "file", query: "资料/观测", from: 2 });
  });
});
