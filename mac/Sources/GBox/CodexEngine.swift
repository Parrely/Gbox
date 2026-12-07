import AppKit
import Foundation

// Codex boxes. A Codex box runs Chat and Code on Codex's own app server, the same engine the
// ChatGPT desktop app drives, started with CODEX_HOME pointing inside the box. Everything here
// feeds the same EngineSession the Claude boxes use, so both suites share one interface.

// MARK: Where Codex lives and how it is started

enum CodexRuntime {
    static let bundleID = "com.openai.codex"

    /// Keeps a box's sign-in, and its MCP servers' sign-ins, in files inside the box's own Codex home
    /// instead of the Mac's keychain, which every profile on this Mac would share.
    static let storeFlags = ["-c", "cli_auth_credentials_store=\"file\"", "-c", "mcp_oauth_credentials_store=\"file\""]

    /// The ChatGPT desktop app, which is Codex's app and carries its engine.
    static func app() -> URL? {
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) { return url }
        let fixed = ["/Applications/ChatGPT.app", Paths.home.appendingPathComponent("Applications/ChatGPT.app").path,
                     "/Applications/Codex.app"]
        return fixed.first { FileManager.default.fileExists(atPath: $0) }.map { URL(fileURLWithPath: $0) }
    }

    static func binary() -> URL? {
        let fm = FileManager.default
        if let forced = ProcessInfo.processInfo.environment["GBOX_CODEX_BIN"], fm.isExecutableFile(atPath: forced) {
            return URL(fileURLWithPath: forced)
        }
        // The engine inside the ChatGPT app first: it is the one that app itself runs.
        if let app = app() {
            for inside in ["Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "Contents/Resources/codex-cli/bin/codex",
                           "Contents/Resources/codex"] {
                let candidate = app.appendingPathComponent(inside)
                if fm.isExecutableFile(atPath: candidate.path) { return candidate }
            }
        }
        let fixed = ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", Paths.home.appendingPathComponent(".local/bin/codex").path]
        return fixed.first { fm.isExecutableFile(atPath: $0) }.map { URL(fileURLWithPath: $0) }
    }

    static let hello: [String: Any] = ["clientInfo": ["name": "gbox", "title": "GBox", "version": "1.0"],
                                       "capabilities": NSNull()]

    /// Starts this box's engine, asks it one thing and stops it again. Call off the main thread.
    static func ask(_ box: BoxProfile, _ method: String, _ params: [String: Any]? = nil,
                    timeout: TimeInterval = 20) -> [String: Any]? {
        guard let binary = binary() else { return nil }
        EngineRuntime.prepareFolders(box)
        let process = Process()
        process.executableURL = binary
        process.arguments = ["app-server"] + storeFlags
        process.environment = EngineRuntime.environment(for: box)
        process.currentDirectoryURL = Paths.chatHome(box)
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let lines = LineQueue(output.fileHandleForReading)
        do { try process.run() } catch { return nil }
        defer {
            output.fileHandleForReading.readabilityHandler = nil
            try? input.fileHandleForWriting.close()
            if process.isRunning { process.terminate() }
        }
        func write(_ object: [String: Any]) {
            guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
            data.append(0x0A)
            try? input.fileHandleForWriting.write(contentsOf: data)
        }
        let deadline = Date().addingTimeInterval(timeout)
        func answer(to id: Int) -> [String: Any]? {
            while let line = lines.next(until: deadline) {
                guard line["method"] == nil, (line["id"] as? NSNumber)?.intValue == id else { continue }
                return line
            }
            return nil
        }
        write(["id": 1, "method": "initialize", "params": hello])
        guard answer(to: 1)?["result"] != nil else { return nil }
        write(["method": "initialized"])
        var request: [String: Any] = ["id": 2, "method": method]
        if let params { request["params"] = params }
        write(request)
        return answer(to: 2)?["result"] as? [String: Any]
    }

    /// Whether this box's Codex is signed in, and as whom.
    static func status(_ box: BoxProfile) -> EngineAuth.State {
        guard let answer = ask(box, "account/read", ["refreshToken": false]) else {
            // The engine didn't answer in time. Go by whether the box holds a sign-in at all.
            let held = FileManager.default.fileExists(atPath: Paths.codexHome(box).appendingPathComponent("auth.json").path)
            return held ? .signedIn(EngineState.load(box).account) : .signedOut
        }
        guard let account = answer["account"] as? [String: Any] else { return .signedOut }
        switch account["type"] as? String {
        case "chatgpt": return .signedIn(account["email"] as? String ?? account["workspaceName"] as? String)
        case "apiKey": return .signedIn("API key")
        default: return .signedIn(nil)
        }
    }

    private static let storeKeys = ["cli_auth_credentials_store", "mcp_oauth_credentials_store"]

    /// The settings that come before the first table of a Codex settings file.
    private static func topLevel(_ text: String) -> (lines: [String], end: Int) {
        let lines = text.components(separatedBy: "\n")
        let end = lines.firstIndex { $0.trimmingCharacters(in: .whitespaces).hasPrefix("[") } ?? lines.count
        return (lines, end)
    }

    /// True when the box's own Codex settings keep sign-ins in the box's files.
    static func storesPinned(_ box: BoxProfile) -> Bool {
        guard let text = try? String(contentsOf: Paths.codexConfig(box), encoding: .utf8) else { return false }
        let top = topLevel(text)
        return storeKeys.allSatisfy { key in
            top.lines[..<top.end].contains { $0.replacingOccurrences(of: " ", with: "") == "\(key)=\"file\"" }
        }
    }

    /// Writes that choice into the box's Codex settings, so every Codex that runs in the box
    /// (the engine, the terminal command, the desktop app) follows it, not just the ones GBox starts.
    static func pinStores(_ box: BoxProfile) {
        guard !storesPinned(box) else { return }
        let file = Paths.codexConfig(box)
        var top = topLevel((try? String(contentsOf: file, encoding: .utf8)) ?? "")
        for key in storeKeys {
            let wanted = "\(key) = \"file\""
            if let at = top.lines[..<top.end].firstIndex(where: {
                $0.trimmingCharacters(in: .whitespaces).hasPrefix(key)
            }) {
                top.lines[at] = wanted
            } else {
                top.lines.insert(wanted, at: 0)
                top.end += 1
            }
        }
        try? FileManager.default.createDirectory(at: Paths.codexHome(box), withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        try? top.lines.joined(separator: "\n").write(to: file, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    /// The names of the MCP servers saved in this box's Codex settings, and the text that defines each.
    static func savedMCP(_ box: BoxProfile) -> [String: String] {
        guard let text = try? String(contentsOf: Paths.codexConfig(box), encoding: .utf8) else { return [:] }
        var out: [String: String] = [:]
        var current: String?
        for line in text.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("[") {
                current = nil
                let header = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "[] "))
                guard header.hasPrefix("mcp_servers.") else { continue }
                var rest = String(header.dropFirst("mcp_servers.".count))
                // "name", or name.env and the like for one server's sub-tables.
                if rest.hasPrefix("\""), let close = rest.dropFirst().firstIndex(of: "\"") {
                    rest = String(rest[rest.index(after: rest.startIndex)..<close])
                } else if let dot = rest.firstIndex(of: ".") {
                    rest = String(rest[..<dot])
                }
                guard !rest.isEmpty else { continue }
                current = rest
                out[rest, default: ""] += ""
            } else if let current {
                out[current, default: ""] += line + "\n"
            }
        }
        return out
    }
}

/// Lines of JSON from a pipe, handed over one at a time to a thread that waits for them.
private final class LineQueue: @unchecked Sendable {
    private var buffer = Data()
    private var ready: [[String: Any]] = []
    private var closed = false
    private let lock = NSLock()
    private let signal = DispatchSemaphore(value: 0)

    init(_ handle: FileHandle) {
        handle.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            self.lock.lock()
            if data.isEmpty {
                self.closed = true
                handle.readabilityHandler = nil
            } else {
                self.buffer.append(data)
                while let newline = self.buffer.firstIndex(of: 0x0A) {
                    let line = self.buffer.subdata(in: self.buffer.startIndex..<newline)
                    self.buffer.removeSubrange(self.buffer.startIndex...newline)
                    if let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] { self.ready.append(object) }
                }
            }
            self.lock.unlock()
            self.signal.signal()
        }
    }

    func next(until deadline: Date) -> [String: Any]? {
        while true {
            lock.lock()
            if !ready.isEmpty {
                let first = ready.removeFirst()
                lock.unlock()
                return first
            }
            let over = closed
            lock.unlock()
            if over { return nil }
            let left = deadline.timeIntervalSinceNow
            if left <= 0 || signal.wait(timeout: .now() + left) == .timedOut { return nil }
        }
    }
}

// MARK: How much Codex may do without asking

/// Codex's own three levels, each a pairing of when it asks and what its sandbox lets it touch.
enum CodexModes {
    static let readOnly = "codex-read"
    static let standard = "codex-auto"
    static let full = "codex-full"
    static let all: [(value: String, name: String)] = [(readOnly, "Read only"), (standard, "Auto"), (full, "Full access")]

    static func approval(_ mode: String) -> String { mode == full ? "never" : "on-request" }

    static func sandbox(_ mode: String) -> String {
        switch mode {
        case readOnly: return "read-only"
        case full: return "danger-full-access"
        default: return "workspace-write"
        }
    }

    static func policy(_ mode: String) -> [String: Any] {
        switch mode {
        case readOnly: return ["type": "readOnly", "networkAccess": false]
        case full: return ["type": "dangerFullAccess"]
        default: return ["type": "workspaceWrite", "writableRoots": [String](), "networkAccess": false,
                         "excludeTmpdirEnvVar": false, "excludeSlashTmp": false]
        }
    }
}

/// What a Codex conversation keeps track of while its engine runs.
struct CodexState {
    var ready = false
    var threadID: String?
    var turnID: String?
    var requests = 0
    /// Requests the engine hasn't answered yet, by id: what each was for.
    var waiting: [Int: String] = [:]
    /// Messages sent before the conversation was ready.
    var queued: [[[String: Any]]] = []
    var fileWaiters: [Int: ([String]) -> Void] = [:]
    /// Open prompts: the engine's own request id and kind for each, to answer it with.
    var asks: [String: (id: Any, method: String, params: [String: Any])] = [:]
    var wantsRecents = false
    var toldSignedOut = false
}

// MARK: Codex's items as rows of a conversation

enum CodexItems {
    static func text(of input: [[String: Any]]) -> String {
        input.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined(separator: "\n")
    }

    /// One unified diff as the lines it takes out and the lines it puts in.
    static func sides(of diff: String, kind: String) -> (removed: String?, added: String?) {
        let lines = diff.components(separatedBy: "\n")
        let unified = lines.contains { $0.hasPrefix("@@") }
        if !unified {
            if kind == "add" { return (nil, diff) }
            if kind == "delete" { return (diff, nil) }
        }
        var removed: [String] = [], added: [String] = []
        for line in lines {
            if line.hasPrefix("+++") || line.hasPrefix("---") || line.hasPrefix("@@") { continue }
            if line.hasPrefix("+") { added.append(String(line.dropFirst())) }
            if line.hasPrefix("-") { removed.append(String(line.dropFirst())) }
        }
        return (removed.isEmpty ? nil : removed.joined(separator: "\n"), added.isEmpty ? nil : added.joined(separator: "\n"))
    }

    /// One item of a Codex turn as the rows it shows. `finished` marks its tools as no longer running.
    static func rows(_ item: [String: Any], finished: Bool, pictures: URL? = nil) -> [EngineItem] {
        guard let id = item["id"] as? String, let type = item["type"] as? String else { return [] }
        let status = item["status"] as? String ?? ""
        let running = !finished && (status.isEmpty || status == "inProgress")
        let failed = status == "failed" || status == "declined"
        switch type {
        case "agentMessage", "plan", "exitedReviewMode":
            let text = (item["text"] as? String ?? item["review"] as? String ?? "")
            return text.isEmpty && finished ? [] : [EngineItem(id: id, kind: .assistant(text))]
        case "reasoning":
            var parts = (item["summary"] as? [String] ?? []).filter { !$0.isEmpty }
            if parts.isEmpty { parts = (item["content"] as? [String] ?? []).filter { !$0.isEmpty } }
            return parts.isEmpty && finished ? [] : [EngineItem(id: id, kind: .thinking(parts.joined(separator: "\n\n")))]
        case "commandExecution":
            let command = item["command"] as? String ?? ""
            let code = (item["exitCode"] as? NSNumber)?.intValue
            var call = ToolCall(name: "Bash", title: "Shell", summary: ToolText.oneLine(command), input: command, running: running)
            if let output = item["aggregatedOutput"] as? String, !output.isEmpty { call.result = String(output.prefix(6000)) }
            if status == "declined" { call.result = "Not allowed to run." }
            call.isError = failed || (code != nil && code != 0)
            return [EngineItem(id: id, kind: .tool(call))]
        case "fileChange":
            let changes = item["changes"] as? [[String: Any]] ?? []
            return changes.enumerated().map { index, change in
                let path = change["path"] as? String ?? ""
                let kind = (change["kind"] as? [String: Any])?["type"] as? String ?? "update"
                let name = kind == "add" ? "Write" : (kind == "delete" ? "Delete" : "Edit")
                let diff = change["diff"] as? String ?? ""
                var call = ToolCall(name: name, title: name == "Write" ? "Create" : name, summary: path, input: diff,
                                    isError: failed, running: running)
                call.path = path
                (call.removed, call.added) = sides(of: diff, kind: kind)
                if status == "declined" { call.result = "Not allowed." }
                return EngineItem(id: "\(id)#\(index)", kind: .tool(call))
            }
        case "mcpToolCall":
            let name = "mcp__\(item["server"] as? String ?? "server")__\(item["tool"] as? String ?? "tool")"
            let title = ToolText.title(name)
            let arguments = item["arguments"] as? [String: Any] ?? [:]
            var call = ToolCall(name: name, title: title.text, summary: ToolText.summary(name: name, input: arguments),
                                input: arguments.isEmpty ? "" : ToolText.pretty(arguments), running: running, isMCP: true)
            if let problem = (item["error"] as? [String: Any])?["message"] as? String {
                call.result = problem
                call.isError = true
            } else if let result = item["result"] as? [String: Any] {
                call.result = String(ToolText.resultText(result["content"]).prefix(6000))
                call.pictures = ResultPictures.save(result["content"], id: id, into: pictures)
            }
            if failed { call.isError = true }
            return [EngineItem(id: id, kind: .tool(call))]
        case "dynamicToolCall":
            let name = item["tool"] as? String ?? "tool"
            let arguments = item["arguments"] as? [String: Any] ?? [:]
            var call = ToolCall(name: name, title: name, summary: ToolText.summary(name: name, input: arguments),
                                input: arguments.isEmpty ? "" : ToolText.pretty(arguments), running: running)
            call.isError = failed || item["success"] as? Bool == false
            return [EngineItem(id: id, kind: .tool(call))]
        case "webSearch":
            let action = item["action"] as? [String: Any] ?? [:]
            let query = item["query"] as? String ?? action["query"] as? String ?? action["url"] as? String ?? ""
            return [EngineItem(id: id, kind: .tool(ToolCall(name: "WebSearch", title: "Web search", summary: ToolText.oneLine(query),
                                                           input: query, running: running)))]
        case "imageGeneration":
            var picture = PictureRef(caption: (item["revisedPrompt"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
            picture.running = !finished && status != "completed" && status != "failed"
            if let saved = item["savedPath"] as? String, !saved.isEmpty {
                picture.path = saved
            } else if let encoded = item["result"] as? String, !encoded.isEmpty, let pictures,
                      let data = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters) {
                // Sent inside the message and saved nowhere: keep it in the box's own temp space.
                let name = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
                let file = pictures.appendingPathComponent((name.isEmpty ? UUID().uuidString : name) + ".png")
                try? FileManager.default.createDirectory(at: pictures, withIntermediateDirectories: true,
                                                         attributes: [.posixPermissions: 0o700])
                if !FileManager.default.fileExists(atPath: file.path) { try? data.write(to: file, options: .atomic) }
                picture.path = file.path
            }
            if let failure = item["failure"] as? [String: Any] {
                picture.problem = failure["type"] as? String == "usageLimitExceeded"
                    ? "This account has reached its image limit for now." : "The image couldn't be made."
            } else if failed {
                picture.problem = "The image couldn't be made."
            } else if finished, picture.path == nil {
                picture.problem = "The image was made, but Codex didn't save a copy on this Mac."
            }
            return [EngineItem(id: id, kind: .picture(picture))]
        case "imageView":
            var call = ToolCall(name: "Read", title: "View image", summary: item["path"] as? String ?? "", input: "", running: running)
            call.path = item["path"] as? String
            return [EngineItem(id: id, kind: .tool(call))]
        case "collabAgentToolCall":
            let prompt = item["prompt"] as? String ?? ""
            return [EngineItem(id: id, kind: .tool(ToolCall(name: "Agent", title: "Agent", summary: ToolText.oneLine(prompt),
                                                           input: prompt, running: running)))]
        case "contextCompaction":
            return finished ? [EngineItem(id: id, kind: .notice("Earlier messages were summarised to make room.", isError: false))] : []
        default:
            return []
        }
    }

    /// A reopened conversation, rebuilt from what the engine hands back.
    static func history(_ thread: [String: Any], pictures: URL? = nil) -> [EngineItem] {
        var out: [EngineItem] = []
        for turn in thread["turns"] as? [[String: Any]] ?? [] {
            for item in turn["items"] as? [[String: Any]] ?? [] {
                if item["type"] as? String == "userMessage" {
                    let text = text(of: item["content"] as? [[String: Any]] ?? []).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty { out.append(EngineItem(id: item["id"] as? String ?? UUID().uuidString, kind: .user(text))) }
                } else {
                    out += rows(item, finished: true, pictures: pictures)
                }
            }
            if turn["status"] as? String == "failed",
               let problem = (turn["error"] as? [String: Any])?["message"] as? String, !problem.isEmpty {
                out.append(EngineItem(id: "e-\(turn["id"] as? String ?? UUID().uuidString)", kind: .notice(problem, isError: true)))
            }
        }
        return out
    }

    /// The engine's list of past conversations, as the Recents list shows them.
    static func summaries(_ answer: [String: Any]?, box: BoxProfile, mode: EngineMode) -> [SessionSummary] {
        func resolved(_ path: String) -> String { URL(fileURLWithPath: path).resolvingSymlinksInPath().path }
        let chats = resolved(Paths.chatHome(box).path)
        var out: [SessionSummary] = []
        for thread in answer?["data"] as? [[String: Any]] ?? [] {
            guard let id = thread["id"] as? String, thread["ephemeral"] as? Bool != true,
                  thread["parentThreadId"] is NSNull || thread["parentThreadId"] == nil else { continue }
            let folder = thread["cwd"] as? String ?? ""
            let inChats = resolved(folder) == chats
            // Chat lists the box's chats; Code lists its sessions, whichever folder each works in.
            guard mode == .chat ? inChats : (!inChats && FileManager.default.fileExists(atPath: folder)) else { continue }
            let named = (thread["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let preview = (thread["preview"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let title = named.isEmpty ? preview : named
            guard !title.isEmpty else { continue }
            let stamp = ((thread["updatedAt"] ?? thread["createdAt"]) as? NSNumber)?.doubleValue ?? 0
            out.append(SessionSummary(id: id, title: ToolText.oneLine(title, limit: 70), date: Date(timeIntervalSince1970: stamp),
                                      file: URL(fileURLWithPath: thread["path"] as? String ?? folder), folder: folder))
        }
        return out.sorted { $0.date > $1.date }
    }

    /// The account's plan limits, most pressing window first.
    static func limits(_ snapshot: [String: Any]) -> [UsageLimit] {
        ["primary", "secondary"].compactMap { key -> UsageLimit? in
            guard let window = snapshot[key] as? [String: Any],
                  let used = (window["usedPercent"] as? NSNumber)?.doubleValue else { return nil }
            let minutes = (window["windowDurationMins"] as? NSNumber)?.intValue ?? 0
            let label: String
            switch minutes {
            case 300: label = "5-hour limit"
            case 10_080: label = "Weekly limit"
            case 1..<1_440: label = minutes % 60 == 0 ? "\(minutes / 60)-hour limit" : "\(minutes)-minute limit"
            case 1_440...: label = "\(minutes / 1_440)-day limit"
            default: label = key == "primary" ? "Current limit" : "Longer limit"
            }
            let resets = (window["resetsAt"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) }
            return UsageLimit(label: label, percent: min(100, max(0, used)), resets: resets)
        }
    }

    static func planName(_ raw: String?) -> String? {
        guard let raw, !raw.isEmpty, raw != "unknown" else { return nil }
        return raw.split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    static func serverStatus(_ raw: String?) -> String {
        switch raw {
        case "connected", "ready": return "connected"
        case "starting", "notStarted": return "pending"
        case "authenticationRequired": return "needs-auth"
        case "failed", "cancelled": return "failed"
        case "disabled": return "disabled"
        default: return "saved"
        }
    }

    /// True when the engine is saying the account's sign-in is missing or no longer accepted.
    static func saysSignedOut(_ error: [String: Any]) -> Bool {
        if error["codexErrorInfo"] as? String == "unauthorized" { return true }
        for case let detail as [String: Any] in (error["codexErrorInfo"] as? [String: Any] ?? [:]).values {
            if (detail["httpStatusCode"] as? NSNumber)?.intValue == 401 { return true }
        }
        return false
    }
}

// MARK: A Codex conversation

extension EngineSession {
    func codexStart() {
        guard let folder, let binary = EngineRuntime.binary(for: box) else {
            failure = "Codex isn't installed on this Mac yet."
            return
        }
        EngineRuntime.prepareFolders(box)
        generation += 1
        let mine = generation
        let engine = EngineProcess()
        engine.onMessage = { [weak self] message in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                self.codexHandle(message)
            }
        }
        engine.onExit = { [weak self] status, tail in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                self.exited(status: status, tail: tail)
            }
        }
        do {
            try engine.start(binary: binary, arguments: ["app-server"] + CodexRuntime.storeFlags,
                             environment: EngineRuntime.environment(for: box), directory: folder)
        } catch {
            failure = "Couldn't start Codex: \(error.localizedDescription)"
            return
        }
        let queued = codex.queued
        process = engine
        live = true
        failure = nil
        codex = CodexState()
        codex.queued = queued
        commands = [SlashCommand(name: "compact", detail: "Summarise the conversation so far to free up room", hint: "")]
        codexRequest("initialize", CodexRuntime.hello, as: "initialize")
    }

    @discardableResult
    func codexRequest(_ method: String, _ params: [String: Any]? = nil, as kind: String) -> Int {
        codex.requests += 1
        let id = codex.requests
        codex.waiting[id] = kind
        var message: [String: Any] = ["id": id, "method": method]
        if let params { message["params"] = params }
        process?.send(message)
        return id
    }

    /// Opens the conversation: the one being reopened, or a new one.
    private func codexOpenThread(fresh: Bool = false) {
        guard let folder else { return }
        var params: [String: Any] = ["cwd": folder.path, "approvalPolicy": CodexModes.approval(permissionMode),
                                     "sandbox": CodexModes.sandbox(permissionMode)]
        if let chosenModel { params["model"] = chosenModel }
        if mode == .chat { params["developerInstructions"] = Self.chatPrompt }
        if !fresh, let resumeID {
            params["threadId"] = resumeID
            codexRequest("thread/resume", params, as: "resume")
        } else {
            codexRequest("thread/start", params, as: "thread")
        }
    }

    func codexAskUsage() {
        guard process != nil, codex.ready else { return }
        codexRequest("account/rateLimits/read", as: "limits")
    }

    // MARK: Talking

    func codexSend(_ clean: String, _ attachments: [Attachment]) {
        if process == nil { start() }
        guard process != nil else { return }
        failure = nil
        if attachments.isEmpty, clean.lowercased() == "/compact" {
            if let thread = codex.threadID { codexRequest("thread/compact/start", ["threadId": thread], as: "compact") }
            return
        }
        var body = clean
        let paths = attachments.filter { !$0.isImage }.compactMap { placed($0) }
        if !paths.isEmpty {
            body += (body.isEmpty ? "" : "\n\n") + "Attached files:\n" + paths.map { "- \($0)" }.joined(separator: "\n")
        }
        var input: [[String: Any]] = []
        if !body.isEmpty { input.append(["type": "text", "text": body, "text_elements": [Any]()]) }
        for attachment in attachments {
            if let path = codexPicture(attachment) { input.append(["type": "localImage", "path": path]) }
        }
        guard !input.isEmpty else { return }
        if !attachments.isEmpty {
            items.append(EngineItem(id: nextID("a"), kind: .media(attachments.map {
                MediaRef(name: $0.name, thumbnail: $0.thumbnail)
            })))
        }
        if !clean.isEmpty { items.append(EngineItem(id: nextID("u"), kind: .user(clean))) }
        busy = true
        if turnStarted == nil { turnStarted = Date() }
        lastTurnSeconds = nil
        codex.queued.append(input)
        codexFlush()
    }

    /// Sends what is waiting, once the conversation is open.
    private func codexFlush() {
        guard let thread = codex.threadID, !codex.queued.isEmpty else { return }
        for input in codex.queued {
            if let turn = codex.turnID {
                // Codex is mid-answer: the message joins the turn that is running.
                codexRequest("turn/steer", ["threadId": thread, "input": input, "expectedTurnId": turn], as: "steer")
                continue
            }
            var params: [String: Any] = ["threadId": thread, "input": input,
                                         "approvalPolicy": CodexModes.approval(permissionMode),
                                         "sandboxPolicy": CodexModes.policy(permissionMode)]
            if let chosenModel { params["model"] = chosenModel }
            if let chosenEffort { params["effort"] = chosenEffort }
            codexRequest("turn/start", params, as: "turn")
        }
        codex.queued.removeAll()
    }

    /// Pictures are handed to Codex as files in the box's own temp folder.
    private func codexPicture(_ attachment: Attachment) -> String? {
        guard let data = attachment.imageData else { return nil }
        let folder = Paths.temp(box).appendingPathComponent("pictures", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = folder.appendingPathComponent(UUID().uuidString + (attachment.mediaType == "image/jpeg" ? ".jpg" : ".png"))
        do { try data.write(to: file, options: .atomic) } catch { return nil }
        return file.path
    }

    func codexInterrupt() {
        guard let thread = codex.threadID, let turn = codex.turnID else { return }
        codexRequest("turn/interrupt", ["threadId": thread, "turnId": turn], as: "interrupt")
    }

    func codexChose(model value: String) {
        model = value
        // Keep the effort only if the new model offers it.
        let offered = models.first { $0.value == value }?.efforts ?? []
        if let effort, !offered.isEmpty, !offered.contains(effort) {
            chosenEffort = nil
            self.effort = nil
        }
        codexSettleEffort()
    }

    /// With no effort picked, Codex uses the model's own: show that one.
    private func codexSettleEffort() {
        guard effort == nil, let current = models.first(where: { isCurrent($0) }) else { return }
        effort = current.standardEffort
    }

    func codexSuggestFiles(_ query: String, done: @escaping ([String]) -> Void) {
        guard process != nil, codex.ready, let folder, !query.isEmpty else { done([]); return }
        let id = codexRequest("fuzzyFileSearch", ["query": query, "roots": [folder.path], "cancellationToken": "gbox-files"], as: "files")
        codex.fileWaiters[id] = done
    }

    func codexLoadRecents() {
        var params: [String: Any] = ["limit": 80, "sortKey": "updated_at"]
        if mode == .chat { params["cwd"] = Paths.chatHome(box).path }
        if process != nil {
            // The running engine answers; before it is ready the question waits for it.
            if codex.ready { codexRequest("thread/list", params, as: "recents") } else { codex.wantsRecents = true }
            return
        }
        let box = box, mode = mode
        DispatchQueue.global(qos: .utility).async {
            guard CodexRuntime.binary() != nil,
                  FileManager.default.fileExists(atPath: Paths.codexHome(box).appendingPathComponent("sessions").path) else { return }
            let found = CodexItems.summaries(CodexRuntime.ask(box, "thread/list", params), box: box, mode: mode)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.recents != found else { return }
                self.recents = found
            }
        }
    }

    // MARK: Prompts

    func codexAnswer(_ ask: PermissionAsk, allow: Bool, always: Bool, answers: [String: String]?) {
        asks.removeAll { $0.id == ask.id }
        guard let open = codex.asks.removeValue(forKey: ask.id) else { return }
        let result: [String: Any]
        switch open.method {
        case "item/tool/requestUserInput":
            var out: [String: Any] = [:]
            if allow, let answers {
                for question in ask.questions {
                    guard let key = question.key, let picked = answers[question.text], !picked.isEmpty else { continue }
                    out[key] = ["answers": [picked]]
                }
            }
            result = ["answers": out]
        case "item/permissions/requestApproval":
            var granted: [String: Any] = [:]
            if allow, let wanted = open.params["permissions"] as? [String: Any] {
                for (key, value) in wanted where !(value is NSNull) { granted[key] = value }
            }
            result = ["permissions": granted, "scope": always ? "session" : "turn"]
        case "mcpServer/elicitation/request":
            if allow, let link = (open.params["url"] as? String).flatMap(URL.init(string:)), link.scheme == "https" {
                NSWorkspace.shared.open(link)
            }
            result = ["action": allow ? "accept" : "decline", "content": NSNull(), "_meta": NSNull()]
        default:
            result = ["decision": allow ? (always ? "acceptForSession" : "accept") : "decline"]
        }
        process?.send(["id": open.id, "result": result])
    }

    /// The engine asking something that needs an answer before it can go on.
    private func codexAsked(id: Any, method: String, params: [String: Any]) {
        func refuse() {
            process?.send(["id": id, "error": ["code": -32601, "message": "Not supported by GBox"]])
        }
        if let thread = params["threadId"] as? String, let mine = codex.threadID, thread != mine, method != "mcpServer/elicitation/request" {
            refuse()
            return
        }
        let key = nextID("ask")
        let reason = (params["reason"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var ask: PermissionAsk?
        switch method {
        case "item/commandExecution/requestApproval":
            let command = params["command"] as? String ?? ""
            let network = (params["networkApprovalContext"] as? [String: Any])?["host"] as? String
            let detail = [command, network.map { "Network access to \($0)" } ?? "", reason].filter { !$0.isEmpty }.joined(separator: "\n\n")
            ask = PermissionAsk(id: key, toolName: "Bash", title: "Shell", detail: detail, input: [:], suggestions: ["session"],
                                questions: [], headline: command.isEmpty ? "Codex asks to go ahead" : "Codex wants to run a command")
        case "item/fileChange/requestApproval":
            let item = params["itemId"] as? String ?? ""
            var edits: [ToolCall] = []
            for row in items where row.id.hasPrefix(item + "#") {
                if case .tool(let call) = row.kind { edits.append(call) }
            }
            var input: [String: Any] = [:]
            if edits.count == 1, let only = edits.first {
                input = ["file_path": only.path ?? "", "old_string": only.removed ?? "", "new_string": only.added ?? ""]
            }
            let detail = (edits.compactMap(\.path) + [reason]).filter { !$0.isEmpty }.joined(separator: "\n")
            ask = PermissionAsk(id: key, toolName: "Edit", title: "Edit", detail: detail, input: input, suggestions: ["session"],
                                questions: [], headline: edits.count > 1 ? "Codex wants to change \(edits.count) files" : "Codex wants to change a file")
        case "item/permissions/requestApproval":
            let wanted = (params["permissions"] as? [String: Any] ?? [:]).filter { !($0.value is NSNull) }
            let detail = [reason, wanted.isEmpty ? "" : ToolText.pretty(wanted)].filter { !$0.isEmpty }.joined(separator: "\n\n")
            ask = PermissionAsk(id: key, toolName: "Permissions", title: "more access", detail: detail, input: [:],
                                suggestions: ["session"], questions: [], headline: "Codex asks for more access")
        case "item/tool/requestUserInput":
            let questions = (params["questions"] as? [[String: Any]] ?? []).enumerated().map { index, entry in
                PermissionAsk.Question(id: index, text: entry["question"] as? String ?? "", header: entry["header"] as? String ?? "",
                                       options: (entry["options"] as? [[String: Any]] ?? []).map {
                                           (label: $0["label"] as? String ?? "", detail: $0["description"] as? String ?? "")
                                       }, multi: false, key: entry["id"] as? String)
            }
            guard !questions.isEmpty else { refuse(); return }
            ask = PermissionAsk(id: key, toolName: "AskUserQuestion", title: "a question", detail: "", input: [:], suggestions: [],
                                questions: questions)
        case "mcpServer/elicitation/request":
            let server = (params["serverName"] as? String ?? "An MCP server").replacingOccurrences(of: "_", with: " ")
            guard params["mode"] as? String == "url", let link = params["url"] as? String else {
                // A form from an MCP server: GBox can't show those yet, so it is turned down rather than left hanging.
                process?.send(["id": id, "result": ["action": "decline", "content": NSNull(), "_meta": NSNull()]])
                items.append(EngineItem(id: nextID("n"), kind: .notice("\(server) asked for details GBox can't collect yet, so the request was declined.", isError: false)))
                return
            }
            let detail = [params["message"] as? String ?? "", link].filter { !$0.isEmpty }.joined(separator: "\n\n")
            ask = PermissionAsk(id: key, toolName: "Link", title: "a page", detail: detail, input: [:], suggestions: [],
                                questions: [], headline: "\(server) wants to open a page in your browser")
        default:
            refuse()
            return
        }
        if let ask {
            codex.asks[key] = (id, method, params)
            asks.append(ask)
        }
    }

    // MARK: Messages from the engine

    func codexHandle(_ message: [String: Any]) {
        if let method = message["method"] as? String {
            let params = message["params"] as? [String: Any] ?? [:]
            if let id = message["id"], !(id is NSNull) {
                codexAsked(id: id, method: method, params: params)
            } else {
                codexNotified(method, params)
            }
        } else if let id = (message["id"] as? NSNumber)?.intValue, let kind = codex.waiting.removeValue(forKey: id) {
            if let result = message["result"] as? [String: Any] {
                codexAnswered(kind, id: id, result)
            } else {
                codexRefused(kind, id: id, (message["error"] as? [String: Any])?["message"] as? String ?? "")
            }
        }
    }

    private func codexAnswered(_ kind: String, id: Int, _ result: [String: Any]) {
        switch kind {
        case "initialize":
            process?.send(["method": "initialized"])
            codex.ready = true
            codexRequest("model/list", [:], as: "models")
            codexRequest("account/read", ["refreshToken": false], as: "account")
            codexOpenThread()
            codexAskUsage()
            if codex.wantsRecents {
                codex.wantsRecents = false
                codexLoadRecents()
            }
        case "thread", "resume":
            let thread = result["thread"] as? [String: Any] ?? [:]
            codex.threadID = thread["id"] as? String
            sessionID = codex.threadID
            model = chosenModel ?? result["model"] as? String ?? model
            effort = chosenEffort ?? result["reasoningEffort"] as? String ?? effort
            codexSettleEffort()
            if kind == "resume", items.isEmpty { items = CodexItems.history(thread, pictures: codexPictures) }
            codexRequest("mcpServerStatus/list", [:], as: "mcp")
            codexFlush()
        case "models":
            let parsed = (result["data"] as? [[String: Any]] ?? []).compactMap { entry -> ModelChoice? in
                guard entry["hidden"] as? Bool != true, let value = (entry["model"] ?? entry["id"]) as? String else { return nil }
                let efforts = (entry["supportedReasoningEfforts"] as? [[String: Any]] ?? []).compactMap { $0["reasoningEffort"] as? String }
                return ModelChoice(value: value, name: entry["displayName"] as? String ?? value,
                                   detail: entry["description"] as? String ?? "", efforts: efforts,
                                   standardEffort: entry["defaultReasoningEffort"] as? String)
            }
            if !parsed.isEmpty { models = parsed }
            if model == nil {
                let standard = (result["data"] as? [[String: Any]] ?? []).first { $0["isDefault"] as? Bool == true }
                model = (standard?["model"] ?? standard?["id"]) as? String
            }
            codexSettleEffort()
        case "account":
            if let account = result["account"] as? [String: Any] {
                plan = CodexItems.planName(account["planType"] as? String) ?? plan
            } else if result["requiresOpenaiAuth"] as? Bool == true {
                onSignedOut?()
            }
        case "limits":
            let snapshot = result["rateLimits"] as? [String: Any] ?? [:]
            let parsed = CodexItems.limits(snapshot)
            if parsed != limits { limits = parsed }
            plan = CodexItems.planName(snapshot["planType"] as? String) ?? plan
        case "mcp":
            let parsed = (result["data"] as? [[String: Any]] ?? []).compactMap { entry -> MCPServer? in
                guard let name = entry["name"] as? String else { return nil }
                var status = CodexItems.serverStatus(entry["runtimeStatus"] as? String)
                // A status this conversation has already heard about is newer than the list.
                if status == "saved", let known = servers.first(where: { $0.name == name }) { status = known.status }
                return MCPServer(name: name, status: status)
            }
            if parsed != servers { servers = parsed }
        case "recents":
            let found = CodexItems.summaries(result, box: box, mode: mode)
            if found != recents { recents = found }
        case "files":
            let folder = folder?.path ?? ""
            let found = (result["files"] as? [[String: Any]] ?? []).compactMap { entry -> String? in
                guard let path = entry["path"] as? String else { return nil }
                return path.hasPrefix(folder + "/") ? String(path.dropFirst(folder.count + 1)) : path
            }
            codex.fileWaiters.removeValue(forKey: id)?(Array(found.prefix(12)))
        case "turn":
            if let turn = (result["turn"] as? [String: Any])?["id"] as? String { codex.turnID = turn }
        default:
            break
        }
    }

    private func codexRefused(_ kind: String, id: Int, _ problem: String) {
        switch kind {
        case "initialize":
            failure = problem.isEmpty ? "Codex didn't start properly." : problem
        case "resume":
            // The conversation couldn't be picked up again: carry on in a new one.
            resumeID = nil
            hasTurns = false
            if !items.isEmpty || resumedTitle != nil {
                items.append(EngineItem(id: nextID("n"), kind: .notice("This conversation couldn't be reopened, so what you send next starts a new one.", isError: false)))
            }
            resumedTitle = nil
            codexOpenThread(fresh: true)
        case "thread":
            failure = problem.isEmpty ? "Codex couldn't start a conversation." : problem
            busy = false
            turnStarted = nil
            codex.queued.removeAll()
        case "turn", "steer", "compact":
            if codex.turnID == nil {
                busy = false
                turnStarted = nil
            }
            if !problem.isEmpty { items.append(EngineItem(id: nextID("n"), kind: .notice(problem, isError: true))) }
        case "files":
            codex.fileWaiters.removeValue(forKey: id)?([])
        default:
            break   // limits are refused while signed out, and that is fine
        }
    }

    /// Where a picture goes when Codex sends it without saving it: this box's own temp space.
    private var codexPictures: URL { Paths.temp(box).appendingPathComponent("pictures") }

    private func codexUpsert(_ rows: [EngineItem]) {
        for row in rows {
            if let at = items.lastIndex(where: { $0.id == row.id }) {
                items[at].kind = row.kind
            } else {
                items.append(row)
            }
        }
    }

    private func codexNotified(_ method: String, _ params: [String: Any]) {
        // Agents Codex starts run as conversations of their own; only this one is shown.
        if let thread = params["threadId"] as? String, let mine = codex.threadID, thread != mine { return }
        switch method {
        case "turn/started":
            codex.turnID = (params["turn"] as? [String: Any])?["id"] as? String ?? codex.turnID
            busy = true
            if turnStarted == nil { turnStarted = Date() }
        case "item/started", "item/completed":
            guard let item = params["item"] as? [String: Any], let id = item["id"] as? String else { return }
            let finished = method == "item/completed"
            let type = item["type"] as? String
            if type == "userMessage" { return }   // already on screen, from when it was sent
            let rows = CodexItems.rows(item, finished: finished, pictures: codexPictures)
            if finished, rows.isEmpty {
                items.removeAll { $0.id == id }   // a thought that came to nothing
                return
            }
            if finished, type == "commandExecution", let at = items.lastIndex(where: { $0.id == id }),
               case .tool(let shown) = items[at].kind, case .tool(var call)? = rows.first?.kind {
                // Keep the output that streamed in if the finished item carries none.
                if call.result == nil { call.result = shown.result }
                items[at].kind = .tool(call)
                return
            }
            codexUpsert(rows)
        case "item/agentMessage/delta", "item/plan/delta":
            guard let id = params["itemId"] as? String, let delta = params["delta"] as? String else { return }
            if let at = items.lastIndex(where: { $0.id == id }), case .assistant(let text) = items[at].kind {
                items[at].kind = .assistant(text + delta)
            } else {
                items.append(EngineItem(id: id, kind: .assistant(delta)))
            }
        case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
            guard let id = params["itemId"] as? String, let delta = params["delta"] as? String else { return }
            if let at = items.lastIndex(where: { $0.id == id }), case .thinking(let text) = items[at].kind {
                items[at].kind = .thinking(text + delta)
            } else {
                items.append(EngineItem(id: id, kind: .thinking(delta)))
            }
        case "item/reasoning/summaryPartAdded":
            guard let id = params["itemId"] as? String, let at = items.lastIndex(where: { $0.id == id }),
                  case .thinking(let text) = items[at].kind, !text.isEmpty else { return }
            items[at].kind = .thinking(text + "\n\n")
        case "item/commandExecution/outputDelta":
            guard let id = params["itemId"] as? String, let delta = params["delta"] as? String,
                  let at = items.lastIndex(where: { $0.id == id }), case .tool(var call) = items[at].kind else { return }
            call.result = String(((call.result ?? "") + delta).suffix(6000))
            items[at].kind = .tool(call)
        case "turn/plan/updated":
            let plan = params["plan"] as? [[String: Any]] ?? []
            steps = plan.enumerated().map { index, entry in
                let text = entry["step"] as? String ?? ""
                let status = entry["status"] as? String ?? "pending"
                return TaskStep(id: "\(index + 1)", text: text, doing: text, status: status == "inProgress" ? "in_progress" : status)
            }
        case "thread/tokenUsage/updated":
            let usage = params["tokenUsage"] as? [String: Any] ?? [:]
            if let used = ((usage["last"] as? [String: Any])?["totalTokens"] as? NSNumber)?.doubleValue,
               let room = (usage["modelContextWindow"] as? NSNumber)?.doubleValue, room > 0 {
                contextUsed = min(1, used / room)
            }
        case "account/rateLimits/updated":
            let snapshot = params["rateLimits"] as? [String: Any] ?? [:]
            let parsed = CodexItems.limits(snapshot)
            if !parsed.isEmpty, parsed != limits { limits = parsed }
            plan = CodexItems.planName(snapshot["planType"] as? String) ?? plan
        case "mcpServer/startupStatus/updated":
            guard let name = params["name"] as? String else { return }
            let status = CodexItems.serverStatus(params["status"] as? String)
            if let at = servers.firstIndex(where: { $0.name == name }) {
                if servers[at].status != status { servers[at].status = status }
            } else {
                servers.append(MCPServer(name: name, status: status))
            }
        case "serverRequest/resolved":
            // The engine no longer needs an answer (the turn was stopped, say).
            let resolved = "\(params["requestId"] ?? "")"
            for (key, open) in codex.asks where "\(open.id)" == resolved {
                codex.asks[key] = nil
                asks.removeAll { $0.id == key }
            }
        case "thread/compacted":
            items.append(EngineItem(id: nextID("n"), kind: .notice("Earlier messages were summarised to make room.", isError: false)))
        case "error":
            let error = params["error"] as? [String: Any] ?? [:]
            if CodexItems.saysSignedOut(error) {
                // No use retrying without a sign-in: stop, and show the sign-in screen.
                guard !codex.toldSignedOut else { return }
                codex.toldSignedOut = true
                codexInterrupt()
                onSignedOut?()
            }
        case "turn/completed":
            let turn = params["turn"] as? [String: Any] ?? [:]
            codex.turnID = nil
            busy = false
            if let turnStarted { lastTurnSeconds = max(1, Int(Date().timeIntervalSince(turnStarted).rounded())) }
            turnStarted = nil
            finishRunningTools()
            asks.removeAll()
            codex.asks.removeAll()
            hasTurns = true
            if turn["status"] as? String == "failed", !codex.toldSignedOut,
               let problem = (turn["error"] as? [String: Any])?["message"] as? String, !problem.isEmpty,
               !items.contains(where: { $0.kind == .notice(problem, isError: true) }) {
                items.append(EngineItem(id: nextID("n"), kind: .notice(problem, isError: true)))
            }
            codex.toldSignedOut = false
            codexFlush()
            codexAskUsage()
            codexRequest("mcpServerStatus/list", [:], as: "mcp")
            loadRecents()
        default:
            break
        }
    }
}

// MARK: Signing a Codex box in

extension EngineAuth {
    /// Starts Codex's own ChatGPT sign-in. Its page is handed to `show` (the box's own web view),
    /// and the engine waits on this Mac for the page to hand the sign-in back.
    func codexSignIn(show: @escaping (URL) -> Void, done: @escaping (Bool) -> Void) {
        guard let binary = CodexRuntime.binary() else { return }
        let engine = EngineProcess()
        func finish(_ ok: Bool, _ problem: String?) {
            guard codexLogin === engine else { return }
            codexLogin = nil
            codexLoginID = nil
            signInURL = nil
            engine.stop()
            if !ok { signInProblem = problem.flatMap { $0.isEmpty ? nil : ToolText.oneLine($0, limit: 220) } }
            state = .checking
            refresh()
            done(ok)
        }
        engine.onMessage = { [weak self] message in
            MainActor.assumeIsolated {
                guard let self, self.codexLogin === engine else { return }
                let id = (message["id"] as? NSNumber)?.intValue
                if message["method"] as? String == "account/login/completed" {
                    let params = message["params"] as? [String: Any] ?? [:]
                    if let theirs = params["loginId"] as? String, let mine = self.codexLoginID, theirs != mine { return }
                    finish(params["success"] as? Bool == true, params["error"] as? String)
                } else if message["method"] == nil, id == 1 {
                    engine.send(["method": "initialized"])
                    engine.send(["id": 2, "method": "account/login/start", "params": ["type": "chatgpt"]])
                } else if message["method"] == nil, id == 2 {
                    guard let result = message["result"] as? [String: Any], let text = result["authUrl"] as? String,
                          let url = URL(string: text), Self.isSignInPage(url, suite: .codex) else {
                        let problem = (message["error"] as? [String: Any])?["message"] as? String
                        finish(false, problem ?? "Codex didn't offer a sign-in page.")
                        return
                    }
                    self.codexLoginID = result["loginId"] as? String
                    self.signInURL = url
                    show(url)
                }
            }
        }
        engine.onExit = { _, tail in
            MainActor.assumeIsolated {
                finish(false, tail.split(whereSeparator: \.isNewline).last.map(String.init))
            }
        }
        do {
            try engine.start(binary: binary, arguments: ["app-server"] + CodexRuntime.storeFlags,
                             environment: EngineRuntime.environment(for: box), directory: Paths.chatHome(box))
        } catch {
            signInProblem = "Couldn't start Codex: \(error.localizedDescription)"
            done(false)
            return
        }
        codexLogin = engine
        state = .signingIn
        engine.send(["id": 1, "method": "initialize", "params": CodexRuntime.hello])
    }

    func codexCancelSignIn() {
        guard let engine = codexLogin else { return }
        if let codexLoginID { engine.send(["id": 3, "method": "account/login/cancel", "params": ["loginId": codexLoginID]]) }
        codexLogin = nil
        codexLoginID = nil
        signInURL = nil
        // Give the engine a moment to close its sign-in listener before it is stopped.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { engine.stop() }
        state = .signedOut
    }
}
