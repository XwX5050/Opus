//! Claude Code print mode supports multiple NDJSON user messages on stdin.
//! The process launcher supplies the initial --model, --effort and --resume.
use super::*;

#[cfg(test)]
mod tests;

fn main_message(msg: &Value) -> bool {
    msg["parent_tool_use_id"].is_null()
        && msg["agent_id"].is_null()
        && msg["isReplay"] != true
        && msg["isSynthetic"] != true
        && !matches!(
            msg["origin"]["kind"].as_str(),
            Some("peer" | "channel" | "task_notification")
        )
}

// Only an explicit missing transcript at the startup barrier can authorize
// recovery. A broken pipe, auth error or any post-submit failure cannot.
fn missing_transcript(msg: &Value) -> bool {
    let missing = |text: &str| {
        let text = text.to_ascii_lowercase();
        text.contains("no conversation found with session id")
            || text.contains("session not found")
            || text.contains("session_not_found")
    };
    msg["error"].as_str().is_some_and(missing)
        || msg["errors"]
            .as_array()
            .is_some_and(|items| items.iter().filter_map(Value::as_str).any(missing))
}

fn claude_failure(msg: &Value) -> Failure {
    // Keep counts, UUIDs and costs out of error classification. In particular
    // a token count of 429 is not a rate limit.
    match msg["api_error_status"].as_u64() {
        Some(401 | 403) => return Failure::Auth,
        Some(429) => return Failure::Limit,
        _ => {}
    }
    match msg["error"].as_str() {
        Some("authentication_failed" | "cloud_credential_error" | "oauth_org_not_allowed") => {
            return Failure::Auth
        }
        Some("account_on_hold" | "billing_error" | "rate_limit") => return Failure::Limit,
        Some("model_not_found") => return Failure::Selection,
        Some("max_output_tokens") => return Failure::Truncated,
        _ => {}
    }
    match msg["terminal_reason"].as_str() {
        Some("prompt_too_long") => return Failure::ContextTooLong,
        Some("aborted_streaming" | "aborted_tools" | "max_turns") => return Failure::Truncated,
        Some("blocking_limit" | "budget_exhausted") => return Failure::Limit,
        _ => {}
    }
    [&msg["error"], &msg["errors"], &msg["result"]]
        .into_iter()
        .filter(|v| !v.is_null())
        .map(|v| classify(&v.to_string()))
        .find(|kind| *kind != Failure::Provider)
        .unwrap_or(Failure::Provider)
}

fn claude_result(msg: &Value) -> Result<String, Failure> {
    if !msg["deferred_tool_use"].is_null() || msg["stop_reason"] == "tool_deferred" {
        return Err(Failure::Truncated);
    }
    if msg["subtype"] != "success"
        || msg.get("is_error").is_some_and(|flag| flag != false)
        || !msg["api_error_status"].is_null()
        || !msg["local_command"].is_null()
        || msg["num_turns"] == 0
        || (!msg["terminal_reason"].is_null() && msg["terminal_reason"] != "completed")
    {
        return Err(claude_failure(msg));
    }
    if matches!(
        msg["stop_reason"].as_str(),
        Some("max_tokens" | "model_context_window_exceeded" | "pause_turn" | "tool_use")
    ) {
        return Err(Failure::Truncated);
    }
    // Only the completed result can become a proposed edit. A missing or
    // malformed result must never promote the partial stream.
    checked(msg["result"].as_str().ok_or(Failure::Protocol)?.to_owned())
}

impl<R, W, F> Wire<'_, R, W, F>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
    F: FnMut(AssistantEvent) -> Result<(), Failure>,
{
    pub(super) async fn deny_claude_control(&mut self, msg: &Value) -> Result<(), Failure> {
        let id = msg["request_id"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or(Failure::Protocol)?;
        let response = if msg["request"]["subtype"] == "can_use_tool" {
            json!({"subtype":"success","request_id":id,
                "response":{"behavior":"deny","message":"Tool use is unavailable in Opus."}})
        } else {
            json!({"subtype":"error","request_id":id,"error":"Unsupported client request"})
        };
        self.send(json!({"type":"control_response","response":response}))
            .await
    }

    async fn claude_control(
        &mut self,
        id: &str,
        request: Value,
        resuming: Option<&str>,
    ) -> Result<Value, Failure> {
        let initialize = request["subtype"] == "initialize";
        self.send(json!({"type":"control_request","request_id":id,"request":request}))
            .await?;
        loop {
            let mut message = self.next().await?;
            if !main_message(&message) {
                continue;
            }
            if message["type"] == "result" {
                if resuming.is_some()
                    && message["subtype"] == "error_during_execution"
                    && missing_transcript(&message)
                {
                    return Err(Failure::ResumeUnavailable);
                }
                self.synchronized = false;
                return Err(claude_failure(&message));
            }
            if message["type"] == "system"
                && message["subtype"] == "init"
                && resuming.is_some_and(|expected| message["session_id"] != expected)
            {
                return Err(Failure::Protocol);
            }
            let response = &message["response"];
            if message["type"] == "control_response" && response["request_id"] == id {
                return match response["subtype"].as_str() {
                    Some("success") => {
                        let data = message["response"]
                            .get_mut("response")
                            .map(Value::take)
                            .unwrap_or_default();
                        if (!data.is_null() && !data.is_object())
                            || resuming.is_some_and(|expected| {
                                !data["session_id"].is_null() && data["session_id"] != expected
                            })
                        {
                            return Err(Failure::Protocol);
                        }
                        Ok(data)
                    }
                    Some("error") if resuming.is_some() && missing_transcript(response) => {
                        Err(Failure::ResumeUnavailable)
                    }
                    Some("error") if initialize => Err(claude_failure(response)),
                    Some("error") => Err(Failure::Selection),
                    _ => Err(Failure::Protocol),
                };
            }
        }
    }

    async fn claude_initialize(&mut self, resuming: Option<&str>) -> Result<Value, Failure> {
        self.claude_control(
            "opus-init",
            json!({"subtype":"initialize","hooks":{}}),
            resuming,
        )
        .await
    }

    pub(super) async fn claude_models(&mut self) -> Result<Catalog, Failure> {
        let init = self.claude_initialize(None).await?;
        Ok(Catalog::claude(&init))
    }

    async fn claude_submit(
        &mut self,
        session: &mut Session,
        prompt: &str,
        choice: Choice,
    ) -> Result<String, Failure> {
        let rpc = session.next_request();
        if let Some(previous) = &session.claude {
            self.synchronized = true;
            let changed = previous.model != choice.model;
            if changed {
                let model = if choice.model.is_empty() {
                    "default"
                } else {
                    &choice.model
                };
                self.claude_control(
                    &format!("opus-model-{rpc}"),
                    json!({"subtype":"set_model","model":model}),
                    None,
                )
                .await?;
            }
            // This is the process's temporary flag layer, not user settings.
            // Explicit null clears the last turn's effort override.
            if previous.effort != choice.effort || (changed && choice.effort.is_some()) {
                // A half-applied switch has no reliable previous choice. On
                // failure reopen the same session with explicit launch flags.
                self.synchronized = !changed;
                self.claude_control(
                    &format!("opus-effort-{rpc}"),
                    json!({"subtype":"apply_flag_settings",
                        "settings":{"effortLevel":choice.effort}}),
                    None,
                )
                .await?;
            }
        } else if let Some(id) = session.native_id() {
            // --resume runs before the first user message. Drain any history
            // and wait for the startup reply before exposing the new prompt.
            self.claude_initialize(Some(id)).await?;
        }
        session.provider = Some(Provider::Claude);
        session.claude = Some(choice);
        let uuid = uuid::Uuid::new_v4().to_string();
        // Verbatim input disables slash-command dispatch and @path expansion.
        self.submit(json!({"type":"user","uuid":uuid,"client_composed":true,
            "message":{"role":"user","content":prompt},
            "parent_tool_use_id":null,"session_id":session.native_id().unwrap_or_default()}))
            .await?;
        self.interrupt = Some(
            json!({"type":"control_request","request_id":format!("opus-interrupt-{rpc}"),
            "request":{"subtype":"interrupt"}}),
        );
        Ok(uuid)
    }

    pub(super) async fn claude(
        &mut self,
        session: &mut Session,
        prompt: &str,
        choice: Choice,
    ) -> Result<String, Failure> {
        let prompt_id = if self.persistent() {
            Some(self.claude_submit(session, prompt, choice).await?)
        } else {
            // Legacy one-shot text input is delimited by closing stdin.
            let mut write = self.write.take().ok_or(Failure::Protocol)?;
            write
                .write_all(prompt.as_bytes())
                .await
                .map_err(|_| Failure::Protocol)?;
            write.flush().await.map_err(|_| Failure::Protocol)?;
            None
        };
        let mut current = true;
        let mut failure = None;
        let mut usage = ClaudeUsage::default();
        loop {
            let msg = self.next().await?;
            if !main_message(&msg) {
                continue;
            }
            if let Some(id) = prompt_id.as_deref() {
                if msg["type"] == "system" && msg["subtype"] == "init" {
                    session.remember(&msg["session_id"])?;
                    continue;
                }
                if !matches!(
                    msg["type"].as_str(),
                    Some("stream_event" | "assistant" | "result")
                ) {
                    continue;
                }
                if msg["type"] != "result"
                    && (msg["session_id"].is_null()
                        || session
                            .native_id()
                            .is_some_and(|bound| msg["session_id"] != bound))
                {
                    continue;
                }
                // The CLI echoes user UUIDs on the first reply and result,
                // not on every delta. Older versions omit them entirely.
                if !msg["user_message_uuid"].is_null() || !msg["user_message_uuids"].is_null() {
                    current = msg["user_message_uuid"] == id
                        || msg["user_message_uuids"]
                            .as_array()
                            .is_some_and(|ids| ids.iter().any(|v| v == id));
                } else if !msg["resume_reason"].is_null() {
                    current = false;
                }
                if !current {
                    current = msg["type"] == "result";
                    continue;
                }
                if msg["type"] == "result" {
                    // A startup refusal may have no session at all. Preserve
                    // the coarse error, but retire that transport immediately.
                    if msg["session_id"].is_null()
                        && (msg["subtype"] != "success" || msg["is_error"] == true)
                    {
                        return Err(claude_failure(&msg));
                    }
                    session.remember(&msg["session_id"])?;
                }
            }
            // An assistant error can precede a success-shaped diagnostic
            // result. Consume the turn boundary without forwarding its body.
            if msg["type"] == "assistant" {
                if msg["aborted"] == true {
                    failure = Some(Failure::Truncated);
                } else if !msg["error"].is_null() {
                    failure = Some(claude_failure(&msg));
                }
            }
            if failure.is_none() {
                self.usage(usage.observe(&msg))?;
            }
            if msg["type"] == "result" {
                // A late resume rejection retires this process. At this point
                // the user packet has been sent, so never trigger recovery.
                self.synchronized =
                    msg["startup_failure_reason"].is_null() && !missing_transcript(&msg);
                return match (failure, claude_result(&msg)) {
                    (Some(error), Ok(_) | Err(Failure::Provider)) => Err(error),
                    (_, result) => result,
                };
            }
            let event = &msg["event"];
            if failure.is_none()
                && msg["type"] == "stream_event"
                && event["type"] == "content_block_delta"
                && event["delta"]["type"] == "text_delta"
            {
                self.delta(&event["delta"]["text"])?;
            }
        }
    }
}
