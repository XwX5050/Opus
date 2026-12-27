import { useEffect } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import type { DocumentSnapshot } from "../document/types";
import { detectPathPlatform } from "../document/platform";
import Glyph from "./AssistantGlyph";
import { relativeKey, type useReferenceIndex } from "./referenceIndex";
import type { ReferenceLink } from "./content";
import { assistantTitle } from "./types";

export interface Sources {
  tabId: string;
  port: DocumentPort;
  documents: () => readonly DocumentSnapshot[];
  workspace: string | null;
}

export type ReferenceIndex = ReturnType<typeof useReferenceIndex>;

// Pin unsaved buffers at send time. A new edit while the assistant decides
// what to read must not silently change an authorized reference.
export function referenceReader(source: Sources, files: readonly ReferenceLink[]) {
  const { workspace, port } = source;
  const snapshots = new Map<string, string>();
  if (workspace && files.length) {
    const platform = detectPathPlatform();
    const selected = new Map(files.filter(file => file.excerpt === undefined)
      .map(file => [relativeKey(workspace, workspace + "/" + file.path, platform), file.path]));
    for (const doc of source.documents()) {
      if (!doc.path || doc.status === "missing") continue;
      const key = relativeKey(workspace, doc.path, platform);
      const path = key && selected.get(key);
      if (path) snapshots.set(path, doc.text);
    }
  }
  return async (path: string) => {
    if (!workspace || !files.some(file => file.path === path && file.excerpt === undefined)) throw "referenceRead";
    const snapshot = snapshots.get(path);
    if (snapshot !== undefined) return snapshot;
    try { return await port.readReference(workspace, path); }
    catch { throw "referenceRead"; }
  };
}

export default function References({ source, index, attached, query, cursor, onPick }: {
  source: Sources; index: ReferenceIndex; attached: readonly ReferenceLink[];
  query: string; cursor: number; onPick: (file: ReferenceLink) => void;
}) {
  const { workspace, tabId } = source;
  const open = new Set<string>();
  const omit = new Set<string>();
  if (workspace) {
    const platform = detectPathPlatform();
    for (const tab of source.documents()) {
      const key = tab.path && relativeKey(workspace, tab.path, platform);
      if (key) (tab.id === tabId ? omit : open).add(key);
    }
    for (const file of attached) {
      const key = relativeKey(workspace, workspace + "/" + file.path, platform);
      if (key) omit.add(key);
    }
  }
  const items = index?.search(query, omit, open) ?? [];
  const active = items.length ? ((cursor % items.length) + items.length) % items.length : 0;
  useEffect(() => {
    document.getElementById("assistant-candidate")?.scrollIntoView?.({ block: "nearest" });
  }, [active, query, index]);

  return (
    <div className="assistant-menu assistant-references" role="listbox" id="assistant-references" aria-label="引用笔记">
      {!items.length && <p>{!workspace ? "请先打开文件夹，再引用工作区中的笔记。"
        : index === undefined ? "正在查找笔记…" : !index ? `无法列出工作区文件，请重新打开 ${assistantTitle}。`
        : "没有匹配的笔记"}</p>}
      {items.map((item, i) => (
        <button type="button" key={item.path} role="option" aria-selected={i === active} title={item.path}
          id={i === active ? "assistant-candidate" : undefined}
          onMouseDown={e => e.preventDefault()} onClick={() => onPick({ path: item.path })}>
          <Glyph icon="doc" /><span>{item.name}</span><small>{item.folder || (open.has(item.key) ? "已打开" : "工作区")}</small>
        </button>
      ))}
      {index?.truncated && <p>工作区较大，仅列出部分笔记。</p>}
    </div>
  );
}
