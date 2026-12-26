# Opus

Opus is a lightweight Markdown editor for macOS, Windows, and Linux, built for direct file editing, fast live preview, and distraction-free reading. It opens ordinary Markdown files in place—there is no library import, proprietary format, or cloud account.

[Download the latest stable release](https://github.com/XwX5050/Opus/releases/latest) · [What changed in 1.0.3](CHANGELOG.md#103---2026-12-27)

## Features

- Horizontal document tabs with unsaved-change protection and session restore
- A [collapsible sidebar](#finding-and-organizing-notes) with a file tree, full-text search and grouped bookmarks
- Quick switching between open, recent and workspace notes
- An optional [writing assistant](docs/assistant.md) with ongoing conversations across notes and restarts, Markdown references and undoable edit previews
- Document translation with cancellable progress, optional live reading and a read-only translated view
- Editing and read-only reading modes in one CodeMirror editor
- Fullscreen focused reading and step-by-step presentations, with bilingual comparison, speaker notes and a separate audience window
- Live Markdown rendering, `==highlight==`, syntax-highlighted code, images, and KaTeX formulas
- Open-with and drag-and-drop from the system file manager, external-change detection, conflict handling, and crash-draft recovery
- Light, dark, and system appearance with a customizable accent color
- Lossless UTF-8 BOM and LF/CRLF preservation with atomic saves

## Finding and organizing notes

Click **打开快速切换** at the top of the left rail, even with the sidebar
collapsed. Type part of a filename or path. Each result shows the filename
above its folder so you can distinguish notes with the same name. Click
outside the dialog to dismiss it. Use ↑ and ↓ to select a result and
Enter to activate it. Cmd+Enter on macOS or Ctrl+Enter on Windows/Linux
opens a file in a new tab or switches to its existing tab.

With a folder open, type a new path such as `drafts/Ideas` and press
Shift+Enter to create `drafts/Ideas.md` in the existing `drafts` folder.
For an existing file, press → at the end of the input for actions such as
**复制路径**. Press Esc to leave the menu or close the dialog.

Use **展开侧栏** in the title bar to return to **文件列表**.

- Hover over the five dots or press Tab to reach the toolbar. Create a note
  or folder at the root, or right-click a subfolder to create one inside it.
  **排序** sorts by name, modification time or creation time in either
  direction. **自动显示当前文件** follows the active tab in the tree.
  **全部折叠** closes all branches. Click the same button again, now
  **全部展开**, to open all folders, including nested ones. You can
  collapse them again while they load.
- Hover over a folder to count its immediate notes and subfolders. Hold
  Cmd or Ctrl while hovering over a note to preview it, including unsaved
  edits in an open tab.
- Choose **搜索** to search saved Markdown text in the open folder. Click
  the bookmark button beside a query to save it. Right-click a file or
  folder in the tree and choose **加入书签** to save a shortcut.
- Right-click in a note and choose **添加书签** for the whole file.
  With text selected, the same slot offers **添加书签（所选内容）**.
  Save an untitled note first when prompted. Cancelling leaves no bookmark.
- In **书签**, open a note, return to a saved passage, reveal a folder
  or rerun a saved search. A passage shows its text, filename and line.
  Clicking it locates the text in the current buffer, including unsaved
  edits. If the passage is gone or ambiguous, Opus shows a warning.
  Use the row menu to rename, reorder or group bookmarks. Each workspace
  has its own bookmarks. Bookmarks for standalone files appear under
  **独立文件** when a workspace is open.

Passage bookmarks store short samples of the selected text and its
surroundings in the local session. They never insert markers into your
Markdown. Bookmark the original note when a translation is visible.

Hover beside **设置** at the bottom of the sidebar or press Tab to reach
**切换文件夹**. Use it to open, switch or close folders.
**管理文件夹… → 从列表移除** clears a folder's history entry in the switcher
and on the welcome screen. The active folder stays open and remains visible
in the switcher. Files on disk, tabs, recent files and bookmarks stay intact.

## Choosing an accent

Open **设置 → 外观 → 主题色** to choose a preset, use the system color picker
or enter a six-digit hex color. Opus adjusts text and control contrast as
the light or dark appearance changes. **恢复默认** restores the neutral palette
and keeps your other preferences.

## Using the assistant

Choose Codex, Claude Code, Antigravity, Kimi Code, Gemini CLI or OpenCode in
**设置 → 侧边聊天**. Install and sign in through the desired CLI. Click the
speech bubble below **打开快速切换** on the left or press **Cmd+K** or **Ctrl+K**.
When the right sidebar is open, use **AI 助手** and **大纲** in the title
bar to switch between the conversation and document headings.

Each assistant keeps its own active conversation across tabs, the welcome
screen and app restarts. Ask about a passage in one note, open another
and ask how the two compare. Check **发送范围** before each send. Use
**最近对话** to return to an earlier chat.

Opus saves completed questions and answers locally. The CLI and its
service may retain earlier notes, reference pages and skill text.
**不附正文** omits the active note from the new message. Earlier context
can still influence replies. Choose **新对话** to start fresh. Deleting
a chat removes only Opus's local record. See [what is saved and how chat
resumes](docs/assistant.md#data-boundaries).

Opus reads the selected CLI's models when the chat opens. Use the button
below the message field to adjust reasoning effort with the slider.
Select the model name above the slider to switch models. Models with
fixed reasoning budgets open the list directly.
On supported Codex models, click the outlined lightning bolt inside the
picker to enable Fast. A solid bolt then appears beside the model name.
Click either bolt to turn it off. Fast may use more of your allowance. The setting
resets when you switch models or assistants, or restart Opus.
Hover over or click the ring beside **发送** to check the selected model's
reported context usage. A dashed ring means no percentage is available.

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

The book button in the upper-right corner of the document switches to
reading mode. Use the pencil to return to editing, or press Cmd+E or
Ctrl+E. Both controls share the same spot even when the sidebar is hidden.
Open **更多文档操作** next to the book or pencil to use **翻译文档** or
**演示模式** even with the right sidebar closed. With no text selected,
right-click in the editor to translate the whole document, cancel a
translation or switch between the original and translated views.

Select text and right-click **翻译所选内容** to translate just that passage
in a floating window. Use **复制译文** to copy the result. Press Esc or click
outside to dismiss it and cancel any pending request. The original note,
editing mode and whole-document translation stay intact.

Open **展开右侧栏** for translation, presentation, outline and chat tools
in the title bar. In **大纲**, hover over the three dots or use Tab to
find **筛选**, **自动滚动至当前章节** and **全部折叠**. Filtering keeps the
ancestors of matching headings. Press Esc in the filter to restore the
previous tree. Turn following off to browse the outline independently.

Click **演示模式** in the title bar or **更多文档操作** to start at the caret
or current reading position. Shift-click either entry to present only
the selected text. Use Cmd on macOS and Ctrl on Windows/Linux.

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

Starting with v1.0.3, Opus is distributed under the
[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`).
This source-available license excludes Anthropic, PBC and the other parties
defined in Section 2. Read the full text for the terms on redistribution
and independent use of tools. This change does not remove the Claude Code
integration or change the license of your own notes.

Earlier releases distributed under [MIT](https://github.com/XwX5050/Opus/blob/v1.0.2/LICENSE)
retain their original terms. Third-party components retain their respective licenses.
