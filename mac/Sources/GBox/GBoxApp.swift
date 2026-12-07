import AppKit
import SwiftUI

struct GBoxApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var store = BoxStore()

    var body: some Scene {
        Window("GBox", id: "main") {
            ContentView()
                .environmentObject(store)
                .preferredColorScheme(.dark)
                .frame(minWidth: 980, minHeight: 640)
                .background(WindowChrome())
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1220, height: 820)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Box") { store.editor = .new }
                    .keyboardShortcut("n", modifiers: .command)
            }
            CommandMenu("Box") {
                Button("Chat") {
                    if let box = store.selectedBox { store.tabs[box.id] = .chat }
                }
                .keyboardShortcut("1", modifiers: .command)
                .disabled(store.selectedBox == nil)
                Button("Code") {
                    if let box = store.selectedBox { store.tabs[box.id] = .code }
                }
                .keyboardShortcut("2", modifiers: .command)
                .disabled(store.selectedBox == nil)
                Button(store.selectedBox?.kind.webName ?? "claude.ai") {
                    if let box = store.selectedBox { store.tabs[box.id] = .web }
                }
                .keyboardShortcut("3", modifiers: .command)
                .disabled(store.selectedBox == nil)
                Button("Overview") {
                    if let box = store.selectedBox { store.tabs[box.id] = .overview }
                }
                .keyboardShortcut("4", modifiers: .command)
                .disabled(store.selectedBox == nil)
                Divider()
                Button("New Conversation") {
                    guard let box = store.selectedBox, !store.isLocked(box) else { return }
                    let tab = store.tabs[box.id] ?? .chat
                    let mode = tab.engineMode ?? .chat
                    if tab.engineMode == nil { store.tabs[box.id] = .chat }
                    store.engines.session(for: box, mode: mode).newConversation()
                }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .disabled(store.selectedBox.map(store.isLocked) ?? true)
                Button("Reload \(store.selectedBox?.kind.webName ?? "claude.ai")") {
                    if let box = store.selectedBox { store.chat.live(box.id)?.reload() }
                }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(store.selectedBox == nil)
                Divider()
                Button("Open Desktop App") {
                    if let box = store.selectedBox { store.open(box) }
                }
                .keyboardShortcut(.return, modifiers: .command)
                .disabled(store.selectedBox == nil)
                Button("Open in Terminal") {
                    if let box = store.selectedBox, !store.isLocked(box) { TerminalCommands.openInTerminal(box) }
                }
                .keyboardShortcut("t", modifiers: .command)
                .disabled(store.selectedBox.map(store.isLocked) ?? true)
                Divider()
                Button("Next Box") { store.selectAdjacent(1) }
                    .keyboardShortcut(.downArrow, modifiers: .command)
                Button("Previous Box") { store.selectAdjacent(-1) }
                    .keyboardShortcut(.upArrow, modifiers: .command)
                Divider()
                Button("Lock Boxes") { store.lockAll() }
                    .keyboardShortcut("l", modifiers: .command)
                Button("Unlock a Box…") { store.showUnlock = true }
                    .keyboardShortcut("u", modifiers: .command)
            }
        }

        MenuBarExtra {
            MenuBarContent().environmentObject(store)
        } label: {
            Image(nsImage: MenuIcon.image)
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    // Stay alive with the window closed so shortcuts and the menu bar switcher keep working.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

private struct MenuBarContent: View {
    @EnvironmentObject private var store: BoxStore
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ForEach(Array(store.visibleBoxes.enumerated()), id: \.element.id) { index, box in
            Button {
                openWindow(id: "main")
                store.show(box)
            } label: {
                let symbol = store.isLocked(box) ? "lock.fill"
                    : (store.running[box.id] != nil ? "circle.inset.filled" : "circle")
                Label(index < 9 ? "\(box.name)   ⌃⌘\(index + 1)" : box.name, systemImage: symbol)
            }
        }
        if !store.visibleBoxes.isEmpty { Divider() }
        Button("Open GBox") {
            openWindow(id: "main")
            NSApp.activate(ignoringOtherApps: true)
        }
        Button("Lock Boxes") { store.lockAll() }
            .disabled(store.unlocked.isEmpty)
        Divider()
        Button("Quit GBox") { NSApp.terminate(nil) }
    }
}

enum MenuIcon {
    /// The G mark as a menu bar template image.
    static let image: NSImage = {
        let image = NSImage(size: NSSize(width: 17, height: 17), flipped: true) { rect in
            let area = NSRect(x: 3.6, y: 3.6, width: 9.8, height: 9.8)
            let path = NSBezierPath(cgPath: GMark().path(in: area).cgPath)
            path.lineWidth = 2.3
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            NSColor.black.setStroke()
            path.stroke()
            return true
        }
        image.isTemplate = true
        return image
    }()
}

/// Transparent title bar, content to the top edge, traffic lights centred over the rail.
private struct WindowChrome: NSViewRepresentable {
    func makeNSView(context: Context) -> ChromeView { ChromeView() }
    func updateNSView(_ nsView: ChromeView, context: Context) {}
}

final class ChromeView: NSView {
    private var observers: [NSObjectProtocol] = []

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        guard let window else { return }
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.styleMask.insert(.fullSizeContentView)
        window.toolbar = nil
        window.isMovableByWindowBackground = true
        window.backgroundColor = NSColor(srgbRed: 0.055, green: 0.055, blue: 0.063, alpha: 1)
        let names = [NSWindow.didResizeNotification, NSWindow.didExitFullScreenNotification,
                     NSWindow.didBecomeKeyNotification, NSWindow.didEndLiveResizeNotification]
        for name in names {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
                self?.placeTrafficLights()
            })
        }
        DispatchQueue.main.async { [weak self] in self?.placeTrafficLights() }
    }

    private func placeTrafficLights() {
        guard let window, !window.styleMask.contains(.fullScreen) else { return }
        let types: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
        for (index, type) in types.enumerated() {
            guard let button = window.standardWindowButton(type), let holder = button.superview else { continue }
            let origin = NSPoint(x: 11 + CGFloat(index) * 20,
                                 y: holder.bounds.height - button.frame.height - 12)
            if button.frame.origin != origin { button.setFrameOrigin(origin) }
        }
    }
}
