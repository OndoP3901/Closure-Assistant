use std::{net::TcpListener, path::Path, time::Duration};

use serde_json::{json, Value};

use crate::{
    codex,
    linked::{self, now, Host, Hub},
    settings::{self, Settings},
    windows,
};

fn host(instance: &str, id: &str, at: u64, turns: u64) -> Host {
    Host {
        instance: instance.into(),
        connected: true,
        conversations: Some(vec![json!({
            "id": id, "lastActivityAt": at, "turnStartSeq": turns,
            "work": {"active": true, "mode": "thinking"}
        })]),
        account: json!({"source":"official"}),
    }
}

#[test]
fn monitor_keeps_parallel_tasks_and_their_usage_even_when_the_pet_changes_focus() {
    let mut settings = Settings {
        codex_linked: true,
        dsh_linked: true,
        workbuddy_linked: false,
        antigravity_linked: true,
        ..Default::default()
    };
    let hub = Hub::default();
    let mut codex = host("app", "first", 1, 1);
    let rows = codex.conversations.as_mut().unwrap();
    rows[0]["closureCompanion"] = json!({"tokenUsage":{"turn":0,"total":23}});
    rows[0]["userInput"] = json!({"scene":"question"});
    rows.push(
        json!({"id":"recent","lastActivityAt":3,"work":{"active":false},
        "closureCompanion":{"tokenUsage":{"total":98}}}),
    );
    rows.push(
        json!({"id":"parallel","title":"编写单元测试","lastActivityAt":2,
        "work":{"active":true,"mode":"outputting"},
        "closureCompanion":{"tokenUsage":{"total":25}}}),
    );
    hub.set(0, codex);
    let mut dsh = host("app", "other", 4, 1);
    let row = &mut dsh.conversations.as_mut().unwrap()[0];
    row["work"]["mode"] = json!("outputting");
    row["closureCompanion"] = json!({"tokenUsage":{"total":7,"scope":"observed"}});
    hub.set(1, dsh);
    hub.set(2, host("app", "disabled", 5, 1));
    hub.set(
        3,
        Host {
            connected: true,
            account: json!({"quota":[{"remaining":0}]}),
            ..Host::default()
        },
    );
    let data = hub.snapshot(settings);
    let agents = &data["closureCompanion"]["agents"];
    let tasks = agents[0]["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 3);
    assert_eq!(agents[0]["task"], "waiting");
    assert_eq!(agents[0]["tokenUsage"]["total"], 23);
    assert_eq!(tasks[1]["title"], "编写单元测试");
    assert_eq!(tasks[1]["task"], "outputting");
    assert_eq!(tasks[1]["tokenUsage"]["total"], 25);
    assert_eq!(tasks[2]["task"], "waiting");
    assert_eq!(tasks[2]["tokenUsage"], json!({"turn":0,"total":23}));
    assert_eq!(agents[1]["tasks"][0]["task"], "outputting");
    assert_eq!(agents[1]["tasks"][0]["tokenUsage"]["scope"], "observed");
    assert_eq!(data["closureCompanion"]["tokenUsage"]["total"], 7);
    assert_eq!(agents.as_array().unwrap().len(), 3);
    assert_eq!(agents[2]["host"], "antigravity");
    assert_eq!(agents[2]["task"], "unavailable");
    assert_eq!(agents[2]["quota"][0]["remaining"], 0);
    hub.poll(0, Host::default());
    settings.dsh_linked = false;
    let data = hub.snapshot(settings);
    let agents = &data["closureCompanion"]["agents"];
    assert_eq!(agents[0]["connected"], false);
    assert!(agents[0]["tasks"].is_null());
    assert_eq!(agents.as_array().unwrap().len(), 2);
    assert_eq!(agents[1]["host"], "antigravity");
    assert_eq!(
        hub.snapshot(Settings::default())["closureCompanion"]["agents"],
        json!([])
    );
}

#[test]
fn blank_idle_session_stays_hidden_until_work_begins() {
    let settings = Settings {
        dsh_linked: true,
        ..Default::default()
    };
    let hub = Hub::default();
    let mut session = host("renderer", "blank", 1, 0);
    let row = &mut session.conversations.as_mut().unwrap()[0];
    row["work"]["active"] = json!(false);
    row["closureCompanion"] = json!({"tokenUsage":{"total":0,"scope":"conversation"}});
    hub.set(1, session);
    let state = hub.snapshot(settings);
    assert_eq!(state["closureCompanion"]["agents"][0]["tasks"], json!([]));
    let mut active = host("renderer", "blank", 2, 1);
    active.conversations.as_mut().unwrap()[0]["title"] = json!("正在处理");
    hub.set(1, active);
    assert_eq!(
        hub.snapshot(settings)["closureCompanion"]["agents"][0]["tasks"][0]["title"],
        "正在处理"
    );
}

#[test]
fn monitor_does_not_replay_a_question_or_failure_in_the_next_turn() {
    let settings = Settings {
        codex_linked: true,
        ..Default::default()
    };
    let hub = Hub::default();
    let snapshot = |conversation: &linked::Conversation| {
        let mut client = host("test", "test", 0, 0);
        client.conversations = Some(vec![conversation.snapshot("test", 0)]);
        hub.set(0, client);
        hub.snapshot(settings)
    };
    let mut conversation = linked::Conversation::default();
    conversation.begin(true);
    conversation.input("question");
    assert_eq!(
        snapshot(&conversation)["closureCompanion"]["agents"][0]["tasks"][0]["task"],
        "waiting"
    );
    conversation.end("error", "failed", true);
    conversation.begin(true);
    let data = snapshot(&conversation);
    assert_eq!(
        data["closureCompanion"]["agents"][0]["tasks"][0]["task"],
        "thinking"
    );
    assert_eq!(data["turnEnd"]["kind"], "error");
    conversation.end("completed", "", false);
    assert_eq!(
        snapshot(&conversation)["closureCompanion"]["agents"][0]["tasks"],
        json!([])
    );
    conversation.begin(true);
    conversation.end("completed", "", true);
    assert_eq!(
        snapshot(&conversation)["closureCompanion"]["agents"][0]["tasks"][0]["task"],
        "completed"
    );
}

#[test]
fn newest_conversation_wins_without_replaying_other_events() {
    let settings = Settings {
        codex_linked: true,
        dsh_linked: true,
        ..Default::default()
    };
    let hub = Hub::default();
    let time = now() - 100;
    hub.set(0, host("codex", "first", time, 14));
    hub.set(1, host("dsh", "other", time - 1, 24));
    assert_eq!(hub.snapshot(settings)["turnStartSeq"], 0);
    hub.set(1, host("dsh", "other", time + 2, 25));
    hub.set(0, host("codex", "first", time + 1, 15));
    let value = hub.snapshot(settings);
    assert_eq!(value["turnStartSeq"], 1);
    assert!(value["closureCompanion"]["focusKey"]
        .as_str()
        .unwrap()
        .contains("dsh"));
    hub.set(0, host("codex", "first", time + 3, 15));
    let value = hub.snapshot(settings);
    assert_eq!(value["turnStartSeq"], 1);
    assert!(value["closureCompanion"]["focusKey"]
        .as_str()
        .unwrap()
        .contains("codex"));
    hub.set(1, host("reconnected", "other", time + 4, 80));
    assert_eq!(hub.snapshot(settings)["turnStartSeq"], 1);
}

#[test]
fn temporary_disconnect_preserves_each_hosts_event_cursor_but_disable_resets_it() {
    let settings = Settings {
        codex_linked: true,
        dsh_linked: true,
        workbuddy_linked: true,
        antigravity_linked: true,
        ..Default::default()
    };
    for index in 0..4 {
        let hub = Hub::default();
        hub.poll(index, host("renderer", "chat", 100, 5));
        assert_eq!(hub.snapshot(settings)["turnStartSeq"], 0);
        hub.poll(index, Host::default());
        let gap = hub.snapshot(settings);
        assert_eq!(gap["closureCompanion"]["accounts"], json!([]));
        assert_eq!(gap["work"]["active"], false);
        hub.poll(index, host("renderer", "chat", 101, 6));
        assert_eq!(hub.snapshot(settings)["turnStartSeq"], 1);
        assert_eq!(hub.snapshot(settings)["turnStartSeq"], 1);
        hub.set(index, Host::default());
        hub.poll(index, host("renderer", "chat", 102, 9));
        assert_eq!(hub.snapshot(settings)["turnStartSeq"], 1);
    }
}

#[test]
fn tool_totals_ignore_legacy_notice_fields() {
    let settings = Settings {
        codex_linked: true,
        dsh_linked: true,
        ..Default::default()
    };
    let hub = Hub::default();
    let time = now() - 100;
    let set = |index, at, tools| {
        let mut value = host("instance", "conversation", at, 1);
        value.conversations.as_mut().unwrap()[0]["tools"] = tools;
        hub.set(index, value);
    };
    set(0, time, json!({"fail":0,"noticeCount":0}));
    set(1, time - 1, json!({"fail":0}));
    hub.snapshot(settings);
    set(0, time + 1, json!({"fail":2,"noticeCount":0}));
    assert_eq!(hub.snapshot(settings)["tools"], json!({"ok":0,"fail":2}));
    set(
        0,
        time + 1,
        json!({"fail":2,"noticeCount":1,"lastFailName":"exec_command"}),
    );
    assert_eq!(hub.snapshot(settings)["tools"], json!({"ok":0,"fail":2}));
    set(
        1,
        time + 2,
        json!({"ok":1,"fail":1,"lastFailName":"dsh-tool"}),
    );
    let legacy = hub.snapshot(settings);
    assert_eq!(legacy["tools"], json!({"ok":1,"fail":3}));
    assert_eq!(hub.snapshot(settings)["tools"], legacy["tools"]);
}

#[test]
fn dsh_restores_a_finished_task_without_a_completion_alert() {
    let hub = linked::Hub::default();
    let settings = Settings {
        dsh_linked: true,
        ..Default::default()
    };
    let mut dsh = host("dsh", "local", now(), 0);
    let row = &mut dsh.conversations.as_mut().unwrap()[0];
    row["work"]["active"] = json!(false);
    row["taskEnded"] = json!(true);
    row["turnEnd"] = json!({"kind":"completed","seq":0});
    row["title"] = json!("已结束的任务");
    hub.set(1, dsh);
    let state = hub.snapshot(settings);
    let agent = state["closureCompanion"]["agents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|agent| agent["host"] == "dsh")
        .unwrap();
    assert_eq!(agent["tasks"][0]["task"], "completed");
    assert_eq!(agent["tasks"][0]["title"], "已结束的任务");
    assert_eq!(state["turnEnd"]["seq"], 0);
}

#[test]
fn dsh_lease_rejects_stale_snapshots_and_reads_wallets() {
    let temp = tempfile::tempdir().unwrap();
    let bridge = temp.path().join("ClosureCompanion/bridges/dsh-cdp");
    let mut value = json!({"version":1,"host":"dsh","instance":"fixture","updatedAt":now(),
        "state":{"tools":{"ok":0,"fail":0},"turnEnd":{"seq":0},"conversations":[]},
        "balance":{"status":"ready","wallets":[{"currency":"CNY","balance":"0.00"},{"currency":"USD","balance":"NaN"}],
            "bonusWallets":[{"currency":"USD","balance":"3.00"}]}});
    settings::write_json(&bridge.join("dsh.json"), &value).unwrap();
    let host = linked::dsh(temp.path(), true);
    assert!(host.connected);
    assert_eq!(
        host.account["wallets"],
        json!([{"currency":"CNY","balance":"0.00"}])
    );
    assert_eq!(host.account["bonusWallets"][0]["balance"], "3.00");
    value["updatedAt"] = json!(now() - 16_000);
    settings::write_json(&bridge.join("dsh.json"), &value).unwrap();
    assert!(!linked::dsh(temp.path(), true).connected);
    linked::dsh(temp.path(), false);
    let request: Value = settings::read_json(&bridge.join("dsh-request.json"), 1024).unwrap();
    assert_eq!(request["enabled"], false);
}

#[test]
fn windows_accepts_only_the_verified_loopback_listener() {
    let local = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = local.local_addr().unwrap().port();
    let exe = std::env::current_exe().unwrap();
    assert!(windows::owns_listener(port, &exe));
    assert!(!windows::owns_listener(port, Path::new("C:/unrelated.exe")));
    let wildcard = TcpListener::bind(("0.0.0.0", 0)).unwrap();
    assert!(!windows::owns_listener(
        wildcard.local_addr().unwrap().port(),
        &exe
    ));
}

#[test]
#[ignore = "requires an active linked Codex chat and CODEX_THREAD_ID"]
fn monitor_resolves_live_codex_title_without_logging_it() {
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    let id = std::env::var("CODEX_THREAD_ID").unwrap();
    let (_, _, _, home) = codex::session(&local).expect("linked Codex session");
    let expected = std::fs::read_to_string(home.join("session_index.jsonl"))
        .unwrap()
        .lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|entry| entry["id"] == id)
        .expect("current thread is indexed");
    let title: String = expected["thread_name"]
        .as_str()
        .unwrap()
        .trim()
        .chars()
        .take(100)
        .collect();
    assert!(!title.is_empty());
    let hub = Hub::default();
    let mut adapter = codex::Codex::default();
    for _ in 0..10 {
        hub.poll(0, adapter.tick(&local));
        let data = hub.snapshot(Settings {
            codex_linked: true,
            ..Default::default()
        });
        if let Some(tasks) = data["closureCompanion"]["agents"][0]["tasks"].as_array() {
            if let Some(task) = tasks.iter().find(|task| task["id"] == id) {
                assert!(
                    task["title"] == title,
                    "displayed title differs from Codex index"
                );
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(400));
    }
    panic!("current conversation did not reach the monitor");
}

#[test]
#[ignore = "requires CDP-enabled Store Codex with an active account"]
fn codex_reads_live_account_without_logging_balances() {
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    let mut codex = codex::Codex::default();
    let account = (0..25)
        .find_map(|_| {
            let host = codex.tick(&local);
            if host.account["quota"]
                .as_array()
                .is_some_and(|windows| !windows.is_empty())
            {
                return Some(host);
            }
            std::thread::sleep(std::time::Duration::from_millis(400));
            None
        })
        .expect("Codex CDP returned no active official quota windows");
    assert!(account.connected);
    let hub = Hub::default();
    hub.set(0, account);
    let state = hub.snapshot(Settings {
        codex_linked: true,
        ..Settings::default()
    });
    let account = &state["closureCompanion"]["accounts"][0];
    assert_eq!(account["host"], "codex");
    assert!(
        account["quota"]
            .as_array()
            .is_some_and(|windows| !windows.is_empty()),
        "Official Codex quota was lost when building the frontend snapshot"
    );
}

#[test]
#[ignore = "requires DSH to be launched with CDP and the desktop pet to be linked"]
fn dsh_reads_live_account_without_logging_balances() {
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    let dsh = linked::read_dsh(&local.join("ClosureCompanion/bridges/dsh-cdp"), now());
    assert!(
        dsh.connected,
        "DSH did not produce a current bridge snapshot"
    );
    assert!(
        matches!(
            dsh.account["accountStatus"].as_str(),
            Some("ready" | "signed-out")
        ),
        "DSH account service did not finish"
    );
}

#[test]
#[ignore = "requires a signed-in WorkBuddy launched from the pet menu"]
fn workbuddy_credits_reach_the_pet_without_logging_the_amount() {
    let local = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap());
    let executable = crate::install::Installs::new(&local)
        .get(crate::install::Product::WorkBuddy)
        .unwrap();
    let mut adapter = crate::workbuddy::WorkBuddy::default();
    let deadline = std::time::Instant::now() + Duration::from_secs(25);
    loop {
        let host = adapter.tick(&local, &executable);
        if host.connected && host.account["accountStatus"] == "ready" {
            let hub = Hub::default();
            hub.set(2, host);
            let state = hub.snapshot(Settings {
                workbuddy_linked: true,
                ..Default::default()
            });
            let credits = &state["closureCompanion"]["accounts"][0]["credits"];
            assert!(
                credits["unlimited"] == true
                    || credits["balance"]
                        .as_str()
                        .is_some_and(|s| s.parse::<f64>().is_ok_and(f64::is_finite)),
                "missing official credits"
            );
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "WorkBuddy credits did not arrive (connected={}, status={})",
            host.connected,
            host.account["accountStatus"].as_str().unwrap_or("waiting")
        );
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[test]
fn supervisor_distinguishes_quit_from_abnormal_exit() {
    use std::{cell::Cell, os::windows::process::ExitStatusExt, process::ExitStatus};
    let runs = Cell::new(0);
    let code = windows::supervise_with(
        || {
            let prior = runs.get();
            runs.set(prior + 1);
            Ok(ExitStatus::from_raw(u32::from(prior == 0)))
        },
        Duration::ZERO,
    )
    .unwrap();
    assert_eq!((code, runs.get()), (0, 2));
    let runs = Cell::new(0);
    let code = windows::supervise_with(
        || {
            runs.set(runs.get() + 1);
            Ok(ExitStatus::from_raw(1))
        },
        Duration::ZERO,
    )
    .unwrap();
    assert_eq!((code, runs.get()), (1, 4));
}
