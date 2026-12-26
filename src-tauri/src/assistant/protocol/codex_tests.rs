use super::super::tests::{codex_answer, codex_end, frames, requests, submit};
use super::*;

fn choice(model: &str, effort: &str, fast: bool) -> Choice {
    Choice {
        model: model.into(),
        effort: Some(effort.into()),
        fast: Some(fast),
    }
}

fn answer(rpc: u64) -> Vec<Value> {
    let turn = format!("turn-{rpc}");
    vec![
        json!({"id":rpc,"result":{"turn":{"id":turn}}}),
        codex_answer(&turn, "answer"),
        codex_end(&turn, "completed"),
    ]
}

async fn standard_session() -> Session {
    let mut session = Session::default();
    let mut init = vec![
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":{"thread":{"id":"native"},"model":"a","serviceTier":"default"}}),
    ];
    init.extend(answer(3));
    let (result, _, _) = submit(
        &mut session,
        Provider::Codex,
        choice("a", "low", false),
        init,
    )
    .await;
    assert!(result.is_ok());
    session
}

#[tokio::test]
async fn fast_requires_the_selected_model_even_when_resume_confirms_the_tier() {
    for mut session in [Session::default(), Session::restore("native".into())] {
        let (result, sent, _) = submit(
            &mut session,
            Provider::Codex,
            choice("selected", "high", true),
            vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{
                    "thread":{"id":"native"},"model":"other","serviceTier":"priority"
                }}),
            ],
        )
        .await;
        assert_eq!(result, Err(Failure::FastUnavailable));
        assert_eq!(sent.len(), 3);
        assert!(session.reusable());
        let (result, sent, _) =
            submit(&mut session, Provider::Codex, Choice::default(), answer(3)).await;
        assert!(result.is_ok());
        assert_eq!(sent[0]["params"]["serviceTier"], "default");
    }
}

#[tokio::test]
async fn live_fast_rejection_does_not_leak_settings_or_prompt_into_the_next_turn() {
    let mut session = standard_session().await;
    let (result, sent, _) = submit(
        &mut session,
        Provider::Codex,
        choice("b", "high", true),
        vec![
            json!({"id":4,"result":{"data":[{"model":"b","serviceTiers":[{"id":"priority"}]}]}}),
            json!({"id":5,"result":{"config":{}}}),
            json!({"method":"thread/settings/updated","params":{"threadId":"other",
                "threadSettings":{"model":"b","serviceTier":"priority"}}}),
            json!({"id":6,"error":{"code":-32601,"message":"unsupported"}}),
        ],
    )
    .await;
    assert_eq!(result, Err(Failure::FastUnavailable));
    assert!(session.reusable());
    assert!(sent
        .iter()
        .all(|call| call["params"].get("input").is_none()));
    let (result, sent, _) =
        submit(&mut session, Provider::Codex, Choice::default(), answer(7)).await;
    assert!(result.is_ok());
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0]["params"]["threadId"], "native");
    assert_eq!(sent[0]["params"]["serviceTier"], "default");
}

#[tokio::test]
async fn only_completed_items_scoped_to_the_current_turn_can_supply_an_answer() {
    for item in [
        json!({"method":"item/completed","params":{"threadId":"native",
            "item":{"type":"agentMessage","text":"unscoped"}}}),
        json!({"method":"item/agentMessage/delta","params":{"threadId":"native",
            "turnId":"one","itemId":"unknown","delta":"unclassified fragment"}}),
    ] {
        let mut session = Session::default();
        let (result, _, visible) = submit(
            &mut session,
            Provider::Codex,
            Choice::default(),
            vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"thread":{"id":"native"}}}),
                json!({"id":3,"result":{"turn":{"id":"one"}}}),
                item,
                codex_end("one", "completed"),
            ],
        )
        .await;
        assert_eq!(result, Err(Failure::Empty));
        assert!(visible.is_empty());
        assert!(session.reusable());
    }
}

#[tokio::test]
async fn malformed_completed_text_cannot_promote_buffered_fragments_to_an_edit() {
    let mut session = standard_session().await;
    let (result, _, visible) = submit(
        &mut session,
        Provider::Codex,
        Choice::default(),
        vec![
            json!({"id":4,"result":{"turn":{"id":"two"}}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"native",
                "turnId":"two","itemId":"m","delta":"unfinished"}}),
            json!({"method":"item/completed","params":{"threadId":"native","turnId":"two",
                "item":{"type":"agentMessage","id":"m","text":{"secret":"private"}}}}),
            codex_end("two", "completed"),
        ],
    )
    .await;
    assert_eq!(result, Err(Failure::Protocol));
    assert!(visible.is_empty());
    assert!(!session.reusable());
}

#[tokio::test]
async fn revoked_fast_settings_require_fresh_confirmation_on_the_same_thread() {
    for notification_index in [0, 1] {
        let mut session = Session::default();
        let mut init = vec![
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"thread":{"id":"native"},"model":"a","serviceTier":"priority"}}),
        ];
        let mut first = answer(3);
        first.insert(
            notification_index,
            json!({"method":"thread/settings/updated","params":{
                "threadId":"native","threadSettings":{"model":"a","serviceTier":"default"}
            }}),
        );
        init.extend(first);
        let (result, _, _) = submit(
            &mut session,
            Provider::Codex,
            choice("a", "low", true),
            init,
        )
        .await;
        assert!(result.is_ok());

        let mut packets = vec![
            json!({"id":4,"result":{"data":[],"nextCursor":"p2"}}),
            json!({"id":5,"result":{"data":[{"model":"a","serviceTiers":[{"id":"priority"}]}]}}),
            json!({"id":6,"result":{"config":{}}}),
            json!({"method":"thread/settings/updated","params":{
                "threadId":"native","threadSettings":{"model":"a","serviceTier":"priority"}
            }}),
            json!({"id":7,"result":{}}),
        ];
        packets.extend(answer(8));
        let (result, sent, _) = submit(
            &mut session,
            Provider::Codex,
            choice("a", "high", true),
            packets,
        )
        .await;
        assert!(result.is_ok());
        assert_eq!(
            sent.iter()
                .map(|call| call["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [4, 5, 6, 7, 8]
        );
        assert_eq!(sent[4]["params"]["effort"], "high");
        assert_eq!(sent[4]["params"]["threadId"], "native");
        assert_eq!(sent[4]["params"]["serviceTier"], "priority");
    }
}

#[tokio::test]
async fn cancellation_during_discovery_prevents_a_late_upgrade_to_fast() {
    let mut session = standard_session().await;
    let (tx, mut cancel) = oneshot::channel();
    let (read, mut peer) = tokio::io::duplex(4096);
    let mut sent = Vec::new();
    let request = session.chat(
        Provider::Codex,
        Path::new("/empty"),
        "private",
        choice("a", "high", true),
        tokio::io::BufReader::new(read),
        &mut sent,
        |_| Ok(()),
        &mut cancel,
    );
    let cancel_during_lookup = async move {
        tx.send(()).unwrap();
        let data = frames(vec![
            json!({"id":4,"result":{"data":[{"model":"a","serviceTiers":[{"id":"priority"}]}]}}),
            json!({"id":5,"result":{"config":{}}}),
        ]);
        peer.write_all(data.as_bytes()).await.unwrap();
    };
    let (result, _) = tokio::join!(biased; request, cancel_during_lookup);
    assert_eq!(result, Err(Failure::Cancelled));
    assert!(requests(&sent)
        .iter()
        .all(|req| matches!(req["method"].as_str(), Some("model/list" | "config/read"))));
    assert!(session.reusable());
}

#[tokio::test]
async fn rejected_resume_only_allows_local_recovery_for_missing_threads_or_methods() {
    for (error, expected) in [
        (
            json!({"code":-32600,"data":{"type":"modelProviderMismatch"}}),
            Failure::Provider,
        ),
        (
            json!({"code":-32600,"data":{"reason":"serverShuttingDown"}}),
            Failure::Provider,
        ),
        (
            json!({"code":-32602,"message":"thread not found"}),
            Failure::ResumeUnavailable,
        ),
        (
            json!({"code":-32601,"message":"Method not found"}),
            Failure::ResumeUnavailable,
        ),
    ] {
        let mut session = Session::restore("native".into());
        let (result, sent, _) = submit(
            &mut session,
            Provider::Codex,
            Choice::default(),
            vec![json!({"id":1,"result":{}}), json!({"id":2,"error":error})],
        )
        .await;
        assert_eq!(result, Err(expected));
        assert_eq!(sent.len(), 3);
        assert!(!session.reusable());
    }
}

#[tokio::test]
async fn resume_refuses_active_or_privileged_threads_before_sending_text() {
    for (settings, expected) in [
        (
            json!({"thread":{"id":"native","status":{"type":"active"}}}),
            Failure::Busy,
        ),
        (
            json!({"thread":{"id":"native"},"approvalPolicy":"on-request"}),
            Failure::Protocol,
        ),
        (
            json!({"thread":{"id":"native"},"sandbox":{"type":"workspaceWrite"}}),
            Failure::Protocol,
        ),
        (
            json!({"thread":{"id":"native"},"sandbox":{"type":"readOnly","networkAccess":true}}),
            Failure::Protocol,
        ),
    ] {
        let mut session = Session::restore("native".into());
        let (result, sent, _) = submit(
            &mut session,
            Provider::Codex,
            Choice::default(),
            vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":settings}),
            ],
        )
        .await;
        assert_eq!(result, Err(expected));
        assert_eq!(sent.len(), 3);
        assert!(!session.reusable());
    }
}

#[tokio::test]
async fn model_and_effort_switches_keep_the_resumed_thread_read_only() {
    let mut session = Session::restore("native".into());
    let mut init = vec![
        json!({"id":1,"result":{}}),
        json!({"id":2,"result":{"thread":{"id":"native","status":{"type":"idle"}},
            "approvalPolicy":"never","sandbox":{"type":"readOnly","networkAccess":false},
            "model":"a","serviceTier":"priority"}}),
    ];
    init.extend(answer(3));
    let (result, sent, _) = submit(
        &mut session,
        Provider::Codex,
        choice("a", "low", true),
        init,
    )
    .await;
    assert!(result.is_ok());
    assert_eq!(sent[2]["params"]["excludeTurns"], true);
    assert_eq!(sent[2]["params"]["serviceTier"], "priority");
    let (result, sent, _) = submit(
        &mut session,
        Provider::Codex,
        choice("b", "high", false),
        answer(4),
    )
    .await;
    assert!(result.is_ok());
    assert_eq!(sent.len(), 1);
    let params = &sent[0]["params"];
    assert_eq!(params["threadId"], "native");
    assert_eq!(params["model"], "b");
    assert_eq!(params["effort"], "high");
    assert_eq!(params["serviceTier"], "default");
    assert_eq!(params["approvalPolicy"], "never");
    assert_eq!(
        params["sandboxPolicy"],
        json!({"type":"readOnly","networkAccess":false})
    );
}
