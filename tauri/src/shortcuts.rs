use std::{
    collections::HashMap,
    path::Path,
    ptr::null_mut,
    sync::{mpsc, Arc, Mutex},
    thread,
};

use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::sync::oneshot;
use windows_sys::Win32::{
    System::Threading::GetCurrentThreadId,
    UI::{
        Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
            MOD_WIN,
        },
        WindowsAndMessaging::{
            GetForegroundWindow, GetMessageW, PeekMessageW, PostThreadMessageW,
            SetForegroundWindow, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY, WM_QUIT,
        },
    },
};

use crate::settings::{read_json, write_json};

const ACTIONS: [&str; 4] = ["visibility", "mute", "quota", "settings"];
const LABELS: [&str; 4] = ["显示/隐藏", "一键静音", "Agent 监控", "设置面板"];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Config {
    enabled: bool,
    bindings: [Option<String>; 4],
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: true,
            bindings: ["A", "S", "Z", "X"].map(|key| Some(format!("Ctrl+Alt+Shift+{key}"))),
        }
    }
}

// Pack modifiers and virtual key into a stable application hotkey ID (< 0xC000).
fn key_id(chord: &str) -> Option<i32> {
    let mut parts = chord.split('+');
    let key = parts.next_back()?;
    let vk = match key.as_bytes() {
        [c @ (b'A'..=b'Z' | b'0'..=b'9')] => u32::from(*c),
        _ => {
            let n = key.strip_prefix('F')?.parse::<u32>().ok()?;
            if !(1..=24).contains(&n) || n == 12 || key != format!("F{n}") {
                return None;
            }
            0x70 + n - 1
        }
    };
    let mut modifiers = 0;
    for part in parts {
        let flag = match part {
            "Ctrl" => MOD_CONTROL,
            "Alt" => MOD_ALT,
            "Shift" => MOD_SHIFT,
            "Win" => MOD_WIN,
            _ => return None,
        };
        if modifiers & flag != 0 {
            return None;
        }
        modifiers |= flag;
    }
    // Do not intercept ordinary typing, including Shift+letter.
    if modifiers == 0 || (modifiers == MOD_SHIFT && vk < 0x70) {
        return None;
    }
    Some(((modifiers << 8) | vk) as i32)
}

type Bindings = HashMap<i32, usize>;

fn bindings(config: &Config) -> Result<Bindings, String> {
    let mut result = Bindings::new();
    for (index, chord) in config.bindings.iter().enumerate() {
        let Some(chord) = chord else { continue };
        let id = key_id(chord).ok_or_else(|| format!("{}的按键组合无效。", LABELS[index]))?;
        if let Some(other) = result.insert(id, index) {
            return Err(format!(
                "{}与{}的快捷键重复。",
                LABELS[other], LABELS[index]
            ));
        }
    }
    if !config.enabled {
        result.clear();
    }
    Ok(result)
}

fn register(id: i32) -> bool {
    let id = id as u32;
    unsafe { RegisterHotKey(null_mut(), id as i32, (id >> 8) | MOD_NOREPEAT, id & 255) != 0 }
}

fn release(ids: impl Iterator<Item = i32>) {
    for id in ids {
        unsafe {
            UnregisterHotKey(null_mut(), id);
        }
    }
}

fn conflict(config: &Config, index: usize) -> String {
    format!(
        "{}的 {} 已被占用或系统不支持，请更换组合。",
        LABELS[index],
        config.bindings[index].as_deref().unwrap_or_default()
    )
}

// Keep existing registrations until both Windows and the settings file accept the change.
// Reusing IDs also lets users swap two actions without releasing either combination.
fn apply(path: &Path, config: &Config, active: &mut Bindings, test: bool) -> Result<(), String> {
    let next = bindings(config)?;
    let mut added = Vec::new();
    if !test {
        for (&id, &index) in &next {
            if !active.contains_key(&id) {
                if !register(id) {
                    release(added.into_iter());
                    return Err(conflict(config, index));
                }
                added.push(id);
            }
        }
    }
    if write_json(path, config).is_err() {
        release(added.into_iter());
        return Err("快捷键保存失败，已保留原设置。".into());
    }
    if !test {
        release(active.keys().filter(|key| !next.contains_key(key)).copied());
    }
    *active = next;
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct Status {
    config: Config,
    defaults: Config,
    warning: String,
}

#[derive(Clone, Default)]
pub struct Events(Arc<Mutex<Option<Channel<serde_json::Value>>>>);

impl Events {
    pub fn send(&self, action: &str, chord: Option<&str>) {
        if let Some(channel) = self.0.lock().unwrap().clone() {
            let _ = channel.send(serde_json::json!({"action":action, "chord":chord}));
        }
    }
}

type Request = (Config, oneshot::Sender<Result<(), String>>);

pub struct Shortcuts {
    previous_focus: Mutex<Option<isize>>,
    thread_id: u32,
    requests: mpsc::Sender<Request>,
    status: Arc<Mutex<Status>>,
    pub events: Events,
}

impl Shortcuts {
    pub fn recording(&self) -> bool {
        self.previous_focus.lock().unwrap().is_some()
    }

    pub fn start(directory: &Path, test: bool) -> Self {
        let path = directory.join("shortcuts.json");
        let mut warning = String::new();
        let config = match read_json::<Config>(&path, 8192) {
            Ok(value) if bindings(&value).is_ok() => value,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Config::default(),
            _ => {
                warning = "快捷键配置无法读取，已恢复默认组合。".into();
                Config::default()
            }
        };
        let status = Arc::new(Mutex::new(Status {
            config: config.clone(),
            defaults: Config::default(),
            warning,
        }));
        let shared = status.clone();
        let events = Events::default();
        let notify = events.clone();
        let (requests, receiver) = mpsc::channel::<Request>();
        let (ready, started) = mpsc::channel();
        // RegisterHotKey(NULL, ...) posts WM_HOTKEY to the registering thread only.
        thread::spawn(move || {
            let mut msg = MSG::default();
            unsafe {
                PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
            }
            let mut active = bindings(&config).unwrap();
            active.retain(|&id, index| {
                if test || register(id) {
                    return true;
                }
                shared
                    .lock()
                    .unwrap()
                    .warning
                    .push_str(&conflict(&config, *index));
                false
            });
            let _ = ready.send(unsafe { GetCurrentThreadId() });
            while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 {
                match msg.message {
                    WM_HOTKEY => {
                        if let Some(&index) = active.get(&(msg.wParam as i32)) {
                            let chord = shared.lock().unwrap().config.bindings[index].clone();
                            notify.send(ACTIONS[index], chord.as_deref());
                        }
                    }
                    WM_APP => {
                        while let Ok((config, reply)) = receiver.try_recv() {
                            if reply.is_closed() {
                                continue;
                            }
                            let result = apply(&path, &config, &mut active, test);
                            if result.is_ok() {
                                let mut status = shared.lock().unwrap();
                                status.config = config;
                                status.warning.clear();
                            }
                            let _ = reply.send(result);
                        }
                    }
                    _ => {}
                }
            }
            if !test {
                release(active.keys().copied());
            }
        });
        Self {
            previous_focus: Mutex::default(),
            thread_id: started.recv().unwrap(),
            requests,
            status,
            events,
        }
    }
}

impl Drop for Shortcuts {
    fn drop(&mut self) {
        unsafe {
            PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0);
        }
    }
}

#[tauri::command]
pub fn smoke_shortcut(
    keys: State<'_, Shortcuts>,
    options: State<'_, crate::Options>,
    chord: String,
) -> Result<(), String> {
    if !options.smoke {
        return Err("Shortcut simulation requires smoke mode.".into());
    }
    let id = key_id(&chord).ok_or("Invalid smoke shortcut")?;
    if unsafe { PostThreadMessageW(keys.thread_id, WM_HOTKEY, id as usize, 0) } == 0 {
        return Err("Could not post simulated shortcut.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn subscribe_shortcuts(
    keys: State<'_, Shortcuts>,
    channel: Channel<serde_json::Value>,
) -> Status {
    *keys.events.0.lock().unwrap() = Some(channel);
    keys.status.lock().unwrap().clone()
}

#[tauri::command]
pub async fn save_shortcuts(keys: State<'_, Shortcuts>, config: Config) -> Result<(), String> {
    let (send, reply) = oneshot::channel();
    let error = "快捷键服务不可用，请重启桌宠。";
    keys.requests.send((config, send)).map_err(|_| error)?;
    if unsafe { PostThreadMessageW(keys.thread_id, WM_APP, 0, 0) } == 0 {
        return Err(error.into());
    }
    reply.await.map_err(|_| error)?
}

#[tauri::command]
pub fn record_shortcut(
    window: WebviewWindow,
    enabled: bool,
    options: State<'_, crate::Options>,
    keys: State<'_, Shortcuts>,
) -> Result<(), String> {
    if options.smoke {
        return Ok(());
    }
    if enabled {
        let previous = unsafe { GetForegroundWindow() } as isize;
        *keys.previous_focus.lock().unwrap() = Some(previous);
        let result = window
            .set_focusable(true)
            .and_then(|_| window.set_focus())
            .and_then(|_| window.as_ref().set_focus());
        if result.is_ok() {
            return Ok(());
        }
    }
    // Return focus only if the user has not already switched to another app.
    let previous = keys.previous_focus.lock().unwrap().take();
    if let (Some(previous), Ok(hwnd)) = (previous, window.hwnd()) {
        unsafe {
            if previous != 0 && GetForegroundWindow() == hwnd.0 {
                SetForegroundWindow(previous as _);
            }
        }
    }
    window.set_focusable(false).map_err(|e| e.to_string())?;
    if enabled {
        Err("无法接收按键，请重新点击录入。".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_and_disable() {
        let mut config = Config::default();
        let active = bindings(&config).unwrap();
        assert_eq!(active.len(), 4);
        for (index, key) in ["A", "S", "Z", "X"].iter().enumerate() {
            let id = key_id(&format!("Ctrl+Alt+Shift+{key}")).unwrap();
            assert_eq!(active[&id], index);
        }
        for chord in [
            "A",
            "Shift+A",
            "Alt+F12",
            "Ctrl+Ctrl+C",
            "Ctrl+F25",
            "Ctrl+Enter",
        ] {
            assert!(key_id(chord).is_none(), "{chord}");
        }
        config.bindings[0] = Some("Shift+Alt+Ctrl+S".into());
        assert!(bindings(&config).unwrap_err().contains("重复"));
        config.bindings[0] = None;
        assert_eq!(bindings(&config).unwrap().len(), 3);
        config.enabled = false;
        assert!(bindings(&config).unwrap().is_empty());
    }

    #[test]
    fn failed_write_keeps_original_mapping() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::default();
        let mut active = bindings(&config).unwrap();
        let before = active.clone();
        config.bindings.swap(0, 1);
        assert!(apply(dir.path(), &config, &mut active, true).is_err());
        assert_eq!(active, before);
        let path = dir.path().join("shortcuts.json");
        apply(&path, &config, &mut active, true).unwrap();
        assert_eq!(read_json::<Config>(&path, 8192).unwrap(), config);
        assert_eq!(active[&key_id("Ctrl+Alt+Shift+A").unwrap()], 1);
    }

    #[test]
    fn native_registration_dispatch_conflict_and_release() {
        use std::time::Duration;
        use tauri::ipc::InvokeResponseBody;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shortcuts.json");
        let mut config = Config {
            enabled: true,
            bindings: [None, None, Some("Ctrl+Alt+Shift+F23".into()), None],
        };
        write_json(&path, &config).unwrap();
        let keys = Shortcuts::start(dir.path(), false);
        let id = key_id("Ctrl+Alt+Shift+F23").unwrap();
        assert!(keys.status.lock().unwrap().warning.is_empty());
        assert!(!register(id));
        let (send, recv) = mpsc::channel();
        *keys.events.0.lock().unwrap() = Some(Channel::new(move |message| {
            if let InvokeResponseBody::Json(value) = message {
                send.send(serde_json::from_str::<serde_json::Value>(&value).unwrap())
                    .unwrap();
            }
            Ok(())
        }));
        let save = |config| {
            let (tx, rx) = oneshot::channel();
            keys.requests.send((config, tx)).unwrap();
            assert_ne!(
                unsafe { PostThreadMessageW(keys.thread_id, WM_APP, 0, 0) },
                0
            );
            rx.blocking_recv().unwrap()
        };
        let occupied = key_id("Ctrl+Alt+Shift+F24").unwrap();
        assert!(register(occupied));
        let mut conflict = config.clone();
        conflict.bindings[2] = Some("Ctrl+Alt+Shift+F24".into());
        assert!(save(conflict).unwrap_err().contains("占用"));
        release(std::iter::once(occupied));
        assert_eq!(read_json::<Config>(&path, 8192).unwrap(), config);
        assert_ne!(
            unsafe { PostThreadMessageW(keys.thread_id, WM_HOTKEY, id as usize, 0) },
            0
        );
        let event = recv.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(event["action"], "quota");
        assert_eq!(event["chord"], "Ctrl+Alt+Shift+F23");
        config.enabled = false;
        save(config).unwrap();
        assert!(register(id));
        release(std::iter::once(id));
    }
}
