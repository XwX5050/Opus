import { useEffect, useState } from "react";
import type { DocumentPort, ReferenceFiles } from "../document/DocumentPort";
import { normalizePathKey } from "../document/documentReducer";
import { detectPathPlatform } from "../document/platform";
import { isReferencePath, workspacePrefix } from "../document/referencePath";
import type { PathPlatform } from "../document/types";

const fold = (name: string) => name.normalize("NFC").toLowerCase();

export function relativeKey(root: string, path: string, platform: PathPlatform) {
  const prefix = workspacePrefix(root, platform);
  const key = normalizePathKey(path, platform);
  if (!key.startsWith(prefix)) return null;
  const relative = key.slice(prefix.length);
  return platform === "windows" ? relative.replaceAll("\\", "/") : relative;
}

export function createReferenceIndex(files: ReferenceFiles, platform: PathPlatform) {
  const entries = files.paths.filter(isReferencePath).map(path => {
    const separator = path.lastIndexOf("/");
    const lower = fold(path);
    const name = path.slice(separator + 1);
    return { path, name, folder: separator < 0 ? "" : path.slice(0, separator),
      key: platform === "linux" ? path : lower, lower, lowerName: fold(name) };
  });
  const keyed = new Map(entries.map(entry => [entry.key, entry]));
  let previous = "";
  let matches = entries;
  return {
    truncated: files.truncated,
    has: (key: string) => keyed.has(key),
    search(input: string, omit: ReadonlySet<string>, open: ReadonlySet<string>) {
      const query = fold(input.replaceAll("\\", "/"));
      if (!query) {
        const top: typeof entries = [];
        for (const key of open) {
          const item = keyed.get(key);
          if (item && !omit.has(key)) top.push(item);
          if (top.length === 24) return top;
        }
        for (const item of entries) {
          if (!omit.has(item.key) && !open.has(item.key)) top.push(item);
          if (top.length === 24) break;
        }
        return top;
      }
      // Typing another character can only narrow the previous set, including
      // an empty result. Backspace and replacements start from the full list.
      if (query !== previous) {
        const base = query.startsWith(previous) ? matches : entries;
        matches = base.filter(entry => entry.lower.includes(query));
        previous = query;
      }
      // Bound work on common short queries. Never sort the entire workspace.
      const groups: (typeof entries)[] = [[], [], [], []];
      for (const item of matches) {
        if (omit.has(item.key)) continue;
        const rank = item.lowerName === query ? 0
          : item.lowerName.startsWith(query) ? 1 : open.has(item.key) ? 2 : 3;
        if (groups[rank].length < 24) groups[rank].push(item);
        if (groups[0].length === 24) break;
      }
      return groups.flat().slice(0, 24);
    },
  };
}

type Listing = { root: string; index: ReturnType<typeof createReferenceIndex> | null };

export function useReferenceIndex(port: DocumentPort, root: string | null, visible: boolean) {
  const [listing, setListing] = useState<Listing | null>(null);
  useEffect(() => {
    if (!root || !visible) { setListing(null); return; }
    const platform = detectPathPlatform();
    let sequence = 0;
    let disposed = false;
    let current: Listing["index"] = null;
    let timer: number | undefined;
    let unsubscribe: (() => void) | undefined;
    const load = async () => {
      if (disposed) return;
      const run = ++sequence;
      try {
        const files = await port.listReferenceFiles(root);
        if (disposed || run !== sequence) return;
        current = createReferenceIndex(files, platform);
        setListing({ root, index: current });
      } catch {
        if (!disposed && run === sequence) setListing({ root, index: null });
      }
    };
    // Warm once when chat opens, independently of model discovery. The
    // strict-mode throwaway mount never reaches the native directory walk.
    void Promise.resolve().then(load);
    void port.subscribeToDiskEvents(event => {
      if (disposed) return;
      const paths = event.kind === "moved" ? [event.from, event.to] : [event.path];
      if (!paths.some(path => {
        const key = relativeKey(root, path, platform);
        if (!key || key.split("/").some(part => part.startsWith("."))) return false;
        // Saving an existing note leaves its relative path unchanged.
        return event.kind !== "changed" || !current?.has(key);
      })) return;
      sequence++;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 80);
    }).then(stop => {
      if (disposed) stop();
      else unsubscribe = stop;
    }).catch(() => { /* The next chat opening also refreshes the inventory. */ });
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [port, root, visible]);
  return listing?.root === root ? listing.index : undefined;
}
