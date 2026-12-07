//! Everything the interface may ask for, by name. The interface has no other way in.
//!
//! Every call names a box by its id, and every call that reads or runs anything inside a box first asks
//! the store whether that box is open (`usable`). A locked box, a hidden one and one that never existed
//! all get the same refusal.

use crate::engine::Emit;
use crate::model::{Paths, PinChange, Suite};
use crate::store::{Host, Store};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;

pub struct Core {
    pub store: Arc<Store>,
    pub emit: Emit,
    /// Files the person picked, pasted or dropped: the only ones a picture may be read from.
    pub handed: crate::frame::Handed,
}

fn text(args: &Value, key: &str) -> Result<String, String> {
    args.get(key).and_then(Value::as_str).map(String::from).ok_or_else(|| format!("Missing \"{key}\"."))
}
/// The box a call is about. The engine screens say "box", the shell says "id".
fn named(args: &Value) -> Result<String, String> {
    args.get("box").or_else(|| args.get("id")).and_then(Value::as_str).map(String::from).ok_or_else(|| "Missing \"box\".".to_string())
}
fn optional(args: &Value, key: &str) -> Option<String> { args.get(key).and_then(Value::as_str).map(String::from) }
fn flag(args: &Value, key: &str) -> bool { args.get(key).and_then(Value::as_bool).unwrap_or(false) }
fn strings(args: &Value, key: &str) -> Vec<String> {
    args.get(key).and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

use crate::rows::call as rows_call;

impl Core {
    pub fn new(paths: Paths, emit: Emit, host: Arc<dyn Host>, background: bool) -> Core {
        Core { store: Store::new(paths, emit.clone(), host, background), emit, handed: Default::default() }
    }

    pub fn paths(&self) -> &Paths { &self.store.paths }

    pub fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        let store = &self.store;
        let paths = &store.paths;
        match name {
            // MARK: Boxes
            "store.get" => Ok(store.snapshot()),
            "store.addBox" => {
                let suite = if optional(args, "suite").as_deref() == Some("codex") { Suite::Codex } else { Suite::Claude };
                store.add_box(&text(args, "name")?, &text(args, "colorHex")?, suite, optional(args, "pin").as_deref(),
                              flag(args, "hidden"), flag(args, "touchID"), optional(args, "glyph").as_deref())
            }
            "store.update" => {
                let change = match args.get("pin") {
                    Some(pin) if pin.get("remove").and_then(Value::as_bool) == Some(true) => PinChange::Remove,
                    Some(pin) if pin.get("set").and_then(Value::as_str).is_some() => PinChange::Set(pin["set"].as_str().unwrap_or_default().to_string()),
                    _ => PinChange::Keep,
                };
                // Left out keeps the tile as it is; null goes back to the first letter.
                let glyph = args.get("glyph").map(|g| g.as_str().map(String::from));
                store.update(&text(args, "id")?, &text(args, "name")?, &text(args, "colorHex")?, change, flag(args, "hidden"), flag(args, "touchID"), glyph)?;
                Ok(Value::Null)
            }
            "store.delete" => store.delete(&text(args, "id")?).map(|_| Value::Null),
            "store.select" => { store.select(&text(args, "id")?); Ok(Value::Null) }
            "store.setTab" => { store.set_tab(&text(args, "id")?, &text(args, "tab")?); Ok(Value::Null) }
            "store.selectAdjacent" => { store.select_adjacent(args.get("delta").and_then(Value::as_i64).unwrap_or(1)); Ok(Value::Null) }
            "store.unlock" => Ok(json!(store.unlock(&text(args, "id")?, &text(args, "pin")?))),
            "store.unlockAny" => Ok(json!(store.unlock_any(&text(args, "pin")?))),
            "store.unlockWithTouchID" => Ok(json!(store.unlock_with_hello(&text(args, "id")?))),
            "store.unlockAnyWithTouchID" => Ok(json!(store.unlock_any_with_hello())),
            "store.lockAll" => { store.lock_all(true); Ok(Value::Null) }
            "store.open" => { store.open(&text(args, "id")?); Ok(Value::Null) }
            "store.launch" => { store.launch(&text(args, "id")?); Ok(Value::Null) }
            "store.closeOthersAndOpen" => { store.close_others_and_open(&text(args, "id")?); Ok(Value::Null) }
            "store.quit" => { store.usable(&text(args, "id")?)?; store.quit(&text(args, "id")?); Ok(Value::Null) }
            "store.othersRunning" => Ok(json!(store.others_running(&text(args, "id")?))),
            "store.addToPath" => store.add_to_path().map(|_| Value::Null),
            "store.setWebPictures" => store.set_web_pictures(&text(args, "id")?, flag(args, "always")).map(|_| Value::Null),
            "store.trustCurrentAccount" => store.trust_current_account(&text(args, "id")?).map(|_| Value::Null),
            "store.boxesSharingAccount" => Ok(json!(store.boxes_sharing_account(&text(args, "id")?))),
            "store.engineSignedIn" => {
                let b = store.usable(&text(args, "id")?)?;
                store.engine_signed_in(&b.id, optional(args, "name").as_deref());
                Ok(Value::Null)
            }
            "terminal.open" => {
                let b = store.usable(&text(args, "id")?)?;
                crate::terminal::open_in_terminal(paths, &b).map(|_| Value::Null)
            }

            // MARK: Engines
            "engine.binary" => {
                let b = store.usable(&text(args, "box")?)?;
                Ok(json!(crate::engine::binary(paths, &b).map(|p| p.display().to_string())))
            }
            "engine.prepareFolders" => {
                let b = store.usable(&text(args, "box")?)?;
                crate::engine::prepare_folders(paths, &b);
                Ok(Value::Null)
            }
            "engine.start" => {
                let b = store.usable(&text(args, "box")?)?;
                if !crate::engine::start_allowed(b.kind(), &strings(args, "arguments")) { return Err("GBox doesn't start an engine that way.".into()); }
                let directory = optional(args, "directory").map(PathBuf::from).unwrap_or_else(|| paths.chat_home(&b));
                let process = store.engines.start(paths, &b, &strings(args, "arguments"), &directory, self.emit.clone())?;
                Ok(json!({ "process": process }))
            }
            "engine.send" => {
                let process = text(args, "process")?;
                // An engine only hears from the interface while its box is open.
                let owner = store.engines.owner(&process).ok_or("That engine isn't running.")?;
                store.usable(&owner)?;
                store.engines.send(&process, args.get("object").unwrap_or(&Value::Null));
                Ok(Value::Null)
            }
            "engine.stop" => { store.engines.stop(&text(args, "process")?); Ok(Value::Null) }
            "engine.run" => {
                let b = store.usable(&text(args, "box")?)?;
                if !crate::engine::run_allowed(b.kind(), &strings(args, "arguments")) { return Err("GBox doesn't run that in a box.".into()); }
                let (status, output) = crate::engine::run(paths, &b, &strings(args, "arguments"));
                Ok(json!({ "status": status, "output": output }))
            }
            "engine.loadState" => {
                let b = store.usable(&text(args, "box")?)?;
                Ok(crate::engine::load_state(paths, &b))
            }
            "engine.saveState" => {
                let b = store.usable(&text(args, "box")?)?;
                store.engine_state_saved(&b, args.get("state").unwrap_or(&Value::Null));
                Ok(Value::Null)
            }

            // MARK: A box's secrets. Values go in and are never sent back out.
            "secrets.list" => {
                let b = store.usable(&named(args)?)?;
                Ok(json!(crate::secrets::load(paths, &b).iter().map(|(name, value)| json!({ "name": name, "masked": crate::secrets::masked(value) })).collect::<Vec<_>>()))
            }
            "secrets.set" => {
                let b = store.usable(&named(args)?)?;
                let (name, value) = (text(args, "name")?.trim().to_string(), text(args, "value")?);
                let mut all = crate::secrets::load(paths, &b);
                match all.iter_mut().find(|(known, _)| *known == name) {
                    Some(entry) => entry.1 = value,
                    None => all.push((name, value)),
                }
                crate::secrets::save(paths, &b, &all).map(|_| Value::Null)
            }
            "secrets.remove" => {
                let b = store.usable(&named(args)?)?;
                let name = text(args, "name")?;
                let mut all = crate::secrets::load(paths, &b);
                all.retain(|(known, _)| *known != name);
                let outcome = crate::secrets::save(paths, &b, &all);
                store.refresh_extras();
                Ok(json!({ "problem": outcome.err() }))
            }
            "secrets.add" => {
                let b = store.usable(&named(args)?)?;
                let mut all = crate::secrets::load(paths, &b);
                // All of them, or none: one bad line saves nothing.
                for entry in args.get("entries").and_then(Value::as_array).cloned().unwrap_or_default() {
                    let name = entry.get("name").and_then(Value::as_str).unwrap_or_default().trim().to_string();
                    let value = entry.get("value").and_then(Value::as_str).unwrap_or_default().to_string();
                    if let Some(problem) = crate::secrets::name_problem(&name).or_else(|| crate::secrets::value_problem(&value)) {
                        return Ok(json!({ "problem": problem }));
                    }
                    all.retain(|(known, _)| *known != name);
                    all.push((name, value));
                }
                let outcome = crate::secrets::save(paths, &b, &all);
                store.refresh_extras();
                Ok(json!({ "problem": outcome.err() }))
            }
            "secrets.import" => {
                let b = store.usable(&named(args)?)?;
                let (found, skipped) = crate::secrets::parse(&text(args, "text")?);
                let mut all = crate::secrets::load(paths, &b);
                let added = found.len();
                for (name, value) in found {
                    all.retain(|(known, _)| *known != name);
                    all.push((name, value));
                }
                crate::secrets::save(paths, &b, &all)?;
                Ok(json!({ "added": added, "skipped": skipped }))
            }
            // MARK: What the Chat and Code screens ask of a box's engine
            "engine.chatHome" => {
                let b = store.usable(&text(args, "box")?)?;
                crate::engine::prepare_folders(paths, &b);
                Ok(json!(paths.chat_home(&b).display().to_string()))
            }
            "engine.folders" => { store.usable(&text(args, "box")?)?; Ok(crate::engine::folders(&strings(args, "paths"))) }
            "engine.placed" => {
                let b = store.usable(&text(args, "box")?)?;
                let path = text(args, "path")?;
                // Only a file the person picked, pasted or dropped is ever copied into a box.
                if !self.handed.has(&PathBuf::from(&path)) { return Ok(json!(path)); }
                Ok(json!(crate::engine::placed(paths, &b, &path)))
            }
            "engine.codexPicture" => {
                let b = store.usable(&text(args, "box")?)?;
                Ok(json!(crate::engine::codex_picture(paths, &b, &text(args, "data")?, optional(args, "mediaType").as_deref().unwrap_or("image/png"))))
            }
            "engine.savePictures" => {
                let b = store.usable(&text(args, "box")?)?;
                Ok(crate::engine::save_pictures(paths, &b, args.get("files").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])))
            }
            // Pictures are scaled in the page (the composer does it); the core has nothing to add.
            "attachment.picture" => Ok(Value::Null),
            "engine.signIn" => {
                let b = store.usable(&text(args, "box")?)?;
                store.engines.sign_in(paths, &b, self.emit.clone()).map(|login| json!({ "login": login }))
            }
            "engine.cancelSignIn" => { store.engines.cancel_sign_in(&text(args, "login")?); Ok(Value::Null) }
            "engine.openLink" | "shell.openExternal" | "rows.openLink" => {
                if name != "shell.openExternal" { store.usable(&text(args, "box")?)?; }
                let url = text(args, "url")?;
                let secure = url.starts_with("https://") || (name != "engine.openLink" && url.starts_with("http://"));
                if !secure || url.chars().any(|c| c.is_control() || c == '"' || c == ' ') { return Err("GBox only opens web addresses.".into()); }
                crate::frame::open_in_browser(&url);
                Ok(Value::Null)
            }
            "engine.robloxStudioMCP" => Ok(json!(crate::engine::roblox_studio_mcp())),
            "transcripts.files" => {
                let b = store.usable(&text(args, "box")?)?;
                Ok(json!({ "files": crate::engine::transcript_files(paths, &b), "imported": crate::importer::records(paths, &b) }))
            }
            "transcripts.lines" => {
                let b = store.usable(&text(args, "box")?)?;
                crate::engine::transcript_lines(paths, &b, &text(args, "file")?, args.get("maxBytes").and_then(Value::as_u64).unwrap_or(200_000)).map(Value::String)
            }
            "transcripts.lastLines" => {
                let b = store.usable(&text(args, "box")?)?;
                crate::engine::transcript_last_lines(paths, &b, &text(args, "file")?, args.get("maxBytes").and_then(Value::as_u64).unwrap_or(24_000_000))
            }
            "codex.ask" => {
                let b = store.usable(&text(args, "box")?)?;
                let method = text(args, "method")?;
                if b.kind() != Suite::Codex || !["account/read", "account/logout", "thread/list"].contains(&method.as_str()) { return Err("GBox doesn't ask Codex that.".into()); }
                let seconds = args.get("timeout").and_then(Value::as_f64).unwrap_or(20.0).clamp(1.0, 60.0);
                let params = args.get("params").filter(|p| !p.is_null()).cloned();
                Ok(crate::engine::codex_ask(paths, &b, &method, params, std::time::Duration::from_secs_f64(seconds)).unwrap_or(Value::Null))
            }
            "codex.holdsSignIn" => { let b = store.usable(&text(args, "box")?)?; Ok(json!(paths.codex_home(&b).join("auth.json").exists())) }
            "codex.hasSessions" => { let b = store.usable(&text(args, "box")?)?; Ok(json!(paths.codex_home(&b).join("sessions").exists())) }
            "codex.readConfig" => {
                let b = store.usable(&text(args, "box")?)?;
                let file = paths.codex_config(&b);
                let small = std::fs::metadata(&file).map(|m| m.len() <= 1_000_000).unwrap_or(false);
                Ok(json!(if small { std::fs::read_to_string(&file).ok() } else { None }))
            }
            "codex.pinStores" => {
                let b = store.usable(&text(args, "box")?)?;
                if b.kind() == Suite::Codex { crate::engine::pin_stores(paths, &b); }
                Ok(Value::Null)
            }

            // MARK: A box's own folder and settings files
            "box.reveal" => {
                let b = store.usable(&text(args, "id")?)?;
                crate::frame::show_in_file_manager(&paths.box_root(&b));
                Ok(Value::Null)
            }
            "box.editCodexConfig" | "box.editDesktopMCP" => {
                let b = store.usable(&text(args, "id")?)?;
                let file = if name == "box.editCodexConfig" {
                    if b.kind() != Suite::Codex { return Err("Only a Codex box has Codex settings.".into()); }
                    crate::engine::make_private_dir(&paths.codex_home(&b));
                    let file = paths.codex_config(&b);
                    if !file.exists() { crate::engine::pin_stores(paths, &b); }
                    file
                } else {
                    if b.kind() != Suite::Claude { return Err("Only a Claude box has the Claude app's settings.".into()); }
                    let file = paths.desktop_mcp_config(&b);
                    if !file.exists() { crate::engine::write_private(&file, b"{\n  \"mcpServers\": {}\n}\n").map_err(|e| e.to_string())?; }
                    file
                };
                crate::frame::open_in_text_editor(&file);
                Ok(Value::Null)
            }
            "store.previewCommand" => {
                let own = optional(args, "id");
                let taken = store.all_boxes().into_iter().filter(|b| Some(&b.id) != own.as_ref()).map(|b| b.slug).collect();
                Ok(json!(format!("gbox-{}", crate::model::slug::make(&text(args, "name")?, &taken))))
            }

            // MARK: Bringing a conversation over from the regular Claude app
            "import.load" => {
                let b = store.usable(&text(args, "id")?)?;
                Ok(crate::importer::load(paths, &b, &store.all_boxes(), &store.concealed()))
            }
            "import.records" => { let b = store.usable(&text(args, "id")?)?; Ok(crate::importer::records(paths, &b)) }
            "import.run" => {
                let b = store.usable(&text(args, "id")?)?;
                let session = text(args, "session")?;
                let (emit, id, named) = (self.emit.clone(), b.id.clone(), session.clone());
                let progress = move |fraction: f64| emit("import.progress", json!({ "id": id, "session": named, "fraction": fraction }));
                let record = crate::importer::run(paths, &b, &store.all_boxes(), &store.concealed(), &session, &progress)?;
                store.refresh_extras();
                Ok(record)
            }

            // MARK: Chat and Code, and the PC around them
            "frame.gitBranch" => Ok(json!(crate::frame::git_branch(&PathBuf::from(text(args, "folder")?)))),
            "frame.pictureData" => crate::frame::picture_data(&self.handed, &PathBuf::from(text(args, "path")?)),
            "frame.clipboardFiles" => Ok(self.handed.hand(&crate::frame::clipboard_files())),
            "frame.showInFileManager" => {
                let path = text(args, "path")?;
                // Only a folder an open box is working in, or has worked in.
                let known = store.open_boxes().iter().any(|b| crate::frame::known_folders(&crate::engine::load_state(paths, b)).contains(&path));
                if !known || !PathBuf::from(&path).is_dir() { return Err("GBox only shows a box's own working folders.".into()); }
                crate::frame::show_in_file_manager(&PathBuf::from(path));
                Ok(Value::Null)
            }
            "frame.savedMCP" => {
                let b = store.usable(&text(args, "box")?)?;
                let mut names: Vec<String> = if b.kind() == Suite::Codex {
                    crate::engine::saved_mcp(paths, &b).into_iter().map(|(name, _)| name).collect()
                } else {
                    crate::audit::mcp_servers(&paths.code_config(&b)).into_keys().collect()
                };
                names.sort();
                names.dedup();
                Ok(json!(names))
            }
            _ if name.starts_with("rows.") => {
                let b = store.usable(&text(args, "box")?)?;
                rows_call(paths, &b, &store.all_boxes(), name, args).unwrap_or_else(|| Err(format!("GBox doesn't know \"{name}\".")))
            }
            _ => Err(format!("GBox doesn't know \"{name}\".")),
        }
    }
}
