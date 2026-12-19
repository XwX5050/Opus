import { useEffect, useState } from "react";
import { collectWorkspaceFiles } from "../app/fileSwitcher";
import type { DocumentPort } from "../document/DocumentPort";
import type { DocumentSnapshot } from "../document/types";
import { normalizePathKey } from "../document/documentReducer";
import { detectPathPlatform } from "../document/platform";
import Glyph from "./AssistantGlyph";
import { MAX_CONTEXT, type Reference } from "./content";

interface Choice {
  name: string;
  tab?: string;
  path?: string;
  description: string;
}

export interface Sources {
  tabId: string;
  port: DocumentPort;
  documents: () => readonly DocumentSnapshot[];
  workspace: string | null;
}

const key = (path: string) => normalizePathKey(path, detectPathPlatform());

function choices(source: Sources, files: string[]) {
  const tabs = source.documents();
  const paths = new Set(tabs.flatMap(t => t.path ? [key(t.path)] : []));
  const items: Choice[] = tabs.filter(t => t.id !== source.tabId)
    .map(t => ({ name: t.title, tab: t.id, description: "已打开" }));
  for (const path of files) {
    if (paths.has(key(path))) continue;
    const relative = path.slice((source.workspace?.length ?? 0) + 1).split(/[\\/]/);
    const name = relative.pop()!;
    items.push({ name, path, description: relative.join("/") || "工作区" });
  }
  return items;
}

export default function References({ source, query, cursor, onPick, onError }: {
  source: Sources; query: string; cursor: number;
  onPick: (file: Reference) => void; onError: (message: string) => void;
}) {
  const { port, workspace, tabId } = source;
  const [files, setFiles] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    void collectWorkspaceFiles(port, workspace, 1000, () => cancelled).then(
      list => { if (!cancelled) setFiles(list); },
      () => { if (!cancelled) setError(true); },
    );
    return () => { cancelled = true; };
  }, [port, workspace, tabId]);

  const items = choices(source, files).filter(item =>
    (item.name + " " + item.description).toLowerCase().includes(query.toLowerCase())).slice(0, 24);
  const index = items.length ? ((cursor % items.length) + items.length) % items.length : 0;
  useEffect(() => {
    document.getElementById("assistant-candidate")?.scrollIntoView?.({ block: "nearest" });
  }, [index, query]);

  const pick = async (choice: Choice, button: HTMLButtonElement) => {
    if (reading) return;
    setReading(true);
    try {
      const doc = choice.tab ? source.documents().find(t => t.id === choice.tab) : await port.openPath(choice.path!);
      // Discard a slow file read after Escape, a tab change or a new query.
      if (!button.isConnected) return;
      if (!doc) onError("这篇笔记已关闭，请重新选择。");
      else if (doc.text.length > MAX_CONTEXT) onError("这篇笔记过长，请在正文里选中要引用的段落。");
      else onPick({ name: choice.name, text: doc.text });
    } catch {
      if (button.isConnected) onError("无法读取这篇笔记，请检查文件后重试。");
    } finally {
      if (button.isConnected) setReading(false);
    }
  };

  return (
    <div className="assistant-menu assistant-references" role="listbox" id="assistant-references" aria-label="引用笔记">
      {items.length === 0 && <p>{error ? "无法列出工作区文件" : "没有匹配的笔记"}</p>}
      {items.map((item, i) => (
        <button type="button" key={item.path ?? item.tab} role="option" aria-selected={i === index}
          id={i === index ? "assistant-candidate" : undefined} disabled={reading}
          onMouseDown={e => e.preventDefault()} onClick={event => void pick(item, event.currentTarget)}>
          <Glyph icon="doc" /><span>{item.name}</span><small>{item.description}</small>
        </button>
      ))}
    </div>
  );
}
