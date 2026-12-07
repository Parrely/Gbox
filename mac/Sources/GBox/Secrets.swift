import SwiftUI

/// A box's secrets: API keys and the like that its own tools need, such as a key for a service an MCP server calls.
///
/// They are the one thing a box is handed on purpose. Each box has its own list, kept in its own folder
/// (`secrets.env`, one `NAME=value` per line, readable only by this Mac account), and given to that box's
/// engine, its terminal command and its desktop app. No other box is ever given them, and GBox never copies
/// them anywhere outside the box's folder. They are not encrypted on disk: like the box's sign-in, they are
/// protected by the folder being private to this account.
enum Secrets {
    struct Entry: Equatable, Identifiable {
        var name: String
        var value: String
        var id: String { name }
    }

    /// Names GBox sets itself for every box. A secret can't replace them: they are what keeps the box a box.
    static let reserved: Set<String> = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "TMPDIR", "TEMP", "TMP", "CLAUDE_CODE_TMPDIR", "GBOX_BOX",
                                        "PATH", "HOME", "USERPROFILE", "CLAUDECODE", "CLAUDE_SECURESTORAGE_CONFIG_DIR"]
    static let most = 200
    static let longestValue = 16 * 1024

    /// Why a name can't be used, or nil when it can.
    static func nameProblem(_ name: String) -> String? {
        let letters = name.unicodeScalars
        let plain = letters.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "_") }
        let starts = letters.first.map { $0.isASCII && (CharacterSet.letters.contains($0) || $0 == "_") } ?? false
        guard starts, plain, name.count <= 128 else {
            return "A name is letters, digits and underscores, and doesn't start with a digit."
        }
        let upper = name.uppercased()
        if reserved.contains(upper) || upper.hasPrefix("GBOX_") {
            return "\(name) is set by GBox for every box and can't be replaced."
        }
        return nil
    }

    static func valueProblem(_ value: String) -> String? {
        if value.contains(where: { $0.isNewline || $0 == "\0" }) { return "A value is a single line." }
        if value.utf8.count > longestValue { return "That value is too long." }
        return nil
    }

    /// Reads `.env` text: `NAME=value`, optional `export `, optional quotes round the value, `#` comments.
    /// Returns what it could use and how many lines it had to leave out.
    static func parse(_ text: String) -> (found: [Entry], skipped: Int) {
        var out: [Entry] = []
        var skipped = 0
        for raw in text.split(whereSeparator: \.isNewline) {
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            if line.hasPrefix("export ") { line = String(line.dropFirst(7)).trimmingCharacters(in: .whitespaces) }
            guard let equals = line.firstIndex(of: "=") else { skipped += 1; continue }
            let name = line[..<equals].trimmingCharacters(in: .whitespaces)
            var value = line[line.index(after: equals)...].trimmingCharacters(in: .whitespaces)
            let quoted = value.count >= 2 && ((value.hasPrefix("\"") && value.hasSuffix("\"")) || (value.hasPrefix("'") && value.hasSuffix("'")))
            if quoted {
                value = String(value.dropFirst().dropLast())
            } else if let comment = value.range(of: " #") {
                // An unquoted value ends where a trailing comment begins.
                value = value[..<comment.lowerBound].trimmingCharacters(in: .whitespaces)
            }
            guard nameProblem(name) == nil, valueProblem(value) == nil else { skipped += 1; continue }
            out.removeAll { $0.name == name }
            out.append(Entry(name: name, value: value))
        }
        return (out, skipped)
    }

    /// The box's secrets, in the order they were added. The file GBox writes is plainer than a hand-written
    /// .env: `NAME=value`, the value running to the end of the line exactly as it is.
    static func load(_ box: BoxProfile) -> [Entry] {
        guard let text = try? String(contentsOf: Paths.secretsFile(box), encoding: .utf8) else { return [] }
        var out: [Entry] = []
        for line in text.split(whereSeparator: \.isNewline) where !line.hasPrefix("#") {
            guard let equals = line.firstIndex(of: "=") else { continue }
            let name = String(line[..<equals]), value = String(line[line.index(after: equals)...])
            if nameProblem(name) == nil, valueProblem(value) == nil { out.append(Entry(name: name, value: value)) }
        }
        return out
    }

    /// Saves the list whole. Returns what went wrong, or nil.
    @discardableResult
    static func save(_ box: BoxProfile, _ entries: [Entry]) -> String? {
        if entries.count > most { return "A box holds up to \(most) secrets." }
        var seen: Set<String> = []
        for entry in entries {
            if let problem = nameProblem(entry.name) ?? valueProblem(entry.value) { return problem }
            if !seen.insert(entry.name.uppercased()).inserted { return "\(entry.name) is listed twice." }
        }
        let file = Paths.secretsFile(box)
        let fm = FileManager.default
        if entries.isEmpty {
            try? fm.removeItem(at: file)
            return nil
        }
        var text = "# gbox-managed: this box's secrets. Handed to this box's own tools and to no other box.\n"
        for entry in entries { text += "\(entry.name)=\(entry.value)\n" }
        do {
            try fm.createDirectory(at: Paths.boxRoot(box), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            // Made owner-only before anything is written into it.
            if !fm.fileExists(atPath: file.path) {
                fm.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600])
            }
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            try Data(text.utf8).write(to: file, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            return nil
        } catch {
            return "Couldn't save this box's secrets: \(error.localizedDescription)"
        }
    }

    /// A value as it is shown in a list: enough to recognise, never enough to use.
    static func masked(_ value: String) -> String {
        // A short value shows nothing of itself, not even its length.
        value.count < 12 ? String(repeating: "•", count: 8) : String(repeating: "•", count: 8) + value.suffix(4)
    }
}

/// The list of a box's secrets, with a way to add one, paste a .env, and remove.
struct SecretsPanel: View {
    let box: BoxProfile
    var onChange: () -> Void = {}
    @State private var entries: [Secrets.Entry] = []
    @State private var name = ""
    @State private var value = ""
    @State private var pasting = false
    @State private var pasted = ""
    @State private var problem: String?
    @State private var note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Secrets in \(box.name)")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text("API keys and the like, handed to this box's Chat, Code, desktop app and \(box.command). Other boxes can't see them.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.dim)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 3)
                .padding(.bottom, 12)

            if entries.isEmpty {
                Text("None yet.").font(.system(size: 12.5)).foregroundStyle(Theme.faint).padding(.bottom, 4)
            }
            // A long list scrolls; a short one takes only the room it needs.
            if entries.count > 7 {
                ScrollView { rows }.frame(height: 196).scrollIndicators(.never)
            } else {
                rows
            }

            Hairline().padding(.vertical, 12)
            HStack {
                Text(pasting ? "PASTE A .ENV" : "ADD ONE").font(.system(size: 10.5, weight: .semibold)).kerning(0.6).foregroundStyle(Theme.faint)
                Spacer()
                Button(pasting ? "Add one instead" : "Paste a .env instead") { pasting.toggle(); problem = nil; note = nil }
                    .buttonStyle(TextLinkStyle())
            }
            if pasting {
                TextEditor(text: $pasted)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Theme.text)
                    .scrollContentBackground(.hidden)
                    .padding(6)
                    .frame(height: 96)
                    .surface(Radius.row, fill: 0.05)
                    .padding(.top, 8)
            } else {
                field("Name, e.g. ROBLOX_OPEN_CLOUD_KEY", text: $name).padding(.top, 8)
                SecureField("Value", text: $value)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 10)
                    .frame(height: 30)
                    .surface(Radius.row, fill: 0.05)
                    .padding(.top, 6)
                    .onSubmit(add)
            }
            HStack {
                if let problem {
                    Text(problem).font(.system(size: 11.5)).foregroundStyle(Theme.danger).lineLimit(2)
                } else if let note {
                    Text(note).font(.system(size: 11.5)).foregroundStyle(Theme.dim).lineLimit(2)
                }
                Spacer()
                Button(pasting ? "Add all" : "Add") { pasting ? addPasted() : add() }
                    .buttonStyle(PrimaryButtonStyle(hex: box.colorHex, compact: true))
                    .disabled(pasting ? pasted.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                      : name.trimmingCharacters(in: .whitespaces).isEmpty || value.isEmpty)
            }
            .padding(.top, 10)
            Text("New conversations and newly opened apps pick up a change. Kept in this box's folder, which only your Mac account can read.")
                .font(.system(size: 11))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
        }
        .padding(16)
        .frame(width: 380)
        .background(Theme.raised.opacity(0.35))
        .preferredColorScheme(.dark)
        .onAppear { entries = Secrets.load(box) }
    }

    private var rows: some View {
        VStack(spacing: 0) {
            ForEach(entries) { entry in
                HStack(spacing: 8) {
                    Image(systemName: "key.fill").font(.system(size: 10)).foregroundStyle(Color(hex: box.colorHex))
                    Text(entry.name)
                        .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(Secrets.masked(entry.value))
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Button("Remove") { store(entries.filter { $0.name != entry.name }) }
                        .buttonStyle(TextLinkStyle(color: Theme.faint))
                }
                .frame(height: 28)
            }
        }
    }

    private func field(_ placeholder: String, text: Binding<String>) -> some View {
        TextField(placeholder, text: text)
            .textFieldStyle(.plain)
            .font(.system(size: 12.5, design: .monospaced))
            .foregroundStyle(Theme.text)
            .autocorrectionDisabled()
            .padding(.horizontal, 10)
            .frame(height: 30)
            .surface(Radius.row, fill: 0.05)
    }

    private func store(_ next: [Secrets.Entry]) {
        problem = Secrets.save(box, next)
        entries = Secrets.load(box)
        onChange()
    }

    private func add() {
        let clean = name.trimmingCharacters(in: .whitespaces)
        if let wrong = Secrets.nameProblem(clean) ?? Secrets.valueProblem(value) { problem = wrong; return }
        store(entries.filter { $0.name != clean } + [Secrets.Entry(name: clean, value: value)])
        if problem == nil { name = ""; value = ""; note = "\(clean) added." }
    }

    private func addPasted() {
        let read = Secrets.parse(pasted)
        guard !read.found.isEmpty else { problem = "No NAME=value lines found."; return }
        let names = Set(read.found.map(\.name))
        store(entries.filter { !names.contains($0.name) } + read.found)
        if problem == nil {
            pasted = ""
            note = "\(read.found.count) added" + (read.skipped > 0 ? ", \(read.skipped) line\(read.skipped == 1 ? "" : "s") left out." : ".")
        }
    }
}
