use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use serde_json::{json, Value};

use crate::{
    linked::{failure, now, Conversation, Host},
    settings::read_json,
    windows, workbuddy,
};

const OBSERVER: &str = include_str!("../../shared/companion/codex-renderer.js");
const THREAD_RETENTION_MS: u64 = 30 * 60_000;

#[derive(Default)]
pub struct Codex {
    connection: Option<(u16, String, workbuddy::Debugger)>,
    instance: String,
    sequence: u64,
    threads: HashMap<String, Thread>,
    local_quota: LocalQuota,
    titles: SessionTitles,
}

// Newer clients may reject thread/list, or attach after a thread was named.
// Read only the local title index, never rollouts, previews or message bodies.
#[derive(Default)]
struct SessionTitles {
    stamp: Option<(PathBuf, u64, std::time::SystemTime)>,
    entries: HashMap<String, String>,
}

impl SessionTitles {
    fn fill(&mut self, home: &Path, rows: &mut [Value]) {
        let needs_title = |row: &Value| row["title"].as_str().is_none_or(|s| s.trim().is_empty());
        if !rows.iter().any(needs_title) {
            return;
        }
        let path = home.join("session_index.jsonl");
        if self.stamp.as_ref().is_some_and(|(old, _, _)| old != &path) {
            *self = Self::default();
        }
        // Cache only the tracked IDs, including misses until the index changes.
        let missing = rows
            .iter()
            .filter(|row| needs_title(row))
            .filter_map(|row| row["id"].as_str())
            .collect::<HashSet<_>>();
        self.entries.retain(|id, _| missing.contains(id.as_str()));
        let _ = self.refresh(&path, &missing);
        for row in rows.iter_mut().filter(|row| needs_title(row)) {
            if let Some(title) = row["id"].as_str().and_then(|id| self.entries.get(id)) {
                row["title"] = json!(title);
            }
        }
    }

    fn refresh(&mut self, path: &Path, ids: &HashSet<&str>) -> std::io::Result<()> {
        const MAX_BYTES: u64 = 8 * 1024 * 1024;
        let meta = path.metadata()?;
        let stamp = (path.to_owned(), meta.len(), meta.modified()?);
        if self.stamp.as_ref() == Some(&stamp)
            && ids.iter().all(|id| self.entries.contains_key(*id))
        {
            return Ok(());
        }
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(meta.len().saturating_sub(MAX_BYTES)))?;
        let mut entries: HashMap<_, _> = ids
            .iter()
            .map(|id| (id.to_string(), String::new()))
            .collect();
        for line in BufReader::new(file.take(MAX_BYTES)).split(b'\n') {
            let Ok(entry) = serde_json::from_slice::<Value>(&line?) else {
                continue;
            };
            let (Some(id), Some(title)) = (entry["id"].as_str(), entry["thread_name"].as_str())
            else {
                continue;
            };
            if let Some(slot) = entries.get_mut(id) {
                *slot = title.trim().chars().take(100).collect();
            }
        }
        self.stamp = Some(stamp);
        self.entries = entries;
        Ok(())
    }
}

#[derive(Default)]
struct LocalQuota {
    generation: u64,
    pending: Option<mpsc::Receiver<Option<Value>>>,
    refresh_at: u64,
    value: Value,
}

impl LocalQuota {
    fn poll(&mut self, executable: &Path, home: &Path, generation: u64) -> &Value {
        if self.generation != generation {
            *self = Self {
                generation,
                ..Self::default()
            };
        }
        let at = now();
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Err(mpsc::TryRecvError::Empty) => return &self.value,
                result => {
                    self.pending = None;
                    self.value = result.ok().flatten().unwrap_or_default();
                    self.refresh_at = at + if self.value.is_null() { 15_000 } else { 60_000 };
                }
            }
        }
        if at >= self.refresh_at {
            let (tx, rx) = mpsc::channel();
            self.pending = Some(rx);
            let (exe, home) = (executable.to_owned(), home.to_owned());
            thread::spawn(move || {
                let _ = tx.send(read_local_quota(&exe, &home));
            });
        }
        &self.value
    }
}

// New Electron builds no longer accept mcp-request from the renderer.
// Use only the CLI shipped alongside the verified Store executable.
fn read_local_quota(executable: &Path, home: &Path) -> Option<Value> {
    let cli = executable.parent()?.join("resources/codex.exe");
    let mut child = Command::new(cli)
        .args(["app-server", "--listen", "stdio://"])
        .env("CODEX_HOME", home)
        .current_dir(home)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let output = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let result = request_limits(&mut input, BufReader::new(output.take(1024 * 1024)));
        drop(input);
        let _ = tx.send(result);
    });
    let result = rx.recv_timeout(Duration::from_secs(10)).ok().flatten();
    for _ in 0..10 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return result;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    result
}

fn request_limits(input: &mut impl Write, output: impl BufRead) -> Option<Value> {
    let init = json!({"id":1,"method":"initialize","params":{"clientInfo":{
        "name":"closure_companion","version":env!("CARGO_PKG_VERSION")
    }}});
    writeln!(input, "{init}").ok()?;
    let mut initialized = false;
    for line in output.lines() {
        let message: Value = serde_json::from_str(&line.ok()?).ok()?;
        if !initialized && message["id"] == 1 {
            message["result"].as_object()?;
            initialized = true;
            writeln!(input, "{}", json!({"method":"initialized"})).ok()?;
            writeln!(
                input,
                "{}",
                json!({"id":2,"method":"account/rateLimits/read",
                "params":{"excludeResetCreditDetails":true}})
            )
            .ok()?;
        } else if initialized && message["id"] == 2 {
            let result = &message["result"];
            let limits = result
                .pointer("/rateLimitsByLimitId/codex")
                .unwrap_or(&result["rateLimits"]);
            if !limits.is_object() || limits["limitId"].as_str().is_some_and(|id| id != "codex") {
                return None;
            }
            return Some(json!({"rateLimits":limits}));
        }
    }
    None
}

#[derive(Default)]
struct Thread {
    state: Conversation,
    turn: String,
    token_base: Option<u64>,
    hidden: bool,
    completed_tools: HashSet<String>,
}

pub fn session(local: &Path) -> Option<(u16, String, PathBuf, PathBuf)> {
    let value: Value = read_json(&local.join("ClosureCodexTheme/session.json"), 64 * 1024).ok()?;
    if value["running"] != true {
        return None;
    }
    let executable = PathBuf::from(value["executable"].as_str()?);
    let port = u16::try_from(value["port"].as_u64()?)
        .ok()
        .filter(|port| *port >= 1024)?;
    let browser = workbuddy::socket_url(&value["browser"], port, "/devtools/browser/")?;
    if !windows::codex_window(&executable) || !windows::owns_listener(port, &executable) {
        return None;
    }
    let directory = value["codexHome"]
        .as_str()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("CODEX_HOME").map(PathBuf::from))
        .or_else(|| std::env::home_dir().map(|path| path.join(".codex")))?;
    Some((port, browser.into(), executable, directory))
}

fn renderer(port: u16, browser: &str, executable: &Path) -> Option<workbuddy::Debugger> {
    if workbuddy::api(port, "version")?["webSocketDebuggerUrl"].as_str()? != browser {
        return None;
    }
    let pages = workbuddy::api(port, "list")?;
    let mut fallback = None;
    for page in pages.as_array()? {
        let Some(url) = page["url"]
            .as_str()
            .and_then(|value| url::Url::parse(value).ok())
        else {
            continue;
        };
        if page["type"] != "page"
            || url.scheme() != "app"
            || url.host_str() != Some("-")
            || url.path() != "/index.html"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
        {
            continue;
        }
        let Some(socket) =
            workbuddy::socket_url(&page["webSocketDebuggerUrl"], port, "/devtools/page/")
        else {
            continue;
        };
        let Some(mut debugger) = workbuddy::Debugger::connect(port, &socket, executable) else {
            continue;
        };
        if debugger.evaluate(OBSERVER) != Some(Value::Bool(true)) {
            continue;
        }
        if debugger.evaluate("document.hasFocus()") == Some(Value::Bool(true)) {
            return Some(debugger);
        }
        if fallback.is_none() {
            fallback = Some(debugger);
        }
    }
    fallback
}

impl Codex {
    pub fn stop(&mut self) {
        if let Some((_, _, mut debugger)) = self.connection.take() {
            let _ = debugger.evaluate("window.__closureCodexObserver?.dispose()");
        }
        *self = Self::default();
    }

    pub fn tick(&mut self, local: &Path) -> Host {
        let Some((snapshot, home)) = self.read(local) else {
            self.connection = None;
            return Host::default();
        };
        let mut host = self.update(&snapshot, now());
        if let Some(rows) = &mut host.conversations {
            self.titles.fill(&home, rows);
        }
        host
    }

    fn update(&mut self, snapshot: &Value, at: u64) -> Host {
        let Some(instance) = snapshot["instance"].as_str() else {
            return Host::default();
        };
        if self.instance != instance {
            self.threads.clear();
            self.sequence = 0;
            self.instance = instance.into();
        }
        if let Some(events) = snapshot["events"].as_array() {
            for event in events {
                if let Some(sequence) = event["sequence"]
                    .as_u64()
                    .filter(|seq| *seq > self.sequence)
                {
                    self.sequence = sequence;
                    self.apply(event, at);
                }
            }
        }
        self.threads.retain(|_, thread| {
            thread.state.active || at.saturating_sub(thread.state.at) < THREAD_RETENTION_MS
        });
        Host {
            instance: self.instance.clone(),
            connected: true,
            conversations: Some(
                self.threads
                    .iter()
                    .filter(|(_, thread)| !thread.hidden)
                    .map(|(id, thread)| thread.state.snapshot(id, at))
                    .collect(),
            ),
            account: parse_official_limits(&snapshot["quota"]),
        }
    }

    fn read(&mut self, local: &Path) -> Option<(Value, PathBuf)> {
        let (port, browser, executable, directory) = session(local)?;
        if self
            .connection
            .as_ref()
            .is_none_or(|(old, endpoint, _)| *old != port || endpoint != &browser)
        {
            // A transient socket failure does not reset the renderer event cursor.
            if self.connection.is_some() {
                self.stop();
            }
            let debugger = renderer(port, &browser, &executable)?;
            self.connection = Some((port, browser, debugger));
        }
        let (_, _, debugger) = self.connection.as_mut()?;
        let official = official_chat(&directory);
        // Keep the cursor in the same renderer generation, including after navigations.
        let instance = serde_json::to_string(&self.instance).ok()?;
        let script = format!(
            "window.__closureCodexObserver?.snapshot({instance}, {}, {official}) ?? false",
            self.sequence
        );
        let mut snapshot = debugger.evaluate(&script)?;
        if snapshot == false && debugger.evaluate(OBSERVER)? == true {
            snapshot = debugger.evaluate(&script)?;
        }
        if !official || snapshot["needsLocalQuota"] != true || snapshot["instance"] != self.instance
        {
            self.local_quota = LocalQuota::default();
        }
        if official && snapshot["needsLocalQuota"] == true {
            let generation = snapshot["accountGeneration"].as_u64()?;
            let quota = self.local_quota.poll(&executable, &directory, generation);
            if !quota.is_null() {
                snapshot["quota"] = quota.clone();
            }
        }
        snapshot.is_object().then_some((snapshot, directory))
    }

    fn apply(&mut self, event: &Value, timestamp: u64) {
        let Some(id) = event["thread"].as_str().filter(|id| valid_id(id)) else {
            return;
        };
        let Some(kind) = event["kind"].as_str() else {
            return;
        };
        if kind == "thread" && event["active"] != true && event["hidden"] != true
            || kind == "title" && !self.threads.contains_key(id)
        {
            return;
        }
        if !self.threads.contains_key(id) && self.threads.len() >= 250 {
            let Some(older) = self
                .threads
                .iter()
                .filter(|(_, thread)| {
                    !thread.state.active
                        || timestamp.saturating_sub(thread.state.at) >= THREAD_RETENTION_MS
                })
                .min_by_key(|(_, thread)| (thread.state.active, thread.state.at))
                .map(|(id, _)| id.clone())
            else {
                return;
            };
            self.threads.remove(&older);
        }
        let thread = self.threads.entry(id.into()).or_default();
        let at = event["at"].as_u64().unwrap_or(timestamp).min(timestamp);
        if !thread.hidden {
            if let Some(title) = event["title"].as_str() {
                thread.state.title = title.into();
            }
        }
        if kind == "title" {
            return;
        }
        if kind == "thread" {
            thread.state.at = thread.state.at.max(at);
            thread.hidden |= event["hidden"] == true;
            if thread.hidden {
                thread.state.active = false;
            } else if event["active"] == true && thread.turn.is_empty() && !thread.state.active {
                thread.state.begin(false);
            }
            return;
        }
        if thread.hidden {
            return;
        }
        thread.apply(kind, event, at);
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

impl Thread {
    fn apply(&mut self, kind: &str, event: &Value, at: u64) {
        let turn = event["turn"].as_str().filter(|turn| valid_id(turn));
        if kind == "start" {
            if let Some(turn) = turn.filter(|turn| *turn != self.turn) {
                self.state.at = self.state.at.max(at);
                self.turn = turn.into();
                self.token_base = self.state.total;
                self.completed_tools.clear();
                self.state.begin(true);
            }
            return;
        }
        if let Some(turn) = turn {
            if self.turn.is_empty() && (self.state.active || kind == "usage") {
                self.turn = turn.into();
            }
            if self.turn != turn {
                return;
            }
        }
        match kind {
            "usage" => {
                let Some(total) = event["total"].as_u64() else {
                    return;
                };
                if self.token_base.is_none_or(|base| base > total) {
                    self.token_base = event["last"]
                        .as_u64()
                        .and_then(|last| total.checked_sub(last));
                }
                self.state.total = Some(total);
                self.state.turn_tokens = self.token_base.and_then(|base| total.checked_sub(base));
            }
            "output" if self.state.active => {
                self.state.talk_until = at + 2200;
            }
            "progress" if self.state.active => {
                self.state.talk_until = 0;
            }
            "tool" if self.state.active => self.tool(event),
            "question" | "answer" => self.state.input(kind),
            "end" if self.state.active => {
                let (status, reason) = match event["status"].as_str() {
                    Some("completed") => ("completed", ""),
                    Some("failed") => {
                        let reason = failure(event, "任务执行失败，请查看软件内提示。");
                        self.state.failed(reason);
                        ("error", reason)
                    }
                    _ => ("interrupted", "本轮被中断"),
                };
                self.state.end(status, reason, true);
            }
            _ => return,
        }
        // A late event from a previous turn must not change the focused chat.
        self.state.at = self.state.at.max(at);
    }

    fn tool(&mut self, event: &Value) {
        let status = event["status"].as_str();
        if matches!(
            status,
            Some("declined" | "canceled" | "cancelled" | "interrupted")
        ) {
            return;
        }
        if let Some(id) = event["item"].as_str().filter(|id| valid_id(id)) {
            if self.completed_tools.len() >= 512 {
                self.completed_tools.clear();
            }
            if !self.completed_tools.insert(id.into()) {
                return;
            }
        }
        self.state.talk_until = 0;
        if !matches!(
            event["tool"].as_str(),
            Some("commandExecution" | "fileChange" | "mcpToolCall")
        ) {
            return;
        }
        let failed = status == Some("failed")
            || event["exitCode"].as_i64().is_some_and(|code| code != 0)
            || event["failed"] == true;
        if failed || status == Some("completed") {
            self.state.tool(failed);
        }
    }
}

fn official_chat(directory: &Path) -> bool {
    #[derive(Default, serde::Deserialize)]
    struct AccountConfig {
        chatgpt_base_url: Option<String>,
    }

    let mut text = String::new();
    let read = File::open(directory.join("config.toml"))
        .and_then(|file| file.take(1024 * 1024 + 1).read_to_string(&mut text));
    let config: AccountConfig = match read {
        Ok(size) if size <= 1024 * 1024 => match toml::from_str(&text) {
            Ok(config) => config,
            Err(_) => return false,
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => AccountConfig::default(),
        _ => return false,
    };
    config
        .chatgpt_base_url
        .or_else(|| std::env::var("CHATGPT_BASE_URL").ok())
        .or_else(|| {
            winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
                .open_subkey("Environment")
                .ok()?
                .get_value("CHATGPT_BASE_URL")
                .ok()
        })
        .is_none_or(|base| {
            url::Url::parse(&base).is_ok_and(|url| {
                url.origin().ascii_serialization() == "https://chatgpt.com"
                    && url.username().is_empty()
                    && url.password().is_none()
            })
        })
}

fn collect_limits(
    limits: &Value,
    percent: &str,
    duration: &str,
    resets: &str,
    timestamp: u64,
) -> Vec<Value> {
    ["primary", "secondary"]
        .into_iter()
        .filter_map(|key| {
            let item = &limits[key];
            let used = item[percent].as_f64()?;
            let minutes = item[duration].as_u64()?;
            let reset = item[resets].as_u64()?.checked_mul(1000)?;
            ((0.0..=100.0).contains(&used) && minutes > 0 && reset > timestamp)
                .then(|| json!({"minutes":minutes,"remaining":100.0-used,"resetsAt":reset}))
        })
        .collect()
}

fn parse_official_limits(result: &Value) -> Value {
    let limits = result
        .pointer("/rateLimitsByLimitId/codex")
        .unwrap_or(&result["rateLimits"]);
    let quantity = limits["credits"]["balance"].as_str().filter(|balance| {
        balance.len() <= 25
            && balance.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && balance.parse::<f64>().is_ok_and(f64::is_finite)
    });
    let credits = if limits["credits"]["unlimited"] == true {
        Some(json!({"unlimited":true}))
    } else {
        quantity.map(|balance| json!({"balance":balance}))
    };
    let quota = collect_limits(
        limits,
        "usedPercent",
        "windowDurationMins",
        "resetsAt",
        now(),
    );
    json!({"source":"official","quota":quota,"credits":credits})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_session_titles_match_full_ids_follow_renames_and_respect_live_titles() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("session_index.jsonl");
        let mut cache = SessionTitles::default();
        let mut rows = [
            json!({"id":"a-same-end","title":""}),
            json!({"id":"b-same-end","title":"实时标题"}),
            json!({"id":"missing"}),
        ];
        cache.fill(home.path(), &mut rows);
        assert_eq!(rows[0]["title"], "");
        std::fs::write(
            &path,
            concat!(
                r#"{"id":"a-same-end","thread_name":"旧标题"}"#,
                "\n",
                r#"{"id":"b-same-end","thread_name":"其他会话"}"#,
                "\n",
                r#"{"id":"missing","preview":"正文"}"#,
                "\n",
                r#"{"id":"a-same-end","thread_name":"正确标题"}"#,
                "\n",
                r#"{"id":"a-same-end","thread_name":"#,
            ),
        )
        .unwrap();
        cache.fill(home.path(), &mut rows);
        assert_eq!(rows[0]["title"], "正确标题");
        assert_eq!(rows[1]["title"], "实时标题");
        assert_eq!(rows[2]["title"], "");
        rows[0]["title"] = json!("");
        std::fs::write(&path, r#"{"id":"a-same-end","thread_name":"改名"}"#).unwrap();
        cache.fill(home.path(), &mut rows);
        assert_eq!(rows[0]["title"], "改名");
        rows[0]["title"] = json!("");
        cache.fill(&home.path().join("different-home"), &mut rows);
        assert_eq!(rows[0]["title"], "");
    }

    #[test]
    fn late_events_do_not_steal_focus_or_extend_completed_turns() {
        let mut codex = Codex::default();
        for (kind, turn, at) in [
            ("start", "new", 10),
            ("end", "old", 20),
            ("start", "new", 30),
        ] {
            codex.apply(&json!({"thread":"chat","kind":kind,"turn":turn}), at);
        }
        assert_eq!(codex.threads["chat"].state.at, 10);
        assert!(codex.threads["chat"].state.active);
        for (kind, at) in [("end", 40), ("end", 50), ("output", 60)] {
            codex.apply(&json!({"thread":"chat","kind":kind,"turn":"new"}), at);
        }
        assert_eq!(codex.threads["chat"].state.at, 40);
        assert!(!codex.threads["chat"].state.active);
    }

    #[test]
    fn quiet_turn_keeps_its_terminal_feedback_and_then_expires() {
        let mut codex = Codex::default();
        let snapshot = |events: Value| json!({"instance":"renderer","events":events});
        let start = json!({"thread":"chat","turn":"long","kind":"start","sequence":1});
        let end =
            json!({"thread":"chat","turn":"long","kind":"end","status":"failed","sequence":2});
        let later = 31 * 60_000;

        let child =
            json!({"thread":"child","kind":"thread","hidden":true,"active":true,"sequence":2});
        codex.update(&snapshot(json!([start, child])), 0);
        let quiet = codex.update(&snapshot(json!([])), later);
        assert!(!codex.threads.contains_key("child"));
        assert_eq!(quiet.conversations.unwrap()[0]["work"]["active"], false);
        for sequence in [3, 4] {
            let mut event = end.clone();
            event["sequence"] = json!(sequence);
            let host = codex.update(&snapshot(json!([event])), later);
            let rows = host.conversations.unwrap();
            assert_eq!(rows[0]["turnEnd"]["seq"], 1);
            assert_eq!(rows[0]["turnEnd"]["kind"], "error");
            assert_eq!(rows[0]["errors"]["count"], 1);
        }
        let expired = codex.update(&snapshot(json!([])), later + THREAD_RETENTION_MS);
        assert!(expired.conversations.unwrap().is_empty());
    }

    #[test]
    fn tracks_tool_results_separately_from_turn_failures() {
        let mut codex = Codex::default();
        let mut record = |kind: &str, fields: Value| {
            let mut event = json!({
                "thread":"thread-1","turn":"turn-1","kind":kind,"at":1000
            });
            event
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            codex.apply(&event, 1000);
            let thread = &codex.threads["thread-1"];
            thread.state.snapshot("thread-1", 1000)
        };
        let start = record("start", json!({}));
        assert_eq!(start["turnStartSeq"], 1);
        assert_eq!(record("start", json!({}))["turnStartSeq"], 1);
        let tool = json!({"tool":"commandExecution","item":"cmd-1","status":"failed","exitCode":1});
        let failed = record("tool", tool.clone());
        assert_eq!(failed["tools"], json!({"ok":0,"fail":1}));
        assert_eq!(failed["errors"]["count"], 0);
        assert_eq!(record("tool", tool)["tools"]["fail"], 1);
        record("progress", json!({}));
        assert_eq!(
            record("usage", json!({"total":123,"last":23}))["closureCompanion"]["tokenUsage"],
            json!({"total":123,"turn":23})
        );
        let done = record("end", json!({"status":"completed"}));
        assert_eq!(done["turnEnd"]["kind"], "completed");
        assert_eq!(done["turnEnd"]["seq"], 1);
        assert_eq!(
            record("end", json!({"status":"completed"}))["turnEnd"]["seq"],
            1
        );
        record("start", json!({"turn":"turn-2"}));
        let failed_turn = record(
            "end",
            json!({"turn":"turn-2","status":"failed","error":{"statusCode":429}}),
        );
        assert_eq!(failed_turn["turnEnd"]["kind"], "error");
        assert_eq!(failed_turn["errors"]["count"], 1);
    }
    #[test]
    fn error_summaries_prefer_explicit_error_fields() {
        assert_eq!(
            failure(
                &json!({"codex_error_info":{"httpConnectionFailed":{"http_status_code":429}},
            "message":"connection timed out"}),
                "fallback"
            ),
            "请求频率或额度受限"
        );
        assert_eq!(
            failure(
                &json!({"error":{"codexErrorInfo":"contextWindowExceeded"}}),
                "fallback"
            ),
            "超出模型上下文长度"
        );
        assert_eq!(
            failure(
                &json!({"message":"processed 429 files","arguments":"timeout","output":"HTTP 403"}),
                "fallback"
            ),
            "fallback"
        );
    }
}
