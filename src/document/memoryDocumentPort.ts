import {
  DocumentPortError,
  type ClipboardImageInput,
  type DirectoryEntry,
  type DocumentPort,
  type ReferenceReadOptions,
  type SavedFile,
  type TranslateSegmentsOptions,
  type WorkspaceRoot,
  type WorkspaceSearchMatch,
} from "./DocumentPort";
import { normalizeAssistantPreferences, type ModelQuery, type ModelCatalog, type SavedChat } from "../assistant/types";
import { normalizePathKey } from "./documentReducer";
import { isReferencePath, workspacePrefix } from "./referencePath";
import { normalizeBookmarks } from "../workspace/bookmarks";
import { normalizeSidebarPreferences, normalizeWorkspaceFolders } from "./types";
import type {
  DiskEvent,
  OpenedFile,
  PathPlatform,
  PendingWriteRequest,
  PersistedSession,
  RecoveryDraft,
  RecoveryDraftInfo,
  SaveTarget,
} from "./types";
import type {
  TranslationKeyProtection,
  TranslationSettings,
} from "../translate/types";

// Mirror workspace.rs without building an array of every character in a
// very long line. At most two UTF-16 units are needed per code point.
function searchPreview(text: string, start: number, end: number, column: number) {
  const before = 8;
  const after = 96;
  const left = [...text.slice(Math.max(0, start - 2 * before), start)].slice(-before).join("");
  const right = [...text.slice(end, end + 2 * after)].slice(0, after).join("");
  return {
    text: (column > before ? "…" : "") + left + text.slice(start, end) + right +
      (end + right.length < text.length ? "…" : ""),
    ...(column > before ? { previewColumn: before + 1 } : {}),
  };
}

function* matchingLineSpans(text: string, query: string) {
  const folded = text.toLowerCase();
  let hit = folded.indexOf(query);
  if (hit < 0) return;
  const fullLineLimit = 160;
  const needsPreview = text.length > fullLineLimit &&
    [...text.slice(0, 2 * fullLineLimit + 1)].length > fullLineLimit;
  // Walk source characters once, mapping UTF-16 offsets in the folded
  // string back to original code points even when lowercase expands.
  const source = text[Symbol.iterator]();
  let column = -1;
  let start = 0;
  let end = 0;
  let foldedEnd = 0;
  const locate = (offset: number) => {
    while (foldedEnd <= offset) {
      const next = source.next();
      if (next.done) throw new Error("Invalid lowercase match offset");
      column += 1;
      start = end;
      end += next.value.length;
      foldedEnd += next.value.toLowerCase().length;
    }
    return { column, start, end };
  };
  while (hit >= 0) {
    const first = locate(hit);
    const last = locate(hit + query.length - 1);
    yield {
      column: first.column,
      matchLength: last.column - first.column + 1,
      ...(needsPreview ? searchPreview(text, first.start, last.end, first.column) : { text }),
    };
    hit = folded.indexOf(query, hit + query.length);
  }
}

export interface MemoryDocumentPortOptions {
  readonly savePath?: string | null;
  readonly chosenPaths?: ReadonlyArray<string>;
  readonly pathPlatform?: PathPlatform;
  readonly clipboardImagePath?: string | null;
  readonly workspace?: WorkspaceRoot | null;
  readonly directories?: ReadonlyArray<string>;
  /** Pre-seeded recovery drafts, as if left behind by a crashed session. */
  readonly drafts?: ReadonlyArray<RecoveryDraft>;
  /** Pre-seeded session, as if persisted by a previous run. */
  readonly session?: PersistedSession | null;
  /** Pre-seeded API keys by slot, as if stored in the OS credential store by
   * an earlier run. The production port migrates a pre-slot session's
   * plaintext keys into that store, so fixtures that need a configured
   * provider seed a slot here instead of a session field. */
  readonly translationKeys?: Readonly<Record<string, string>>;
  /** Protection level `translationKeyProtection` reports; "system" unless a
   * test or fixture wants to exercise the weak-file warning. */
  readonly translationKeyProtection?: TranslationKeyProtection;
}

export type MemoryScopeCall =
  | { readonly kind: "document"; readonly consumerId: string; readonly path: string }
  | { readonly kind: "workspace"; readonly consumerId: string; readonly root: string }
  | { readonly kind: "release"; readonly consumerId: string };

export type MemoryWatchCall =
  | { readonly kind: "document"; readonly consumerId: string; readonly path: string }
  | { readonly kind: "workspace"; readonly consumerId: string; readonly root: string }
  | { readonly kind: "unwatch"; readonly consumerId: string };

export interface MemoryClipboardImageSave {
  readonly bytes: Uint8Array;
  readonly mimeType: ClipboardImageInput["mimeType"];
  readonly documentPath: string | null;
}

/**
 * Fixed model ids served by `listTranslationModels` for the in-memory port.
 * Deliberately unsorted so callers that sort for display (the settings
 * dialog) are exercised, mirroring a real endpoint responding out of order.
 */
const MEMORY_TRANSLATION_MODELS: readonly string[] = ["gpt-4o-mini", "gpt-4o"];

type MemoryDirectory = Pick<DirectoryEntry, "path" | "createdUnixMs" | "modifiedUnixMs">;
type MemoryFile = OpenedFile & Pick<DirectoryEntry, "createdUnixMs">;

/**
 * Pseudo-translation for the in-memory port: ASCII letters become their
 * full-width forms so translated segments are visually distinct in the demo
 * and detectable in tests. Unlike a marker prefix, this preserves the
 * Markdown structure exactly (heading/list markers stay at line start) and
 * adds no characters, mirroring what a real model is instructed to return.
 */
export const pseudoTranslate = (segment: string): string =>
  segment.replace(/[A-Za-z]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) + 0xfee0),
  );
const cloneRequest = (request: PendingWriteRequest): PendingWriteRequest =>
  Object.freeze({ ...request });
const cloneSession = (session: PersistedSession): PersistedSession => ({
  recent: session.recent.map((item) => ({ ...item })),
  openPaths: [...session.openPaths],
  activePath: session.activePath,
  workspacePath: session.workspacePath,
  ...(session.workspaceFolders !== undefined
    ? { workspaceFolders: normalizeWorkspaceFolders(session.workspaceFolders) }
    : {}),
  ...(session.bookmarks !== undefined
    ? { bookmarks: normalizeBookmarks(session.bookmarks) }
    : {}),
  ...(session.theme !== undefined ? { theme: session.theme } : {}),
  ...(session.accentColor !== undefined ? { accentColor: session.accentColor } : {}),
  ...(session.editorPreferences !== undefined
    ? { editorPreferences: { ...session.editorPreferences } }
    : {}),
  ...(session.sidebar !== undefined ? { sidebar: normalizeSidebarPreferences(session.sidebar) } : {}),
  ...(session.outline !== undefined ? { outline: { ...session.outline } } : {}),
  ...(session.assistant !== undefined ? { assistant: normalizeAssistantPreferences(session.assistant) } : {}),
  ...(session.translationSettings !== undefined
    ? { translationSettings: { ...session.translationSettings } }
    : {}),
});
const cloneImageSave = (save: MemoryClipboardImageSave): MemoryClipboardImageSave => ({
  bytes: new Uint8Array(save.bytes),
  mimeType: save.mimeType,
  documentPath: save.documentPath,
});

export class MemoryDocumentPort implements DocumentPort {
  readonly #files: Map<string, MemoryFile>;
  readonly #options: MemoryDocumentPortOptions;
  readonly #pathPlatform: PathPlatform;
  readonly #writes: PendingWriteRequest[] = [];
  readonly #clipboardImageSaves: MemoryClipboardImageSave[] = [];
  readonly #scopeCalls: MemoryScopeCall[] = [];
  readonly #directories = new Map<string, MemoryDirectory>();
  // Standalone sidebar fixtures can supply a root without an open dialog.
  // Once a workspace has been opened or closed, reject stale workspace calls.
  #workspaceRoot: string | null | undefined;
  readonly #listCalls: { root: string; relative: string }[] = [];
  readonly #watchCalls: MemoryWatchCall[] = [];
  readonly #drafts = new Map<string, { record: RecoveryDraft; updatedUnixMs: number }>();
  readonly #diskHandlers = new Set<(event: DiskEvent) => void>();
  readonly #closeHandlers = new Set<() => void | Promise<void>>();
  #session: PersistedSession | null;
  #assistantHistory: SavedChat[] = [];
  #nextRevision = 1;
  #lastTimestamp = 0;
  #nextDraftStamp = 1;
  /** Fake-translation cache keyed by settings + requested segment text. */
  readonly #translationCache = new Map<string, string[]>();
  #translationCallCount = 0;
  #translationRequestedSegments = 0;
  /** Recorded listTranslationModels calls, in order. */
  readonly #translationModelCalls: { endpoint: string; keySlot: string }[] = [];
  /** The in-memory stand-in for the OS credential store, keyed by slot. */
  readonly #translationKeys = new Map<string, string>();

  /** When set, trashEntry rejects with this error instead of deleting. */
  trashFailure: DocumentPortError | null = null;
  /** When set, listDirectory rejects with this error instead of listing. */
  listFailure: DocumentPortError | null = null;

  constructor(
    files: ReadonlyMap<string, MemoryFile>,
    options: MemoryDocumentPortOptions = {},
  ) {
    this.#pathPlatform = options.pathPlatform ?? "macos";
    this.#files = new Map(
      [...files].map(([, file]) => [
        normalizePathKey(file.path, this.#pathPlatform),
        { ...file },
      ]),
    );
    this.#options = {
      ...options,
      chosenPaths: options.chosenPaths ? [...options.chosenPaths] : undefined,
      workspace: options.workspace ? { ...options.workspace } : undefined,
    };
    for (const directory of options.directories ?? []) {
      this.#directories.set(this.#key(directory), { path: directory });
      this.#registerAncestors(directory);
    }
    if (options.workspace) {
      this.#directories.set(this.#key(options.workspace.path), { path: options.workspace.path });
      this.#registerAncestors(options.workspace.path);
    }
    for (const file of this.#files.values()) {
      this.#lastTimestamp = Math.max(this.#lastTimestamp, file.modifiedUnixMs);
      this.#registerAncestors(file.path);
    }
    for (const draft of options.drafts ?? []) {
      this.#drafts.set(draft.draftId, {
        record: { ...draft },
        updatedUnixMs: this.#nextDraftStamp++,
      });
    }
    this.#session = options.session ? cloneSession(options.session) : null;
    for (const [slot, key] of Object.entries(options.translationKeys ?? {})) {
      this.#translationKeys.set(slot, key);
    }
  }

  #key(path: string): string {
    return normalizePathKey(path, this.#pathPlatform);
  }

  #slashes(path: string): string {
    return this.#pathPlatform === "windows" ? path.replaceAll("\\", "/") : path;
  }

  #join(parent: string, relative: string): string {
    const separator = this.#pathPlatform === "windows" && parent.includes("\\") ? "\\" : "/";
    const prefix = this.#slashes(parent).endsWith("/") ? parent : parent + separator;
    return prefix + relative.replaceAll("/", separator);
  }

  #relativeDisplayPath(path: string, keyTail: string): string {
    // Case folding and Unicode normalization can change a path's length.
    const depth = this.#slashes(keyTail).split("/").length;
    return this.#slashes(path).split("/").slice(-depth).join("/");
  }

  #registerAncestors(path: string): void {
    const normalized = this.#slashes(path);
    if (this.#pathPlatform !== "windows" && normalized.startsWith("/") && !this.#directories.has("/")) {
      this.#directories.set("/", { path: "/" });
    }
    let index = normalized.indexOf("/", 1);
    while (index !== -1) {
      const driveRoot = this.#pathPlatform === "windows" && index === 2 && normalized[1] === ":";
      const ancestor = path.slice(0, driveRoot ? index + 1 : index);
      if (!this.#directories.has(this.#key(ancestor))) {
        this.#directories.set(this.#key(ancestor), { path: ancestor });
      }
      index = normalized.indexOf("/", index + 1);
    }
  }

  #timestamp(): number {
    // Keep successive writes distinguishable even within the same millisecond.
    this.#lastTimestamp = Math.max(Date.now(), this.#lastTimestamp + 1);
    return this.#lastTimestamp;
  }

  #touchParent(path: string, modifiedUnixMs = this.#timestamp()): void {
    const key = this.#key(path.slice(0, this.#slashes(path).lastIndexOf("/") + 1));
    const parent = this.#directories.get(key);
    if (parent) this.#directories.set(key, { ...parent, modifiedUnixMs });
  }

  #entry({ path, modifiedUnixMs, createdUnixMs }: MemoryDirectory, isDirectory: boolean): DirectoryEntry {
    return {
      name: this.#slashes(path).split("/").at(-1)!,
      path,
      isDirectory,
      ...(modifiedUnixMs !== undefined ? { modifiedUnixMs } : {}),
      ...(createdUnixMs !== undefined ? { createdUnixMs } : {}),
    };
  }

  get writes(): ReadonlyArray<PendingWriteRequest> {
    return this.#writes.map(cloneRequest);
  }

  get clipboardImageSaves(): ReadonlyArray<MemoryClipboardImageSave> {
    return this.#clipboardImageSaves.map(cloneImageSave);
  }

  get scopeCalls(): ReadonlyArray<MemoryScopeCall> {
    return this.#scopeCalls.map((call) => ({ ...call }));
  }

  /** Number of translateSegments calls that produced new (uncached) work. */
  get translationCallCount(): number {
    return this.#translationCallCount;
  }

  /** Total segments sent for new (uncached) translation work. */
  get translationRequestedSegments(): number {
    return this.#translationRequestedSegments;
  }

  /** Recorded listTranslationModels calls (endpoint, key slot), in order. */
  get translationModelCalls(): ReadonlyArray<{ endpoint: string; keySlot: string }> {
    return this.#translationModelCalls.map((call) => ({ ...call }));
  }

  /** Test hook: the keys currently held by the in-memory credential store. */
  get translationKeys(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.#translationKeys);
  }

  async chooseAndOpenFiles(): Promise<ReadonlyArray<OpenedFile>> {
    const paths =
      this.#options.chosenPaths ??
      [...this.#files.values()].map((file) => file.path);
    // Mirror the real port's report-and-continue: a missing path must not
    // fail the whole dialog, only that one file.
    const results = await Promise.allSettled(
      paths.map((path) => this.openPath(path)),
    );
    return results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
  }

  async openPath(path: string): Promise<OpenedFile> {
    const file = this.#files.get(normalizePathKey(path, this.#pathPlatform));
    if (!file) {
      throw new DocumentPortError("not_found", `Document not found: ${path}`);
    }
    const { createdUnixMs: _created, ...opened } = file;
    return opened;
  }

  async chooseSavePath(_suggestedName: string): Promise<SaveTarget | null> {
    const path = this.#options.savePath;
    if (path == null) return null;
    const existing = this.#files.get(
      normalizePathKey(path, this.#pathPlatform),
    );
    return Object.freeze({
      path,
      expectedVersion: existing?.version ?? null,
    });
  }

  async write(request: PendingWriteRequest): Promise<SavedFile> {
    const key = normalizePathKey(request.targetPath, this.#pathPlatform);
    const existing = this.#files.get(key);
    if (this.#directories.has(key) || (existing?.version ?? null) !== request.expectedVersion) {
      throw new DocumentPortError(
        "conflict",
        `Document version changed before save: ${request.targetPath}`,
      );
    }

    const input = cloneRequest(request);
    this.#writes.push(input);
    const modifiedUnixMs = this.#timestamp();
    let version: string;
    do {
      version = `memory-version-${this.#nextRevision}`;
      this.#nextRevision += 1;
    } while ([...this.#files.values()].some((file) => file.version === version));
    const displayPath = existing?.path ?? request.targetPath;
    if (!existing) {
      this.#registerAncestors(displayPath);
      this.#touchParent(displayPath, modifiedUnixMs);
    }
    this.#files.set(key, {
      path: displayPath,
      createdUnixMs: existing ? existing.createdUnixMs : modifiedUnixMs,
      text: input.text,
      hasUtf8Bom: input.hasUtf8Bom,
      newline: input.newline,
      modifiedUnixMs,
      version,
    });
    return { path: displayPath, modifiedUnixMs, version };
  }

  async saveClipboardImage(input: ClipboardImageInput): Promise<string | null> {
    this.#clipboardImageSaves.push(
      cloneImageSave({
        bytes: input.bytes,
        mimeType: input.mimeType,
        documentPath: input.documentPath,
      }),
    );
    return this.#options.clipboardImagePath ?? null;
  }

  async listAssistantSkills(_provider: import("../assistant/types").Provider): Promise<readonly import("../assistant/types").AssistantSkill[]> {
    return [];
  }

  async listAssistantModels(_request: ModelQuery): Promise<ModelCatalog> {
    return { currentModel: "", models: [] };
  }

  async loadAssistantHistory(): Promise<SavedChat[]> {
    return structuredClone(this.#assistantHistory);
  }

  async saveAssistantHistory(chats: SavedChat[]): Promise<void> {
    this.#assistantHistory = structuredClone(chats);
  }

  async releaseAssistant(_conversationId: string): Promise<void> {
    // The memory port has no subprocess or native resume data.
  }

  async runAssistant(_request: import("../assistant/types").AssistantRequest): Promise<string> {
    // Browser shells cannot launch a CLI. Tests install their own transport.
    throw "unavailable";
  }

  async translateSegments(
    settings: TranslationSettings,
    segments: string[],
    options?: TranslateSegmentsOptions,
  ): Promise<string[]> {
    if (options?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const cacheKey =
      `${settings.endpoint}\u0000${settings.model}\u0000${settings.targetLanguage}\u0000` +
      segments.join("\u0000");
    const cached = this.#translationCache.get(cacheKey);
    if (cached) return [...cached];
    const translated = segments.map(pseudoTranslate);
    this.#translationCache.set(cacheKey, translated);
    this.#translationCallCount += 1;
    this.#translationRequestedSegments += segments.length;
    return [...translated];
  }

  async cancelTranslation(_runId: string): Promise<void> {}

  async listTranslationModels(
    endpoint: string,
    keySlot: string,
  ): Promise<string[]> {
    this.#translationModelCalls.push({ endpoint, keySlot });
    return [...MEMORY_TRANSLATION_MODELS];
  }

  async storeTranslationKey(slot: string, key: string): Promise<void> {
    this.#translationKeys.set(slot, key);
  }

  async deleteTranslationKey(slot: string): Promise<void> {
    this.#translationKeys.delete(slot);
  }

  async hasTranslationKey(slot: string): Promise<boolean> {
    const key = this.#translationKeys.get(slot);
    return key !== undefined && key.length > 0;
  }

  async translationKeyProtection(): Promise<TranslationKeyProtection> {
    // The in-memory store never touches the disk, so it always reports the
    // strongest level; fixtures opt into "file" to exercise the warning.
    return this.#options.translationKeyProtection ?? "system";
  }

  async acquireDocumentScope(consumerId: string, path: string): Promise<void> {
    this.#scopeCalls.push({ kind: "document", consumerId, path });
  }

  async acquireWorkspaceScope(consumerId: string, root: string): Promise<void> {
    this.#scopeCalls.push({ kind: "workspace", consumerId, root });
  }

  async releaseAssetScope(consumerId: string): Promise<void> {
    this.#scopeCalls.push({ kind: "release", consumerId });
  }

  get listCalls(): ReadonlyArray<{ root: string; relative: string }> {
    return this.#listCalls.map((call) => ({ ...call }));
  }

  async chooseWorkspace(): Promise<WorkspaceRoot | null> {
    if (this.#options.workspace) this.#workspaceRoot = this.#key(this.#options.workspace.path);
    return this.#options.workspace ? { ...this.#options.workspace } : null;
  }

  async openWorkspacePath(path: string): Promise<WorkspaceRoot> {
    const directory = this.#directories.get(this.#key(path));
    if (!directory) {
      throw new DocumentPortError("not_found", `Workspace not found: ${path}`);
    }
    this.#workspaceRoot = this.#key(directory.path);
    const name = this.#slashes(directory.path).split("/").at(-1) || directory.path;
    return { path: directory.path, title: name };
  }

  async closeWorkspace(): Promise<void> { this.#workspaceRoot = null; }

  async listReferenceFiles(root: string) {
    if (this.#key(root) !== this.#workspaceRoot) throw new DocumentPortError("permission_denied", "Workspace changed");
    const prefix = workspacePrefix(root, this.#pathPlatform);
    const paths: string[] = [];
    for (const [key, file] of this.#files) {
      if (!key.startsWith(prefix)) continue;
      const relative = this.#relativeDisplayPath(file.path, key.slice(prefix.length));
      if (isReferencePath(relative)) paths.push(relative);
    }
    return { paths: paths.sort().slice(0, 50_000), truncated: paths.length > 50_000 };
  }

  async readReference(root: string, relative: string, options?: ReferenceReadOptions) {
    if (this.#key(root) !== this.#workspaceRoot || !isReferencePath(relative)) {
      throw new DocumentPortError("permission_denied", "Invalid reference");
    }
    const file = this.#files.get(this.#key(this.#join(root, relative)));
    if (!file) throw new DocumentPortError("not_found", "Reference not found");
    if (!options?.preview) return file.text;
    // The native limit counts the BOM. encodeInto stops at a complete scalar.
    const bytes = new Uint8Array(8 * 1024 - (file.hasUtf8Bom ? 3 : 0));
    const { read } = new TextEncoder().encodeInto(file.text, bytes);
    return file.text.slice(0, read);
  }

  #resolveDirectory(root: string, relative: string): string {
    const path = this.#resolvePathIn(root, relative, true);
    const directory = this.#directories.get(this.#key(path));
    if (!directory) {
      throw new DocumentPortError("not_found", `Directory not found: ${path}`);
    }
    return directory.path;
  }

  async listDirectory(
    root: string,
    relative: string,
  ): Promise<ReadonlyArray<DirectoryEntry>> {
    this.#listCalls.push({ root, relative });
    if (this.listFailure) throw this.listFailure;
    const directory = this.#resolveDirectory(root, relative);
    const prefix = workspacePrefix(directory, this.#pathPlatform);
    const entries: DirectoryEntry[] = [];
    const visit = (key: string, item: MemoryDirectory, isDirectory: boolean) => {
      if (!key.startsWith(prefix) || key === prefix) return;
      const name = this.#slashes(key.slice(prefix.length));
      if (name.includes("/") || name.startsWith(".")) return;
      if (isDirectory || /\.(md|markdown)$/i.test(name)) entries.push(this.#entry(item, isDirectory));
    };
    for (const [key, directory] of this.#directories) visit(key, directory, true);
    for (const [key, file] of this.#files) visit(key, file, false);
    return entries.sort((a, b) =>
      Number(b.isDirectory) - Number(a.isDirectory) ||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
      a.name.localeCompare(b.name),
    );
  }

  async searchWorkspace(root: string, query: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const directory = this.#resolveDirectory(root, "");
    const prefix = workspacePrefix(directory, this.#pathPlatform);
    const foldedQuery = query.trim().toLowerCase();
    const matches: WorkspaceSearchMatch[] = [];
    let truncated = false;
    if (!foldedQuery) return { matches, truncated };
    const files = [...this.#files.values()].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    for (const file of files) {
      signal?.throwIfAborted();
      const pathKey = this.#key(file.path);
      if (!pathKey.startsWith(prefix)) continue;
      const relative = this.#slashes(pathKey.slice(prefix.length));
      if (relative.split("/").some((segment) => segment.startsWith("."))) continue;
      if (!/\.(md|markdown)$/i.test(file.path)) continue;
      for (const [lineIndex, text] of file.text.split(/\r\n?|\n/).entries()) {
        for (const match of matchingLineSpans(text, foldedQuery)) {
          matches.push({
            path: file.path,
            line: lineIndex + 1,
            ...match,
          });
          if (matches.length === 200) {
            truncated = true;
            return { matches, truncated };
          }
        }
      }
    }
    return { matches, truncated };
  }

  #createTarget(root: string, relative: string, isDirectory: boolean): string {
    const parts = this.#slashes(relative).split("/");
    if (parts.includes("..")) {
      throw new DocumentPortError("permission_denied", `Entry escapes the workspace root: ${relative}`);
    }
    const name = parts.at(-1)!;
    const invalid = isDirectory
      ? parts.some(part => !part.trim() || part.startsWith(".") || /[\\:\u0000-\u001f\u007f-\u009f]/.test(part))
      : !parts[0] || name.startsWith(".") || !/\.(md|markdown)$/i.test(name) ||
        name.includes("\0") || (this.#pathPlatform === "windows" && name.includes(":"));
    if (invalid) {
      throw new DocumentPortError("io", `Invalid entry name: ${relative}`);
    }
    const parent = this.#resolveDirectory(root, parts.slice(0, -1).join("/"));
    const path = this.#join(parent, name);
    this.#requireUnused(path);
    return path;
  }

  #requireUnused(path: string): void {
    const key = this.#key(path);
    if (this.#files.has(key) || this.#directories.has(key)) {
      throw new DocumentPortError("conflict", `Already exists: ${path}`);
    }
  }

  async createDirectory(root: string, relative: string): Promise<DirectoryEntry> {
    const path = this.#createTarget(root, relative, true);
    const timestamp = this.#timestamp();
    const directory = { path, createdUnixMs: timestamp, modifiedUnixMs: timestamp };
    this.#directories.set(this.#key(path), directory);
    this.#touchParent(path, timestamp);
    return this.#entry(directory, true);
  }

  async createMarkdownFile(root: string, relative: string): Promise<DirectoryEntry> {
    const path = this.#createTarget(root, relative, false);
    const timestamp = this.#timestamp();
    const file: MemoryFile = {
      path,
      text: "",
      hasUtf8Bom: false,
      newline: "lf",
      createdUnixMs: timestamp,
      modifiedUnixMs: timestamp,
      version: `memory-version-${this.#nextRevision++}`,
    };
    this.#files.set(this.#key(path), file);
    this.#touchParent(path, timestamp);
    return this.#entry(file, false);
  }

  #resolvePathIn(root: string, relative: string, allowRoot = false): string {
    const rootKey = this.#key(root);
    if (this.#workspaceRoot !== undefined && this.#workspaceRoot !== rootKey) {
      throw new DocumentPortError("permission_denied", "Workspace changed");
    }
    if (allowRoot && !relative) return root;
    const normalized = this.#slashes(relative);
    if (normalized.split("/").some(part => !part || part === "." || part === "..") ||
        (this.#pathPlatform === "windows" && normalized.includes(":"))) {
      throw new DocumentPortError("permission_denied", `Entry escapes the workspace root: ${relative}`);
    }
    const workspace = this.#directories.get(rootKey);
    if (!workspace) {
      throw new DocumentPortError("not_found", `Workspace not found: ${root}`);
    }
    return this.#join(workspace.path, normalized);
  }

  // A case-only rename can keep every key unchanged. Iterate a snapshot so
  // reinserting an entry never visits the same subtree twice.
  #moveDirectory(source: string, target: string | null): void {
    const sourceKey = this.#key(source);
    const prefix = workspacePrefix(source, this.#pathPlatform);
    const move = <T extends MemoryDirectory>(items: Map<string, T>) => {
      for (const [key, item] of [...items]) {
        if (key !== sourceKey && !key.startsWith(prefix)) continue;
        items.delete(key);
        if (target !== null) {
          const path = key === sourceKey
            ? target
            : this.#join(target, this.#relativeDisplayPath(item.path, key.slice(prefix.length)));
          items.set(this.#key(path), { ...item, path });
        }
      }
    };
    move(this.#directories);
    move(this.#files);
  }

  #rename(path: string, toName: string): DirectoryEntry {
    const key = this.#key(path);
    const file = this.#files.get(key);
    const source = file ?? this.#directories.get(key);
    if (!source) {
      throw new DocumentPortError("not_found", `Entry not found: ${path}`);
    }
    if (!toName || this.#slashes(toName).includes("/") || toName.startsWith(".") || toName.includes("\0") ||
        (this.#pathPlatform === "windows" && toName.includes(":"))) {
      throw new DocumentPortError("io", `Invalid entry name: ${toName}`);
    }
    if (file && !/\.(md|markdown)$/i.test(toName)) {
      throw new DocumentPortError("io", `Files must keep a .md or .markdown extension: ${toName}`);
    }
    const parent = source.path.slice(0, this.#slashes(source.path).lastIndexOf("/") + 1);
    const target = parent + toName;
    if (target === source.path) return this.#entry(source, !file);
    if (this.#key(target) !== key) this.#requireUnused(target);
    if (file) {
      this.#files.delete(key);
      this.#files.set(this.#key(target), { ...file, path: target });
    } else {
      this.#moveDirectory(source.path, target);
    }
    this.#touchParent(target);
    return this.#entry({ ...source, path: target }, !file);
  }

  async renameEntry(root: string, from: string, toName: string): Promise<DirectoryEntry> {
    return this.#rename(this.#resolvePathIn(root, from), toName);
  }

  async renameDocument(path: string, newBaseName: string): Promise<string> {
    if (!/\.(md|markdown)$/i.test(path)) {
      throw new DocumentPortError("io", `Documents must have a .md or .markdown extension: ${path}`);
    }
    const file = this.#files.get(this.#key(path));
    if (!file) {
      throw new DocumentPortError("not_found", `Document not found: ${path}`);
    }
    const extension = file.path.slice(file.path.lastIndexOf("."));
    return this.#rename(file.path, newBaseName + extension).path;
  }

  async trashEntry(root: string, relative: string): Promise<void> {
    const path = this.#resolvePathIn(root, relative);
    if (this.trashFailure) throw this.trashFailure;
    const key = this.#key(path);
    if (!this.#files.delete(key)) {
      const directory = this.#directories.get(key);
      if (!directory) {
        throw new DocumentPortError("not_found", `Entry not found: ${path}`);
      }
      this.#moveDirectory(directory.path, null);
    }
    this.#touchParent(path);
  }

  get watchCalls(): ReadonlyArray<MemoryWatchCall> {
    return this.#watchCalls.map((call) => ({ ...call }));
  }

  /** Test hook: number of disk-event subscribers currently registered. */
  get diskEventHandlerCount(): number {
    return this.#diskHandlers.size;
  }

  async watchDocument(consumerId: string, path: string): Promise<void> {
    this.#watchCalls.push({ kind: "document", consumerId, path });
  }

  async watchWorkspace(consumerId: string, root: string): Promise<void> {
    this.#watchCalls.push({ kind: "workspace", consumerId, root });
  }

  async unwatch(consumerId: string): Promise<void> {
    this.#watchCalls.push({ kind: "unwatch", consumerId });
  }

  async subscribeToDiskEvents(
    handler: (event: DiskEvent) => void,
  ): Promise<() => void> {
    this.#diskHandlers.add(handler);
    return () => {
      this.#diskHandlers.delete(handler);
    };
  }

  /** Test hook: delivers a scripted disk event to all subscribers. */
  emitDiskEvent(event: DiskEvent): void {
    for (const handler of [...this.#diskHandlers]) handler({ ...event });
  }

  /** Test hook: rewrites a stored file as an external process would. */
  updateFile(path: string, text: string, version: string, modifiedUnixMs = 0): void {
    const key = this.#key(path);
    const existing = this.#files.get(key);
    if (!existing) {
      throw new DocumentPortError("not_found", `Document not found: ${path}`);
    }
    this.#lastTimestamp = Math.max(this.#lastTimestamp, modifiedUnixMs);
    this.#files.set(key, { ...existing, text, version, modifiedUnixMs });
  }

  /** Test hook: deletes a stored file as an external process would. */
  removeFile(path: string): void {
    if (!this.#files.delete(this.#key(path))) {
      throw new DocumentPortError("not_found", `Document not found: ${path}`);
    }
    this.#touchParent(path);
  }

  get drafts(): ReadonlyArray<RecoveryDraft> {
    return [...this.#drafts.values()].map((entry) => ({ ...entry.record }));
  }

  async listDrafts(): Promise<ReadonlyArray<RecoveryDraftInfo>> {
    return [...this.#drafts.values()]
      .map((entry) => this.#info(entry))
      .sort((a, b) => a.draftId.localeCompare(b.draftId));
  }

  async readDraft(draftId: string): Promise<RecoveryDraft> {
    const entry = this.#drafts.get(draftId);
    if (!entry) {
      throw new DocumentPortError("not_found", `No recovery draft: ${draftId}`);
    }
    return { ...entry.record };
  }

  async writeDraft(draft: RecoveryDraft): Promise<RecoveryDraftInfo> {
    const entry = {
      record: { ...draft },
      updatedUnixMs: this.#nextDraftStamp++,
    };
    this.#drafts.set(entry.record.draftId, entry);
    return this.#info(entry);
  }

  async discardDraft(draftId: string): Promise<void> {
    if (!this.#drafts.delete(draftId)) {
      throw new DocumentPortError("not_found", `No recovery draft: ${draftId}`);
    }
  }

  #info(entry: {
    record: RecoveryDraft;
    updatedUnixMs: number;
  }): RecoveryDraftInfo {
    return {
      draftId: entry.record.draftId,
      originalPath: entry.record.originalPath,
      title: entry.record.title,
      savedTextHash: entry.record.savedTextHash,
      savedVersion: entry.record.savedVersion,
      updatedUnixMs: entry.updatedUnixMs,
    };
  }

  get session(): PersistedSession | null {
    return this.#session ? cloneSession(this.#session) : null;
  }

  async loadSession(): Promise<PersistedSession | null> {
    return this.session;
  }

  async saveSession(session: PersistedSession): Promise<void> {
    this.#session = cloneSession(session);
  }

  /**
   * The in-memory port stores sessions synchronously on saveSession, so a
   * flush has nothing to defer; this no-op exists to honor the contract.
   */
  async flushSession(): Promise<void> {}

  async onCloseRequested(
    handler: () => void | Promise<void>,
  ): Promise<() => void> {
    this.#closeHandlers.add(handler);
    return () => {
      this.#closeHandlers.delete(handler);
    };
  }

  /** Test hook: runs every registered close-requested handler in order. */
  async emitCloseRequested(): Promise<void> {
    for (const handler of [...this.#closeHandlers]) await handler();
  }
}
