import { useEffect, useRef, useState, type RefObject } from "react";
import { Transaction, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { DocumentSnapshot } from "../document/types";
import { afterComposition } from "../editor/editorSync";
import { revealTablePassage } from "../editor/tableWidgets";
import {
  hasBookmark, hasPassageBookmark, isBookmarkPathUnder, sameBookmarkRoot,
  toggleBookmark, togglePassageBookmark, type Bookmark,
} from "../workspace/bookmarks";
import { capturePassage, locatePassage, type PassageAnchor } from "../workspace/passageAnchor";
import type { ContextMenuItem } from "./ContextMenu";
import type { useAppController } from "./useAppController";

type Controller = ReturnType<typeof useAppController>;
type Span = { from: number; to: number };

interface Options {
  controller: Controller;
  active?: DocumentSnapshot;
  view: EditorView | null;
  translated: boolean;
  translating: boolean;
  navigation: RefObject<number>;
  openFile(path: string): Promise<string | null>;
  report(message: string | null): void;
}

const missing = "原文已变化，无法确定书签位置。请重新选择这段文字并添加书签。";

export function useDocumentBookmarks({
  controller, active, view, translated, translating, navigation, openFile, report,
}: Options) {
  const root = controller.workspace?.path;
  const scope = (path: string) => root && isBookmarkPathUnder(path, root) ? root : null;
  const { bookmarks, setBookmarks } = controller;
  const [pending, setPending] = useState<{ tab: string; doc: Text; anchor?: PassageAnchor } | null>(null);
  const [jump, setJump] = useState<{ tab: string; id: string; ticket: number } | null>(null);
  const live = useRef(view);
  live.current = view;

  // Untitled notes need a durable path. A cancelled Save As never creates
  // a bookmark, and a later edit cannot retarget an earlier request.
  useEffect(() => {
    if (!pending) return;
    setPending(null);
    if (active?.id !== pending.tab || !active.path || pending.doc !== view?.state.doc) return;
    const path = active.path;
    const folder = scope(path);
    const anchor = pending.anchor;
    setBookmarks(items => {
      if (!anchor) return hasBookmark(items, folder, "file", path) ? items : toggleBookmark(items, folder, "file", path);
      const text = pending.doc.toString();
      return hasPassageBookmark(items, folder, path, anchor, text)
        ? items : togglePassageBookmark(items, folder, path, anchor, text);
    });
  }, [pending, active, view, root, setBookmarks]);

  // Undefined means the whole file. Null explicitly marks a selection
  // that cannot be tied to its source, such as a rendered table link.
  function menuItem(span: Span | null | undefined): ContextMenuItem {
    const path = active?.path;
    const folder = path ? scope(path) : null;
    const doc = view?.state.doc;
    const selected = span !== undefined;
    // Use the exact LF-normalized revision that owns the selection, even
    // during a same-length external replacement or a pending React update.
    const text = span && doc && !translated ? doc.toString() : "";
    const anchor = span && text ? capturePassage(text, span.from, span.to) : null;
    const marked = path && (anchor
      ? hasPassageBookmark(bookmarks, folder, path, anchor, text)
      : !selected && hasBookmark(bookmarks, folder, "file", path));
    return {
      id: "bookmark",
      label: (marked ? "移除书签" : "添加书签") + (selected ? "（所选内容）" : ""),
      disabled: !active || !doc || !!active.pendingSave || translating,
      onSelect: async () => {
        if (!active || !doc || live.current !== view || view?.state.doc !== doc) return;
        if (selected && !anchor) {
          report(translated ? "请切换到原文后再添加选段书签。" : "请选取一段能在原文中定位的文字。");
          return;
        }
        report(null);
        if (!path) {
          if (await controller.saveAs(active.id)) setPending({ tab: active.id, doc, anchor: anchor ?? undefined });
          return;
        }
        setBookmarks(items => anchor
          ? togglePassageBookmark(items, folder, path, anchor, text)
          : toggleBookmark(items, folder, "file", path));
      },
    };
  }

  const openPassage = async (item: Bookmark) => {
    if (item.kind !== "passage" || !item.anchor) return;
    report(null);
    const opening = openFile(item.value);
    const ticket = navigation.current;
    const tab = await opening;
    if (tab && navigation.current === ticket) setJump({ tab, id: item.id, ticket });
  };

  useEffect(() => {
    if (!jump) return;
    const item = bookmarks.find(entry => entry.id === jump.id);
    if (navigation.current !== jump.ticket || active?.id !== jump.tab || !active.path ||
        !item?.anchor || !sameBookmarkRoot(active.path, item.value)) {
      setJump(null);
      return;
    }
    if (!view) return;
    if (translating) {
      report("请在翻译结束后打开原文书签。");
      setJump(null);
      return;
    }
    if (translated) {
      controller.toggleTranslation(active.id);
      return;
    }
    const anchor = item.anchor;
    return afterComposition(view, () => {
      setJump(null);
      if (live.current !== view || navigation.current !== jump.ticket) return;
      const doc = view.state.doc;
      const text = doc.toString();
      const range = locatePassage(text, anchor);
      if (!range) {
        report(missing);
        return;
      }
      const { from, to } = range;
      view.dispatch({
        selection: { anchor: from, head: to },
        annotations: Transaction.addToHistory.of(false),
        effects: EditorView.scrollIntoView(from, { y: "center" }),
      });
      view.focus();
      // A virtualized table may only mount after the scroll has been measured.
      view.requestMeasure({
        read: () => view.state.doc === doc && navigation.current === jump.ticket,
        write: current => {
          if (current && view.hasFocus && live.current === view) revealTablePassage(view, from, to);
        },
      });
      const refreshed = capturePassage(text, from, to);
      if (refreshed && (from !== anchor.from || refreshed.line !== anchor.line)) {
        setBookmarks(items => items.map(entry => entry === item ? { ...entry, anchor: refreshed } : entry));
      }
    });
  }, [jump, active, view, translated, translating, bookmarks, setBookmarks, navigation, report, controller.toggleTranslation]);

  return { menuItem, openPassage };
}
