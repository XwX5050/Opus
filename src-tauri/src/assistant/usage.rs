//! Only the latest context snapshot crosses IPC. Provider billing totals
//! can cover multiple requests or models and are deliberately excluded.
use serde::{Deserialize, Serialize};
use serde_json::Value;

const JS_MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    used_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_window: Option<u64>,
}

// Live providers occasionally omit or misreport the window. A stored Opus
// snapshot must already be normalized and safe to send back to JavaScript.
impl<'de> Deserialize<'de> for ContextUsage {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Snapshot {
            used_tokens: u64,
            context_window: Option<u64>,
        }
        let snapshot = Snapshot::deserialize(deserializer)?;
        Self::new(snapshot.used_tokens, snapshot.context_window)
            .filter(|usage| usage.context_window == snapshot.context_window)
            .ok_or_else(|| serde::de::Error::custom("invalid context usage"))
    }
}

impl ContextUsage {
    fn new(used: u64, size: Option<u64>) -> Option<Self> {
        (used <= JS_MAX_SAFE_INTEGER).then(|| Self {
            used_tokens: used,
            context_window: size.filter(|n| (1..=JS_MAX_SAFE_INTEGER).contains(n)),
        })
    }

    pub(super) fn codex(usage: &Value) -> Option<Self> {
        let last = &usage["last"];
        let tokens = last["totalTokens"].as_u64().or_else(|| {
            last["inputTokens"]
                .as_u64()?
                .checked_add(last["outputTokens"].as_u64()?)
        })?;
        Self::new(tokens, usage["modelContextWindow"].as_u64())
    }

    pub(super) fn acp(update: &Value) -> Option<Self> {
        Self::new(update["used"].as_u64()?, update["size"].as_u64())
    }
}

#[derive(Default)]
pub(super) struct ClaudeUsage {
    model: Option<String>,
    input: Option<u64>,
    output: u64,
}

fn input_tokens(usage: &Value) -> Option<u64> {
    let count = |key: &str| match usage.get(key) {
        None | Some(Value::Null) => Some(0),
        Some(value) => value.as_u64(),
    };
    usage["input_tokens"]
        .as_u64()?
        .checked_add(count("cache_read_input_tokens")?)?
        .checked_add(count("cache_creation_input_tokens")?)
}

impl ClaudeUsage {
    pub(super) fn observe(&mut self, msg: &Value) -> Option<ContextUsage> {
        if !msg["parent_tool_use_id"].is_null() {
            return None;
        }
        let event = &msg["event"];
        let mut limit = None;
        match (msg["type"].as_str()?, event["type"].as_str()) {
            ("stream_event", Some("message_start")) | ("assistant", _) => {
                let message = if msg["type"] == "assistant" {
                    &msg["message"]
                } else {
                    &event["message"]
                };
                self.model = message["model"].as_str().map(str::to_owned);
                self.input = input_tokens(&message["usage"]);
                self.output = message["usage"]["output_tokens"]
                    .as_u64()
                    .unwrap_or_default();
            }
            ("stream_event", Some("message_delta")) => {
                // Output counts are cumulative within the current message.
                self.output = event["usage"]["output_tokens"].as_u64()?;
            }
            ("result", _) => {
                let models = msg["modelUsage"].as_object()?;
                let row = match self.model.as_deref() {
                    Some(model) if !model.is_empty() => models.get(model).or_else(|| {
                        // A gateway can key usage by alias. Multiple aliases for
                        // the same canonical model can have different windows.
                        let mut matches = models
                            .iter()
                            .filter(|(id, row)| !id.is_empty() && row["canonicalModel"] == model);
                        let (_, row) = matches.next()?;
                        matches.next().is_none().then_some(row)
                    })?,
                    None if models.len() == 1 => models.values().next()?,
                    _ => return None,
                };
                limit = row["contextWindow"].as_u64();
                // A single-turn result can lack a preceding message event.
                if self.input.is_none() && models.len() == 1 && msg["num_turns"] == 1 {
                    self.input = input_tokens(&msg["usage"]);
                    self.output = msg["usage"]["output_tokens"].as_u64().unwrap_or_default();
                }
            }
            _ => return None,
        }
        ContextUsage::new(self.input?.checked_add(self.output)?, limit)
    }
}
