use super::{protocol, AssistantEvent, Failure, Provider, Reply, Task};
use std::env;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;
use tokio::time::timeout;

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
struct Family {
    _job: std::os::windows::io::OwnedHandle,
}
#[cfg(windows)]
impl Family {
    fn own(child: &Child) -> Result<Self, Failure> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        let process = child.raw_handle().ok_or(Failure::Unavailable)?;
        // SAFETY: the child stays alive throughout configuration. OwnedHandle
        // closes the unnamed job exactly once, terminating remaining workers.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(Failure::Unavailable);
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(job.as_raw_handle(), process) == 0
            {
                return Err(Failure::Unavailable);
            }
            Ok(Self { _job: job })
        }
    }
}

pub(super) async fn execute(
    provider: Provider,
    paths: &[PathBuf],
    task: Task<'_>,
    cancel: &mut oneshot::Receiver<()>,
    emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
) -> Result<Reply, Failure> {
    task.validate(provider)?;
    let mut command = resolve(provider, paths).ok_or(Failure::Unavailable)?;
    let dir = tempfile::Builder::new()
        .prefix("opus-chat-")
        .tempdir()
        .map_err(|_| Failure::Unavailable)?;
    let cwd = dir
        .path()
        .canonicalize()
        .map_err(|_| Failure::Unavailable)?;
    command
        .args(provider.args())
        .env(
            "PATH",
            env::join_paths(paths).map_err(|_| Failure::Unavailable)?,
        )
        .env("PWD", &cwd)
        .env_remove("OLDPWD")
        .env_remove("CLAUDECODE")
        .env_remove("CODEX_THREAD_ID")
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if provider == Provider::Claude {
        match &task {
            Task::Models(_) => {
                command.args(["--input-format", "stream-json"]);
            }
            Task::Chat(_, choice) => {
                if !choice.model.is_empty() && choice.model != "default" {
                    command.arg("--model").arg(&choice.model);
                }
                if let Some(level) = &choice.effort {
                    command.arg("--effort").arg(level);
                }
            }
        }
    }
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);

    if cancel.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
        return Err(Failure::Cancelled);
    }
    let mut child = command.spawn().map_err(|_| Failure::Unavailable)?;
    let family = Family::own(&child)?;
    let input = child.stdin.take().ok_or(Failure::Protocol)?;
    let output = child.stdout.take().ok_or(Failure::Protocol)?;
    let mut errors = child.stderr.take().ok_or(Failure::Protocol)?;
    // Drain continuously even when a CLI is very verbose. Retain no stderr,
    // only a coarse failure classification for launch/authentication errors.
    let mut hint = Failure::Protocol;
    let result = {
        let timeout_secs = if matches!(task, Task::Models(_)) {
            18
        } else {
            180
        };
        let request = protocol::run(provider, &cwd, task, BufReader::new(output), input, emit);
        let mut buf = [0u8; 4096];
        let mut errors_open = true;
        let deadline = tokio::time::sleep(Duration::from_secs(timeout_secs));
        tokio::pin!(request, deadline);
        loop {
            tokio::select! {
                biased;
                _ = &mut *cancel => break Err(Failure::Cancelled),
                _ = &mut deadline => break Err(Failure::Timeout),
                result = &mut request => break result,
                n = errors.read(&mut buf), if errors_open => match n {
                    Ok(n) if n > 0 => {
                        let kind = protocol::classify(&String::from_utf8_lossy(&buf[..n]));
                        if matches!(kind, Failure::Auth | Failure::Limit | Failure::ContextTooLong) { hint = kind; }
                    },
                    _ => errors_open = false,
                }
            }
        }
    };
    // A server normally exits on stdin EOF. Give it a bounded opportunity
    // to flush its own state before terminating any remaining workers. Read
    // stderr to EOF first so the group leader's PID cannot be reused yet.
    if !matches!(
        result,
        Err(Failure::Cancelled | Failure::Timeout | Failure::TooLarge)
    ) {
        let drain = async {
            let mut buf = [0; 4096];
            while let Ok(n) = errors.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let kind = protocol::classify(&String::from_utf8_lossy(&buf[..n]));
                if matches!(
                    kind,
                    Failure::Auth | Failure::Limit | Failure::ContextTooLong
                ) {
                    hint = kind;
                }
            }
        };
        let _ = timeout(Duration::from_millis(350), drain).await;
    }
    drop(family);
    let _ = timeout(Duration::from_secs(2), child.wait()).await;
    if result == Err(Failure::Protocol) {
        return Err(hint);
    }
    result
}
