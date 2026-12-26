use super::{archive::Store, protocol, AssistantEvent, Choice, Failure, Provider, Reply, Task};
use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::oneshot;
use tokio::time::timeout;

#[cfg(test)]
mod tests;

const CHAT_TIMEOUT: Duration = Duration::from_secs(180);
const INTERRUPT_TIMEOUT: Duration = Duration::from_secs(2);

// Finder launches generally lack npm, Homebrew and ~/.local/bin. Do not
// evaluate shell profiles or resolve executables relative to an open note.
pub(super) fn search_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(home) = home {
        for sub in [
            ".local/bin",
            ".npm-global/bin",
            ".kimi-code/bin",
            ".opencode/bin",
            ".volta/bin",
            ".bun/bin",
            "Library/pnpm",
            "AppData/Roaming/npm",
            "scoop/shims",
        ] {
            paths.push(home.join(sub));
        }
    }
    if let Some(value) = env::var_os("PATH") {
        paths.extend(env::split_paths(&value).filter(|p| p.is_absolute()));
    }
    #[cfg(unix)]
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    #[cfg(target_os = "macos")]
    paths.push(PathBuf::from("/Applications/Codex.app/Contents/Resources"));
    #[cfg(windows)]
    if let Some(app_data) = env::var_os("APPDATA") {
        paths.push(PathBuf::from(app_data).join("npm"));
    }
    paths.retain(|p| p.is_absolute());
    paths
}

fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(windows)]
    path.is_file()
}

fn resolve(provider: Provider, paths: &[PathBuf]) -> Option<Command> {
    // The isolated native test must never call a real CLI, even if one
    // is reachable on the CI worker's inherited PATH.
    #[cfg(feature = "native-e2e")]
    if let Some(scenario) = env::var_os(crate::native_e2e::ENV_SCENARIO) {
        if scenario != "assistant" || provider != Provider::Codex {
            return None;
        }
        let mut fixture = Command::new(env::current_exe().ok()?);
        fixture.arg("--opus-assistant-fixture");
        return Some(fixture);
    }
    let name = provider.command();
    for base in paths {
        #[cfg(unix)]
        let bin = base.join(name);
        #[cfg(windows)]
        let bin = base.join(format!("{name}.exe"));
        if executable(&bin) {
            return Some(Command::new(bin));
        }
        #[cfg(windows)]
        {
            // Never feed a .cmd shim to cmd.exe. Resolve common npm entry
            // points and use the actual Node executable with a fixed script.
            let entry = match provider {
                Provider::Codex => "@openai/codex/bin/codex.js",
                Provider::Gemini => "@google/gemini-cli/bundle/gemini.js",
                Provider::Claude => "@anthropic-ai/claude-code/cli.js",
                Provider::Opencode => "opencode-ai/bin/opencode",
                _ => continue,
            };
            let script = base.join("node_modules").join(entry);
            if script.is_file() {
                if let Some(node) = paths
                    .iter()
                    .map(|p| p.join("node.exe"))
                    .find(|p| executable(p))
                {
                    let mut cmd = Command::new(node);
                    cmd.arg(script);
                    return Some(cmd);
                }
            }
        }
    }
    None
}

// Registration and shutdown share a synchronous lock. A final application
// exit can stop even an in-flight spawn without polling any Tokio tasks.
#[derive(Default)]
pub(super) struct Families(Arc<Mutex<Groups>>);

#[derive(Default)]
struct Groups {
    stopped: bool,
    active: HashMap<u32, Family>,
}

struct Registration {
    groups: Arc<Mutex<Groups>>,
    pid: u32,
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut groups = self.groups.lock().unwrap_or_else(|e| e.into_inner());
        groups.active.remove(&self.pid);
    }
}

// Field order matters. Terminate the whole group and forget its PID before
// Child's destructor can reap the leader and make that PID available again.
struct Worker {
    registration: Registration,
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    errors: Errors,
}

// Drain stderr throughout discovery and across idle periods between turns.
// Retain only an error category, never the CLI's raw diagnostic messages.
struct Errors {
    task: tokio::task::JoinHandle<()>,
    hint: Arc<Mutex<Option<Failure>>>,
}

impl Errors {
    fn drain(mut errors: ChildStderr) -> Self {
        let hint = Arc::new(Mutex::new(None));
        let latest = hint.clone();
        let task = tokio::spawn(async move {
            let mut data = [0; 4096];
            while let Ok(n) = errors.read(&mut data).await {
                if n == 0 {
                    break;
                }
                let kind = protocol::classify(&String::from_utf8_lossy(&data[..n]));
                if matches!(
                    kind,
                    Failure::Auth | Failure::Limit | Failure::ContextTooLong
                ) {
                    *latest.lock().unwrap_or_else(|e| e.into_inner()) = Some(kind);
                }
            }
        });
        Self { task, hint }
    }

    fn classify<T>(&self, result: Result<T, Failure>) -> Result<T, Failure> {
        let hint = self.hint.lock().unwrap_or_else(|e| e.into_inner()).take();
        match result {
            Err(Failure::Protocol) => Err(hint.unwrap_or(Failure::Protocol)),
            other => other,
        }
    }
}

impl Drop for Errors {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Families {
    pub(super) fn stop_all(&self) {
        let mut groups = self.0.lock().unwrap_or_else(|e| e.into_inner());
        groups.stopped = true;
        groups.active.clear();
    }

    fn spawn(&self, mut command: Command) -> Result<Worker, Failure> {
        let mut groups = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if groups.stopped {
            return Err(Failure::Cancelled);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        #[cfg(windows)]
        windows::prepare(&mut command);
        let mut child = command.spawn().map_err(|_| Failure::Unavailable)?;
        let pid = child.id().ok_or(Failure::Unavailable)?;
        groups.active.insert(pid, Family::own(&child)?);
        drop(groups);
        let registration = Registration {
            groups: self.0.clone(),
            pid,
        };
        let input = child.stdin.take().ok_or(Failure::Protocol)?;
        let output = BufReader::new(child.stdout.take().ok_or(Failure::Protocol)?);
        let errors = Errors::drain(child.stderr.take().ok_or(Failure::Protocol)?);
        Ok(Worker {
            registration,
            child,
            input,
            output,
            errors,
        })
    }
}

#[cfg(unix)]
struct Family(libc::pid_t);
#[cfg(unix)]
impl Family {
    fn own(child: &Child) -> Result<Self, Failure> {
        child
            .id()
            .filter(|id| *id > 1)
            .map(|id| Self(id as libc::pid_t))
            .ok_or(Failure::Protocol)
    }
}
#[cfg(unix)]
impl Drop for Family {
    fn drop(&mut self) {
        // SAFETY: process_group(0) made this live, unreaped child its own
        // group leader. Only this invocation and its descendants are targeted.
        unsafe {
            libc::killpg(self.0, libc::SIGKILL);
        }
    }
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::Family;

fn launch(
    provider: Provider,
    paths: &[PathBuf],
    cwd: &Path,
    choice: Option<&Choice>,
    continuous: bool,
    resume: Option<&str>,
) -> Result<Command, Failure> {
    let mut command = resolve(provider, paths).ok_or(Failure::Unavailable)?;
    command
        .args(
            provider
                .args()
                .iter()
                .filter(|arg| !continuous || **arg != "--no-session-persistence"),
        )
        .env(
            "PATH",
            env::join_paths(paths).map_err(|_| Failure::Unavailable)?,
        )
        .env("PWD", cwd)
        .env_remove("OLDPWD")
        .env_remove("CLAUDECODE")
        .env_remove("CODEX_THREAD_ID")
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .current_dir(cwd);
    if provider == Provider::Claude {
        if continuous {
            command
                .env("CLAUDE_CODE_STARTUP_FAILURE_RESULTS", "1")
                .env_remove("CLAUDE_CODE_RESUME_INTERRUPTED_TURN");
        }
        if continuous || choice.is_none() {
            command.args(["--input-format", "stream-json"]);
        }
        if let Some(id) = resume {
            // --resume can also parse a transcript path. Accept only an
            // actual session UUID returned by this installed Claude CLI.
            if !claude_uuid(id) {
                return Err(Failure::ResumeUnavailable);
            }
            command.arg("--resume").arg(id);
        }
        if let Some(choice) = choice {
            if !choice.model.is_empty() && choice.model != "default" {
                command.arg("--model").arg(&choice.model);
            }
            if let Some(level) = &choice.effort {
                command.arg("--effort").arg(level);
            }
        }
    }
    Ok(command)
}

pub(super) fn claude_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

#[cfg(test)]
pub(super) async fn execute(
    provider: Provider,
    paths: &[PathBuf],
    task: Task<'_>,
    cancel: &mut oneshot::Receiver<()>,
    emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
) -> Result<Reply, Failure> {
    Families::default()
        .execute(provider, paths, task, cancel, emit)
        .await
}

impl Families {
    pub(super) async fn execute(
        &self,
        provider: Provider,
        paths: &[PathBuf],
        task: Task<'_>,
        cancel: &mut oneshot::Receiver<()>,
        emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
    ) -> Result<Reply, Failure> {
        task.validate(provider)?;
        let directory = Directory::temporary()?;
        let (choice, limit) = match &task {
            Task::Models(_) => (None, Duration::from_secs(18)),
            Task::Chat(_, choice) => (Some(choice), CHAT_TIMEOUT),
        };
        let command = launch(provider, paths, &directory.path, choice, false, None)?;
        if cancel.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
            return Err(Failure::Cancelled);
        }
        let mut worker = self.spawn(command)?;
        let result = tokio::select! {
            biased;
            _ = cancel => Err(Failure::Cancelled),
            _ = tokio::time::sleep(limit) => Err(Failure::Timeout),
            result = protocol::run(provider, &directory.path, task, worker.output, worker.input, emit) => result,
        };
        // Let a finished CLI flush after stdin EOF, but never wait for the
        // leader (and free its PID) until its registration has been removed.
        if !matches!(
            result,
            Err(Failure::Cancelled | Failure::Timeout | Failure::TooLarge)
        ) {
            let _ = timeout(Duration::from_millis(350), &mut worker.errors.task).await;
        }
        drop(worker.registration);
        let _ = timeout(Duration::from_secs(2), worker.child.wait()).await;
        worker.errors.classify(result)
    }
}

// The same child, buffered reader and empty working directory live across
// user turns. Dropping a session always kills the process family before the
// leader can be reaped, including when a window closes during a request.
pub(super) struct Live {
    worker: Worker,
    directory: Directory,
    session: protocol::Session,
}

struct Directory {
    path: PathBuf,
    _temporary: Option<tempfile::TempDir>,
}

impl Directory {
    fn open(store: Option<&Store>, id: &str) -> Result<Self, Failure> {
        if let Some(store) = store {
            return Ok(Self {
                path: store.directory(id)?,
                _temporary: None,
            });
        }
        Self::temporary()
    }

    fn temporary() -> Result<Self, Failure> {
        let dir = tempfile::Builder::new()
            .prefix("opus-chat-")
            .tempdir()
            .map_err(|_| Failure::Unavailable)?;
        let path = dir
            .path()
            .canonicalize()
            .map_err(|_| Failure::Unavailable)?;
        Ok(Self {
            path,
            _temporary: Some(dir),
        })
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        // A resumed process gets the same path. Never recursively delete
        // files written into a persistent path by a third-party program.
        if self._temporary.is_none() {
            let _ = std::fs::remove_dir(&self.path);
        }
    }
}

impl Families {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn open(
        &self,
        provider: Provider,
        paths: &[PathBuf],
        store: Option<&Store>,
        id: &str,
        choice: &Choice,
        resume: Option<&str>,
        saved: Option<Choice>,
    ) -> Result<Live, Failure> {
        choice.validate(provider)?;
        let directory = Directory::open(store, id)?;
        let command = launch(provider, paths, &directory.path, Some(choice), true, resume)?;
        Ok(Live {
            worker: self.spawn(command)?,
            directory,
            session: protocol::Session::live(resume, saved),
        })
    }
}

impl Live {
    pub(super) fn native_id(&self) -> Option<&str> {
        self.session.native_id()
    }

    pub(super) fn confirmed_acp_choice(&self, requested: &Choice) -> Option<Choice> {
        self.session.confirmed_acp_choice(requested)
    }

    pub(super) fn reusable(&self) -> bool {
        self.session.reusable()
    }

    pub(super) async fn closed(&mut self) -> bool {
        // A queued notification can hide EOF in the Tokio reader. Check
        // the underlying pipe without consuming frames or reaping the PID.
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let mut fd = libc::pollfd {
                fd: self.worker.output.get_ref().as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: fd is borrowed from the live child pipe for this call.
            if unsafe { libc::poll(&mut fd, 1, 0) } > 0
                && fd.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0
            {
                return true;
            }
        }
        #[cfg(windows)]
        if windows::exited(&self.worker.child) {
            return true;
        }
        tokio::select! {
            biased;
            value = self.worker.output.fill_buf() => !matches!(value, Ok(data) if !data.is_empty()),
            _ = std::future::ready(()) => false,
        }
    }

    pub(super) async fn chat(
        &mut self,
        provider: Provider,
        prompt: &str,
        choice: Choice,
        cancel: &mut oneshot::Receiver<()>,
        mut emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
    ) -> Result<String, Failure> {
        let (interrupt, mut signal) = oneshot::channel();
        let (disconnect, mut lost) = oneshot::channel();
        let mut disconnect = Some(disconnect);
        let request = self.session.chat(
            provider,
            &self.directory.path,
            prompt,
            choice,
            &mut self.worker.output,
            &mut self.worker.input,
            |event| {
                let result = emit(event);
                if result == Err(Failure::Cancelled) {
                    if let Some(sender) = disconnect.take() {
                        let _ = sender.send(());
                    }
                }
                result
            },
            &mut signal,
        );
        tokio::pin!(request);
        let (result, interrupted) = tokio::select! {
            biased;
            _ = cancel => (Err(Failure::Cancelled), true),
            _ = &mut lost => (Err(Failure::Cancelled), true),
            result = &mut request => (result, false),
            _ = tokio::time::sleep(CHAT_TIMEOUT) => (Err(Failure::Timeout), true),
        };
        // Never poll a completed request a second time, including when
        // cancellation was initiated by the provider.
        if interrupted && interrupt.send(()).is_ok() {
            let _ = timeout(INTERRUPT_TIMEOUT, &mut request).await;
        }
        self.worker.errors.classify(result)
    }
}
