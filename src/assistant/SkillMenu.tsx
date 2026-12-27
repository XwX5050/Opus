import { useEffect, useState } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import type { AssistantSkill, Provider } from "./types";
import type { SkillTag } from "./skills";

interface Props {
  port: DocumentPort;
  provider: Provider;
  selected: readonly SkillTag[];
  query: string;
  cursor: number;
  onPick: (skill: AssistantSkill) => void;
}

// Mounted only while the slash picker is open, keyed by agent. A delayed
// catalog cannot replace a newer query after closing or switching providers.
export default function SkillMenu({ port, provider, selected, query, cursor, onPick }: Props) {
  const [catalog, setCatalog] = useState<readonly AssistantSkill[] | null>();
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => live ? port.listAssistantSkills(provider) : null).then(
      result => { if (live) setCatalog(result); },
      () => { if (live) setCatalog(null); },
    );
    return () => { live = false; };
  }, [port, provider]);

  const needle = query.toLowerCase();
  const rank = (skill: AssistantSkill) => {
    const name = skill.name.toLowerCase();
    return name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3;
  };
  const items = (catalog ?? []).filter(item =>
    !selected.some(tag => tag.name === item.name) &&
    (item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle)))
    .sort((a, b) => rank(a) - rank(b));
  const active = items.length ? ((cursor % items.length) + items.length) % items.length : 0;
  useEffect(() => {
    document.getElementById("assistant-candidate")?.scrollIntoView?.({ block: "nearest" });
  }, [active, query, catalog]);

  return (
    <div className="assistant-menu assistant-skills">
      <header>技能<span>发送时附上所选技能的说明</span></header>
      <div id="assistant-skills" role="listbox" aria-label="选择技能">
        {!items.length && <p>{catalog === undefined ? "正在查找技能…" : !catalog ? "无法读取技能，请稍后重试。"
          : !catalog.length ? "未找到已安装的技能。" : "没有匹配的技能。按 Esc 保留输入的文字。"}</p>}
        {items.map((skill, i) => (
          <button type="button" role="option" key={skill.id} aria-selected={i === active}
            id={i === active ? "assistant-candidate" : undefined}
            aria-label={skill.name} title={[skill.name, skill.description].filter(Boolean).join("\n")}
            onMouseDown={event => event.preventDefault()} onClick={() => onPick(skill)}>
            <span><strong>{skill.name}</strong>{skill.description && <span>{skill.description}</span>}</span>
            <small>{skill.global ? "全局" : "当前 Agent"}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
