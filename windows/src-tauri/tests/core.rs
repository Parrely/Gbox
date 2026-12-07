//! The core, driven the way the interface drives it: by name, with JSON, and with no other way in.
//! Everything happens in a throwaway folder (GBOX_HOME-style), with a stand-in engine.
#![cfg(unix)]

use gbox::core::Core;
use gbox::model::Paths;
use gbox::store::NoHost;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

fn core_at(home: &PathBuf) -> (Core, Events) {
    let events: Events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let paths = Paths::new(home.join("user"), Some(home.clone()));
    let core = Core::new(paths, Arc::new(move |event: &str, data: Value| sink.lock().unwrap().push((event.to_string(), data))), Arc::new(NoHost), false);
    (core, events)
}

fn wait_for(events: &Events, wanted: impl Fn(&(String, Value)) -> bool) -> Option<Value> {
    for _ in 0..200 {
        if let Some(found) = events.lock().unwrap().iter().find(|e| wanted(e)) { return Some(found.1.clone()); }
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    None
}

#[test]
fn boxes_stay_apart() {
    let home = std::env::temp_dir().join(format!("gbox-core-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
    std::fs::create_dir_all(&home).unwrap();

    // A stand-in engine: says what it was started with, then repeats each line it is sent.
    let engine = home.join("fake-engine.sh");
    std::fs::write(&engine, "#!/bin/sh\nprintf '{\"type\":\"hello\",\"config\":\"%s\",\"codex\":\"%s\",\"box\":\"%s\",\"key\":\"%s\",\"outside\":\"%s\",\"tmp\":\"%s\",\"args\":\"%s\"}\\n' \"$CLAUDE_CONFIG_DIR\" \"$CODEX_HOME\" \"$GBOX_BOX\" \"$SERVICE_KEY\" \"$ANTHROPIC_API_KEY$OPENAI_API_KEY\" \"$TMPDIR\" \"$(echo \"$*\" | tr -d \'\"\')\"\nwhile read line; do echo \"$line\"; done\n").unwrap();
    std::fs::set_permissions(&engine, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("GBOX_CLAUDE_BIN", &engine);
    std::env::set_var("GBOX_CODEX_BIN", &engine);
    // Credentials in the environment GBox itself was started from must never reach a box.
    std::env::set_var("ANTHROPIC_API_KEY", "sk-from-outside");
    std::env::set_var("OPENAI_API_KEY", "sk-from-outside");

    let (core, events) = core_at(&home);
    let call = |name: &str, args: Value| core.call(name, &args);
    let state = || core.call("store.get", &json!({})).unwrap();
    let paths = core.paths().clone();

    // Two boxes: Work (Claude), and Client (Codex) behind a PIN and hidden.
    let work = call("store.addBox", json!({ "name": " Work ", "colorHex": "4c8dff", "suite": "claude", "pin": null, "glyph": "sf:briefcase.fill" })).unwrap();
    let client = call("store.addBox", json!({ "name": "Client", "colorHex": "34D399", "suite": "codex", "pin": "4827", "hidden": true, "touchID": true })).unwrap();
    let (work_id, client_id) = (work["id"].as_str().unwrap().to_string(), client["id"].as_str().unwrap().to_string());
    assert_eq!(work["name"], "Work");
    assert_eq!(work["command"], "gbox-work");
    assert_eq!(work["colorHex"], "4C8DFF");
    assert_eq!(client["kind"], "codex");
    assert!(call("store.addBox", json!({ "name": "  ", "colorHex": "4C8DFF" })).is_err());
    assert!(call("store.addBox", json!({ "name": "x", "colorHex": "red" })).is_err());

    // The interface never sees a PIN's salt or hash; the file does hold them.
    let seen = state();
    assert_eq!(seen["boxes"].as_array().unwrap().len(), 2);
    assert_eq!(seen["selection"], client_id);
    let file = std::fs::read_to_string(paths.boxes_file()).unwrap();
    let saved: Value = serde_json::from_str(&file).unwrap();
    let hash = saved[1]["pinHash"].as_str().unwrap().to_string();
    let salt = saved[1]["pinSalt"].as_str().unwrap().to_string();
    assert!(!seen.to_string().contains(&hash) && !seen.to_string().contains(&salt) && !file.contains("4827"));
    assert!(saved[0].get("suite").is_none() && saved[1]["suite"] == "codex" && saved[1]["touchID"] == true);
    assert_eq!(std::fs::metadata(paths.boxes_file()).unwrap().permissions().mode() & 0o777, 0o600);

    // Each box has its own private folders and its own terminal command.
    let boxes: Vec<gbox::model::BoxProfile> = serde_json::from_str(&file).unwrap();
    let (work_box, client_box) = (boxes[0].clone(), boxes[1].clone());
    for b in &boxes {
        for dir in [paths.box_root(b), paths.data(b), paths.claude_config(b), paths.codex_home(b), paths.temp(b)] {
            assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700, "{}", dir.display());
        }
    }
    assert!(paths.bin_dir.join("gbox-work").exists() && paths.bin_dir.join("gbox-client").exists());
    assert!(std::fs::read_to_string(paths.codex_config(&client_box)).unwrap().contains("cli_auth_credentials_store = \"file\""));

    // Secrets: given to one box, shown masked, never to the other box, and never able to replace what makes a box a box.
    call("secrets.set", json!({ "box": work_id, "name": "SERVICE_KEY", "value": "work-secret-123456" })).unwrap();
    assert!(call("secrets.set", json!({ "box": work_id, "name": "CLAUDE_CONFIG_DIR", "value": "/elsewhere" })).is_err());
    assert!(call("secrets.set", json!({ "box": work_id, "name": "bad name", "value": "x" })).is_err());
    let imported = call("secrets.import", json!({ "box": work_id, "text": "# from a .env\nexport OTHER=\"two words\"\nCODEX_HOME=/elsewhere\nnonsense\n" })).unwrap();
    assert_eq!(imported, json!({ "added": 1, "skipped": 2 }));
    let listed = call("secrets.list", json!({ "box": work_id })).unwrap();
    assert_eq!(listed, json!([{ "name": "SERVICE_KEY", "masked": "••••••••3456" }, { "name": "OTHER", "masked": "••••••••" }]));
    assert!(!listed.to_string().contains("work-secret"));
    assert_eq!(call("secrets.list", json!({ "box": client_id })).unwrap(), json!([]));
    assert_eq!(std::fs::metadata(paths.secrets_file(&work_box)).unwrap().permissions().mode() & 0o777, 0o600);
    assert!(!paths.secrets_file(&client_box).exists());

    // Engines: each starts inside its own box, with its own secrets and nothing from outside.
    let started = call("engine.start", json!({ "box": work_id, "arguments": ["-p"], "directory": paths.chat_home(&work_box) })).unwrap();
    let work_engine = started["process"].as_str().unwrap().to_string();
    let hello = wait_for(&events, |(event, data)| event == "engine.message" && data["process"] == work_engine.as_str()).expect("the engine said hello")["message"].clone();
    assert_eq!(hello["config"], paths.claude_config(&work_box).display().to_string());
    assert_eq!(hello["codex"], paths.codex_home(&work_box).display().to_string());
    assert_eq!(hello["box"], "Work");
    assert_eq!(hello["key"], "work-secret-123456");
    assert_eq!(hello["outside"], "");
    assert!(hello["tmp"].as_str().unwrap().starts_with(&paths.temp(&work_box).display().to_string()));

    let started = call("engine.start", json!({ "box": client_id, "arguments": ["app-server"] })).unwrap();
    let client_engine = started["process"].as_str().unwrap().to_string();
    let hello = wait_for(&events, |(event, data)| event == "engine.message" && data["process"] == client_engine.as_str()).expect("the Codex engine said hello")["message"].clone();
    assert_eq!(hello["codex"], paths.codex_home(&client_box).display().to_string());
    assert_eq!(hello["key"], "", "one box's secret reached another");
    assert_eq!(hello["outside"], "");
    assert!(hello["args"].as_str().unwrap().contains("cli_auth_credentials_store=file"), "Codex was started without its sign-in pinned to the box");
    // Lines go to the engine they were sent to, and come back in order.
    call("engine.send", json!({ "process": work_engine, "object": { "type": "echo", "n": 1 } })).unwrap();
    assert!(wait_for(&events, |(event, data)| event == "engine.message" && data["process"] == work_engine.as_str() && data["message"]["type"] == "echo").is_some());
    let run = call("engine.run", json!({ "box": work_id, "arguments": ["auth", "status", "--json"] })).unwrap();
    assert!(run["status"] == 0 && run["output"].as_str().unwrap().contains("auth status"));
    // The interface can't make a box's engine run anything it likes, or start as something else.
    assert!(call("engine.run", json!({ "box": work_id, "arguments": ["-p", "--dangerously-skip-permissions"] })).is_err());
    assert!(call("engine.run", json!({ "box": client_id, "arguments": ["exec", "rm -rf ~"] })).is_err());
    assert!(call("engine.start", json!({ "box": client_id, "arguments": ["exec", "anything"] })).is_err());
    assert!(call("engine.start", json!({ "box": client_id, "arguments": ["app-server", "-c", "cli_auth_credentials_store=\"keyring\""] })).is_err());
    assert!(call("codex.ask", json!({ "box": client_id, "method": "config/write" })).is_err());
    assert!(call("codex.ask", json!({ "box": work_id, "method": "account/read" })).is_err());

    // The shell's way of saving secrets: all or nothing, by the box's id, values never sent back.
    let added = call("secrets.add", json!({ "id": work_id, "entries": [{ "name": "THIRD", "value": "third-value-000000" }, { "name": "PATH", "value": "/elsewhere" }] })).unwrap();
    assert!(added["problem"].is_string());
    assert!(!call("secrets.list", json!({ "id": work_id })).unwrap().to_string().contains("THIRD"));
    assert_eq!(call("secrets.add", json!({ "id": work_id, "entries": [{ "name": "THIRD", "value": "third-value-000000" }] })).unwrap()["problem"], Value::Null);
    let listed = call("secrets.list", json!({ "id": work_id })).unwrap().to_string();
    assert!(listed.contains("THIRD") && !listed.contains("third-value"));
    assert_eq!(call("secrets.remove", json!({ "id": work_id, "name": "THIRD" })).unwrap()["problem"], Value::Null);

    // Saved conversations: only this box's own files can be read, whatever path is asked for.
    let projects = paths.claude_config(&work_box).join("projects").join("-p");
    std::fs::create_dir_all(&projects).unwrap();
    std::fs::write(projects.join("one.jsonl"), "{\"a\":1}\n{\"b\":2}\n").unwrap();
    let listed = call("transcripts.files", json!({ "box": work_id })).unwrap();
    let file = listed["files"][0]["file"].as_str().unwrap().to_string();
    assert!(file.ends_with("one.jsonl") && listed["files"][0]["date"].is_number());
    assert_eq!(call("transcripts.lines", json!({ "box": work_id, "file": file, "maxBytes": 8 })).unwrap(), "{\"a\":1}\n");
    let last = call("transcripts.lastLines", json!({ "box": work_id, "file": file, "maxBytes": 8 })).unwrap();
    assert!(last["cut"] == true && last["text"] == "{\"b\":2}\n");
    let outside = home.join("outside.jsonl");
    std::fs::write(&outside, "private\n").unwrap();
    assert!(call("transcripts.lines", json!({ "box": work_id, "file": outside })).is_err());
    assert!(call("transcripts.lines", json!({ "box": client_id, "file": file })).is_err(), "one box read another's conversation");
    assert!(call("transcripts.lines", json!({ "box": work_id, "file": paths.secrets_file(&work_box) })).is_err());
    std::os::unix::fs::symlink(&outside, projects.join("link.jsonl")).unwrap();
    assert!(call("transcripts.lines", json!({ "box": work_id, "file": projects.join("link.jsonl") })).is_err(), "a link led out of the box");
    std::fs::remove_file(projects.join("link.jsonl")).unwrap();

    // Attachments: only a file the person handed over is copied in, and a picture is only read from one.
    let note = home.join("note.txt");
    std::fs::write(&note, "hello").unwrap();
    assert_eq!(call("engine.placed", json!({ "box": work_id, "path": note })).unwrap(), note.display().to_string());
    assert!(call("frame.pictureData", json!({ "path": note })).is_err());
    core.handed.hand(&[note.clone()]);
    let placed = call("engine.placed", json!({ "box": work_id, "path": note })).unwrap();
    assert!(placed.as_str().unwrap().starts_with(&paths.chat_home(&work_box).join("attachments").display().to_string()));
    let again = call("engine.placed", json!({ "box": work_id, "path": note })).unwrap();
    assert!(again.as_str().unwrap().ends_with("note 2.txt"));
    let kept = call("engine.savePictures", json!({ "box": work_id, "files": [{ "name": "a-1.png", "data": "AQID" }, { "name": "../x.png", "data": "AQID" }, { "name": "b.png", "data": null }, { "name": "a-1.png", "data": "AQID" }] })).unwrap();
    assert_eq!((kept[0]["state"].as_str(), kept[1]["state"].as_str(), kept[2]["state"].as_str(), kept[3]["state"].as_str()), (Some("saved"), Some("failed"), Some("missing"), Some("kept")));
    assert!(kept[0]["path"].as_str().unwrap().starts_with(&paths.temp(&work_box).display().to_string()) && kept[1]["path"].is_null());
    assert_eq!(call("store.previewCommand", json!({ "name": "Work", "id": null })).unwrap(), "gbox-work-2");
    assert_eq!(call("store.previewCommand", json!({ "name": "Work", "id": work_id })).unwrap(), "gbox-work");
    assert!(call("shell.openExternal", json!({ "url": "file:///etc/passwd" })).is_err());
    assert!(call("engine.openLink", json!({ "box": work_id, "url": "http://example.com" })).is_err());

    // Lock. The hidden box is gone from everything the interface can see or ask.
    events.lock().unwrap().clear();
    call("store.lockAll", json!({})).unwrap();
    let locked = state();
    let text = locked.to_string();
    assert_eq!(locked["boxes"].as_array().unwrap().len(), 1);
    assert!(!text.contains(&client_id) && !text.contains("Client") && !text.contains("gbox-client"), "a hidden, locked box is still mentioned: {text}");
    assert_eq!(locked["selection"], work_id);
    assert_eq!(locked["anyUnlocked"], false);
    assert!(!paths.bin_dir.join("gbox-client").exists(), "a locked box still has a terminal command");
    assert!(paths.bin_dir.join("gbox-work").exists());
    // Its engine was stopped, and nothing can be started, read or changed in it.
    assert!(call("engine.send", json!({ "process": client_engine, "object": {} })).is_err());
    for (name, args) in [("engine.start", json!({ "box": client_id, "arguments": [] })), ("engine.run", json!({ "box": client_id, "arguments": [] })),
                         ("engine.loadState", json!({ "box": client_id })), ("secrets.list", json!({ "box": client_id })),
                         ("secrets.set", json!({ "box": client_id, "name": "A", "value": "b" })), ("store.delete", json!({ "id": client_id })),
                         ("store.update", json!({ "id": client_id, "name": "x", "colorHex": "4C8DFF", "pin": { "remove": true } })),
                         ("terminal.open", json!({ "id": client_id })), ("store.trustCurrentAccount", json!({ "id": client_id }))] {
        let refused = call(name, args);
        assert_eq!(refused, Err("That box isn't open.".to_string()), "{name} got into a locked box");
    }
    // The same refusal as for a box that never existed, so nothing is given away.
    assert_eq!(call("secrets.list", json!({ "box": "NOT-A-BOX" })), Err("That box isn't open.".to_string()));
    call("store.select", json!({ "id": client_id })).unwrap();
    call("store.setTab", json!({ "id": client_id, "tab": "code" })).unwrap();
    call("store.open", json!({ "id": client_id })).unwrap();
    assert_eq!(state()["selection"], work_id);
    assert_eq!(state()["pendingOpen"], Value::Null);
    assert_eq!(call("store.boxesSharingAccount", json!({ "id": client_id })).unwrap(), json!([]));
    // The work box, which has no PIN, carries on.
    assert!(call("engine.send", json!({ "process": work_engine, "object": { "type": "echo", "n": 2 } })).is_ok());
    // Where the last session left off is remembered without the hidden box.
    assert!(!std::fs::read_to_string(paths.place_file()).unwrap().contains(&client_id));

    // Wrong PINs: five, then a cool-down during which even the right PIN is refused.
    for _ in 0..5 { assert_eq!(call("store.unlockAny", json!({ "pin": "0000" })).unwrap(), false); }
    let cooling = state();
    assert!(cooling["lockoutUntil"].as_i64().unwrap() > gbox::model::now_millis());
    assert_eq!(call("store.unlockAny", json!({ "pin": "4827" })).unwrap(), false);
    assert_eq!(state()["boxes"].as_array().unwrap().len(), 1);
    drop(core);

    // A fresh start: the hidden box stays out of sight until its PIN is entered, then comes back whole.
    let (core, events) = core_at(&home);
    let call = |name: &str, args: Value| core.call(name, &args);
    let state = || core.call("store.get", &json!({})).unwrap();
    assert_eq!(state()["boxes"].as_array().unwrap().len(), 1);
    assert_eq!(state()["selection"], work_id);
    assert_eq!(call("store.unlock", json!({ "id": client_id, "pin": "1111" })).unwrap(), false);
    assert_eq!(call("store.unlockAny", json!({ "pin": "4827" })).unwrap(), true);
    let open = state();
    assert_eq!(open["boxes"].as_array().unwrap().len(), 2);
    assert_eq!(open["selection"], client_id);
    assert_eq!(open["boxes"][1]["isHidden"], true);
    assert_eq!(open["boxes"][1]["locked"], false);
    assert!(paths.bin_dir.join("gbox-client").exists());
    // The Work box's secrets survived the restart; the engine gets them again.
    assert_eq!(call("secrets.list", json!({ "box": work_id })).unwrap()[0]["name"], "SERVICE_KEY");
    call("secrets.remove", json!({ "box": work_id, "name": "OTHER" })).unwrap();
    assert_eq!(call("secrets.list", json!({ "box": work_id })).unwrap().as_array().unwrap().len(), 1);

    // Editing: a rename moves the terminal command; a visible, PIN-protected box shows as locked, not hidden.
    call("store.update", json!({ "id": client_id, "name": "Client X", "colorHex": "FF8A4C", "pin": { "keep": true }, "hidden": false, "touchID": false, "glyph": null })).unwrap();
    assert!(paths.bin_dir.join("gbox-client-x").exists() && !paths.bin_dir.join("gbox-client").exists());
    assert!(call("store.update", json!({ "id": client_id, "name": "Client X", "colorHex": "FF8A4C", "pin": { "set": "12" } })).is_err());
    call("store.lockAll", json!({})).unwrap();
    let shown = state();
    assert_eq!(shown["boxes"].as_array().unwrap().len(), 2);
    assert_eq!(shown["boxes"][1]["locked"], true);
    assert!(shown["audits"].get(&client_id).is_none() && shown["engineStates"].get(&client_id).is_none());
    assert!(!paths.bin_dir.join("gbox-client-x").exists());
    // Opening a locked, visible box asks for its PIN and opens once it is given.
    call("store.open", json!({ "id": client_id })).unwrap();
    assert_eq!(state()["pendingOpen"], client_id);
    assert_eq!(call("store.unlock", json!({ "id": client_id, "pin": "4827" })).unwrap(), true);
    assert_eq!(state()["pendingOpen"], Value::Null);

    // The audit, read from the files themselves.
    core.store.refresh();
    let audited = state();
    let items = audited["audits"][&work_id].as_array().unwrap();
    let ids: Vec<&str> = items.iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["stores", "account", "pin", "folders", "links", "mcp", "terminal", "secrets", "import"]);
    assert!(items.iter().all(|i| i["state"] == "pass"), "{items:?}");
    let codex_items: Vec<&str> = audited["audits"][&client_id].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(codex_items, vec!["stores", "account", "pin", "folders", "links", "mcp", "terminal", "keychain", "suite"]);
    // Work reaches into Client: caught on the next look.
    std::os::unix::fs::symlink(paths.codex_home(&client_box), paths.claude_config(&work_box).join("peek")).unwrap();
    for _ in 0..6 { core.store.refresh(); }
    let caught = state();
    let links = caught["audits"][&work_id].as_array().unwrap().iter().find(|i| i["id"] == "links").unwrap().clone();
    assert_eq!(links["state"], "fail");
    std::fs::remove_file(paths.claude_config(&work_box).join("peek")).unwrap();

    // Two Codex boxes on one account are flagged, and a changed account too.
    core.call("engine.saveState", &json!({ "box": client_id, "state": { "signedIn": true, "account": "me@example.com" } })).unwrap();
    core.call("store.engineSignedIn", &json!({ "id": client_id, "name": "me@example.com" })).unwrap();
    let second = call("store.addBox", json!({ "name": "Side", "colorHex": "A78BFA", "suite": "codex" })).unwrap();
    let side_id = second["id"].as_str().unwrap().to_string();
    core.call("engine.saveState", &json!({ "box": side_id, "state": { "signedIn": true, "account": "me@example.com" } })).unwrap();
    let shared = state();
    assert_eq!(shared["signedIn"][&client_id], true);
    let account = shared["audits"][&client_id].as_array().unwrap().iter().find(|i| i["id"] == "account").unwrap().clone();
    assert_eq!(account["state"], "fail");
    assert_eq!(account["title"], "Account shared with Side");
    core.call("engine.saveState", &json!({ "box": client_id, "state": { "signedIn": true, "account": "other@example.com" } })).unwrap();
    assert_eq!(state()["accountChanged"][&client_id], true);
    call("store.trustCurrentAccount", json!({ "id": client_id })).unwrap();
    assert_eq!(state()["accountChanged"][&client_id], false);

    // Deleting a box takes its folder, its temp space and its command with it, and leaves the others alone.
    let started = call("engine.start", json!({ "box": side_id, "arguments": ["app-server"] })).unwrap();
    let side_engine = started["process"].as_str().unwrap().to_string();
    assert!(wait_for(&events, |(event, data)| event == "engine.message" && data["process"] == side_engine.as_str()).is_some());
    call("store.delete", json!({ "id": side_id })).unwrap();
    assert!(call("engine.send", json!({ "process": side_engine, "object": {} })).is_err());
    let after = state();
    assert_eq!(after["boxes"].as_array().unwrap().len(), 2);
    assert!(!after.to_string().contains(&side_id) && !paths.bin_dir.join("gbox-side").exists());
    assert!(!paths.boxes_dir().join(&side_id).exists());
    assert!(paths.box_root(&work_box).exists() && paths.secrets_file(&work_box).exists());

    // Closing GBox leaves no command behind for a PIN-protected box.
    core.store.shut_down();
    assert!(paths.bin_dir.join("gbox-work").exists() && !paths.bin_dir.join("gbox-client-x").exists());
    drop(core);
    let _ = std::fs::remove_dir_all(&home);
}
