//! Personal macOS builds keep their signing identity across in-app updates.
//! The webview can supply only a checked updater resource, never code to sign,
//! a filesystem path, a URL or an identity.
use flate2::read::GzDecoder;
use plist::{Dictionary, Value};
use semver::Version;
use std::ffi::CString;
use std::fs::Permissions;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use tauri::{Manager, ResourceId, Runtime, Webview};
use tauri_plugin_updater::Update;

const MARKER: &str = "OpusLocalSigningIdentity";
const APP_ID: &str = "com.xiongweini.markdown-edit";
const INFO: &str = "Contents/Info.plist";
const INVALID: &str = "local-update-invalid";
const FAILED: &str = "local-update-failed";
const SIGNING: &str = "local-signing-failed";
type Result<T> = std::result::Result<T, &'static str>;

#[tauri::command]
pub async fn try_install_local_update(webview: Webview, rid: ResourceId) -> Result<bool> {
    if cfg!(any(debug_assertions, feature = "native-e2e")) || webview.label() != "main" {
        return Err(INVALID);
    }
    let binary = tauri::process::current_binary(&webview.env()).map_err(|_| INVALID)?;
    let bundle =
        tauri_plugin_updater::extract_path_from_executable(&binary).map_err(|_| INVALID)?;
    if binary != bundle.join("Contents/MacOS/app")
        || !bundle.extension().is_some_and(|s| s == "app")
    {
        return Err(INVALID);
    }
    install_if_personal(&webview, rid, bundle).await
}

async fn install_if_personal<R: Runtime>(
    webview: &Webview<R>,
    rid: ResourceId,
    bundle: PathBuf,
) -> Result<bool> {
    let current = webview.package_info().version.to_string();
    let info = bundle_info(&bundle, &current)?;
    let Some(identity) = signing_identity(&info)?.map(str::to_owned) else {
        // Ordinary releases continue through the stock plugin installer.
        return Ok(false);
    };

    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = INSTALL.try_lock().map_err(|_| FAILED)?;
    let update = webview
        .resources_table()
        .get::<Update>(rid)
        .map_err(|_| INVALID)?;
    if update.target != "darwin"
        || update.current_version != current
        || Version::parse(&update.version).map_err(|_| INVALID)? <= webview.package_info().version
    {
        return Err(INVALID);
    }
    // download() verifies the archive against the pinned updater public key
    // before returning bytes. Do not use install(), which replaces the app
    // before we could verify the new local signature.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| FAILED)?;
    tauri::async_runtime::spawn_blocking(move || {
        install_verified(&bundle, &current, &update.version, &identity, &bytes)
    })
    .await
    .map_err(|_| FAILED)??;
    Ok(true)
}

fn bundle_info(bundle: &Path, version: &str) -> Result<Dictionary> {
    let info = Value::from_file(bundle.join(INFO))
        .map_err(|_| INVALID)?
        .into_dictionary()
        .ok_or(INVALID)?;
    for (key, expected) in [
        ("CFBundleIdentifier", APP_ID),
        ("CFBundleExecutable", "app"),
        ("CFBundleShortVersionString", version),
    ] {
        if info.get(key).and_then(Value::as_string) != Some(expected) {
            return Err(INVALID);
        }
    }
    Ok(info)
}

fn signing_identity(info: &Dictionary) -> Result<Option<&str>> {
    let Some(value) = info.get(MARKER) else {
        return Ok(None);
    };
    let fingerprint = value.as_string().ok_or(SIGNING)?;
    if fingerprint.len() != 40 || !fingerprint.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(SIGNING);
    }
    Ok(Some(fingerprint))
}

fn unpack(bytes: &[u8], stage: &Path) -> Result<()> {
    let mut archive = tar::Archive::new(GzDecoder::new(bytes));
    for entry in archive.entries().map_err(|_| INVALID)? {
        let mut entry = entry.map_err(|_| INVALID)?;
        let kind = entry.header().entry_type();
        let path = entry.path().map_err(|_| INVALID)?;
        if !(kind.is_dir() || kind.is_file())
            || !path.starts_with("Opus.app")
            || !path.components().all(|c| matches!(c, Component::Normal(_)))
            || !entry.unpack_in(stage).map_err(|_| FAILED)?
        {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn codesign(bundle: &Path, args: &[&str], error: &'static str) -> Result<()> {
    let status = Command::new("/usr/bin/codesign")
        .args(args)
        .arg(bundle)
        .status()
        .map_err(|_| error)?;
    if !status.success() {
        return Err(error);
    }
    Ok(())
}

fn verify_local(bundle: &Path, identity: &str) -> Result<()> {
    let requirement = format!(
        "-R=identifier \"{APP_ID}\" and certificate leaf[subject.CN] = \"Opus Local Development\" and certificate leaf = H\"{identity}\""
    );
    codesign(
        bundle,
        &["--verify", "--strict", "--deep", &requirement],
        SIGNING,
    )
}

fn install_verified(
    bundle: &Path,
    current: &str,
    next: &str,
    identity: &str,
    bytes: &[u8],
) -> Result<()> {
    let stage = tempfile::Builder::new()
        .prefix(".opus-update-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in(bundle.parent().ok_or(INVALID)?)
        .map_err(|_| FAILED)?;
    unpack(bytes, stage.path())?;
    let staged = stage.path().join("Opus.app");
    let mut info = bundle_info(&staged, next)?;
    if info.contains_key(MARKER) {
        return Err(INVALID);
    }
    codesign(
        &staged,
        &[
            "--verify",
            "--strict",
            "--deep",
            &format!("-R=identifier \"{APP_ID}\""),
        ],
        INVALID,
    )?;

    // Bind the opt-in to the *installed* app's signature. A release archive
    // cannot select a key or enable personal signing on a public build.
    let original = bundle.symlink_metadata().map_err(|_| FAILED)?;
    if !original.is_dir() || signing_identity(&bundle_info(bundle, current)?)? != Some(identity) {
        return Err(INVALID);
    }
    verify_local(bundle, identity)?;
    info.insert(MARKER.into(), identity.into());
    plist::to_file_xml(staged.join(INFO), &info).map_err(|_| FAILED)?;
    codesign(
        &staged,
        &[
            "--force",
            "--options",
            "runtime",
            "--preserve-metadata=entitlements",
            "--timestamp=none",
            "--sign",
            identity,
        ],
        SIGNING,
    )?;
    verify_local(&staged, identity)?;
    // Signing may have waited for Keychain authorization. Don't overwrite
    // another installation made while that prompt was open.
    let installed = bundle.symlink_metadata().map_err(|_| FAILED)?;
    if (installed.dev(), installed.ino()) != (original.dev(), original.ino()) {
        return Err(FAILED);
    }
    swap_bundles(bundle, &staged)
}

// A same-volume atomic exchange leaves the original in place on error.
// On success the TempDir owns the old bundle and removes it on drop.
fn swap_bundles(current: &Path, staged: &Path) -> Result<()> {
    let current = CString::new(current.as_os_str().as_bytes()).map_err(|_| INVALID)?;
    let staged = CString::new(staged.as_os_str().as_bytes()).map_err(|_| INVALID)?;
    // SAFETY: both pointers are valid NUL-terminated paths for the entire call.
    if unsafe { libc::renamex_np(current.as_ptr(), staged.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(FAILED);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
