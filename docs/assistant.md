# Ask Opus

Click the robot speech bubble below **打开快速切换** on the left rail, or press
**Cmd+K** on macOS or **Ctrl+K** on Windows/Linux. Chat fills the right
pane. With a note open, the title bar also shows **Ask Opus** and **大纲**
while the pane is visible. Switching between them preserves the chat.
Click the left bubble again to close chat. Each panel has its own width.
Select text and choose **Ask Opus** in the document context menu. For a
rendered table selection the assistant receives only the selected cell text
as a read-only excerpt. On the welcome screen chat has no active note, so
note edits and automatic attachments are unavailable.

## Continue a conversation

Each agent keeps one active chat across all notes and the welcome
screen. You can continue that chat after switching tabs, closing the
last note, changing models or restarting Opus. If you switch agents,
each one remembers its own conversation.

- Choose **新对话** to begin a separate chat. This clears the draft in the
  active tab. Opus remembers that choice even if you quit before sending.
- Open **最近对话** to return to a chat for the selected assistant. Long
  chats open at the latest 30 turns. Scroll up and choose **查看更早的消息**
  to reveal 30 more at a time. This only changes what the panel displays.
- Check **发送范围** before sending. For example, ask about a selection in
  one note, open a second note and choose **当前文档** to compare it with
  the first.

Unsent drafts stay with their original tabs. Switching assistants keeps
the text and removes skill chips. Starting a chat, selecting another chat
in **最近对话** or deleting the active chat clears draft references and
skill chips across tabs. Check your draft before sending it to a new
assistant.

**A chat can now carry text from one document into a discussion of
another.** The CLI may retain previous source text, reference pages and
skill definitions. **不附正文** leaves the active note out of the new message.
It cannot erase earlier context. Choose **新对话** before changing topics
when you need a fresh session. See [data boundaries](#data-boundaries)
for local storage, recovery and deletion.

## Composer and local skills

The composer folds into one row when it loses focus. Click the field to
resume the draft. The field accepts up to 12,000 UTF-16 code units.
Type `/` where you want a skill and filter by name or
description. Click a choice or use the arrow keys and Enter or Tab. Repeat
to combine skills. Confirmed chips show the skill name without the slash.
Hover a draft chip or focus its remove button to reveal × over the right
edge. Its label stays centered while the covered letters gradually blur.
Escape dismisses the menu and keeps the typed text. Pasting a name alone
never confirms a skill.

Opus checks the selected agent's directories first, then the shared
`~/.agents/skills` and `~/.config/agents/skills` directories. A matching
agent entry takes precedence over a global name.

| Agent | Directories under the user's home |
| --- | --- |
| Codex | `.codex/skills`, `.codex/skills/.system` |
| Claude Code | `.claude/skills` |
| Kimi Code | `.kimi/skills` |
| Gemini CLI | `.gemini/skills` |
| Antigravity | `.gemini/antigravity/skills`, `.gemini/antigravity-cli/skills` |
| OpenCode | `.config/opencode/skills`, `.opencode/skills` |

Each direct child directory supplies a name and a UTF-8 `SKILL.md` of up
to 128 KiB. Symlinks are skipped. Discovery is bounded to 512 skills and
16 MiB of definitions. It does not search the open workspace or launch
an agent. The picker receives only metadata and content-bound IDs.

**Sending includes the selected SKILL.md text in the request to the
chosen agent.** Choose only skills you trust and are willing to share
with that provider. Opus includes the definitions once in the initial
message and asks the CLI to use them for that turn, including its reference
follow-ups. Opus never runs scripts, resolves companion files or adds tools.
A changed or missing definition requires reselection. A saved question may
contain skill names. Select the skills again to use them on another turn.

## Choose an agent

Open **设置 → Ask Opus** and choose a CLI under **选择 Agent**.
All six choices appear immediately.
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
model's default. Labels use lowercase English such as `low`, `medium`,
`high`, `xhigh`, `max` and `ultra`. The CLI receives its original ID,
even when `extra-high` appears as `xhigh`.

Click the model name above the slider or hover briefly to open its submenu.
Selecting an adjustable model returns to its slider. A fixed-budget model
opens the model list directly. Use arrow keys and Enter to choose a model.
Escape returns one level at a time. Arrow Down on the combined button opens
the list directly. Lists with more than ten entries have a search field.
The refresh button in the list reads the model catalog again.

### Fast mode in Codex

Only Codex models that advertise Fast have a lightning button. Open the
picker and click the outlined bolt above the slider to enable Fast.
For a fixed-effort model, look in the model list header. While Fast is
on, the bolt fills in and a solid bolt appears beside the model name
under the message field. Click either bolt to switch back to Standard.
The switch affects the next request. It leaves the draft, reasoning
level and any reply already in progress alone.

Fast can use more of your allowance. [Rates vary by model and plan](https://learn.chatgpt.com/docs/pricing?codex-pricing-speed=fast).
Opus starts with Fast off, keeps the setting in memory and clears it when
the model or agent changes, or the refreshed catalog drops support. Changing
the speed in Opus leaves the CLI's own preferences alone.

### Native model selection

- Codex uses `model/list` and the configured default. Selected IDs go to
  `thread/start` or `thread/resume` and to `turn/start`. The turn also
  receives `effort`.
  The native adapter reads Fast support from `serviceTiers` (legacy
  `additionalSpeedTiers`) and respects an explicit `features.fast_mode = false`.
  It maps the switch to `serviceTier`, using `priority` for Fast and
  `default` for Standard. Enabling Fast on an existing thread requires
  confirmation of the model and tier before Opus sends the prompt. When
  discovery is unavailable, the turn uses the standard tier.
- Claude Code uses an initialization-only control message for the list.
  It starts with validated `--model` and `--effort` arguments and uses
  control messages to change settings on a running process.
- ACP uses the session's [configuration options](https://agentclientprotocol.com/protocol/session-config-options).
  The client changes the model first, rechecks the returned thinking
  levels, and sets an allowed level before submitting the prompt.
  Older agents with only `session/set_model` retain their native defaults.

No question, document content or previous conversation is included in
a model lookup. The CLI may contact its own backend or create session
metadata. Failure to load the list leaves the last explicit choice or the
CLI default in place. Retry from the model picker. A failed switch keeps
the previous model. Recent chats retain the model that started the last turn.
The message bubble contains only your question. For a selected passage,
the scope picker shows a short quote. Long selections show up to five
characters at each end with an ellipsis between them. The assistant
receives the entire selection. The quote and any reference names stay
below the question as they appeared when you sent it.

The waiting indicator cycles through short English phrases after every
two passes of the gray shimmer. With reduced motion, the phrase stays
still for the entire wait. The first visible answer replaces it in place.

## Context ring

Hover over the ring beside **发送**, click it, or focus it with Tab. Details
appear over the text field inside the composer. Escape closes them.
The ring follows the reported fraction of the context window in use.
The dark tooltip shows the percentages used and remaining, with compact
token counts such as **已用 185k 标记，共 828k**. The accessible name includes
the exact counts and whether they belong to the current or last request.
Some assistants send counts before they send a window size. While the
answer streams, the ring can keep the previous measured arc, labeled
**圆环显示上次占比**. The tooltip shows the new count without calculating
a percentage from the previous capacity. A final count with no capacity
leaves the ring dashed.

The numbers follow the selected model and chat across documents and
restarts. A new request or reference follow-up keeps the latest sample
until another report replaces it. The tooltip marks a retained sample as
**最近统计（等待更新）** or **最近统计（本次未返回）**. Counts can decrease.
Draft edits do not trigger network calls. The ring uses reported counts
directly. Check the provider for account quota.

- [Codex App Server](https://learn.chatgpt.com/docs/app-server) reports
  `thread/tokenUsage/updated`. Opus reads `last.totalTokens` and
  `modelContextWindow` for the matching thread and turn.
- [Claude Code](https://code.claude.com/docs/en/agent-sdk/typescript)
  reports message usage and a per-model `contextWindow`. Opus counts
  input, cache reads, cache creation and output once for the latest
  main message. It matches the model ID first. If the CLI keys its report
  by alias, Opus accepts a single matching `canonicalModel` entry.
- [ACP](https://agentclientprotocol.com/protocol/v1/schema) adapters use
  the selected session's `usage_update` when available. Support depends
  on the installed CLI and model. Kimi Code can send the final snapshot
  after the prompt result. Opus waits up to 250 ms for this notification
  on successful Kimi turns and ignores any text after the result.

## Ask a question or review changes

1. Choose the quoted selection, **当前文档** or **不附正文**. The default follows
   the active selection. Once a draft targets a selection, clearing that
   selection cannot silently expand the draft to include the entire note.
   **不附正文** leaves out the active note. Explicit references and selected
   skills still apply.
2. Open a folder. Its top level is the workspace root. Use `@` at the
   caret or the paperclip to select up to four other Markdown files in
   that folder or its subfolders. Unrelated tabs and unsaved untitled
   documents are excluded. A regular question with references defaults to
   **不附正文** unless you selected text or chose another scope. Follow-ups
   keep that scope by default, even in another tab. You can still attach
   the current document explicitly or use it as an edit target.
   Click an attachment to preview it locally. Use **Cmd/Ctrl+F** to search.
   **引用选区** limits the reference to the selected **片段**. Use **×** to remove it.
3. Ask a question or describe the edit directly. For example, “这段怎么改更好？”
   asks for advice and “请把这段改得更自然” asks for a replacement.
   **润色选区** and **润色全文** prepare a draft without sending it.
   **Enter** sends, **Shift+Enter** inserts a newline and **Esc** in the
   field stops generation. Each message has a 768 KiB UTF-8 limit. This
   includes instructions, the question, any chosen text, skill definitions
   and JSON escaping. Each reference follow-up gets the same limit. Narrow
   the passage or choose **不附正文** if a message is too large. Opus rejects
   oversized messages without truncating the text. The model may also
   limit or compact its own context.
4. Review the target and the proposed change, then choose **应用修改**.
   **取消** keeps the reply in chat. Ordinary replies can also be copied
   or manually previewed for insertion or replacement.
   A completed edit is a single CodeMirror undo step. It stays unsaved until
   the usual save flow runs. Read-only views and translations support
   questions and copying. Return to editing to apply changes to the source.

### Stop or retry a question

Hiding chat, switching assistants or opening a different conversation
leaves a pending reply in its original chat. Choose **停止生成** in that
chat to interrupt it. Opus ignores late output and keeps earlier completed
answers. The CLI may already have received the message.

For a failed or stopped request, **重新编辑** puts the question back into
an empty composer in the original tab at the original path. Check the
scope and reselect any missing passage or references before sending.
The button never sends a message on its own.

### Reply handling

Ordinary replies render Markdown as text arrives. Scroll up to pause
following the stream and scroll back down to resume. When the visible
answer finishes successfully, the chat moves to its first line once.
Short answers stay together with as much of the question as fits.
Stopping a reply keeps the visible portion in place.

Code blocks, blockquotes and standalone HTML comments use the same cards
as the document. Comments remain literal text. A code example appears as
it streams and gets syntax colors once its fence closes and it is visible.
Large or unknown examples stay plain. Long lines scroll inside the code
block. Copying the reply preserves the original Markdown.

Wide tables in a reply scroll within the chat. Drag the table left or right
to read more columns. Hold **Option** on macOS or **Alt** on Windows/Linux
while dragging to select text. The slider under the table shows the visible
fraction. Hold **Shift** when starting a slider drag for fine control.

All six adapters use the same Markdown instructions. The agent can answer
normally, ask a clarifying question, or propose a change. The editor fixes
the target at send time. A replacement covers the selection or entire
attached note. Insertion adds text below the selection, at the end of the
note, or at the captured caret for **不附正文**. References are never targets.

Opus accepts a single complete `<opus-replace>…</opus-replace>` or
`<opus-insert>…</opus-insert>` reply for an allowed target. It holds these
frames until completion, removes the envelope before review and history,
and rejects empty, malformed and out-of-scope proposals. Plain answers
still stream. The agent cannot name a path or choose an arbitrary range.

Only the latest turn in a chat can propose an edit. Return to the original
tab to review it. Opus checks the tab, path, original text and editing
state again before applying. Closing that tab lets a pending answer finish
and removes its edit target. A different tab with identical text cannot
receive the edit. After a restart, saved answers are available to read or
copy. Request a new edit against the current text.

## How workspace references work

Opening chat warms a local index of relative paths. Opus narrows the
previous matches as you type, coalesces folder changes and skips reindexing
when only an existing note's contents changed. The picker shows up to
24 results. A scan can cover 50,000 names, 8 MiB of paths or 250,000
directory entries, whichever limit comes first. A partial index is
marked in the picker. Names are checked again on disk access. Hidden
entries, symlinks and paths outside the open folder are excluded.

The first request identifies references by number and workspace-relative
path. If the assistant needs text, it returns a standalone `OPUS_READ [1,2]`
request for the corresponding attachments. Opus validates the whole list
before reading. Open notes use the in-memory revision at send time.
Other notes are read on first request. A chosen excerpt is the entire
authorized source for that attachment.

Long sources are divided into pages of up to 32,768 UTF-16 code units.
The assistant can request more notes, continue with the next page or
jump to a page using `OPUS_READ [{"id":1,"page":3}]`. Each request must add
information. A repeated request with no new material stops the loop.

Opus allows up to **128 automatic follow-ups per question**. Each one
adds only newly requested pages and a list of what remains available.
The original question, active note, skills and earlier pages stay in the
same native session. Model, effort and speed stay fixed through these
requests. Each follow-up can use additional quota.

Only the final answer enters Opus history and edit review. Closing or
switching the workspace clears draft references and stops requests that
depend on the old folder. If the original native session cannot resume
during a read, Opus stops before sending pages to an unrelated session.

## Data boundaries

### What stays on this device

Opus stores the provider, panel width and explicit model and effort choices
in editor session settings. A separate local file, `assistant/history.json`
under the app's local data directory, stores the chat order, completed
questions and answers, model labels and IDs, scope, short selection quotes,
attachment names, applied status and available usage samples. Treat this
JSON file as private. A question or answer can quote an entire passage.

The archive excludes unsent drafts, stopped or failed turns, raw attachments,
skill definitions, editor state and edit targets. The archive limit is
64 MiB across chats. If a save fails, Opus keeps the current chats in
memory and pauses sending until the save succeeds. Free space or remove
unneeded chats and use **重试**. If loading fails, sending pauses until
**重试** can read the history.

Rust stores the native session ID for each chat in a separate local
`link-*.json` file. For ACP it can also save the last confirmed model
and effort there. The webview identifies a chat by its local Opus ID.
The CLI manages its own login. Opus never uses translation keys to
authenticate a chat.

**Opus groups chats by assistant.** Changing accounts or service endpoints
in the same CLI can leave the previous conversation selected. Start
**新对话** before sending under a different account if that history
should stay private.

### What the CLI receives

Sending a question shares your message, the chosen source and its name,
selected skills and explicit reference details with the selected CLI.
It can send this material to its configured service. Earlier versions
limited follow-ups to a short history from one tab. The current CLI session
can retain earlier source text, skills, read requests and proposed edits
even after you close that tab, change folders or restart Opus.

**删除对话** in **最近对话** stops that chat and removes its local Opus
history and session link. Starting **新对话** keeps older chats available.
Neither action deletes records held by the CLI or its service. Check the
provider's own settings and retention policy for those records.

### How a chat resumes

Opus reuses the running CLI process for each chat. A normal follow-up sends
the new message without rebuilding a prompt from previous exchanges.
After a restart or an idle process exit, opening chat displays saved
answers locally. On the next send, Opus tries to resume the same session.

| Assistant | Live messages | Native resume |
| --- | --- | --- |
| Codex | App Server `turn/start` on a persistent thread | `thread/resume` with the saved thread ID |
| Claude Code | Multiple `stream-json` messages over stdin | `--resume` with the saved session UUID |
| Antigravity, Kimi Code, Gemini CLI, OpenCode | ACP `session/prompt` on one session | `session/resume` or `session/load` when advertised by the installed CLI |

If the link is missing, the CLI lacks resume support or it reports a
missing session before Opus sends the new prompt, Opus can start another
session. It sends the new request and **all saved question and answer pairs**
for this chat in one message. Opus shows the notice
**已用本机问答恢复上下文，先前的附件原文需重新引用。**
Attach any original sources you need again. This recovery cannot restore
raw attachments or skill definitions from the Opus archive.

The complete recovery message must fit in 768 KiB. If it exceeds this
limit, Opus reports the failure and preserves the saved history. Check
that the installed CLI can resume the session or choose **新对话**.
Opus never drops older exchanges to make recovery fit. Login errors and
temporary service failures do not trigger transcript recovery. Opus never
automatically repeats a prompt after an uncertain delivery.

### Process isolation and limits

Rust selects the executable and arguments and gives each chat a stable
empty working directory in the app cache, separate from notes and chat
records. The main window supplies a supported provider, local chat and
request IDs, optional model, effort, speed and skill choices, and message
text. Messages go through stdin. The audience window has no access to
assistant commands.

Opus advertises no filesystem or terminal tools, declines permission
requests and requests plan mode from ACP servers that offer it. Third-party
executables still run with their own settings, plugins and OS permissions.
Use only trusted CLI installations.

One request can run per chat at a time. Opus allows six concurrent requests
including model lookups and keeps up to eight chat processes available.
Opus prioritizes the most recent live chat for each assistant when
reclaiming idle workers. Chat requests time out after 180 seconds and model
lookups after 18 seconds. Opus asks the CLI to interrupt a stopped request and discards
the process if it cannot safely accept another message.

Incoming frames, total incoming traffic per request and completed answers
are bounded at 1 MiB, 16 MiB and 256 KiB respectively. The Codex adapter
can read and discard an oversized `userMessage` echo when its sole text item
matches the prompt exactly. It allows up to twice the prompt size plus 4 KiB for
JSON escaping and metadata. Echoes count toward the total traffic limit.

During ACP `session/load`, the CLI can replay old messages. Opus discards
recognized text for the requested session before it reaches the UI.
Those historical frames have a separate 64 MiB total allowance. Each
decoded user message can contain up to 768 KiB and each historical reply
up to 256 KiB. The encoded frame allowance covers JSON escaping and 4 KiB
of metadata. Other traffic retains the standard limits.

Codex commentary and reasoning stay out of the streaming channel. If an
older client supplies no message phase, text can appear only at item or
turn completion. The validated final result takes precedence over queued
updates. Partial output from an aborted or failed response cannot become
a proposed edit.
