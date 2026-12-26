import { normalizePathKey } from "../document/documentReducer";
import type { WorkspaceRoot } from "../document/DocumentPort";
import { isReferencePath, workspacePrefix } from "../document/referencePath";
import type { PathPlatform } from "../document/types";
import { isBookmarkPath } from "../workspace/bookmarks";

const MARKDOWN = /\.(?:md|markdown)$/i;
const RESULT_LIMIT = 50;
const fold = (value: string) => value.normalize("NFC").toLowerCase();

export const normalizeNewMarkdownPath = (query: string): string | null => {
  const name = query.trim().replaceAll("\\", "/");
  const relative = MARKDOWN.test(name) ? name : `${name}.md`;
  if (!isReferencePath(relative) || relative.split("/").some(part => part !== part.trim())) {
    return null;
  }
  return relative;
};

interface SwitcherFile {
  readonly kind: "open";
  readonly path: string;
  readonly relative: string | null;
  readonly label: string;
  readonly search: string;
}

export type SwitcherOption =
  | SwitcherFile
  | { readonly kind: "create"; readonly relative: string; readonly label: string };

const folderLabel = (workspace: WorkspaceRoot) => workspace.title.replace(/[\\/]+$/, "") + "/";

/** Open and recent files keep their order and original spelling on case-insensitive volumes. */
export function indexSwitcherFiles(
  workspace: WorkspaceRoot | null,
  additional: readonly string[],
  inventory: readonly string[],
  platform: PathPlatform,
): SwitcherFile[] {
  const seen = new Set<string>();
  const files: SwitcherFile[] = [];
  const separator = platform === "windows" ? "\\" : "/";
  const prefix = workspace && workspacePrefix(workspace.path, platform);
  const title = workspace && folderLabel(workspace);
  const add = (path: string, relative: string | null) => {
    // Inventory paths already have canonical separators and validated components.
    // Avoid re-normalizing the entire absolute path for every entry.
    const search = fold(relative ?? path.replaceAll("\\", "/"));
    const key = relative === null ? normalizePathKey(path, platform)
      : platform === "linux" ? relative
      : platform === "windows" ? relative.toLowerCase() : search;
    if (seen.has(key)) return;
    seen.add(key);
    const label = title && relative ? title + relative : path;
    files.push({ kind: "open", path, relative, label, search });
  };
  for (const path of additional) {
    const display = platform === "windows" ? path.replaceAll("\\", "/") : path;
    if (!isBookmarkPath(path) || !/[^/\\]\.(md|markdown)$/i.test(path)) continue;
    const key = normalizePathKey(path, platform);
    // Count components after normalization so differences in case, Unicode
    // composition and Windows device prefixes never truncate the original name.
    const relative = prefix && key.startsWith(prefix)
      ? display.split("/").slice(-key.slice(prefix.length).split(separator).length).join("/")
      : null;
    add(path, relative);
  }
  if (workspace) {
    const root = workspace.path.replace(platform === "windows" ? /[\\/]+$/ : /\/+$/, "");
    for (const relative of inventory) {
      if (!isReferencePath(relative)) continue;
      const path = root + separator + (platform === "windows" ? relative.replaceAll("/", "\\") : relative);
      add(path, relative);
    }
  }
  return files;
}

export function switcherOptions(
  files: readonly SwitcherFile[],
  query: string,
  workspace: WorkspaceRoot | null,
  canCreate = true,
): SwitcherOption[] {
  const search = query.trim().replaceAll("\\", "/");
  const options: SwitcherOption[] = [];
  const prefix = workspace && folderLabel(workspace);
  const slash = search.indexOf("/");
  const qualified = prefix && slash > 0 && fold(search.slice(0, slash + 1)) === fold(prefix);
  const name = qualified ? search.slice(slash + 1) : search;
  const folded = fold(name);
  const relative = workspace && normalizeNewMarkdownPath(name);
  const target = relative && fold(relative);
  const alternative = target && !MARKDOWN.test(name) ? target.slice(0, -3) + ".markdown" : null;
  let exists = false;
  for (const file of files) {
    if (qualified && !file.relative) continue;
    const exact = file.relative && (file.search === target || file.search === alternative);
    if (exact && (!exists || file.relative === relative)) {
      exists = true;
      // An exact path remains reachable even after the first 50 partial matches.
      options.unshift(file);
      if (options.length > RESULT_LIMIT) options.pop();
    } else if (options.length < RESULT_LIMIT && file.search.includes(folded)) {
      options.push(file);
    }
    if (options.length === RESULT_LIMIT && (!target || options[0].relative === relative)) break;
  }
  if (canCreate && relative && prefix && !exists) {
    options.push({ kind: "create", relative, label: `创建 ${prefix}${relative}` });
  }
  return options;
}

export function visibleSwitcherPath(option: SwitcherOption, workspace: WorkspaceRoot | null) {
  const path = option.kind === "open" ? option.relative ?? option.path : option.relative;
  // Workspace paths always use slashes. A backslash may be a literal character
  // in an external POSIX filename, so only split it on Windows paths.
  const windows = option.relative === null && !path.startsWith("/");
  const slash = Math.max(path.lastIndexOf("/"), windows ? path.lastIndexOf("\\") : -1);
  const file = path.slice(slash + 1).replace(MARKDOWN, "");
  const name = option.kind === "create" ? `创建 ${file}` : file;
  if (slash < 0) return { name, dir: workspace?.title || "/" };
  const atRoot = slash === 0 || (windows && path[slash - 1] === ":");
  return { name, dir: path.slice(0, atRoot ? slash + 1 : slash) };
}

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

const HIGHLIGHT_ESCAPE = /[.*+?^${}()|[\]\\]/g;

const highlightTokens = (query: string): string[] =>
  query
    .trim()
    .split(/[\\/]+/)
    .filter((token) => token.length > 0);

/**
 * Splits display text into plain and matched segments for `mark` rendering.
 * The query is matched case-insensitively per path segment, so
 * `drafts/gamma` highlights both the directory and the file name.
 */
export const highlightSegments = (
  text: string,
  query: string,
): ReadonlyArray<HighlightSegment> => {
  if (!text) return [];
  const tokens = highlightTokens(query);
  if (tokens.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(
    tokens
      .map((token) => token.replace(HIGHLIGHT_ESCAPE, "\\$&"))
      .sort((left, right) => right.length - left.length)
      .join("|"),
    "gi",
  );
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const found of text.matchAll(pattern)) {
    const index = found.index ?? cursor;
    if (index > cursor) segments.push({ text: text.slice(cursor, index), match: false });
    segments.push({ text: found[0], match: true });
    cursor = index + found[0].length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
};

export interface SwitcherShortcut {
  readonly key: string;
  readonly label: string;
}

export const quickSwitcherShortcuts = (isMac: boolean): ReadonlyArray<SwitcherShortcut> => [
  { key: isMac ? "⌘ ↵" : "Ctrl+Enter", label: "在新标签页中打开" },
  { key: isMac ? "shift ↵" : "Shift+Enter", label: "创建" },
  { key: "→", label: "搜索菜单" },
];
