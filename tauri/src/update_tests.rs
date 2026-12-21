use super::*;
use std::io::Write;

#[test]
fn automatic_checks_follow_local_calendar_days_across_restarts() {
    let dir = tempfile::tempdir().unwrap();
    let mut state = Progress::default();
    assert!(!state.begin_check(dir.path(), 20261231, true, false));
    assert!(state.begin_check(dir.path(), 20261231, true, true));
    assert!(!state.begin_check(dir.path(), 20261231, false, true));
    state.checking = false;
    assert!(!state.begin_check(dir.path(), 20261231, true, true));
    let mut restarted = Progress::default();
    assert!(!restarted.begin_check(dir.path(), 20261231, true, true));
    assert!(restarted.begin_check(dir.path(), 20270101, true, true));
    restarted.checking = false;
    assert!(restarted.begin_check(dir.path(), 20270101, false, false));
    restarted.checking = false;
    assert!(restarted.begin_check(dir.path(), 20270102, false, true));
    assert!(!Progress::default().begin_check(dir.path(), 20270102, true, true));
}

fn release(tag: &str) -> Release {
    Release {
        tag_name: tag.to_owned(),
        draft: false,
        prerelease: false,
        body: Some("新版说明".into()),
        assets: vec![Asset {
            name: format!("Closure-Assistant-{tag}-win-x64.zip"),
            size: 100,
            digest: Some(format!("sha256:{}", "a".repeat(64))),
        }],
    }
}

#[test]
fn selects_only_newer_stable_official_packages() {
    for tag in ["v1.2.0", "v1.1.9", "v1.3.0-beta.1", "v2.0.0+build"] {
        assert!(select(release(tag), "1.2.0").unwrap().is_none());
    }
    let mut draft = release("v1.3.0");
    draft.draft = true;
    assert!(select(draft, "1.2.0").unwrap().is_none());
    assert!(select(release("v2.0/../a"), "1.2.0").is_err());
    let pkg = select(release("v1.10.0"), "1.9.9").unwrap().unwrap();
    assert_eq!(pkg.version, "1.10.0");
    assert_eq!(pkg.url, "https://github.com/OndoP3901/Closure-Assistant/releases/download/v1.10.0/Closure-Assistant-v1.10.0-win-x64.zip");
    let mut bad = release("v2.0.0");
    bad.assets[0].digest = None;
    assert!(select(bad, "1.2.0").is_err());
    let mut other = release("v2.0.0");
    other.assets[0].name = "other.zip".into();
    assert!(select(other, "1.2.0").is_err());
}

#[test]
fn verifies_before_writing_and_ignores_non_release_files() {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in [
        (EXE, "MZ-test"),
        (NOTICE, "notices"),
        ("../escape.txt", "bad"),
        ("profile.json", "bad"),
    ] {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    let bytes = zip.finish().unwrap().into_inner();
    let mut pkg = select(release("v2.0.0"), "1.2.0").unwrap().unwrap();
    pkg.size = bytes.len() as u64;
    let temp = tempfile::tempdir().unwrap();
    let stage = tempfile::tempdir_in(temp.path()).unwrap();
    assert!(unpack(&pkg, &bytes, stage.path()).is_err());
    assert_eq!(stage.path().read_dir().unwrap().count(), 0);
    pkg.hash = digest(&SHA256, &bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    unpack(&pkg, &bytes, stage.path()).unwrap();
    assert!(!temp.path().join("escape.txt").exists());
    assert_eq!(stage.path().read_dir().unwrap().count(), 2);
    let exe = temp.path().join("含空格 桌宠.exe");
    let notice = temp.path().join(NOTICE);
    fs::write(&exe, "previous").unwrap();
    fs::write(&notice, "old notices").unwrap();
    replace(&exe, stage.path(), 123).unwrap();
    assert_eq!(fs::read(&exe).unwrap(), b"MZ-test");
    assert_eq!(fs::read(&notice).unwrap(), b"notices");
    rollback(&exe, 123).unwrap();
    assert_eq!(fs::read(&exe).unwrap(), b"previous");
    assert_eq!(fs::read(&notice).unwrap(), b"old notices");
    // Simulate an I/O failure after only the new executable was moved.
    fs::write(stage.path().join(EXE), b"broken").unwrap();
    assert!(replace(&exe, stage.path(), 123).is_err());
    assert_eq!(fs::read(&exe).unwrap(), b"previous");
    assert_eq!(fs::read(&notice).unwrap(), b"old notices");
}

#[test]
fn worker_restart_and_rollback() {
    // The child is a copy of this test runner in its own temporary installation.
    let this = std::env::current_exe().unwrap();
    if this.file_name().unwrap() == "update-probe.exe" {
        let dir = this.parent().unwrap();
        let stage = dir.join("staged");
        if stage.join(EXE).is_file() {
            replace(&this, &stage, std::process::id()).unwrap();
            std::process::exit(RESTART);
        }
        if fs::read(dir.join(NOTICE)).unwrap() == b"new" && std::env::var_os("FAIL_PROBE").is_some()
        {
            std::process::exit(1);
        }
        return;
    }
    for fail in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let exe = dir.join("update-probe.exe");
        let stage = dir.join("staged");
        fs::create_dir(&stage).unwrap();
        fs::copy(&this, &exe).unwrap();
        fs::copy(&this, stage.join(EXE)).unwrap();
        fs::write(dir.join(NOTICE), "old").unwrap();
        fs::write(stage.join(NOTICE), "new").unwrap();
        let mut worker = crate::windows::command(&exe);
        worker
            .args(["--exact", "update::tests::worker_restart_and_rollback"])
            .stdout(std::process::Stdio::null())
            .env_remove("FAIL_PROBE");
        if fail {
            worker.env("FAIL_PROBE", "1");
        }
        let mut rolled_back = false;
        let status = crate::windows::run_worker(&exe, &mut worker, |_| rolled_back = true).unwrap();
        assert!(status.success());
        assert!(!stage.join(EXE).exists());
        assert_eq!(rolled_back, fail);
        assert_eq!(
            fs::read(dir.join(NOTICE)).unwrap(),
            if fail { b"old" } else { b"new" }
        );
    }
}

#[test]
#[ignore = "requires GitHub access; verifies the pinned public release without starting it"]
fn published_zip() {
    let _ = latest().unwrap();
    let url = format!("https://api.github.com/repos/{REPO}/releases/tags/v1.2.0");
    let release: Release = serde_json::from_slice(&fetch(&url, 1024 * 1024, 20).unwrap()).unwrap();
    let asset = release
        .assets
        .iter()
        .find(|v| v.name == "Closure-Codex-v1.2.0-win-x64.zip")
        .unwrap();
    let package = Package {
        version: "1.2.0".into(),
        notes: String::new(),
        url: format!(
            "https://github.com/{REPO}/releases/download/v1.2.0/{}",
            asset.name
        ),
        hash: asset
            .digest
            .as_deref()
            .unwrap()
            .strip_prefix("sha256:")
            .unwrap()
            .to_owned(),
        size: asset.size,
    };
    let dir = tempfile::tempdir().unwrap();
    let bytes = fetch(&package.url, package.size + 1, 180).unwrap();
    unpack(&package, &bytes, dir.path()).unwrap();
    assert_eq!(
        package.hash,
        "9cc6c1f04c95626229f43f221ef8698988f712d93ba7a48753653e53cd3059ac"
    );
}
