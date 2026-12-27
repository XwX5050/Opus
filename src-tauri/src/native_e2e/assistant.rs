//! Stdio peer for the isolated native assistant scenario. The fixture never
//! launches tools, reads paths from the model or persists conversation state.
use super::ENV_SCENARIO;
use serde_json::{json, Value};
use std::io::BufRead;
use std::path::Path;

// Split the strong emphasis across IPC messages and never send a final
// result until the webview has observed the formatted text and interrupted.
const PARTIAL: &[&str] = &["**OPUS-", "PARTIAL**"];

struct Conversation {
    thread: String,
    resumed: bool,
    next_page: Option<u64>,
    received: String,
}

impl Conversation {
    // The app derives a private, stable working directory for each chat.
    // Derive a distinct fixture ID there without reading Opus's binding.
    fn open(method: &str, params: &Value, cwd: &Path) -> Option<Self> {
        let key = cwd.file_name()?.to_str()?;
        if key.len() != 64
            || !key.bytes().all(|b| b.is_ascii_hexdigit())
            || Path::new(params["cwd"].as_str()?) != cwd
            || params["model"] != "second"
            || params["sandbox"] != "read-only"
            || params["approvalPolicy"] != "never"
        {
            return None;
        }
        let thread = format!("00000000-0000-4000-8000-{}", &key[..12]);
        let resumed = match method {
            "thread/start" if params["ephemeral"] == false && params.get("threadId").is_none() => {
                false
            }
            "thread/resume"
                if params["threadId"] == thread
                    && params["excludeTurns"] == true
                    && params.get("history").is_none()
                    && params.get("path").is_none() =>
            {
                true
            }
            _ => return None,
        };
        let chat = Self {
            thread,
            resumed,
            next_page: None,
            received: String::new(),
        };
        (params["serviceTier"] == chat.tier()).then_some(chat)
    }

    fn tier(&self) -> &'static str {
        // Fast is deliberately not restored across launches.
        if self.resumed {
            "default"
        } else {
            "priority"
        }
    }

    fn reply(&mut self, text: &str) -> Option<&'static [&'static str]> {
        let body: Value = serde_json::from_str(text.lines().last()?).ok()?;
        if body.get("历史").is_some()
            || text.contains("OPUS-UNUSED-GUIDANCE")
            || text.contains("opus-native-e2e-")
        {
            return None;
        }
        let parts = body["引用"].as_array()?;
        let question = body["用户请求"].as_str();
        if self.resumed {
            // A fresh thread, a replay of the transcript, and a resumed
            // thread with the old tab's document must all fail this turn.
            if question != Some("OPUS-AFTER-RESTART")
                || body["正文"]["内容"] != "# Native E2E assistant\n\n- first line\n- second line\n"
                || !parts.is_empty()
                || text.matches("OPUS-").count() != 1
                || text.contains("新段落")
                || text.contains("潮汐观测")
                || text.contains("fixture-style")
            {
                return None;
            }
            return Some(&["OPUS-RESUMED"]);
        }
        if question == Some("OPUS-QUESTION /fixture-style") {
            if self.next_page.is_some()
                || body["正文"]["内容"] != "OPUS-SELECTION"
                || parts.as_slice() != [json!({"id":1, "path":"long-reference.md"})]
                || !text.contains("<opus-replace>")
                || !text.contains("OPUS-SELECTED-GUIDANCE")
                || text.contains("潮汐观测")
                || text.contains("OPUS-TAIL")
            {
                return None;
            }
            self.next_page = Some(1);
            return Some(&["OPUS_", "READ [1]"]);
        }

        // Both page deliveries and later user questions must omit the old
        // request, its attachments, its selected skill and any prior answer.
        if [
            "OPUS-QUESTION",
            "OPUS-SELECTION",
            "OPUS-SELECTED-GUIDANCE",
            "新段落",
            "OPUS-CONTINUED",
            "OPUS-PARTIAL",
        ]
        .iter()
        .any(|token| text.contains(token))
        {
            return None;
        }
        if let Some(question) = question {
            if body["正文"]["内容"] != "OPUS-OTHER-DOCUMENT"
                || !parts.is_empty()
                || text.contains("OPUS-TAIL")
                || text.contains("潮汐观测")
            {
                return None;
            }
            return match (question, self.next_page) {
                ("OPUS-RECALL", None) => Some(&["OPUS-EMPTY"]),
                ("OPUS-RECALL", Some(4)) => Some(&["OPUS-CONTINUED"]),
                ("OPUS-WAIT", Some(4)) => Some(PARTIAL),
                _ => None,
            };
        }

        // Only the newly requested page should travel over IPC. Concatenation
        // in this process proves that all three exact pages share one thread.
        let page = self.next_page?;
        let [part] = parts.as_slice() else {
            return None;
        };
        let chunk = part["text"].as_str()?;
        let offers = if page < 3 {
            json!([{"id":1, "path":"long-reference.md", "next":page + 1, "pages":3}])
        } else {
            json!([])
        };
        if body.get("正文").is_some()
            || body["可继续读取"] != offers
            || part["path"] != "long-reference.md"
            || part["id"] != 1
            || part["page"] != page
            || part["pages"] != 3
            || page > 3
            || chunk.is_empty()
        {
            return None;
        }
        self.received.push_str(chunk);
        self.next_page = Some(page + 1);
        let expected = format!("# Reference\r\n{}OPUS-TAIL", "潮汐观测🌊\r\n".repeat(12000));
        if page == 3 && self.received == expected {
            Some(&["<opus-replace>新", "段落</opus-replace>"])
        } else if page < 3 && expected.starts_with(&self.received) {
            Some(&["OPUS_", "READ [1]"])
        } else {
            None
        }
    }
}

pub fn assistant_fixture() {
    if std::env::var(ENV_SCENARIO).as_deref() != Ok("assistant") {
        return;
    }
    let mut conversation = None;
    let mut turns = 0;
    let mut pending = None;
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(packet) = serde_json::from_str::<Value>(&line) else {
            return;
        };
        let id = &packet["id"];
        let params = &packet["params"];
        match packet["method"].as_str() {
            Some("initialize") => println!("{}", json!({"id":id,"result":{}})),
            Some("initialized") => continue,
            Some("model/list") => {
                println!(
                    "{}",
                    json!({"id":id,"result":{"data":[
                        {"model":"first","displayName":"First","isDefault":true,"defaultReasoningEffort":"medium",
                          "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"}]},
                        {"model":"second","displayName":"Second","defaultReasoningEffort":"low",
                          "serviceTiers":[{"id":"priority","name":"Fast"}],
                          "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}
                    ]}})
                );
            }
            Some("config/read") => {
                println!("{}", json!({"id":id,"result":{"config":{"model":"first"}}}));
            }
            Some(method @ ("thread/start" | "thread/resume")) => {
                if conversation.is_some() {
                    return;
                }
                let Ok(cwd) = std::env::current_dir().and_then(|dir| dir.canonicalize()) else {
                    return;
                };
                let Some(chat) = Conversation::open(method, params, &cwd) else {
                    return;
                };
                println!(
                    "{}",
                    json!({"id":id,"result":{"thread":{"id":chat.thread},"serviceTier":chat.tier(),"model":"second"}})
                );
                conversation = Some(chat);
            }
            Some("turn/start") => {
                let Some(chat) = conversation.as_mut() else {
                    return;
                };
                if pending.is_some()
                    || params["threadId"] != chat.thread
                    || params["model"] != "second"
                    || params["effort"] != "high"
                    || params["serviceTier"] != chat.tier()
                    || !params["input"]
                        .as_array()
                        .is_some_and(|parts| parts.len() == 1)
                {
                    return;
                }
                let Some(deltas) = params["input"][0]["text"]
                    .as_str()
                    .and_then(|text| chat.reply(text))
                else {
                    return;
                };
                let thread = chat.thread.as_str();
                turns += 1;
                let turn = format!("turn-{turns}");
                println!("{}", json!({"id":id,"result":{"turn":{"id":turn}}}));
                let used = if deltas[0] == "OPUS_" { 8000 } else { 32000 };
                println!(
                    "{}",
                    json!({"method":"thread/tokenUsage/updated","params":{
                        "threadId":thread,"turnId":turn,"tokenUsage":{
                            "total":{"totalTokens":96000},
                            "last":{"totalTokens":used},
                            "modelContextWindow":128000
                        }
                    }})
                );
                println!(
                    "{}",
                    json!({"method":"item/started","params":{
                        "threadId":thread,"turnId":turn,
                        "item":{"type":"agentMessage","id":"text","phase":"final_answer"}
                    }})
                );
                for delta in deltas {
                    println!(
                        "{}",
                        json!({"method":"item/agentMessage/delta","params":{
                            "threadId":thread,"turnId":turn,"itemId":"text","delta":delta
                        }})
                    );
                }
                if deltas == PARTIAL {
                    pending = Some(turn);
                    continue;
                }
                println!(
                    "{}",
                    json!({"method":"item/completed","params":{
                        "threadId":thread,"turnId":turn,
                        "item":{"type":"agentMessage","id":"text","phase":"final_answer","text":deltas.concat()}
                    }})
                );
                println!(
                    "{}",
                    json!({"method":"turn/completed","params":{
                        "threadId":thread,"turn":{"id":turn,"status":"completed"}
                    }})
                );
            }
            Some("turn/interrupt") => {
                let Some(turn) = pending.take() else { return };
                let Some(chat) = conversation.as_ref() else {
                    return;
                };
                let thread = chat.thread.as_str();
                if params["threadId"] != thread || params["turnId"] != turn {
                    return;
                }
                println!("{}", json!({"id":id,"result":{}}));
                println!(
                    "{}",
                    json!({"method":"turn/completed","params":{
                        "threadId":thread,"turn":{"id":turn,"status":"interrupted"}
                    }})
                );
            }
            _ => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_exact_native_resume_can_answer_the_new_request() {
        let cwd = Path::new("work").join("abc012".repeat(10) + "1234");
        let mut params = json!({
            "cwd": cwd, "model": "second", "sandbox": "read-only", "approvalPolicy": "never",
            "ephemeral": false, "serviceTier": "priority"
        });
        let mut started = Conversation::open("thread/start", &params, &cwd).unwrap();
        let prompt = json!({
            "用户请求":"OPUS-AFTER-RESTART", "引用":[],
            "正文":{"内容":"# Native E2E assistant\n\n- first line\n- second line\n"}
        })
        .to_string();
        assert!(started.reply(&prompt).is_none());

        params.as_object_mut().unwrap().remove("ephemeral");
        params["threadId"] = json!("00000000-0000-4000-8000-abc012abc012");
        params["serviceTier"] = json!("default");
        params["excludeTurns"] = json!(true);
        let mut resumed = Conversation::open("thread/resume", &params, &cwd).unwrap();
        assert_eq!(resumed.reply(&prompt).unwrap(), ["OPUS-RESUMED"]);
        for replay in ["OPUS-RECALL", "OPUS-PARTIAL", "新段落", "潮汐观测"] {
            assert!(resumed.reply(&format!("{replay}\n{prompt}")).is_none());
        }
        for (key, bad) in [
            ("threadId", json!("00000000-0000-4000-8000-abc012abc013")),
            ("serviceTier", json!("priority")),
            ("excludeTurns", json!(false)),
            ("history", json!([])),
        ] {
            let mut invalid = params.clone();
            invalid[key] = bad;
            assert!(Conversation::open("thread/resume", &invalid, &cwd).is_none());
        }
    }
}
