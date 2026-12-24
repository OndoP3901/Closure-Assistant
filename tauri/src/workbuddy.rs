use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::Read,
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use tungstenite::{client, Message, WebSocket};
use url::Url;

use crate::{
    linked::{failure, now, Conversation, Host},
    settings::read_json,
    windows,
};

const OBSERVER: &str = include_str!("../../shared/companion/workbuddy-renderer.js");
const TIMEOUT: Duration = Duration::from_secs(3);

pub fn runtime_executable(launcher: &Path) -> Option<PathBuf> {
    runtimes(launcher)?.into_iter().next()
}

// WorkBuddy stages updates before the existing window switches versions.
pub fn runtimes(launcher: &Path) -> Option<Vec<PathBuf>> {
    let install = launcher.parent()?;
    if install.join("resources/app.asar").is_file() {
        return Some(vec![launcher.to_path_buf()]);
    }
    let mut activation = String::new();
    File::open(install.join("activation.record"))
        .ok()?
        .take(4096)
        .read_to_string(&mut activation)
        .ok()?;
    let mut lines = activation.lines();
    if lines.next()? != "WB-ACTIVATION-1" {
        return None;
    }
    let pending = lines.nth(1)? == "pending";
    let versions = lines.take(if pending { 2 } else { 1 });
    Some(
        versions
            .filter_map(|version| {
                if version.split('.').count() != 3
                    || !version
                        .split('.')
                        .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
                {
                    return None;
                }
                let runtime = install.join("versions").join(version);
                let executable = runtime.join("WorkBuddy-app.exe");
                (executable.is_file() && runtime.join("resources/app.asar").is_file())
                    .then_some(executable)
            })
            .collect(),
    )
}

pub(crate) fn api(port: u16, path: &str) -> Option<Value> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(TIMEOUT))
        .build()
        .into();
    agent
        .get(format!("http://127.0.0.1:{port}/json/{path}"))
        .call()
        .ok()?
        .body_mut()
        .with_config()
        .limit(1024 * 1024)
        .read_json()
        .ok()
}

pub(crate) fn socket_url(value: &Value, port: u16, prefix: &str) -> Option<Url> {
    let url = Url::parse(value.as_str()?).ok()?;
    let id = url.path().strip_prefix(prefix)?;
    (url.scheme() == "ws"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(port)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
    .then_some(url)
}

fn linked_runtime(local: &Path, launcher: &Path) -> Option<(u16, PathBuf)> {
    let file = local.join("ClosureWorkBuddyTheme/session.json");
    let record: Value = read_json(&file, 64 * 1024).ok()?;
    let path = Path::new(record["executable"].as_str()?);
    let port = u16::try_from(record["port"].as_u64()?).ok()?;
    if port < 1024 {
        return None;
    }
    let runtime = runtimes(launcher)?.into_iter().find(|runtime| {
        (windows::same_path(path, runtime) || windows::same_path(path, launcher))
            && windows::owns_listener(port, runtime)
    })?;
    Some((port, runtime))
}

fn discover(port: u16, executable: &Path) -> Option<Url> {
    let renderer = executable
        .parent()?
        .join("resources/app.asar/renderer/index.html");
    let list = api(port, "list")?;
    let target = list.as_array()?.iter().find_map(|target| {
        let page = Url::parse(target["url"].as_str()?).ok()?;
        (target["type"] == "page"
            && !page.query_pairs().any(|(k, _)| k == "windowAppId")
            && page
                .to_file_path()
                .is_ok_and(|path| windows::same_path(&path, &renderer)))
        .then(|| socket_url(&target["webSocketDebuggerUrl"], port, "/devtools/page/"))
        .flatten()
    })?;
    Some(target)
}

pub(crate) struct Debugger {
    socket: WebSocket<TcpStream>,
    id: u32,
    port: u16,
}

impl Debugger {
    pub(crate) fn connect(port: u16, url: &Url, executable: &Path) -> Option<Self> {
        if !windows::owns_listener(port, executable) {
            return None;
        }
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let stream = TcpStream::connect_timeout(&addr, TIMEOUT).ok()?;
        stream.set_read_timeout(Some(TIMEOUT)).ok()?;
        stream.set_write_timeout(Some(TIMEOUT)).ok()?;
        let (socket, _) = client(url.as_str(), stream).ok()?;
        Some(Self {
            socket,
            id: 0,
            port,
        })
    }

    pub(crate) fn evaluate(&mut self, expression: &str) -> Option<Value> {
        self.id += 1;
        let msg = json!({"id":self.id,"method":"Runtime.evaluate",
            "params":{"expression":expression,"returnByValue":true,"awaitPromise":true}});
        self.socket
            .send(Message::Text(msg.to_string().into()))
            .ok()?;
        let until = Instant::now() + TIMEOUT;
        while Instant::now() < until {
            let message = self.socket.read().ok()?;
            if let Message::Text(text) = message {
                if text.len() > 2 * 1024 * 1024 {
                    return None;
                }
                let Ok(message) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                if message["id"] == self.id {
                    if message.pointer("/result/exceptionDetails").is_some() {
                        return None;
                    }
                    return message.pointer("/result/result/value").cloned();
                }
            }
        }
        None
    }
}

#[derive(Default)]
pub struct WorkBuddy {
    debugger: Option<Debugger>,
    sessions: HashMap<String, Conversation>,
    instance: String,
    sequence: u64,
}

impl WorkBuddy {
    pub fn stop(&mut self, executable: &Path) {
        if let Some(mut debugger) = self.debugger.take() {
            if runtimes(executable).is_some_and(|paths| {
                paths
                    .iter()
                    .any(|runtime| windows::owns_listener(debugger.port, runtime))
            }) {
                debugger.evaluate("window.__closureCompanionBridge?.dispose()");
            }
        }
        *self = Self::default();
    }

    pub fn tick(&mut self, local: &Path, executable: &Path) -> Host {
        self.read(local, executable).unwrap_or_else(|| {
            self.debugger = None;
            Host::default()
        })
    }

    fn read(&mut self, local: &Path, launcher: &Path) -> Option<Host> {
        let (port, runtime) = linked_runtime(local, launcher)?;
        if self
            .debugger
            .as_ref()
            .is_none_or(|client| client.port != port)
        {
            let url = discover(port, &runtime)?;
            self.debugger = Debugger::connect(port, &url, &runtime);
        }
        let debugger = self.debugger.as_mut()?;
        if debugger.evaluate(OBSERVER)? != true {
            return None;
        }
        let snapshot = debugger.evaluate("window.__closureCompanionBridge.snapshot()")?;
        self.update(&snapshot, now())
    }

    fn update(&mut self, snapshot: &Value, timestamp: u64) -> Option<Host> {
        let instance = snapshot["instance"].as_str()?;
        let sequence = snapshot["sequence"].as_u64()?;
        let rows = snapshot["sessions"].as_array()?;
        if self.instance != instance || sequence < self.sequence {
            self.instance = instance.into();
            self.sessions.clear();
        } else {
            let visible: HashSet<_> = rows.iter().filter_map(|row| row["id"].as_str()).collect();
            self.sessions.retain(|id, _| visible.contains(id.as_str()));
            for event in snapshot["events"].as_array()? {
                if event["seq"].as_u64().unwrap_or(0) <= self.sequence {
                    continue;
                }
                let Some(id) = event["id"].as_str().filter(|id| visible.contains(id)) else {
                    continue;
                };
                if self.sessions.len() >= 250 && !self.sessions.contains_key(id) {
                    if let Some(key) = self
                        .sessions
                        .iter()
                        .filter(|(_, value)| !value.active)
                        .min_by_key(|(_, value)| value.at)
                        .map(|(key, _)| key.clone())
                    {
                        self.sessions.remove(&key);
                    } else {
                        continue;
                    }
                }
                let state = self.sessions.entry(id.into()).or_default();
                state.at = state
                    .at
                    .max(event["at"].as_u64().unwrap_or(timestamp).min(timestamp));
                let data = &event["data"];
                match event["kind"].as_str() {
                    Some("start") if !state.active => {
                        state.begin(true);
                    }
                    Some("end") => {
                        let terminal = match data["kind"].as_str() {
                            Some("completed") => "completed",
                            Some("error") => "error",
                            _ => "interrupted",
                        };
                        let reason = if terminal == "error" {
                            let reason =
                                failure(&data["error"], "任务执行失败，请查看软件内提示。");
                            state.failed(reason);
                            reason
                        } else {
                            ""
                        };
                        state.end(terminal, reason, true);
                    }
                    Some("mode") => {
                        state.active = true;
                        state.talk_until = if data["mode"] == "outputting" {
                            timestamp + 1800
                        } else {
                            0
                        };
                    }
                    Some("tool") => state.tool(data["failed"] == true),
                    Some("question") => state.input("question"),
                    Some("answer") => state.input("answer"),
                    _ => {}
                }
            }
        }
        // The event ring is bounded. Reconcile the latest native state even
        // when an end event was evicted or a final output chunk arrived late.
        let mut conversations = Vec::new();
        for row in rows {
            let Some(id) = row["id"].as_str() else {
                continue;
            };
            if self.sessions.len() >= 250 && !self.sessions.contains_key(id) {
                continue;
            }
            let state = self.sessions.entry(id.into()).or_default();
            if let Some(title) = row["title"].as_str() {
                state.title = title.into();
            }
            state.at = state
                .at
                .max(row["lastActivityAt"].as_u64().unwrap_or(0).min(timestamp));
            if let Some(status) = row["state"].as_str() {
                let active = matches!(status, "planning" | "working" | "pending");
                if active != state.active {
                    if active {
                        state.begin(false);
                    } else {
                        state.end("completed", "", false);
                    }
                }
            }
            // Native request totals are absolute. A late response or a repeated
            // poll must not add the last turn again or trigger a second alert.
            let mut conversation = state.snapshot(id, timestamp);
            let usage = &row["usage"];
            let total = usage["total"].as_u64();
            let turn = usage["turn"].as_u64().filter(|_| !state.active);
            if total.is_some() || turn.is_some() {
                conversation["closureCompanion"]["tokenUsage"] = json!({
                    "total": total, "turn": turn, "baseline": usage["baseline"] == true
                });
            }
            if !state.active
                && conversation["taskEnded"] != true
                && matches!(
                    row["endKind"].as_str(),
                    Some("completed" | "error" | "interrupted")
                )
            {
                conversation["taskEnded"] = json!(true);
                conversation["turnEnd"]["kind"] = row["endKind"].clone();
            }
            conversations.push(conversation);
        }
        self.sequence = sequence;
        Some(Host {
            instance: self.instance.clone(),
            connected: true,
            account: credits(&snapshot["billing"]),
            conversations: Some(conversations),
        })
    }
}

fn credits(value: &Value) -> Value {
    let (status, credits) = match value["status"].as_str() {
        Some("checking") => ("checking", Value::Null),
        Some("signed-out") => ("signed-out", Value::Null),
        Some("ready") if value["unlimited"] == true => ("ready", json!({"unlimited":true})),
        Some("ready") => match value["balance"].as_str().filter(|balance| {
            balance.len() < 64 && balance.parse::<f64>().is_ok_and(f64::is_finite)
        }) {
            Some(balance) => ("ready", json!({"balance":balance})),
            None => ("unavailable", Value::Null),
        },
        _ => ("unavailable", Value::Null),
    };
    json!({"source":"official","quota":[],"accountStatus":status,"credits":credits})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install::{Installs, Product};
    use crate::launch::Agent;

    #[test]
    fn pending_update_accepts_only_listed_installed_runtimes() {
        let dir = tempfile::tempdir().unwrap();
        let launcher = dir.path().join("WorkBuddy.exe");
        let record = dir.path().join("activation.record");
        let install = |version: &str| {
            let path = dir.path().join("versions").join(version);
            std::fs::create_dir_all(path.join("resources")).unwrap();
            std::fs::write(path.join("resources/app.asar"), []).unwrap();
            let exe = path.join("WorkBuddy-app.exe");
            std::fs::write(&exe, []).unwrap();
            exe
        };
        let old = install("5.13.1");
        let new = install("5.13.2");
        std::fs::write(&record, "WB-ACTIVATION-1\n10\npending\n5.13.2\n5.13.1\n").unwrap();
        assert_eq!(runtimes(&launcher).unwrap(), vec![new.clone(), old]);
        for (status, prior) in [("active", "5.13.1"), ("pending", "../versions/5.13.1")] {
            std::fs::write(
                &record,
                format!("WB-ACTIVATION-1\n10\n{status}\n5.13.2\n{prior}\n"),
            )
            .unwrap();
            assert_eq!(runtimes(&launcher).unwrap(), vec![new.clone()]);
        }
    }

    #[test]
    fn native_state_repairs_event_gaps_without_fabricating_notifications() {
        let mut buddy = WorkBuddy::default();
        let mut poll = |sequence, status: &str, events: Value| {
            let snapshot = json!({"instance":"renderer","sequence":sequence,
                "sessions":[{"id":"chat","state":status,"lastActivityAt":sequence}],
                "events":events});
            buddy
                .update(&snapshot, 5000)
                .unwrap()
                .conversations
                .unwrap()
                .remove(0)
        };
        assert_eq!(poll(1, "working", json!([]))["work"]["active"], true);
        let idle = poll(
            1500,
            "idle",
            json!([{"id":"chat","seq":1500,"at":1500,"kind":"mode","data":{"mode":"outputting"}}]),
        );
        assert_eq!(idle["work"]["active"], false);
        assert_eq!(idle["turnEnd"]["seq"], 0);
        let resumed = poll(3000, "planning", json!([]));
        assert_eq!(resumed["work"]["active"], true);
        assert_eq!(resumed["turnStartSeq"], 0);
        assert_eq!(resumed["lastActivityAt"], 3000);
    }

    #[test]
    fn monitor_tracks_title_and_status_across_workbuddy_turns() {
        let mut adapter = WorkBuddy::default();
        let mut poll = |seq, title: &str, state: &str, kind: &str, data: Value| {
            let snapshot = json!({"instance":"test","sequence":seq,
                "sessions":[{"id":"chat","state":state,"title":title}],
                "events":[{"id":"chat","seq":seq,"kind":kind,"data":data}]});
            let hub = crate::linked::Hub::default();
            hub.set(2, adapter.update(&snapshot, 10).unwrap());
            let state = hub.snapshot(crate::settings::Settings {
                workbuddy_linked: true,
                ..Default::default()
            });
            state["closureCompanion"]["agents"][0]["tasks"][0].clone()
        };
        assert!(poll(0, "任务", "idle", "", json!({})).is_null());
        assert_eq!(
            poll(1, "任务", "working", "start", json!({}))["task"],
            "thinking"
        );
        assert_eq!(
            poll(2, "任务", "working", "mode", json!({"mode":"outputting"}))["task"],
            "outputting"
        );
        let question = poll(3, "新标题", "pending", "question", json!({}));
        assert_eq!(question["task"], "waiting");
        assert_eq!(question["title"], "新标题");
        assert_ne!(
            poll(4, "新标题", "working", "answer", json!({}))["task"],
            "waiting"
        );
        assert_eq!(
            poll(5, "新标题", "idle", "end", json!({"kind":"completed"}))["task"],
            "completed"
        );
        assert_eq!(
            poll(6, "新标题", "working", "start", json!({}))["task"],
            "thinking"
        );
        assert_eq!(
            poll(7, "新标题", "failed", "end", json!({"kind":"error"}))["task"],
            "error"
        );
    }

    #[test]
    fn workbuddy_restores_and_reconciles_absolute_usage_without_extra_alerts() {
        let mut adapter = WorkBuddy::default();
        let hub = crate::linked::Hub::default();
        let mut poll = |seq, state, events: Value, usage: Value| {
            let snapshot = json!({"instance":"renderer","sequence":seq,"events":events,
                "sessions":[{"id":"main","state":state,"endKind":"completed","usage":usage}]});
            hub.set(2, adapter.update(&snapshot, 10).unwrap());
            let state = hub.snapshot(crate::settings::Settings {
                workbuddy_linked: true,
                ..Default::default()
            });
            (
                state["closureCompanion"]["agents"][0]["tasks"][0].clone(),
                state["turnEnd"]["seq"].clone(),
            )
        };
        let baseline = json!({"turn":36958,"total":36958,"baseline":true});
        let (restored, count) = poll(0, "idle", json!([]), baseline.clone());
        assert_eq!(restored["task"], "completed");
        assert_eq!(restored["tokenUsage"], baseline);
        assert_eq!(count, 0);
        let (active, _) = poll(
            1,
            "working",
            json!([{"id":"main","seq":1,"kind":"start"}]),
            baseline,
        );
        assert!(active["tokenUsage"]["turn"].is_null());
        let (_, count) = poll(
            2,
            "idle",
            json!([{"id":"main","seq":2,"kind":"end","data":{"kind":"completed"}}]),
            Value::Null,
        );
        assert_eq!(count, 1);
        for _ in 0..2 {
            let (task, count) = poll(2, "idle", json!([]), json!({"turn":42,"total":37000}));
            assert_eq!(task["tokenUsage"]["total"], 37000);
            assert_eq!(task["tokenUsage"]["turn"], 42);
            assert_eq!(task["task"], "completed");
            assert_eq!(count, 1);
        }
    }

    #[test]
    fn current_membership_removes_hidden_sessions_even_with_buffered_events() {
        let mut buddy = WorkBuddy::default();
        let base = json!({"instance":"fixture","sequence":0,"sessions":[{"id":"old","state":"working"}],"events":[]});
        assert_eq!(
            buddy.update(&base, 10).unwrap().conversations.unwrap()[0]["id"],
            "old"
        );
        let next = json!({"instance":"fixture","sequence":2,
            "sessions":[{"id":"main","state":"working"},{"id":"quiet","state":"pending"}],
            "events":[{"seq":1,"id":"old","kind":"start"},{"seq":2,"id":"main","kind":"start"}]});
        let rows = buddy.update(&next, 20).unwrap().conversations.unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|row| row["id"] != "old"));
        let main = rows.iter().find(|row| row["id"] == "main").unwrap();
        assert_eq!(main["turnStartSeq"], 1);
        let quiet = rows.iter().find(|row| row["id"] == "quiet").unwrap();
        assert_eq!(quiet["turnStartSeq"], 0);
        assert_eq!(quiet["work"]["active"], true);
    }

    #[test]
    #[ignore = "requires the locally installed WorkBuddy desktop app"]
    fn menu_launch_applies_the_theme_setting_and_connects_workbuddy() {
        let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
        let installs = Installs::new(&local);
        let launcher = installs.get(Product::WorkBuddy).unwrap();
        let mut adapter = WorkBuddy::default();

        for theme_enabled in [true, false, true] {
            Agent::WorkBuddy.open(&installs, theme_enabled, 0).unwrap();
            let (port, runtime) = linked_runtime(&local, &launcher).unwrap();
            let url = discover(port, &runtime).unwrap();
            let mut debugger = Debugger::connect(port, &url, &runtime).unwrap();
            assert_eq!(
                debugger.evaluate("document.documentElement.getAttribute('data-closure-workbuddy-theme') === 'on'"),
                Some(json!(theme_enabled))
            );
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                let host = adapter.tick(&local, &launcher);
                if host.connected
                    && matches!(
                        host.account["accountStatus"].as_str(),
                        Some("ready" | "signed-out")
                    )
                {
                    break;
                }
                assert!(
                    Instant::now() < deadline,
                    "WorkBuddy account service did not finish"
                );
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    }
}
