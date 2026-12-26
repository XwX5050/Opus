# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read `AGENTS.md` first. It is the authoritative, detailed product and architecture specification; this file is a concise operational map.

## Project overview

Opus is a native Markdown editor that edits ordinary `.md` files in place. The frontend uses React 19, strict TypeScript, Vite 8, and CodeMirror 6; a Rust/Tauri 2 backend provides filesystem access, watching, recovery, native menus, fonts, translation, and updates. UI text is Chinese (`zh-CN`); code, comments, and documentation are English.

Requires Node.js 22+, npm, and stable Rust (minimum 1.77.2). The current version is `1.0.3`. Keep version changes synchronized across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`.

## Common commands

```sh
npm ci                       # Install and apply the CodeMirror IME and selection patch
npm run dev                  # Frontend dev server on port 1420
npm run tauri dev            # Full native app
npm run build                # TypeScript project build + normal Vite production build
npm run check                # Vitest + Node script tests + build + both Rust test sets

cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --features native-e2e -- -D warnings
```

Native bundles:

```sh
npm run tauri build -- --bundles app,dmg                 # macOS
NO_STRIP=1 npm run tauri build -- --bundles appimage     # Linux
npm run tauri build -- --bundles nsis                    # Windows
```

### Tests and focused runs

```sh
npm test                                      # All Vitest tests in jsdom
npx vitest run path/to/file.test.ts           # One frontend test file
npx vitest run path/to/file.test.ts -t "name" # One matching test

npm run test:node                             # Node tests for script harnesses
node --test scripts/native-e2e.node-test.mjs  # One Node test file

npm run test:e2e                              # Playwright; managed Vite server on port 1421
npx playwright test tests/e2e/notepad.spec.ts
npx playwright test tests/e2e/notepad.spec.ts --grep "test name"

cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --test document_io
cargo test --manifest-path src-tauri/Cargo.toml --test document_io test_name
cargo test --manifest-path src-tauri/Cargo.toml --features native-e2e --lib native_e2e

npm run test:native -- --build                # Real Tauri smoke scenario
npm run test:native -- --build --scenario all # smoke, edit-save, external-change, recovery, presentation, assistant
```

Native E2E needs an interactive display and writes diagnostics to `test-results/native-e2e/`. Playwright and native E2E cover different layers: Playwright uses an in-memory backend and does not verify native file I/O, dialogs, OS integration, or real IME behavior. Do not report a native platform as verified from frontend, browser, or compile-only checks. See `docs/testing.md` for manual acceptance and platform-specific limitations.

### Performance

```sh
npm run perf:build   # Build only the separate production perf entry into dist-perf/
npm run perf         # Full benchmark; refreshes committed tests/perf/report.json on success
npm run perf:startup # Packaged-app startup measurements
```

`npm run build` must never emit `dist/perf.html`. The perf harness uses a separate entry, Vite config, build directory, and strict preview port 1422. `tests/perf/report.json` and `tests/perf/startup-samples.json` are generated baselines: do not hand-edit them or refresh them from an incomplete run. Quit the packaged app before startup measurement. Browser measurements are Chromium results, not WKWebView results. See `docs/performance.md`.

## Architecture and cross-module flows

### Composition and port selection

`src/app/App.tsx` is the only product-shell location that selects a `DocumentPort`:

- Production always uses `TauriDocumentPort`.
- Dev demo and Playwright use fixture-seeded `MemoryDocumentPort` implementations.
- The production perf entry bypasses the normal shell entry and calls `createApp` from `src/perf/main.tsx` with the demo memory port.

`createApp.tsx` composes the application, `AppShell.tsx` owns shell/platform UI, and `useAppController.ts` adapts user actions and backend events into document state. Keep port selection out of individual features; all filesystem access belongs behind `DocumentPort`.

### Documents, saving, watching, and recovery

The document flow crosses several deliberately separated layers:

- `src/document/documentReducer.ts` is the pure state reducer.
- `src/document/saveFlow.ts` owns per-tab save exclusion, target selection, lifecycle checks, and save outcomes. It passes the reducer's frozen `PendingWriteRequest` to `write` unchanged.
- `src/document/externalChanges.ts` owns disk-event policy and guarded reads; the controller dispatches results and moves watches/scopes.
- `tauriDocumentPort.ts` invokes Rust, handles events, and owns session persistence; `memoryDocumentPort.ts` mirrors the contract for tests/demo/E2E.
- `src-tauri/src/document_commands.rs` exposes commands, while `document_io.rs` performs lossless reads and sibling-temp-file + `fsync` + atomic-rename writes.
- `watch.rs` supplies debounced native filesystem events; conflict UI lives in `src/conflict/`.

Preserve UTF-8 BOM, LF/CRLF style, conflict tokens, atomic-save behavior, and close/recovery guarantees. A write or external event must never silently discard a dirty buffer.

Crash recovery is split into React-free modules: `draftScheduler.ts` schedules and flushes snapshots, `drafts.ts` derives per-launch namespaced IDs, and `restoreDraft.ts` performs the read/adopt/owner-write/discard transaction without rejecting. The controller owns lifecycle and UI state. Drafts are discarded only after a safe save or close.

### CodeMirror and rendering modes

`src/editor/MarkdownEditor.tsx` assembles CodeMirror extensions for live preview, reading mode, tables, math, images, search, outline publishing, and typing assists. Per-tab modes are `editing` (live preview) and `reading` (read-only rendered view).

The fullscreen overlay in `src/present/` shares read-only preview extensions between focused reading and talks. It can show an existing translation, compare paragraphs, or present only a selection. The audience webview in `src-tauri/src/presentation.rs` uses a fixed local entry with restricted commands. Keep future steps and speaker notes on the primary screen.

Large-document behavior has two separate layers:

- Light mode starts at 2 MiB UTF-8 or 50,000 lines, reducing widgets while retaining the full grammar.
- Within light mode, core grammar starts at 8 MiB UTF-16 code units and exits only at 7.5 MiB or below. Core removes GFM/highlight/math and nested code-language highlighting, so GFM table widgets disappear too.

Grammar changes use a CodeMirror `Compartment`, never a replacement `EditorView`, preserving selection and undo history. Never dispatch editor transactions synchronously during IME composition; defer affected work until `compositionend`. The Linux WebKitGTK patch and `imeCaret.ts` are load-bearing for IME correctness.

### Document assistant

The left activity rail opens `src/assistant/` in the right outline pane.
The agent is chosen in 设置 → 侧边聊天. When chat is visible,
`DocumentPort.listAssistantModels` reads its model and effort options.
The composer opens an effort slider with a model submenu. Fixed-budget
models open the list directly. The picker and history retain model names.
The chat shows only a subtle waiting indicator until the first visible
answer text replaces it. Keep reasoning and operation details hidden. Only the chosen agent,
width and per-agent model and effort IDs persist. Keep conversations in
memory, separate for each note and provider. An explicit send goes through
`DocumentPort.runAssistant` into `src-tauri/src/assistant/`.
Rust chooses fixed CLI adapters and owns cancellation, working directories
and bounded stdio. No upfront provider probes, shell input, stored chat
payloads or automatic writes. Use the current CodeMirror revision and the
normal undo and save flow for accepted proposals. See [assistant.md](docs/assistant.md).

### Translation

The frontend pipeline in `src/translate/` splits Markdown into translatable/protected segments, replaces inline code/math with validated placeholders, packs batches, schedules viewport-first work through a bounded concurrency pool, and exposes partial results. `DocumentPort.translateSegments` crosses into `src-tauri/src/translate.rs`, which batches uncached segments into an OpenAI-compatible request, validates delimiter-aligned replies, falls back to per-segment requests, retries bounded transient failures, and caches results atomically on disk.

API keys are not part of `TranslationSettings`. They are addressed by provider slot and stored in the OS credential store, with a weak file fallback surfaced in settings. The frontend can write/delete/check a key but never read it back. Session migration moves legacy plaintext keys into the credential store without dropping them if migration fails.

### Workspace and native shell

`src/workspace/` contains explorer reducer/UI state; `src-tauri/src/workspace.rs` performs anchored, canonical-path-checked workspace operations. Workspace search is saved-content-only and bounded; it neither indexes nor writes documents. Asset scopes are additive for the app's lifetime, with the Rust registry authoritative for consumer references.

`src-tauri/src/lib.rs` wires plugins, commands, menus, open/drop events, and platform integration. Native open-with paths, second-instance forwarding on Windows, file watching, recovery, fonts, and window-background synchronization are backend concerns even when initiated by the frontend.

Linux has important WebKitGTK workarounds: pre-init environment handling lives in `linux_env.rs`, in-webview HTML5 drags are suppressed, and panel resizing must not use `setPointerCapture`. Windows has custom window controls/resize handling and single-instance argv forwarding. Do not assume macOS menu or window behavior applies to the other platforms.

### Native-test isolation

`src-tauri/src/native_e2e.rs` exists only with the `native-e2e` Cargo feature, and `src/app/nativeE2e.ts` loads only in the `native-e2e` Vite mode. The dedicated `.native-e2e` bundle identifier and environment-owned scenario/report paths keep test data away from production. Do not expose these commands in normal builds or let webview input choose native output paths.

## Project conventions

- Use two-space indentation for TypeScript, TSX, CSS, JSON, and Markdown; keep TypeScript strict.
- Keep React components `PascalCase`, hooks `useCamelCase`, other TypeScript symbols `camelCase`, and Rust idiomatically `snake_case`/`PascalCase` with rustfmt.
- Keep extracted state/policy modules React-free where that separation already exists; the controller is the adapter.
- Animations must honor `prefers-reduced-motion` and the target-count clamps in `src/motion/motionConfig.ts`.
- Runtime asset scopes are additive-only; workspace mutations must retain root-boundary and canonical-path checks.
- Never enable the macOS App Sandbox in the current release configuration. See `AGENTS.md` and `docs/releasing.md` for updater/signing requirements.
- Use focused Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `perf:`, `ci:`, `release:`).

For detailed UI behavior, security constraints, CI coverage, release sequencing, and manual verification, consult `AGENTS.md` and the linked documents under `docs/` rather than inferring behavior from browser-shell tests alone.
