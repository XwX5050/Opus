import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorState } from "@codemirror/state";
import { standardKeymap } from "@codemirror/commands";
import { openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { SearchIcon } from "../app/icons";
import { searchPanelExtensions } from "../editor/searchPanelTheme";
import Glyph from "./AssistantGlyph";
import { MAX_PROMPT_BYTES, referenceLabel, type Reference } from "./content";

interface Props {
  file: Reference;
  oversized: boolean;
  onSelect: (excerpt: Reference) => boolean;
  onClose: () => void;
}

export default function ReferencePreview({ file, oversized, onSelect, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [selected, setSelected] = useState(0);
  const [tooLong, setTooLong] = useState(false);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    // Render visible lines only. Never load images, parse Markdown or attach
    // the editor's file, write, drop or assistant commands to this snapshot.
    const view = new EditorView({
      parent: host.current!,
      doc: file.text,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.contentAttributes.of({ "aria-label": "引用内容" }),
        EditorView.lineWrapping, drawSelection(),
        search({ top: true }), searchPanelExtensions,
        keymap.of([...standardKeymap, ...searchKeymap]),
        EditorView.updateListener.of(update => {
          if (!update.selectionSet) return;
          const { from, to } = update.state.selection.main;
          setSelected(to - from);
          setTooLong(false);
        }),
      ],
    });
    editor.current = view;
    view.focus();
    return () => {
      editor.current = null;
      view.destroy();
      modal.close();
    };
  }, [file]);

  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const confirm = () => {
    const state = editor.current?.state;
    if (!state || state.selection.main.empty) return;
    const { from, to } = state.selection.main;
    if (to - from > MAX_PROMPT_BYTES || !onSelect({
      name: file.name, text: state.sliceDoc(from, to), excerpt: true,
    })) {
      setTooLong(true);
      return;
    }
    close();
  };

  return createPortal(
    <dialog ref={dialog} className="reference-preview" aria-label="引用预览"
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => event.stopPropagation()}>
      <header>
        <Glyph icon="doc" /><strong title={file.name}>{referenceLabel(file)}</strong>
        <button type="button" className="icon-button" title="查找" aria-label="查找引用内容"
          onClick={() => { if (editor.current) openSearchPanel(editor.current); }}>
          <SearchIcon size={16} />
        </button>
        <button type="button" className="icon-button" aria-label="关闭预览" onClick={close}>
          <Glyph icon="remove" />
        </button>
      </header>
      <div className="reference-text" ref={host} />
      <footer>
        <span role="status">{tooLong ? "选区仍然过长，请缩小选区或减少其他内容。"
          : selected ? `已选 ${selected.toLocaleString("zh-CN")} 个字符`
          : oversized ? "长文可以按页读取，也可选中需要的片段。"
          : "只读预览。选中文字可改为仅引用选区。"}</span>
        <button type="button" className="button-primary" disabled={!selected || tooLong}
          onClick={confirm}>引用选区</button>
      </footer>
    </dialog>,
    document.body,
  );
}
