use super::*;

pub(super) fn frames(packets: Vec<Value>) -> String {
    packets
        .into_iter()
        .map(|packet| format!("{packet}\n"))
        .collect()
}

pub(super) fn requests(output: &[u8]) -> Vec<Value> {
    std::str::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

pub(super) fn codex_answer(turn: &str, text: &str) -> Value {
    json!({"method":"item/completed","params":{"threadId":"native","turnId":turn,
        "item":{"type":"agentMessage","text":text}}})
}

pub(super) fn codex_end(turn: &str, status: &str) -> Value {
    json!({"method":"turn/completed","params":{"threadId":"native",
        "turn":{"id":turn,"status":status}}})
}

#[tokio::test]
async fn codex_turns_share_one_durable_thread_but_never_previous_events() {
    let input = frames(vec![
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":{"thread":{"id":"native"}}}),
        json!({"id":3,"result":{"turn":{"id":"one"}}}),
        codex_answer("one", "first"),
        codex_end("one", "completed"),
        json!({"id":4,"result":{"turn":{"id":"two"}}}),
        codex_answer("one", "stale"),
        codex_end("one", "completed"),
        codex_answer("two", "second"),
        codex_end("two", "completed"),
    ]);
    let mut input = input.as_bytes();
    let mut sent = Vec::new();
    let mut session = Session::default();
    for (prompt, answer) in [("A", "first"), ("B", "second")] {
        let mut visible = String::new();
        let (_tx, mut cancel) = oneshot::channel();
        let result = session
            .chat(
                Provider::Codex,
                Path::new("/empty"),
                prompt,
                Choice::default(),
                &mut input,
                &mut sent,
                |event| {
                    if let AssistantEvent::Text(text) = event {
                        visible.push_str(&text);
                    }
                    Ok(())
                },
                &mut cancel,
            )
            .await;
        assert_eq!(result.as_deref(), Ok(answer));
        assert_eq!(visible, answer);
        assert_eq!(session.native_id(), Some("native"));
        assert!(session.reusable());
    }
    let sent = requests(&sent);
    assert_eq!(sent.len(), 5);
    assert_eq!(sent[2]["params"]["ephemeral"], false);
    assert_eq!(sent[4]["method"], "turn/start");
    assert_eq!(sent[4]["params"]["threadId"], "native");
    assert_eq!(sent[4]["params"]["input"][0]["text"], "B");
}

pub(super) async fn submit(
    session: &mut Session,
    provider: Provider,
    choice: Choice,
    input: Vec<Value>,
) -> (Result<String, Failure>, Vec<Value>, String) {
    let input = frames(input);
    let mut sent = Vec::new();
    let mut visible = String::new();
    let (_tx, mut cancel) = oneshot::channel();
    let result = session
        .chat(
            provider,
            Path::new("/empty"),
            "follow up",
            choice,
            input.as_bytes(),
            &mut sent,
            |event| {
                if let AssistantEvent::Text(text) = event {
                    visible.push_str(&text);
                }
                Ok(())
            },
            &mut cancel,
        )
        .await;
    (result, requests(&sent), visible)
}

#[tokio::test]
async fn codex_restores_only_the_requested_thread_without_hydrating_history() {
    for id in ["native", "foreign"] {
        let mut session = Session::restore("native".into());
        let (result, calls, visible) = submit(
            &mut session,
            Provider::Codex,
            Choice::default(),
            vec![
                json!({"id":1,"result":{}}),
                codex_answer("previous", "history"),
                json!({"id":2,"result":{"thread":{"id":id}}}),
                json!({"id":3,"result":{"turn":{"id":"new"}}}),
                codex_answer("new", "now"),
                codex_end("new", "completed"),
            ],
        )
        .await;
        assert_eq!(calls[2]["method"], "thread/resume");
        assert_eq!(calls[2]["params"]["threadId"], "native");
        assert_eq!(calls[2]["params"]["excludeTurns"], true);
        assert_eq!(calls[2]["params"]["sandbox"], "read-only");
        assert_eq!(calls[2]["params"]["approvalPolicy"], "never");
        if id == "native" {
            assert_eq!(result.as_deref(), Ok("now"));
            assert_eq!(visible, "now");
        } else {
            assert_eq!(result, Err(Failure::Protocol));
            assert_eq!(calls.len(), 3);
            assert!(!session.reusable());
        }
    }
}

pub(super) const ACP: [Provider; 4] = [
    Provider::Antigravity,
    Provider::Kimi,
    Provider::Gemini,
    Provider::Opencode,
];

pub(super) fn acp_init(capabilities: Value) -> Value {
    json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":capabilities}})
}

pub(super) fn acp_text(text: &str) -> Value {
    json!({"method":"session/update","params":{"sessionId":"native","update":{
        "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":text}
    }}})
}

pub(super) fn acp_end(id: u64, stop: &str) -> Value {
    json!({"id":id,"result":{"stopReason":stop}})
}

#[tokio::test]
async fn all_acp_adapters_keep_one_session_and_reset_one_turn_buffers() {
    for provider in ACP {
        let mut session = Session::default();
        let (result, calls, _) = submit(
            &mut session,
            provider,
            Choice::default(),
            vec![
                acp_init(json!({})),
                json!({"id":2,"result":{"sessionId":"native"}}),
                acp_text("first"),
                acp_end(3, "end_turn"),
            ],
        )
        .await;
        assert_eq!(result.as_deref(), Ok("first"));
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[1]["method"], "session/new");
        assert_eq!(session.native_id(), Some("native"));
        assert!(session.reusable());
        let (result, calls, visible) = submit(
            &mut session,
            provider,
            Choice::default(),
            vec![
                acp_end(3, "cancelled"),
                acp_text("second"),
                acp_end(4, "end_turn"),
            ],
        )
        .await;
        assert_eq!(result.as_deref(), Ok("second"));
        assert_eq!(visible, "second");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["method"], "session/prompt");
        assert_eq!(calls[0]["params"]["sessionId"], "native");
    }
}

#[tokio::test]
async fn acp_resumes_or_loads_only_when_advertised_and_discards_replays() {
    for (capability, method) in [
        (
            json!({"sessionCapabilities":{"resume":{}},"loadSession":true}),
            "session/resume",
        ),
        (json!({"loadSession":true}), "session/load"),
        (json!({"sessionCapabilities":{"resume":null}}), ""),
    ] {
        let mut session = Session::restore("native".into());
        let (result, calls, visible) = submit(
            &mut session,
            Provider::Kimi,
            Choice::default(),
            vec![
                acp_init(capability),
                acp_text("history"),
                json!({"id":2,"result":{}}),
                acp_text("now"),
                acp_end(3, "end_turn"),
            ],
        )
        .await;
        if method.is_empty() {
            assert_eq!(result, Err(Failure::ResumeUnavailable));
            assert_eq!(calls.len(), 1);
            assert!(!session.reusable());
            continue;
        }
        assert_eq!(result.as_deref(), Ok("now"));
        assert_eq!(visible, "now");
        assert_eq!(calls[1]["method"], method);
        assert_eq!(
            calls[1]["params"],
            json!({"sessionId":"native","cwd":"/empty","mcpServers":[]})
        );
        assert_eq!(calls[2]["params"]["sessionId"], "native");
    }
}

#[tokio::test]
async fn acp_resets_plan_mode_and_rechecks_effort_after_model_change() {
    let config = |model: &str, effort: &str| {
        json!([
            {"id":"model","type":"select","currentValue":model,"options":[{"value":"a"},{"value":"b"}]},
            {"id":"effort","type":"select","currentValue":effort,"options":[{"value":"low"},{"value":if model=="a" {"high"} else {"max"}}]}
        ])
    };
    let mut session = Session::default();
    let (result, _, _) = submit(
        &mut session,
        Provider::Gemini,
        Choice::default(),
        vec![
            acp_init(json!({})),
            json!({"id":2,"result":{"sessionId":"native","configOptions":config("a","high"),
            "modes":{"currentModeId":"plan","availableModes":[{"id":"plan"}]}}}),
            json!({"method":"session/update","params":{"sessionId":"native",
            "update":{"sessionUpdate":"current_mode_update","currentModeId":"auto"}}}),
            acp_text("one"),
            acp_end(3, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("one"));
    let choice = Choice {
        model: "b".into(),
        effort: Some("max".into()),
        fast: None,
    };
    let (result, calls, _) = submit(
        &mut session,
        Provider::Gemini,
        choice,
        vec![
            json!({"id":4,"result":{"configOptions":config("b","low")}}),
            json!({"id":5,"result":{"configOptions":config("b","max")}}),
            json!({"id":6,"result":{}}),
            acp_text("two"),
            acp_end(7, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("two"));
    assert_eq!(calls[0]["params"]["configId"], "model");
    assert_eq!(calls[1]["params"]["configId"], "effort");
    assert_eq!(calls[2]["method"], "session/set_mode");
    assert_eq!(calls[3]["method"], "session/prompt");
}

pub(super) fn claude_result(text: &str) -> Value {
    json!({"type":"result","session_id":"native","subtype":"success","result":text})
}

pub(super) fn claude_delta(text: &str) -> Value {
    json!({"type":"stream_event","session_id":"native","event":{"type":"content_block_delta",
        "delta":{"type":"text_delta","text":text}}})
}

pub(super) fn claude_ack(request_id: &str, subtype: &str) -> Value {
    json!({"type":"control_response","response":{"request_id":request_id,"subtype":subtype}})
}

#[tokio::test]
async fn claude_keeps_stdin_open_and_sends_only_new_content_after_control_acks() {
    let mut session = Session::default();
    let choice = Choice {
        model: "sonnet".into(),
        effort: Some("high".into()),
        fast: None,
    };
    let (result, calls, visible) = submit(
        &mut session,
        Provider::Claude,
        choice,
        vec![
            json!({"type":"system","subtype":"init","session_id":"native"}),
            claude_delta("first"),
            claude_result("first"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("first"));
    assert_eq!(visible, "first");
    assert_eq!(session.native_id(), Some("native"));
    assert!(session.reusable());
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["type"], "user");
    assert_eq!(calls[0]["message"]["content"], "follow up");
    let choice = Choice {
        model: "opus".into(),
        effort: Some("low".into()),
        fast: None,
    };
    let packets = vec![
        claude_ack("opus-model-4", "success"),
        claude_ack("opus-effort-4", "success"),
        json!({"type":"control_request","request_id":"tool","request":{"subtype":"can_use_tool"}}),
        claude_delta("second"),
        claude_result("second"),
    ];
    let (result, calls, visible) = submit(&mut session, Provider::Claude, choice, packets).await;
    assert_eq!(result.as_deref(), Ok("second"));
    assert_eq!(visible, "second");
    assert_eq!(
        calls[0]["request"],
        json!({"subtype":"set_model","model":"opus"})
    );
    assert_eq!(
        calls[1]["request"],
        json!({"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}})
    );
    assert_eq!(
        calls[2]["message"],
        json!({"role":"user","content":"follow up"})
    );
    assert_eq!(calls[3]["response"]["response"]["behavior"], "deny");
    let (result, calls, _) = submit(
        &mut session,
        Provider::Claude,
        Choice::default(),
        vec![claude_ack("opus-model-5", "error")],
    )
    .await;
    assert_eq!(result, Err(Failure::Selection));
    assert_eq!(calls.len(), 1, "Do not submit content on a declined model");
}

#[tokio::test]
async fn claude_restored_child_must_answer_for_the_bound_session() {
    for id in ["native", "foreign"] {
        let mut session = Session::restore("native".into());
        let (result, calls, _) = submit(
            &mut session,
            Provider::Claude,
            Choice::default(),
            vec![
                claude_ack("opus-init", "success"),
                json!({"type":"system","subtype":"init","session_id":id}),
                claude_result("ok"),
            ],
        )
        .await;
        assert_eq!(calls[0]["request_id"], "opus-init");
        assert_eq!(calls[1]["session_id"], "native");
        if id == "native" {
            assert_eq!(result.as_deref(), Ok("ok"));
        } else {
            assert_eq!(result, Err(Failure::Protocol));
            assert!(!session.reusable());
        }
    }
}

#[tokio::test]
async fn fast_on_an_existing_thread_requires_a_supported_model_and_confirmation_before_text() {
    for (enabled, confirmed) in [(true, true), (true, false), (false, false)] {
        let mut state = Session::default();
        let choice = |fast| Choice {
            model: "gpt".into(),
            effort: Some("high".into()),
            fast: Some(fast),
        };
        let (result, _, _) = submit(
            &mut state,
            Provider::Codex,
            choice(false),
            vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"thread":{"id":"native"},"serviceTier":"default"}}),
                json!({"id":3,"result":{"turn":{"id":"one"}}}),
                codex_answer("one", "ok"),
                codex_end("one", "completed"),
            ],
        )
        .await;
        assert!(result.is_ok());
        let tier = if confirmed { "priority" } else { "default" };
        let packets = vec![
            json!({"id":4,"result":{"data":[{"model":"gpt","serviceTiers":[{"id":"priority"}]}]}}),
            json!({"id":5,"result":{"config":{"features":{"fast_mode":enabled}}}}),
            json!({"id":6,"result":{}}),
            json!({"method":"thread/settings/updated","params":{"threadId":"native",
                "threadSettings":{"model":"gpt","serviceTier":tier}}}),
            json!({"id":7,"result":{"turn":{"id":"two"}}}),
            codex_answer("two", "ok"),
            codex_end("two", "completed"),
        ];
        let (result, calls, _) = submit(&mut state, Provider::Codex, choice(true), packets).await;
        if enabled && confirmed {
            assert_eq!(result.as_deref(), Ok("ok"));
            assert_eq!(calls[2]["method"], "thread/settings/update");
            assert_eq!(calls[2]["params"]["threadId"], "native");
            assert_eq!(calls[3]["params"]["serviceTier"], "priority");
            let (_, calls, _) = submit(
                &mut state,
                Provider::Codex,
                Choice::default(),
                vec![
                    json!({"id":8,"result":{"turn":{"id":"three"}}}),
                    codex_answer("three", "ok"),
                    codex_end("three", "completed"),
                ],
            )
            .await;
            assert_eq!(calls[0]["params"]["serviceTier"], "default");
        } else {
            assert_eq!(result, Err(Failure::FastUnavailable));
            assert!(calls.iter().all(|m| m["method"] != "turn/start"));
        }
    }
}

#[tokio::test]
async fn cancellation_drains_the_matching_terminal_before_any_provider_can_continue() {
    for provider in Provider::ALL {
        let (interrupted, next) = match provider {
            Provider::Codex => (
                vec![
                    json!({"id":1,"result":{}}),
                    json!({"id":2,"result":{"thread":{"id":"native"}}}),
                    json!({"id":3,"result":{"turn":{"id":"one"}}}),
                    codex_answer("one", "partial"),
                    codex_answer("one", "discard"),
                    codex_end("one", "interrupted"),
                ],
                vec![
                    json!({"id":"interrupt-3","error":{"code":-32600,"message":"late"}}),
                    json!({"id":4,"result":{"turn":{"id":"two"}}}),
                    codex_answer("two", "ok"),
                    codex_end("two", "completed"),
                ],
            ),
            Provider::Claude => (
                vec![
                    claude_delta("partial"),
                    claude_delta("discard"),
                    json!({"type":"result","session_id":"native","subtype":"error_during_execution","is_error":true}),
                ],
                vec![
                    claude_ack("opus-interrupt-3", "success"),
                    claude_delta("ok"),
                    claude_result("ok"),
                ],
            ),
            _ => (
                vec![
                    acp_init(json!({})),
                    json!({"id":2,"result":{"sessionId":"native"}}),
                    acp_text("partial"),
                    acp_text("discard"),
                    acp_end(3, "cancelled"),
                ],
                vec![acp_text("ok"), acp_end(4, "end_turn")],
            ),
        };
        let mut session = Session::default();
        let mut sent = Vec::new();
        let (tx, mut cancel) = oneshot::channel();
        let mut tx = Some(tx);
        let input = frames(interrupted);
        let mut visible = String::new();
        let result = session
            .chat(
                provider,
                Path::new("/empty"),
                "question",
                Choice::default(),
                input.as_bytes(),
                &mut sent,
                |event| {
                    if let AssistantEvent::Text(delta) = event {
                        visible.push_str(&delta);
                        tx.take().unwrap().send(()).unwrap();
                    }
                    Ok(())
                },
                &mut cancel,
            )
            .await;
        assert_eq!(result, Err(Failure::Cancelled));
        assert_eq!(visible, "partial");
        assert!(session.reusable());
        let packets = requests(&sent);
        let interrupt = packets.last().unwrap();
        match provider {
            Provider::Codex => {
                assert_eq!(interrupt["method"], "turn/interrupt");
                assert_eq!(
                    interrupt["params"],
                    json!({"threadId":"native","turnId":"one"})
                );
            }
            Provider::Claude => assert_eq!(interrupt["request"]["subtype"], "interrupt"),
            _ => {
                assert_eq!(interrupt["method"], "session/cancel");
                assert!(interrupt.get("id").is_none());
                assert_eq!(interrupt["params"]["sessionId"], "native");
            }
        }
        let (result, _, visible) = submit(&mut session, provider, Choice::default(), next).await;
        assert_eq!(result.as_deref(), Ok("ok"));
        assert_eq!(visible, "ok");
    }
}

#[tokio::test]
async fn eof_corrupt_frames_and_abandoned_requests_invalidate_the_live_stream() {
    for bytes in [
        b"".as_slice(),
        b"{oops}\n",
        b"{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"unfinished\"}",
    ] {
        let mut session = Session::default();
        let (_tx, mut cancel) = oneshot::channel();
        let result = session
            .chat(
                Provider::Claude,
                Path::new("/empty"),
                "question",
                Choice::default(),
                bytes,
                Vec::new(),
                |_| Ok(()),
                &mut cancel,
            )
            .await;
        assert_eq!(result, Err(Failure::Protocol));
        assert!(!session.reusable());
    }
    let mut session = Session::default();
    let (_tx, mut cancel) = oneshot::channel();
    let (reader, _writer) = tokio::io::duplex(32);
    let request = session.chat(
        Provider::Claude,
        Path::new("/empty"),
        "question",
        Choice::default(),
        tokio::io::BufReader::new(reader),
        Vec::new(),
        |_| Ok(()),
        &mut cancel,
    );
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(10), request)
            .await
            .is_err()
    );
    assert!(!session.reusable());
}

#[tokio::test]
async fn only_one_valid_native_id_and_provider_can_own_a_live_session() {
    for id in [
        "",
        " ",
        "\n",
        " native",
        "native ",
        "a\0b",
        &"x".repeat(513),
    ] {
        let mut session = Session::restore(id.to_owned());
        assert!(session.native_id().is_none());
        let (result, sent, visible) =
            submit(&mut session, Provider::Kimi, Choice::default(), vec![]).await;
        assert_eq!(result, Err(Failure::ResumeUnavailable));
        assert!(sent.is_empty() && visible.is_empty() && !session.reusable());
    }
    let mut session = Session::restore("native".into());
    session.provider = Some(Provider::Kimi);
    session.remember(&json!("native")).unwrap();
    for invalid in [Value::Null, json!({"id":"native"}), json!("foreign")] {
        assert_eq!(session.remember(&invalid), Err(Failure::Protocol));
        assert_eq!(session.native_id(), Some("native"));
    }
    let (result, sent, _) = submit(&mut session, Provider::Gemini, Choice::default(), vec![]).await;
    assert_eq!(result, Err(Failure::Protocol));
    assert!(sent.is_empty());
}

#[tokio::test]
async fn rpc_server_errors_are_provider_specific_and_never_forwarded_as_text() {
    for provider in Provider::ALL.into_iter().filter(|p| *p != Provider::Claude) {
        let (result, _, visible) = submit(
            &mut Session::default(),
            provider,
            Choice::default(),
            vec![json!({"id":1,"error":{"code":-32000,"message":"sensitive error body"}})],
        )
        .await;
        assert_eq!(
            result,
            Err(if provider == Provider::Codex {
                Failure::Provider
            } else {
                Failure::Auth
            })
        );
        assert!(visible.is_empty());
    }
}

#[tokio::test]
async fn invalid_server_request_ids_are_not_echoed_or_accepted_as_replies() {
    for id in [
        json!("bad\nid"),
        json!({"nested":"payload"}),
        json!("x".repeat(513)),
    ] {
        let mut state = Session::default();
        let (result, sent, visible) = submit(
            &mut state,
            Provider::Kimi,
            Choice::default(),
            vec![json!({"id":id,"method":"session/request_permission"})],
        )
        .await;
        assert_eq!(result, Err(Failure::Protocol));
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "initialize");
        assert!(visible.is_empty() && !state.reusable());
    }
}

fn active_acp() -> Session {
    Session {
        provider: Some(Provider::Kimi),
        rpc: 1,
        ..Session::live(Some("native"), None)
    }
}

#[tokio::test]
async fn cancellation_before_handshake_discards_unconfirmed_launch_options_only() {
    for (mut session, provider, reusable) in [
        (Session::live(None, None), Provider::Claude, false),
        (Session::live(Some("native"), None), Provider::Claude, false),
        (active_acp(), Provider::Kimi, true),
    ] {
        let (sender, mut cancel) = oneshot::channel();
        sender.send(()).unwrap();
        let mut sent = Vec::new();
        let result = session
            .chat(
                provider,
                Path::new("/empty"),
                "cancelled",
                Choice::default(),
                b"".as_slice(),
                &mut sent,
                |_| panic!("an unsubmitted turn emitted data"),
                &mut cancel,
            )
            .await;
        assert_eq!(result, Err(Failure::Cancelled));
        assert!(sent.is_empty());
        assert_eq!(session.reusable(), reusable);
    }
}

async fn read_packet(input: &mut (impl AsyncBufRead + Unpin)) -> Value {
    let mut line = String::new();
    input.read_line(&mut line).await.unwrap();
    serde_json::from_str(&line).unwrap()
}

#[tokio::test]
async fn idle_updates_and_a_fragmented_line_survive_a_rejected_choice_without_leaking() {
    let mut session = active_acp();
    let (rx, mut peer) = tokio::io::duplex(4096);
    let mut rx = tokio::io::BufReader::with_capacity(37, rx);
    let (mut tx, client) = tokio::io::duplex(4096);
    let mut client = tokio::io::BufReader::new(client);
    let queued = frames(vec![
        json!({"id":55,"method":"session/request_permission"}),
        acp_text("queued earlier"),
        json!({"method":"session/update","params":{"sessionId":"native","update":{
            "sessionUpdate":"usage_update","size":100,"used":91}}}),
    ]);
    peer.write_all(queued.as_bytes()).await.unwrap();
    let old = frames(vec![acp_text("旧消息")]);
    let (prefix, tail) = old.as_bytes().split_at(old.find('旧').unwrap() + 1);
    peer.write_all(prefix).await.unwrap();

    let (_sender, mut cancel) = oneshot::channel();
    let mut visible = String::new();
    let request = async {
        for model in ["unsupported", ""] {
            let result = session
                .chat(
                    Provider::Kimi,
                    Path::new("/empty"),
                    "next",
                    Choice {
                        model: model.into(),
                        ..Choice::default()
                    },
                    &mut rx,
                    &mut tx,
                    |event| {
                        match event {
                            AssistantEvent::Text(text) => visible.push_str(&text),
                            _ => panic!("stale metadata reached the webview"),
                        }
                        Ok(())
                    },
                    &mut cancel,
                )
                .await;
            if model.is_empty() {
                assert_eq!(result.as_deref(), Ok("new"));
            } else {
                assert_eq!(result, Err(Failure::Selection));
            }
            assert!(session.reusable());
        }
    };
    let server = async {
        let denial = read_packet(&mut client).await;
        assert_eq!(denial["id"], 55);
        assert_eq!(denial["result"]["outcome"]["outcome"], "cancelled");
        let prompt = read_packet(&mut client).await;
        assert_eq!(prompt["method"], "session/prompt");
        assert_eq!(prompt["id"], 4);
        // The peer need not finish an idle line before reading another prompt.
        peer.write_all(tail).await.unwrap();
        peer.write_all(frames(vec![acp_text("new"), acp_end(4, "end_turn")]).as_bytes())
            .await
            .unwrap();
    };
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        tokio::join!(request, server);
    })
    .await
    .unwrap();
    assert_eq!(visible, "new");
}

#[tokio::test]
async fn an_interrupt_during_a_partial_read_is_flushed_once_and_preserves_the_boundary() {
    let mut session = active_acp();
    let (rx, mut peer) = tokio::io::duplex(4096);
    let (tx, client) = tokio::io::duplex(4096);
    let mut client = tokio::io::BufReader::new(client);
    let (sender, mut cancel) = oneshot::channel();
    let request = session.chat(
        Provider::Kimi,
        Path::new("/empty"),
        "question",
        Choice::default(),
        tokio::io::BufReader::new(rx),
        tokio::io::BufWriter::new(tx),
        |_| panic!("cancelled response reached the webview"),
        &mut cancel,
    );
    let server = async {
        assert_eq!(read_packet(&mut client).await["method"], "session/prompt");
        let old = frames(vec![acp_text("断开")]);
        let (prefix, tail) = old.as_bytes().split_at(old.find('断').unwrap() + 1);
        peer.write_all(prefix).await.unwrap();
        tokio::task::yield_now().await;
        sender.send(()).unwrap();
        assert_eq!(read_packet(&mut client).await["method"], "session/cancel");
        peer.write_all(tail).await.unwrap();
        peer.write_all(frames(vec![acp_text("ignored"), acp_end(4, "cancelled")]).as_bytes())
            .await
            .unwrap();
        assert!(
            client.fill_buf().await.unwrap().is_empty(),
            "extra interrupt"
        );
    };
    let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(2), async {
        tokio::join!(biased; request, server)
    })
    .await
    .unwrap();
    assert_eq!(result, Err(Failure::Cancelled));
    assert!(session.reusable());
}

#[tokio::test]
async fn cancelled_event_sink_is_drained_once_before_reusing_the_child() {
    let mut session = Session::default();
    let input = frames(vec![
        acp_init(json!({})),
        json!({"id":2,"result":{"sessionId":"native"}}),
        acp_text("delivered"),
        acp_text("discarded"),
        acp_end(3, "end_turn"),
    ]);
    let mut sent = Vec::new();
    let mut delivered = 0;
    let (_sender, mut cancel) = oneshot::channel();
    let result = session
        .chat(
            Provider::Kimi,
            Path::new("/empty"),
            "question",
            Choice::default(),
            input.as_bytes(),
            &mut sent,
            |_| {
                delivered += 1;
                Err(Failure::Cancelled)
            },
            &mut cancel,
        )
        .await;
    assert_eq!(delivered, 1);
    assert_eq!(result, Err(Failure::Cancelled));
    let sent = requests(&sent);
    assert_eq!(sent.len(), 4);
    assert_eq!(sent[3]["method"], "session/cancel");
    assert!(session.reusable());
}

#[tokio::test]
async fn broken_text_chunks_and_oversized_cumulative_streams_are_not_valid_edits() {
    let mut broken = acp_text("broken");
    broken["params"]["update"]["content"]["text"] = json!({"secret":"private"});
    let mut session = Session::default();
    let (result, _, visible) = submit(
        &mut session,
        Provider::Kimi,
        Choice::default(),
        vec![
            acp_init(json!({})),
            json!({"id":2,"result":{"sessionId":"native"}}),
            acp_text("prefix"),
            broken,
            acp_text("suffix"),
            acp_end(3, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result, Err(Failure::Protocol));
    assert_eq!(visible, "prefix");
    assert!(!session.reusable());

    let mut wire = Wire::new(
        Provider::Codex,
        b"".as_slice(),
        Vec::new(),
        |_| Ok(()),
        None,
    );
    wire.event(AssistantEvent::Text("a".repeat(MAX_ANSWER)))
        .unwrap();
    assert_eq!(
        wire.event(AssistantEvent::Text("b".into())),
        Err(Failure::TooLarge)
    );
}

fn replay_prompt(text: &str) -> Value {
    let mut msg = acp_text(text);
    msg["params"]["update"]["sessionUpdate"] = json!("user_message_chunk");
    msg
}

#[tokio::test]
async fn session_load_discards_escaped_history_before_an_ordinary_prompt() {
    let mut session = Session::restore("native".into());
    let (result, calls, visible) = submit(
        &mut session,
        Provider::Gemini,
        Choice::default(),
        vec![
            acp_init(json!({"loadSession":true})),
            replay_prompt(&"\u{1}".repeat(super::super::MAX_PROMPT_BYTES)),
            acp_text(&"\u{1}".repeat(MAX_ANSWER)),
            json!({"id":"deny","method":"session/request_permission"}),
            json!({"id":2,"result":{}}),
            acp_text("answer"),
            acp_end(3, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("answer"));
    assert_eq!(visible, "answer");
    assert_eq!(calls[1]["method"], "session/load");
    assert_eq!(calls[2]["result"]["outcome"]["outcome"], "cancelled");
    assert_eq!(calls[3]["params"]["prompt"][0]["text"], "follow up");
}

#[tokio::test]
async fn replay_limits_do_not_apply_to_foreign_sessions_requests_or_active_turns() {
    let mut packet = replay_prompt(&"\\".repeat(MAX_FRAME / 2));
    let oversized = frames(vec![packet.clone()]);
    assert!(oversized.len() > MAX_FRAME);
    let mut wire = Wire::new(
        Provider::Gemini,
        oversized.as_bytes(),
        Vec::new(),
        |_| Ok(()),
        None,
    );
    assert_eq!(wire.next().await, Err(Failure::TooLarge));

    packet["params"]["sessionId"] = json!("foreign");
    let foreign = frames(vec![packet.clone()]);
    packet["params"]["sessionId"] = json!("native");
    packet["id"] = json!(9);
    let request = frames(vec![packet]);
    for bytes in [
        foreign,
        request,
        frames(vec![replay_prompt(&"a".repeat(MAX_FRAME))]),
    ] {
        let mut wire = Wire::new(
            Provider::Gemini,
            bytes.as_bytes(),
            Vec::new(),
            |_| Ok(()),
            None,
        );
        assert_eq!(wire.next_acp_load("native").await, Err(Failure::TooLarge));
    }
}

#[tokio::test]
async fn session_load_has_a_separate_bounded_history_budget() {
    let history = frames(vec![replay_prompt("past")]);
    let response = frames(vec![json!({"id":2,"result":{}})]);
    let bytes = format!("{history}{response}");
    for extra in [0, 1] {
        let mut wire = Wire::new(
            Provider::Kimi,
            bytes.as_bytes(),
            Vec::new(),
            |_| Ok(()),
            None,
        );
        wire.received = MAX_WIRE - response.len();
        wire.replayed = MAX_REPLAY - history.len() + extra;
        let result = wire.next_acp_load("native").await;
        if extra == 0 {
            assert_eq!(result.unwrap()["id"], 2);
            assert_eq!(wire.received, MAX_WIRE);
            assert_eq!(wire.replayed, MAX_REPLAY);
        } else {
            assert_eq!(result, Err(Failure::TooLarge));
        }
    }
}
