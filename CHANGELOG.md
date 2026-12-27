# Changelog

All notable changes to Opus are documented in this file.

## [1.0.4] - 2026-12-27

### Changed

- Open **Ask Opus** from the activity rail, title bar, selection menu or
  Cmd/Ctrl+K. Choose your agent in **设置 → Ask Opus**. Existing conversations
  and model preferences carry over.
- Read Markdown as replies arrive. Completed code fences use the editor's
  syntax colors, and quotes and comments share its card styles. Scroll up
  to pause following an answer. When it finishes, reading starts at the top
  of that answer.
- Resize the chat sidebar more smoothly in long conversations with tables.
  Offscreen replies keep their space while visible content reflows.

### Fixed

- Show context usage when Kimi Code reports it just after the answer ends.
  Match Claude Code's window size when a gateway uses a unique model alias.
- Keep the last line visible as code highlighting and formulas load.
  Preserve quoted line breaks and remove stray quote markers.

## [1.0.3] - 2026-12-27

### Added

- Continue a conversation across notes and restarts with any of the six
  assistants. Each assistant has its own recent chats. Choose **新对话**
  to start fresh. Completed chats are stored locally and may include text
  from your notes. See [data boundaries](docs/assistant.md#data-boundaries).
- Switch or create files from the left rail. The sidebar groups files,
  full-text search and bookmarks. Bookmark notes, folders, searches and
  selected passages, then return to the matching text after edits.
- Right-click a selection to translate only that passage in a floating
  window. Copy the result or dismiss it without changing the note.
- Filter the outline, follow the current section or browse independently.
  Reading, translation and presentation controls remain available with
  the right sidebar closed.

### Changed

- Focused reading makes the current paragraph stand out more clearly.
  Turn off **减淡其他段落** to see the entire text at normal contrast.
- Keep the macOS sidebar switch in place and align welcome shortcuts with
  recent paths. Menus and dialogs share an acrylic finish. Code, comment
  and quote blocks use rounded cards.

### Fixed

- Preserve Markdown headings, emphasis, table layout and link destinations
  during translation, including when a provider changes punctuation.
- Avoid recalculating styles across large tables while dragging the reading
  column. Preserve native text selections in read-only table cells.

## [1.0.2] - 2026-12-24

### Added

- Type `/` in side chat to find local skills for the selected agent and
  shared skills. Combine several in a message. Hover or focus a chip to
  reveal its remove button. Selected SKILL.md guidance is included when
  sending that message. Opus does not run skill scripts.
- Ask for a rewrite or insertion directly. Review the result against the
  original text before applying it. Ordinary replies still support manual
  previews, and each accepted change can be undone in one step.
- Drag a wide table in a chat reply left or right. Hold Option or Alt to
  select text. Hold Shift while dragging the scrollbar for finer control.

### Changed

- Document tabs keep a fixed width. Long names show both ends, with the
  full name available on hover.
- Tables in notes and chat use light horizontal separators. The scroll
  thumb reflects how much of the table is visible.
- The floating chat composer folds into one row when idle. Reopening a
  draft preserves skill chips and references. Motion respects the system
  setting for reduced motion.
- Code block language labels are larger and sit in the upper right in
  the editor, presentations and chat.

### Fixed

- Keep the active tab in view as the editor narrows. Reserve space for
  the new-document button when restoring the last tab.
- Keep wide tables inside the editor and preserve the pointer position
  when grabbing the scroll thumb near either end.
- Keep the latest reply visible as the composer expands without moving
  readers who have scrolled up.

## [1.0.1] - 2026-12-21

### Added

- Hover over the ring beside Send to see how much of the model's context
  window is used and how much remains. The tooltip shows the counts the
  assistant reports and omits percentages when capacity is unknown.
- Enable Fast with the lightning bolt on supported Codex models. The
  shortcut appears beside the model name while Fast is on. Switching
  models or assistants resets it.
- Preview an attached note, search inside it and select a passage to share.

### Changed

- Search the open folder's Markdown files faster with `@`. Opus sends
  relative paths first. The assistant can request individual attachments
  or pages as needed, including across multiple requests.
- See the opening and closing words of a selection before sending and
  below the question afterwards. Replies start directly with the answer.
- Aligned the chat controls, added a subtle waiting indicator and animated
  the reasoning slider. Both animations respect reduced motion.

### Fixed

- Kept the first line in place when scrolling back to the document title.
- Replaced the two outlines on focused table cells with one gray highlight.
- Kept editor focus when a selection changes while side chat is loading.

## [1.0.0] - 2026-12-20

Opus 1.0 is the first stable release. Write, read, translate and present
the same Markdown file without importing it or converting it to slides.
Existing notes stay in place. The writing assistant is optional.

### Added

- Open focused reading at the current passage with Cmd/Ctrl+Shift+E.
  Use Cmd/Ctrl+Shift+Enter to present, or present only selected text.
  Switch between reading and presenting with M without losing your place.
- Reveal lists one step at a time, search the outline, zoom in on tables,
  formulas, images and code, and highlight a line of code. Use a laser
  pointer or pen while speaking. Share the audience window to keep speaker
  notes and unrevealed steps off the shared screen.
- Reuse a completed translation in both views. Switch languages with V
  or compare the current passage with B.
- Choose an accent under 设置 → 外观 → 主题色 with a preset, the system color
  picker or a hex value. Controls adapt to light and dark backgrounds.
  The default palette is neutral. The reasoning slider keeps its violet
  track and plain white thumb.
- Open side chat from the left rail or Cmd/Ctrl+K. Choose Codex, Claude Code,
  Antigravity, Kimi Code, Gemini CLI or OpenCode in 设置 → 侧边聊天.
  Pick a model and adjust supported reasoning levels with the slider.
- Ask about an unsaved selection or the current note, reference other
  Markdown files with @, and review the original and revised text together.
  An accepted edit takes one undo step. If the document changed since the
  request, Opus prevents a stale replacement.

### Fixed

- Kept dragged selections visible in quotes and code comments, including
  lines with hidden Markdown delimiters.
- Resumed parsing interrupted presentation code blocks so syntax styling
  appears on first display.
- Kept the active reading paragraph in sync when a window resize and
  trackpad scroll overlap.
- Kept the editor, tabs and side panels aligned while resizing with reduced
  motion enabled.

## [0.2.91] - 2026-12-19

### Added

- Translation progress now appears over a blurred workspace. The result
  reveals from top to bottom at the current reading position. Choose
  边译边读 to read completed paragraphs while translation continues.
- Personal macOS builds can retain their local signing identity across
  verified in-app updates.

### Changed

- Widened the activity rail to 44 px, aligned the explorer and search
  headings, and kept navigation and outline selections neutral. Narrow
  outlines now keep all five controls accessible.
- Reduced work when opening large documents, typing, selecting long ranges
  and switching tabs. The outline can show its first headings while the
  remaining sections are being parsed. KaTeX loads on first use.
- Prioritized visible text for translation, reused repeated paragraphs and
  deferred assembling intermediate text until live reading needs it.
  Compatible streaming providers can preview the first response.
- Reused workspace search data across queries and stopped superseded
  searches. Long matches now open at the corresponding source text.

### Fixed

- Stopped macOS trackpad overscroll from moving the entire interface and
  exposing dark edges. Tabs, tables and side panels still scroll independently.
- Corrected Markdown escapes, line breaks, code spans, headings and inline
  formatting in tables. Improved math delimiters, TeX comments, matrices,
  aligned equations and fenced math rendering.
- Restored the original selection and undo history after translation.
  Opening unrelated settings panels no longer triggers a translation
  credential check.
- Fixed creating a file in the last folder of the tree, returning to a
  collapsed search and restoring keyboard focus after dialogs.

## [0.2.9] - 2026-12-15

### Fixed

- Rendered inline (`$...$`, `\(...\)`) and display (`$$...$$`) LaTeX formulas
  inside Markdown table headers and cells, respecting inline
  code/bold/highlight precedence, light performance mode, raw-source editing on
  focus, and clicking rendered formulas in reading mode.
- Fixed Chinese inline-math parsing by narrowing the currency-suffix guard to
  digits only (both in the editor and translation placeholders), preventing CJK
  text immediately following a formula from skipping rendering or pairing
  across adjacent formulas.
- Added support for standalone and inline `$$...$$`, `\(...\)`, `\[...\]`,
  multi-line blocks with content on opener/closer lines, paragraph-interrupting
  display math without blank lines (`endLeaf`), blockquote-nested display math
  (preserving `QuoteMark` nodes and bottom quote padding), and raw top-level
  display math environments (`align`, `equation`, `gather`, etc.) with bounded,
  fence-safe lookahead.
- Switched KaTeX rendering from `strict: "error"` to `strict: "ignore"`
  (keeping `throwOnError: true` and `trust: false`) so bare CJK text/subscripts
  and trailing `%` comments render cleanly; added bundled
  `katex/contrib/mhchem` (`\ce`, `\pu`), common LaTeX macros (`\mbox`,
  `\label`, `\mathbbm`, `\sp`, `\sb`), AMS/legacy display environment
  normalization (`multline`, `flalign`, `eqnarray`), horizontal overflow
  scrolling on wide block equations, and detailed KaTeX error tooltips.
- Updated highlight (`==...==`) and table cell scanning to skip inline code and
  inline math spans so `==$a == b$==` parses cleanly.

## [0.2.8] - 2026-11-27

### Fixed

- End-to-end translation cancellation (`cancel_translation` + `runId` registry)
  now aborts in-flight backend HTTP requests and retry backoffs immediately
  when cancelling, editing, switching settings, closing tabs, or hitting
  fatal errors.
- Switched translation completions to SSE streaming (with JSON fallback),
  explicit HTTP connect/read/request timeouts, and runaway repetition-loop,
  truncation (`finish_reason: "length"`), and empty-output guards so stalled
  or looping models never hang or poison the disk cache.
- Separated batch segment delimiters (`<<<SEG n>>>`) from inline code/math
  placeholders (`⟪n⟫`) and hardened marker parsing against outer code fences
  and wrapped markers.
- Failed fast on non-retryable 4xx/auth/config errors, added shared AIMD
  rate-limit cooldown on HTTP 429, and bisected oversized batches on timeouts
  or truncation instead of failing the whole document.
- Fixed currency/escaped `$` false positives in inline math placeholders,
  omitted `temperature: 0` for OpenAI reasoning models, supported keyless
  loopback endpoints (such as Ollama), locked the editor read-only from the
  start of translation, isolated viewport priority to the active tab, and
  cleared stale model lists when changing API endpoints.

### Changed

- Added an in-memory slot cache for translation API keys, moved disk cache
  reads and pruning off async workers via `spawn_blocking`, removed per-segment
  `fsync`, deduplicated repeated uncached segments, and parallelized batch
  fallback retries.
- Coalesced rapid partial translation updates per microtask and switched
  external editor value updates to minimal common-prefix/suffix diffs so
  CodeMirror updates incrementally without rebuilding the whole document.
- Added a dismiss button to the translation failure banner.

## [0.2.7] - 2026-11-27

### Added

- The reading column can be resized by dragging the hover-revealed vertical
  handles at its sides: dragging (or editing 内容宽度 in Settings) pins a
  fixed width, and double-clicking a handle restores automatic proportional
  scaling. The supported width range is now 400–1600 px.
- Settings gain a 3-card visual theme selector (浅色/深色/跟随系统).

### Changed

- The settings dialog is redesigned with a minimal top header, a borderless
  left navigation rail with pill tabs, a unified dialog surface, and soft
  10 px rounded-rectangle 36 px controls: compact centered numeric fields
  with adjacent units, soft-filled selects, and a full-width stacked API
  endpoint.
- The dark theme uses a recessed `#141518` canvas with lighter charcoal
  `#222328` side panels and header, while dialogs and popovers step above
  both; the native window background matches the new canvas on startup.
- Fenced and inline code sit on the new quiet `--surface-code` tone, one step
  above the canvas.
- The file tree and search results mark the selected row with a neutral
  `--surface-active` pill instead of an accent wash, the outline toolbar
  groups its toggles beside an icon-only 大纲 header button, and focus rings
  use a solid neutral slate.

## [0.2.6] - 2026-11-27

### Changed

- Localized the find/replace panel to Chinese and applied the shared
  token-driven surface and match colors to its fields, buttons, and close
  control.
- Narrow windows now clamp panel widths and auto-hide panels without
  overwriting saved layout preferences; the document title folds on scroll,
  and the outline follows the active heading, including when it sits inside a
  collapsed branch.
- The explorer marks the open document separately from keyboard focus, the
  quick switcher keeps global indices across its 更多… disclosure, and the
  welcome screen uses platform-specific wordmarks and shortcuts, file/folder
  tags, and aligned rows.
- Settings use 34 px capsule controls with explicit units, a stable top
  anchor, compact short sections, and neutral borders; confirmation and
  recovery dialogs group actions behind filled primary and outline danger
  buttons.
- Fenced and inline code sit on the quiet panel surface, heading markers hang
  out of flow, and presentation slides share the editor's code, inline-code,
  and frontmatter styling.

### Fixed

- Muted text, primary/danger fills, and focus rings meet contrast targets in
  both themes, and focus outlines no longer alter control shape.
- Fenced code blocks no longer stand out as card-like surfaces, and inline
  code uses a monospace surface instead of the previous italic serif
  treatment.
- The search view groups matches by file with consistent row geometry,
  highlighted hits, and accessible labels; settings no longer jump vertically
  between sections.
- A missing translation key is presented as a setup notice with a direct
  settings action instead of a generic failure alert.

## [0.2.5] - 2026-11-22

### Changed

- Refined workspace navigation with a Markdown-only explorer, quick file
  switching, dedicated full-text search, compact titlebar controls, and a
  dual-pane settings dialog with transparent controls and descriptive labels.
- Updated macOS and Windows application icons, with matching raster assets for
  every bundled size.

### Fixed

- Improved tab creation, sidebar toggling, titlebar alignment and window
  dragging, panel spacing, narrow-window settings layout, and sidebar corner
  continuity.

## [0.2.0] - 2026-11-22

Workspace navigation overhaul, with a more reliable document lifecycle and a
production-based performance and native-testing foundation.

### Added

- A VS Code-inspired workspace shell: a persistent activity rail, a collapsible
  Markdown-only file explorer with filtering, horizontal document tabs, and a
  welcome screen with launch actions and recent files/folders.
- A dedicated horizontal slider below overflowing Markdown tables, synchronized
  with native scrolling and operable by pointer and keyboard without changing
  the document source.
- A dedicated native E2E build and scenario runner that exercises the real Tauri
  backend for editing/saving, external changes, and crash recovery.
- Production-browser performance fixtures and reports alongside packaged-app
  startup measurements.

### Changed

- Save/save-as, external-change handling, recovery-draft scheduling, and draft
  restoration now have independent, testable state modules while preserving the
  existing controller API and document-loss safeguards.
- Extreme documents retain selection and undo history while switching to a core
  Markdown grammar with boundary hysteresis, reducing parser work during typing.
- Document actions live in the right outline toolbar; the unified titlebar keeps
  native window dragging available outside its controls.

### Fixed

- Left and right sidebars animate independently instead of replaying each
  other's entrance animation.
- Tabs, panel connectors, and collapsed-rail corners align without shadows or
  gaps, and the last-tab create control no longer moves unrelated tabs.
- Long table content remains reachable in both editing and reading modes.

## [0.1.17] - 2026-09-23

### Fixed

- Task-list checkboxes now show the checkmark as soon as a click completes,
  in sync with the checked task's strikethrough. The strikethrough appears
  immediately, and the checkbox's scale feedback finishes in 100 ms.

### Release

- Release jobs now upload into one draft created before the macOS, Linux, and
  Windows builds start. The draft is published only after all three finish,
  so the updater cannot see incomplete platform artifacts.
- The macOS release job no longer blocks on Apple credentials: with no
  Developer ID certificate configured it builds and publishes an unsigned
  (ad-hoc) app and appends a first-launch Gatekeeper-bypass install note to
  the release notes; a partially configured credential set still fails the
  job. With all credentials configured it signs and notarizes as before.

## [0.1.16] - 2026-09-12

Bug-fix release: the findings of the 0.1.15 bug and security audit, the
cross-platform defects found by the follow-up scans, and the sidebar
performance regression that pushed large-document input latency over its
budget. Translation API keys also move out of the session file into the OS
credential store.

### Fixed

- Recovery drafts: restoring a draft whose recorded id names no tab of the
  running session, or whose target tab is dirty, no longer deletes the only
  copy of the user's unsaved work — the draft stays on disk and listed, and
  the refusal surfaces as an alert. A restore that does merge into an open
  tab writes the recovered text to that tab's own draft before the leftover
  is discarded, covering the case where a new tab reuses the crashed tab's
  id and the write replaces the leftover draft in place.
- Emptied documents keep their draft: restoring a draft whose text is empty
  but whose saved version was not restores it dirty, so clearing a whole
  document still has close confirmation and recovery protection.
- Recovery dialog: an entry whose draft is already gone from disk is
  removed on click instead of failing on every attempt.
- Save As: saving onto a path another open tab owns no longer marks the
  source tab as an external disk conflict — nothing on disk changed, so no
  conflict dialog is raised.
- Save As aliases (Windows): `\\?\C:\docs\a.md` and `C:\docs\a.md` now
  resolve to the same file, so an extended-path spelling can no longer
  bypass the open-tab collision check.
- Recently closed: reopening a document reads it from disk again; a clean
  snapshot follows the disk's current content, a dirty snapshot keeps its
  local draft and only reports a conflict when the saved version moved, and
  a vanished file marks the tab missing.
- Stale reads: a disk reload that outlives a Save As, rename, or save on
  the same tab can no longer overwrite the tab's newer content.
- Rename: case-only renames work on case-insensitive filesystems (macOS,
  Windows) instead of being rejected as an existing-file conflict.
- Watches: a rename retargets the document watch to the canonical new path
  so external edits still reload the tab, and a platform watch whose
  registration was lost is re-issued on the next acquire instead of leaving
  the file silently unwatched.
- New files: documents created by Save As, or by an untitled document's
  first save, use the umask default mode (0644 typically) instead of 0600;
  existing files keep their own mode.
- Table cells: copy, cut, paste, and select-all inside a rendered table
  cell now act on the cell's DOM selection — from the keyboard and from the
  context menu — instead of unrelated text at the document head; menu paste
  no longer gets dropped, and cut deletes only the selected cell text.
- Multi-cursor typing in fenced code blocks: auto-closing fences and
  bracket pairing stand down for multi-range edits, so no cursor loses its
  character and Backspace deletes only what it should.
- IME: math decorations freeze during composition and recompute at
  `compositionend`, so the composing caret is no longer reset mid-preedit
  (WebKitGTK, fcitx5).
- Images: protocol-relative destinations (`//cdn.example.com/x.png`) load
  over https instead of resolving into an unloadable asset URL.
- Windows image paste: clipboard paths are compared with normalized
  separators, so pasting an image inside the document's own directory
  writes a relative path instead of an absolute backslash path.
- Translation batches: results map back by unit identity, so a paragraph
  already in the target language no longer shifts later translations into
  its slot.
- Translation viewport priority: consecutive runs in the same tab keep
  translating the visible screen first — a finished run no longer
  unregisters the range provider the next run needs.
- Translation errors: a failed request no longer leaves the translation
  overlay up with editing and saving blocked; the error banner keeps its
  retry and gains a close button, and the original text stays saveable.
- Translation settings: in-memory results are bound to the endpoint, model,
  target language, and concurrency that produced them, so changed settings
  re-translate instead of showing the previous language's output.
- Translation cache: the cache key includes the endpoint, so the same model
  behind a different provider or proxy no longer serves the other
  endpoint's cached text.
- Markdown fidelity: the translation segmentation and presentation
  pagination scanners now share one CommonMark-faithful fence rule — a
  backtick fence whose info string contains a backtick is prose, a closing
  fence needs the same character at equal or greater length with only
  whitespace after it, and blockquote, list, and interleaved list-quote
  prefixes (a bullet holding a blockquote that holds the fence, and the
  other way round) are consumed at their own marker depth. Inline code
  closes only on an exactly equal backtick run, `$a$$b$` stays one math
  span, and list-item fences and four-column indented code are protected in
  slides — no longer translated, and no longer split on a `---` inside
  them.
- Sidebar performance: the tab list receives only the fields its rows
  render instead of every open document's text, so React's prop diffing no
  longer stringifies large documents per keystroke — pressure-document
  input latency p95 fell from 80 ms to 44 ms and the performance gate is
  green again.

### Security

- Translation API keys no longer travel through the frontend or
  `session.json`: settings name a key slot and the backend keeps the secret
  in the OS credential store (Keychain, Windows Credential Manager, or
  Secret Service), with an owner-only file as a fallback while no system
  store is reachable. Plaintext keys of an older session are migrated on
  first load and a failed migration never drops them. The settings dialog's
  API Key field is write-only: it shows a saved placeholder instead of the
  key, offers a clear button, and warns when the fallback file is in use.
- Dependency advisories from the audit were closed where a safe upgrade
  exists: `npm audit` reports zero vulnerabilities, and `event-listener`
  moved to its patched release. The remaining Cargo advisories (`glib`
  0.18, the `unic-*` crates, `proc-macro-error`) have no fixed release
  reachable from Tauri 2 and stay recorded in the audit report.

## [0.1.15] - 2026-09-05

Document translation overhaul: much faster, much cheaper, and free-tier
friendly.

### Added

- Provider presets in the settings dialog: 智谱 GLM-4.7-Flash (free tier),
  腾讯混元 Hy-MT2-Lite (translation-dedicated, ~¥0.3/M tokens), and DeepSeek
  V4 Flash (cheap, context caching). A preset fills the verified endpoint,
  model, and a sane concurrency; every preset remembers its own API key, so
  switching providers never re-asks for one.
- Viewport-first translation: the screen you are reading is translated first,
  nearby content is prefetched, and the rest of the document finishes in the
  background; scrolling re-prioritizes live.

### Changed

- Batched provider requests: chunks are packed into a single chat completion
  (up to 8 chunks / 4000 characters) behind numbered delimiter lines with
  strict reply validation and per-segment fallback — an order of magnitude
  fewer round trips, and the system prompt is no longer re-sent per chunk.
- Chunks already written in the target language are skipped via a
  conservative script-ratio heuristic and never hit the provider.
- Slimmer system prompt, `temperature: 0`, and one asynchronous retry that
  honors a 429 `Retry-After` header.
- Reasoning is turned off where providers enable it by default (智谱 and
  DeepSeek get `thinking: disabled`; OpenAI reasoning models get
  `reasoning_effort: low`) — thinking tokens are billed as output and add
  seconds of latency per request.

### Fixed

- 智谱 GLM translations returning empty text: glm-4.7-flash reasons by
  default and could exhaust the whole completion budget on reasoning tokens.
- Viewport priority no longer skews when a document contains tall protected
  blocks (code fences, display math); priority now maps the visible character
  range instead of the pixel scroll fraction.
