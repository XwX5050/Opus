use super::*;
use serde_json::json;

fn chat(id: &str) -> Chat {
    serde_json::from_value(json!({"id":id,"provider":"kimi","turns":[
        {"question":"earlier", "answer":"the very first answer","scope":"none","modelName":"Model","status":"done"}
    ]})).unwrap()
}

#[test]
fn history_survives_restart_without_exposing_native_bindings_or_drafts() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    assert!(store.load().unwrap().is_empty());
    store.save(&[chat("stable")]).unwrap();
    store.bind("stable", Provider::Kimi, "native-id").unwrap();
    let next = Store::new(root.path().to_owned());
    assert_eq!(
        next.resume("stable", Provider::Kimi).unwrap().as_deref(),
        Some("native-id")
    );
    assert!(next.resume("stable", Provider::Codex).is_err());
    let result = serde_json::to_string(&next.load().unwrap()).unwrap();
    assert!(!result.contains("native-id"));
    assert!(result.contains("earlier"));
    let mut bad = serde_json::to_value(chat("other")).unwrap();
    bad["turns"][0]["context"] = json!("document body");
    assert!(serde_json::from_value::<Chat>(bad).is_err());
    next.unbind("stable").unwrap();
    assert!(next.resume("stable", Provider::Kimi).unwrap().is_none());
}

#[test]
fn rejects_duplicate_and_untrusted_ids_without_destroying_the_last_archive() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[chat("stable")]).unwrap();
    assert!(store.save(&[chat("a"), chat("a")]).is_err());
    for id in ["", "../oops", "/x", "X\n", "."] {
        assert!(store.save(&[chat(id)]).is_err());
        assert!(store.bind(id, Provider::Kimi, "native").is_err());
    }
    assert_eq!(store.load().unwrap()[0].id, "stable");
}

#[test]
fn text_recovery_is_provider_scoped_complete_and_never_silently_truncated() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    let mut long = chat("long");
    for i in 0..35 {
        let mut more = chat("other").turns.pop().unwrap();
        more.answer = format!("part {i} {}", "x".repeat(1000));
        long.turns.push(more);
    }
    store.save(&[long]).unwrap();
    let recovered = store
        .recover("long", Provider::Kimi, "new")
        .unwrap()
        .unwrap();
    assert!(recovered.contains("the very first answer"));
    assert!(recovered.contains("part 34"));
    assert!(recovered.ends_with("new"));
    assert!(store.recover("long", Provider::Claude, "new").is_err());
    assert!(store
        .recover("unseen", Provider::Kimi, "new")
        .unwrap()
        .is_none());
    let huge = "x".repeat(super::super::MAX_PROMPT_BYTES);
    assert_eq!(
        store.recover("long", Provider::Kimi, &huge),
        Err(Failure::RecoveryTooLong)
    );
}

#[test]
fn invalid_native_ids_or_provider_changes_cannot_replace_a_binding() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.bind("chat", Provider::Kimi, "good").unwrap();
    for bad in ["", " ", "x\n", " x", &"x".repeat(513)] {
        assert!(store.bind("chat", Provider::Kimi, bad).is_err());
    }
    assert!(store.bind("chat", Provider::Gemini, "other").is_err());
    assert_eq!(
        store.resume("chat", Provider::Kimi).unwrap().as_deref(),
        Some("good")
    );
    assert!(store
        .bind("other", Provider::Claude, "transcript.jsonl")
        .is_err());
    assert!(store.resume("other", Provider::Claude).unwrap().is_none());
}

#[test]
fn broken_files_are_not_treated_as_new_or_overwritten() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[chat("stable")]).unwrap();
    store.bind("stable", Provider::Kimi, "good").unwrap();
    let history = root.path().join("history.json");
    let binding = store.binding("stable").unwrap();
    fs::write(&history, b"[{").unwrap();
    fs::write(&binding, b"{").unwrap();
    assert!(store.load().is_err());
    assert!(store.resume("stable", Provider::Kimi).is_err());
    assert!(store.save(&[]).is_err());
    assert!(store.bind("stable", Provider::Kimi, "next").is_err());
    assert_eq!(fs::read(history).unwrap(), b"[{");
    assert_eq!(fs::read(binding).unwrap(), b"{");
}

#[test]
fn recovery_rejects_invalid_ids_and_never_includes_display_metadata() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    let mut saved = chat("stable");
    saved.turns[0].caption = Some("private.md".to_string());
    saved.turns[0].model_name = "private model".to_string();
    store.save(&[saved]).unwrap();
    assert_eq!(
        store.recover("../oops", Provider::Kimi, "new"),
        Err(Failure::Invalid)
    );
    let recovered = store
        .recover("stable", Provider::Kimi, "new")
        .unwrap()
        .unwrap();
    assert!(!recovered.contains("private"));
    assert!(recovered.contains("earlier") && recovered.contains("the very first answer"));
}

#[test]
fn working_directory_is_stable_empty_and_specific_to_one_chat() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().join("app"));
    let first = store.directory("a").unwrap();
    assert!(first.is_absolute());
    assert_ne!(first, store.directory("b").unwrap());
    fs::remove_dir(&first).unwrap();
    let next = Store::new(root.path().join("app"));
    assert_eq!(next.directory("a").unwrap(), first);
    assert!(fs::read_dir(&first).unwrap().next().is_none());
    fs::write(first.join("foreign"), b"do not remove").unwrap();
    assert!(next.directory("a").is_err());
    assert!(first.join("foreign").is_file());
}

#[cfg(unix)]
#[test]
fn symlinked_root_cannot_redirect_history_links_or_workspaces() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let real = Store::new(root.path().join("real"));
    real.save(&[chat("stable")]).unwrap();
    real.bind("stable", Provider::Kimi, "secret").unwrap();
    let store = Store::new(root.path().join("redirect"));
    symlink(&real.root, &store.root).unwrap();
    assert!(store.load().is_err());
    assert!(store.save(&[]).is_err());
    assert!(store.resume("stable", Provider::Kimi).is_err());
    assert!(store.bind("stable", Provider::Kimi, "other").is_err());
    assert!(store.unbind("stable").is_err());
    assert!(store.directory("a").is_err());
    assert!(!real.work.exists());
    assert_eq!(
        real.resume("stable", Provider::Kimi).unwrap().as_deref(),
        Some("secret")
    );
}

#[cfg(unix)]
#[test]
fn existing_directories_are_private_and_files_cannot_be_redirected() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().join("app"));
    fs::create_dir(&store.root).unwrap();
    fs::set_permissions(&store.root, fs::Permissions::from_mode(0o755)).unwrap();
    store.save(&[chat("stable")]).unwrap();
    store.bind("stable", Provider::Kimi, "good").unwrap();
    let dir = store.directory("a").unwrap();
    let history = store.root.join("history.json");
    let binding = store.binding("stable").unwrap();
    for path in [&store.root, &store.work, &dir, &history, &binding] {
        assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
    }
    let elsewhere = root.path().join("elsewhere");
    fs::rename(&history, &elsewhere).unwrap();
    symlink(&elsewhere, &history).unwrap();
    assert!(store.load().is_err());
    assert!(store.save(&[]).is_err());
    assert!(history.is_symlink());
    fs::hard_link(&binding, root.path().join("alias")).unwrap();
    assert!(store.resume("stable", Provider::Kimi).is_err());
    assert!(store.unbind("stable").is_err());
    fs::remove_dir(&dir).unwrap();
    symlink(root.path(), &dir).unwrap();
    assert!(store.directory("a").is_err());
}

#[test]
fn only_validated_acp_choices_survive_in_private_bindings() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    let choice = Choice {
        model: "confirmed/model".into(),
        effort: Some("high".into()),
        fast: None,
    };
    store.save(&[chat("chat")]).unwrap();
    store
        .bind_choice("chat", Provider::Kimi, "native", Some(&choice))
        .unwrap();
    let next = Store::new(root.path().to_owned());
    let (native, confirmed) = next.resume_choice("chat", Provider::Kimi).unwrap().unwrap();
    assert_eq!(native, "native");
    assert!(confirmed.as_ref() == Some(&choice));
    assert!(!fs::read_to_string(root.path().join("history.json"))
        .unwrap()
        .contains("confirmed/model"));
    let binding = next.binding("chat").unwrap();
    let original = fs::read_to_string(&binding).unwrap();
    assert!(!original.contains("fast"));
    for invalid in [
        Choice {
            model: "../bad".into(),
            ..choice.clone()
        },
        Choice {
            fast: Some(true),
            ..choice.clone()
        },
    ] {
        assert!(next
            .bind_choice("chat", Provider::Kimi, "new", Some(&invalid))
            .is_err());
    }
    assert!(next
        .bind_choice("other", Provider::Codex, "new", Some(&choice))
        .is_err());
    assert_eq!(fs::read_to_string(&binding).unwrap(), original);
    fs::write(&binding, original.replace("confirmed/model", "../bad")).unwrap();
    assert!(next.resume_choice("chat", Provider::Kimi).is_err());
}

#[test]
fn legacy_links_still_resume_without_recorded_settings() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.bind("chat", Provider::Kimi, "id").unwrap();
    let binding = store.binding("chat").unwrap();
    fs::write(&binding, br#"{"provider":"kimi","native_id":"id"}"#).unwrap();
    let (native, confirmed) = store
        .resume_choice("chat", Provider::Kimi)
        .unwrap()
        .unwrap();
    assert_eq!(native, "id");
    assert!(confirmed.is_none());
    store.bind("chat", Provider::Kimi, "replacement").unwrap();
    assert_eq!(
        store.resume("chat", Provider::Kimi).unwrap().as_deref(),
        Some("replacement")
    );
}

#[test]
fn invalid_model_metadata_cannot_replace_the_last_archive() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[chat("stable")]).unwrap();
    for (field, value) in [
        ("modelName", json!(" ")),
        ("modelName", json!("line\nbreak")),
        ("modelName", json!("x".repeat(257))),
        ("modelId", json!("../invalid")),
        ("caption", json!("x".repeat(MAX_PROMPT_BYTES + 1))),
    ] {
        let mut data = serde_json::to_value(chat("bad")).unwrap();
        data["turns"][0][field] = value;
        assert!(
            store
                .save(&[serde_json::from_value(data).unwrap()])
                .is_err(),
            "{field}"
        );
    }
    assert_eq!(store.load().unwrap()[0].id, "stable");
}

#[test]
fn invalid_usage_never_crosses_ipc_or_overwrites_a_good_archive() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[chat("stable")]).unwrap();
    for field in ["usage", "previousUsage"] {
        for usage in [
            json!({"usedTokens": 1u64 << 53}),
            json!({"usedTokens": 3, "contextWindow": 0}),
            json!({"usedTokens": 3, "contextWindow": 1u64 << 53}),
        ] {
            let mut data = serde_json::to_value(chat("bad")).unwrap();
            data["turns"][0][field] = usage;
            assert!(serde_json::from_value::<Chat>(data).is_err(), "{field}");
        }
    }
    assert_eq!(store.load().unwrap()[0].id, "stable");
    let mut saved = chat("good");
    let max = (1u64 << 53) - 1;
    let usage = json!({"usedTokens": 0, "contextWindow":max});
    saved.turns[0].usage = Some(serde_json::from_value(usage.clone()).unwrap());
    store.save(&[saved]).unwrap();
    assert_eq!(
        serde_json::to_value(store.load().unwrap()[0].turns[0].usage).unwrap(),
        usage
    );
}

#[test]
fn established_conversation_ids_cannot_change_providers() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[chat("chat")]).unwrap();
    let mut changed = chat("chat");
    changed.provider = Provider::Claude;
    assert!(store.save(&[changed]).is_err());
    assert_eq!(store.load().unwrap()[0].provider, Provider::Kimi);
}

#[test]
fn encoded_size_limit_includes_escapes_and_preserves_the_old_file() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("bounded.json");
    write(&path, "ok", 4).unwrap();
    assert!(write(&path, "\n\n", 4).is_err());
    assert_eq!(fs::read(&path).unwrap(), br#""ok""#);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    assert!(read::<String>(&path, 3).is_err());
}

#[cfg(unix)]
#[test]
fn opening_an_archive_never_grants_missing_owner_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().join("readonly"));
    fs::create_dir(&store.root).unwrap();
    fs::set_permissions(&store.root, fs::Permissions::from_mode(0o555)).unwrap();
    let result = store.save(&[chat("new")]);
    let mode = store.root.metadata().unwrap().permissions().mode();
    fs::set_permissions(&store.root, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(result.is_err());
    assert_eq!(mode & 0o200, 0);
    assert!(!store.root.join("history.json").exists());
}

#[test]
fn sparse_oversized_archives_cannot_be_loaded_or_replaced() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    store.save(&[]).unwrap();
    let path = root.path().join("history.json");
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(MAX_HISTORY + 1)
        .unwrap();
    assert!(store.load().is_err());
    assert!(store.save(&[chat("new")]).is_err());
    assert_eq!(path.metadata().unwrap().len(), MAX_HISTORY + 1);
}

#[test]
fn recovery_budget_counts_utf8_bytes_and_json_escapes_exactly() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(root.path().to_owned());
    let mut saved = chat("chat");
    saved.turns[0].answer = "中文，带换行\n和引号\"".into();
    store.save(&[saved]).unwrap();
    let prefix = store.recover("chat", Provider::Kimi, "").unwrap().unwrap();
    assert!(prefix.contains(r#"换行\n和引号\""#));
    let full = "a".repeat(MAX_PROMPT_BYTES - prefix.len());
    let exact = store
        .recover("chat", Provider::Kimi, &full)
        .unwrap()
        .unwrap();
    assert_eq!(exact.len(), MAX_PROMPT_BYTES);
    assert_eq!(
        store.recover("chat", Provider::Kimi, &(full + "a")),
        Err(Failure::RecoveryTooLong)
    );
}
