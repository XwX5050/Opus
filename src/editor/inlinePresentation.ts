import type { SyntaxNode } from "@lezer/common";

/** Style names shared by live decorations and formatted table cells. */
export const inlineClass = (name: string): string | undefined => {
  switch (name) {
    case "Emphasis": return "cm-live-preview-emphasis";
    case "StrongEmphasis": return "cm-live-preview-strong";
    case "Strikethrough": return "cm-live-preview-strikethrough";
    case "Highlight": return "cm-live-preview-highlight";
    case "InlineCode": return "cm-live-preview-inline-code";
    case "Link":
    case "Autolink":
    case "URL": return "cm-live-preview-link";
    default: return undefined;
  }
};

// Lezer also emits Link for bare brackets such as citations and intervals.
// Only hide delimiters when there is a destination or explicit reference.
export const hasLinkTarget = (node: SyntaxNode, lastChar: string): boolean =>
  lastChar === ")" || node.lastChild?.name === "LinkLabel";
