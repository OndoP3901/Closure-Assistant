use std::{
    fs::{self, File},
    io::{self, Cursor, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use ring::digest::{digest, SHA256};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::settings::{read_json, write_json, Runtime};

#[cfg(test)]
#[path = "update_tests.rs"]
mod tests;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REPO: &str = "OndoP3901/Closure-Assistant";
const EXE: &str = "closure-companion-tauri.exe";
const NOTICE: &str = "THIRD-PARTY-NOTICES.md";
const MAX_ZIP: u64 = 128 * 1024 * 1024;
pub const RESTART: i32 = 73;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    body: Option<String>,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    digest: Option<String>,
}

#[derive(Clone, Serialize)]
struct Package {
    version: String,
    notes: String,
    size: u64,
    // The UI may confirm a version but cannot supply its digest, URL or file paths.
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    hash: String,
}

fn select(release: Release, current: &str) -> Result<Option<Package>, String> {
    if release.draft || release.prerelease {
        return Ok(None);
    }
    let tag = release.tag_name;
    let version = tag
        .strip_prefix('v')
        .and_then(|v| Version::parse(v).ok())
        .ok_or("发行版本号格式不正确。")?;
    if !version.pre.is_empty()
        || !version.build.is_empty()
        || version <= Version::parse(current).unwrap()
    {
        return Ok(None);
    }
    let name = format!("Closure-Assistant-{tag}-win-x64.zip");
    let asset = release
        .assets
        .into_iter()
        .find(|a| a.name == name)
        .ok_or("新版尚未提供 Windows x64 完整包。")?;
    if !(1..=MAX_ZIP).contains(&asset.size) {
        return Err("更新包大小异常。".into());
    }
    let hash = asset
        .digest
        .as_deref()
        .and_then(|v| v.strip_prefix("sha256:"))
        .filter(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("GitHub 未提供有效的 SHA-256，已停止更新。")?;
    Ok(Some(Package {
        version: version.to_string(),
        size: asset.size,
        notes: release
            .body
            .unwrap_or_default()
            .chars()
            .take(3000)
            .collect(),
        url: format!("https://github.com/{REPO}/releases/download/{tag}/{name}"),
        hash: hash.to_ascii_lowercase(),
    }))
}

fn fetch(url: &str, limit: u64, seconds: u64) -> Result<Vec<u8>, String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(4)
        .timeout_global(Some(Duration::from_secs(seconds)))
        .user_agent(format!("Closure-Assistant/{VERSION}"))
        .build()
        .into();
    let mut response = agent.get(url).call().map_err(|e| match e {
        ureq::Error::StatusCode(403 | 429) => "GitHub 暂时限制访问，请稍后重试。",
        ureq::Error::StatusCode(404) => "未找到正式版或对应的更新包。",
        _ => "无法连接 GitHub，请检查网络后重试。",
    })?;
    if response.status() != 200 {
        return Err("GitHub 返回了意外的状态码。".into());
    }
    response
        .body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|_| "下载中断或内容过大，请重试。".into())
}

fn latest() -> Result<Option<Package>, String> {
    let url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let bytes = fetch(&url, 1024 * 1024, 15)?;
    let release = serde_json::from_slice(&bytes).map_err(|_| "GitHub 版本信息格式不正确。")?;
    select(release, VERSION)
}

fn unpack(package: &Package, bytes: &[u8], dir: &Path) -> Result<(), String> {
    let hash = digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    if bytes.len() as u64 != package.size || hash != package.hash {
        return Err("更新包大小或 SHA-256 校验失败，已取消安装。".into());
    }
    let bad = "更新包结构或内容异常。";
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| bad)?;
    // Only read the two fixed root entries. Never use archive paths as output paths.
    for (name, max) in [(EXE, 192 * 1024 * 1024), (NOTICE, 8 * 1024 * 1024)] {
        let input = archive.by_name(name).map_err(|_| bad)?;
        let size = input.size();
        if !input.is_file() || size == 0 || size > max {
            return Err(bad.into());
        }
        let mut out = File::create_new(dir.join(name)).map_err(|_| "无法写入更新目录。")?;
        if io::copy(&mut input.take(size + 1), &mut out).map_err(|_| bad)? != size {
            return Err(bad.into());
        }
        out.sync_all().map_err(|_| "更新文件未完整写入。")?;
    }
    let mut magic = [0; 2];
    File::open(dir.join(EXE))
        .and_then(|mut file| file.read_exact(&mut magic))
        .map_err(|_| bad)?;
    if magic != *b"MZ" {
        return Err(bad.into());
    }
    Ok(())
}

fn backup_dir(exe: &Path, pid: u32) -> PathBuf {
    exe.with_file_name(format!("Closure-backup-{pid}"))
}

pub fn has_backup(exe: &Path, pid: u32) -> bool {
    backup_dir(exe, pid).join(EXE).is_file()
}

pub fn rollback(exe: &Path, pid: u32) -> io::Result<()> {
    let backup = backup_dir(exe, pid);
    let notice = exe.with_file_name(NOTICE);
    // Windows can keep the failed child image mapped briefly after it exits.
    for attempt in 0.. {
        match fs::rename(backup.join(EXE), exe) {
            Ok(()) => break,
            Err(error) if attempt < 10 && matches!(error.raw_os_error(), Some(5 | 32)) => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error),
        }
    }
    if backup.join(NOTICE).is_file() {
        fs::rename(backup.join(NOTICE), notice)?;
    }
    let _ = fs::remove_dir(backup);
    Ok(())
}

fn replace(exe: &Path, staged: &Path, pid: u32) -> Result<(), String> {
    let backup = backup_dir(exe, pid);
    let notice = exe.with_file_name(NOTICE);
    let denied = "无法替换文件，请检查安装目录写入权限或文件占用情况。";
    fs::create_dir(&backup).map_err(|_| denied)?;
    if fs::rename(exe, backup.join(EXE)).is_err() {
        let _ = fs::remove_dir(&backup);
        return Err(denied.into());
    }
    let swap = || -> io::Result<()> {
        if notice.try_exists()? {
            if !notice.is_file() {
                return Err(io::Error::other("invalid notices file"));
            }
            fs::rename(&notice, backup.join(NOTICE))?;
        }
        fs::rename(staged.join(EXE), exe)?;
        fs::rename(staged.join(NOTICE), &notice)
    };
    if swap().is_err() {
        rollback(exe, pid)
            .map_err(|_| format!("恢复失败，请从 {} 恢复原版。", backup.display()))?;
        return Err(denied.into());
    }
    Ok(())
}

fn install(package: Package) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|_| "无法定位桌宠程序。")?;
    let parent = exe.parent().ok_or("无法定位安装目录。")?;
    let staging = tempfile::Builder::new()
        .prefix(".closure-update-")
        .tempdir_in(parent)
        .map_err(|_| "安装目录不可写，请把桌宠移至可写目录。")?;
    let bytes = fetch(&package.url, package.size + 1, 180)?;
    unpack(&package, &bytes, staging.path())?;
    replace(&exe, staging.path(), std::process::id())
}

#[derive(Default)]
pub struct Updates(Mutex<Progress>);

#[derive(Default, Serialize)]
struct Progress {
    package: Option<Package>,
    checking: bool,
    installing: bool,
    message: String,
    #[serde(skip)]
    last_day: Option<u32>,
}

fn local_day() -> u32 {
    use windows_sys::Win32::{Foundation::SYSTEMTIME, System::SystemInformation::GetLocalTime};
    let mut time = SYSTEMTIME::default();
    unsafe { GetLocalTime(&mut time) };
    u32::from(time.wYear) * 10000 + u32::from(time.wMonth) * 100 + u32::from(time.wDay)
}

impl Progress {
    fn begin_check(&mut self, profile: &Path, today: u32, automatic: bool, enabled: bool) -> bool {
        if self.checking || self.installing || (automatic && !enabled) {
            return false;
        }
        let path = profile.join("last-update-check.json");
        let last = self.last_day.or_else(|| read_json::<u32>(&path, 64).ok());
        if automatic && last == Some(today) {
            self.last_day = last;
            return false;
        }
        // Count attempts, including offline checks. Manual retries are always allowed.
        if last != Some(today) && write_json(&path, &today).is_err() {
            eprintln!("无法保存更新检查日期，本次运行仍按天检查。");
        }
        self.last_day = Some(today);
        self.checking = true;
        true
    }
}

#[tauri::command]
pub fn update_status(updates: State<'_, Updates>) -> serde_json::Value {
    let state = updates.0.lock().unwrap();
    serde_json::json!({"current":VERSION,"state":&*state})
}

#[tauri::command]
pub async fn check_update(app: AppHandle, automatic: bool) -> Result<Option<String>, String> {
    let updates = app.state::<Updates>();
    let runtime = app.state::<Runtime>();
    if !updates.0.lock().unwrap().begin_check(
        &app.state::<crate::Options>().profile,
        local_day(),
        automatic,
        runtime.get().auto_update,
    ) {
        return Ok(None);
    }
    let result = if runtime.test {
        Ok(None)
    } else {
        tauri::async_runtime::spawn_blocking(latest)
            .await
            .unwrap_or_else(|_| Err("检查更新失败。".into()))
    };
    let mut state = updates.0.lock().unwrap();
    state.checking = false;
    match result {
        Ok(package) => {
            let version = package.as_ref().map(|p| p.version.clone());
            state.message = if package.is_some() {
                String::new()
            } else {
                "已是最新版本".into()
            };
            state.package = package;
            Ok(version)
        }
        Err(error) => {
            state.package = None;
            state.message = error.clone();
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if app.state::<Runtime>().test {
        return Err("测试模式禁止安装更新。".into());
    }
    let updates = app.state::<Updates>();
    let package = {
        let mut state = updates.0.lock().unwrap();
        if state.checking || state.installing {
            return Err("正在处理更新，请稍候。".into());
        }
        let package = state
            .package
            .as_ref()
            .filter(|p| p.version == version)
            .cloned()
            .ok_or("版本信息已改变，请重新检查。")?;
        state.installing = true;
        state.message.clear();
        package
    };
    let result = tauri::async_runtime::spawn_blocking(move || install(package))
        .await
        .unwrap_or_else(|_| Err("安装更新失败。".into()));
    if let Err(error) = result {
        let mut state = updates.0.lock().unwrap();
        state.installing = false;
        state.message = error.clone();
        return Err(error);
    }
    app.exit(RESTART);
    Ok(())
}
