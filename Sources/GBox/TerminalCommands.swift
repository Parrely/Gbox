import AppKit
import Foundation

/// Writes one `gbox-<name>` launcher per box into ~/.gbox/bin. Each launcher pins
/// Claude Code or Codex to that box's own folders and drops inherited credentials.
enum TerminalCommands {
    private static let marker = "# gbox-managed"
    private static let pathLine = "export PATH=\"$HOME/.gbox/bin:$PATH\"  # GBox terminal commands"

    static func sync(boxes: [BoxProfile]) {
        let fm = FileManager.default
        try? fm.createDirectory(at: Paths.binDir, withIntermediateDirectories: true)
        let wanted = Set(boxes.map(\.command))
        // Remove launchers for boxes that no longer exist (only files GBox wrote).
        if let existing = try? fm.contentsOfDirectory(at: Paths.binDir, includingPropertiesForKeys: nil) {
            for file in existing where file.lastPathComponent.hasPrefix("gbox-") {
                guard !wanted.contains(file.lastPathComponent),
                      let text = try? String(contentsOf: file, encoding: .utf8),
                      text.contains(marker) else { continue }
                try? fm.removeItem(at: file)
            }
        }
        for box in boxes {
            let url = scriptURL(box)
            let text = script(for: box)
            if (try? String(contentsOf: url, encoding: .utf8)) != text {
                try? text.write(to: url, atomically: true, encoding: .utf8)
            }
            try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
        }
    }

    static func scriptURL(_ box: BoxProfile) -> URL {
        Paths.binDir.appendingPathComponent(box.command)
    }

    private static func quote(_ s: String) -> String {
        "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func script(for box: BoxProfile) -> String {
        box.kind == .codex ? codexScript(for: box) : claudeScript(for: box)
    }

    /// The lines both suites share: this box's homes and temp folder, and no inherited credentials.
    private static func preamble(_ box: BoxProfile) -> String {
        """
        export CLAUDE_CONFIG_DIR=\(quote(Paths.claudeConfig(box).path))
        export CODEX_HOME=\(quote(Paths.codexHome(box).path))
        export GBOX_BOX=\(quote(box.name))
        # A private temp folder, so boxes don't share scratch files or sockets.
        export TMPDIR=\(quote(Paths.temp(box).path + "/"))
        export CLAUDE_CODE_TMPDIR=\(quote(Paths.temp(box).path))
        mkdir -p "$CLAUDE_CODE_TMPDIR" && chmod 700 "$CLAUDE_CODE_TMPDIR"
        # Never inherit another account's credentials from the surrounding shell.
        unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL CLAUDE_CODE_OAUTH_TOKEN CLAUDE_SECURESTORAGE_CONFIG_DIR
        unset OPENAI_API_KEY OPENAI_BASE_URL OPENAI_ORG_ID OPENAI_ORGANIZATION OPENAI_PROJECT CODEX_API_KEY CODEX_ACCESS_TOKEN
        mkdir -p "$CLAUDE_CONFIG_DIR" "$CODEX_HOME" && chmod 700 "$CODEX_HOME"
        # This box's own secrets, and no other box's. Read as plain NAME=value lines, never run as shell.
        gbox_secrets=\(quote(Paths.secretsFile(box).path))
        if [[ -r "$gbox_secrets" ]]; then
          while IFS= read -r gbox_line || [[ -n "$gbox_line" ]]; do
            [[ "$gbox_line" == \\#* || "$gbox_line" != *=* ]] && continue
            export "${gbox_line%%=*}=${gbox_line#*=}"
          done < "$gbox_secrets"
        fi
        unset gbox_secrets gbox_line
        """
    }

    private static func codexScript(for box: BoxProfile) -> String {
        """
        #!/bin/zsh
        \(marker): GBox rewrites this file, edits are lost.
        # Codex for the "\(box.name.replacingOccurrences(of: "\n", with: " "))" box, isolated from every other box.

        \(preamble(box))

        bin=""
        # The Codex inside the ChatGPT app first, then one installed on its own.
        for c in /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex "$HOME/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex" "${commands[codex]:-}" /opt/homebrew/bin/codex /usr/local/bin/codex "$HOME/.local/bin/codex"; do
          if [[ -n "$c" && -x "$c" ]]; then bin="$c"; break; fi
        done
        if [[ -z "$bin" ]]; then
          print -u2 "GBox: Codex isn't installed yet. Install the ChatGPT desktop app, or the Codex CLI from https://developers.openai.com/codex"
          exit 127
        fi

        print -r -- $'\\e[2m'"GBox · ${GBOX_BOX} · isolated Codex"$'\\e[0m'
        # This box's sign-in stays in its own folder, not in the Mac's shared keychain.
        exec "$bin" -c 'cli_auth_credentials_store="file"' -c 'mcp_oauth_credentials_store="file"' "$@"

        """
    }

    private static func claudeScript(for box: BoxProfile) -> String {
        """
        #!/bin/zsh
        \(marker): GBox rewrites this file, edits are lost.
        # Claude Code for the "\(box.name.replacingOccurrences(of: "\n", with: " "))" box, isolated from every other box.

        \(preamble(box))

        bin=""
        for c in "${commands[claude]:-}" "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
          if [[ -n "$c" && -x "$c" ]]; then bin="$c"; break; fi
        done
        if [[ -z "$bin" ]]; then
          # Fall back to the Claude Code that the Claude desktop app downloads.
          for root in \(quote(Paths.data(box).appendingPathComponent("claude-code").path)) "$HOME/Library/Application Support/Claude/claude-code"; do
            found=("$root"/*/*/claude.app/Contents/MacOS/claude(N.om))
            if (( ${#found} )); then bin="${found[1]}"; break; fi
          done
        fi
        if [[ -z "$bin" ]]; then
          print -u2 "GBox: Claude Code isn't installed yet. Open this box in GBox and use the Code tab once, or install the CLI from https://claude.com/claude-code"
          exit 127
        fi

        print -r -- $'\\e[2m'"GBox · ${GBOX_BOX} · isolated Claude Code"$'\\e[0m'
        exec "$bin" "$@"

        """
    }

    // MARK: Shell PATH

    private static var zshrc: URL { Paths.home.appendingPathComponent(".zshrc") }

    static func isOnPath() -> Bool {
        guard let text = try? String(contentsOf: zshrc, encoding: .utf8) else { return false }
        return text.contains(".gbox/bin")
    }

    /// Appends one PATH line to ~/.zshrc. Only called from an explicit button press.
    static func addToPath() throws {
        guard !isOnPath() else { return }
        var text = (try? String(contentsOf: zshrc, encoding: .utf8)) ?? ""
        if !text.isEmpty, !text.hasSuffix("\n") { text += "\n" }
        text += "\n" + pathLine + "\n"
        try text.write(to: zshrc, atomically: true, encoding: .utf8)
    }

    static func openInTerminal(_ box: BoxProfile) {
        let terminal = URL(fileURLWithPath: "/System/Applications/Utilities/Terminal.app")
        NSWorkspace.shared.open([scriptURL(box)], withApplicationAt: terminal,
                                configuration: NSWorkspace.OpenConfiguration())
    }
}
