mod references;
mod search_index;
pub use references::ReferenceFiles;
pub(crate) use references::{reference_files, reference_path};
pub(crate) use search_index::WorkspaceSearch;
use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug)]
pub enum WorkspaceError {
    NotAbsolute { path: PathBuf },
    NotFound { path: PathBuf },
    NotADirectory { path: PathBuf },
    OutsideRoot { path: PathBuf },
    NotMarkdown { path: PathBuf },
    InvalidName { name: String },
    AlreadyExists { path: PathBuf },
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for WorkspaceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAbsolute { path } => {
                write!(formatter, "path must be absolute: {}", path.display())
            }
            Self::NotFound { path } => write!(formatter, "{} does not exist", path.display()),
            Self::NotADirectory { path } => {
                write!(formatter, "{} is not a directory", path.display())
            }
            Self::OutsideRoot { path } => write!(
                formatter,
                "{} escapes the opened workspace root",
                path.display()
            ),
            Self::NotMarkdown { path } => write!(
                formatter,
                "{} must have a .md or .markdown extension",
                path.display()
            ),
            Self::InvalidName { name } => write!(formatter, "invalid entry name: {name}"),
            Self::AlreadyExists { path } => write!(formatter, "{} already exists", path.display()),
            Self::Io { path, source } => {
                write!(formatter, "I/O error for {}: {source}", path.display())
            }
        }
    }
}

impl std::error::Error for WorkspaceError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct DirectoryEntry {
    pub name: String,
    pub path: PathBuf,
    pub is_directory: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_unix_ms: Option<u128>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_unix_ms: Option<u128>,
}

impl DirectoryEntry {
    fn new(path: PathBuf, is_directory: bool, metadata: Option<&fs::Metadata>) -> Self {
        let unix_ms =
            |time: SystemTime| time.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis());
        Self {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            path,
            is_directory,
            modified_unix_ms: metadata.and_then(|m| m.modified().ok()).and_then(unix_ms),
            created_unix_ms: metadata.and_then(|m| m.created().ok()).and_then(unix_ms),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WorkspaceRootInfo {
    pub path: PathBuf,
    pub title: String,
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")
        })
}

fn is_hidden(path: &Path) -> bool {
    let dot_hidden = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with('.'));
    dot_hidden || has_hidden_attribute(path)
}

/// Windows has no dotfile convention in most tooling; Explorer hides entries
/// through the hidden file attribute instead.
#[cfg(windows)]
fn has_hidden_attribute(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    fs::symlink_metadata(path)
        .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn has_hidden_attribute(_path: &Path) -> bool {
    false
}

/// Canonicalizes the opened root. Temp directories on macOS live behind a
/// `/var` symlink, so every boundary check compares canonical paths.
pub(crate) fn canonical_root(root: &Path) -> Result<PathBuf, WorkspaceError> {
    if !root.is_absolute() {
        return Err(WorkspaceError::NotAbsolute {
            path: root.to_path_buf(),
        });
    }
    let canonical = fs::canonicalize(root).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => WorkspaceError::NotFound {
            path: root.to_path_buf(),
        },
        _ => WorkspaceError::Io {
            path: root.to_path_buf(),
            source: error,
        },
    })?;
    if !canonical.is_dir() {
        return Err(WorkspaceError::NotADirectory { path: canonical });
    }
    Ok(canonical)
}

/// Resolves an existing entry inside the canonical root, rejecting anything whose
/// canonical path escapes it (through `..` or symlinks).
fn resolve_existing(root: &Path, relative: &Path) -> Result<PathBuf, WorkspaceError> {
    let candidate = if relative.as_os_str().is_empty() {
        root.to_owned()
    } else {
        root.join(relative)
    };
    let canonical = fs::canonicalize(&candidate).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => WorkspaceError::NotFound {
            path: candidate.clone(),
        },
        _ => WorkspaceError::Io {
            path: candidate.clone(),
            source: error,
        },
    })?;
    if !canonical.starts_with(root) {
        return Err(WorkspaceError::OutsideRoot { path: canonical });
    }
    Ok(canonical)
}

/// Resolves an existing entry for a mutation (rename/trash). Unlike
/// `resolve_existing`, the returned path is the joined, non-canonical one:
/// once the canonical boundary check proves the entry stays inside the root,
/// the operation must act on the entry itself so that trashing or renaming
/// an in-root symlink moves the link, not its target. The workspace root
/// itself is never a valid mutation target.
fn resolve_entry_for_mutation(root: &Path, relative: &Path) -> Result<PathBuf, WorkspaceError> {
    let root = canonical_root(root)?;
    let candidate = root.join(relative);
    fs::symlink_metadata(&candidate).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => WorkspaceError::NotFound {
            path: candidate.clone(),
        },
        _ => WorkspaceError::Io {
            path: candidate.clone(),
            source: error,
        },
    })?;
    let canonical = fs::canonicalize(&candidate).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => WorkspaceError::NotFound {
            path: candidate.clone(),
        },
        _ => WorkspaceError::Io {
            path: candidate.clone(),
            source: error,
        },
    })?;
    if canonical == root || !canonical.starts_with(&root) {
        return Err(WorkspaceError::OutsideRoot { path: canonical });
    }
    Ok(candidate)
}

/// Resolves the parent directory of a not-yet-existing target inside a
/// canonical root and returns the target path after the boundary check.
fn resolve_new_target(root: &Path, relative: &Path) -> Result<PathBuf, WorkspaceError> {
    if relative.as_os_str().is_empty() || relative.is_absolute() {
        return Err(WorkspaceError::InvalidName {
            name: relative.display().to_string(),
        });
    }
    let name = relative
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| WorkspaceError::InvalidName {
            name: relative.display().to_string(),
        })?;
    if name.starts_with('.') {
        return Err(WorkspaceError::InvalidName { name: name.into() });
    }
    let parent_relative = relative.parent().unwrap_or_else(|| Path::new(""));
    let parent = resolve_existing(root, parent_relative)?;
    if !parent.is_dir() {
        return Err(WorkspaceError::NotADirectory { path: parent });
    }
    Ok(parent.join(name))
}

pub fn open_workspace(root: &Path) -> Result<WorkspaceRootInfo, WorkspaceError> {
    let canonical = canonical_root(root)?;
    let title = canonical
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| canonical.display().to_string());
    Ok(WorkspaceRootInfo {
        path: canonical,
        title,
    })
}

/// Lists one directory level only: non-hidden subdirectories first, then
/// Markdown files, each group sorted case-insensitively by name. Classify
/// links by their in-root target, but use the link's own timestamps.
pub fn list_directory(root: &Path, relative: &Path) -> Result<Vec<DirectoryEntry>, WorkspaceError> {
    let root = canonical_root(root)?;
    let directory = resolve_existing(&root, relative)?;
    if !directory.is_dir() {
        return Err(WorkspaceError::NotADirectory { path: directory });
    }
    let mut directories = Vec::new();
    let mut files = Vec::new();
    let entries = fs::read_dir(&directory).map_err(|error| WorkspaceError::Io {
        path: directory.clone(),
        source: error,
    })?;
    for entry in entries {
        let entry = entry.map_err(|error| WorkspaceError::Io {
            path: directory.clone(),
            source: error,
        })?;
        let path = entry.path();
        if is_hidden(&path) {
            continue;
        }
        // Windows can cache an older timestamp in the directory enumeration.
        // Skip unrelated files cheaply, then read the same non-following
        // metadata used after creation and rename.
        if !is_markdown(&path) && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        let kind = if metadata.is_symlink() {
            let Ok(target) = resolve_existing(&root, &path) else {
                continue;
            };
            let Ok(target) = fs::symlink_metadata(target) else {
                continue;
            };
            target.file_type()
        } else {
            metadata.file_type()
        };
        if kind.is_dir() {
            directories.push(DirectoryEntry::new(path, true, Some(&metadata)));
        } else if kind.is_file() && is_markdown(&path) {
            files.push(DirectoryEntry::new(path, false, Some(&metadata)));
        }
    }
    let by_name = |left: &DirectoryEntry, right: &DirectoryEntry| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.name.cmp(&right.name))
    };
    directories.sort_by(by_name);
    files.sort_by(by_name);
    directories.extend(files);
    Ok(directories)
}

pub const WORKSPACE_SEARCH_MAX_MATCHES: usize = 200;
const WORKSPACE_SEARCH_MAX_FILES: usize = 2_000;
const WORKSPACE_SEARCH_MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WorkspaceSearchMatch {
    pub path: PathBuf,
    pub line: usize,
    pub column: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_column: Option<usize>,
    pub text: String,
    pub match_length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct WorkspaceSearchResult {
    pub matches: Vec<WorkspaceSearchMatch>,
    pub truncated: bool,
}

// A single long line (e.g. an embedded data URL) can match 200 times.
// Keep the matched text intact and bound the context sent over IPC.
fn search_preview(line: &str, start: usize, end: usize) -> (String, Option<usize>) {
    const BEFORE: usize = 8;
    const AFTER: usize = 96;
    let left = line[..start]
        .char_indices()
        .rev()
        .nth(BEFORE - 1)
        .map_or(0, |(i, _)| i);
    let right = line[end..]
        .char_indices()
        .nth(AFTER)
        .map_or(line.len(), |(i, _)| end + i);
    let mut text = String::new();
    if left > 0 {
        text.push('…');
    }
    text.push_str(&line[left..right]);
    if right < line.len() {
        text.push('…');
    }
    (text, (left > 0).then_some(BEFORE + 1))
}

// Align offsets with read_document (one leading BOM removed) and the
// editor's newline normalization. Keep cached bytes untouched.
fn search_lines(text: &str) -> impl Iterator<Item = &str> {
    text.strip_prefix('\u{feff}')
        .unwrap_or(text)
        .lines()
        .flat_map(|line| line.split('\r'))
}

/// Returns true once the workspace result limit has been reached.
fn collect_line_matches(
    matches: &mut Vec<WorkspaceSearchMatch>,
    path: &Path,
    line_number: usize,
    line: &str,
    folded: &str,
    query: &str,
    query_chars: usize,
) -> bool {
    let mut hits = folded.match_indices(query).peekable();
    if hits.peek().is_none() {
        return false;
    }
    let needs_preview = line.len() > 160 && line.chars().nth(160).is_some();
    // Map folded matches back to original Unicode columns and byte
    // boundaries in one forward pass. One source scalar can produce
    // several lowercase scalars (for example, capital dotted I).
    let ascii = line.is_ascii();
    let mut positions = line
        .char_indices()
        .enumerate()
        .flat_map(|(col, (i, ch))| ch.to_lowercase().map(move |_| (col, i, i + ch.len_utf8())));
    let mut previous_end = 0;
    for (byte_index, _) in hits {
        let (column, start, end, match_length) = if ascii {
            (
                byte_index,
                byte_index,
                byte_index + query.len(),
                query_chars,
            )
        } else {
            let gap = folded[previous_end..byte_index].chars().count();
            let Some((column, start, first_end)) = positions.nth(gap) else {
                break;
            };
            let (last_column, end) = if query_chars == 1 {
                (column, first_end)
            } else {
                let Some((last_column, _, end)) = positions.nth(query_chars - 2) else {
                    break;
                };
                (last_column, end)
            };
            previous_end = byte_index + query.len();
            (column, start, end, last_column - column + 1)
        };
        let (text, preview_column) = if needs_preview {
            search_preview(line, start, end)
        } else {
            (line.to_owned(), None)
        };
        matches.push(WorkspaceSearchMatch {
            path: path.to_path_buf(),
            line: line_number,
            column,
            preview_column,
            text,
            match_length,
        });
        if matches.len() >= WORKSPACE_SEARCH_MAX_MATCHES {
            return true;
        }
    }
    false
}

/// Searches saved Markdown content under the canonical workspace root. Directory
/// and file identity sets prevent symlink loops and duplicate matches; links that
/// leave the root, hidden entries, unreadable UTF-8, and oversized remainders are
/// excluded. The scan is bounded so a workspace cannot produce an unbounded result.
pub fn search_markdown(root: &Path, query: &str) -> Result<WorkspaceSearchResult, WorkspaceError> {
    WorkspaceSearch::default()
        .start(String::new())
        .search(root, query)
}

fn scan_markdown(
    root: &Path,
    query: &str,
    run: &search_index::SearchRun,
) -> Result<WorkspaceSearchResult, WorkspaceError> {
    let root = canonical_root(root)?;
    let query = query.trim().to_lowercase();
    let mut result = WorkspaceSearchResult {
        matches: Vec::new(),
        truncated: false,
    };
    if query.is_empty() || run.cancelled() {
        return Ok(result);
    }
    let query_chars = query.chars().count();

    let mut directories = vec![root.clone()];
    let mut visited_directories = HashSet::from([root.clone()]);
    let mut visited_files = HashSet::new();
    let mut files_scanned = 0;
    let mut bytes_scanned = 0_u64;

    'directories: while let Some(directory) = directories.pop() {
        if run.cancelled() {
            break;
        }
        let entries = fs::read_dir(&directory).map_err(|error| WorkspaceError::Io {
            path: directory.clone(),
            source: error,
        })?;
        for entry in entries {
            if run.cancelled() {
                break 'directories;
            }
            let entry = entry.map_err(|error| WorkspaceError::Io {
                path: directory.clone(),
                source: error,
            })?;
            let path = entry.path();
            if is_hidden(&path) {
                continue;
            }
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            let Ok(canonical) = fs::canonicalize(&path) else {
                continue;
            };
            if !canonical.starts_with(&root) {
                continue;
            }
            if metadata.is_dir() {
                if visited_directories.insert(canonical.clone()) {
                    directories.push(canonical);
                }
                continue;
            }
            if !metadata.is_file()
                || !is_markdown(&canonical)
                || !visited_files.insert(canonical.clone())
            {
                continue;
            }
            if files_scanned >= WORKSPACE_SEARCH_MAX_FILES {
                result.truncated = true;
                break 'directories;
            }
            if metadata.len() > WORKSPACE_SEARCH_MAX_BYTES.saturating_sub(bytes_scanned) {
                result.truncated = true;
                continue;
            }
            let entry = run
                .read(&canonical, WORKSPACE_SEARCH_MAX_BYTES - bytes_scanned)
                .map_err(|source| WorkspaceError::Io {
                    path: canonical.clone(),
                    source,
                })?;
            files_scanned += 1;
            bytes_scanned += entry
                .as_ref()
                .map_or(metadata.len(), |item| item.text.len() as u64);
            let Some(document) = entry else { continue };
            if document
                .folded
                .as_ref()
                .is_some_and(|text| !text.contains(&query))
            {
                continue;
            }
            let mut folded_lines = document.folded.as_deref().map(search_lines);
            for (line_index, line) in search_lines(&document.text).enumerate() {
                if run.cancelled() {
                    break 'directories;
                }
                let converted;
                let folded = match folded_lines.as_mut().and_then(Iterator::next) {
                    Some(folded) => folded,
                    None => {
                        converted = line.to_lowercase();
                        &converted
                    }
                };
                if collect_line_matches(
                    &mut result.matches,
                    &canonical,
                    line_index + 1,
                    line,
                    folded,
                    &query,
                    query_chars,
                ) {
                    result.truncated = true;
                    return Ok(result);
                }
            }
        }
    }
    Ok(result)
}

fn creation_error(path: &Path, source: io::Error) -> WorkspaceError {
    let path = path.to_owned();
    if source.kind() == io::ErrorKind::AlreadyExists {
        WorkspaceError::AlreadyExists { path }
    } else {
        WorkspaceError::Io { path, source }
    }
}

pub fn create_directory(root: &Path, relative: &Path) -> Result<DirectoryEntry, WorkspaceError> {
    // Inspect the raw path before Path::components normalizes away empty
    // and current-directory components. Only existing parents are allowed.
    let name = relative
        .to_str()
        .ok_or_else(|| WorkspaceError::InvalidName {
            name: relative.display().to_string(),
        })?;
    for part in name.split(std::path::is_separator) {
        if part == ".." {
            return Err(WorkspaceError::OutsideRoot {
                path: relative.into(),
            });
        }
        validate_entry_name(part)?;
        if part.trim().is_empty()
            || part.contains(['\\', ':'])
            || part.chars().any(char::is_control)
        {
            return Err(WorkspaceError::InvalidName { name: part.into() });
        }
    }
    let root = canonical_root(root)?;
    let target = resolve_new_target(&root, relative)?;
    // A visible alias may point into a hidden directory.
    if target
        .ancestors()
        .skip(1)
        .take_while(|parent| *parent != root)
        .any(is_hidden)
    {
        return Err(WorkspaceError::InvalidName { name: name.into() });
    }
    // A single mkdir refuses existing files, directories and dangling symlinks.
    fs::create_dir(&target).map_err(|error| creation_error(&target, error))?;
    let metadata = fs::symlink_metadata(&target).ok();
    Ok(DirectoryEntry::new(target, true, metadata.as_ref()))
}

pub fn create_markdown_file(
    root: &Path,
    relative: &Path,
) -> Result<DirectoryEntry, WorkspaceError> {
    if !is_markdown(relative) {
        return Err(WorkspaceError::NotMarkdown {
            path: relative.to_path_buf(),
        });
    }
    let target = resolve_new_target(&canonical_root(root)?, relative)?;
    // `create_new` is atomic: no exists-then-write race, and it refuses to
    // follow a symlink (even a dangling one) at the target path.
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
        .map_err(|error| creation_error(&target, error))?;
    // Windows can finalize the last-write timestamp when the writer closes.
    // Report the time the next directory refresh will see.
    drop(file);
    let metadata = fs::symlink_metadata(&target).ok();
    Ok(DirectoryEntry::new(target, false, metadata.as_ref()))
}

/// Validates an entry name for a rename: non-empty, not hidden (no leading
/// dot), and exactly one normal path component (no separators). Shared by
/// workspace entry renames and document renames.
pub fn validate_entry_name(name: &str) -> Result<(), WorkspaceError> {
    let valid = !name.is_empty()
        && !name.starts_with('.')
        && Path::new(name).components().count() == 1
        && matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        );
    if valid {
        Ok(())
    } else {
        Err(WorkspaceError::InvalidName { name: name.into() })
    }
}

/// Renames `source` to `to_name` inside the same directory. `to_name` must
/// be a plain entry name (see `validate_entry_name`); Markdown files keep a
/// Markdown extension so they cannot be renamed out of the listing. Renaming
/// to the current name succeeds as a no-op, and an existing target is
/// rejected instead of being overwritten — unless that target is the entry
/// itself under a different spelling (`names_the_same_entry`), which is what
/// a case-only rename looks like on the case-insensitive filesystems of
/// macOS and Windows. Used by `rename_entry`, which resolves the source
/// inside the workspace root, and by the `rename_document` command, which
/// renames an individually opened file by its absolute path.
pub fn rename_to_name(source: &Path, to_name: &str) -> Result<DirectoryEntry, WorkspaceError> {
    validate_entry_name(to_name)?;
    let target = source
        .parent()
        .unwrap_or_else(|| Path::new(""))
        .join(to_name);
    if source.is_file() && !is_markdown(&target) {
        return Err(WorkspaceError::NotMarkdown { path: target });
    }
    if target != source && target.exists() && !names_the_same_entry(source, &target) {
        return Err(WorkspaceError::AlreadyExists { path: target });
    }
    fs::rename(source, &target).map_err(|error| WorkspaceError::Io {
        path: source.to_path_buf(),
        source: error,
    })?;
    let metadata = fs::symlink_metadata(&target).ok();
    let is_directory = metadata
        .as_ref()
        .is_some_and(|m| m.is_dir() || (m.is_symlink() && target.is_dir()));
    Ok(DirectoryEntry::new(target, is_directory, metadata.as_ref()))
}

/// Whether `target` names the same entry as `source`. A case-insensitive
/// filesystem answers `notes.md` and `Notes.md` with one entry, so a rename
/// that only respells the entry's own name is not a conflict. Both sides must
/// be the same kind of entry: canonicalizing follows symlinks, and renaming
/// over a symlink would replace the link itself, so a link is never "the same
/// entry" as a plain file (hard links keep their own names and never
/// canonicalize to the same path either).
fn names_the_same_entry(source: &Path, target: &Path) -> bool {
    let is_symlink =
        |path: &Path| fs::symlink_metadata(path).map(|metadata| metadata.file_type().is_symlink());
    if is_symlink(source).ok() != is_symlink(target).ok() {
        return false;
    }
    match (fs::canonicalize(source), fs::canonicalize(target)) {
        (Ok(source), Ok(target)) => source == target,
        _ => false,
    }
}

/// Renames an entry within its own directory. `to_name` must be a plain
/// entry name (no separators, not hidden); Markdown files keep a Markdown
/// extension so they cannot be renamed out of the listing. Renaming an
/// in-root symlink renames the link, never its target, and renaming to the
/// current name succeeds as a no-op.
pub fn rename_entry(
    root: &Path,
    from: &Path,
    to_name: &str,
) -> Result<DirectoryEntry, WorkspaceError> {
    let source = resolve_entry_for_mutation(root, from)?;
    rename_to_name(&source, to_name)
}

/// Moves an entry to the operating system's trash so the operation stays
/// recoverable; permanent recursive deletion is never used. An in-root
/// symlink is trashed as a link, leaving its target intact; the workspace
/// root itself and anything escaping it are rejected before touching disk.
pub fn trash_entry(root: &Path, relative: &Path) -> Result<(), WorkspaceError> {
    let target = resolve_entry_for_mutation(root, relative)?;
    move_to_system_trash(&target)
}

/// Uses the system trash through `NSFileManager.trashItemAtURL` on macOS,
/// which (unlike the crate's default Finder AppleScript) needs no automation
/// permission and cannot stall on a Finder AppleEvent timeout.
fn move_to_system_trash(target: &Path) -> Result<(), WorkspaceError> {
    #[cfg(target_os = "macos")]
    let result = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::new();
        context.set_delete_method(DeleteMethod::NsFileManager);
        context.delete(target)
    };
    #[cfg(not(target_os = "macos"))]
    let result = trash::delete(target);
    result.map_err(|error| WorkspaceError::Io {
        path: target.to_path_buf(),
        source: io::Error::other(error),
    })
}
