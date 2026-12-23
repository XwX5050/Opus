//! A turn owns its CLI, working directory and stream. Only a fixed provider,
//! validated model selection, run ID and approved text cross the boundary.
mod models;
use models::{Catalog, Choice, Reply, Task};
mod process;
mod protocol;
mod skills;
mod usage;
use usage::ContextUsage;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, MutexGuard};
use tauri::Manager;
use tokio::sync::oneshot;

const MAX_PROMPT_BYTES: usize = 768 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Claude,
    Antigravity,
    Kimi,
    Gemini,
    Opencode,
}

impl Provider {
    #[cfg(test)]
    const ALL: [Self; 6] = [
        Self::Codex,
        Self::Claude,
        Self::Antigravity,
        Self::Kimi,
        Self::Gemini,
        Self::Opencode,
    ];

    fn command(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::Antigravity => "agy",
            Self::Kimi => "kimi",
            Self::Gemini => "gemini",
            Self::Opencode => "opencode",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Self::Codex => &[
                "app-server",
                "-c",
                "features.shell_tool=false",
                "-c",
                "features.hooks=false",
                "-c",
                "features.plugins=false",
                "-c",
                "features.multi_agent=false",
                "-c",
                "mcp_servers={}",
                "-c",
                "web_search=\"disabled\"",
                "-c",
                "sandbox_mode=\"read-only\"",
            ],
            Self::Claude => &[
                "-p",
                "--verbose",
                "--output-format",
                "stream-json",
                "--include-partial-messages",
                "--tools",
                "",
                "--strict-mcp-config",
                "--no-session-persistence",
                "--permission-mode",
                "dontAsk",
                "--disable-slash-commands",
                "--setting-sources",
                "user",
                "--settings",
                r#"{"disableAllHooks":true}"#,
            ],
            Self::Antigravity => &["acp", "--sandbox", "--include-default-customizations=false"],
            Self::Kimi => &["acp"],
            Self::Gemini => &["--acp"],
            Self::Opencode => &["acp", "--pure"],
        }
    }
}

// Do not pass through raw CLI messages: even error envelopes may contain
// credentials, paths, a request body or a dump of inherited configuration.
#[derive(Debug, PartialEq, Eq, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Failure {
    Unavailable,
    Busy,
    Invalid,
    Selection,
    FastUnavailable,
    SkillUnavailable,
    Protocol,
    Provider,
    Auth,
    Limit,
    ContextTooLong,
    Empty,
    Truncated,
    Timeout,
    Cancelled,
    TooLarge,
}

#[derive(Default)]
pub struct Runs(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    active: HashMap<String, oneshot::Sender<()>>,
    // Cancellation can win the race with registration over IPC.
    cancelled: VecDeque<String>,
}

struct Turn<'a> {
    runs: &'a Runs,
    id: &'a str,
    cancel: oneshot::Receiver<()>,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.runs.lock().active.remove(self.id);
    }
}

impl Runs {
    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn start<'a>(&'a self, id: &'a str) -> Result<Turn<'a>, Failure> {
        if id.is_empty() || id.len() > 96 {
            return Err(Failure::Invalid);
        }
        let mut registry = self.lock();
        if registry.cancelled.iter().any(|s| s == id) {
            return Err(Failure::Cancelled);
        }
        if registry.active.contains_key(id) || registry.active.len() >= 6 {
            return Err(Failure::Busy);
        }
        let (sender, cancel) = oneshot::channel();
        registry.active.insert(id.to_owned(), sender);
        Ok(Turn {
            runs: self,
            id,
            cancel,
        })
    }

    fn cancel(&self, id: &str) {
        if id.is_empty() || id.len() > 96 {
            return;
        }
        let mut registry = self.lock();
        if let Some(sender) = registry.active.remove(id) {
            let _ = sender.send(());
        }
        if registry.cancelled.len() >= 128 {
            registry.cancelled.pop_front();
        }
        registry.cancelled.push_back(id.to_owned());
    }

    pub fn stop_all(&self) {
        for (_, sender) in self.lock().active.drain() {
            let _ = sender.send(());
        }
    }
}

#[tauri::command]
pub fn cancel_assistant(runs: tauri::State<'_, Runs>, run_id: String) {
    runs.cancel(&run_id)
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum AssistantEvent {
    Text(String),
    Usage(ContextUsage),
}

#[derive(Serialize)]
pub struct AssistantReply {
    text: String,
    usage: Option<ContextUsage>,
}

fn assistant_home(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    // Windows' known profile folder ignores the isolated test HOME.
    #[cfg(feature = "native-e2e")]
    if std::env::var_os(crate::native_e2e::ENV_SCENARIO).is_some() {
        return std::env::var_os("HOME").map(std::path::PathBuf::from);
    }
    app.path().home_dir().ok()
}

/// Local metadata only. Opening the menu never starts a CLI.
#[tauri::command]
pub async fn assistant_skills(
    app: tauri::AppHandle,
    provider: Provider,
) -> Result<Vec<skills::Skill>, Failure> {
    let home = assistant_home(&app).ok_or(Failure::SkillUnavailable)?;
    tokio::task::spawn_blocking(move || skills::list(&home, provider))
        .await
        .map_err(|_| Failure::SkillUnavailable)?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_assistant(
    app: tauri::AppHandle,
    runs: tauri::State<'_, Runs>,
    run_id: String,
    provider: Provider,
    prompt: String,
    selection: Option<Choice>,
    skill_ids: Option<Vec<String>>,
    on_delta: tauri::ipc::Channel<AssistantEvent>,
) -> Result<AssistantReply, Failure> {
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err(Failure::ContextTooLong);
    }
    if prompt.trim().is_empty() {
        return Err(Failure::Invalid);
    }
    let mut turn = runs.start(&run_id)?;
    let home = assistant_home(&app);
    let paths = process::search_paths(home.as_deref());
    let prompt = if let Some(ids) = skill_ids.filter(|ids| !ids.is_empty()) {
        let home = home.ok_or(Failure::SkillUnavailable)?;
        let expanded = tokio::task::spawn_blocking(move || {
            skills::with_instructions(&home, provider, &ids, prompt)
        });
        tokio::select! {
            _ = &mut turn.cancel => return Err(Failure::Cancelled),
            result = expanded => result.map_err(|_| Failure::SkillUnavailable)??,
        }
    } else {
        prompt
    };
    let mut usage = None;
    let text = process::execute(
        provider,
        &paths,
        Task::Chat(&prompt, selection.unwrap_or_default()),
        &mut turn.cancel,
        |event| {
            if let AssistantEvent::Usage(sample) = &event {
                usage = Some(*sample);
            }
            on_delta.send(event).map_err(|_| Failure::Cancelled)
        },
    )
    .await?
    .text()?;
    // The invocation result may arrive before the last channel event.
    Ok(AssistantReply { text, usage })
}

/// Reads just the chosen CLI's capabilities. This command never receives a
/// document or a prompt and cannot send a chat turn.
#[tauri::command]
pub async fn assistant_models(
    app: tauri::AppHandle,
    runs: tauri::State<'_, Runs>,
    run_id: String,
    provider: Provider,
    model: Option<String>,
) -> Result<Catalog, Failure> {
    let mut turn = runs.start(&run_id)?;
    let paths = process::search_paths(app.path().home_dir().ok().as_deref());
    process::execute(
        provider,
        &paths,
        Task::Models(model),
        &mut turn.cancel,
        |_| Ok(()),
    )
    .await?
    .models()
}
