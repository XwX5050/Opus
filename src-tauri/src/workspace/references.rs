//! Filename-only inventory for the assistant. Never walk a symlink, parse a
//! document, or turn the filename index into read authorization.
use super::{canonical_root, is_hidden, is_markdown, WorkspaceError};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, serde::Serialize)]
pub struct ReferenceFiles {
    pub paths: Vec<String>,
    pub truncated: bool,
}

const MAX_PATHS: usize = 50_000;
const MAX_PATH_BYTES: usize = 8 * 1024 * 1024;
const MAX_ENTRIES: usize = 250_000;

fn allowed_component(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn outside(path: &Path) -> WorkspaceError {
    WorkspaceError::OutsideRoot {
        path: path.to_owned(),
    }
}

pub(crate) fn reference_files(root: &Path) -> Result<ReferenceFiles, WorkspaceError> {
    if canonical_root(root)? != root {
        return Err(outside(root));
    }
    let mut result = ReferenceFiles {
        paths: Vec::new(),
        truncated: false,
    };
    let mut directories = vec![(root.to_owned(), String::new())];
    let mut bytes = 0;
    let mut remaining = MAX_ENTRIES;
    'scan: while let Some((directory, prefix)) = directories.pop() {
        // A previously queued directory may have been replaced in the meantime.
        if directory != root && fs::canonicalize(&directory).ok().as_ref() != Some(&directory) {
            continue;
        }
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(source) if directory == root => {
                return Err(WorkspaceError::Io {
                    path: directory,
                    source,
                })
            }
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            if remaining == 0 {
                result.truncated = true;
                break 'scan;
            }
            remaining -= 1;
            let name = entry.file_name();
            let Some(name) = name.to_str().filter(|s| allowed_component(s)) else {
                continue;
            };
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if !(kind.is_dir() || kind.is_file() && is_markdown(Path::new(name)))
                || is_hidden(&entry.path())
            {
                continue;
            }
            if kind.is_dir() {
                directories.push((entry.path(), format!("{prefix}{name}/")));
            } else {
                bytes += prefix.len() + name.len();
                if bytes > MAX_PATH_BYTES || result.paths.len() == MAX_PATHS {
                    result.truncated = true;
                    break 'scan;
                }
                result.paths.push(format!("{prefix}{name}"));
            }
        }
    }
    result.paths.sort_unstable();
    Ok(result)
}

/// Only slash-separated visible Markdown names can be selected. Revalidate
/// every component, including directories, when the text is actually needed.
pub(crate) fn reference_path(root: &Path, relative: &str) -> Result<PathBuf, WorkspaceError> {
    if canonical_root(root)? != root || !is_markdown(Path::new(relative)) {
        return Err(outside(root));
    }
    let mut path = root.to_owned();
    for part in relative.split('/') {
        if !allowed_component(part) {
            return Err(outside(&path));
        }
        path.push(part);
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| WorkspaceError::NotFound { path: path.clone() })?;
        if metadata.is_symlink() || is_hidden(&path) {
            return Err(outside(&path));
        }
    }
    if !path.is_file() || fs::canonicalize(&path).ok().as_ref() != Some(&path) {
        return Err(outside(&path));
    }
    Ok(path)
}
