# Opus

Opus is a lightweight Markdown editor for macOS, Windows, and Linux, built for direct file editing, fast live preview, and distraction-free reading. It opens ordinary Markdown files in place—there is no library import, proprietary format, or cloud account.

[Download the latest stable release](https://github.com/XwX5050/Opus/releases/latest) · [What changed in 1.0.2](CHANGELOG.md#102---2026-12-24)

## Features

- Horizontal document tabs with unsaved-change protection and session restore
- Persistent folder explorer with lazy file-tree loading and saved-content full-text search
- Persistent file and search controls, a collapsible explorer and a compact recent-files view
- An optional [right-sidebar writing assistant](docs/assistant.md) with streaming responses, Markdown references and undoable edit previews
- Document translation with cancellable progress, optional live reading and a read-only translated view
- Editing and read-only reading modes in one CodeMirror editor
- Fullscreen focused reading and step-by-step presentations, with bilingual comparison, speaker notes and a separate audience window
- Live Markdown rendering, `==highlight==`, syntax-highlighted code, images, and KaTeX formulas
- Open-with and drag-and-drop from the system file manager, external-change detection, conflict handling, and crash-draft recovery
- Light, dark, and system appearance with a customizable accent color
- Lossless UTF-8 BOM and LF/CRLF preservation with atomic saves

## Choosing an accent

Open **设置 → 外观 → 主题色** to choose a preset, use the system color picker
or enter a six-digit hex color. Opus adjusts text and control contrast as
the light or dark appearance changes. **恢复默认** restores the neutral palette
and keeps your other preferences.

## Using the assistant

Choose Codex, Claude Code, Antigravity, Kimi Code, Gemini CLI or OpenCode in
**设置 → 侧边聊天**. Install and sign in through the desired CLI. Click the
speech bubble below search on the left or press **Cmd+K** or **Ctrl+K**.
The chat opens on the right. **大纲** returns to the document outline.

Opus reads the selected CLI's models when the chat opens. Use the button
below the message field to adjust reasoning effort with the slider.
Select the model name above the slider to switch models. Models with
fixed reasoning budgets open the list directly.
On supported Codex models, click the outlined lightning bolt inside the
picker to enable Fast. A solid bolt then appears beside the model name.
Click either bolt to turn it off. Fast may use more of your allowance. The setting
resets when you switch models or assistants, or restart Opus.
Hover over or click the ring beside Send to check the selected model's
reported context usage. A dashed ring means no percentage is available.
Only sending a message shares the chosen note content with the CLI and
its configured service. The welcome screen also supports independent chat.

Select a passage for a focused question. Open a folder and use **@** to
reference Markdown files below it. Opus sends their relative paths first.
The assistant can request individual files or pages over multiple rounds,
which may use additional quota. Click an attached name to preview the
text locally or restrict access to a passage with **引用选区**.
Ask for a rewrite or insertion directly. Opus previews proposed changes
and waits for **应用修改**. Each accepted edit can be undone in one step.
See the [assistant guide](docs/assistant.md) for
scope, CLI requirements, keyboard controls and conversation lifetime.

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

Opus 1.0 is the first stable release for macOS (Apple Silicon), Windows x64
and Linux x86_64. If you already have Opus installed, use **设置 → 关于 →
检查更新**. Existing Markdown files require no migration. Offline writing
and reading work without configuring an AI provider.

## License

Opus is available under the [MIT License](LICENSE).
