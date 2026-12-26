import type {
  DiskEvent,
  OpenedFile,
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

export type DocumentPortErrorCode =
  | "invalid_utf8"
  | "permission_denied"
  | "not_found"
  | "conflict"
  | "io";

export class DocumentPortError extends Error {
  readonly code: DocumentPortErrorCode;

  constructor(code: DocumentPortErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DocumentPortError";
    this.code = code;
  }
}

export interface SavedFile {
  readonly path: string;
  readonly modifiedUnixMs: number;
  readonly version: string;
}

export interface ClipboardImageInput {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/png" | "image/jpeg";
  readonly documentPath: string | null;
}

export interface WorkspaceRoot {
  readonly path: string;
  readonly title: string;
}

export interface ReferenceFiles {
  readonly paths: readonly string[];
  readonly truncated: boolean;
}

export interface ReferenceReadOptions {
  /** Read at most the first 8 KiB of the file, ending on a UTF-8 boundary. */
  readonly preview?: boolean;
}

export interface DirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly isDirectory: boolean;
  /** Some filesystems do not expose one or both timestamps. */
  readonly modifiedUnixMs?: number;
  readonly createdUnixMs?: number;
}

export interface WorkspaceSearchMatch {
  readonly path: string;
  readonly line: number;
  /** Zero-based Unicode code point offset in the original line. */
  readonly column: number;
  /** Offset within text when leading context was replaced by an ellipsis. */
  readonly previewColumn?: number;
  /** Original line or a preview containing the entire match. */
  readonly text: string;
  readonly matchLength: number;
}

export interface WorkspaceSearchResult {
  readonly matches: ReadonlyArray<WorkspaceSearchMatch>;
  readonly truncated: boolean;
}

export interface TranslateSegmentsOptions {
  readonly signal?: AbortSignal;
  readonly runId?: string;
  /** Ephemeral, uncommitted plain text from a single-segment request. */
  readonly onPreview?: (text: string) => void;
}

export interface DocumentPort {
  /** Local skill metadata only. Only explicit selections are resolved at send time. */
  listAssistantSkills(provider: import("../assistant/types").Provider): Promise<readonly import("../assistant/types").AssistantSkill[]>;
  /** Model metadata only. No active document or chat history is supplied. */
  listAssistantModels(request: import("../assistant/types").ModelQuery): Promise<import("../assistant/types").ModelCatalog>;
  /** Only the local chat identity and completed, displayable turns cross IPC. */
  loadAssistantHistory(): Promise<import("../assistant/types").SavedChat[]>;
  saveAssistantHistory(chats: import("../assistant/types").SavedChat[]): Promise<void>;
  /** Delete a conversation's local native binding and stop its worker. */
  releaseAssistant(conversationId: string): Promise<void>;
  /** Explicit user prompt. The native side owns all CLI discovery and credentials. */
  runAssistant(request: import("../assistant/types").AssistantRequest): Promise<string>;
  chooseAndOpenFiles(): Promise<ReadonlyArray<OpenedFile>>;
  openPath(path: string): Promise<OpenedFile>;
  chooseSavePath(suggestedName: string): Promise<SaveTarget | null>;
  write(request: PendingWriteRequest): Promise<SavedFile>;
  saveClipboardImage(input: ClipboardImageInput): Promise<string | null>;
  acquireDocumentScope(consumerId: string, path: string): Promise<void>;
  acquireWorkspaceScope(consumerId: string, root: string): Promise<void>;
  releaseAssetScope(consumerId: string): Promise<void>;
  chooseWorkspace(): Promise<WorkspaceRoot | null>;
  openWorkspacePath(path: string): Promise<WorkspaceRoot>;
  /** Clears the backend workspace anchor; best-effort, no-op outside Tauri. */
  closeWorkspace(): Promise<void>;
  listDirectory(root: string, relative: string): Promise<ReadonlyArray<DirectoryEntry>>;
  /** Workspace-relative Markdown paths only. The inventory never reads note bodies. */
  listReferenceFiles(root: string): Promise<ReferenceFiles>;
  /** Recheck the current workspace and path before reading one explicitly selected note. */
  readReference(root: string, relative: string, options?: ReferenceReadOptions): Promise<string>;
  /** Searches saved Markdown lines under the currently opened workspace root. */
  searchWorkspace(root: string, query: string, signal?: AbortSignal): Promise<WorkspaceSearchResult>;
  createMarkdownFile(root: string, relative: string): Promise<DirectoryEntry>;
  /** Creates a single directory beneath an existing workspace parent. */
  createDirectory(root: string, relative: string): Promise<DirectoryEntry>;
  renameEntry(root: string, from: string, toName: string): Promise<DirectoryEntry>;
  /**
   * Renames an open document in place: `newBaseName` is a base name without
   * an extension, the original extension is kept, and the rename stays in
   * the document's own directory. Unlike `renameEntry` no workspace anchor
   * is required — individually opened documents rename too. Resolves to the
   * new absolute path.
   */
  renameDocument(path: string, newBaseName: string): Promise<string>;
  trashEntry(root: string, relative: string): Promise<void>;
  /**
   * Watches one open document (the file does not need to exist). Watches are
   * reference-counted per consumer id; the underlying platform watch stops
   * when the last consumer unwatches.
   */
  watchDocument(consumerId: string, path: string): Promise<void>;
  /** Watches a workspace root recursively, same consumer refcounting. */
  watchWorkspace(consumerId: string, root: string): Promise<void>;
  /** Releases every watch held by the consumer. */
  unwatch(consumerId: string): Promise<void>;
  /**
   * Translates a batch of paragraphs with the configured OpenAI-compatible
   * API. The result has the same length as `segments`; each entry is the
   * translation of the segment at the same index. The settings carry no key:
   * the backend resolves the caller's key slot to a secret it holds itself.
   * Rejects with a DocumentPortError (or a plain Error) when the request
   * fails.
   */
  translateSegments(
    settings: TranslationSettings,
    segments: string[],
    options?: TranslateSegmentsOptions,
  ): Promise<string[]>;
  /**
   * Cancels all in-flight backend requests for `runId`. Best-effort and
   * idempotent; ports without a backend cancellation channel omit or no-op it.
   */
  cancelTranslation?(runId: string): Promise<void>;
  /**
   * Lists the model ids an OpenAI-compatible endpoint advertises (GET
   * {endpoint}/models with the key stored for `keySlot`), sorted by id. The
   * settings dialog uses this to populate the model picker and to test the
   * connection. Rejects with a DocumentPortError (or a plain Error) when the
   * request fails.
   */
  listTranslationModels(endpoint: string, keySlot: string): Promise<string[]>;
  /**
   * Stores the API key of one provider slot ("custom" or a preset id) in the
   * OS credential store. The key is write-only from the frontend's point of
   * view: it is never read back.
   */
  storeTranslationKey(slot: string, key: string): Promise<void>;
  /** Forgets the key stored for one provider slot. */
  deleteTranslationKey(slot: string): Promise<void>;
  /**
   * Whether a key is stored for one provider slot — the frontend's only way
   * to know a key exists, since it can never read the secret.
   */
  hasTranslationKey(slot: string): Promise<boolean>;
  /**
   * How the backend protects stored keys: "system" for the OS credential
   * store, "file" when it falls back to a weakly-protected local file.
   */
  translationKeyProtection(): Promise<TranslationKeyProtection>;
  /**
   * Subscribes to the normalized disk-event stream. Resolves to an
   * unsubscribe function. Events arrive for any path covered by an active
   * watch; consumers filter by the paths they care about.
   */
  subscribeToDiskEvents(handler: (event: DiskEvent) => void): Promise<() => void>;
  listDrafts(): Promise<ReadonlyArray<RecoveryDraftInfo>>;
  readDraft(draftId: string): Promise<RecoveryDraft>;
  writeDraft(draft: RecoveryDraft): Promise<RecoveryDraftInfo>;
  discardDraft(draftId: string): Promise<void>;
  /**
   * Loads the persisted session (recent paths, tab order, active tab,
   * workspace). Returns null when no session was ever saved.
   */
  loadSession(): Promise<PersistedSession | null>;
  saveSession(session: PersistedSession): Promise<void>;
  /**
   * Persists any pending debounced session save immediately, bypassing the
   * trailing-edge timer — e.g. before an in-app update restarts the process,
   * where the window close event is never emitted. Resolves once the store
   * write settles (or immediately when nothing is pending). Best-effort: a
   * failed write never rejects.
   */
  flushSession(): Promise<void>;
  /**
   * Registers a handler run when the window is asked to close. The handler
   * may be async (e.g. flushing recovery drafts); the window closes after it
   * settles. Resolves to an unsubscribe function.
   */
  onCloseRequested(handler: () => void | Promise<void>): Promise<() => void>;
}
