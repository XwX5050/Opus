//! One in-memory search index per open workspace. Scans still walk the
//! canonical tree and check each open file handle before using cached text.
use super::{WorkspaceError, WorkspaceSearchResult};
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const MAX_INDEX_BYTES: usize = 16 * 1024 * 1024;
const MAX_INDEX_FILE_BYTES: usize = 1024 * 1024;

#[derive(Default)]
struct SearchSlot {
    active: Option<(String, Arc<AtomicBool>)>,
    index: Arc<Mutex<Index>>,
}

#[derive(Default)]
pub(crate) struct WorkspaceSearch(Mutex<SearchSlot>);

impl WorkspaceSearch {
    pub(crate) fn start(&self, id: String) -> SearchRun {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let stopped = Arc::new(AtomicBool::new(false));
        if let Some((_, previous)) = slot.active.replace((id, stopped.clone())) {
            previous.store(true, Ordering::Relaxed);
        }
        SearchRun {
            index: slot.index.clone(),
            stopped,
        }
    }

    pub(crate) fn cancel(&self, id: &str) {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((active, stopped)) = &slot.active {
            if id == active {
                stopped.store(true, Ordering::Relaxed);
            }
        }
    }

    pub(crate) fn clear(&self) {
        let old = std::mem::take(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()));
        if let Some((_, stopped)) = old.active {
            stopped.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    identity: String,
    modified: SystemTime,
    len: u64,
    #[cfg(unix)]
    changed: (i64, i64),
}

impl FileStamp {
    fn read(file: &File, path: &Path) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata().ok()?;
        Some(Self {
            identity: crate::document_io::identity_token(file, path).ok()?,
            modified: metadata.modified().ok()?,
            len: metadata.len(),
            #[cfg(unix)]
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

#[derive(Default)]
struct Index {
    entries: HashMap<PathBuf, (FileStamp, Arc<SearchDocument>)>,
    bytes: usize,
}

pub(super) struct SearchDocument {
    pub(super) text: String,
    pub(super) folded: Option<String>,
}

impl SearchDocument {
    fn bytes(&self) -> usize {
        self.text.capacity() + self.folded.as_ref().map_or(0, String::capacity)
    }
}

pub(crate) struct SearchRun {
    index: Arc<Mutex<Index>>,
    stopped: Arc<AtomicBool>,
}

impl SearchRun {
    pub(crate) fn search(
        &self,
        root: &Path,
        query: &str,
    ) -> Result<WorkspaceSearchResult, WorkspaceError> {
        super::scan_markdown(root, query, self)
    }

    pub(super) fn cancelled(&self) -> bool {
        self.stopped.load(Ordering::Relaxed)
    }

    pub(super) fn read(
        &self,
        path: &Path,
        remaining: u64,
    ) -> io::Result<Option<Arc<SearchDocument>>> {
        // Opening again rechecks access even for a hit. A missing timestamp
        // or identity always falls back to the live file.
        let mut file = File::open(path)?;
        let stamp = FileStamp::read(&file, path);
        {
            let index = self.index.lock().unwrap_or_else(|e| e.into_inner());
            if let Some((saved, entry)) = index.entries.get(path) {
                if Some(saved) == stamp.as_ref() && saved.len <= remaining {
                    return Ok(Some(entry.clone()));
                }
            }
        }

        let capacity = stamp
            .as_ref()
            .map_or(0, |file| file.len.min(remaining) as usize);
        let mut bytes = Vec::with_capacity(capacity + 1);
        file.by_ref().take(remaining + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > remaining || self.cancelled() {
            return Ok(None);
        }
        let Ok(text) = String::from_utf8(bytes) else {
            return Ok(None);
        };
        // Keep giant files on the line-by-line path for early termination.
        let folded = (text.len() <= MAX_INDEX_FILE_BYTES).then(|| text.to_lowercase());
        let entry = Arc::new(SearchDocument { text, folded });
        if let Some(stamp) = stamp {
            if entry.folded.is_some() && Some(&stamp) == FileStamp::read(&file, path).as_ref() {
                let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
                if let Some((_, previous)) = index.entries.remove(path) {
                    index.bytes -= previous.bytes();
                }
                if !self.cancelled()
                    && index.bytes + entry.bytes() <= MAX_INDEX_BYTES
                    && index.entries.len() < super::WORKSPACE_SEARCH_MAX_FILES
                {
                    index.bytes += entry.bytes();
                    index
                        .entries
                        .insert(path.to_owned(), (stamp, entry.clone()));
                }
            }
        }
        Ok(Some(entry))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn successive_queries_reuse_only_unchanged_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("one.md");
        fs::write(&path, "A Test 🌿").unwrap();
        let service = WorkspaceSearch::default();
        let first = service.start("first".into());
        let original = first.read(&path, 1024).unwrap().unwrap();
        let second = service.start("second".into());
        let reused = second.read(&path, 1024).unwrap().unwrap();
        assert!(Arc::ptr_eq(&original, &reused));
        fs::remove_file(&path).unwrap();
        fs::write(&path, "B Test 🌿").unwrap();
        let fresh = second.read(&path, 1024).unwrap().unwrap();
        assert_eq!(fresh.text, "B Test 🌿");
        assert!(!Arc::ptr_eq(&original, &fresh));
        service.clear();
        let third = service.start("third".into());
        assert!(!Arc::ptr_eq(
            &fresh,
            &third.read(&path, 1024).unwrap().unwrap()
        ));
    }

    #[test]
    fn cancelled_search_stops_and_late_cancel_cannot_stop_its_replacement() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("doc.md"), "needle").unwrap();
        let service = WorkspaceSearch::default();
        let a = service.start("a".into());
        let b = service.start("b".into());
        assert!(a.cancelled());
        service.cancel("a");
        assert!(!b.cancelled());
        assert_eq!(b.search(dir.path(), "needle").unwrap().matches.len(), 1);
        service.cancel("b");
        assert!(b.cancelled());
        assert!(b.search(dir.path(), "needle").unwrap().matches.is_empty());
    }

    #[test]
    fn changed_deleted_and_new_files_are_observed_on_an_indexed_search() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let path = root.join("first.md");
        fs::write(&path, "first match").unwrap();
        let service = WorkspaceSearch::default();
        let search = |q: &str| service.start(q.into()).search(root, q).unwrap().matches;
        assert_eq!(search("match").len(), 1);
        fs::write(&path, "changed and longer").unwrap();
        assert!(search("match").is_empty());
        assert_eq!(search("changed").len(), 1);
        fs::remove_file(&path).unwrap();
        fs::write(root.join("second.md"), "match again").unwrap();
        assert_eq!(search("match")[0].text, "match again");
        assert!(search("changed").is_empty());
    }
}
