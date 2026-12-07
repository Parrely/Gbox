//! The suites' own desktop apps (Claude, ChatGPT): where they are installed, which copies are running
//! and which box each belongs to, and starting one inside a box. Ported from Inspector.swift (ProcessScan)
//! and BoxStore.swift (launch, quit).
//!
//! Nothing here runs unless this is the Windows build: on a developer's Mac the desktop apps belong to
//! the Mac GBox, and this build never looks for, starts or closes them.

use crate::model::{BoxProfile, Paths, Suite};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// A desktop app that is running outside any box, or in a profile GBox doesn't know.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ForeignInstance {
    pub pid: u32,
    pub label: String,
    pub suite: Suite,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Scan {
    pub running: HashMap<String, u32>,
    pub foreign: Vec<ForeignInstance>,
}

/// One running program, as far as the scan needs to know it.
pub struct Seen {
    pub pid: u32,
    pub exe: String,
    pub arguments: Vec<String>,
}

fn lower(text: &str) -> String { text.replace('/', "\\").to_lowercase() }

/// Which suite's desktop app a program is, judged by where it is installed. Claude Code and Codex
/// (the engines) are also called claude.exe and codex.exe, and are not desktop apps.
fn desktop_suite(exe: &str) -> Option<Suite> {
    let path = lower(exe);
    let name = path.rsplit('\\').next().unwrap_or("");
    let within = |markers: &[&str]| markers.iter().any(|marker| path.contains(marker));
    match name {
        "claude.exe" if within(&["\\anthropicclaude\\", "\\windowsapps\\claude_", "\\programs\\claude\\", "\\program files\\claude\\"]) => Some(Suite::Claude),
        "chatgpt.exe" | "codex.exe" if within(&["\\windowsapps\\openai.", "\\programs\\chatgpt\\", "\\programs\\codex\\", "\\program files\\chatgpt\\"]) => Some(Suite::Codex),
        _ => None,
    }
}

/// Sorts what is running into boxes' own apps and everything else. (ProcessScan.scan)
pub fn classify(paths: &Paths, boxes: &[BoxProfile], seen: &[Seen]) -> Scan {
    let mut result = Scan::default();
    for process in seen {
        let Some(suite) = desktop_suite(&process.exe) else { continue };
        // Main process only: helpers carry --type=.
        if process.arguments.iter().any(|a| a.starts_with("--type=")) { continue; }
        let name = suite.app_name();
        // The box's data folder, given either as a switch or (ChatGPT) through its own setting, which GBox always pairs with the switch.
        let folder = process.arguments.iter().find_map(|a| a.strip_prefix("--user-data-dir=")).map(|d| lower(d.trim_matches('"')));
        match folder {
            Some(dir) => {
                let owner = boxes.iter().find(|b| b.kind() == suite && dir.starts_with(&lower(&paths.data(b).display().to_string())));
                match owner {
                    Some(b) => { result.running.insert(b.id.clone(), process.pid); }
                    None => result.foreign.push(ForeignInstance { pid: process.pid, label: format!("{name} (another profile)"), suite }),
                }
            }
            None => result.foreign.push(ForeignInstance { pid: process.pid, label: format!("{name} (regular app)"), suite }),
        }
    }
    result.foreign.sort_by_key(|f| f.pid);
    result
}

/// What a box's desktop app is started with, so that everything it keeps lands in the box. (appEnvironment)
pub fn app_environment(paths: &Paths, b: &BoxProfile) -> HashMap<String, String> {
    // The same scrubbed environment as the engine: the box's folders and secrets, nothing inherited that carries an account.
    let mut environment = crate::engine::environment(paths, b, std::env::vars());
    if b.kind() == Suite::Codex {
        // The ChatGPT app picks its own data folder; this is its own switch for a separate copy.
        environment.insert("CODEX_ELECTRON_USER_DATA_PATH".into(), paths.data(b).display().to_string());
    }
    environment
}

pub fn launch_arguments(paths: &Paths, b: &BoxProfile) -> Vec<String> {
    vec![format!("--user-data-dir={}", paths.data(b).display())]
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::process::CommandExt;
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    const NO_WINDOW: u32 = 0x0800_0000;

    fn newest(pattern_dir: &Path, prefix: &str, inside: &[&str]) -> Option<PathBuf> {
        let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for entry in std::fs::read_dir(pattern_dir).ok()?.flatten() {
            if !entry.file_name().to_string_lossy().to_lowercase().starts_with(&prefix.to_lowercase()) { continue; }
            for tail in inside {
                let candidate = entry.path().join(tail);
                if candidate.is_file() {
                    let date = entry.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
                    found.push((date, candidate));
                }
            }
        }
        found.into_iter().max_by_key(|(date, _)| *date).map(|(_, path)| path)
    }

    /// Where the suite's desktop app is installed, if it is.
    pub fn locate(paths: &Paths, suite: Suite) -> Option<PathBuf> {
        let local = dirs::data_local_dir().unwrap_or_else(|| paths.home.join("AppData").join("Local"));
        let programs = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        let store_apps = programs.join("WindowsApps");
        if suite == Suite::Claude {
            newest(&local.join("AnthropicClaude"), "app-", &["claude.exe"])
                .or_else(|| [local.join("Programs").join("Claude").join("Claude.exe"), programs.join("Claude").join("Claude.exe")].into_iter().find(|p| p.is_file()))
                .or_else(|| newest(&store_apps, "Claude_", &["app\\Claude.exe", "Claude.exe"]))
        } else {
            [local.join("Programs").join("ChatGPT").join("ChatGPT.exe"), local.join("Programs").join("Codex").join("Codex.exe")].into_iter().find(|p| p.is_file())
                .or_else(|| newest(&store_apps, "OpenAI.ChatGPT", &["app\\ChatGPT.exe", "ChatGPT.exe"]))
                .or_else(|| newest(&store_apps, "OpenAI.Codex", &["app\\Codex.exe", "Codex.exe"]))
        }
    }

    pub fn scan(paths: &Paths, boxes: &[BoxProfile]) -> Scan {
        let mut system = System::new();
        // Names first, which is cheap; command lines only for the few programs that could be a desktop app.
        system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::Always));
        let wanted: Vec<sysinfo::Pid> = system.processes().iter()
            .filter(|(_, process)| process.exe().map(|exe| desktop_suite(&exe.display().to_string()).is_some()).unwrap_or(false))
            .map(|(pid, _)| *pid).collect();
        if wanted.is_empty() { return Scan::default(); }
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&wanted), false,
                                           ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_cmd(UpdateKind::Always));
        let seen: Vec<Seen> = wanted.iter().filter_map(|pid| system.process(*pid)).map(|process| Seen {
            pid: process.pid().as_u32(),
            exe: process.exe().map(|exe| exe.display().to_string()).unwrap_or_default(),
            arguments: process.cmd().iter().skip(1).map(|a| a.to_string_lossy().into_owned()).collect(),
        }).collect();
        classify(paths, boxes, &seen)
    }

    pub fn launch(paths: &Paths, b: &BoxProfile, app: &Path) -> Result<u32, String> {
        let mut command = std::process::Command::new(app);
        command.args(launch_arguments(paths, b)).env_clear().envs(app_environment(paths, b))
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        if let Some(folder) = app.parent() { command.current_dir(folder); }
        command.spawn().map(|child| child.id()).map_err(|e| e.to_string())
    }

    fn taskkill(pid: u32, force: bool) {
        let mut command = std::process::Command::new("taskkill.exe");
        command.arg("/PID").arg(pid.to_string()).arg("/T");
        if force { command.arg("/F"); }
        let _ = command.creation_flags(NO_WINDOW).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    }

    fn alive(pid: u32) -> bool {
        let mut system = System::new();
        let pid = sysinfo::Pid::from_u32(pid);
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing());
        system.process(pid).is_some()
    }

    /// Asks an app to close, the way its own close button does; ends it if it is still there a few seconds later
    /// (these apps keep running in the tray when only asked).
    pub fn terminate(pid: u32) {
        std::thread::spawn(move || {
            taskkill(pid, false);
            for _ in 0..12 {
                std::thread::sleep(std::time::Duration::from_millis(250));
                if !alive(pid) { return; }
            }
            taskkill(pid, true);
        });
    }

    pub fn activate(pid: u32) { crate::win::activate(pid); }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn locate(_paths: &Paths, _suite: Suite) -> Option<PathBuf> { None }
    pub fn scan(_paths: &Paths, _boxes: &[BoxProfile]) -> Scan { Scan::default() }
    pub fn launch(_paths: &Paths, _b: &BoxProfile, _app: &Path) -> Result<u32, String> { Err("Desktop apps are opened by the Windows app.".into()) }
    pub fn terminate(_pid: u32) {}
    pub fn activate(_pid: u32) {}
}

pub use platform::{activate, launch, locate, scan, terminate};

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(id: &str, suite: Option<Suite>) -> BoxProfile {
        BoxProfile { id: id.into(), name: id.into(), color_hex: "4C8DFF".into(), suite, created_at: "2026-12-07T00:00:00Z".into(),
                     slug: id.to_lowercase(), pin_salt: None, pin_hash: None, hidden: None, touch_id: None, pinned_org: None,
                     pinned_account: None, glyph: None, web_pictures: None }
    }

    #[test]
    fn running_apps_are_matched_to_their_boxes() {
        let home = PathBuf::from("/tmp/gbox-apps-test");
        let paths = Paths::new(home.clone(), Some(home));
        let work = boxed("AAAA", None);
        let personal = boxed("BBBB", None);
        let codex = boxed("CCCC", Some(Suite::Codex));
        let data = |b: &BoxProfile| format!("--user-data-dir={}", paths.data(b).display());
        let desktop = r"C:\Users\me\AppData\Local\AnthropicClaude\app-1.2.3\claude.exe";
        let seen = vec![
            Seen { pid: 10, exe: desktop.into(), arguments: vec![data(&work)] },
            Seen { pid: 11, exe: desktop.into(), arguments: vec!["--type=renderer".into(), data(&work)] },
            Seen { pid: 12, exe: desktop.into(), arguments: vec![] },
            Seen { pid: 13, exe: desktop.into(), arguments: vec!["--user-data-dir=C:\\Somewhere\\Else".into()] },
            // Claude Code, the engine, is not the desktop app, even though it has the same name.
            Seen { pid: 14, exe: r"C:\Users\me\.local\bin\claude.exe".into(), arguments: vec![] },
            Seen { pid: 15, exe: r"C:\Program Files\WindowsApps\OpenAI.ChatGPT-Desktop_1.0_x64__abc\app\ChatGPT.exe".into(), arguments: vec![data(&codex)] },
            // A Claude app pointed at a Codex box's folder is not that box's app.
            Seen { pid: 16, exe: desktop.into(), arguments: vec![data(&codex)] },
        ];
        let scan = classify(&paths, &[work.clone(), personal.clone(), codex.clone()], &seen);
        assert_eq!(scan.running.get("AAAA"), Some(&10));
        assert_eq!(scan.running.get("CCCC"), Some(&15));
        assert!(!scan.running.contains_key("BBBB"));
        let labels: Vec<(u32, &str)> = scan.foreign.iter().map(|f| (f.pid, f.label.as_str())).collect();
        assert_eq!(labels, vec![(12, "Claude (regular app)"), (13, "Claude (another profile)"), (16, "Claude (another profile)")]);
    }
}
