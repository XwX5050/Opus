import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { DocInput, Language, LanguageSupport } from "@codemirror/language";
import type { Text } from "@codemirror/state";
import { Parser } from "@lezer/common";
import type { MarkdownParser } from "@lezer/markdown";
import { frontmatterMarkdownExtension } from "./frontmatterExtension";

// Even without codeLanguages, markdown() walks the completed tree looking
// for embedded HTML. In core mode there is no other embedded language.
// A literal '<' is necessary for HTML tags, blocks and comments. Remember
// the answer for immutable Text branches shared by consecutive edits.
const htmlCandidates = new WeakMap<Text, boolean>();
const mightContainHtml = (doc: Text): boolean => {
  const cached = htmlCandidates.get(doc);
  if (cached !== undefined) return cached;
  const found = doc.children
    ? doc.children.some(mightContainHtml)
    : doc.toJSON().some((line) => line.includes("<"));
  htmlCandidates.set(doc, found);
  return found;
};

const plain = (commonmarkLanguage.parser as MarkdownParser)
  .configure(frontmatterMarkdownExtension);
const mixed = markdown({
  extensions: [frontmatterMarkdownExtension],
  addKeymap: false,
});

class CoreParser extends Parser {
  createParse(...args: Parameters<Parser["createParse"]>) {
    const [input, fragments] = args;
    // Let the initial viewport parse immediately. Only build the index
    // during incremental parsing, where tree reuse makes it worthwhile.
    if (fragments.length > 0 && input instanceof DocInput && !mightContainHtml(input.doc)) {
      return plain.createParse(...args);
    }
    return mixed.language.parser.createParse(...args);
  }
}

export const coreMarkdown = new LanguageSupport(
  new Language(commonmarkLanguage.data, new CoreParser(), [], commonmarkLanguage.name),
  mixed.support,
);
