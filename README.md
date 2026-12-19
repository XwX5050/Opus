# Opus

Opus is a lightweight Markdown editor for macOS, Windows, and Linux, built for direct file editing, fast live preview, and distraction-free reading. It opens ordinary Markdown files in place—there is no library import, proprietary format, or cloud account.

## Features

- Horizontal document tabs with unsaved-change protection and session restore
- Persistent folder explorer with lazy file-tree loading and saved-content full-text search
- Persistent file and search controls, a collapsible explorer and a compact recent-files view
- Document translation with cancellable progress, optional live reading and a read-only translated view
- Editing and read-only reading modes in one CodeMirror editor
- Fullscreen focused reading and step-by-step presentations, with bilingual comparison, speaker notes and a separate audience window
- Live Markdown rendering, `==highlight==`, syntax-highlighted code, images, and KaTeX formulas
- Open-with and drag-and-drop from the system file manager, external-change detection, conflict handling, and crash-draft recovery
- Light, dark, and system appearance
- Lossless UTF-8 BOM and LF/CRLF preservation with atomic saves

## Reading and presenting

Right-click the document for **专注阅读**, **演示模式**, or **演示选中内容**
when text is selected. The outline toolbar also opens the talk at the caret
or the current reading position. Use Cmd on macOS and Ctrl on Windows/Linux.

| Action | Shortcut |
| --- | --- |
| Open focused reading / start presenting | Cmd or Ctrl + Shift + E / Enter |
| Switch between reading and speaking at this paragraph | M |
| Reveal or revisit a step | Space / Shift + Space, or arrow keys |
| Jump to a chapter | G, Page Up / Page Down |
| Go to the beginning or end | Home / End |
| Toggle fullscreen / change theme | F / T |
| Change or reset type size | + / − / 0 |
| Show the other language / compare the current paragraph | V / B after translation finishes |
| Toggle the laser pointer / draw temporary marks | L / P |
| Speaker notes / shortcut reference | N / ? |
| Dismiss the active tool or leave the presentation | Esc |

Use level-one or level-two headings to organize a note. A standalone
`---` between blank lines takes precedence when you want explicit slide
boundaries. Click an image, formula, table or code block to enlarge it.
Use the up and down arrows to highlight individual lines of enlarged code.

Add a standalone Markdown comment such as `<!-- notes: Ask for a prediction -->`
to include a speaker cue. Edits in the notes panel last for the current
presentation only. To present on an extended display, choose **演示选项 →
打开观众窗口** and share only that window. Desktop mirroring also shows the
presenter's controls and notes.

## Technology

Opus uses React, TypeScript, CodeMirror 6, and Vite for the interface. Tauri 2 and Rust provide the native shell for each platform (AppKit/WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux), plus scoped filesystem access, watching, recovery, and document I/O.

## Requirements

- macOS 12 or later
- Windows 10 or 11 with the WebView2 Runtime (preinstalled on Windows 11)
- Linux with WebKitGTK 4.1 (e.g. `webkit2gtk-4.1` on Arch, `libwebkit2gtk-4.1-dev` on Debian/Ubuntu)
- Node.js 22 and npm
- A stable Rust toolchain
- Xcode Command Line Tools (macOS only)

## Development

```sh
npm ci
npm run tauri dev
```

Use `npm run dev` when working on the Vite frontend without the native shell.

## Testing

```sh
npm run check
npm run test:e2e
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
```

Native dialogs, file-manager workflows, Chinese IME, and real filesystem events require the manual checks in [`docs/testing.md`](docs/testing.md).

## Build the Native App

macOS:

```sh
npm run tauri build -- --bundles app
```

The bundle is written to `src-tauri/target/release/bundle/macos/Opus.app`. An unsigned or ad-hoc-signed build is suitable only for local testing. Developer ID signing, notarization, DMG creation, and verification are documented in [`docs/releasing.md`](docs/releasing.md).

Windows:

```sh
npm run tauri build -- --bundles nsis
```

The installer is written to `src-tauri/target/release/bundle/nsis/`.

Linux:

```sh
npm run tauri build -- --bundles appimage   # or deb / rpm
```

Linux bundles are written under `src-tauri/target/release/bundle/`.

## Project Status

Opus is under active development and targets macOS (Apple Silicon), Windows, and Linux. Automated coverage includes frontend, Rust, and browser-shell E2E tests on all three platforms; native acceptance remains a separate release gate.

## License

Opus is available under the [MIT License](LICENSE).
