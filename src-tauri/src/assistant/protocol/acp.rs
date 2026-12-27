//! ACP v1. A load may replay the entire session before its response. Only
//! text between the new prompt and its matching result can reach the UI.
use super::*;
use std::time::Duration;

#[cfg(test)]
mod tests;

fn missing_session(error: &Value) -> bool {
    if error["code"] == -32002 || error["data"]["code"] == "session_not_found" {
        return true;
    }
    let message = error["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    // Older implementations return invalid params or an internal error
    // for a deleted session. Neither code alone proves the session is gone.
    [
        "session not found",
        "unknown session id",
        "no previous sessions found",
        "invalid session identifier \"",
    ]
    .iter()
    .any(|reason| message.starts_with(reason))
}

impl Session {
    // A cancellation can land between the model and effort acknowledgements.
    // Never associate an unconfirmed preference with a durable session ID.
    pub(in crate::assistant) fn confirmed_acp_choice(&self, requested: &Choice) -> Option<Choice> {
        let provider = self.provider?;
        if !self.reusable()
            || self.native_id().is_none()
            || matches!(provider, Provider::Codex | Provider::Claude)
            || requested.model.is_empty()
            || requested.validate(provider).is_err()
        {
            return None;
        }
        self.acp_selection_matches(requested)
            .then(|| requested.clone())
    }

    fn acp_options(&mut self, options: Value) {
        self.acp["configOptions"] = options;
        // A session can expose only a mode selector on restore. Once a
        // fresh model or effort list arrives it supersedes the saved choice.
        if models::option(&self.acp, "model").is_some()
            || models::option(&self.acp, "thought_level").is_some()
        {
            self.acp_choice = None;
        }
    }

    pub(super) fn acp_update<'a>(&self, msg: &'a Value) -> Option<&'a Value> {
        let params = &msg["params"];
        let update = &params["update"];
        // OpenCode relays child output under the parent's session ID.
        (msg["method"] == "session/update"
            && params["sessionId"] == self.native_id()?
            && params["subagentId"].is_null()
            && update["_meta"]["opencode/child-session"].is_null())
        .then_some(update)
    }

    pub(super) fn acp_state_update(&mut self, update: &Value) {
        match update["sessionUpdate"].as_str() {
            Some("config_option_update") if update["configOptions"].is_array() => {
                self.acp_options(update["configOptions"].clone());
            }
            Some("current_mode_update") if update["currentModeId"].is_string() => {
                if self.acp["modes"].is_object() {
                    self.acp["modes"]["currentModeId"] = update["currentModeId"].clone();
                }
                if let Some(index) = models::option_index(&self.acp, "mode") {
                    self.acp["configOptions"][index]["currentValue"] =
                        update["currentModeId"].clone();
                }
            }
            _ => {}
        }
    }

    fn acp_current(&self, kind: &str) -> Option<&str> {
        if let Some(control) = models::option(&self.acp, kind) {
            let value = control["currentValue"].as_str()?;
            return models::entries(control)
                .any(|v| v["value"] == value)
                .then_some(value);
        }
        if kind == "model" {
            self.acp["models"]["currentModelId"].as_str()
        } else {
            None
        }
    }

    fn acp_selection_matches(&self, choice: &Choice) -> bool {
        choice.model.is_empty()
            || self.acp_choice.as_ref() == Some(choice)
            || (self.acp_current("model") == Some(&choice.model)
                && choice.effort.as_deref().map_or(true, |value| {
                    self.acp_current("thought_level") == Some(value)
                }))
    }
}

impl<R, W, F> Wire<'_, R, W, F>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
    F: FnMut(AssistantEvent) -> Result<(), Failure>,
{
    // Load can replay text and usage. Only retain settings for the requested
    // session. A control response can also be preceded by a mode update.
    async fn acp_packet(
        &mut self,
        state: &mut Session,
        rpc: u64,
        loading: bool,
    ) -> Result<Value, Failure> {
        loop {
            let msg = if loading {
                let id = state.native_id().ok_or(Failure::Protocol)?;
                self.next_acp_load(id).await?
            } else {
                self.next().await?
            };
            if msg["id"] == rpc {
                return Ok(msg);
            }
            if let Some(update) = state.acp_update(&msg) {
                state.acp_state_update(update);
            }
        }
    }

    async fn expect_acp(&mut self, state: &mut Session, rpc: u64) -> Result<Value, Failure> {
        let msg = self.acp_packet(state, rpc, false).await?;
        self.synchronized = !missing_session(&msg["error"]);
        let result = self.response(msg)?;
        result
            .is_object()
            .then_some(result)
            .ok_or(Failure::Protocol)
    }

    async fn open_acp(&mut self, state: &mut Session, cwd: &Path) -> Result<(), Failure> {
        self.send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":1,"clientInfo":{"name":"opus","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{}
        }})).await?;
        let init = self.expect(1).await?;
        if init["protocolVersion"] != 1 {
            return Err(Failure::Protocol);
        }
        let mut params = json!({"cwd":cwd,"mcpServers":[]});
        let caps = &init["agentCapabilities"];
        let method = if let Some(id) = state.native_id() {
            params["sessionId"] = json!(id);
            if caps["sessionCapabilities"]["resume"].is_object() {
                "session/resume"
            } else if caps["loadSession"] == true {
                "session/load"
            } else {
                return Err(Failure::ResumeUnavailable);
            }
        } else {
            "session/new"
        };
        self.send(json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}))
            .await?;
        let mut reply = self.acp_packet(state, 2, method == "session/load").await?;
        // Some older adapters advertise both methods but only implement
        // load. Retry the same native ID only on a method-not-found reply.
        if method == "session/resume"
            && caps["loadSession"] == true
            && reply["error"]["code"] == -32601
        {
            let rpc = state.next_request();
            self.send(json!({"jsonrpc":"2.0","id":rpc,"method":"session/load","params":params}))
                .await?;
            reply = self.acp_packet(state, rpc, true).await?;
        }
        let unavailable = method != "session/new"
            && (reply["error"]["code"] == -32601 || missing_session(&reply["error"]));
        let mut result = match self.response(reply) {
            Err(Failure::Provider) if unavailable => return Err(Failure::ResumeUnavailable),
            result => result?,
        };
        if !result.is_object() {
            return Err(Failure::Protocol);
        }
        // Load and resume responses need not echo the requested session ID.
        if method == "session/new" || !result["sessionId"].is_null() {
            state.remember(&result["sessionId"])?;
        }
        for key in ["modes", "models"] {
            if !result[key].is_null() {
                if !result[key].is_object() {
                    return Err(Failure::Protocol);
                }
                state.acp[key] = result[key].take();
            }
        }
        if !result["configOptions"].is_null() {
            if !result["configOptions"].is_array() {
                return Err(Failure::Protocol);
            }
            state.acp_options(result["configOptions"].take());
        }
        // Both restore methods permit an empty result. Only the selection
        // confirmed for this exact session can be reused without a catalog.
        if method == "session/new" || !state.acp["models"].is_null() {
            state.acp_choice = None;
        }
        Ok(())
    }

    async fn set_acp_option(
        &mut self,
        rpc_id: u64,
        state: &mut Session,
        kind: &str,
        value: &str,
    ) -> Result<(), Failure> {
        let id = state.native_id().ok_or(Failure::Protocol)?;
        let Some(control) = models::option(&state.acp, kind) else {
            if kind != "model" || !state.acp["models"].is_object() {
                return Err(Failure::Selection);
            }
            // Older ACP servers expose only the model extension.
            self.submit(
                json!({"jsonrpc":"2.0","id":rpc_id,"method":"session/set_model",
                "params":{"sessionId":id,"modelId":value}}),
            )
            .await?;
            self.expect_acp(state, rpc_id).await?;
            state.acp["models"]["currentModelId"] = json!(value);
            return Ok(());
        };
        self.submit(
            json!({"jsonrpc":"2.0","id":rpc_id,"method":"session/set_config_option",
            "params":{"sessionId":id,"configId":control["id"],"value":value}}),
        )
        .await?;
        let mut result = self.expect_acp(state, rpc_id).await?;
        // Model changes can invalidate every other option. Use the new
        // control set, never the previous model's thinking levels.
        if !result["configOptions"].is_array() {
            return Err(Failure::Protocol);
        }
        state.acp_options(result["configOptions"].take());
        if state.acp_current(kind) != Some(value) {
            return Err(Failure::Selection);
        }
        Ok(())
    }

    // Prefer plan even if the CLI previously enabled automatic approval.
    // Modern mode controls take precedence over the legacy modes extension.
    async fn prefer_acp_plan(&mut self, state: &mut Session) -> Result<(), Failure> {
        let modes = &state.acp["modes"];
        if let Some((plan, current)) = models::option(&state.acp, "mode").and_then(|control| {
            models::entries(control)
                .filter_map(|m| m["value"].as_str())
                .find(|value| value.eq_ignore_ascii_case("plan"))
                .map(|value| (value.to_owned(), control["currentValue"] == value))
        }) {
            if !current {
                let rpc = self.rpc_id(state, 4);
                self.set_acp_option(rpc, state, "mode", &plan).await?;
            }
        } else if let Some(mode) = modes["availableModes"].as_array().and_then(|ms| {
            ms.iter()
                .filter_map(|m| m["id"].as_str())
                .find(|s| s.eq_ignore_ascii_case("plan"))
                .filter(|mode| modes["currentModeId"] != *mode)
                .map(str::to_owned)
        }) {
            let rpc = self.rpc_id(state, 4);
            let id = state.native_id().ok_or(Failure::Protocol)?;
            self.submit(json!({"jsonrpc":"2.0","id":rpc,"method":"session/set_mode",
                "params":{"sessionId":id,"modeId":mode}}))
                .await?;
            self.expect_acp(state, rpc).await?;
            state.acp["modes"]["currentModeId"] = json!(mode);
        }
        Ok(())
    }

    // Kimi resolves session/prompt before looking up the final context.
    // An earlier sample can still belong to a previous interrupted turn.
    async fn trailing_kimi_usage(&mut self, state: &mut Session) -> Result<(), Failure> {
        self.interrupt = None;
        let mut data = Vec::new();
        let wait = async {
            while !self.is_cancelled() {
                self.read_frame(&mut data, MAX_FRAME).await?;
                let msg = self.decode(&data).await?;
                data.clear();
                let Some(update) = msg.as_ref().and_then(|msg| state.acp_update(msg)) else {
                    continue;
                };
                if update["sessionUpdate"] == "usage_update" {
                    if let Some(sample) = ContextUsage::acp(update) {
                        return Ok(Some(sample));
                    }
                } else {
                    state.acp_state_update(update);
                }
            }
            Ok::<_, Failure>(None)
        };
        match tokio::time::timeout(Duration::from_millis(250), wait).await {
            Ok(Ok(sample)) => self.usage(sample),
            Ok(Err(_)) => {
                // A broken trailing frame can retire the pipe, never the answer.
                self.synchronized = data.is_empty();
                Ok(())
            }
            Err(_) => {
                // read_until may already have consumed part of an idle line.
                // A complete line means a permission reply was interrupted.
                if data.ends_with(b"\n") {
                    self.synchronized = false;
                } else {
                    self.idle_frame = data;
                }
                Ok(())
            }
        }
    }

    pub(super) async fn acp(
        &mut self,
        state: &mut Session,
        provider: Provider,
        cwd: &Path,
        task: Task<'_>,
    ) -> Result<Reply, Failure> {
        if state.provider.is_none() {
            self.open_acp(state, cwd).await?;
            state.provider = Some(provider);
        }
        self.synchronized = true;
        if self.is_cancelled() {
            return Err(Failure::Cancelled);
        }
        let mut catalog = Catalog::acp(&state.acp);
        let restored =
            matches!(&task, Task::Chat(_, choice) if state.acp_choice.as_ref() == Some(choice));
        if let Some(model) = task.model().filter(|_| !restored) {
            if catalog.model(model).is_none() {
                return Err(Failure::Selection);
            }
            if state.acp_current("model") != Some(model) {
                let rpc = self.rpc_id(state, 5);
                self.set_acp_option(rpc, state, "model", model).await?;
                catalog = Catalog::acp(&state.acp);
            }
        }
        let Task::Chat(prompt, choice) = task else {
            return Ok(Reply::Models(catalog));
        };
        if let Some(effort) = choice.effort.as_ref().filter(|_| !restored) {
            let model = catalog.model(&choice.model).ok_or(Failure::Selection)?;
            if !model.efforts.iter().any(|e| e.id == *effort) {
                return Err(Failure::Selection);
            }
            if model.default_effort.as_ref() != Some(effort) {
                let rpc = self.rpc_id(state, 6);
                self.set_acp_option(rpc, state, "thought_level", effort)
                    .await?;
            }
        }
        self.prefer_acp_plan(state).await?;
        // Every config change can replace the complete set of controls.
        if !state.acp_selection_matches(&choice) {
            return Err(Failure::Selection);
        }
        let rpc = state.next_request();
        let id = state.native_id().ok_or(Failure::Protocol)?;
        self.submit(
            json!({"jsonrpc":"2.0","id":rpc,"method":"session/prompt","params":{
                "sessionId":id,"prompt":[{"type":"text","text":prompt}]
            }}),
        )
        .await?;
        self.interrupt =
            Some(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}));
        loop {
            let msg = self.next().await?;
            if msg["id"] == rpc {
                self.synchronized = !missing_session(&msg["error"]);
                return match self.response(msg)?["stopReason"].as_str() {
                    Some("end_turn") => {
                        let answer = checked(std::mem::take(&mut self.streamed))?;
                        if provider == Provider::Kimi {
                            self.trailing_kimi_usage(state).await?;
                        }
                        Ok(Reply::Text(answer))
                    }
                    Some("cancelled") => Err(Failure::Cancelled),
                    Some("max_tokens" | "max_turn_requests") => Err(Failure::Truncated),
                    Some(_) => Err(Failure::Provider),
                    None => Err(Failure::Protocol),
                };
            }
            let Some(update) = state.acp_update(&msg) else {
                continue;
            };
            match update["sessionUpdate"].as_str() {
                Some("usage_update") => self.usage(ContextUsage::acp(update))?,
                Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                    self.delta(&update["content"]["text"])?;
                }
                _ => state.acp_state_update(update),
            }
        }
    }
}
