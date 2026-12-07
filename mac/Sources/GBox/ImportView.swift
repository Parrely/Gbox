import SwiftUI

/// Drives a box's import sheet.
@MainActor
final class ImportModel: ObservableObject {
    struct Outcome: Identifiable, Equatable {
        var id: String
        var title: String
        var folder: String?
        var problem: String?
    }

    enum Phase: Equatable {
        case loading
        case choosing
        case running(title: String, index: Int, total: Int)
        case done
    }

    @Published var phase: Phase = .loading
    @Published var candidates: [ImportCandidate] = []
    @Published var folderBytes: [String: Int64] = [:]
    @Published var imported: Set<String> = []
    @Published var chosen: Set<String> = []
    @Published var fraction = 0.0
    @Published var outcomes: [Outcome] = []
    var currentAccount: String?
    /// What other boxes hold or own, and the accounts this box itself uses.
    var elsewhere = Importer.Elsewhere()
    var ownAccounts: Set<String> = []

    let box: BoxProfile
    private let source: Importer.Source

    init(box: BoxProfile, source: Importer.Source = .regular) {
        self.box = box
        self.source = source
    }

    /// Accounts in the order shown: this box's own first, then ones no box uses, then other boxes'.
    var accounts: [String] {
        var seen: [String] = []
        for candidate in candidates where !seen.contains(candidate.account) { seen.append(candidate.account) }
        func rank(_ account: String) -> Int {
            ownAccounts.contains(account) ? 0 : (elsewhere.accounts[account] == nil ? 1 : 2)
        }
        return seen.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    }

    /// The other box whose account a session was made under, if any.
    func accountOwner(_ account: String) -> String? { elsewhere.accounts[account]?.name }

    /// The other box that already holds this session or its folder, if any.
    func holder(_ candidate: ImportCandidate) -> String? {
        (elsewhere.sessions[candidate.id] ?? elsewhere.folders[candidate.folder.path])?.name
    }

    func selectable(_ candidate: ImportCandidate) -> Bool {
        !imported.contains(candidate.id) && elsewhere.accounts[candidate.account] == nil
            && elsewhere.sessions[candidate.id] == nil && elsewhere.folders[candidate.folder.path] == nil
    }

    func bytes(_ candidate: ImportCandidate) -> Int64 { candidate.bytes + (folderBytes[candidate.id] ?? 0) }

    var chosenBytes: Int64 {
        // Sessions that share a folder copy it once.
        var folders: Set<String> = []
        var total: Int64 = 0
        for candidate in candidates where chosen.contains(candidate.id) {
            total += candidate.bytes
            if folders.insert(candidate.folder.path).inserted { total += folderBytes[candidate.id] ?? 0 }
        }
        return total
    }

    func load() {
        let box = box, source = source
        Task.detached(priority: .userInitiated) {
            let others = Importer.elsewhere(than: box)
            let own = Importer.accounts(of: box)
            // Anything tied to a hidden box is left out altogether, so the list never hints that it exists.
            func hiddenTie(_ candidate: ImportCandidate) -> Bool {
                for owner in [others.accounts[candidate.account], others.sessions[candidate.id], others.folders[candidate.folder.path]] {
                    if let owner, owner.name == nil { return true }
                }
                return false
            }
            let found = Importer.candidates(source).filter { !hiddenTie($0) }
            let already = Set(Importer.records(box).map(\.session))
            let current = Importer.currentAccount(source)
            var sizes: [String: Int64] = [:]
            for candidate in found where candidate.scratch && candidate.folderExists {
                sizes[candidate.id] = Importer.copySize(of: candidate.folder)
            }
            let folderSizes = sizes
            await MainActor.run {
                self.elsewhere = others
                self.ownAccounts = own
                self.candidates = found
                self.imported = already
                self.currentAccount = current
                self.folderBytes = folderSizes
                self.phase = .choosing
            }
        }
    }

    func start() {
        let picked = candidates.filter { chosen.contains($0.id) && selectable($0) }
        guard !picked.isEmpty, phase == .choosing else { return }
        let box = box, source = source
        outcomes = []
        Task.detached(priority: .userInitiated) {
            for (index, candidate) in picked.enumerated() {
                await MainActor.run {
                    self.fraction = 0
                    self.phase = .running(title: candidate.title, index: index + 1, total: picked.count)
                }
                var outcome = Outcome(id: candidate.id, title: candidate.title)
                do {
                    let record = try Importer.run(candidate, into: box, source: source) { value in
                        Task { @MainActor in self.fraction = value }
                    }
                    outcome.folder = record.folder
                } catch {
                    outcome.problem = error.localizedDescription
                }
                let finished = outcome
                await MainActor.run {
                    self.outcomes.append(finished)
                    if finished.problem == nil { self.imported.insert(candidate.id) }
                }
            }
            await MainActor.run {
                self.chosen = []
                self.phase = .done
            }
        }
    }
}

/// Lets you pick sessions from the regular Claude app to copy into this box.
struct ImportSheet: View {
    @EnvironmentObject private var store: BoxStore
    @Environment(\.dismiss) private var dismiss
    let box: BoxProfile
    @StateObject private var model: ImportModel

    init(box: BoxProfile) {
        self.box = box
        _model = StateObject(wrappedValue: ImportModel(box: box))
    }

    private var tint: Color { Color(hex: box.colorHex) }
    private var busy: Bool {
        if case .running = model.phase { return true }
        return false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 14) {
                Image(systemName: "square.and.arrow.down.on.square")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(tint)
                    .frame(width: 46, height: 46)
                    .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: Radius.l, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text("Import into \(box.name)")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.4)
                        .foregroundStyle(Theme.text)
                    Text("Copies sessions from the regular Claude app into this box only. The originals stay as they are, and a session can be in one box only.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.dim)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.bottom, 18)

            content
                .frame(height: 360)
                .surface(Radius.m, fill: 0.035)

            footer.padding(.top, 18)
        }
        .padding(26)
        .frame(width: 600)
        .frosted()
        // The box's Code tab lists what was just imported, even if it was already open.
        .onChange(of: model.phase) { _, phase in
            if phase == .done { store.engines.session(for: box, mode: .code).importsChanged() }
        }
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled(busy)
        .onAppear { model.load() }
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .choosing:
            if model.candidates.isEmpty {
                message("No sessions found", "The regular Claude app has no Code sessions on this Mac.")
            } else {
                list
            }
        case .running(let title, let index, let total):
            VStack(spacing: 12) {
                Text("Copying \(title)")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
                ProgressView(value: model.fraction)
                    .tint(tint)
                    .frame(width: 300)
                Text(total > 1 ? "\(index) of \(total)  ·  keep GBox open until this finishes" : "Keep GBox open until this finishes")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.dim)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .done:
            results
        }
    }

    private func message(_ title: String, _ detail: String) -> some View {
        VStack(spacing: 6) {
            Text(title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.text)
            Text(detail).font(.system(size: 12.5)).foregroundStyle(Theme.dim).multilineTextAlignment(.center)
        }
        .padding(30)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(model.accounts, id: \.self) { account in
                    let rows = model.candidates.filter { $0.account == account }
                    accountHeader(account, rows: rows)
                    ForEach(rows) { row($0) }
                }
            }
            .padding(.vertical, 6)
        }
        .scrollIndicators(.never)
    }

    private func accountHeader(_ account: String, rows: [ImportCandidate]) -> some View {
        let blocked = model.accountOwner(account)
        let open = rows.filter(model.selectable)
        let allChosen = !open.isEmpty && open.allSatisfy { model.chosen.contains($0.id) }
        return HStack(spacing: 6) {
            Text("Account ending \(String(account.suffix(4)))")
                .foregroundStyle(Theme.dim)
            if let blocked {
                Text("· used by \(blocked), so it stays out of this box").foregroundStyle(Theme.warn)
            } else if model.ownAccounts.contains(account) {
                Text("· this box's account").foregroundStyle(Color(hex: box.colorHex))
            } else if account == model.currentAccount {
                Text("· signed in to the Claude app now").foregroundStyle(Theme.faint)
            }
            Spacer()
            if !open.isEmpty {
                Button(allChosen ? "Clear" : "Select all") {
                    for candidate in open {
                        if allChosen { model.chosen.remove(candidate.id) } else { model.chosen.insert(candidate.id) }
                    }
                }
                .buttonStyle(TextLinkStyle())
            }
        }
        .font(.system(size: 11.5, weight: .medium))
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 6)
    }

    private func row(_ candidate: ImportCandidate) -> some View {
        let done = model.imported.contains(candidate.id)
        let open = model.selectable(candidate)
        let on = model.chosen.contains(candidate.id)
        return Button {
            guard open else { return }
            if on { model.chosen.remove(candidate.id) } else { model.chosen.insert(candidate.id) }
        } label: {
            HStack(spacing: 11) {
                Image(systemName: done ? "checkmark.circle.fill" : (on ? "checkmark.square.fill" : "square"))
                    .font(.system(size: 14))
                    .foregroundStyle(done ? Theme.ok : (on ? tint : Theme.faint))
                    .frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(candidate.title)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(open || done ? Theme.text : Theme.faint)
                        .lineLimit(1)
                    Text(detail(candidate, done: done))
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                }
                Spacer(minLength: 10)
                Text(ByteCountFormatter.string(fromByteCount: model.bytes(candidate), countStyle: .file))
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.dim)
            }
            .padding(.horizontal, 14)
            .frame(height: 46)
            .background(on ? tint.opacity(0.10) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!open)
        .accessibilityLabel(candidate.title)
    }

    private func detail(_ candidate: ImportCandidate, done: Bool) -> String {
        if done { return "Already in this box" }
        if let holder = model.holder(candidate) { return "In \(holder), so it can't be in this box too" }
        let place = candidate.scratch ? "No folder" : Paths.tilde(candidate.folder)
        let when = candidate.lastActive.formatted(.relative(presentation: .named))
        return "\(place)  ·  last used \(when)" + (candidate.archived ? "  ·  archived" : "")
    }

    private var results: some View {
        let good = model.outcomes.filter { $0.problem == nil }
        let bad = model.outcomes.filter { $0.problem != nil }
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: bad.isEmpty ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                        .foregroundStyle(bad.isEmpty ? Theme.ok : Theme.warn)
                    Text(good.isEmpty ? "Nothing was imported"
                         : "Imported \(good.count) session\(good.count == 1 ? "" : "s") into \(box.name)")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.text)
                }
                .padding(14)
                Hairline()
                ForEach(model.outcomes) { outcome in
                    HStack(spacing: 10) {
                        Image(systemName: outcome.problem == nil ? "checkmark" : "xmark")
                            .font(.system(size: 10.5, weight: .bold))
                            .foregroundStyle(outcome.problem == nil ? Theme.ok : Theme.danger)
                            .frame(width: 18)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(outcome.title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                            if let problem = outcome.problem {
                                Text(problem).font(.system(size: 11.5)).foregroundStyle(Theme.dim).lineLimit(2)
                            }
                        }
                        Spacer(minLength: 10)
                        if let folder = outcome.folder {
                            Button("Open in Code") { open(outcome.id, in: folder) }
                                .buttonStyle(TextLinkStyle(color: tint))
                        }
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                }
                if !good.isEmpty {
                    Text("Find them any time in this box's Code tab, under Recents.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                        .lineSpacing(2)
                        .padding(14)
                }
            }
        }
        .scrollIndicators(.never)
    }

    private var footer: some View {
        HStack(spacing: 10) {
            if model.phase == .choosing, !model.chosen.isEmpty {
                Text("\(model.chosen.count) selected  ·  \(ByteCountFormatter.string(fromByteCount: model.chosenBytes, countStyle: .file))")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.dim)
            }
            Spacer()
            if model.phase == .done {
                Button("Import more") { model.phase = .choosing }
                    .buttonStyle(OutlineButtonStyle())
                Button("Done") { dismiss() }
                    .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                    .keyboardShortcut(.defaultAction)
            } else {
                Button("Cancel") { dismiss() }
                    .buttonStyle(OutlineButtonStyle())
                    .keyboardShortcut(.cancelAction)
                    .disabled(busy)
                Button("Import") { model.start() }
                    .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                    .keyboardShortcut(.defaultAction)
                    .disabled(model.phase != .choosing || model.chosen.isEmpty)
            }
        }
    }

    private func open(_ session: String, in folder: String) {
        store.engines.session(for: box, mode: .code).reopen(session, in: folder)
        store.tabs[box.id] = .code
        dismiss()
    }
}
