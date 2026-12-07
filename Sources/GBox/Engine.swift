import AppKit
import Foundation

/// The two built-in ways to talk to Claude. Both run on the box's own Claude Code
/// engine, so the box's MCP servers, settings and sign-in apply to each.
enum EngineMode: String, CaseIterable {
    case chat
    case code
}

struct ToolCall: Equatable {
    var name: String
    var title: String
    var summary: String
    var input: String
    var result: String?
    var isError = false
    var running = true
    var isMCP = false
    /// For file edits: the file and the text going out and coming in, to show as a diff.
    var path: String?
    var removed: String?
    var added: String?
    /// Pictures that came back in the result (a screenshot, say), as files in the box's temp space.
    var pictures: [String] = []
}

struct EngineItem: Identifiable, Equatable {
    enum Kind: Equatable {
        case user(String)
        case assistant(String)
        case thinking(String)
        case tool(ToolCall)
        case notice(String, isError: Bool)
        /// What was attached to the message that follows.
        case media([MediaRef])
        /// A picture the engine made, shown in the conversation.
        case picture(PictureRef)
    }
    let id: String
    var kind: Kind
}

/// A picture the engine made. The file stays where the engine saved it, inside the box.
struct PictureRef: Equatable {
    var path: String?
    /// What the engine says it drew.
    var caption = ""
    var running = false
    var problem: String?
}

/// How an attachment shows in the conversation after it is sent.
struct MediaRef: Equatable, Identifiable {
    var id = UUID()
    var name: String
    var thumbnail: Data?
}

/// A command the engine understands when a message starts with "/".
struct SlashCommand: Identifiable, Equatable {
    var name: String
    var detail: String
    var hint: String
    var id: String { name }
}

/// An image or file waiting in the message box.
struct Attachment: Identifiable, Equatable {
    let id = UUID()
    var name: String
    var url: URL?
    /// For pictures: the bytes that are sent to Claude, and their type.
    var imageData: Data?
    var mediaType: String?
    var thumbnail: Data?

    var isImage: Bool { imageData != nil }

    static let imageTypes: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"]

    /// A file from disk: pictures are sent as pictures, anything else as a file Claude can open.
    static func file(_ url: URL) -> Attachment {
        if imageTypes.contains(url.pathExtension.lowercased()), let image = NSImage(contentsOf: url),
           let made = picture(image, name: url.lastPathComponent) {
            return made
        }
        return Attachment(name: url.lastPathComponent, url: url)
    }

    /// A picture, scaled down if it is larger than Claude can use.
    static func picture(_ image: NSImage, name: String) -> Attachment? {
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let sent = render(source, longest: 1568), let small = render(source, longest: 220) else { return nil }
        var data = NSBitmapImageRep(cgImage: sent).representation(using: .png, properties: [:])
        var type = "image/png"
        if (data?.count ?? 0) > 1_500_000 {
            data = NSBitmapImageRep(cgImage: sent).representation(using: .jpeg, properties: [.compressionFactor: 0.85])
            type = "image/jpeg"
        }
        guard let data else { return nil }
        let thumbnail = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: 0.8])
        return Attachment(name: name, url: nil, imageData: data, mediaType: type, thumbnail: thumbnail)
    }

    private static func render(_ image: CGImage, longest: CGFloat) -> CGImage? {
        let scale = min(1, longest / CGFloat(max(image.width, image.height)))
        let width = max(1, Int(CGFloat(image.width) * scale)), height = max(1, Int(CGFloat(image.height) * scale))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage()
    }
}

/// One step of the task list Claude keeps while it works.
struct TaskStep: Identifiable, Equatable {
    var id: String
    var text: String
    var doing: String
    var status: String   // pending, in_progress, completed
}

/// One of the account's plan limits, as the engine reports it.
struct UsageLimit: Identifiable, Equatable {
    var label: String
    var percent: Double
    var resets: Date?
    var id: String { label }

    var resetText: String {
        guard let resets else { return "" }
        let formatter = DateFormatter()
        formatter.dateFormat = Calendar.current.isDateInToday(resets) ? "'Resets at' h:mm a" : "'Resets' EEE h:mm a"
        return formatter.string(from: resets)
    }

    /// Reads the engine's `rate_limits` answer into rows, most pressing window first.
    static func parse(_ limits: [String: Any]) -> [UsageLimit] {
        let iso = ISO8601DateFormatter()
        let isoFraction = ISO8601DateFormatter()
        isoFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func row(_ label: String, _ value: Any?) -> UsageLimit? {
            guard let entry = value as? [String: Any],
                  let used = ((entry["utilization_precise"] ?? entry["utilization"]) as? NSNumber
                              ?? entry["utilization"] as? NSNumber)?.doubleValue else { return nil }
            let date = (entry["resets_at"] as? String).flatMap { iso.date(from: $0) ?? isoFraction.date(from: $0) }
            return UsageLimit(label: label, percent: min(100, max(0, used)), resets: date)
        }
        var out = [row("5-hour limit", limits["five_hour"]), row("Weekly · all models", limits["seven_day"])].compactMap { $0 }
        if let scoped = limits["model_scoped"] as? [[String: Any]] {
            out += scoped.compactMap { row("Weekly · \($0["display_name"] as? String ?? "model")", $0) }
        } else {
            out += [row("Weekly · Opus", limits["seven_day_opus"]), row("Weekly · Sonnet", limits["seven_day_sonnet"])].compactMap { $0 }
        }
        return out
    }
}

/// Claude asking before it uses a tool, or asking you a question.
struct PermissionAsk: Identifiable {
    struct Question: Identifiable {
        let id: Int
        let text: String
        let header: String
        let options: [(label: String, detail: String)]
        let multi: Bool
        /// The question's own name in the engine's protocol, when it has one.
        var key: String? = nil
    }
    let id: String
    let toolName: String
    let title: String
    let detail: String
    let input: [String: Any]
    let suggestions: [Any]
    let questions: [Question]
    /// The line the prompt opens with, when "wants to use <tool>" doesn't say it.
    var headline: String? = nil
}

struct MCPServer: Identifiable, Equatable {
    var name: String
    var status: String
    var id: String { name }
}

struct ModelChoice: Identifiable, Equatable {
    var value: String
    var name: String
    var resolved: String?
    var detail = ""
    var efforts: [String] = []
    /// The effort the model uses when none is picked.
    var standardEffort: String?
    var id: String { value }
}

struct SessionSummary: Identifiable, Equatable {
    var id: String
    var title: String
    var date: Date
    var file: URL
    /// The folder the session works in.
    var folder: String?
    /// Copied in from the regular Claude app.
    var imported = false
}

// MARK: Wording for tools

enum ToolText {
    static func title(_ name: String) -> (text: String, isMCP: Bool) {
        guard name.hasPrefix("mcp__") else { return (name, false) }
        let parts = name.dropFirst(5).components(separatedBy: "__")
        let server = (parts.first ?? "").replacingOccurrences(of: "_", with: " ")
        let tool = parts.dropFirst().joined(separator: " ")
        return (tool.isEmpty ? server : "\(server) · \(tool)", true)
    }

    static func summary(name: String, input: [String: Any]) -> String {
        for key in ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill"] {
            if let value = input[key] as? String, !value.isEmpty { return oneLine(value) }
        }
        if input.isEmpty { return "" }
        return oneLine(pretty(input, compact: true))
    }

    static let taskTools: Set<String> = ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]

    /// Applies one of Claude's task-list tool calls to the checklist.
    static func steps(_ current: [TaskStep], tool: String, input: [String: Any]) -> [TaskStep] {
        var steps = current
        switch tool {
        case "TodoWrite":
            guard let list = input["todos"] as? [[String: Any]] else { return steps }
            steps = list.enumerated().map { index, entry in
                let text = entry["content"] as? String ?? ""
                return TaskStep(id: "\(index + 1)", text: text, doing: entry["activeForm"] as? String ?? text,
                                status: entry["status"] as? String ?? "pending")
            }
        case "TaskCreate":
            let text = input["subject"] as? String ?? input["description"] as? String ?? ""
            guard !text.isEmpty else { return steps }
            let next = (steps.compactMap { Int($0.id) }.max() ?? 0) + 1
            steps.append(TaskStep(id: "\(next)", text: text, doing: input["activeForm"] as? String ?? text, status: "pending"))
        case "TaskUpdate":
            let id = (input["taskId"] as? String) ?? (input["taskId"] as? NSNumber)?.stringValue ?? ""
            guard let at = steps.firstIndex(where: { $0.id == id }) else { return steps }
            if let status = input["status"] as? String {
                if status == "deleted" { steps.remove(at: at); return steps }
                steps[at].status = status
            }
            if let text = input["subject"] as? String, !text.isEmpty { steps[at].text = text }
            if let doing = input["activeForm"] as? String, !doing.isEmpty { steps[at].doing = doing }
        default:
            break
        }
        return steps
    }

    /// For a file edit: the file, what is taken out and what goes in.
    static func edit(name: String, input: [String: Any]) -> (path: String?, removed: String?, added: String?) {
        let path = input["file_path"] as? String ?? input["notebook_path"] as? String
        switch name {
        case "Edit":
            return (path, input["old_string"] as? String, input["new_string"] as? String)
        case "MultiEdit":
            let edits = input["edits"] as? [[String: Any]] ?? []
            return (path, edits.compactMap { $0["old_string"] as? String }.joined(separator: "\n⋯\n"),
                    edits.compactMap { $0["new_string"] as? String }.joined(separator: "\n⋯\n"))
        case "Write":
            return (path, nil, input["content"] as? String)
        case "NotebookEdit":
            return (path, nil, input["new_source"] as? String)
        default:
            return (path, nil, nil)
        }
    }

    /// A model id as people say it: "claude-opus-5-5-20261001" becomes "Opus 5.5".
    static func modelName(_ id: String) -> String {
        var words: [String] = []
        var numbers: [String] = []
        for part in id.replacingOccurrences(of: "claude-", with: "").split(separator: "-") {
            if part.allSatisfy(\.isNumber) {
                if part.count < 6 { numbers.append(String(part)) }   // a longer run is a release date
            } else {
                words.append(part.prefix(1).uppercased() + part.dropFirst())
            }
        }
        return (words + (numbers.isEmpty ? [] : [numbers.joined(separator: ".")])).joined(separator: " ")
    }

    static func oneLine(_ text: String, limit: Int = 160) -> String {
        let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ")
        return flat.count > limit ? String(flat.prefix(limit)) + "…" : flat
    }

    static func pretty(_ object: Any, compact: Bool = false) -> String {
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(
                withJSONObject: object, options: compact ? [.sortedKeys] : [.prettyPrinted, .sortedKeys]),
              let text = String(data: data, encoding: .utf8) else { return "\(object)" }
        return text.replacingOccurrences(of: "\\/", with: "/")
    }

    /// A tool result's content, which arrives as text or as a list of blocks.
    static func resultText(_ content: Any?) -> String {
        if let text = content as? String { return text }
        if let blocks = content as? [[String: Any]] {
            return blocks.map { block -> String in
                if let text = block["text"] as? String { return text }
                if let type = block["type"] as? String { return "[\(type)]" }
                return ""
            }.joined(separator: "\n")
        }
        return ""
    }
}

// MARK: Where the engine lives and how it is started

enum EngineRuntime {
    /// Never handed down to a box's engine: credentials and settings from whatever launched GBox.
    private static let dropped: Set<String> = ["CLAUDECODE", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"]
    /// Whole families of settings that carry an account or a profile: Claude's, Codex's and GBox's own.
    private static let droppedPrefixes = ["ANTHROPIC_", "CLAUDE_CODE_", "OPENAI_", "CODEX_", "GBOX_"]

    /// The engine behind a box's Chat and Code: Claude Code, or Codex.
    static func binary(for box: BoxProfile) -> URL? {
        box.kind == .codex ? CodexRuntime.binary() : claudeBinary(for: box)
    }

    private static func claudeBinary(for box: BoxProfile) -> URL? {
        let fm = FileManager.default
        if let forced = ProcessInfo.processInfo.environment["GBOX_CLAUDE_BIN"], fm.isExecutableFile(atPath: forced) {
            return URL(fileURLWithPath: forced)
        }
        let fixed = [Paths.home.appendingPathComponent(".local/bin/claude").path,
                     "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]
        if let hit = fixed.first(where: { fm.isExecutableFile(atPath: $0) }) { return URL(fileURLWithPath: hit) }
        // Otherwise the engine the Claude desktop app downloads: this box's copy first.
        for root in [Paths.data(box).appendingPathComponent("claude-code"),
                     Paths.defaultClaudeData.appendingPathComponent("claude-code")] {
            var found: [(URL, Date)] = []
            for version in (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
                for build in (try? fm.contentsOfDirectory(at: version, includingPropertiesForKeys: nil)) ?? [] {
                    let candidate = build.appendingPathComponent("claude.app/Contents/MacOS/claude")
                    guard fm.isExecutableFile(atPath: candidate.path) else { continue }
                    let date = (try? candidate.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
                    found.append((candidate, date ?? .distantPast))
                }
            }
            if let newest = found.max(by: { $0.1 < $1.1 }) { return newest.0 }
        }
        return nil
    }

    /// The engine's environment: this box's folders only, and no inherited Claude, Codex or API settings.
    static func environment(for box: BoxProfile) -> [String: String] {
        var env = ProcessInfo.processInfo.environment.filter { key, _ in
            !dropped.contains(key) && !droppedPrefixes.contains { key.hasPrefix($0) }
        }
        // Both homes point into the box, whichever suite it runs, so a tool the engine
        // starts (a `claude` or `codex` run from a command, say) can't land in your regular profile.
        env["CLAUDE_CONFIG_DIR"] = Paths.claudeConfig(box).path
        env["CODEX_HOME"] = Paths.codexHome(box).path
        env["TMPDIR"] = Paths.temp(box).path + "/"
        env["CLAUDE_CODE_TMPDIR"] = Paths.temp(box).path
        env["GBOX_BOX"] = box.name
        // Apps start with a bare PATH; MCP servers are often launched through Homebrew or npx.
        let extra = ["/opt/homebrew/bin", "/usr/local/bin", Paths.home.appendingPathComponent(".local/bin").path]
        let current = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
        env["PATH"] = (extra.filter { !current.contains($0) } + current).joined(separator: ":")
        // Last, and only for this box: the keys you gave it. They are the one thing a box is handed on purpose.
        for secret in Secrets.load(box) { env[secret.name] = secret.value }
        return env
    }

    /// Runs a short engine command (auth status, mcp add…) and returns its output. Call off the main thread.
    static func run(_ box: BoxProfile, _ arguments: [String]) -> (status: Int32, output: String) {
        guard let binary = binary(for: box) else { return (127, "") }
        let process = Process()
        process.executableURL = binary
        process.arguments = (box.kind == .codex ? CodexRuntime.storeFlags : []) + arguments
        process.environment = environment(for: box)
        process.currentDirectoryURL = Paths.chatHome(box)
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch { return (126, error.localizedDescription) }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, String(data: data, encoding: .utf8) ?? "")
    }

    static func prepareFolders(_ box: BoxProfile) {
        let attrs: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
        for dir in [Paths.claudeConfig(box), Paths.codexHome(box), Paths.temp(box), Paths.chatHome(box)] {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: attrs)
        }
        if box.kind == .codex { CodexRuntime.pinStores(box) }
    }
}

// MARK: One running engine

/// An engine process (Claude Code, or Codex's app server) speaking JSON lines over pipes.
final class EngineProcess {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private var buffer = Data()
    /// How much of the buffer has already been searched for a line end.
    private var scanned = 0
    private var errorTail = ""
    private let lock = NSLock()

    var onMessage: (([String: Any]) -> Void)?
    var onExit: ((Int32, String) -> Void)?
    var isRunning: Bool { process.isRunning }

    func start(binary: URL, arguments: [String], environment: [String: String], directory: URL) throws {
        process.executableURL = binary
        process.arguments = arguments
        process.environment = environment
        process.currentDirectoryURL = directory
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors

        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            if data.isEmpty { handle.readabilityHandler = nil; return }
            self.buffer.append(data)
            // A line can be megabytes (a picture travels inside one), so each byte is looked at once.
            while let newline = self.buffer[(self.buffer.startIndex + self.scanned)...].firstIndex(of: 0x0A) {
                let line = self.buffer.subdata(in: self.buffer.startIndex..<newline)
                self.buffer = Data(self.buffer[(newline + 1)...])
                self.scanned = 0
                guard !line.isEmpty,
                      let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { continue }
                DispatchQueue.main.async { self.onMessage?(object) }
            }
            self.scanned = self.buffer.count
        }
        errors.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            if data.isEmpty { handle.readabilityHandler = nil; return }
            let text = String(data: data, encoding: .utf8) ?? ""
            self.lock.lock()
            self.errorTail = String((self.errorTail + text).suffix(1200))
            self.lock.unlock()
        }
        process.terminationHandler = { [weak self] finished in
            guard let self else { return }
            self.lock.lock()
            let tail = self.errorTail
            self.lock.unlock()
            let status = finished.terminationStatus
            DispatchQueue.main.async { self.onExit?(status, tail) }
        }
        try process.run()
    }

    func send(_ object: [String: Any]) {
        guard process.isRunning, var data = try? JSONSerialization.data(withJSONObject: object) else { return }
        data.append(0x0A)
        try? input.fileHandleForWriting.write(contentsOf: data)
    }

    func stop() {
        onMessage = nil
        onExit = nil
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }
}

// MARK: A conversation

@MainActor
final class EngineSession: ObservableObject {
    let box: BoxProfile
    let mode: EngineMode

    @Published var items: [EngineItem] = []
    @Published var busy = false
    @Published var asks: [PermissionAsk] = []
    @Published var servers: [MCPServer] = []
    @Published var models: [ModelChoice] = []
    @Published var model: String?
    @Published var sessionID: String?
    @Published var failure: String?
    /// What is open in the panel beside the conversation.
    @Published var preview: PreviewTarget?
    @Published var recents: [SessionSummary] = []
    @Published var live = false
    @Published var steps: [TaskStep] = []
    @Published var turnStarted: Date?
    @Published var lastTurnSeconds: Int?
    /// How full Claude's memory of this conversation is, 0 to 1. Nil until the engine reports it.
    @Published var contextUsed: Double?
    @Published var commands: [SlashCommand] = []
    var fileWaiters: [String: ([String]) -> Void] = [:]
    /// The signed-in account's plan limits, and the plan's name.
    @Published var limits: [UsageLimit] = []
    @Published var plan: String?
    @Published var permissionMode = "default"
    @Published var chosenModel: String?
    @Published var effort: String?
    var chosenEffort: String?
    @Published var folder: URL?

    /// Called when the engine reports it has no sign-in.
    var onSignedOut: (() -> Void)?

    var process: EngineProcess?
    var generation = 0
    var hasTurns = false
    var resumeID: String?
    /// What a Codex box keeps track of while its engine runs (see CodexEngine.swift).
    var codex = CodexState()
    private var streamMessageID = ""
    private var unsettled: [String: [String]] = [:]  // kind -> streamed item ids still awaiting their final text
    private var partialInput: [String: String] = [:] // tool id -> JSON so far
    private var blockItem: [Int: String] = [:]       // stream block index -> item id
    private var counter = 0
    private var seenTaskCalls: Set<String> = []

    static let modes = ["default", "acceptEdits", "plan", "auto"]

    static let chatPrompt = """
    You are running inside the Chat tab of GBox, a general-purpose chat, not a code project. \
    Talk with the user as a helpful assistant about anything. Use your tools, including any connected \
    MCP servers, whenever they help. The working folder is a private scratch folder for this chat: \
    don't assume it holds a codebase and don't explore it unless asked.
    """

    init(box: BoxProfile, mode: EngineMode) {
        self.box = box
        self.mode = mode
        if mode == .chat {
            folder = Paths.chatHome(box)
        } else if let saved = EngineState.load(box).codeFolder,
                  FileManager.default.fileExists(atPath: saved) {
            folder = URL(fileURLWithPath: saved)
        }
        if box.kind == .codex { permissionMode = CodexModes.standard }
    }

    /// How much the engine may do without asking: the choices this box's suite offers.
    var modeChoices: [(value: String, name: String)] {
        box.kind == .codex ? CodexModes.all : [("default", "Ask before acting"), ("acceptEdits", "Accept edits"),
                                               ("plan", "Plan only"), ("auto", "Auto")]
    }

    var isEmpty: Bool { items.isEmpty }

    /// What this conversation is about: its first message.
    /// A reopened conversation keeps the title it is listed under.
    var resumedTitle: String?

    var title: String? {
        if let resumedTitle { return resumedTitle }
        for item in items { if case .user(let text) = item.kind { return ToolText.oneLine(text, limit: 70) } }
        return nil
    }

    // MARK: Lifecycle

    /// Starts the engine so its model and MCP servers show before the first message.
    func warmUp() {
        if process == nil, folder != nil { start() }
        loadRecents()
    }

    func start() {
        if box.kind == .codex { codexStart(); return }
        guard let folder, let binary = EngineRuntime.binary(for: box) else {
            failure = "Claude Code isn't installed on this Mac yet."
            return
        }
        EngineRuntime.prepareFolders(box)
        var arguments = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
                         "--include-partial-messages", "--permission-prompt-tool", "stdio"]
        if let resumeID { arguments += ["--resume", resumeID] }
        if let chosenModel { arguments += ["--model", chosenModel] }
        if let chosenEffort { arguments += ["--effort", chosenEffort] }
        if permissionMode != "default" { arguments += ["--permission-mode", permissionMode] }
        if mode == .chat { arguments += ["--append-system-prompt", Self.chatPrompt] }

        generation += 1
        let mine = generation
        let engine = EngineProcess()
        engine.onMessage = { [weak self] message in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                self.handle(message)
            }
        }
        engine.onExit = { [weak self] status, tail in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                self.exited(status: status, tail: tail)
            }
        }
        do {
            try engine.start(binary: binary, arguments: arguments,
                             environment: EngineRuntime.environment(for: box), directory: folder)
        } catch {
            failure = "Couldn't start Claude Code: \(error.localizedDescription)"
            return
        }
        process = engine
        live = true
        failure = nil
        engine.send(["type": "control_request", "request_id": "gbox-init",
                     "request": ["subtype": "initialize", "hooks": NSNull()]])
        pollServers(mine, attempt: 0)
        askState()
    }

    /// Asks the engine which model and effort are in force and how full its context is.
    private func askState() {
        process?.send(["type": "control_request", "request_id": nextID("settings"), "request": ["subtype": "get_settings"]])
        process?.send(["type": "control_request", "request_id": nextID("context"), "request": ["subtype": "get_context_usage"]])
        askUsage()
    }

    /// Asks for the account's plan limits (5-hour, weekly) without scanning any transcripts.
    func askUsage() {
        if box.kind == .codex { codexAskUsage(); return }
        process?.send(["type": "control_request", "request_id": nextID("usage"),
                       "request": ["subtype": "get_usage", "skip_behaviors": true]])
    }

    /// MCP servers connect a moment after the engine starts; keep asking until they have settled.
    private func pollServers(_ mine: Int, attempt: Int) {
        guard generation == mine, let process else { return }
        process.send(["type": "control_request", "request_id": nextID("mcp"), "request": ["subtype": "mcp_status"]])
        guard attempt < 12 else { return }
        let delay = attempt < 4 ? 0.7 : 2.5
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                if attempt >= 1, !self.servers.contains(where: { $0.status == "pending" }) { return }
                self.pollServers(mine, attempt: attempt + 1)
            }
        }
    }

    func exited(status: Int32, tail: String) {
        process = nil
        live = false
        let wasBusy = busy
        busy = false
        asks.removeAll()
        turnStarted = nil
        finishRunningTools()
        if wasBusy || status != 0 {
            let line = tail.split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
            if resumeID != nil, !hasTurns {
                // The conversation couldn't be picked up again; the next message starts a fresh one.
                resumeID = nil
            }
            failure = line.isEmpty ? "\(box.kind.engineName) stopped unexpectedly. Send again to restart it." : line
        }
        resumeID = hasTurns ? sessionID : resumeID
        codex = CodexState()
    }

    func stop() {
        generation += 1
        process?.stop()
        process = nil
        live = false
        busy = false
        turnStarted = nil
        asks.removeAll()
        codex = CodexState()
    }

    /// Stops the engine and forgets the conversation on screen.
    func reset() {
        stop()
        items.removeAll()
        preview = nil
        steps.removeAll()
        turnStarted = nil
        lastTurnSeconds = nil
        contextUsed = nil
        sessionID = nil
        resumeID = nil
        resumedTitle = nil
        hasTurns = false
        failure = nil
        unsettled.removeAll()
        partialInput.removeAll()
        blockItem.removeAll()
        seenTaskCalls.removeAll()
    }

    func newConversation() {
        reset()
        warmUp()
    }

    /// Restarts the engine (after an MCP change, say) and keeps the conversation.
    func restart() {
        let keep = hasTurns ? sessionID : resumeID
        stop()
        resumeID = keep
        if folder != nil { start() }
    }

    func setFolder(_ url: URL) {
        guard mode == .code else { return }
        folder = url
        var state = EngineState.load(box)
        state.codeFolder = url.path
        state.recentFolders = Array(([url.path] + (state.recentFolders ?? []).filter { $0 != url.path }).prefix(12))
        state.save(box)
        newConversation()
    }

    /// Folders this box has worked in before, newest first, without the current one.
    var otherFolders: [URL] {
        (EngineState.load(box).recentFolders ?? [])
            .filter { $0 != folder?.path && FileManager.default.fileExists(atPath: $0) }
            .map { URL(fileURLWithPath: $0) }
    }

    // MARK: Talking

    func send(_ text: String, attachments: [Attachment] = []) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty || !attachments.isEmpty, folder != nil else { return }
        if attachments.isEmpty, ["/new", "/clear"].contains(clean.lowercased()) {
            // Starting over is GBox's job: the engine alone would leave the old conversation on screen.
            newConversation()
            return
        }
        if box.kind == .codex { codexSend(clean, attachments); return }
        if process == nil { start() }
        guard let process else { return }
        failure = nil

        // Pictures go to Claude as pictures; other files as paths it can open.
        var body = clean
        let paths = attachments.filter { !$0.isImage }.compactMap { placed($0) }
        if !paths.isEmpty {
            body += (body.isEmpty ? "" : "\n\n") + "Attached files:\n" + paths.map { "- \($0)" }.joined(separator: "\n")
        }
        var blocks: [[String: Any]] = attachments.compactMap { attachment in
            guard let data = attachment.imageData, let type = attachment.mediaType else { return nil }
            return ["type": "image", "source": ["type": "base64", "media_type": type, "data": data.base64EncodedString()]]
        }
        if !body.isEmpty { blocks.append(["type": "text", "text": body]) }
        if !attachments.isEmpty {
            items.append(EngineItem(id: nextID("a"), kind: .media(attachments.map {
                MediaRef(name: $0.name, thumbnail: $0.thumbnail)
            })))
        }
        if !clean.isEmpty { items.append(EngineItem(id: nextID("u"), kind: .user(clean))) }
        busy = true
        if turnStarted == nil { turnStarted = Date() }
        lastTurnSeconds = nil
        process.send(["type": "user", "session_id": sessionID ?? "", "parent_tool_use_id": NSNull(),
                      "message": ["role": "user", "content": blocks]])
    }

    /// Where Claude should read an attached file from. In Chat it is copied into the box's own
    /// chat folder, so Claude can open it without reaching outside the box.
    func placed(_ attachment: Attachment) -> String? {
        guard let url = attachment.url else { return nil }
        guard mode == .chat else { return url.path }
        let fm = FileManager.default
        let size = (try? fm.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        var isFolder: ObjCBool = false
        guard fm.fileExists(atPath: url.path, isDirectory: &isFolder), !isFolder.boolValue, size <= 100_000_000 else { return url.path }
        let folder = Paths.chatHome(box).appendingPathComponent("attachments", isDirectory: true)
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var target = folder.appendingPathComponent(url.lastPathComponent)
        var copy = 2
        while fm.fileExists(atPath: target.path) {
            let stem = url.deletingPathExtension().lastPathComponent, ext = url.pathExtension
            target = folder.appendingPathComponent(ext.isEmpty ? "\(stem) \(copy)" : "\(stem) \(copy).\(ext)")
            copy += 1
        }
        do { try fm.copyItem(at: url, to: target) } catch { return url.path }
        return target.path
    }

    // MARK: Slash commands and file mentions

    private static let hiddenCommands: Set<String> = ["heapdump", "color", "focus", "fast", "workflow-launch-exec",
                                                      "auto-mode-setup", "config", "clear"]

    /// The commands to offer while a message starts with "/", best match first.
    func commandMatches(_ draft: String) -> [SlashCommand] {
        guard draft.hasPrefix("/"), !draft.contains(" "), !draft.contains("\n") else { return [] }
        let query = draft.dropFirst().lowercased()
        let all = [SlashCommand(name: "new", detail: mode == .chat ? "Start a new chat" : "Start a new session", hint: "")]
            + commands
        if query.isEmpty { return all }
        return all.filter { $0.name.lowercased().hasPrefix(query) }
            + all.filter { !$0.name.lowercased().hasPrefix(query) && $0.name.lowercased().contains(query) }
    }

    /// Asks the engine for files in the working folder that match what was typed after "@".
    func suggestFiles(_ query: String, done: @escaping ([String]) -> Void) {
        if box.kind == .codex { codexSuggestFiles(query, done: done); return }
        guard let process else { done([]); return }
        let id = nextID("files")
        fileWaiters[id] = done
        process.send(["type": "control_request", "request_id": id, "request": ["subtype": "file_suggestions", "query": query]])
    }

    func interrupt() {
        guard busy else { return }
        if box.kind == .codex { codexInterrupt(); return }
        process?.send(["type": "control_request", "request_id": nextID("int"), "request": ["subtype": "interrupt"]])
    }

    func choose(model value: String?) {
        chosenModel = value
        guard let value else { return }
        if box.kind == .codex { codexChose(model: value); return }
        process?.send(["type": "control_request", "request_id": nextID("model"),
                       "request": ["subtype": "set_model", "model": value]])
        askState()
    }

    func choose(effort value: String) {
        chosenEffort = value
        effort = value
        // Codex takes the effort with the next message.
        if box.kind == .codex { return }
        process?.send(["type": "control_request", "request_id": nextID("effort"),
                       "request": ["subtype": "apply_flag_settings", "settings": ["effortLevel": value]]])
    }

    /// The models to offer, one per real model, named the way people say them.
    var modelMenu: [ModelChoice] {
        var seen: Set<String> = []
        var out: [ModelChoice] = []
        for choice in models where choice.value != "default" {
            let key = choice.resolved ?? choice.value
            guard seen.insert(key).inserted else { continue }
            var entry = choice
            if let resolved = choice.resolved { entry.name = ToolText.modelName(resolved) }
            out.append(entry)
        }
        return out.isEmpty ? models : out
    }

    func isCurrent(_ choice: ModelChoice) -> Bool {
        if let model, let resolved = choice.resolved { return resolved == model }
        return choice.value == (chosenModel ?? model)
    }

    var currentModelName: String {
        if box.kind == .codex {
            let current = chosenModel ?? model
            return models.first { $0.value == current }?.name ?? current ?? "Model"
        }
        if let model { return ToolText.modelName(model) }
        if let chosenModel, let match = models.first(where: { $0.value == chosenModel }) {
            return match.resolved.map(ToolText.modelName) ?? match.name
        }
        return models.first?.resolved.map(ToolText.modelName) ?? "Model"
    }

    var effortLevels: [String] {
        (models.first { isCurrent($0) } ?? models.first)?.efforts ?? []
    }

    func choose(permissionMode value: String) {
        permissionMode = value
        // Codex takes the new limits with the next message.
        if box.kind == .codex { return }
        process?.send(["type": "control_request", "request_id": nextID("mode"),
                       "request": ["subtype": "set_permission_mode", "mode": value]])
    }

    func allow(_ ask: PermissionAsk, always: Bool = false, answers: [String: String]? = nil) {
        if box.kind == .codex { codexAnswer(ask, allow: true, always: always, answers: answers); return }
        var input = ask.input
        if let answers { input["answers"] = answers }
        var payload: [String: Any] = ["behavior": "allow", "updatedInput": input]
        if always, !ask.suggestions.isEmpty { payload["updatedPermissions"] = ask.suggestions }
        answer(ask, payload)
    }

    func deny(_ ask: PermissionAsk) {
        if box.kind == .codex { codexAnswer(ask, allow: false, always: false, answers: nil); return }
        answer(ask, ["behavior": "deny", "message": "The user declined this."])
    }

    private func answer(_ ask: PermissionAsk, _ payload: [String: Any]) {
        process?.send(["type": "control_response",
                       "response": ["subtype": "success", "request_id": ask.id, "response": payload]])
        asks.removeAll { $0.id == ask.id }
    }

    func nextID(_ prefix: String) -> String {
        counter += 1
        return "gbox-\(prefix)-\(counter)"
    }

    // MARK: Messages from the engine

    func handle(_ message: [String: Any]) {
        switch message["type"] as? String {
        case "control_response":
            controlResponse(message["response"] as? [String: Any] ?? [:])
        case "control_request":
            controlRequest(message)
        case "control_cancel_request":
            if let id = message["request_id"] as? String { asks.removeAll { $0.id == id } }
        case "system":
            system(message)
        case "stream_event":
            guard message["parent_tool_use_id"] is NSNull || message["parent_tool_use_id"] == nil else { return }
            stream(message["event"] as? [String: Any] ?? [:])
        case "assistant":
            guard message["parent_tool_use_id"] is NSNull || message["parent_tool_use_id"] == nil else { return }
            assistant(message)
        case "user":
            guard message["parent_tool_use_id"] is NSNull || message["parent_tool_use_id"] == nil else { return }
            toolResults(message["message"] as? [String: Any] ?? [:])
        case "result":
            result(message)
        default:
            break
        }
    }

    private func controlResponse(_ response: [String: Any]) {
        let payload = response["response"] as? [String: Any] ?? [:]
        if let id = response["request_id"] as? String, let waiter = fileWaiters.removeValue(forKey: id) {
            waiter((payload["suggestions"] as? [[String: Any]] ?? []).compactMap { $0["path"] as? String })
        }
        if let list = payload["commands"] as? [[String: Any]] {
            commands = list.compactMap { entry in
                guard let name = entry["name"] as? String, !name.hasPrefix("_"), !Self.hiddenCommands.contains(name) else { return nil }
                var detail = entry["description"] as? String ?? ""
                if let ending = entry["descriptionEnding"] as? String, detail.hasSuffix(ending) { detail.removeLast(ending.count) }
                return SlashCommand(name: name, detail: detail, hint: entry["argumentHint"] as? String ?? "")
            }
        }
        if let list = payload["models"] as? [[String: Any]] {
            let parsed = list.compactMap { entry -> ModelChoice? in
                guard let value = entry["value"] as? String else { return nil }
                return ModelChoice(value: value, name: entry["displayName"] as? String ?? value,
                                   resolved: entry["resolvedModel"] as? String,
                                   detail: entry["description"] as? String ?? "",
                                   efforts: entry["supportedEffortLevels"] as? [String] ?? [])
            }
            if !parsed.isEmpty { models = parsed }
        }
        if let list = (payload["mcpServers"] ?? payload["mcp_servers"]) as? [[String: Any]] { setServers(list) }
        if let value = payload["model"] as? String { model = value }
        if let value = payload["mode"] as? String, Self.modes.contains(value) { permissionMode = value }
        if let applied = payload["applied"] as? [String: Any] {
            if let value = applied["model"] as? String { model = value }
            // An effort picked here was already sent to the engine; an older answer must not undo it.
            if let value = applied["effort"] as? String { effort = chosenEffort ?? value }
        }
        if payload["rate_limits_available"] != nil {
            plan = (payload["subscription_type"] as? String).map { $0.prefix(1).uppercased() + $0.dropFirst() }
            let parsed = UsageLimit.parse(payload["rate_limits"] as? [String: Any] ?? [:])
            if parsed != limits { limits = parsed }
        }
        if let total = (payload["totalTokens"] as? NSNumber)?.doubleValue,
           let most = (payload["maxTokens"] as? NSNumber)?.doubleValue, most > 0 {
            contextUsed = min(1, total / most)
        }
    }

    private func setServers(_ list: [[String: Any]]) {
        let parsed = list.compactMap { entry -> MCPServer? in
            guard let name = entry["name"] as? String else { return nil }
            return MCPServer(name: name, status: entry["status"] as? String ?? "saved")
        }
        if parsed != servers { servers = parsed }
    }

    private func controlRequest(_ message: [String: Any]) {
        guard let id = message["request_id"] as? String,
              let request = message["request"] as? [String: Any] else { return }
        guard request["subtype"] as? String == "can_use_tool" else {
            process?.send(["type": "control_response",
                           "response": ["subtype": "error", "request_id": id, "error": "Not supported by GBox"]])
            return
        }
        let name = request["tool_name"] as? String ?? "a tool"
        let input = request["input"] as? [String: Any] ?? [:]
        var questions: [PermissionAsk.Question] = []
        if name == "AskUserQuestion", let list = input["questions"] as? [[String: Any]] {
            questions = list.enumerated().map { index, entry in
                let options = (entry["options"] as? [[String: Any]] ?? []).map {
                    (label: $0["label"] as? String ?? "", detail: $0["description"] as? String ?? "")
                }
                return PermissionAsk.Question(id: index, text: entry["question"] as? String ?? "",
                                              header: entry["header"] as? String ?? "",
                                              options: options, multi: entry["multiSelect"] as? Bool ?? false)
            }
        }
        let title = request["display_name"] as? String ?? ToolText.title(name).text
        let described = request["description"] as? String ?? ""
        let detail = ["command", "file_path", "url", "pattern"].compactMap { input[$0] as? String }.first
            ?? (described.isEmpty ? ToolText.pretty(input) : described)
        asks.append(PermissionAsk(id: id, toolName: name, title: ToolText.title(title).text, detail: detail,
                                  input: input, suggestions: request["permission_suggestions"] as? [Any] ?? [],
                                  questions: questions))
    }

    private func system(_ message: [String: Any]) {
        switch message["subtype"] as? String {
        case "init":
            sessionID = message["session_id"] as? String ?? sessionID
            model = message["model"] as? String ?? model
            if let mode = message["permissionMode"] as? String, Self.modes.contains(mode) {
                permissionMode = mode
            }
            if let list = message["mcp_servers"] as? [[String: Any]] { setServers(list) }
        case "status":
            if let mode = message["permissionMode"] as? String, Self.modes.contains(mode),
               mode != permissionMode {
                permissionMode = mode
            }
        case "compact_boundary":
            items.append(EngineItem(id: nextID("n"), kind: .notice("Earlier messages were summarised to make room.", isError: false)))
        default:
            break
        }
    }

    private func stream(_ event: [String: Any]) {
        switch event["type"] as? String {
        case "message_start":
            streamMessageID = (event["message"] as? [String: Any])?["id"] as? String ?? nextID("m")
            blockItem.removeAll()
            unsettled.removeAll()
        case "content_block_start":
            guard let index = event["index"] as? Int, let block = event["content_block"] as? [String: Any] else { return }
            switch block["type"] as? String {
            case "text":
                blockItem[index] = appendStreamed("text", .assistant(block["text"] as? String ?? ""))
            case "thinking":
                blockItem[index] = appendStreamed("thinking", .thinking(block["thinking"] as? String ?? ""))
            case "tool_use":
                guard let id = block["id"] as? String, let name = block["name"] as? String else { return }
                blockItem[index] = id
                partialInput[id] = ""
                upsertTool(id: id, name: name, input: nil)
            default:
                break
            }
        case "content_block_delta":
            guard let index = event["index"] as? Int, let id = blockItem[index],
                  let delta = event["delta"] as? [String: Any],
                  let at = items.lastIndex(where: { $0.id == id }) else { return }
            switch (delta["type"] as? String, items[at].kind) {
            case ("text_delta", .assistant(let text)):
                items[at].kind = .assistant(text + (delta["text"] as? String ?? ""))
            case ("thinking_delta", .thinking(let text)):
                items[at].kind = .thinking(text + (delta["thinking"] as? String ?? ""))
            case ("input_json_delta", .tool(var call)):
                let json = (partialInput[id] ?? "") + (delta["partial_json"] as? String ?? "")
                partialInput[id] = json
                call.summary = ToolText.oneLine(json, limit: 120)
                items[at].kind = .tool(call)
            default:
                break
            }
        default:
            break
        }
    }

    private func appendStreamed(_ kind: String, _ value: EngineItem.Kind) -> String {
        let id = nextID("s")
        unsettled[kind, default: []].append(id)
        items.append(EngineItem(id: id, kind: value))
        return id
    }

    /// A finished piece of Claude's reply. It replaces what was streamed for it, or is added if nothing was.
    private func assistant(_ message: [String: Any]) {
        let body = message["message"] as? [String: Any] ?? [:]
        let failed = message["error"] as? String
        for block in body["content"] as? [[String: Any]] ?? [] {
            switch block["type"] as? String {
            case "text":
                let text = block["text"] as? String ?? ""
                if let failed {
                    if failed == "authentication_failed" { onSignedOut?() }
                    items.append(EngineItem(id: nextID("n"), kind: .notice(text, isError: true)))
                } else {
                    settle("text", .assistant(text))
                }
            case "thinking":
                settle("thinking", .thinking(block["thinking"] as? String ?? ""))
            case "tool_use":
                guard let id = block["id"] as? String, let name = block["name"] as? String else { continue }
                upsertTool(id: id, name: name, input: block["input"] as? [String: Any] ?? [:])
            default:
                break
            }
        }
    }

    /// Finished pieces arrive in the order they were streamed, so the oldest unsettled one is theirs.
    private func settle(_ kind: String, _ value: EngineItem.Kind) {
        if let id = unsettled[kind]?.first, let at = items.lastIndex(where: { $0.id == id }) {
            unsettled[kind]?.removeFirst()
            items[at].kind = value
        } else {
            items.append(EngineItem(id: nextID("f"), kind: value))
        }
    }

    private func upsertTool(id: String, name: String, input: [String: Any]?) {
        if ToolText.taskTools.contains(name) {
            // Claude's own task list is shown as a checklist, not as tool calls.
            if let input, seenTaskCalls.insert(id).inserted { steps = ToolText.steps(steps, tool: name, input: input) }
            return
        }
        let title = ToolText.title(name)
        if let at = items.lastIndex(where: { $0.id == id }), case .tool(var call) = items[at].kind {
            if let input {
                call.summary = ToolText.summary(name: name, input: input)
                call.input = ToolText.pretty(input)
                (call.path, call.removed, call.added) = ToolText.edit(name: name, input: input)
            }
            items[at].kind = .tool(call)
        } else {
            var call = ToolCall(name: name, title: title.text,
                                summary: input.map { ToolText.summary(name: name, input: $0) } ?? "",
                                input: input.map { ToolText.pretty($0) } ?? "", isMCP: title.isMCP)
            if let input { (call.path, call.removed, call.added) = ToolText.edit(name: name, input: input) }
            items.append(EngineItem(id: id, kind: .tool(call)))
        }
    }

    private func toolResults(_ body: [String: Any]) {
        for block in body["content"] as? [[String: Any]] ?? [] where block["type"] as? String == "tool_result" {
            guard let id = block["tool_use_id"] as? String,
                  let at = items.lastIndex(where: { $0.id == id }), case .tool(var call) = items[at].kind else { continue }
            call.result = String(ToolText.resultText(block["content"]).prefix(6000))
            call.pictures = ResultPictures.save(block["content"], id: id, into: Paths.temp(box).appendingPathComponent("pictures"))
            call.isError = block["is_error"] as? Bool ?? false
            call.running = false
            items[at].kind = .tool(call)
        }
    }

    private func result(_ message: [String: Any]) {
        busy = false
        if let turnStarted { lastTurnSeconds = max(1, Int(Date().timeIntervalSince(turnStarted).rounded())) }
        turnStarted = nil
        finishRunningTools()
        unsettled.removeAll()
        askState()
        sessionID = message["session_id"] as? String ?? sessionID
        if message["api_error"] as? String == "no_credential" {
            onSignedOut?()
            return
        }
        hasTurns = true
        if message["is_error"] as? Bool == true, let text = message["result"] as? String, !text.isEmpty,
           !items.contains(where: { $0.kind == .notice(text, isError: true) }) {
            items.append(EngineItem(id: nextID("n"), kind: .notice(text, isError: true)))
        }
        loadRecents()
    }

    func finishRunningTools() {
        for at in items.indices {
            if case .tool(var call) = items[at].kind, call.running {
                call.running = false
                items[at].kind = .tool(call)
            }
        }
    }

    // MARK: Earlier conversations

    /// Chat lists this box's chats. Code lists every session in this box, whichever folder it works in.
    func loadRecents() {
        if box.kind == .codex { codexLoadRecents(); return }
        let box = box, mode = mode
        DispatchQueue.global(qos: .utility).async {
            let found = mode == .chat
                ? Transcripts.recent(box: box, folder: Paths.chatHome(box))
                : Transcripts.recent(box: box, folder: nil, limit: 80)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.recents != found else { return }
                self.recents = found
            }
        }
    }

    /// Something was imported into this box: list it, and start in its folder if none was picked yet.
    func importsChanged() {
        guard mode == .code else { return }
        if folder == nil, let saved = EngineState.load(box).codeFolder, FileManager.default.fileExists(atPath: saved) {
            folder = URL(fileURLWithPath: saved)
        }
        loadRecents()
    }

    /// Reopens one past session of this box, in its own folder. Falls back to just opening the folder.
    func reopen(_ id: String, in path: String) {
        guard mode == .code else { return }
        let url = URL(fileURLWithPath: path, isDirectory: true)
        if let summary = Transcripts.recent(box: box, folder: url, limit: 200).first(where: { $0.id == id }) {
            resume(summary)
            loadRecents()
        } else {
            setFolder(url)
        }
    }

    func resume(_ summary: SessionSummary) {
        reset()
        // A session reopens in the folder it works in.
        if mode == .code, let path = summary.folder, path != folder?.path {
            folder = URL(fileURLWithPath: path)
            var state = EngineState.load(box)
            state.codeFolder = path
            state.recentFolders = Array(([path] + (state.recentFolders ?? []).filter { $0 != path }).prefix(12))
            state.save(box)
        }
        // Codex hands a conversation's history back when it is reopened.
        if box.kind != .codex { items = Transcripts.items(in: summary.file, pictures: Paths.temp(box).appendingPathComponent("pictures")) }
        resumedTitle = summary.title
        sessionID = summary.id
        resumeID = summary.id
        hasTurns = true
        start()
    }
}

// MARK: Activity summaries

/// Turns a run of tool calls into one plain line, such as "Read 2 files, edited Greeter.swift, ran a command".
enum Activity {
    struct Summary: Equatable {
        var text: String
        var added = 0
        var removed = 0
        var failed = false
    }

    private static func file(_ call: ToolCall) -> String {
        call.path.map { ($0 as NSString).lastPathComponent } ?? "a file"
    }

    private static func category(_ call: ToolCall) -> String {
        if call.isMCP { return "mcp:" + (call.title.components(separatedBy: " · ").first ?? call.title) }
        switch call.name {
        case "Read": return "read"
        case "Edit", "MultiEdit", "NotebookEdit": return "edited"
        case "Write": return "created"
        case "Bash", "BashOutput", "KillShell": return "ran"
        case "Grep", "Glob", "LS": return "searched"
        case "WebFetch", "WebSearch": return "web"
        case "Task", "Agent": return "agent"
        default: return "other:" + call.title
        }
    }

    private static func lines(_ text: String?) -> Int {
        guard let text, !text.isEmpty else { return 0 }
        return text.components(separatedBy: "\n").count
    }

    /// What is happening right now, for a tool that is still running.
    static func doing(_ call: ToolCall) -> String {
        let kind = category(call)
        switch kind {
        case "read": return "Reading \(file(call))"
        case "edited": return "Editing \(file(call))"
        case "created": return "Creating \(file(call))"
        case "ran": return "Running a command"
        case "searched": return "Searching the code"
        case "web": return "Searching the web"
        case "agent": return "Running an agent"
        default: return "Using \(call.title)"
        }
    }

    static func summary(_ items: [EngineItem], active: Bool) -> Summary {
        var order: [String] = []
        var calls: [String: [ToolCall]] = [:]
        var out = Summary(text: "")
        var steps = 0
        for item in items {
            switch item.kind {
            case .thinking:
                if calls["thought"] == nil { order.append("thought"); calls["thought"] = [] }
            case .tool(let call):
                steps += 1
                let key = category(call)
                if calls[key] == nil { order.append(key) }
                calls[key, default: []].append(call)
                if key == "edited" || key == "created" {
                    out.added += lines(call.added)
                    out.removed += lines(call.removed)
                }
                if call.isError { out.failed = true }
            default:
                break
            }
        }

        if active {
            if case .tool(let call)? = items.last?.kind, call.running {
                out.text = doing(call) + "…"
            } else if case .thinking? = items.last?.kind {
                out.text = "Thinking…"
            } else {
                out.text = "Working…"
            }
            if steps > 1 { out.text += "  ·  step \(steps)" }
            return out
        }

        func count(_ list: [ToolCall], one: String, many: String) -> String {
            list.count == 1 ? one : "\(list.count) \(many)"
        }
        func files(_ list: [ToolCall]) -> String {
            let paths = Set(list.map { $0.path ?? UUID().uuidString })
            return paths.count == 1 ? file(list[0]) : "\(paths.count) files"
        }
        let parts: [String] = order.map { key in
            let list = calls[key] ?? []
            switch key {
            case "thought": return "thought"
            case "read": return "read " + files(list)
            case "edited": return "edited " + files(list)
            case "created": return "created " + files(list)
            case "ran": return "ran " + count(list, one: "a command", many: "commands")
            case "searched": return "searched the code"
            case "web": return "searched the web"
            case "agent": return "ran " + count(list, one: "an agent", many: "agents")
            default:
                if key.hasPrefix("mcp:") {
                    return list.count == 1 ? "used \(list[0].title)" : "used \(key.dropFirst(4)) \(list.count) times"
                }
                return "used \(key.dropFirst(6))"
            }
        }
        let joined = parts.joined(separator: ", ")
        out.text = joined.prefix(1).uppercased() + joined.dropFirst()
        return out
    }
}

// MARK: Saved conversations (the engine's own transcript files, inside the box)

enum Transcripts {
    /// Past conversations, newest first. With a folder, only the ones in it;
    /// without, every Code session in the box (so not its chats).
    static func recent(box: BoxProfile, folder: URL?, limit: Int = 30) -> [SessionSummary] {
        let fm = FileManager.default
        let projects = Paths.claudeConfig(box).appendingPathComponent("projects")
        let wanted = folder?.resolvingSymlinksInPath().path
        let chats = Paths.chatHome(box).resolvingSymlinksInPath().path
        func resolved(_ path: String) -> String { URL(fileURLWithPath: path).resolvingSymlinksInPath().path }
        func fits(_ path: String) -> Bool {
            if let wanted { return path == wanted }
            return path != chats && fm.fileExists(atPath: path)
        }
        var files: [(URL, Date)] = []
        for dir in (try? fm.contentsOfDirectory(at: projects, includingPropertiesForKeys: nil)) ?? [] {
            for file in (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
            where file.pathExtension == "jsonl" {
                let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
                files.append((file, date ?? .distantPast))
            }
        }
        var out: [SessionSummary] = []
        // Imported sessions keep the title they had in the Claude app.
        let imported = Dictionary(Importer.records(box).map { ($0.session, $0) }, uniquingKeysWith: { first, _ in first })
        for (file, date) in files.sorted(by: { $0.1 > $1.1 }) {
            guard out.count < limit else { break }
            let id = file.deletingPathExtension().lastPathComponent
            if let record = imported[id] {
                if fits(resolved(record.folder)) {
                    out.append(SessionSummary(id: id, title: record.title, date: date, file: file,
                                              folder: record.folder, imported: true))
                }
                continue
            }
            guard let head = head(of: file), let title = head.title else { continue }
            if let cwd = head.cwd {
                guard fits(resolved(cwd)) else { continue }
            } else if wanted == nil {
                continue
            }
            out.append(SessionSummary(id: id, title: title, date: date, file: file, folder: head.cwd ?? folder?.path))
        }
        return out
    }

    private static func lines(of file: URL, maxBytes: Int) -> [[String: Any]] {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return [] }
        defer { try? handle.close() }
        let data = (try? handle.read(upToCount: maxBytes)) ?? Data()
        return data.split(separator: 0x0A).compactMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    /// The most recent lines of a conversation, and whether older ones were left out.
    private static func lastLines(of file: URL, maxBytes: Int) -> (lines: [[String: Any]], cut: Bool) {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return ([], false) }
        defer { try? handle.close() }
        let size = Int((try? handle.seekToEnd()) ?? 0)
        let cut = size > maxBytes
        try? handle.seek(toOffset: UInt64(cut ? size - maxBytes : 0))
        var data = (try? handle.readToEnd()) ?? Data()
        // Starting mid-file lands inside a line; drop that partial one.
        if cut { data = data.firstIndex(of: 0x0A).map { Data(data[data.index(after: $0)...]) } ?? Data() }
        let parsed = data.split(separator: 0x0A).compactMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        return (parsed, cut)
    }

    private static func head(of file: URL) -> (cwd: String?, title: String?)? {
        var cwd: String?
        var title: String?
        for line in lines(of: file, maxBytes: 200_000) {
            if cwd == nil { cwd = line["cwd"] as? String }
            if title == nil, let text = userText(line) { title = ToolText.oneLine(text, limit: 70) }
            if cwd != nil, title != nil { break }
        }
        return (cwd, title)
    }

    private static func userText(_ line: [String: Any]) -> String? {
        guard line["type"] as? String == "user", line["isSidechain"] as? Bool != true, line["isMeta"] as? Bool != true,
              let message = line["message"] as? [String: Any] else { return nil }
        var text: String?
        if let content = message["content"] as? String {
            text = content
        } else if let blocks = message["content"] as? [[String: Any]] {
            let parts = blocks.filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }
            text = parts.isEmpty ? nil : parts.joined(separator: "\n")
        }
        guard let clean = text?.trimmingCharacters(in: .whitespacesAndNewlines), !clean.isEmpty, !clean.hasPrefix("<") else { return nil }
        return clean
    }

    /// Rebuilds what a saved conversation looked like.
    static func items(in file: URL, maxBytes: Int = 24_000_000, pictures: URL? = nil) -> [EngineItem] {
        var items: [EngineItem] = []
        var count = 0
        let recent = lastLines(of: file, maxBytes: maxBytes)
        if recent.cut {
            items.append(EngineItem(id: "h-earlier", kind: .notice("This is a long conversation. Only its most recent part is shown here.", isError: false)))
        }
        for line in recent.lines where line["isSidechain"] as? Bool != true {
            count += 1
            let message = line["message"] as? [String: Any] ?? [:]
            switch line["type"] as? String {
            case "user":
                if let text = userText(line) { items.append(EngineItem(id: "h\(count)", kind: .user(text))) }
                for block in message["content"] as? [[String: Any]] ?? [] where block["type"] as? String == "tool_result" {
                    guard let id = block["tool_use_id"] as? String,
                          let at = items.lastIndex(where: { $0.id == id }), case .tool(var call) = items[at].kind else { continue }
                    call.result = String(ToolText.resultText(block["content"]).prefix(6000))
                    call.pictures = ResultPictures.save(block["content"], id: id, into: pictures)
                    call.isError = block["is_error"] as? Bool ?? false
                    items[at].kind = .tool(call)
                }
            case "assistant":
                for (index, block) in (message["content"] as? [[String: Any]] ?? []).enumerated() {
                    switch block["type"] as? String {
                    case "text":
                        if let text = block["text"] as? String, !text.isEmpty {
                            items.append(EngineItem(id: "h\(count)-\(index)", kind: .assistant(text)))
                        }
                    case "tool_use":
                        guard let id = block["id"] as? String, let name = block["name"] as? String,
                              !ToolText.taskTools.contains(name) else { continue }
                        let input = block["input"] as? [String: Any] ?? [:]
                        let title = ToolText.title(name)
                        var call = ToolCall(
                            name: name, title: title.text, summary: ToolText.summary(name: name, input: input),
                            input: ToolText.pretty(input), running: false, isMCP: title.isMCP)
                        (call.path, call.removed, call.added) = ToolText.edit(name: name, input: input)
                        items.append(EngineItem(id: id, kind: .tool(call)))
                    default:
                        break
                    }
                }
            default:
                break
            }
        }
        return items
    }
}

/// Small per-box settings for the built-in engine, kept inside the box.
struct EngineState: Codable, Equatable {
    var codeFolder: String?
    var recentFolders: [String]?
    var signedIn: Bool?
    var account: String?

    static func load(_ box: BoxProfile) -> EngineState {
        guard let data = try? Data(contentsOf: Paths.engineState(box)),
              let state = try? JSONDecoder().decode(EngineState.self, from: data) else { return EngineState() }
        return state
    }

    func save(_ box: BoxProfile) {
        if let data = try? JSONEncoder().encode(self) { try? data.write(to: Paths.engineState(box), options: .atomic) }
    }
}

// MARK: Sign-in for a box's engine

@MainActor
final class EngineAuth: ObservableObject {
    enum State: Equatable {
        case checking
        case noEngine
        case signedOut
        case signingIn
        case signedIn(String?)
    }

    let box: BoxProfile
    @Published var state: State = .checking {
        didSet { if case .signedIn(let name) = state, state != oldValue { onAccount?(name) } }
    }
    /// The sign-in page, while one is open: lets you finish in your own browser if the page won't load here.
    @Published var signInURL: URL?
    /// Why the last sign-in didn't go through, if the engine said.
    @Published var signInProblem: String?
    /// Called with the account's name whenever this box becomes signed in.
    var onAccount: ((String?) -> Void)?
    private var login: Process?
    private var loginInput: Pipe?
    private var poll: Timer?
    /// A Codex sign-in in progress (see CodexEngine.swift).
    var codexLogin: EngineProcess?
    var codexLoginID: String?

    init(box: BoxProfile) {
        self.box = box
        // Show what was true last time straight away; the check below corrects it if it changed.
        let saved = EngineState.load(box)
        if saved.signedIn == true { state = .signedIn(saved.account) }
        refresh()
    }

    func remember(_ next: State) {
        var saved = EngineState.load(box)
        switch next {
        case .signedIn(let name): saved.signedIn = true; saved.account = name
        case .signedOut: saved.signedIn = false; saved.account = nil
        default: return
        }
        saved.save(box)
    }

    var isSignedIn: Bool {
        if case .signedIn = state { return true }
        return false
    }

    func refresh() {
        guard state != .signingIn else { return }
        let box = box
        DispatchQueue.global(qos: .userInitiated).async {
            let next = Self.status(box)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.state != .signingIn, self.state != next else { return }
                // Saved first, so whoever hears about the change reads the new state.
                self.remember(next)
                self.state = next
            }
        }
    }

    nonisolated private static func status(_ box: BoxProfile) -> State {
        guard EngineRuntime.binary(for: box) != nil else { return .noEngine }
        EngineRuntime.prepareFolders(box)
        if box.kind == .codex { return CodexRuntime.status(box) }
        let result = EngineRuntime.run(box, ["auth", "status", "--json"])
        guard let start = result.output.firstIndex(of: "{"),
              let object = try? JSONSerialization.jsonObject(with: Data(result.output[start...].utf8)) as? [String: Any],
              object["loggedIn"] as? Bool == true else { return .signedOut }
        return .signedIn(object["email"] as? String ?? object["orgName"] as? String)
    }

    func markSignedOut() {
        if state != .signingIn { state = .signedOut; remember(.signedOut) }
    }

    /// Starts the engine's sign-in. Its sign-in page is handed to `show` (the box's own web view)
    /// instead of the Mac's browser, so the account that signs in is this box's and no other.
    func signIn(show: @escaping (URL) -> Void, done: @escaping (Bool) -> Void) {
        guard state != .signingIn, let binary = EngineRuntime.binary(for: box) else { return }
        EngineRuntime.prepareFolders(box)
        signInProblem = nil
        if box.kind == .codex { codexSignIn(show: show, done: done); return }
        let fm = FileManager.default
        let shim = Paths.temp(box).appendingPathComponent("gbox-open")
        let urlFile = Paths.temp(box).appendingPathComponent("gbox-signin-url")
        try? fm.removeItem(at: urlFile)
        try? Data("#!/bin/sh\nprintf '%s\\n' \"$1\" > \"$GBOX_URL_FILE\"\n".utf8).write(to: shim)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: shim.path)

        let process = Process()
        process.executableURL = binary
        process.arguments = ["auth", "login", "--claudeai"]
        var env = EngineRuntime.environment(for: box)
        env["BROWSER"] = shim.path
        env["GBOX_URL_FILE"] = urlFile.path
        process.environment = env
        process.currentDirectoryURL = Paths.chatHome(box)
        let input = Pipe()
        let sink = Pipe()
        sink.fileHandleForReading.readabilityHandler = { handle in
            if handle.availableData.isEmpty { handle.readabilityHandler = nil }
        }
        process.standardInput = input
        process.standardOutput = sink
        process.standardError = sink
        process.terminationHandler = { [weak self] finished in
            let ok = finished.terminationStatus == 0
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, self.login === finished else { return }
                    self.finishLogin()
                    self.state = .checking
                    self.refresh()
                    done(ok)
                }
            }
        }
        do { try process.run() } catch {
            done(false)
            return
        }
        login = process
        loginInput = input
        state = .signingIn

        var shown = false
        poll = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self, self.login === process else { timer.invalidate(); return }
                guard !shown, let text = try? String(contentsOf: urlFile, encoding: .utf8),
                      let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
                      Self.isSignInPage(url) else { return }
                shown = true
                try? fm.removeItem(at: urlFile)
                show(url)
            }
        }
    }

    /// Only the suite's own sign-in pages are ever opened from the engine.
    static func isSignInPage(_ url: URL, suite: Suite = .claude) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        if Paths.override != nil, url.scheme == "http", host == "localhost" { return true }   // self-test only
        guard url.scheme == "https" else { return false }
        let own = suite == .codex ? ["openai.com", "chatgpt.com"] : ["claude.ai", "claude.com", "anthropic.com"]
        return own.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    func cancelSignIn() {
        if codexLogin != nil { codexCancelSignIn(); return }
        guard let login else { return }
        self.login = nil
        login.terminationHandler = nil
        login.terminate()
        finishLogin()
        state = .signedOut
    }

    private func finishLogin() {
        poll?.invalidate()
        poll = nil
        login = nil
        try? loginInput?.fileHandleForWriting.close()
        loginInput = nil
    }

    func signOut(done: @escaping () -> Void) {
        let box = box
        DispatchQueue.global(qos: .userInitiated).async {
            if box.kind == .codex {
                _ = CodexRuntime.ask(box, "account/logout")
            } else {
                _ = EngineRuntime.run(box, ["auth", "logout"])
            }
            DispatchQueue.main.async { [weak self] in
                self?.remember(.signedOut)
                self?.state = .signedOut
                done()
            }
        }
    }
}

// MARK: Every box's engines

@MainActor
final class EngineHub {
    private var sessions: [String: EngineSession] = [:]
    private var auths: [UUID: EngineAuth] = [:]
    /// Called when a box's engine becomes signed in, with the account's name.
    var onAccount: ((UUID, String?) -> Void)?

    func session(for box: BoxProfile, mode: EngineMode) -> EngineSession {
        let key = "\(box.id.uuidString)|\(mode.rawValue)"
        if let existing = sessions[key] { return existing }
        let session = EngineSession(box: box, mode: mode)
        let auth = auth(for: box)
        session.onSignedOut = { [weak auth] in auth?.markSignedOut() }
        sessions[key] = session
        return session
    }

    func auth(for box: BoxProfile) -> EngineAuth {
        if let existing = auths[box.id] { return existing }
        let auth = EngineAuth(box: box)
        let id = box.id
        auth.onAccount = { [weak self] name in self?.onAccount?(id, name) }
        auths[box.id] = auth
        return auth
    }

    private func live(_ id: UUID) -> [EngineSession] {
        sessions.filter { $0.key.hasPrefix(id.uuidString) }.map(\.value)
    }

    /// Stops a box's engines and drops what they had on screen and in memory.
    func close(_ id: UUID) {
        for (key, session) in sessions where key.hasPrefix(id.uuidString) {
            session.reset()
            sessions[key] = nil
        }
        auths[id]?.cancelSignIn()
        auths[id] = nil
    }

    func closeAll() {
        for session in sessions.values { session.stop() }
        for auth in auths.values { auth.cancelSignIn() }
    }

    /// After a sign-in or MCP change: restart the box's engines so they pick it up.
    func restart(_ id: UUID) {
        for session in live(id) { session.restart() }
    }

    func stop(_ id: UUID) {
        for session in live(id) { session.reset() }
    }

    /// Adds an MCP server to this box's engine (both Chat and Code use it).
    func addMCP(_ box: BoxProfile, name: String, command: [String], done: @escaping (String?) -> Void) {
        guard let first = command.first else { done("Enter the command that starts the server."); return }
        DispatchQueue.global(qos: .userInitiated).async {
            let scope = box.kind == .codex ? [] : ["--scope", "user"]
            let result = EngineRuntime.run(box, ["mcp", "add"] + scope + [name, "--", first] + command.dropFirst())
            DispatchQueue.main.async { [weak self] in
                if result.status == 0 { self?.restart(box.id) }
                done(result.status == 0 ? nil : ToolText.oneLine(result.output.isEmpty ? "Couldn't add the server." : result.output, limit: 200))
            }
        }
    }

    func removeMCP(_ box: BoxProfile, name: String, done: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            _ = EngineRuntime.run(box, ["mcp", "remove"] + (box.kind == .codex ? [] : ["--scope", "user"]) + [name])
            DispatchQueue.main.async { [weak self] in
                self?.restart(box.id)
                done()
            }
        }
    }
}

/// MCP servers found on this Mac that a box can add in one click.
enum KnownMCP {
    struct Suggestion: Identifiable {
        let name: String
        let label: String
        let command: [String]
        var id: String { name }
    }

    static var available: [Suggestion] {
        var out: [Suggestion] = []
        let roblox = "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"
        if FileManager.default.isExecutableFile(atPath: roblox) {
            out.append(Suggestion(name: "Roblox_Studio", label: "Roblox Studio", command: [roblox]))
        }
        return out
    }

    /// Splits a typed command line into arguments, honouring quotes.
    static func split(_ line: String) -> [String] {
        var out: [String] = []
        var current = ""
        var quote: Character?
        var started = false
        for character in line {
            if let open = quote {
                if character == open { quote = nil } else { current.append(character) }
            } else if character == "\"" || character == "'" {
                quote = character
                started = true
            } else if character == " " || character == "\t" {
                if started || !current.isEmpty { out.append(current); current = ""; started = false }
            } else {
                current.append(character)
            }
        }
        if started || !current.isEmpty { out.append(current) }
        return out
    }
}
