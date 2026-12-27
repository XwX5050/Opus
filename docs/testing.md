# Testing

How Opus is verified: automated gates, browser-shell E2E, the
performance benchmark, and the manual acceptance checklists (macOS and
Windows). Run every
applicable section before a release; the release candidate gate is
`docs/releasing.md` §Release candidate gate.

## Automated gates

```sh
npm test                # vitest unit/component tests (jsdom)
npm run test:node       # node --test for scripts/*.node-test.mjs
npm run build           # tsc -b + vite production build
npm run perf:build      # production perf entry → dist-perf/ (build-rot gate)
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --features native-e2e --lib native_e2e
npm run test:e2e        # Playwright browser-shell flows (below)
npm run test:native -- --build   # real Tauri process, default smoke scenario (below)
npm run perf            # production-bundle + packaged-app budgets → tests/perf/report.json
```

CI runs every push (`.github/workflows/ci.yml`): on `macos-latest` a `check`
job (`npm test`, `npm run test:node`, `npm run build`, `npm run perf:build`,
Rust fmt, clippy with and without the `native-e2e` feature, Rust tests with
and without it) and an `e2e` job; `check-linux` on `ubuntu-latest` (frontend
build plus Rust fmt/clippy/tests for the Linux toolchain); a `native-e2e` job
on `ubuntu-latest` configured to run
`xvfb-run --auto-servernum npm run test:native -- --build --scenario all` and
to upload `test-results/native-e2e/` on failure; and `check-windows` on
`windows-latest` (frontend tests/build plus Rust fmt/clippy/tests, both
feature sets).

## Browser-shell E2E (tests/e2e/)

`npm run test:e2e` starts the Vite dev server on port 1421 with `VITE_E2E=1`
and drives the real shell in headless Chromium. The composition root
(`src/app/App.tsx`) selects the port: with `VITE_E2E=1` and a
`window.__E2E_FIXTURE__` JSON fixture installed via `page.addInitScript`,
`src/app/e2e.ts` builds a `MemoryDocumentPort` and publishes it as
`window.__E2E_PORT__` for scripting (disk events, write inspection).
Production builds never define `VITE_E2E` and always use the Tauri port.
This suite deliberately stays on the in-memory port: it covers UI behavior,
not the native seam. The native suite below covers the real Tauri backend for
a smaller, workflow-shaped set of scenarios.

Covered flows (real CodeMirror interactions, no reducer calls):

- `assistant.spec.ts` covers the activity rail, chat across notes and the
  welcome screen, separate conversations per assistant, tab-specific
  drafts and edit targets, continuity after closing the last tab, six agent
  choices in settings, nested model search, keyboard and pointer control of
  the snapping effort slider, lowercase labels, reduced motion, the Codex
  Fast button and active-only shortcut, default reset, focus, stale catalog rejection,
  streaming Markdown, pausing and resuming scroll following, returning
  to the answer start on completion, cancellation, usage across turns, consent to send the current
  selection, folder-scoped path indexing, caret-aware mentions, lazy reads, successive
  requests and page jumps, stale reads, long names, searchable previews, excerpts,
  oversize input, stale edit rejection, IME Enter, read-only behavior,
  independent panel widths, review and single-step undo.
- open two files, switch tabs, edit, save with ⌘S;
- dirty close → cancel keeps the tab and edits;
- reading ↔ editing view toggle (marker hiding; reading is read-only);
- drag selection over blockquotes and code comments in editing, reading
  and presentation modes. The test compares the same pixels before and
  during the drag and checks that release keeps the selection on the slide.
- presentation code tests wait for the visible slide's decorated code,
  language badge and inline spans. CodeMirror can display plain text while
  it finishes parsing in the background. A separate test advances a fake
  clock during the first parse and checks the next frame independently
  of CodeMirror's idle worker.
- `presentation.spec.ts` covers mode and language changes, caret and selection
  entry, chapter search, long code, automatic illustration layout, inline
  enlargement, keyboard focus, speaker notes, pen, laser and audience sync.
- interactive Markdown tables: native cell typing, plain-text paste,
  Tab navigation/row append, isolated undo/redo, exact save fidelity, and
  reading-mode click-to-edit handoff;
- the first formula loads KaTeX on demand. Pending widgets can disappear
  safely, invalid math remains readable, and caret buffers do not add empty
  lines around display equations
- a long Unicode search result opens and selects the exact original hit
- full-window translation progress, top-to-bottom reveal, optional live
  reading, cancellation, failure, reduced motion and source restoration
- wheel scrolling in the tree, overflowing tables and editor, plus computed
  root overscroll policies. Measure the scrollbar track and first line after
  jumping to the top, then check title rename and cancel. Check physical
  trackpad behavior on macOS
- find/replace (⌘F panel, replace all) in the current document;
- welcome page: single-column launch/recent layout at startup and after closing `欢迎.md`, five-item recent limit, native 更多… disclosure, recent names with compact parent paths, recent-file activation, the persistent 44 px activity rail while the explorer is collapsed, and 1280/1080/680 px layouts without horizontal overflow;
- `notepad.spec.ts` covers folder and file opening, sidebar collapse,
  direct child counts and previews of unsaved text in another tab.
- `workspaceSearch.spec.ts` covers opening the quick switcher from
  **搜索**, **书签** and a collapsed sidebar, returning to **文件列表**,
  keyboard menu navigation, same-name results in different folders,
  backdrop dismissal and opening or creating notes.
- `workspaceSidebar.spec.ts` covers the five tools, recursive expansion
  and collapse, indentation by depth, nested creation,
  auto-reveal, grouped bookmarks after reload, folder history removal
  and a 120 px sidebar with reduced motion.
- `rightSidebar.spec.ts` checks the pinned document controls, current-tab
  menu, outline filtering, jump positions and manual and automatic scrolling.
- `contextMenu.spec.ts` checks the rounded rename field, menu width,
  backdrop, keyboard and pointer highlights, and selection-only commands.
- `passageBookmarks.spec.ts` checks independent file and passage bookmarks,
  first-save cancellation, duplicate passages, text changes, table selection,
  reading mode, reopening a closed file and session restore.
- external conflict: dirty tab + disk change → dialog → 保留当前版本;
- crash recovery: launch draft → 查看源码 → 恢复.

## Native E2E (real Tauri process)

```sh
npm run test:native -- --build --scenario smoke   # build + one scenario
npm run test:native -- --build --scenario all     # build + all seven scenarios
npm run test:native -- --build --scenario sidebar # create, bookmark and relaunch
npm run test:native -- --build --scenario presentation  # two synchronized windows
npm run test:native -- --build --scenario assistant     # two launches with a CLI fixture
node scripts/native-e2e.mjs --release --scenario all   # optimized test build
node scripts/native-e2e.mjs --app <path>          # reuse a built test binary
```

`scripts/native-e2e.mjs` builds and launches a dedicated Tauri application;
`--help` lists every option. It is the only automated suite that exercises
the real `TauriDocumentPort`, the Rust file I/O, the watcher, and the real
recovery store in a native webview.

### Dedicated build and isolation

- **Feature-gated commands**: `src-tauri/src/native_e2e.rs` is compiled only
  with the `native-e2e` Cargo feature. The main runner uses `native_e2e_context`,
  `native_e2e_marker` and `native_e2e_report`. The audience window may only
  send a fixture-step acknowledgement through `native_e2e_audience` during
  the presentation scenario. All four commands are absent in normal builds.
- **Dedicated identifier**: `src-tauri/tauri.native-e2e.conf.json` sets
  product name `Opus Native E2E` and identifier
  `com.xiongweini.markdown-edit.native-e2e`. The Rust side refuses to start
  the test webview under the production identifier or any identifier without
  the `.native-e2e` suffix, so a feature-enabled binary built without the
  config override fails fast instead of writing into a user installation.
- **Environment-only configuration**: the scenario and the marker/report
  paths come from `OPUS_NATIVE_E2E_SCENARIO`, `OPUS_NATIVE_E2E_MARKER`, and
  `OPUS_NATIVE_E2E_REPORT` in the child process environment. The webview can
  only request a context, write a phase marker, or submit a report body; it
  can never name an output path. Reports are JSON objects, capped at 1 MiB,
  stamped server-side with the scenario and identifier, and written with the
  sibling-temp-file + `fsync` + rename discipline so a polling orchestrator
  never sees a partial document.
- **Frontend runner**: `src/app/nativeE2e.ts` is imported dynamically from
  `AppShell` only when `import.meta.env.MODE === "native-e2e"` (the
  `native-e2e` Vite mode); normal builds tree-shake it. Update checks
  short-circuit to `unsupported` in this mode.

### Scenarios

Synchronization is marker-file based; there are no fixed sleeps. The runner
writes a phase only after observing the corresponding state, and the
orchestrator performs an external write only after reading the phase that
requests it.

| Scenario | What is driven | External verification |
| --- | --- | --- |
| `smoke` | argv open → editor mounted | report path is canonical; text and BOM/CRLF match the fixture; fixture bytes unchanged |
| `sidebar` | create `Notes/` and `Alpha.md`, sort by descending name, bookmark the note and switch back to `sidebar.md`. Relaunch, check the restored order and activate the bookmark. | Node checks the directory, empty note, canonical bookmark target and unchanged BOM/CRLF fixture on both launches. |
| `presentation` | open the audience window, show presenter notes, advance a step and switch to reading | the other webview acknowledges each rendered step without the note. Check the same editor instance, clean status and unchanged BOM/CRLF bytes. |
| `assistant` | review and undo an edit, continue across tabs and after stopping, start a new chat, reselect the original and relaunch | the fixture checks both thread IDs, the exact reference pages and native resume. Node verifies both saved conversations and unchanged BOM/CRLF fixture bytes. |
| `edit-save` | CodeMirror edit → controller save → Rust write | saved bytes keep `EF BB BF`, every newline stays CRLF, the edit token occurs exactly once |
| `external-change` | external rewrite of a clean tab → watcher reload; dirty tab → conflict dialog → 载入磁盘版本 | reloaded text matches the external write; dirty buffer survives; resolved text equals final disk bytes |
| `recovery` | edit → poll `listDrafts()` until the draft is durable → `draft-ready` → **SIGKILL** → relaunch → restore | the persisted draft (read by its real id) survives the kill unchanged; restored tab is dirty and its text/hash match the archived draft |

The recovery scenario never guesses a draft file name: draft IDs now carry a
per-launch namespace (`draft-<uuid>-<tab id>`, `src/recovery/drafts.ts`), so
the runner reports the id it actually listed and the orchestrator reads
`recovery/<id>.json` through `listDrafts()`' result. Legacy
`draft-document-N` leftovers remain readable and are migrated by
`restoreDraft` into a namespaced owner copy before being discarded.

### Assistant restart and resume

Run `npm run test:native -- --build --scenario assistant` with a display.
The dedicated test binary starts a copy of itself with
`--opus-assistant-fixture` as a synthetic Codex App Server over stdio.
During this scenario Rust uses the isolated `HOME` for skills and
`HOME/.opus-test-chat` for history and session links on every platform.
The launcher blocks real CLIs. The fixture needs no login or network.

1. The first launch selects an unsaved passage, changes the model and
   reasoning effort, enables Fast and chooses one skill. The first message
   includes the question, that skill's guidance, the selected text and a
   relative reference path. Three follow-ups deliver one new page each. The fixture
   joins them and verifies the exact source before proposing a replacement.
2. The runner applies the change, undoes it, then continues the conversation
   in a different tab. It waits for bold text split across two streaming
   events, interrupts the reply and asks again on the same thread.
   The same question in **新对话** must yield a different answer.
   It reselects the original chat in **最近对话** and discards both dirty
   fixture tabs. Node checks both native session links separately from
   `history.json`, which must omit the interrupted turn, raw source text,
   skill definitions and native IDs.
3. A second app launch restores the selected conversation's three completed
   turns, model and effort with Fast off. The applied status survives and
   no old edit controls remain. The fixture requires `thread/resume` with
   the exact original ID. The next message must contain the new question
   and current document without replaying the transcript. Node checks the
   updated archive and the unchanged source file again.

This exercises real Tauri IPC, process management and local persistence.
The fixture verifies the protocol Opus sends. It cannot verify an installed
CLI's authentication, session retention, context compaction or model recall.

### Diagnostics

Diagnostics land in `test-results/native-e2e/run-<timestamp>/`:
`summary.json` (status, markers, launches, fixture/app hashes, cleanup
record), per-launch `app-launch-*.log`, `report*.json`,
`marker-launch-1.json`, and the archived `draft-launch-1.json`. A scenario
failure exits non-zero; a runner-side timeout first writes a precise failure
report and a `failed` marker (the orchestrator waits 90 s runner deadline +
30 s startup grace). Child processes, fixtures in the OS temp directory, and
test data are cleaned in `finally`.

### Test-data boundary (platform-specific)

- **macOS / Linux**: the child runs with an isolated `HOME` plus
  `XDG_DATA_HOME`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME` (and `TMPDIR`), so
  session and recovery data stay inside the scenario directory.
- **Windows**: Rust resolves app data through the shell known folder
  (`FOLDERID_RoamingAppData`), **not** the child's `APPDATA`, so `HOME` or
  `APPDATA` overrides do not relocate real data. Isolation there is the
  dedicated `.native-e2e` identifier under the real per-user app-data root.
  Cleanup revalidates that the directory basename equals the test identifier
  and refuses to touch the production identifier; because that path is fixed
  by the identifier, Windows native runs must not execute concurrently.

### Platform status

- macOS: the suite runs locally (there is no macOS native CI job); a release
  gate must record its actual result. Latest recorded local all-scenario run:
  `run-2026-11-20T22-38-07-511Z` (`smoke`, `edit-save`, `external-change`,
  `recovery` all passed). Do not infer a macOS native pass from the unit
  tests or from the Linux job.
- Linux: the `native-e2e` CI job is configured to run all seven scenarios
  under `xvfb-run`; it is the automated native gate, but no Linux pass is
  recorded here — treat it as pending CI until the job result is confirmed.
- Windows: the Rust feature and commands compile in the Windows CI check, but
  the native scenarios have not been executed on Windows; treat them as
  unverified there until a real run is recorded.
- Still manual everywhere: native file/folder panels, Finder/Explorer file
  associations, macOS/Windows IME behavior, drag-in from the OS file manager,
  and signed-installer/Gatekeeper acceptance. The native suite does not
  replace the checklists below.

## Sidebar acceptance on desktop

Use two temporary folders and a nested Markdown note on each platform.

1. Open **打开快速切换** from each view and with the sidebar collapsed.
   Check that same-name notes show their folders below their names. Esc
   and clicking outside should preserve the view and query. Verify ↑ and ↓, → at the end of
   the input, ← to leave the menu and Shift+Enter to create a note. Confirm
   that accepting an IME candidate does not open or create a file.
2. Expand the sidebar from the title bar. The macOS toggle stays beside
   the window controls through expansion, collapse and resizing.
   In **文件列表**, hover over the five dots, then reach the same tools
   with Tab and ← or →. Try all six
   sort orders. Folders stay first. Enable **自动显示当前文件**, switch to
   the nested note and verify that the tree reveals it without taking
   focus. **全部折叠** should keep the branches closed until the next tab
   change. Click the same button again and verify **全部展开** opens
   previously unvisited subfolders. Collapse during loading and verify
   late results do not reopen the tree.
3. Hover over a folder to count its immediate children. Hold Cmd or
   Ctrl over a note with unsaved edits. Check the live text, then
   switch views or scroll and check that the preview disappears. **搜索**
   should still find the saved version.
4. Bookmark a file, a folder and a query. Group and reorder them, rename
   a bookmark with F2 and dissolve the group. Check each target after
   relaunch. Use the bottom switcher beside **设置** to change folders.
   Only the new folder's bookmarks and standalone entries should appear.
5. In **管理文件夹…**, remove the active folder from history. Check the
   welcome page and manager after relaunch. The current folder remains
   available in the switcher. Check that files, tabs, recent files and
   bookmarks survive.

## Assistant acceptance on desktop

The six CLI choices are always visible in 设置 → Ask Opus. Neither launching
the app nor editing settings starts a CLI. Opening chat reads the selected
CLI's model metadata. Verify the label, effort choices and keyboard navigation.
Switch providers quickly while the previous request is pending. Only the
current list should appear. Drag between stops, release, then restore the
default. Open the model submenu and press Escape twice to return to the
launcher. On WebKit, check that the reset button and model name remain
clickable when focus briefly moves through the app shell.

On a Fast-capable Codex model, start in Standard with a plain model button.
Click the outlined bolt in the picker. Both bolts should now be solid,
without circular backgrounds on hover or click. Either can disable Fast,
removing the shortcut. Check fixed-effort models in the list header.
Resetting effort should keep the speed. Switching models or providers
should clear it. Check that other providers and unsupported models have
no bolt and that effort labels are lowercase. The violet track should
drift at steady brightness while the card is open, brighten at the white
thumb during dragging and stay still with reduced motion enabled.

Type a multiline question, focus the editor and verify the composer folds
smoothly into one row with its bottom edge fixed. Reverse the transition
quickly and check reduced motion. The chat should stay at the bottom unless
the reader has scrolled up. Reopen the draft and type `/` in the middle of the sentence.
Filter by skill name, confirm with Enter, add another with Tab and remove
one with ×. Confirm that draft and sent chips show centered names without
the slash. On hover or keyboard focus, only the right end of the draft
chip should blur under ×. Its width and surrounding text must stay fixed.
Try Backspace, undo, IME confirmation and Escape. Check that a
literal URL stays plain text. Switch agents and verify that ordinary draft
text survives without the old skill bindings. The native assistant fixture
checks that only selected guidance reaches the CLI in the initial message.
Check language labels at the top right of fenced blocks in the editor,
presentation and chat. Revealing the source still hides the editor badge.

Open a folder and an unrelated tab. Check that `@` excludes that tab, hidden
entries and symlinks. Type a partial relative path, including at the caret
in the middle of a question. Confirm that narrowing and reopening the list
requires no extra disk reads. Attach a long note. Open its preview, find
a passage and choose **引用选区**. Check dark and light selection contrast,
the **片段** marker and the separate remove button. Cancelling the preview
of an oversized file should preserve the question and any earlier references.
The preview must never start a turn, edit a document or launch a presentation.
Request several notes over successive rounds. Verify the first request has
relative paths only for those attachments. Each follow-up must use the
same chat and send only new pages and the remaining offers. Check that
one waiting indicator remains in place through the requests, then close
the workspace during a read. Ensure no late answer or follow-up request
appears and the user's new draft survives.

Ask for advice, a direct rewrite and an appended paragraph without toggling
an edit mode. Check ordinary answers, manual preview, automatic replacement
and insertion previews, cancellation and single-step undo. Incomplete
control text must not become a change. Try a read-only note and a changed
selection while a request is pending.

Send ordinary questions with **当前文档** and **不附正文**. Each bubble
should contain only the question. Drag a selection to check the live quoted
preview. A long passage should keep both ends with an ellipsis in between.
Verify that the entire selected text reaches the mock and that the short
quote and attachment names remain below the bubble after changing the
selection, applying an edit or sending another message.
On a cold first open, start selecting text while the assistant is loading.
The editor should keep focus when the panel finishes loading. Cmd/Ctrl+K
should focus the composer again.

With motion enabled, check the soft gray shimmer on a slow reply in light
and dark themes. The English wording should change after two sweeps without
moving the baseline. The first answer line should replace it in place. Model
headings, read counts and progress details must stay out of the answer.
Test reduced motion, cancellation and errors. Verify the model picker
and recent chat labels still identify the selected model.

Check the alignment of the paperclip, model label, context ring and
**发送** or **停止生成** button. Hover, click and keyboard-focus the ring. Check that
the dark tooltip stays over the text field in both themes at minimum pane
width, leaves the controls in place and closes on Escape. Verify
that the previous sample is marked as such until the next report arrives.
A smaller value must replace the old count. A late update from a cancelled
request must be ignored. Switch tabs and verify the sample follows the
conversation. Switch models, assistants and chats and check each separately.
For a streaming count with no capacity yet, the old arc can remain with
**圆环显示上次占比**. Verify the new count is never divided by the old
capacity. A final count with no capacity gives a dashed ring. In
the native assistant fixture the final request reports 32,000 of 128,000
tokens. The tooltip should show **25% 已用（剩余 75%）** and
**已用 32k 标记，共 128k** despite a different cumulative total.

### Offline assistant checks

```sh
npx vitest run src/assistant
npx playwright test tests/e2e/assistant.spec.ts
cargo test --manifest-path src-tauri/Cargo.toml --lib assistant
node --test scripts/native-e2e.node-test.mjs
```

Use the browser tests for tab changes, consent and edit ownership. Use
Vitest for history load and save failures, pagination, the 128 reference
follow-up limit and the 768 KiB UTF-8 limit per message. Rust tests cover
archive validation, complete question and answer recovery, oversize
recovery errors, protocol handling and cancellation. On Unix, the Rust
process tests use Node fixtures for all six CLIs. They check live process
reuse, independent chats, native resume after reopening the store and
recovery when native resume is unavailable. A temporary failure must
never send history to a new session. A transport failure after submission
must never send the same prompt twice.

The [native restart scenario](#assistant-restart-and-resume) exercises
two real app launches with a Codex fixture. Keep real accounts, private
notes and credentials out of all automated checks.

### Optional checks with an installed CLI

The opt-in `installed_model_catalog`
test reads metadata from the CLI designated by `OPUS_TEST_ASSISTANT` and sends
no chat turn. The separate ignored `one_live_cli_echo`
test requires an explicitly selected provider and uses that account's quota.
For a permitted live check use a synthetic prompt and a single provider.

```sh
OPUS_TEST_ASSISTANT=codex cargo test --manifest-path src-tauri/Cargo.toml --lib assistant::tests::one_live_cli_echo -- --ignored --nocapture
```

For manual acceptance, use synthetic notes and a test account with
permission to send messages. Follow the [Ask Opus guide](assistant.md).

1. Start **新对话**. Ask about an unsaved selection, switch tabs, then
   close the source. The answer should stay in the same conversation,
   with no edit available for the other tab. Try again with two identical
   notes and keep both open. Only the original unchanged tab may apply it.
2. Continue from the welcome screen. Switch assistants and back, then
   reopen Opus. Check the selected conversation, width, provider and model
   preferences. Earlier answers should be readable without edit controls.
   If Opus reports local recovery, reattach any required sources.
3. Confirm **新对话** stays empty through a relaunch until you send.
   Reopen the original through **最近对话**, stop a reply and check that
   it cannot be applied. Check **重新编辑** with an empty draft and with
   newer text. Remove only a test chat and verify it stays out of the
   Opus list after relaunch. CLI and service records may still exist.

Use the operating system's IME and clipboard for manual acceptance.

## Presentation acceptance on desktop

1. With a caret halfway through the document, open 专注阅读. Scroll, press
   M, advance one step, then press M again. Verify the same paragraph stays
   in focus even after changing the font size or window width. With
   **减淡其他段落** enabled, check that the active passage remains sharp
   while neighboring text is muted. Turning it off restores every line.
   Repeat with a selection by holding Shift while clicking **演示模式**
   in the title bar. Check that undo still works after exit.
2. Include a top-level heading, two second-level headings, a list, a code
   block, a formula, a wide table and a relative image. Test sequential
   reveal with Space and Shift+Space, then explicit separators using a
   standalone `---`. Click each media type, use +/−, and close with Esc.
3. Translate the document, then use V and B to compare the corresponding
   text. Confirm these commands never contact the provider. Neither the
   translation nor session-specific appearance changes should be saved
   to the document.
4. In extended-desktop mode, choose 演示选项 → 打开观众窗口. Check the
   second monitor, including monitors with different scaling and negative
   coordinates. Confirm that only revealed content and annotations appear
   there. In mirror mode, share the audience window explicitly.
5. Add `<!-- notes: private cue -->` on a separate line. Check N, edit
   the temporary note, and toggle the panel. Confirm neither the source
   cue nor temporary edits appear on the audience display. Test L, P,
   undoing a stroke, advancing and exiting. Close the second window first
   and repeat with the main window first.
6. Test F from both a fullscreen and a windowed editor. Exiting restores
   the original fullscreen state and does not save fullscreen dimensions
   as the normal window geometry.

## Manual macOS acceptance checklist

Requires a release build on an Apple Silicon Mac
(`npm run tauri build -- --bundles app,dmg`; install the `.app` from the DMG
into `/Applications` or run it in place). Check each item and record the
build SHA, chip, and macOS version with the results.

### Open paths

1. **Finder 打开方式**: right-click a `.md` file in Finder → 打开方式 →
   Opus. The file opens in a tab showing its content. Repeat with
   the app already running: the file opens as a new tab in the same window.
2. **File drag**: drag a `.md` file from Finder onto the window. It opens in
   a tab; content matches the original (no copy/import).
3. **Folder drag**: drag a folder onto the window. The sidebar opens with the
   folder as root; clicking files in the tree opens them.
4. **In-app panels**: 打开文件… and 打开文件夹… buttons in the empty state
   open the system pickers and open the selection. For 打开文件夹… the
   native folder picker must appear and respond normally — selecting and
   cancelling both work and the app does not freeze (native panels come
   from the JS dialog plugin, presented on the main thread). The same
   actions are available from the native File menu (打开文件… ⌘O,
   打开文件夹… ⌘⇧O).

### Editing

5. **Chinese IME**: switch to a Chinese input method (e.g. 拼音), type a
   sentence mid-document. Composition underlines appear during input and
   commit correctly; no dropped or duplicated characters; the dirty
   indicator appears only after committed text changes.
6. **New / save / save-as**: 新建 (File menu, ⌘N) creates an untitled tab;
   ⌘S on it opens the save panel (另存为); after saving, the tab title
   shows the file name and ⌘S writes back in place. 另存为… (File menu,
   ⌘⇧S) on an existing file saves a copy to the chosen path and retargets
   the tab. 设置 lives in the App menu (⌘,) and opens the settings dialog;
   the production header has no text buttons for these actions.
7. **CRLF/BOM preservation**: prepare a UTF-8-with-BOM, CRLF file (e.g.
   `printf '\xef\xbb\xbfline1\r\nline2\r\n' > bom-crlf.md`). Open, edit,
   ⌘S. Verify with `xxd bom-crlf.md | head` that the BOM survives and
   `file`/`xxd` shows CRLF line endings unchanged. Repeat for an LF,
   no-BOM file: it must not gain a BOM or CRLF.
8. **Close protection**: dirty a tab, click its ×. The dialog offers
   保存 / 放弃 / 取消; 取消 returns to the dirty tab unchanged, 放弃 closes
   without writing, 保存 writes and closes. Repeat for the window close
   button with unsaved changes.
9. **Recently closed**: close a tab, press ⌘⇧T; the tab reopens with its
   content.

### Translation credentials

- With a saved translation key and a current-format session, relaunch Opus.
  Open a document, edit it and visit 设置 → 外观, 编辑器 and 关于. None of
  these actions should request Keychain access for the translation key.
- Open 翻译 using the keyboard or mouse. The saved provider shows 已保存
  with an empty password field. A provider without a key has 清除 disabled.
  The first access after a signing identity change may require authorization.
  Confirm that switching categories and returning does not prompt again.
  Starting a translation directly must still check the configured provider.

### Personal macOS updates

After `npm run build:mac:local`, run the optional signing test on the Mac
that holds the local identity.

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib local_update::tests::personal_updates -- --ignored
```

The test uses temporary copies of the personal bundle. It stages two
simulated ad-hoc releases, rejects a version mismatch, verifies both
replacements with `codesign` and compares their designated requirements.
It skips the network and release signing step. It never replaces the
installed app or reads translation credentials.

For a real in-app upgrade, confirm that **稍后** leaves the app unchanged
and **立即更新** installs and relaunches the new version. Compare
`codesign -dr - /Applications/Opus.app` before and after. A personal build
should keep its requirement and marker. Public builds must have no
`OpusLocalSigningIdentity` in Info.plist and require no local identity.

### Markdown, formulas and translation

1. Open plain text first. Insert a display formula, a `math` fence, a
   `cases` environment and a table containing a formula. Check that the
   first load also works offline. Verify escaped punctuation, code padding,
   bare citations and both ATX and Setext headings in reading mode.
2. Put a closing delimiter after a TeX `%` comment inside a multi-line
   formula. The next real closer ends the formula. Quoted prose, code blocks
   and following equations remain separate. Switch to presentation mode
   and verify the formula is whole and the slide layout settles.
3. With a test provider, edit a document and translate from the middle.
   Check that the entire shell blurs while the status, progress meter and
   actions stay sharp. Once complete, the current viewport should appear
   from top to bottom without resetting the scroll position. Check focus
   returns to the original control. Repeat with reduced motion, then with
   Escape, cancellation and a provider failure. No blur should remain.
   Choose 边译边读, scroll and switch tabs. Check progress stays inline
   when returning. Cancel and confirm the original selection, undo and
   redo still work. Changing providers must discard stale completions.
   With the right sidebar closed, try 翻译文档 via the editor context menu
   and 更多文档操作. Verify headings, bold text next to Chinese punctuation,
   links, lists and tables render in the translated view. Switch back via
   either menu. Shift-click 演示模式 in 更多文档操作 with text selected and
   verify only that passage is presented.
   In editing and reading modes, select a phrase and choose 翻译所选内容.
   Verify the test provider receives only that phrase. Repeat inside a
   table link. Dragging selects its label while a simple click still edits.
   Copy the popup result, close with Esc and check the selection. Try a
   second run and click outside before it finishes. The note, current mode
   and any cached full translation should stay intact.
4. In a test folder, search for text after an emoji in a BOM/CRLF file.
   Replace the query rapidly and press Enter. Check the highlighted source
   range, then externally replace, edit and delete the file and search again.
5. Expand a large outline, navigate before it finishes, then hide it,
   edit the document and reopen. Check the final headings and branch state.
6. In both themes, drag across part of a quote and a fenced code comment.
   Check that the selection follows the pointer, covers only selected text
   and survives release for copying. Repeat across a soft wrap and in
   reading mode. On the first of two slides, drag to select, copy, then
   click unselected text. Only the final click should advance the slide.

### Markdown tables

- **Native click-to-edit lifecycle (WKWebView)**: run this in the packaged
  Opus app, not the Chromium E2E shell. In 阅读模式, left-click a header cell,
  then return to 阅读模式 and left-click a populated body cell. Each click must
  immediately return to 编辑模式 with a visible caret in the clicked cell at
  the pointer position. In 编辑模式, click the first character, the middle,
  and the end of populated cell text and type a different marker at each
  position; all three markers must land at their clicked positions, with no
  change to adjacent cells or surrounding Markdown. Repeat a header and body
  edit with the macOS Chinese IME, use Tab and Shift+Tab to move between
  cells, undo and redo each edit, then ⌘S. Fully quit with ⌘Q, reopen the
  same file in Opus, and verify the saved Markdown contains exactly those
  edits and no transient click/selection changes.
- **Cell editing**: edit header cells, body cells, and empty cells. Enter
  Chinese text and a literal `|`; the visible cell shows the pipe while the
  saved Markdown escapes it as `\|`. Adjacent cells and surrounding text do
  not change.
- **Keyboard navigation**: press Tab and Shift+Tab across header/body
  boundaries. Tab from the final cell appends exactly one correctly indented
  row and focuses its first cell; Shift+Tab from the first cell stays safely
  within the table.
- **History**: undo/redo a direct cell edit, then separately undo/redo a row
  appended by final-cell Tab. One undo of the append removes only that row;
  the preceding cell edit remains until its own undo.
- **Chinese system IME**: with the macOS Chinese input method, compose in a
  header, populated body cell, and empty body cell. Candidate selection must
  remain focused in that cell, intermediate composition text must not commit
  to Markdown, and the final candidate must commit exactly once.
- **Nested tables**: repeat final-cell Tab for a table inside a blockquote and
  inside a list. The new row keeps the original quote/list prefix and the
  surrounding block structure remains intact.
- **Layout and focus**: in both themes, check the transparent header and
  body, column alignment, and fine horizontal rules only between rows.
  Pointer and keyboard focus should show one gray inset glow without moving
  any cell. Open a sidebar and confirm a wide table stays inside the editor.
- **Horizontal scrolling**: widen and narrow the reading column. Only overflowing
  tables show a slider. Its thumb reflects the visible fraction. Grab either
  end of the thumb and verify there is no jump. Try Shift-drag for fine control
  and Home/End to reach the edges. In a narrow chat, drag an answer table
  horizontally and verify the rest of the reply stays still. Option/Alt-drag
  should still select text. Ordinary editor cell selection must also work.
- **Large-document light mode**: in a document that triggers the performance
  banner, tables of at most 1,000 cells remain semantic and interactive. A
  table over 1,000 cells stays as editable raw Markdown without an atomic
  range; nearby smaller tables still render. 继续完整渲染 restores the
  oversized semantic table without changing text or undo history.
- **Save/reopen fidelity**: save and reopen a table containing empty cells,
  Chinese text, and escaped pipes; source spelling and outside text remain
  exact. Repeat with a CRLF file through the native backend and verify its
  original newline style is preserved.
- **Reading mode**: switch while a table cell is focused. The semantic table
  remains visible with native table/header/cell semantics, no cell is a tab
  stop or editing host, typing/paste cannot dirty or change the document, and
  switching back restores cell editing.

### Images

10. **Paste cancel**: copy an image (e.g. screenshot region), paste into a
    saved document, then cancel the save panel. No file is created and the
    document is unchanged.
11. **Paste save**: paste again and confirm the save panel (default directory
    is the document's directory). The image file appears on disk and a
    relative `![](…)` reference renders inline. Repeat in an untitled
    document: the panel defaults to the system recent location; after
    saving, an absolute path is inserted.
12. **Image drop**: drag an existing image file from Finder into the editor.
    No copy is made; a path to the original file is inserted (relative when
    expressible from the document directory).

### External changes

13. **External edit, clean tab**: with the file open and unmodified, edit it
    in another editor and save. The tab reloads the new content without
    prompting.
14. **External edit, dirty tab**: dirty the tab, then modify the file
    externally. The conflict dialog offers 载入磁盘版本 / 保留当前版本 /
    另存为…; each choice behaves as labeled and none loses data silently.
15. **External delete**: delete the open file in Finder. The buffer is
    retained and marked; saving offers 另存为.
16. **External move/rename**: move the open file to another folder. The tab
    follows the new path (when inside the watched root) or retains the
    buffer with a prompt; ⌘S writes to the resolved location.

### Recovery and session

17. **Crash recovery**: dirty a tab, wait ~3 s (draft debounce is 2 s), then
    `kill -9` the app process. Relaunch: the recovery dialog lists the
    draft; 查看源码 shows the draft text; 恢复 opens it as a dirty tab;
    丢弃 removes it. A clean relaunch shows no dialog.
18. **Session restore**: open several tabs and a folder, quit normally,
    relaunch. Tabs, order, active tab, and sidebar reopen. Closing the last
    document returns to the same welcome page; its 最近 section lists the
    first five recent files/folders with the rest behind 更多… (the session
    keeps up to 10), names and section headings use neutral tones, and the
    secondary text shows a compact parent directory with the home prefix
    shortened to `~` where recognized. The button tooltip and accessible name
    retain the full path. A missing recent entry is removed only after a failed
    open attempt. Opening a recent folder reveals the explorer even when it
    was collapsed.

### Appearance

19. **Light / dark / system**: 设置 → 外观. Light and Dark apply
    immediately and persist across relaunch; 跟随系统 tracks the macOS
    appearance (toggle it in System Settings while the app runs). Then do a
    visual pass in **both** themes against `docs/screenshots/`:
    - **主题色** — Choose 松绿, then enter a six-digit hex value or use the
      system picker. Check that the sidebar and selected items update,
      every digit remains visible and the value survives relaunch. Try pure
      white and black in both modes. Verify readable controls and unchanged
      canvas, syntax colors, violet effort track and white thumb. 恢复默认
      should restore the neutral accent without changing the theme.
    - **欢迎页与活动栏**: the welcome page is a single launch/recent column
      with `Opus`, neutral section headings, and no watermark or
      duplicate shortcut panel. Launch actions retain the real keyboard
      shortcuts, aligned to the right edge of the recent parent directories.
      Recent rows have no file icons. The 44 px activity rail stays at the
      far left when the explorer is expanded, collapsed, or animating.
      Its two 32 px controls
      are 打开快速切换 and Ask Opus. Settings stay at the bottom right of
      the expanded sidebar. Run the [sidebar checks](#sidebar-acceptance-on-desktop).
      Check the launch/recent column at wide and narrow window sizes.
    - **顶部文件标签与资源管理器**: document tabs share the unified top bar,
      aligned to the editor column without covering the activity rail or file
      explorer. The top bar and left panels share the same surface color; there
      is no global search field. Open short and long names together. All tabs stay
      160 px wide while switching or editing. Short names have breathing room.
      Long names show both ends around a single ellipsis. Hovering a shortened
      name shows the full filename below the tab until pointer exit or Escape.
      The selected file tab shares the editor canvas color and joins it through
      inverse radial shoulders on both sides, with no accent underline or hover
      wash. Left/Right switches tabs. The selected tab stays in view when the
      window narrows. Close buttons reveal on hover/focus. Only the last tab
      springs a create button out to its right. Blank top-bar regions drag the
      native window without capturing tab controls. The sidebar stacks
      文件列表, 搜索 and 书签 above the active pane. The tree shows folders
      and Markdown files with their extensions hidden. Check 打开文件夹
      when empty. Check that tabs show the accent for unsaved edits,
      red for conflicts and a muted indicator for missing files. Create
      a file under the last folder. Check that long file names have
      tooltips and deep paths leave room for renaming.
    - Keep both pane toggles in the title bar. With a document open,
      expanding the right pane reveals translation, presentation, outline
      and chat. Switch to chat and back without losing the draft.
      At 120 px width verify level-six headings and hover over the three
      dots. Filter a folded tree, close the filter with Esc, then disable
      and re-enable automatic following while browsing another chapter.
    - Toggle 阅读/编辑 with the fixed document control or ⌘E. Verify it
      stays clear of long titles when the right pane closes. 阅读 renders
      fully and rejects typing, 编辑 restores live preview.
    - Drag both reading-column handles with a wide table in view. Check
      live text wrapping and title alignment. Losing focus cancels the
      preview, releasing saves the width and double-clicking resets it.
    - In light and dark themes, verify the recovery dialog has no outer
      focus ring. Tab (Option+Tab when macOS skips buttons) should highlight
      the first control. Check the quick
      switcher, settings, menus and the 演示模式 tooltip over text and
      repeat with reduced transparency.
    - **侧栏拖拽调宽**: drag the sidebar slider and try its arrow keys.
      Check the 320 px editor minimum, the width cap and persistence.
    - **行距与公式间距**: body text uses the tightened line height
      (`--editor-line-height` 1.5) and block formulas sit closer to their
      surrounding paragraphs (`.katex-display` margin 0.25 em) — no large
      gaps above/below display math.
    - **滚动隔离**: drag with two fingers in all four directions over the
      activity rail, editor edges and empty sidebar. No dark edge should
      appear and the header should stay still. Scroll a long tree, an
      outline and the editor vertically, then tabs and a wide table
      horizontally. Check that blank titlebar areas still move the window.
    - **整体质感**: dividers are low-contrast; dialogs use the large radius
      with a soft shadow over a dimmed backdrop; scrollbars are thin and
      only darken on hover; keyboard focus shows the neutral ring on
      every interactive control.
20. **Reduced motion**: enable System Settings → Accessibility → Display →
    Reduce Motion. Sidebar/dialog/state transitions lose nonessential
    animation; the app remains fully usable.
21. **GSAP motion interaction**: rapidly switch tabs, expand/collapse both
    sidebars, open/close dialogs, and toggle reading mode. Motion may use
    transform/scale feedback, but focused controls remain focused, CodeMirror
    typing and selection remain stable, and no animation waits before the
    action is accepted. In editing mode, the CodeMirror DOM must not receive
    content transforms; reading-mode content entrances are limited to the
    visible range.

### Performance cases (§9 of the design spec)

21. Generate fixtures with `npm run perf:fixtures`, then open each from
    `tests/perf/generated/` in the release build:
    - **1 MiB regular** (`regular-1mb.md`): full rendering; opens ≤ 1 s;
      sustained typing stays fluid (p95 input-to-paint ≤ 32 ms per
      `npm run perf`).
    - **2 MiB boundary** (`light-2mb.md`): opens in light mode with the
      banner, but keeps the **full** Markdown grammar (strikethrough, tables,
      math, highlight markers, fenced-code language highlighting); 继续完整渲染
      also stays full; closing and reopening returns to automatic light mode.
      Tables over 1,000 cells use editable raw-source fallback until full
      rendering is chosen; text is never altered.
    - **10 MiB pressure** (`pressure-10mb.md`): opens ≤ 3 s in light mode and
      triggers the **core** grammar (8 MiB UTF-16 enter threshold; the
      banner says 精简 Markdown 语法). Headings/lists/quotes/code/emphasis/
      links and frontmatter remain; GFM tables/strikethrough, `==` highlight,
      `$…$` math, and nested code-language highlighting are absent. Because
      core removes GFM, it also produces no table widgets; tables and the
      independent 1,000-cell rule apply only with the full grammar (2 MiB
      light documents or after 继续完整渲染). Typing p95
      ≤ 50 ms; ⌘S saves ≤ 1 s. Press 继续完整渲染 and confirm the full grammar
      returns with the same selection and undo history. Force-full is
      tab-scoped: close and reopen the tab to return to automatic light mode,
      then reduce the text to 7.5 MiB or less (for example with a smaller
      scratch body) and confirm core exits. The banner is dismissible.
22. `npm run perf` (headless Chromium against the production perf bundle,
    `docs/performance.md`) must report PASS for every measured budgeted
    metric; packaged-app metrics that cannot be collected are reported as
    skipped with a reason, never faked. Hot-start samples come from the
    packaged build (quit all running instances first). Browser numbers are
    Chromium-engine numbers, not WKWebView numbers. The committed baseline
    table is refreshed only by a complete successful run.

## Manual Windows acceptance checklist

Requires a release build on Windows
(`npm run tauri build -- --bundles nsis`; install from the NSIS setup
executable or run the built binary in place). Check each item and record the
build SHA, Windows version, and WebView2 runtime version with the results.

### Open paths

1. **资源管理器打开方式**: right-click a `.md` file in Explorer → 打开方式 →
   Opus (the NSIS installer registers the association). The file opens in a
   tab showing its content. Repeat with the app already running: the file
   opens as a new tab in the same window.
2. **Double-click open**: double-click an associated `.md` file. With the app
   not running it launches and opens the file; with it already running the
   path is forwarded to the existing instance (`tauri-plugin-single-instance`)
   — the file opens as a new tab in the same window, which is raised and
   unminimized; no second process is started.
3. **File drag**: drag a `.md` file from Explorer onto the window. It opens
   in a tab; content matches the original (no copy/import).
4. **File dropdown menu**: Windows has no native menu bar, so the file
   dropdown in the header (same as Linux) offers 新建, 打开文件,
   打开文件夹, 另存为…, and 设置. The pickers open and respond normally —
   selecting and cancelling both work and the app does not freeze. The
   dropdown is keyboard-accessible and offers the same actions as the
   welcome page's launch actions.

### Editing

5. **Shortcuts**: with the window focused, Ctrl+N creates an untitled tab,
   Ctrl+O opens the file picker, Ctrl+Shift+O the folder picker, Ctrl+S saves
   (save panel on an untitled tab), Ctrl+Shift+S saves a copy as, Ctrl+W
   closes the active tab, and Ctrl+, opens 设置. Shortcuts are gated while a
   modal dialog is open.
6. **Chinese IME (微软拼音)**: switch to Microsoft Pinyin, type a sentence
   mid-document. Composition underlines appear during input and commit
   correctly; no dropped or duplicated characters; the dirty indicator
   appears only after committed text changes.
7. **CRLF/BOM preservation**: prepare a UTF-8-with-BOM, CRLF file (e.g.
   `printf '\xef\xbb\xbfline1\r\nline2\r\n' > bom-crlf.md`). Open, edit,
   Ctrl+S. Verify with `xxd bom-crlf.md | head` that the BOM survives and
   `file`/`xxd` shows CRLF line endings unchanged. Repeat for an LF, no-BOM
   file: it must not gain a BOM or CRLF.
8. **Close protection**: dirty a tab, click its ×. The dialog offers
   保存 / 放弃 / 取消; 取消 returns to the dirty tab unchanged, 放弃 closes
   without writing, 保存 writes and closes. Repeat for the window close
   button (×) with unsaved changes.

Repeat the [drag selection and presentation check](#markdown-formulas-and-translation)
in WebView2 using Ctrl+C to copy.

### Images

9. **Paste cancel / save**: copy an image (e.g. screenshot region), paste
   into a saved document, then cancel the save panel. No file is created and
   the document is unchanged. Paste again and confirm: the image file appears
   on disk and a relative `![](…)` reference renders inline. In an untitled
   document the panel defaults to the system recent location and an absolute
   path is inserted.
10. **Image drop**: drag an existing image file from Explorer into the
    editor. No copy is made; a path to the original file is inserted
    (relative when expressible from the document directory).

### External changes

11. **External edit / delete / move**: with a clean tab, editing the file in
    another editor reloads the tab without prompting. With a dirty tab the
    conflict dialog offers 载入磁盘版本 / 保留当前版本 / 另存为…; each choice
    behaves as labeled and none loses data silently. Deleting the open file
    retains the buffer and offers 另存为; moving it follows the new path (when
    inside the watched root) or keeps the buffer with a prompt.

### Recovery and session

12. **Crash recovery**: dirty a tab, wait ~3 s (draft debounce is 2 s), then
    end the process (Task Manager → End task, or
    `taskkill /F /IM Opus.exe`). Relaunch: the recovery dialog lists the
    draft; 查看源码 shows the draft text; 恢复 opens it as a dirty tab;
    丢弃 removes it. A clean relaunch shows no dialog.
13. **Session restore**: open several tabs and a folder, close the window,
    relaunch. Tabs, order, active tab, and sidebar reopen. Recent files and
    folders appear in the empty state (max 10).

### Appearance

14. **Light / dark / system**: 设置 → 外观. Light and Dark apply
    immediately and persist across relaunch; 跟随系统 tracks the Windows
    appearance mode (toggle in Settings → Personalization → Colors while the
    app runs). Do a visual pass in both themes against `docs/screenshots/`
    with the same expectations as the macOS checklist §Appearance: tab row
    states and status dots, icon buttons with tooltips, 阅读/编辑 toggle,
    sidebar drag-resize, thin scrollbars, custom accent and keyboard focus.
    Repeat the [sidebar checks](#sidebar-acceptance-on-desktop) in WebView2.

## Intentional environment-only limitations

- **Browser-shell E2E and browser perf metrics run in headless Chromium**,
  not the packaged native builds (WKWebView on macOS, WebView2 on Windows).
  Browser E2E verifies the React/CodeMirror layer; perf now measures a
  production React bundle but still in Chromium, so its numbers are
  Chromium-engine numbers. Native behavior not covered by the native suite
  (Finder/Explorer integration, file dialogs, IME, drag-in from the OS file
  manager) stays in the manual checklists above. Perf numbers are recorded
  separately from, and never mixed with, the M1/8 GB release baseline (see
  `docs/performance.md`).
- **WebView2 vs WKWebView rendering differences are expected**: the packaged
  Windows build renders with WebView2 (Chromium) while the macOS build uses
  WKWebView. Minor engine differences — font metrics, scrollbar styling, IME
  composition details — are expected and are not regressions. The
  browser-shell E2E and perf harnesses run Chromium, so their numbers track
  the Windows engine more closely than the macOS one.
- **Native coverage** includes argv open, edit/save, external clean reload,
  dirty conflict, crash recovery, presentation windows, assistant resume
  and sidebar restore through the real backend. Playwright remains the broad UI
  suite and still uses the in-memory port; unit/component tests cover the
  remaining port-contract behavior. Native save dialogs, OS file
  associations, IME, and signed-installer acceptance are not automated.
- **Extreme-document core grammar is an intentional rendering trade-off.**
  At ≥8 MiB UTF-16 in light mode, advanced Markdown syntax (GFM tables,
  strikethrough/task lists, `==` highlight, `$…$` math, nested code-language
  highlighting) is not parsed; frontmatter and base Markdown/outline remain.
  The banner says 精简 Markdown 语法, document text is unchanged, and
  继续完整渲染 restores the full grammar with selection and undo intact.
- **Native E2E platform coverage is uneven.** macOS runs the suite locally;
  Linux CI is configured to run it under Xvfb (pending a recorded CI result);
  Windows compiles the feature but has not executed the scenarios — no
  Windows native pass is claimed. On Windows
  the test-data boundary is the dedicated `.native-e2e` identifier under the
  real per-user app-data root, because Rust resolves the shell known folder
  instead of `APPDATA`; concurrent Windows native runs are unsupported.
- **Cold start and Gatekeeper first launch** cannot be measured in a single
  session: cold samples require one launch per reboot cycle and the
  Gatekeeper sample requires installing the signed/notarized build. They
  accumulate via `scripts/measure-startup.mjs --cold|--gatekeeper` and are
  reported as skipped (never faked) until collected.
- **Signing and notarization are release-machine-only**: they need Apple
  Developer credentials in the keychain/environment (see
  `docs/releasing.md`). Local ad-hoc builds are labeled non-release by
  `scripts/verify-macos-bundle.sh` and skip Gatekeeper assessment.
- **Runtime asset scopes are additive-only**: the Rust registry is the
  authoritative record, but webview-level filesystem grants acquired for a
  document or workspace persist for the app's lifetime — closing a tab or
  folder releases the registry reference, not the runtime grant. Accepted
  because grants only ever widen within a session the user explicitly
  opened.
- **FSEvents move detection is best-effort**: a rename on macOS often
  arrives as a `missing` event for the old path plus a `changed` event for
  the new one rather than a single `moved` event. Tabs handle both shapes
  (buffer retained on `missing`, clean tabs follow `moved`), so the
  worst case is a transient missing marker — never lost text.
- **Live-instance detection matches the absolute binary path**: the
  process harness (`scripts/measure-startup.mjs`) finds running instances
  with `pgrep -f` on the packaged binary's absolute path, so it cannot
  confuse the app with another process — but it also only detects that
  exact build location.
- **No checked-in Markdown fixture corpus**: the plan's
  `tests/fixtures/markdown/*.md` files were intentionally replaced by
  printf-based steps in the manual checklist above plus the seeded,
  generated performance fixtures (`npm run perf:fixtures`,
  `tests/perf/generated/`, git-ignored), which are deterministic without
  committing large binaries.

## Spec coverage audit (design spec §12, nine completion criteria)

| # | Completion criterion | Evidence |
| --- | --- | --- |
| 1 | Install and launch on macOS | Release packaging + notarization (`docs/releasing.md`); bundle verification (`scripts/verify-macos-bundle.sh`); manual checklist preamble |
| 2 | Open/drag/create/save Markdown from anywhere | vitest document/save suites; E2E open-two-files + edit/save; manual §Open paths, §6, §7 |
| 3 | Multiple tabs in one window | vitest tab suites; E2E tab open/switch/close-cancel; manual §8, §9 |
| 4 | Optional folder with collapsible sidebar | Vitest workspace suites, Playwright tree and switcher flows, native `sidebar`, [desktop checks](#sidebar-acceptance-on-desktop) |
| 5 | Markdown + LaTeX source editing and live typesetting | vitest live-preview/math suites; E2E reading/editing toggle + LaTeX success/error; manual §5, §7 |
| 6 | No unsaved-content loss on save failure, external change, or crash | vitest conflict/recovery/save-failure suites; E2E conflict + recovery; manual §13–§17 |
| 7 | Light / Dark / System with consistent Baseline styling | vitest theme suites; `docs/screenshots/`; manual §19, §20 |
| 8 | Case/whole-word/regex find-replace in the current document | vitest search suite; E2E find/replace; (manual ad hoc during §Editing) |
| 9 | Quantified performance within budgets | `npm run perf` budgets + `tests/perf/report.json`; manual §21, §22 |

Every design-spec section also maps to an implementation task in
`docs/superpowers/plans/2026-07-22-lightweight-markdown-editor.md` (spec
coverage matrix). No requirement is dropped; the environment-only
limitations above are the intentional ones.
