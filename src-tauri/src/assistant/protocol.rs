//! Minimal stdio clients. Native session IDs never cross IPC. Only the CLI
//! itself can read its session files or access its credentials.
//! Ignore unrecognized notifications. Never render reasoning or raw tool output.
use super::{
    models, usage::ClaudeUsage, AssistantEvent, Catalog, Choice, ContextUsage, Failure, Provider,
    Reply, Task, MAX_PROMPT_BYTES,
};
use serde_json::{json, Value};
use std::path::Path;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::oneshot;

mod acp;
mod claude;
mod codex;
#[cfg(test)]
mod tests;

const MAX_FRAME: usize = 1024 * 1024;
const MAX_WIRE: usize = 16 * MAX_FRAME;
pub(super) const MAX_ANSWER: usize = 256 * 1024;
const MAX_REPLAY: usize = 64 * MAX_FRAME;

// An ASCII control byte can occupy six bytes as a JSON Unicode escape.
fn replay_frame_limit(text_bytes: usize) -> usize {
    6 * text_bytes + 4096
}

// Bound to a single child. Restoring a stored ID is a fresh handshake, while
// successive calls on a live process skip the handshake and use its context.
#[derive(Default)]
pub(super) struct Session {
    provider: Option<Provider>,
    id: Option<String>,
    // Only a continuous pipe can have bytes queued before the next turn.
    idle_frame: Option<Vec<u8>>,
    rpc: u64,
    fast_model: Option<String>,
    acp: Value,
    acp_choice: Option<Choice>,
    claude: Option<Choice>,
    desynchronized: bool,
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 512 && id.trim() == id && !id.chars().any(char::is_control)
}

impl Session {
    pub(super) fn live(resume: Option<&str>, saved: Option<Choice>) -> Self {
        let mut session = resume
            .map(|id| Self::restore(id.to_owned()))
            .unwrap_or_default();
        session.idle_frame = Some(Vec::new());
        session.acp_choice = saved;
        session
    }

    pub(super) fn restore(id: String) -> Self {
        Self {
            id: Some(id),
            ..Self::default()
        }
    }

    pub(super) fn native_id(&self) -> Option<&str> {
        self.id.as_deref().filter(|id| valid_id(id))
    }

    fn remember(&mut self, id: &Value) -> Result<(), Failure> {
        let id = id
            .as_str()
            .filter(|id| valid_id(id))
            .ok_or(Failure::Protocol)?;
        if let Some(existing) = self.id.as_deref() {
            if existing != id {
                return Err(Failure::Protocol);
            }
        } else {
            self.id = Some(id.to_owned());
        }
        Ok(())
    }

    // The handshake reserves IDs 1 and 2. Never reuse a live request ID,
    // including after an interrupt whose response may arrive late.
    fn next_request(&mut self) -> u64 {
        self.rpc += 1;
        self.rpc + 2
    }

    pub(super) fn reusable(&self) -> bool {
        !self.desynchronized
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn chat(
        &mut self,
        provider: Provider,
        cwd: &Path,
        prompt: &str,
        choice: Choice,
        read: impl AsyncBufRead + Unpin,
        write: impl AsyncWrite + Unpin,
        emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
        cancel: &mut oneshot::Receiver<()>,
    ) -> Result<String, Failure> {
        choice.validate(provider)?;
        if self.desynchronized || self.provider.is_some_and(|p| p != provider) {
            return Err(Failure::Protocol);
        }
        if self.id.is_some() && self.native_id().is_none() {
            self.desynchronized = true;
            return Err(Failure::ResumeUnavailable);
        }
        if cancel.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
            // An uninitialized child may already have launch-time model
            // arguments. A later request can choose a different model.
            self.desynchronized = self.provider.is_none();
            return Err(Failure::Cancelled);
        }
        // Dropping this future on a hard timeout must invalidate the pipes.
        self.desynchronized = true;
        let mut wire = Wire::new(provider, read, write, emit, Some(cancel));
        let result = wire
            .dispatch(self, cwd, Task::Chat(prompt, choice))
            .await
            .and_then(Reply::text);
        if let Some(frame) = &mut self.idle_frame {
            *frame = std::mem::take(&mut wire.idle_frame);
        }
        self.desynchronized = !wire.synchronized
            || matches!(
                result,
                Err(Failure::Protocol | Failure::TooLarge | Failure::Timeout)
            );
        if wire.is_cancelled() {
            Err(Failure::Cancelled)
        } else {
            result
        }
    }
}

pub(super) fn classify(raw: &str) -> Failure {
    let lower = raw.to_ascii_lowercase();
    let has = |terms: &[&str]| terms.iter().any(|s| lower.contains(s));
    // Token counts can contain the digits of HTTP statuses, e.g. 142901.
    let status = |code: &str| {
        lower
            .split(|c: char| !c.is_ascii_digit())
            .any(|s| s == code)
    };
    if has(&[
        "context_length_exceeded",
        "contextwindowexceeded",
        "context_window_exceeded",
        "maximum context length",
        "exceeds the context window",
        "exceeds the model's context",
        "prompt is too long",
        "prompt too long",
        "input is too long",
        "input too long",
        "输入内容过长",
        "上下文过长",
    ]) {
        Failure::ContextTooLong
    } else if status("429")
        || has(&[
            "rate_limit",
            "rate limit",
            "usage limit",
            "too many requests",
            "quota",
            "insufficient balance",
            "配额",
            "额度",
        ])
    {
        Failure::Limit
    } else if status("401")
        || has(&[
            "unauthorized",
            "login",
            "log in",
            "sign in",
            "not logged",
            "authentication",
            "auth_required",
            "api key",
            "api_key",
            "登录",
        ])
    {
        Failure::Auth
    } else {
        Failure::Provider
    }
}

fn checked(answer: String) -> Result<String, Failure> {
    if answer.len() > MAX_ANSWER {
        Err(Failure::TooLarge)
    } else if answer.trim().is_empty() {
        Err(Failure::Empty)
    } else {
        Ok(answer)
    }
}

// Codex echoes the prompt inside JSON. A heavily escaped prompt can fit
// run_assistant but produce a userMessage larger than an answer frame.
// Only exact copies of our input get this exception on an active turn.
fn prompt_echo(data: &[u8], prompt: &str) -> bool {
    let Ok(packet) = serde_json::from_slice::<Value>(data) else {
        return false;
    };
    let item = &packet["params"]["item"];
    packet.get("id").is_none()
        && matches!(
            packet["method"].as_str(),
            Some("item/started" | "item/completed")
        )
        && item["type"] == "userMessage"
        && item["content"].as_array().is_some_and(|parts| {
            parts.len() == 1 && parts[0]["type"] == "text" && parts[0]["text"] == prompt
        })
}

// A load can replay an entire escaped prompt in one update. Project only
// the fields needed to discard it, without materializing arbitrary metadata.
fn replay_text(data: &[u8], id: &str) -> bool {
    use serde::Deserialize;
    use std::borrow::Cow;

    // A notification has no ID field, including an explicit null ID.
    fn reject_id<'de, D: serde::Deserializer<'de>>(_: D) -> Result<(), D::Error> {
        Err(serde::de::Error::custom("expected a notification"))
    }

    #[derive(Deserialize)]
    struct Notification<'a> {
        #[serde(rename = "id", default, deserialize_with = "reject_id")]
        _id: (),
        method: &'a str,
        #[serde(borrow)]
        params: Params<'a>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Params<'a> {
        #[serde(borrow)]
        session_id: Cow<'a, str>,
        #[serde(borrow)]
        update: Update<'a>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Update<'a> {
        session_update: &'a str,
        #[serde(borrow)]
        content: Content<'a>,
    }
    #[derive(Deserialize)]
    struct Content<'a> {
        #[serde(rename = "type")]
        kind: &'a str,
        #[serde(borrow)]
        text: Cow<'a, str>,
    }

    let Ok(packet) = serde_json::from_slice::<Notification>(data) else {
        return false;
    };
    let update = packet.params.update;
    let len = update.content.text.len();
    packet.method == "session/update"
        && packet.params.session_id == id
        && update.content.kind == "text"
        && data.len() <= replay_frame_limit(len)
        && match update.session_update {
            "user_message_chunk" => len <= MAX_PROMPT_BYTES,
            "agent_message_chunk" => len <= MAX_ANSWER,
            _ => false,
        }
}

struct Wire<'a, R, W, F> {
    provider: Provider,
    read: R,
    write: Option<W>,
    emit: F,
    received: usize,
    replayed: usize,
    emitted: usize,
    idle_frame: Vec<u8>,
    streamed: String,
    last_usage: Option<ContextUsage>,
    codex_prompt: Option<&'a str>,
    cancel: Option<&'a mut oneshot::Receiver<()>>,
    cancelled: bool,
    interrupt: Option<Value>,
    synchronized: bool,
}

impl<
        'a,
        R: AsyncBufRead + Unpin,
        W: AsyncWrite + Unpin,
        F: FnMut(AssistantEvent) -> Result<(), Failure>,
    > Wire<'a, R, W, F>
{
    fn new(
        provider: Provider,
        read: R,
        write: W,
        emit: F,
        cancel: Option<&'a mut oneshot::Receiver<()>>,
    ) -> Self {
        Self {
            provider,
            read,
            write: Some(write),
            emit,
            received: 0,
            replayed: 0,
            emitted: 0,
            idle_frame: Vec::new(),
            streamed: String::new(),
            last_usage: None,
            codex_prompt: None,
            cancel,
            cancelled: false,
            interrupt: None,
            synchronized: false,
        }
    }

    async fn dispatch(
        &mut self,
        session: &mut Session,
        cwd: &Path,
        task: Task<'a>,
    ) -> Result<Reply, Failure> {
        if session.provider.is_some() {
            if let Some(frame) = &mut session.idle_frame {
                let pending = std::mem::take(frame);
                self.drain_idle(session, pending).await?;
            }
        }
        match self.provider {
            Provider::Codex => self.codex(session, cwd, task).await,
            Provider::Claude => match task {
                Task::Models(_) => self.claude_models().await.map(Reply::Models),
                Task::Chat(prompt, choice) => {
                    self.claude(session, prompt, choice).await.map(Reply::Text)
                }
            },
            _ => self.acp(session, self.provider, cwd, task).await,
        }
    }

    fn persistent(&self) -> bool {
        self.cancel.is_some()
    }

    fn is_cancelled(&mut self) -> bool {
        if !self.cancelled {
            self.cancelled = self
                .cancel
                .as_deref_mut()
                .is_some_and(|rx| rx.try_recv() != Err(oneshot::error::TryRecvError::Empty));
        }
        self.cancelled
    }

    // Preserve one-shot request numbers for standalone discovery clients.
    fn rpc_id(&self, session: &mut Session, once: u64) -> u64 {
        if self.persistent() {
            session.next_request()
        } else {
            once
        }
    }

    fn event(&mut self, event: AssistantEvent) -> Result<(), Failure> {
        if self.is_cancelled() {
            return Ok(());
        }
        // Some providers split a turn across several message items.
        // Clearing an item buffer must not reset the webview output bound.
        if let AssistantEvent::Text(text) = &event {
            self.emitted += text.len();
            if self.emitted > MAX_ANSWER {
                return Err(Failure::TooLarge);
            }
        }
        match (self.emit)(event) {
            Err(Failure::Cancelled) if self.cancel.is_some() => {
                self.cancelled = true;
                Ok(())
            }
            result => result,
        }
    }

    fn usage(&mut self, sample: Option<ContextUsage>) -> Result<(), Failure> {
        if let Some(usage) = sample.filter(|s| Some(*s) != self.last_usage) {
            self.last_usage = Some(usage);
            self.event(AssistantEvent::Usage(usage))?;
        }
        Ok(())
    }

    fn append(&mut self, s: &str) -> Result<(), Failure> {
        if self.streamed.len() + s.len() > MAX_ANSWER {
            return Err(Failure::TooLarge);
        }
        self.streamed.push_str(s);
        Ok(())
    }

    fn delta(&mut self, value: &Value) -> Result<(), Failure> {
        let s = value.as_str().ok_or(Failure::Protocol)?;
        if !s.is_empty() && !self.is_cancelled() {
            self.append(s)?;
            self.event(AssistantEvent::Text(s.to_owned()))?;
        }
        Ok(())
    }

    async fn send(&mut self, packet: Value) -> Result<(), Failure> {
        let mut data = packet.to_string().into_bytes();
        data.push(b'\n');
        let write = self.write.as_mut().ok_or(Failure::Protocol)?;
        write
            .write_all(&data)
            .await
            .map_err(|_| Failure::Protocol)?;
        write.flush().await.map_err(|_| Failure::Protocol)
    }

    // A cancellation received during startup or reconfiguration must not
    // accidentally submit a prompt after the control reply arrives.
    async fn submit(&mut self, packet: Value) -> Result<(), Failure> {
        if self.is_cancelled() {
            self.synchronized = true;
            return Err(Failure::Cancelled);
        }
        self.synchronized = false;
        self.send(packet).await
    }

    async fn read_frame(&mut self, data: &mut Vec<u8>, limit: usize) -> Result<(), Failure> {
        loop {
            if data.len() >= limit {
                return Err(Failure::TooLarge);
            }
            if self.cancelled {
                if let Some(packet) = self.interrupt.take() {
                    self.send(packet).await?;
                }
            }
            // read_until is cancel-safe: retain bytes from a partially read
            // line, and count those bytes toward the same frame limit.
            let mut read = (&mut self.read).take((limit + 1 - data.len()) as u64);
            let bytes =
                if let Some(cancel) = self.cancel.as_deref_mut().filter(|_| !self.cancelled) {
                    tokio::select! {
                        biased;
                        _ = cancel => {
                            self.cancelled = true;
                            continue;
                        }
                        result = read.read_until(b'\n', data) => result,
                    }
                } else {
                    read.read_until(b'\n', data).await
                }
                .map_err(|_| Failure::Protocol)?;
            if data.len() > limit {
                return Err(Failure::TooLarge);
            }
            if bytes == 0 || data.last() != Some(&b'\n') {
                return Err(Failure::Protocol);
            }
            return Ok(());
        }
    }

    // ACP and Claude notifications need not carry a turn ID. Deny pending
    // server requests, but never attribute bytes already on the pipe to a
    // prompt that has not been sent yet. Do not wait for the peer to write.
    async fn drain_idle(
        &mut self,
        session: &mut Session,
        mut data: Vec<u8>,
    ) -> Result<(), Failure> {
        loop {
            let complete = !self.is_cancelled()
                && tokio::select! {
                    biased;
                    frame = self.read_frame(&mut data, MAX_FRAME) => { frame?; true },
                    _ = std::future::ready(()) => false,
                };
            if !complete {
                // read_until may have consumed part of a frame. Keep it
                // even when a rejected selection delays the next read.
                if !data.is_empty() {
                    // A fragmented settings update cannot confirm Fast.
                    session.fast_model = None;
                    self.idle_frame = data;
                }
                if self.is_cancelled() {
                    self.synchronized = true;
                    return Err(Failure::Cancelled);
                }
                return Ok(());
            }
            if let Some(msg) = self.decode(&data).await? {
                if self.provider == Provider::Codex {
                    session.observe_codex_settings(&msg);
                } else if self.provider != Provider::Claude {
                    if let Some(update) = session.acp_update(&msg) {
                        session.acp_state_update(update);
                    }
                }
            }
            data.clear();
        }
    }

    async fn next(&mut self) -> Result<Value, Failure> {
        // Quotes and backslashes can each double in size, plus the envelope.
        let limit = self
            .codex_prompt
            .map_or(MAX_FRAME, |prompt| MAX_FRAME.max(2 * prompt.len() + 4096));
        let mut data = std::mem::take(&mut self.idle_frame);
        loop {
            let stale = !data.is_empty();
            self.read_frame(&mut data, if stale { MAX_FRAME } else { limit })
                .await?;
            if let Some(msg) = self.decode(&data).await? {
                if !stale {
                    return Ok(msg);
                }
            }
            data.clear();
        }
    }

    // Only session/load may replay history. All other packets, including
    // server requests and the response, retain the ordinary wire budget.
    async fn next_acp_load(&mut self, id: &str) -> Result<Value, Failure> {
        let mut data = Vec::new();
        loop {
            data.clear();
            self.read_frame(&mut data, replay_frame_limit(MAX_PROMPT_BYTES))
                .await?;
            if replay_text(&data, id) {
                self.replayed += data.len();
                if self.replayed > MAX_REPLAY {
                    return Err(Failure::TooLarge);
                }
            } else if let Some(msg) = self.decode(&data).await? {
                return Ok(msg);
            }
        }
    }

    async fn decode(&mut self, data: &[u8]) -> Result<Option<Value>, Failure> {
        self.received += data.len();
        if self.received > MAX_WIRE {
            return Err(Failure::TooLarge);
        }
        if data.len() > MAX_FRAME {
            if self
                .codex_prompt
                .is_some_and(|text| prompt_echo(data, text))
            {
                return Ok(None);
            }
            return Err(Failure::TooLarge);
        }
        // A launcher may print a banner. Ignore it, but fail closed on
        // malformed JSON rather than lose part of a proposed edit.
        if data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
            return Ok(None);
        }
        let msg: Value = serde_json::from_slice(data).map_err(|_| Failure::Protocol)?;
        if msg["type"] == "control_request" {
            self.deny_claude_control(&msg).await?;
            return Ok(None);
        }
        if let (Some(id), Some(method)) = (msg.get("id"), msg.get("method")) {
            if !id.is_i64() && !id.is_u64() && !id.as_str().is_some_and(valid_id) {
                return Err(Failure::Protocol);
            }
            // Opus grants no editor filesystem, terminal, network or
            // tool permissions. Edits must pass through preview.
            let response = match method.as_str().ok_or(Failure::Protocol)? {
                "session/request_permission" => {
                    json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
                }
                "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                    json!({"id":id,"result":{"decision":"decline"}})
                }
                "item/permissions/requestApproval" => {
                    json!({"id":id,"result":{"permissions":{},"scope":"turn"}})
                }
                _ => {
                    json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client method"}})
                }
            };
            self.send(response).await?;
            return Ok(None);
        }
        Ok(Some(msg))
    }

    fn response(&self, mut msg: Value) -> Result<Value, Failure> {
        if let Some(error) = msg.get("error").filter(|e| !e.is_null()) {
            // ACP reserves -32000 for authentication. App Server uses
            // JSON-RPC's application error range for its own failures.
            if !matches!(self.provider, Provider::Codex | Provider::Claude)
                && error["code"] == -32000
            {
                return Err(Failure::Auth);
            }
            return Err(classify(&error.to_string()));
        }
        msg.get_mut("result")
            .map(Value::take)
            .ok_or(Failure::Protocol)
    }

    async fn expect(&mut self, id: u64) -> Result<Value, Failure> {
        loop {
            let msg = self.next().await?;
            if msg["id"] == id {
                return self.response(msg);
            }
        }
    }
}

pub(super) async fn run(
    provider: Provider,
    cwd: &Path,
    task: Task<'_>,
    read: impl AsyncBufRead + Unpin,
    write: impl AsyncWrite + Unpin,
    emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
) -> Result<Reply, Failure> {
    Wire::new(provider, read, write, emit, None)
        .dispatch(&mut Session::default(), cwd, task)
        .await
}
