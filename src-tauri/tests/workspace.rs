use std::path::{Path, PathBuf};

use markdown_edit_lib::workspace::{
    create_directory, create_markdown_file, list_directory, open_workspace, rename_entry,
    search_markdown, trash_entry, DirectoryEntry, WorkspaceError,
};

fn entry_names(entries: &[DirectoryEntry]) -> Vec<&str> {
    entries.iter().map(|entry| entry.name.as_str()).collect()
}

fn assert_entry_times(entry: &DirectoryEntry) {
    let metadata = std::fs::symlink_metadata(&entry.path).unwrap();
    let json = serde_json::to_value(entry).unwrap();
    for (key, time) in [
        ("modified_unix_ms", metadata.modified()),
        ("created_unix_ms", metadata.created()),
    ] {
        match time
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        {
            Some(duration) => assert_eq!(
                json[key],
                duration.as_millis() as u64,
                "{key} for {}",
                entry.path.display()
            ),
            None => assert!(json.get(key).is_none(), "{key} must be omitted"),
        }
    }
}

fn is_outside_root(error: &WorkspaceError) -> bool {
    matches!(error, WorkspaceError::OutsideRoot { .. })
}

fn populated_root() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("workspace");
    std::fs::create_dir_all(root.join("notes").join("deep")).unwrap();
    std::fs::create_dir_all(root.join("archive")).unwrap();
    std::fs::write(root.join("b.md"), b"b").unwrap();
    std::fs::write(root.join("a.markdown"), b"a").unwrap();
    std::fs::write(root.join("notes").join("inner.md"), b"inner").unwrap();
    std::fs::write(root.join("notes").join("deep").join("leaf.md"), b"leaf").unwrap();
    std::fs::write(root.join("draft.txt"), b"txt").unwrap();
    std::fs::write(root.join("image.png"), b"png").unwrap();
    std::fs::write(root.join(".hidden.md"), b"hidden").unwrap();
    std::fs::create_dir_all(root.join(".hidden-dir")).unwrap();
    (dir, root)
}

#[test]
fn open_workspace_returns_canonical_root_and_directory_title() {
    let (_dir, root) = populated_root();
    let info = open_workspace(&root).unwrap();
    assert_eq!(info.path, std::fs::canonicalize(&root).unwrap());
    assert_eq!(info.title, "workspace");
}

#[test]
fn open_workspace_rejects_files_and_missing_paths() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.md");
    std::fs::write(&file, b"a").unwrap();
    assert!(open_workspace(&file).is_err());
    assert!(open_workspace(&dir.path().join("missing")).is_err());
}

#[test]
fn list_directory_is_lazy_sorted_directories_first_and_filters_entries() {
    let (_dir, root) = populated_root();
    let entries = list_directory(&root, Path::new("")).unwrap();

    // Lazy: files inside subdirectories are not listed at the top level.
    assert_eq!(
        entry_names(&entries),
        ["archive", "notes", "a.markdown", "b.md"]
    );
    assert!(entries[0].is_directory && entries[1].is_directory);
    assert!(!entries[2].is_directory && !entries[3].is_directory);

    let nested = list_directory(&root, Path::new("notes")).unwrap();
    assert_eq!(entry_names(&nested), ["deep", "inner.md"]);
}

#[test]
fn directory_entry_times_match_disk_after_listing_creation_and_rename() {
    let (_dir, root) = populated_root();
    // Distinguish modification from birth time even on very fast filesystems.
    std::fs::File::options()
        .write(true)
        .open(root.join("b.md"))
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(946_684_800_123))
        .unwrap();
    for entry in list_directory(&root, Path::new("")).unwrap() {
        assert_entry_times(&entry);
    }
    let created = create_markdown_file(&root, Path::new("notes/new.md")).unwrap();
    assert_entry_times(&created);
    let refresh = list_directory(&root, Path::new("notes")).unwrap();
    assert!(refresh.contains(&created), "new note changed on refresh");
    let renamed = rename_entry(&root, Path::new("notes/new.md"), "draft.md").unwrap();
    assert_entry_times(&renamed);
    let refresh = list_directory(&root, Path::new("notes")).unwrap();
    assert!(
        refresh.contains(&renamed),
        "renamed note changed on refresh"
    );
    let folder = rename_entry(&root, Path::new("notes"), "renamed").unwrap();
    assert_entry_times(&folder);
}

#[cfg(unix)]
#[test]
fn list_directory_omits_links_to_files_and_directories_outside_the_root() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), b"secret").unwrap();
    symlink(outside.path(), root.join("external")).unwrap();
    symlink(outside.path().join("secret.md"), root.join("external.md")).unwrap();
    symlink(root.join("b.md"), root.join("internal.md")).unwrap();

    let entries = list_directory(&root, Path::new("")).unwrap();
    assert_eq!(
        entry_names(&entries),
        ["archive", "notes", "a.markdown", "b.md", "internal.md"]
    );
    assert_entry_times(entries.last().unwrap());
}

#[test]
fn list_directory_rejects_escapes_outside_the_root() {
    let (_dir, root) = populated_root();
    assert!(is_outside_root(
        &list_directory(&root, Path::new("..")).unwrap_err()
    ));
    assert!(is_outside_root(
        &list_directory(&root, Path::new("notes/../../..")).unwrap_err()
    ));
    // An existing absolute path outside the root. On Windows, `/etc`
    // resolves to `C:\etc`, which does not exist and would surface
    // NotFound instead of OutsideRoot, so use a sibling tempdir there.
    #[cfg(unix)]
    {
        assert!(is_outside_root(
            &list_directory(&root, Path::new("/etc")).unwrap_err()
        ));
    }
    #[cfg(windows)]
    {
        let outside = tempfile::tempdir().unwrap();
        assert!(is_outside_root(
            &list_directory(&root, outside.path()).unwrap_err()
        ));
    }
}

#[cfg(unix)]
#[test]
fn symlink_loops_are_followed_without_hanging_and_escape_links_are_rejected() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    // A loop back into the root stays inside after canonicalization.
    symlink(&root, root.join("notes").join("loop")).unwrap();
    // A link pointing outside the root must be rejected when traversed.
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), b"secret").unwrap();
    symlink(outside.path(), root.join("escape")).unwrap();

    let notes = list_directory(&root, Path::new("notes")).unwrap();
    assert_eq!(entry_names(&notes), ["deep", "loop", "inner.md"]);

    let through_loop = list_directory(&root, Path::new("notes/loop/notes")).unwrap();
    assert_eq!(entry_names(&through_loop), ["deep", "loop", "inner.md"]);

    assert!(is_outside_root(
        &list_directory(&root, Path::new("escape")).unwrap_err()
    ));
}

#[test]
fn create_directory_returns_a_listable_empty_folder_under_an_existing_parent() {
    let (_dir, root) = populated_root();
    let created = create_directory(&root, Path::new("notes/学习 计划")).unwrap();
    assert!(created.is_directory);
    assert_eq!(created.name, "学习 计划");
    assert_eq!(
        created.path,
        root.canonicalize().unwrap().join("notes").join("学习 计划")
    );
    assert_entry_times(&created);
    assert!(list_directory(&root, Path::new("notes"))
        .unwrap()
        .contains(&created));
    assert!(list_directory(&root, Path::new("notes/学习 计划"))
        .unwrap()
        .is_empty());
}

#[test]
fn create_directory_rejects_existing_names_and_does_not_create_missing_parents() {
    let (_dir, root) = populated_root();
    for name in ["notes", "b.md", "draft.txt"] {
        assert!(matches!(
            create_directory(&root, Path::new(name)),
            Err(WorkspaceError::AlreadyExists { .. })
        ));
    }
    assert_eq!(std::fs::read(root.join("b.md")).unwrap(), b"b");
    assert!(matches!(
        create_directory(&root, Path::new("missing/child")),
        Err(WorkspaceError::NotFound { .. })
    ));
    assert!(!root.join("missing").exists());
    assert!(matches!(
        create_directory(&root, Path::new("b.md/child")),
        Err(WorkspaceError::NotADirectory { .. })
    ));
}

#[test]
fn create_directory_requires_a_visible_relative_path_without_traversal() {
    let (_dir, root) = populated_root();
    for name in [
        "",
        "  ",
        ".",
        ".hidden",
        "notes/.draft",
        ".hidden-dir/child",
        "notes/./child",
        "notes//child",
        "notes/trailing/",
        "bad\nname",
        "C:\\other",
    ] {
        assert!(
            create_directory(&root, Path::new(name)).is_err(),
            "{name:?}"
        );
    }
    assert!(create_directory(&root, &root.join("absolute")).is_err());
    for name in ["../outside", "notes/../child"] {
        assert!(is_outside_root(
            &create_directory(&root, Path::new(name)).unwrap_err()
        ));
    }
    assert!(!root.join("child").exists());
}

#[cfg(unix)]
#[test]
fn create_directory_rejects_escaping_or_hidden_parents_and_dangling_links() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    symlink(outside.path(), root.join("escape")).unwrap();
    symlink(root.join(".hidden-dir"), root.join("hidden")).unwrap();
    symlink(outside.path().join("child"), root.join("dangling")).unwrap();
    assert!(is_outside_root(
        &create_directory(&root, Path::new("escape/child")).unwrap_err()
    ));
    assert!(create_directory(&root, Path::new("hidden/child")).is_err());
    assert!(matches!(
        create_directory(&root, Path::new("dangling")),
        Err(WorkspaceError::AlreadyExists { .. })
    ));
    assert!(!outside.path().join("child").exists());
    assert!(!root.join(".hidden-dir/child").exists());
}

#[test]
fn create_markdown_file_creates_an_empty_file_inside_the_root() {
    let (_dir, root) = populated_root();
    let created = create_markdown_file(&root, Path::new("notes/new.md")).unwrap();

    assert_eq!(created.name, "new.md");
    assert!(!created.is_directory);
    assert_eq!(std::fs::read(&created.path).unwrap(), b"");
    let notes_entries = list_directory(&root, Path::new("notes")).unwrap();
    let names = entry_names(&notes_entries);
    assert!(names.contains(&"new.md"));
}

#[test]
fn create_markdown_file_rejects_conflicts_non_markdown_and_escapes() {
    let (_dir, root) = populated_root();
    assert!(matches!(
        create_markdown_file(&root, Path::new("b.md")).unwrap_err(),
        WorkspaceError::AlreadyExists { .. }
    ));
    assert!(matches!(
        create_markdown_file(&root, Path::new("notes/new.txt")).unwrap_err(),
        WorkspaceError::NotMarkdown { .. }
    ));
    assert!(is_outside_root(
        &create_markdown_file(&root, Path::new("../outside.md")).unwrap_err()
    ));
    // A symlinked parent directory pointing outside the root is an escape too.
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("linked")).unwrap();
        assert!(is_outside_root(
            &create_markdown_file(&root, Path::new("linked/escape.md")).unwrap_err()
        ));
        assert!(!outside.path().join("escape.md").exists());
    }
}

#[test]
fn rename_entry_renames_in_place_and_reports_the_new_entry() {
    let (_dir, root) = populated_root();
    let renamed = rename_entry(&root, Path::new("b.md"), "renamed.md").unwrap();

    assert_eq!(renamed.name, "renamed.md");
    assert!(!root.join("b.md").exists());
    assert_eq!(
        std::fs::read(root.join("b.md").with_file_name("renamed.md")).unwrap(),
        b"b"
    );

    let renamed_dir = rename_entry(&root, Path::new("archive"), "archive-2").unwrap();
    assert!(renamed_dir.is_directory);
    assert!(root.join("archive-2").is_dir());
}

#[test]
fn rename_entry_rejects_conflicts_non_markdown_names_and_escapes() {
    let (dir, root) = populated_root();
    let outside = dir.path().join("escape.md");
    std::fs::write(&outside, b"outside").unwrap();
    assert!(matches!(
        rename_entry(&root, Path::new("a.markdown"), "b.md").unwrap_err(),
        WorkspaceError::AlreadyExists { .. }
    ));
    assert!(matches!(
        rename_entry(&root, Path::new("b.md"), "b.txt").unwrap_err(),
        WorkspaceError::NotMarkdown { .. }
    ));
    assert!(matches!(
        rename_entry(&root, Path::new("b.md"), "nested/b.md").unwrap_err(),
        WorkspaceError::InvalidName { .. }
    ));
    assert!(matches!(
        rename_entry(&root, Path::new("b.md"), ".hidden.md").unwrap_err(),
        WorkspaceError::InvalidName { .. }
    ));
    assert!(is_outside_root(
        &rename_entry(&root, Path::new("../escape.md"), "x.md").unwrap_err()
    ));
    // Nothing was renamed by the rejected attempts.
    assert!(root.join("b.md").exists());
    assert!(root.join("a.markdown").exists());
    assert!(outside.exists());
}

#[test]
fn trash_entry_moves_a_file_to_the_system_trash() {
    let (_dir, root) = populated_root();
    let target = root.join("b.md");
    trash_entry(&root, Path::new("b.md")).unwrap();

    assert!(!target.exists());
    let remaining = list_directory(&root, Path::new("")).unwrap();
    let names = entry_names(&remaining);
    assert!(!names.contains(&"b.md"));
}

#[test]
fn trash_entry_rejects_escapes_and_the_root_itself_without_deleting() {
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    let outside_file = outside.path().join("keep.md");
    std::fs::write(&outside_file, b"keep").unwrap();

    assert!(is_outside_root(
        &trash_entry(&root, Path::new("..")).unwrap_err()
    ));
    assert!(is_outside_root(
        &trash_entry(&root, Path::new("")).unwrap_err()
    ));
    assert!(is_outside_root(
        &trash_entry(&root, Path::new("notes/../../..")).unwrap_err()
    ));
    assert!(root.exists());
    assert!(outside_file.exists());
}

#[cfg(unix)]
#[test]
fn trash_entry_on_an_in_root_symlink_trashes_the_link_not_the_target() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    symlink(root.join("b.md"), root.join("notes").join("alias.md")).unwrap();

    trash_entry(&root, Path::new("notes/alias.md")).unwrap();

    assert!(std::fs::symlink_metadata(root.join("notes").join("alias.md")).is_err());
    assert_eq!(std::fs::read(root.join("b.md")).unwrap(), b"b");
}

#[cfg(unix)]
#[test]
fn rename_entry_on_an_in_root_symlink_renames_the_link_not_the_target() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    symlink(root.join("b.md"), root.join("alias.md")).unwrap();

    let renamed = rename_entry(&root, Path::new("alias.md"), "renamed.md").unwrap();

    assert_entry_times(&renamed);
    assert_eq!(renamed.name, "renamed.md");
    assert!(std::fs::symlink_metadata(root.join("alias.md")).is_err());
    assert_eq!(
        std::fs::read_link(root.join("renamed.md")).unwrap(),
        root.join("b.md")
    );
    assert_eq!(std::fs::read(root.join("b.md")).unwrap(), b"b");
}

#[cfg(unix)]
#[test]
fn trash_and_rename_reject_symlinks_escaping_the_root() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    let outside_file = outside.path().join("keep.md");
    std::fs::write(&outside_file, b"keep").unwrap();
    symlink(&outside_file, root.join("escape.md")).unwrap();

    assert!(is_outside_root(
        &trash_entry(&root, Path::new("escape.md")).unwrap_err()
    ));
    assert!(is_outside_root(
        &rename_entry(&root, Path::new("escape.md"), "x.md").unwrap_err()
    ));
    assert!(root.join("escape.md").exists());
    assert_eq!(std::fs::read(&outside_file).unwrap(), b"keep");
}

#[test]
fn rename_entry_to_the_same_name_succeeds_as_a_no_op() {
    let (_dir, root) = populated_root();

    let renamed = rename_entry(&root, Path::new("b.md"), "b.md").unwrap();

    assert_eq!(renamed.name, "b.md");
    assert_eq!(std::fs::read(root.join("b.md")).unwrap(), b"b");
}

/// A case-only rename targets the renamed entry itself on the
/// case-insensitive filesystems of macOS and Windows, so it must not read as
/// an existing conflict; on case-sensitive filesystems it simply creates the
/// requested spelling.
#[test]
fn rename_entry_allows_a_case_only_rename_of_the_same_entry() {
    let (_dir, root) = populated_root();
    std::fs::write(root.join("Notes.md"), b"notes").unwrap();

    let renamed = rename_entry(&root, Path::new("Notes.md"), "notes.md").unwrap();

    assert_eq!(renamed.name, "notes.md");
    assert_eq!(std::fs::read(root.join("notes.md")).unwrap(), b"notes");
    let entries = list_directory(&root, Path::new("")).unwrap();
    let names = entry_names(&entries);
    assert!(
        names.contains(&"notes.md"),
        "the entry carries the requested spelling: {names:?}"
    );
    assert_eq!(
        names
            .iter()
            .filter(|name| name.eq_ignore_ascii_case("notes.md"))
            .count(),
        1,
        "the entry exists exactly once: {names:?}"
    );
}

#[cfg(unix)]
#[test]
fn create_markdown_file_never_writes_through_a_symlink() {
    use std::os::unix::fs::symlink;
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    // A dangling symlink inside the root points at a would-be outside file.
    symlink(outside.path().join("ghost.md"), root.join("ghost.md")).unwrap();

    assert!(matches!(
        create_markdown_file(&root, Path::new("ghost.md")).unwrap_err(),
        WorkspaceError::AlreadyExists { .. }
    ));
    assert!(!outside.path().join("ghost.md").exists());
}

#[test]
fn search_markdown_matches_saved_lines_case_insensitively() {
    let (_dir, root) = populated_root();
    std::fs::write(
        root.join("notes/inner.md"),
        "Nothing\nHello 世界\nhello again\n",
    )
    .unwrap();
    std::fs::write(root.join("draft.txt"), "hello in a hidden format").unwrap();
    std::fs::write(root.join(".hidden.md"), "hello hidden").unwrap();

    let result = search_markdown(&root, " HELLO ").unwrap();

    assert_eq!(result.matches.len(), 2);
    assert!(!result.truncated);
    assert_eq!(result.matches[0].line, 2);
    assert_eq!(result.matches[0].column, 0);
    assert_eq!(result.matches[0].match_length, 5);
    assert_eq!(result.matches[0].text, "Hello 世界");
    assert_eq!(result.matches[1].line, 3);
}

#[test]
fn search_matches_editor_offsets_for_bom_crlf_and_standalone_cr() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("sample.md");
    let text = "\u{feff}The test chapter.\r\n🌿test\rlast test\r\n";
    std::fs::write(&path, text).unwrap();
    let result = search_markdown(dir.path(), "test").unwrap();
    let positions: Vec<_> = result
        .matches
        .iter()
        .map(|hit| (hit.line, hit.column))
        .collect();
    assert_eq!(positions, vec![(1, 4), (2, 1), (3, 5)]);
    assert_eq!(result.matches[0].text, "The test chapter.");
    assert_eq!(std::fs::read_to_string(path).unwrap(), text);
}

#[test]
fn search_markdown_bounds_repeated_hits_on_a_long_line() {
    let dir = tempfile::tempdir().unwrap();
    let line = format!("{}{}", "x".repeat(65_536), "🌿Hello".repeat(200));
    std::fs::write(dir.path().join("long.md"), &line).unwrap();
    let result = search_markdown(dir.path(), "hello").unwrap();
    assert_eq!(result.matches.len(), 200);
    let bytes = serde_json::to_vec(&result).unwrap().len();
    assert!(bytes < 128 * 1024, "search response is {bytes} bytes");
    for (i, hit) in result.matches.iter().enumerate() {
        assert_eq!(hit.column, 65_537 + i * 6);
        assert_eq!(hit.line, 1);
        assert!(hit.text.starts_with('…'));
        assert!(hit.text.chars().count() <= 160);
        let offset = hit.preview_column.unwrap();
        assert_eq!(
            hit.text.chars().skip(offset).take(5).collect::<String>(),
            "Hello"
        );
    }
}

#[test]
fn search_markdown_preserves_original_columns_when_lowercase_expands() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("unicode.md"), "İ🌿Hello İHELLO").unwrap();
    let result = search_markdown(dir.path(), "hello").unwrap();
    assert_eq!(result.matches[0].column, 2);
    assert_eq!(result.matches[1].column, 9);
    let dotted = search_markdown(dir.path(), "İ").unwrap();
    assert_eq!(dotted.matches[0].match_length, 1);
    assert_eq!(dotted.matches[1].column, 8);
}

#[test]
fn search_markdown_handles_empty_queries_invalid_utf8_and_result_limits() {
    let (_dir, root) = populated_root();
    assert!(search_markdown(&root, " \n ").unwrap().matches.is_empty());
    std::fs::write(root.join("invalid.md"), [0xff, 0xfe]).unwrap();
    std::fs::write(
        root.join("many.md"),
        (0..205).map(|_| "needle\n").collect::<String>(),
    )
    .unwrap();

    let result = search_markdown(&root, "needle").unwrap();

    assert_eq!(result.matches.len(), 200);
    assert!(result.truncated);
}

#[cfg(unix)]
#[test]
fn search_markdown_does_not_follow_symlinks_outside_the_root() {
    let (_dir, root) = populated_root();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), "needle outside").unwrap();
    std::os::unix::fs::symlink(outside.path(), root.join("escape")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.md"), root.join("escape.md")).unwrap();

    let result = search_markdown(&root, "needle").unwrap();

    assert!(result.matches.is_empty());
}
