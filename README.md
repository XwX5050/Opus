# Opus

**English** · [简体中文](README.zh-CN.md)

Opus is a lightweight Markdown editor for macOS, Windows, and Linux. Open
and edit Markdown files in place, preview changes as you type, and switch
to distraction-free reading. No import or cloud account is required.

[Download the latest stable release](https://github.com/XwX5050/Opus/releases/latest) · [What changed in 1.0.3](CHANGELOG.md#103---2026-12-27)

The app interface is in Simplified Chinese. This guide uses English names
for menus and controls.

## Features

- Horizontal document tabs with unsaved-change protection and session restore
- A [collapsible sidebar](#finding-and-organizing-notes) with a file tree,
  full-text search, and grouped bookmarks
- Quick switching between open notes, recent files, and notes in your workspace
- [Ask Opus](docs/assistant.md), an optional writing assistant that remembers each
  conversation across notes and restarts, accepts Markdown references,
  and previews edits you can apply or undo in one step
- Translation of selected passages or entire documents, with an option to
  read the translation as it arrives
- Editing and reading modes in the same CodeMirror editor
- Full-screen focused reading and step-by-step presentations with bilingual
  comparison, speaker notes, and a separate audience window
- Live Markdown rendering, `==highlight==`, syntax-highlighted code, images, and KaTeX formulas
- Support for **Open with** and drag and drop from the system file manager
- Detection of external changes, conflict handling, and draft recovery after a crash
- Light, dark, and system appearance with a customizable accent color
- Atomic saves that preserve the UTF-8 byte order mark and LF or CRLF line endings

## Finding and organizing notes

### Quick switcher

Click the first button on the left rail to open the quick switcher, even
when the sidebar is collapsed. Type part of a filename or path. Each result
shows the filename above its folder so you can distinguish notes with the
same name.

- Use ↑ and ↓ to select a result, then press Enter to open it.
- Press Cmd+Enter on macOS or Ctrl+Enter on Windows and Linux to open the
  file in a new tab or switch to its existing tab.
- Press → at the end of the search field to see actions for the selected
  file, such as **Copy path**. Press Esc to leave the menu.
- Click outside the dialog or press Esc to close it.

With a folder open, type a new path such as `drafts/Ideas` and press
Shift+Enter to create `drafts/Ideas.md` in the existing `drafts` folder.

### File tree

Open the left sidebar from the title bar to return to the file list.
Hover over the five dots above the tree or press Tab to reach the toolbar.

- Create a note or folder at the root, or right-click a subfolder to
  create one inside it.
- Use **Sort** to order items by name, modification time, or creation time
  in either direction.
- Turn on **Reveal active file** to follow the current tab in the tree.
- Click **Collapse all** to close every branch. The button changes to
  **Expand all**, which opens all folders, including nested ones. You can
  collapse the tree again while folders are still loading.
- Hover over a folder to count its immediate notes and subfolders. Hold
  Cmd or Ctrl while hovering over a note to preview it, including unsaved
  edits in an open tab.

### Search and bookmarks

Open **Search** in the left sidebar to search the saved Markdown text in
the current folder. Click the bookmark icon beside a query to save it.

- **Files and folders** — Right-click an item in the file tree and choose
  **Add bookmark**.
- **Whole notes** — Right-click in a note with no text selected and choose
  **Add bookmark**. If the note is untitled, save it when prompted.
  Cancelling leaves no bookmark.
- **Passages** — Select text, right-click, and choose **Bookmark selection**.
  Each bookmark shows the passage, filename, and line number. Click it to
  find the passage in the current text, including unsaved edits. Opus warns
  you if the text is missing or matches more than one location.

Open **Bookmarks** to revisit a note or passage, reveal a folder, or rerun
a search. Use the menu on each row to rename, reorder, or group bookmarks.
Each workspace has its own bookmarks. When a workspace is open, bookmarks
for files opened individually appear under **Standalone files**.

Passage bookmarks store short samples of the selected text and its
surroundings in the local session. They never insert markers into your
Markdown. Bookmark the original note when a translation is visible.

### Switching folders

Hover next to the settings gear at the bottom of the left sidebar or press
Tab to reveal the folder switcher. Use it to open, switch, or close folders.
Choose **Manage folders → Remove from list** to clear a folder from the
history in both the switcher and the welcome screen. The active folder stays
open and visible in the switcher. Files on disk, tabs, recent files, and
bookmarks stay intact.

## Choosing an accent

Open **Settings → Appearance → Accent color** to choose a preset, use the
system color picker, or enter a six-digit hex color. Opus adjusts text and
control contrast when you switch between light and dark modes. Choose
**Restore default** to reset the accent without changing other preferences.

## Using Ask Opus

Install and sign in to your preferred command-line tool, then select it in
**Settings → Ask Opus**. Opus supports Codex, Claude Code, Antigravity,
Kimi Code, Gemini CLI, and OpenCode.

Click the speech bubble below the quick switcher on the left, or press
**Cmd+K** on macOS or **Ctrl+K** on Windows and Linux. With the right sidebar
open, use **Ask Opus** and **Outline** in the title bar to switch
between the conversation and document headings.

### Continuing a conversation

Each agent keeps its own active conversation across tabs, the welcome
screen, and app restarts. Ask about a passage in one note, open another,
and ask how the two compare. Use **Recent chats** to return to an earlier
conversation.

Before sending a message, choose whether to include the current document,
the selected text, or no document text. The last option leaves the active
note out of this message.
Earlier context can still influence replies. Choose **New chat** to start
fresh.

Opus saves completed questions and answers locally. The CLI and its
service may retain earlier notes, reference pages and skill text.
Deleting a chat removes only the local record in Opus.
See [what Opus saves and how chats resume](docs/assistant.md#data-boundaries).

### Models and context usage

Opus reads the selected CLI's models when the chat opens. Use the button
below the message field to adjust reasoning effort with the slider.
Select the model name above the slider to switch models. Models with
fixed reasoning budgets open the list directly.

On supported Codex models, click the outlined lightning bolt inside the
picker to enable Fast. A solid bolt then appears beside the model name.
Click either bolt to turn it off. Fast may use more of your allowance.
The setting resets when you switch models or agents or restart Opus.

Hover over or click the ring beside **Send** to check the selected model's
reported context usage. A dashed ring means no percentage is available.

### References and edits

Select a passage and choose **Ask Opus** from the context menu to ask
about it. Open a folder and use **@** to reference Markdown files below
it. Opus sends their relative paths first.
The agent can request individual files or pages over multiple rounds,
which may use additional quota. Click an attached name to preview the
text locally or choose **Reference selection** to share only a passage.

Ask for a rewrite or insertion directly. Opus previews proposed changes
and waits for you to click **Apply changes**. You can undo each accepted
edit in one step. See the [Ask Opus guide](docs/assistant.md) for CLI
requirements, keyboard controls, and details about conversation history.

## Reading and presenting

The book button in the upper-right corner of the document switches to
reading mode. Use the pencil to return to editing, or press Cmd+E or
Ctrl+E. Both controls share the same spot even when the sidebar is hidden.
The three-dot menu next to the book or pencil provides access to
**Translate document** and **Presentation mode** even with the right
sidebar closed.

### Translation

Right-click in the editor with no text selected to translate the whole
document, cancel a translation, or switch between the original and the
read-only translation. To start reading before the translation finishes,
choose **Read as you translate** in the progress window.

To translate a passage, select the text, right-click, and choose
**Translate selection**. The result opens in a floating window. Click
**Copy translation** to copy it. Press Esc or click outside to dismiss
the window and cancel any pending request. The original note, editing
mode, and whole-document translation stay intact.

### Outline

Expand the right sidebar to show translation, presentation, outline, and
Ask Opus in the title bar. Open **Outline** and hover over the three
dots or press Tab to reach its controls.

- **Filter** keeps matching headings and their parent headings visible.
  Press Esc in the filter field to restore the previous tree.
- **Follow current section** scrolls the outline as you read. Turn it off
  to browse the outline independently.
- **Collapse all** closes every branch of the outline.

### Presentation controls

Choose **Presentation mode** from the title bar or the three-dot menu
to start at the caret or current reading position. Shift-click either
entry to present only the selected text. Use Cmd on macOS and Ctrl on
Windows and Linux.

| Action | Shortcut |
| --- | --- |
| Open focused reading | Cmd+Shift+E or Ctrl+Shift+E |
| Start presenting | Cmd+Shift+Enter or Ctrl+Shift+Enter |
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
presentation only. To present on an extended display, choose
**Presentation options → Open audience window** and share only that
window. Desktop mirroring also shows the presenter's controls and notes.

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

### macOS

```sh
npm run tauri build -- --bundles app
```

The bundle is written to `src-tauri/target/release/bundle/macos/Opus.app`. An unsigned or ad-hoc-signed build is suitable only for local testing. Developer ID signing, notarization, DMG creation, and verification are documented in [`docs/releasing.md`](docs/releasing.md).

### Windows

```sh
npm run tauri build -- --bundles nsis
```

The installer is written to `src-tauri/target/release/bundle/nsis/`.

### Linux

```sh
npm run tauri build -- --bundles appimage   # or deb / rpm
```

Linux bundles are written under `src-tauri/target/release/bundle/`.

## Project Status

Opus 1.0 is the first stable release for macOS (Apple Silicon), Windows x64,
and Linux x86_64. To update an existing installation, choose
**Settings → About → Check for updates**. Existing Markdown files require
no migration. You can write and read offline without an AI provider.

## License

Opus is available under the [MIT License](LICENSE).
