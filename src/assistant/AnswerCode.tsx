import { useEffect, useRef, useState, type ReactNode } from "react";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightTree } from "@lezer/highlight";
import { editorHighlightStyle } from "../editor/editorExtensions";

const syntaxRules = editorHighlightStyle.module?.getRules();
const maxCodeChars = 8 * 1024;
const maxColorSpans = 512;

type Example = { label: string; body: string };

export default function AnswerCode({ label, body }: Example) {
  const ref = useRef<HTMLElement>(null);
  const [colored, setColored] = useState<Example & { parts: ReactNode[] }>();
  useEffect(() => {
    const code = ref.current!;
    if (!label || !body || body.length > maxCodeChars || !code.closest(".assistant-panel")) return;
    // Resolve only exact aliases from the bundled registry. A reply never
    // supplies a module path, a CSS class or any HTML.
    const language = LanguageDescription.matchLanguageName(languages, label, false);
    if (!language) return;
    let active = true;
    const color = async () => {
      try {
        const support = await language.load();
        if (!active || !code.isConnected) return;
        const parts: ReactNode[] = [];
        let cursor = 0, spans = 0;
        highlightTree(support.language.parser.parse(body), editorHighlightStyle, (from, to, classes) => {
          if (++spans > maxColorSpans) return;
          if (cursor < from) parts.push(body.slice(cursor, from));
          parts.push(<span key={from} className={classes}>{body.slice(from, to)}</span>);
          cursor = to;
        });
        if (!spans || spans > maxColorSpans) return;
        if (cursor < body.length) parts.push(body.slice(cursor));
        setColored({ label, body, parts });
      } catch {
        // A missing grammar or parse error leaves the original text visible.
      }
    };
    // Restoring a long conversation need not load every language at once.
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      observer?.disconnect();
      void color();
    });
    if (observer) observer.observe(code);
    else void color();
    return () => { active = false; observer?.disconnect(); };
  }, [label, body]);

  const parts = colored?.body === body && colored.label === label ? colored.parts : null;
  // WebKit can clamp the feed's scrollTop while React replaces the text
  // node with spans. A preformatted line keeps its height throughout.
  const lines = label && body.length <= maxCodeChars
    ? body.split("\n").length - Number(body.endsWith("\n")) : 0;
  return <pre style={lines ? { minHeight: lines + "lh" } : undefined}><code ref={ref}>{parts ?? body}</code>
    {/* React hoists and deduplicates these rules, including on the welcome screen. */}
    {parts && syntaxRules && <style href="opus-syntax" precedence="default">{syntaxRules}</style>}
  </pre>;
}
