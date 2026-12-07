import Foundation

/// A session of the regular Claude app that could be copied into a box.
struct ImportCandidate: Identifiable, Equatable {
    /// Claude Code's own id for the conversation.
    var id: String
    var title: String
    /// The Claude account it was made under.
    var account: String
    var folder: URL
    /// True when the folder is one the Claude app made for a "No folder" session.
    var scratch: Bool
    var folderExists: Bool
    var transcript: URL
    var bytes: Int64
    var lastActive: Date
    var archived: Bool
}

/// One session that has been copied into a box.
struct ImportRecord: Codable, Equatable {
    var session: String
    var title: String
    /// Where its files live now.
    var folder: String
    /// The folder they were copied from.
    var source: String
    var account: String
    var date: Date
}

enum ImportError: LocalizedError, Equatable {
    case unknownBox
    /// The session was made under an account another box uses. The name is nil for a hidden box.
    case otherBoxAccount(String?)
    /// The session, or its folder, is already in another box. The name is nil for a hidden box.
    case inAnotherBox(String?)
    case otherBoxFolder
    case missing
    case alreadyImported
    case noRoom
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .unknownBox: return "That box no longer exists."
        case .otherBoxAccount(let name):
            return name.map { "That session belongs to the account \($0) uses, so it stays out of this box." }
                ?? "That session can't be imported into this box."
        case .inAnotherBox(let name):
            return name.map { "Already in \($0). A session and its folder live in one box only." }
                ?? "That session can't be imported into this box."
        case .otherBoxFolder: return "That session's folder belongs to another box."
        case .missing: return "The conversation file is no longer there."
        case .alreadyImported: return "Already imported."
        case .noRoom: return "Not enough free disk space."
        case .failed(let why): return why
        }
    }
}

/// Copies sessions from the regular Claude app into one box. One way only: nothing here writes outside
/// that box, a session or its folder can be in one box only, and a session made under another box's
/// account is refused.
enum Importer {
    /// Where the regular Claude app and its Claude Code keep sessions.
    struct Source {
        var appData: URL
        var codeHome: URL
        static let regular = Source(appData: Paths.defaultClaudeData,
                                    codeHome: Paths.home.appendingPathComponent(".claude", isDirectory: true))
    }

    private static var fm: FileManager { FileManager.default }

    // MARK: Keeping boxes apart

    /// Another box that already holds something. A hidden box is never named.
    struct Owner: Equatable {
        var name: String?
    }

    /// What the other boxes hold or own, read from their own files.
    struct Elsewhere: Equatable {
        var sessions: [String: Owner] = [:]
        var folders: [String: Owner] = [:]
        var accounts: [String: Owner] = [:]
    }

    static func savedBoxes() -> [BoxProfile] {
        guard let data = try? Data(contentsOf: Paths.boxesFile) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return (try? decoder.decode([BoxProfile].self, from: data)) ?? []
    }

    /// Every Claude account a box is known to use: the one it was set up with, its desktop app's, and its Chat and Code sign-in.
    static func accounts(of box: BoxProfile) -> Set<String> {
        var out: Set<String> = []
        if let pinned = box.pinnedAccount { out.insert(pinned.lowercased()) }
        func read(_ url: URL) -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) as? [String: Any] ?? [:]
        }
        if let desktop = read(Paths.data(box).appendingPathComponent("config.json"))["lastKnownAccountUuid"] as? String {
            out.insert(desktop.lowercased())
        }
        if let engine = (read(Paths.codeConfig(box))["oauthAccount"] as? [String: Any])?["accountUuid"] as? String {
            out.insert(engine.lowercased())
        }
        out.remove("")
        return out
    }

    static func elsewhere(than box: BoxProfile) -> Elsewhere {
        var out = Elsewhere()
        for other in savedBoxes() where other.id != box.id {
            let owner = Owner(name: other.isHidden ? nil : other.name)
            for record in records(other) {
                out.sessions[record.session] = owner
                out.folders[record.source] = owner
                out.folders[record.folder] = owner
            }
            for account in accounts(of: other) { out.accounts[account] = owner }
        }
        // An account this box uses itself is its own, even if another box is on it too.
        for account in accounts(of: box) { out.accounts[account] = nil }
        return out
    }

    // MARK: What can be imported

    /// The name Claude Code gives a folder's history directory.
    static func projectName(for path: String) -> String {
        String(String.UnicodeScalarView(path.utf16.map { unit in
            let scalar = Unicode.Scalar(unit) ?? "-"
            let keep = scalar.isASCII && (CharacterSet.alphanumerics.contains(scalar))
            return keep ? scalar : "-"
        }))
    }

    /// The account the regular Claude app is signed in to right now.
    static func currentAccount(_ source: Source = .regular) -> String? {
        let file = source.appData.appendingPathComponent("config.json")
        guard let data = try? Data(contentsOf: file),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (root["lastKnownAccountUuid"] as? String)?.lowercased()
    }

    static func candidates(_ source: Source = .regular) -> [ImportCandidate] {
        let sessions = source.appData.appendingPathComponent("claude-code-sessions", isDirectory: true)
        let scratchRoot = source.appData.appendingPathComponent("scratch-workspaces", isDirectory: true).path + "/"
        var out: [String: ImportCandidate] = [:]
        for account in dirs(in: sessions) {
            for org in dirs(in: account) {
                for file in (try? fm.contentsOfDirectory(at: org, includingPropertiesForKeys: nil)) ?? []
                where file.pathExtension == "json" && file.lastPathComponent.hasPrefix("local_") {
                    guard let data = try? Data(contentsOf: file),
                          let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                          let id = record["cliSessionId"] as? String, !id.isEmpty,
                          let cwd = record["cwd"] as? String, !cwd.isEmpty else { continue }
                    let transcript = source.codeHome
                        .appendingPathComponent("projects", isDirectory: true)
                        .appendingPathComponent(projectName(for: cwd), isDirectory: true)
                        .appendingPathComponent(id + ".jsonl")
                    guard let size = (try? fm.attributesOfItem(atPath: transcript.path)[.size] as? NSNumber)?.int64Value,
                          size > 0 else { continue }
                    let title = (record["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let active = (record["lastActivityAt"] as? NSNumber)?.doubleValue ?? 0
                    var isFolder: ObjCBool = false
                    let exists = fm.fileExists(atPath: cwd, isDirectory: &isFolder) && isFolder.boolValue
                    let candidate = ImportCandidate(
                        id: id, title: (title?.isEmpty == false ? title! : "Untitled session"),
                        account: account.lastPathComponent.lowercased(),
                        folder: URL(fileURLWithPath: cwd, isDirectory: true),
                        scratch: cwd.hasPrefix(scratchRoot), folderExists: exists,
                        transcript: transcript, bytes: size,
                        lastActive: Date(timeIntervalSince1970: active / 1000),
                        archived: record["isArchived"] as? Bool ?? false)
                    if let seen = out[id], seen.lastActive >= candidate.lastActive { continue }
                    out[id] = candidate
                }
            }
        }
        return out.values.sorted { $0.lastActive > $1.lastActive }
    }

    private static func dirs(in url: URL) -> [URL] {
        ((try? fm.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isDirectoryKey])) ?? [])
            .filter { (try? $0.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true }
    }

    // MARK: What has been imported

    static func records(_ box: BoxProfile) -> [ImportRecord] {
        guard let data = try? Data(contentsOf: Paths.importsFile(box)) else { return [] }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return (try? decoder.decode([ImportRecord].self, from: data)) ?? []
    }

    private static func save(_ records: [ImportRecord], _ box: BoxProfile) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(records).write(to: Paths.importsFile(box), options: .atomic)
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: Paths.importsFile(box).path)
    }

    // MARK: Importing

    /// Copies one session into `box` and nowhere else. Refused when the session was made under another
    /// box's account, or when it or its folder is already in another box. The original is never changed.
    @discardableResult
    static func run(_ candidate: ImportCandidate, into box: BoxProfile,
                    source: Source = .regular, progress: (Double) -> Void = { _ in }) throws -> ImportRecord {
        guard savedBoxes().contains(where: { $0.id == box.id }) else { throw ImportError.unknownBox }
        let others = elsewhere(than: box)
        if let owner = others.accounts[candidate.account.lowercased()] { throw ImportError.otherBoxAccount(owner.name) }
        if let owner = others.sessions[candidate.id] ?? others.folders[candidate.folder.path] {
            throw ImportError.inAnotherBox(owner.name)
        }
        let folderPath = candidate.folder.standardizedFileURL.path
        if !candidate.scratch, folderPath == Paths.root.path || folderPath.hasPrefix(Paths.root.path + "/") {
            throw ImportError.otherBoxFolder
        }
        guard fm.fileExists(atPath: candidate.transcript.path) else { throw ImportError.missing }
        var records = records(box)
        if records.contains(where: { $0.session == candidate.id }) { throw ImportError.alreadyImported }

        // Room for the files and the conversation, with a margin left over.
        let companion = candidate.transcript.deletingPathExtension()
        let wanted = candidate.bytes + Inspector.directorySize(companion)
            + (candidate.scratch && candidate.folderExists ? copySize(of: candidate.folder) : 0)
        try? fm.createDirectory(at: Paths.boxRoot(box), withIntermediateDirectories: true)
        if let free = (try? Paths.boxRoot(box).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage, free < wanted + 2_000_000_000 {
            throw ImportError.noRoom
        }

        // 1. The files. A session the Claude app kept in its own folder is copied into the box,
        //    because that folder disappears with the session. A real project folder is used where it is.
        var destination = candidate.folder
        var madeFolder: URL?
        let moves = candidate.scratch || !candidate.folderExists
        if moves {
            if let prior = records.first(where: { $0.source == candidate.folder.path }), fm.fileExists(atPath: prior.folder) {
                destination = URL(fileURLWithPath: prior.folder, isDirectory: true)
            } else {
                destination = freshFolder(named: candidate.title, in: Paths.imported(box))
                do {
                    try fm.createDirectory(at: destination, withIntermediateDirectories: true)
                    try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: Paths.imported(box).path)
                    madeFolder = destination
                    if candidate.folderExists { try copyTree(from: candidate.folder, to: destination) }
                } catch {
                    try? fm.removeItem(at: destination)
                    throw ImportError.failed("Couldn't copy the files: \(error.localizedDescription)")
                }
            }
        }
        progress(0.15)

        // 2. The conversation, into this box's own history and nowhere else.
        let project = Paths.claudeConfig(box)
            .appendingPathComponent("projects", isDirectory: true)
            .appendingPathComponent(projectName(for: destination.path), isDirectory: true)
        let target = project.appendingPathComponent(candidate.id + ".jsonl")
        do {
            if fm.fileExists(atPath: target.path) { throw ImportError.alreadyImported }
            try fm.createDirectory(at: project, withIntermediateDirectories: true)
            if moves {
                try copyTranscript(from: candidate.transcript, to: target,
                                   replacing: cwdField(candidate.folder.path), with: cwdField(destination.path),
                                   total: candidate.bytes) { progress(0.15 + 0.75 * $0) }
                // Keep its place in time, so imports list in the order they were last used.
                if let used = (try? fm.attributesOfItem(atPath: candidate.transcript.path))?[.modificationDate] as? Date {
                    try? fm.setAttributes([.modificationDate: used], ofItemAtPath: target.path)
                }
            } else {
                try fm.copyItem(at: candidate.transcript, to: target)
            }
            // What the session saved beside its conversation, and the folder's memory.
            if fm.fileExists(atPath: companion.path) {
                try? fm.copyItem(at: companion, to: project.appendingPathComponent(candidate.id, isDirectory: true))
            }
            let memory = candidate.transcript.deletingLastPathComponent().appendingPathComponent("memory", isDirectory: true)
            let ownMemory = project.appendingPathComponent("memory", isDirectory: true)
            if fm.fileExists(atPath: memory.path), !fm.fileExists(atPath: ownMemory.path) {
                try? fm.copyItem(at: memory, to: ownMemory)
            }
            removeLinksLeaving(project)
        } catch {
            try? fm.removeItem(at: target)
            if let madeFolder { try? fm.removeItem(at: madeFolder) }
            if let known = error as? ImportError { throw known }
            throw ImportError.failed("Couldn't copy the conversation: \(error.localizedDescription)")
        }
        progress(0.95)

        // 3. Remember it, and make the folder easy to find in the Code tab.
        let record = ImportRecord(session: candidate.id, title: candidate.title, folder: destination.path,
                                  source: candidate.folder.path, account: candidate.account, date: Date())
        records.append(record)
        try? save(records, box)
        var state = EngineState.load(box)
        state.recentFolders = Array(([destination.path] + (state.recentFolders ?? []).filter { $0 != destination.path }).prefix(12))
        if state.codeFolder == nil { state.codeFolder = destination.path }
        state.save(box)
        progress(1)
        return record
    }

    /// `"cwd":"…"` exactly as Claude Code writes it on each line of a conversation.
    private static func cwdField(_ path: String) -> Data {
        let escaped = path.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return Data("\"cwd\":\"\(escaped)\"".utf8)
    }

    private static func freshFolder(named title: String, in parent: URL) -> URL {
        var name = ""
        for ch in title where ch.isASCII {
            if ch.isLetter || ch.isNumber || "-_.".contains(ch) {
                name.append(ch)
            } else if ch == " ", !name.isEmpty, name.last != " " {
                name.append(" ")
            }
        }
        name = String(name.prefix(40)).trimmingCharacters(in: CharacterSet(charactersIn: " ."))
        if name.isEmpty { name = "Session" }
        var candidate = parent.appendingPathComponent(name, isDirectory: true)
        var n = 2
        while fm.fileExists(atPath: candidate.path) {
            candidate = parent.appendingPathComponent("\(name) \(n)", isDirectory: true)
            n += 1
        }
        return candidate
    }

    /// How much of a folder would be copied: everything but its build output.
    static func copySize(of folder: URL) -> Int64 {
        Inspector.directorySize(folder) - Inspector.directorySize(folder.appendingPathComponent(".build", isDirectory: true))
    }

    /// Copies a folder's contents, leaving out build output and any link that would point back outside.
    private static func copyTree(from source: URL, to destination: URL) throws {
        for item in try fm.contentsOfDirectory(at: source, includingPropertiesForKeys: nil) where item.lastPathComponent != ".build" {
            try fm.copyItem(at: item, to: destination.appendingPathComponent(item.lastPathComponent))
        }
        removeLinksLeaving(destination)
    }

    /// Removes symbolic links under `root` that lead anywhere outside it.
    private static func removeLinksLeaving(_ root: URL) {
        let roots = Set([root.resolvingSymlinksInPath().path, root.standardizedFileURL.path, root.path])
        func stays(_ path: String) -> Bool { roots.contains { path == $0 || path.hasPrefix($0 + "/") } }
        guard let walker = fm.enumerator(at: root, includingPropertiesForKeys: [.isSymbolicLinkKey], options: [],
                                         errorHandler: { _, _ in true }) else { return }
        var doomed: [URL] = []
        for case let url as URL in walker {
            guard (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]))?.isSymbolicLink == true else { continue }
            // Judge both where the link really leads and what it literally says, as the isolation audit does.
            var targets = [url.resolvingSymlinksInPath().path]
            if let raw = try? fm.destinationOfSymbolicLink(atPath: url.path) {
                targets.append(URL(fileURLWithPath: raw, relativeTo: url.deletingLastPathComponent()).standardizedFileURL.path)
            }
            if !targets.allSatisfy(stays) { doomed.append(url) }
        }
        for url in doomed { try? fm.removeItem(at: url) }
    }

    /// Copies a conversation a piece at a time (they can be hundreds of megabytes), pointing its
    /// working-folder field at the new folder. Nothing else in it is touched.
    private static func copyTranscript(from source: URL, to target: URL, replacing old: Data, with new: Data,
                                       total: Int64, progress: (Double) -> Void) throws {
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        guard fm.createFile(atPath: target.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
            throw ImportError.failed("Couldn't write into the box.")
        }
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        var carry = Data()
        var done: Int64 = 0
        var finished = false
        while !finished {
            try autoreleasepool {
                let piece = try input.read(upToCount: 4 << 20) ?? Data()
                finished = piece.isEmpty
                done += Int64(piece.count)
                let buffer = carry + piece
                var out = Data(capacity: buffer.count + 256)
                var cursor = buffer.startIndex
                while let hit = buffer.range(of: old, in: cursor..<buffer.endIndex) {
                    out.append(buffer[cursor..<hit.lowerBound])
                    out.append(new)
                    cursor = hit.upperBound
                }
                let rest = buffer[cursor..<buffer.endIndex]
                // Hold back a few bytes so a match split across two pieces is still found.
                let keep = finished ? 0 : min(rest.count, old.count - 1)
                out.append(rest.prefix(rest.count - keep))
                carry = Data(rest.suffix(keep))
                try output.write(contentsOf: out)
                progress(total > 0 ? min(1, Double(done) / Double(total)) : 1)
            }
        }
    }
}
