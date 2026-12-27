import { useLayoutEffect, useRef, type RefObject } from "react";
import { EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, invertedEffects } from "@codemirror/commands";
import { Decoration, EditorView, keymap, WidgetType } from "@codemirror/view";
import { skillEnd, skillLabelClass, type SkillTag, type SkillText } from "./skills";
import { assistantInputLabel } from "./types";

class SkillChip extends WidgetType {
  constructor(readonly tag: SkillTag) { super(); }

  eq(other: SkillChip) {
    return this.tag.id === other.tag.id && this.tag.from === other.tag.from;
  }

  toDOM(view: EditorView) {
    const { tag } = this;
    const chip = document.createElement("span");
    chip.className = "assistant-skill-chip " + skillLabelClass(tag.name);
    chip.contentEditable = "false";
    const label = document.createElement("span");
    label.textContent = tag.name;
    label.title = tag.name;
    // A masked copy blurs just the covered letters, including in WKWebView.
    // Keep it out of the accessibility tree, clipboard and editor content.
    const blur = document.createElement("span");
    blur.className = "assistant-skill-blur";
    blur.setAttribute("aria-hidden", "true");
    blur.dataset.label = tag.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.setAttribute("aria-label", "移除技能 " + tag.name);
    remove.onmousedown = event => event.preventDefault();
    remove.onclick = () => {
      if (view.compositionStarted) return;
      view.focus();
      view.dispatch({
        changes: { from: tag.from, to: skillEnd(tag) },
        selection: { anchor: tag.from },
        userEvent: "delete",
      });
    };
    chip.append(label, blur, remove);
    return chip;
  }
}

const setTags = StateEffect.define<readonly SkillTag[]>();
const decorate = (tags: readonly SkillTag[]) => ({
  tags,
  marks: Decoration.set(tags.map(tag =>
    Decoration.replace({ widget: new SkillChip(tag) }).range(tag.from, skillEnd(tag)))),
});

// Atomic ranges let normal selection, deletion and cursor movement treat a
// confirmed skill as one unit. No scanning the text to infer a new selection.
const chips = StateField.define<ReturnType<typeof decorate>>({
  create: () => decorate([]),
  update(value, tr) {
    const reset = tr.effects.find(e => e.is(setTags));
    if (reset) return decorate(reset.value);
    if (!tr.docChanged) return value;
    const tags: SkillTag[] = [];
    for (const tag of value.tags) {
      const from = tr.changes.mapPos(tag.from, 1);
      const to = tr.changes.mapPos(skillEnd(tag), -1);
      if (to > from && tr.newDoc.sliceString(from, to) === "/" + tag.name) {
        tags.push({ ...tag, from });
      }
    }
    return decorate(tags);
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.marks),
    EditorView.atomicRanges.of(view => view.state.field(field).marks),
  ],
});

interface Props extends SkillText {
  field: RefObject<HTMLElement | null>;
  focusOnMount: boolean;
  caret: number;
  menuId?: string;
  onEdit: (draft: SkillText, caret: number) => void;
  onCaret: (caret: number) => void;
}

// Plain drafts keep their textarea. Only a draft with inline controls needs
// a rich text surface, using the editor's existing input and IME machinery.
export default function SkillField(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const { field, text, skills, caret, menuId } = props;

  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        selection: { anchor: caret },
        extensions: [
          chips.init(() => decorate(skills)),
          EditorView.contentAttributes.of({ "aria-label": assistantInputLabel, spellcheck: "false" }),
          EditorView.lineWrapping,
          EditorState.transactionFilter.of(tr => tr.newDoc.length > 12000 ? [] : tr),
          history(),
          invertedEffects.of(tr => tr.docChanged ? [setTags.of(tr.startState.field(chips).tags)] : []),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          EditorView.updateListener.of(update => {
            const pos = update.state.selection.main.head;
            if (update.docChanged) {
              const state = update.state.field(chips);
              if (state.tags !== latest.current.skills) {
                latest.current.onEdit({ text: update.state.doc.toString(), skills: state.tags }, pos);
              }
            } else if (update.selectionSet) latest.current.onCaret(pos);
          }),
        ],
      }),
    });
    editor.current = view;
    field.current = view.contentDOM;
    if (props.focusOnMount) view.focus();
    return () => {
      editor.current = null;
      field.current = null;
      view.destroy();
    };
  }, [field]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (menuId) {
      view.contentDOM.setAttribute("aria-controls", menuId);
      view.contentDOM.setAttribute("aria-activedescendant", "assistant-candidate");
    } else {
      view.contentDOM.removeAttribute("aria-controls");
      view.contentDOM.removeAttribute("aria-activedescendant");
    }
    if (view.state.field(chips).tags === skills || view.compositionStarted) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      effects: setTags.of(skills), selection: { anchor: caret },
      annotations: Transaction.addToHistory.of(false),
      scrollIntoView: true,
    });
  }, [skills, text, caret, menuId]);

  return <div className="assistant-rich-field" ref={host} />;
}
