import AppKit
import SwiftUI

/// Built-in Chat or Code for one box, running on that box's own engine: Claude Code, or Codex.
struct EnginePane: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let mode: EngineMode

    var body: some View {
        EngineBody(box: box, mode: mode,
                   session: store.engines.session(for: box, mode: mode),
                   auth: store.engines.auth(for: box))
    }
}

private struct EngineBody: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let mode: EngineMode
    @ObservedObject var session: EngineSession
    @ObservedObject var auth: EngineAuth
    @AppStorage("gbox.engineSidebar") private var showSidebar = true
    /// Goes up each time a turn ends, so an open preview shows the newest version.
    @State private var turnsDone = 0

    private var tint: Color { Color(hex: box.colorHex) }
    private var previewing: PreviewTarget? { auth.isSignedIn && !session.isEmpty ? session.preview : nil }

    var body: some View {
        GeometryReader { space in
            // The preview takes a share of the width. If that leaves too little for the conversation,
            // the Recents sidebar steps aside while the preview is open.
            let panel = previewing == nil ? 0 : min(620, max(320, space.size.width * 0.45))
            let roomForSidebar = previewing == nil || space.size.width - panel - 300 >= 480
            HStack(spacing: 0) {
                if showSidebar, auth.isSignedIn, roomForSidebar {
                    EngineSidebar(box: box, mode: mode, session: session, auth: auth)
                        .transition(.move(edge: .leading).combined(with: .opacity))
                    Rectangle().fill(Theme.line).frame(width: 1)
                }
                VStack(spacing: 0) {
                    if auth.isSignedIn {
                        EngineHeader(box: box, mode: mode, session: session, showSidebar: $showSidebar)
                    }
                    content.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .frame(minWidth: 0, maxWidth: .infinity)
                .clipped()
                if let target = previewing {
                    Rectangle().fill(Theme.line).frame(width: 1)
                    PreviewPanel(target: target, tint: tint, version: turnsDone) {
                        withAnimation(Motion.snap) { session.preview = nil }
                    }
                    .frame(width: panel)
                    .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
        }
        .environment(\.showPreview) { target in
            withAnimation(Motion.snap) { session.preview = target }
        }
        .onChange(of: session.busy) { _, busy in
            if !busy { turnsDone += 1 }
        }
        // Runs for every box and tab this view is shown for, not just the first.
        .task(id: "\(box.id.uuidString)|\(mode.rawValue)") {
            auth.refresh()
            if auth.isSignedIn { session.warmUp() }
        }
        .onChange(of: auth.state) { _, new in
            if case .signedIn = new { session.warmUp() }
        }
    }

    @ViewBuilder private var content: some View {
        switch auth.state {
        case .checking:
            ProgressView().controlSize(.small)
        case .noEngine:
            Card(symbol: "shippingbox", tint: tint,
                 title: "\(box.kind.engineName) isn't on this Mac yet",
                 detail: box.kind == .codex
                    ? "GBox runs this box's Chat and Code on Codex, which comes with the ChatGPT desktop app. Install it from chatgpt.com/download, then come back."
                    : "GBox runs Chat and Code on Claude Code. Open the Claude desktop app's Code tab once so it downloads, then come back.") {
                Button("Check again") { auth.refresh() }
                    .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
            }
        case .signedOut, .signingIn:
            Card(symbol: "person.crop.circle.badge.checkmark", tint: tint,
                 title: "Sign in \(box.kind.name) for \(box.name)",
                 detail: box.kind == .codex
                    ? "One ChatGPT sign-in powers Chat, Code, the terminal command and the desktop app in this box. It happens inside the box, so only this box's account is used."
                    : "One sign-in powers Chat and Code in this box. It happens inside the box, never in your browser, so only this box's account is used.") {
                if let problem = auth.signInProblem, auth.state != .signingIn {
                    Text("That sign-in didn't go through: \(problem)")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.warn)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 380)
                        .padding(.bottom, 4)
                }
                if auth.state == .signingIn {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for you to approve…").font(.system(size: 13)).foregroundStyle(Theme.dim)
                        Button("Cancel") { store.cancelEngineSignIn(box) }.buttonStyle(TextLinkStyle())
                    }
                } else {
                    Button("Sign in") { store.signInEngine(box, returnTo: mode == .chat ? .chat : .code) }
                        .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                }
            }
        case .signedIn:
            if session.folder == nil {
                Card(symbol: "folder", tint: tint,
                     title: "Choose a folder to work in",
                     detail: "\(box.kind.engineName) reads and edits files in the folder you pick. Drop a folder here, or choose one. You can change it at any time.") {
                    VStack(spacing: 14) {
                        Button("Choose folder…") { FolderPicker.pick { session.setFolder($0) } }
                            .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                        ForEach(session.otherFolders.prefix(4), id: \.path) { folder in
                            Button { session.setFolder(folder) } label: {
                                HStack(spacing: 7) {
                                    Image(systemName: "clock.arrow.circlepath").font(.system(size: 11))
                                    Text(Paths.tilde(folder)).font(.system(size: 12.5)).lineLimit(1).truncationMode(.head)
                                }
                                .foregroundStyle(Theme.dim)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .dropDestination(for: URL.self) { urls, _ in
                    guard let folder = urls.first(where: { $0.hasDirectoryPath }) else { return false }
                    session.setFolder(folder)
                    return true
                }
            } else {
                Conversation(box: box, mode: mode, session: session)
            }
        }
    }
}

/// The slim bar above a conversation: sidebar toggle, what it's about, and for Code the folder it works in.
private struct EngineHeader: View {
    let box: BoxProfile
    let mode: EngineMode
    @ObservedObject var session: EngineSession
    @Binding var showSidebar: Bool

    var body: some View {
        HStack(spacing: 10) {
            Button { withAnimation(Motion.snap) { showSidebar.toggle() } } label: {
                Image(systemName: "sidebar.left").font(.system(size: 13))
            }
            .buttonStyle(IconButtonStyle(ink: .onDark))
            .help(showSidebar ? "Hide conversations" : "Show conversations")
            Text(session.title ?? (mode == .chat ? "New chat" : "New session"))
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(session.title == nil ? Theme.faint : Theme.dim)
                .lineLimit(1)
                .truncationMode(.tail)
            Spacer(minLength: 8)
            if mode == .code, let folder = session.folder {
                Menu {
                    Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([folder]) }
                    Button("Copy path") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(folder.path, forType: .string)
                    }
                    Divider()
                    ForEach(session.otherFolders, id: \.path) { other in
                        Button(Paths.tilde(other)) { session.setFolder(other) }
                    }
                    Button("Change folder…") { FolderPicker.pick { session.setFolder($0) } }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "folder").font(.system(size: 10.5))
                        Text(folder.lastPathComponent).font(.system(size: 12, weight: .medium)).lineLimit(1)
                        if let branch = GitInfo.branch(of: folder) {
                            Image(systemName: "arrow.triangle.branch").font(.system(size: 9.5)).foregroundStyle(Theme.faint)
                            Text(branch).font(.system(size: 12, design: .monospaced)).foregroundStyle(Theme.faint).lineLimit(1)
                        }
                    }
                    .foregroundStyle(Theme.dim)
                    .padding(.horizontal, 10)
                    .frame(height: 26)
                    .background(Color.white.opacity(0.065), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.06), lineWidth: 1))
                    .contentShape(Capsule())
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(Paths.tilde(folder))
            }
            if !session.isEmpty {
                Button { session.newConversation() } label: {
                    Image(systemName: "square.and.pencil").font(.system(size: 13))
                }
                .buttonStyle(IconButtonStyle(ink: .onDark))
                .help(mode == .chat ? "New chat  ⇧⌘N" : "New session  ⇧⌘N")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 40)
    }
}

enum GitInfo {
    /// The checked-out branch of a folder, read from its .git folder. Nil when it isn't a repository.
    static func branch(of folder: URL) -> String? {
        var dir = folder
        for _ in 0..<12 {
            let head = dir.appendingPathComponent(".git/HEAD")
            if let text = try? String(contentsOf: head, encoding: .utf8) {
                let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if line.hasPrefix("ref: refs/heads/") { return String(line.dropFirst(16)) }
                return line.isEmpty ? nil : String(line.prefix(7))
            }
            let parent = dir.deletingLastPathComponent()
            if parent.path == dir.path { break }
            dir = parent
        }
        return nil
    }
}

enum FolderPicker {
    static func pick(_ done: @escaping (URL) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Use this folder"
        if panel.runModal() == .OK, let url = panel.url { done(url) }
    }
}

private struct Card<Actions: View>: View {
    let symbol: String
    let tint: Color
    let title: String
    let detail: String
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        VStack(spacing: 0) {
            Image(systemName: symbol)
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: 64, height: 64)
                .background(LinearGradient(colors: [tint.opacity(0.22), tint.opacity(0.08)], startPoint: .top, endPoint: .bottom),
                            in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LinearGradient(colors: [tint.opacity(0.5), tint.opacity(0.08)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
                .shadow(color: tint.opacity(0.28), radius: 24, y: 8)
            Text(title)
                .font(.system(size: 24, weight: .semibold))
                .tracking(-0.5)
                .foregroundStyle(Theme.text)
                .padding(.top, 22)
            Text(detail)
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.dim)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .frame(maxWidth: 420)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 8)
            actions().padding(.top, 22)
        }
        .padding(40)
    }
}

// MARK: Sidebar

private struct EngineSidebar: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let mode: EngineMode
    @ObservedObject var session: EngineSession
    @ObservedObject var auth: EngineAuth
    @Namespace private var marks

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Color.clear.frame(height: 10)
            SidebarButton(symbol: "plus", title: mode == .chat ? "New chat" : "New session") {
                session.newConversation()
            }
            if mode == .code {
                SidebarButton(symbol: "folder", title: session.folder?.lastPathComponent ?? "Choose folder…",
                              trailing: "Change") {
                    FolderPicker.pick { session.setFolder($0) }
                }
                .help(session.folder.map { Paths.tilde($0) } ?? "")
            }
            Text("Recents")
                .eyebrow()
                .padding(.horizontal, 18)
                .padding(.top, 18)
                .padding(.bottom, 6)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    if session.recents.isEmpty {
                        Text(mode == .chat ? "Your chats in this box show up here." : "Sessions in this box show up here.")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.faint)
                            .padding(.horizontal, 18)
                            .padding(.top, 2)
                    }
                    ForEach(session.recents) { summary in
                        RecentRow(summary: summary, selected: summary.id == session.sessionID, showsFolder: mode == .code,
                                  marks: marks) {
                            session.resume(summary)
                        }
                        .transition(.opacity)
                    }
                }
                .animation(Motion.snap, value: session.sessionID)
                .animation(.easeOut(duration: 0.25), value: session.recents)
            }
            .scrollIndicators(.never)
            // Whatever changed while this was out of sight (an import, say) is listed on return.
            .onAppear { session.loadRecents() }
            Hairline()
            Menu {
                Button("Sign \(box.kind.name) out of this box") {
                    auth.signOut { store.engines.stop(box.id) }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "person.crop.circle.fill").font(.system(size: 14)).foregroundStyle(Theme.dim)
                    Text(accountName).font(.system(size: 12.5)).foregroundStyle(Theme.dim).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "ellipsis").font(.system(size: 11)).foregroundStyle(Theme.faint)
                }
                .padding(.horizontal, 16)
                .frame(height: 42)
                .contentShape(Rectangle())
            }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
        }
        .frame(width: 236)
        .background(Color.white.opacity(0.022))
    }

    private var accountName: String {
        if case .signedIn(let name) = auth.state, let name, !name.isEmpty { return name }
        return "Signed in"
    }
}

private struct SidebarButton: View {
    let symbol: String
    let title: String
    var trailing: String?
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: symbol).font(.system(size: 12.5)).foregroundStyle(Theme.dim).frame(width: 18)
                Text(title).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                Spacer(minLength: 4)
                if let trailing { Text(trailing).font(.system(size: 11.5)).foregroundStyle(Theme.faint) }
            }
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(Color.white.opacity(hovering ? 0.07 : 0), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
    }
}

private struct RecentRow: View {
    let summary: SessionSummary
    let selected: Bool
    var showsFolder = false
    var marks: Namespace.ID?
    let action: () -> Void
    @State private var hovering = false

    /// Where a Code session lives: its folder, or that it was imported.
    private var place: String? {
        guard showsFolder else { return nil }
        if summary.imported { return "Imported" }
        return summary.folder.map { ($0 as NSString).lastPathComponent }
    }

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(summary.title)
                    .font(.system(size: 12.5))
                    .foregroundStyle(selected ? Theme.text : Theme.dim)
                    .lineLimit(1)
                if let place {
                    HStack(spacing: 4) {
                        Image(systemName: summary.imported ? "square.and.arrow.down" : "folder")
                            .font(.system(size: 9))
                        Text(place).font(.system(size: 10.5)).lineLimit(1).truncationMode(.middle)
                    }
                    .foregroundStyle(Theme.faint)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 10)
            .frame(height: place == nil ? 30 : 42)
            .background(Color.white.opacity(hovering && !selected ? 0.05 : 0),
                        in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
            .background {
                // One highlight, which slides to the session you open.
                if selected {
                    let pill = RoundedRectangle(cornerRadius: Radius.row, style: .continuous)
                        .fill(Color.white.opacity(0.09))
                        .overlay(EdgeLight(radius: Radius.row, strength: 0.7))
                    if let marks { pill.matchedGeometryEffect(id: "session", in: marks) } else { pill }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help(tip)
    }

    private var tip: String {
        let when = summary.date.formatted(.relative(presentation: .named))
        guard showsFolder, let folder = summary.folder else { return when }
        return when + "\n" + Paths.tilde(URL(fileURLWithPath: folder))
    }
}

// MARK: Conversation

private struct Conversation: View {
    let box: BoxProfile
    let mode: EngineMode
    @ObservedObject var session: EngineSession

    private var tint: Color { Color(hex: box.colorHex) }

    var body: some View {
        VStack(spacing: 0) {
            if session.isEmpty {
                Spacer()
                VStack(spacing: 8) {
                    Text(mode == .chat ? "What can I help with?" : "What are we building?")
                        .font(.system(size: 32, weight: .semibold))
                        .tracking(-0.8)
                        .foregroundStyle(LinearGradient(colors: [Theme.text, Theme.text.opacity(0.68)],
                                                        startPoint: .top, endPoint: .bottom))
                    Text(mode == .chat
                         ? "\(box.kind.name) in \(box.name), with this box's tools and MCP servers."
                         : "\(box.kind.engineName) in \(session.folder.map { Paths.tilde($0) } ?? "")")
                        .font(.system(size: 13.5))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .padding(.bottom, 28)
                .padding(.horizontal, Self.margin)
                Composer(box: box, mode: mode, session: session)
                    .padding(.horizontal, Self.margin)
                if let failure = session.failure {
                    FailureLine(text: failure).padding(.top, 10).padding(.horizontal, Self.margin)
                }
                Spacer()
                Spacer()
            } else {
                Transcript(session: session, tint: tint)
                if !session.steps.isEmpty {
                    TaskCard(steps: session.steps, busy: session.busy, tint: tint)
                        .padding(.bottom, 10)
                        .padding(.horizontal, Self.margin)
                        .transition(.opacity)
                }
                if let ask = session.asks.first {
                    AskCard(ask: ask, session: session, hex: box.colorHex)
                        .id(ask.id)
                        .padding(.bottom, 10)
                        .padding(.horizontal, Self.margin)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                Composer(box: box, mode: mode, session: session)
                    .padding(.horizontal, Self.margin)
                    .padding(.bottom, 16)
            }
        }
        .frame(maxWidth: 780 + Self.margin * 2)
        .frame(maxWidth: .infinity)
        .animation(.easeOut(duration: 0.2), value: session.asks.first?.id)
        .animation(.easeOut(duration: 0.2), value: session.steps.isEmpty)
        .onExitCommand { session.interrupt() }
    }

    static let margin: CGFloat = 34
}

private struct FailureLine: View {
    let text: String
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11)).foregroundStyle(Theme.warn)
            Text(text).font(.system(size: 12.5)).foregroundStyle(Theme.dim).lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct Transcript: View {
    @ObservedObject var session: EngineSession
    let tint: Color

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    let segments = Segment.make(session.items, busy: session.busy, box: session.box, folder: session.folder)
                    ForEach(segments) { segment in
                        switch segment {
                        case .item(let item):
                            ItemRow(item: item, tint: tint).equatable()
                        case .gallery(_, let items):
                            PictureGallery(items: items, tint: tint).equatable()
                        case .built(_, let things):
                            BuiltStrip(things: things, tint: tint, box: session.box).equatable()
                        case .activity(_, let items):
                            ActivityRow(items: items, active: session.busy && segment.id == segments.last?.id,
                                        since: session.turnStarted, tint: tint)
                                .equatable()
                        }
                    }
                    if session.busy, session.asks.isEmpty, !(segments.last?.isActivity ?? false) {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.mini)
                            Text("Thinking…").font(.system(size: 12.5)).foregroundStyle(Theme.dim)
                            Elapsed(since: session.turnStarted)
                        }
                    }
                    if !session.busy, let seconds = session.lastTurnSeconds, seconds >= 3 {
                        Text("Worked for \(Elapsed.text(seconds))")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Theme.faint)
                    }
                    if let failure = session.failure { FailureLine(text: failure) }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.top, 10)
                .padding(.bottom, 14)
                .padding(.horizontal, Conversation.margin)
            }
            .scrollIndicators(.never)
            // Messages dissolve as they pass under the header and the message box, instead of being cut off.
            .mask(VStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 14)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 22)
            })
            .onChange(of: session.items) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: session.busy) { _, _ in
                DispatchQueue.main.async { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: session.asks.count) { _, _ in
                // The card takes room from the transcript; follow once it has.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                    withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo("end", anchor: .bottom) }
                }
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
        }
    }
}

/// The transcript, with each run of tool calls folded into one line.
private enum Segment: Identifiable {
    case item(EngineItem)
    case activity(String, [EngineItem])
    /// Pictures made one after another, laid out side by side.
    case gallery(String, [EngineItem])
    /// What a turn made that is worth a look: files, pages, tool screenshots.
    case built(String, [PreviewTarget])

    var id: String {
        switch self {
        case .item(let item): return item.id
        case .activity(let id, _): return id
        case .gallery(let id, _): return id
        case .built(let id, _): return id
        }
    }

    var isActivity: Bool {
        if case .activity = self { return true }
        return false
    }

    @MainActor
    static func make(_ items: [EngineItem], busy: Bool, box: BoxProfile, folder: URL?) -> [Segment] {
        var out: [Segment] = []
        var run: [EngineItem] = []
        var shots: [EngineItem] = []
        var turn: [EngineItem] = []
        var asked = ""
        func flush() {
            if let first = run.first { out.append(.activity("activity-" + first.id, run)) }
            run = []
            if let first = shots.first { out.append(.gallery("gallery-" + first.id, shots)) }
            shots = []
        }
        /// A turn ends where the next message from you begins, or at the end once the engine is idle.
        func closeTurn(last: Bool) {
            flush()
            defer { turn = [] }
            guard let first = turn.first, !(last && busy) else { return }
            let things = Built.things(in: turn, box: box, folder: folder, last: last, asked: asked)
            if !things.isEmpty { out.append(.built("built-" + first.id, things)) }
        }
        for item in items {
            switch item.kind {
            case .tool, .thinking:
                if !shots.isEmpty { flush() }
                run.append(item)
                turn.append(item)
            case .picture:
                if !run.isEmpty { flush() }
                shots.append(item)
                turn.append(item)
            case .user, .media:
                closeTurn(last: false)
                if case .user(let text) = item.kind { asked = text }
                out.append(.item(item))
            default:
                flush()
                out.append(.item(item))
                turn.append(item)
            }
        }
        closeTurn(last: true)
        return out
    }
}

/// A ticking "12s" / "3m 05s" since the turn began.
private struct Elapsed: View {
    let since: Date?

    static func text(_ seconds: Int) -> String {
        seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(String(format: "%02d", seconds % 60))s"
    }

    var body: some View {
        if let since {
            TimelineView(.periodic(from: since, by: 1)) { context in
                Text(Self.text(max(0, Int(context.date.timeIntervalSince(since)))))
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(Theme.faint)
            }
        }
    }
}

/// One line standing for a run of tool calls; click to see each step.
private struct ActivityRow: View, Equatable {
    let items: [EngineItem]
    let active: Bool
    let since: Date?
    let tint: Color
    @State private var open = false
    @State private var hovering = false

    static func == (a: ActivityRow, b: ActivityRow) -> Bool {
        a.items == b.items && a.active == b.active && a.since == b.since
    }

    var body: some View {
        let summary = Activity.summary(items, active: active)
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.easeOut(duration: 0.15)) { open.toggle() } } label: {
                HStack(spacing: 8) {
                    if active {
                        ProgressView().controlSize(.mini).frame(width: 14)
                    } else {
                        Image(systemName: summary.failed ? "exclamationmark.circle" : "checkmark.circle")
                            .font(.system(size: 12))
                            .foregroundStyle(summary.failed ? Theme.warn : Theme.faint)
                            .frame(width: 14)
                    }
                    Text(summary.text)
                        .font(.system(size: 13))
                        .foregroundStyle(hovering || active ? Theme.text.opacity(0.85) : Theme.dim)
                        .lineLimit(1)
                    if summary.added > 0 {
                        Text("+\(summary.added)").font(.system(size: 12.5, weight: .medium)).foregroundStyle(Theme.ok)
                    }
                    if summary.removed > 0 {
                        Text("−\(summary.removed)").font(.system(size: 12.5, weight: .medium)).foregroundStyle(Theme.danger)
                    }
                    if active { Elapsed(since: since) }
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            if open {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(items) { item in
                        switch item.kind {
                        case .tool(let call): ToolRow(call: call, tint: tint)
                        case .thinking(let text): ThinkingRow(text: text)
                        default: EmptyView()
                        }
                    }
                }
                .padding(.leading, 22)
                .transition(.opacity)
            }
        }
    }
}

/// Claude's own checklist for the job in hand, pinned above the message box.
private struct TaskCard: View {
    let steps: [TaskStep]
    let busy: Bool
    let tint: Color
    @State private var folded: Bool?

    private var done: Int { steps.filter { $0.status == "completed" }.count }
    private var isFolded: Bool { folded ?? (done == steps.count && !busy) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { withAnimation(.easeOut(duration: 0.15)) { folded = !isFolded } } label: {
                HStack(spacing: 8) {
                    Image(systemName: done == steps.count ? "checkmark.circle.fill" : "checklist")
                        .font(.system(size: 12))
                        .foregroundStyle(done == steps.count ? Theme.ok : Theme.dim)
                    Text(done == steps.count ? "All \(steps.count) steps done"
                         : (isFolded ? (steps.first { $0.status == "in_progress" }?.doing ?? "Tasks") : "Tasks"))
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text("\(done) of \(steps.count)").font(.system(size: 12)).foregroundStyle(Theme.faint)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                        .rotationEffect(.degrees(isFolded ? 0 : 90))
                }
                .padding(.horizontal, 14)
                .frame(height: 34)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if !isFolded {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(steps) { step in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            icon(step.status).frame(width: 15)
                            Text(step.status == "in_progress" ? step.doing : step.text)
                                .font(.system(size: 13.5))
                                .foregroundStyle(step.status == "in_progress" ? Theme.text : Theme.dim)
                                .strikethrough(false)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 13)
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .surface(Radius.l, fill: 0.04, lift: true)
    }

    @ViewBuilder private func icon(_ status: String) -> some View {
        switch status {
        case "completed":
            Image(systemName: "checkmark.circle.fill").font(.system(size: 13)).foregroundStyle(Theme.faint)
        case "in_progress":
            if busy {
                ProgressView().controlSize(.mini)
            } else {
                Image(systemName: "circle.lefthalf.filled").font(.system(size: 13)).foregroundStyle(tint)
            }
        default:
            Image(systemName: "circle.dashed").font(.system(size: 13)).foregroundStyle(Theme.faint)
        }
    }
}

private struct ItemRow: View, Equatable {
    let item: EngineItem
    let tint: Color

    var body: some View {
        switch item.kind {
        case .user(let text):
            HStack {
                Spacer(minLength: 60)
                Text(text)
                    .font(.system(size: 14))
                    .foregroundStyle(Theme.text)
                    .lineSpacing(4)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.white.opacity(0.085), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
                    .overlay(EdgeLight(radius: 17, strength: 0.8))
            }
        case .assistant(let text):
            ReplyRow(text: text)
        case .thinking(let text):
            ThinkingRow(text: text)
        case .tool(let call):
            ToolRow(call: call, tint: tint)
        case .media(let refs):
            HStack(alignment: .bottom, spacing: 8) {
                Spacer(minLength: 60)
                ForEach(refs) { ref in
                    if let data = ref.thumbnail, let image = NSImage(data: data) {
                        Image(nsImage: image)
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                            .frame(width: 96, height: 72)
                            .clipShape(RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Radius.m, style: .continuous).strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                            .help(ref.name)
                    } else {
                        HStack(spacing: 6) {
                            Image(systemName: "doc").font(.system(size: 11)).foregroundStyle(tint)
                            Text(ref.name).font(.system(size: 12.5)).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
                        }
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .frame(maxWidth: 220)
                        .fixedSize()
                        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                        .overlay(EdgeLight(radius: Radius.m, strength: 0.7))
                    }
                }
            }
            .padding(.bottom, -8)
        case .picture:
            PictureGallery(items: [item], tint: tint)
        case .notice(let text, let isError):
            HStack(spacing: 7) {
                if isError {
                    Image(systemName: "exclamationmark.circle.fill").font(.system(size: 12)).foregroundStyle(Theme.danger)
                }
                Text(text).font(.system(size: 12.5)).foregroundStyle(Theme.dim).textSelection(.enabled)
            }
        }
    }
}

// MARK: Pictures the engine made

/// Loads pictures at display size, off the main thread, and remembers them.
enum PictureLoader {
    private static let cache = NSCache<NSString, NSImage>()

    private static let shapes = NSCache<NSString, NSNumber>()

    static func cached(_ path: String) -> NSImage? { cache.object(forKey: path as NSString) }

    /// Width over height, read from the file's header alone, so a tile has its final
    /// size before the picture itself has loaded.
    static func shape(_ path: String) -> CGFloat? {
        if let hit = shapes.object(forKey: path as NSString) { return CGFloat(hit.doubleValue) }
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
              let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              var wide = (facts[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              var tall = (facts[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              wide > 0, tall > 0 else { return nil }
        if let turn = (facts[kCGImagePropertyOrientation] as? NSNumber)?.intValue, turn >= 5 { swap(&wide, &tall) }
        shapes.setObject(NSNumber(value: wide / tall), forKey: path as NSString)
        return CGFloat(wide / tall)
    }

    /// The picture at a size fit for looking at closely.
    static func full(_ path: String) async -> NSImage? {
        let drawn: CGImage? = await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                            kCGImageSourceCreateThumbnailWithTransform: true,
                                            kCGImageSourceThumbnailMaxPixelSize: 3200]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }.value
        guard let drawn else { return nil }
        return NSImage(cgImage: drawn, size: NSSize(width: drawn.width, height: drawn.height))
    }

    static func load(_ path: String) async -> NSImage? {
        if let hit = cached(path) { return hit }
        let drawn: CGImage? = await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                            kCGImageSourceCreateThumbnailWithTransform: true,
                                            kCGImageSourceThumbnailMaxPixelSize: 1100]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }.value
        guard let drawn else { return nil }
        let image = NSImage(cgImage: drawn, size: NSSize(width: drawn.width / 2, height: drawn.height / 2))
        cache.setObject(image, forKey: path as NSString)
        return image
    }
}

private struct PictureGallery: View, Equatable {
    let items: [EngineItem]
    let tint: Color

    static func == (a: PictureGallery, b: PictureGallery) -> Bool { a.items == b.items }

    var body: some View {
        TileGrid(least: 190, most: 330, gap: 10) {
            ForEach(items) { item in
                if case .picture(let picture) = item.kind {
                    PictureTile(picture: picture, tint: tint)
                }
            }
        }
    }
}

/// What a turn made, under its reply: pictures full size, everything else as a card that opens the preview.
private struct BuiltStrip: View, Equatable {
    let things: [PreviewTarget]
    let tint: Color
    let box: BoxProfile

    static func == (a: BuiltStrip, b: BuiltStrip) -> Bool { a.things == b.things && a.box.id == b.box.id }

    var body: some View {
        let shots = things.filter { $0.isPicture || $0.isRemote }
        let rest = things.filter { !$0.isPicture && !$0.isRemote }
        VStack(alignment: .leading, spacing: 10) {
            if !shots.isEmpty {
                TileGrid(least: 190, most: 330, gap: 10) {
                    ForEach(shots) { shot in
                        if case .remote(let url, let known) = shot {
                            WebPictureTile(url: url, known: known, box: box, tint: tint)
                        } else {
                            PictureTile(picture: PictureRef(path: shot.url.path), tint: tint)
                        }
                    }
                }
            }
            if !rest.isEmpty {
                TileGrid(least: 220, most: 320, gap: 8) {
                    ForEach(rest) { thing in
                        FileCard(target: thing, tint: tint)
                    }
                }
            }
        }
    }
}

/// A picture on the web that the reply links to. It loads by itself when the address was already in
/// what you typed or what a tool brought back, or when this box is set to always show them;
/// otherwise it waits for a click, since loading it tells that site you looked.
private struct WebPictureTile: View {
    let url: URL
    let known: Bool
    let box: BoxProfile
    let tint: Color
    @EnvironmentObject private var store: BoxStore
    @State private var path: String?
    @State private var loading = false
    @State private var problem: String?
    @State private var hovering = false

    private var always: Bool { store.boxes.first { $0.id == box.id }?.webPictures == true }
    private var site: String { url.host ?? "the web" }

    var body: some View {
        Group {
            if let path {
                PictureTile(picture: PictureRef(path: path, caption: "From \(site)"), tint: tint)
            } else {
                waiting
            }
        }
        .contextMenu {
            Button(always ? "Ask Before Showing Web Pictures in This Box" : "Always Show Web Pictures in This Box") {
                store.setWebPictures(box, always: !always)
            }
            Button("Open Link in Browser") { NSWorkspace.shared.open(url) }
            Button("Copy Link") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(url.absoluteString, forType: .string)
            }
        }
        .task(id: "\(url.absoluteString)|\(always)") {
            if path == nil { path = WebPictures.kept(url, box: box) }
            if path == nil, known || always { await load() }
        }
    }

    private var waiting: some View {
        VStack(spacing: 8) {
            if loading {
                ProgressView().controlSize(.small)
                Text("Loading from \(site)…").font(.system(size: 12)).foregroundStyle(Theme.dim).lineLimit(1)
            } else {
                Image(systemName: problem == nil ? "photo" : "photo.badge.exclamationmark")
                    .font(.system(size: 17))
                    .foregroundStyle(Theme.faint)
                Text(problem ?? "Picture on \(site)")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if problem == nil {
                    HStack(spacing: 6) {
                        Button("Show") { Task { await load() } }
                            .buttonStyle(PillStyle(tint: tint, strong: true))
                        Button("Always in this box") { store.setWebPictures(box, always: true) }
                            .buttonStyle(PillStyle(tint: tint, strong: false))
                    }
                    Text("Loading it tells that site you looked.")
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.faint)
                } else {
                    Button("Open link") { NSWorkspace.shared.open(url) }
                        .buttonStyle(PillStyle(tint: tint, strong: false))
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .frame(minHeight: 128)
        .background(Color.white.opacity(0.045), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
        .overlay(EdgeLight(radius: Radius.m, strength: 0.7))
        .help(url.absoluteString)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Picture on \(site)")
    }

    private func load() async {
        guard !loading else { return }
        loading = true
        problem = nil
        switch await WebPictures.load(url, box: box) {
        case .success(let file): withAnimation(Motion.snap) { path = file }
        case .failure(let trouble): problem = trouble.text
        }
        loading = false
    }
}

private struct PillStyle: ButtonStyle {
    let tint: Color
    let strong: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 11.5, weight: .medium))
            .foregroundStyle(strong ? Theme.text : Theme.dim)
            .padding(.horizontal, 10)
            .frame(height: 22)
            .background((strong ? tint.opacity(0.32) : Color.white.opacity(0.07)), in: Capsule())
            .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 0.5))
            .opacity(configuration.isPressed ? 0.7 : 1)
            .contentShape(Capsule())
    }
}

/// A file or page a turn made. Click to look at it beside the conversation.
private struct FileCard: View {
    let target: PreviewTarget
    let tint: Color
    @State private var hovering = false
    @Environment(\.showPreview) private var showPreview

    var body: some View {
        Button { showPreview(target) } label: {
            HStack(spacing: 10) {
                if target.isPage {
                    Image(systemName: "globe")
                        .font(.system(size: 15))
                        .foregroundStyle(tint)
                        .frame(width: 34, height: 34)
                        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                } else {
                    FileThumb(url: target.url)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(target.name)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(target.kind)
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Text("Preview")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(hovering ? tint : Theme.faint)
            }
            .padding(.horizontal, 10)
            .frame(height: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .surface(Radius.m, fill: hovering ? 0.07 : 0.045)
        .onHover { hovering = $0 }
        .onDrag { target.isPage ? NSItemProvider(object: target.url as NSURL) : (NSItemProvider(contentsOf: target.url) ?? NSItemProvider()) }
        .contextMenu {
            Button("Preview") { showPreview(target) }
            Button(target.isPage ? "Open in Browser" : "Open") { NSWorkspace.shared.open(target.url) }
            if !target.isPage {
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([target.url]) }
            }
        }
        .help(target.isPage ? target.url.absoluteString : Paths.tilde(target.url))
        .accessibilityLabel("Preview \(target.name)")
    }
}

/// One picture: click to open it, drag it out, or use the buttons that appear on hover.
private struct PictureTile: View {
    let picture: PictureRef
    let tint: Color
    @State private var image: NSImage?
    @State private var looked = false
    @State private var hovering = false
    @State private var copied = false
    @Environment(\.showPreview) private var showPreview

    private var url: URL? { picture.path.map { URL(fileURLWithPath: $0) } }
    private var shape: CGFloat {
        var ratio: CGFloat = 1.6
        if let image, image.size.height > 0 {
            ratio = image.size.width / image.size.height
        } else if let path = picture.path, let known = PictureLoader.shape(path) {
            ratio = known
        }
        return min(max(ratio, 0.55), 3.2)
    }
    private var note: String? {
        if let problem = picture.problem { return problem }
        if picture.running { return nil }
        return looked && image == nil ? "This picture's file is no longer there." : nil
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: Radius.m, style: .continuous).fill(Color.white.opacity(0.045))
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .padding(8)
            } else if let note {
                VStack(spacing: 7) {
                    Image(systemName: "photo").font(.system(size: 17)).foregroundStyle(Theme.faint)
                    Text(note).font(.system(size: 12)).foregroundStyle(Theme.dim).multilineTextAlignment(.center)
                }
                .padding(14)
            } else {
                VStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(picture.running ? "Making a picture…" : "Loading…").font(.system(size: 12)).foregroundStyle(Theme.dim)
                }
            }
        }
        .aspectRatio(shape, contentMode: .fit)
        .overlay(EdgeLight(radius: Radius.m, strength: 0.7))
        .overlay(alignment: .topTrailing) {
            if image != nil, hovering || copied {
                HStack(spacing: 2) {
                    tool(copied ? "checkmark" : "doc.on.doc", "Copy the picture") { copy() }
                    tool("folder", "Show in Finder") { if let url { NSWorkspace.shared.activateFileViewerSelecting([url]) } }
                    tool("arrow.up.right", "Open in its own app") { if let url { NSWorkspace.shared.open(url) } }
                }
                .padding(3)
                .background(Color.black.opacity(0.62), in: Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.12), lineWidth: 0.5))
                .padding(7)
                .transition(.opacity)
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
        .onHover { over in withAnimation(.easeOut(duration: 0.12)) { hovering = over } }
        .onTapGesture { if image != nil, let url { showPreview(.file(url)) } }
        .onDrag { url.flatMap { NSItemProvider(contentsOf: $0) } ?? NSItemProvider() }
        .contextMenu {
            if image != nil, let url {
                Button("Preview") { showPreview(.file(url)) }
                Button("Open") { NSWorkspace.shared.open(url) }
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                Button("Copy Picture") { copy() }
                if !picture.caption.isEmpty {
                    Divider()
                    Button("Copy What Was Drawn") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(picture.caption, forType: .string)
                    }
                }
            }
        }
        .help(picture.caption.isEmpty ? (url?.lastPathComponent ?? "") : picture.caption)
        .accessibilityLabel(picture.caption.isEmpty ? "Picture" : "Picture: \(picture.caption)")
        .task(id: picture.path) {
            guard let path = picture.path else { return }
            image = PictureLoader.cached(path)
            if image == nil { image = await PictureLoader.load(path) }
            looked = true
        }
    }

    private func tool(_ symbol: String, _ help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(symbol == "checkmark" ? Theme.ok : Theme.text)
                .frame(width: 24, height: 22)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private func copy() {
        guard let url else { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.declareTypes([.fileURL, .png], owner: nil)
        board.setString(url.absoluteString, forType: .fileURL)
        if let data = try? Data(contentsOf: url) { board.setData(data, forType: .png) }
        copied = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { copied = false }
    }
}

/// One piece of Claude's reply, with a copy button that appears in the margin on hover.
private struct ReplyRow: View {
    let text: String
    @State private var hovering = false
    @State private var copied = false

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            MarkdownView(text: text).equatable()
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                copied = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { copied = false }
            } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 10.5))
                    .foregroundStyle(copied ? Theme.ok : Theme.faint)
                    .frame(width: 22, height: 22)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Copy this reply")
            .opacity(hovering || copied ? 1 : 0)
        }
        .padding(.trailing, -28)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .contextMenu {
            Button("Copy reply") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
        }
    }
}

/// What a file edit takes out (red) and puts in (green).
struct DiffView: View {
    let path: String?
    let removed: String?
    let added: String?
    var limit = 60

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let path {
                Text(path)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(Theme.dim)
                    .lineLimit(1)
                    .truncationMode(.head)
                    .padding(.horizontal, 10)
                    .frame(height: 26)
                Hairline()
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.sign)
                            .foregroundStyle(row.color)
                            .frame(width: 10)
                        Text(row.text.isEmpty ? " " : row.text)
                            .foregroundStyle(Theme.text.opacity(0.92))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.system(size: 12, design: .monospaced))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 1.5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(row.color.opacity(row.sign == " " ? 0 : 0.13))
                }
            }
            .textSelection(.enabled)
            .padding(.vertical, 5)
        }
        .clipShape(RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
        .background(Color.black.opacity(0.25), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.row, style: .continuous).strokeBorder(Color.white.opacity(0.07), lineWidth: 1))
    }

    private struct Row {
        let sign: String
        let text: String
        let color: Color
    }

    private var rows: [Row] {
        var out: [Row] = []
        func add(_ text: String?, _ sign: String, _ color: Color) {
            guard let text, !text.isEmpty else { return }
            let lines = text.components(separatedBy: "\n")
            for line in lines.prefix(limit) { out.append(Row(sign: sign, text: line, color: color)) }
            if lines.count > limit {
                out.append(Row(sign: " ", text: "… \(lines.count - limit) more lines", color: Theme.faint))
            }
        }
        add(removed, "−", Theme.danger)
        add(added, "+", Theme.ok)
        return out
    }
}

private struct ThinkingRow: View {
    let text: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { open.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text("Thinking")
                }
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.faint)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Text(text)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.dim)
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 15)
            }
        }
    }
}

private struct ToolRow: View {
    let call: ToolCall
    let tint: Color
    @State private var open = false

    private var symbol: String {
        if call.isMCP { return "puzzlepiece.extension.fill" }
        switch call.name {
        case "Bash": return "terminal.fill"
        case "Read": return "doc.text"
        case "Edit", "Write", "NotebookEdit", "MultiEdit": return "pencil"
        case "Grep", "Glob": return "magnifyingglass"
        case "WebFetch", "WebSearch": return "globe"
        case "Task", "Agent": return "person.2.fill"
        default: return "wrench.and.screwdriver.fill"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { open.toggle() } label: {
                HStack(spacing: 9) {
                    Image(systemName: symbol)
                        .font(.system(size: 11))
                        .foregroundStyle(tint)
                        .frame(width: 16)
                    Text(call.title)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Text(call.path.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? call.summary)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                        .truncationMode(call.path == nil ? .tail : .head)
                    Spacer(minLength: 6)
                    if call.running {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: call.isError ? "xmark.circle.fill" : "checkmark")
                            .font(.system(size: call.isError ? 12 : 10, weight: .semibold))
                            .foregroundStyle(call.isError ? Theme.danger : Theme.faint)
                    }
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .padding(.horizontal, 12)
                .frame(height: 36)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Hairline()
                VStack(alignment: .leading, spacing: 10) {
                    if call.removed != nil || call.added != nil {
                        DiffView(path: nil, removed: call.removed, added: call.added)
                    } else if !call.input.isEmpty {
                        mono("Input", call.input)
                    }
                    if let result = call.result, !result.isEmpty { mono(call.isError ? "Error" : "Result", result) }
                    if !call.pictures.isEmpty {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 170, maximum: 300), spacing: 8, alignment: .topLeading)],
                                  alignment: .leading, spacing: 8) {
                            ForEach(call.pictures, id: \.self) { path in
                                PictureTile(picture: PictureRef(path: path), tint: tint)
                            }
                        }
                    }
                }
                .padding(12)
            }
        }
        .surface(Radius.m, fill: 0.035)
    }

    private func mono(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(Theme.faint)
            Text(text)
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(Theme.dim)
                .lineSpacing(2)
                .lineLimit(40)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: Claude asks first

private struct AskCard: View {
    let ask: PermissionAsk
    @ObservedObject var session: EngineSession
    let hex: String
    @State private var picks: [Int: Set<String>] = [:]
    @State private var typed: [Int: String] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if ask.questions.isEmpty { permission } else { questions }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(hex: hex).opacity(0.10), in: RoundedRectangle(cornerRadius: Radius.l, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.l, style: .continuous).strokeBorder(Color(hex: hex).opacity(0.3), lineWidth: 1))
    }

    @ViewBuilder private var permission: some View {
        HStack(spacing: 8) {
            Image(systemName: "hand.raised.fill").font(.system(size: 12)).foregroundStyle(Color(hex: hex))
            Text(ask.headline ?? "\(session.box.kind.name) wants to use \(ask.title)")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(Theme.text)
        }
        let edit = ToolText.edit(name: ask.toolName, input: ask.input)
        if edit.removed != nil || edit.added != nil {
            DiffView(path: edit.path, removed: edit.removed, added: edit.added, limit: 14)
        } else if !ask.detail.isEmpty {
            Text(ask.detail)
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(Theme.dim)
                .lineLimit(10)
                .textSelection(.enabled)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.black.opacity(0.22), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
        }
        HStack(spacing: 10) {
            Button("Deny") { session.deny(ask) }
                .buttonStyle(OutlineButtonStyle(compact: true))
            Spacer()
            if !ask.suggestions.isEmpty {
                Button("Always allow") { session.allow(ask, always: true) }
                    .buttonStyle(OutlineButtonStyle(compact: true))
                    .help(session.box.kind == .codex ? "Allow now and stop asking for the rest of this conversation"
                                                     : "Allow now and stop asking for this in this box")
            }
            Button("Allow") { session.allow(ask) }
                .buttonStyle(PrimaryButtonStyle(hex: hex, compact: true))
        }
    }

    @ViewBuilder private var questions: some View {
        ForEach(ask.questions) { question in
            VStack(alignment: .leading, spacing: 8) {
                Text(question.text)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
                if question.options.isEmpty {
                    // Nothing to pick from: the answer is typed.
                    TextField("Your answer", text: Binding(
                        get: { typed[question.id] ?? "" },
                        set: { typed[question.id] = $0; picks[question.id] = $0.trimmingCharacters(in: .whitespaces).isEmpty ? [] : [$0] }))
                        .textFieldStyle(.plain)
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.text)
                        .padding(.horizontal, 10)
                        .frame(height: 30)
                        .background(Color.black.opacity(0.22), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
                }
                ForEach(Array(question.options.enumerated()), id: \.offset) { _, option in
                    let chosen = picks[question.id]?.contains(option.label) == true
                    Button {
                        var set = picks[question.id] ?? []
                        if question.multi {
                            if chosen { set.remove(option.label) } else { set.insert(option.label) }
                        } else {
                            set = [option.label]
                        }
                        picks[question.id] = set
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 9) {
                            Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 12))
                                .foregroundStyle(chosen ? Color(hex: hex) : Theme.faint)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text)
                                if !option.detail.isEmpty {
                                    Text(option.detail).font(.system(size: 12)).foregroundStyle(Theme.dim)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(9)
                        .background(Color.white.opacity(chosen ? 0.08 : 0.03), in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        HStack {
            Button("Skip") { session.deny(ask) }
                .buttonStyle(OutlineButtonStyle(compact: true))
            Spacer()
            Button("Send answer") {
                var answers: [String: String] = [:]
                for question in ask.questions {
                    answers[question.text] = (picks[question.id] ?? []).sorted().joined(separator: ", ")
                }
                session.allow(ask, answers: answers)
            }
            .buttonStyle(PrimaryButtonStyle(hex: hex, compact: true))
            .disabled(ask.questions.contains { (picks[$0.id] ?? []).isEmpty })
        }
    }
}

// MARK: Composer

private struct Composer: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let mode: EngineMode
    @ObservedObject var session: EngineSession
    @State private var draft = ""
    @State private var showMCP = false
    @State private var showUsage = false
    @State private var dropping = false
    @State private var attachments: [Attachment] = []
    @State private var pick = 0
    @State private var fileHits: [String] = []
    @State private var dismissed = false
    @State private var keys = KeyTap()
    @FocusState private var focused: Bool

    private var tint: Color { Color(hex: box.colorHex) }
    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
    }

    /// What is being typed after an "@" at the end of the message, if anything.
    private var mention: String? {
        guard let last = draft.split(omittingEmptySubsequences: false, whereSeparator: { $0 == " " || $0 == "\n" }).last,
              last.hasPrefix("@") else { return nil }
        return String(last.dropFirst())
    }

    private var suggestions: [Suggestion] {
        if dismissed { return [] }
        let commands = session.commandMatches(draft)
        if !commands.isEmpty {
            return commands.map { Suggestion(id: "/" + $0.name, title: "/" + $0.name, hint: $0.hint, detail: $0.detail, symbol: nil) }
        }
        if mention != nil {
            return fileHits.map {
                Suggestion(id: "@" + $0, title: $0, hint: "", detail: "", symbol: $0.hasSuffix("/") ? "folder" : "doc")
            }
        }
        return []
    }

    private static let efforts = ["low": "Low", "medium": "Medium", "high": "High", "xhigh": "Extra high", "max": "Max"]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { attachment in
                            AttachmentChip(attachment: attachment, tint: tint) {
                                attachments.removeAll { $0.id == attachment.id }
                            }
                        }
                    }
                    .padding(.top, 4)
                    .padding(.trailing, 4)
                }
            }
            TextField(mode == .chat ? "Message \(box.kind.name)" : "Describe what to build or fix", text: $draft, axis: .vertical)
                .textFieldStyle(.plain)
                .font(.system(size: 14.5))
                .foregroundStyle(Theme.text)
                .lineLimit(1...10)
                .focused($focused)
                .onSubmit(send)
            HStack(spacing: 6) {
                Button(action: chooseFiles) {
                    Image(systemName: "paperclip")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.dim)
                        .frame(width: 26, height: 26)
                        .background(Color.white.opacity(0.06), in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Attach images or files  ·  you can also paste or drop them")
                .accessibilityLabel("Attach files")
                if !session.models.isEmpty {
                    Menu {
                        Picker("Model", selection: Binding(
                            get: { session.modelMenu.first { session.isCurrent($0) }?.value ?? "" },
                            set: { session.choose(model: $0) })) {
                            ForEach(session.modelMenu) { choice in
                                Text(choice.name).tag(choice.value)
                            }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                        if !session.effortLevels.isEmpty {
                            Divider()
                            Picker("Effort", selection: Binding(
                                get: { session.effort ?? "" },
                                set: { session.choose(effort: $0) })) {
                                ForEach(session.effortLevels, id: \.self) { level in
                                    Text(Self.efforts[level] ?? level.capitalized).tag(level)
                                }
                            }
                            .pickerStyle(.menu)
                        }
                    } label: {
                        Chip(symbol: "sparkle", text: session.currentModelName,
                             note: session.effort.map { Self.efforts[$0] ?? $0.capitalized })
                    }
                    .menuStyle(.button)
                    .buttonStyle(.plain)
                    .menuIndicator(.hidden)
                    .fixedSize()
                    .help("Model and effort for this conversation")
                }
                Menu {
                    Picker("Mode", selection: Binding(
                        get: { session.permissionMode },
                        set: { session.choose(permissionMode: $0) })) {
                        ForEach(session.modeChoices, id: \.value) { choice in
                            Text(choice.name).tag(choice.value)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } label: {
                    Chip(symbol: ["auto", CodexModes.full].contains(session.permissionMode) ? "bolt"
                                 : (session.permissionMode == CodexModes.readOnly ? "eye" : "hand.raised"),
                         text: session.modeChoices.first { $0.value == session.permissionMode }?.name ?? "Ask before acting")
                }
                .menuStyle(.button)
                .buttonStyle(.plain)
                .menuIndicator(.hidden)
                .fixedSize()
                .help(box.kind == .codex ? "Read only: looks, never changes. Auto: works in this folder, asks before reaching outside it. Full access: never asks."
                                         : "How much Claude may do without asking")
                Button { showMCP.toggle() } label: {
                    Chip(symbol: "puzzlepiece.extension", text: mcpLabel, dot: mcpDot)
                }
                .buttonStyle(.plain)
                .help("MCP servers in this box")
                .popover(isPresented: $showMCP, arrowEdge: .top) {
                    MCPPanel(box: box, session: session)
                        .environmentObject(store)
                }
                Spacer(minLength: 4)
                if let used = session.limits.first.map({ $0.percent / 100 }) ?? session.contextUsed {
                    Button {
                        session.askUsage()
                        showUsage.toggle()
                    } label: {
                        ZStack {
                            Circle().stroke(Color.white.opacity(0.12), lineWidth: 2)
                            Circle().trim(from: 0, to: max(0.03, used))
                                .stroke(used > 0.85 ? Theme.warn : tint, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                                .rotationEffect(.degrees(-90))
                        }
                        .frame(width: 14, height: 14)
                        .padding(6)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Plan usage and conversation memory")
                    .popover(isPresented: $showUsage, arrowEdge: .top) {
                        UsagePanel(box: box, session: session)
                    }
                }
                if session.busy {
                    Button(action: session.interrupt) {
                        Image(systemName: "stop.fill")
                            .font(.system(size: 10))
                            .foregroundStyle(Theme.text)
                            .frame(width: 28, height: 28)
                            .background(Color.white.opacity(0.14), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .help("Stop")
                }
                Button(action: send) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(canSend ? Theme.ink(on: box.colorHex) : Theme.faint)
                        .frame(width: 28, height: 28)
                        .background {
                            if canSend {
                                Circle().fill(LinearGradient(colors: [Theme.shade(box.colorHex, 0.14), tint, Theme.shade(box.colorHex, -0.14)],
                                                             startPoint: .top, endPoint: .bottom))
                                    .overlay(Circle().strokeBorder(LinearGradient(colors: [Color.white.opacity(0.4), Color.white.opacity(0.04)],
                                                                                  startPoint: .top, endPoint: .bottom), lineWidth: 1))
                                    .shadow(color: tint.opacity(0.45), radius: 7, y: 2)
                            } else {
                                Circle().fill(Color.white.opacity(0.08))
                            }
                        }
                        .animation(Motion.snap, value: canSend)
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
                .help("Send  ⏎   ·   New line  ⌥⏎")
                .accessibilityLabel("Send")
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 11)
        .background(Color(hex: "202023"), in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
        .overlay(EdgeLight(radius: Radius.xl, strength: 1.1))
        // Focus is a soft ring of the box's colour, not a hard outline.
        .overlay(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous)
            .strokeBorder(tint.opacity(dropping ? 1 : (focused ? 0.36 : 0)), lineWidth: dropping ? 1.5 : 1))
        .shadow(color: tint.opacity(focused ? 0.10 : 0), radius: 24, y: 0)
        .shadow(color: .black.opacity(0.42), radius: 22, y: 10)
        .animation(.easeOut(duration: 0.2), value: focused)
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            guard !files.isEmpty else { return false }
            attach(files)
            return true
        } isTargeted: { dropping = $0 }
        .overlay(alignment: .top) {
            let rows = suggestions
            if !rows.isEmpty {
                // A zero-height strip along the top edge; the menu hangs off it and grows upward.
                Color.clear.frame(height: 0)
                    .overlay(alignment: .bottom) {
                        SuggestionMenu(rows: rows, selected: min(pick, rows.count - 1), tint: tint) { accept($0, send: true) }
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .offset(y: -8)
                    .transition(.opacity)
            }
        }
        .onChange(of: draft) { _, _ in
            pick = 0
            dismissed = false
            if let query = mention {
                session.suggestFiles(query) { hits in
                    if mention == query { fileHits = Array(hits.prefix(30)) }
                }
            } else if !fileHits.isEmpty {
                fileHits = []
            }
        }
        .onAppear {
            keys.handler = { event in handle(event) }
            keys.start()
        }
        .onDisappear { keys.stop() }
        .onAppear { DispatchQueue.main.async { focused = true } }
    }

    private var mcpLabel: String {
        let count = session.servers.count
        return count == 0 ? "MCP" : "MCP · \(count)"
    }

    private var mcpDot: Color? {
        if session.servers.isEmpty { return nil }
        if session.servers.contains(where: { $0.status == "failed" }) { return Theme.danger }
        if session.servers.contains(where: { $0.status == "needs-auth" }) { return Theme.warn }
        return session.servers.contains { $0.status == "connected" } ? Theme.ok : Theme.faint
    }

    private func send() {
        guard canSend else { return }
        session.send(draft, attachments: attachments)
        draft = ""
        attachments = []
    }

    private func attach(_ urls: [URL]) {
        for url in urls where !attachments.contains(where: { $0.url == url }) && attachments.count < 12 {
            attachments.append(Attachment.file(url))
        }
        focused = true
    }

    private func chooseFiles() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = mode == .code
        panel.allowsMultipleSelection = true
        panel.prompt = "Attach"
        if panel.runModal() == .OK { attach(panel.urls) }
    }

    /// Files or a picture on the clipboard become attachments; plain text pastes as usual.
    private func pasteAttachments() -> Bool {
        let board = NSPasteboard.general
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
            attach(urls)
            return true
        }
        guard board.string(forType: .string) == nil, let image = NSImage(pasteboard: board),
              let made = Attachment.picture(image, name: "Pasted image") else { return false }
        attachments.append(made)
        return true
    }

    /// Puts the highlighted suggestion into the message. A command that needs nothing more is sent at once.
    private func accept(_ row: Suggestion, send now: Bool) {
        if row.id.hasPrefix("/") {
            if now, row.hint.isEmpty {
                draft = ""
                session.send(row.title, attachments: [])
            } else {
                draft = row.title + " "
            }
        } else if let query = mention {
            draft = String(draft.dropLast(query.count)) + row.title + (row.title.hasSuffix("/") ? "" : " ")
        }
        pick = 0
    }

    /// Keys the message box doesn't handle itself: moving through suggestions, and pasting pictures.
    private func handle(_ event: NSEvent) -> Bool {
        guard focused, (event.window ?? NSApp.keyWindow)?.firstResponder is NSTextView else { return false }
        let command = event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
        if command, event.charactersIgnoringModifiers == "v" { return pasteAttachments() }
        let rows = suggestions
        guard !rows.isEmpty, event.modifierFlags.intersection([.command, .option, .control]).isEmpty else { return false }
        switch event.keyCode {
        case 125: pick = min(pick + 1, rows.count - 1)                      // down
        case 126: pick = max(pick - 1, 0)                                   // up
        case 48: accept(rows[min(pick, rows.count - 1)], send: false)       // tab
        case 36, 76: accept(rows[min(pick, rows.count - 1)], send: true)    // return
        case 53: dismissed = true                                           // escape
        default: return false
        }
        return true
    }
}

/// Watches key presses in this app's own windows while a message box is on screen.
private final class KeyTap {
    var handler: ((NSEvent) -> Bool)?
    private var monitor: Any?

    func start() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            (self?.handler?(event) ?? false) ? nil : event
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    deinit { stop() }
}

private struct Suggestion: Identifiable, Equatable {
    let id: String
    let title: String
    let hint: String
    let detail: String
    let symbol: String?
}

/// Slash commands or files, floating just above the message box.
private struct SuggestionMenu: View {
    let rows: [Suggestion]
    let selected: Int
    let tint: Color
    let onPick: (Suggestion) -> Void

    private static let visible = 7

    var body: some View {
        let first = max(0, min(selected - Self.visible / 2, rows.count - Self.visible))
        let shown = Array(rows.dropFirst(first).prefix(Self.visible))
        VStack(alignment: .leading, spacing: 1) {
            ForEach(shown) { row in
                let isSelected = row.id == rows[selected].id
                Button { onPick(row) } label: {
                    HStack(spacing: 8) {
                        if let symbol = row.symbol {
                            Image(systemName: symbol).font(.system(size: 11)).foregroundStyle(Theme.dim).frame(width: 16)
                        }
                        Text(row.title)
                            .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                            .foregroundStyle(Theme.text)
                            .lineLimit(1)
                            .truncationMode(.head)
                            .layoutPriority(2)
                        if !row.hint.isEmpty {
                            Text(row.hint)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(Theme.faint)
                                .lineLimit(1)
                                .layoutPriority(0)
                        }
                        Spacer(minLength: 8)
                        Text(row.detail)
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.dim)
                            .lineLimit(1)
                            .layoutPriority(1)
                    }
                    .padding(.horizontal, 10)
                    .frame(height: 30)
                    .background(isSelected ? tint.opacity(0.24) : Color.clear, in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if rows.count > Self.visible {
                Text("\(selected + 1) of \(rows.count)   ·   ↑↓ to move   ⇥ to fill in   ⏎ to run")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.faint)
                    .padding(.horizontal, 10)
                    .padding(.top, 5)
                    .padding(.bottom, 2)
            }
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: Radius.l, style: .continuous))
        .overlay(EdgeLight(radius: Radius.l, strength: 1.1))
        .shadow(color: .black.opacity(0.5), radius: 24, y: 12)
    }
}

/// An attachment waiting in the message box: a thumbnail for a picture, a named chip for a file.
private struct AttachmentChip: View {
    let attachment: Attachment
    let tint: Color
    let remove: () -> Void

    var body: some View {
        Group {
            if let data = attachment.thumbnail, let image = NSImage(data: data) {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .frame(width: 58, height: 58)
                    .clipShape(RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            } else {
                HStack(spacing: 7) {
                    Image(systemName: attachment.url?.hasDirectoryPath == true ? "folder" : "doc")
                        .font(.system(size: 12))
                        .foregroundStyle(tint)
                    Text(attachment.name)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .padding(.horizontal, 11)
                .frame(height: 34)
                .frame(maxWidth: 220)
                .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            }
        }
        .overlay(EdgeLight(radius: Radius.m, strength: 0.8))
        .overlay(alignment: .topTrailing) {
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.system(size: 7.5, weight: .bold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 16, height: 16)
                    .background(Color(hex: "3A3A3E"), in: Circle())
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.18), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .offset(x: 5, y: -5)
            .help("Remove")
        }
        .help(attachment.url?.path ?? attachment.name)
    }
}

private struct Chip: View {
    let symbol: String
    let text: String
    var note: String?
    var dot: Color?
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).font(.system(size: 10.5))
            Text(text).font(.system(size: 12)).lineLimit(1)
            if let note { Text(note).font(.system(size: 12)).foregroundStyle(Theme.faint).lineLimit(1) }
            if let dot { Circle().fill(dot).frame(width: 6, height: 6) }
        }
        .foregroundStyle(hovering ? Theme.text : Theme.dim)
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(Color.white.opacity(hovering ? 0.11 : 0.065), in: Capsule())
        .contentShape(Capsule())
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
    }
}

// MARK: Usage

/// The plan limits of the account this box is signed in to, and how full this conversation is.
private struct UsagePanel: View {
    let box: BoxProfile
    @ObservedObject var session: EngineSession

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                Text("Plan usage limits" + (session.plan.map { " · \($0)" } ?? ""))
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.dim)
                Spacer()
                Text(box.name).font(.system(size: 11.5)).foregroundStyle(Theme.faint)
            }
            if session.limits.isEmpty {
                Text("This account's plan limits aren't available yet. They show after the first message.")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(session.limits) { limit in
                bar(limit.label, note: limit.resetText, percent: limit.percent, warn: limit.percent > 85)
            }
            if let used = session.contextUsed {
                Hairline()
                bar("This conversation's memory", note: "", percent: used * 100, warn: used > 0.85)
            }
        }
        .padding(16)
        .frame(width: 340)
        .background(Theme.raised.opacity(0.35))
        .preferredColorScheme(.dark)
    }

    private func bar(_ label: String, note: String, percent: Double, warn: Bool) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                Text(label).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text)
                Spacer(minLength: 6)
                Text(note).font(.system(size: 12)).foregroundStyle(Theme.dim)
                Text("\(Int(percent.rounded()))%").font(.system(size: 12)).foregroundStyle(Theme.dim).monospacedDigit()
            }
            GeometryReader { geometry in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.white.opacity(0.10))
                    Capsule().fill(warn ? Theme.warn : Color(hex: box.colorHex))
                        .frame(width: max(4, geometry.size.width * percent / 100))
                }
            }
            .frame(height: 4)
        }
    }
}

// MARK: MCP

/// The MCP servers this box's Chat and Code can use, with one-click setup for ones found on this Mac.
struct MCPPanel: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    @ObservedObject var session: EngineSession
    @State private var saved: [String] = []
    @State private var name = ""
    @State private var command = ""
    @State private var working = false
    @State private var problem: String?

    private struct Row: Identifiable {
        let name: String
        let status: String
        var id: String { name }
    }

    private var rows: [Row] {
        var out = session.servers.map { Row(name: $0.name, status: $0.status) }
        for name in saved where !out.contains(where: { $0.name == name }) {
            out.append(Row(name: name, status: "saved"))
        }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("MCP servers in \(box.name)")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Theme.text)
            Text("Used by Chat and Code in this box only. Other boxes can't see them.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.dim)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 3)
                .padding(.bottom, 12)

            if rows.isEmpty {
                Text("None set up yet.").font(.system(size: 12.5)).foregroundStyle(Theme.faint).padding(.bottom, 4)
            }
            ForEach(rows) { row in
                HStack(spacing: 8) {
                    Circle().fill(color(row.status)).frame(width: 7, height: 7)
                    Text(row.name.replacingOccurrences(of: "_", with: " "))
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                    Text(label(row.status)).font(.system(size: 12)).foregroundStyle(Theme.dim)
                    Spacer(minLength: 6)
                    if saved.contains(row.name) {
                        Button("Remove") {
                            working = true
                            store.engines.removeMCP(box, name: row.name) { working = false; reload() }
                        }
                        .buttonStyle(TextLinkStyle(color: Theme.faint))
                    }
                }
                .frame(height: 28)
            }

            let suggestions = KnownMCP.available.filter { suggestion in !rows.contains { $0.name == suggestion.name } }
            if !suggestions.isEmpty {
                Hairline().padding(.vertical, 10)
                Text("FOUND ON THIS MAC").font(.system(size: 10.5, weight: .semibold)).kerning(0.6).foregroundStyle(Theme.faint)
                ForEach(suggestions) { suggestion in
                    HStack {
                        Image(systemName: "puzzlepiece.extension.fill").font(.system(size: 11)).foregroundStyle(Color(hex: box.colorHex))
                        Text(suggestion.label).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.text)
                        Spacer()
                        Button("Add to \(box.name)") { add(suggestion.name, suggestion.command) }
                            .buttonStyle(OutlineButtonStyle(compact: true))
                    }
                    .padding(.top, 8)
                }
            }

            Hairline().padding(.vertical, 12)
            Text("ADD ANOTHER").font(.system(size: 10.5, weight: .semibold)).kerning(0.6).foregroundStyle(Theme.faint)
            field("Name", text: $name).padding(.top, 8)
            field("Command that starts it, e.g. npx -y some-mcp", text: $command).padding(.top, 6)
            HStack {
                if let problem {
                    Text(problem).font(.system(size: 11.5)).foregroundStyle(Theme.danger).lineLimit(2)
                }
                Spacer()
                if working { ProgressView().controlSize(.small) }
                Button("Add") { add(name.trimmingCharacters(in: .whitespaces), KnownMCP.split(command)) }
                    .buttonStyle(PrimaryButtonStyle(hex: box.colorHex, compact: true))
                    .disabled(working || name.trimmingCharacters(in: .whitespaces).isEmpty || KnownMCP.split(command).isEmpty)
            }
            .padding(.top, 10)
        }
        .padding(16)
        .frame(width: 360)
        .background(Theme.raised.opacity(0.35))
        .preferredColorScheme(.dark)
        .onAppear(perform: reload)
    }

    private func field(_ placeholder: String, text: Binding<String>) -> some View {
        TextField(placeholder, text: text)
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 10)
            .frame(height: 30)
            .surface(Radius.row, fill: 0.05)
    }

    private func add(_ name: String, _ command: [String]) {
        working = true
        problem = nil
        store.engines.addMCP(box, name: name, command: command) { error in
            working = false
            problem = error
            if error == nil {
                self.name = ""
                self.command = ""
            }
            reload()
        }
    }

    private func reload() {
        saved = box.kind == .codex ? CodexRuntime.savedMCP(box).keys.sorted()
                                   : IsolationAudit.mcpServers(Paths.codeConfig(box)).keys.sorted()
    }

    private func color(_ status: String) -> Color {
        switch status {
        case "connected": return Theme.ok
        case "failed": return Theme.danger
        case "needs-auth": return Theme.warn
        default: return Theme.faint
        }
    }

    private func label(_ status: String) -> String {
        switch status {
        case "connected": return "Connected"
        case "failed": return "Couldn't start"
        case "needs-auth": return "Needs sign-in"
        case "pending": return "Starting…"
        case "disabled": return "Off"
        default: return "Saved"
        }
    }
}
