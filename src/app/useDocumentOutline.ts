import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import type { Text } from "@codemirror/state";
import type { OutlineNavigationRequest } from "../editor/MarkdownEditor";
import { collectOutlineParentIds, type OutlineHeading } from "../editor/outline";
import type { OutlinePublish } from "../editor/outlineExtension";

const empty: ReadonlySet<string> = new Set();

interface Publication {
  readonly tabId: string;
  readonly headings: ReadonlyArray<OutlineHeading>;
  readonly doc: Text;
  readonly complete: boolean;
}

/** Only collapse preferences need to survive a tab switch. Releasing the
 * previous tree also releases the document revision behind its offsets. */
export function useDocumentOutline(tabId: string | undefined, tabIdsKey: string) {
  const [published, setPublished] = useState<Publication | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const [navigation, setNavigation] = useState<OutlineNavigationRequest | null>(null);
  const sequence = useRef(0);
  const current = published?.tabId === tabId ? published : null;

  useEffect(() => {
    const open = new Set(tabIdsKey.split("\n"));
    setCollapsed((prev) => {
      if ([...prev.keys()].every((id) => open.has(id))) return prev;
      return new Map([...prev].filter(([id]) => open.has(id)));
    });
  }, [tabIdsKey]);

  useEffect(() => {
    setPublished((prev) => prev?.tabId === tabId ? prev : null);
    setNavigation(null);
  }, [tabId]);

  const publish: OutlinePublish = useCallback((headings, doc, complete) => {
    if (!tabId) return;
    const commit = () => {
      setPublished({ tabId, headings, doc, complete });
      if (!complete) return;
      // A partial tree omits valid descendants. Only prune on a full parse.
      setCollapsed((prev) => {
        const ids = prev.get(tabId);
        if (!ids?.size) return prev;
        const parents = collectOutlineParentIds(headings);
        const retained = new Set([...ids].filter((id) => parents.has(id)));
        return retained.size === ids.size ? prev : new Map(prev).set(tabId, retained);
      });
    };
    if (complete && doc.length > 128 * 1024) startTransition(commit);
    else commit();
  }, [tabId]);

  const toggle = useCallback((id: string) => {
    if (!tabId) return;
    setCollapsed((prev) => {
      const next = new Set(prev.get(tabId));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return new Map(prev).set(tabId, next);
    });
  }, [tabId]);

  const navigate = useCallback((heading: OutlineHeading) => {
    setNavigation({
      sequence: ++sequence.current,
      id: heading.id,
      from: heading.from,
      textFrom: heading.textFrom,
      doc: current?.doc ?? null,
    });
  }, [current]);

  const setAll = (ids: ReadonlySet<string>) => {
    if (tabId) setCollapsed((prev) => new Map(prev).set(tabId, ids));
  };

  return {
    headings: current?.headings ?? null,
    partial: current?.complete === false,
    collapsedIds: tabId ? collapsed.get(tabId) ?? empty : empty,
    navigation: current && navigation?.doc === current.doc ? navigation : null,
    publish,
    toggle,
    navigate,
    collapseAll: () => setAll(collectOutlineParentIds(current?.headings ?? [])),
    expandAll: () => setAll(empty),
  };
}
