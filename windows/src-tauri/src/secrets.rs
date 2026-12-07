//! A box's secrets: API keys and the like that its own tools need, such as a key for a service an MCP server calls.
//!
//! They are the one thing a box is handed on purpose. Each box has its own list, kept in its own folder
//! (`secrets.env`, one `NAME=value` per line, readable only by this account), and given to that box's engine,
//! its terminal command and its desktop app. No other box is ever given them, and GBox never copies them
//! anywhere outside the box's folder. They are not encrypted on disk: like the box's sign-in, they are
//! protected by the folder being private to this account.

use crate::model::{BoxProfile, Paths};

/// Names GBox sets itself for every box. A secret can't replace them: they are what keeps the box a box.
const RESERVED: [&str; 12] = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "TMPDIR", "TEMP", "TMP", "CLAUDE_CODE_TMPDIR", "GBOX_BOX",
                              "PATH", "HOME", "USERPROFILE", "CLAUDECODE", "CLAUDE_SECURESTORAGE_CONFIG_DIR"];

pub const MOST: usize = 200;
pub const LONGEST_VALUE: usize = 16 * 1024;

/// Why a name can't be used, or None when it can.
pub fn name_problem(name: &str) -> Option<String> {
    let mut chars = name.chars();
    let starts = chars.next().map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false);
    if !starts || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || name.len() > 128 {
        return Some("A name is letters, digits and underscores, and doesn't start with a digit.".into());
    }
    let upper = name.to_uppercase();
    if RESERVED.contains(&upper.as_str()) || upper.starts_with("GBOX_") {
        return Some(format!("{name} is set by GBox for every box and can't be replaced."));
    }
    None
}

pub fn value_problem(value: &str) -> Option<String> {
    if value.contains('\n') || value.contains('\r') || value.contains('\0') {
        return Some("A value is a single line.".into());
    }
    if value.len() > LONGEST_VALUE { return Some("That value is too long.".into()); }
    None
}

/// Reads `.env` text: `NAME=value`, optional `export `, optional quotes round the value, `#` comments.
/// Returns what it could use and how many lines it had to leave out.
pub fn parse(text: &str) -> (Vec<(String, String)>, usize) {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut skipped = 0;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        let line = line.strip_prefix("export ").map(str::trim_start).unwrap_or(line);
        let Some((name, value)) = line.split_once('=') else { skipped += 1; continue };
        let name = name.trim();
        let mut value = value.trim();
        let quoted = value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')));
        if quoted {
            value = &value[1..value.len() - 1];
        } else if let Some(at) = value.find(" #") {
            // An unquoted value ends where a trailing comment begins.
            value = value[..at].trim_end();
        }
        if name_problem(name).is_some() || value_problem(value).is_some() { skipped += 1; continue; }
        out.retain(|(known, _)| known != name);
        out.push((name.to_string(), value.to_string()));
    }
    (out, skipped)
}

/// The box's secrets, in the order they were added.
pub fn load(paths: &Paths, b: &BoxProfile) -> Vec<(String, String)> {
    match std::fs::read_to_string(paths.secrets_file(b)) {
        Ok(text) => stored(&text),
        Err(_) => vec![],
    }
}

/// The file GBox writes is plainer than a hand-written .env: `NAME=value`, the value running to the end of the
/// line exactly as it is. That keeps the terminal command's reader a few lines of shell with nothing to interpret.
fn stored(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        if line.starts_with('#') { continue; }
        let Some((name, value)) = line.split_once('=') else { continue };
        if name_problem(name).is_none() && value_problem(value).is_none() { out.push((name.to_string(), value.to_string())); }
    }
    out
}

pub fn save(paths: &Paths, b: &BoxProfile, secrets: &[(String, String)]) -> Result<(), String> {
    if secrets.len() > MOST { return Err(format!("A box holds up to {MOST} secrets.")); }
    let mut seen = std::collections::HashSet::new();
    for (name, value) in secrets {
        if let Some(problem) = name_problem(name).or_else(|| value_problem(value)) { return Err(problem); }
        if !seen.insert(name.to_uppercase()) { return Err(format!("{name} is listed twice.")); }
    }
    let file = paths.secrets_file(b);
    if secrets.is_empty() {
        let _ = std::fs::remove_file(&file);
        return Ok(());
    }
    let mut text = String::from("# gbox-managed: this box's secrets. Handed to this box's own tools and to no other box.\n");
    for (name, value) in secrets {
        text.push_str(name);
        text.push('=');
        text.push_str(value);
        text.push('\n');
    }
    crate::engine::write_private(&file, text.as_bytes()).map_err(|e| format!("Couldn't save this box's secrets: {e}"))
}

/// A value as it is shown in a list: enough to recognise, never enough to use.
pub fn masked(value: &str) -> String {
    let count = value.chars().count();
    // A short value shows nothing of itself, not even its length.
    if count < 12 { return "•".repeat(8); }
    let tail: String = value.chars().skip(count - 4).collect();
    format!("••••••••{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_env_text() {
        let (found, skipped) = parse("# a comment\nROBLOX_OPEN_CLOUD_KEY=abc123\nexport TOKEN=\"with spaces\"\nPLAIN = value # note\nQUOTED='a # b'\n\nbad line\n1BAD=x\nGBOX_BOX=mine\nPATH=/x\nTOKEN=again\n");
        assert_eq!(found, vec![("ROBLOX_OPEN_CLOUD_KEY".to_string(), "abc123".to_string()), ("PLAIN".into(), "value".into()),
                               ("QUOTED".into(), "a # b".into()), ("TOKEN".into(), "again".into())]);
        assert_eq!(skipped, 4);
    }

    #[test]
    fn names_gbox_sets_cannot_be_replaced() {
        for name in ["CLAUDE_CONFIG_DIR", "codex_home", "Path", "TMPDIR", "GBOX_ANYTHING", "HOME"] {
            assert!(name_problem(name).is_some(), "{name} should be refused");
        }
        for name in ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ROBLOX_OPEN_CLOUD_KEY", "_private", "A1"] {
            assert!(name_problem(name).is_none(), "{name} should be allowed");
        }
        assert!(value_problem("line one\nline two").is_some());
    }

    #[test]
    fn masks_without_giving_the_value_away() {
        assert_eq!(masked("abc"), "••••••••");
        assert_eq!(masked("two words"), "••••••••");
        assert_eq!(masked("sk-live-1234567890abcd"), "••••••••abcd");
    }
}
