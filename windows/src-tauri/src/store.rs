//! The boxes themselves: making, editing and deleting them, PINs and hidden boxes, which desktop apps are
//! running, and the live isolation audit. Ported from BoxStore.swift.
//!
//! This is the only place that knows a PIN's hash or that a hidden box exists. The interface is sent a
//! picture of the state (`snapshot`) that leaves both out, and asks for changes by box id.

use crate::apps::{self, ForeignInstance};
use crate::audit::{self, AuditItem, BoxExtras, BoxSnapshot};
use crate::engine::{self, Emit, Engines};
use crate::model::{self, pin, slug, BoxProfile, Paths, PinChange, Suite};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

/// What the store needs from the window it lives in. The Windows app supplies the real thing;
/// checks run with `NoHost`.
pub trait Host: Send + Sync {
    fn show_main_window(&self) {}
    fn hello_available(&self) -> bool { false }
    /// Asks Windows Hello to confirm the person. Blocks until they answer.
    fn hello_confirm(&self, _reason: &str) -> bool { false }
    /// Takes a box's web page off screen and out of memory (the box was locked).
    fn close_web(&self, _box_id: &str) {}
    /// The same, for good: the box is being deleted, and its web data with it.
    fn wipe_web(&self, _box_id: &str) {}
    /// How many boxes can be jumped to with a shortcut right now.
    fn shortcuts(&self, _count: usize) {}
    fn session_locked(&self) -> bool { false }
}

pub struct NoHost;
impl Host for NoHost {}

/// What GBox remembers about a box's web tab between launches.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatState {
    #[serde(default)]
    pub signed_in: bool,
    /// The organisation the page is signed in to; used only to spot two boxes on one account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org: Option<String>,
}

pub const TABS: [&str; 4] = ["chat", "code", "web", "overview"];

#[derive(Default)]
struct State {
    boxes: Vec<BoxProfile>,
    selection: Option<String>,
    tabs: HashMap<String, String>,
    /// Boxes whose PIN has been entered since GBox started (or since the last Lock).
    unlocked: HashSet<String>,
    /// A locked box the user tried to open; it opens as soon as its PIN is entered.
    pending_open: Option<String>,
    lockout_until: Option<i64>,
    failed_attempts: u32,
    running: HashMap<String, u32>,
    foreign: Vec<ForeignInstance>,
    snapshots: HashMap<String, BoxSnapshot>,
    sizes: HashMap<String, u64>,
    extras: HashMap<String, BoxExtras>,
    regular_account: Option<String>,
    claude_app: Option<std::path::PathBuf>,
    codex_app: Option<std::path::PathBuf>,
    /// What each Codex box's engine last said about its sign-in.
    engine_states: HashMap<String, Value>,
    chat_states: HashMap<String, ChatState>,
    path_installed: bool,
    hello_available: bool,
    /// Boxes that finished signing in a moment ago, for the confirmation banner.
    freshly_signed_in: HashMap<String, Instant>,
    /// Boxes GBox has asked the desktop app to start and that haven't shown up yet.
    launching: HashSet<String>,
    tick: u64,
}

impl State {
    fn is_locked(&self, b: &BoxProfile) -> bool { b.has_pin() && !self.unlocked.contains(&b.id) }
    fn is_concealed(&self, b: &BoxProfile) -> bool { b.is_hidden() && self.is_locked(b) }
    /// Hidden boxes only exist in the interface while unlocked.
    fn visible(&self) -> Vec<&BoxProfile> { self.boxes.iter().filter(|b| !self.is_concealed(b)).collect() }
    fn find(&self, id: &str) -> Option<&BoxProfile> { self.boxes.iter().find(|b| b.id == id) }
    fn index(&self, id: &str) -> Option<usize> { self.boxes.iter().position(|b| b.id == id) }
    fn seen(&self, id: &str) -> Option<&BoxProfile> { self.find(id).filter(|b| !self.is_concealed(b)) }

    fn locked_out(&self) -> bool { self.lockout_until.map(|until| until > model::now_millis()).unwrap_or(false) }

    fn register_failure(&mut self) {
        self.failed_attempts += 1;
        if self.failed_attempts >= 5 {
            self.failed_attempts = 0;
            self.lockout_until = Some(model::now_millis() + 30_000);
        }
    }

    fn engine_flag(&self, id: &str, key: &str) -> Option<&Value> { self.engine_states.get(id).and_then(|s| s.get(key)) }

    /// Signed in anywhere: the web tab, the box's desktop app or its engine.
    fn is_signed_in(&self, b: &BoxProfile) -> bool {
        self.chat_states.get(&b.id).map(|s| s.signed_in).unwrap_or(false)
            || self.snapshots.get(&b.id).map(|s| s.signed_in).unwrap_or(false)
            || self.engine_flag(&b.id, "signedIn").and_then(Value::as_bool) == Some(true)
    }

    /// The account a Codex box's engine is signed in to right now.
    fn codex_account(&self, b: &BoxProfile) -> Option<String> {
        if b.kind() != Suite::Codex || self.engine_flag(&b.id, "signedIn").and_then(Value::as_bool) != Some(true) { return None; }
        self.engine_flag(&b.id, "account").and_then(Value::as_str).map(String::from)
    }

    fn chat_org(&self, id: &str) -> Option<&str> {
        self.chat_states.get(id).filter(|s| s.signed_in).and_then(|s| s.org.as_deref())
    }

    fn desktop_account(&self, id: &str) -> Option<&str> { self.snapshots.get(id).and_then(|s| s.account_uuid.as_deref()) }

    /// Other boxes signed in to the same account as this one. Should be empty.
    fn boxes_sharing_account(&self, b: &BoxProfile) -> Vec<&BoxProfile> {
        if b.kind() == Suite::Codex {
            let Some(account) = self.codex_account(b) else { return vec![] };
            return self.boxes.iter().filter(|o| o.id != b.id && !self.is_concealed(o) && self.codex_account(o).as_deref() == Some(account.as_str())).collect();
        }
        let desktop = self.desktop_account(&b.id);
        let org = self.chat_org(&b.id);
        if desktop.is_none() && org.is_none() { return vec![]; }
        self.boxes.iter().filter(|o| {
            if o.id == b.id || self.is_concealed(o) { return false; }
            (desktop.is_some() && self.desktop_account(&o.id) == desktop) || (org.is_some() && self.chat_org(&o.id) == org)
        }).collect()
    }

    /// True when a surface of this box is now on a different account than it first signed in to.
    fn account_changed(&self, b: &BoxProfile) -> bool {
        if b.kind() == Suite::Codex {
            return match (&b.pinned_account, self.codex_account(b)) { (Some(pinned), Some(now)) => *pinned != now, _ => false };
        }
        if let (Some(pinned), Some(now)) = (&b.pinned_account, self.desktop_account(&b.id)) { if pinned != now { return true; } }
        if let (Some(pinned), Some(now)) = (&b.pinned_org, self.chat_org(&b.id)) { if pinned != now { return true; } }
        false
    }

    fn shares_regular(&self, b: &BoxProfile) -> bool {
        b.kind() == Suite::Claude && self.desktop_account(&b.id).is_some() && self.desktop_account(&b.id) == self.regular_account.as_deref()
    }

    /// Other instances of this box's desktop app that are running right now, by display name.
    fn others_running(&self, b: &BoxProfile) -> Vec<String> {
        let mut names: Vec<String> = self.boxes.iter()
            .filter(|o| o.id != b.id && o.kind() == b.kind() && self.running.contains_key(&o.id))
            .map(|o| if self.is_concealed(o) { format!("{} (another profile)", b.kind().app_name()) } else { o.name.clone() }).collect();
        names.extend(self.foreign.iter().filter(|f| f.suite == b.kind()).map(|f| f.label.clone()));
        names
    }

    /// The box's full isolation audit: live account checks plus what its files show.
    fn audit(&self, paths: &Paths, b: &BoxProfile) -> Vec<AuditItem> {
        let mut items = vec![AuditItem::new("stores", "Own sign-in stores",
            "Chat, desktop app and Terminal each keep this box's sign-in in a store no other box can open.", "pass")];
        let shared = self.boxes_sharing_account(b);
        items.push(if shared.is_empty() {
            AuditItem::new("account", "Account used by this box only",
                           if self.is_signed_in(b) { "No other box is signed in to this account." } else { "Not signed in yet." }, "pass")
        } else {
            AuditItem::new("account", format!("Account shared with {}", shared.iter().map(|o| o.name.as_str()).collect::<Vec<_>>().join(", ")),
                           "Two boxes on one account can see the same chats. Sign out of the wrong one.", "fail")
        });
        items.push(if self.account_changed(b) {
            AuditItem::new("pin", "Signed in to a different account than before",
                           "This box was set up with another account. If that wasn't you, sign out.", "fail")
        } else {
            AuditItem::new("pin", "Same account as when it was set up", "GBox flags it if this box is ever signed in to a different account.", "pass")
        });
        if let Some(extras) = self.extras.get(&b.id) { items.extend(extras.file_audit.iter().cloned()); }
        if b.kind() == Suite::Codex {
            items.push(AuditItem::new("suite", "Kept apart from your regular Codex",
                format!("This box never reads or writes {} or the regular ChatGPT app's data. API keys in your shell don't reach it.", paths.tilde(&paths.default_codex_home)), "pass"));
        } else {
            items.push(AuditItem::new("import", "Imports stay in this box",
                "Sessions imported here are copied into this box only. A session, or its folder, can never be in two boxes.", "pass"));
            if self.foreign.iter().any(|f| f.suite == Suite::Claude) {
                items.push(AuditItem::new("regular", "A Claude outside GBox is open",
                    "Fine day to day. Close it during a box's first desktop sign-in so the sign-in link can't land there.", "warn"));
            }
        }
        items
    }
}

/// A box as the interface is allowed to see it: no PIN salt, no PIN hash.
fn box_json(b: &BoxProfile, locked: bool) -> Value {
    json!({
        "id": b.id, "name": b.name, "colorHex": b.color_hex, "kind": b.kind().raw(), "slug": b.slug, "command": b.command(),
        "createdAt": model::millis_from_iso(&b.created_at), "hasPIN": b.has_pin(), "isHidden": b.is_hidden(),
        "usesTouchID": b.uses_touch_id(), "locked": locked, "glyph": b.glyph, "webPictures": b.web_pictures == Some(true),
        "pinnedOrg": b.pinned_org, "pinnedAccount": b.pinned_account,
    })
}

fn sorted(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<(String, Value)> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(entries.into_iter().map(|(k, v)| (k, sorted(v))).collect())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sorted).collect()),
        other => other,
    }
}

pub struct Store {
    pub paths: Paths,
    pub engines: Engines,
    state: Mutex<State>,
    emit: Emit,
    host: Arc<dyn Host>,
    /// `false` skips the timer and anything that touches the rest of the PC (used by the self-check).
    background: bool,
    last_sent: Mutex<String>,
    hello_prompting: AtomicBool,
    stopped: AtomicBool,
}

impl Store {
    pub fn new(paths: Paths, emit: Emit, host: Arc<dyn Host>, background: bool) -> Arc<Store> {
        let store = Arc::new(Store {
            paths, engines: Engines::default(), state: Mutex::new(State::default()), emit, host, background,
            last_sent: Mutex::new(String::new()), hello_prompting: AtomicBool::new(false), stopped: AtomicBool::new(false),
        });
        store.load();
        {
            let mut s = store.state.lock().unwrap();
            s.claude_app = apps::locate(&store.paths, Suite::Claude);
            s.codex_app = apps::locate(&store.paths, Suite::Codex);
            s.path_installed = crate::terminal::is_on_path(&store.paths);
            s.hello_available = background && store.host.hello_available();
            let boxes = s.boxes.clone();
            for b in &boxes {
                if let Some(state) = std::fs::read(store.paths.chat_state(b)).ok().and_then(|d| serde_json::from_slice::<ChatState>(&d).ok()) {
                    s.chat_states.insert(b.id.clone(), state);
                }
                if b.kind() == Suite::Codex { s.engine_states.insert(b.id.clone(), engine::load_state(&store.paths, b)); }
            }
        }
        store.sync_side_effects();
        if background {
            store.refresh();
            let weak: Weak<Store> = Arc::downgrade(&store);
            std::thread::spawn(move || {
                let mut last = Instant::now();
                loop {
                    std::thread::sleep(Duration::from_millis(1500));
                    let Some(store) = weak.upgrade() else { break };
                    if store.stopped.load(Ordering::SeqCst) { break; }
                    // A long gap between two ticks means the PC was asleep: lock, as the Mac app does when the screen sleeps.
                    let slept = last.elapsed() > Duration::from_secs(45);
                    last = Instant::now();
                    if slept || store.host.session_locked() { store.lock_all(false); }
                    store.refresh();
                }
            });
        }
        store
    }

    // MARK: Persistence

    fn load(&self) {
        let mut s = self.state.lock().unwrap();
        let Ok(data) = std::fs::read(self.paths.boxes_file()) else { return };
        s.boxes = serde_json::from_slice(&data).unwrap_or_default();
        // Pick up where the last session left off. Hidden boxes are never remembered.
        let place: Value = std::fs::read(self.paths.place_file()).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or(json!({}));
        let mut restored = HashMap::new();
        for (key, value) in place.get("tabs").and_then(Value::as_object).into_iter().flatten() {
            let Some(tab) = value.as_str() else { continue };
            if TABS.contains(&tab) && tab != "web" && s.boxes.iter().any(|b| b.id == *key && !b.is_hidden()) {
                restored.insert(key.clone(), tab.to_string());
            }
        }
        s.tabs = restored;
        let last = place.get("box").and_then(Value::as_str);
        let visible = s.visible();
        s.selection = visible.iter().find(|b| Some(b.id.as_str()) == last).or(visible.first()).map(|b| b.id.clone());
    }

    /// Saves which box and tab are in front, leaving hidden boxes out entirely.
    fn remember_place(&self, s: &State) {
        let open: Vec<&BoxProfile> = s.boxes.iter().filter(|b| !b.is_hidden()).collect();
        let mut place = Map::new();
        if let Some(selection) = &s.selection {
            if open.iter().any(|b| b.id == *selection) { place.insert("box".into(), json!(selection)); }
        }
        let saved: Map<String, Value> = open.iter().filter_map(|b| s.tabs.get(&b.id).map(|tab| (b.id.clone(), json!(tab)))).collect();
        place.insert("tabs".into(), Value::Object(saved));
        let _ = engine::write_private(&self.paths.place_file(), Value::Object(place).to_string().as_bytes());
    }

    fn save(&self, s: &State) {
        let text = serde_json::to_string_pretty(&sorted(serde_json::to_value(&s.boxes).unwrap_or(json!([])))).unwrap_or_default();
        if let Err(error) = engine::write_private(&self.paths.boxes_file(), text.as_bytes()) {
            self.error(format!("Couldn't save your boxes: {error}"));
        }
    }

    fn create_folders(&self, b: &BoxProfile) {
        // Owner-only, so other accounts on this PC can't read a box.
        for dir in [self.paths.box_root(b), self.paths.data(b), self.paths.claude_config(b), self.paths.codex_home(b), self.paths.temp(b)] {
            engine::make_private_dir(&dir);
        }
        if b.kind() == Suite::Codex { engine::pin_stores(&self.paths, b); }
    }

    fn sync_side_effects(&self) {
        let (all, open, visible) = {
            let s = self.state.lock().unwrap();
            (s.boxes.clone(), s.boxes.iter().filter(|b| !s.is_locked(b)).cloned().collect::<Vec<_>>(), s.visible().len())
        };
        // Boxes made by an earlier version get anything they're missing, such as a private temp folder.
        for b in &all { self.create_folders(b); }
        // A locked box has no terminal command and no shortcut slot it could be opened from.
        crate::terminal::sync(&self.paths, &open.iter().collect::<Vec<_>>());
        if self.background { self.host.shortcuts(visible); }
    }

    fn error(&self, message: String) { (self.emit)("store.error", json!(message)); }

    // MARK: What the interface sees

    pub fn snapshot(&self) -> Value {
        let s = self.state.lock().unwrap();
        let visible = s.visible();
        let ids: HashSet<&str> = visible.iter().map(|b| b.id.as_str()).collect();
        let mut out = Map::new();
        out.insert("boxes".into(), Value::Array(visible.iter().map(|b| box_json(b, s.is_locked(b))).collect()));
        out.insert("selection".into(), json!(s.selection.as_ref().filter(|id| ids.contains(id.as_str()))));
        let per_box = |make: &dyn Fn(&BoxProfile) -> Option<Value>| -> Value {
            Value::Object(visible.iter().filter_map(|b| make(b).map(|v| (b.id.clone(), v))).collect())
        };
        out.insert("tabs".into(), per_box(&|b| s.tabs.get(&b.id).map(|t| json!(t))));
        out.insert("anyUnlocked".into(), json!(!s.unlocked.is_empty()));
        out.insert("lockoutUntil".into(), json!(s.lockout_until.filter(|until| *until > model::now_millis())));
        out.insert("pendingOpen".into(), json!(s.pending_open.as_ref().filter(|id| ids.contains(id.as_str()))));
        out.insert("running".into(), per_box(&|b| s.running.contains_key(&b.id).then(|| json!(true))));
        let mut launching: Vec<&String> = s.launching.iter().filter(|id| ids.contains(id.as_str())).collect();
        launching.sort();
        out.insert("launching".into(), json!(launching));
        out.insert("foreign".into(), json!(s.foreign));
        // What a locked box holds stays out of sight until it is unlocked: its account, usage and servers.
        let open = |b: &BoxProfile| !s.is_locked(b);
        out.insert("snapshots".into(), per_box(&|b| if open(b) { s.snapshots.get(&b.id).map(|snap| json!(snap)) } else { None }));
        out.insert("sizes".into(), per_box(&|b| s.sizes.get(&b.id).map(|size| json!(size))));
        out.insert("extras".into(), per_box(&|b| if open(b) { s.extras.get(&b.id).map(|e| json!({ "desktopMCP": e.desktop_mcp, "codeMCP": e.code_mcp })) } else { None }));
        out.insert("audits".into(), per_box(&|b| open(b).then(|| json!(s.audit(&self.paths, b)))));
        out.insert("chatStates".into(), per_box(&|b| if open(b) { s.chat_states.get(&b.id).map(|c| json!({ "signedIn": c.signed_in, "org": c.org })) } else { None }));
        out.insert("engineStates".into(), per_box(&|b| if open(b) { s.engine_states.get(&b.id).cloned() } else { None }));
        out.insert("signedIn".into(), per_box(&|b| Some(json!(open(b) && s.is_signed_in(b)))));
        let mut fresh: Vec<&String> = s.freshly_signed_in.keys().filter(|id| ids.contains(id.as_str())).collect();
        fresh.sort();
        out.insert("freshlySignedIn".into(), json!(fresh));
        out.insert("accountChanged".into(), per_box(&|b| Some(json!(open(b) && s.account_changed(b)))));
        out.insert("sharesRegular".into(), per_box(&|b| Some(json!(open(b) && s.shares_regular(b)))));
        // Sessions come from the regular Claude app, so they only fit an open Claude box.
        out.insert("canImport".into(), per_box(&|b| Some(json!(open(b) && b.kind() == Suite::Claude))));
        out.insert("claudeApp".into(), json!(s.claude_app.is_some()));
        out.insert("codexApp".into(), json!(s.codex_app.is_some()));
        out.insert("pathInstalled".into(), json!(s.path_installed));
        out.insert("touchIDAvailable".into(), json!(s.hello_available));
        out.insert("platform".into(), json!(if cfg!(windows) { "windows" } else { "macos" }));
        out.insert("version".into(), json!(env!("CARGO_PKG_VERSION")));
        out.insert("home".into(), json!(self.paths.home.display().to_string()));
        out.insert("root".into(), json!(self.paths.root.display().to_string()));
        Value::Object(out)
    }

    /// Sends the interface the current picture, if anything in it changed.
    pub fn publish(&self) {
        let snapshot = self.snapshot();
        let text = snapshot.to_string();
        let mut last = self.last_sent.lock().unwrap();
        if *last == text { return; }
        *last = text;
        drop(last);
        (self.emit)("store", snapshot);
    }

    /// A box the caller may work in: it exists and is not locked. Everything that reads or runs
    /// inside a box goes through here.
    pub fn usable(&self, id: &str) -> Result<BoxProfile, String> {
        let s = self.state.lock().unwrap();
        match s.find(id) {
            Some(b) if !s.is_locked(b) => Ok(b.clone()),
            // The same answer whether the box is locked, hidden or was never there.
            _ => Err("That box isn't open.".into()),
        }
    }

    /// Every box, for checks that must look across them (which folders belong to someone else).
    pub fn all_boxes(&self) -> Vec<BoxProfile> { self.state.lock().unwrap().boxes.clone() }

    /// The ids of boxes that are hidden and locked: nothing may name them or what they hold.
    pub fn concealed(&self) -> std::collections::HashSet<String> {
        let s = self.state.lock().unwrap();
        s.boxes.iter().filter(|b| s.is_concealed(b)).map(|b| b.id.clone()).collect()
    }

    /// The boxes that are open right now (not locked).
    pub fn open_boxes(&self) -> Vec<BoxProfile> {
        let s = self.state.lock().unwrap();
        s.boxes.iter().filter(|b| !s.is_locked(b)).cloned().collect()
    }

    pub fn visible_count(&self) -> usize { self.state.lock().unwrap().visible().len() }

    // MARK: Editing

    #[allow(clippy::too_many_arguments)]
    pub fn add_box(&self, name: &str, color_hex: &str, suite: Suite, new_pin: Option<&str>, hidden: bool, touch_id: bool, glyph: Option<&str>) -> Result<Value, String> {
        let clean = name.trim();
        if clean.is_empty() { return Err("Give the box a name.".into()); }
        if color_hex.len() != 6 || !color_hex.chars().all(|c| c.is_ascii_hexdigit()) { return Err("That colour isn't one GBox knows.".into()); }
        let made = {
            let mut s = self.state.lock().unwrap();
            let taken: HashSet<String> = s.boxes.iter().map(|b| b.slug.clone()).collect();
            let mut b = BoxProfile {
                id: uuid::Uuid::new_v4().to_string().to_uppercase(), name: clean.to_string(), color_hex: color_hex.to_uppercase(),
                // Left out for Claude, so a box file written here still opens in an older GBox.
                suite: (suite != Suite::Claude).then_some(suite), created_at: model::iso_now(), slug: slug::make(clean, &taken),
                pin_salt: None, pin_hash: None, hidden: None, touch_id: None, pinned_org: None, pinned_account: None,
                glyph: glyph.filter(|g| !g.is_empty()).map(String::from), web_pictures: None,
            };
            if let Some(value) = new_pin.filter(|p| pin::is_valid(p)) {
                let salt = pin::make_salt();
                b.pin_hash = Some(pin::hash(value, &salt));
                b.pin_salt = Some(salt);
                b.hidden = Some(hidden);
                b.touch_id = touch_id.then_some(true);
                s.unlocked.insert(b.id.clone());
            }
            s.boxes.push(b.clone());
            s.selection = Some(b.id.clone());
            self.save(&s);
            self.remember_place(&s);
            b
        };
        self.sync_side_effects();
        if self.background { self.refresh(); } else { self.publish(); }
        Ok(box_json(&made, false))
    }

    pub fn set_web_pictures(&self, id: &str, always: bool) -> Result<(), String> {
        self.usable(id)?;
        let mut s = self.state.lock().unwrap();
        if let Some(i) = s.index(id) {
            s.boxes[i].web_pictures = always.then_some(true);
            self.save(&s);
        }
        drop(s);
        self.publish();
        Ok(())
    }

    /// `glyph`: `None` keeps the tile as it is, `Some(None)` goes back to the first letter.
    #[allow(clippy::too_many_arguments)]
    pub fn update(&self, id: &str, name: &str, color_hex: &str, change: PinChange, hidden: bool, touch_id: bool, glyph: Option<Option<String>>) -> Result<(), String> {
        self.usable(id)?;
        let clean = name.trim();
        if clean.is_empty() { return Err("Give the box a name.".into()); }
        if color_hex.len() != 6 || !color_hex.chars().all(|c| c.is_ascii_hexdigit()) { return Err("That colour isn't one GBox knows.".into()); }
        if let PinChange::Set(value) = &change { if !pin::is_valid(value) { return Err("A PIN is 4 to 12 digits.".into()); } }
        {
            let mut s = self.state.lock().unwrap();
            let Some(i) = s.index(id) else { return Ok(()) };
            if clean != s.boxes[i].name {
                let taken: HashSet<String> = s.boxes.iter().filter(|b| b.id != id).map(|b| b.slug.clone()).collect();
                s.boxes[i].name = clean.to_string();
                s.boxes[i].slug = slug::make(clean, &taken);
            }
            s.boxes[i].color_hex = color_hex.to_uppercase();
            if let Some(glyph) = glyph { s.boxes[i].glyph = glyph.filter(|g| !g.is_empty()); }
            match change {
                PinChange::Keep => {}
                PinChange::Remove => { s.boxes[i].pin_salt = None; s.boxes[i].pin_hash = None; }
                PinChange::Set(value) => {
                    let salt = pin::make_salt();
                    s.boxes[i].pin_hash = Some(pin::hash(&value, &salt));
                    s.boxes[i].pin_salt = Some(salt);
                    s.unlocked.insert(id.to_string());
                }
            }
            let has_pin = s.boxes[i].has_pin();
            s.boxes[i].hidden = has_pin.then_some(hidden);
            s.boxes[i].touch_id = (has_pin && touch_id).then_some(true);
            if !has_pin { s.unlocked.remove(id); }
            self.save(&s);
            self.remember_place(&s);
        }
        self.sync_side_effects();
        self.publish();
        Ok(())
    }

    /// Moves the box's folder to the Recycle Bin (recoverable) and forgets the box.
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let b = self.usable(id)?;
        if self.state.lock().unwrap().running.contains_key(id) { return Err(format!("Quit {} before deleting it.", b.name)); }
        // Nothing of the box may still be open when its folder goes: its web page and its engines hold files in it.
        self.host.wipe_web(id);
        self.engines.close(id);
        let root = self.paths.box_root(&b);
        if root.exists() {
            let bin = if cfg!(windows) { "Recycle Bin" } else { "Trash" };
            let mut outcome = Ok(());
            // A program that has just been told to stop can take a moment to let go of its files.
            for attempt in 0..8 {
                outcome = if self.paths.overridden.is_some() { std::fs::remove_dir_all(&root).map_err(|e| e.to_string()) }
                          else { trash::delete(&root).map_err(|e| e.to_string()) };
                if outcome.is_ok() || !root.exists() { outcome = Ok(()); break; }
                std::thread::sleep(Duration::from_millis(150 * (attempt + 1)));
            }
            if let Err(error) = outcome { return Err(format!("Couldn't move {} to the {bin}: {error}", b.name)); }
        }
        let _ = std::fs::remove_dir_all(self.paths.temp(&b));
        {
            let mut s = self.state.lock().unwrap();
            s.boxes.retain(|other| other.id != id);
            s.tabs.remove(id);
            s.chat_states.remove(id);
            s.snapshots.remove(id);
            s.sizes.remove(id);
            s.extras.remove(id);
            s.engine_states.remove(id);
            s.unlocked.remove(id);
            if s.selection.as_deref() == Some(id) { s.selection = s.visible().first().map(|b| b.id.clone()); }
            self.save(&s);
            self.remember_place(&s);
        }
        self.sync_side_effects();
        self.publish();
        Ok(())
    }

    // MARK: Selection

    pub fn select(&self, id: &str) {
        let mut s = self.state.lock().unwrap();
        if s.seen(id).is_none() { return; }
        s.selection = Some(id.to_string());
        self.remember_place(&s);
        drop(s);
        self.publish();
    }

    pub fn set_tab(&self, id: &str, tab: &str) {
        let mut s = self.state.lock().unwrap();
        if s.seen(id).is_none() || !TABS.contains(&tab) { return; }
        s.tabs.insert(id.to_string(), tab.to_string());
        self.remember_place(&s);
        drop(s);
        self.publish();
    }

    pub fn select_adjacent(&self, delta: i64) {
        let mut s = self.state.lock().unwrap();
        let ids: Vec<String> = s.visible().iter().map(|b| b.id.clone()).collect();
        if ids.is_empty() { return; }
        let current = ids.iter().position(|id| Some(id) == s.selection.as_ref()).unwrap_or(0) as i64;
        let count = ids.len() as i64;
        s.selection = Some(ids[(current + delta).rem_euclid(count) as usize].clone());
        self.remember_place(&s);
        drop(s);
        self.publish();
    }

    /// Brings GBox forward on the box in this position (a shortcut, or the tray menu).
    pub fn show(&self, index: usize) {
        let id = self.state.lock().unwrap().visible().get(index).map(|b| b.id.clone());
        if let Some(id) = id {
            self.select(&id);
            self.host.show_main_window();
        }
    }

    // MARK: PIN and hiding

    /// Unlocks one box. Returns false for a wrong PIN or during a cool-down.
    pub fn unlock(self: &Arc<Self>, id: &str, entered: &str) -> bool {
        let open_now = {
            let mut s = self.state.lock().unwrap();
            if s.locked_out() { return false; }
            let matched = s.find(id).map(|b| b.matches(entered)).unwrap_or(false);
            if !matched {
                s.register_failure();
                drop(s);
                self.publish();
                return false;
            }
            s.failed_attempts = 0;
            s.unlocked.insert(id.to_string());
            if s.pending_open.as_deref() == Some(id) { s.pending_open = None; true } else { false }
        };
        self.sync_side_effects();
        self.publish();
        if open_now { self.open(id); }
        true
    }

    /// Unlocks every locked box that uses this PIN, hidden ones included.
    pub fn unlock_any(&self, entered: &str) -> bool {
        {
            let mut s = self.state.lock().unwrap();
            if s.locked_out() { return false; }
            let matches: Vec<String> = s.boxes.iter().filter(|b| s.is_locked(b) && b.matches(entered)).map(|b| b.id.clone()).collect();
            let Some(first) = matches.first().cloned() else {
                s.register_failure();
                drop(s);
                self.publish();
                return false;
            };
            s.failed_attempts = 0;
            s.unlocked.extend(matches);
            s.selection = Some(first);
        }
        self.sync_side_effects();
        self.publish();
        true
    }

    /// Unlocks one box after Windows Hello said yes. Only a box that opted in can be opened this way.
    fn apply_hello(self: &Arc<Self>, id: &str) -> bool {
        let open_now = {
            let mut s = self.state.lock().unwrap();
            let allowed = s.find(id).map(|b| b.uses_touch_id() && s.is_locked(b)).unwrap_or(false);
            if !allowed { return false; }
            s.unlocked.insert(id.to_string());
            if s.pending_open.as_deref() == Some(id) { s.pending_open = None; true } else { false }
        };
        self.sync_side_effects();
        self.publish();
        if open_now { self.open(id); }
        true
    }

    /// Unlocks every locked box that opted in to Windows Hello, hidden ones included.
    fn apply_hello_to_all(&self) -> bool {
        {
            let mut s = self.state.lock().unwrap();
            let matches: Vec<(String, bool)> = s.boxes.iter().filter(|b| s.is_locked(b) && b.uses_touch_id()).map(|b| (b.id.clone(), b.is_hidden())).collect();
            let Some(first) = matches.first() else { return false };
            let front = matches.iter().find(|(_, hidden)| *hidden).unwrap_or(first).0.clone();
            s.unlocked.extend(matches.iter().map(|(id, _)| id.clone()));
            s.selection = Some(front);
        }
        self.sync_side_effects();
        self.publish();
        true
    }

    /// Asks Windows Hello, then opens this box if it allows that. Blocks while the prompt is up.
    pub fn unlock_with_hello(self: &Arc<Self>, id: &str) -> bool {
        let name = {
            let s = self.state.lock().unwrap();
            match s.seen(id) {
                Some(b) if s.hello_available && b.uses_touch_id() && s.is_locked(b) => b.name.clone(),
                _ => return false,
            }
        };
        if self.hello_prompting.swap(true, Ordering::SeqCst) { return false; }
        let confirmed = self.host.hello_confirm(&format!("unlock the {name} box"));
        self.hello_prompting.store(false, Ordering::SeqCst);
        confirmed && self.apply_hello(id)
    }

    /// Asks Windows Hello without naming any box, then opens every box that allows it.
    /// The prompt is shown whether or not such a box exists, so it gives nothing away.
    pub fn unlock_any_with_hello(&self) -> &'static str {
        if !self.state.lock().unwrap().hello_available || self.hello_prompting.swap(true, Ordering::SeqCst) { return "cancelled"; }
        let confirmed = self.host.hello_confirm("unlock your boxes");
        self.hello_prompting.store(false, Ordering::SeqCst);
        if !confirmed { return "cancelled"; }
        if self.apply_hello_to_all() { "unlocked" } else { "nothing" }
    }

    /// Locks every PIN-protected box again. Hidden boxes vanish, and with `quit_hidden` their desktop apps are closed too.
    pub fn lock_all(&self, quit_hidden: bool) {
        let protected: Vec<String> = {
            let s = self.state.lock().unwrap();
            if s.unlocked.is_empty() && s.pending_open.is_none() { return; }
            if quit_hidden {
                for b in s.boxes.iter().filter(|b| b.is_hidden()) {
                    if let Some(pid) = s.running.get(&b.id) { apps::terminate(*pid); }
                }
            }
            s.boxes.iter().filter(|b| b.has_pin()).map(|b| b.id.clone()).collect()
        };
        // Locked boxes keep no live page on screen or in memory, and no engine running.
        for id in &protected {
            self.host.close_web(id);
            self.engines.close(id);
        }
        {
            let mut s = self.state.lock().unwrap();
            s.unlocked.clear();
            s.pending_open = None;
            let selected = s.selection.clone().and_then(|id| s.seen(&id).map(|b| b.id.clone()));
            if selected.is_none() { s.selection = s.visible().first().map(|b| b.id.clone()); }
        }
        (self.emit)("store.present", json!({ "editor": null }));
        self.sync_side_effects();
        self.publish();
    }

    // MARK: Desktop apps

    pub fn others_running(&self, id: &str) -> Vec<String> {
        let s = self.state.lock().unwrap();
        s.seen(id).map(|b| s.others_running(b)).unwrap_or_default()
    }

    fn locate_apps(&self) {
        let (claude, codex) = (apps::locate(&self.paths, Suite::Claude), apps::locate(&self.paths, Suite::Codex));
        let mut s = self.state.lock().unwrap();
        s.claude_app = claude;
        s.codex_app = codex;
    }

    /// Switches to the box's desktop app if it is running, otherwise starts it. A locked box asks for its PIN first.
    pub fn open(self: &Arc<Self>, id: &str) {
        {
            let mut s = self.state.lock().unwrap();
            let Some(b) = s.find(id).cloned() else { return };
            if s.is_locked(&b) {
                if b.is_hidden() { return; }
                s.selection = Some(b.id.clone());
                s.pending_open = Some(b.id.clone());
                drop(s);
                self.publish();
                self.host.show_main_window();
                return;
            }
            if let Some(pid) = s.running.get(id) {
                apps::activate(*pid);
                return;
            }
        }
        self.locate_apps();
        let guard = {
            let s = self.state.lock().unwrap();
            let Some(b) = s.find(id) else { return };
            let app = if b.kind() == Suite::Codex { &s.codex_app } else { &s.claude_app };
            if app.is_none() {
                drop(s);
                let codex = self.usable(id).map(|b| b.kind() == Suite::Codex).unwrap_or(false);
                self.error(if codex { "The ChatGPT desktop app isn't installed. Get it from chatgpt.com/download, then try again.".into() }
                           else { "Claude isn't installed. Get it from claude.ai/download, then try again.".into() });
                self.publish();
                return;
            }
            // Claude's desktop sign-in comes back as a link Windows may hand to the wrong Claude. Codex's
            // doesn't: its app shares the box's own sign-in, so there is nothing to guard.
            let signed_in = s.snapshots.get(id).map(|snap| snap.signed_in).unwrap_or(false);
            b.kind() == Suite::Claude && !signed_in && !s.others_running(b).is_empty()
        };
        if guard {
            (self.emit)("store.present", json!({ "signInGuard": id }));
            self.host.show_main_window();
            return;
        }
        self.launch(id);
    }

    pub fn launch(self: &Arc<Self>, id: &str) {
        let Ok(b) = self.usable(id) else { return };
        let app = {
            let mut s = self.state.lock().unwrap();
            let app = if b.kind() == Suite::Codex { s.codex_app.clone() } else { s.claude_app.clone() };
            if app.is_some() { s.launching.insert(b.id.clone()); }
            app
        };
        let Some(app) = app else { return };
        self.create_folders(&b);
        self.publish();
        let store = self.clone();
        std::thread::spawn(move || {
            let outcome = apps::launch(&store.paths, &b, &app);
            {
                let mut s = store.state.lock().unwrap();
                s.launching.remove(&b.id);
                if let Ok(pid) = &outcome { s.running.insert(b.id.clone(), *pid); }
            }
            if let Err(error) = outcome { store.error(format!("Couldn't open {}: {error}", b.name)); }
            store.publish();
            // The app takes a moment to show up as itself; the next scans settle which copy is the box's.
            std::thread::sleep(Duration::from_millis(1200));
            store.refresh();
        });
    }

    /// Quits every other copy of the box's desktop app, waits for them to exit, then opens the box alone.
    pub fn close_others_and_open(self: &Arc<Self>, id: &str) {
        let Ok(b) = self.usable(id) else { return };
        let (pids, same_suite, boxes) = {
            let mut s = self.state.lock().unwrap();
            let same: HashSet<String> = s.boxes.iter().filter(|o| o.kind() == b.kind()).map(|o| o.id.clone()).collect();
            let mut pids: Vec<u32> = s.running.iter().filter(|(other, _)| *other != &b.id && same.contains(*other)).map(|(_, pid)| *pid).collect();
            pids.extend(s.foreign.iter().filter(|f| f.suite == b.kind()).map(|f| f.pid));
            s.launching.insert(b.id.clone());
            (pids, same, s.boxes.clone())
        };
        for pid in pids { apps::terminate(pid); }
        self.publish();
        let store = self.clone();
        std::thread::spawn(move || {
            for _ in 0..60 {
                std::thread::sleep(Duration::from_millis(250));
                let scan = apps::scan(&store.paths, &boxes);
                if !scan.foreign.iter().any(|f| f.suite == b.kind()) && scan.running.keys().all(|other| *other == b.id || !same_suite.contains(other)) { break; }
            }
            store.launch(&b.id);
        });
    }

    pub fn quit(&self, id: &str) {
        let pid = self.state.lock().unwrap().running.get(id).copied();
        if let Some(pid) = pid { apps::terminate(pid); }
    }

    // MARK: Shell

    pub fn add_to_path(&self) -> Result<(), String> {
        crate::terminal::add_to_path(&self.paths).map_err(|error| format!("Couldn't update your PATH: {error}"))?;
        self.state.lock().unwrap().path_installed = true;
        self.publish();
        Ok(())
    }

    // MARK: Accounts

    /// What the box's web tab found out about its sign-in. Only whether it is signed in, and to which organisation.
    pub fn set_chat_state(&self, id: &str, state: ChatState) {
        {
            let mut s = self.state.lock().unwrap();
            let Some(i) = s.index(id) else { return };
            // Remember the first account this box's web tab signed in to.
            if state.signed_in && state.org.is_some() && s.boxes[i].pinned_org.is_none() {
                s.boxes[i].pinned_org = state.org.clone();
                self.save(&s);
            }
            if s.chat_states.get(id) == Some(&state) { return; }
            let _ = engine::write_private(&self.paths.chat_state(&s.boxes[i]), serde_json::to_vec(&state).unwrap_or_default().as_slice());
            s.chat_states.insert(id.to_string(), state);
        }
        self.publish();
    }

    /// A box's engine signed in: remember the first account a Codex box used, to flag a later change.
    pub fn engine_signed_in(&self, id: &str, name: Option<&str>) {
        {
            let mut s = self.state.lock().unwrap();
            let Some(i) = s.index(id) else { return };
            if s.boxes[i].kind() != Suite::Codex { return; }
            let state = engine::load_state(&self.paths, &s.boxes[i]);
            s.engine_states.insert(id.to_string(), state);
            if let (Some(name), None) = (name, &s.boxes[i].pinned_account) {
                s.boxes[i].pinned_account = Some(name.to_string());
                self.save(&s);
            }
        }
        self.publish();
    }

    /// The engine's own notes about itself changed (the interface saved them).
    pub fn engine_state_saved(&self, b: &BoxProfile, state: &Value) {
        engine::save_state(&self.paths, b, state);
        if b.kind() == Suite::Codex {
            self.state.lock().unwrap().engine_states.insert(b.id.clone(), engine::load_state(&self.paths, b));
            self.publish();
        }
    }

    pub fn boxes_sharing_account(&self, id: &str) -> Vec<Value> {
        let s = self.state.lock().unwrap();
        let Some(b) = s.seen(id) else { return vec![] };
        s.boxes_sharing_account(b).into_iter().map(|o| box_json(o, s.is_locked(o))).collect()
    }

    /// Accepts whichever accounts the box is on right now as the ones it should keep.
    pub fn trust_current_account(&self, id: &str) -> Result<(), String> {
        let b = self.usable(id)?;
        {
            let mut s = self.state.lock().unwrap();
            let Some(i) = s.index(id) else { return Ok(()) };
            if let Some(now) = s.codex_account(&b) { s.boxes[i].pinned_account = Some(now); }
            if let Some(now) = s.desktop_account(id).map(String::from) { s.boxes[i].pinned_account = Some(now); }
            if let Some(now) = s.chat_org(id).map(String::from) { s.boxes[i].pinned_org = Some(now); }
            self.save(&s);
        }
        self.publish();
        Ok(())
    }

    /// Looks again at what each box holds on disk (its checks, its servers) right now, and says so if it changed.
    pub fn refresh_extras(&self) {
        let boxes = self.all_boxes();
        let collected: HashMap<String, BoxExtras> = boxes.iter().map(|b| (b.id.clone(), audit::extras(&self.paths, b, &boxes))).collect();
        {
            let mut s = self.state.lock().unwrap();
            let known: HashSet<String> = s.boxes.iter().map(|b| b.id.clone()).collect();
            s.extras = collected.into_iter().filter(|(id, _)| known.contains(id)).collect();
        }
        self.publish();
    }

    // MARK: Live state

    pub fn refresh(&self) {
        let (boxes, want_extras, want_sizes) = {
            let mut s = self.state.lock().unwrap();
            s.tick += 1;
            (s.boxes.clone(), s.tick % 6 == 1, s.tick % 40 == 1)
        };
        let scan = apps::scan(&self.paths, &boxes);
        let snapshots: HashMap<String, BoxSnapshot> = boxes.iter().filter(|b| b.kind() == Suite::Claude)
            .map(|b| (b.id.clone(), audit::snapshot(&self.paths.data(b)))).collect();
        let engine_states: HashMap<String, Value> = boxes.iter().filter(|b| b.kind() == Suite::Codex)
            .map(|b| (b.id.clone(), engine::load_state(&self.paths, b))).collect();
        let regular = audit::snapshot(&self.paths.default_claude_data).account_uuid;
        {
            let mut s = self.state.lock().unwrap();
            // Notice a sign-in the moment the desktop app records it.
            for (id, snap) in &snapshots {
                if snap.signed_in && s.snapshots.get(id).map(|old| !old.signed_in).unwrap_or(false) {
                    s.freshly_signed_in.insert(id.clone(), Instant::now());
                }
            }
            s.freshly_signed_in.retain(|_, since| since.elapsed() < Duration::from_secs(8));
            // Remember the first account each box's desktop app signed in to.
            let mut pinned = false;
            for i in 0..s.boxes.len() {
                if s.boxes[i].pinned_account.is_some() { continue; }
                if let Some(uuid) = snapshots.get(&s.boxes[i].id).and_then(|snap| snap.account_uuid.clone()) {
                    s.boxes[i].pinned_account = Some(uuid);
                    pinned = true;
                }
            }
            if pinned { self.save(&s); }
            // A box that was made or deleted while the scan ran keeps what the store already knows.
            let known: HashSet<String> = s.boxes.iter().map(|b| b.id.clone()).collect();
            let launching = s.launching.clone();
            let mut running = scan.running;
            for (id, pid) in s.running.iter() { if launching.contains(id) { running.entry(id.clone()).or_insert(*pid); } }
            running.retain(|id, _| known.contains(id));
            s.running = running;
            s.foreign = scan.foreign;
            s.snapshots = snapshots.into_iter().filter(|(id, _)| known.contains(id)).collect();
            s.engine_states = engine_states.into_iter().filter(|(id, _)| known.contains(id)).collect();
            s.regular_account = regular;
            if s.lockout_until.map(|until| until <= model::now_millis()).unwrap_or(false) { s.lockout_until = None; }
        }
        if want_extras {
            let collected: HashMap<String, BoxExtras> = boxes.iter().map(|b| (b.id.clone(), audit::extras(&self.paths, b, &boxes))).collect();
            let mut s = self.state.lock().unwrap();
            let known: HashSet<String> = s.boxes.iter().map(|b| b.id.clone()).collect();
            s.extras = collected.into_iter().filter(|(id, _)| known.contains(id)).collect();
        }
        if want_sizes {
            let hello = self.background && self.host.hello_available();
            let sizes: HashMap<String, u64> = boxes.iter().map(|b| (b.id.clone(), audit::directory_size(&self.paths.box_root(b)))).collect();
            let on_path = crate::terminal::is_on_path(&self.paths);
            let mut s = self.state.lock().unwrap();
            let known: HashSet<String> = s.boxes.iter().map(|b| b.id.clone()).collect();
            s.hello_available = hello;
            s.path_installed = on_path;
            s.sizes = sizes.into_iter().filter(|(id, _)| known.contains(id)).collect();
        }
        self.publish();
    }

    /// GBox is closing: leave no terminal command behind for a PIN-protected box, and no engine running.
    pub fn shut_down(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let open: Vec<BoxProfile> = self.state.lock().unwrap().boxes.iter().filter(|b| !b.has_pin()).cloned().collect();
        crate::terminal::sync(&self.paths, &open.iter().collect::<Vec<_>>());
        self.engines.close_all();
    }
}
