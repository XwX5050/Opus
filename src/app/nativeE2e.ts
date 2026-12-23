import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { EditorView } from "@codemirror/view";
import type { DocumentPort } from "../document/DocumentPort";
import { normalizePathKey } from "../document/documentReducer";
import { detectPathPlatform } from "../document/platform";
import type {
  DocumentSnapshot,
  PathPlatform,
  RecoveryDraftInfo,
} from "../document/types";
import type { useAppController } from "./useAppController";

/**
 * Native end-to-end scenario runner.
 *
 * This module is compiled only into the dedicated native test build
 * (`vite build --mode native-e2e`) and is imported dynamically by AppShell
 * behind `import.meta.env.MODE === "native-e2e"`. It drives the real
 * controller and the real CodeMirror view over the real
 * TauriDocumentPort; an external Node orchestrator
 * (`scripts/native-e2e.mjs`) launches the process, mutates fixtures, reads
 * the marker/report files, and verifies on-disk bytes independently.
 *
 * Nothing here may be imported by normal application modules. The backend
 * only accepts a phase for markers and a report body: scenario, marker path,
 * and report path come from the orchestrator's process environment.
 */

export type NativeE2eScenario =
  | "assistant"
  | "presentation"
  | "smoke"
  | "edit-save"
  | "external-change"
  | "recovery";

export const NATIVE_E2E_SCENARIOS: ReadonlyArray<NativeE2eScenario> = [
  "assistant",
  "presentation",
  "smoke",
  "edit-save",
  "external-change",
  "recovery",
];

const SCENARIO_SET: ReadonlySet<string> = new Set(NATIVE_E2E_SCENARIOS);

export const isNativeE2eScenario = (
  value: unknown,
): value is NativeE2eScenario =>
  typeof value === "string" && SCENARIO_SET.has(value);

export const NATIVE_E2E_IDENTIFIER_SUFFIX = ".native-e2e";
export const NATIVE_E2E_PRODUCTION_IDENTIFIER = "com.xiongweini.markdown-edit";

/**
 * A native test run must never touch the production bundle's session or
 * recovery data. The backend validates this too; the frontend check fails
 * fast before any scenario side effect.
 */
export const assertNativeE2eIdentifier = (identifier: string): void => {
  if (
    identifier === NATIVE_E2E_PRODUCTION_IDENTIFIER ||
    identifier.length <= NATIVE_E2E_IDENTIFIER_SUFFIX.length ||
    !identifier.endsWith(NATIVE_E2E_IDENTIFIER_SUFFIX)
  ) {
    throw new Error(
      `native E2E refuses identifier ${JSON.stringify(identifier)}: ` +
        `it must end with ${NATIVE_E2E_IDENTIFIER_SUFFIX} and differ from production`,
    );
  }
};

/** True only in the dedicated native test build (`--mode native-e2e`). */
export const nativeE2eEnabled = (env: {
  readonly MODE?: unknown;
}): boolean => env.MODE === "native-e2e";

/**
 * Polls `read` until it returns a value other than `null`/`undefined`/
 * `false`. Timing only gates failures; every wait resolves on observed state
 * (a tab, a draft, a marker), never on a fixed sleep.
 */
export const waitFor = async <T>(
  read: () => T | null | undefined | false,
  timeoutMs = 30_000,
  pollMs = 50,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== null && value !== undefined && value !== false) return value;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Timed out after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
  }
};

const waitForAsync = async <T>(
  read: () => Promise<T | null | undefined>,
  timeoutMs: number,
  pollMs = 100,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined) return value;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Timed out after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
  }
};

/** Canonical-path tab lookup, matching the controller's own tab matching. */
export const findTabByPath = (
  tabs: ReadonlyArray<DocumentSnapshot>,
  path: string,
  platform: PathPlatform,
): DocumentSnapshot | undefined => {
  const key = normalizePathKey(path, platform);
  return tabs.find(
    (tab) => tab.path !== null && normalizePathKey(tab.path, platform) === key,
  );
};

export interface NativeE2eContext {
  readonly scenario: string;
  readonly identifier: string;
}

/**
 * The only backend surface the runner uses. Implemented over Tauri commands
 * in the real app; tests can substitute a recorder.
 */
export interface NativeE2eTransport {
  context(): Promise<NativeE2eContext>;
  marker(phase: string): Promise<void>;
  report(report: Record<string, unknown>): Promise<void>;
}

/**
 * Real transport. Command names exist only when the `native-e2e` Cargo
 * feature is compiled in; the build flag and the feature are enabled
 * together by `scripts/native-e2e.mjs`.
 */
export const createTauriNativeE2eTransport = (): NativeE2eTransport => ({
  context: () => invoke<NativeE2eContext>("native_e2e_context"),
  marker: async (phase) => {
    await invoke("native_e2e_marker", { phase });
  },
  report: async (report) => {
    await invoke("native_e2e_report", { report });
  },
});

export interface NativeE2eHost {
  readonly port: DocumentPort;
  readonly controller: () => ReturnType<typeof useAppController>;
  readonly editorView: () => EditorView | null;
}

type Controller = ReturnType<typeof useAppController>;

const PATH_PLATFORM = detectPathPlatform();
// The scenario runner's own observation deadline. The orchestrator
// (`scripts/native-e2e.mjs`) waits `RUNNER_TIMEOUT_MS` plus a margin, so a
// runner timeout writes its precise failure report and "failed" marker before
// the orchestrator's generic phase timeout can fire.
const TIMEOUT_MS = 90_000;

/** Text appended through CodeMirror; the report carries the exact value so
 * the orchestrator never hardcodes it. */
export const NATIVE_E2E_EDIT_TOKEN = "\n\nnative-e2e-native-edit\n";

const findTabById = (
  host: NativeE2eHost,
  id: string,
): DocumentSnapshot | undefined =>
  host.controller().state.tabs.find((tab) => tab.id === id);

const requirePath = (tab: DocumentSnapshot): string => {
  if (tab.path === null) throw new Error(`native E2E tab ${tab.id} has no path`);
  return tab.path;
};

const openedDocument = (host: NativeE2eHost): {
  readonly tab: DocumentSnapshot;
  readonly view: EditorView;
} | null => {
  const tab = host.controller().state.tabs.find(
    (candidate) => candidate.path !== null,
  );
  const view = host.editorView();
  return tab && view ? { tab, view } : null;
};

const waitForOpenedDocument = (
  host: NativeE2eHost,
): Promise<{ readonly tab: DocumentSnapshot; readonly view: EditorView }> =>
  waitFor(() => openedDocument(host), TIMEOUT_MS);

/**
 * Appends text through the real CodeMirror view, so the editor's own update
 * listener (not a controller shortcut) produces the change the app saves.
 * The command is a user edit: it preserves every existing line ending and
 * the document's BOM flag, which the save path then writes back.
 */
const appendThroughEditor = (view: EditorView, token: string): void => {
  view.dispatch({ changes: { from: view.state.doc.length, insert: token } });
};

/**
 * CodeMirror represents every line break as `\n` internally, while the port
 * hands the controller the file's original text (`\r\n` for CRLF files).
 * The first editor transaction therefore produces a normalized buffer, which
 * the save path converts back to the document's stored newline style.
 */
export const normalizeNewlines = (text: string): string =>
  text.replace(/\r\n?/g, "\n");

const waitForTabText = (
  host: NativeE2eHost,
  id: string,
  predicate: (tab: DocumentSnapshot) => boolean,
): Promise<DocumentSnapshot> =>
  waitFor(() => {
    const tab = findTabById(host, id);
    return tab && predicate(tab) ? tab : null;
  }, TIMEOUT_MS);

const mark = (
  transport: NativeE2eTransport,
  phase: string,
): Promise<void> => transport.marker(phase);

const passedReport = async (
  transport: NativeE2eTransport,
  report: Record<string, unknown>,
): Promise<void> => {
  await transport.report({ status: "passed", ...report });
  // The marker is written after the report so a polling orchestrator that
  // observes `done` can immediately read a complete report.
  await mark(transport, "done");
};

const runSmoke = async (
  host: NativeE2eHost,
  transport: NativeE2eTransport,
): Promise<void> => {
  const opened = await waitForOpenedDocument(host);
  const path = requirePath(opened.tab);
  await mark(transport, "opened");
  // Report the controller's own tab state. Re-reading the file through the
  // port would only prove the disk still holds the fixture, not that the argv
  // handshake opened it into that tab. Waiting for non-empty text rejects a
  // placeholder tab before it can masquerade as a successful open.
  const tab = await waitForTabText(
    host,
    opened.tab.id,
    (current) => current.text.length > 0,
  );
  await passedReport(transport, {
    path,
    text: tab.text,
    hasUtf8Bom: tab.hasUtf8Bom,
    newline: tab.newline,
  });
};

const runAssistant = async (host: NativeE2eHost, transport: NativeE2eTransport) => {
  const { tab, view } = await waitForOpenedDocument(host);
  await mark(transport, "opened");
  await host.controller().openWorkspacePath(requirePath(tab).replace(/[\\/][^\\/]+$/, ""));
  await waitFor(() => host.controller().workspace);
  const start = view.state.doc.length;
  const token = "OPUS-SELECTION";
  view.dispatch({
    changes: { from: start, insert: token },
    selection: { anchor: start, head: start + token.length },
  });
  const find = (selector: string) => document.querySelector<HTMLButtonElement>(selector);
  (await waitFor(() => find('.activity-rail [aria-label="AI 助手"]'))).click();
  const input = await waitFor(() => document.querySelector<HTMLTextAreaElement>(".assistant-compose textarea"));
  (await waitFor(() => find(".assistant-model-button:enabled"))).click();
  const quote = "“OPUS-…CTION”";
  if (find(".assistant-choice span")?.textContent !== quote) throw new Error("Missing live selection quote");
  (await waitFor(() => find(".effort-model-link"))).click();
  if (find(".assistant-fast")) throw new Error("Unexpected Fast mode for a standard-only model");
  const option = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('.assistant-picker [role="option"]')]
    .find(b => b.textContent === "Second"), 5000);
  option.click();
  await waitFor(() => find(".effort-model-link")?.textContent === "Second", 5000);
  const slider = await waitFor(() => document.querySelector<HTMLInputElement>('.effort-slider input[type="range"]'));
  if (slider.getAttribute("aria-valuetext") !== "low") throw new Error("Wrong model default");
  if (find(".assistant-model-chip .assistant-fast")) throw new Error("Unexpected Fast shortcut");
  (await waitFor(() => find('.effort-heading .assistant-fast[aria-pressed="false"]'))).click();
  await waitFor(() => find('.assistant-model-chip .assistant-fast[aria-pressed="true"]'));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, slider.max);
  slider.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => slider.getAttribute("aria-valuetext") === "high", 5000);
  slider.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => !slider.isConnected);
  if (find(".assistant-edit-toggle")) throw new Error("Unexpected manual edit mode");
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "OPUS-QUESTION @long-reference");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  (await waitFor(() => find(".assistant-references [role=option]"))).click();
  (await waitFor(() => find('[aria-label="预览引用 long-reference.md"]'))).click();
  (await waitFor(() => find('.reference-preview[open] [aria-label="关闭预览"]'))).click();
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "OPUS-QUESTION /fixture");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  (await waitFor(() => find('.assistant-skills [aria-label="fixture-style"]'))).click();
  await waitFor(() => find('[aria-label="移除技能 fixture-style"]'));
  const send = await waitFor(() => find(".assistant-send:enabled"));
  send.click();
  const accept = await waitFor(() => {
    if (find(".assistant-problem")) throw new Error("Assistant returned an error");
    return find(".assistant-apply:enabled");
  });
  const label = document.querySelector(".assistant-chip-model")?.textContent;
  if (label !== "Second") throw new Error("Wrong selected model");
  const meter = find(".assistant-context-meter");
  if (!meter?.getAttribute("aria-label")?.includes("25%") ||
      meter.querySelector(".assistant-context-fill")?.getAttribute("stroke-dashoffset") !== "75") {
    throw new Error("Context meter must use the final request's reported window");
  }
  meter.click();
  const details = await waitFor(() => find(".assistant-context-info"));
  if (details.querySelector("p")?.textContent !== "25% 已用（剩余 75%）" ||
      details.lastElementChild?.textContent !== "已用 32k 标记，共 128k") {
    throw new Error("Wrong context share or compact token counts");
  }
  const card = details.getBoundingClientRect();
  const field = document.querySelector(".assistant-compose textarea")!.getBoundingClientRect();
  if (card.top < field.top || card.bottom > field.bottom || card.left < field.left || card.right > field.right) {
    throw new Error("Context details must stay over the input field");
  }
  meter.click();
  if (find(".assistant-turn .assistant-question")?.textContent !== "OPUS-QUESTION fixture-style" ||
      find(".assistant-question + .assistant-question-caption")?.textContent !== quote + " · long-reference.md" ||
      !find(".assistant-question-caption + .assistant-review") ||
      document.querySelector(".assistant-turn")?.textContent?.includes("Second")) {
    throw new Error("Expected the source caption below the question and a review without a model heading");
  }
  if (view.state.doc.sliceString(start) !== token) throw new Error("Preview changed the document");
  accept.click();
  const prefix = normalizeNewlines(tab.text);
  await waitForTabText(host, tab.id, doc => doc.text === prefix + "新段落");
  const { undo } = await import("@codemirror/commands");
  if (!undo(view)) throw new Error("Undo was unavailable");
  await waitForTabText(host, tab.id, doc => doc.text === prefix + token);
  await passedReport(transport, {
    path: requirePath(tab), text: tab.text, hasUtf8Bom: tab.hasUtf8Bom, newline: tab.newline,
    selectionOnly: true, longReference: true, reviewed: true, undo: true, model: label,
    effort: "high", fast: true, contextPercent: 25,
  });
};

const runPresentation = async (host: NativeE2eHost, transport: NativeE2eTransport) => {
  const { tab, view } = await waitForOpenedDocument(host);
  await mark(transport, "opened");
  const seen = new Set<number>();
  const stop = await listen<number>("native-audience-check", event => seen.add(event.payload),
    { target: "main" });
  const rendered = (step: number) => waitFor(() => {
    if (seen.has(0)) throw new Error("Audience rendered a private note or incorrect slide");
    const failure = document.querySelector(".stage-message");
    if (failure) throw new Error(failure.textContent ?? "Audience error");
    return seen.has(step);
  }, 15_000);
  try {
    host.controller().openPresentation(tab.id);
    const root = await waitFor(() => document.querySelector<HTMLElement>(".presentation-overlay"));
    const button = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const key = (key: string) => root.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    (await waitFor(() => button("演示选项"))).click();
    const open = await waitFor(() => Array.from(root.querySelectorAll<HTMLButtonElement>(".stage-options button"))
      .find(b => b.textContent?.includes("打开观众窗口")));
    open.click();
    await rendered(1);
    key("n");
    await waitFor(() => root.querySelector("textarea")?.value.includes("PRIVATE-NOTE"));
    key(" ");
    await rendered(2);
    key("m");
    await waitFor(() => root.dataset.mode === "reading" &&
      root.querySelector(".stage-current")?.textContent?.includes("Second point"));
    button("退出演示")!.click();
    await waitFor(() => !root.isConnected);
    if (view !== host.editorView() || findTabById(host, tab.id)?.status !== "clean") {
      throw new Error("Presentation replaced or edited the original document");
    }
    await passedReport(transport, {
      path: requirePath(tab), text: tab.text, hasUtf8Bom: tab.hasUtf8Bom, newline: tab.newline,
      audienceSteps: [...seen],
    });
  } finally {
    stop();
  }
};

const runEditSave = async (
  host: NativeE2eHost,
  transport: NativeE2eTransport,
): Promise<void> => {
  const { tab, view } = await waitForOpenedDocument(host);
  const path = requirePath(tab);
  const bom = tab.hasUtf8Bom;
  const newline = tab.newline;
  await mark(transport, "opened");

  const expectedText = normalizeNewlines(tab.text) + NATIVE_E2E_EDIT_TOKEN;
  appendThroughEditor(view, NATIVE_E2E_EDIT_TOKEN);
  await waitForTabText(
    host,
    tab.id,
    (current) => current.text === expectedText && current.status !== "clean",
  );

  const saved = await host.controller().save(tab.id);
  if (!saved) throw new Error("controller.save returned false");
  await waitForTabText(
    host,
    tab.id,
    (current) =>
      current.status === "clean" &&
      current.savedText === expectedText &&
      current.text === expectedText,
  );

  const disk = await host.port.openPath(path);
  const expectedDiskText =
    newline === "cr_lf"
      ? expectedText.replaceAll("\n", "\r\n")
      : expectedText;
  if (disk.text !== expectedDiskText) {
    throw new Error("saved file text does not match the edited buffer");
  }
  if (disk.hasUtf8Bom !== bom || disk.newline !== newline) {
    throw new Error(
      `save did not preserve BOM/newline (bom ${bom}->${disk.hasUtf8Bom}, ` +
        `newline ${newline}->${disk.newline})`,
    );
  }

  await passedReport(transport, {
    path,
    text: disk.text,
    editToken: NATIVE_E2E_EDIT_TOKEN,
    hasUtf8Bom: disk.hasUtf8Bom,
    newline: disk.newline,
  });
};

/**
 * The conflict dialog is rendered by AppShell only while the active tab is in
 * `conflict`; waiting for this exact dialog proves the visible UI (not just
 * reducer state) reached the user. The load-disk action is then clicked on
 * the rendered button, exercising its real React handler.
 */
const waitForConflictDialog = (): Promise<HTMLElement> =>
  waitFor(
    () =>
      document.querySelector<HTMLElement>(
        '[role="dialog"][aria-labelledby="conflict-dialog-title"]',
      ),
    TIMEOUT_MS,
  );

const clickLoadDiskVersion = (dialog: HTMLElement): void => {
  const button = [...dialog.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === "载入磁盘版本",
  );
  if (!button) throw new Error("conflict dialog has no load-disk button");
  button.click();
};

/**
 * Marker-driven external-change scenario:
 *
 *   clean-ready    -> orchestrator rewrites the file
 *   clean-reloaded -> the watcher reloaded the clean tab from disk
 *   dirty-ready    -> orchestrator rewrites the file again
 *   conflict-visible -> the dirty tab surfaced the conflict dialog
 *   done           -> the dialog's "load disk version" action was applied
 *
 * The runner never sleeps: every phase transition is observed in controller
 * state, and the orchestrator drives each external write from the marker.
 */
const runExternalChange = async (
  host: NativeE2eHost,
  transport: NativeE2eTransport,
): Promise<void> => {
  const { tab, view } = await waitForOpenedDocument(host);
  const path = requirePath(tab);
  const initialText = tab.text;
  const initialVersion = tab.version;
  await mark(transport, "opened");
  await mark(transport, "clean-ready");

  const clean = await waitForTabText(
    host,
    tab.id,
    (current) =>
      current.status === "clean" &&
      current.text !== initialText &&
      current.version !== initialVersion,
  );
  await mark(transport, "clean-reloaded");

  const dirtyText = normalizeNewlines(clean.text) + NATIVE_E2E_EDIT_TOKEN;
  const syncedView = await waitFor(() => {
    const candidate = host.editorView();
    return candidate &&
      candidate.state.doc.toString() === normalizeNewlines(clean.text)
      ? candidate
      : null;
  }, TIMEOUT_MS);
  appendThroughEditor(syncedView, NATIVE_E2E_EDIT_TOKEN);
  await waitForTabText(
    host,
    tab.id,
    (current) => current.text === dirtyText && current.status === "dirty",
  );
  await mark(transport, "dirty-ready");

  const conflict = await waitForTabText(
    host,
    tab.id,
    (current) => current.status === "conflict",
  );
  if (conflict.text !== dirtyText) {
    throw new Error("conflict handling dropped the dirty buffer");
  }
  const conflictDialog = await waitForConflictDialog();
  await mark(transport, "conflict-visible");

  // Exercise the visible conflict dialog's "load disk version" action
  // through its rendered button and real React handler.
  const disk = await host.port.openPath(path);
  clickLoadDiskVersion(conflictDialog);
  const resolved = await waitForTabText(
    host,
    tab.id,
    (current) => current.status === "clean" && current.text === disk.text,
  );

  const onDisk = await host.port.openPath(path);
  await passedReport(transport, {
    path,
    cleanText: clean.text,
    dirtyText: conflict.text,
    resolvedText: resolved.text,
    diskText: onDisk.text,
    editToken: NATIVE_E2E_EDIT_TOKEN,
    conflictObserved: true,
    conflictDialogVisible: true,
  });
};

const persistedEditDraft = async (
  host: NativeE2eHost,
): Promise<{ info: RecoveryDraftInfo; text: string } | null> => {
  let drafts: ReadonlyArray<RecoveryDraftInfo>;
  try {
    drafts = await host.port.listDrafts();
  } catch {
    return null;
  }
  return findEditDraft(drafts, (draftId) => host.port.readDraft(draftId), NATIVE_E2E_EDIT_TOKEN);
};

/**
 * Finds the draft that carries this scenario's edit, using the id the
 * recovery store actually listed. Draft ids are namespaced per launch
 * (`draft-<uuid>-<tab id>`, see `src/recovery/drafts.ts`), so a relaunch can
 * never address the previous launch's draft by a derived or fixed id — only
 * by the id returned from `listDrafts()`. Unreadable or unrelated drafts are
 * skipped rather than failing the whole search.
 */
export const findEditDraft = async (
  drafts: ReadonlyArray<RecoveryDraftInfo>,
  read: (draftId: string) => Promise<{ readonly text: string }>,
  token: string,
): Promise<{ info: RecoveryDraftInfo; text: string } | null> => {
  for (const info of drafts) {
    try {
      const draft = await read(info.draftId);
      if (draft.text.includes(token)) {
        return { info, text: draft.text };
      }
    } catch {
      // A corrupt or already-discarded draft is simply not the one we wrote.
    }
  }
  return null;
};

/**
 * Recovery scenario, split across two launches of the same test build:
 *
 * First launch — no persisted draft: open the fixture through argv, edit
 * through CodeMirror, then poll the real recovery store until the draft
 * contains the edit and is readable. Write `draft-ready` and stay alive; the
 * orchestrator SIGKILLs the process once the marker appears.
 *
 * Relaunch — a draft with the edit token exists: wait for the controller's
 * launch recovery listing, restore through `controller.restoreDraft` (the
 * dialog's action), and verify the recovered tab is dirty and carries the
 * edited text.
 */
const runRecovery = async (
  host: NativeE2eHost,
  transport: NativeE2eTransport,
): Promise<void> => {
  const existing = await persistedEditDraft(host);
  if (existing === null) {
    const { tab, view } = await waitForOpenedDocument(host);
    requirePath(tab);
    await mark(transport, "opened");

    const expectedText = normalizeNewlines(tab.text) + NATIVE_E2E_EDIT_TOKEN;
    appendThroughEditor(view, NATIVE_E2E_EDIT_TOKEN);
    await waitForTabText(
      host,
      tab.id,
      (current) => current.text === expectedText && current.status === "dirty",
    );

    const persisted = await waitForAsync(
      () => persistedEditDraft(host),
      TIMEOUT_MS,
    );
    if (persisted.text !== expectedText) {
      throw new Error("persisted recovery draft does not match the edited text");
    }
    // The marker contract is fixed (scenario/phase/identifier), so the real
    // draft id travels in the report. The orchestrator uses it to locate the
    // store's `<draft_id>.json` file; deriving the id from the tab would name
    // a different launch namespace after the relaunch.
    await transport.report({
      status: "draft-ready",
      draftId: persisted.info.draftId,
      draftCharacters: persisted.text.length,
    });
    await mark(transport, "draft-ready");
    // The orchestrator owns termination here: it kills the process after
    // observing draft-ready, which is what makes the relaunch a real crash
    // recovery rather than a graceful close.
    await new Promise<never>(() => {});
    return;
  }

  const listed = await waitFor(
    () => host.controller().recoveryDrafts,
    TIMEOUT_MS,
  );
  const info =
    listed.find((candidate) => candidate.draftId === existing.info.draftId) ??
    listed.find(
      (candidate) =>
        candidate.originalPath !== null &&
        existing.info.originalPath !== null &&
        normalizePathKey(candidate.originalPath, PATH_PLATFORM) ===
          normalizePathKey(existing.info.originalPath, PATH_PLATFORM),
    );
  if (!info) throw new Error("controller did not list the persisted draft");

  await mark(transport, "draft-listed");
  await host.controller().restoreDraft(info);

  const restored = await waitFor(() => {
    const tabs = host.controller().state.tabs;
    const owner =
      info.originalPath === null
        ? tabs.find((tab) => tab.path !== null)
        : findTabByPath(tabs, info.originalPath, PATH_PLATFORM);
    return owner && owner.text.includes(NATIVE_E2E_EDIT_TOKEN) ? owner : null;
  }, TIMEOUT_MS);
  const restoredDirty = restored.status !== "clean";
  if (!restoredDirty) {
    throw new Error("restored draft landed as a clean document");
  }
  await mark(transport, "restored");
  await passedReport(transport, {
    path: restored.path,
    text: restored.text,
    editToken: NATIVE_E2E_EDIT_TOKEN,
    // Report the real reducer status; the orchestrator requires "dirty" and
    // must not trust a constant. `documentStatus` avoids colliding with the
    // report envelope's own "passed"/"failed" status.
    dirty: restoredDirty,
    documentStatus: restored.status,
    draftId: info.draftId,
  });
};

let started = false;

/**
 * Starts the scenario selected by the backend context. Idempotent within a
 * document: React StrictMode's development double-effect must not run two
 * scenarios.
 */
export const runNativeE2e = async (
  host: NativeE2eHost,
  transport: NativeE2eTransport = createTauriNativeE2eTransport(),
): Promise<void> => {
  if (started) return;
  started = true;
  try {
    const context = await transport.context();
    assertNativeE2eIdentifier(context.identifier);
    if (!isNativeE2eScenario(context.scenario)) {
      throw new Error(
        `unsupported native E2E scenario ${JSON.stringify(context.scenario)}`,
      );
    }
    switch (context.scenario) {
      case "assistant":
        return await runAssistant(host, transport);
      case "smoke":
        return await runSmoke(host, transport);
      case "presentation":
        return await runPresentation(host, transport);
      case "edit-save":
        return await runEditSave(host, transport);
      case "external-change":
        return await runExternalChange(host, transport);
      case "recovery":
        return await runRecovery(host, transport);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await transport.report({ status: "failed", error: message });
      await mark(transport, "failed");
    } catch {
      // Diagnostics are best-effort; the orchestrator also captures stderr.
    }
    throw error;
  }
};
