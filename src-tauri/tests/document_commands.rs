use markdown_edit_lib::asset_scope::AssetScopeRegistry;
use markdown_edit_lib::document_commands::{
    acquire_scoped, close_workspace_impl, create_directory_impl, create_markdown_file_impl,
    list_directory_impl, open_document_impl, open_workspace_impl, read_reference_preview_impl,
    rename_entry_impl, save_document_impl, search_workspace_impl, trash_entry_impl, CommandError,
    SaveDocumentRequest, SharedAssetScopes, SharedWorkspaceAnchor,
};
use markdown_edit_lib::document_io::Newline;

#[test]
fn failed_asset_scope_mirroring_releases_the_registry_reference() {
    // The fixture paths only need to be absolute; resolution is lexical.
    #[cfg(windows)]
    const DOC: &str = "C:\\notes\\a.md";
    #[cfg(not(windows))]
    const DOC: &str = "/notes/a.md";
    #[cfg(windows)]
    const SIBLING: &str = "C:\\notes\\image.png";
    #[cfg(not(windows))]
    const SIBLING: &str = "/notes/image.png";

    let scopes = SharedAssetScopes::new(AssetScopeRegistry::default());
    let result = acquire_scoped(
        &scopes,
        "tab-a",
        |registry| registry.acquire_document("tab-a", std::path::Path::new(DOC)),
        |_acquired| {
            Err(CommandError {
                code: "io".into(),
                message: "asset scope mirroring failed".into(),
            })
        },
    );

    assert_eq!(result.unwrap_err().message, "asset scope mirroring failed");
    let registry = scopes.lock().unwrap();
    assert!(!registry.allows(std::path::Path::new(SIBLING)));
    drop(registry);
    // The compensating release removed the consumer, so a later acquire for
    // the same id reports the scope as newly added instead of double-counting.
    let acquired = acquire_scoped(
        &scopes,
        "tab-a",
        |registry| registry.acquire_document("tab-a", std::path::Path::new(DOC)),
        |_acquired| Ok(()),
    );
    assert!(acquired.is_ok());
}

#[test]
fn version_changes_when_equal_length_bytes_change_even_with_same_mtime_millis() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    std::fs::write(&path, b"one").unwrap();
    let first = open_document_impl(path.clone()).unwrap();
    std::fs::write(&path, b"two").unwrap();
    let second = open_document_impl(path).unwrap();
    assert_ne!(first.version, second.version);
}

#[test]
fn save_rejects_stale_version_without_replacing_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    std::fs::write(&path, b"old").unwrap();
    let request = SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: path.clone(),
        text: "new".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: Some("stale".into()),
        path_platform: "macos".into(),
    };
    assert_eq!(save_document_impl(request).unwrap_err().code, "conflict");
    assert_eq!(std::fs::read(path).unwrap(), b"old");
}

#[test]
fn new_target_does_not_overwrite_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    std::fs::write(&path, b"old").unwrap();
    let request = SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: path.clone(),
        text: "new".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: None,
        path_platform: "macos".into(),
    };
    assert_eq!(save_document_impl(request).unwrap_err().code, "conflict");
    assert_eq!(std::fs::read(path).unwrap(), b"old");
}

#[test]
fn rejects_relative_and_non_markdown_paths() {
    assert_eq!(open_document_impl("a.md".into()).unwrap_err().code, "io");
    assert_eq!(
        open_document_impl("/tmp/a.txt".into()).unwrap_err().code,
        "io"
    );
}

#[test]
fn valid_open_and_current_version_save_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    std::fs::write(&path, b"old\n").unwrap();
    let opened = open_document_impl(path.clone()).unwrap();
    assert_eq!(opened.text, "old\n");
    assert!(opened.version.starts_with("sha256:"));
    let saved = save_document_impl(SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: path.clone(),
        text: "new\n".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: Some(opened.version),
        path_platform: "macos".into(),
    })
    .unwrap();
    assert_eq!(saved.path, path);
    assert_eq!(std::fs::read(&saved.path).unwrap(), b"new\n");
    assert_eq!(
        saved.version,
        open_document_impl(saved.path.clone()).unwrap().version
    );
}

#[test]
fn replacing_a_file_with_same_content_changes_version_and_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.md");
    let replacement = dir.path().join("replacement.md");
    std::fs::write(&path, b"same").unwrap();
    let opened = open_document_impl(path.clone()).unwrap();
    std::fs::write(&replacement, b"same").unwrap();
    std::fs::rename(&replacement, &path).unwrap();
    assert_ne!(
        opened.version,
        open_document_impl(path.clone()).unwrap().version
    );
    let error = save_document_impl(SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: path,
        text: "ours".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: Some(opened.version),
        path_platform: "macos".into(),
    })
    .unwrap_err();
    assert_eq!(error.code, "conflict");
}

#[cfg(unix)]
#[test]
fn symlink_open_and_save_checks_and_updates_target_without_replacing_link() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("target.md");
    let link = dir.path().join("link.md");
    std::fs::write(&target, b"old").unwrap();
    symlink(&target, &link).unwrap();
    let opened = open_document_impl(link.clone()).unwrap();
    save_document_impl(SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: link.clone(),
        text: "new".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: Some(opened.version),
        path_platform: "macos".into(),
    })
    .unwrap();
    assert!(std::fs::symlink_metadata(link)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(std::fs::read(target).unwrap(), b"new");
}

#[cfg(unix)]
#[test]
fn symlink_retarget_to_same_content_changes_version_and_conflicts() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first.md");
    let second = dir.path().join("second.md");
    let link = dir.path().join("link.md");
    std::fs::write(&first, b"same").unwrap();
    std::fs::write(&second, b"same").unwrap();
    symlink(&first, &link).unwrap();
    let opened = open_document_impl(link.clone()).unwrap();
    std::fs::remove_file(&link).unwrap();
    symlink(&second, &link).unwrap();
    assert_ne!(
        opened.version,
        open_document_impl(link.clone()).unwrap().version
    );
    let error = save_document_impl(SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: link,
        text: "ours".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: Some(opened.version),
        path_platform: "macos".into(),
    })
    .unwrap_err();
    assert_eq!(error.code, "conflict");
    assert_eq!(std::fs::read(second).unwrap(), b"same");
}

#[test]
fn new_target_saves_successfully() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.md");
    save_document_impl(SaveDocumentRequest {
        request_id: "r".into(),
        document_id: "d".into(),
        target_path: path.clone(),
        text: "new".into(),
        has_utf8_bom: false,
        newline: Newline::Lf,
        expected_version: None,
        path_platform: "macos".into(),
    })
    .unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"new");
}

#[cfg(unix)]
#[test]
fn open_document_returns_canonical_path_when_opened_through_symlinked_directory() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let real_dir = dir.path().join("real");
    std::fs::create_dir(&real_dir).unwrap();
    let target = real_dir.join("a.md");
    std::fs::write(&target, b"hello").unwrap();
    let link_dir = dir.path().join("link");
    symlink(&real_dir, &link_dir).unwrap();

    // watch.rs keys and disk-event paths are canonicalized, so the path a tab
    // carries must be canonical too — otherwise events never match it.
    let opened = open_document_impl(link_dir.join("a.md")).unwrap();

    assert_eq!(opened.path, target.canonicalize().unwrap());
}

// --- workspace root anchoring (W5) ---

fn is_permission_denied(error: &CommandError) -> bool {
    error.code == "permission_denied"
}

/// A tempdir with an anchored `workspace` root and a sibling `stealth`
/// directory that no command should ever reach. Paths are canonicalized so
/// they equal the anchor `open_workspace` stores — the renderer always echoes
/// the canonical root the open call returns, never the raw picker path.
fn anchored_fixture() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("workspace");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.md"), b"a").unwrap();
    let stealth = dir.path().join("stealth");
    std::fs::create_dir_all(&stealth).unwrap();
    std::fs::write(stealth.join("secret.md"), b"secret").unwrap();
    let canonical = |path: std::path::PathBuf| std::fs::canonicalize(path).unwrap();
    (dir, canonical(root), canonical(stealth))
}

#[test]
fn references_are_relative_visible_markdown_in_the_current_workspace_only() {
    use markdown_edit_lib::document_commands::{list_reference_files_impl, read_reference_impl};
    let (_dir, root, other) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    let list = || list_reference_files_impl(&anchor, &root);
    let read = |name: &str| read_reference_impl(&anchor, &root, name);
    let preview = |name: &str| read_reference_preview_impl(&anchor, &root, name);
    assert!(is_permission_denied(&list().unwrap_err()));
    assert!(is_permission_denied(&read("a.md").unwrap_err()));
    assert!(is_permission_denied(&preview("a.md").unwrap_err()));
    std::fs::create_dir_all(root.join("folder/.private")).unwrap();
    std::fs::write(root.join("folder/.private/no.md"), "hidden").unwrap();
    std::fs::write(root.join("folder/.hidden.md"), "hidden").unwrap();
    std::fs::write(root.join("folder/中文 file.MARKDOWN"), "\u{feff}hello\r\n").unwrap();
    std::fs::write(root.join("test.txt"), "ignore").unwrap();
    std::fs::write(root.join("binary.md"), [0xff]).unwrap();
    open_workspace_impl(&anchor, root.clone()).unwrap();
    let files = list().unwrap();
    assert!(!files.truncated);
    assert_eq!(
        files.paths,
        ["a.md", "binary.md", "folder/中文 file.MARKDOWN"]
    );
    assert_eq!(read("folder/中文 file.MARKDOWN").unwrap(), "hello\r\n");
    assert_eq!(preview("folder/中文 file.MARKDOWN").unwrap(), "hello\r\n");
    assert_eq!(read("binary.md").unwrap_err().code, "invalid_utf8");
    assert_eq!(preview("binary.md").unwrap_err().code, "invalid_utf8");
    for path in [
        "",
        ".hidden.md",
        "folder/.hidden.md",
        "folder/.private/no.md",
        "folder/../a.md",
        "../stealth/secret.md",
        "test.txt",
        "C:\\other.md",
        "/a.md",
    ] {
        assert!(read(path).is_err(), "{path}");
        assert!(preview(path).is_err(), "{path}");
    }
    assert!(read(root.join("a.md").to_str().unwrap()).is_err());
    open_workspace_impl(&anchor, other).unwrap();
    assert!(is_permission_denied(&list().unwrap_err()));
    assert!(is_permission_denied(&read("a.md").unwrap_err()));
    assert!(is_permission_denied(&preview("a.md").unwrap_err()));
    close_workspace_impl(&anchor);
    assert!(is_permission_denied(&read("a.md").unwrap_err()));
    assert!(is_permission_denied(&preview("a.md").unwrap_err()));
}

#[test]
fn reference_previews_read_only_complete_utf8_in_the_first_eight_kib() {
    use markdown_edit_lib::document_commands::read_reference_impl;
    let (_dir, root, _other) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, root.clone()).unwrap();
    let path = root.join("a.md");
    let preview = || read_reference_preview_impl(&anchor, &root, "a.md");

    // The BOM and text together leave just two bytes for the next character.
    let prefix = "文".repeat(2729);
    let full = format!("{prefix}📘后续");
    std::fs::write(&path, format!("\u{feff}{full}")).unwrap();
    assert_eq!(preview().unwrap(), prefix);
    assert_eq!(read_reference_impl(&anchor, &root, "a.md").unwrap(), full);

    // A malformed byte beyond the cap is never part of the preview.
    let exact = format!("{}📘", "x".repeat(8192 - 4));
    let mut bytes = exact.clone().into_bytes();
    bytes.push(0xff);
    std::fs::write(&path, bytes).unwrap();
    assert_eq!(preview().unwrap(), exact);
    assert_eq!(
        read_reference_impl(&anchor, &root, "a.md")
            .unwrap_err()
            .code,
        "invalid_utf8"
    );

    // An incomplete character at an actual EOF is still malformed UTF-8.
    let mut broken = vec![b'a'; 8191];
    broken.push(0xe4);
    std::fs::write(&path, broken).unwrap();
    assert_eq!(preview().unwrap_err().code, "invalid_utf8");
}

#[cfg(unix)]
#[test]
fn reference_index_and_reads_reject_links_even_after_a_file_is_replaced() {
    use markdown_edit_lib::document_commands::{list_reference_files_impl, read_reference_impl};
    use std::os::unix::fs::symlink;
    let (_dir, root, other) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, root.clone()).unwrap();
    symlink(&root, root.join("loop")).unwrap();
    symlink(&other, root.join("external")).unwrap();
    symlink(other.join("secret.md"), root.join("external.md")).unwrap();
    assert_eq!(
        list_reference_files_impl(&anchor, &root).unwrap().paths,
        ["a.md"]
    );
    std::fs::remove_file(root.join("a.md")).unwrap();
    symlink(other.join("secret.md"), root.join("a.md")).unwrap();
    for path in ["external.md", "external/secret.md", "a.md"] {
        assert!(is_permission_denied(
            &read_reference_impl(&anchor, &root, path).unwrap_err()
        ));
        assert!(is_permission_denied(
            &read_reference_preview_impl(&anchor, &root, path).unwrap_err()
        ));
    }
}

#[test]
fn create_directory_only_accepts_the_open_workspace_and_reports_conflicts() {
    let (_dir, root, other) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    let create = |path| create_directory_impl(&anchor, path, "Notes".into());
    assert!(is_permission_denied(&create(root.clone()).unwrap_err()));
    open_workspace_impl(&anchor, root.clone()).unwrap();
    assert!(is_permission_denied(&create(other.clone()).unwrap_err()));
    assert!(!other.join("Notes").exists());
    assert_eq!(create(root.clone()).unwrap().path, root.join("Notes"));
    assert_eq!(create(root.clone()).unwrap_err().code, "conflict");
    close_workspace_impl(&anchor);
    assert!(is_permission_denied(&create(root).unwrap_err()));
}

#[test]
fn workspace_commands_deny_roots_that_do_not_match_the_anchor() {
    let (_dir, root, stealth) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, root.clone()).unwrap();

    assert!(list_directory_impl(&anchor, root, std::path::PathBuf::new()).is_ok());
    // A renderer-chosen root (here a sibling directory, in the wild "/") must
    // be rejected by every workspace command before touching the filesystem.
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, stealth.clone(), std::path::PathBuf::new()).unwrap_err()
    ));
    assert!(is_permission_denied(
        &create_markdown_file_impl(&anchor, stealth.clone(), "evil.md".into()).unwrap_err()
    ));
    assert!(is_permission_denied(
        &rename_entry_impl(
            &anchor,
            stealth.clone(),
            "secret.md".into(),
            "moved.md".into()
        )
        .unwrap_err()
    ));
    assert!(is_permission_denied(
        &trash_entry_impl(&anchor, stealth.clone(), "secret.md".into()).unwrap_err()
    ));
    // The rejected attempts never reached the unanchored directory.
    assert!(!stealth.join("evil.md").exists());
    assert_eq!(std::fs::read(stealth.join("secret.md")).unwrap(), b"secret");
}

#[test]
fn workspace_commands_fail_closed_before_any_workspace_is_open() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("workspace");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("a.md"), b"a").unwrap();
    let anchor = SharedWorkspaceAnchor::default();
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, root.clone(), std::path::PathBuf::new()).unwrap_err()
    ));
    assert!(is_permission_denied(
        &create_markdown_file_impl(&anchor, root.clone(), "x.md".into()).unwrap_err()
    ));
    assert!(is_permission_denied(
        &rename_entry_impl(&anchor, root.clone(), "a.md".into(), "y.md".into()).unwrap_err()
    ));
    assert!(is_permission_denied(
        &trash_entry_impl(&anchor, root.clone(), "a.md".into()).unwrap_err()
    ));
    assert!(!root.join("x.md").exists());
    assert!(root.join("a.md").exists());
}

#[test]
fn close_workspace_clears_the_anchor() {
    let (_dir, root, _) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, root.clone()).unwrap();
    close_workspace_impl(&anchor);
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, root, std::path::PathBuf::new()).unwrap_err()
    ));
}

#[test]
fn open_workspace_replaces_the_previous_anchor() {
    let dir = tempfile::tempdir().unwrap();
    let first = dir.path().join("first");
    let second = dir.path().join("second");
    std::fs::create_dir_all(&first).unwrap();
    std::fs::create_dir_all(&second).unwrap();
    let first = std::fs::canonicalize(first).unwrap();
    let second = std::fs::canonicalize(second).unwrap();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, first.clone()).unwrap();
    open_workspace_impl(&anchor, second.clone()).unwrap();
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, first, std::path::PathBuf::new()).unwrap_err()
    ));
    assert!(list_directory_impl(&anchor, second, std::path::PathBuf::new()).is_ok());
}

#[cfg(unix)]
#[test]
fn workspace_commands_reject_a_root_replaced_with_an_external_link() {
    let (_dir, root, other) = anchored_fixture();
    let anchor = SharedWorkspaceAnchor::default();
    open_workspace_impl(&anchor, root.clone()).unwrap();
    std::fs::rename(&root, root.with_file_name("moved")).unwrap();
    std::os::unix::fs::symlink(&other, &root).unwrap();

    assert!(is_permission_denied(
        &create_directory_impl(&anchor, root.clone(), "new".into()).unwrap_err()
    ));
    assert!(!other.join("new").exists());
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, root, std::path::PathBuf::new()).unwrap_err()
    ));
}

#[cfg(unix)]
#[test]
fn anchored_commands_require_the_canonical_root() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    std::fs::create_dir_all(&real).unwrap();
    let link = dir.path().join("link");
    symlink(&real, &link).unwrap();
    let anchor = SharedWorkspaceAnchor::default();
    // open_workspace canonicalizes the root, so the anchor is canonical even
    // when the user opened the workspace through a symlinked path. Only the
    // canonical target matches afterwards.
    open_workspace_impl(&anchor, link.clone()).unwrap();
    assert!(is_permission_denied(
        &list_directory_impl(&anchor, link, std::path::PathBuf::new()).unwrap_err()
    ));
    let canonical_real = std::fs::canonicalize(&real).unwrap();
    assert!(list_directory_impl(&anchor, canonical_real, std::path::PathBuf::new()).is_ok());
}

#[test]
fn workspace_search_requires_the_current_anchor() {
    let (_dir, root, stealth) = anchored_fixture();
    std::fs::write(root.join("a.md"), b"needle inside").unwrap();
    std::fs::write(stealth.join("secret.md"), b"needle outside").unwrap();
    let anchor = SharedWorkspaceAnchor::default();

    assert!(is_permission_denied(
        &search_workspace_impl(&anchor, root.clone(), "needle".into()).unwrap_err()
    ));
    open_workspace_impl(&anchor, root.clone()).unwrap();
    let result = search_workspace_impl(&anchor, root.clone(), "needle".into()).unwrap();
    assert_eq!(result.matches.len(), 1);
    assert_eq!(result.matches[0].path, root.join("a.md"));
    assert!(is_permission_denied(
        &search_workspace_impl(&anchor, stealth, "needle".into()).unwrap_err()
    ));
}
