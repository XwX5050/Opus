import type { AssistantSkill, Provider } from "./types";

// Draft text stays copyable. Only explicitly confirmed ranges carry an ID.
// Typing or pasting a literal "/name" never grants access to that skill.
export interface SkillTag extends Pick<AssistantSkill, "id" | "name"> {
  from: number;
  provider: Provider;
}

export interface SkillText {
  text: string;
  skills: readonly SkillTag[];
}

export const skillLabelClass = (name: string) =>
  /^[a-z0-9._-]+$/i.test(name) && /[a-z]/.test(name) ? "assistant-skill-latin" : "";

export const skillEnd = (tag: SkillTag) => tag.from + tag.name.length + 1;

export function replaceText(draft: SkillText, from: number, to: number, insert: string, skill?: SkillTag): SkillText {
  const delta = insert.length - (to - from);
  const skills = draft.skills.filter(tag => skillEnd(tag) <= from);
  if (skill) skills.push(skill);
  for (const tag of draft.skills) {
    if (tag.from >= to) skills.push({ ...tag, from: tag.from + delta });
  }
  return { text: draft.text.slice(0, from) + insert + draft.text.slice(to), skills };
}

export function withoutSkills(draft: SkillText): string {
  let text = draft.text;
  for (const tag of [...draft.skills].reverse()) {
    text = text.slice(0, tag.from) + text.slice(skillEnd(tag));
  }
  return text;
}

// Match only the active fragment, including immediately after a previous chip.
// Leave URLs, fractional numbers, file paths and @folder/file queries intact.
export function menuTrigger(draft: SkillText, end: number) {
  let start = 0;
  for (const skill of draft.skills) {
    if (end <= skill.from) break;
    if (end < skillEnd(skill)) return null;
    start = skillEnd(skill);
  }
  const prefix = draft.text.slice(start, end);
  const file = prefix.match(/(?:^|[^\w.+%-])@([^@\r\n]*)$/);
  const slash = prefix.match(/(?:^|[\s（(，。！？：、；\[\p{Script=Han}])\/([\p{L}\p{N}._-]*)$/u);
  if (slash && (!file || /\s/u.test(file[1]))) {
    return { kind: "skill", query: slash[1], from: end - slash[1].length - 1 } as const;
  }
  return file ? { kind: "file", query: file[1], from: end - file[1].length - 1 } as const : null;
}
