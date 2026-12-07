//! Starting a box's engine (Claude Code, or Codex) so that everything it reads and writes is the box's own.
//! Ported from Engine.swift (EngineRuntime, EngineProcess, EngineState) and CodexEngine.swift (CodexRuntime).

use crate::model::{BoxProfile, Paths, Suite};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Never handed down to a box's engine: credentials and settings from whatever launched GBox.
const DROPPED: [&str; 3] = ["CLAUDECODE", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"];
/// Whole families of settings that carry an account or a profile: Claude's, Codex's and GBox's own.
const DROPPED_PREFIXES: [&str; 5] = ["ANTHROPIC_", "CLAUDE_CODE_", "OPENAI_", "CODEX_", "GBOX_"];

/// Keeps a box's sign-in, and its MCP servers' sign-ins, in files inside the box's own Codex home
/// instead of the system's credential store, which every profile on this PC would share.
pub const STORE_FLAGS: [&str; 4] = ["-c", "cli_auth_credentials_store=\"file\"", "-c", "mcp_oauth_credentials_store=\"file\""];
const STORE_KEYS: [&str; 2] = ["cli_auth_credentials_store", "mcp_oauth_credentials_store"];

pub fn is_dropped(key: &str) -> bool {
    // Windows treats names without regard to case, so the comparison does too.
    let upper = key.to_uppercase();
    DROPPED.contains(&upper.as_str()) || DROPPED_PREFIXES.iter().any(|p| upper.starts_with(p))
}

/// The engine's environment: this box's folders only, and no inherited Claude, Codex or API settings.
/// `inherited` is the environment GBox itself was started with.
pub fn environment(paths: &Paths, b: &BoxProfile, inherited: impl Iterator<Item = (String, String)>) -> HashMap<String, String> {
    let mut env: HashMap<String, String> = inherited.filter(|(key, _)| !is_dropped(key)).collect();
    let temp = paths.temp(b);
    let temp_text = temp.display().to_string();
    // Both homes point into the box, whichever suite it runs, so a tool the engine starts
    // (a `claude` or `codex` run from a command, say) can't land in your regular profile.
    set(&mut env, "CLAUDE_CONFIG_DIR", paths.claude_config(b).display().to_string());
    set(&mut env, "CODEX_HOME", paths.codex_home(b).display().to_string());
    // Private temp space: no shared scratch files or sockets between boxes.
    set(&mut env, "TMPDIR", format!("{temp_text}{}", std::path::MAIN_SEPARATOR));
    set(&mut env, "CLAUDE_CODE_TMPDIR", temp_text.clone());
    if cfg!(windows) {
        // What Windows programs actually read for their temp folder.
        set(&mut env, "TEMP", temp_text.clone());
        set(&mut env, "TMP", temp_text);
    }
    set(&mut env, "GBOX_BOX", b.name.clone());
    // Apps start with a bare PATH; MCP servers are often launched through npx or a user-installed tool.
    let separator = if cfg!(windows) { ';' } else { ':' };
    let key = env.keys().find(|k| k.eq_ignore_ascii_case("PATH")).cloned().unwrap_or_else(|| "PATH".into());
    let current: Vec<String> = env.get(&key).cloned()
        .unwrap_or_else(|| if cfg!(windows) { String::new() } else { "/usr/bin:/bin:/usr/sbin:/sbin".into() })
        .split(separator).filter(|s| !s.is_empty()).map(String::from).collect();
    let same = |a: &str, b: &str| if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b };
    let mut all: Vec<String> = extra_path(paths).into_iter().filter(|e| !current.iter().any(|c| same(c, e))).collect();
    all.extend(current);
    env.insert(key, all.join(&separator.to_string()));
    // Last, and only for this box: the keys the user gave it. They are the one thing a box is handed on purpose.
    for (name, value) in crate::secrets::load(paths, b) {
        set(&mut env, &name, value);
    }
    env
}

fn set(env: &mut HashMap<String, String>, key: &str, value: String) {
    // One entry per name, whatever its case was when it was inherited.
    if cfg!(windows) {
        let stale: Vec<String> = env.keys().filter(|k| k.eq_ignore_ascii_case(key)).cloned().collect();
        for old in stale { env.remove(&old); }
    }
    env.insert(key.to_string(), value);
}

fn extra_path(paths: &Paths) -> Vec<String> {
    let home = &paths.home;
    let list: Vec<PathBuf> = if cfg!(windows) {
        vec![home.join(".local").join("bin"), home.join("AppData").join("Roaming").join("npm")]
    } else {
        vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin"), home.join(".local/bin")]
    };
    list.into_iter().map(|p| p.display().to_string()).collect()
}

fn is_program(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

fn forced(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|p| is_program(p))
}

/// Finds a program by name on the PATH GBox was started with.
fn on_path(names: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for name in names {
            let candidate = dir.join(name);
            if is_program(&candidate) { return Some(candidate); }
        }
    }
    None
}

/// The engine behind a box's Chat and Code: Claude Code, or Codex.
pub fn binary(paths: &Paths, b: &BoxProfile) -> Option<PathBuf> {
    if b.kind() == Suite::Codex { codex_binary(paths) } else { claude_binary(paths, b) }
}

/// Every folder a command-line tool called `name` is usually installed into on Windows, in the order to try
/// them: the tool's own installer, then winget, npm, Volta, pnpm, Bun, Scoop and Node's own folder.
/// GBox is normally started from the Start menu, whose PATH can be older than the install, so the PATH alone
/// is not enough.
fn windows_tool_files(home: &Path, local: &Path, roaming: &Path, program_files: &Path, name: &str) -> Vec<PathBuf> {
    let exe = format!("{name}.exe");
    let cmd = format!("{name}.cmd");
    vec![
        home.join(".local").join("bin").join(&exe),
        local.join("Microsoft").join("WinGet").join("Links").join(&exe),
        roaming.join("npm").join(&cmd),
        local.join("Volta").join("bin").join(&exe),
        local.join("Volta").join("bin").join(&cmd),
        local.join("pnpm").join(&exe),
        local.join("pnpm").join(&cmd),
        home.join(".bun").join("bin").join(&exe),
        home.join("scoop").join("shims").join(&exe),
        home.join("scoop").join("shims").join(&cmd),
        program_files.join("nodejs").join(&cmd),
        home.join(".claude").join("local").join(&exe),
        home.join(".claude").join("local").join(&cmd),
        local.join("Programs").join(name).join(&exe),
    ]
}

fn windows_tool(paths: &Paths, name: &str) -> Option<PathBuf> {
    let home = &paths.home;
    let local = dirs::data_local_dir().unwrap_or_else(|| home.join("AppData").join("Local"));
    let roaming = dirs::config_dir().unwrap_or_else(|| home.join("AppData").join("Roaming"));
    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    windows_tool_files(home, &local, &roaming, &program_files, name).into_iter().find(|p| is_program(p))
        .or_else(|| on_path(&[&format!("{name}.exe"), &format!("{name}.cmd"), &format!("{name}.bat")]))
}

/// The folders where the Claude desktop app keeps the Claude Code it downloads: this box's copy first, then the
/// regular app's, then the Microsoft Store edition's, which Windows keeps under Packages.
fn claude_code_roots(paths: &Paths, b: &BoxProfile) -> Vec<PathBuf> {
    let mut roots = vec![paths.data(b).join("claude-code"), paths.default_claude_data.join("claude-code")];
    if cfg!(windows) && paths.overridden.is_none() {
        let local = dirs::data_local_dir().unwrap_or_else(|| paths.home.join("AppData").join("Local"));
        if let Ok(entries) = std::fs::read_dir(local.join("Packages")) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if name.starts_with("claude_") || name.starts_with("anthropic") {
                    roots.push(entry.path().join("LocalCache").join("Roaming").join("Claude").join("claude-code"));
                }
            }
        }
    }
    roots
}

fn claude_binary(paths: &Paths, b: &BoxProfile) -> Option<PathBuf> {
    if let Some(hit) = forced("GBOX_CLAUDE_BIN") { return Some(hit); }
    let home = &paths.home;
    if cfg!(windows) {
        if let Some(hit) = windows_tool(paths, "claude") { return Some(hit); }
    } else {
        let fixed = [home.join(".local/bin/claude"), PathBuf::from("/opt/homebrew/bin/claude"), PathBuf::from("/usr/local/bin/claude")];
        if let Some(hit) = fixed.into_iter().find(|p| is_program(p)) { return Some(hit); }
    }
    // Otherwise the engine the Claude desktop app downloads.
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    for root in claude_code_roots(paths, b) {
        let mut found: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
        collect_named(&root, name, 5, &mut found);
        if let Some(newest) = found.into_iter().max_by_key(|(_, date)| *date) { return Some(newest.0); }
    }
    None
}

fn collect_named(dir: &Path, name: &str, depth: usize, found: &mut Vec<(PathBuf, std::time::SystemTime)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if depth > 0 { collect_named(&path, name, depth - 1, found); }
        } else if path.file_name().map(|n| n.eq_ignore_ascii_case(name)).unwrap_or(false) && is_program(&path) {
            let date = entry.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
            found.push((path, date));
        }
    }
}

pub fn codex_binary(paths: &Paths) -> Option<PathBuf> {
    if let Some(hit) = forced("GBOX_CODEX_BIN") { return Some(hit); }
    let home = &paths.home;
    if cfg!(windows) {
        return windows_tool(paths, "codex");
    }
    // The engine inside the ChatGPT app first: it is the one that app itself runs.
    for app in ["/Applications/ChatGPT.app".into(), home.join("Applications/ChatGPT.app"), PathBuf::from("/Applications/Codex.app")] {
        for inside in ["Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "Contents/Resources/codex-cli/bin/codex", "Contents/Resources/codex"] {
            let candidate = app.join(inside);
            if is_program(&candidate) { return Some(candidate); }
        }
    }
    [PathBuf::from("/opt/homebrew/bin/codex"), PathBuf::from("/usr/local/bin/codex"), home.join(".local/bin/codex")]
        .into_iter().find(|p| is_program(p))
}

/// Owner-only folders, so other accounts on this PC can't read a box.
pub fn make_private_dir(dir: &Path) {
    let fresh = !dir.exists();
    let _ = std::fs::create_dir_all(dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fresh;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    #[cfg(windows)]
    {
        if fresh { crate::win::make_private(dir); }
    }
}

pub fn prepare_folders(paths: &Paths, b: &BoxProfile) {
    for dir in [paths.claude_config(b), paths.codex_home(b), paths.temp(b), paths.chat_home(b)] {
        make_private_dir(&dir);
    }
    if b.kind() == Suite::Codex { pin_stores(paths, b); }
}

/// A command for one of the box's programs, with the box's environment and no window of its own.
pub fn command(paths: &Paths, b: &BoxProfile, program: &Path, arguments: &[String], directory: &Path) -> Command {
    let mut command = Command::new(program);
    command.args(arguments).env_clear().envs(environment(paths, b, std::env::vars())).current_dir(directory);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

/// Runs a short engine command (auth status, mcp add…) and returns its output.
pub fn run(paths: &Paths, b: &BoxProfile, arguments: &[String]) -> (i32, String) {
    let Some(program) = binary(paths, b) else { return (127, String::new()) };
    prepare_folders(paths, b);
    let mut all: Vec<String> = if b.kind() == Suite::Codex { STORE_FLAGS.iter().map(|s| s.to_string()).collect() } else { vec![] };
    all.extend(arguments.iter().cloned());
    let mut command = command(paths, b, &program, &all, &paths.chat_home(b));
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return (126, error.to_string()),
    };
    // Both pipes are drained at once, so a chatty engine can't fill one and stall.
    let mut errors = child.stderr.take();
    let reader = std::thread::spawn(move || {
        let mut text = Vec::new();
        if let Some(pipe) = errors.as_mut() { let _ = pipe.read_to_end(&mut text); }
        text
    });
    let mut output = Vec::new();
    if let Some(pipe) = child.stdout.as_mut() { let _ = pipe.read_to_end(&mut output); }
    output.extend(reader.join().unwrap_or_default());
    let status = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
    (status, String::from_utf8_lossy(&output).into_owned())
}

// MARK: One running engine

/// What the core sends the interface: an event name and its JSON.
pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// An engine process (Claude Code, or Codex's app server) speaking JSON lines over pipes.
pub struct EngineProcess {
    child: Arc<Mutex<Child>>,
    /// Lines on their way to the engine. A thread of its own writes them, in order, so a slow engine never holds up the interface.
    input: Mutex<Option<std::sync::mpsc::Sender<Vec<u8>>>>,
    /// Set by `stop`: nothing more is reported from this process.
    silenced: Arc<AtomicBool>,
}

impl EngineProcess {
    pub fn start(id: String, mut command: Command, emit: Emit) -> Result<EngineProcess, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let pipe: Option<ChildStdin> = child.stdin.take();
        let (input, lines) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let Some(mut pipe) = pipe else { return };
            for line in lines {
                if pipe.write_all(&line).and_then(|_| pipe.flush()).is_err() { break; }
            }
            // The sender is gone (the engine was stopped): closing the pipe tells the engine there is no more to read.
        });
        let output = child.stdout.take().ok_or("no output pipe")?;
        let errors = child.stderr.take().ok_or("no error pipe")?;
        let child = Arc::new(Mutex::new(child));
        let silenced = Arc::new(AtomicBool::new(false));
        let tail = Arc::new(Mutex::new(String::new()));

        let tail_writer = tail.clone();
        let error_reader = std::thread::spawn(move || {
            let mut pipe = errors;
            let mut chunk = [0u8; 4096];
            while let Ok(n) = pipe.read(&mut chunk) {
                if n == 0 { break; }
                let mut held = tail_writer.lock().unwrap();
                held.push_str(&String::from_utf8_lossy(&chunk[..n]));
                // Only the end is worth keeping: the last thing the engine said before it went.
                let excess = held.chars().count().saturating_sub(1200);
                if excess > 0 { *held = held.chars().skip(excess).collect(); }
            }
        });

        let (quiet, waiter) = (silenced.clone(), child.clone());
        std::thread::spawn(move || {
            // A line can be megabytes (a picture travels inside one); read_until grows as needed.
            let mut reader = BufReader::with_capacity(64 * 1024, output);
            let mut line = Vec::new();
            loop {
                line.clear();
                match reader.read_until(b'\n', &mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                if quiet.load(Ordering::SeqCst) { continue; }
                let Ok(message) = serde_json::from_slice::<Value>(trim_line(&line)) else { continue };
                if message.is_object() { emit("engine.message", json!({ "process": id, "message": message })); }
            }
            let _ = error_reader.join();
            // The output has ended, so the process is finishing. Its status is collected without
            // holding the lock while waiting, so `stop` can still reach it.
            let status = loop {
                match waiter.lock().unwrap().try_wait() {
                    Ok(Some(status)) => break status.code().unwrap_or(1),
                    Ok(None) => {}
                    Err(_) => break 1,
                }
                std::thread::sleep(Duration::from_millis(20));
            };
            if !quiet.load(Ordering::SeqCst) {
                let text = tail.lock().unwrap().clone();
                emit("engine.exit", json!({ "process": id, "status": status, "tail": text }));
            }
        });
        Ok(EngineProcess { child, input: Mutex::new(Some(input)), silenced })
    }

    pub fn send(&self, object: &Value) {
        let mut held = self.input.lock().unwrap();
        if let Some(lines) = held.as_ref() {
            let mut line = serde_json::to_vec(object).unwrap_or_default();
            line.push(b'\n');
            if lines.send(line).is_err() { *held = None; }
        }
    }

    pub fn stop(&self) {
        self.silenced.store(true, Ordering::SeqCst);
        self.input.lock().unwrap().take();
        let mut child = self.child.lock().unwrap();
        if let Ok(None) = child.try_wait() { let _ = child.kill(); }
    }
}

impl Drop for EngineProcess {
    fn drop(&mut self) { self.stop(); }
}

fn trim_line(line: &[u8]) -> &[u8] {
    let mut end = line.len();
    while end > 0 && (line[end - 1] == b'\n' || line[end - 1] == b'\r') { end -= 1; }
    &line[..end]
}

// MARK: Every engine GBox has started

/// The engines that are running, each tied to the box it belongs to.
#[derive(Default)]
pub struct Engines {
    running: Mutex<HashMap<String, (String, Arc<EngineProcess>)>>,
    counter: std::sync::atomic::AtomicU64,
    /// Sign-ins under way: the box, the process, and the pipe the engine waits on.
    sign_ins: Arc<Mutex<HashMap<String, (String, Arc<Mutex<Child>>, Option<ChildStdin>)>>>,
}

impl Engines {
    /// Starts the box's own engine. The program and its environment are decided here, never by the caller.
    pub fn start(&self, paths: &Paths, b: &BoxProfile, arguments: &[String], directory: &Path, emit: Emit) -> Result<String, String> {
        let program = binary(paths, b).ok_or_else(|| format!("{} isn't installed.", b.kind().engine_name()))?;
        prepare_folders(paths, b);
        let mut all: Vec<String> = arguments.to_vec();
        // A Codex engine always keeps its sign-in in the box, whatever it was asked to run.
        if b.kind() == Suite::Codex && !all.iter().any(|a| a.replace(' ', "") == STORE_FLAGS[1]) {
            all.extend(STORE_FLAGS.iter().map(|s| s.to_string()));
        }
        let directory = if directory.is_dir() { directory.to_path_buf() } else { paths.chat_home(b) };
        let id = format!("e{}", self.counter.fetch_add(1, Ordering::SeqCst) + 1);
        let process = EngineProcess::start(id.clone(), command(paths, b, &program, &all, &directory), emit)?;
        self.running.lock().unwrap().insert(id.clone(), (b.id.clone(), Arc::new(process)));
        Ok(id)
    }

    pub fn send(&self, process: &str, object: &Value) {
        let found = self.running.lock().unwrap().get(process).map(|(_, p)| p.clone());
        if let Some(found) = found { found.send(object); }
    }

    /// The box an engine belongs to.
    pub fn owner(&self, process: &str) -> Option<String> {
        self.running.lock().unwrap().get(process).map(|(owner, _)| owner.clone())
    }

    pub fn stop(&self, process: &str) {
        let found = self.running.lock().unwrap().remove(process);
        if let Some((_, found)) = found { found.stop(); }
    }

    /// Stops everything a box has running (the box was locked or deleted).
    pub fn close(&self, box_id: &str) {
        let mut running = self.running.lock().unwrap();
        let gone: Vec<String> = running.iter().filter(|(_, (owner, _))| owner == box_id).map(|(id, _)| id.clone()).collect();
        for id in gone { if let Some((_, process)) = running.remove(&id) { process.stop(); } }
        drop(running);
        let logins: Vec<String> = self.sign_ins.lock().unwrap().iter().filter(|(_, (owner, _, _))| owner == box_id).map(|(id, _)| id.clone()).collect();
        for login in logins { self.cancel_sign_in(&login); }
    }

    pub fn close_all(&self) {
        for (_, (_, process)) in self.running.lock().unwrap().drain() { process.stop(); }
        let logins: Vec<String> = self.sign_ins.lock().unwrap().keys().cloned().collect();
        for login in logins { self.cancel_sign_in(&login); }
    }

    /// Starts Claude Code's own sign-in for a box. The page it wants opened is handed back as an event
    /// (`engine.signInURL`) for the box's own web view, and never reaches the computer's browser:
    /// the engine is told its "browser" is a tiny program that only writes the address down. (EngineAuth.signIn)
    pub fn sign_in(&self, paths: &Paths, b: &BoxProfile, emit: Emit) -> Result<String, String> {
        if b.kind() != Suite::Claude { return Err("Codex signs in through its own engine.".into()); }
        if self.sign_ins.lock().unwrap().values().any(|(owner, _, _)| *owner == b.id) { return Err("A sign-in is already under way.".into()); }
        let program = binary(paths, b).ok_or_else(|| format!("{} isn't installed.", b.kind().engine_name()))?;
        prepare_folders(paths, b);
        let note = paths.temp(b).join("gbox-signin-url");
        let _ = std::fs::remove_file(&note);
        let shim = sign_in_shim(paths, b).ok_or("GBox couldn't set up the sign-in.")?;
        let arguments: Vec<String> = ["auth", "login", "--claudeai"].iter().map(|s| s.to_string()).collect();
        let mut command = command(paths, b, &program, &arguments, &paths.chat_home(b));
        command.env("BROWSER", &shim).env("GBOX_URL_FILE", &note)
            .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let input = child.stdin.take();
        let child = Arc::new(Mutex::new(child));
        let login = format!("s{}", self.counter.fetch_add(1, Ordering::SeqCst) + 1);
        self.sign_ins.lock().unwrap().insert(login.clone(), (b.id.clone(), child.clone(), input));

        let (all, name) = (self.sign_ins.clone(), login.clone());
        std::thread::spawn(move || {
            let mut shown = false;
            loop {
                std::thread::sleep(Duration::from_millis(250));
                // Cancelled, or the box was locked: say nothing more.
                if !all.lock().unwrap().contains_key(&name) { break; }
                if !shown {
                    if let Ok(text) = std::fs::read_to_string(&note) {
                        let url = text.trim();
                        if !url.is_empty() {
                            shown = true;
                            let _ = std::fs::remove_file(&note);
                            emit("engine.signInURL", json!({ "login": name, "url": url }));
                        }
                    }
                }
                let status = child.lock().unwrap().try_wait();
                if let Ok(Some(status)) = status {
                    if all.lock().unwrap().remove(&name).is_some() {
                        emit("engine.signInExit", json!({ "login": name, "status": status.code().unwrap_or(1) }));
                    }
                    break;
                }
            }
            let _ = std::fs::remove_file(&note);
        });
        Ok(login)
    }

    pub fn cancel_sign_in(&self, login: &str) {
        let found = self.sign_ins.lock().unwrap().remove(login);
        if let Some((_, child, input)) = found {
            drop(input);
            let mut child = child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn count(&self, box_id: &str) -> usize {
        self.running.lock().unwrap().values().filter(|(owner, _)| owner == box_id).count()
    }
}

// MARK: Codex

/// Starts this box's Codex engine, asks it one thing and stops it again. (CodexRuntime.ask)
pub fn codex_ask(paths: &Paths, b: &BoxProfile, method: &str, params: Option<Value>, timeout: Duration) -> Option<Value> {
    let program = codex_binary(paths)?;
    prepare_folders(paths, b);
    let mut arguments = vec!["app-server".to_string()];
    arguments.extend(STORE_FLAGS.iter().map(|s| s.to_string()));
    let mut command = command(paths, b, &program, &arguments, &paths.chat_home(b));
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command.spawn().ok()?;
    let mut input = child.stdin.take()?;
    let output = child.stdout.take()?;
    let (sender, receiver) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        for line in BufReader::new(output).split(b'\n').flatten() {
            if let Ok(value) = serde_json::from_slice::<Value>(trim_line(&line)) {
                if sender.send(value).is_err() { break; }
            }
        }
    });
    let deadline = Instant::now() + timeout;
    let mut write = |object: Value| {
        let mut line = serde_json::to_vec(&object).unwrap_or_default();
        line.push(b'\n');
        let _ = input.write_all(&line).and_then(|_| input.flush());
    };
    let answer = |id: i64| -> Option<Value> {
        loop {
            let left = deadline.checked_duration_since(Instant::now())?;
            let line = receiver.recv_timeout(left).ok()?;
            if line.get("method").is_none() && line.get("id").and_then(Value::as_i64) == Some(id) { return Some(line); }
        }
    };
    write(json!({ "id": 1, "method": "initialize",
                  "params": { "clientInfo": { "name": "gbox", "title": "GBox", "version": "1.0" }, "capabilities": null } }));
    let result = (|| {
        answer(1)?.get("result")?;
        write(json!({ "method": "initialized" }));
        let mut request = json!({ "id": 2, "method": method });
        if let Some(params) = params { request["params"] = params; }
        write(request);
        answer(2)?.get("result").filter(|r| r.is_object()).cloned()
    })();
    drop(input);
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// The settings that come before the first table of a Codex settings file.
fn top_level(text: &str) -> (Vec<String>, usize) {
    let lines: Vec<String> = text.split('\n').map(String::from).collect();
    let end = lines.iter().position(|l| l.trim().starts_with('[')).unwrap_or(lines.len());
    (lines, end)
}

/// True when the box's own Codex settings keep sign-ins in the box's files.
pub fn stores_pinned(paths: &Paths, b: &BoxProfile) -> bool {
    let Ok(text) = std::fs::read_to_string(paths.codex_config(b)) else { return false };
    let (lines, end) = top_level(&text);
    STORE_KEYS.iter().all(|key| lines[..end].iter().any(|l| l.replace(' ', "").trim_end_matches('\r') == format!("{key}=\"file\"")))
}

/// Writes that choice into the box's Codex settings, so every Codex that runs in the box
/// (the engine, the terminal command, the desktop app) follows it, not just the ones GBox starts.
pub fn pin_stores(paths: &Paths, b: &BoxProfile) {
    if stores_pinned(paths, b) { return; }
    let file = paths.codex_config(b);
    let (mut lines, mut end) = top_level(&std::fs::read_to_string(&file).unwrap_or_default());
    for key in STORE_KEYS {
        let wanted = format!("{key} = \"file\"");
        if let Some(at) = lines[..end].iter().position(|l| l.trim().starts_with(key)) {
            lines[at] = wanted;
        } else {
            lines.insert(0, wanted);
            end += 1;
        }
    }
    make_private_dir(&paths.codex_home(b));
    let _ = write_private(&file, lines.join("\n").as_bytes());
}

/// The names of the MCP servers saved in this box's Codex settings, and the text that defines each.
pub fn saved_mcp(paths: &Paths, b: &BoxProfile) -> Vec<(String, String)> {
    let Ok(text) = std::fs::read_to_string(paths.codex_config(b)) else { return vec![] };
    let mut out: Vec<(String, String)> = Vec::new();
    let mut current: Option<String> = None;
    for line in text.split('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            current = None;
            let header = trimmed.trim_matches(|c| c == '[' || c == ']' || c == ' ');
            let Some(mut rest) = header.strip_prefix("mcp_servers.").map(String::from) else { continue };
            // "name", or name.env and the like for one server's sub-tables.
            if let Some(inner) = rest.strip_prefix('"') {
                if let Some(close) = inner.find('"') { rest = inner[..close].to_string(); }
            } else if let Some(dot) = rest.find('.') {
                rest.truncate(dot);
            }
            if rest.is_empty() { continue; }
            if !out.iter().any(|(name, _)| *name == rest) { out.push((rest.clone(), String::new())); }
            current = Some(rest);
        } else if let Some(name) = &current {
            if let Some(entry) = out.iter_mut().find(|(n, _)| n == name) {
                entry.1.push_str(line);
                entry.1.push('\n');
            }
        }
    }
    out
}

/// Writes a file whole (never half) that only this account can read.
pub fn write_private(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = file.parent() { std::fs::create_dir_all(parent)?; }
    let partial = file.with_extension(format!("{}.part", std::process::id()));
    std::fs::write(&partial, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&partial, std::fs::Permissions::from_mode(0o600));
    }
    match std::fs::rename(&partial, file) {
        Ok(()) => Ok(()),
        Err(error) => { let _ = std::fs::remove_file(&partial); Err(error) }
    }
}

// MARK: What a box's engine last said about itself

/// EngineState, kept in the box's own folder.
pub fn load_state(paths: &Paths, b: &BoxProfile) -> Value {
    std::fs::read(paths.engine_state(b)).ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

pub fn save_state(paths: &Paths, b: &BoxProfile, state: &Value) {
    if !state.is_object() { return; }
    let _ = write_private(&paths.engine_state(b), serde_json::to_vec(state).unwrap_or_default().as_slice());
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_tools_are_looked_for_where_installers_put_them() {
        let (home, local, roaming, programs) = (Path::new("H"), Path::new("L"), Path::new("R"), Path::new("P"));
        let files = super::windows_tool_files(home, local, roaming, programs, "claude");
        let has = |parts: &[&str]| { let mut p = PathBuf::new(); for part in parts { p.push(part); } files.contains(&p) };
        assert_eq!(files[0], Path::new("H").join(".local").join("bin").join("claude.exe"));
        assert!(has(&["R", "npm", "claude.cmd"]));
        assert!(has(&["L", "Microsoft", "WinGet", "Links", "claude.exe"]));
        assert!(has(&["L", "Volta", "bin", "claude.exe"]));
        assert!(has(&["L", "pnpm", "claude.cmd"]));
        assert!(has(&["H", ".bun", "bin", "claude.exe"]));
        assert!(has(&["H", "scoop", "shims", "claude.cmd"]));
        assert!(has(&["P", "nodejs", "claude.cmd"]));
        assert!(super::windows_tool_files(home, local, roaming, programs, "codex").contains(&Path::new("R").join("npm").join("codex.cmd")));
    }

    use super::*;

    fn sample() -> (Paths, BoxProfile) {
        let home = std::env::temp_dir().join(format!("gbox-engine-test-{}", std::process::id()));
        let paths = Paths::new(home.clone(), Some(home));
        let b = BoxProfile { id: "0A1B2C3D-0000-4000-8000-000000000001".into(), name: "Work".into(), color_hex: "4C8DFF".into(),
                             suite: None, created_at: "2026-12-07T00:00:00Z".into(), slug: "work".into(), pin_salt: None, pin_hash: None,
                             hidden: None, touch_id: None, pinned_org: None, pinned_account: None, glyph: None, web_pictures: None };
        (paths, b)
    }

    #[test]
    fn inherited_credentials_never_reach_a_box() {
        let (paths, b) = sample();
        let inherited = [("ANTHROPIC_API_KEY", "sk-outside"), ("OPENAI_API_KEY", "sk-outside"), ("CODEX_API_KEY", "x"),
                         ("CLAUDE_CODE_OAUTH_TOKEN", "t"), ("CLAUDE_CONFIG_DIR", "/elsewhere"), ("CODEX_HOME", "/elsewhere"),
                         ("CLAUDECODE", "1"), ("GBOX_HOME", "/x"), ("anthropic_base_url", "http://x"), ("HOME", "/Users/me"),
                         ("PATH", "/usr/bin"), ("LANG", "en_GB.UTF-8")];
        let env = environment(&paths, &b, inherited.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        for gone in ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "CODEX_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDECODE", "GBOX_HOME", "anthropic_base_url"] {
            assert!(!env.contains_key(gone), "{gone} leaked into the box");
        }
        assert!(!env.values().any(|v| v == "sk-outside" || v == "/elsewhere"));
        assert_eq!(env["CLAUDE_CONFIG_DIR"], paths.claude_config(&b).display().to_string());
        assert_eq!(env["CODEX_HOME"], paths.codex_home(&b).display().to_string());
        assert_eq!(env["GBOX_BOX"], "Work");
        assert!(env["TMPDIR"].starts_with(&paths.temp(&b).display().to_string()));
        assert_eq!(env["HOME"], "/Users/me");
        assert!(env["PATH"].ends_with("/usr/bin") || env["PATH"].contains("/usr/bin"));
    }

    #[test]
    fn codex_sign_ins_are_pinned_to_the_box() {
        let (paths, b) = sample();
        let file = paths.codex_config(&b);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "model = \"gpt-6.2-sol\"\ncli_auth_credentials_store = \"keyring\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\n\n[mcp_servers.docs.env]\nTOKEN = \"x\"\n\n[mcp_servers.\"my server\"]\ncommand = \"a\"\n").unwrap();
        assert!(!stores_pinned(&paths, &b));
        pin_stores(&paths, &b);
        assert!(stores_pinned(&paths, &b));
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("model = \"gpt-6.2-sol\"") && !text.contains("keyring"));
        assert!(text.contains("[mcp_servers.docs.env]\nTOKEN = \"x\""));
        let saved = saved_mcp(&paths, &b);
        assert_eq!(saved.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), vec!["docs", "my server"]);
        assert!(saved[0].1.contains("command = \"npx\"") && saved[0].1.contains("TOKEN"));
        let _ = std::fs::remove_dir_all(&paths.home);
    }
}

// MARK: Sign-in hand-off

/// The program a box's engine is told is its browser. It opens nothing: it writes the address it was given
/// to the file named by GBOX_URL_FILE. On Windows that program is GBox itself (see `hand_off_if_asked`);
/// elsewhere a two-line script in the box's own temp folder, as the Mac app uses.
fn sign_in_shim(paths: &Paths, b: &BoxProfile) -> Option<PathBuf> {
    if cfg!(windows) { return std::env::current_exe().ok(); }
    let shim = paths.temp(b).join("gbox-open");
    std::fs::write(&shim, "#!/bin/sh\nprintf '%s\\n' \"$1\" > \"$GBOX_URL_FILE\"\n").ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shim, std::fs::Permissions::from_mode(0o700)).ok()?;
    }
    Some(shim)
}

/// Called first thing when GBox starts. When an engine started it as its "browser", it writes the address
/// down for the GBox that is already running and reports true: the caller must then exit at once.
pub fn hand_off_if_asked() -> bool {
    let Some(note) = std::env::var_os("GBOX_URL_FILE") else { return false };
    if let Some(url) = std::env::args().nth(1) { let _ = write_private(Path::new(&note), format!("{url}\n").as_bytes()); }
    true
}

// MARK: Folders, attachments and pictures the conversation needs

/// A path with links followed, written one way only, so two spellings of a folder compare equal.
pub fn resolved(path: &Path) -> String {
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut here = path.to_path_buf();
    loop {
        if let Ok(real) = std::fs::canonicalize(&here) {
            let mut out = real;
            for part in missing.iter().rev() { out.push(part); }
            let text = out.display().to_string();
            // Windows writes a resolved path as \\?\C:\…; people and engines write C:\…
            return text.strip_prefix(r"\\?\").map(String::from).unwrap_or(text);
        }
        match (here.file_name().map(|n| n.to_os_string()), here.parent().map(Path::to_path_buf)) {
            (Some(name), Some(parent)) => { missing.push(name); here = parent; }
            _ => return path.display().to_string(),
        }
    }
}

/// Whether each path is there, and its one true spelling. Says nothing about what is inside. (engine.folders)
pub fn folders(paths: &[String]) -> Value {
    Value::Array(paths.iter().take(256).map(|path| {
        let at = Path::new(path);
        json!({ "path": path, "resolved": resolved(at), "exists": at.exists() })
    }).collect())
}

/// Copies a file the person attached into the box's own chat folder, so the engine never reaches outside
/// the box for it. Answers where the copy is, or the path unchanged when nothing was copied. (EngineSession.placed)
pub fn placed(paths: &Paths, b: &BoxProfile, path: &str) -> String {
    let source = Path::new(path);
    let Ok(meta) = std::fs::metadata(source) else { return path.to_string() };
    if !meta.is_file() || meta.len() > 100_000_000 { return path.to_string(); }
    // Only the last part of the name is used, so it can't climb out of the folder.
    let Some(name) = source.file_name().and_then(|n| n.to_str()).filter(|n| !n.is_empty() && *n != "." && *n != "..") else { return path.to_string() };
    let folder = paths.chat_home(b).join("attachments");
    make_private_dir(&folder);
    let (stem, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], Some(&name[dot + 1..])),
        _ => (name, None),
    };
    let mut target = folder.join(name);
    let mut number = 2;
    while target.exists() {
        target = folder.join(match extension { Some(e) => format!("{stem} {number}.{e}"), None => format!("{stem} {number}") });
        number += 1;
        if number > 10_000 { return path.to_string(); }
    }
    match std::fs::copy(source, &target) {
        Ok(_) => target.display().to_string(),
        Err(_) => path.to_string(),
    }
}

fn pictures(paths: &Paths, b: &BoxProfile) -> PathBuf { paths.temp(b).join("pictures") }

fn decode_loosely(data: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    let clean: String = data.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '+' || *c == '/').collect();
    base64::engine::general_purpose::STANDARD_NO_PAD.decode(clean).ok()
}

/// Codex takes pictures as files: this keeps one in the box's own temp space. (EngineSession.codexPicture)
pub fn codex_picture(paths: &Paths, b: &BoxProfile, data: &str, media_type: &str) -> Option<String> {
    if data.len() > 16 * 1024 * 1024 { return None; }
    let bytes = decode_loosely(data)?;
    let folder = pictures(paths, b);
    make_private_dir(&folder);
    let file = folder.join(format!("{}.{}", uuid::Uuid::new_v4(), if media_type == "image/jpeg" { "jpg" } else { "png" }));
    write_private(&file, &bytes).ok()?;
    Some(file.display().to_string())
}

fn picture_name_ok(name: &str) -> bool {
    let Some((stem, extension)) = name.rsplit_once('.') else { return false };
    !stem.is_empty() && stem.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') && ["png", "jpg", "gif", "webp"].contains(&extension)
}

/// Keeps pictures that arrived inside a tool's result in the box's own temp space. (ResultPictures.save)
pub fn save_pictures(paths: &Paths, b: &BoxProfile, files: &[Value]) -> Value {
    let folder = pictures(paths, b);
    let total: usize = files.iter().filter_map(|f| f.get("data").and_then(Value::as_str)).map(str::len).sum();
    Value::Array(files.iter().enumerate().map(|(index, file)| {
        let name = file.get("name").and_then(Value::as_str).unwrap_or_default();
        if index >= 64 || total > 32 * 1024 * 1024 || !picture_name_ok(name) { return json!({ "path": null, "state": "failed" }); }
        let target = folder.join(name);
        let state = if target.exists() { "kept" } else {
            match file.get("data").and_then(Value::as_str) {
                None => "missing",
                Some(data) => match decode_loosely(data) {
                    None => "undecodable",
                    Some(bytes) if bytes.is_empty() => "empty",
                    Some(bytes) => { make_private_dir(&folder); if write_private(&target, &bytes).is_ok() { "saved" } else { "failed" } }
                },
            }
        };
        json!({ "path": target.display().to_string(), "state": state })
    }).collect())
}

// MARK: Saved conversations (Claude)

fn projects(paths: &Paths, b: &BoxProfile) -> PathBuf { paths.claude_config(b).join("projects") }

/// Every saved conversation file of a box, two levels down, as Claude Code lays them out. (Transcripts.recent)
pub fn transcript_files(paths: &Paths, b: &BoxProfile) -> Vec<Value> {
    let mut out = Vec::new();
    let Ok(folders) = std::fs::read_dir(projects(paths, b)) else { return out };
    for folder in folders.flatten() {
        let Ok(files) = std::fs::read_dir(folder.path()) else { continue };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") { continue; }
            let mut entry = json!({ "file": path.display().to_string() });
            let date = file.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
            if let Some(date) = date { entry["date"] = json!(date.as_millis() as u64); }
            out.push(entry);
        }
    }
    out
}

/// A conversation file the interface may read: one of this box's own, and nothing else on the disk.
fn own_transcript(paths: &Paths, b: &BoxProfile, file: &str) -> Result<PathBuf, String> {
    let refuse = || "That isn't one of this box's conversations.".to_string();
    let root = std::fs::canonicalize(projects(paths, b)).map_err(|_| refuse())?;
    let real = std::fs::canonicalize(file).map_err(|_| refuse())?;
    if !real.starts_with(&root) || real.extension().and_then(|e| e.to_str()) != Some("jsonl") || !real.is_file() { return Err(refuse()); }
    Ok(real)
}

/// The start of a conversation file. (Transcripts.lines)
pub fn transcript_lines(paths: &Paths, b: &BoxProfile, file: &str, max_bytes: u64) -> Result<String, String> {
    let file = own_transcript(paths, b, file)?;
    let mut bytes = Vec::new();
    std::fs::File::open(file).map_err(|e| e.to_string())?.take(max_bytes.min(1_000_000)).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The end of a conversation file, and whether its beginning was left out. (Transcripts.lastLines)
pub fn transcript_last_lines(paths: &Paths, b: &BoxProfile, file: &str, max_bytes: u64) -> Result<Value, String> {
    use std::io::{Seek, SeekFrom};
    let file = own_transcript(paths, b, file)?;
    let limit = max_bytes.clamp(1, 24_000_000);
    let mut handle = std::fs::File::open(file).map_err(|e| e.to_string())?;
    let size = handle.metadata().map_err(|e| e.to_string())?.len();
    let cut = size > limit;
    if cut { handle.seek(SeekFrom::Start(size - limit)).map_err(|e| e.to_string())?; }
    let mut bytes = Vec::new();
    handle.take(limit).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(json!({ "text": String::from_utf8_lossy(&bytes), "cut": cut }))
}

/// The only short commands the interface ever asks a box's engine to run. Anything else is refused.
pub fn run_allowed(suite: Suite, arguments: &[String]) -> bool {
    let a: Vec<&str> = arguments.iter().map(String::as_str).collect();
    match suite {
        Suite::Claude => matches!(a.as_slice(),
            ["auth", "status", "--json"] | ["auth", "logout"]
            | ["mcp", "add", "--scope", "user", _, "--", _, ..] | ["mcp", "remove", "--scope", "user", _]),
        Suite::Codex => matches!(a.as_slice(), ["mcp", "add", _, "--", _, ..] | ["mcp", "remove", _]),
    }
}

/// What a box's engine may be started as: Claude Code in its conversation mode, or Codex's app server.
pub fn start_allowed(suite: Suite, arguments: &[String]) -> bool {
    match suite {
        Suite::Claude => arguments.first().map(String::as_str) == Some("-p"),
        Suite::Codex => arguments.first().map(String::as_str) == Some("app-server")
            && arguments[1..].iter().all(|a| a == "-c" || STORE_FLAGS.contains(&a.replace(' ', "").as_str())),
    }
}

/// Roblox Studio's own MCP server, when Studio is installed. (KnownMCP.available)
pub fn roblox_studio_mcp() -> Option<String> {
    #[cfg(not(windows))]
    { None }
    #[cfg(windows)]
    {
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Some(local) = dirs::data_local_dir() { roots.push(local.join("Roblox").join("Versions")); }
        if let Some(programs) = std::env::var_os("ProgramFiles(x86)") { roots.push(PathBuf::from(programs).join("Roblox").join("Versions")); }
        let mut found: Vec<(PathBuf, std::time::SystemTime)> = Vec::new();
        for root in roots {
            let Ok(versions) = std::fs::read_dir(root) else { continue };
            for version in versions.flatten() {
                let server = version.path().join("StudioMCP.exe");
                if let Ok(meta) = std::fs::metadata(&server) { found.push((server, meta.modified().unwrap_or(std::time::UNIX_EPOCH))); }
            }
        }
        found.sort_by(|a, b| b.1.cmp(&a.1));
        found.first().map(|(path, _)| path.display().to_string())
    }
}
