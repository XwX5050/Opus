use super::*;
use flate2::{write::GzEncoder, Compression};
use plist::{Dictionary, Value};
use std::fs;

fn archive() -> tar::Builder<GzEncoder<Vec<u8>>> {
    tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()))
}

#[test]
fn only_an_explicit_fingerprint_opts_in_and_malformed_markers_fail_closed() {
    let mut info = Dictionary::new();
    assert_eq!(signing_identity(&info), Ok(None));
    for bad in [
        Value::Boolean(true),
        "Opus Local Development".into(),
        "0".repeat(39).into(),
        "z".repeat(40).into(),
    ] {
        info.insert(MARKER.into(), bad);
        assert!(signing_identity(&info).is_err());
    }
    let fingerprint = "aB12".repeat(10);
    info.insert(MARKER.into(), fingerprint.clone().into());
    assert_eq!(signing_identity(&info), Ok(Some(fingerprint.as_str())));
}

#[test]
fn rejects_other_apps_executables_and_versions() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("Contents")).unwrap();
    let mut info = Dictionary::new();
    info.insert(
        "CFBundleIdentifier".into(),
        "com.xiongweini.markdown-edit".into(),
    );
    info.insert("CFBundleExecutable".into(), "app".into());
    info.insert("CFBundleShortVersionString".into(), "1.0.0".into());
    let path = dir.path().join("Contents/Info.plist");
    plist::to_file_xml(&path, &info).unwrap();
    assert!(bundle_info(dir.path(), "1.0.0").is_ok());
    assert!(bundle_info(dir.path(), "1.0.1").is_err());
    for key in ["CFBundleIdentifier", "CFBundleExecutable"] {
        let mut bad = info.clone();
        bad.insert(key.into(), "other".into());
        plist::to_file_xml(&path, &bad).unwrap();
        assert!(bundle_info(dir.path(), "1.0.0").is_err());
    }
}

#[test]
fn rejects_links_and_files_outside_opus_in_update_archive() {
    for (name, kind) in [
        ("Opus.app/Contents/link", tar::EntryType::Symlink),
        ("Opus.app/Contents/link", tar::EntryType::Link),
        ("Other.app/Contents/file", tar::EntryType::Regular),
    ] {
        let mut tar = archive();
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(kind);
        header.set_mode(0o644);
        header.set_size(0);
        if !kind.is_file() {
            header.set_link_name("../../outside").unwrap();
        }
        tar.append_data(&mut header, name, std::io::empty())
            .unwrap();
        let bytes = tar.into_inner().unwrap().finish().unwrap();
        let dir = tempfile::tempdir().unwrap();
        assert!(unpack(&bytes, dir.path()).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}

// Simulate the public, ad-hoc-signed archive from a verified test copy.
fn next_archive(bundle: &Path, current: &str, next: &str) -> Vec<u8> {
    let tmp = tempfile::tempdir().unwrap();
    let app = tmp.path().join("Opus.app");
    copy_app(bundle, &app);
    let mut info = bundle_info(&app, current).unwrap();
    info.remove(MARKER);
    for key in ["CFBundleShortVersionString", "CFBundleVersion"] {
        info.insert(key.into(), next.into());
    }
    plist::to_file_xml(app.join(INFO), &info).unwrap();
    codesign(&app, &["--force", "--sign", "-"], INVALID).unwrap();
    let mut tar = archive();
    tar.follow_symlinks(false);
    tar.append_dir_all("Opus.app", app).unwrap();
    tar.into_inner().unwrap().finish().unwrap()
}

fn copy_app(from: &Path, to: &Path) {
    assert!(Command::new("/usr/bin/ditto")
        .arg(from)
        .arg(to)
        .status()
        .unwrap()
        .success());
}

fn requirement(bundle: &Path) -> Vec<u8> {
    let output = Command::new("/usr/bin/codesign")
        .args(["-d", "-r-"])
        .arg(bundle)
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(!output.stdout.is_empty());
    output.stdout
}

#[test]
#[ignore = "requires npm run build:mac:local and access to the personal signing key"]
fn personal_updates_keep_the_same_identity_across_two_replacements() {
    let tmp = tempfile::tempdir().unwrap();
    let bundle = tmp.path().join("Opus.app");
    copy_app(
        Path::new("target/local-macos/release/bundle/macos/Opus.app"),
        &bundle,
    );
    let mut current = env!("CARGO_PKG_VERSION").to_owned();
    let info = bundle_info(&bundle, &current).unwrap();
    let identity = signing_identity(&info).unwrap().unwrap();
    verify_local(&bundle, identity).unwrap();
    let original = requirement(&bundle);
    for _ in 0..2 {
        let mut version = Version::parse(&current).unwrap();
        version.patch += 1;
        let next = version.to_string();
        let bytes = next_archive(&bundle, &current, &next);

        // Copying the marker to a differently signed app cannot authorize it.
        let other = tempfile::tempdir().unwrap();
        let untrusted = other.path().join("Opus.app");
        copy_app(&bundle, &untrusted);
        codesign(&untrusted, &["--force", "--sign", "-"], INVALID).unwrap();
        assert_eq!(
            install_verified(&untrusted, &current, &next, identity, &bytes),
            Err(SIGNING)
        );
        bundle_info(&untrusted, &current).unwrap();

        // A version mismatch must never replace the installed copy.
        assert!(install_verified(&bundle, &current, &current, identity, &bytes).is_err());
        verify_local(&bundle, identity).unwrap();
        bundle_info(&bundle, &current).unwrap();

        install_verified(&bundle, &current, &next, identity, &bytes).unwrap();
        let updated = bundle_info(&bundle, &next).unwrap();
        assert_eq!(signing_identity(&updated), Ok(Some(identity)));
        verify_local(&bundle, identity).unwrap();
        assert_eq!(requirement(&bundle), original);
        assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
        current = next;
    }
}
