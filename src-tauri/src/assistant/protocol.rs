//! Minimal stdio clients. No server sockets, session files or credential APIs.
//! Ignore unrecognized notifications. Never render reasoning or raw tool output.
use super::{
    models, usage::ClaudeUsage, AssistantEvent, Catalog, ContextUsage, Failure, Provider, Reply,
    Task,
};
use serde_json::{json, Value};
use std::path::Path;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const MAX_FRAME: usize = 1024 * 1024;
const MAX_WIRE: usize = 16 * MAX_FRAME;
const MAX_ANSWER: usize = 256 * 1024;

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
// The only over-limit packets we discard are exact copies of our own input.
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

struct Wire<'a, R, W, F> {
    read: R,
    write: Option<W>,
    emit: F,
    received: usize,
    streamed: String,
    last_usage: Option<ContextUsage>,
    codex_prompt: Option<&'a str>,
}

impl<
        R: AsyncBufRead + Unpin,
        W: AsyncWrite + Unpin,
        F: FnMut(AssistantEvent) -> Result<(), Failure>,
    > Wire<'_, R, W, F>
{
    fn usage(&mut self, sample: Option<ContextUsage>) -> Result<(), Failure> {
        if let Some(usage) = sample.filter(|s| Some(*s) != self.last_usage) {
            self.last_usage = Some(usage);
            (self.emit)(AssistantEvent::Usage(usage))?;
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
        if let Some(s) = value.as_str().filter(|s| !s.is_empty()) {
            self.append(s)?;
            (self.emit)(AssistantEvent::Text(s.to_owned()))?;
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

    async fn next(&mut self) -> Result<Value, Failure> {
        // Quotes and backslashes can each double in size, plus the envelope.
        let limit = self
            .codex_prompt
            .map_or(MAX_FRAME, |prompt| MAX_FRAME.max(2 * prompt.len() + 4096));
        let mut data = Vec::new();
        loop {
            data.clear();
            let n = (&mut self.read)
                .take(limit as u64 + 1)
                .read_until(b'\n', &mut data)
                .await
                .map_err(|_| Failure::Protocol)?;
            if n == 0 {
                return Err(Failure::Protocol);
            }
            self.received += n;
            if n > limit || self.received > MAX_WIRE {
                return Err(Failure::TooLarge);
            }
            if n > MAX_FRAME {
                if self
                    .codex_prompt
                    .is_some_and(|text| prompt_echo(&data, text))
                {
                    continue;
                }
                return Err(Failure::TooLarge);
            }
            // A launcher may print a banner. Ignore it, but fail closed on
            // malformed JSON rather than lose part of a proposed edit.
            if data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
                continue;
            }
            let msg: Value = serde_json::from_slice(&data).map_err(|_| Failure::Protocol)?;
            if msg.get("id").is_some() {
                if let Some(method) = msg["method"].as_str() {
                    // Opus grants no editor filesystem, terminal, network or
                    // tool permissions. Edits must pass through preview.
                    let id = &msg["id"];
                    let response = match method {
                        "session/request_permission" => {
                            json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"cancelled"}}})
                        }
                        "item/commandExecution/requestApproval"
                        | "item/fileChange/requestApproval" => {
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
                    continue;
                }
                if let Some(error) = msg.get("error").filter(|e| !e.is_null()) {
                    if error["code"] == -32000 {
                        return Err(Failure::Auth);
                    }
                    return Err(classify(&error.to_string()));
                }
            }
            return Ok(msg);
        }
    }

    async fn expect(&mut self, id: u32) -> Result<Value, Failure> {
        loop {
            let mut msg = self.next().await?;
            if msg["id"] == id {
                return Ok(msg["result"].take());
            }
        }
    }

    async fn set_acp_option(
        &mut self,
        rpc_id: u32,
        session: &mut Value,
        kind: &str,
        value: &str,
    ) -> Result<(), Failure> {
        let id = session["sessionId"].as_str().ok_or(Failure::Protocol)?;
        let Some(control) = models::option(session, kind) else {
            if kind != "model" {
                return Err(Failure::Selection);
            }
            // Older ACP servers expose only the model extension.
            self.send(
                json!({"jsonrpc":"2.0","id":rpc_id,"method":"session/set_model",
                "params":{"sessionId":id,"modelId":value}}),
            )
            .await?;
            self.expect(rpc_id).await?;
            session["models"]["currentModelId"] = json!(value);
            return Ok(());
        };
        self.send(
            json!({"jsonrpc":"2.0","id":rpc_id,"method":"session/set_config_option",
            "params":{"sessionId":id,"configId":control["id"],"value":value}}),
        )
        .await?;
        let mut result = self.expect(rpc_id).await?;
        // Model changes can invalidate every other option. Use the new
        // control set, never the previous model's thinking levels.
        if !result["configOptions"].is_array() {
            return Err(Failure::Protocol);
        }
        session["configOptions"] = result["configOptions"].take();
        if !models::option(session, kind).is_some_and(|v| v["currentValue"] == value) {
            return Err(Failure::Selection);
        }
        Ok(())
    }

    async fn acp(&mut self, cwd: &Path, task: Task<'_>) -> Result<Reply, Failure> {
        self.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":1,"clientInfo":{"name":"opus","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{}
        }})).await?;
        if self.expect(1).await?["protocolVersion"] != 1 {
            return Err(Failure::Protocol);
        }
        self.send(json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":cwd,"mcpServers":[]}})).await?;
        let mut session = self.expect(2).await?;
        let id = session["sessionId"]
            .as_str()
            .ok_or(Failure::Protocol)?
            .to_owned();
        let mut catalog = Catalog::acp(&session);
        if let Some(model) = task.model() {
            if catalog.model(model).is_none() {
                return Err(Failure::Selection);
            }
            if catalog.current_model != model {
                self.set_acp_option(5, &mut session, "model", model).await?;
                catalog = Catalog::acp(&session);
            }
        }
        let Task::Chat(prompt, choice) = task else {
            return Ok(Reply::Models(catalog));
        };
        if let Some(effort) = choice.effort {
            let model = catalog.model(&choice.model).ok_or(Failure::Selection)?;
            if !model.efforts.iter().any(|e| e.id == effort) {
                return Err(Failure::Selection);
            }
            if model.default_effort.as_ref() != Some(&effort) {
                self.set_acp_option(6, &mut session, "thought_level", &effort)
                    .await?;
            }
        }
        let modes = &session["modes"];
        // When available, prefer plan mode even if the user's last interactive
        // conversation had automatic approval enabled.
        if let Some(mode) = modes["availableModes"].as_array().and_then(|ms| {
            ms.iter()
                .filter_map(|m| m["id"].as_str())
                .find(|s| s.eq_ignore_ascii_case("plan"))
        }) {
            if modes["currentModeId"] != mode {
                self.send(json!({"jsonrpc":"2.0","id":4,"method":"session/set_mode","params":{"sessionId":id,"modeId":mode}})).await?;
                self.expect(4).await?;
            }
        }
        self.send(
            json!({"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{
                "sessionId":id,"prompt":[{"type":"text","text":prompt}]
            }}),
        )
        .await?;
        loop {
            let msg = self.next().await?;
            if msg["id"] == 3 {
                return match msg["result"]["stopReason"].as_str() {
                    Some("end_turn") => {
                        checked(std::mem::take(&mut self.streamed)).map(Reply::Text)
                    }
                    Some("cancelled") => Err(Failure::Cancelled),
                    Some("max_tokens" | "max_turn_requests") => Err(Failure::Truncated),
                    _ => Err(Failure::Provider),
                };
            }
            let params = &msg["params"];
            let update = &params["update"];
            if msg["method"] != "session/update" || params["sessionId"] != id {
                continue;
            }
            match update["sessionUpdate"].as_str() {
                Some("usage_update") => self.usage(ContextUsage::acp(update))?,
                Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                    self.delta(&update["content"]["text"])?;
                }
                _ => {}
            }
        }
    }

    async fn codex_models(&mut self) -> Result<Catalog, Failure> {
        let mut models = Vec::new();
        let mut cursor = Value::Null;
        for _ in 0..8 {
            self.send(json!({"id":10,"method":"model/list","params":{
                "cursor":cursor,"includeHidden":false,"limit":100
            }}))
            .await?;
            let mut page = self.expect(10).await?;
            let items = page["data"].as_array_mut().ok_or(Failure::Protocol)?;
            models.append(items);
            cursor = page["nextCursor"].take();
            if !cursor.is_string() || cursor == "" || models.len() >= 512 {
                break;
            }
        }
        self.send(json!({"id":11,"method":"config/read","params":{"includeLayers":false}}))
            .await?;
        let config = self.expect(11).await?;
        Ok(Catalog::codex(&models, &config["config"]))
    }

    async fn codex(&mut self, cwd: &Path, task: Task<'_>) -> Result<Reply, Failure> {
        self.send(json!({"id":1,"method":"initialize","params":{
            "clientInfo":{"name":"opus","title":"Opus","version":env!("CARGO_PKG_VERSION")}
        }}))
        .await?;
        self.expect(1).await?;
        self.send(json!({"method":"initialized","params":{}}))
            .await?;
        let Task::Chat(prompt, choice) = task else {
            return self.codex_models().await.map(Reply::Models);
        };
        let mut start = json!({
            "cwd":cwd,"ephemeral":true,"sandbox":"read-only","approvalPolicy":"never",
            "developerInstructions":"You are a Markdown writing assistant in Opus. Use only the text in the request. Do not use tools or access files. Return your answer directly to the user."
        });
        if !choice.model.is_empty() {
            start["model"] = json!(choice.model);
        }
        // Each Opus reply owns an ephemeral thread. An explicit "default"
        // overrides a CLI-wide Fast preference without writing the config.
        let tier = choice
            .fast
            .map(|on| if on { "priority" } else { "default" });
        if let Some(tier) = tier {
            start["serviceTier"] = json!(tier);
        }
        self.send(json!({"id":2,"method":"thread/start","params":start}))
            .await?;
        let thread = self.expect(2).await?;
        let id = thread["thread"]["id"].as_str().ok_or(Failure::Protocol)?;
        let priority = models::is_fast_tier(&thread["serviceTier"]);
        if choice.fast == Some(true) && !priority {
            return Err(Failure::FastUnavailable);
        }
        let mut params =
            json!({"threadId":id,"input":[{"type":"text","text":prompt,"text_elements":[]}]});
        if !choice.model.is_empty() {
            params["model"] = json!(choice.model);
        }
        if let Some(level) = choice.effort {
            params["effort"] = json!(level);
        }
        // If discovery failed, don't invisibly inherit a paid speed tier.
        if let Some(tier) = tier.or(priority.then_some("default")) {
            params["serviceTier"] = json!(tier);
        }
        self.send(json!({"id":3,"method":"turn/start","params":params}))
            .await?;
        let turn = self.expect(3).await?;
        let turn_id = turn["turn"]["id"].as_str().ok_or(Failure::Protocol)?;
        let mut final_text = None;
        // Deltas have an item ID but no phase. Only stream a positively
        // identified answer. Older CLIs may only classify the completed item.
        let mut message_id = None;
        let mut phase = None;
        loop {
            let msg = self.next().await?;
            let p = &msg["params"];
            if p["threadId"] != id || (!p["turnId"].is_null() && p["turnId"] != turn_id) {
                continue;
            }
            let item = &p["item"];
            match msg["method"].as_str().unwrap_or("") {
                "thread/tokenUsage/updated" if p["turnId"] == turn_id => {
                    self.usage(ContextUsage::codex(&p["tokenUsage"]))?;
                }
                "item/started" if item["type"] == "agentMessage" => {
                    message_id = item["id"].as_str().map(str::to_owned);
                    phase = item["phase"].as_str().map(str::to_owned);
                    self.streamed.clear();
                }
                "item/agentMessage/delta" => {
                    if message_id.as_deref().is_some_and(|id| p["itemId"] != id) {
                        continue;
                    }
                    match phase.as_deref() {
                        Some("commentary") => continue,
                        Some("final_answer" | "partial_answer") => self.delta(&p["delta"])?,
                        _ => {
                            if let Some(text) = p["delta"].as_str() {
                                self.append(text)?;
                            }
                        }
                    }
                }
                "item/completed" if item["type"] == "agentMessage" => {
                    if message_id.as_deref().is_some_and(|id| item["id"] != id) {
                        continue;
                    }
                    if phase.as_deref() != Some("commentary") && item["phase"] != "commentary" {
                        let text = item["text"].as_str().unwrap_or(&self.streamed);
                        if text.len() > MAX_ANSWER {
                            return Err(Failure::TooLarge);
                        }
                        if !matches!(phase.as_deref(), Some("final_answer" | "partial_answer"))
                            && !text.is_empty()
                        {
                            (self.emit)(AssistantEvent::Text(text.to_owned()))?;
                        }
                        final_text = Some(text.to_owned());
                    }
                    self.streamed.clear();
                    message_id = None;
                    phase = None;
                }
                "turn/completed" if p["turn"]["id"] == turn_id => {
                    return match p["turn"]["status"].as_str() {
                        Some("completed") => checked(
                            final_text.unwrap_or_else(|| std::mem::take(&mut self.streamed)),
                        )
                        .map(Reply::Text),
                        Some("interrupted") => Err(Failure::Cancelled),
                        _ => Err(classify(&p["turn"]["error"].to_string())),
                    };
                }
                _ => {}
            }
        }
    }

    async fn claude_models(&mut self) -> Result<Catalog, Failure> {
        self.send(json!({"type":"control_request","request_id":"opus-init",
            "request":{"subtype":"initialize","hooks":{}}}))
            .await?;
        loop {
            let message = self.next().await?;
            let response = &message["response"];
            if message["type"] == "control_response" && response["request_id"] == "opus-init" {
                if response["subtype"] != "success" {
                    return Err(Failure::Provider);
                }
                return Ok(Catalog::claude(&response["response"]));
            }
        }
    }

    async fn claude(&mut self, prompt: &str) -> Result<String, Failure> {
        let mut write = self.write.take().ok_or(Failure::Protocol)?;
        write
            .write_all(prompt.as_bytes())
            .await
            .map_err(|_| Failure::Protocol)?;
        // ChildStdin::shutdown alone does not signal EOF on Unix.
        write.flush().await.map_err(|_| Failure::Protocol)?;
        drop(write);
        let mut usage = ClaudeUsage::default();
        loop {
            let msg = self.next().await?;
            self.usage(usage.observe(&msg))?;
            if msg["type"] == "result" {
                if msg["is_error"] == true || msg["subtype"] != "success" {
                    return Err(classify(&msg.to_string()));
                }
                if msg["stop_reason"] == "max_tokens" {
                    return Err(Failure::Truncated);
                }
                return checked(
                    msg["result"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| std::mem::take(&mut self.streamed)),
                );
            }
            let event = &msg["event"];
            if msg["type"] == "stream_event"
                && event["type"] == "content_block_delta"
                && event["delta"]["type"] == "text_delta"
            {
                self.delta(&event["delta"]["text"])?;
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
    let mut wire = Wire {
        read,
        write: Some(write),
        emit,
        received: 0,
        streamed: String::new(),
        last_usage: None,
        codex_prompt: match (provider, &task) {
            (Provider::Codex, Task::Chat(prompt, _)) => Some(*prompt),
            _ => None,
        },
    };
    match provider {
        Provider::Codex => wire.codex(cwd, task).await,
        Provider::Claude => match task {
            Task::Models(_) => wire.claude_models().await.map(Reply::Models),
            Task::Chat(prompt, _) => wire.claude(prompt).await.map(Reply::Text),
        },
        _ => wire.acp(cwd, task).await,
    }
}
