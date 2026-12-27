use super::super::tests::{acp_end, acp_init, acp_text, frames, requests, submit, ACP};
use super::*;

fn usage(used: u64) -> Value {
    json!({"method":"session/update","params":{"sessionId":"native","update":{
        "sessionUpdate":"usage_update","used":used,"size":1000
    }}})
}

#[tokio::test]
async fn kimi_late_usage_is_scoped_to_the_main_session_and_cannot_extend_the_answer() {
    let mut other = usage(1);
    other["params"]["sessionId"] = json!("other");
    let mut child = usage(2);
    child["params"]["subagentId"] = json!("child");
    let input = frames(vec![
        acp_init(json!({})),
        json!({"id":2,"result":{"sessionId":"native"}}),
        // An earlier snapshot may still be in flight after an interrupt.
        usage(7),
        acp_text("answer"),
        acp_end(3, "end_turn"),
        other,
        child,
        usage(u64::MAX),
        acp_text("late text"),
        json!({"id":7,"method":"session/request_permission"}),
        controls("native", options("a", "low", "Plan")),
        usage(25),
    ]);
    let mut state = Session::live(None, None);
    let mut sent = Vec::new();
    let mut events = Vec::new();
    let (_tx, mut cancel) = oneshot::channel();
    let result = state
        .chat(
            Provider::Kimi,
            Path::new("/empty"),
            "prompt",
            Choice::default(),
            input.as_bytes(),
            &mut sent,
            |event| {
                events.push(serde_json::to_value(event).unwrap());
                Ok(())
            },
            &mut cancel,
        )
        .await;
    assert_eq!(result.as_deref(), Ok("answer"));
    assert_eq!(
        events,
        [
            json!({"usedTokens":7,"contextWindow":1000}),
            json!("answer"),
            json!({"usedTokens":25,"contextWindow":1000})
        ]
    );
    assert_eq!(
        requests(&sent)[3]["result"]["outcome"]["outcome"],
        "cancelled"
    );
    assert_eq!(state.acp_current("model"), Some("a"));
}

#[tokio::test]
async fn kimi_missing_usage_preserves_an_unfinished_idle_frame_for_the_next_turn() {
    let mut state = Session::live(None, None);
    let (rx, mut peer) = tokio::io::duplex(4096);
    let mut reader = tokio::io::BufReader::new(rx);
    let mut sent = Vec::new();
    let (_tx, mut cancel) = oneshot::channel();
    let first = frames(vec![
        acp_init(json!({})),
        json!({"id":2,"result":{"sessionId":"native"}}),
        acp_text("first"),
        acp_end(3, "end_turn"),
    ]);
    let stale = frames(vec![usage(99)]);
    let (prefix, rest) = stale.split_at(20);
    peer.write_all(first.as_bytes()).await.unwrap();
    peer.write_all(prefix.as_bytes()).await.unwrap();
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        state.chat(
            Provider::Kimi,
            Path::new("/empty"),
            "prompt",
            Choice::default(),
            &mut reader,
            &mut sent,
            |_| Ok(()),
            &mut cancel,
        ),
    )
    .await
    .expect("optional usage must not stall the answer");
    assert_eq!(result.as_deref(), Ok("first"));
    assert_eq!(state.idle_frame.as_deref(), Some(prefix.as_bytes()));
    peer.write_all(rest.as_bytes()).await.unwrap();
    let request = state.chat(
        Provider::Kimi,
        Path::new("/empty"),
        "next",
        Choice::default(),
        &mut reader,
        &mut sent,
        |event| {
            assert!(matches!(event, AssistantEvent::Text(text) if text == "second"));
            Ok(())
        },
        &mut cancel,
    );
    let reply = async {
        peer.write_all(frames(vec![acp_text("second"), acp_end(4, "end_turn")]).as_bytes())
            .await
            .unwrap();
        peer.shutdown().await.unwrap();
    };
    let (result, ()) = tokio::join!(biased; request, reply);
    assert_eq!(result.as_deref(), Ok("second"));
}

fn choice(model: &str, effort: &str) -> Choice {
    Choice {
        model: model.into(),
        effort: Some(effort.into()),
        fast: None,
    }
}

#[test]
fn confirmed_acp_choice_omits_unrelated_speed_override() {
    assert_eq!(
        serde_json::to_value(choice("a", "high")).unwrap(),
        json!({"model":"a","effort":"high"})
    );
}

#[test]
fn only_a_committed_selection_for_an_active_acp_session_can_be_archived() {
    let previous = choice("a", "low");
    let mut state = Session::live(Some("native"), Some(previous.clone()));
    assert!(state.confirmed_acp_choice(&previous).is_none());
    state.provider = Some(Provider::Codex);
    assert!(state.confirmed_acp_choice(&previous).is_none());
    state.provider = Some(Provider::Kimi);
    assert!(state.confirmed_acp_choice(&Choice::default()).is_none());
    assert!(state.confirmed_acp_choice(&previous).as_ref() == Some(&previous));
    let next = choice("b", "high");
    assert!(state.confirmed_acp_choice(&next).is_none());
    state.acp_options(options("b", "low", "Plan"));
    assert!(state.confirmed_acp_choice(&previous).is_none());
    assert!(state.confirmed_acp_choice(&next).is_none());
    state.acp_options(options("b", "high", "Plan"));
    assert!(state.confirmed_acp_choice(&next).as_ref() == Some(&next));
    state.desynchronized = true;
    assert!(state.confirmed_acp_choice(&next).is_none());
}

fn options(model: &str, effort: &str, mode: &str) -> Value {
    json!([
        {"id":"model","type":"select","currentValue":model,"options":[{"value":"a"},{"value":"b"}]},
        {"id":"effort","type":"select","currentValue":effort,"options":[{"value":"low"},{"value":"high"}]},
        {"id":"agent","type":"select","category":"mode","currentValue":mode,
            "options":[{"group":"agents","options":[{"value":"build"},{"value":"Plan"}]}]}
    ])
}

fn controls(id: &str, values: Value) -> Value {
    json!({"method":"session/update","params":{"sessionId":id,"update":{
        "sessionUpdate":"config_option_update","configOptions":values
    }}})
}

#[tokio::test]
async fn empty_restore_metadata_accepts_only_the_previous_selection_or_cli_defaults() {
    for provider in ACP {
        for capability in [
            json!({"loadSession":true}),
            json!({"sessionCapabilities":{"resume":{}}}),
        ] {
            let mut state = Session {
                acp_choice: Some(choice("a", "low")),
                ..Session::restore("native".into())
            };
            let (result, calls, visible) = submit(
                &mut state,
                provider,
                choice("a", "low"),
                vec![
                    acp_init(capability),
                    json!({"id":2,"result":{}}),
                    acp_text("yes"),
                    acp_end(3, "end_turn"),
                ],
            )
            .await;
            assert_eq!(result.as_deref(), Ok("yes"));
            assert_eq!(visible, "yes");
            assert_eq!(calls[2]["method"], "session/prompt");
            for selection in [choice("a", "high"), choice("b", "low")] {
                let (result, calls, _) = submit(&mut state, provider, selection, vec![]).await;
                assert_eq!(result, Err(Failure::Selection));
                assert!(calls.is_empty());
                assert!(state.reusable());
            }
            let (result, calls, _) = submit(
                &mut state,
                provider,
                Choice::default(),
                vec![acp_text("next"), acp_end(4, "end_turn")],
            )
            .await;
            assert_eq!(result.as_deref(), Ok("next"));
            assert_eq!(calls.len(), 1);
        }
    }
}

#[tokio::test]
async fn resumed_selection_never_overrides_a_fresh_catalog() {
    for (saved, metadata) in [
        (None, json!({})),
        (
            Some(choice("a", "low")),
            json!({"configOptions":[{"id":"model","type":"select","currentValue":"b","options":[{"value":"b"}]}]}),
        ),
    ] {
        let mut state = Session::live(Some("native"), saved);
        let (result, calls, _) = submit(
            &mut state,
            Provider::Kimi,
            choice("a", "low"),
            vec![
                acp_init(json!({"loadSession":true})),
                json!({"id":2,"result":metadata}),
            ],
        )
        .await;
        assert_eq!(result, Err(Failure::Selection));
        assert_eq!(calls.len(), 2);
    }
}

#[tokio::test]
async fn load_uses_only_matching_controls_and_drops_replayed_text() {
    let mut state = Session::restore("native".into());
    let (result, calls, visible) = submit(
        &mut state,
        Provider::Gemini,
        choice("a", "low"),
        vec![
            acp_init(json!({"loadSession":true})),
            acp_text("old"),
            controls("native", options("a", "low", "build")),
            controls("another", options("b", "high", "Plan")),
            json!({"method":"session/update","params":{"sessionId":"native",
                "update":{"sessionUpdate":"usage_update","used":25,"size":100}}}),
            json!({"id":2,"result":{}}),
            json!({"id":3,"result":{"configOptions":options("a","low","Plan")}}),
            acp_text("fresh"),
            acp_end(4, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("fresh"));
    assert_eq!(visible, "fresh");
    assert_eq!(calls[2]["method"], "session/set_config_option");
    assert_eq!(
        calls[2]["params"],
        json!({"sessionId":"native","configId":"agent","value":"Plan"})
    );
    assert_eq!(calls[3]["method"], "session/prompt");
}

#[tokio::test]
async fn a_missing_resume_method_uses_advertised_load_before_text_recovery() {
    let mut state = Session::restore("native".into());
    let (result, calls, visible) = submit(
        &mut state,
        Provider::Gemini,
        Choice { model: "pro".into(), ..Choice::default() },
        vec![
            acp_init(json!({"sessionCapabilities":{"resume":{}},"loadSession":true})),
            json!({"id":2,"error":{"code":-32601,"message":"Method not found"}}),
            acp_text("history"),
            json!({"id":"permission","method":"session/request_permission",
                "params":{"sessionId":"native","options":[{"kind":"allow_always"}]}}),
            json!({"id":3,"result":{
                "models":{"currentModelId":"flash","availableModels":[{"modelId":"flash"},{"modelId":"pro"}]},
                "modes":{"currentModeId":"auto","availableModes":[{"id":"plan"}]}
            }}),
            json!({"id":4,"result":{}}),
            json!({"id":5,"result":{}}),
            acp_text("new"),
            acp_end(6,"end_turn"),
        ],
    ).await;
    assert_eq!(result.as_deref(), Ok("new"));
    assert_eq!(visible, "new");
    assert_eq!(calls[1]["method"], "session/resume");
    assert_eq!(calls[2]["method"], "session/load");
    assert_eq!(calls[1]["params"], calls[2]["params"]);
    assert_eq!(calls[3]["result"]["outcome"]["outcome"], "cancelled");
    assert_eq!(calls[4]["method"], "session/set_model");
    assert_eq!(calls[5]["method"], "session/set_mode");
    assert_eq!(calls[6]["method"], "session/prompt");
    assert_eq!(calls[6]["params"]["sessionId"], "native");
}

#[tokio::test]
async fn restore_never_replays_a_transcript_for_a_transient_failure() {
    for (code, message, expected) in [
        (-32603, "temporarily unavailable", Failure::Provider),
        (-32602, "wrong working directory", Failure::Provider),
        (-32603, "session busy", Failure::Provider),
        (-32000, "auth required", Failure::Auth),
        (-32603, "quota exceeded", Failure::Limit),
        (
            -32602,
            "Session not found: native",
            Failure::ResumeUnavailable,
        ),
        (-32002, "Resource not found", Failure::ResumeUnavailable),
        (-32601, "Method not found", Failure::ResumeUnavailable),
    ] {
        let mut state = Session::restore("native".into());
        let (result, calls, visible) = submit(
            &mut state,
            Provider::Kimi,
            Choice::default(),
            vec![
                acp_init(json!({"sessionCapabilities":{"resume":{}}})),
                json!({"id":2,"error":{"code":code,"message":message}}),
            ],
        )
        .await;
        assert_eq!(result, Err(expected), "{message}");
        assert_eq!(calls.len(), 2);
        assert_eq!(state.native_id(), Some("native"));
        assert!(!state.reusable());
        assert!(visible.is_empty());
    }
}

#[tokio::test]
async fn post_submit_session_failure_never_retries_the_prompt() {
    let mut state = Session::restore("native".into());
    let (result, calls, _) = submit(
        &mut state,
        Provider::Antigravity,
        Choice::default(),
        vec![
            acp_init(json!({"loadSession":true})),
            json!({"id":2,"result":{}}),
            json!({"id":3,"error":{"code":-32002,"message":"session not found"}}),
        ],
    )
    .await;
    assert_eq!(result, Err(Failure::Provider));
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[2]["method"], "session/prompt");
    assert!(!state.reusable());
}

#[tokio::test]
async fn opencode_child_updates_never_change_parent_settings_or_reply() {
    let mut state = Session::restore("native".into());
    let child = |mut packet: Value| {
        packet["params"]["update"]["_meta"]["opencode/child-session"] =
            json!({"id":"child","parentID":"native"});
        packet
    };
    let mut other = acp_text("another worker");
    other["params"]["subagentId"] = json!("child");
    let (result, calls, visible) = submit(
        &mut state,
        Provider::Opencode,
        Choice::default(),
        vec![
            acp_init(json!({"loadSession":true})),
            child(controls("native", options("a", "low", "build"))),
            json!({"id":2,"result":{}}),
            child(acp_text("worker")),
            other,
            acp_text("main"),
            acp_end(3, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result.as_deref(), Ok("main"));
    assert_eq!(visible, "main");
    assert_eq!(calls.len(), 3);
}

#[tokio::test]
async fn switching_effort_cannot_dispatch_a_prompt_to_a_different_or_stale_model() {
    let mut removed_model = options("a", "high", "Plan");
    removed_model[0]["options"] = json!([{"value":"b"}]);
    let mut removed_effort = options("a", "high", "Plan");
    removed_effort[1]["options"] = json!([{"value":"low"}]);
    for updates in [removed_model, removed_effort, options("b", "high", "Plan")] {
        let mut state = Session::default();
        let (result, calls, _) = submit(
            &mut state,
            Provider::Opencode,
            choice("a", "high"),
            vec![
                acp_init(json!({})),
                json!({"id":2,"result":{"sessionId":"native","configOptions":options("a","low","Plan")}}),
                json!({"id":3,"result":{"configOptions":updates}}),
                acp_text("wrong model"),
                acp_end(4, "end_turn"),
            ],
        )
        .await;
        assert_eq!(result, Err(Failure::Selection));
        assert_eq!(calls.last().unwrap()["params"]["configId"], "effort");
        assert!(state.reusable());
    }
}

#[tokio::test]
async fn an_invalid_mode_acknowledgement_does_not_confirm_plan() {
    let mut state = Session::default();
    let (result, calls, _) = submit(
        &mut state,
        Provider::Gemini,
        Choice::default(),
        vec![
            acp_init(json!({})),
            json!({"id":2,"result":{"sessionId":"native",
                "modes":{"availableModes":[{"id":"plan"}],"currentModeId":"auto"}}}),
            json!({"id":3,"result":false}),
            acp_text("should not send"),
            acp_end(4, "end_turn"),
        ],
    )
    .await;
    assert_eq!(result, Err(Failure::Protocol));
    assert_eq!(calls.last().unwrap()["method"], "session/set_mode");
    assert!(!state.reusable());
}

#[tokio::test]
async fn plan_only_updates_keep_the_last_confirmed_model_across_turns() {
    let mut state = Session {
        acp_choice: Some(choice("a", "low")),
        ..Session::restore("native".into())
    };
    let only_mode = |mode: &str| json!([options("a", "low", mode)[2]]);
    let mut input = vec![
        acp_init(json!({"sessionCapabilities":{"resume":{}}})),
        json!({"id":2,"result":{"configOptions":only_mode("build")}}),
    ];
    for rpc in [3, 5] {
        input.extend([
            json!({"id":rpc,"result":{"configOptions":only_mode("Plan")}}),
            controls("native", only_mode("Plan")),
            json!({"method":"session/update","params":{"sessionId":"native",
                "update":{"sessionUpdate":"current_mode_update","currentModeId":"build"}}}),
            acp_text("ok"),
            acp_end(rpc + 1, "end_turn"),
        ]);
        let (result, calls, _) = submit(
            &mut state,
            Provider::Kimi,
            choice("a", "low"),
            std::mem::take(&mut input),
        )
        .await;
        assert_eq!(result.as_deref(), Ok("ok"));
        assert_eq!(calls[calls.len() - 2]["params"]["value"], "Plan");
    }
}

#[tokio::test]
async fn malformed_controls_never_authorize_a_prompt() {
    for (key, value) in [
        ("models", json!(true)),
        ("modes", json!([])),
        ("configOptions", json!({})),
    ] {
        let mut state = Session::default();
        let mut setup = json!({"id":2,"result":{"sessionId":"native"}});
        setup["result"][key] = value;
        let (result, calls, _) = submit(
            &mut state,
            Provider::Kimi,
            Choice::default(),
            vec![
                acp_init(json!({})),
                setup,
                acp_text("wrong"),
                acp_end(3, "end_turn"),
            ],
        )
        .await;
        assert_eq!(result, Err(Failure::Protocol));
        assert_eq!(calls.len(), 2);
        assert!(!state.reusable());
    }
}

#[tokio::test]
async fn cancellation_during_load_stops_before_changing_configuration() {
    let mut state = Session::restore("native".into());
    let (rx, mut cli) = tokio::io::duplex(4096);
    let init = acp_init(json!({"loadSession":true}));
    cli.write_all(format!("{init}\n").as_bytes()).await.unwrap();
    let mut sent = Vec::new();
    let (stop, mut cancel) = oneshot::channel();
    let request = state.chat(
        Provider::Gemini,
        Path::new("/empty"),
        "new",
        choice("b", "high"),
        tokio::io::BufReader::new(rx),
        &mut sent,
        |_| panic!("unexpected output"),
        &mut cancel,
    );
    let server = async move {
        stop.send(()).unwrap();
        let loaded = json!({"id":2,"result":{"configOptions":options("a","low","build")}});
        cli.write_all(format!("{loaded}\n").as_bytes())
            .await
            .unwrap();
    };
    let (result, ()) = tokio::join!(biased; request, server);
    assert_eq!(result, Err(Failure::Cancelled));
    assert_eq!(String::from_utf8(sent).unwrap().lines().count(), 2);
    assert!(state.reusable());
}
