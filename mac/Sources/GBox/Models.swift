import CryptoKit
import Foundation

/// Which AI a box runs. Chosen when the box is made, and fixed from then on.
enum Suite: String, Codable, CaseIterable, Hashable {
    case claude
    case codex

    /// The assistant you talk to.
    var name: String { self == .claude ? "Claude" : "Codex" }
    /// The engine behind the built-in Chat and Code tabs.
    var engineName: String { self == .claude ? "Claude Code" : "Codex" }
    var maker: String { self == .claude ? "Anthropic" : "OpenAI" }
    /// The suite's website, shown in the box's third tab.
    var webName: String { self == .claude ? "claude.ai" : "chatgpt.com" }
    /// The suite's own desktop app.
    var appName: String { self == .claude ? "Claude" : "ChatGPT" }
    var symbol: String { self == .claude ? "sparkle" : "chevron.left.forwardslash.chevron.right" }
    var pitch: String {
        self == .claude ? "Claude chat, Claude Code and the Claude app" : "Codex chat and code, chatgpt.com and the ChatGPT app"
    }
}

/// One isolated profile: a complete Claude or Codex on its own account.
struct BoxProfile: Identifiable, Codable, Equatable, Hashable {
    var id = UUID()
    var name: String
    var colorHex: String
    /// Missing in boxes made before Codex boxes existed: those are Claude.
    var suite: Suite?
    var createdAt = Date()
    /// Suffix of the terminal command (`gbox-<slug>`).
    var slug: String
    /// Optional PIN, stored only as a salted, stretched hash.
    var pinSalt: String?
    var pinHash: String?
    /// With a PIN set: keep the box out of GBox entirely until the PIN is entered.
    var hidden: Bool?
    /// With a PIN set: a fingerprint enrolled on this Mac opens the box too.
    var touchID: Bool?
    /// The account each surface first signed in to. A later change is flagged, never silently accepted.
    var pinnedOrg: String?
    var pinnedAccount: String?
    /// What the box's tile shows in place of its first letter: "sf:" and a symbol name, or up to two characters.
    var glyph: String?
    /// Show pictures a reply links to on the web without asking each time.
    var webPictures: Bool?

    var kind: Suite { suite ?? .claude }
    var hasPIN: Bool { pinSalt != nil && pinHash != nil }
    var isHidden: Bool { hasPIN && hidden == true }
    var usesTouchID: Bool { hasPIN && touchID == true }

    func matches(pin: String) -> Bool {
        guard let pinSalt, let pinHash else { return false }
        return PIN.hash(pin, salt: pinSalt) == pinHash
    }

    var command: String { "gbox-\(slug)" }
    var initial: String {
        String(name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased()
    }
    /// The symbol on the tile, when one was picked.
    var symbol: String? {
        guard let glyph, glyph.hasPrefix("sf:") else { return nil }
        let name = String(glyph.dropFirst(3))
        return name.isEmpty ? nil : name
    }
    /// The letters on the tile: the ones typed for it, or the name's first letter.
    var letters: String {
        guard let glyph, !glyph.hasPrefix("sf:") else { return initial }
        let clean = BoxProfile.cleanLetters(glyph)
        return clean.isEmpty ? initial : clean
    }
    static func cleanLetters(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2))
    }
}

enum Paths {
    static let fm = FileManager.default
    static let home = fm.homeDirectoryForCurrentUser
    static let appSupport = home.appendingPathComponent("Library/Application Support", isDirectory: true)
    /// GBOX_HOME relocates everything GBox writes; used by the self-check.
    static let override: URL? = ProcessInfo.processInfo.environment["GBOX_HOME"]
        .flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0, isDirectory: true) }
    static let root = override?.appendingPathComponent("GBox", isDirectory: true)
        ?? appSupport.appendingPathComponent("GBox", isDirectory: true)
    static let boxesDir = root.appendingPathComponent("Boxes", isDirectory: true)
    static let boxesFile = root.appendingPathComponent("boxes.json")
    /// Which box and tab were in front last time (never a hidden box).
    static let placeFile = root.appendingPathComponent("place.json")
    static let binDir = override?.appendingPathComponent("bin", isDirectory: true)
        ?? home.appendingPathComponent(".gbox/bin", isDirectory: true)
    /// The data folder of the regular, un-boxed Claude app.
    static let defaultClaudeData = appSupport.appendingPathComponent("Claude", isDirectory: true)
    /// Where Codex and the ChatGPT app keep things when they run outside GBox.
    static let defaultCodexHome = home.appendingPathComponent(".codex", isDirectory: true)
    static let defaultCodexData = appSupport.appendingPathComponent("Codex", isDirectory: true)

    static func boxRoot(_ box: BoxProfile) -> URL {
        boxesDir.appendingPathComponent(box.id.uuidString, isDirectory: true)
    }
    /// Claude desktop's data folder for this box: sign-in, chats, Cowork, connectors.
    static func data(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("data", isDirectory: true)
    }
    /// Claude Code's config folder for this box: settings, memory, skills, history.
    static func claudeConfig(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("claude-config", isDirectory: true)
    }

    /// Codex's home for this box: sign-in, settings, MCP servers, skills and history.
    static func codexHome(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("codex-home", isDirectory: true)
    }
    static func codexConfig(_ box: BoxProfile) -> URL {
        codexHome(box).appendingPathComponent("config.toml")
    }
    /// The folder the box's own engine keeps everything in.
    static func engineHome(_ box: BoxProfile) -> URL {
        box.kind == .codex ? codexHome(box) : claudeConfig(box)
    }

    /// A short private temp folder per box, so boxes don't share scratch files or sockets.
    static func temp(_ box: BoxProfile) -> URL {
        let base = override?.appendingPathComponent("t", isDirectory: true)
            ?? home.appendingPathComponent(".gbox/t", isDirectory: true)
        return base.appendingPathComponent(String(box.id.uuidString.prefix(8)).lowercased(), isDirectory: true)
    }
    /// The private scratch folder the built-in Chat runs in.
    static func chatHome(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("chat-home", isDirectory: true)
    }
    static func engineState(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("engine.json")
    }
    static func desktopMCPConfig(_ box: BoxProfile) -> URL {
        data(box).appendingPathComponent("claude_desktop_config.json")
    }
    static func codeConfig(_ box: BoxProfile) -> URL {
        claudeConfig(box).appendingPathComponent(".claude.json")
    }

    /// Project folders this box copied in from the regular Claude app.
    static func imported(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("Imported", isDirectory: true)
    }
    /// What has been imported into this box, and under which title.
    static func importsFile(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("imports.json")
    }

    /// Last known sign-in state of the box's built-in chat.
    static func chatState(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("chat.json")
    }
    /// Keys and values this box hands to its own tools, and to no other box.
    static func secretsFile(_ box: BoxProfile) -> URL {
        boxRoot(box).appendingPathComponent("secrets.env")
    }

    static func tilde(_ url: URL) -> String {
        let path = url.path
        let homePath = home.path
        return path.hasPrefix(homePath) ? "~" + path.dropFirst(homePath.count) : path
    }
}

enum Slug {
    static func make(from name: String, taken: Set<String>) -> String {
        var out = ""
        for ch in name.lowercased() {
            if ch.isASCII, ch.isLetter || ch.isNumber {
                out.append(ch)
            } else if !out.isEmpty, out.last != "-" {
                out.append("-")
            }
        }
        while out.hasSuffix("-") { out.removeLast() }
        if out.isEmpty { out = "box" }
        var candidate = out
        var n = 2
        while taken.contains(candidate) {
            candidate = "\(out)-\(n)"
            n += 1
        }
        return candidate
    }
}

struct Usage: Equatable {
    var fiveHour: Double?
    var weekly: Double?
    var asOf: Date
}

/// What GBox can read about a box from the files Claude writes in its data folder.
struct BoxSnapshot: Equatable {
    var accountUUID: String?
    var signedIn = false
    var everLaunched = false
    var usage: Usage?
}

/// One line of a box's isolation audit.
struct AuditItem: Identifiable, Equatable {
    enum State { case pass, warn, fail }
    var id: String
    var title: String
    var detail: String
    var state: State
}

/// Slower-changing facts about a box, read from its own files.
struct BoxExtras: Equatable {
    var desktopMCP: [String] = []
    var codeMCP: [String] = []
    var fileAudit: [AuditItem] = []
}

/// A running Claude or ChatGPT app that is not one of GBox's boxes.
struct ForeignInstance: Identifiable, Equatable {
    var pid: pid_t
    var label: String
    var suite: Suite = .claude
    var id: pid_t { pid }
}

enum BoxTab: String {
    /// Built-in chat and code, both on the box's own Claude Code engine.
    case chat
    case code
    /// claude.ai or chatgpt.com, in the box's own web store.
    case web
    case overview

    var engineMode: EngineMode? {
        switch self {
        case .chat: return .chat
        case .code: return .code
        default: return nil
        }
    }
}

enum EditorMode: Identifiable {
    case new
    case edit(BoxProfile)
    var id: String {
        switch self {
        case .new: return "new"
        case .edit(let box): return box.id.uuidString
        }
    }
}

enum PIN {
    static func isValid(_ pin: String) -> Bool {
        (4...12).contains(pin.count) && pin.allSatisfy { $0.isASCII && $0.isNumber }
    }

    static func makeSalt() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return Data(bytes).base64EncodedString()
    }

    /// Salted SHA-256, repeated to slow down guessing.
    static func hash(_ pin: String, salt: String) -> String {
        var data = Data((salt + ":" + pin).utf8)
        for _ in 0..<150_000 { data = Data(SHA256.hash(data: data)) }
        return data.base64EncodedString()
    }
}

enum PINChange {
    case keep
    case remove
    case set(String)
}
