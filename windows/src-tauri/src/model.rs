//! Boxes and where they live on disk. Ported from Models.swift.
//!
//! The box file (`boxes.json`) uses the same fields as the Mac app's, so the two builds read each other's.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Which AI a box runs. Chosen when the box is made, and fixed from then on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Suite {
    Claude,
    Codex,
}

impl Suite {
    /// The assistant you talk to.
    pub fn name(self) -> &'static str {
        if self == Suite::Claude { "Claude" } else { "Codex" }
    }
    /// The engine behind the built-in Chat and Code tabs.
    pub fn engine_name(self) -> &'static str {
        if self == Suite::Claude { "Claude Code" } else { "Codex" }
    }
    /// The suite's own desktop app.
    pub fn app_name(self) -> &'static str {
        if self == Suite::Claude { "Claude" } else { "ChatGPT" }
    }
    pub fn raw(self) -> &'static str {
        if self == Suite::Claude { "claude" } else { "codex" }
    }
    /// The sites that are the suite's own: its web tab stays on them, and only they may be a sign-in page.
    pub fn own_hosts(self) -> &'static [&'static str] {
        if self == Suite::Claude { &["claude.ai", "claude.com", "anthropic.com"] } else { &["chatgpt.com", "openai.com"] }
    }
}

/// One isolated profile: a complete Claude or Codex on its own account.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxProfile {
    /// Upper-case, as the Mac app writes it.
    pub id: String,
    pub name: String,
    pub color_hex: String,
    /// Missing in boxes made before Codex boxes existed: those are Claude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suite: Option<Suite>,
    /// ISO 8601, as the Mac app writes it.
    pub created_at: String,
    /// Suffix of the terminal command (`gbox-<slug>`).
    pub slug: String,
    /// Optional PIN, stored only as a salted, stretched hash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_salt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_hash: Option<String>,
    /// With a PIN set: keep the box out of GBox entirely until the PIN is entered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    /// With a PIN set: Windows Hello (Touch ID on a Mac) opens the box too.
    #[serde(default, rename = "touchID", skip_serializing_if = "Option::is_none")]
    pub touch_id: Option<bool>,
    /// The account each surface first signed in to. A later change is flagged, never silently accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_account: Option<String>,
    /// What the box's tile shows in place of its first letter: "sf:" and a symbol name, or up to two characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glyph: Option<String>,
    /// Show pictures a reply links to on the web without asking each time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_pictures: Option<bool>,
}

impl BoxProfile {
    pub fn kind(&self) -> Suite {
        self.suite.unwrap_or(Suite::Claude)
    }
    pub fn has_pin(&self) -> bool {
        self.pin_salt.is_some() && self.pin_hash.is_some()
    }
    pub fn is_hidden(&self) -> bool {
        self.has_pin() && self.hidden == Some(true)
    }
    pub fn uses_touch_id(&self) -> bool {
        self.has_pin() && self.touch_id == Some(true)
    }
    pub fn matches(&self, pin: &str) -> bool {
        match (&self.pin_salt, &self.pin_hash) {
            (Some(salt), Some(hash)) => constant_eq(pin::hash(pin, salt).as_bytes(), hash.as_bytes()),
            _ => false,
        }
    }
    pub fn command(&self) -> String {
        format!("gbox-{}", self.slug)
    }
}

/// Compares without stopping at the first difference, so timing says nothing about how close a guess was.
fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub mod pin {
    use super::*;

    pub fn is_valid(pin: &str) -> bool {
        (4..=12).contains(&pin.chars().count()) && pin.chars().all(|c| c.is_ascii_digit())
    }

    pub fn make_salt() -> String {
        let mut bytes = [0u8; 16];
        getrandom::getrandom(&mut bytes).expect("the system's random source");
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    /// Salted SHA-256, repeated to slow down guessing. The same sum as the Mac app's, so a box file moves between them.
    pub fn hash(pin: &str, salt: &str) -> String {
        let mut data: Vec<u8> = format!("{salt}:{pin}").into_bytes();
        for _ in 0..150_000 {
            data = Sha256::digest(&data).to_vec();
        }
        base64::engine::general_purpose::STANDARD.encode(data)
    }
}

pub enum PinChange {
    Keep,
    Remove,
    Set(String),
}

pub mod slug {
    use super::*;

    pub fn make(name: &str, taken: &HashSet<String>) -> String {
        let mut out = String::new();
        for ch in name.to_lowercase().chars() {
            if ch.is_ascii_alphanumeric() {
                out.push(ch);
            } else if !out.is_empty() && !out.ends_with('-') {
                out.push('-');
            }
        }
        while out.ends_with('-') {
            out.pop();
        }
        if out.is_empty() {
            out = "box".into();
        }
        let mut candidate = out.clone();
        let mut n = 2;
        while taken.contains(&candidate) {
            candidate = format!("{out}-{n}");
            n += 1;
        }
        candidate
    }
}

/// Everything GBox writes, and the places outside it that a box must never touch.
#[derive(Clone, Debug)]
pub struct Paths {
    pub home: PathBuf,
    /// GBOX_HOME relocates everything GBox writes; used by the self-check.
    pub overridden: Option<PathBuf>,
    pub root: PathBuf,
    pub bin_dir: PathBuf,
    temp_base: PathBuf,
    /// The data folder of the regular, un-boxed Claude app.
    pub default_claude_data: PathBuf,
    /// Claude Code's regular config folder.
    pub default_claude_config: PathBuf,
    /// Where Codex and the ChatGPT app keep things when they run outside GBox.
    pub default_codex_home: PathBuf,
    pub default_codex_data: PathBuf,
}

impl Paths {
    pub fn from_environment() -> Paths {
        let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let overridden = std::env::var_os("GBOX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from);
        Paths::new(home, overridden)
    }

    pub fn new(home: PathBuf, overridden: Option<PathBuf>) -> Paths {
        // On Windows a box lives under %LOCALAPPDATA%: private to this Windows account and never roamed to
        // another PC. Anywhere else (a developer's Mac) GBox's own folder name is taken by the Mac app, so
        // this build keeps to a folder of its own and can never touch a real Mac GBox's boxes.
        let (local, roaming, own) = if cfg!(windows) {
            (dirs::data_local_dir().unwrap_or_else(|| home.join("AppData").join("Local")),
             dirs::config_dir().unwrap_or_else(|| home.join("AppData").join("Roaming")), "GBox")
        } else {
            let support = dirs::data_dir().unwrap_or_else(|| home.join(".local/share"));
            (support.clone(), support, "GBox-Windows-Dev")
        };
        let root = overridden.as_ref().map(|o| o.join("GBox")).unwrap_or_else(|| local.join(own));
        let bin_dir = overridden.as_ref().map(|o| o.join("bin")).unwrap_or_else(|| root.join("bin"));
        let temp_base = overridden.as_ref().map(|o| o.join("t")).unwrap_or_else(|| root.join("t"));
        // The regular, un-boxed apps' folders. With GBOX_HOME set (the self-check) even these point inside it,
        // so a check never reads anything of the real ones.
        let (roaming, regular_home) = match &overridden {
            Some(o) => (o.join("regular").join("AppData"), o.join("regular")),
            None => (roaming, home.clone()),
        };
        Paths {
            default_claude_data: roaming.join("Claude"),
            default_claude_config: regular_home.join(".claude"),
            default_codex_home: regular_home.join(".codex"),
            default_codex_data: roaming.join("Codex"),
            home, overridden, root, bin_dir, temp_base,
        }
    }

    pub fn boxes_dir(&self) -> PathBuf { self.root.join("Boxes") }
    pub fn boxes_file(&self) -> PathBuf { self.root.join("boxes.json") }
    /// Which box and tab were in front last time (never a hidden box).
    pub fn place_file(&self) -> PathBuf { self.root.join("place.json") }

    pub fn box_root(&self, b: &BoxProfile) -> PathBuf { self.boxes_dir().join(&b.id) }
    /// The desktop app's data folder for this box: sign-in, chats, Cowork, connectors.
    pub fn data(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("data") }
    /// Claude Code's config folder for this box: settings, memory, skills, history.
    pub fn claude_config(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("claude-config") }
    /// Codex's home for this box: sign-in, settings, MCP servers, skills and history.
    pub fn codex_home(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("codex-home") }
    pub fn codex_config(&self, b: &BoxProfile) -> PathBuf { self.codex_home(b).join("config.toml") }
    /// The folder the box's own engine keeps everything in.
    pub fn engine_home(&self, b: &BoxProfile) -> PathBuf {
        if b.kind() == Suite::Codex { self.codex_home(b) } else { self.claude_config(b) }
    }
    /// The web tab's own browser profile for this box: cookies, sign-in and site storage.
    pub fn web(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("web") }
    /// A short private temp folder per box, so boxes don't share scratch files or sockets.
    pub fn temp(&self, b: &BoxProfile) -> PathBuf {
        self.temp_base.join(b.id.chars().take(8).collect::<String>().to_lowercase())
    }
    /// The private scratch folder the built-in Chat runs in.
    pub fn chat_home(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("chat-home") }
    pub fn engine_state(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("engine.json") }
    pub fn desktop_mcp_config(&self, b: &BoxProfile) -> PathBuf { self.data(b).join("claude_desktop_config.json") }
    pub fn code_config(&self, b: &BoxProfile) -> PathBuf { self.claude_config(b).join(".claude.json") }
    /// Project folders this box copied in from the regular Claude app.
    pub fn imported(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("Imported") }
    /// What has been imported into this box, and under which title.
    pub fn imports_file(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("imports.json") }
    /// Last known sign-in state of the box's web tab.
    pub fn chat_state(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("chat.json") }
    /// Keys and values this box hands to its own tools, and to no other box.
    pub fn secrets_file(&self, b: &BoxProfile) -> PathBuf { self.box_root(b).join("secrets.env") }

    pub fn tilde(&self, path: &Path) -> String {
        match path.strip_prefix(&self.home) {
            Ok(rest) => format!("~{}{}", std::path::MAIN_SEPARATOR, rest.display()),
            Err(_) => path.display().to_string(),
        }
    }
}

/// The current moment as the Mac app writes dates: "2026-12-07T10:35:00Z".
pub fn iso_now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    iso_from_secs(secs)
}

pub fn iso_from_secs(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Milliseconds since 1970 for an ISO 8601 date, or 0 when it can't be read.
pub fn millis_from_iso(text: &str) -> i64 {
    let digits = |from: usize, to: usize| text.get(from..to).and_then(|s| s.parse::<i64>().ok());
    let (Some(y), Some(m), Some(d)) = (digits(0, 4), digits(5, 7), digits(8, 10)) else { return 0 };
    let (h, mi, s) = (digits(11, 13).unwrap_or(0), digits(14, 16).unwrap_or(0), digits(17, 19).unwrap_or(0));
    (days_from_civil(y, m, d) * 86_400 + h * 3600 + mi * 60 + s) * 1000
}

pub fn now_millis() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// Howard Hinnant's date algorithms.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m, d)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slug_matches_the_mac_app() {
        let mut taken = HashSet::new();
        assert_eq!(slug::make("Work", &taken), "work");
        taken.insert("work".to_string());
        assert_eq!(slug::make("Work", &taken), "work-2");
        assert_eq!(slug::make("  Client: ACME & Co. ", &HashSet::new()), "client-acme-co");
        assert_eq!(slug::make("日本", &HashSet::new()), "box");
    }

    #[test]
    fn pin_rules() {
        assert!(pin::is_valid("4827") && pin::is_valid("123456789012"));
        assert!(!pin::is_valid("123") && !pin::is_valid("1234567890123") && !pin::is_valid("12a4") && !pin::is_valid("１２３４"));
    }

    #[test]
    fn pin_hash_is_the_mac_apps() {
        // Swift: PIN.hash("4827", salt: "c2FsdHNhbHRzYWx0c2FsdA==")
        let mut data: Vec<u8> = b"c2FsdHNhbHRzYWx0c2FsdA==:4827".to_vec();
        for _ in 0..150_000 { data = Sha256::digest(&data).to_vec(); }
        assert_eq!(pin::hash("4827", "c2FsdHNhbHRzYWx0c2FsdA=="), base64::engine::general_purpose::STANDARD.encode(data));
        assert_ne!(pin::hash("4827", "a"), pin::hash("4827", "b"));
    }

    #[test]
    fn dates_round_trip() {
        assert_eq!(iso_from_secs(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_secs(1_796_639_700), "2026-12-07T10:35:00Z");
        assert_eq!(millis_from_iso("2026-12-07T10:35:00Z"), 1_796_639_700_000);
    }

    #[test]
    fn a_mac_box_file_reads_and_writes_back() {
        let text = r#"[{"colorHex":"4C8DFF","createdAt":"2026-12-04T09:00:00Z","glyph":"sf:briefcase.fill","id":"FBF6256F-0000-4000-8000-000000000001","name":"Work","slug":"work"},
            {"colorHex":"34D399","createdAt":"2026-12-04T09:00:00Z","hidden":true,"id":"FBF6256F-0000-4000-8000-000000000002","name":"Client","pinHash":"h","pinSalt":"s","slug":"client","suite":"codex","touchID":true}]"#;
        let boxes: Vec<BoxProfile> = serde_json::from_str(text).unwrap();
        assert_eq!(boxes[0].kind(), Suite::Claude);
        assert_eq!(boxes[1].kind(), Suite::Codex);
        assert!(boxes[1].is_hidden() && boxes[1].uses_touch_id() && !boxes[0].has_pin());
        let back = serde_json::to_value(&boxes).unwrap();
        assert!(back[0].get("suite").is_none() && back[0].get("pinHash").is_none());
        assert_eq!(back[1]["touchID"], true);
        assert_eq!(boxes[0].command(), "gbox-work");
    }
}
