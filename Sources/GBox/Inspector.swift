import Foundation

/// Reads the small state files Claude keeps in a data folder. Read-only.
enum Inspector {
    static func snapshot(dataDir: URL) -> BoxSnapshot {
        var snap = BoxSnapshot()
        let config = dataDir.appendingPathComponent("config.json")
        snap.everLaunched = FileManager.default.fileExists(atPath: config.path)
        if let obj = json(config) as? [String: Any] {
            let uuid = obj["lastKnownAccountUuid"] as? String
            let wasSignedIn = obj["windowSizeWasSignedIn"] as? Bool
            if let uuid, !uuid.isEmpty, wasSignedIn != false {
                snap.accountUUID = uuid
                snap.signedIn = true
            }
        }
        snap.usage = usage(dataDir: dataDir)
        return snap
    }

    private static func usage(dataDir: URL) -> Usage? {
        let file = dataDir.appendingPathComponent("plan-usage-history.json")
        guard let obj = json(file) as? [String: Any],
              let samples = obj["samples"] as? [[String: Any]],
              let last = samples.last,
              let t = last["t"] as? Double,
              let u = last["u"] as? [String: Any]
        else { return nil }
        let five = (u["fh"] as? NSNumber)?.doubleValue
        let week = (u["sd"] as? NSNumber)?.doubleValue
        guard five != nil || week != nil else { return nil }
        return Usage(fiveHour: five.map(clamp), weekly: week.map(clamp),
                     asOf: Date(timeIntervalSince1970: t / 1000))
    }

    private static func clamp(_ v: Double) -> Double { min(100, max(0, v)) }

    private static func json(_ url: URL) -> Any? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONSerialization.jsonObject(with: data)
    }

    static func directorySize(_ url: URL) -> Int64 {
        let keys: [URLResourceKey] = [.totalFileAllocatedSizeKey, .isRegularFileKey]
        guard let walker = FileManager.default.enumerator(
            at: url, includingPropertiesForKeys: keys, options: [], errorHandler: { _, _ in true })
        else { return 0 }
        var total: Int64 = 0
        for case let file as URL in walker {
            guard let values = try? file.resourceValues(forKeys: Set(keys)),
                  values.isRegularFile == true else { continue }
            total += Int64(values.totalFileAllocatedSize ?? 0)
        }
        return total
    }
}

/// Checks, from the files themselves, that nothing in a box reaches into another.
enum IsolationAudit {
    static func extras(box: BoxProfile, all: [BoxProfile]) -> BoxExtras {
        var extras = BoxExtras()
        var desktop = mcpServers(Paths.desktopMCPConfig(box))
        var code = mcpServers(Paths.codeConfig(box))
        if box.kind == .codex {
            // Codex keeps one list of MCP servers, used by its engine, its app and the terminal alike.
            desktop = [:]
            code = CodexRuntime.savedMCP(box)
        }
        extras.desktopMCP = desktop.keys.sorted()
        extras.codeMCP = code.keys.sorted()

        // Everything outside this box that a box must never reference.
        var foreign = all.filter { $0.id != box.id }.flatMap { [Paths.boxRoot($0).path, Paths.temp($0).path] }
        foreign.append(Paths.defaultClaudeData.path)
        foreign.append(Paths.home.appendingPathComponent(".claude").path)
        foreign.append(Paths.defaultCodexHome.path)
        foreign.append(Paths.defaultCodexData.path)

        extras.fileAudit = [folders(box), links(box, foreign: foreign),
                            mcp(box, desktop: desktop, code: code, foreign: foreign), terminal(box)]
        if box.kind == .codex { extras.fileAudit.append(keychain(box)) }
        if let item = secrets(box) { extras.fileAudit.append(item) }
        return extras
    }

    private static func folders(_ box: BoxProfile) -> AuditItem {
        let fm = FileManager.default
        var loose: [String] = []
        for dir in [Paths.boxRoot(box), Paths.data(box), Paths.claudeConfig(box), Paths.codexHome(box), Paths.temp(box)]
        where fm.fileExists(atPath: dir.path) {
            func open() -> Bool {
                let mode = (try? fm.attributesOfItem(atPath: dir.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0
                return mode & 0o077 != 0
            }
            if open() { try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path) }
            if open() { loose.append(dir.lastPathComponent) }
        }
        return loose.isEmpty
            ? AuditItem(id: "folders", title: "Private folders",
                        detail: "Only your Mac account can read this box's files.", state: .pass)
            : AuditItem(id: "folders", title: "Folders readable by others",
                        detail: "Couldn't lock down: \(loose.joined(separator: ", ")).", state: .fail)
    }

    /// Symbolic links inside the box that lead into another box or the regular Claude and Codex folders.
    private static func links(_ box: BoxProfile, foreign: [String]) -> AuditItem {
        let fm = FileManager.default
        var escapes: [String] = []
        let roots = Set(foreign + foreign.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path })
        let skip: Set<String> = ["Cache", "Code Cache", "GPUCache", "vm_bundles", "claude-code", "claude-code-vm",
                                 "IndexedDB", "Service Worker", "blob_storage", "node_modules", ".tmp", "sessions"]
        if let walker = fm.enumerator(at: Paths.boxRoot(box), includingPropertiesForKeys: [.isSymbolicLinkKey],
                                      options: [], errorHandler: { _, _ in true }) {
            for case let url as URL in walker {
                if walker.level >= 4 || skip.contains(url.lastPathComponent) { walker.skipDescendants() }
                guard (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]))?.isSymbolicLink == true else { continue }
                // Compare fully resolved paths on both sides, plus the link's literal destination.
                var targets = [url.resolvingSymlinksInPath().path]
                if let raw = try? fm.destinationOfSymbolicLink(atPath: url.path) {
                    targets.append(URL(fileURLWithPath: raw, relativeTo: url.deletingLastPathComponent()).standardizedFileURL.path)
                }
                if targets.contains(where: { target in roots.contains { target == $0 || target.hasPrefix($0 + "/") } }) {
                    escapes.append(url.lastPathComponent)
                }
            }
        }
        return escapes.isEmpty
            ? AuditItem(id: "links", title: "No links out",
                        detail: "Nothing in this box points into another box or your regular \(box.kind.name) folders.", state: .pass)
            : AuditItem(id: "links", title: "A link leaves this box",
                        detail: "\(escapes.prefix(3).joined(separator: ", ")) points into another box's files. Remove it.",
                        state: .fail)
    }

    private static func mcp(_ box: BoxProfile, desktop: [String: Any], code: [String: Any], foreign: [String]) -> AuditItem {
        var offenders: [String] = []
        for (name, definition) in desktop.merging(code, uniquingKeysWith: { first, _ in first }) {
            let text: String
            if let plain = definition as? String {
                text = plain
            } else if let data = try? JSONSerialization.data(withJSONObject: ["v": definition]),
                      let encoded = String(data: data, encoding: .utf8) {
                text = encoded.replacingOccurrences(of: "\\/", with: "/")
            } else {
                continue
            }
            if foreign.contains(where: { text.contains($0) }) { offenders.append(name) }
        }
        let count = Set(desktop.keys).union(code.keys).count
        if !offenders.isEmpty {
            return AuditItem(id: "mcp", title: "An MCP server reaches into another box",
                             detail: "\(offenders.sorted().joined(separator: ", ")) is set up with another box's files. Point it somewhere else.",
                             state: .fail)
        }
        return AuditItem(id: "mcp", title: "MCP servers stay in this box",
                         detail: count == 0 ? "None set up yet. Any you add are stored in this box only."
                             : "\(count) set up here; none touches another box.", state: .pass)
    }

    /// Codex can keep sign-ins in the Mac's keychain, which every profile shares. A box keeps them in its own files.
    private static func keychain(_ box: BoxProfile) -> AuditItem {
        CodexRuntime.pinStores(box)
        return CodexRuntime.storesPinned(box)
            ? AuditItem(id: "keychain", title: "Sign-ins kept out of the shared keychain",
                        detail: "Codex in this box stores its sign-in, and its MCP servers' sign-ins, in this box's own files.",
                        state: .pass)
            : AuditItem(id: "keychain", title: "Codex may use the shared keychain",
                        detail: "This box's Codex settings couldn't be set to keep sign-ins in the box. Check codex-home/config.toml.",
                        state: .fail)
    }

    /// A box that has been given secrets: the file they are kept in must be readable by this account alone.
    private static func secrets(_ box: BoxProfile) -> AuditItem? {
        let fm = FileManager.default
        let file = Paths.secretsFile(box)
        guard fm.fileExists(atPath: file.path) else { return nil }
        func open() -> Bool {
            let mode = (try? fm.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0
            return mode & 0o077 != 0
        }
        if open() { try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path) }
        let count = Secrets.load(box).count
        return open()
            ? AuditItem(id: "secrets", title: "Secrets readable by others",
                        detail: "Couldn't lock down this box's secrets file. Remove the secrets and add them again.", state: .fail)
            : AuditItem(id: "secrets", title: "Secrets stay in this box",
                        detail: "\(count) kept in this box's own folder and handed to its own tools only.", state: .pass)
    }

    private static func terminal(_ box: BoxProfile) -> AuditItem {
        let text = (try? String(contentsOf: TerminalCommands.scriptURL(box), encoding: .utf8)) ?? ""
        let pinned = box.kind == .codex
            ? text.contains("CODEX_HOME='\(Paths.codexHome(box).path)'")
            : text.contains("CLAUDE_CONFIG_DIR='\(Paths.claudeConfig(box).path)'")
        return pinned
            ? AuditItem(id: "terminal", title: "Terminal pinned to this box",
                        detail: "\(box.command) uses this box's settings, sign-in and temp folder, and drops inherited API keys.",
                        state: .pass)
            : AuditItem(id: "terminal", title: "Terminal command missing",
                        detail: "\(box.command) isn't in place yet. Reopen GBox to rewrite it.", state: .warn)
    }

    /// The MCP servers a config file defines: top level, plus Claude Code's per-project ones.
    static func mcpServers(_ url: URL) -> [String: Any] {
        guard let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        var servers = root["mcpServers"] as? [String: Any] ?? [:]
        if let projects = root["projects"] as? [String: Any] {
            for case let project as [String: Any] in projects.values {
                for (name, definition) in project["mcpServers"] as? [String: Any] ?? [:] where servers[name] == nil {
                    servers[name] = definition
                }
            }
        }
        return servers
    }
}

/// Finds running Claude and ChatGPT desktop instances and maps them to boxes by their data folder.
enum ProcessScan {
    struct Result: Equatable {
        var running: [UUID: pid_t] = [:]
        var foreign: [ForeignInstance] = []
    }

    static func scan(boxes: [BoxProfile]) -> Result {
        var result = Result()
        let apps: [(marker: String, suite: Suite)] = [(".app/Contents/MacOS/Claude", .claude), (".app/Contents/MacOS/ChatGPT", .codex)]
        for (pid, args) in processList() {
            for app in apps {
                guard let hit = args.range(of: app.marker) else { continue }
                let rest = args[hit.upperBound...]
                // Main process only: the executable is exactly the app's, and it is not a helper.
                guard rest.isEmpty || rest.hasPrefix(" ") else { continue }
                guard !rest.contains(" --type=") else { continue }
                let name = app.suite.appName
                if let flag = rest.range(of: "--user-data-dir=") {
                    let dir = rest[flag.upperBound...]
                    if let box = boxes.first(where: { $0.kind == app.suite && dir.hasPrefix(Paths.data($0).path) }) {
                        result.running[box.id] = pid
                    } else {
                        result.foreign.append(ForeignInstance(pid: pid, label: "\(name) (another profile)", suite: app.suite))
                    }
                } else {
                    result.foreign.append(ForeignInstance(pid: pid, label: "\(name) (regular app)", suite: app.suite))
                }
            }
        }
        return result
    }

    private static func processList() -> [(pid_t, String)] {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/ps")
        task.arguments = ["-axww", "-o", "pid=,args="]
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = FileHandle.nullDevice
        do { try task.run() } catch { return [] }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        guard let text = String(data: data, encoding: .utf8) else { return [] }
        var out: [(pid_t, String)] = []
        for line in text.split(separator: "\n") {
            let trimmed = line.drop(while: { $0 == " " })
            guard let space = trimmed.firstIndex(of: " "),
                  let pid = pid_t(trimmed[..<space]) else { continue }
            out.append((pid, String(trimmed[trimmed.index(after: space)...])))
        }
        return out
    }
}
