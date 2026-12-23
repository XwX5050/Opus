import type { Context } from "./content";

export type ReviewAction = "replace" | "insert";

export function reviewLabel(scope: Context["scope"], action: ReviewAction) {
  if (action === "replace") return scope === "selection" ? "替换选区" : "替换全文";
  return scope === "selection" ? "插入下方" : scope === "document" ? "插入文末" : "插入光标处";
}

// All providers share the same output contract. Only the captured editor can
// choose a range. A provider can supply text, never an offset, path or command.
export function reviewInstructions(context: Context): string[] {
  if (!context.editable) return ["当前只支持对话。直接提供回答或示例，不返回操作标签。"];
  const replace = context.scope !== "none" && context.text.length > 0;
  const location = context.scope === "selection" ? "选区下方" : context.scope === "document" ? "文末" : "光标处";
  const target = context.scope === "selection" ? "选区" : "全文";
  return [
    "默认用普通 Markdown 回答，包括解释、总结、创作或讨论如何修改。比如“这段怎么改更好？”是询问建议。意图或目标不清时，只问一个具体问题。",
    "明确要求修改或插入时才给一份改稿。比如“请把这段改得更自然”是要求修改。Opus 会先让用户预览，未经确认不会写入。不要声称已修改或保存。",
    ...(replace ? [
      `替换：润色、纠错、改写或翻译当前正文时，用 <opus-replace>完整的${target}新文本</opus-replace>。未要求改动的部分逐字保留，不能省略。若无法完整返回，请用户缩小选区。`,
    ] : ["没有可替换的正文，不要生成替换操作。"]),
    `插入：明确要求在${location}添加内容时，用 <opus-insert>仅新增的文本</opus-insert>。不能指定其他位置。`,
    "改稿只输出一个完整标签。内部是可以直接写入的原始 Markdown，外部不加说明或代码围栏。除非用户要求改变，保留语气、语言、缩进和标题、列表、链接、表格、公式、代码结构。修订先前的改稿也要给完整结果。",
  ];
}

export interface Reply {
  answer: string;
  review?: ReviewAction;
}

// Require one complete outer frame. Never extract a fragment from surrounding
// prose or a fenced example, and never promote a streaming delta to an edit.
export function parseReply(raw: string, context: Context): Reply {
  const text = raw.trim();
  if (!text) throw "empty";
  if (!/^<\/?opus-/i.test(text)) return { answer: raw };
  const frame = /^<opus-(replace|insert)>([\s\S]*)<\/opus-\1>$/.exec(text);
  if (!frame || /<\/?opus-(?:replace|insert)>/i.test(frame[2])) throw "invalidProposal";
  const review = frame[1] as ReviewAction;
  const answer = frame[2].replace(/^\r?\n|\r?\n$/g, "");
  if (!answer.trim() || !context.editable ||
    (review === "replace" && (context.scope === "none" || !context.text))) {
    throw "invalidProposal";
  }
  return { answer, review };
}
