# Document assistant

Click the robot speech bubble below search on the left rail, press
**Cmd+K** on macOS or **Ctrl+K** on Windows/Linux. Chat fills the right
pane. Click the bubble again to close it or **大纲** to return to the
outline. Each panel has its own width. Right-click a selection for
**询问选中内容**. On the welcome screen chat has no active note, so
note edits and automatic attachments are unavailable.

Wide tables in a reply scroll within the chat. Drag the table left or right
to read more columns. Hold **Option** on macOS or **Alt** on Windows/Linux
while dragging to select text. The slider under the table shows the visible
fraction. Hold **Shift** when starting a slider drag for fine control.

## Composer and local skills

The composer folds into one row when it loses focus. Click the field to
resume the draft. Type `/` where you want a skill and filter by name or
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
with that provider. Opus treats them as guidance for this turn, including
its reference follow-ups. It does not run scripts, resolve companion files
or add tools. A changed or missing definition requires reselection. The
combined prompt still has a 768 KiB limit. History can show skill names
but does not store their definitions. Changing agents clears the draft's
skill selections and keeps the surrounding question.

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
  `thread/start` and `turn/start`. The latter also receives `effort`.
  The native adapter reads Fast support from `serviceTiers` (legacy
  `additionalSpeedTiers`) and respects an explicit `features.fast_mode = false`.
  It maps the switch to `serviceTier` on the ephemeral thread and turn,
  using `priority` for Fast and `default` for Standard. If the thread
  does not confirm Fast, Opus stops before sending the prompt. When
  discovery is unavailable, an inherited Fast tier is reset on the turn.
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
the previous model. Recent chats retain the model that started the last turn.
The message bubble contains only your question. For a selected passage,
the scope picker shows a short quote. Long selections show up to five
characters at each end with an ellipsis between them. The assistant
receives the entire selection. The quote and any reference names stay
below the question as they appeared when you sent it.

The waiting indicator varies between short English phrases such as
**Thinking…** and **Pondering…**. For longer waits, the wording changes after every two
passes of the gray shimmer. With reduced motion, the phrase stays still
for the entire wait. The first visible answer text replaces it in place.

## Context ring

Hover over the ring beside Send, click it, or focus it with Tab. Details
appear over the text field inside the composer. Escape closes them.
The ring follows the reported fraction of the context window in use.
The dark tooltip shows the percentages used and remaining, with compact
token counts such as **已用 185k 标记，共 828k**. The accessible name includes
the exact counts and whether they belong to the current or last request.
When the provider omits capacity, the ring stays dashed and the tooltip
shows any available token count without guessing percentages.

The numbers belong to the selected model in this document and conversation.
Each reference follow-up starts a fresh request and replaces the counters.
Draft edits do not trigger network calls. The ring does not estimate
unsent text, sum earlier turns or report the remaining account quota.

- [Codex App Server](https://learn.chatgpt.com/docs/app-server) reports
  `thread/tokenUsage/updated`. Opus reads `last.totalTokens` and
  `modelContextWindow` for the matching thread and turn.
- [Claude Code](https://code.claude.com/docs/en/agent-sdk/typescript)
  reports message usage and a per-model `contextWindow`. Opus counts
  input, cache reads, cache creation and output once for the latest
  main message.
- [ACP](https://agentclientprotocol.com/protocol/v1/schema) adapters use
  the selected session's `usage_update` when available. Support depends
  on the installed CLI and model.

## Ask a question or review changes

1. Choose the quoted selection, **当前文档** or **不附正文**. The default follows
   the active selection. Once a draft targets a selection, clearing that
   selection cannot silently expand the draft to include the entire note.
   **不附正文** leaves out the active note. Start **新对话** to omit earlier
   turns as well.
2. Open a folder. Its top level is the workspace root. Use `@` at the
   caret or the paperclip to select up to four other Markdown files in
   that folder or its subfolders. Unrelated tabs and unsaved untitled
   documents are excluded. A regular question with references defaults to
   **不附正文** unless you selected text or chose another scope. Follow-ups
   in a detached chat keep that scope until you choose a new target. You can
   still attach the current document explicitly or use it as an edit target.
   Click an attachment to preview it locally. Use **Cmd/Ctrl+F** to search.
   **引用选区** limits the reference to the selected **片段**. Use **×** to remove it.
3. Ask a question or describe the edit directly. For example, “这段怎么改更好？”
   asks for advice and “请把这段改得更自然” asks for a replacement.
   **润色选区** and **润色全文** prepare a draft without sending it.
   **Enter** sends, **Shift+Enter** inserts a newline
   and **Esc** in the field cancels generation. Opus checks the final UTF-8
   prompt against a 768 KiB limit, including instructions, question, history,
   chosen text, requested pages and JSON escaping. If the combined
   material exceeds the budget, narrow the references in the preview
   or choose **不附正文**. Opus checks each request and never silently
   truncates the source.
   The selected model can also impose its own token limit.
4. Review the target and the proposed change, then choose **应用修改**.
   **取消** keeps the reply in chat. Ordinary replies can also be copied
   or manually previewed for insertion or replacement.
   A completed edit is a single CodeMirror undo step. It stays unsaved until
   the usual save flow runs. Read-only views and translations support
   questions and copying. Return to editing to apply changes to the source.

### Reply handling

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
If the note has changed, generate the edit again before applying it.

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
The same model, effort and speed apply across rounds. Each CLI call is
independent, so follow-ups include previously requested pages within that
turn and can cost additional quota. Only the final answer enters chat
history and edit review. Reference requests share the same waiting
indicator and never add a read status to the answer. Closing or
switching the workspace clears draft references
and stops outstanding reference requests.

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
identifiers, an optional Codex Fast boolean, and text for a message turn.
Rust owns the executable, arguments and a fresh empty working directory.
Text goes through stdin. No webview-supplied shell command, executable
path, folder, credentials or HTTP listener is needed. Opus advertises no
filesystem or terminal tools,
declines permission requests and requests plan mode from ACP servers that
offer it. These controls do not constitute a system sandbox for third-party
executables. Run only trusted CLI installations. The audience window cannot
invoke any assistant command.

Each assistant CLI call stops after 180 seconds and a model lookup after 18 seconds.
Incoming frames, total incoming traffic and completed answers are bounded
at 1 MiB, 16 MiB and 256 KiB respectively. The Codex adapter can read and
discard an oversized `userMessage` echo when its sole text item matches
the prompt exactly. It allows up to twice the prompt size plus 4 KiB for
JSON escaping and metadata. Echoes count toward the total traffic limit.
Codex commentary and reasoning stay out of the streaming channel. If an
older client supplies no message phase, text can appear only at item or
turn completion. The validated
final result takes precedence over queued updates. Partial output from an
aborted or failed response cannot become a proposed edit.
