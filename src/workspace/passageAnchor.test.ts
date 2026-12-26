import { describe, expect, it } from "vitest";
import { capturePassage, locatePassage, normalizePassageAnchor, passageContextScore } from "./passageAnchor";

function rangeOf(text: string, passage: string, start = 0) {
  const from = text.indexOf(passage, start);
  expect(from).toBeGreaterThanOrEqual(0);
  return { from, to: from + passage.length };
}

function anchorOf(text: string, passage: string, start = 0) {
  const { from, to } = rangeOf(text, passage, start);
  const anchor = capturePassage(text, from, to);
  expect(anchor).not.toBeNull();
  return anchor!;
}

describe("passage anchors", () => {
  it("preserves the exact LF and UTF-16 range, including whitespace and punctuation", () => {
    const passage = " 开始😀\n\tC++ [x.*] (1) e\u0301\n";
    const text = "🎈\n\n" + passage + "末尾";
    const anchor = anchorOf(text, passage);
    expect(anchor).toEqual({
      from: 4, to: 4 + passage.length, line: 3,
      head: passage, tail: "", before: "🎈\n\n", after: "末尾",
    });
    expect(locatePassage(text, anchor)).toEqual(rangeOf(text, passage));
    expect(normalizePassageAnchor(JSON.parse(JSON.stringify(anchor)))).toEqual(anchor);
    expect(normalizePassageAnchor(structuredClone(anchor))).toEqual(anchor);
  });

  it("finds a shifted or moved passage but never selects the replacement at an old offset", () => {
    const passage = "先算角动量\n再用能量守恒。";
    const original = "# 第三题\n\n" + passage + "\n\n## 小结";
    const anchor = anchorOf(original, passage);
    for (const changed of ["标题\n" + original, passage + "\n\n# 第三题", "## 结尾\n" + passage]) {
      expect(locatePassage(changed, anchor)).toEqual(rangeOf(changed, passage));
    }
    expect(locatePassage(original.replace("角动量", "加速度"), anchor)).toBeNull();
    expect(locatePassage("", anchor)).toBeNull();
  });

  it("prefers matching context over a new duplicate occupying the old offset", () => {
    const passage = "相同段";
    const original = "甲组：" + passage + "，甲的注释";
    const anchor = anchorOf(original, passage);
    const changed = "乙组：" + passage + "，乙的注释\n" + original;
    expect(changed.slice(anchor.from, anchor.to)).toBe(passage);
    expect(locatePassage(changed, anchor)).toEqual(rangeOf(changed, passage, anchor.to));
  });

  it("uses either adjacent side to distinguish identical passages and respects overlapping matches", () => {
    const original = "前言\n甲：内容（摘要）\n乙：内容（摘要）\n";
    const anchor = anchorOf(original, "内容", original.indexOf("乙"));
    expect(locatePassage(original, anchor)).toEqual(rangeOf(original, "内容", original.indexOf("乙")));
    const changed = "新增一行\n" + original.replace("乙：内容（摘要）", "乙：内容（已修改的注释）");
    expect(locatePassage(changed, anchor)).toEqual(rangeOf(changed, "内容", changed.indexOf("乙")));
    const overlap = anchorOf("banana!", "ana", 2);
    expect(locatePassage("longer banana!", overlap)).toEqual({ from: 10, to: 13 });
  });

  it("refuses to guess between equally plausible shifted copies", () => {
    const block = "左边".repeat(40) + "目标" + "右边".repeat(40);
    const anchor = anchorOf(block, "目标");
    expect(locatePassage(block + block, anchor)).toEqual(rangeOf(block, "目标"));
    expect(locatePassage("新增\n" + block + block, anchor)).toBeNull();
    expect(locatePassage("A目标B目标C", anchor)).toBeNull();
  });

  it("never uses half an emoji as evidence to break a tie", () => {
    const anchor = anchorOf("x目标😀", "目标");
    const changed = "a目标😄b目标c";
    expect(passageContextScore(changed, 1, 3, anchor)).toBe(0);
    expect(locatePassage(changed, anchor)).toBeNull();
  });

  it("does not redirect a deleted copy to the surviving passage", () => {
    const text = "a same x\nb same y";
    const first = anchorOf(text, "same");
    const second = anchorOf(text, "same", first.to);
    expect(first.repeated).toBe(true);
    expect(normalizePassageAnchor(second)?.repeated).toBe(true);
    expect(locatePassage("b same y", first)).toBeNull();
    expect(locatePassage("b same y", second)).toEqual({ from: 2, to: 6 });
    expect(locatePassage("c same z", first)).toBeNull();
    expect(locatePassage("c same z", second)).toBeNull();
    const original = "甲：题目（摘要）\n乙：题目（摘要）";
    const removed = anchorOf(original, "题目", original.indexOf("乙"));
    expect(locatePassage("甲：题目（摘要）", removed)).toBeNull();
    expect(locatePassage("same", anchorOf("same\nsame", "same"))).toBeNull();
  });

  it("bounds stored content without splitting emoji and detects edits in the omitted interior", () => {
    const passage = "A".repeat(127) + "😀" + "中".repeat(120_000) + "📝" + "z".repeat(63);
    const original = "🔥" + "x".repeat(47) + passage + "y".repeat(47) + "🧪";
    const anchor = anchorOf(original, passage);
    expect(anchor.head).toBe("A".repeat(127));
    expect(anchor.tail).toBe("z".repeat(63));
    expect(anchor.before).toBe("x".repeat(47));
    expect(anchor.after).toBe("y".repeat(47));
    expect(JSON.stringify(anchor).length).toBeLessThan(500);
    expect(normalizePassageAnchor(anchor)).toEqual(anchor);
    const changed = "🏠\n" + original;
    expect(locatePassage(changed, anchor)).toEqual(rangeOf(changed, passage));
    const middle = anchor.from + 1000;
    expect(locatePassage(original.slice(0, middle) + "错" + original.slice(middle + 1), anchor)).toBeNull();
  });

  it("round-trips selections around both sample limits without dropping a surrogate pair", () => {
    for (const size of [124, 125, 126, 127, 128, 129, 188, 189, 190, 191, 192, 193]) {
      const passage = "😀" + "字".repeat(size) + "🌱";
      const text = "前\n" + passage + "\n末";
      const anchor = anchorOf(text, passage);
      expect(anchor.head + anchor.tail).toBe(
        anchor.checksum === undefined ? passage : passage.slice(0, 128) + passage.slice(-64),
      );
      const shifted = "新增\n" + text;
      expect(locatePassage(shifted, anchor)).toEqual(rangeOf(shifted, passage));
    }
  });

  it("distinguishes long passages with identical ends, even under a dense run of overlapping candidates", () => {
    const padding = "a".repeat(12_000);
    const passage = padding + "X" + padding;
    const anchor = anchorOf(passage, passage);
    const changed = padding + "Y" + padding + "--" + passage;
    expect(locatePassage(changed, anchor)).toEqual(rangeOf(changed, passage));
    const overlap = "a".repeat(10_000) + passage + "a".repeat(10_000);
    expect(locatePassage(overlap, anchor)).toEqual({ from: 10_000, to: 10_000 + passage.length });
  });

  it("rejects invalid ranges and malformed session data, without retaining extra keys", () => {
    const text = "首行\n书😀签";
    const anchor = anchorOf(text, "书😀签");
    for (const [from, to] of [[0, 0], [-1, 1], [2, 1], [0, 99], [0.5, 1], [0, NaN], [4, 5], [5, 7]]) {
      expect(capturePassage(text, from, to)).toBeNull();
    }
    for (const value of [
      null, [], {}, "text", Object.create(anchor),
      ...[
        { from: -1 }, { from: 3.1 }, { to: Infinity }, { to: Number.MAX_SAFE_INTEGER },
        { to: anchor.from }, { line: 0 }, { line: 99 }, { line: 1 }, { line: "2" },
        { head: "" }, { head: 1 }, { head: "x".repeat(129) }, { head: "x\ud800yz" },
        { head: "x\u0000yz" }, { tail: "x" }, { before: false }, { before: "bad\r" },
        { before: "x".repeat(49) }, { after: "x".repeat(49) }, { after: "\udc00" },
        { checksum: -1 }, { checksum: 1.5 }, { checksum: "0" }, { repeated: "yes" },
      ].map((fields) => ({ ...anchor, ...fields })),
    ]) {
      expect(normalizePassageAnchor(value)).toBeNull();
      expect(locatePassage(text, value as typeof anchor)).toBeNull();
    }
    expect(normalizePassageAnchor({ ...anchor, untrusted: "discard" })).toEqual(anchor);
    const long = anchorOf("a".repeat(2048), "a".repeat(2048));
    expect(normalizePassageAnchor({ ...long, checksum: undefined })).toBeNull();
    expect(normalizePassageAnchor({ ...long, checksum: 2 ** 32 })).toBeNull();
    expect(normalizePassageAnchor({ ...long, tail: "" })).toBeNull();
  });
});
