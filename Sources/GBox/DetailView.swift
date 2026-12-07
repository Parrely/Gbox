import AppKit
import SwiftUI

struct DetailView: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    @State private var copied = false
    @State private var showMCP = false
    @State private var showSecrets = false
    @State private var secretNames: [String] = []
    @State private var showImport = false
    @State private var importedCount = 0

    private var audit: [AuditItem] { store.audit(for: box) }
    private var extras: BoxExtras { store.extras[box.id] ?? BoxExtras() }
    private var snap: BoxSnapshot { store.snapshots[box.id] ?? BoxSnapshot() }
    private var chatSignedIn: Bool { store.chatStates[box.id]?.signedIn == true }
    private var isRunning: Bool { store.running[box.id] != nil }
    private var isLaunching: Bool { store.launching.contains(box.id) }
    private var tint: Color { Color(hex: box.colorHex) }
    private var shortcut: String? {
        guard let index = store.visibleBoxes.firstIndex(where: { $0.id == box.id }), index < 9 else { return nil }
        return "⌃⌘\(index + 1)"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                hero
                notices
                surfaces
                if box.kind == .claude, !snap.signedIn, isRunning || isLaunching {
                    SetupCard(box: box, isRunning: isRunning, isLaunching: isLaunching)
                        .padding(.bottom, 26)
                        .transition(.opacity)
                }
                if snap.usage != nil { usage }
                connectors
                secrets
                importing
                isolation
                rows
                manage
            }
            .padding(.horizontal, 40)
            .padding(.top, 30)
            .padding(.bottom, 26)
            .frame(maxWidth: 860, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(.easeOut(duration: 0.25), value: snap.signedIn)
            .animation(.easeOut(duration: 0.2), value: isRunning)
        }
        .scrollIndicators(.never)
    }

    // MARK: Hero

    private var hero: some View {
        HStack(spacing: 18) {
            BoxAvatar(box: box, size: 60)
                .shadow(color: tint.opacity(0.4), radius: 22, y: 8)
            VStack(alignment: .leading, spacing: 5) {
                Text(box.name)
                    .font(.system(size: 28, weight: .semibold))
                    .tracking(-0.6)
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
                HStack(spacing: 7) {
                    if audit.contains(where: { $0.state == .fail }) {
                        Image(systemName: "exclamationmark.shield.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(Theme.danger)
                        Text("Needs attention")
                            .foregroundStyle(Theme.text)
                        Text("· see Isolation below")
                            .foregroundStyle(Theme.dim)
                    } else {
                        Image(systemName: "lock.shield.fill")
                            .font(.system(size: 11))
                            .foregroundStyle(tint)
                        Text("Isolated box")
                            .foregroundStyle(Theme.text)
                        Text("· its own account, chats, MCP servers and \(box.kind.engineName)")
                            .foregroundStyle(Theme.dim)
                    }
                }
                .font(.system(size: 13))
            }
            Spacer(minLength: 0)
        }
        .padding(.bottom, 24)
    }

    // MARK: Notices

    @ViewBuilder private var notices: some View {
        let shared = store.boxesSharingAccount(with: box)
        if store.accountChanged(box) {
            Banner(color: Theme.danger, icon: "person.crop.circle.badge.exclamationmark.fill",
                   title: "\(box.name) is on a different account than it was set up with",
                   detail: "If you switched accounts on purpose, tell GBox to keep this one. If not, sign out of this box now: it may be on the wrong account.",
                   actionTitle: "Keep this account") { store.trustCurrentAccount(box) }
                .padding(.bottom, 20)
        }
        if !shared.isEmpty {
            Banner(color: Theme.danger, icon: "exclamationmark.triangle.fill",
                   title: "Same \(box.kind == .codex ? "ChatGPT" : "Claude") account as \(shared.map(\.name).joined(separator: " and "))",
                   detail: "These boxes are signed in to one account or organisation, so they can see the same chats. Sign out in the box that has the wrong account, then sign in again.")
                .padding(.bottom, 20)
        } else if store.freshlySignedIn.contains(box.id) {
            Banner(color: Theme.ok, icon: "checkmark.circle.fill",
                   title: "\(box.name)'s desktop app is signed in",
                   detail: "Its chats, Cowork and Code sessions stay in this box, on this account only.")
                .padding(.bottom, 20)
                .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }

    // MARK: The three ways into the box

    /// A Codex box's desktop app runs on the same sign-in as its Chat and Code.
    private var appReady: Bool { box.kind == .codex ? store.engineStates[box.id]?.signedIn == true : snap.signedIn }

    private var surfaces: some View {
        HStack(alignment: .top, spacing: 12) {
            EngineSurface(box: box, auth: store.engines.auth(for: box))
            SurfaceCard(symbol: "macwindow", tint: tint,
                        title: "Desktop app",
                        status: isLaunching ? ("Opening…", Theme.dim)
                            : isRunning ? ("Open", Theme.ok)
                            : store.appURL(for: box) == nil ? ("Not installed", Theme.faint)
                            : appReady ? ("Ready", Theme.dim) : ("Not set up", Theme.faint),
                        detail: box.kind == .codex
                            ? "The ChatGPT app with Codex, on this box's sign-in, settings and history."
                            : "Claude's own app, with Cowork and Code, running on this box.") {
                Button(isRunning ? "Switch to it" : (appReady || box.kind == .codex ? "Open" : "Set up")) { store.open(box) }
                    .buttonStyle(OutlineButtonStyle(compact: true))
                    .disabled(store.appURL(for: box) == nil || isLaunching)
                if isRunning {
                    Button("Quit") { store.quit(box) }
                        .buttonStyle(TextLinkStyle())
                }
            }
            SurfaceCard(symbol: "terminal.fill", tint: tint,
                        title: "Terminal",
                        status: (box.command, Theme.dim),
                        monoStatus: true,
                        detail: "\(box.kind.engineName) in your terminal, on this box's settings and history.") {
                Button("Open Terminal") { TerminalCommands.openInTerminal(box) }
                    .buttonStyle(OutlineButtonStyle(compact: true))
            }
        }
        .padding(.bottom, 26)
    }

    // MARK: Usage

    private var usage: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                SectionTitle("Usage")
                Spacer()
                if let asOf = snap.usage?.asOf {
                    Text("As of \(asOf.formatted(.relative(presentation: .named)))")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                }
            }
            .padding(.bottom, 10)
            Hairline()
            if let five = snap.usage?.fiveHour { UsageRow(label: "5-hour limit", percent: five, hex: box.colorHex) }
            if let week = snap.usage?.weekly { UsageRow(label: "Weekly limit", percent: week, hex: box.colorHex) }
        }
        .padding(.bottom, 26)
    }

    // MARK: Connectors & MCP

    private var connectors: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                SectionTitle("Connectors & MCP")
                Spacer()
                Text("Set up per box. Nothing here is shared.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.faint)
            }
            .padding(.bottom, 10)
            Hairline()
            InfoRow(label: "Chat & Code") {
                serverList(extras.codeMCP)
            } trailing: {
                Button("Manage") { showMCP = true }
                    .buttonStyle(TextLinkStyle())
                    .help("Add or remove MCP servers for this box's built-in Chat and Code")
                    .popover(isPresented: $showMCP, arrowEdge: .trailing) {
                        MCPPanel(box: box, session: store.engines.session(for: box, mode: .chat))
                            .environmentObject(store)
                    }
            }
            InfoRow(label: box.kind.webName) {
                Text("Connectors").foregroundStyle(Theme.text)
                Text("· tied to this box's \(box.kind == .codex ? "ChatGPT" : "Claude") account").foregroundStyle(Theme.dim)
            } trailing: {
                Button("Manage") {
                    let page = store.chat.controller(for: box)
                    page.open(page.connectors)
                    store.tabs[box.id] = .web
                }
                .buttonStyle(TextLinkStyle())
                .disabled(!chatSignedIn)
                .help(chatSignedIn ? "Open connector settings in this box's \(box.kind.webName)"
                                   : "Sign in to \(box.kind.webName) in this box first")
            }
            if box.kind == .codex {
                InfoRow(label: "App & Terminal") {
                    Text("Same MCP servers as Chat & Code").foregroundStyle(Theme.text)
                    Text("· one list for everything Codex in this box").foregroundStyle(Theme.dim)
                } trailing: {
                    Button("Edit config") { editCodexConfig() }
                        .buttonStyle(TextLinkStyle())
                        .help("Opens this box's own Codex config.toml")
                }
            } else {
                InfoRow(label: "Desktop app") {
                    serverList(extras.desktopMCP)
                } trailing: {
                    Button("Edit config") { editDesktopMCP() }
                        .buttonStyle(TextLinkStyle())
                        .help("Opens this box's own claude_desktop_config.json")
                }
            }
        }
        .padding(.bottom, 26)
    }

    // MARK: Secrets

    /// API keys and the like that this box hands to its own tools. No other box is ever given them.
    private var secrets: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                SectionTitle("Secrets")
                Spacer()
                Text("Handed to this box's own tools. No other box can read them.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.faint)
            }
            .padding(.bottom, 10)
            Hairline()
            InfoRow(label: "API keys") {
                if secretNames.isEmpty {
                    Text("None yet").foregroundStyle(Theme.dim)
                } else {
                    Text("\(secretNames.count) key\(secretNames.count == 1 ? "" : "s")").foregroundStyle(Theme.text)
                    Text("· " + secretNames.prefix(3).joined(separator: ", ") + (secretNames.count > 3 ? " +\(secretNames.count - 3)" : ""))
                        .foregroundStyle(Theme.dim)
                        .truncationMode(.tail)
                }
            } trailing: {
                Button(secretNames.isEmpty ? "Add" : "Manage") { showSecrets = true }
                    .buttonStyle(TextLinkStyle())
                    .help("Give this box a key, such as one an MCP server needs. Like a .env, for this box only.")
                    .popover(isPresented: $showSecrets, arrowEdge: .trailing) {
                        SecretsPanel(box: box) { secretNames = Secrets.load(box).map(\.name) }
                    }
            }
        }
        .padding(.bottom, 26)
        // Re-read for each box: this view is reused when you switch boxes.
        .task(id: box.id) { secretNames = Secrets.load(box).map(\.name) }
    }

    @ViewBuilder private func serverList(_ names: [String]) -> some View {
        if names.isEmpty {
            Text("No MCP servers yet").foregroundStyle(Theme.dim)
        } else {
            Text("\(names.count) MCP server\(names.count == 1 ? "" : "s")").foregroundStyle(Theme.text)
            Text("· " + names.prefix(4).joined(separator: ", ") + (names.count > 4 ? " +\(names.count - 4)" : ""))
                .foregroundStyle(Theme.dim)
                .truncationMode(.tail)
        }
    }

    private func editCodexConfig() {
        EngineRuntime.prepareFolders(box)
        NSWorkspace.shared.open([Paths.codexConfig(box)], withApplicationAt: URL(fileURLWithPath: "/System/Applications/TextEdit.app"),
                                configuration: NSWorkspace.OpenConfiguration())
    }

    private func editDesktopMCP() {
        let url = Paths.desktopMCPConfig(box)
        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) {
            try? fm.createDirectory(at: Paths.data(box), withIntermediateDirectories: true)
            try? Data("{\n  \"mcpServers\": {}\n}\n".utf8).write(to: url)
        }
        NSWorkspace.shared.open([url], withApplicationAt: URL(fileURLWithPath: "/System/Applications/TextEdit.app"),
                                configuration: NSWorkspace.OpenConfiguration())
    }

    // MARK: Import

    /// Every open box can import. What a box imports is copied into that box alone.
    @ViewBuilder private var importing: some View {
        if store.canImport(box) {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    SectionTitle("Import")
                    Spacer()
                    Text("Copied into this box only. Never shared with another box.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                }
                .padding(.bottom, 10)
                Hairline()
                InfoRow(label: "Regular Claude app") {
                    if importedCount == 0 {
                        Text("Bring over your existing Code sessions").foregroundStyle(Theme.text)
                    } else {
                        Text("\(importedCount) session\(importedCount == 1 ? "" : "s") imported").foregroundStyle(Theme.text)
                        Text("· files and conversations now live in this box").foregroundStyle(Theme.dim)
                    }
                } trailing: {
                    Button("Import sessions…") { showImport = true }
                        .buttonStyle(TextLinkStyle(color: tint))
                }
            }
            .padding(.bottom, 26)
            // Re-read for each box: this view is reused when you switch boxes.
            .task(id: "\(box.id.uuidString)|\(showImport)") { importedCount = Importer.records(box).count }
            .sheet(isPresented: $showImport) {
                ImportSheet(box: box).environmentObject(store)
            }
        }
    }

    // MARK: Isolation

    private var isolation: some View {
        let items = audit
        let fails = items.filter { $0.state == .fail }.count
        let warns = items.filter { $0.state == .warn }.count
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                SectionTitle("Isolation")
                Spacer()
                Circle()
                    .fill(fails > 0 ? Theme.danger : (warns > 0 ? Theme.warn : Theme.ok))
                    .frame(width: 6, height: 6)
                Text(fails > 0 ? "\(fails) problem\(fails == 1 ? "" : "s") to fix"
                     : warns > 0 ? "\(items.count - warns) of \(items.count) checks passed"
                     : "All \(items.count) checks passed")
                    .font(.system(size: 12))
                    .foregroundStyle(fails > 0 ? Theme.danger : Theme.dim)
            }
            .padding(.bottom, 10)
            Hairline()
            ForEach(items) { AuditRow(item: $0) }
            Text("Checked continuously while GBox is open.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .padding(.top, 10)
        }
        .padding(.bottom, 26)
    }

    // MARK: Rows

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionTitle("Details").padding(.bottom, 10)
            Hairline()
            InfoRow(label: "Account") {
                if box.kind == .codex {
                    if store.engineStates[box.id]?.signedIn == true {
                        Text("Codex signed in").foregroundStyle(Theme.text)
                        if let account = store.engineStates[box.id]?.account {
                            Text("· \(account)").foregroundStyle(Theme.dim).lineLimit(1).truncationMode(.middle)
                        }
                    } else if chatSignedIn {
                        Text("chatgpt.com signed in").foregroundStyle(Theme.text)
                        Text("· Chat and Code not signed in yet").foregroundStyle(Theme.dim)
                    } else {
                        Text("Not signed in yet").foregroundStyle(Theme.dim)
                    }
                } else if let uuid = snap.accountUUID {
                    Text("Desktop app signed in").foregroundStyle(Theme.text)
                    Text("· ID ending \(String(uuid.suffix(4)))").foregroundStyle(Theme.dim)
                    if store.sharesAccountWithRegularClaude(box) {
                        Text("· also used by the regular Claude app").foregroundStyle(Theme.dim)
                    }
                } else if chatSignedIn {
                    Text("claude.ai signed in").foregroundStyle(Theme.text)
                    Text("· desktop app not set up").foregroundStyle(Theme.dim)
                } else {
                    Text("Not signed in yet").foregroundStyle(Theme.dim)
                }
            }
            InfoRow(label: box.kind.engineName) {
                Text("Separate").foregroundStyle(Theme.text)
                Text("· own settings, memory, skills and history").foregroundStyle(Theme.dim)
            }
            InfoRow(label: "Terminal command") {
                Text(box.command)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(Theme.text)
                    .padding(.horizontal, 8)
                    .frame(height: 24)
                    .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
                if !store.pathInstalled {
                    Button("Add to my shell") { store.addToPath() }
                        .buttonStyle(TextLinkStyle(color: tint))
                        .help("Adds ~/.gbox/bin to PATH in ~/.zshrc so you can type \(box.command) in any terminal")
                }
            } trailing: {
                Button(copied ? "Copied" : "Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(box.command, forType: .string)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
                }
                .buttonStyle(TextLinkStyle())
            }
            if let shortcut {
                InfoRow(label: "Shortcut") {
                    Text(shortcut).foregroundStyle(Theme.text)
                    Text("· jumps to this box from any app").foregroundStyle(Theme.dim)
                }
            }
            InfoRow(label: "Privacy") {
                if box.hasPIN {
                    Image(systemName: "lock.fill").font(.system(size: 10.5)).foregroundStyle(tint)
                    Text(box.usesTouchID ? "PIN or Touch ID" : "PIN required").foregroundStyle(Theme.text)
                    Text(box.isHidden ? "· hidden when locked" : "· visible when locked").foregroundStyle(Theme.dim)
                } else {
                    Text("No PIN").foregroundStyle(Theme.dim)
                }
            } trailing: {
                Button(box.hasPIN ? "Change" : "Add a PIN") { store.editor = .edit(box) }
                    .buttonStyle(TextLinkStyle())
            }
            InfoRow(label: "Web pictures") {
                Text(box.webPictures == true ? "Always shown" : "Shown when safe").foregroundStyle(Theme.text)
                Text(box.webPictures == true ? "· any picture a reply links to loads by itself"
                                             : "· one the AI may have made up waits for a click")
                    .foregroundStyle(Theme.dim)
            } trailing: {
                Button(box.webPictures == true ? "Ask first" : "Always show") {
                    store.setWebPictures(box, always: box.webPictures != true)
                }
                .buttonStyle(TextLinkStyle())
            }
            InfoRow(label: "Data folder") {
                Text(shortPath)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(Theme.text)
                    .truncationMode(.middle)
                    .help(Paths.boxRoot(box).path)
                Text("· \(sizeText)").foregroundStyle(Theme.dim).layoutPriority(1)
            } trailing: {
                Button("Show in Finder") {
                    NSWorkspace.shared.activateFileViewerSelecting([Paths.boxRoot(box)])
                }
                .buttonStyle(TextLinkStyle())
            }
        }
        .padding(.bottom, 22)
    }

    private var shortPath: String {
        "~/…/GBox/Boxes/" + String(box.id.uuidString.prefix(8)) + "…"
    }

    private var sizeText: String {
        guard let bytes = store.sizes[box.id] else { return "measuring" }
        return ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    // MARK: Manage

    private var manage: some View {
        HStack(spacing: 18) {
            Button("Edit box") { store.editor = .edit(box) }
                .buttonStyle(TextLinkStyle())
            Spacer()
            Text("Created \(box.createdAt.formatted(.dateTime.month(.abbreviated).day().year()))")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
            Button("Delete…") { store.pendingDelete = box }
                .buttonStyle(TextLinkStyle(color: Theme.faint))
                .disabled(isRunning)
                .help(isRunning ? "Quit this box's desktop app before deleting it" : "Move this box to the Trash")
        }
    }
}

/// The built-in Chat and Code, which share one sign-in per box.
private struct EngineSurface: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    @ObservedObject var auth: EngineAuth

    private var status: (text: String, color: Color) {
        switch auth.state {
        case .signedIn: return ("Signed in", Theme.ok)
        case .checking: return ("Checking…", Theme.dim)
        case .signingIn: return ("Signing in…", Theme.dim)
        case .noEngine: return ("Not installed", Theme.faint)
        case .signedOut: return ("Sign in needed", Theme.warn)
        }
    }

    var body: some View {
        SurfaceCard(symbol: "bubble.left.and.bubble.right.fill", tint: Color(hex: box.colorHex),
                    title: "Chat & Code", status: status,
                    detail: "\(box.kind.name) built into GBox, with this box's MCP servers in both.") {
            Button("Chat") { store.tabs[box.id] = .chat }
                .buttonStyle(PrimaryButtonStyle(hex: box.colorHex, compact: true))
            Button("Code") { store.tabs[box.id] = .code }
                .buttonStyle(OutlineButtonStyle(compact: true))
        }
        .onAppear { auth.refresh() }
    }
}

private struct SurfaceCard<Actions: View>: View {
    let symbol: String
    let tint: Color
    let title: String
    let status: (text: String, color: Color)
    var monoStatus = false
    let detail: String
    @ViewBuilder var actions: () -> Actions
    @State private var hovering = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: symbol)
                    .font(.system(size: 13))
                    .foregroundStyle(tint)
                    .frame(width: 32, height: 32)
                    .background(LinearGradient(colors: [tint.opacity(0.26), tint.opacity(0.1)], startPoint: .top, endPoint: .bottom),
                                in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .strokeBorder(LinearGradient(colors: [tint.opacity(0.5), tint.opacity(0.06)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
                Spacer(minLength: 4)
                HStack(spacing: 5) {
                    if !monoStatus { Circle().fill(status.color).frame(width: 6, height: 6) }
                    Text(status.text)
                        .font(.system(size: 11.5, design: monoStatus ? .monospaced : .default))
                        .foregroundStyle(Theme.dim)
                        .lineLimit(1)
                }
            }
            Text(title)
                .font(.system(size: 14.5, weight: .semibold))
                .foregroundStyle(Theme.text)
                .padding(.top, 14)
            Text(detail)
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.dim)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
            Spacer(minLength: 14)
            HStack(spacing: 12) { actions() }
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 172, alignment: .topLeading)
        .surface(Radius.l, fill: hovering ? 0.07 : 0.045, lift: true)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
    }
}

// MARK: Sign-in setup

/// Walks a new box through its first sign-in and ticks the steps off by itself.
private struct SetupCard: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let isRunning: Bool
    let isLaunching: Bool

    private var tint: Color { Color(hex: box.colorHex) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Set up the desktop app for \(box.name)")
                .font(.system(size: 17, weight: .semibold))
                .tracking(-0.3)
                .foregroundStyle(Theme.text)
            Text("One time only. After this, it opens straight into this box's account.")
                .font(.system(size: 13))
                .foregroundStyle(Theme.dim)
                .padding(.top, 4)
                .padding(.bottom, 20)

            Step(number: 1, state: isRunning ? .done : (isLaunching ? .active : .next), tint: tint, last: false,
                 title: "Open the desktop app",
                 detail: "A fresh Claude starts, connected to no other box.")
            Step(number: 2, state: isRunning ? .active : .pending, tint: tint, last: false,
                 title: "Sign in the way you normally do",
                 detail: "Okta / SSO, Google or email. Claude sends you to your browser and brings you back.")
            Step(number: 3, state: .pending, tint: tint, last: true,
                 title: "GBox confirms it",
                 detail: "This page updates by itself the moment you're in.")

            HStack(spacing: 14) {
                Button {
                    store.open(box)
                } label: {
                    Text(isRunning ? "Show the desktop app" : "Open & sign in")
                }
                .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                .disabled(store.claudeAppURL == nil || isLaunching)
                if isRunning {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Waiting for you to sign in…")
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.dim)
                    }
                    .transition(.opacity)
                }
            }
            .padding(.top, 18)

            Text("Tip: if your browser is already signed in to a different Claude account, finish sign-in in a private window so the right account lands here.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16)
        }
        .padding(22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            LinearGradient(colors: [tint.opacity(0.10), tint.opacity(0.03)], startPoint: .topLeading, endPoint: .bottomTrailing),
            in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous).strokeBorder(tint.opacity(0.22), lineWidth: 1))
    }

    enum StepState { case pending, next, active, done }

    private struct Step: View {
        let number: Int
        let state: StepState
        let tint: Color
        let last: Bool
        let title: String
        let detail: String

        var body: some View {
            HStack(alignment: .top, spacing: 14) {
                VStack(spacing: 0) {
                    marker
                    if !last {
                        Rectangle()
                            .fill(state == .done ? Theme.ok.opacity(0.5) : Color.white.opacity(0.10))
                            .frame(width: 1.5)
                            .frame(maxHeight: .infinity)
                            .padding(.vertical, 4)
                    }
                }
                .frame(width: 24)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(state == .pending ? Theme.dim : Theme.text)
                    Text(detail)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.dim)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 2)
                .padding(.bottom, last ? 0 : 16)
                Spacer(minLength: 0)
            }
            .fixedSize(horizontal: false, vertical: true)
        }

        @ViewBuilder private var marker: some View {
            ZStack {
                switch state {
                case .done:
                    Circle().fill(Theme.ok)
                    Image(systemName: "checkmark")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(Color(hex: "0D0F13"))
                case .active:
                    Circle().fill(tint.opacity(0.18))
                    Circle().strokeBorder(tint, lineWidth: 1.5)
                    Text("\(number)")
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundStyle(Theme.text)
                case .next:
                    Circle().strokeBorder(tint, lineWidth: 1.5)
                    Text("\(number)")
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundStyle(Theme.text)
                case .pending:
                    Circle().strokeBorder(Color.white.opacity(0.18), lineWidth: 1.5)
                    Text("\(number)")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                }
            }
            .frame(width: 24, height: 24)
        }
    }
}

// MARK: Locked

/// What a PIN-protected box shows until its PIN is entered: its name and nothing else.
struct LockedView: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    @State private var pin = ""
    @State private var wrong = false
    @State private var attempts = 0

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            ZStack(alignment: .bottomTrailing) {
                BoxAvatar(box: box, size: 84)
                    .saturation(0.55)
                    .opacity(0.72)
                    .shadow(color: Color(hex: box.colorHex).opacity(0.35), radius: 40, y: 12)
                Image(systemName: "lock.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                    .frame(width: 30, height: 30)
                    .background(Theme.raised, in: Circle())
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.14), lineWidth: 1))
                    .offset(x: 8, y: 8)
            }
            Text(box.name)
                .font(.system(size: 24, weight: .semibold))
                .tracking(-0.5)
                .foregroundStyle(Theme.text)
                .padding(.top, 22)
            Text(store.pendingOpen == box.id
                 ? (canTouch ? "Use Touch ID or the PIN to open this box" : "Enter the PIN to open this box")
                 : "This box is locked")
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.dim)
                .padding(.top, 5)
            PINField(pin: $pin, tint: Color(hex: box.colorHex), onSubmit: submit)
                .frame(width: 200)
                .modifier(Shake(animatableData: CGFloat(attempts)))
                .padding(.top, 22)
            PINStatus(wrong: wrong, wrongText: "That PIN isn't right")
                .frame(height: 18)
                .padding(.top, 10)
            Button("Unlock", action: submit)
                .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                .disabled(pin.count < 4)
                .padding(.top, 8)
            if canTouch {
                TouchIDButton(tint: Color(hex: box.colorHex)) {
                    Task { await store.unlockWithTouchID(box) }
                }
                .padding(.top, 18)
                .transition(.opacity)
            }
            Spacer()
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // A locked box still casts its colour, dimly, so you know which door this is.
        .background(RadialGradient(colors: [Color(hex: box.colorHex).opacity(0.13), .clear],
                                   center: UnitPoint(x: 0.5, y: 0.36), startRadius: 0, endRadius: 420))
        .onChange(of: pin) { _, _ in wrong = false }
        // Offer the fingerprint straight away, once, when you land on a locked box.
        .task(id: box.id) {
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled, canTouch, NSApp.isActive, store.showUnlock == false else { return }
            await store.unlockWithTouchID(box)
        }
    }

    private var canTouch: Bool { store.touchIDAvailable && box.usesTouchID }

    private func submit() {
        guard pin.count >= 4 else { return }
        if !store.unlock(box, pin: pin) {
            pin = ""
            wrong = true
            withAnimation(.linear(duration: 0.35)) { attempts += 1 }
        }
    }
}

// MARK: Pieces

struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.system(size: 15, weight: .semibold))
            .tracking(-0.2)
            .foregroundStyle(Theme.text)
    }
}

private struct InfoRow<Content: View, Trailing: View>: View {
    let label: String
    @ViewBuilder var content: () -> Content
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Text(label)
                    .foregroundStyle(Theme.dim)
                    .frame(width: 150, alignment: .leading)
                content()
                Spacer(minLength: 10)
                HStack(spacing: 14) { trailing() }
            }
            .font(.system(size: 13))
            .lineLimit(1)
            .frame(height: 44)
            Hairline()
        }
    }
}

extension InfoRow where Trailing == EmptyView {
    init(label: String, @ViewBuilder content: @escaping () -> Content) {
        self.init(label: label, content: content, trailing: { EmptyView() })
    }
}

private struct UsageRow: View {
    let label: String
    let percent: Double
    let hex: String

    private var color: Color {
        if percent >= 95 { return Theme.danger }
        if percent >= 80 { return Theme.warn }
        return Color(hex: hex)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Text(label)
                    .foregroundStyle(Theme.dim)
                    .frame(width: 150, alignment: .leading)
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.white.opacity(0.08))
                        Capsule().fill(color)
                            .frame(width: max(percent > 0 ? 5 : 0, geo.size.width * percent / 100))
                    }
                }
                .frame(height: 5)
                Text("\(Int(percent.rounded()))%")
                    .foregroundStyle(Theme.text)
                    .monospacedDigit()
                    .frame(width: 52, alignment: .trailing)
            }
            .font(.system(size: 13))
            .frame(height: 44)
            Hairline()
        }
    }
}

private struct AuditRow: View {
    let item: AuditItem

    private var mark: (symbol: String, color: Color) {
        switch item.state {
        case .pass: return ("checkmark.circle.fill", Theme.ok)
        case .warn: return ("exclamationmark.circle.fill", Theme.warn)
        case .fail: return ("xmark.octagon.fill", Theme.danger)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: mark.symbol)
                    .font(.system(size: 12.5))
                    .foregroundStyle(mark.color)
                    .frame(width: 16)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.text)
                    Text(item.detail)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 10)
            Hairline()
        }
        .accessibilityElement(children: .combine)
    }
}

struct Banner: View {
    let color: Color
    let icon: String
    let title: String
    let detail: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 14))
                .foregroundStyle(color)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                Text(detail)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.dim)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                if let actionTitle, let action {
                    Button(actionTitle, action: action)
                        .buttonStyle(OutlineButtonStyle(compact: true))
                        .padding(.top, 6)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(LinearGradient(colors: [color.opacity(0.14), color.opacity(0.07)], startPoint: .top, endPoint: .bottom),
                    in: RoundedRectangle(cornerRadius: Radius.l, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.l, style: .continuous)
            .strokeBorder(LinearGradient(colors: [color.opacity(0.42), color.opacity(0.12)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
    }
}
