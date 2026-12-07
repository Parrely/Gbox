//! Copies sessions from the regular Claude app into one box. Ported from Importer.swift.
//!
//! One way only: nothing here writes outside that box, a session or its folder can be in one box only, and a
//! session made under another box's account is refused. It reads the regular Claude app's own folders
//! (`Paths::default_claude_data`, `Paths::default_claude_config`) and the boxes' own records, and nothing else:
//! the page names a box and a session id, and the id is only ever matched against what was found here.

use crate::audit::directory_size;
use crate::engine;
use crate::model::{iso_now, millis_from_iso, BoxProfile, Paths, Suite};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

/// A session of the regular Claude app that could be copied into a box.
#[derive(Clone, Debug)]
struct Candidate {
    /// Claude Code's own id for the conversation.
    id: String,
    title: String,
    /// The Claude account it was made under, lower case.
    account: String,
    /// The folder it worked in, as the Claude app wrote it.
    folder: String,
    /// True when the folder is one the Claude app made for a "No folder" session.
    scratch: bool,
    folder_exists: bool,
    transcript: PathBuf,
    bytes: u64,
    /// Milliseconds since 1970.
    last_active: f64,
    archived: bool,
}

/// Why an import was refused. The words are the Mac app's.
#[derive(Debug, PartialEq)]
enum ImportError {
    UnknownBox,
    /// The session was made under an account another box uses. The name is None for a hidden box.
    OtherBoxAccount(Option<String>),
    /// The session, or its folder, is already in another box. The name is None for a hidden box.
    InAnotherBox(Option<String>),
    OtherBoxFolder,
    Missing,
    AlreadyImported,
    NoRoom,
    Failed(String),
}

impl ImportError {
    fn message(&self) -> String {
        const UNNAMED: &str = "That session can't be imported into this box.";
        match self {
            ImportError::UnknownBox => "That box no longer exists.".into(),
            ImportError::OtherBoxAccount(Some(name)) => format!("That session belongs to the account {name} uses, so it stays out of this box."),
            ImportError::InAnotherBox(Some(name)) => format!("Already in {name}. A session and its folder live in one box only."),
            ImportError::OtherBoxAccount(None) | ImportError::InAnotherBox(None) => UNNAMED.into(),
            ImportError::OtherBoxFolder => "That session's folder belongs to another box.".into(),
            ImportError::Missing => "The conversation file is no longer there.".into(),
            ImportError::AlreadyImported => "Already imported.".into(),
            ImportError::NoRoom => "Not enough free disk space.".into(),
            ImportError::Failed(why) => why.clone(),
        }
    }
}

// MARK: Paths, compared safely

/// A path with its `.` and `..` worked out, without touching the disk.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => { out.pop(); }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The same path however it was written: no `\\?\` prefix, no trailing slash, and on Windows one kind of
/// slash and one case.
fn key(path: &Path) -> String {
    let text = lexical(path).display().to_string();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text).to_string();
    let text = if cfg!(windows) { text.replace('/', "\\").to_lowercase() } else { text };
    let trimmed = text.trim_end_matches(std::path::MAIN_SEPARATOR);
    if trimmed.is_empty() { text } else { trimmed.to_string() }
}

/// True when `target` is `root` or somewhere under it, going by the names alone.
fn inside(target: &Path, root: &Path) -> bool {
    let (target, root) = (key(target), key(root));
    target == root || target.strip_prefix(&root).map(|rest| rest.starts_with(std::path::MAIN_SEPARATOR)).unwrap_or(false)
}

/// True when `target` really is under `root` on disk, whatever links lie on the way.
fn really_inside(target: &Path, root: &Path) -> bool {
    match (std::fs::canonicalize(target), std::fs::canonicalize(root)) {
        (Ok(target), Ok(root)) => inside(&target, &root),
        _ => false,
    }
}

/// A name from outside that is safe to use as one file name: a session id is letters, digits, `-` and `_`.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_object(file: &Path) -> Map<String, Value> {
    std::fs::read(file).ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default()
}

// MARK: Keeping boxes apart

/// Another box that already holds something. A hidden, locked box is never named.
#[derive(Clone, Debug, PartialEq)]
struct Owner {
    name: Option<String>,
}

/// What the other boxes hold or own, read from their own files.
#[derive(Default)]
struct Elsewhere {
    sessions: HashMap<String, Owner>,
    /// By `key` of the folder, with the path as it was recorded.
    folders: HashMap<String, (String, Owner)>,
    accounts: HashMap<String, Owner>,
}

impl Elsewhere {
    fn folder(&self, path: &str) -> Option<&Owner> {
        self.folders.get(&key(Path::new(path))).map(|(_, owner)| owner)
    }
}

/// Notes who holds something. A hidden box's hold is never replaced by a visible one's, so nothing tied to
/// a hidden box is ever shown under another box's name.
fn hold<K: std::hash::Hash + Eq, V>(map: &mut HashMap<K, V>, at: K, value: V, owner: impl Fn(&V) -> &Owner) {
    if map.get(&at).map(|seen| owner(seen).name.is_none()).unwrap_or(false) { return; }
    map.insert(at, value);
}

/// Every Claude account a box is known to use: the one it was set up with, its desktop app's, and its Chat
/// and Code sign-in.
fn accounts(paths: &Paths, b: &BoxProfile) -> HashSet<String> {
    let mut out = HashSet::new();
    if let Some(pinned) = &b.pinned_account { out.insert(pinned.to_lowercase()); }
    if let Some(desktop) = read_object(&paths.data(b).join("config.json")).get("lastKnownAccountUuid").and_then(Value::as_str) {
        out.insert(desktop.to_lowercase());
    }
    if let Some(engine) = read_object(&paths.code_config(b)).get("oauthAccount").and_then(|o| o.get("accountUuid")).and_then(Value::as_str) {
        out.insert(engine.to_lowercase());
    }
    out.remove("");
    out
}

fn elsewhere(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], concealed: &HashSet<String>) -> Elsewhere {
    let mut out = Elsewhere::default();
    for other in all.iter().filter(|other| other.id != b.id) {
        let owner = Owner { name: if concealed.contains(&other.id) { None } else { Some(other.name.clone()) } };
        for record in stored(paths, other) {
            let text = |name: &str| record.get(name).and_then(Value::as_str).unwrap_or("").to_string();
            if !text("session").is_empty() { hold(&mut out.sessions, text("session"), owner.clone(), |o| o); }
            for folder in [text("source"), text("folder")] {
                if !folder.is_empty() { hold(&mut out.folders, key(Path::new(&folder)), (folder, owner.clone()), |pair| &pair.1); }
            }
        }
        for account in accounts(paths, other) { hold(&mut out.accounts, account, owner.clone(), |o| o); }
    }
    // An account this box uses itself is its own, even if another box is on it too.
    for account in accounts(paths, b) { out.accounts.remove(&account); }
    out
}

// MARK: What can be imported

/// The name Claude Code gives a folder's history directory: every character that is not an ASCII letter or
/// digit becomes `-`, one per UTF-16 unit, as Claude Code (JavaScript) counts them.
///
/// Windows: this is the Mac rule applied to the Windows path as it is written, so `C:\Users\me\app` gives
/// `C--Users-me-app`. That matches what Claude Code is understood to do on Windows, but it was not checked
/// against a real Windows install; if the rule there differs (for one, very long paths may be shortened),
/// this one function is the place to change.
pub fn project_name(path: &str) -> String {
    path.encode_utf16()
        .map(|unit| match u8::try_from(unit) {
            Ok(byte) if byte.is_ascii_alphanumeric() => byte as char,
            _ => '-',
        })
        .collect()
}

/// The account the regular Claude app is signed in to right now.
fn current_account(paths: &Paths) -> Option<String> {
    read_object(&paths.default_claude_data.join("config.json")).get("lastKnownAccountUuid").and_then(Value::as_str).map(str::to_lowercase)
}

/// The real folders directly inside one. Links are not folders here.
fn dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    entries.flatten().filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false)).map(|entry| entry.path()).collect()
}

/// Every session the regular Claude app has a conversation file for, newest first.
fn candidates(paths: &Paths) -> Vec<Candidate> {
    let sessions = paths.default_claude_data.join("claude-code-sessions");
    let scratch_root = paths.default_claude_data.join("scratch-workspaces");
    let code_home = &paths.default_claude_config;
    let mut out: HashMap<String, Candidate> = HashMap::new();
    for account in dirs(&sessions) {
        let account_name = account.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        for org in dirs(&account) {
            let Ok(entries) = std::fs::read_dir(&org) else { continue };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.starts_with("local_") || !name.ends_with(".json") { continue; }
                if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) { continue; }
                let record = read_object(&entry.path());
                let text = |name: &str| record.get(name).and_then(Value::as_str).unwrap_or("");
                let (id, cwd) = (text("cliSessionId"), text("cwd"));
                // The id becomes a file name and the folder a place on disk, so neither is taken on trust.
                if !safe_id(id) || cwd.is_empty() || !Path::new(cwd).is_absolute() { continue; }
                let transcript = code_home.join("projects").join(project_name(cwd)).join(format!("{id}.jsonl"));
                let Ok(meta) = std::fs::symlink_metadata(&transcript) else { continue };
                if !meta.is_file() || meta.len() == 0 || !really_inside(&transcript, code_home) { continue; }
                let title = text("title").trim();
                let folder = Path::new(cwd);
                let candidate = Candidate {
                    id: id.to_string(),
                    title: if title.is_empty() { "Untitled session".to_string() } else { title.to_string() },
                    account: account_name.clone(),
                    folder: cwd.to_string(),
                    scratch: inside(folder, &scratch_root) && key(folder) != key(&scratch_root),
                    folder_exists: folder.is_dir(),
                    transcript,
                    bytes: meta.len(),
                    last_active: record.get("lastActivityAt").and_then(Value::as_f64).unwrap_or(0.0),
                    archived: record.get("isArchived").and_then(Value::as_bool).unwrap_or(false),
                };
                if out.get(id).map(|seen| seen.last_active >= candidate.last_active).unwrap_or(false) { continue; }
                out.insert(id.to_string(), candidate);
            }
        }
    }
    let mut found: Vec<Candidate> = out.into_values().collect();
    found.sort_by(|a, b| b.last_active.total_cmp(&a.last_active).then_with(|| a.id.cmp(&b.id)));
    found
}

/// How much of a folder would be copied: everything but its build output.
fn copy_size(folder: &Path) -> u64 {
    directory_size(folder).saturating_sub(directory_size(&folder.join(".build")))
}

// MARK: What has been imported

/// The box's records as they are kept on disk: `{account, date, folder, session, source, title}`, the Mac app's fields.
fn stored(paths: &Paths, b: &BoxProfile) -> Vec<Value> {
    std::fs::read(paths.imports_file(b)).ok()
        .and_then(|data| serde_json::from_slice::<Vec<Value>>(&data).ok())
        .map(|list| list.into_iter().filter(|one| one.get("session").map(Value::is_string).unwrap_or(false)).collect())
        .unwrap_or_default()
}

/// A record as the interface wants it.
fn shown(record: &Value) -> Value {
    let text = |name: &str| record.get(name).and_then(Value::as_str).unwrap_or("").to_string();
    json!({ "session": text("session"), "title": text("title"), "source": text("source"), "folder": text("folder"),
            "importedAt": millis_from_iso(&text("date")) })
}

fn save(paths: &Paths, b: &BoxProfile, records: &[Value]) -> std::io::Result<()> {
    engine::write_private(&paths.imports_file(b), &serde_json::to_vec_pretty(records).unwrap_or_default())
}

/// What has been imported into this box: `[{session, title, source, folder, importedAt}]`.
pub fn records(paths: &Paths, b: &BoxProfile) -> Value {
    if b.kind() != Suite::Claude { return json!([]); }
    Value::Array(stored(paths, b).iter().map(shown).collect())
}

// MARK: What the import sheet shows

/// What the import sheet needs: `{candidates, folderBytes, imported, currentAccount, elsewhere, ownAccounts}`.
/// Anything tied to a box in `concealed` (hidden and locked) is left out, so the list never hints that it exists.
pub fn load(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], concealed: &HashSet<String>) -> Value {
    if b.kind() != Suite::Claude {
        // Sessions come from the regular Claude app, so they only fit a Claude box.
        return json!({ "candidates": [], "folderBytes": {}, "imported": [], "currentAccount": null,
                       "elsewhere": { "sessions": {}, "folders": {}, "accounts": {} }, "ownAccounts": [] });
    }
    let others = elsewhere(paths, b, all, concealed);
    let mut own: Vec<String> = accounts(paths, b).into_iter().collect();
    own.sort();
    let hidden_tie = |candidate: &Candidate| {
        [others.accounts.get(&candidate.account), others.sessions.get(&candidate.id), others.folder(&candidate.folder)]
            .into_iter().flatten().any(|owner| owner.name.is_none())
    };
    let found: Vec<Candidate> = candidates(paths).into_iter().filter(|candidate| !hidden_tie(candidate)).collect();

    let named = |owner: &Owner| owner.name.as_ref().map(|name| json!({ "name": name }));
    let (mut sessions, mut folders, mut account_owners, mut sizes) = (Map::new(), Map::new(), Map::new(), Map::new());
    for (id, owner) in &others.sessions { if let Some(name) = named(owner) { sessions.insert(id.clone(), name); } }
    for (path, owner) in others.folders.values() { if let Some(name) = named(owner) { folders.insert(path.clone(), name); } }
    for (account, owner) in &others.accounts { if let Some(name) = named(owner) { account_owners.insert(account.clone(), name); } }
    for candidate in &found {
        // The page looks a folder up by the candidate's own spelling of it.
        if let Some(name) = others.folder(&candidate.folder).and_then(named) { folders.insert(candidate.folder.clone(), name); }
        if candidate.scratch && candidate.folder_exists { sizes.insert(candidate.id.clone(), json!(copy_size(Path::new(&candidate.folder)))); }
    }
    json!({
        "candidates": found.iter().map(|c| json!({
            "id": c.id, "title": c.title, "account": c.account, "folder": c.folder, "scratch": c.scratch,
            "folderExists": c.folder_exists, "bytes": c.bytes, "lastActive": c.last_active as i64, "archived": c.archived,
        })).collect::<Vec<_>>(),
        "folderBytes": sizes,
        "imported": stored(paths, b).iter().filter_map(|r| r.get("session").and_then(Value::as_str).map(str::to_string)).collect::<Vec<_>>(),
        "currentAccount": current_account(paths),
        "elsewhere": { "sessions": sessions, "folders": folders, "accounts": account_owners },
        "ownAccounts": own,
    })
}

// MARK: Importing

/// Copies one session into `b` and nowhere else, and answers its record `{session, title, source, folder,
/// importedAt}`. `session` is only looked up among the sessions found in the regular Claude app. Refused when
/// the session was made under another box's account, or when it or its folder is already in another box.
/// The original is never changed.
pub fn run(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], concealed: &HashSet<String>, session: &str,
           progress: &dyn Fn(f64)) -> Result<Value, String> {
    import(paths, b, all, concealed, session, progress).map(|record| shown(&record)).map_err(|error| error.message())
}

fn import(paths: &Paths, b: &BoxProfile, all: &[BoxProfile], concealed: &HashSet<String>, session: &str,
          progress: &dyn Fn(f64)) -> Result<Value, ImportError> {
    if !all.iter().any(|one| one.id == b.id) { return Err(ImportError::UnknownBox); }
    // Sessions come from the regular Claude app, so they only fit a Claude box.
    if b.kind() != Suite::Claude { return Err(ImportError::InAnotherBox(None)); }
    let Some(candidate) = candidates(paths).into_iter().find(|candidate| candidate.id == session) else { return Err(ImportError::Missing) };
    let others = elsewhere(paths, b, all, concealed);
    if let Some(owner) = others.accounts.get(&candidate.account) { return Err(ImportError::OtherBoxAccount(owner.name.clone())); }
    if let Some(owner) = others.sessions.get(&candidate.id).or_else(|| others.folder(&candidate.folder)) {
        return Err(ImportError::InAnotherBox(owner.name.clone()));
    }
    let source_folder = PathBuf::from(&candidate.folder);
    if !candidate.scratch && inside(&source_folder, &paths.root) { return Err(ImportError::OtherBoxFolder); }
    if !std::fs::symlink_metadata(&candidate.transcript).map(|meta| meta.is_file()).unwrap_or(false) { return Err(ImportError::Missing); }
    let mut records = stored(paths, b);
    let field = |record: &Value, name: &str| record.get(name).and_then(Value::as_str).unwrap_or("").to_string();
    if records.iter().any(|record| field(record, "session") == candidate.id) { return Err(ImportError::AlreadyImported); }

    // Room for the files and the conversation, with a margin left over.
    let companion = candidate.transcript.with_extension("");
    let wanted = candidate.bytes + directory_size(&companion)
        + if candidate.scratch && candidate.folder_exists { copy_size(&source_folder) } else { 0 };
    let box_root = paths.box_root(b);
    engine::make_private_dir(&box_root);
    if let Some(free) = free_space(&box_root) {
        if free < wanted + 2_000_000_000 { return Err(ImportError::NoRoom); }
    }

    // 1. The files. A session the Claude app kept in its own folder is copied into the box,
    //    because that folder disappears with the session. A real project folder is used where it is.
    let mut destination = source_folder.clone();
    let mut made_folder: Option<PathBuf> = None;
    let moves = candidate.scratch || !candidate.folder_exists;
    if moves {
        let imported = paths.imported(b);
        let prior = records.iter()
            .filter(|record| key(Path::new(&field(record, "source"))) == key(&source_folder))
            .map(|record| PathBuf::from(field(record, "folder")))
            .find(|folder| folder.is_dir() && inside(folder, &imported) && really_inside(folder, &box_root));
        if let Some(prior) = prior {
            destination = prior;
        } else {
            engine::make_private_dir(&imported);
            destination = fresh_folder(&candidate.title, &imported);
            let copied = (|| -> std::io::Result<()> {
                std::fs::create_dir(&destination)?;
                private_dir(&destination);
                if !really_inside(&destination, &box_root) { return Err(std::io::Error::other("the box's folder leads somewhere else")); }
                if candidate.folder_exists {
                    // Only the Claude app's own scratch folders are ever copied, and only where they really are.
                    let scratch_root = paths.default_claude_data.join("scratch-workspaces");
                    if !really_inside(&source_folder, &scratch_root) { return Err(std::io::Error::other("the folder is not the Claude app's own")); }
                    copy_tree(&source_folder, &destination, true)?;
                }
                Ok(())
            })();
            if let Err(error) = copied {
                let _ = std::fs::remove_dir_all(&destination);
                return Err(ImportError::Failed(format!("Couldn't copy the files: {error}")));
            }
            made_folder = Some(destination.clone());
        }
    }
    progress(0.15);

    // 2. The conversation, into this box's own history and nowhere else.
    let destination_text = destination.display().to_string();
    let project = paths.claude_config(b).join("projects").join(project_name(&destination_text));
    let target = project.join(format!("{}.jsonl", candidate.id));
    let conversation = (|| -> Result<(), ImportError> {
        let failed = |error: std::io::Error| ImportError::Failed(format!("Couldn't copy the conversation: {error}"));
        if std::fs::symlink_metadata(&target).is_ok() { return Err(ImportError::AlreadyImported); }
        engine::make_private_dir(&paths.claude_config(b));
        std::fs::create_dir_all(&project).map_err(failed)?;
        private_dir(&project);
        if !really_inside(&project, &box_root) { return Err(failed(std::io::Error::other("the box's folder leads somewhere else"))); }
        let (old, new) = if moves { (cwd_field(&candidate.folder), cwd_field(&destination_text)) } else { (Vec::new(), Vec::new()) };
        let mut input = std::fs::File::open(&candidate.transcript).map_err(failed)?;
        let mut output = create_private(&target).map_err(|_| ImportError::Failed("Couldn't write into the box.".into()))?;
        let total = candidate.bytes;
        copy_transcript(&mut input, &mut output, &old, &new, 4 << 20, &|done| {
            progress(0.15 + 0.75 * if total > 0 { (done as f64 / total as f64).min(1.0) } else { 1.0 });
        }).map_err(failed)?;
        // Keep its place in time, so imports list in the order they were last used.
        if let Ok(used) = std::fs::metadata(&candidate.transcript).and_then(|meta| meta.modified()) { let _ = output.set_modified(used); }
        drop(output);
        // What the session saved beside its conversation, and the folder's memory.
        let own_companion = project.join(&candidate.id);
        if is_real_dir(&companion) && std::fs::symlink_metadata(&own_companion).is_err() && std::fs::create_dir(&own_companion).is_ok() {
            private_dir(&own_companion);
            let _ = copy_tree(&companion, &own_companion, false);
        }
        let memory = candidate.transcript.parent().map(|parent| parent.join("memory")).unwrap_or_default();
        let own_memory = project.join("memory");
        if is_real_dir(&memory) && std::fs::symlink_metadata(&own_memory).is_err() && std::fs::create_dir(&own_memory).is_ok() {
            private_dir(&own_memory);
            let _ = copy_tree(&memory, &own_memory, false);
        }
        remove_links_leaving(&project);
        Ok(())
    })();
    if let Err(error) = conversation {
        if error != ImportError::AlreadyImported { let _ = std::fs::remove_file(&target); }
        if let Some(made) = &made_folder { let _ = std::fs::remove_dir_all(made); }
        return Err(error);
    }
    progress(0.95);

    // 3. Remember it, and make the folder easy to find in the Code tab.
    let record = json!({ "account": candidate.account, "date": iso_now(), "folder": destination_text, "session": candidate.id,
                         "source": candidate.folder, "title": candidate.title });
    records.push(record.clone());
    let _ = save(paths, b, &records);
    let mut state = engine::load_state(paths, b);
    if let Some(object) = state.as_object_mut() {
        let mut recent = vec![json!(destination_text)];
        if let Some(before) = object.get("recentFolders").and_then(Value::as_array) {
            recent.extend(before.iter().filter(|one| one.as_str() != Some(destination_text.as_str())).cloned());
        }
        recent.truncate(12);
        object.insert("recentFolders".into(), Value::Array(recent));
        if !object.get("codeFolder").map(Value::is_string).unwrap_or(false) { object.insert("codeFolder".into(), json!(destination_text)); }
    }
    engine::save_state(paths, b, &state);
    progress(1.0);
    Ok(record)
}

/// `"cwd":"…"` exactly as Claude Code writes it on each line of a conversation.
fn cwd_field(path: &str) -> Vec<u8> {
    format!("\"cwd\":\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\"")).into_bytes()
}

/// Names Windows keeps for devices, which can't be folders.
fn reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()))
}

/// A new folder in `parent` named after the session: plain letters, digits, `-`, `_`, `.` and single spaces only.
fn fresh_folder(title: &str, parent: &Path) -> PathBuf {
    let mut name = String::new();
    for ch in title.chars().filter(char::is_ascii) {
        if ch.is_ascii_alphanumeric() || "-_.".contains(ch) {
            name.push(ch);
        } else if ch == ' ' && !name.is_empty() && !name.ends_with(' ') {
            name.push(' ');
        }
    }
    let mut name = name.chars().take(40).collect::<String>().trim_matches(|c| c == ' ' || c == '.').to_string();
    if name.is_empty() || reserved(&name) { name = "Session".into(); }
    let mut candidate = parent.join(&name);
    let mut n = 2;
    while std::fs::symlink_metadata(&candidate).is_ok() {
        candidate = parent.join(format!("{name} {n}"));
        n += 1;
    }
    candidate
}

/// True for a folder that is really there, not a link to one.
fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).map(|meta| meta.is_dir()).unwrap_or(false)
}

/// Owner-only. On Windows a new folder takes the box folder's own owner-only rule.
fn private_dir(dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    let _ = dir;
}

/// A new file only this account can read. Never writes over, or through, something already there.
fn create_private(file: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(file)
}

/// Copies a folder's contents into a folder that is already there. Links of every kind (symbolic links, and
/// on Windows junctions) are left out, so nothing is ever read from, or left pointing, outside the folder.
/// `skip_build` leaves out the top folder's build output.
fn copy_tree(source: &Path, destination: &Path, skip_build: bool) -> std::io::Result<()> {
    let mut pending = vec![(source.to_path_buf(), destination.to_path_buf(), skip_build)];
    while let Some((from, to, top)) = pending.pop() {
        for entry in std::fs::read_dir(&from)? {
            let entry = entry?;
            let name = entry.file_name();
            // A name is one plain part of a path, or it is not copied.
            let mut parts = Path::new(&name).components();
            if !matches!((parts.next(), parts.next()), (Some(Component::Normal(_)), None)) { continue; }
            if top && name == ".build" { continue; }
            let kind = entry.file_type()?;
            if kind.is_symlink() { continue; }
            let target = to.join(&name);
            if kind.is_dir() {
                std::fs::create_dir(&target)?;
                private_dir(&target);
                pending.push((entry.path(), target, false));
            } else if kind.is_file() {
                let mut input = std::fs::File::open(entry.path())?;
                let mut output = create_private(&target)?;
                std::io::copy(&mut input, &mut output)?;
                let meta = entry.metadata()?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    // Still the owner's alone, and still runnable if it was.
                    let _ = output.set_permissions(std::fs::Permissions::from_mode(meta.permissions().mode() & 0o700 | 0o600));
                }
                if let Ok(used) = meta.modified() { let _ = output.set_modified(used); }
            }
        }
    }
    Ok(())
}

/// Removes links under `root` that lead anywhere outside it.
fn remove_links_leaving(root: &Path) {
    let mut roots = vec![lexical(root)];
    if let Ok(real) = std::fs::canonicalize(root) { roots.push(real); }
    let stays = |path: &Path| roots.iter().any(|root| inside(path, root));
    let mut doomed = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else { continue };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() { pending.push(entry.path()); }
            if !kind.is_symlink() { continue; }
            // Judge both where the link really leads and what it literally says, as the isolation audit does.
            let mut targets = Vec::new();
            if let Ok(real) = std::fs::canonicalize(entry.path()) { targets.push(real); }
            match std::fs::read_link(entry.path()) {
                Ok(raw) => targets.push(lexical(&next.join(raw))),
                Err(_) => targets.clear(),
            }
            if targets.is_empty() || !targets.iter().all(|target| stays(target)) { doomed.push(entry.path()); }
        }
    }
    for link in doomed {
        if std::fs::remove_file(&link).is_err() { let _ = std::fs::remove_dir(&link); }
    }
}

fn find(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    let last = haystack.len() - needle.len();
    let mut at = from;
    while at <= last {
        at += haystack[at..=last].iter().position(|byte| *byte == needle[0])?;
        if haystack[at..at + needle.len()] == *needle { return Some(at); }
        at += 1;
    }
    None
}

/// Copies a conversation a piece at a time (they can be hundreds of megabytes), pointing its working-folder
/// field at the new folder. Nothing else in it is touched. With nothing to replace it is a plain copy.
fn copy_transcript(input: &mut dyn Read, output: &mut dyn Write, old: &[u8], new: &[u8], piece_size: usize,
                   progress: &dyn Fn(u64)) -> std::io::Result<()> {
    let mut piece = vec![0u8; piece_size.max(1)];
    let mut carry: Vec<u8> = Vec::new();
    let mut done = 0u64;
    loop {
        let count = match input.read(&mut piece) {
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let finished = count == 0;
        done += count as u64;
        let mut buffer = std::mem::take(&mut carry);
        buffer.extend_from_slice(&piece[..count]);
        let mut out = Vec::with_capacity(buffer.len() + 256);
        let mut cursor = 0;
        while let Some(hit) = find(&buffer, old, cursor) {
            out.extend_from_slice(&buffer[cursor..hit]);
            out.extend_from_slice(new);
            cursor = hit + old.len();
        }
        let rest = &buffer[cursor..];
        // Hold back a few bytes so a match split across two pieces is still found.
        let keep = if finished { 0 } else { rest.len().min(old.len().saturating_sub(1)) };
        out.extend_from_slice(&rest[..rest.len() - keep]);
        carry = rest[rest.len() - keep..].to_vec();
        output.write_all(&out)?;
        progress(done);
        if finished { return output.flush(); }
    }
}

/// Free room on the disk a folder is on, where it can be asked without another library.
#[cfg(windows)]
fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(directory: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    }
    let wide: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0u64;
    // The folder name ends in a zero, and the one number asked for is written into `available`.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(available)
}

/// Off Windows (a developer's machine) the check is skipped, as the Mac app skips it when it can't ask.
#[cfg(not(windows))]
fn free_space(_dir: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const WORK: &str = "0A1B2C3D-0000-4000-8000-000000000001";
    const PERSONAL: &str = "0A1B2C3D-0000-4000-8000-000000000002";
    const ACCOUNT: &str = "b0b7c1d2-4f1a-4d0e-9c55-2f6f0d9a7e21";
    const OTHER_ACCOUNT: &str = "77aa10c4-9e02-4b7b-a1f3-5d1c8e3b90ab";

    fn boxed(id: &str, name: &str, suite: Option<Suite>) -> BoxProfile {
        BoxProfile { id: id.into(), name: name.into(), color_hex: "4C8DFF".into(), suite, created_at: "2026-12-07T00:00:00Z".into(),
                     slug: name.to_lowercase(), pin_salt: None, pin_hash: None, hidden: None, touch_id: None, pinned_org: None,
                     pinned_account: None, glyph: None, web_pictures: None }
    }

    /// A throwaway computer: GBox's folders and a pretend regular Claude app, all under one temp folder.
    struct Lab {
        home: PathBuf,
        paths: Paths,
        work: BoxProfile,
        personal: BoxProfile,
    }

    impl Lab {
        fn new(name: &str) -> Lab {
            let home = std::env::temp_dir().join(format!("gbox-importer-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&home);
            std::fs::create_dir_all(&home).unwrap();
            let paths = Paths::new(home.join("user"), Some(home.clone()));
            assert!(paths.default_claude_data.starts_with(&home) && paths.default_claude_config.starts_with(&home) && paths.root.starts_with(&home));
            let (work, personal) = (boxed(WORK, "Work", None), boxed(PERSONAL, "Personal", None));
            for b in [&work, &personal] { engine::make_private_dir(&paths.box_root(b)); }
            Lab { home, paths, work, personal }
        }
        fn all(&self) -> Vec<BoxProfile> { vec![self.work.clone(), self.personal.clone()] }
        fn scratch(&self, name: &str) -> PathBuf { self.paths.default_claude_data.join("scratch-workspaces").join(name) }
        /// A session of the regular app: its record, and a conversation that names its folder on each line.
        fn session(&self, id: &str, title: &str, account: &str, cwd: &Path, active: i64) {
            let dir = self.paths.default_claude_data.join("claude-code-sessions").join(account).join("org-1");
            std::fs::create_dir_all(&dir).unwrap();
            let cwd = cwd.display().to_string();
            let file = format!("local_{}.json", std::fs::read_dir(&dir).unwrap().count());
            std::fs::write(dir.join(file), json!({ "cliSessionId": id, "cwd": cwd, "title": title, "lastActivityAt": active, "isArchived": false }).to_string()).unwrap();
            let project = self.paths.default_claude_config.join("projects").join(project_name(&cwd));
            std::fs::create_dir_all(&project).unwrap();
            let line = json!({ "type": "user", "cwd": cwd, "message": "hello" }).to_string();
            std::fs::write(project.join(format!("{id}.jsonl")), format!("{line}\n{line}\n")).unwrap();
        }
        fn load(&self, b: &BoxProfile, concealed: &[&str]) -> Value {
            load(&self.paths, b, &self.all(), &concealed.iter().map(|id| id.to_string()).collect())
        }
        fn run(&self, b: &BoxProfile, session: &str) -> Result<Value, String> {
            run(&self.paths, b, &self.all(), &HashSet::new(), session, &|_| {})
        }
        fn ids(found: &Value) -> Vec<String> {
            found["candidates"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_string()).collect()
        }
    }

    impl Drop for Lab {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.home); }
    }

    #[test]
    fn folder_names_follow_claude_code() {
        assert_eq!(project_name("/Users/me/My App.v2"), "-Users-me-My-App-v2");
        assert_eq!(project_name(r"C:\Users\me\app"), "C--Users-me-app");
        // One dash per UTF-16 unit: é is one, an emoji is two.
        assert_eq!(project_name("/a/é/😀"), "-a-----");
        assert_eq!(cwd_field(r#"C:\a "b""#), br#""cwd":"C:\\a \"b\"""#.to_vec());
    }

    #[test]
    fn a_folder_field_split_across_pieces_is_still_replaced() {
        let text = br#"{"cwd":"/old/place","n":1}{"cwd":"/old/place","n":2} "cwd":"/old/plac"#.to_vec();
        for piece in [1, 3, 7, 16, 4096] {
            let mut out = Vec::new();
            copy_transcript(&mut text.as_slice(), &mut out, br#""cwd":"/old/place""#, br#""cwd":"/new""#, piece, &|_| {}).unwrap();
            assert_eq!(String::from_utf8(out).unwrap(), r#"{"cwd":"/new","n":1}{"cwd":"/new","n":2} "cwd":"/old/plac"#, "piece size {piece}");
        }
        let mut out = Vec::new();
        copy_transcript(&mut text.as_slice(), &mut out, b"", b"", 5, &|_| {}).unwrap();
        assert_eq!(out, text);
    }

    #[test]
    fn candidates_are_listed() {
        let lab = Lab::new("list");
        let project = lab.home.join("user").join("Projects").join("storefront");
        std::fs::create_dir_all(&project).unwrap();
        let scratch = lab.scratch("ws-1");
        std::fs::create_dir_all(scratch.join(".build")).unwrap();
        std::fs::write(scratch.join("notes.txt"), "0123456789").unwrap();
        std::fs::write(scratch.join(".build").join("big.o"), vec![0u8; 500]).unwrap();
        lab.session("s-old", "  Checkout flow  ", ACCOUNT, &project, 1000);
        lab.session("s-new", "", ACCOUNT, &scratch, 2000);
        // A record with no conversation file, and one whose id is not a plain name, are not offered.
        let dir = lab.paths.default_claude_data.join("claude-code-sessions").join(ACCOUNT).join("org-1");
        std::fs::write(dir.join("local_x.json"), json!({ "cliSessionId": "s-gone", "cwd": project.display().to_string() }).to_string()).unwrap();
        std::fs::write(dir.join("local_y.json"), json!({ "cliSessionId": "../s-old", "cwd": project.display().to_string() }).to_string()).unwrap();
        std::fs::write(lab.paths.default_claude_data.join("config.json"), json!({ "lastKnownAccountUuid": ACCOUNT.to_uppercase() }).to_string()).unwrap();

        let found = lab.load(&lab.work, &[]);
        assert_eq!(Lab::ids(&found), ["s-new", "s-old"]);
        let (new, old) = (&found["candidates"][0], &found["candidates"][1]);
        assert_eq!(new["title"], "Untitled session");
        assert_eq!(new["scratch"], true);
        assert_eq!(new["account"], ACCOUNT);
        assert_eq!(new["lastActive"], 2000);
        assert_eq!(new["folder"], scratch.display().to_string());
        assert_eq!(old["title"], "Checkout flow");
        assert_eq!(old["scratch"], false);
        assert_eq!(old["folderExists"], true);
        assert_eq!(old["archived"], false);
        assert!(old["bytes"].as_u64().unwrap() > 0);
        assert_eq!(found["folderBytes"], json!({ "s-new": 10 }));
        assert_eq!(found["currentAccount"], ACCOUNT);
        assert_eq!(found["imported"], json!([]));
        assert_eq!(found["elsewhere"], json!({ "sessions": {}, "folders": {}, "accounts": {} }));
        assert_eq!(found["ownAccounts"], json!([]));

        // Sessions come from the Claude app, so a Codex box is offered none and can take none.
        let codex = boxed("0A1B2C3D-0000-4000-8000-000000000003", "Client", Some(Suite::Codex));
        let all = [lab.work.clone(), codex.clone()];
        assert_eq!(load(&lab.paths, &codex, &all, &HashSet::new())["candidates"], json!([]));
        assert!(run(&lab.paths, &codex, &all, &HashSet::new(), "s-old", &|_| {}).is_err());
        assert_eq!(records(&lab.paths, &codex), json!([]));
        assert!(!lab.paths.box_root(&codex).exists());
    }

    #[test]
    fn an_import_copies_the_session_and_its_folder() {
        let lab = Lab::new("copy");
        let scratch = lab.scratch("ws-1");
        std::fs::create_dir_all(scratch.join("src")).unwrap();
        std::fs::create_dir_all(scratch.join(".build")).unwrap();
        std::fs::write(scratch.join("src").join("main.txt"), "the work").unwrap();
        std::fs::write(scratch.join(".build").join("out.o"), "built").unwrap();
        lab.session("s-1", "Pricing: notes / v2", ACCOUNT, &scratch, 5000);
        let source_project = lab.paths.default_claude_config.join("projects").join(project_name(&scratch.display().to_string()));
        std::fs::create_dir_all(source_project.join("s-1").join("tool-results")).unwrap();
        std::fs::write(source_project.join("s-1").join("tool-results").join("one.txt"), "saved").unwrap();
        std::fs::create_dir_all(source_project.join("memory")).unwrap();
        std::fs::write(source_project.join("memory").join("MEMORY.md"), "remember").unwrap();
        let original = std::fs::read(source_project.join("s-1.jsonl")).unwrap();

        let steps = RefCell::new(Vec::new());
        let record = run(&lab.paths, &lab.work, &lab.all(), &HashSet::new(), "s-1", &|fraction| steps.borrow_mut().push(fraction)).unwrap();
        let steps = steps.into_inner();
        assert_eq!(steps.first(), Some(&0.15));
        assert_eq!(steps.last(), Some(&1.0));
        assert!(steps.windows(2).all(|pair| pair[0] <= pair[1]));

        let folder = PathBuf::from(record["folder"].as_str().unwrap());
        assert_eq!(folder, lab.paths.imported(&lab.work).join("Pricing notes v2"));
        assert_eq!(record["session"], "s-1");
        assert_eq!(record["title"], "Pricing: notes / v2");
        assert_eq!(record["source"], scratch.display().to_string());
        assert!(record["importedAt"].as_i64().unwrap() > 1_700_000_000_000);
        assert_eq!(record.as_object().unwrap().len(), 5);
        assert_eq!(std::fs::read_to_string(folder.join("src").join("main.txt")).unwrap(), "the work");
        assert!(!folder.join(".build").exists());

        // The conversation is in the box's own history, pointing at the box's copy of the folder.
        let project = lab.paths.claude_config(&lab.work).join("projects").join(project_name(&folder.display().to_string()));
        let copied = std::fs::read_to_string(project.join("s-1.jsonl")).unwrap();
        assert_eq!(copied.matches(&String::from_utf8(cwd_field(&folder.display().to_string())).unwrap()).count(), 2);
        assert!(!copied.contains("scratch-workspaces"));
        assert_eq!(std::fs::read_to_string(project.join("s-1").join("tool-results").join("one.txt")).unwrap(), "saved");
        assert_eq!(std::fs::read_to_string(project.join("memory").join("MEMORY.md")).unwrap(), "remember");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&project.join("s-1.jsonl")), 0o600);
            assert_eq!(mode(&lab.paths.imports_file(&lab.work)), 0o600);
            assert_eq!(mode(&folder), 0o700);
            assert_eq!(mode(&folder.join("src").join("main.txt")), 0o600);
        }

        // The original is as it was, and nothing was written into the other box.
        assert_eq!(std::fs::read(source_project.join("s-1.jsonl")).unwrap(), original);
        assert!(scratch.join(".build").join("out.o").exists());
        assert_eq!(std::fs::read_dir(lab.paths.box_root(&lab.personal)).unwrap().count(), 0);

        // It is remembered, in the Mac app's own fields on disk, and easy to find in the Code tab.
        assert_eq!(records(&lab.paths, &lab.work), json!([record]));
        let kept: Value = serde_json::from_slice(&std::fs::read(lab.paths.imports_file(&lab.work)).unwrap()).unwrap();
        assert_eq!(kept[0]["account"], ACCOUNT);
        assert!(kept[0]["date"].as_str().unwrap().ends_with('Z'));
        let state = engine::load_state(&lab.paths, &lab.work);
        assert_eq!(state["recentFolders"], json!([folder.display().to_string()]));
        assert_eq!(state["codeFolder"], folder.display().to_string());
        assert_eq!(lab.load(&lab.work, &[])["imported"], json!(["s-1"]));

        // A second import is refused, and changes nothing.
        assert_eq!(lab.run(&lab.work, "s-1"), Err("Already imported.".to_string()));
        assert_eq!(records(&lab.paths, &lab.work).as_array().unwrap().len(), 1);
        assert_eq!(std::fs::read_dir(lab.paths.imported(&lab.work)).unwrap().count(), 1);
        // A session the core did not find is refused, whatever the page calls it.
        for id in ["nope", "", "../s-1", &project.join("s-1").display().to_string()] {
            assert_eq!(lab.run(&lab.work, id), Err("The conversation file is no longer there.".to_string()));
        }
        // A box that is gone takes nothing.
        assert_eq!(run(&lab.paths, &lab.work, &[lab.personal.clone()], &HashSet::new(), "s-1", &|_| {}), Err("That box no longer exists.".to_string()));
    }

    #[test]
    fn a_real_project_folder_is_used_where_it_is() {
        let lab = Lab::new("inplace");
        let project = lab.home.join("user").join("Projects").join("storefront");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("app.txt"), "mine").unwrap();
        lab.session("s-1", "Storefront", ACCOUNT, &project, 1000);
        let record = lab.run(&lab.work, "s-1").unwrap();
        assert_eq!(record["folder"], project.display().to_string());
        assert!(!lab.paths.imported(&lab.work).exists());
        let target = lab.paths.claude_config(&lab.work).join("projects").join(project_name(&project.display().to_string())).join("s-1.jsonl");
        let source = lab.paths.default_claude_config.join("projects").join(project_name(&project.display().to_string())).join("s-1.jsonl");
        assert_eq!(std::fs::read(target).unwrap(), std::fs::read(source).unwrap());

        // A folder inside GBox's own storage is another box's, never a project to adopt.
        let theirs = lab.paths.imported(&lab.personal).join("Theirs");
        std::fs::create_dir_all(&theirs).unwrap();
        lab.session("s-2", "Sneaky", ACCOUNT, &theirs, 2000);
        assert_eq!(lab.run(&lab.work, "s-2"), Err("That session's folder belongs to another box.".to_string()));
    }

    #[test]
    fn a_session_in_another_box_is_refused() {
        let lab = Lab::new("elsewhere");
        let scratch = lab.scratch("ws-1");
        std::fs::create_dir_all(&scratch).unwrap();
        lab.session("s-1", "First", ACCOUNT, &scratch, 1000);
        lab.session("s-2", "Second, same folder", ACCOUNT, &scratch, 2000);
        let first = lab.run(&lab.personal, "s-1").unwrap();

        assert_eq!(lab.run(&lab.work, "s-1"), Err("Already in Personal. A session and its folder live in one box only.".to_string()));
        // Its folder went with it, so another session of the same folder can't go to a different box.
        assert_eq!(lab.run(&lab.work, "s-2"), Err("Already in Personal. A session and its folder live in one box only.".to_string()));
        let found = lab.load(&lab.work, &[]);
        assert_eq!(found["elsewhere"]["sessions"], json!({ "s-1": { "name": "Personal" } }));
        assert_eq!(found["elsewhere"]["folders"][scratch.display().to_string()], json!({ "name": "Personal" }));
        assert_eq!(found["elsewhere"]["folders"][first["folder"].as_str().unwrap()], json!({ "name": "Personal" }));
        assert!(!lab.paths.imports_file(&lab.work).exists() && !lab.paths.imported(&lab.work).exists());

        // The box that has the folder takes the second session into the same copy.
        let second = lab.run(&lab.personal, "s-2").unwrap();
        assert_eq!(second["folder"], first["folder"]);
    }

    #[test]
    fn an_account_another_box_uses_is_refused() {
        let lab = Lab::new("account");
        let project = lab.home.join("user").join("Projects").join("garden");
        std::fs::create_dir_all(&project).unwrap();
        lab.session("s-1", "Garden", OTHER_ACCOUNT, &project, 1000);
        // Personal's desktop app is signed in to that account.
        std::fs::create_dir_all(lab.paths.data(&lab.personal)).unwrap();
        std::fs::write(lab.paths.data(&lab.personal).join("config.json"), json!({ "lastKnownAccountUuid": OTHER_ACCOUNT.to_uppercase() }).to_string()).unwrap();

        assert_eq!(lab.run(&lab.work, "s-1"), Err("That session belongs to the account Personal uses, so it stays out of this box.".to_string()));
        let found = lab.load(&lab.work, &[]);
        assert_eq!(found["elsewhere"]["accounts"], json!({ OTHER_ACCOUNT: { "name": "Personal" } }));
        assert_eq!(Lab::ids(&found), ["s-1"]);
        // It is Personal's own account, so Personal may take it.
        let own = lab.load(&lab.personal, &[]);
        assert_eq!(own["ownAccounts"], json!([OTHER_ACCOUNT]));
        assert_eq!(own["elsewhere"]["accounts"], json!({}));
        assert!(lab.run(&lab.personal, "s-1").is_ok());

        // The same holds for the account a box was set up with, and its Code sign-in.
        let mut pinned = lab.work.clone();
        pinned.pinned_account = Some("AAAA".into());
        std::fs::create_dir_all(lab.paths.claude_config(&pinned)).unwrap();
        std::fs::write(lab.paths.code_config(&pinned), json!({ "oauthAccount": { "accountUuid": "BBBB" } }).to_string()).unwrap();
        let mut theirs: Vec<String> = accounts(&lab.paths, &pinned).into_iter().collect();
        theirs.sort();
        assert_eq!(theirs, ["aaaa", "bbbb"]);
    }

    #[test]
    fn a_concealed_box_is_never_hinted_at() {
        let lab = Lab::new("concealed");
        let (kept, taken) = (lab.scratch("ws-kept"), lab.scratch("ws-taken"));
        let garden = lab.home.join("user").join("Projects").join("garden");
        for dir in [&kept, &taken, &garden] { std::fs::create_dir_all(dir).unwrap(); }
        lab.session("s-free", "Free", ACCOUNT, &kept, 4000);
        lab.session("s-taken", "Taken by the hidden box", ACCOUNT, &taken, 3000);
        lab.session("s-same-folder", "Same folder as the taken one", ACCOUNT, &taken, 2000);
        lab.session("s-account", "Made under the hidden box's account", OTHER_ACCOUNT, &garden, 1000);
        lab.run(&lab.personal, "s-taken").unwrap();
        std::fs::create_dir_all(lab.paths.claude_config(&lab.personal)).unwrap();
        std::fs::write(lab.paths.code_config(&lab.personal), json!({ "oauthAccount": { "accountUuid": OTHER_ACCOUNT } }).to_string()).unwrap();

        // While Personal is open it is named.
        let open = lab.load(&lab.work, &[]);
        assert_eq!(Lab::ids(&open).len(), 4);
        assert!(open.to_string().contains("Personal"));

        // Hidden and locked: its sessions, folders and account are gone from the list, and it is named nowhere.
        let found = lab.load(&lab.work, &[PERSONAL]);
        assert_eq!(Lab::ids(&found), ["s-free"]);
        assert_eq!(found["elsewhere"], json!({ "sessions": {}, "folders": {}, "accounts": {} }));
        let text = found.to_string();
        assert!(!text.contains("Personal") && !text.contains(PERSONAL) && !text.contains(OTHER_ACCOUNT) && !text.contains("ws-taken"));

        // Asking for one anyway is refused without a name.
        let concealed: HashSet<String> = [PERSONAL.to_string()].into();
        for id in ["s-taken", "s-same-folder", "s-account"] {
            assert_eq!(run(&lab.paths, &lab.work, &lab.all(), &concealed, id, &|_| {}), Err("That session can't be imported into this box.".to_string()));
        }
        assert!(!lab.paths.imports_file(&lab.work).exists());
    }

    #[cfg(unix)]
    #[test]
    fn links_in_the_source_are_not_followed() {
        let lab = Lab::new("links");
        // Something private that lives outside the regular app's folders.
        let secret = lab.home.join("outside");
        std::fs::create_dir_all(&secret).unwrap();
        std::fs::write(secret.join("secret.txt"), "TOP-SECRET").unwrap();
        let scratch = lab.scratch("ws-1");
        std::fs::create_dir_all(scratch.join("sub")).unwrap();
        std::fs::write(scratch.join("real.txt"), "real").unwrap();
        std::os::unix::fs::symlink(&secret, scratch.join("dir-link")).unwrap();
        std::os::unix::fs::symlink(secret.join("secret.txt"), scratch.join("sub").join("file-link.txt")).unwrap();
        std::os::unix::fs::symlink("real.txt", scratch.join("inner-link.txt")).unwrap();
        lab.session("s-1", "Linked", ACCOUNT, &scratch, 1000);
        let source_project = lab.paths.default_claude_config.join("projects").join(project_name(&scratch.display().to_string()));
        std::fs::create_dir_all(source_project.join("s-1")).unwrap();
        std::os::unix::fs::symlink(&secret, source_project.join("s-1").join("dir-link")).unwrap();
        std::os::unix::fs::symlink(&secret, source_project.join("memory")).unwrap();

        let record = lab.run(&lab.work, "s-1").unwrap();
        let folder = PathBuf::from(record["folder"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(folder.join("real.txt")).unwrap(), "real");
        fn walk(dir: &Path, seen: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let kind = entry.file_type().unwrap();
                assert!(!kind.is_symlink(), "a link was left in the box: {}", entry.path().display());
                if kind.is_dir() { walk(&entry.path(), seen); } else {
                    assert!(!std::fs::read_to_string(entry.path()).unwrap_or_default().contains("TOP-SECRET"), "{}", entry.path().display());
                    seen.push(entry.path());
                }
            }
        }
        let mut seen = Vec::new();
        walk(&lab.paths.box_root(&lab.work), &mut seen);
        assert!(seen.iter().any(|file| file.ends_with("real.txt")));
        assert!(!seen.iter().any(|file| file.file_name().map(|name| name.to_string_lossy().contains("link")).unwrap_or(true)));
        assert_eq!(std::fs::read_to_string(secret.join("secret.txt")).unwrap(), "TOP-SECRET");

        // A conversation file that is really a link to something else is not a conversation.
        let project = lab.home.join("user").join("p");
        std::fs::create_dir_all(&project).unwrap();
        lab.session("s-2", "Linked conversation", ACCOUNT, &project, 2000);
        let transcript = lab.paths.default_claude_config.join("projects").join(project_name(&project.display().to_string())).join("s-2.jsonl");
        std::fs::remove_file(&transcript).unwrap();
        std::os::unix::fs::symlink(secret.join("secret.txt"), &transcript).unwrap();
        assert!(!Lab::ids(&lab.load(&lab.work, &[])).contains(&"s-2".to_string()));
        assert!(lab.run(&lab.work, "s-2").is_err());

        // A "scratch" folder that is really a link out of the Claude app's folder is not copied.
        std::os::unix::fs::symlink(&secret, lab.scratch("ws-link")).unwrap();
        lab.session("s-3", "Linked folder", ACCOUNT, &lab.scratch("ws-link"), 3000);
        let refused = lab.run(&lab.work, "s-3").unwrap_err();
        assert!(refused.starts_with("Couldn't copy the files:"), "{refused}");
        assert_eq!(std::fs::read_dir(lab.paths.imported(&lab.work)).unwrap().count(), 1);
        // Nor is one that climbs out with "..".
        let climbing = lab.scratch("ws-1").join("..").join("..").join("..").join("..").join("outside");
        lab.session("s-4", "Climbing", ACCOUNT, &climbing, 4000);
        let found = lab.load(&lab.work, &[]);
        let four = found["candidates"].as_array().unwrap().iter().find(|c| c["id"] == "s-4").unwrap();
        assert_eq!(four["scratch"], false);
        assert_eq!(found["folderBytes"].get("s-4"), None);

        // A link already in the box's history that leads out of it is removed; one that stays is kept.
        let mine = lab.paths.claude_config(&lab.work).join("projects").join("mine");
        std::fs::create_dir_all(&mine).unwrap();
        std::fs::write(mine.join("a.txt"), "a").unwrap();
        std::os::unix::fs::symlink(&secret, mine.join("out")).unwrap();
        std::os::unix::fs::symlink("a.txt", mine.join("in")).unwrap();
        remove_links_leaving(&mine);
        assert!(std::fs::symlink_metadata(mine.join("out")).is_err());
        assert!(std::fs::symlink_metadata(mine.join("in")).is_ok());
    }

    #[test]
    fn hostile_names_cannot_escape_the_box() {
        let lab = Lab::new("hostile");
        let scratch = lab.scratch("ws-1");
        std::fs::create_dir_all(&scratch).unwrap();
        std::fs::write(scratch.join("..hidden..txt"), "odd but harmless").unwrap();
        lab.session("s-1", "../../../../escape/..\\..\\evil", ACCOUNT, &scratch, 3000);
        lab.session("s-2", "..", ACCOUNT, &lab.scratch("ws-gone"), 2000);
        lab.session("s-3", "CON", ACCOUNT, &lab.scratch("ws-gone-too"), 1000);

        let box_root = std::fs::canonicalize(lab.paths.box_root(&lab.work)).unwrap();
        let mut folders = Vec::new();
        for id in ["s-1", "s-2", "s-3"] {
            let record = lab.run(&lab.work, id).unwrap();
            let folder = PathBuf::from(record["folder"].as_str().unwrap());
            assert_eq!(folder.parent().unwrap(), lab.paths.imported(&lab.work), "{id}");
            assert!(std::fs::canonicalize(&folder).unwrap().starts_with(&box_root));
            folders.push(folder.file_name().unwrap().to_string_lossy().to_string());
        }
        assert_eq!(folders, ["escape....evil", "Session", "Session 2"]);
        assert!(lab.paths.imported(&lab.work).join(&folders[0]).join("..hidden..txt").exists());
        assert!(!lab.home.join("escape").exists() && !lab.paths.root.join("escape").exists() && !lab.paths.boxes_dir().join("escape").exists());
        // Everything written is inside the box: its three folders, its history, its record and its state.
        let mut top: Vec<String> = std::fs::read_dir(lab.paths.box_root(&lab.work)).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        top.sort();
        assert_eq!(top, ["Imported", "claude-config", "engine.json", "imports.json"]);
        assert_eq!(std::fs::read_dir(lab.paths.boxes_dir()).unwrap().count(), 2);

        // A session id that is not a plain name never becomes a file name.
        assert!(safe_id("0b9f6a52-1d2c-4e7f-9a3b-5c6d7e8f9a0b") && safe_id("s_1"));
        for id in ["", ".", "..", "../x", "a/b", "a\\b", "a.jsonl", "C:x", "a b", "é"] { assert!(!safe_id(id), "{id}"); }
        // A folder written relative to nothing is not a folder.
        let dir = lab.paths.default_claude_data.join("claude-code-sessions").join(ACCOUNT).join("org-1");
        std::fs::write(dir.join("local_rel.json"), json!({ "cliSessionId": "s-rel", "cwd": "relative/place" }).to_string()).unwrap();
        let project = lab.paths.default_claude_config.join("projects").join(project_name("relative/place"));
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("s-rel.jsonl"), "{}\n").unwrap();
        assert!(!Lab::ids(&lab.load(&lab.work, &[])).contains(&"s-rel".to_string()));
        assert!(inside(Path::new("/a/b/c"), Path::new("/a/b")) && inside(Path::new("/a/b"), Path::new("/a/b/")));
        assert!(!inside(Path::new("/a/bc"), Path::new("/a/b")) && !inside(Path::new("/a/b/../c"), Path::new("/a/b")));
    }
}
