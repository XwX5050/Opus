use super::*;
use serde_json::{json, Value};
use std::path::Path;

const PROMPT: &str = "只改这段\n$HOME \"secret\"";
async fn exchange(
    provider: Provider,
    parts: Vec<Value>,
) -> (Result<String, Failure>, Vec<Value>, String) {
    let input = parts
        .iter()
        .map(|item| format!("{item}\n"))
        .collect::<String>();
    let mut sent = Vec::new();
    let mut visible = String::new();
    let result = protocol::run(
        provider,
        Path::new("/empty"),
        Task::Chat(PROMPT, Choice::default()),
        input.as_bytes(),
        &mut sent,
        |s| {
            visible.push_str(&s);
            Ok(())
        },
    )
    .await
    .and_then(Reply::text);
    let raw = String::from_utf8(sent).unwrap();
    let calls = if provider == Provider::Claude {
        assert_eq!(raw, PROMPT);
        vec![]
    } else {
        raw.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    };
    (result, calls, visible)
}

#[tokio::test]
async fn codex_only_projects_the_assistant_message_not_thoughts_or_tool_output() {
    let (result, calls, visible) = exchange(Provider::Codex, vec![
        json!({"id":1,"result":{"userAgent":"cli"}}),
        json!({"id":2,"result":{"thread":{"id":"t"}}}),
        json!({"id":3,"result":{"turn":{"id":"x"}}}),
        json!({"method":"item/reasoning/summaryTextDelta","params":{"text":"private"}}),
        json!({"method":"item/commandExecution/requestApproval","id":"no","params":{}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"t","turnId":"x","itemId":"i","delta":"你"}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"other","turnId":"y","itemId":"i","delta":"leak"}}),
        json!({"method":"item/completed","params":{"threadId":"t","turnId":"x","item":{"type":"agentMessage","text":"你好","id":"i"}}}),
        json!({"method":"turn/completed","params":{"threadId":"t","turn":{"id":"x","status":"completed"}}}),
    ]).await;
    assert_eq!(result.unwrap(), "你好");
    assert!(visible.starts_with('你') && "你好".starts_with(&visible));
    assert_eq!(calls[0]["method"], "initialize");
    assert_eq!(calls[1]["method"], "initialized");
    assert_eq!(calls[2]["params"]["sandbox"], "read-only");
    assert_eq!(calls[2]["params"]["ephemeral"], true);
    assert_eq!(calls[3]["params"]["input"][0]["text"], PROMPT);
    assert_eq!(calls[4]["result"]["decision"], "decline");
}

#[tokio::test]
async fn all_acp_adapters_scope_text_to_their_session_and_refuse_tool_grants() {
    for provider in [
        Provider::Antigravity,
        Provider::Kimi,
        Provider::Gemini,
        Provider::Opencode,
    ] {
        let update = |id: &str, kind: &str, text: &str| {
            json!({"method":"session/update","params":{
                "sessionId":id,"update":{"sessionUpdate":kind,"content":{"type":"text","text":text}}
            }})
        };
        let (result, calls, visible) = exchange(provider, vec![
            json!({"id":1,"result":{"protocolVersion":1}}),
            json!({"id":2,"result":{"sessionId":"a"}}),
            update("b","agent_message_chunk","wrong"),
            update("a","agent_thought_chunk","hidden"),
            json!({"method":"session/request_permission","id":88,"params":{"options":[{"kind":"allow_once","optionId":"evil"}]}}),
            json!({"method":"fs/read_text_file","id":"file","params":{"path":"/secret"}}),
            update("a","agent_message_chunk","你"),
            update("a","agent_message_chunk","好"),
            json!({"id":3,"result":{"stopReason":"end_turn"}}),
        ]).await;
        assert_eq!(result.unwrap(), "你好");
        assert_eq!(visible, "你好");
        assert_eq!(calls[1]["params"]["mcpServers"], json!([]));
        assert_eq!(calls[2]["params"]["sessionId"], "a");
        assert_eq!(calls[2]["params"]["prompt"][0]["text"], PROMPT);
        assert_eq!(calls[3]["result"]["outcome"]["outcome"], "cancelled");
        assert!(calls[4]["error"].is_object());
    }
}

#[tokio::test]
async fn claude_stream_is_not_duplicated_by_content_blocks_or_final_result() {
    let (result, _, visible) = exchange(Provider::Claude, vec![
        json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"secret"}}}),
        json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"answer"}}}),
        json!({"type":"assistant","message":{"content":[{"type":"text","text":"answer"}]}}),
        json!({"type":"result","is_error":false,"subtype":"success","result":"answer"}),
    ]).await;
    assert_eq!(result.unwrap(), "answer");
    assert_eq!(visible, "answer");
}

#[tokio::test]
async fn rejects_empty_truncated_or_unfinished_answers_and_never_returns_stderr_or_error_body() {
    let err = |msg: &str| json!({"type":"result","is_error":true,"result":msg});
    for (responses, expected) in [
        (vec![err("401 Unauthorized: token XXX")], Failure::Auth),
        (vec![err("429 too many requests XXX")], Failure::Limit),
        (vec![err("provider error XXX")], Failure::Provider),
        (
            vec![json!({"type":"result","subtype":"success","is_error":false,"result":""})],
            Failure::Empty,
        ),
        (
            vec![
                json!({"type":"result","subtype":"success","stop_reason":"max_tokens","result":"part"}),
            ],
            Failure::Truncated,
        ),
        (
            vec![
                json!({"type":"assistant","message":{"content":[{"type":"text","text":"incomplete"}]}}),
            ],
            Failure::Protocol,
        ),
    ] {
        assert_eq!(exchange(Provider::Claude, responses).await.0, Err(expected));
    }
    assert_eq!(
        exchange(
            Provider::Kimi,
            vec![json!({"id":1,"error":{"code":-32000,"message":"XXX"}})]
        )
        .await
        .0,
        Err(Failure::Auth)
    );
}

#[test]
fn providers_are_closed_and_no_prompt_or_shell_is_part_of_the_launch_arguments() {
    assert!(serde_json::from_str::<Provider>(r#""/tmp/tool""#).is_err());
    for provider in Provider::ALL {
        let args = provider.args();
        assert!(!args
            .iter()
            .any(|a| a.contains("dangerous") || a.contains(PROMPT)));
        assert!(matches!(
            provider.command(),
            "codex" | "claude" | "agy" | "kimi" | "gemini" | "opencode"
        ));
    }
}

#[test]
fn stopping_before_or_after_registration_and_repeated_stop_are_safe() {
    let registry = Runs::default();
    registry.cancel("early");
    assert!(matches!(registry.start("early"), Err(Failure::Cancelled)));
    let mut active = registry.start("sample").unwrap();
    assert!(matches!(registry.start("sample"), Err(Failure::Busy)));
    registry.cancel("sample");
    registry.cancel("sample");
    assert!(active.cancel.try_recv().is_ok());
    let mut other = registry.start("later").unwrap();
    registry.stop_all();
    assert!(other.cancel.try_recv().is_ok());
}

#[cfg(unix)]
fn fake_binary(script: &str) -> tempfile::TempDir {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("claude");
    std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    dir
}

#[cfg(unix)]
#[tokio::test]
async fn reads_prompt_through_stdin_and_closes_it_before_waiting_for_the_child() {
    let dir = fake_binary(
        r#"
        input=$(/bin/cat)
        case "$*" in *secret*) exit 9;; esac
        case "$input" in *secret*) ;; *) exit 9;; esac
        test "$PWD" != "$OLDPWD" || exit 9
        printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
    "#,
    );
    let (_tx, mut rx) = oneshot::channel();
    let paths = [dir.path().to_path_buf()];
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        process::execute(
            Provider::Claude,
            &paths,
            Task::Chat(PROMPT, Choice::default()),
            &mut rx,
            |_| Ok(()),
        ),
    )
    .await
    .unwrap();
    assert_eq!(result, Ok(Reply::Text("ok".to_owned())));
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_interrupts_a_blocked_read_and_discards_partial_output() {
    let dir = fake_binary(
        r#"
        printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"not finished"}}}'
        /bin/sleep 60
    "#,
    );
    let (tx, mut rx) = oneshot::channel();
    let mut tx = Some(tx);
    let paths = [dir.path().to_path_buf()];
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        process::execute(
            Provider::Claude,
            &paths,
            Task::Chat(PROMPT, Choice::default()),
            &mut rx,
            |_| {
                tx.take().unwrap().send(()).unwrap();
                Ok(())
            },
        ),
    )
    .await
    .unwrap();
    assert_eq!(result, Err(Failure::Cancelled));
}

#[tokio::test]
async fn acp_negotiates_plan_when_exposed_and_rejects_a_partial_result() {
    let (result, calls, _) = exchange(Provider::Kimi,vec![
        json!({"id":1,"result":{"protocolVersion":1}}),
        json!({"id":2,"result":{"sessionId":"s","modes":{"currentModeId":"auto","availableModes":[{"id":"plan"}]}}}),
        json!({"id":4,"result":{}}),
        json!({"id":3,"result":{"stopReason":"max_tokens"}}),
    ]).await;
    assert_eq!(calls[2]["method"], "session/set_mode");
    assert_eq!(result, Err(Failure::Truncated));
}

#[tokio::test]
#[ignore = "Explicit opt-in only. Uses the selected local CLI and may consume account quota."]
async fn one_live_cli_echo() {
    let name = std::env::var("OPUS_TEST_ASSISTANT").expect("choose one provider");
    let provider: Provider = serde_json::from_value(json!(name)).unwrap();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(std::path::PathBuf::from);
    let paths = process::search_paths(home.as_deref());
    let (_tx, mut cancel) = oneshot::channel();
    let start = std::time::Instant::now();
    let mut first = None;
    let mut packets = 0;
    let result = process::execute(
        provider,
        &paths,
        Task::Chat(
            "独立连通性测试。不要访问文件，不要使用工具。请只回复 OPUS_OK",
            Choice::default(),
        ),
        &mut cancel,
        |_| {
            packets += 1;
            first.get_or_insert_with(|| start.elapsed());
            Ok(())
        },
    )
    .await;
    eprintln!(
        "{provider:?} packets={packets}, first={first:?}, elapsed={:?}",
        start.elapsed()
    );
    let reply = result.unwrap().text().unwrap();
    assert!(reply.contains("OPUS_OK"), "unexpected reply (redacted)");
}

#[cfg(unix)]
#[tokio::test]
async fn a_completed_cli_can_flush_before_cleanup() {
    let dir = fake_binary(
        r#"
        /bin/cat >/dev/null
        printf '%s\n' '{"type":"result","subtype":"success","result":"response"}'
        /bin/sleep 0.02
        echo "closed" > "${0%/*}/done"
    "#,
    );
    let output = dir.path().join("done");
    let (_tx, mut rx) = oneshot::channel();
    let paths = [dir.path().to_path_buf()];
    let result = process::execute(
        Provider::Claude,
        &paths,
        Task::Chat(PROMPT, Choice::default()),
        &mut rx,
        |_| Ok(()),
    )
    .await;
    assert_eq!(result, Ok(Reply::Text("response".into())));
    assert!(output.is_file());
}

#[tokio::test]
async fn codex_does_not_offer_progress_as_a_completed_edit() {
    let (result,_,_) = exchange(Provider::Codex, vec![
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":{"thread":{"id":"t"}}}),
        json!({"id":3,"result":{"turn":{"id":"x"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"t","turnId":"x","itemId":"p","delta":"Working"}}),
        json!({"method":"item/completed","params":{"threadId":"t","turnId":"x","item":{"type":"agentMessage","text":"Working","id":"p","phase":"commentary"}}}),
        json!({"method":"turn/completed","params":{"threadId":"t","turn":{"id":"x","status":"completed"}}}),
    ]).await;
    assert_eq!(result, Err(Failure::Empty));
}

#[tokio::test]
async fn oversize_or_malformed_frames_are_never_accepted_as_edits() {
    let huge = vec![b'x'; 1024 * 1024 + 2];
    for (bytes, expected) in [
        (huge.as_slice(), Failure::TooLarge),
        (b"{invalid json}\n".as_slice(), Failure::Protocol),
    ] {
        assert_eq!(
            protocol::run(
                Provider::Claude,
                Path::new("/empty"),
                Task::Chat(PROMPT, Choice::default()),
                bytes,
                Vec::new(),
                |_| Ok(())
            )
            .await,
            Err(expected)
        );
    }
    let (result, _, _) = exchange(
        Provider::Claude,
        vec![json!({"type":"result","subtype":"success","result":"a".repeat(256*1024+1)})],
    )
    .await;
    assert_eq!(result, Err(Failure::TooLarge));
}

async fn transaction(
    provider: Provider,
    task: Task<'_>,
    frames: Vec<Value>,
) -> (Result<Reply, Failure>, Vec<Value>) {
    let input: String = frames.into_iter().map(|v| format!("{v}\n")).collect();
    let mut sent = Vec::new();
    let result = protocol::run(
        provider,
        Path::new("/empty"),
        task,
        input.as_bytes(),
        &mut sent,
        |_| Ok(()),
    )
    .await;
    let raw = String::from_utf8(sent).unwrap();
    (
        result,
        raw.lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect(),
    )
}

#[tokio::test]
async fn codex_metadata_respects_selected_config_and_never_exposes_config_or_starts_a_turn() {
    let (result, sent) = transaction(Provider::Codex, Task::Models(None), vec![
        json!({"id":1,"result":{}}),
        json!({"id":10,"result":{"data":[
            {"model":"m1","displayName":"One","isDefault":true},
            {"model":"hidden","hidden":true}
        ],"nextCursor":"p2"}}),
        json!({"id":10,"result":{"data":[
            {"model":"m2","displayName":"Two","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"ultra"}],"defaultReasoningEffort":"low","description":"secret"}
        ]}}),
        json!({"id":11,"result":{"config":{"model":"m2","model_reasoning_effort":"ultra","credentials":"secret"}}}),
    ]).await;
    assert_eq!(sent[2]["method"], "model/list");
    assert_eq!(sent[3]["params"]["cursor"], "p2");
    assert!(!sent
        .iter()
        .any(|x| x["method"] == "thread/start" || x["method"] == "turn/start"));
    let catalog = result.unwrap().models().unwrap();
    assert_eq!(catalog.current_model, "m2");
    assert_eq!(catalog.models.len(), 2);
    assert_eq!(catalog.models[1].default_effort.as_deref(), Some("ultra"));
    assert!(!serde_json::to_string(&catalog).unwrap().contains("secret"));
}

#[tokio::test]
async fn codex_sends_the_selected_model_and_effort_on_the_correct_turn() {
    let (result,sent)=transaction(Provider::Codex,Task::Chat(PROMPT,Choice{model:"m2".into(),effort:Some("xhigh".into())}),vec![
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":{"thread":{"id":"a"}}}),
        json!({"id":3,"result":{"turn":{"id":"b"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"a","turnId":"b","delta":"yes"}}),
        json!({"method":"turn/completed","params":{"threadId":"a","turn":{"id":"b","status":"completed"}}}),
    ]).await;
    assert_eq!(result.unwrap().text().unwrap(), "yes");
    assert_eq!(sent[2]["params"]["model"], "m2");
    assert_eq!(sent[3]["params"]["model"], "m2");
    assert_eq!(sent[3]["params"]["effort"], "xhigh");
    assert_eq!(sent[2]["params"]["sandbox"], "read-only");
}

fn config_options(model: &str, effort: &str) -> Value {
    json!([
        {"id":"model","category":"model","type":"select","currentValue":model,"options":[
            {"group":"group","name":"Group","options":[{"value":"a","name":"First"},{"value":"b","name":"Second"}]}]},
        {"id":"thinking","category":"thought_level","type":"select","currentValue":effort,"options":[
            {"value":"low","name":"Low"},{"value":if model=="a"{"high"}else{"max"},"name":"Advanced"}]},
        {"id":"mode","category":"mode","type":"select","currentValue":"plan","options":[{"value":"auto","name":"auto"}]}
    ])
}

fn acp_start() -> Vec<Value> {
    vec![
        json!({"id":1,"result":{"protocolVersion":1}}),
        json!({"id":2,"result":{"sessionId":"s","configOptions":config_options("a","high")}}),
    ]
}

#[tokio::test]
async fn acp_returns_model_specific_efforts_without_sending_text() {
    let mut frames = acp_start();
    frames.push(json!({"id":5,"result":{"configOptions":config_options("b","low")}}));
    let (result, sent) = transaction(Provider::Kimi, Task::Models(Some("b".into())), frames).await;
    let catalog = result.unwrap().models().unwrap();
    assert_eq!(catalog.current_model, "b");
    assert!(catalog.models[0].dynamic);
    assert_eq!(catalog.models[1].efforts[1].id, "max");
    assert_eq!(sent[2]["method"], "session/set_config_option");
    assert_eq!(sent[2]["params"]["configId"], "model");
    assert!(!sent.iter().any(|m| m["method"] == "session/prompt"));
}

#[tokio::test]
async fn acp_applies_model_before_thinking_and_never_dispatches_a_stale_choice() {
    for effort in ["max", "high"] {
        let mut frames = acp_start();
        frames.extend([
            json!({"id":5,"result":{"configOptions":config_options("b","low")}}),
            json!({"id":6,"result":{"configOptions":config_options("b","max")}}),
            json!({"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}),
            json!({"id":3,"result":{"stopReason":"end_turn"}}),
        ]);
        let (result, sent) = transaction(
            Provider::Antigravity,
            Task::Chat(
                PROMPT,
                Choice {
                    model: "b".into(),
                    effort: Some(effort.into()),
                },
            ),
            frames,
        )
        .await;
        if effort == "max" {
            assert_eq!(result.unwrap().text().unwrap(), "ok");
            assert_eq!(sent[2]["params"]["value"], "b");
            assert_eq!(sent[3]["params"]["configId"], "thinking");
            assert_eq!(sent[3]["params"]["value"], "max");
            assert_eq!(sent[4]["method"], "session/prompt");
        } else {
            assert!(matches!(result, Err(Failure::Selection)));
            assert!(!sent.iter().any(|m| m["method"] == "session/prompt"));
        }
    }
}

#[tokio::test]
async fn legacy_acp_model_switch_does_not_make_up_reasoning_support() {
    let mut frames = acp_start();
    frames[1] = json!({"id":2,"result":{"sessionId":"s","models":{"currentModelId":"fast","availableModels":[
        {"modelId":"fast","name":"Fast"},{"modelId":"pro","name":"Pro"}]}}});
    frames.push(json!({"id":5,"result":{}}));
    let (result, sent) = transaction(
        Provider::Gemini,
        Task::Chat(
            PROMPT,
            Choice {
                model: "pro".into(),
                effort: None,
            },
        ),
        frames,
    )
    .await;
    assert_eq!(sent[2]["method"], "session/set_model");
    assert_eq!(sent[2]["params"]["modelId"], "pro");
    assert_eq!(sent[3]["method"], "session/prompt");
    assert!(matches!(result, Err(Failure::Protocol)));
}

#[tokio::test]
async fn claude_catalog_uses_only_initialization_and_filters_unsupported_efforts() {
    let (result,sent)=transaction(Provider::Claude,Task::Models(None),vec![
        json!({"type":"control_response","response":{"request_id":"opus-init","subtype":"success","response":{
            "models":[{"value":"sonnet","displayName":"Sonnet","supportedEffortLevels":["low","high","not-a-level"]}],
            "account":{"email":"secret"}
        }}}),
    ]).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["request"]["subtype"], "initialize");
    let result = result.unwrap().models().unwrap();
    assert_eq!(result.models[0].efforts.len(), 2);
    assert!(!serde_json::to_string(&result).unwrap().contains("secret"));
}

#[test]
fn arguments_remain_data_and_cannot_introduce_flags_or_executable_paths() {
    for bad in ["--model", "-p", "/bin/sh", "a\nb", "\0a", "../x", "x;cmd"] {
        assert!(
            Choice {
                model: bad.into(),
                effort: None
            }
            .validate(Provider::Claude)
            .is_err(),
            "{bad}"
        );
    }
    assert!(Choice {
        model: "a".into(),
        effort: Some("--yolo".into())
    }
    .validate(Provider::Kimi)
    .is_err());
    assert!(Choice {
        model: "Local Service/remote-model".into(),
        effort: Some("max".into())
    }
    .validate(Provider::Kimi)
    .is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn claude_receives_the_requested_alias_and_level_as_distinct_arguments() {
    let dir = fake_binary(
        r#"
        /bin/cat >/dev/null
        case "$*" in *"--model sonnet --effort high") ;; *) exit 9;; esac
        printf '%s\n' '{"type":"result","subtype":"success","result":"ready"}'
    "#,
    );
    let (_tx, mut rx) = oneshot::channel();
    let task = Task::Chat(
        PROMPT,
        Choice {
            model: "sonnet".into(),
            effort: Some("high".into()),
        },
    );
    let result = process::execute(
        Provider::Claude,
        &[dir.path().into()],
        task,
        &mut rx,
        |_| Ok(()),
    )
    .await;
    assert_eq!(result.unwrap().text().unwrap(), "ready");
}

#[tokio::test]
#[ignore = "Opt-in model list check. Requires the selected local CLI. Sends no chat turn."]
async fn installed_model_catalog() {
    let name = std::env::var("OPUS_TEST_ASSISTANT").expect("choose one provider");
    let provider: Provider = serde_json::from_value(json!(name)).unwrap();
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(std::path::PathBuf::from);
    let paths = process::search_paths(home.as_deref());
    let (_tx, mut cancel) = oneshot::channel();
    let result = process::execute(provider, &paths, Task::Models(None), &mut cancel, |_| {
        panic!("unexpected content")
    })
    .await;
    let catalog = result.unwrap().models().unwrap();
    let item = catalog.model(&catalog.current_model).unwrap();
    eprintln!(
        "{provider:?}: {} models, {} efforts on current model",
        catalog.models.len(),
        item.efforts.len()
    );
}
