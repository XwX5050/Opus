import { useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceSearchMatch } from "../document/DocumentPort";
import { findTabByPath } from "../document/externalChanges";
import { detectPathPlatform } from "../document/platform";
import type { SearchNavigationRequest } from "../editor/MarkdownEditor";
import type { useAppController } from "./useAppController";

/** A saved-file match targets one tab, even if two open requests race. */
export function useSearchNavigation(controller: ReturnType<typeof useAppController>) {
  const sequence = useRef(0);
  const [request, setRequest] = useState<(SearchNavigationRequest & { tabId: string }) | null>(null);
  useLayoutEffect(() => () => { sequence.current++; }, [controller.workspace?.path]);

  const openResult = async (match: WorkspaceSearchMatch) => {
    const token = ++sequence.current;
    const current = () => sequence.current === token;
    const existing = findTabByPath(controller.state, match.path, detectPathPlatform());
    const tabId = existing?.id ?? await controller.openPath(match.path, current);
    if (!tabId || !current()) return;
    if (existing) controller.activate(tabId);
    const translation = controller.translationOf(tabId);
    if (translation?.visible && translation.state.phase === "ready") {
      controller.toggleTranslation(tabId);
    }
    const column = match.previewColumn ?? match.column;
    setRequest({
      sequence: token,
      tabId,
      line: match.line,
      column: match.column,
      text: [...match.text].slice(column, column + match.matchLength).join(""),
    });
  };

  return {
    openResult,
    navigation: request?.tabId === controller.state.activeId ? request : null,
    consume: (token: number) => setRequest((prev) => prev?.sequence === token ? null : prev),
  };
}
