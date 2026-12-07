import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var store: BoxStore
    @State private var introDone = false

    var body: some View {
        ZStack {
            HStack(spacing: 0) {
                Rail().frame(width: Rail.width)
                // The stage: the workspace, floating on the window's glass.
                ZStack {
                    if store.visibleBoxes.isEmpty {
                        WelcomeView()
                    } else if let box = store.selectedBox {
                        if store.isLocked(box) {
                            LockedView(box: box).id(box.id)
                                .transition(.opacity.combined(with: .scale(scale: 0.985)))
                        } else {
                            // One pane for every box: switching swaps the page it shows.
                            BoxPane(box: box)
                                .transition(.opacity.combined(with: .scale(scale: 1.012)))
                        }
                    }
                    SwitchVeil()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.bg)
                .clipShape(RoundedRectangle(cornerRadius: Radius.l, style: .continuous))
                .overlay(EdgeLight(radius: Radius.l))
                .shadow(color: .black.opacity(0.5), radius: 18, y: 6)
                .padding(.init(top: Stage.inset, leading: 0, bottom: Stage.inset, trailing: Stage.inset))
                .animation(Motion.glide, value: store.selectedBox.map { store.isLocked($0) })
            }
            if !introDone {
                IntroView { introDone = true }
            }
        }
        .background {
            // Dark glass, lit by the box you are in.
            ZStack {
                Glass()
                Color.black.opacity(0.6)
                Aura(hex: store.selectedBox?.colorHex)
                    .animation(Motion.glide, value: store.selectedBox?.colorHex)
            }
        }
        .ignoresSafeArea()
        .sheet(item: $store.editor) { mode in
            BoxEditorSheet(mode: mode)
        }
        .sheet(item: $store.signInGuard) { box in
            SignInGuardSheet(box: box)
        }
        .sheet(isPresented: $store.showUnlock) {
            UnlockSheet()
        }
        .confirmationDialog(
            "Delete \(store.pendingDelete?.name ?? "this box")?",
            isPresented: Binding(get: { store.pendingDelete != nil },
                                 set: { if !$0 { store.pendingDelete = nil } }),
            presenting: store.pendingDelete
        ) { box in
            Button("Move to Trash", role: .destructive) { store.delete(box) }
            Button("Cancel", role: .cancel) {}
        } message: { box in
            Text("\(box.name)'s sign-ins, sessions and settings are removed and its folder moves to the Trash. The \(box.kind == .codex ? "ChatGPT" : "Claude") account itself isn't affected.")
        }
        .alert("GBox", isPresented: Binding(get: { store.errorMessage != nil },
                                            set: { if !$0 { store.errorMessage = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(store.errorMessage ?? "")
        }
    }
}

/// The Claude and Codex marks in one flat tone, read from their own apps on this Mac.
/// GBox carries no artwork of theirs: without the app, a plain symbol stands in.
@MainActor
enum SuiteArt {
    private static var found: [Suite: NSImage] = [:]
    private static var looked: Set<Suite> = []

    /// A template picture: only its shape matters, the view decides the tone.
    static func image(_ suite: Suite) -> NSImage? {
        if looked.contains(suite) { return found[suite] }
        looked.insert(suite)
        guard let mark = load(suite) else { return nil }
        mark.isTemplate = true
        found[suite] = mark
        return mark
    }

    private static func load(_ suite: Suite) -> NSImage? {
        let fm = FileManager.default
        switch suite {
        case .claude:
            let fixed = URL(fileURLWithPath: "/Applications/Claude.app")
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: BoxStore.claudeBundleID)
                    ?? (fm.fileExists(atPath: fixed.path) ? fixed : nil) else { return nil }
            // Claude's own one-tone mark, the one it puts in the menu bar.
            let resources = app.appendingPathComponent("Contents/Resources")
            for name in ["TrayIconTemplate@3x.png", "TrayIconTemplate@2x.png", "TrayIconTemplate.png"] {
                if let picture = NSImage(contentsOf: resources.appendingPathComponent(name)),
                   let mark = shape(of: picture, side: 96, keep: .everything) { return mark }
            }
            // Otherwise the pale burst lifted off the app icon's colour.
            return shape(of: NSWorkspace.shared.icon(forFile: app.path), side: 256, keep: .pale)
        case .codex:
            guard let app = CodexRuntime.app() else { return nil }
            // The ChatGPT app carries Codex's mark beside its icon: the coloured cloud is kept,
            // the dark plate behind it and the pale prompt inside it are cut away.
            let file = app.appendingPathComponent("Contents/Resources/icon-codex-dark-color.png")
            guard let picture = NSImage(contentsOf: file) else { return nil }
            return shape(of: picture, side: 256, keep: .coloured)
        }
    }

    private enum Keep { case everything, coloured, pale }

    /// The part of a picture worth keeping, as a flat shape trimmed to its own edges.
    private static func shape(of picture: NSImage, side: Int, keep: Keep) -> NSImage? {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let drawn = picture.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
        context.interpolationQuality = .high
        context.draw(drawn, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let memory = context.data else { return nil }
        let pixels = memory.bindMemory(to: UInt8.self, capacity: side * side * 4)

        func ramp(_ value: Double, _ low: Double, _ high: Double) -> Double {
            let t = min(1, max(0, (value - low) / (high - low)))
            return t * t * (3 - 2 * t)
        }
        var left = side, right = -1, top = side, bottom = -1
        for y in 0..<side {
            for x in 0..<side {
                let at = (y * side + x) * 4
                let alpha = Double(pixels[at + 3]) / 255
                var kept = alpha
                if keep != .everything, alpha > 0 {
                    let red = Double(pixels[at]) / 255 / alpha
                    let green = Double(pixels[at + 1]) / 255 / alpha
                    let blue = Double(pixels[at + 2]) / 255 / alpha
                    let most = max(red, green, blue), least = min(red, green, blue)
                    let colour = most > 0 ? (most - least) / most : 0
                    let lit = ramp(most, 0.35, 0.7)
                    kept = alpha * lit * (keep == .coloured ? ramp(colour, 0.16, 0.21) : 1 - ramp(colour, 0.2, 0.34))
                }
                let value = UInt8(max(0, min(255, (kept * 255).rounded())))
                pixels[at] = 0; pixels[at + 1] = 0; pixels[at + 2] = 0; pixels[at + 3] = value
                if value > 24 {
                    left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y)
                }
            }
        }
        guard right > left, bottom > top, let whole = context.makeImage() else { return nil }
        // Trimmed to a square around the shape, so every mark fills its space the same way.
        let reach = max(right - left, bottom - top) + 1
        let centreX = (left + right + 1) / 2, centreY = (top + bottom + 1) / 2
        let half = (reach + 1) / 2
        let frame = CGRect(x: centreX - half, y: centreY - half, width: half * 2, height: half * 2)
            .intersection(CGRect(x: 0, y: 0, width: side, height: side))
        guard let cut = whole.cropping(to: frame) else { return nil }
        return NSImage(cgImage: cut, size: NSSize(width: 64, height: 64))
    }
}

/// The suite's mark, in one tone. On a plate it sits on a dark disc; bare, it is just the shape.
struct SuiteMark: View {
    let suite: Suite
    var size: CGFloat = 16
    var dimmed = false
    var plate = true
    var tone: Color = .white

    var body: some View {
        let glyph = plate ? size * 0.58 : size
        Group {
            if let art = SuiteArt.image(suite) {
                Image(nsImage: art)
                    .renderingMode(.template)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
                    .frame(width: glyph, height: glyph)
            } else {
                Image(systemName: suite.symbol)
                    .font(.system(size: glyph * 0.82, weight: .bold))
            }
        }
        .foregroundStyle(tone.opacity(dimmed ? 0.45 : 0.94))
        .frame(width: size, height: size)
        .background {
            if plate {
                Circle().fill(LinearGradient(colors: [Color(hex: "2A2A2E"), Color(hex: "121214")],
                                             startPoint: .top, endPoint: .bottom))
                Circle().strokeBorder(LinearGradient(colors: [Color.white.opacity(0.30), Color.white.opacity(0.08)],
                                                     startPoint: .top, endPoint: .bottom), lineWidth: 0.6)
            }
        }
        .accessibilityHidden(true)
    }
}

enum Stage {
    /// The strip of glass left showing around the workspace.
    static let inset: CGFloat = 8
}

// MARK: Rail

/// The account rail: one tile per box, nothing else competing with Claude.
private struct Rail: View {
    static let width: CGFloat = 76
    @EnvironmentObject private var store: BoxStore
    @State private var showIsolation = false
    @Namespace private var marks

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: 46)  // traffic lights live here
            ScrollView {
                VStack(spacing: 12) {
                    ForEach(Array(store.visibleBoxes.enumerated()), id: \.element.id) { index, box in
                        RailItem(box: box, index: index, marks: marks)
                    }
                    RailAdd()
                }
                .padding(.top, 6)
                .padding(.bottom, 8)
                .animation(Motion.snap, value: store.visibleBoxes.map(\.id))
                .animation(Motion.snap, value: store.selection)
            }
            .scrollIndicators(.never)
            Spacer(minLength: 0)
            VStack(spacing: 4) {
                // Always here, locked boxes or not, so it gives nothing away.
                Button {
                    if store.unlocked.isEmpty { store.showUnlock = true } else { store.lockAll() }
                } label: {
                    Image(systemName: store.unlocked.isEmpty ? "lock.fill" : "lock.open.fill")
                }
                .buttonStyle(RailButtonStyle(active: !store.unlocked.isEmpty))
                .help(store.unlocked.isEmpty ? "Unlock a box  ⌘U" : "Lock boxes  ⌘L")
                .contextMenu {
                    Button("Unlock a Box…") { store.showUnlock = true }
                    Button("Lock Boxes") { store.lockAll() }.disabled(store.unlocked.isEmpty)
                }
                Button {
                    showIsolation.toggle()
                } label: {
                    Image(systemName: "shield.lefthalf.filled")
                }
                .buttonStyle(RailButtonStyle())
                .help("How isolation works")
                .popover(isPresented: $showIsolation, arrowEdge: .trailing) { IsolationNotes() }
            }
            .padding(.bottom, 12)
            LogoTile(size: 28)
                .padding(.bottom, 16)
                .help("GBox \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")")
        }
        .frame(maxHeight: .infinity)
    }
}

private struct RailItem: View {
    @EnvironmentObject private var store: BoxStore
    let box: BoxProfile
    let index: Int
    let marks: Namespace.ID
    @State private var hovering = false

    private var locked: Bool { store.isLocked(box) }
    private var selected: Bool { store.selection == box.id }

    var body: some View {
        let tint = Color(hex: box.colorHex)
        Button {
            store.selection = box.id
        } label: {
            VStack(spacing: 6) {
                ZStack(alignment: .bottomTrailing) {
                    BoxAvatar(box: box, size: 40, quiet: !selected)
                        .saturation(locked ? 0.35 : 1)
                        .opacity(locked ? 0.45 : (selected || hovering ? 1 : 0.86))
                        .scaleEffect(hovering && !selected ? 1.05 : 1)
                        .shadow(color: selected ? tint.opacity(0.55) : .black.opacity(0.3), radius: selected ? 12 : 4, y: selected ? 3 : 2)
                        .padding(4)
                        .background {
                            // The box you are in sits in a ring of its own light; the ring slides from box to box.
                            if selected {
                                RoundedRectangle(cornerRadius: 15, style: .continuous)
                                    .strokeBorder(LinearGradient(colors: [tint.opacity(0.9), tint.opacity(0.25)],
                                                                 startPoint: .top, endPoint: .bottom), lineWidth: 1.25)
                                    .matchedGeometryEffect(id: "ring", in: marks)
                            }
                        }
                    badge
                        .offset(x: 2, y: 1)
                }
                .overlay(alignment: .topLeading) {
                    // With both kinds of box on the rail, each carries its suite's mark. Counted over
                    // the boxes you can see, so a hidden box never gives itself away through the others.
                    if store.visibleBoxes.contains(where: { $0.kind != .claude }) {
                        SuiteMark(suite: box.kind, size: 16, dimmed: locked)
                            .background(Circle().fill(Theme.rail).padding(-1.5))
                            .offset(x: -1, y: -1)
                            .accessibilityHidden(true)
                    }
                }
                Text(box.name)
                    .font(.system(size: 10, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? Theme.text : Theme.dim.opacity(hovering ? 1 : 0.85))
                    .lineLimit(1)
                    .frame(maxWidth: 68)
            }
            .frame(width: Rail.width)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(locked ? "\(box.name), locked" : box.name)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help("\(box.name) · \(box.kind.name)" + (index < 9 ? "  ⌃⌘\(index + 1)" : ""))
        .contextMenu {
            if locked {
                Button("Unlock…") { store.selection = box.id }
            } else {
                Button("Chat") { store.selection = box.id; store.tabs[box.id] = .chat }
                Button("Code") { store.selection = box.id; store.tabs[box.id] = .code }
                Button(box.kind.webName) { store.selection = box.id; store.tabs[box.id] = .web }
                Button("Overview") { store.selection = box.id; store.tabs[box.id] = .overview }
                Divider()
                Button(store.running[box.id] != nil ? "Switch to Desktop App" : "Open Desktop App") { store.open(box) }
                Button("Open in Terminal") { TerminalCommands.openInTerminal(box) }
                Divider()
                Button("Edit…") { store.editor = .edit(box) }
                Button("Delete…") { store.pendingDelete = box }
                    .disabled(store.running[box.id] != nil)
            }
        }
    }

    @ViewBuilder private var badge: some View {
        if locked {
            Image(systemName: "lock.fill")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(Theme.text)
                .frame(width: 17, height: 17)
                .background(Theme.raised, in: Circle())
                .overlay(Circle().strokeBorder(Theme.rail, lineWidth: 2))
        } else if !store.audit(for: box).allSatisfy({ $0.state != .fail }) {
            Image(systemName: "exclamationmark")
                .font(.system(size: 9, weight: .heavy))
                .foregroundStyle(.white)
                .frame(width: 17, height: 17)
                .background(Theme.danger, in: Circle())
                .overlay(Circle().strokeBorder(Theme.rail, lineWidth: 2))
                .help("Isolation needs attention")
        } else if store.launching.contains(box.id) {
            ProgressView().controlSize(.mini)
                .frame(width: 17, height: 17)
                .background(Theme.rail, in: Circle())
        } else if store.running[box.id] != nil {
            Circle().fill(Theme.ok)
                .frame(width: 9, height: 9)
                .padding(3)
                .background(Theme.rail, in: Circle())
                .help("Desktop app is open")
        }
    }
}

private struct RailAdd: View {
    @EnvironmentObject private var store: BoxStore
    @State private var hovering = false

    var body: some View {
        Button {
            store.editor = .new
        } label: {
            RoundedRectangle(cornerRadius: 11.5, style: .continuous)
                .fill(Color.white.opacity(hovering ? 0.12 : 0.06))
                .overlay(EdgeLight(radius: 11.5))
                .frame(width: 40, height: 40)
                .overlay(Image(systemName: "plus")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(hovering ? Theme.text : Theme.dim))
                .scaleEffect(hovering ? 1.05 : 1)
                .animation(Motion.quick, value: hovering)
                .frame(width: Rail.width)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("New box")
        .onHover { hovering = $0 }
        .help("New box  ⌘N")
    }
}

private struct RailButtonStyle: ButtonStyle {
    var active = false
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(active ? Theme.text : (hovering ? Theme.text : Theme.dim.opacity(0.75)))
            .frame(width: 36, height: 32)
            .background(Color.white.opacity(configuration.isPressed ? 0.16 : (hovering ? 0.09 : 0)),
                        in: RoundedRectangle(cornerRadius: Radius.row, style: .continuous))
            .animation(Motion.quick, value: hovering)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

private struct IsolationNotes: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            section("Separate for every box", Theme.ok, [
                "Built-in chat: its own cookies, sign-in and site data",
                "Desktop app: its own data folder, sessions and Cowork",
                "Claude Code or Codex: its own settings, memory, skills and history",
                "Connectors and MCP servers: configured per box",
                "Terminal sign-in: kept per box, never in a store boxes share",
                "Temporary files: a private folder per box",
            ])
            section("Shared, because it belongs to the Mac", Theme.warn, [
                "Files on disk: a box can open any folder you give it",
                "A project's own .mcp.json, CLAUDE.md or AGENTS.md, if two boxes open that project",
                "The clipboard, your web browser, Git and SSH identity",
            ])
            section("About PINs", Theme.azure, [
                "A PIN locks a box inside GBox, and can hide it completely",
                "Touch ID, if you turn it on for a box, opens it without the PIN",
                "It doesn't encrypt the box's folder, so it won't stop someone who can browse your Mac's files",
            ])
            Text("Each box's Overview runs live isolation checks and flags anything that crosses.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.dim)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(18)
        .frame(width: 360)
        .preferredColorScheme(.dark)
    }

    private func section(_ title: String, _ color: Color, _ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(Theme.text)
            ForEach(items, id: \.self) { item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Circle().fill(color).frame(width: 5, height: 5).offset(y: -2)
                    Text(item)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

// MARK: Welcome

private struct WelcomeView: View {
    @EnvironmentObject private var store: BoxStore

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            LogoTile(size: 84)
                .shadow(color: Theme.mint.opacity(0.22), radius: 34, y: 10)
            Text("One Mac. Every account in its own box.")
                .font(.system(size: 30, weight: .semibold))
                .tracking(-0.7)
                .foregroundStyle(LinearGradient(colors: [Theme.text, Theme.text.opacity(0.7)], startPoint: .top, endPoint: .bottom))
                .padding(.top, 26)
            Text("Each box is a complete Claude or Codex on its own account: chat and code built in,\nplus the desktop app and the terminal. Nothing crosses between boxes.")
                .font(.system(size: 14))
                .foregroundStyle(Theme.dim)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .padding(.top, 10)
            HStack(spacing: 10) {
                Button("Create Work + Personal") {
                    store.addBox(name: "Personal", colorHex: "F5A524")
                    let work = store.addBox(name: "Work", colorHex: "4C8DFF")
                    store.selection = work.id
                }
                .buttonStyle(PrimaryButtonStyle(hex: "35E0A1"))
                Button("Create a custom box") { store.editor = .new }
                    .buttonStyle(OutlineButtonStyle())
            }
            .padding(.top, 28)
            if store.claudeAppURL == nil {
                Text("The Claude desktop app isn't installed. Chat works without it; get it from claude.ai/download for Cowork and Code.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.warn)
                    .padding(.top, 18)
            }
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Aura(hex: nil, strength: 0.35))
    }
}

// MARK: Switching boxes

/// A beat of confirmation when the box changes: which account you are in now.
/// It also covers the instant the page underneath is swapped.
private struct SwitchVeil: View {
    @EnvironmentObject private var store: BoxStore
    @State private var shown: BoxProfile?
    @State private var veil = 0.0
    @State private var pop = false
    @State private var token = 0

    var body: some View {
        ZStack {
            if let box = shown {
                let tint = Color(hex: box.colorHex)
                Theme.bg.opacity(veil)
                RadialGradient(colors: [tint.opacity(0.22), .clear], center: .center, startRadius: 0, endRadius: 320)
                    .opacity(veil)
                VStack(spacing: 14) {
                    BoxAvatar(box: box, size: 76)
                        .shadow(color: tint.opacity(0.5), radius: 24, y: 6)
                    Text(box.name)
                        .font(.system(size: 22, weight: .semibold))
                        .tracking(-0.4)
                        .foregroundStyle(Theme.text)
                }
                .scaleEffect(pop ? 1 : 0.86)
                .opacity(veil)
            }
        }
        .allowsHitTesting(false)
        .onChange(of: store.selection) { old, new in
            guard old != nil, let new, let box = store.visibleBoxes.first(where: { $0.id == new }) else { return }
            play(box)
        }
    }

    private func play(_ box: BoxProfile) {
        token += 1
        let mine = token
        shown = box
        pop = false
        veil = 1
        withAnimation(.spring(duration: 0.3, bounce: 0.3)) { pop = true }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.34) {
            guard mine == token else { return }
            withAnimation(.easeOut(duration: 0.26)) { veil = 0 }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.64) {
            guard mine == token else { return }
            shown = nil
        }
    }
}

// MARK: Launch

/// The mark draws itself, the name settles in, and the app opens underneath.
private struct IntroView: View {
    let done: () -> Void
    @State private var draw: CGFloat = 0
    @State private var settle = false
    @State private var wordmark = 0.0
    @State private var leaving = false

    var body: some View {
        ZStack {
            Theme.bg
            RadialGradient(colors: [Color.white.opacity(settle ? 0.07 : 0), .clear],
                           center: .center, startRadius: 0, endRadius: 380)
            VStack(spacing: 24) {
                ZStack {
                    RoundedRectangle(cornerRadius: 26, style: .continuous)
                        .fill(LinearGradient(colors: [Color(hex: "2C2C30"), Color(hex: "131315")],
                                             startPoint: .top, endPoint: .bottom))
                    EdgeLight(radius: 26, strength: 1.1)
                    GMark()
                        .trim(from: 0, to: draw)
                        .stroke(GMark.ink, style: GMark.line(46))
                        .frame(width: 46, height: 46)
                }
                .frame(width: 100, height: 100)
                .scaleEffect(settle ? 1 : 0.9)
                .shadow(color: Color.white.opacity(settle ? 0.10 : 0), radius: 30, y: 8)
                Text("GBox")
                    .font(.system(size: 30, weight: .semibold))
                    .tracking(-0.7)
                    .foregroundStyle(Theme.text)
                    .opacity(wordmark)
                    .offset(y: (1 - wordmark) * 8)
            }
            .scaleEffect(leaving ? 1.08 : 1)
        }
        .opacity(leaving ? 0 : 1)
        .allowsHitTesting(!leaving)
        .onAppear {
            withAnimation(.easeInOut(duration: 0.8)) { draw = 1 }
            withAnimation(.spring(duration: 0.7, bounce: 0.25)) { settle = true }
            withAnimation(.easeOut(duration: 0.4).delay(0.5)) { wordmark = 1 }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.35) {
                withAnimation(.easeIn(duration: 0.32)) { leaving = true }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.7) { done() }
        }
    }
}
