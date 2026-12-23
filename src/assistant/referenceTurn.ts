import { isReferencePath } from "../document/referencePath";
import { makePrompt, PromptError, type Context, type Reference, type ReferenceLink, type ReferenceOffer } from "./content";
import type { AssistantRequest } from "./types";

interface Input {
  question: string;
  context: Context;
  history: readonly { question: string; answer: string }[];
  files: readonly ReferenceLink[];
}

export function prepareTurn(input: Input) {
  const { question, context, history, files } = input;
  if (files.length > 4 || files.some(file => !isReferencePath(file.path))) {
    throw new PromptError("引用已失效，请重新选择工作区中的笔记。");
  }
  return { ...input, first: makePrompt(question, context, [], history, offers(files, new Map())) };
}

const marker = "OPUS_READ";
const PAGE_SIZE = 32 * 1024;
interface Pages { parts: string[]; seen: Set<number> }

function paginate(text: string): Pages {
  const parts: string[] = [];
  let from = 0;
  while (text.length - from > PAGE_SIZE) {
    let end = from + PAGE_SIZE;
    // Bound the lookback even for multi-megabyte single-line notes.
    const lookback = from + PAGE_SIZE / 2;
    const lineBreak = text.slice(lookback, end).lastIndexOf("\n");
    if (lineBreak >= 0) end = lookback + lineBreak + 1;
    else if (/[\ud800-\udbff\r]/.test(text[end - 1])) end--;
    parts.push(text.slice(from, end));
    from = end;
  }
  parts.push(text.slice(from));
  return { parts, seen: new Set() };
}

function offers(files: readonly ReferenceLink[], cache: Map<number, Pages>): ReferenceOffer[] {
  const pending: ReferenceOffer[] = [];
  files.forEach((file, i) => {
    const id = i + 1;
    const saved = cache.get(id);
    const offer = { id, path: file.path, excerpt: file.excerpt !== undefined };
    if (!saved) pending.push(offer);
    else {
      const next = saved.parts.findIndex((_, offset) => !saved.seen.has(offset + 1));
      if (next >= 0) pending.push({ ...offer, next: next + 1, pages: saved.parts.length });
    }
  });
  return pending;
}

// Only a complete, standalone reply can request data. No path, shell
// argument or arbitrary tool call is ever accepted from a model.
function requestedFiles(answer: string, files: readonly ReferenceLink[]) {
  const text = answer.trim().replace(/^```(?:text|json)?\s*([\s\S]*?)\s*```$/i, "$1");
  if (!text.startsWith(marker)) return null;
  const list = /^OPUS_READ\s+(\[.*\])$/s.exec(text)?.[1];
  if (!list || list.length > 512) throw "referenceRequest";
  let requests: unknown;
  try { requests = JSON.parse(list); } catch { throw "referenceRequest"; }
  if (!Array.isArray(requests) || !requests.length || requests.length > files.length) throw "referenceRequest";
  const batch = new Map<number, number | undefined>();
  for (const request of requests) {
    const simple = typeof request === "number";
    const id = simple ? request : request?.id;
    if (!Number.isInteger(id) || id < 1 || id > files.length || batch.has(id)) throw "referenceRequest";
    if (!simple && (Object.keys(request).length !== 2 || !Number.isSafeInteger(request.page) || request.page < 1)) {
      throw "referenceRequest";
    }
    batch.set(id, simple ? undefined : request.page);
  }
  return batch;
}

// Hold only a potential protocol prefix. Ordinary answers still stream.
function visibleDeltas(show: (s: string) => void) {
  let prefix = "";
  let visible = false;
  let control = false;
  return (chunk: string) => {
    if (control) return;
    if (visible) return show(chunk);
    prefix += chunk;
    let text = prefix.trimStart();
    // Keep a proposed edit private until the complete reply is validated.
    // Only retain a partial prefix, never a second copy of the whole draft.
    const lead = text.slice(0, 7).toLowerCase();
    if (lead.startsWith("<opus-") || lead.startsWith("</opus-")) {
      control = true;
      prefix = "";
      return;
    }
    if ("<opus-".startsWith(lead) || "</opus-".startsWith(lead)) return;
    if ("```".startsWith(text)) return;
    if (text.startsWith("```")) {
      const language = text.slice(3).toLowerCase();
      if ("text".startsWith(language) || "json".startsWith(language)) return;
      text = text.replace(/^```(?:text|json)?\s*/i, "");
    }
    if (text.startsWith(marker)) {
      control = true;
      prefix = "";
      return;
    }
    if (marker.startsWith(text)) return;
    visible = true;
    show(prefix);
    prefix = "";
  };
}

export async function runReferenceTurn(
  input: ReturnType<typeof prepareTurn>,
  options: Omit<AssistantRequest, "prompt">,
  run: (request: AssistantRequest) => Promise<string>,
  read: (path: string) => Promise<string>,
  onRead: () => void,
) {
  const { question, context, history, files, first } = input;
  const { signal, onDelta } = options;
  signal.throwIfAborted();
  const ask = (prompt: string) => run({ ...options, prompt, onDelta: visibleDeltas(onDelta) });
  const cache = new Map<number, Pages>();
  const references: Reference[] = [];
  let prompt = first;
  for (;;) {
    const answer = await ask(prompt);
    signal.throwIfAborted();
    const requested = requestedFiles(answer, files);
    if (!requested) return answer;
    onRead();
    const previous = references.length;
    for (const [id, page] of requested) {
      signal.throwIfAborted();
      const file = files[id - 1];
      let saved = cache.get(id);
      if (!saved) {
        const text = file.excerpt ?? await read(file.path);
        signal.throwIfAborted();
        saved = paginate(text);
        cache.set(id, saved);
      }
      const number = page ?? saved.parts.findIndex((_, i) => !saved.seen.has(i + 1)) + 1;
      if (number > saved.parts.length) throw "referenceRequest";
      if (!number || saved.seen.has(number)) continue;
      saved.seen.add(number);
      references.push({
        id, path: file.path, name: file.path.split("/").at(-1)!, excerpt: file.excerpt !== undefined,
        text: saved.parts[number - 1], ...(saved.parts.length > 1 && { page: number, pages: saved.parts.length }),
      });
    }
    // Require new information on every round. Keep earlier pages for
    // cross-file reasoning, subject to the same full-prompt byte budget.
    if (references.length === previous) throw "referenceRequest";
    prompt = makePrompt(question, context, references, history, offers(files, cache));
  }
}
