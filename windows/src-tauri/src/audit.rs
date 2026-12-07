//! Reads what a box's files say about it, and checks from the files themselves that nothing in a box
//! reaches into another. Ported from Inspector.swift (Inspector, IsolationAudit). Read-only, apart from
//! tightening a folder that turns out to be readable by others.

use crate::model::{BoxProfile, Paths, Suite};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AuditItem {
    pub id: String,
    pub title: String,
    pub detail: String,
    /// "pass", "warn" or "fail".
    pub state: String,
}

impl AuditItem {
    pub fn new(id: &str, title: impl Into<String>, detail: impl Into<String>, state: &str) -> AuditItem {
        AuditItem { id: id.into(), title: title.into(), detail: detail.into(), state: state.into() }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub five_hour: Option<f64>,
    pub weekly: Option<f64>,
    /// Milliseconds since 1970.
    pub as_of: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxSnapshot {
    #[serde(rename = "accountUUID")]
    pub account_uuid: Option<String>,
    pub signed_in: bool,
    pub ever_launched: bool,
    pub usage: Option<Usage>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct BoxExtras {
    pub desktop_mcp: Vec<String>,
    pub code_mcp: Vec<String>,
    pub file_audit: Vec<AuditItem>,
}

fn json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

/// Reads the small state files the Claude desktop app keeps in a data folder.
pub fn snapshot(data_dir: &Path) -> BoxSnapshot {
    let mut snap = BoxSnapshot::default();
    let config = data_dir.join("config.json");
    snap.ever_launched = config.exists();
    if let Some(object) = json(&config) {
        let uuid = object.get("lastKnownAccountUuid").and_then(Value::as_str).unwrap_or("");
        let was_signed_in = object.get("windowSizeWasSignedIn").and_then(Value::as_bool);
        if !uuid.is_empty() && was_signed_in != Some(false) {
            snap.account_uuid = Some(uuid.to_string());
            snap.signed_in = true;
        }
    }
    snap.usage = usage(data_dir);
    snap
}

fn usage(data_dir: &Path) -> Option<Usage> {
    let object = json(&data_dir.join("plan-usage-history.json"))?;
    let last = object.get("samples")?.as_array()?.last()?;
    let t = last.get("t")?.as_f64()?;
    let u = last.get("u")?.as_object()?;
    let clamp = |v: f64| v.clamp(0.0, 100.0);
    let five = u.get("fh").and_then(Value::as_f64).map(clamp);
    let week = u.get("sd").and_then(Value::as_f64).map(clamp);
    if five.is_none() && week.is_none() { return None; }
    Some(Usage { five_hour: five, weekly: week, as_of: t as i64 })
}

/// Bytes used by everything under a folder. Links are counted as links, never followed.
pub fn directory_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else { continue };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() { continue; }
            if kind.is_dir() { pending.push(entry.path()); } else if let Ok(meta) = entry.metadata() { total += meta.len(); }
        }
    }
    total
}

// MARK: Isolation audit

/// The same path however it was written: no `\\?\` prefix, one kind of slash, and on Windows one case.
fn plain(path: &Path) -> String {
    let text = path.display().to_string();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text).to_string();
    if cfg!(windows) { text.replace('/', "\\").to_lowercase() } else { text }
}

fn inside(target: &str, root: &str) -> bool {
    target == root || target.strip_prefix(root).map(|rest| rest.starts_with(std::path::MAIN_SEPARATOR)).unwrap_or(false)
}

/// Everything outside this box that a box must never reference.
fn foreign_roots(paths: &Paths, b: &BoxProfile, all: &[BoxProfile]) -> Vec<PathBuf> {
    let mut foreign: Vec<PathBuf> = all.iter().filter(|other| other.id != b.id)
        .flat_map(|other| [paths.box_root(other), paths.temp(other)]).collect();
    foreign.push(paths.default_claude_data.clone());
    foreign.push(paths.default_claude_config.clone());
    foreign.push(paths.default_codex_home.clone());
    foreign.push(paths.default_codex_data.clone());
    foreign
}

pub fn extras(paths: &Paths, b: &BoxProfile, all: &[BoxProfile]) -> BoxExtras {
    let mut desktop = mcp_servers(&paths.desktop_mcp_config(b));
    let mut code = mcp_servers(&paths.code_config(b));
    if b.kind() == Suite::Codex {
        // Codex keeps one list of MCP servers, used by its engine, its app and the terminal alike.
        desktop = BTreeMap::new();
        code = crate::engine::saved_mcp(paths, b).into_iter().collect();
    }
    let foreign = foreign_roots(paths, b, all);
    let mut file_audit = vec![folders(paths, b), links(paths, b, &foreign), mcp(&desktop, &code, &foreign), terminal(paths, b)];
    if b.kind() == Suite::Codex { file_audit.push(keychain(paths, b)); }
    if let Some(item) = secrets(paths, b) { file_audit.push(item); }
    BoxExtras { desktop_mcp: desktop.keys().cloned().collect(), code_mcp: code.keys().cloned().collect(), file_audit }
}

/// True when someone other than this account (and the system itself) can get into the folder.
fn is_open(dir: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(dir).map(|m| m.permissions().mode() & 0o077 != 0).unwrap_or(false)
    }
    #[cfg(windows)]
    {
        crate::win::is_open(dir)
    }
}

fn folders(paths: &Paths, b: &BoxProfile) -> AuditItem {
    let mut loose: Vec<String> = Vec::new();
    for dir in [paths.box_root(b), paths.data(b), paths.claude_config(b), paths.codex_home(b), paths.temp(b)] {
        if !dir.exists() { continue; }
        if is_open(&dir) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }
            #[cfg(windows)]
            crate::win::make_private(&dir);
        }
        if is_open(&dir) { loose.push(dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()); }
    }
    let account = if cfg!(windows) { "Windows" } else { "Mac" };
    if loose.is_empty() {
        AuditItem::new("folders", "Private folders", format!("Only your {account} account can read this box's files."), "pass")
    } else {
        AuditItem::new("folders", "Folders readable by others", format!("Couldn't lock down: {}.", loose.join(", ")), "fail")
    }
}

const SKIP: [&str; 12] = ["Cache", "Code Cache", "GPUCache", "vm_bundles", "claude-code", "claude-code-vm",
                          "IndexedDB", "Service Worker", "blob_storage", "node_modules", ".tmp", "sessions"];

/// A path with its `.` and `..` worked out, without touching the disk.
fn tidy(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => { out.pop(); }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Links inside the box (symbolic links, and junctions on Windows) that lead into another box
/// or the regular Claude and Codex folders.
fn links(paths: &Paths, b: &BoxProfile, foreign: &[PathBuf]) -> AuditItem {
    let mut roots: Vec<String> = foreign.iter().map(|p| plain(p)).collect();
    roots.extend(foreign.iter().filter_map(|p| std::fs::canonicalize(p).ok()).map(|p| plain(&p)));
    let mut escapes: Vec<String> = Vec::new();
    let mut pending: Vec<(PathBuf, usize)> = vec![(paths.box_root(b), 1)];
    while let Some((dir, level)) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                // Compare fully resolved paths on both sides, plus the link's literal destination.
                let mut targets: Vec<String> = std::fs::canonicalize(&path).ok().map(|p| plain(&p)).into_iter().collect();
                if let Ok(raw) = std::fs::read_link(&path) {
                    let absolute = if raw.is_absolute() { raw } else { dir.join(raw) };
                    targets.push(plain(&tidy(&absolute)));
                }
                if targets.iter().any(|target| roots.iter().any(|root| inside(target, root))) { escapes.push(name); }
            } else if kind.is_dir() && level < 4 && !SKIP.contains(&name.as_str()) {
                pending.push((path, level + 1));
            }
        }
    }
    if escapes.is_empty() {
        AuditItem::new("links", "No links out",
                       format!("Nothing in this box points into another box or your regular {} folders.", b.kind().name()), "pass")
    } else {
        escapes.sort();
        let first: Vec<String> = escapes.into_iter().take(3).collect();
        AuditItem::new("links", "A link leaves this box",
                       format!("{} points into another box's files. Remove it.", first.join(", ")), "fail")
    }
}

/// True when a server's definition names a path. JSON writes a backslash twice, and a path can be
/// written with either slash, so each spelling is looked for.
fn mentions(text: &str, path: &Path) -> bool {
    let wanted = path.display().to_string();
    if wanted.is_empty() { return false; }
    let (text, wanted) = if cfg!(windows) { (text.to_lowercase(), wanted.to_lowercase()) } else { (text.to_string(), wanted) };
    text.contains(&wanted) || text.contains(&wanted.replace('\\', "\\\\")) || text.contains(&wanted.replace('\\', "/"))
}

fn mcp(desktop: &BTreeMap<String, String>, code: &BTreeMap<String, String>, foreign: &[PathBuf]) -> AuditItem {
    let mut all = code.clone();
    for (name, definition) in desktop { all.insert(name.clone(), definition.clone()); }
    let offenders: Vec<String> = all.iter().filter(|(_, text)| foreign.iter().any(|path| mentions(text, path)))
        .map(|(name, _)| name.clone()).collect();
    if !offenders.is_empty() {
        return AuditItem::new("mcp", "An MCP server reaches into another box",
                              format!("{} is set up with another box's files. Point it somewhere else.", offenders.join(", ")), "fail");
    }
    let detail = if all.is_empty() { "None set up yet. Any you add are stored in this box only.".to_string() }
                 else { format!("{} set up here; none touches another box.", all.len()) };
    AuditItem::new("mcp", "MCP servers stay in this box", detail, "pass")
}

/// Codex can keep sign-ins in the system's credential store, which every profile shares. A box keeps them in its own files.
fn keychain(paths: &Paths, b: &BoxProfile) -> AuditItem {
    crate::engine::pin_stores(paths, b);
    let store = if cfg!(windows) { "Credential Manager" } else { "keychain" };
    if crate::engine::stores_pinned(paths, b) {
        AuditItem::new("keychain", format!("Sign-ins kept out of the shared {store}"),
                       "Codex in this box stores its sign-in, and its MCP servers' sign-ins, in this box's own files.", "pass")
    } else {
        AuditItem::new("keychain", format!("Codex may use the shared {store}"),
                       "This box's Codex settings couldn't be set to keep sign-ins in the box. Check codex-home/config.toml.", "fail")
    }
}

/// A box that has been given secrets: the file they are kept in must be readable by this account alone.
fn secrets(paths: &Paths, b: &BoxProfile) -> Option<AuditItem> {
    let file = paths.secrets_file(b);
    if !file.exists() { return None; }
    if is_open(&file) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        }
        #[cfg(windows)]
        crate::win::make_private(&file);
    }
    Some(if is_open(&file) {
        AuditItem::new("secrets", "Secrets readable by others", "Couldn't lock down this box's secrets file. Remove the secrets and add them again.", "fail")
    } else {
        AuditItem::new("secrets", "Secrets stay in this box",
                       format!("{} kept in this box's own folder and handed to its own tools only.", crate::secrets::load(paths, b).len()), "pass")
    })
}

fn terminal(paths: &Paths, b: &BoxProfile) -> AuditItem {
    if crate::terminal::is_pinned(paths, b) {
        AuditItem::new("terminal", "Terminal pinned to this box",
                       format!("{} uses this box's settings, sign-in and temp folder, and drops inherited API keys.", b.command()), "pass")
    } else {
        AuditItem::new("terminal", "Terminal command missing",
                       format!("{} isn't in place yet. Reopen GBox to rewrite it.", b.command()), "warn")
    }
}

/// The MCP servers a config file defines (top level, plus Claude Code's per-project ones), each with its definition as text.
pub fn mcp_servers(file: &Path) -> BTreeMap<String, String> {
    let mut servers = BTreeMap::new();
    let Some(root) = json(file) else { return servers };
    let mut take = |from: Option<&Value>| {
        for (name, definition) in from.and_then(Value::as_object).into_iter().flatten() {
            servers.entry(name.clone()).or_insert_with(|| definition.to_string());
        }
    };
    take(root.get("mcpServers"));
    for project in root.get("projects").and_then(Value::as_object).into_iter().flat_map(|projects| projects.values()) {
        take(project.get("mcpServers"));
    }
    servers
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(id: &str, name: &str, slug: &str, suite: Option<Suite>) -> BoxProfile {
        BoxProfile { id: id.into(), name: name.into(), color_hex: "4C8DFF".into(), suite, created_at: "2026-12-07T00:00:00Z".into(),
                     slug: slug.into(), pin_salt: None, pin_hash: None, hidden: None, touch_id: None, pinned_org: None,
                     pinned_account: None, glyph: None, web_pictures: None }
    }

    #[test]
    fn reads_the_desktop_apps_state() {
        let dir = std::env::temp_dir().join(format!("gbox-audit-snap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(snapshot(&dir), BoxSnapshot::default());
        std::fs::write(dir.join("config.json"), r#"{"lastKnownAccountUuid":"abc","windowSizeWasSignedIn":true}"#).unwrap();
        std::fs::write(dir.join("plan-usage-history.json"), r#"{"samples":[{"t":1000,"u":{"fh":12.5,"sd":140}}]}"#).unwrap();
        let snap = snapshot(&dir);
        assert!(snap.signed_in && snap.ever_launched);
        assert_eq!(snap.account_uuid.as_deref(), Some("abc"));
        assert_eq!(snap.usage, Some(Usage { five_hour: Some(12.5), weekly: Some(100.0), as_of: 1000 }));
        std::fs::write(dir.join("config.json"), r#"{"lastKnownAccountUuid":"abc","windowSizeWasSignedIn":false}"#).unwrap();
        assert!(!snapshot(&dir).signed_in);
        assert!(directory_size(&dir) > 50);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_box_reaching_into_another_is_caught() {
        let home = std::env::temp_dir().join(format!("gbox-audit-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let paths = Paths::new(home.clone(), Some(home.clone()));
        let work = boxed("0A1B2C3D-0000-4000-8000-000000000001", "Work", "work", None);
        let personal = boxed("0A1B2C3D-0000-4000-8000-000000000002", "Personal", "personal", None);
        let all = [work.clone(), personal.clone()];
        for b in &all {
            for dir in [paths.data(b), paths.claude_config(b), paths.codex_home(b), paths.temp(b)] { crate::engine::make_private_dir(&dir); }
            crate::engine::make_private_dir(&paths.box_root(b));
        }
        crate::terminal::sync(&paths, &[&work, &personal]);
        let state = |extras: &BoxExtras, id: &str| extras.file_audit.iter().find(|item| item.id == id).unwrap().state.clone();

        let clean = extras(&paths, &work, &all);
        for id in ["folders", "links", "mcp", "terminal"] { assert_eq!(state(&clean, id), "pass", "{id}"); }

        // A link from Work into Personal, and an MCP server set up with Personal's files.
        std::os::unix::fs::symlink(paths.claude_config(&personal), paths.claude_config(&work).join("borrowed")).unwrap();
        std::fs::write(paths.code_config(&work), serde_json::json!({ "mcpServers": { "notes": { "command": "npx", "args": [paths.data(&personal).join("x").display().to_string()] } },
            "projects": { "/p": { "mcpServers": { "fine": { "command": "npx" } } } } }).to_string()).unwrap();
        let dirty = extras(&paths, &work, &all);
        assert_eq!(state(&dirty, "links"), "fail");
        assert_eq!(state(&dirty, "mcp"), "fail");
        assert_eq!(dirty.code_mcp, vec!["fine".to_string(), "notes".to_string()]);
        assert!(dirty.file_audit.iter().find(|i| i.id == "mcp").unwrap().detail.starts_with("notes is set up"));
        // Personal is untouched by any of it.
        let other = extras(&paths, &personal, &all);
        for id in ["folders", "links", "mcp", "terminal"] { assert_eq!(state(&other, id), "pass", "{id}"); }

        // A folder someone else could read is tightened on sight.
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(paths.data(&work), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(state(&extras(&paths, &work, &all), "folders"), "pass");
        assert_eq!(std::fs::metadata(paths.data(&work)).unwrap().permissions().mode() & 0o777, 0o700);
        let _ = std::fs::remove_dir_all(&home);
    }
}
