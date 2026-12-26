# Repository Guidelines

This document is the guide for AI coding agents working on Opus. Read it before
changing the repository. It describes the current implementation; check the
referenced source and configuration files when making a change that affects
these contracts.

## Project overview

Opus is a lightweight native Markdown editor for macOS, Windows, and Linux. It
opens ordinary `.md` and `.markdown` files in place: there is no import step,
proprietary document format, cloud account, or application server. The user
interface is React/TypeScript running in a system webview; Rust and Tauri
provide native file I/O, filesystem watching, recovery, workspace operations,
menus, window integration, installed-font enumeration, translation HTTP
requests, credential storage, and updates.

- Product name: **Opus**
- Version: **1.0.3**, kept in sync in `package.json`, `package-lock.json`,
  `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and
  `src-tauri/tauri.conf.json`
- Bundle identifier: `com.xiongweini.markdown-edit`
- Platforms: macOS 12+ (Apple Silicon first), Windows 10/11 with WebView2, and
  Linux with WebKitGTK 4.1
- UI language: Simplified Chinese (`zh-CN`); source, comments, and development
  documentation are primarily English
- License: MIT + NO CLAUDE (MITNC-1.0, source-available) (`LICENSE`)

Major product areas include horizontal document tabs, session restore, a
Markdown-only folder explorer and saved-content search, editing and read-only
reading modes, live Markdown preview, tables, images, KaTeX math, document
translation, the optional document assistant, presentations, themes, external-change
handling, crash recovery, and automatic updates.

## Key configuration files

- `package.json`: npm scripts, frontend/runtime dependencies, and test/build
  tooling. `postinstall` runs `patch-package`.
- `package-lock.json`: locked npm dependency graph.
- `tsconfig.json`: strict TypeScript, ES2022 target, bundler module resolution,
  JSX via `react-jsx`, `noEmit`, and `src` as the included source tree.
- `vite.config.ts`: the normal React/Vite configuration and Vitest settings
  (`jsdom`, globals, `vitest.setup.ts`, and test exclusions).
- `playwright.config.ts`: browser-shell E2E server, port 1421, retries, traces,
  and the `VITE_E2E=1` environment.
- `index.html`: normal frontend entry, loading `src/main.tsx`.
- `perf.html` and `vite.perf.config.ts`: separate production performance entry,
  build output, fixture-serving middleware, and strict preview port 1422.
- `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`: Rust package, MSRV,
  dependencies, platform-specific dependencies, and the `native-e2e` feature.
- `src-tauri/tauri.conf.json`: product/window configuration, `dist` frontend
  output, dev command/URL, CSP, asset protocol, file associations, bundle
  targets, macOS entitlements, and updater endpoint/public key.
- `src-tauri/tauri.native-e2e.conf.json`: dedicated native-test product name,
  identifier, frontend build, and disabled bundling.
- `src-tauri/capabilities/default.json`: main-window Tauri permissions for events,
  dialogs, store, updates, window geometry/controls, dragging, resizing, and
  presentation fullscreen.
- `src-tauri/capabilities/audience.json` limits the audience window to
  event subscription and unsubscription. The app command guard separately
  restricts it to a ready signal and a feature-gated test acknowledgement.
- `src-tauri/entitlements.plist`: deliberately empty macOS entitlements; the
  App Sandbox must not be enabled.
- `patches/@codemirror+view+6.43.6.patch` preserves WebKitGTK IME composition
  and prevents hidden delimiters from splitting one selection into overlapping
  rectangles on the same visual line.
- `.github/workflows/ci.yml` and `.github/workflows/release.yml`: automated
  checks and tagged desktop releases.
- `.gitignore`: dependency/build output, generated performance fixtures,
  diagnostic reports, Playwright output, worktrees, and editor metadata.

## Technology stack and runtime architecture

### Toolchain and dependencies

- **Frontend:** React 19, strict TypeScript 7, Vite 8, CodeMirror 6, Lezer,
  KaTeX, GSAP with `@gsap/react`.
- **Native shell:** Tauri 2.11 and Rust edition 2021. The crate declares Rust
  1.77.2 as its MSRV.
- **Development toolchain:** Node.js 22 and npm; stable Rust; Xcode Command
  Line Tools on macOS.
- **Frontend tests:** Vitest 4, jsdom, Testing Library, and Playwright.
- **Script tests:** Node's built-in `node --test` runner.
- **Backend tests:** Cargo unit and integration tests.
- **Important Rust crates:** `tauri`, Tauri dialog/fs/opener/process/store/
  updater/log plugins, `notify`, `trash`, `serde`/`serde_json`, `sha2`,
  `tempfile`, `reqwest` with rustls/ring, `tokio`, and `keyring`.
- **Platform integration:** Objective-C/AppKit/WKWebView/Core Text bindings on
  macOS; single-instance, registry, Win32 file identity, and Credential Manager
  support on Windows; Secret Service credentials on Linux.

### Application flow

The normal runtime path is:

```text
index.html
  → src/main.tsx
  → src/app/App.tsx                 (selects the DocumentPort)
  → src/app/createApp.tsx           (composes native/browser integrations)
  → src/app/AppShell.tsx            (workspace and editor UI)
  → src/app/useAppController.ts     (application state and lifecycle adapter)
  → src/editor/MarkdownEditor.tsx   (CodeMirror editor and rendered preview)
```

`src/document/DocumentPort.ts` is the boundary between the frontend and all
document/workspace/recovery/session storage. Production uses
`TauriDocumentPort`, which invokes Rust commands and subscribes to Tauri events.
Tests, demos, and browser performance runs use `MemoryDocumentPort` with the
same contract. Do not bypass this boundary with direct frontend filesystem
access.

The normal native build runs `npm run build`, then embeds `dist/` through
Tauri's `frontendDist`. There is no backend web service to deploy. Document I/O,
workspace operations, watching, recovery, translation, and credential storage
run in the native process; session persistence uses the Tauri store plugin.

Platform behavior is intentionally different:

- **macOS:** an overlaid native titlebar leaves room for traffic lights, the
  native menu bar owns file/edit/application actions, and `RunEvent::Opened`
  handles Finder open-with requests. Native window and WKWebView under-page
  backgrounds follow the resolved canvas color.
- **Windows:** the window is undecorated. `WindowControls.tsx` draws caption
  buttons and resize handles; the header supplies a file menu and shortcuts.
  `tauri-plugin-single-instance` forwards second-launch arguments to the running
  instance. Installed fonts come from the registry, and file identity uses
  Win32 handle information.
- **Linux:** the window is undecorated and has no GTK menu bar. Before GTK/WebKit
  initialization, `linux_env.rs` repairs the AppImage Wayland backend default
  and defaults `WEBKIT_DISABLE_DMABUF_RENDERER=1`; `OPUS_FORCE_X11` opts out of
  the Wayland change. In-webview HTML5 drags are suppressed because WebKitGTK
  seat grabs can wedge the application; external file drops still work.

## Project structure and module divisions

```text
.
├── src/                         React/TypeScript frontend
│   ├── app/                     Composition, shell, controller, settings, tabs
│   ├── assistant/               CLI conversations, references, review and edits
│   ├── conflict/                External-change conflict dialog
│   ├── document/                Document contract, reducer, ports, save/reload policy
│   ├── editor/                  CodeMirror editor and Markdown extensions
│   ├── motion/                  GSAP runtime and editor motion
│   ├── perf/                    Separate production performance entry
│   ├── present/                 Presentation planning and playback
│   ├── recovery/                Recovery drafts, scheduling, restoration, dialog
│   ├── theme/                   Tokens, CSS, theme hook, editor preferences
│   ├── translate/               Markdown translation pipeline and settings
│   └── workspace/               Explorer tree reducer and sidebar UI
├── src-tauri/
│   ├── src/                     Rust/Tauri backend
│   ├── tests/                   Rust integration tests
│   ├── capabilities/            Tauri runtime permissions
│   ├── Cargo.toml               Rust manifest
│   └── tauri.conf.json          Native application configuration
├── tests/
│   ├── e2e/                     Playwright browser-shell workflows
│   └── perf/                    Committed reports/samples; generated fixtures ignored
├── scripts/                     Perf, native E2E, screenshots, bundle verification
├── docs/                        Testing, release, performance, screenshots, design specs
├── patches/                     patch-package patches
├── index.html                   Normal frontend entry
└── perf.html                    Production performance-only entry
```

### Frontend modules

- **`src/app/`**
  - `App.tsx` is the only product-shell port selector. `createApp.tsx` connects
    native open/menu/image-drop subscriptions unless running as a browser shell.
  - `useAppController.ts` adapts the pure document/save/recovery modules to
    React state and owns tab lifecycle, asset scopes, watches, translation runs,
    view/presentation state, and session behavior.
  - `AppShell.tsx` composes the titlebar, activity rail, explorer/search views,
    shared outline/assistant sidebar, editor, dialogs, menus and presentation.
  - `useDocumentOutline.ts` holds only the active outline revision, with
    per-tab collapse preferences. `useSearchNavigation.ts` opens saved search
    hits and converts their positions through the live editor. A stale match
    must never select unrelated text or steal a newer open request.
  - `useTabTranslations.ts` owns the per-tab translation run, cancellation
    during credential lookup and requests, and source/settings binding.
  - `TabList.tsx` owns keyboard navigation and horizontal overflow for document
    tabs. `TabButton.tsx` fits both ends of a filename within 160 px and shows
    truncated names on hover. Keep full accessible names and distinct status.
  - `WelcomeScreen.tsx` is a single-column launch/recent view with platform
    shortcuts, five visible recent entries, and a native `更多…` disclosure.
  - `FileQuickSwitcher.tsx` provides a native-dialog combobox over recursive
    Markdown paths and Shift+Enter file creation. `WorkspaceSearch.tsx` provides
    grouped, saved-content search results in the sidebar.
  - `SettingsDialog.tsx` contains appearance, editor, translation, side chat and about
    sections. API keys are write-only: the frontend can store, delete, or test
    for a key, but never reads a secret back. Only the translation panel may
    initiate the dialog's key-presence and credential-store protection checks.
  - `ContextMenu.tsx` is the shared keyboard-accessible portal menu. Selecting
    an item closes the menu itself; item handlers must not close it again.
  - `InlineNameInput.tsx` is shared by the editable document title and file
    tree. Renaming an unsaved/untitled document routes to Save As; an existing
    file uses `renameDocument`/`rename_document`.
  - The activity rail stays **44 px** wide, with 18 px icons in 36 px
    buttons. 文件 and 搜索 control the explorer. The hand-drawn chat icon
    below them toggles the right chat panel. Each visible pane has its own
    active indication, neutral by default. Keep settings at the bottom of the expanded sidebar, the
    explorer toggle in the titlebar, and document actions in the outline.
  - The webview root is fixed to the viewport. Use pane-local scrolling
    with overscroll disabled to keep macOS trackpad gestures from pulling
    the entire shell beyond its edges. Preserve native titlebar dragging.
    The document title is a portal into the editor scroller, outside its
    editable content. Reserve its height in the measured top padding.
    Returning to the first line must never resize the scrollbar track.
  - `TranslationProgress.tsx` shows progress outside the blurred shell.
    The completed translation appears from top to bottom at the current
    reading position. Escape cancels. 边译边读 opts into inline progress
    and live partial text for the current run. Keep the progress layer
    subordinate to close, conflict, recovery and settings dialogs.
  - Panel display widths are clamped to preserve a **320 px editor minimum**.
    Narrow windows reclaim the outline first and then the explorer. Runtime
    auto-hiding does not overwrite persisted collapse preferences, and restores
    use 32 px hysteresis on the window-resize path.
  - `nativeE2e.ts` is dynamically imported only in Vite `native-e2e` mode;
    normal builds tree-shake it. `updates.ts` disables update checks in dev,
    E2E, plain browsers, and native-test mode. On macOS, accepting an offer
    passes its updater resource ID to `local_update.rs`. Only unmarked
    public builds continue to the stock installer after this check.
- **`src/assistant/`**
  - The activity rail and Cmd/Ctrl+K open a lazy side chat, including a
    text-only conversation on the welcome screen. The outline button at
    the top returns to the tree. Both panes share the layout guard and
    retain their widths independently. When the assistant loads slowly,
    newer pointer or keyboard input cancels the pending autofocus.
  - The agent picker lives in 设置 → 侧边聊天. All six choices remain
    visible without account checks. Keep provider names in settings.
    The chat shows the model and its supported controls.
    Store the provider, width and per-provider model
    and effort IDs in session preferences. Fast is opt-in and memory-only.
    Reset it on provider or model changes and on loss of capability.
  - `ModelPicker.tsx` combines the name and level in one button. Keep
    `EffortSlider.tsx` on a native range with discrete CLI IDs and a
    continuous white thumb during pointer drags. Use lowercase English effort
    labels and preserve CLI IDs. Keep the star layers drifting at steady
    brightness, respecting reduced motion. Only Codex models advertising
    Fast have a bolt in the picker. The launcher shows a solid bolt only
    when enabled. Keep both glyphs free of circular backgrounds.
    `ModelMenu.tsx` places the model list outside the clipped pane.
    Escape closes the list before the card. Fixed-budget models go
    directly to the list.
  - `useModels.ts` queries the selected CLI when chat is visible and
    caches catalogs in memory. Avoid running CLIs on app launch or inside
    settings. Keep metadata requests separate from message turns. Recheck
    dynamic levels on model changes and ignore stale responses.
  - `Composer.tsx` collapses to a single row when idle. The slash menu
    requests local metadata only when opened. `SkillField.tsx` treats
    confirmed skills as atomic inline chips. Literal slash text never
    selects a skill. Preserve plain draft text when switching agents and
    clear incompatible skill IDs. The same explicit IDs apply to all
    reference follow-ups in that turn only. Keep the draft label centered.
    Reveal its remove action over the softened right edge on hover or focus.
  - `referenceIndex.ts` caches Markdown paths from the currently opened
    folder while chat is visible. Only indexed workspace entries may appear
    in `@`. Neither matching nor attaching reads a body. `ReferencePreview.tsx`
    supports explicit local previews and excerpt selection.
  - `referenceTurn.ts` sends relative paths first. Resolve only validated IDs
    from that message. Each follow-up must add a new page from a requested
    file or selected excerpt. No model-supplied path ever reaches I/O.
    Keep absolute paths, raw attachments and control messages out of history.
    Workspace changes clear drafts' references and cancel dependent runs.
  - `useConversations.ts` scopes bounded history and cancellation to the
    document tab and provider. `content.ts` checks each prompt against
    the native 768 KiB UTF-8 limit. No stale, partial or
    read-only output may become a write. Apply reviewed changes in one
    undoable transaction through the existing editor.
  - `reply.ts` defines the common automatic proposal protocol. Only a
    complete replacement or insertion can open review. The editor owns
    the target, and the user must approve it. Keep ordinary Markdown replies
    and manual preview actions independent of a composer mode.
  - `ContextMeter.tsx` shows the current or last reported context for the
    active document, conversation, provider and model. New requests replace
    the previous sample, including reference follow-ups. Never derive a
    percentage from account totals, the prompt byte limit or an assumed
    model size. Missing capacity uses a dashed ring. Keep the dark tooltip
    over the text field inside the composer. Show used and remaining shares
    with compact counts and keep exact counts in the accessible name.
  - `Answer.tsx` keeps only the question in the user bubble. A short quote
    of the selection at send time and any reference names share a plain
    caption below it. Read only bounded edges for the live scope preview.
    Keep scope controls in the composer and model names in the picker and
    recent chats. One light gray English waiting indicator varies its wording between
    turns and after two shimmer passes. Keep its accessible name stable
    and its text still under reduced motion. Hide reasoning, operations
    and read counts.
  - `AnswerMarkdown.tsx` renders inert Markdown via Lezer, the safe inline
    renderer and KaTeX. Never insert raw HTML or fetch model-supplied URLs.
    `AnswerTable.tsx` shares the editor's table styles and horizontal
    slider. Only chat opts into mouse panning over cell text.
- **`src/document/`**
  - `DocumentPort.ts` defines document, workspace, search, translation,
    credential, watch, draft, session, and close-event operations.
  - `documentReducer.ts` is the pure source of truth for tabs, pending writes,
    path/version identity, save results, conflicts, and restored documents.
  - `tauriDocumentPort.ts` implements the native port, session/window geometry
    persistence, and legacy translation-key migration. A failed migration keeps
    the old plaintext session fields and retries on later writes/launches so an
    upgrade cannot silently lose a key.
  - `memoryDocumentPort.ts` implements the same contract for unit tests, dev
    demos, production perf fixtures, and Playwright.
  - `saveFlow.ts` takes a per-tab lock before its first await and releases it in
    `finally`. It passes the reducer's frozen `PendingWriteRequest` to `write`
    unchanged and distinguishes saved, skipped, cancelled, blocked, stale,
    target-conflict, write-conflict, and failed outcomes. Ordinary Save is
    blocked while a translation is visible; Save As and close intentionally
    bypass that guard.
  - `externalChanges.ts` decides how normalized disk events affect clean,
    dirty, missing, moved, and saving tabs. Guarded reads re-check lifecycle,
    normalized path, and expected version before committing, so stale reads
    cannot overwrite a newer Save As, rename, save, or close.
- **`src/editor/`**
  - `MarkdownEditor.tsx` owns one CodeMirror `EditorView` per mounted document.
    `viewMode.ts` defines `editing` (live preview, selection can reveal source)
    and `reading` (read-only, fully rendered); there is no separate source mode.
  - Extensions cover live preview, GFM tables, math, images, image paste/drop,
    frontmatter, highlight markers, outline extraction/navigation, localized
    find/replace, and syntax-tree-gated fenced-code typing assists.
    Fenced-code language labels sit at the top right in rendered views.
  - Keep preview work bounded to visible ranges and selection endpoints
    (`previewRanges.ts`). The full selection still determines source reveal.
    Text emitted to the controller reuses immutable CodeMirror branches and
    must always equal the current document's `toString()`.
  - Rendered tables support native cell editing/clipboard/history behavior.
    Use one neutral inset glow for the focused cell. Forced colors use
    a single system outline.
    Keep table surfaces transparent, with horizontal rules between rows.
    `tableHorizontalScroll.ts` owns overflow measurement, proportional
    thumb sizing and the accessible slider synchronized with scrolling.
    `tableInline.ts` uses the Markdown grammar for formatted cells and
    creates text nodes and known spans only. Focus returns to raw cell text.
  - `mathRender.ts` loads `katexRenderer.ts`, its stylesheet, and mhchem on
    first use. Keep `trust: false`, a safe text fallback, and detached-widget
    checks. Display delimiters, raw math environments, and TeX comment rules
    are shared in `mathSyntax.ts`. Only a closed fence marked `math` is
    typeset. Ordinary code fences stay code.
  - Large documents enter light mode when they exceed **2 MiB UTF-8 or 50,000
    lines**. Light mode never alters text; it pauses nonessential widgets and
    limits rendered tables to 1,000 cells per table.
  - In light mode, core Markdown syntax starts at **8 MiB UTF-16 code units**
    and exits at **7.5 MiB or below**. Core retains frontmatter and base
    Markdown needed by the outline, but drops GFM, highlight, math, and nested
    code-language grammars. Consequently it produces no GFM table widgets.
    `继续完整渲染` is a tab-scoped override back to full rendering.
  - Syntax switches use a CodeMirror `Compartment`, not a replacement
    `EditorView`, preserving selection and undo history. Core incremental
    parsing skips mixed HTML work only when the document contains no `<`.
    The outline publisher pauses while the panel is hidden and refreshes
    after edits or `transaction.reconfigured` when visible again. On large
    files it may publish a navigable prefix before the complete outline.
    Only a complete publication may prune collapse preferences.
  - `editorSync.ts` holds controlled text synchronization and the IME guard.
    Translation paints preserve the top logical line where possible. Keep
    the original EditorState for restoring selection and history on return.
  - Never synchronously dispatch editor transactions during IME composition.
    Live-preview/math decorations and grammar reconfiguration freeze until
    `compositionend` (with the implemented fallback). The WebKitGTK selection
    patch and `imeCaret.ts` are load-bearing; do not remove them casually.
- **`src/recovery/`**
  - Draft IDs are `draft-<launch namespace>-<tab id>` so a new launch cannot
    overwrite an older session's draft. Legacy `draft-document-N` IDs remain
    readable and are migrated safely.
  - `draftScheduler.ts` writes dirty snapshots after 2 seconds idle, forces a
    write after 5 seconds of continuous pending changes, tracks confirmed and
    in-flight writes, and flushes on close.
  - `restoreDraft.ts` performs read → lifecycle/id checks → adopt → owner-ready
    → owner-write → leftover-discard. It never rejects and never discards the
    only durable copy after a failed owner write.
- **`src/workspace/`**
  - `treeReducer.ts` and `FileSidebar.tsx` implement lazy, persistent explorer
    state. Only directories and `.md`/`.markdown` files appear. Keyboard focus
    and the open-document selection are separate state.
    The list scrolls below fixed headings. Its initial 12 px inset grows
    by 16 px per level, capped to keep names and inline fields usable.
  - Rename/create/trash operations belong to the shared context menu. The
    backend enforces canonical workspace-root boundaries.
- **`src/translate/`**
  - `segments.ts` losslessly splits translatable paragraphs from frontmatter,
    fenced code, display math, HTML comments, and blank separators. Long
    segments are subdivided into chunks of at most 600 characters, preferring
    line and sentence boundaries and never cutting a placeholder token.
  - `placeholders.ts` replaces inline code/math with `⟪n⟫` tokens and validates
    exact restoration. Invalid or invented tokens trigger an unprotected
    fallback rather than leaking placeholders into the document.
  - `languageGuess.ts` conservatively skips chunks already in the target
    language or without translatable letters.
  - `translate.ts` packs pending units into batches of at most 8 units or 4,000
    characters, with configurable concurrency (1–32, default 10). Scheduling is
    viewport-first using character offsets in the latest displayed partial, and
    re-prioritizes on scrolling. Interactive runs reuse identical original
    units across batches. They may send one visible unit separately for a
    faster initial reply, within the configured concurrency limit.
  - Aborts propagate through frontend retry sleeps and a backend `runId`
    cancellation registry. Editing, changing settings, closing a tab, replacing
    a run, or a fatal error aborts obsolete work; stale completions cannot
    update state. Interactive runs publish counts at most once per animation
    frame. Only assemble intermediate text when live reading needs it.
    The optional single-request SSE preview is plain progress text only.
  - Transient failures use bounded backoff. HTTP 429 responses share an AIMD
    governor that lowers effective concurrency and cools down all workers;
    successes gradually restore it. Auth/configuration 4xx failures are not
    blindly retried. Timeout, truncation, repetition, and decode failures can
    bisect a multi-unit batch instead of failing the whole document.
  - Translation view state is per tab and bound to the exact source text and
    settings signature. A visible translation is read-only and is not the saved
    document. A completed translation can also be displayed in a presentation.
    `alignment.ts` records segment offsets for switching languages without
    starting a provider request.
  - `types.ts` stores no API key. `translationKeySlot` is computed from the
    matched provider preset or `custom`, so it cannot become stale. `presets.ts`
    contains the currently verified GLM, Tencent Hunyuan, and DeepSeek presets.
- **`src/present/`**
  - The lazy `PresentationOverlay.tsx` switches between continuous focused
    reading and step-by-step talks. Launch offsets are bound to a tab and
    source revision. `useStageFullscreen.ts` restores the prior fullscreen
    state. Fullscreen geometry is excluded from normal session writes.
  - `deck.ts` uses the Markdown tree to prioritize explicit horizontal
    dash rules over level-one and level-two headings. It keeps code, math
    and tables intact, steps through lists, and removes private comments
    before rendering. `deck.worker.ts` handles longer documents.
  - `useStageNavigation.ts` retains a logical step across repacking, with
    a CodeMirror scroll snapshot for a return to the same reading position.
    `StagePreview.tsx` shares read-only preview extensions, image resolution
    and the bounded 4 ms retry for interrupted visible parses.
  - The audience window renders only the revealed frame, magnified content
    and temporary drawing layer. It never starts the application controller.
    Keep speaker notes, future steps and translation credentials off this channel.
- **`src/theme/`**
  - `tokens.css`, `app.css`, and component stylesheets own the token-driven
    visual system. Prefer tokens over introducing disconnected colors and
    dimensions.
  - `useTheme.ts` resolves light/dark/system preferences and synchronizes the
    native window background. The default dark canvas `#141518` is deliberately
    plain hex because the Rust background parser accepts that form.
  - `accent.ts` validates the optional session `accentColor` as an opaque
    `#RRGGBB` value. The root derives accessible controls and panel tints for
    the resolved theme. Missing or invalid values use neutral CSS defaults.
    Keep the canvas, code colors and violet effort track independent.
  - `preferences.ts` validates persisted preferences and clamps live edits.
    Reading width can scale automatically or be pinned through settings/drag
    handles (400–1600 px); double-clicking a handle restores automatic sizing.
- **`src/motion/`**
  - `motionConfig.ts` owns timing/easing tokens and target caps;
    `motionRuntime.ts` and `editorMotion.ts` implement GSAP interactions.
  - Honor `prefers-reduced-motion`. Sidebar/outline expansion uses the shared
    CSS width/opacity transition rather than per-row intro timelines. Editor
    content motion is disabled in light performance mode and target counts are
    capped (`MAX_EDITOR_MOTION_TARGETS`, `MAX_LIST_MOTION_TARGETS`).
- **`src/conflict/`** contains the external-change dialog and its load-disk,
  keep-current, and save-as choices.
- **`src/perf/main.tsx`** is loaded only by `perf.html`. It injects the demo
  memory port through `createApp(..., { browserShell: true })` under production
  React. It is not part of the normal application bundle.

### Rust backend modules

- `src-tauri/src/lib.rs`: Tauri builder, plugins, command registration, state,
  open/drop events, native menus/window setup, and platform gates.
- `document_io.rs`: UTF-8 validation, BOM/newline preservation, opaque content
  plus file-identity versions, checked writes, and atomic sibling-temp-file
  replacement with flush/fsync/rename discipline.
- `document_commands.rs`: Tauri commands for open/save, images, scopes,
  workspaces, watches, recovery, and document renaming.
- `workspace.rs`: canonical path checks, lazy directory listing, Markdown-only
  mutations, and bounded saved-content search. Search returns at most 200
  matches, skips hidden/escaping entries, and avoids symlink loops. On lines
  over 160 Unicode code points, each preview keeps the full match with up to
  8 characters before and 96 after. Keep `column` in source coordinates and
  use `previewColumn` for highlighting when the leading context is clipped.
  `workspace/search_index.rs` rechecks file access, identity and timestamps
  on lookup. Search data is memory-only, limited to 16 MiB of text, and
  cleared on workspace changes. `cancel_workspace_search` targets the
  pending search ID. Never skip root checks when reusing indexed content.
- `workspace/references.rs` lists visible relative Markdown names in one
  background walk. `list_reference_files` and `read_reference` recheck the
  open workspace anchor. The latter validates each component at read time.
  Exclude symlinks, hidden entries and traversal. The CLI keeps its
  temporary working directory and receives no general filesystem tools.
- `watch.rs`: reference-counted document/workspace watches and a 200 ms
  debounced, normalized changed/missing/moved event stream.
- `recovery.rs`: validated recovery-draft IDs and atomic draft storage.
- `asset_scope.rs`: reference-counted logical asset scopes mirrored into
  Tauri's additive-only runtime asset protocol scope.
- `open_events.rs`: argv, macOS open-url, Windows second-instance, and native
  drag/drop path normalization and partitioning.
- `menu.rs`: macOS native menu and frontend `menu-action` events.
- `fonts.rs`: Core Text font enumeration on macOS and registry enumeration on
  Windows; these webviews do not provide `queryLocalFonts`.
- `window_background.rs`: macOS NSWindow/WKWebView and Windows window background
  synchronization to avoid white resize flashes.
- `assistant/` runs allowlisted local CLIs through the main-window
  `assistant_models`, `run_assistant` and `cancel_assistant` commands.
  `assistant_skills` lists metadata from fixed per-agent and global
  user directories without launching a CLI. `skills.rs` revalidates opaque
  IDs on send. Only selected SKILL.md text joins the bounded prompt.
  Never use a webview-provided path or execute a skill's scripts.
  Codex uses App Server,
  Claude Code uses print mode, and Antigravity, Kimi Code, Gemini CLI and
  OpenCode use ACP. Keep arguments and fresh temporary working directories
  native-owned. Accept validated model and effort identifiers and an optional
  Codex-only Fast boolean. Rust owns the service tier mapping. Send message
  text over stdin. The Tauri channel carries visible text or sanitized
  context counts from `assistant/usage.rs`. The validated reply also carries
  the final sample to handle late channel delivery. Project only model
  labels, IDs, effort choices and Fast support from model discovery.
  Filter Codex commentary before emitting text. Only identified answer
  items may stream immediately. Hold unclassified deltas for completion.
  The sole exception to the 1 MiB inbound frame limit is discarding
  verified Codex echoes of the exact submitted text. Count them against
  the 16 MiB total. Keep context errors distinct from response truncation.
  See [the assistant contract](docs/assistant.md).
- `presentation.rs` creates one fixed local audience webview, prefers an
  extended monitor, restricts window commands and cleans up on main exit.
- `linux_env.rs`: pre-GTK Wayland and DMA-BUF environment policy.
- `local_update.rs`: personal macOS builds stage the release verified by
  Tauri, re-sign with the installed app's verified identity, and atomically
  swap bundles. Errors must leave the installed app untouched. Never accept
  an archive, path, signing identity, or update URL from the webview.
- `perf_mark.rs`: opt-in packaged-app editor-ready startup instrumentation.
- `native_e2e.rs`: feature-gated native-test context/marker/report commands.
- `api_keys.rs`: slot-addressed OS credential storage, a guarded file fallback,
  and an in-memory key cache. Secrets are excluded from errors/logs/debug output.
- `translate.rs`: OpenAI-compatible model listing and chat completions,
  cancellation, streaming/JSON response handling, batching, retries, and disk
  cache. Important current behavior:
  - Requests use `stream: true`, parse SSE, and accept a buffered JSON response
    when the provider does not return an event stream. Explicit request/read/
    connect timeouts, bounded response sizes, and empty-output, truncation, and
    repetition-loop guards prevent stalled or runaway responses from poisoning
    a run/cache.
  - The optional `onPreview` Tauri channel carries only a bounded excerpt
    of `delta.content` from a single segment. Do not expose reasoning,
    credentials or raw provider events. Only a completed and validated
    response may be cached or applied to the document view.
  - Batch segments use `<<<SEG n>>>` delimiters, separate from inline `⟪n⟫`
    placeholders. Marker parsing is strict and tolerates known model wrappers;
    invalid batches fall back to bounded concurrent per-segment requests.
  - Non-reasoning requests pin `temperature: 0`; OpenAI reasoning models omit
    it. Provider-specific reasoning overrides disable or reduce reasoning where
    supported. The backend also honors one small integer 429 `Retry-After`
    wait, while the frontend owns the broader adaptive retry policy.
  - HTTPS is required for remote endpoints. Plain HTTP and keyless operation
    are allowed only for loopback hosts such as local Ollama/LM Studio servers.
    A fully cached request does not require a key.
  - Disk cache keys include endpoint, model, target language, and segment text.
    Identical uncached segments are deduplicated. Entries are sha256-named JSON
    files, pruned to 5,000 entries, and written by sibling temp file plus atomic
    rename. Cache entries are disposable: unlike documents/drafts, individual
    cache writes deliberately do not pay per-segment `fsync`; cache failures
    are non-fatal.

## Port selection and non-production runtime modes

`src/app/App.tsx` is the only place that chooses the product shell's port:

- **Production/native:** always `TauriDocumentPort`. Production builds do not
  define `VITE_E2E`, and `import.meta.env.DEV` is false.
- **Development demo:** a `demo` query parameter (normally `?demo=1`) in a DEV
  build selects `createDemoPort`. Optional parameters include
  `fixture=<basename>`, `workspace=1`, and `theme=light|dark|system`.
- **Browser E2E:** a DEV build, `VITE_E2E=1`, and a `window.__E2E_FIXTURE__` JSON
  object are required. `src/app/e2e.ts` creates the memory port and exposes it as
  `window.__E2E_PORT__` for fixture events and write inspection.
- **Production browser perf:** `perf.html` directly calls `createDemoPort` and
  `createApp` through `src/perf/main.tsx`, built only into `dist-perf/`.

The normal `index.html`/`dist/` build must never emit `dist/perf.html` or expose
the demo/E2E memory-port path. Update checks similarly short-circuit to
`unsupported` outside a supported production Tauri runtime.

## Setup, development, and build commands

Install dependencies (this also applies the CodeMirror patch):

```sh
npm ci
```

Run development modes:

```sh
npm run dev              # Vite frontend on http://localhost:1420
npm run tauri dev        # Build/run the native development app
```

Build the frontend:

```sh
npm run build            # tsc -b && vite build → dist/
```

Build desktop bundles:

```sh
npm run tauri build -- --bundles app         # macOS .app
npm run tauri build -- --bundles app,dmg     # macOS .app + DMG
npm run tauri build -- --bundles nsis        # Windows NSIS installer
NO_STRIP=1 npm run tauri build -- --bundles appimage  # Linux AppImage
```

For personal macOS builds, `npm run build:mac:local` uses the dedicated
`Opus Local Development` identity in Keychain, seals its public fingerprint
in `OpusLocalSigningIdentity` for future in-app updates and verifies the app
under `src-tauri/target/local-macos/release/bundle/macos/`. Keep the marker
out of public builds. See `docs/releasing.md` and `docs/testing.md`.

Release outputs live under `src-tauri/target/release/bundle/`. `NO_STRIP=1` avoids the
old linuxdeploy `strip` binary failing on newer RELR-enabled distro libraries.
Linux builds need the WebKitGTK/GTK development packages; CI installs
`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`, and `patchelf` on
Ubuntu.

Run the standard local gate:

```sh
npm run check
```

This runs Vitest, Node script tests, TypeScript/Vite build, default Cargo tests,
and the `native-e2e` Rust unit tests. It does **not** include fmt, clippy,
Playwright, native-process E2E, or performance measurements; run those separately
when relevant.

## Code style and development conventions

- Use **two-space indentation** for TypeScript, TSX, CSS, JSON, and Markdown.
- Keep TypeScript strict and prefer small, typed modules. Match the surrounding
  module's import, quote, and formatting style; there is no standalone frontend
  lint/format script.
- React components use `PascalCase`, hooks use `useCamelCase`, and other
  frontend symbols use `camelCase`.
- Rust follows `rustfmt`; modules/functions use `snake_case`, types use
  `PascalCase`. Run clippy with warnings denied for both feature sets.
- Keep user-facing copy in `zh-CN`; keep code, comments, and development docs in
  English unless editing an established localized string.
- Keep filesystem and persistence access behind `DocumentPort`. Preserve its
  error codes, version checks, path normalization, and lifecycle guards.
- Preserve UTF-8 BOMs, LF/CRLF style, compare-and-swap save behavior, atomic
  writes, and recovery guarantees. Never let a rendering/performance mode or a
  stale async completion silently rewrite document text.
- Keep save/recovery/external-change policy in the extracted pure modules where
  possible; the controller is the React adapter, not a replacement source of
  truth.
- Do not dispatch CodeMirror transactions synchronously during composition.
- Animations must respect reduced motion and the configured target caps. Avoid
  transforms that disturb CodeMirror's editing DOM, selection, or focus.
- Use focused Conventional Commits, including `feat:`, `fix:`, `test:`, `docs:`,
  `perf:`, `ci:`, and `release:`.
- When changing commands, architecture, platform behavior, or security contracts,
  update this file and the relevant documents under `docs/` in the same change.

## Testing instructions and strategy

### Automated commands

```sh
npm test                 # Vitest unit/component tests in jsdom
npm run test:watch       # Vitest watch mode
npm run test:node        # node --test script-harness suites
npm run test:e2e         # Playwright browser-shell suite on port 1421
npm run test:native -- --build                  # native smoke scenario
npm run test:native -- --build --scenario all   # all six native scenarios
npm run check            # standard combined local gate

cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --features native-e2e --lib native_e2e
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --features native-e2e -- -D warnings
```

Useful focused forms:

```sh
npx vitest run src/editor/performanceMode.test.ts
npx vitest run src/app/useAppController.test.tsx
npx playwright test tests/e2e/notepad.spec.ts
cargo test --manifest-path src-tauri/Cargo.toml --test document_io
```

Vitest transpiles tests but is not a substitute for TypeScript checking. After
changing tests under `src`, run `npx tsc -b` or `npm run build` as well.

### Test layers

- **Frontend unit/component tests:** colocated as `*.test.ts` and
  `*.test.tsx`; configured with jsdom, globals, `vitest.setup.ts`, and restored
  mocks. `tests/e2e/**`, `.worktrees/**`, and `.tower/**` are excluded.
  Extracted save, external-change, draft, translation, presentation, reducer,
  and layout modules have standalone suites; shell/controller suites protect
  integration behavior. Editor tests cover grammar thresholds, selection/undo
  preservation, table behavior, IME freezing, and outline reconfiguration.
- **Node script tests:** `scripts/*.node-test.mjs`, run explicitly by
  `npm run test:node`. They cover performance fixture/report/provenance/process
  helpers and native orchestration, isolation, marker, and cleanup helpers.
- **Rust tests:** backend unit tests plus integration suites in
  `src-tauri/tests/` for document I/O and commands, workspace operations, asset
  scopes, recovery, open events, clipboard images, renaming, and translation.
  The `native-e2e` feature adds configuration, identifier, and atomic report/
  marker tests.
- **Browser E2E:** specs currently cover notepad/document workflows, editor
  width/layout, editor decorations, settings layout, sidebar motion, table
  clipboard, titlebar alignment, assistant, translation and workspace search.
  Playwright starts a dedicated Vite server on 1421 with `VITE_E2E=1`;
  `reuseExistingServer` is false so the environment is guaranteed. Tests drive
  real React/CodeMirror DOM interactions but use the memory port, so this suite
  does not verify Rust, native dialogs, OS associations, or real filesystem
  events.
- **Native E2E:** `scripts/native-e2e.mjs`, `src/app/nativeE2e.ts`, and
  `src-tauri/src/native_e2e.rs` drive a real Tauri process and backend. The six
  scenarios verify argv open, BOM/CRLF-safe editing/saving, clean reload/dirty
  conflict, recovery after SIGKILL, synchronized presentation windows and
  fixture CLI model selection, effort, review and undo.
  Marker files synchronize phases.
- **Manual acceptance:** `docs/testing.md` contains macOS and Windows
  checklists. Native file/folder panels, Finder/Explorer associations and drops,
  Chinese IME, signed installer/Gatekeeper/SmartScreen behavior, table/IME edge
  cases, appearance, and other real-desktop behavior still require manual
  verification where the automated suites do not cover them.

### Native E2E isolation and options

The native test build combines the Cargo `native-e2e` feature with
`src-tauri/tauri.native-e2e.conf.json`, producing product `Opus Native E2E` and
identifier `com.xiongweini.markdown-edit.native-e2e`. Normal builds never
register its commands. The Rust side rejects the production identifier and any
identifier without the `.native-e2e` suffix.

Scenario and output paths come only from `OPUS_NATIVE_E2E_SCENARIO`,
`OPUS_NATIVE_E2E_MARKER`, and `OPUS_NATIVE_E2E_REPORT` in the process
environment; the webview cannot choose arbitrary output paths. Reports are
size-limited, server-stamped, and atomically replaced. macOS/Linux runs isolate
HOME/XDG/temp data. On Windows the shell known-folder API ignores APPDATA
overrides, so isolation is the dedicated identifier under the real user app-data
root; Windows native runs must not run concurrently.

Useful options include `--scenario smoke|edit-save|external-change|recovery|presentation|assistant|all`,
`--release`, `--app <path>` to reuse a binary, and `--keep-data` for debugging.
A display session is required. Diagnostics go to
`test-results/native-e2e/run-<timestamp>/`. Consult `docs/testing.md` and actual
run history for platform status; compilation or browser tests must never be
reported as a native-platform pass.

### Performance tests

```sh
npm run perf:fixtures    # deterministic generated Markdown fixtures (gitignored)
npm run perf:build       # production perf entry → dist-perf/
npm run perf:serve       # strict preview on 127.0.0.1:1422
npm run perf             # fixtures + build + preview + budgets + report
npm run perf:startup     # packaged-app hot-start samples only
node scripts/measure-editor.mjs --browser dev   # diagnostic dev-browser report
```

`npm run perf` measures the separate production React bundle in headless
Chromium, then attempts packaged-app startup measurements. Browser results are
Chromium results, not WKWebView/WebView2 results. Pressure-fixture typing runs
under the core grammar. Packaged startup uses the opt-in editor-ready mark;
missing bundles, insufficient cold/Gatekeeper samples, or unavailable native
instrumentation must remain explicitly skipped/unverified, never fabricated.

`tests/perf/report.json` and `tests/perf/startup-samples.json` are committed,
human-auditable measurement records. The report is the authoritative record for
its own environment, samples, provenance, pass/skip status, and bundle hashes;
do not hand-edit it or copy its time-sensitive numbers into this guide. Only a
complete successful production run may replace it. Development diagnostics use
`tests/perf/report.dev.json` and do not replace release reports or startup
samples. Generated fixtures, dev reports, temp files, and `dist-perf/` are
ignored.

### CI

`.github/workflows/ci.yml` runs on pushes and pull requests:

- `check` on macOS: npm tests, Node script tests, frontend build, perf build,
  Rust fmt, both clippy feature sets, and both Cargo test sets.
- `e2e` on macOS: Chromium Playwright tests with failure traces uploaded.
- `check-linux` on Ubuntu: frontend build plus Linux Rust fmt/clippy/tests with
  WebKitGTK dependencies, covering Linux-only Rust branches.
- `check-windows` on Windows: frontend/unit/Node tests, frontend build, and
  Windows Rust fmt/clippy/tests, covering Windows-only branches.
- `native-e2e` on Ubuntu: all native scenarios under Xvfb, with diagnostics
  uploaded on failure.

No CI job replaces the platform-specific manual release checklists. Check the
actual workflow result before claiming a platform passed.

## Security and data-safety considerations

- **No App Sandbox:** `src-tauri/entitlements.plist` is intentionally empty and
  must not contain `com.apple.security.app-sandbox`.
  `scripts/verify-macos-bundle.sh` rejects a sandboxed release build.
- **CSP:** `tauri.conf.json` sets `default-src 'self'`; images additionally
  allow `asset:`, HTTP(S), and data URLs; inline styles are allowed; fonts allow
  data URLs. The asset protocol is enabled with an empty static scope.
- **Runtime asset scopes:** document scopes are non-recursive parent-directory
  grants and workspace scopes are recursive. Tauri's runtime grants are
  additive-only for the process lifetime; `AssetScopeRegistry` is the logical
  reference-counted record after tabs/workspaces close.
- **Path boundaries:** native document/workspace commands validate absolute
  paths where required and `.md`/`.markdown` extensions. Workspace mutations
  use relative paths anchored to a canonical opened root and reject traversal
  or symlink escapes. Search also skips hidden and escaping entries.
- **Atomic document saves:** checked writes preserve BOM/newline style and use
  a sibling temporary file, flush/fsync, an expected content/file identity
  version, and atomic rename. Do not replace this with an unchecked direct write.
- **Recovery:** drafts are JSON under the app data directory with validated IDs
  and atomic persistence. Namespaces and restore ordering protect the only copy
  of unsaved text. Window close waits for draft flushing but proceeds even if a
  flush fails, so the user is never trapped.
- **Assistant boundary.** Keep executable paths, arguments, command lines,
  native credentials, raw provider events and stderr away from the webview.
  Never grant tool access on the caller’s behalf. The assistant CLI owns
  its authentication and may save records outside the Opus session. Use
  only the fixture CLI in native E2E and leave live probes opt-in.
- **Translation secrets:** keys are addressed by provider slot and stored in
  macOS Keychain, Windows Credential Manager, or Linux Secret Service. The
  frontend never reads key material. If the system store is unreachable, a
  weakly protected `translation-keys.json` fallback is used (owner-only 0600 on
  Unix); `translationKeyProtection` reports this to the UI. A reachable store's
  operation failure is surfaced rather than silently downgraded.
- **Legacy key migration:** plaintext keys in an old session remain until every
  key has been stored successfully. Never simplify this into a load-and-drop
  migration.
- **Translation transport/cache:** remote plaintext HTTP is rejected. Loopback
  HTTP/keyless local providers are the explicit exception. Document content is
  sent to the configured provider; cache entries and API keys must not be
  committed. Do not log secrets or full sensitive provider payloads.
- **Native-test boundary:** test-only commands require the Cargo feature and
  dedicated identifier, take paths from the process environment, cap reports,
  and validate cleanup targets. Never enable the feature in a production build.
- **Updater signing:** the private minisign key (`~/.tauri/opus-updater.key`) is
  never committed. Back it up securely: losing it prevents existing installs
  from trusting future `latest.json` manifests signed by a replacement key.
- **Release signing:** unsigned/ad-hoc macOS releases are the default. If all
  required Developer ID credentials are configured, the workflow signs with the
  Hardened Runtime, notarizes, and staples; it still does not enable the App
  Sandbox. Windows CI installers are unsigned unless separate signing support is
  added.
- **Never commit:** credentials, `.env` files, private keys, signing
  certificates, personal documents, `node_modules`, `dist`, `dist-perf`, Rust
  build output, Playwright/native diagnostics, or generated large perf fixtures.

## Release and deployment

Opus is deployed as desktop installers/bundles, not as a hosted web application.
The complete procedure and recovery instructions are in `docs/releasing.md`.

### macOS release candidate gate

Run from a clean checkout on the Apple Silicon release machine:

```sh
npm ci
npm run check
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --features native-e2e -- -D warnings
npm run perf:build
npm run test:e2e
npm run test:native -- --build --scenario smoke
npm run tauri build -- --bundles app,dmg
./scripts/verify-macos-bundle.sh "src-tauri/target/release/bundle/macos/Opus.app"
npm run perf
```

Build and verify the app/DMG **before** `npm run perf` so packaged-app samples
and provenance refer to the release artifact. Run the manual macOS checklist as
well. Report anything not executed as unverified. For Windows, run the applicable
checks, build the NSIS installer, and complete the manual Windows checklist;
there is no macOS bundle-verification equivalent.

Unsigned macOS builds include a first-launch Gatekeeper bypass note in release
notes. Signed releases additionally require signature, notarization, stapling,
and Gatekeeper verification. Windows unsigned installer SmartScreen warnings
are expected unless a trusted code-signing certificate is configured.

### Tagged GitHub release

Pushing a `v*` tag runs `.github/workflows/release.yml` with five jobs:

1. `prepare-release` creates or reuses one draft release.
2. `release` (macOS), `release-linux`, and `release-windows` depend on that
   draft and build/upload in parallel through `tauri-action` with
   `releaseDraft: true`. macOS runs `npm run check` and builds `app,dmg`; Linux
   builds AppImage with `NO_STRIP=1`; Windows builds NSIS.
3. `publish-release` runs only after all three platform jobs succeed and marks
   the draft public.

`createUpdaterArtifacts` is enabled, so platform artifacts and signatures are
merged into `latest.json`. Keeping the release draft until every platform is
complete prevents the updater from seeing a partial release. On failure, fix
and rerun the workflow rather than blindly moving/re-pushing the tag; see the
recovery checklist in `docs/releasing.md`.

The app checks
`https://github.com/XwX5050/Opus/releases/latest/download/latest.json` silently
on startup and manually from Settings. `TAURI_SIGNING_PRIVATE_KEY` is required
for public releases. Apple signing/notarization secrets are all-or-none: all
five configured values produce a signed/notarized macOS build, none produces an
ad-hoc unsigned build with the install note, and a partial set fails before the
build.

## Useful references

- `README.md`: quick start, requirements, features, and basic build commands.
- `CHANGELOG.md`: release history and recent behavior changes.
- `docs/testing.md`: detailed automated/native/manual test procedures.
- `docs/releasing.md`: complete signing, updater, tag, and release-recovery guide.
- `docs/performance.md`: budgets, benchmark protocol, and measurement explanation.
- `docs/superpowers/`: design specifications and implementation plans.
- `scripts/native-e2e.mjs`: native scenario orchestration and `--help` options.
- `scripts/measure-editor.mjs` and `scripts/measure-startup.mjs`: performance
  harnesses and their provenance/report behavior.
- `tests/perf/report.json`: authoritative committed performance run record.
