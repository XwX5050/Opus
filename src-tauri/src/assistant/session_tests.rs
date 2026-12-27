//! Exercise the same child process pipes and task registry as the desktop.
//! PATH contains only fixture executables and Node, never a real provider.
use super::*;
use serde_json::json;
use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::PathBuf;
use std::time::Duration;
use tempfile::TempDir;
use tokio::time::{sleep, timeout};

struct Fixture {
    runs: Runs,
    bin: TempDir,
    provider: Provider,
    store: Option<archive::Store>,
}

#[derive(Debug, Deserialize)]
struct Answer {
    cli: String,
    pid: u32,
    cwd: PathBuf,
    value: String,
    contains_history: bool,
}

impl Fixture {
    fn new(provider: Provider) -> Self {
        let bin = tempfile::tempdir().unwrap();
        let node = std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("node"))
            .find(|path| path.is_file())
            .expect("Node.js is required for the assistant process fixture");
        symlink(node, bin.path().join("node")).unwrap();
        for adapter in Provider::ALL {
            let cli = bin.path().join(adapter.command());
            fs::write(&cli, include_str!("session_fixture.cjs")).unwrap();
            fs::set_permissions(cli, fs::Permissions::from_mode(0o700)).unwrap();
        }
        Self {
            runs: Runs::default(),
            bin,
            provider,
            store: None,
        }
    }

    fn durable(provider: Provider, capability: &str) -> Self {
        let mut cli = Self::new(provider);
        fs::write(cli.bin.path().join("capability"), capability).unwrap();
        fs::create_dir(cli.bin.path().join("archive")).unwrap();
        cli.store = Some(archive::Store::new(cli.bin.path().join("archive")));
        cli
    }

    fn reopen(mut self) -> Self {
        self.runs.stop_all();
        self.runs = Runs::default();
        self.store = Some(archive::Store::new(self.bin.path().join("archive")));
        self
    }

    fn requests(&self) -> usize {
        match fs::read(self.bin.path().join("requests")) {
            Ok(bytes) => bytes.len(),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => 0,
            Err(err) => panic!("cannot read fixture request counter: {err}"),
        }
    }

    fn save_transcript(&self) {
        let chat: archive::Chat = serde_json::from_value(json!({
            "id":"chat", "provider":self.provider, "turns":[
                {"question":"saved question", "answer":"saved answer", "scope":"none",
                 "modelName":"Model", "status":"done"}
            ]
        }))
        .unwrap();
        self.store.as_ref().unwrap().save(&[chat]).unwrap();
    }

    async fn request(
        &self,
        chat: &str,
        run: &str,
        prompt: &str,
        emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
    ) -> Result<String, Failure> {
        self.submit(chat, self.runs.start(run)?, prompt, Choice::default(), emit)
            .await
    }

    async fn submit(
        &self,
        chat: &str,
        turn: Turn<'_>,
        prompt: &str,
        choice: Choice,
        emit: impl FnMut(AssistantEvent) -> Result<(), Failure>,
    ) -> Result<String, Failure> {
        let run = turn.id;
        let paths = [self.bin.path().to_path_buf()];
        let request = self.runs.submit(
            turn,
            chat,
            self.provider,
            &paths,
            self.store.as_ref(),
            prompt,
            choice,
            emit,
        );
        timeout(Duration::from_secs(5), request)
            .await
            .unwrap_or_else(|_| panic!("{:?} timed out on {run}", self.provider))
    }

    async fn ask(&self, chat: &str, run: &str, prompt: &str) -> Answer {
        let mut streamed = String::new();
        let mut restored = false;
        let result = self
            .request(chat, run, prompt, |event| {
                match event {
                    AssistantEvent::Text(delta) => streamed.push_str(&delta),
                    AssistantEvent::Restored { restored: value } => {
                        assert!(value && !restored && streamed.is_empty());
                        restored = true;
                    }
                    AssistantEvent::Usage(_) => {}
                }
                Ok(())
            })
            .await;
        let text =
            result.unwrap_or_else(|err| panic!("{:?} failed on {run}: {err:?}", self.provider));
        assert_eq!(text, streamed, "{:?} streamed another turn", self.provider);
        let answer: Answer = serde_json::from_str(&text).unwrap();
        assert_eq!(answer.cli, self.provider.command());
        assert_eq!(
            restored, answer.contains_history,
            "{run} recovery notification"
        );
        answer
    }
}

#[tokio::test]
async fn kimi_context_arrives_after_the_result_on_each_live_turn() {
    let cli = Fixture::new(Provider::Kimi);
    for (run, used) in [("first", 300), ("second", 400)] {
        let mut samples = Vec::new();
        cli.request("chat", run, "recall", |event| {
            if let AssistantEvent::Usage(usage) = event {
                samples.push(serde_json::to_value(usage).unwrap());
            }
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(
            samples,
            [json!({"usedTokens":used,"contextWindow":262144})],
            "{run}"
        );
    }
    assert_eq!(cli.requests(), 2);
}

#[tokio::test]
async fn after_restart_each_provider_resumes_its_native_id_without_replaying_history() {
    let cases = Provider::ALL
        .into_iter()
        .map(|provider| (provider, "resume"))
        .chain([(Provider::Kimi, "load")]);
    for (provider, capability) in cases {
        let cli = Fixture::durable(provider, capability);
        let first = cli.ask("chat", "one", "remember 杏花").await;
        cli.save_transcript();
        let id = cli
            .store
            .as_ref()
            .unwrap()
            .resume("chat", provider)
            .unwrap()
            .unwrap();
        let cli = cli.reopen();
        let next = cli.ask("chat", "two", "recall").await;
        assert_ne!(next.pid, first.pid);
        assert_eq!(next.cwd, first.cwd);
        assert_eq!(next.value, "杏花", "{provider:?} silently started over");
        assert_eq!(cli.requests(), 2, "{provider:?} sent an extra prompt");
        assert_eq!(
            cli.store
                .as_ref()
                .unwrap()
                .resume("chat", provider)
                .unwrap(),
            Some(id)
        );
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn temporary_resume_failure_never_sends_the_saved_transcript_to_a_new_session() {
    for provider in Provider::ALL {
        let cli = Fixture::durable(provider, "resume");
        cli.ask("chat", "one", "remember 杏花").await;
        cli.save_transcript();
        let cli = cli.reopen();
        let unavailable = cli.bin.path().join("unavailable");
        fs::write(&unavailable, []).unwrap();
        let failed = cli.request("chat", "two", "recall", |_| Ok(())).await;
        assert_eq!(failed, Err(Failure::Provider), "{provider:?}");
        assert_eq!(cli.requests(), 1, "{provider:?} silently sent history");
        fs::remove_file(unavailable).unwrap();
        let next = cli.ask("chat", "three", "recall").await;
        assert_eq!(next.value, "杏花", "{provider:?} lost the original session");
        assert_eq!(cli.requests(), 2);
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn missing_or_unsupported_native_resume_never_submits_to_an_empty_session() {
    let cases = Provider::ALL
        .into_iter()
        .map(|provider| (provider, "resume"))
        .chain([(Provider::Kimi, "unsupported")]);
    for (provider, capability) in cases {
        let cli = Fixture::durable(provider, capability);
        let store = cli.store.as_ref().unwrap();
        let missing = "00000000-0000-4000-8000-000000000001";
        store.bind("chat", provider, missing).unwrap();
        for run in ["first", "retry"] {
            let result = cli.request("chat", run, "recall", |_| Ok(())).await;
            assert_eq!(
                result,
                Err(Failure::ResumeUnavailable),
                "{provider:?} {run}"
            );
            assert_eq!(
                cli.requests(),
                0,
                "{provider:?} sent a prompt to a blank session"
            );
        }
        cli.save_transcript();
        let cli = cli.reopen();
        let restored = cli.ask("chat", "restore", "recall").await;
        assert_eq!(restored.value, "recovered", "{provider:?}");
        let next = cli.ask("chat", "next", "recall").await;
        assert_eq!(next.value, "recovered");
        assert_eq!(next.pid, restored.pid);
        assert_eq!(cli.requests(), 2);
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn a_chat_cannot_change_providers_while_live_or_after_restart() {
    for (first, other) in [
        (Provider::Antigravity, Provider::Kimi),
        (Provider::Gemini, Provider::Opencode),
        (Provider::Codex, Provider::Claude),
    ] {
        let mut cli = Fixture::durable(first, "resume");
        let a = cli.ask("a", "one", "remember 杏花").await;
        cli.provider = other;
        let mismatch = cli.request("a", "wrong", "recall", |_| Ok(())).await;
        assert_eq!(mismatch, Err(Failure::Invalid), "{first:?} to {other:?}");
        let b = cli.ask("b", "two", "remember 梨花").await;
        assert_ne!(a.pid, b.pid);
        assert_ne!(a.cwd, b.cwd);
        let mut cli = cli.reopen();
        let mismatch = cli.request("a", "wrong-again", "recall", |_| Ok(())).await;
        assert_eq!(mismatch, Err(Failure::Invalid), "{first:?} to {other:?}");
        assert_eq!(cli.ask("b", "three", "recall").await.value, "梨花");
        cli.provider = first;
        assert_eq!(cli.ask("a", "four", "recall").await.value, "杏花");
        assert_eq!(
            cli.requests(),
            4,
            "a different provider received the prompt"
        );
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn each_provider_keeps_memory_in_its_live_cli_and_isolates_new_chats() {
    for provider in Provider::ALL {
        let cli = Fixture::new(provider);
        let first = cli.ask("a", "one", "remember 杏花").await;
        let second = cli.ask("a", "two", "recall").await;
        assert_eq!(second.value, "杏花", "{provider:?} lost the first turn");
        assert_eq!(first.pid, second.pid);
        assert_eq!(first.cwd, second.cwd);
        let fresh = cli.ask("b", "three", "recall").await;
        assert_eq!(fresh.value, "empty");
        assert_ne!(fresh.pid, first.pid);
        assert_ne!(fresh.cwd, first.cwd);
        cli.runs.release("a").unwrap().close().await;
        wait_for_cleanup(&first).await;
        let stale = cli.request("a", "late", "recall", |_| Ok(())).await;
        assert_eq!(stale, Err(Failure::Cancelled), "{provider:?}");
        assert_eq!(cli.ask("b", "four", "recall").await.pid, fresh.pid);
        cli.runs.stop_all();
        wait_for_cleanup(&fresh).await;
    }
}

#[tokio::test]
async fn reference_follow_ups_require_the_original_session_even_with_saved_history() {
    let cli = Fixture::durable(Provider::Kimi, "unsupported");
    cli.save_transcript();
    for (run, binding) in [("no-binding", None), ("unsupported", Some("old-session"))] {
        if let Some(native) = binding {
            cli.store
                .as_ref()
                .unwrap()
                .bind("chat", cli.provider, native)
                .unwrap();
        }
        let mut turn = cli.runs.start(run).unwrap();
        turn.reference_followup = true;
        let result = cli
            .submit("chat", turn, "reference content", Choice::default(), |_| {
                Ok(())
            })
            .await;
        assert_eq!(result, Err(Failure::ResumeUnavailable), "{run}");
        assert_eq!(cli.requests(), 0, "delivered pages to a new session");
    }
}

#[tokio::test]
async fn a_failure_before_delivery_cannot_leave_a_blank_recovery_session() {
    for failure in [Failure::Selection, Failure::Cancelled] {
        let cli = Fixture::durable(Provider::Kimi, "unsupported");
        cli.save_transcript();
        // Either the CLI cannot select a model, or the UI disconnects when
        // notified that the saved turns are about to be restored.
        let mut choice = Choice::default();
        if failure == Failure::Selection {
            choice.model = "missing-model".into();
        }
        let failed = cli
            .submit(
                "chat",
                cli.runs.start("one").unwrap(),
                "recall",
                choice,
                |event| {
                    assert!(matches!(event, AssistantEvent::Restored { restored: true }));
                    if failure == Failure::Cancelled {
                        return Err(Failure::Cancelled);
                    }
                    Ok(())
                },
            )
            .await;
        assert_eq!(failed, Err(failure));
        assert_eq!(cli.requests(), 0);
        let next = cli.ask("chat", "two", "recall").await;
        assert_eq!(next.value, "recovered", "{failure:?}");
        assert_eq!(cli.requests(), 1);
        cli.runs.stop_all();
    }
}

async fn wait_for_cleanup(reply: &Answer) {
    timeout(Duration::from_secs(5), async {
        while reply.cwd.exists() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the released CLI still owns its temporary directory");
}

#[tokio::test]
async fn each_provider_resumes_an_idle_child_that_exited_after_its_last_reply() {
    for provider in Provider::ALL {
        let cli = Fixture::durable(provider, "resume");
        let first = cli.ask("chat", "one", "remember 杏花").await;
        let last = cli.ask("chat", "two", "exit").await;
        assert_eq!(first.pid, last.pid);
        timeout(Duration::from_secs(5), async {
            while !cli.bin.path().join("closed").exists() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the fixture did not close stdout");
        let next = cli.ask("chat", "three", "recall").await;
        assert_ne!(next.pid, first.pid);
        assert_eq!(next.cwd, first.cwd);
        assert_eq!(next.value, "杏花", "{provider:?}");
        assert_eq!(cli.requests(), 3);
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn no_provider_retries_a_prompt_if_the_child_exits_before_acknowledging_it() {
    for provider in Provider::ALL {
        let cli = Fixture::durable(provider, "resume");
        let first = cli.ask("chat", "one", "remember 杏花").await;
        cli.save_transcript();
        let lost = cli.request("chat", "two", "disconnect", |_| Ok(())).await;
        assert_eq!(lost, Err(Failure::Protocol), "{provider:?}");
        assert_eq!(
            cli.requests(),
            2,
            "{provider:?} retried an uncertain request"
        );
        let next = cli.ask("chat", "three", "recall").await;
        assert_ne!(next.pid, first.pid);
        assert_eq!(next.value, "杏花", "{provider:?}");
        assert_eq!(
            cli.requests(),
            3,
            "{provider:?} replayed a previous request"
        );
        cli.runs.stop_all();
    }
}

#[tokio::test]
async fn cancelling_allows_an_immediate_follow_up_in_the_same_cli() {
    for provider in Provider::ALL {
        let cli = Fixture::new(provider);
        let first = cli.ask("chat", "one", "remember 杏花").await;
        let mut visible = String::new();
        let (sent, partial) = oneshot::channel();
        let mut sent = Some(sent);
        let output = &mut visible;
        let interrupted = cli.request("chat", "two", "wait", move |event| {
            if let AssistantEvent::Text(text) = event {
                output.push_str(&text);
                sent.take().unwrap().send(()).unwrap();
            }
            Ok(())
        });
        let follow_up = async {
            partial.await.unwrap();
            let busy = cli.request("chat", "overlap", "recall", |_| Ok(())).await;
            assert_eq!(busy, Err(Failure::Busy), "{provider:?}");
            cli.runs.cancel("two");
            // Do not await completion of the old request before sending.
            cli.ask("chat", "three", "recall").await
        };
        let (stopped, next) = tokio::join!(interrupted, follow_up);
        assert_eq!(stopped, Err(Failure::Cancelled), "{provider:?}");
        assert_eq!(visible, "partial");
        assert_eq!(next.value, "杏花");
        assert_eq!(next.pid, first.pid, "{provider:?} restarted after Stop");
        assert_eq!(cli.requests(), 3);
        cli.runs.stop_all();
        wait_for_cleanup(&next).await;
    }
}

#[tokio::test]
async fn full_native_history_outlives_the_per_message_limit_for_all_providers() {
    // Thirteen 128 KiB messages plus the first and final turns. The mock
    // only accepts the new message and keeps the original fact in memory.
    for provider in Provider::ALL {
        let cli = Fixture::new(provider);
        let first = cli.ask("many", "init", "remember 杏花").await;
        let padding = format!("padding {}", "x".repeat(128 * 1024));
        for i in 0..13 {
            let next = cli.ask("many", &format!("chunk-{i}"), &padding).await;
            assert_eq!(next.pid, first.pid);
        }
        let last = cli.ask("many", "last", "recall").await;
        assert_eq!(last.pid, first.pid);
        assert_eq!(last.value, "杏花");
        assert_eq!(cli.requests(), 15);
    }
}

#[tokio::test]
async fn idle_eviction_keeps_the_native_conversation_and_removal_blocks_late_sends() {
    let cli = Fixture::durable(Provider::Codex, "resume");
    let first = cli.ask("chat", "init", "remember 杏花").await;
    for i in 1..=8 {
        cli.ask(&format!("other-{i}"), &format!("send-{i}"), "remember 梨花")
            .await;
    }
    let last = cli.ask("chat", "last", "recall").await;
    assert_ne!(last.pid, first.pid);
    assert_eq!(last.value, "杏花");
    let pending = cli.runs.start("delayed").unwrap();
    cli.runs.release("chat").unwrap().close().await;
    let denied = cli
        .submit("chat", pending, "recall", Choice::default(), |_| Ok(()))
        .await;
    assert_eq!(denied, Err(Failure::Cancelled));
    assert_eq!(cli.requests(), 10);
}

#[tokio::test]
async fn many_new_chats_never_evict_another_providers_only_live_context() {
    let mut cli = Fixture::new(Provider::Kimi);
    let first = cli.ask("kimi", "one", "remember 杏花").await;
    cli.provider = Provider::Codex;
    for n in 0..8 {
        let id = format!("codex-{n}");
        cli.ask(&id, &id, "remember 梨花").await;
    }
    cli.provider = Provider::Kimi;
    let last = cli.ask("kimi", "last", "recall").await;
    assert_eq!(last.pid, first.pid);
    assert_eq!(last.value, "杏花");
}
