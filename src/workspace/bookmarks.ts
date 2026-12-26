import { normalizePathKey } from "../document/documentReducer";
import { detectPathPlatform } from "../document/platform";

export interface Bookmark {
  readonly id: string;
  readonly root: string | null;
  readonly kind: "file" | "folder" | "search" | "group";
  readonly value: string;
  readonly title?: string;
  readonly parentId?: string;
}

type Target = Exclude<Bookmark["kind"], "group">;

const platform = detectPathPlatform();
const windowsPath = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);
export const bookmarkPathKey = (path: string) => windowsPath(path)
  ? normalizePathKey(path, "windows").replaceAll("\\", "/")
  : normalizePathKey(path, platform === "macos" ? "macos" : "linux");

export const sameBookmarkRoot = (left: string | null, right: string | null) =>
  left === right || (left !== null && right !== null && bookmarkPathKey(left) === bookmarkPathKey(right));

export function isBookmarkPathUnder(path: string, ancestor: string): boolean {
  const key = bookmarkPathKey(path);
  const parent = bookmarkPathKey(ancestor);
  return key === parent || key.startsWith(parent.endsWith("/") ? parent : parent + "/");
}

export function moveBookmarkPath(path: string, from: string, to: string): string {
  if (!isBookmarkPathUnder(path, from)) return path;
  // The native spelling can include a Windows verbatim prefix, or decomposed
  // Unicode on macOS. Count components in the key, then take the original tail.
  const tail = bookmarkPathKey(path).slice(bookmarkPathKey(from).length).replace(/^\//, "");
  if (!tail) return to;
  const components = path.split(windowsPath(path) ? /[\\/]/ : "/");
  const separator = windowsPath(to) && to.includes("\\") ? "\\" : "/";
  return (to.endsWith(separator) ? to : to + separator) +
    components.slice(-tail.split("/").length).join(separator);
}

const validText = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

// Session data is untrusted. Reject traversal before computing lexical keys.
// Rust still owns canonical containment and symlink checks for workspace I/O.
export function isBookmarkPath(path: unknown): path is string {
  if (!validText(path) || /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(path)) return false;
  if (!windowsPath(path)) return path.startsWith("/") && !path.includes("//");
  const ordinary = path.replaceAll("\\", "/")
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\/(?=[a-z]:\/)/i, "");
  const drive = /^[a-z]:\//i.test(ordinary);
  if (!drive && !/^\/\/[^/]+\/[^/]+/.test(ordinary)) return false;
  const tail = ordinary.slice(drive ? 3 : 2);
  return !tail.includes("//") && !/[:*?"<>|]|[. ](?:\/|$)/.test(tail);
}

function validTarget(root: string | null, kind: Bookmark["kind"], value: string): boolean {
  if (!validText(value) || (root !== null && !isBookmarkPath(root))) return false;
  if (kind === "group") return true;
  if (kind === "search") return root !== null;
  if (!isBookmarkPath(value)) return false;
  if (root !== null && !isBookmarkPathUnder(value, root)) return false;
  if (kind === "folder") return root !== null;
  return kind === "file" && !sameBookmarkRoot(value, root) && /[^/\\]\.(md|markdown)$/i.test(value);
}

function targetKey(root: string | null, kind: Target, value: string): string {
  return JSON.stringify([root && bookmarkPathKey(root), kind, kind === "search" ? value : bookmarkPathKey(value)]);
}

export function normalizeBookmarks(value: unknown): readonly Bookmark[] {
  if (!Array.isArray(value)) return [];
  const items = new Map<string, Bookmark>();
  const targets = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const { id, root, kind, value, parentId, title } = raw;
    if (!validText(id) || items.has(id) || !validTarget(root, kind, value)) continue;
    if (kind !== "group") {
      const key = targetKey(root, kind, value);
      if (targets.has(key)) continue;
      targets.add(key);
    }
    items.set(id, {
      id, root, kind, value,
      ...(validText(title) && { title }),
      ...(validText(parentId) && { parentId }),
    });
  }
  // Resolve forward links after parsing all entries. Break a corrupt link at
  // the offending edge, keeping the rest of the group and all its children.
  const checked = new Map<string, string>();
  for (const item of items.values()) {
    let current = item;
    while (current.parentId && !checked.has(current.id)) {
      checked.set(current.id, item.id);
      const parent = items.get(current.parentId);
      if (!parent || parent.kind !== "group" || checked.get(parent.id) === item.id ||
          !sameBookmarkRoot(parent.root, current.root)) {
        const { parentId, ...topLevel } = current;
        items.set(current.id, topLevel);
        break;
      }
      current = parent;
    }
  }
  return [...items.values()];
}

export function hasBookmark(
  bookmarks: readonly Bookmark[], root: string | null, kind: Target, value: string,
): boolean {
  const key = targetKey(root, kind, value);
  return bookmarks.some(item => item.kind === kind && targetKey(item.root, kind, item.value) === key);
}

// An edit can precede session hydration, when persisted ids are still unknown.
const nextId = () => globalThis.crypto?.randomUUID?.() ??
  "bookmark-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

export function toggleBookmark(
  bookmarks: readonly Bookmark[], root: string | null, kind: Target, value: string,
): readonly Bookmark[] {
  if (!validTarget(root, kind, value)) return bookmarks;
  const key = targetKey(root, kind, value);
  const rest = bookmarks.filter(item => item.kind !== kind || targetKey(item.root, kind, item.value) !== key);
  return rest.length === bookmarks.length
    ? [...bookmarks, { id: nextId(), root, kind, value }]
    : rest;
}

export function moveBookmarks(
  bookmarks: readonly Bookmark[], from: string, to: string,
): readonly Bookmark[] {
  if (from === to || !isBookmarkPath(from) || !isBookmarkPath(to)) return bookmarks;
  const moved = bookmarks.map(item => {
    const root = item.root === null ? null : moveBookmarkPath(item.root, from, to);
    const value = item.kind === "file" || item.kind === "folder"
      ? moveBookmarkPath(item.value, from, to)
      : item.value;
    if (root === item.root && value === item.value) return item;
    if (validTarget(root, item.kind, value)) return { ...item, root, value };
    if (item.kind === "file" && validTarget(null, "file", value)) {
      const { parentId, ...standalone } = item;
      return { ...standalone, root: null, value };
    }
    return item;
  });
  return moved.some((item, index) => item !== bookmarks[index]) ? normalizeBookmarks(moved) : bookmarks;
}

export function removeBookmarksUnder(bookmarks: readonly Bookmark[], path: string): readonly Bookmark[] {
  if (!isBookmarkPath(path)) return bookmarks;
  const rest = bookmarks.filter(item =>
    (item.kind !== "file" && item.kind !== "folder") || !isBookmarkPathUnder(item.value, path),
  );
  return rest.length === bookmarks.length ? bookmarks : rest;
}

export function addBookmarkGroup(
  bookmarks: readonly Bookmark[], root: string | null, name: string,
): readonly Bookmark[] {
  const value = name.trim();
  return validTarget(root, "group", value)
    ? [...bookmarks, { id: nextId(), root, kind: "group", value }]
    : bookmarks;
}

export function renameBookmark(
  bookmarks: readonly Bookmark[], id: string, name: string,
): readonly Bookmark[] {
  const title = name.trim();
  if (title && !validText(title)) return bookmarks;
  return bookmarks.map(item => {
    if (item.id !== id) return item;
    const { title: oldTitle, ...plain } = item;
    if (item.kind === "group") return title ? { ...plain, value: title } : item;
    return title ? { ...plain, title } : plain;
  });
}

interface BookmarkRow {
  readonly item: Bookmark;
  readonly depth: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly childCount: number;
}

/** Array order determines sibling order, regardless of parent placement. */
export function bookmarkRows(
  bookmarks: readonly Bookmark[], root: string | null, collapsed: ReadonlySet<string> = new Set(),
): readonly BookmarkRow[] {
  const children = new Map<string | undefined, Bookmark[]>();
  for (const item of bookmarks) {
    if (!sameBookmarkRoot(item.root, root)) continue;
    const siblings = children.get(item.parentId);
    if (siblings) siblings.push(item);
    else children.set(item.parentId, [item]);
  }
  const rows: BookmarkRow[] = [];
  const stack: BookmarkRow[] = [];
  const pushChildren = (id: string | undefined, depth: number) => {
    const siblings = children.get(id) ?? [];
    for (let i = siblings.length - 1; i >= 0; i--) {
      const item = siblings[i];
      stack.push({
        item, depth, first: i === 0, last: i === siblings.length - 1,
        childCount: children.get(item.id)?.length ?? 0,
      });
    }
  };
  pushChildren(undefined, 0);
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    if (row.childCount && !collapsed.has(row.item.id)) pushChildren(row.item.id, row.depth + 1);
  }
  return rows;
}

function withParent(item: Bookmark, parent?: string): Bookmark {
  const { parentId, ...plain } = item;
  return parent ? { ...plain, parentId: parent } : plain;
}

export function changeBookmarkGroup(
  bookmarks: readonly Bookmark[], id: string, parentId: string | undefined,
): readonly Bookmark[] {
  const item = bookmarks.find(entry => entry.id === id);
  if (!item || item.parentId === parentId || id === parentId) return bookmarks;
  // Collapsing the moving group excludes every descendant as a destination.
  if (parentId && !bookmarkRows(bookmarks, item.root, new Set([id]))
    .some(row => row.item.id === parentId && row.item.kind === "group")) return bookmarks;
  return [...bookmarks.filter(entry => entry !== item), withParent(item, parentId)];
}

export function reorderBookmark(
  bookmarks: readonly Bookmark[], id: string, step: -1 | 1,
): readonly Bookmark[] {
  const index = bookmarks.findIndex(item => item.id === id);
  if (index < 0) return bookmarks;
  const item = bookmarks[index];
  for (let i = index + step; i >= 0 && i < bookmarks.length; i += step) {
    const next = bookmarks[i];
    if (item.parentId !== next.parentId || !sameBookmarkRoot(item.root, next.root)) continue;
    const result = [...bookmarks];
    result[index] = next;
    result[i] = item;
    return result;
  }
  return bookmarks;
}

export function removeBookmark(bookmarks: readonly Bookmark[], id: string): readonly Bookmark[] {
  const children = bookmarks.filter(item => item.parentId === id);
  return bookmarks.flatMap(item => {
    if (item.id === id) return children.map(child => withParent(child, item.parentId));
    return item.parentId === id ? [] : [item];
  });
}
