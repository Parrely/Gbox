//! Writes one `gbox-<name>` launcher per box. Each launcher pins Claude Code or Codex to that box's own
//! folders and drops inherited credentials. Ported from TerminalCommands.swift.
//!
//! On Windows the launcher is a `.cmd` file, which both Command Prompt and PowerShell run by name.

use crate::model::{BoxProfile, Paths, Suite};
use std::path::PathBuf;

const MARKER: &str = "gbox-managed";

/// Credentials a surrounding shell might carry. The launcher clears every one before the engine starts.
const UNSET_CLAUDE: [&str; 5] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_SECURESTORAGE_CONFIG_DIR"];
const UNSET_CODEX: [&str; 7] = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_ORG_ID", "OPENAI_ORGANIZATION", "OPENAI_PROJECT", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"];

pub fn script_path(paths: &Paths, b: &BoxProfile) -> PathBuf {
    paths.bin_dir.join(if cfg!(windows) { format!("{}.cmd", b.command()) } else { b.command() })
}

/// Makes the launchers match `boxes` exactly: one per box, and none for a box that is gone or locked.
pub fn sync(paths: &Paths, boxes: &[&BoxProfile]) {
    let _ = std::fs::create_dir_all(&paths.bin_dir);
    let wanted: Vec<PathBuf> = boxes.iter().map(|b| script_path(paths, b)).collect();
    // Remove launchers for boxes that no longer exist (only files GBox wrote).
    if let Ok(existing) = std::fs::read_dir(&paths.bin_dir) {
        for entry in existing.flatten() {
            let file = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("gbox-") || wanted.contains(&file) { continue; }
            let ours = std::fs::read_to_string(&file).map(|text| text.contains(MARKER)).unwrap_or(false);
            if ours { let _ = std::fs::remove_file(&file); }
        }
    }
    for b in boxes {
        let file = script_path(paths, b);
        let text = script(paths, b);
        if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
            let _ = std::fs::write(&file, &text);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755));
        }
    }
}

pub fn script(paths: &Paths, b: &BoxProfile) -> String {
    if cfg!(windows) { windows_script(paths, b) } else { zsh_script(paths, b) }
}

/// True when the launcher on disk points this box's engine at this box's own folder. (IsolationAudit.terminal)
pub fn is_pinned(paths: &Paths, b: &BoxProfile) -> bool {
    let text = std::fs::read_to_string(script_path(paths, b)).unwrap_or_default();
    let (name, folder) = if b.kind() == Suite::Codex { ("CODEX_HOME", paths.codex_home(b)) } else { ("CLAUDE_CONFIG_DIR", paths.claude_config(b)) };
    text.contains(&pin_line(paths, name, &folder))
}

fn pin_line(paths: &Paths, name: &str, folder: &std::path::Path) -> String {
    if cfg!(windows) { format!("set \"{name}={}\"", batch_path(paths, folder)) } else { format!("export {name}={}", quote(&folder.display().to_string())) }
}

// MARK: Windows

/// A path as a batch file should carry it. A path under the user's folders is written through
/// %LOCALAPPDATA% or %USERPROFILE%, so a name with accents is never spelled out in the file
/// (cmd.exe reads batch files in the console's own code page and would garble it).
fn batch_path(paths: &Paths, path: &std::path::Path) -> String {
    let text = path.display().to_string();
    let local = dirs::data_local_dir().map(|p| p.display().to_string()).unwrap_or_default();
    let home = paths.home.display().to_string();
    let via = |prefix: &str, variable: &str| -> Option<String> {
        if prefix.is_empty() || !text.to_lowercase().starts_with(&prefix.to_lowercase()) { return None; }
        Some(format!("%{variable}%{}", batch_escape(&text[prefix.len()..])))
    };
    via(&local, "LOCALAPPDATA").or_else(|| via(&home, "USERPROFILE")).unwrap_or_else(|| batch_escape(&text))
}

/// A literal percent sign in a batch file is written twice.
fn batch_escape(text: &str) -> String { text.replace('%', "%%") }

/// A box's name as a batch file can safely echo it: plain letters only, anything else becomes a space.
fn batch_label(b: &BoxProfile) -> String {
    let clean: String = b.name.chars().map(|c| if c.is_ascii_alphanumeric() || " -_.".contains(c) { c } else { ' ' }).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() { b.slug.clone() } else { clean }
}

fn windows_script(paths: &Paths, b: &BoxProfile) -> String {
    let codex = b.kind() == Suite::Codex;
    let label = batch_label(b);
    let engine = b.kind().engine_name();
    let mut out: Vec<String> = vec![
        "@echo off".into(),
        format!("rem {MARKER}: GBox rewrites this file, edits are lost."),
        format!("rem {engine} for the \"{label}\" box, isolated from every other box."),
        "setlocal".into(),
        String::new(),
        format!("set \"CLAUDE_CONFIG_DIR={}\"", batch_path(paths, &paths.claude_config(b))),
        format!("set \"CODEX_HOME={}\"", batch_path(paths, &paths.codex_home(b))),
        format!("set \"GBOX_BOX={label}\""),
        "rem A private temp folder, so boxes don't share scratch files.".into(),
        format!("set \"CLAUDE_CODE_TMPDIR={}\"", batch_path(paths, &paths.temp(b))),
        "set \"TEMP=%CLAUDE_CODE_TMPDIR%\"".into(),
        "set \"TMP=%CLAUDE_CODE_TMPDIR%\"".into(),
        "set \"TMPDIR=%CLAUDE_CODE_TMPDIR%\\\"".into(),
        "if not exist \"%CLAUDE_CODE_TMPDIR%\" mkdir \"%CLAUDE_CODE_TMPDIR%\"".into(),
        "if not exist \"%CLAUDE_CONFIG_DIR%\" mkdir \"%CLAUDE_CONFIG_DIR%\"".into(),
        "if not exist \"%CODEX_HOME%\" mkdir \"%CODEX_HOME%\"".into(),
        "rem Never inherit another account's credentials from the surrounding shell.".into(),
    ];
    for name in UNSET_CLAUDE.iter().chain(UNSET_CODEX.iter()) { out.push(format!("set \"{name}=\"")); }
    out.extend([
        "rem This box's own secrets, and no other box's.".to_string(),
        format!("set \"GBOX_SECRETS={}\"", batch_path(paths, &paths.secrets_file(b))),
        "if exist \"%GBOX_SECRETS%\" for /f \"usebackq eol=# tokens=1,* delims==\" %%a in (\"%GBOX_SECRETS%\") do set \"%%a=%%b\"".to_string(),
        "set \"GBOX_SECRETS=\"".to_string(),
        String::new(),
        "set \"bin=\"".to_string(),
    ]);
    if codex {
        out.extend([
            "for %%c in (codex.exe codex.cmd) do if not defined bin if not \"%%~$PATH:c\"==\"\" set \"bin=%%~$PATH:c\"".to_string(),
            "if not defined bin if exist \"%APPDATA%\\npm\\codex.cmd\" set \"bin=%APPDATA%\\npm\\codex.cmd\"".to_string(),
            "if not defined bin if exist \"%USERPROFILE%\\.local\\bin\\codex.exe\" set \"bin=%USERPROFILE%\\.local\\bin\\codex.exe\"".to_string(),
            "if not defined bin (".to_string(),
            "  echo GBox: Codex isn't installed yet. Install the Codex CLI from https://developers.openai.com/codex 1>&2".to_string(),
            "  exit /b 127".to_string(),
            ")".to_string(),
            String::new(),
            format!("echo GBox - {label} - isolated Codex"),
            "rem This box's sign-in stays in its own folder, not in the Credential Manager every profile shares.".to_string(),
            "\"%bin%\" -c \"cli_auth_credentials_store=\\\"file\\\"\" -c \"mcp_oauth_credentials_store=\\\"file\\\"\" %*".to_string(),
        ]);
    } else {
        out.extend([
            "for %%c in (claude.exe claude.cmd) do if not defined bin if not \"%%~$PATH:c\"==\"\" set \"bin=%%~$PATH:c\"".to_string(),
            "if not defined bin if exist \"%USERPROFILE%\\.local\\bin\\claude.exe\" set \"bin=%USERPROFILE%\\.local\\bin\\claude.exe\"".to_string(),
            "if not defined bin if exist \"%APPDATA%\\npm\\claude.cmd\" set \"bin=%APPDATA%\\npm\\claude.cmd\"".to_string(),
            "if not defined bin (".to_string(),
            "  echo GBox: Claude Code isn't installed yet. Install it from https://claude.com/claude-code 1>&2".to_string(),
            "  exit /b 127".to_string(),
            ")".to_string(),
            String::new(),
            format!("echo GBox - {label} - isolated Claude Code"),
            "\"%bin%\" %*".to_string(),
        ]);
    }
    out.push("exit /b %ERRORLEVEL%".into());
    out.join("\r\n") + "\r\n"
}

// MARK: zsh (used when this build runs on a Mac during development)

fn quote(s: &str) -> String { format!("'{}'", s.replace('\'', "'\\''")) }

fn zsh_script(paths: &Paths, b: &BoxProfile) -> String {
    let temp = paths.temp(b).display().to_string();
    let name = b.name.replace('\n', " ");
    let mut out = format!("#!/bin/zsh\n# {MARKER}: GBox rewrites this file, edits are lost.\n# {} for the \"{name}\" box, isolated from every other box.\n\n", b.kind().engine_name());
    out += &format!("export CLAUDE_CONFIG_DIR={}\n", quote(&paths.claude_config(b).display().to_string()));
    out += &format!("export CODEX_HOME={}\n", quote(&paths.codex_home(b).display().to_string()));
    out += &format!("export GBOX_BOX={}\n", quote(&b.name));
    out += "# A private temp folder, so boxes don't share scratch files or sockets.\n";
    out += &format!("export TMPDIR={}\nexport CLAUDE_CODE_TMPDIR={}\n", quote(&(temp.clone() + "/")), quote(&temp));
    out += "mkdir -p \"$CLAUDE_CODE_TMPDIR\" && chmod 700 \"$CLAUDE_CODE_TMPDIR\"\n";
    out += "# Never inherit another account's credentials from the surrounding shell.\n";
    out += &format!("unset {}\nunset {}\n", UNSET_CLAUDE.join(" "), UNSET_CODEX.join(" "));
    out += "mkdir -p \"$CLAUDE_CONFIG_DIR\" \"$CODEX_HOME\" && chmod 700 \"$CODEX_HOME\"\n";
    out += "# This box's own secrets, and no other box's. Read as plain NAME=value lines, never run as shell.\n";
    out += &format!("secrets={}\n", quote(&paths.secrets_file(b).display().to_string()));
    out += "if [[ -r \"$secrets\" ]]; then\n  while IFS= read -r line || [[ -n \"$line\" ]]; do\n    [[ \"$line\" == \\#* || \"$line\" != *=* ]] && continue\n    export \"${line%%=*}=${line#*=}\"\n  done < \"$secrets\"\nfi\nunset secrets line\n\nbin=\"\"\n";
    if b.kind() == Suite::Codex {
        out += "for c in \"${commands[codex]:-}\" /opt/homebrew/bin/codex /usr/local/bin/codex \"$HOME/.local/bin/codex\"; do\n  if [[ -n \"$c\" && -x \"$c\" ]]; then bin=\"$c\"; break; fi\ndone\n";
        out += "if [[ -z \"$bin\" ]]; then\n  print -u2 \"GBox: Codex isn't installed yet.\"\n  exit 127\nfi\n\n";
        out += "exec \"$bin\" -c 'cli_auth_credentials_store=\"file\"' -c 'mcp_oauth_credentials_store=\"file\"' \"$@\"\n";
    } else {
        out += "for c in \"${commands[claude]:-}\" \"$HOME/.local/bin/claude\" /opt/homebrew/bin/claude /usr/local/bin/claude; do\n  if [[ -n \"$c\" && -x \"$c\" ]]; then bin=\"$c\"; break; fi\ndone\n";
        out += "if [[ -z \"$bin\" ]]; then\n  print -u2 \"GBox: Claude Code isn't installed yet.\"\n  exit 127\nfi\n\n";
        out += "exec \"$bin\" \"$@\"\n";
    }
    out
}

// MARK: PATH

/// True when a new terminal already finds the launchers by name.
pub fn is_on_path(paths: &Paths) -> bool {
    #[cfg(windows)]
    {
        let wanted = paths.bin_dir.display().to_string().to_lowercase();
        let expanded = batch_path(paths, &paths.bin_dir).to_lowercase();
        user_path().map(|value| {
            value.to_lowercase().split(';').any(|part| { let part = part.trim().trim_end_matches('\\'); part == wanted || part == expanded })
        }).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        false
    }
}

#[cfg(windows)]
fn user_path() -> Option<String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    RegKey::predef(HKEY_CURRENT_USER).open_subkey("Environment").ok()?.get_value::<String, _>("Path").ok()
}

/// Adds the launchers' folder to this Windows account's own PATH. Only called from an explicit button press.
pub fn add_to_path(paths: &Paths) -> Result<(), String> {
    #[cfg(windows)]
    {
        use winreg::{enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_EXPAND_SZ}, RegKey, RegValue};
        if is_on_path(paths) { return Ok(()); }
        let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE).map_err(|e| e.to_string())?;
        let current: String = key.get_value("Path").unwrap_or_default();
        let entry = batch_path(paths, &paths.bin_dir).replace("%%", "%");
        let joined = if current.trim().is_empty() { entry } else { format!("{};{entry}", current.trim_end_matches(';')) };
        // Written as an expandable string, so %LOCALAPPDATA% stays a reference rather than a spelled-out folder.
        let wide: Vec<u16> = joined.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes: Vec<u8> = wide.iter().flat_map(|unit| unit.to_le_bytes()).collect();
        key.set_raw_value("Path", &RegValue { bytes, vtype: REG_EXPAND_SZ }).map_err(|e| e.to_string())?;
        crate::win::announce_environment_change();
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err("Adding the commands to your PATH is done by the Windows app.".into())
    }
}

/// Opens a terminal window running this box's launcher.
pub fn open_in_terminal(paths: &Paths, b: &BoxProfile) -> Result<(), String> {
    let script = script_path(paths, b);
    if !script.exists() { return Err(format!("{} isn't in place yet. Reopen GBox to rewrite it.", b.command())); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Windows Terminal when it is installed, otherwise a Command Prompt window. Either way the window
        // stays open afterwards (/k), in the user's own folder.
        let home = paths.home.clone();
        let terminal = std::process::Command::new("wt.exe").arg("-d").arg(&home).arg("cmd.exe").arg("/k").arg(&script).spawn();
        if terminal.is_ok() { return Ok(()); }
        std::process::Command::new("cmd.exe").arg("/k").arg(&script).current_dir(&home)
            .creation_flags(0x0000_0010) // CREATE_NEW_CONSOLE
            .spawn().map(|_| ()).map_err(|e| format!("Couldn't open a terminal: {e}"))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("/usr/bin/open").arg("-a").arg("Terminal").arg(&script).spawn().map(|_| ()).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(kind: Option<Suite>) -> (Paths, BoxProfile) {
        let home = std::env::temp_dir().join(format!("gbox-terminal-test-{}-{}", std::process::id(), kind.map(|k| k.raw()).unwrap_or("claude")));
        let paths = Paths::new(home.clone(), Some(home));
        let b = BoxProfile { id: "0A1B2C3D-0000-4000-8000-000000000001".into(), name: "Work & \"Play\" 100%".into(), color_hex: "4C8DFF".into(),
                             suite: kind, created_at: "2026-12-07T00:00:00Z".into(), slug: "work-play-100".into(), pin_salt: None, pin_hash: None,
                             hidden: None, touch_id: None, pinned_org: None, pinned_account: None, glyph: None, web_pictures: None };
        (paths, b)
    }

    #[test]
    fn launchers_are_written_pinned_and_removed() {
        for kind in [None, Some(Suite::Codex)] {
            let (paths, b) = sample(kind);
            sync(&paths, &[&b]);
            let file = script_path(&paths, &b);
            let text = std::fs::read_to_string(&file).unwrap();
            assert!(text.contains(MARKER) && is_pinned(&paths, &b));
            for name in UNSET_CLAUDE.iter().chain(UNSET_CODEX.iter()) { assert!(text.contains(name), "{name} is not cleared"); }
            assert!(text.contains("secrets"));
            if kind == Some(Suite::Codex) { assert!(text.contains("cli_auth_credentials_store")); }
            // A file GBox didn't write is left alone; the box's own launcher goes when the box does (or locks).
            let foreign = paths.bin_dir.join("gbox-mine");
            std::fs::write(&foreign, "echo hello").unwrap();
            sync(&paths, &[]);
            assert!(!file.exists() && foreign.exists());
            let _ = std::fs::remove_dir_all(&paths.home);
        }
    }

    #[test]
    fn a_box_name_cannot_break_out_of_a_batch_file() {
        let (_, b) = sample(None);
        let label = batch_label(&b);
        assert_eq!(label, "Work Play 100");
        assert_eq!(batch_escape("C:\\50%\\x"), "C:\\50%%\\x");
    }
}
