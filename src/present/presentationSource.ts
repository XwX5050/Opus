import { alignedOffset, type TranslationAlignment } from "../translate/alignment";
import { buildDeck, sourceOffset, stepAt, visibleOffset, type Deck } from "./deck";

export type StageMode = "reading" | "talk";
export interface PresentationStart {
  initialMode: StageMode;
  initialPosition: number;
  selection?: { from: number; to: number };
}

export interface PresentationSource {
  markdown: string;
  translation?: string;
  selection?: PresentationStart["selection"];
}

export interface Editions {
  original: Deck;
  translated?: Deck;
}

export function prepareEditions(source: PresentationSource): Editions {
  const original = buildDeck(source.markdown.replace(/\r\n?/g, "\n"));
  if (source.selection) {
    // Strip private metadata before slicing. A selection could start inside
    // a comment, where reparsing just the selection would expose the note.
    const { from, to } = source.selection;
    return { original: buildDeck(original.text.slice(
      visibleOffset(original, from), visibleOffset(original, to),
    )) };
  }
  return {
    original,
    translated: source.translation ? buildDeck(source.translation.replace(/\r\n?/g, "\n")) : undefined,
  };
}

export function matchingStep(
  current: Deck, other: Deck, at: number, translated: boolean, map?: TranslationAlignment,
) {
  const step = current.steps[at];
  if (!step || !other.steps.length) return 0;
  // Several list items may travel in one translation segment. Prefer the
  // same structural step when the provider kept the topic structure.
  const topic = current.topics[step.topic];
  const peer = other.topics[step.topic];
  if (current.topics.length === other.topics.length && peer &&
      topic.last - topic.first === peer.last - peer.first) {
    const candidate = peer.first + at - topic.first;
    if (step.kind === other.steps[candidate].kind) return candidate;
  }
  if (!map) return Math.min(at, other.steps.length - 1);
  const raw = sourceOffset(current, step.from);
  return stepAt(other, alignedOffset(map, raw, translated));
}
