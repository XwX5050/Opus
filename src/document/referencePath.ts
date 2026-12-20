import { normalizePathKey } from "./documentReducer";
import type { PathPlatform } from "./types";

/** Mirrors the native, slash-separated reference inventory. */
export function isReferencePath(relative: string): boolean {
  return /\.(md|markdown)$/i.test(relative) &&
    relative.split("/").every(part => !!part && !part.startsWith(".") && !/[\\:\u0000-\u001f\u007f]/.test(part));
}

export function workspacePrefix(root: string, platform: PathPlatform) {
  const key = normalizePathKey(root, platform);
  const separator = platform === "windows" ? "\\" : "/";
  return key.endsWith(separator) ? key : key + separator;
}
