# Opus architecture

Use the section for the feature you are changing. Frontend paths below are
relative to `src/`, Rust paths to `src-tauri/src/`. The [repository guide](../AGENTS.md)
covers setup and checks.

## Documents and recovery

- **Port selection.** `app/App.tsx` is the only port selector in the product.
  Keep static `import.meta.env.DEV` guards at the demo and browser E2E calls.
  Production uses `document/tauriDocumentPort.ts` for Rust calls, native events
  and sessions. Mirror contract changes in `document/memoryDocumentPort.ts`.
  The separate `perf/main.tsx` entry injects its own demo port and builds into
  `dist-perf/`.
- **Save.** `document/documentReducer.ts` owns tab state and pending writes.
  `document/saveFlow.ts` locks the tab before its first await and passes the
  frozen `PendingWriteRequest` to the port unchanged. Keep cancelled, blocked,
  stale, conflicting and failed outcomes distinct. Ordinary Save is blocked
  during translation. Save As and close have their own handling.
- **Disk writes.** `document_commands.rs` calls `document_io.rs`. Check content
  and file identity against the expected version. Preserve the BOM and newline
  convention, write a sibling temporary file, flush, fsync and rename atomically.
- **External changes.** `watch.rs` debounces changes and reference-counts
  watches. `document/externalChanges.ts` rechecks lifecycle, normalized path and
  expected version before applying a read. A delayed event must never undo a
  rename, Save As or close. Surface conflicts in `conflict/ConflictDialog.tsx`.
- **Drafts.** `recovery/draftScheduler.ts` tracks pending and confirmed writes.
  Flush on close without trapping the user on failure. `recovery/drafts.ts`
  scopes IDs to a launch. Keep legacy IDs readable. In `recovery/restoreDraft.ts`,
  validate the read, adopt the text and persist the owning tab's draft before
  discarding the leftover. A failed owner write must leave the original intact.

## Workspace and search

- `app/AppShell.tsx` puts **打开快速切换** and **Ask Opus** on the activity
  rail. Expanding the sidebar from the title bar or changing roots selects
  **文件列表**. `workspace/WorkspaceSidebar.tsx` preserves the tree and query
  across visits to **搜索** and **书签** within one root. Only the visible
  pane runs searches or hover previews.
- `app/FileQuickSwitcher.tsx` opens independently of the sidebar. Show
  the filename above its parent directory and retain the full accessible
  path. A backdrop press must also finish outside the dialog. Combine
  open and recent Markdown paths with `DocumentPort.listReferenceFiles`.
  Tie async results to the dialog and root. Create through
  `createMarkdownFile` only after the workspace listing succeeds.
- `workspace/FileSidebar.tsx` loads each directory on demand. Keep folders
  first and unknown timestamps last within each kind. Keyboard focus and
  the open document are independent. Auto-reveal expands ancestors without
  moving focus. Manual collapse cancels a pending reveal. **全部展开**
  walks cached descendants and discovers deeper directories as their
  listings arrive, with up to four listings in flight. Only direct children
  extend the walk. Collapsing a branch clears its pending expansion, so a
  delayed listing can fill the cache without reopening the branch.
  `workspace/useTreeMotion.ts` limits manual fold transitions to the list
  motion budget and respects reduced motion. The toolbar buttons themselves
  shrink to dots on hover-capable devices.
  Use the shared `app/ContextMenu.tsx` and `app/InlineNameInput.tsx`.
  The menu closes itself. Renaming an unsaved document routes to Save As.
- `workspace/TreePreview.tsx` counts immediate children with `listDirectory`
  and prefers an open note's live buffer. For other notes, pass
  `{ preview: true }` to `readReference`. `document_commands.rs` reads up to
  8 KiB and rechecks the root, path and file identity. Discard late results
  after the pointer, row or workspace changes.
- `app/useAppController.ts` persists sort order, auto-reveal, bookmarks and
  folder history through the session port. `workspace/bookmarks.ts` validates
  targets and group links within each root. Standalone files use a null root.
  Track path changes on rename and prune file and folder targets after trash.
  Seed missing `workspaceFolders` from legacy recents. An explicit empty list
  survives restore. Forgetting a folder removes only its history entries.
- `app/useDocumentBookmarks.ts` opens a saved passage through the same
  guarded navigation path as the file tree. Use the current LF-normalized
  editor revision and wait for composition to finish. A jump changes only
  selection and scroll. `workspace/passageAnchor.ts` stores UTF-16 offsets,
  a one-based line, bounded text samples and a text check for long selections.
  If the text moves, verify its location against its surroundings before
  refreshing the anchor. Ambiguous or missing text leaves the editor alone.
- `workspace.rs` anchors relative paths at the opened canonical root. Validate
  extensions and reject traversal and escaping symlinks. Read the entry's
  own timestamps after closing a new file so sorting stays consistent with
  the next directory refresh. Search saved content only. Recheck root access,
  file identity and timestamps on cache hits in
  `workspace/search_index.rs`. Clear the memory index on workspace changes.
- `app/useSearchNavigation.ts` must verify matches against the live editor.
  Use `column` for source coordinates and `previewColumn` for clipped snippets.
  A stale hit must neither select other text nor supersede a newer open.
- Keep the static asset scope empty. Grant only document parents
  non-recursively and workspace roots recursively. Tauri runtime grants are
  additive for the process lifetime. `asset_scope.rs` tracks active consumers
  separately. Releasing a tab's reference does not revoke the runtime grant.

## Shell and platforms

- `app/shellLayout.ts` reserves the 44 px activity rail and a 320 px editor.
  A narrow window reclaims the right pane before the explorer. Preserve saved
  preferences during automatic hiding, the restore margin on resize and
  independent widths for the outline and chat.
- Keep scrolling inside each pane and preserve native titlebar dragging.
  The document title follows the editor scroll inside a reserved title row.
  The reading toggle and current-tab menu stay in that row above the text.
  The menu shares translation and presentation actions with the title bar.
  The editor context menu offers passage translation for a selection and
  document translation otherwise. Resolve document actions against the
  active tab while the menu is open so a completed background translation
  updates both the label and presentation availability.
  The expanded right pane exposes translation, presentation, outline and
  Ask Opus controls in the title bar. The activity rail also opens chat.
- During a reading-column drag, preview the width on CodeMirror's content
  element, title, status bar and handles once per frame. Changing inherited
  root variables here would invalidate styles throughout large tables.
  Publish the final preference on release and clear the preview on cancel.
- `theme/popupSurfaces.css` shares the acrylic finish across app dialogs,
  menus and tooltips. Keep focus on the initial dialog container without
  outlining the entire surface. Keyboard targets inside keep their rings.
  Use solid surfaces with reduced transparency or increased contrast.
- `editor/OutlinePanel.tsx` filters the published heading tree and keeps
  temporary folds separate from document folds. The auto-scroll switch
  controls only outline movement. The current section still tracks editor
  scroll with the same inset as outline navigation. When a short document
  cannot scroll to that inset, honor the chosen heading at the bottom.
- `app/TabList.tsx` owns keyboard navigation and horizontal overflow.
  `app/TabButton.tsx` keeps 160 px tabs, both ends of long names, a full name
  on hover for truncated labels and full accessible names. Selection, dirty,
  conflict and missing-file states remain distinct.
- `app/ContextMenu.tsx` restores focus and native selection before running
  an action. Pointer and keyboard highlighting are exclusive. The document
  menu distinguishes CodeMirror ranges from table DOM ranges, including
  a collapsed cell caret. A selection offers a single passage bookmark
  action. Only accurately mapped source spans can become passage bookmarks.
- Use `theme/tokens.css` and validated preferences. Keep native window colors
  synchronized with the canvas. Preserve the plain hex dark canvas and keep
  the user accent independent of code colors and the effort slider. Use
  `motion/motionConfig.ts` for timing and limits. Avoid transforms on the
  editable DOM, skip editor motion in light mode and respect reduced motion.
- macOS uses the native menu and Finder open events. Windows uses custom
  caption controls and single-instance forwarding. Linux applies WebKitGTK
  workarounds in `linux_env.rs` before GTK initialization. On Linux, suppress
  in-webview HTML5 drags and avoid `setPointerCapture` when resizing panels.
  Preserve external file drops.

## Editing and rendering

- `editor/MarkdownEditor.tsx` owns one `EditorView` per mounted document.
  `editor/editorSync.ts` guards composition. Freeze preview, math and grammar
  changes through IME composition and resume after `compositionend` or its
  fallback. Preserve `editor/imeCaret.ts` and the [CodeMirror patch](../patches/).
- Bound preview work to visible ranges and selection endpoints. The full
  selection still determines source reveal. Keep the emitted text identical
  to the CodeMirror document. Reading mode stays read-only. Switch grammar via
  a `Compartment` to preserve history. Only a complete outline may prune
  collapsed headings. See [large-file behavior](performance.md#light-mode-and-core-markdown-grammar).
- Document editing and reading use CodeMirror block wrappers for fenced and
  indented code, blockquotes and standalone HTML comments. Wrap only the
  outer block, map its range during composition and keep padding on measured
  lines. Paint the background and shadow once per block. Reading-mode
  transitions move the whole card together and restore its position on
  interruption. Keep the content focusable when switching to read-only mode.
  Inline code and presentation slides retain their own styling.
- Preserve native table editing, clipboard and undo behavior. Focus reveals
  raw cell text with one inset glow or a system outline in forced colors.
  `editor/tableInline.ts` emits only text and known spans.
  `editor/tableHorizontalScroll.ts` synchronizes scrolling with an accessible,
  proportional slider. Editor and chat tables share transparent surfaces and
  horizontal rules. Only chat enables mouse panning over cell text.
- Use `editor/mathSyntax.ts` for shared delimiter rules. A fenced block is
  eligible for typesetting only when closed and labeled `math`. Keep KaTeX
  lazy, `trust: false`, safe text fallbacks and detached-widget checks. Keep
  language labels at the top right in editor, presentation and chat.

## Side chat

- Choose the agent in **设置 → Ask Opus**. `assistant/useModels.ts` calls
  `DocumentPort.listAssistantModels` only while chat is visible. Discard stale
  results and cancel pending autofocus on newer input. Keep model and effort
  IDs per provider. Fast is opt-in, in memory only, and resets on provider,
  model or capability changes.
- `assistant/Composer.tsx` collapses to one row when idle. Fetch skill metadata
  only when the slash menu opens. In `assistant/SkillField.tsx`, a literal slash
  never selects a skill. Confirmed chips keep their text centered. Show the
  remove button over the blurred right edge on hover or focus. Switching agents
  clears incompatible skills and preserves the surrounding text.
- `assistant/skills.rs` revalidates IDs against fixed directories on send.
  Include selected `SKILL.md` text once for the current question.
  `assistant/referenceTurn.ts` validates requests against the current
  attachments and delivers only newly authorized pages in the same native
  conversation. A workspace change removes draft references and cancels
  dependent runs.
- `assistant/useConversations.ts` keeps one selected chat per provider across
  tabs and the welcome screen. Preserve the owner while the side panel is
  hidden. Drafts and edit targets stay with their source tabs. Check the
  tab, path, current editor and captured text before applying a proposal.
- During a chat width drag, `AssistantPanel` measures offscreen turns once
  and uses their heights with `content-visibility: auto`. The browser can
  skip reflowing their Markdown and tables. Release and cancellation clear
  these hints and restore the visible turn or the bottom of the feed.
- `DocumentPort.runAssistant` carries a stable local conversation ID and a
  unique run ID. Rust's `assistant/sessions.rs` serializes turns on a live
  CLI and isolates its working directory from the notes. Bound input and
  output and decline permission requests. Keep CLI IDs on the Rust side.
- `assistant/chatHistory.ts` persists completed display data through the
  document port. `assistant/archive.rs` separates the local transcript from
  native resume links. Reopen an existing provider session when possible.
  Recover complete saved exchanges only on a cold start without native
  resume, before sending the prompt. Never replay an uncertain delivery.
  A restored answer has no editing authority.
- Show only sanitized usage from the selected conversation and model.
  Label the previous sample while awaiting an update. Never add samples
  or infer window capacity from prompt limits or account totals.
- Render replies as inert Markdown without raw HTML or remote fetches.
  Batch visible text once per frame. During an append-only stream, reuse
  Lezer fragments and unchanged blocks, including completed table rows.
  Recheck inline delimiters before retaining typeset math. Parse the final
  validated reply independently. Replies over 49,152 UTF-16 code units use
  literal text. Only a successful visible turn scrolls to its answer start.
  Share document card styles for code, blockquotes and standalone comments.
  `AnswerCode` loads only recognized bundled grammars for visible examples
  and renders syntax spans with the editor palette. Leave code plain above
  8,192 characters or 512 highlighted spans per block.
  Keep ordinary replies separate from complete proposals in `assistant/reply.ts`.
  The editor owns the target. Reject incomplete, stale and read-only edits.
  Preserve explicit review and single-step undo.

Check the [Ask Opus guide](assistant.md) before changing CLI protocols,
context accounting, reference access, prompt limits or proposal handling.

## Translation and credentials

- `app/useTabTranslations.ts` binds each run to the tab, source text and
  settings. Ignore stale key lookups and cancel obsolete retries and requests.
  Keep translations read-only and restore the original editor state, undo
  history and reading position when returning to the source.
- `app/SelectionTranslationPopover.tsx` owns a separate cancellable request.
  Capture the selection before the menu takes focus. For rendered table
  cells use the selected DOM text, which may omit link destinations.
  Only send the captured passage to the translation pipeline. Dismiss it on
  tab or document changes and never publish it as the tab's translation.
- `translate/segments.ts` protects non-translatable Markdown blocks.
  `translate/markdownLayout.ts` uses the editor's Markdown grammar to keep
  delimiters, link destinations, table rules and their spacing in order
  across translated prose. If a reply loses or reorders layout tokens,
  retry only the text between them. Keep original line breaks when joining
  translated chunks and discard provider-added Markdown wrappers.
  `translate/placeholders.ts` validates inline placeholders separately from
  batch markers. `translate/translate.ts` schedules bounded viewport-first
  work, shares backoff on rate limits and splits failing batches. Avoid
  retrying authentication or configuration failures.
- `DocumentPort.translateSegments` sends batches to `translate.rs`. If a
  reply fails batch marker validation, retry individual segments with bounded
  concurrency. Cache validated results atomically per segment on disk.
- Remote calls require HTTPS and credentials. Only loopback providers may
  use HTTP or keyless requests. Keep timeouts and
  response limits for SSE and JSON. Stream only bounded preview text.
  Cache failures must not block translation.
- Even a key-presence check can prompt for Keychain access. In
  `app/SettingsDialog.tsx`, defer presence and protection checks to the
  translation panel and ignore superseded results. Keep API keys out of
  `TranslationSettings`. `api_keys.rs` stores keys by provider slot.
  If the system store is unavailable, flag the file fallback's weak protection.
  Propagate errors from a reachable store. Keep legacy session keys until
  migration of every key succeeds.

## Presentation

`present/deck.ts` plans steps from the Markdown tree. Preserve fenced code,
tables and math. Bind launch offsets to the source revision.
`present/useStageNavigation.ts` preserves the logical step across repacking
and restores the editor scroll snapshot. Keep fullscreen geometry out of
session writes.

`presentation.rs` creates a restricted local audience window. It receives
only the revealed frame, magnified content and temporary drawings. Keep
speaker notes, future steps, credentials and the application controller on
the main window. Check [audience permissions](../src-tauri/capabilities/audience.json)
and the native command guard together.
