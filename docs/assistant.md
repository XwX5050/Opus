# Document assistant

Click the robot speech bubble below search on the left rail, press
**Cmd+K** on macOS or **Ctrl+K** on Windows/Linux. Chat fills the right
pane. Click the bubble again to close it or **大纲** to return to the
outline. Each panel has its own width. Right-click a selection for
**询问选中内容**. On the welcome screen chat has no active note, so
note edits and automatic attachments are unavailable.

## Choose an assistant

Choose a CLI in **设置 → 侧边聊天**. All six choices appear immediately.
Opus does not install software, inspect account state or check quotas.
Install and sign in through the desired CLI first. The CLI controls its
own account, default model, service address, credentials and billing.

| Choice | Local command | How Opus communicates |
| --- | --- | --- |
| Codex | `codex` | [App Server](https://developers.openai.com/codex/app-server/) over stdio |
| Claude Code | `claude` | [Print mode](https://code.claude.com/docs/en/cli-reference) with partial JSON events |
| Antigravity | `agy` | [ACP](https://antigravity.google/docs/cli/acp/) |
| Kimi Code | `kimi` | [ACP](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html) |
| Gemini CLI | `gemini` | `gemini --acp` |
| OpenCode | `opencode` | [ACP](https://opencode.ai/docs/cli/acp/) with `--pure` |

The application uses the installed commands. Finder does not always inherit
a terminal's PATH. The launcher also checks common home, npm, Homebrew and
system directories. On Windows it can invoke Node directly for supported npm
entry points. Install the actual CLI and make its executable available to
the desktop session. An app with a similar name may lack the CLI.

## Models and reasoning effort

Opening chat queries the chosen CLI in an empty directory. Select the
combined model and effort button under the message field. The slider
follows a drag, snaps to the nearest supported level and also accepts
clicks, arrow keys, Home and End. Use the circular arrow to restore the
model's default. Level labels use English spelling such as `Low`, `Medium`,
`High`, `XHigh`, `Max` and `Ultra`. A displayed `XHigh` retains the CLI's
original ID such as `xhigh` on the wire.

Click the model name above the slider or hover briefly to open its submenu.
Selecting an adjustable model returns to its slider. A fixed-budget model
opens the model list directly. Use arrow keys and Enter to choose a model.
Escape returns one level at a time. Arrow Down on the combined button opens
the list directly. Lists with more than ten entries have a search field.
The refresh button in the list reads the model catalog again.

- Codex uses `model/list` and the configured default. Selected IDs go to
  `thread/start` and `turn/start`. The latter also receives `effort`.
- Claude Code uses an initialization-only control message for the list.
  The chat command uses validated `--model` and `--effort` arguments.
- ACP uses the session's [configuration options](https://agentclientprotocol.com/protocol/session-config-options).
  The client changes the model first, rechecks the returned thinking
  levels, and sets an allowed level before submitting the prompt.
  Older agents with only `session/set_model` retain their native defaults.

No question, document content or previous conversation is included in
a model lookup. The CLI may contact its own backend or create session
metadata. Failure to load the list leaves the last explicit choice or the
CLI default in place. Retry from the model picker. A failed switch keeps
the previous model. An in-flight reply keeps the model label it began with.

## Ask a question or review changes

1. Choose **当前选区**, **当前文档** or **不附正文**. The default follows
   the active selection. Once a draft targets a selection, clearing that
   selection cannot silently expand the draft to include the entire note.
   **不附正文** leaves out the active note. Start **新对话** to omit earlier
   turns as well.
2. Type `@` or use the paperclip to reference a note. The picker lists other
   open tabs and up to 1,000 workspace Markdown paths. A choice captures
   the in-memory text of an open tab or reads the selected saved file
   through `DocumentPort`. Up to four references can accompany one message.
   Attachments are snapshots. Remove and reattach one to refresh it.
3. Ask a question, or enable **改写** for replacement text. The suggestions
   prepare a draft. **Enter** sends, **Shift+Enter** inserts a newline
   and **Esc** in the field cancels generation. A selection and references
   together can contain up to 65,536 UTF-16 code units. For longer notes,
   select a passage. Opus does not silently truncate the source.
4. Review the original and proposed text, then choose **应用修改**.
   Ordinary replies can also be copied or previewed for insertion.
   A completed edit is a single CodeMirror undo step. It stays unsaved until
   the usual save flow runs. Read-only views and translations support
   questions and copying. Return to editing to apply changes to the source.

## Data boundaries

Only sending starts a chat turn. The prompt includes the current question, chosen
text and file names, explicit references and up to eight prior completed
question/answer pairs from this note and provider, within a 24 Ki UTF-16
history budget. Earlier raw attachments are not resent. Prior answers
may themselves quote those attachments. The selected CLI may send data to
its configured service and retain its own records. Its installed plugins,
settings, policies and local OS permissions are outside Opus's control.

Switching providers keeps the current unsent draft. Conversations are
separate by document tab and provider. **最近对话** can revisit or remove
them for the chosen provider. Opus stores the chosen provider, width and
each provider's explicit model and effort IDs in session metadata.
Closing a tab releases its in-memory conversations and cancels its work.
This does not delete records the CLI or provider may have retained.

The main window supplies an allowlisted provider ID, model and effort
identifiers, and text for a message turn. Rust owns the
executable, arguments and a fresh empty working directory. Text goes through
stdin. No webview-supplied shell command, executable path, folder, credentials
or HTTP listener is needed. Opus advertises no filesystem or terminal tools,
declines permission requests and requests plan mode from ACP servers that
offer it. These controls do not constitute a system sandbox for third-party
executables. Run only trusted CLI installations. The audience window cannot
invoke any assistant command.

A chat turn stops after 180 seconds and a model lookup after 18 seconds. Individual frames, total wire traffic and
completed answers are bounded at 1 MiB, 16 MiB and 256 KiB respectively.
Only visible response text crosses the streaming channel. The validated
final result takes precedence over queued updates. Partial output from an
aborted or failed response cannot become a proposed edit.
