use super::super::tests::{
    claude_ack, claude_delta as delta, claude_result as answer, requests, submit,
};
use super::*;

fn ack(id: &str) -> Value {
    claude_ack(id, "success")
}

async fn exchange(
    session: &mut Session,
    choice: Choice,
    packets: Vec<Value>,
) -> (Result<String, Failure>, Vec<Value>, String) {
    submit(session, Provider::Claude, choice, packets).await
}

#[tokio::test]
async fn only_a_missing_session_before_submission_can_trigger_recovery() {
    let missing = "No conversation found with session ID: native";
    let error = json!({"type":"result","subtype":"error_during_execution","is_error":true,
        "session_id":"native","errors":[missing]});
    for (packets, expected, submitted) in [
        (vec![error.clone()], Failure::ResumeUnavailable, false),
        (
            vec![json!({"type":"control_response","response":{
                "request_id":"opus-init","subtype":"error","error":missing}})],
            Failure::ResumeUnavailable,
            false,
        ),
        (
            vec![
                json!({"type":"result","subtype":"error_during_execution","is_error":true,
                "errors":["Authentication failed"]}),
            ],
            Failure::Auth,
            false,
        ),
        (
            vec![json!({"type":"control_response","response":{
                "request_id":"opus-init","subtype":"success","response":{"session_id":"foreign"}}})],
            Failure::Protocol,
            false,
        ),
        (
            vec![json!({"type":"control_response","response":{
                "request_id":"opus-init","subtype":"success","response":42}})],
            Failure::Protocol,
            false,
        ),
        (vec![], Failure::Protocol, false),
        (vec![ack("opus-init"), error], Failure::Provider, true),
        (
            vec![
                ack("opus-init"),
                json!({"type":"result","subtype":"error_during_execution",
                "errors":["Authentication failed"]}),
            ],
            Failure::Auth,
            true,
        ),
    ] {
        let mut session = Session::restore("native".into());
        let (outcome, sent, visible) = exchange(&mut session, Choice::default(), packets).await;
        assert_eq!(outcome, Err(expected));
        assert_eq!(sent[0]["request"]["subtype"], "initialize");
        assert_eq!(
            sent.iter().any(|packet| packet["type"] == "user"),
            submitted
        );
        assert!(visible.is_empty());
        assert!(!session.reusable());
    }
}

#[tokio::test]
async fn discards_subagent_replay_and_late_turn_data_but_keeps_legacy_streams() {
    let mut packets = vec![delta("old transcript"), ack("opus-init")];
    for (field, value) in [
        ("agent_id", json!("helper")),
        ("parent_tool_use_id", json!("tool")),
        ("isReplay", json!(true)),
        ("origin", json!({"kind":"peer"})),
    ] {
        let mut hidden = delta("secret");
        hidden[field] = value.clone();
        packets.push(hidden);
        let mut result = answer("secret");
        result[field] = value;
        packets.push(result);
    }
    let mut stale = delta("old");
    stale["user_message_uuid"] = json!("old");
    let mut end = answer("old reply");
    end["user_message_uuid"] = json!("old");
    packets.extend([
        stale,
        delta("more old"),
        end,
        delta("answer"),
        answer("answer"),
    ]);
    let mut session = Session::restore("native".into());
    let (outcome, sent, visible) = exchange(&mut session, Choice::default(), packets).await;
    assert_eq!(outcome.as_deref(), Ok("answer"));
    assert_eq!(visible, "answer");
    assert_eq!(sent.len(), 2);
    let prompt = &sent[1];
    assert_eq!(prompt["session_id"], "native");
    assert_eq!(prompt["client_composed"], true);
    assert_eq!(prompt["message"]["content"], "follow up");
    assert!(uuid::Uuid::parse_str(prompt["uuid"].as_str().unwrap()).is_ok());
}

#[tokio::test]
async fn partial_text_and_diagnostics_never_become_completed_edits() {
    for (field, value, expected) in [
        ("result", Value::Null, Failure::Protocol),
        ("session_id", Value::Null, Failure::Protocol),
        ("api_error_status", json!(429), Failure::Limit),
        (
            "stop_reason",
            json!("model_context_window_exceeded"),
            Failure::Truncated,
        ),
        (
            "terminal_reason",
            json!("aborted_streaming"),
            Failure::Truncated,
        ),
        (
            "terminal_reason",
            json!("prompt_too_long"),
            Failure::ContextTooLong,
        ),
        ("local_command", json!("context"), Failure::Provider),
        ("num_turns", json!(0), Failure::Provider),
        (
            "deferred_tool_use",
            json!({"name":"helper"}),
            Failure::Truncated,
        ),
    ] {
        let mut end = answer("answer");
        end[field] = value;
        let (outcome, _, _) = exchange(
            &mut Session::default(),
            Choice::default(),
            vec![delta("partial"), end],
        )
        .await;
        assert_eq!(outcome, Err(expected), "{field}");
    }
}

#[tokio::test]
async fn an_assistant_error_drains_the_result_without_exposing_diagnostics() {
    for (field, value, expected) in [
        ("error", json!("authentication_failed"), Failure::Auth),
        ("error", json!("billing_error"), Failure::Limit),
        ("error", json!("server_error"), Failure::Provider),
        ("aborted", json!(true), Failure::Truncated),
    ] {
        let mut message = json!({"type":"assistant","session_id":"native",
            "message":{"content":[{"type":"text","text":"private"}]}});
        message[field] = value;
        let mut session = Session::default();
        let (outcome, _, visible) = exchange(
            &mut session,
            Choice::default(),
            vec![message, delta("private"), answer("private")],
        )
        .await;
        assert_eq!(outcome, Err(expected));
        assert!(visible.is_empty());
        assert!(session.reusable());
    }
    let detailed = vec![
        json!({"type":"assistant","session_id":"native","error":"invalid_request"}),
        json!({"type":"result","session_id":"native","subtype":"success",
            "is_error":true,"terminal_reason":"prompt_too_long","result":"private"}),
    ];
    let (outcome, _, visible) =
        exchange(&mut Session::default(), Choice::default(), detailed).await;
    assert_eq!(outcome, Err(Failure::ContextTooLong));
    assert!(visible.is_empty());
}

#[tokio::test]
async fn cancellation_while_restoring_cannot_pass_the_startup_barrier() {
    let mut session = Session::restore("native".into());
    let (tx, mut cancel) = oneshot::channel();
    let (client, server) = tokio::io::duplex(2048);
    let (mut read, mut write) = tokio::io::split(client);
    let (read_server, mut write_server) = tokio::io::split(server);
    let request = session.chat(
        Provider::Claude,
        Path::new("/empty"),
        "do not send",
        Choice::default(),
        tokio::io::BufReader::new(&mut read),
        &mut write,
        |_| panic!("unexpected content"),
        &mut cancel,
    );
    let server = async {
        let mut reader = tokio::io::BufReader::new(read_server);
        let mut packet = String::new();
        reader.read_line(&mut packet).await.unwrap();
        assert_eq!(requests(packet.as_bytes())[0]["request_id"], "opus-init");
        tx.send(()).unwrap();
        write_server
            .write_all(format!("{}\n", ack("opus-init")).as_bytes())
            .await
            .unwrap();
        reader
    };
    let (result, mut reader) = tokio::join!(request, server);
    assert_eq!(result, Err(Failure::Cancelled));
    assert!(session.reusable());
    write.shutdown().await.unwrap();
    assert!(reader.fill_buf().await.unwrap().is_empty());
}

#[tokio::test]
async fn an_unconfirmed_effort_after_switching_model_never_submits_the_prompt() {
    let mut session = Session::default();
    let selected = |name: &str| Choice {
        model: name.into(),
        effort: Some("high".into()),
        fast: None,
    };
    let (result, _, _) = exchange(&mut session, selected("opus"), vec![answer("ok")]).await;
    assert!(result.is_ok());
    let (result, sent, _) = exchange(
        &mut session,
        selected("sonnet"),
        vec![ack("opus-model-4"), claude_ack("opus-effort-4", "error")],
    )
    .await;
    assert_eq!(result, Err(Failure::Selection));
    assert_eq!(sent.len(), 2);
    assert!(sent
        .iter()
        .all(|packet| packet["type"] == "control_request"));
    assert!(!session.reusable());
    assert_eq!(session.native_id(), Some("native"));
}

#[tokio::test]
async fn clears_effort_without_changing_user_settings_and_ignores_late_acks() {
    let mut session = Session::default();
    let model = |effort| Choice {
        model: "opus".into(),
        effort,
        fast: None,
    };
    let (_, first, _) = exchange(
        &mut session,
        model(Some("high".into())),
        vec![answer("answer")],
    )
    .await;
    let (result, sent, _) = exchange(
        &mut session,
        model(None),
        vec![
            ack("opus-interrupt-3"),
            ack("opus-effort-4"),
            answer("answer"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("answer"));
    assert_eq!(sent.len(), 2);
    assert_eq!(
        sent[0]["request"],
        json!({"subtype":"apply_flag_settings","settings":{"effortLevel":null}})
    );
    assert_ne!(first[0]["uuid"], sent[1]["uuid"]);
}
