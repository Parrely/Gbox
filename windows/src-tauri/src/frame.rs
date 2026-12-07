//! What the Chat and Code screens need from the PC around them: a folder's branch, a picture the person
//! handed over, the files on the clipboard, a folder shown in the file manager.
//!
//! The interface can't use any of this to read the disk. The only file contents that ever cross are
//! pictures at paths GBox itself handed to the window (picked, pasted or dropped) since it opened.

use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const PICTURE_LIMIT: u64 = 64 * 1024 * 1024;

/// Paths the person handed to the window.
#[derive(Default)]
pub struct Handed(Mutex<HashSet<PathBuf>>);

impl Handed {
    /// Remembers the paths and answers them as the interface wants them: `{path, isDirectory}`.
    pub fn hand(&self, paths: &[PathBuf]) -> Value {
        let mut known = self.0.lock().unwrap();
        // A long session of drops shouldn't grow without end.
        if known.len() > 4000 { known.clear(); }
        Value::Array(paths.iter().map(|path| {
            known.insert(path.clone());
            entry(path)
        }).collect())
    }
    pub fn has(&self, path: &Path) -> bool { self.0.lock().unwrap().contains(path) }
}

pub fn entry(path: &Path) -> Value {
    json!({ "path": path.display().to_string(), "isDirectory": path.is_dir() })
}

/// The kind of a picture the web view can show, by its extension. (Attachment.imageTypes, less the ones
/// a web view can't decode: those are attached as plain files, as the Mac does when it can't read one.)
pub fn media_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub fn picture_data(handed: &Handed, path: &Path) -> Result<Value, String> {
    if !handed.has(path) { return Err("GBox only reads pictures you picked, pasted or dropped.".into()); }
    let Some(kind) = media_type(path) else { return Ok(Value::Null) };
    let Ok(meta) = std::fs::metadata(path) else { return Ok(Value::Null) };
    if !meta.is_file() { return Ok(Value::Null); }
    if meta.len() > PICTURE_LIMIT { return Err("That picture is too large to attach.".into()); }
    let Ok(data) = std::fs::read(path) else { return Ok(Value::Null) };
    Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(data), "mediaType": kind }))
}

/// The branch a folder is on, read from `.git/HEAD` in it or one of its parents. Never runs git. (GitInfo.branch)
pub fn git_branch(folder: &Path) -> Option<String> {
    let mut dir = Some(folder);
    for _ in 0..12 {
        let here = dir?;
        if let Ok(text) = std::fs::read_to_string(here.join(".git").join("HEAD")) {
            let text = text.trim();
            if text.is_empty() { return None; }
            return Some(match text.strip_prefix("ref: refs/heads/") {
                Some(branch) => branch.to_string(),
                None => text.chars().take(7).collect(),
            });
        }
        dir = here.parent();
    }
    None
}

/// The folders a box's Code tab has worked in: the only ones GBox will show in the file manager.
pub fn known_folders(state: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in ["codeFolder", "folder"] {
        if let Some(folder) = state.get(key).and_then(Value::as_str) { out.push(folder.to_string()); }
    }
    if let Some(recent) = state.get("recentFolders").and_then(Value::as_array) {
        out.extend(recent.iter().filter_map(Value::as_str).map(String::from));
    }
    out
}

pub fn show_in_file_manager(path: &Path) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // explorer reads the rest of its command line itself, so the path goes in raw, in quotes.
        let _ = std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
    }
    #[cfg(not(windows))]
    { let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(path).spawn(); }
}

/// Hands a web address to the person's own browser. The caller has checked it is one.
pub fn open_in_browser(url: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("rundll32.exe").arg("url.dll,FileProtocolHandler").arg(url).creation_flags(0x0800_0000).spawn();
    }
    #[cfg(not(windows))]
    { let _ = std::process::Command::new("/usr/bin/open").arg(url).spawn(); }
}

/// Opens one of a box's own settings files as plain text.
pub fn open_in_text_editor(file: &Path) {
    #[cfg(windows)]
    { let _ = std::process::Command::new("notepad.exe").arg(file).spawn(); }
    #[cfg(not(windows))]
    { let _ = std::process::Command::new("/usr/bin/open").arg("-t").arg(file).spawn(); }
}

/// Files copied in the file manager and waiting on the clipboard. Nothing else about the clipboard is read.
pub fn clipboard_files() -> Vec<PathBuf> {
    #[cfg(windows)]
    { crate::win::clipboard_files() }
    #[cfg(not(windows))]
    { Vec::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_comes_from_head_and_nothing_else() {
        let root = std::env::temp_dir().join(format!("gbox-frame-{}", uuid::Uuid::new_v4()));
        let deep = root.join("a").join("b");
        std::fs::create_dir_all(&deep).unwrap();
        assert_eq!(git_branch(&deep), None);
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join(".git").join("HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        assert_eq!(git_branch(&deep).as_deref(), Some("feature/x"));
        std::fs::write(root.join(".git").join("HEAD"), "0123456789abcdef\n").unwrap();
        assert_eq!(git_branch(&root).as_deref(), Some("0123456"));
        std::fs::write(root.join(".git").join("HEAD"), "\n").unwrap();
        assert_eq!(git_branch(&root), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_handed_pictures_are_read() {
        let root = std::env::temp_dir().join(format!("gbox-frame-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let (picture, note) = (root.join("a.PNG"), root.join("notes.txt"));
        std::fs::write(&picture, [1u8, 2, 3]).unwrap();
        std::fs::write(&note, "private").unwrap();
        let handed = Handed::default();
        assert!(picture_data(&handed, &picture).is_err());
        let listed = handed.hand(&[picture.clone(), note.clone(), root.clone()]);
        assert_eq!(listed[2]["isDirectory"], true);
        let read = picture_data(&handed, &picture).unwrap();
        assert_eq!(read["mediaType"], "image/png");
        assert_eq!(read["data"], "AQID");
        // Handed over or not, a file that isn't a picture never crosses.
        assert_eq!(picture_data(&handed, &note).unwrap(), Value::Null);
        assert_eq!(picture_data(&handed, &root).unwrap(), Value::Null);
        let _ = std::fs::remove_dir_all(&root);
    }
}
