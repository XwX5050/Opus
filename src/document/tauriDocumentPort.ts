import { contextUsage, normalizeAssistantPreferences, type ContextUsage, type ModelCatalog, type SavedChat } from "../assistant/types";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { availableMonitors, getCurrentWindow, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { Store } from "@tauri-apps/plugin-store";
import type { ClipboardImageInput, DirectoryEntry, DocumentPort, DocumentPortErrorCode, ReferenceFiles, SavedFile, TranslateSegmentsOptions, WorkspaceRoot, WorkspaceSearchResult } from "./DocumentPort";
import { DocumentPortError } from "./DocumentPort";
import {
  normalizeEditorPreferences,
  normalizeThemePreference,
} from "../theme/preferences";
import { normalizeAccentColor } from "../theme/accent";
import type { DiskEvent, OpenedFile, PendingWriteRequest, PersistedSession, RecentItem, RecoveryDraft, RecoveryDraftInfo, SaveTarget } from "./types";
import {
  normalizeTranslationSettings,
  translationKeySlot,
  type TranslationKeyProtection,
  type TranslationSettings,
} from "../translate/types";
import {
  normalizeOutlinePreferences,
  normalizeSidebarPreferences,
  normalizeWorkspaceFolders,
} from "./types";
import { normalizeBookmarks } from "../workspace/bookmarks";

type OpenDto = { path: string; text: string; has_utf8_bom: boolean; newline: OpenedFile["newline"]; modified_unix_ms: number; version: string };
type SaveDto = { path: string; modified_unix_ms: number; version: string };
type WorkspaceRootDto = { path: string; title: string };
type DirectoryEntryDto = {
  name: string;
  path: string;
  is_directory: boolean;
  modified_unix_ms?: number | null;
  created_unix_ms?: number | null;
};
type WorkspaceSearchDto = {
  matches: { path: string; line: number; column: number; preview_column?: number; text: string; match_length: number }[];
  truncated: boolean;
};
type DiskEventDto =
  | { kind: "changed"; path: string; modified_unix_ms: number; version: string }
  | { kind: "missing"; path: string }
  | { kind: "moved"; from: string; to: string };
type DraftInfoDto = { draft_id: string; original_path: string | null; title: string; saved_text_hash: string; saved_version: string | null; updated_unix_ms: number };
type DraftDto = { draft_id: string; original_path: string | null; title: string; text: string; has_utf8_bom: boolean; newline: RecoveryDraft["newline"]; saved_text_hash: string; saved_version: string | null };
const codes = new Set<DocumentPortErrorCode>(["invalid_utf8", "permission_denied", "not_found", "conflict", "io"]);

function failure(error: unknown): DocumentPortError {
  if (typeof error === "object" && error && "code" in error && "message" in error) {
    const { code, message } = error as { code: string; message: string };
    if (codes.has(code as DocumentPortErrorCode)) return new DocumentPortError(code as DocumentPortErrorCode, message, { cause: error });
  }
  return new DocumentPortError("io", error instanceof Error ? error.message : String(error), { cause: error });
}

const opened = (dto: OpenDto): OpenedFile => ({ path: dto.path, text: dto.text, hasUtf8Bom: dto.has_utf8_bom, newline: dto.newline, modifiedUnixMs: dto.modified_unix_ms, version: dto.version });
const saved = (dto: SaveDto): SavedFile => ({ path: dto.path, modifiedUnixMs: dto.modified_unix_ms, version: dto.version });
const workspaceRoot = (dto: WorkspaceRootDto): WorkspaceRoot => ({ path: dto.path, title: dto.title });
const directoryEntry = (dto: DirectoryEntryDto): DirectoryEntry => ({
  name: dto.name,
  path: dto.path,
  isDirectory: dto.is_directory,
  ...(dto.modified_unix_ms != null ? { modifiedUnixMs: dto.modified_unix_ms } : {}),
  ...(dto.created_unix_ms != null ? { createdUnixMs: dto.created_unix_ms } : {}),
});
let searchSequence = 0;
let assistantSequence = 0;

async function assistantCall<T>(
  signal: AbortSignal,
  call: (runId: string) => Promise<T>,
): Promise<T> {
  const aborted = () => new DOMException("Aborted", "AbortError");
  if (signal.aborted) throw aborted();
  const runId = `assistant-${Date.now()}-${++assistantSequence}`;
  const cancel = () => { void invoke("cancel_assistant", { runId }).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await call(runId);
    if (signal.aborted) throw aborted();
    return result;
  } catch (error) {
    if (signal.aborted) throw aborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
const workspaceSearch = (dto: WorkspaceSearchDto): WorkspaceSearchResult => ({
  matches: dto.matches.map((match) => ({
    path: match.path,
    line: match.line,
    column: match.column,
    ...(match.preview_column === undefined ? {} : { previewColumn: match.preview_column }),
    text: match.text,
    matchLength: match.match_length,
  })),
  truncated: dto.truncated,
});
const diskEvent = (dto: DiskEventDto): DiskEvent =>
  dto.kind === "changed"
    ? { kind: "changed", path: dto.path, modifiedUnixMs: dto.modified_unix_ms, version: dto.version }
    : dto.kind === "moved"
      ? { kind: "moved", from: dto.from, to: dto.to }
      : { kind: "missing", path: dto.path };
const draftInfo = (dto: DraftInfoDto): RecoveryDraftInfo => ({ draftId: dto.draft_id, originalPath: dto.original_path, title: dto.title, savedTextHash: dto.saved_text_hash, savedVersion: dto.saved_version, updatedUnixMs: dto.updated_unix_ms });
const draft = (dto: DraftDto): RecoveryDraft => ({ draftId: dto.draft_id, originalPath: dto.original_path, title: dto.title, text: dto.text, hasUtf8Bom: dto.has_utf8_bom, newline: dto.newline, savedTextHash: dto.saved_text_hash, savedVersion: dto.saved_version });

// The asset-protocol URL builder lives here so that the rest of the app never
// imports @tauri-apps/api/core directly.
export const tauriImagePreviewUrl = (path: string): string => convertFileSrc(path);

/**
 * Perf harness hook (scripts/measure-startup.mjs): reports the first frame
 * after the editor mounts to the backend, which appends a UNIX-millisecond
 * timestamp to the file named by the MARKDOWN_EDIT_PERF_MARK environment
 * variable — a no-op when that variable is unset, so production behavior is
 * untouched. Outside the Tauri webview this does nothing at all.
 */
export const reportEditorEditable = (): void => {
  if (!("__TAURI_INTERNALS__" in window)) return;
  void invoke("perf_mark_editor_editable").catch(() => {
    // Instrumentation must never affect editing.
  });
};

const SESSION_STORE_FILE = "session.json";
const sessionStore = () => Store.load(SESSION_STORE_FILE);

// Debounce window for session persistence, mirroring window-geometry writes.
const SESSION_SAVE_DEBOUNCE_MS = 500;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/** Validates a persisted session; malformed entries are dropped, not fatal. */
const parseSession = (value: unknown): PersistedSession | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const accentColor = normalizeAccentColor(record.accentColor);
  const recent: RecentItem[] = (Array.isArray(record.recent) ? record.recent : [])
    .filter((entry): entry is { path: string; kind: "file" | "folder" } =>
      typeof entry === "object" && entry !== null &&
      typeof (entry as { path?: unknown }).path === "string" &&
      ((entry as { kind?: unknown }).kind === "file" ||
        (entry as { kind?: unknown }).kind === "folder"))
    .map((entry) => ({ path: entry.path, kind: entry.kind }))
    .slice(0, 10);
  return {
    recent,
    openPaths: asStringArray(record.openPaths),
    activePath: typeof record.activePath === "string" ? record.activePath : null,
    workspacePath:
      typeof record.workspacePath === "string" ? record.workspacePath : null,
    ...(record.workspaceFolders !== undefined
      ? { workspaceFolders: normalizeWorkspaceFolders(record.workspaceFolders) }
      : {}),
    ...(record.bookmarks !== undefined
      ? { bookmarks: normalizeBookmarks(record.bookmarks) }
      : {}),
    // Theme/editor preferences are optional (sessions predate them); invalid
    // stored values are normalized to defaults by the theme module.
    ...(record.theme !== undefined
      ? { theme: normalizeThemePreference(record.theme) }
      : {}),
    ...(accentColor && { accentColor }),
    ...(record.editorPreferences !== undefined
      ? { editorPreferences: normalizeEditorPreferences(record.editorPreferences) }
      : {}),
    // Sidebar preferences are optional too; malformed values fall back to the
    // all-expanded defaults.
    ...(record.sidebar !== undefined
      ? { sidebar: normalizeSidebarPreferences(record.sidebar) }
      : {}),
    ...(record.assistant !== undefined
      ? { assistant: normalizeAssistantPreferences(record.assistant) }
      : {}),
    ...(record.outline !== undefined
      ? { outline: normalizeOutlinePreferences(record.outline) }
      : {}),
    // Translation settings are optional too; malformed stored values fall
    // back to the defaults in the translate module. A pre-slot session's
    // plaintext keys are never part of the settings — loadSession migrates
    // them into the credential store first (see migrateLegacyTranslationKeys).
    ...(record.translationSettings !== undefined
      ? {
          translationSettings: normalizeTranslationSettings(
            record.translationSettings,
          ).settings,
        }
      : {}),
  };
};

/**
 * The raw plaintext key fields of a pre-slot `translationSettings` record, or
 * null when the record has none. Kept verbatim (not re-derived) so a session
 * write can put back exactly what the upgrade found.
 */
const legacyKeyFields = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  if (record.apiKey !== undefined) fields.apiKey = record.apiKey;
  if (record.presetApiKeys !== undefined) {
    fields.presetApiKeys = record.presetApiKeys;
  }
  return Object.keys(fields).length > 0 ? fields : null;
};

interface WindowGeometry {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}

const parseGeometry = (value: unknown): WindowGeometry | null => {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const { width, height, x, y } = record;
  if (
    typeof width !== "number" || typeof height !== "number" ||
    typeof x !== "number" || typeof y !== "number" ||
    width <= 0 || height <= 0
  ) {
    return null;
  }
  return { width, height, x, y };
};

/**
 * Applies the persisted window size/position, then persists future geometry
 * changes (debounced) into the session store. Resolves to a stop function.
 * Physical pixels are stored and restored as-is, so the round trip is stable
 * on a given display setup.
 */
export async function restoreWindowGeometry(): Promise<() => void> {
  const win = getCurrentWindow();
  const store = await sessionStore();
  const saved = parseGeometry(await store.get("windowGeometry"));
  if (saved) {
    await win.setSize(new PhysicalSize(saved.width, saved.height));
    // The saved position may belong to a display that is no longer
    // connected; only restore it when it lands on a current display,
    // otherwise let the OS place the window.
    const monitors = await availableMonitors().catch(() => []);
    const onScreen = monitors.some((monitor) => {
      const { x, y } = monitor.position;
      const { width, height } = monitor.size;
      return (
        saved.x >= x && saved.y >= y &&
        saved.x < x + width && saved.y < y + height
      );
    });
    if (onScreen) {
      await win.setPosition(new PhysicalPosition(saved.x, saved.y));
    }
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const persist = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void (async () => {
        // Fullscreen presentation bounds must not replace the user's
        // normal window size when the app is closed mid-talk.
        if (await win.isFullscreen()) return;
        const size = await win.innerSize();
        const position = await win.outerPosition();
        await store.set("windowGeometry", {
          width: size.width,
          height: size.height,
          x: position.x,
          y: position.y,
        });
        await store.save();
      })().catch(() => {
        // Geometry persistence is best-effort.
      });
    }, 500);
  };
  const unlistenResize = await win.onResized(persist);
  const unlistenMove = await win.onMoved(persist);
  return () => {
    unlistenResize();
    unlistenMove();
    if (timer) clearTimeout(timer);
  };
}


const parentDirectoryOf = (path: string): string | null => {
  const normalized = path.replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return index === 0 ? "/" : null;
  return normalized.slice(0, index);
};

const timestampedImageName = (mimeType: ClipboardImageInput["mimeType"], now: Date): string => {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `image-${stamp}.${mimeType === "image/png" ? "png" : "jpg"}`;
};

export interface DocumentPortErrorContext {
  readonly path: string;
  readonly source: "dialog" | "event";
}
export type DocumentPortErrorHandler = (error: DocumentPortError, context: DocumentPortErrorContext) => void;

function report(handler: DocumentPortErrorHandler, error: unknown, context: DocumentPortErrorContext): void {
  try { handler(error instanceof DocumentPortError ? error : failure(error), context); } catch { /* error observers must not break document delivery */ }
}

export function createTauriDocumentPort(onError: DocumentPortErrorHandler = () => {}): DocumentPort {
  const openPath = async (path: string) => {
    try { return opened(await invoke<OpenDto>("open_document", { path })); } catch (error) { throw failure(error); }
  };
  // Session writes are debounced: setting-dialog keystrokes fire one
  // saveSession each, and every write is a Store.load + set + save round
  // trip. A trailing-edge timer collapses a burst into a single write (the
  // latest snapshot wins). Translation-settings changes bypass the timer and
  // write immediately — the provider a document is translated with must
  // survive even a force-kill or an in-app relaunch, and settings are applied
  // in discrete steps rather than keystroke bursts, so the extra write is
  // cheap. API keys are no longer part of the session at all: they go
  // straight to the OS credential store (see migrateLegacyTranslationKeys).
  // Do not let an older transcript write finish after a delete or a newer turn.
  let chatWrites: Promise<void> | undefined;
  let chatWriteFailed = false;
  const releases = new Set<Promise<void>>();
  const flushChats = async () => {
    await Promise.allSettled([chatWrites, ...releases]);
  };
  let sessionSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSession: PersistedSession | null = null;
  // Translation settings of the last successful store write; a differing
  // session flushes immediately instead of waiting out the debounce.
  let lastFlushedTranslationSettings: TranslationSettings | null = null;
  const sameTranslationSettings = (
    a: TranslationSettings | null,
    b: TranslationSettings | null,
  ): boolean =>
    a === null || b === null
      ? a === b
      : a.endpoint === b.endpoint &&
        a.model === b.model &&
        a.targetLanguage === b.targetLanguage &&
        a.concurrency === b.concurrency;
  // Plaintext key fields of a pre-slot session that could not be handed over
  // to the credential store yet. Held verbatim for the rest of the run so
  // every session write re-attaches them: a failed migration must never be
  // turned into a lost key by a later save. Cleared once a migration lands.
  let unmigratedLegacyKeys: Record<string, unknown> | null = null;
  const withUnmigratedLegacyKeys = (
    session: PersistedSession,
  ): PersistedSession => {
    const settings = session.translationSettings;
    if (unmigratedLegacyKeys === null || settings === undefined) return session;
    // The extra fields are the legacy shape normalizeTranslationSettings
    // reports as pending; they are restored here only so the next launch can
    // retry the migration, never to reach the frontend.
    return {
      ...session,
      translationSettings: {
        ...settings,
        ...unmigratedLegacyKeys,
      } as unknown as TranslationSettings,
    };
  };
  /**
   * Hands the plaintext keys of a pre-slot session over to the credential
   * store, then persists the sanitized session immediately so the plaintext
   * copy does not outlive the launch that migrated it. Best-effort by design:
   * a failure leaves the plaintext fields on disk (and in every write of this
   * run) for the next launch to retry.
   */
  const migrateLegacyTranslationKeys = async (raw: unknown): Promise<void> => {
    if (typeof raw !== "object" || raw === null) {
      unmigratedLegacyKeys = null;
      return;
    }
    const fields = legacyKeyFields(
      (raw as Record<string, unknown>).translationSettings,
    );
    if (fields === null) {
      unmigratedLegacyKeys = null;
      return;
    }
    const { pendingKeys } = normalizeTranslationSettings(
      (raw as Record<string, unknown>).translationSettings,
    );
    try {
      for (const [slot, key] of Object.entries(pendingKeys)) {
        await invoke("store_translation_key", { slot, key });
      }
    } catch {
      unmigratedLegacyKeys = fields;
      return;
    }
    unmigratedLegacyKeys = null;
    try {
      const store = await sessionStore();
      await store.set("session", parseSession(raw));
      await store.save();
    } catch {
      // Every key already sits in the credential store, so re-running the
      // (idempotent) migration on the next launch is harmless; until then the
      // plaintext copy simply stays where it is.
    }
  };
  const flushSession = async (): Promise<void> => {
    if (sessionSaveTimer) {
      clearTimeout(sessionSaveTimer);
      sessionSaveTimer = null;
    }
    const session = pendingSession;
    pendingSession = null;
    await flushChats();
    if (session === null) return;
    try {
      const store = await sessionStore();
      await store.set("session", withUnmigratedLegacyKeys(session));
      await store.save();
      const settings = session.translationSettings ?? null;
      if (settings !== null) lastFlushedTranslationSettings = settings;
    } catch {
      // Session persistence is best-effort; a failed flush must never
      // block the window from closing or the app from relaunching.
    }
  };
  return {
    openPath,
    async chooseAndOpenFiles() {
      const selection = await open({ directory: false, multiple: true, filters: [{ name: "Markdown", extensions: ["md", "markdown"] }] });
      if (selection === null) return [];
      const files: OpenedFile[] = [];
      for (const path of Array.isArray(selection) ? selection : [selection]) {
        try { files.push(await openPath(path)); } catch (error) { report(onError, error, { path, source: "dialog" }); }
      }
      return files;
    },
    async chooseSavePath(suggestedName: string): Promise<SaveTarget | null> {
      const path = await save({ defaultPath: suggestedName, filters: [{ name: "Markdown", extensions: ["md", "markdown"] }] });
      if (path === null) return null;
      try { return { path, expectedVersion: (await openPath(path)).version }; }
      catch (error) { if (error instanceof DocumentPortError && error.code === "not_found") return { path, expectedVersion: null }; throw error; }
    },
    async write(request: PendingWriteRequest) {
      if (!Object.isFrozen(request)) throw new TypeError("PendingWriteRequest must be frozen");
      try {
        return saved(await invoke<SaveDto>("save_document", { request: { request_id: request.requestId, document_id: request.documentId, target_path: request.targetPath, text: request.text, has_utf8_bom: request.hasUtf8Bom, newline: request.newline, expected_version: request.expectedVersion, path_platform: request.pathPlatform } }));
      } catch (error) { throw failure(error); }
    },
    async saveClipboardImage(input: ClipboardImageInput): Promise<string | null> {
      const name = timestampedImageName(input.mimeType, new Date());
      const directory = input.documentPath === null ? null : parentDirectoryOf(input.documentPath);
      const path = await save({
        defaultPath: directory ? `${directory}/${name}` : name,
        filters: [{ name: "Image", extensions: [input.mimeType === "image/png" ? "png" : "jpg"] }],
      });
      if (path === null) return null;
      try {
        await invoke("save_clipboard_image", { path, bytes: input.bytes, mimeType: input.mimeType });
      } catch (error) { throw failure(error); }
      // The dialog reports native separators (`\` on Windows) while the
      // directory derived from the document path is `/`-separated on every
      // platform: compare the normalized spellings, so a pick that stays
      // inside the document's directory becomes the markdown-relative path
      // instead of an absolute Windows path with backslashes. The slice is
      // length-identical on both spellings, so the tail is the file name or
      // subpath below the directory, always `/`-separated.
      if (directory) {
        const normalized = path.replaceAll("\\", "/");
        const prefix = `${directory}/`;
        if (normalized.startsWith(prefix)) return normalized.slice(prefix.length);
      }
      return path;
    },
    async acquireDocumentScope(consumerId: string, path: string): Promise<void> {
      try { await invoke("acquire_document_scope", { consumerId, path }); } catch (error) { throw failure(error); }
    },
    async acquireWorkspaceScope(consumerId: string, root: string): Promise<void> {
      try { await invoke("acquire_workspace_scope", { consumerId, root }); } catch (error) { throw failure(error); }
    },
    async releaseAssetScope(consumerId: string): Promise<void> {
      try { await invoke("release_asset_scope", { consumerId }); } catch (error) { throw failure(error); }
    },
    async chooseWorkspace(): Promise<WorkspaceRoot | null> {
      try {
        // The native panel must come from the JS dialog plugin (presented on
        // the main thread); a blocking_pick_folder in a sync Rust command
        // freezes the app on macOS.
        const selected = await open({ directory: true, multiple: false });
        const path = Array.isArray(selected) ? selected[0] : selected;
        if (!path) return null;
        const dto = await invoke<WorkspaceRootDto>("open_workspace", { root: path });
        return workspaceRoot(dto);
      } catch (error) { throw failure(error); }
    },
    async openWorkspacePath(path: string): Promise<WorkspaceRoot> {
      try { return workspaceRoot(await invoke<WorkspaceRootDto>("open_workspace", { root: path })); } catch (error) { throw failure(error); }
    },
    async closeWorkspace(): Promise<void> {
      try { await invoke("close_workspace"); } catch (error) { throw failure(error); }
    },
    async listDirectory(root: string, relative: string): Promise<ReadonlyArray<DirectoryEntry>> {
      try { return (await invoke<DirectoryEntryDto[]>("list_directory", { root, relative })).map(directoryEntry); } catch (error) { throw failure(error); }
    },
    async listReferenceFiles(root) {
      try { return await invoke<ReferenceFiles>("list_reference_files", { root }); } catch (error) { throw failure(error); }
    },
    async readReference(root, relative, options) {
      try {
        return await invoke<string>("read_reference", {
          root, relative, ...(options?.preview ? { preview: true } : {}),
        });
      } catch (error) { throw failure(error); }
    },
    async searchWorkspace(root: string, query: string, signal?: AbortSignal): Promise<WorkspaceSearchResult> {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const searchId = signal ? `search-${Date.now()}-${++searchSequence}` : undefined;
      const abort = () => {
        void invoke("cancel_workspace_search", { searchId }).catch(() => {});
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const result = await invoke<WorkspaceSearchDto>("search_workspace", {
          root, query, ...(searchId ? { searchId } : {}),
        });
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        return workspaceSearch(result);
      } catch (error) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        throw failure(error);
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
    async createMarkdownFile(root: string, relative: string): Promise<DirectoryEntry> {
      try { return directoryEntry(await invoke<DirectoryEntryDto>("create_markdown_file", { root, relative })); } catch (error) { throw failure(error); }
    },
    async createDirectory(root: string, relative: string): Promise<DirectoryEntry> {
      try { return directoryEntry(await invoke<DirectoryEntryDto>("create_directory", { root, relative })); } catch (error) { throw failure(error); }
    },
    async renameEntry(root: string, from: string, toName: string): Promise<DirectoryEntry> {
      try { return directoryEntry(await invoke<DirectoryEntryDto>("rename_entry", { root, from, toName })); } catch (error) { throw failure(error); }
    },
    async renameDocument(path: string, newBaseName: string): Promise<string> {
      try { return await invoke<string>("rename_document", { path, newBaseName }); } catch (error) { throw failure(error); }
    },
    async trashEntry(root: string, relative: string): Promise<void> {
      try { await invoke("trash_entry", { root, relative }); } catch (error) { throw failure(error); }
    },
    async watchDocument(consumerId: string, path: string): Promise<void> {
      try { await invoke("watch_document", { consumerId, path }); } catch (error) { throw failure(error); }
    },
    async watchWorkspace(consumerId: string, root: string): Promise<void> {
      try { await invoke("watch_workspace", { consumerId, root }); } catch (error) { throw failure(error); }
    },
    async unwatch(consumerId: string): Promise<void> {
      try { await invoke("unwatch", { consumerId }); } catch (error) { throw failure(error); }
    },
    listAssistantSkills(provider) {
      return invoke("assistant_skills", { provider });
    },
    listAssistantModels({ provider, model, signal }) {
      return assistantCall(signal, runId => invoke<ModelCatalog>("assistant_models", {
        runId, provider, ...(model && { model }),
      }));
    },
    async loadAssistantHistory() {
      await flushChats();
      return invoke<SavedChat[]>("load_assistant_history");
    },
    saveAssistantHistory(chats) {
      const write = (chatWrites ?? Promise.resolve()).then(() => invoke<void>("save_assistant_history", { chats }));
      chatWrites = write.then(() => { chatWriteFailed = false; }, () => { chatWriteFailed = true; });
      return write;
    },
    async releaseAssistant(conversationId) {
      // Dispatch cancellation immediately, but do not let relaunch overtake
      // an in-flight removal of a native session binding.
      const release = invoke<void>("release_assistant", { conversationId });
      releases.add(release);
      try { await release; } finally { releases.delete(release); }
    },
    async runAssistant({ conversationId, referenceFollowup, provider, model, effort, fast, skillIds, prompt, signal, onDelta, onUsage, onRestored }) {
      // A cold CLI may have to recover from the local transcript. Never
      // read the snapshot from one turn before a pending or failed write.
      if (chatWrites) await chatWrites;
      if (chatWriteFailed) throw "storage";
      let active = true;
      let restored = false;
      const reportRecovery = () => {
        if (!restored && !signal.aborted) onRestored?.();
        restored = true;
      };
      let last: ContextUsage | undefined;
      const publish = (value: unknown) => {
        if (!active || signal.aborted || !onUsage) return;
        const sample = contextUsage(value);
        if (!sample || (sample.usedTokens === last?.usedTokens && sample.contextWindow === last.contextWindow)) return;
        last = sample;
        onUsage(sample);
      };
      try {
        type Result = string | { text: string; usage?: ContextUsage | null; restored?: boolean };
        const result = await assistantCall(signal, runId => invoke<Result>("run_assistant", {
          runId, conversationId, provider, prompt,
          ...(referenceFollowup && { referenceFollowup }),
          ...(skillIds?.length && { skillIds }),
          ...(model && { selection: {
            model, ...(effort && { effort }),
            ...(provider === "codex" && typeof fast === "boolean" && { fast }),
          } }),
          onDelta: new Channel<string | ContextUsage | { restored: true }>(event => {
            if (!active || signal.aborted) return;
            if (typeof event === "string") onDelta(event);
            else if (event && typeof event === "object" && "restored" in event && event.restored === true) reportRecovery();
            else publish(event);
          }),
        }));
        if (typeof result === "string") return result;
        if (result.restored === true) reportRecovery();
        publish(result.usage);
        return result.text;
      } finally {
        active = false;
      }
    },
    async translateSegments(
      settings: TranslationSettings,
      segments: string[],
      options?: TranslateSegmentsOptions,
    ): Promise<string[]> {
      const signal = options?.signal;
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const payload: Record<string, unknown> = {
        settings: {
          endpoint: settings.endpoint,
          // The backend holds the secret; the frontend only names the slot
          // its settings currently address.
          keySlot: translationKeySlot(settings),
          model: settings.model,
          targetLanguage: settings.targetLanguage,
        },
        segments,
      };
      if (options?.runId !== undefined) {
        payload.runId = options.runId;
      }
      const preview = options?.onPreview;
      let listening = true;
      if (preview && segments.length === 1) {
        payload.onPreview = new Channel<string>((text) => {
          if (listening && !signal?.aborted) preview(text);
        });
      }
      const request = invoke<string[]>("translate_segments", payload).finally(() => {
        listening = false;
      });
      if (!signal) {
        try {
          return await request;
        } catch (error) {
          throw failure(error);
        }
      }
      // Prevent an unhandled rejection warning if abort wins the race first.
      void request.catch(() => {});
      let onAbort: (() => void) | null = null;
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          if (options?.runId !== undefined) {
            void invoke("cancel_translation", { runId: options.runId }).catch(() => {});
          }
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
      try {
        return await Promise.race([
          request.catch((error) => {
            throw failure(error);
          }),
          aborted,
        ]);
      } finally {
        if (onAbort !== null) signal.removeEventListener("abort", onAbort);
      }
    },
    async cancelTranslation(runId: string): Promise<void> {
      try {
        await invoke("cancel_translation", { runId });
      } catch {
        // Cancellation is best-effort.
      }
    },
    async listTranslationModels(endpoint: string, keySlot: string): Promise<string[]> {
      try {
        return await invoke<string[]>("list_translation_models", { endpoint, keySlot });
      } catch (error) { throw failure(error); }
    },
    async storeTranslationKey(slot: string, key: string): Promise<void> {
      try { await invoke("store_translation_key", { slot, key }); } catch (error) { throw failure(error); }
    },
    async deleteTranslationKey(slot: string): Promise<void> {
      try { await invoke("delete_translation_key", { slot }); } catch (error) { throw failure(error); }
    },
    async hasTranslationKey(slot: string): Promise<boolean> {
      try { return await invoke<boolean>("has_translation_key", { slot }); } catch (error) { throw failure(error); }
    },
    async translationKeyProtection(): Promise<TranslationKeyProtection> {
      try {
        // Anything that is not the OS credential store is treated as the weak
        // file fallback: the warning may show up unnecessarily, but the dialog
        // never claims a protection level the backend did not confirm.
        return (await invoke<string>("translation_key_protection")) === "system"
          ? "system"
          : "file";
      } catch (error) { throw failure(error); }
    },
    subscribeToDiskEvents(handler: (event: DiskEvent) => void): Promise<() => void> {
      return listen<DiskEventDto>("document-disk-event", (event) => handler(diskEvent(event.payload)));
    },
    async listDrafts(): Promise<ReadonlyArray<RecoveryDraftInfo>> {
      try { return (await invoke<DraftInfoDto[]>("list_recovery_drafts")).map(draftInfo); } catch (error) { throw failure(error); }
    },
    async readDraft(draftId: string): Promise<RecoveryDraft> {
      try { return draft(await invoke<DraftDto>("read_recovery_draft", { draftId })); } catch (error) { throw failure(error); }
    },
    async writeDraft(record: RecoveryDraft): Promise<RecoveryDraftInfo> {
      try {
        return draftInfo(await invoke<DraftInfoDto>("write_recovery_draft", {
          request: {
            draft_id: record.draftId,
            original_path: record.originalPath,
            title: record.title,
            text: record.text,
            has_utf8_bom: record.hasUtf8Bom,
            newline: record.newline,
            saved_text_hash: record.savedTextHash,
            saved_version: record.savedVersion,
          },
        }));
      } catch (error) { throw failure(error); }
    },
    async discardDraft(draftId: string): Promise<void> {
      try { await invoke("discard_recovery_draft", { draftId }); } catch (error) { throw failure(error); }
    },
    async loadSession(): Promise<PersistedSession | null> {
      try {
        const store = await sessionStore();
        const raw = await store.get("session");
        const session = parseSession(raw);
        // Upgrade path for sessions written before slot addressing: their
        // plaintext keys go into the credential store now, and only then is
        // the sanitized session persisted. Never fatal — a failed migration
        // keeps the plaintext fields and retries on the next launch.
        await migrateLegacyTranslationKeys(raw);
        return session;
      } catch (error) { throw failure(error); }
    },
    async saveSession(session: PersistedSession): Promise<void> {
      // Hold the submitted snapshot while the trailing-edge timer is pending.
      pendingSession = structuredClone(session);
      if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
      const settings = session.translationSettings ?? null;
      if (!sameTranslationSettings(settings, lastFlushedTranslationSettings)) {
        // Translation settings changed: persist right away instead of
        // waiting out the debounce, so a configured API key survives an
        // in-app relaunch or a process that dies before the timer fires.
        await flushSession();
        return;
      }
      sessionSaveTimer = setTimeout(() => {
        void flushSession();
      }, SESSION_SAVE_DEBOUNCE_MS);
    },
    flushSession,
    onCloseRequested(handler: () => void | Promise<void>): Promise<() => void> {
      const win = getCurrentWindow();
      return win.onCloseRequested(async (event) => {
        // Hold the window until the flush settles; even a failed flush must
        // never trap the user in the app, hence destroy in finally.
        event.preventDefault();
        try {
          await handler();
        } catch {
          // Best-effort flush; closing proceeds regardless.
        } finally {
          // Persist any pending debounced session save before the window
          // goes away, or the latest preference change would be dropped.
          await flushSession();
          await win.destroy();
        }
      });
    },
  };
}

export interface OpenPathSubscriptions {
  ready(): Promise<void>;
  dispose(): Promise<void>;
}

export interface ImageDrop {
  readonly paths: ReadonlyArray<string>;
  readonly x: number;
  readonly y: number;
}

/**
 * Subscribes to natively dropped image files. Tauri 2 with the default
 * `dragDropEnabled: true` delivers drops only through the native window
 * event (see src-tauri/src/lib.rs); the webview never receives HTML5 drops
 * with real file paths, so image insertion is driven by this event.
 */
export async function subscribeToImageDrops(
  onImages: (drop: ImageDrop) => void,
  signal?: AbortSignal,
): Promise<UnlistenFn> {
  const unlisten = await listen<{ paths: string[]; x: number; y: number }>(
    "image-files-dropped",
    (event) => {
      // Native coordinates are physical pixels; the editor works in CSS pixels.
      const scale = window.devicePixelRatio || 1;
      onImages({
        paths: [...event.payload.paths],
        x: event.payload.x / scale,
        y: event.payload.y / scale,
      });
    },
  );
  if (signal?.aborted) {
    unlisten();
    return () => {};
  }
  return unlisten;
}

/**
 * Subscribes to native menu actions. The backend menu (src-tauri/src/menu.rs)
 * forwards every custom `menu.*` item id as the string payload of a
 * "menu-action" event; predefined items (undo, copy, about, …) are handled
 * natively and never reach this listener.
 */
export async function subscribeToMenuActions(
  onAction: (action: string) => void,
  signal?: AbortSignal,
): Promise<UnlistenFn> {
  const unlisten = await listen<string>("menu-action", (event) => {
    onAction(event.payload);
  });
  if (signal?.aborted) {
    unlisten();
    return () => {};
  }
  return unlisten;
}

export async function subscribeToOpenPaths(port: DocumentPort, onFiles: (files: ReadonlyArray<OpenedFile>) => void, onDirectory: (path: string) => void = () => {}, onError: DocumentPortErrorHandler = () => {}, signal?: AbortSignal): Promise<OpenPathSubscriptions> {
  let isReady = false;
  let disposed = false;
  let generation = 0;
  type Payload = { files: string[]; directories: string[] };
  const queued: Payload[] = [];
  const inFlight = new Set<Promise<void>>();
  const active = (token: number) => !disposed && token === generation;
  const consumeReady = async (payload: Payload, token: number) => {
    const files: OpenedFile[] = [];
    for (const path of payload.directories) {
      if (!active(token)) return;
      try { onDirectory(path); } catch (error) { if (active(token)) report(onError, error, { path, source: "event" }); }
    }
    for (const path of payload.files) {
      if (!active(token)) return;
      try {
        const file = await port.openPath(path);
        if (!active(token)) return;
        files.push(file);
      } catch (error) {
        if (!active(token)) return;
        report(onError, error, { path, source: "event" });
      }
    }
    if (files.length && active(token)) {
      try { onFiles(files); } catch (error) { if (active(token)) report(onError, error, { path: files[0].path, source: "event" }); }
    }
  };
  const track = (operation: Promise<void>) => {
    inFlight.add(operation);
    void operation.then(() => inFlight.delete(operation), () => inFlight.delete(operation));
    return operation;
  };
  let pumpPromise: Promise<void> | null = null;
  const pump = (): Promise<void> => {
    if (pumpPromise) return pumpPromise;
    const token = generation;
    const operation = (async () => {
      while (active(token) && queued.length) {
        const payload = queued[0];
        await consumeReady(payload, token);
        if (active(token) && queued[0] === payload) queued.shift();
      }
    })();
    pumpPromise = track(operation);
    void operation.then(() => {
      if (pumpPromise === operation) pumpPromise = null;
      if (active(token) && queued.length) void pump();
    }, () => { if (pumpPromise === operation) pumpPromise = null; });
    return operation;
  };
  const receive = (payload: Payload) => {
    if (disposed) return;
    queued.push(payload);
    if (isReady) void pump();
  };
  const unlisten: UnlistenFn = await listen<Payload>("open-paths", event => receive(event.payload));
  if (signal?.aborted) {
    disposed = true;
    generation += 1;
    queued.length = 0;
    unlisten();
    return { async ready() {}, async dispose() {} };
  }
  try { await emit("frontend-ready"); } catch (error) { unlisten(); throw error; }
  let disposePromise: Promise<void> | null = null;
  return {
    async ready() {
      if (disposed) return;
      if (isReady) { await pump(); return; }
      isReady = true;
      await pump();
    },
    dispose() {
      if (disposePromise) return disposePromise;
      disposed = true; generation += 1; queued.length = 0; unlisten();
      disposePromise = Promise.allSettled([...inFlight]).then(() => undefined);
      return disposePromise;
    },
  };
}
