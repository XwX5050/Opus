import type { DirectoryEntry, WorkspaceRoot } from "../document/DocumentPort";
import { normalizePathKey } from "../document/documentReducer";
import { detectPathPlatform } from "../document/platform";
import { workspacePrefix } from "../document/referencePath";
import type { WorkspaceSort } from "../document/types";

export interface TreeState {
  readonly sort: WorkspaceSort;
  readonly root: WorkspaceRoot | null;
  /** Directory paths whose children are visible. */
  readonly expanded: ReadonlySet<string>;
  /** Listings still needed to discover deeper folders for this expand-all action. */
  readonly expandAfterLoad: ReadonlySet<string>;
  /** Directory paths with an in-flight listing request. */
  readonly loading: ReadonlySet<string>;
  /** Stale listings kept on screen only until their replacement arrives. */
  readonly refreshing: ReadonlySet<string>;
  /** Directory paths whose last listing request failed; not auto-retried. */
  readonly failed: ReadonlySet<string>;
  /** Loaded listings keyed by directory path; only loaded nodes are stored. */
  readonly children: Readonly<Record<string, ReadonlyArray<DirectoryEntry>>>;
  /**
   * Listing generation per directory path. Listing results
   * (`loadSucceeded`/`loadFailed`) capture the generation they were issued
   * under; a disk invalidation or a rename bumps the generation so in-flight
   * results for stale paths are discarded instead of landing as ghosts (or
   * leaving `loading` stuck).
   */
  readonly epochs: Readonly<Record<string, number>>;
  readonly filter: string;
}

export type TreeAction =
  | { type: "workspaceOpened"; root: WorkspaceRoot }
  | { type: "loadRequested"; path: string }
  | {
      type: "loadSucceeded";
      path: string;
      children: ReadonlyArray<DirectoryEntry>;
      /** Generation captured when the listing request was issued. */
      epoch: number;
    }
  | { type: "loadFailed"; path: string; epoch: number }
  | { type: "loadRetried"; path: string }
  /**
   * A disk event changed this directory. Keep its rows mounted during the
   * refresh so the user's scroll position and inline editor survive.
   */
  | { type: "directoryInvalidated"; path: string }
  | { type: "directoryToggled"; path: string }
  | { type: "sortChanged"; sort: WorkspaceSort }
  | { type: "collapseAll" }
  | { type: "expandAll" }
  | { type: "filterChanged"; filter: string }
  | { type: "entryCreated"; parentPath: string; entry: DirectoryEntry }
  | { type: "entryRenamed"; parentPath: string; from: string; entry: DirectoryEntry }
  | { type: "entryRemoved"; parentPath: string; path: string };

export const initialTreeState: TreeState = {
  root: null,
  sort: "nameAsc",
  expanded: new Set(),
  expandAfterLoad: new Set(),
  loading: new Set(),
  refreshing: new Set(),
  failed: new Set(),
  children: {},
  epochs: {},
  filter: "",
};

const withSet = (
  set: ReadonlySet<string>,
  path: string,
  present: boolean,
): ReadonlySet<string> => {
  if (set.has(path) === present) return set;
  const next = new Set(set);
  if (present) next.add(path);
  else next.delete(path);
  return next;
};

const naturalName = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

const compareEntries = (sort: WorkspaceSort) => (a: DirectoryEntry, b: DirectoryEntry) => {
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
  if (sort !== "nameAsc" && sort !== "nameDesc") {
    const key = sort.startsWith("modified") ? "modifiedUnixMs" : "createdUnixMs";
    const left = a[key];
    const right = b[key];
    // Unknown timestamps sort last in either direction.
    if (left === undefined && right !== undefined) return 1;
    if (left !== undefined && right === undefined) return -1;
    if (left !== undefined && right !== undefined && left !== right) {
      return sort.endsWith("Desc") ? right - left : left - right;
    }
  }
  const name = naturalName.compare(a.name, b.name) || a.name.localeCompare(b.name);
  return sort === "nameDesc" ? -name : name;
};

export const isWindowsPath = (path: string): boolean => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);

export const platformOf = (root: string) => isWindowsPath(root) ? "windows" : detectPathPlatform();

// Compare normalized keys but keep the original spelling in port arguments.
// Native Windows paths may also carry a verbatim prefix absent from activePath.
export function relativeTo(root: string, path: string): string | null {
  if (path === root) return "";
  const platform = platformOf(root);
  const parts = path.split(platform === "windows" ? /[\\/]/ : "/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) return null;
  const key = normalizePathKey(path, platform);
  if (key === normalizePathKey(root, platform)) return "";
  const prefix = workspacePrefix(root, platform);
  if (!key.startsWith(prefix)) return null;
  const tail = key.slice(prefix.length);
  if (platform === "windows" && tail.includes(":")) return null;
  const count = tail.split(platform === "windows" ? "\\" : "/").length;
  return parts.slice(-count).join("/");
}

const inSubtree = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`) ||
  (isWindowsPath(root) && path.startsWith(`${root}\\`));

/** Re-keys every cached listing below a renamed directory. */
const moveSubtree = (
  state: TreeState,
  from: string,
  to: string,
): Pick<TreeState, "children" | "expanded" | "expandAfterLoad" | "loading" | "refreshing" | "failed"> => {
  const children: Record<string, ReadonlyArray<DirectoryEntry>> = {};
  for (const [key, entries] of Object.entries(state.children)) {
    if (inSubtree(key, from)) {
      const movedKey = to + key.slice(from.length);
      children[movedKey] = entries.map((entry) =>
        inSubtree(entry.path, from)
          ? { ...entry, path: to + entry.path.slice(from.length) }
          : entry,
      );
    } else {
      children[key] = entries;
    }
  }
  const remap = (set: ReadonlySet<string>): ReadonlySet<string> => {
    const next = new Set<string>();
    for (const path of set) {
      next.add(inSubtree(path, from) ? to + path.slice(from.length) : path);
    }
    return next;
  };
  return {
    children,
    expanded: remap(state.expanded),
    expandAfterLoad: remap(state.expandAfterLoad),
    // In-flight requests for the old subtree are dropped, not remapped: their
    // results are stale and would land as ghosts under the old keys. The
    // `pendingLoads` pass re-requests the renamed path under a fresh epoch.
    loading: dropSubtreeKeys(state.loading, from),
    refreshing: remap(state.refreshing),
    failed: remap(state.failed),
  };
};

/** Even a first listing has an in-flight generation (implicitly zero). */
const invalidateSubtreeLoads = (state: TreeState, from: string) => {
  const epochs = { ...state.epochs };
  for (const path of state.loading) {
    if (inSubtree(path, from)) epochs[path] = (epochs[path] ?? 0) + 1;
  }
  return epochs;
};

/** Drops `path` and every descendant from a path set. */
const dropSubtreeKeys = (
  set: ReadonlySet<string>,
  path: string,
): ReadonlySet<string> => {
  const next = new Set<string>();
  for (const candidate of set) {
    if (!inSubtree(candidate, path)) next.add(candidate);
  }
  return next;
};

/** Drops one key from a record, reusing the input when it was absent. */
const dropKey = <T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> => {
  if (!(key in record)) return record;
  const next: Record<string, T> = { ...record };
  delete next[key];
  return next;
};

/** Drops every cached listing below a removed entry. */
const dropSubtree = (
  state: TreeState,
  path: string,
): Pick<TreeState, "children" | "expanded" | "expandAfterLoad" | "loading" | "refreshing" | "failed"> => {
  const children: Record<string, ReadonlyArray<DirectoryEntry>> = {};
  for (const [key, entries] of Object.entries(state.children)) {
    if (!inSubtree(key, path)) children[key] = entries;
  }
  return {
    children,
    expanded: dropSubtreeKeys(state.expanded, path),
    expandAfterLoad: dropSubtreeKeys(state.expandAfterLoad, path),
    loading: dropSubtreeKeys(state.loading, path),
    refreshing: dropSubtreeKeys(state.refreshing, path),
    failed: dropSubtreeKeys(state.failed, path),
  };
};

/** Watch events may have refreshed a directory before the mutation resolved.
 * Merge by path, or refresh again when a pre-mutation read is still pending. */
const updateListing = (
  state: TreeState,
  parent: string,
  previous: string | null,
  next?: DirectoryEntry,
): TreeState => {
  const updated = state.loading.has(parent) || state.failed.has(parent)
    ? treeReducer(state, { type: "directoryInvalidated", path: parent })
    : state;
  const cached = updated.children[parent];
  if (!cached) return updated;
  if (next && previous === null) {
    const platform = platformOf(parent);
    const key = normalizePathKey(next.path, platform);
    // A listing already containing this newly created entry was read later.
    if (cached.some((entry) => normalizePathKey(entry.path, platform) === key)) return updated;
  }
  const listing = cached.filter(({ path }) => path !== previous && path !== next?.path);
  if (next) {
    listing.push(next);
    listing.sort(compareEntries(state.sort));
  }
  return { ...updated, children: { ...updated.children, [parent]: listing } };
};

// Walk cached levels in one pass. Unread levels resume through the normal
// listing pipeline, including its generation checks and explicit retries.
function expandBranch(state: TreeState, start: string): TreeState {
  const expandAfterLoad = new Set(state.expandAfterLoad);
  let expanded: Set<string> | undefined;
  const queue = [start];
  for (const path of queue) {
    const listing = state.children[path];
    if (!listing || state.refreshing.has(path)) {
      expandAfterLoad.add(path);
      continue;
    }
    expandAfterLoad.delete(path);
    for (const entry of listing) {
      if (!entry.isDirectory || (expanded ?? state.expanded).has(entry.path)) continue;
      // Listing a symlink can return the canonical children of an ancestor.
      // Follow only direct children, never a backlink or a different subtree.
      const relative = relativeTo(path, entry.path);
      if (!relative || relative.includes("/")) continue;
      expanded ??= new Set(state.expanded);
      expanded.add(entry.path);
      queue.push(entry.path);
    }
  }
  return { ...state, expanded: expanded ?? state.expanded, expandAfterLoad };
}

export function treeReducer(state: TreeState, action: TreeAction): TreeState {
  switch (action.type) {
    case "workspaceOpened":
      return { ...initialTreeState, root: action.root };
    case "loadRequested":
      return { ...state, loading: withSet(state.loading, action.path, true) };
    case "loadSucceeded": {
      // A rename or disk invalidation may have superseded this request; its
      // result describes an older generation and must not land.
      if ((state.epochs[action.path] ?? 0) !== action.epoch) return state;
      const next = {
        ...state,
        loading: withSet(state.loading, action.path, false),
        refreshing: withSet(state.refreshing, action.path, false),
        failed: withSet(state.failed, action.path, false),
        children: {
          ...state.children,
          [action.path]: [...action.children].sort(compareEntries(state.sort)),
        },
      };
      return state.expandAfterLoad.has(action.path) ? expandBranch(next, action.path) : next;
    }
    case "loadFailed": {
      if ((state.epochs[action.path] ?? 0) !== action.epoch) return state;
      return {
        ...state,
        loading: withSet(state.loading, action.path, false),
        refreshing: withSet(state.refreshing, action.path, false),
        children: dropKey(state.children, action.path),
        failed: withSet(state.failed, action.path, true),
      };
    }
    case "loadRetried":
      // Clearing the failure flag makes the directory eligible for
      // `pendingLoads` again, so the next render re-requests it.
      return { ...state, failed: withSet(state.failed, action.path, false) };
    case "directoryToggled": {
      if (state.expanded.has(action.path)) {
        if (state.expandAfterLoad.size) {
          // A manual collapse cancels discovery in just this branch.
          return {
            ...state,
            expanded: dropSubtreeKeys(state.expanded, action.path),
            expandAfterLoad: dropSubtreeKeys(state.expandAfterLoad, action.path),
          };
        }
        // Collapsing keeps cached children so re-expanding is free.
        return { ...state, expanded: withSet(state.expanded, action.path, false) };
      }
      return {
        ...state,
        expanded: withSet(state.expanded, action.path, true),
        failed: withSet(state.failed, action.path, false),
      };
    }
    case "collapseAll":
      return { ...state, expanded: new Set(), expandAfterLoad: new Set() };
    case "expandAll":
      if (!state.root) return state;
      return expandBranch({
        ...state, expanded: new Set(), expandAfterLoad: new Set(), failed: new Set(),
      }, state.root.path);
    case "sortChanged": {
      if (action.sort === state.sort) return state;
      const compare = compareEntries(action.sort);
      const children = Object.fromEntries(
        Object.entries(state.children).map(([path, entries]) => [path, [...entries].sort(compare)]),
      );
      return { ...state, sort: action.sort, children };
    }
    case "filterChanged":
      return { ...state, filter: action.filter };
    case "entryCreated":
      return updateListing(state, action.parentPath, null, action.entry);
    case "entryRenamed": {
      const moved = {
        ...state,
        ...moveSubtree(state, action.from, action.entry.path),
        epochs: invalidateSubtreeLoads(state, action.from),
      };
      return updateListing(moved, action.parentPath, action.from, action.entry);
    }
    case "entryRemoved": {
      const removed = {
        ...state,
        ...dropSubtree(state, action.path),
        epochs: invalidateSubtreeLoads(state, action.path),
      };
      return updateListing(removed, action.parentPath, action.path);
    }
    case "directoryInvalidated": {
      // Bumping the generation discards any in-flight result for this path;
      // clearing `loading` lets `pendingLoads` schedule a fresh listing
      // immediately instead of waiting for the stale request to settle.
      return {
        ...state,
        epochs: {
          ...state.epochs,
          [action.path]: (state.epochs[action.path] ?? 0) + 1,
        },
        refreshing: withSet(state.refreshing, action.path, !!state.children[action.path]),
        loading: withSet(state.loading, action.path, false),
        failed: withSet(state.failed, action.path, false),
      };
    }
  }
}

// Keep wide trees from flooding the native command channel. Every completion
// frees a slot, so one slow branch never blocks all other folders.
const maxConcurrentListings = 4;

export function pendingLoads(state: TreeState): ReadonlyArray<string> {
  const available = maxConcurrentListings - state.loading.size;
  if (!state.root || available <= 0) return [];
  const eligible = (path: string) =>
    (!state.children[path] || state.refreshing.has(path)) &&
    !state.loading.has(path) && !state.failed.has(path);
  const pending = eligible(state.root.path) ? [state.root.path] : [];
  for (const path of state.expanded) {
    if (pending.length >= available) break;
    if (eligible(path)) pending.push(path);
  }
  return pending;
}

export interface VisibleTreeRow {
  readonly entry: DirectoryEntry;
  readonly depth: number;
  readonly isExpanded: boolean;
}

/**
 * Flattens the loaded tree for rendering. Without a filter, only expanded
 * directories contribute their children; with a filter, every loaded node
 * whose name matches is listed regardless of expansion.
 */
export function visibleRows(state: TreeState): ReadonlyArray<VisibleTreeRow> {
  if (!state.root) return [];
  const rows: VisibleTreeRow[] = [];
  const filter = state.filter.trim().toLowerCase();
  // Resolving an in-root link can list an ancestor again. Reserve the
  // direct children first so a link cannot claim a sibling's real row.
  const seen = new Set([state.root.path]);
  const visit = (path: string, depth: number, descendAll: boolean) => {
    const children = state.children[path]?.filter(entry => {
      if (seen.has(entry.path)) return false;
      seen.add(entry.path);
      return true;
    });
    if (!children) return;
    for (const entry of children) {
      const isExpanded = state.expanded.has(entry.path);
      if (!filter || entry.name.toLowerCase().includes(filter)) {
        rows.push({ entry, depth, isExpanded });
      }
      if (entry.isDirectory && (descendAll || isExpanded)) {
        visit(entry.path, depth + 1, descendAll);
      }
    }
  };
  visit(state.root.path, 1, filter.length > 0);
  return rows;
}
