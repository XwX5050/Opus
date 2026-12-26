//! Codex App Server over stdio. One thread per chat, one turn per submission.
use super::*;

#[cfg(test)]
#[path = "codex_tests.rs"]
mod tests;

impl Session {
    // An unsolicited settings change can revoke a confirmation, never grant one.
    pub(super) fn observe_codex_settings(&mut self, msg: &Value) {
        if msg["method"] != "thread/settings/updated" {
            return;
        }
        let params = &msg["params"];
        let settings = &params["threadSettings"];
        if self.native_id().is_some_and(|id| params["threadId"] == id)
            && self.fast_model.as_deref().is_some_and(|model| {
                settings["model"] != model || !models::is_fast_tier(&settings["serviceTier"])
            })
        {
            self.fast_model = None;
        }
    }
}

fn missing_thread(error: &Value) -> bool {
    if error["code"] == -32601 || error["data"]["type"] == "threadNotFound" {
        return true;
    }
    let message = error["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    [
        "thread not found",
        "no rollout found for thread",
        "unknown thread id",
    ]
    .iter()
    .any(|reason| message.contains(reason))
}

fn read_only(settings: &Value) -> bool {
    // Older servers omit effective policies. Reject explicit contradictions.
    let sandbox = &settings["sandbox"];
    (settings["approvalPolicy"].is_null() || settings["approvalPolicy"] == "never")
        && (sandbox.is_null()
            || (sandbox["type"] == "readOnly" && sandbox["networkAccess"] != true))
}

impl<'a, R, W, F> Wire<'a, R, W, F>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
    F: FnMut(AssistantEvent) -> Result<(), Failure>,
{
    async fn codex_packet(&mut self, session: &mut Session, rpc: u64) -> Result<Value, Failure> {
        loop {
            let packet = self.next().await?;
            if packet["id"] == rpc {
                return Ok(packet);
            }
            session.observe_codex_settings(&packet);
        }
    }

    async fn codex_models(&mut self, session: &mut Session) -> Result<Catalog, Failure> {
        let mut models = Vec::new();
        let mut cursor = Value::Null;
        for _ in 0..8 {
            let id = self.rpc_id(session, 10);
            self.send(json!({"id":id,"method":"model/list","params":{
                "cursor":cursor,"includeHidden":false,"limit":100
            }}))
            .await?;
            let mut page = self.expect(id).await?;
            let items = page["data"].as_array_mut().ok_or(Failure::Protocol)?;
            models.append(items);
            cursor = page["nextCursor"].take();
            if !cursor.is_string() || cursor == "" || models.len() >= 512 {
                break;
            }
        }
        let id = self.rpc_id(session, 11);
        self.send(json!({"id":id,"method":"config/read","params":{"includeLayers":false}}))
            .await?;
        let config = self.expect(id).await?;
        Ok(Catalog::codex(&models, &config["config"]))
    }

    // The settings RPC returns an empty acknowledgement. Wait for the
    // matching settings notification before including the user's prompt.
    async fn confirm_fast(&mut self, session: &mut Session, model: &str) -> Result<(), Failure> {
        self.synchronized = true;
        session.fast_model = None;
        if !self
            .codex_models(session)
            .await?
            .model(model)
            .is_some_and(|m| m.supports_fast)
        {
            return Err(Failure::FastUnavailable);
        }
        let rpc = session.next_request();
        let id = session.native_id().ok_or(Failure::Protocol)?;
        self.submit(json!({"id":rpc,"method":"thread/settings/update","params":{
            "threadId":id,"model":model,"serviceTier":"priority"
        }}))
        .await?;
        let wait = async {
            let mut accepted = false;
            let mut confirmed = None;
            loop {
                let msg = self.next().await?;
                let params = &msg["params"];
                if msg["id"] == rpc {
                    if let Err(error) = self.response(msg) {
                        self.synchronized = true;
                        return Err(if error == Failure::Provider {
                            Failure::FastUnavailable
                        } else {
                            error
                        });
                    }
                    accepted = true;
                } else if msg["method"] == "thread/settings/updated" && params["threadId"] == id {
                    let settings = &params["threadSettings"];
                    confirmed = Some(
                        settings["model"] == model
                            && models::is_fast_tier(&settings["serviceTier"]),
                    );
                }
                if let (true, Some(fast)) = (accepted, confirmed) {
                    self.synchronized = true;
                    return if fast {
                        Ok(())
                    } else {
                        Err(Failure::FastUnavailable)
                    };
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(3), wait)
            .await
            .map_err(|_| Failure::FastUnavailable)??;
        session.fast_model = Some(model.to_owned());
        Ok(())
    }

    async fn open_codex_thread(
        &mut self,
        session: &mut Session,
        cwd: &Path,
        choice: &Choice,
        tier: Option<&str>,
    ) -> Result<(), Failure> {
        let mut params = json!({
            "cwd":cwd,"sandbox":"read-only","approvalPolicy":"never",
            "developerInstructions":"You are a Markdown writing assistant in Opus. Use only text provided in this conversation. Only the current request can specify an edit target. Do not use tools or access files. Return your answer directly to the user."
        });
        if !choice.model.is_empty() {
            params["model"] = json!(choice.model);
        }
        if let Some(tier) = tier {
            params["serviceTier"] = json!(tier);
        }
        let method = if let Some(id) = session.native_id() {
            params["threadId"] = json!(id);
            params["excludeTurns"] = json!(true);
            "thread/resume"
        } else {
            params["ephemeral"] = json!(!self.persistent());
            "thread/start"
        };
        self.send(json!({"id":2,"method":method,"params":params}))
            .await?;
        let packet = self.codex_packet(session, 2).await?;
        // A local fallback would replay previous messages. A change
        // of configured provider or a temporary error must not do so.
        let missing = method == "thread/resume" && missing_thread(&packet["error"]);
        let thread = match self.response(packet) {
            Err(Failure::Provider) if missing => return Err(Failure::ResumeUnavailable),
            result => result?,
        };
        session.remember(&thread["thread"]["id"])?;
        if thread["thread"]["status"]["type"] == "active" {
            // A turn/start here could steer someone else's active turn.
            return Err(Failure::Busy);
        }
        if !read_only(&thread) {
            return Err(Failure::Protocol);
        }
        session.provider = Some(Provider::Codex);
        if choice.fast == Some(true)
            && (thread["model"] != choice.model || !models::is_fast_tier(&thread["serviceTier"]))
        {
            self.synchronized = true;
            return Err(Failure::FastUnavailable);
        }
        if models::is_fast_tier(&thread["serviceTier"]) {
            session.fast_model = Some(choice.model.clone());
        }
        Ok(())
    }

    pub(super) async fn codex(
        &mut self,
        session: &mut Session,
        cwd: &Path,
        task: Task<'a>,
    ) -> Result<Reply, Failure> {
        if session.provider.is_none() {
            // Live clients negotiate the optional settings RPC once. Only
            // entering Fast on an existing thread needs that experimental RPC.
            self.send(json!({"id":1,"method":"initialize","params":{
                "clientInfo":{"name":"opus","title":"Opus","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"experimentalApi":self.persistent(),"requestAttestation":false}
            }}))
            .await?;
            self.expect(1).await?;
            self.send(json!({"method":"initialized","params":{}}))
                .await?;
        }
        let Task::Chat(prompt, choice) = task else {
            return self.codex_models(session).await.map(Reply::Models);
        };
        self.codex_prompt = Some(prompt);
        let tier = choice
            .fast
            .map(|on| if on { "priority" } else { "default" });
        if session.provider.is_none() {
            self.open_codex_thread(session, cwd, &choice, tier).await?;
        } else if choice.fast == Some(true)
            && session.fast_model.as_deref() != Some(choice.model.as_str())
        {
            self.confirm_fast(session, &choice.model).await?;
        }
        let rpc = session.next_request();
        let id = session.native_id().ok_or(Failure::Protocol)?.to_owned();
        let mut params = json!({
            "threadId":id,"input":[{"type":"text","text":prompt,"text_elements":[]}],
            "approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false}
        });
        if !choice.model.is_empty() {
            params["model"] = json!(choice.model);
        }
        if let Some(level) = choice.effort {
            params["effort"] = json!(level);
        }
        // A live thread may have changed tier even if its confirmation failed.
        // Missing model discovery must never inherit a paid tier.
        if let Some(tier) =
            tier.or((self.persistent() || session.fast_model.is_some()).then_some("default"))
        {
            params["serviceTier"] = json!(tier);
        }
        self.submit(json!({"id":rpc,"method":"turn/start","params":params}))
            .await?;
        let packet = self.codex_packet(session, rpc).await?;
        let turn = self.response(packet)?;
        if choice.fast != Some(true) {
            session.fast_model = None;
        }
        let turn_id = turn["turn"]["id"]
            .as_str()
            .filter(|id| valid_id(id))
            .ok_or(Failure::Protocol)?;
        self.interrupt = Some(
            json!({"id":format!("interrupt-{rpc}"),"method":"turn/interrupt",
            "params":{"threadId":id,"turnId":turn_id}}),
        );
        self.codex_answer(session, &id, turn_id).await
    }

    async fn codex_answer(
        &mut self,
        session: &mut Session,
        id: &str,
        turn_id: &str,
    ) -> Result<Reply, Failure> {
        let mut final_text = None;
        // Deltas have an item ID but no phase. Only stream a positively
        // identified answer. Older CLIs may only classify the completed item.
        let mut message_id = None;
        let mut phase = None;
        loop {
            let msg = self.next().await?;
            session.observe_codex_settings(&msg);
            let p = &msg["params"];
            let method = msg["method"].as_str().unwrap_or("");
            let event_turn = if method == "turn/completed" {
                &p["turn"]["id"]
            } else {
                &p["turnId"]
            };
            if p["threadId"] != id || event_turn != turn_id {
                continue;
            }
            let item = &p["item"];
            match method {
                "thread/tokenUsage/updated" => {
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
                        let text = item["text"].as_str().ok_or(Failure::Protocol)?;
                        if text.len() > MAX_ANSWER {
                            return Err(Failure::TooLarge);
                        }
                        if !matches!(phase.as_deref(), Some("final_answer" | "partial_answer"))
                            && !text.is_empty()
                        {
                            self.event(AssistantEvent::Text(text.to_owned()))?;
                        }
                        final_text = Some(text.to_owned());
                    }
                    self.streamed.clear();
                    message_id = None;
                    phase = None;
                }
                "turn/completed" => {
                    self.synchronized = true;
                    return match p["turn"]["status"].as_str() {
                        Some("completed") => {
                            // Legacy one-shot clients can emit deltas only.
                            // Never treat an unfinished live item as an edit.
                            if !self.persistent() && final_text.is_none() {
                                final_text = Some(std::mem::take(&mut self.streamed));
                            }
                            checked(final_text.unwrap_or_default()).map(Reply::Text)
                        }
                        Some("interrupted") => Err(Failure::Cancelled),
                        _ => Err(classify(&p["turn"]["error"].to_string())),
                    };
                }
                _ => {}
            }
        }
    }
}
