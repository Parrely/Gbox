import AppKit
import SwiftUI
import WebKit

/// `GBox --render <folder>` draws the main screens to PNG files without putting a window on
/// screen, against a throwaway GBOX_HOME and stand-in engines. For checking the look when the
/// screen can't be captured (a locked Mac, a build machine).
@MainActor
enum RenderCheck {
    static func spin(_ seconds: Double) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    static func save(_ view: NSView, to url: URL) {
        view.layoutSubtreeIfNeeded()
        guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
    }

    static func stage<Content: View>(_ content: Content, size: NSSize, fixed: Bool = true) -> NSWindow {
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(srgbRed: 0.055, green: 0.055, blue: 0.063, alpha: 1)
        let host = NSHostingView(rootView: content.preferredColorScheme(.dark)
            .frame(width: fixed ? size.width : nil, height: fixed ? size.height : nil))
        if fixed { host.sizingOptions = [] }
        host.frame = NSRect(origin: .zero, size: size)
        window.contentView = host
        return window
    }

    static func run(into folder: URL) -> Int {
        guard ProcessInfo.processInfo.environment["GBOX_HOME"] != nil else {
            print("Refusing to run: set GBOX_HOME to a throwaway folder first.")
            return 1
        }
        let fm = FileManager.default
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
        NSApplication.shared.setActivationPolicy(.accessory)
        NSApplication.shared.appearance = NSAppearance(named: .darkAqua)

        let store = BoxStore(background: false)
        let main = stage(ContentView().environmentObject(store), size: NSSize(width: 1220, height: 820))
        func shot(_ name: String, settle: Double = 1.2) {
            spin(settle)
            if let view = main.contentView { save(view, to: folder.appendingPathComponent(name + ".png")) }
            print("  drew  " + name)
        }
        func wait(_ seconds: Double = 10, until done: () -> Bool) {
            let deadline = Date().addingTimeInterval(seconds)
            while !done(), Date() < deadline { spin(0.05) }
        }

        if ProcessInfo.processInfo.environment["GBOX_RENDER_SIGNIN"] != nil {
            // The real sign-in page, in a throwaway box's own web view. Nothing is typed into it.
            let box = store.addBox(name: "Client", colorHex: "34D399", suite: .codex)
            store.selection = box.id
            spin(3.5)
            store.signInEngine(box, returnTo: .chat)
            let auth = store.engines.auth(for: box)
            wait(40) { auth.signInURL != nil || auth.signInProblem != nil }
            let web = store.chat.controller(for: box).webView
            wait(40) { !web.isLoading && web.url?.host != nil }
            spin(6)
            print("  page  \(web.url?.host ?? "?")\(web.url?.path ?? "")  ·  title: \(web.title ?? "")")
            var done = false
            web.takeSnapshot(with: nil) { image, _ in
                if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) {
                    try? rep.representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent("12-codex-sign-in-page.png"))
                }
                done = true
            }
            wait(15) { done }
            shot("13-codex-sign-in-banner", settle: 0.5)
            store.cancelEngineSignIn(box)
            spin(1)
            print("  after cancel: \(auth.state)")
            store.engines.closeAll()
            return 0
        }

        if let rollout = ProcessInfo.processInfo.environment["GBOX_RENDER_ROLLOUT"] {
            // A real Codex conversation file, read back by the real engine in a throwaway box.
            let box = store.addBox(name: "Client", colorHex: "34D399", suite: .codex)
            let source = URL(fileURLWithPath: rollout)
            let day = Paths.codexHome(box).appendingPathComponent("sessions/2026/12/06")
            try? fm.createDirectory(at: day, withIntermediateDirectories: true)
            try? fm.copyItem(at: source, to: day.appendingPathComponent(source.lastPathComponent))
            try? Data("render@example.com".utf8).write(to: Paths.codexHome(box).appendingPathComponent("fake-signed-in"))
            store.selection = box.id
            store.tabs[box.id] = .code
            store.engineStates[box.id] = EngineState(signedIn: true)
            store.engines.auth(for: box).state = .signedIn("render@example.com")
            let session = store.engines.session(for: box, mode: .code)
            session.loadRecents()
            wait(40) { !session.recents.isEmpty }
            print("  recents: \(session.recents.map(\.title))")
            if let past = session.recents.first { session.resume(past) }
            wait(60) { session.items.count > 2 }
            let pictures = session.items.compactMap { item -> PictureRef? in
                if case .picture(let picture) = item.kind { return picture } else { return nil }
            }
            print("  rows: \(session.items.count), pictures: \(pictures.count), files there: \(pictures.filter { $0.path.map(fm.fileExists(atPath:)) == true }.count), failure: \(session.failure ?? "none")")
            // The real engine reports this throwaway box as signed out, which would swap the
            // conversation for the sign-in screen, so hold the signed-in look while drawing.
            let auth = store.engines.auth(for: box)
            func hold(_ seconds: Double) {
                let deadline = Date().addingTimeInterval(seconds)
                while Date() < deadline {
                    if !auth.isSignedIn { auth.state = .signedIn("render@example.com") }
                    spin(0.05)
                }
            }
            hold(5)
            shot("20-real-conversation", settle: 0.05)
            if let first = pictures.first?.path {
                session.preview = .file(URL(fileURLWithPath: first))
                hold(3)
                shot("21-real-preview-panel", settle: 0.05)
            }
            store.engines.closeAll()
            return 0
        }

        shot("01-welcome", settle: 4)

        let sheet = stage(BoxEditorSheet(mode: .new).environmentObject(store), size: NSSize(width: 520, height: 700), fixed: false)
        spin(1.5)
        if let view = sheet.contentView {
            let fit = view.fittingSize
            if fit.width > 100, fit.height > 100 { sheet.setContentSize(fit); view.frame = NSRect(origin: .zero, size: fit) }
            spin(0.5)
            save(view, to: folder.appendingPathComponent("02-new-box.png"))
            print("  drew  02-new-box")
        }
        sheet.close()

        let work = store.addBox(name: "Work", colorHex: "4C8DFF", glyph: "sf:briefcase.fill")
        _ = store.addBox(name: "Personal", colorHex: "F5A524")
        let edit = stage(BoxEditorSheet(mode: .edit(work)).environmentObject(store), size: NSSize(width: 520, height: 700), fixed: false)
        spin(1.5)
        if let view = edit.contentView {
            let fit = view.fittingSize
            if fit.width > 100, fit.height > 100 { edit.setContentSize(fit); view.frame = NSRect(origin: .zero, size: fit) }
            spin(0.5)
            save(view, to: folder.appendingPathComponent("02b-edit-box.png"))
            print("  drew  02b-edit-box")
        }
        edit.close()
        let codex = store.addBox(name: "Client", colorHex: "34D399", suite: .codex)
        fm.createFile(atPath: Paths.claudeConfig(work).appendingPathComponent("fake-signed-in").path, contents: nil)
        store.engines.auth(for: work).refresh()

        store.selection = codex.id
        store.tabs[codex.id] = .chat
        shot("03-codex-signed-out", settle: 2.5)

        try? Data("dev@example.com".utf8).write(to: Paths.codexHome(codex).appendingPathComponent("fake-signed-in"))
        let auth = store.engines.auth(for: codex)
        auth.refresh()
        wait { if case .signedIn = auth.state { return true } else { return false } }
        let chat = store.engines.session(for: codex, mode: .chat)
        chat.warmUp()
        wait { chat.model != nil }
        shot("04-codex-chat-empty", settle: 2)

        chat.send("build me a tiny script")
        wait { chat.busy }
        wait(20) { !chat.busy }
        shot("05-codex-chat-turn", settle: 1.5)

        chat.send("run the cleanup")
        wait { !chat.asks.isEmpty }
        shot("06-codex-command-approval", settle: 1.5)
        if let ask = chat.asks.first { chat.allow(ask) }
        wait(20) { !chat.busy }

        chat.send("make two picture buttons")
        wait { chat.busy }
        wait(20) { !chat.busy }
        shot("07a-codex-pictures", settle: 2.5)

        chat.send("ask me something")
        wait { !chat.asks.isEmpty }
        shot("07-codex-question", settle: 1.5)
        if let ask = chat.asks.first { chat.deny(ask) }
        wait(20) { !chat.busy }

        let project = fm.temporaryDirectory.appendingPathComponent("gbox-render-project")
        try? fm.createDirectory(at: project, withIntermediateDirectories: true)
        try? Data("print(\"hello\")\n".utf8).write(to: project.appendingPathComponent("hello.py"))
        store.tabs[codex.id] = .code
        let code = store.engines.session(for: codex, mode: .code)
        code.setFolder(project)
        code.warmUp()
        wait { code.model != nil }
        code.send("edit the greeting")
        wait { !code.asks.isEmpty }
        shot("08-codex-code-file-approval", settle: 1.5)
        if let ask = code.asks.first { code.allow(ask) }
        wait(20) { !code.busy }
        shot("09-codex-code-done", settle: 1.5)

        store.tabs[codex.id] = .overview
        store.refresh()
        let tall = stage(ContentView().environmentObject(store), size: NSSize(width: 1220, height: 1900))
        spin(5)
        if let view = tall.contentView { save(view, to: folder.appendingPathComponent("10-codex-overview.png")) }
        print("  drew  10-codex-overview")
        tall.close()

        store.selection = work.id
        store.tabs[work.id] = .chat
        let claude = store.engines.session(for: work, mode: .chat)
        claude.warmUp()
        wait { claude.model != nil }
        shot("11-claude-chat", settle: 2.5)

        claude.send("take a screenshot")
        wait { claude.busy }
        wait(20) { !claude.busy }
        shot("12-claude-tool-screenshot", settle: 2.5)

        // A picture the reply links to on the web. The real address is fetched only when asked for.
        if ProcessInfo.processInfo.environment["GBOX_RENDER_WEB"] != nil {
            claude.reset()
            claude.send("find the bills logo")
            wait { claude.busy }
            wait(20) { !claude.busy }
            shot("12b-claude-web-picture", settle: 8)
        }

        let site = fm.temporaryDirectory.appendingPathComponent("gbox-render-site")
        try? fm.createDirectory(at: site, withIntermediateDirectories: true)
        store.tabs[work.id] = .code
        let build = store.engines.session(for: work, mode: .code)
        build.setFolder(site)
        build.warmUp()
        wait { build.model != nil }
        build.send("make a page")
        wait { build.busy }
        wait(20) { !build.busy }
        shot("13-claude-built", settle: 2.5)
        build.preview = .file(site.appendingPathComponent("preview.html"))
        shot("14-claude-preview-panel", settle: 3)

        func webView(in view: NSView) -> WKWebView? {
            if let web = view as? WKWebView, web.url?.isFileURL == true { return web }
            for child in view.subviews { if let web = webView(in: child) { return web } }
            return nil
        }
        if let web = main.contentView.flatMap({ webView(in: $0) }) {
            var done = false
            web.takeSnapshot(with: nil) { image, _ in
                if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) {
                    try? rep.representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent("14b-preview-page.png"))
                }
                done = true
            }
            wait(10) { done }
            print("  preview page: \(web.url?.lastPathComponent ?? "?")  ·  title: \(web.title ?? "")")
        }
        // A box's secrets: the Overview row, and the panel that lists them (values only ever shown masked).
        build.preview = nil
        _ = Secrets.save(work, [Secrets.Entry(name: "ROBLOX_OPEN_CLOUD_KEY", value: "render-only-value-7f3a"),
                                Secrets.Entry(name: "GITHUB_TOKEN", value: "render-only-value-91c2")])
        store.tabs[work.id] = .overview
        shot("15-overview", settle: 2.5)
        let panel = stage(SecretsPanel(box: work).padding(24).background(Theme.bg), size: NSSize(width: 428, height: 470))
        spin(1.2)
        if let view = panel.contentView { save(view, to: folder.appendingPathComponent("16-secrets-panel.png")) }
        print("  drew  16-secrets-panel")

        build.stop()
        try? fm.removeItem(at: site)

        chat.stop(); code.stop(); claude.stop()
        try? fm.removeItem(at: project)
        print("Rendered to \(folder.path)")
        return 0
    }
}
