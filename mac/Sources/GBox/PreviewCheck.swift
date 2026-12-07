import AppKit
import Foundation

/// Checks for previews of what a conversation builds, on both kinds of box, with the stand-in engines.
extension SelfCheck {
    static func previewChecks(store: BoxStore) {
        let stoodIn = ProcessInfo.processInfo.environment["GBOX_CLAUDE_BIN"]?.contains("fake-claude") == true
            && ProcessInfo.processInfo.environment["GBOX_CODEX_BIN"]?.contains("fake-codex") == true
        guard stoodIn else { return }
        print("Previews of what a conversation builds")
        let fm = FileManager.default
        let claude = store.addBox(name: "Preview Claude", colorHex: "4C8DFF")
        let codex = store.addBox(name: "Preview Codex", colorHex: "34D399", suite: .codex)
        fm.createFile(atPath: Paths.claudeConfig(claude).appendingPathComponent("fake-signed-in").path, contents: nil)
        try? Data("previews@example.com".utf8).write(to: Paths.codexHome(codex).appendingPathComponent("fake-signed-in"))
        func lastTurn(_ session: EngineSession) -> [EngineItem] {
            guard let from = session.items.lastIndex(where: { if case .user = $0.kind { return true } else { return false } }) else { return [] }
            return Array(session.items[(from + 1)...])
        }
        func names(_ things: [PreviewTarget]) -> [String] { things.map(\.name) }

        let project = Paths.root.appendingPathComponent("preview-project")
        try? fm.createDirectory(at: project, withIntermediateDirectories: true)
        let code = EngineSession(box: claude, mode: .code)
        code.setFolder(project)
        code.send("make a page")
        wait(15) { !code.busy && texts(code).last?.contains("Built") == true }
        let made = Built.things(in: lastTurn(code), box: claude, folder: code.folder, last: true)
        check("a Claude box shows the page it wrote, the picture its reply names, and the local address it started",
              names(made) == ["preview.html", "chart.png", "localhost:5173"]
              && made.first?.isWeb == true && made.dropFirst().first?.isPicture == true && made.last?.isPage == true)
        check("what it shows are real files in the folder it worked in",
              made.prefix(2).allSatisfy { $0.url.path.hasPrefix(project.standardizedFileURL.path) && fm.fileExists(atPath: $0.url.path) })
        code.send("hello")
        wait(15) { !code.busy && texts(code).last?.contains("hello") == true }
        check("a turn that builds nothing shows no previews",
              Built.things(in: lastTurn(code), box: claude, folder: code.folder, last: true).isEmpty)
        code.stop()

        let chat = EngineSession(box: claude, mode: .chat)
        chat.send("take a screenshot")
        wait(15) { !chat.busy && texts(chat).last?.contains("viewport") == true }
        let shot = tools(chat).last
        check("a picture inside an MCP tool's result is kept in the box's own temp space",
              shot?.isMCP == true && shot?.pictures.count == 1
              && shot?.pictures.first?.hasPrefix(Paths.temp(claude).appendingPathComponent("pictures").path) == true
              && shot?.pictures.first.flatMap { NSImage(contentsOfFile: $0) }?.isValid == true)
        let shown = Built.things(in: lastTurn(chat), box: claude, folder: chat.folder, last: true)
        check("and is shown under the reply", shown.count == 1 && shown.first?.isPicture == true && shown.first?.url.path == shot?.pictures.first)
        chat.stop()

        let codexProject = Paths.root.appendingPathComponent("preview-codex-project")
        try? fm.createDirectory(at: codexProject, withIntermediateDirectories: true)
        let codexCode = EngineSession(box: codex, mode: .code)
        codexCode.setFolder(codexProject)
        codexCode.send("make a page")
        wait(15) { !codexCode.busy && texts(codexCode).last?.contains("Built the page") == true }
        let codexMade = Built.things(in: lastTurn(codexCode), box: codex, folder: codexCode.folder, last: true)
        check("a Codex box shows the page it wrote and the local address it serves",
              names(codexMade) == ["index.html", "127.0.0.1:8080"] && codexMade.first?.isWeb == true && codexMade.last?.isPage == true)
        codexCode.stop()

        // What a reply can and cannot bring up.
        let mine = Paths.chatHome(claude).appendingPathComponent("mine.png")
        let theirs = Paths.chatHome(codex).appendingPathComponent("theirs.png")
        let source = project.appendingPathComponent("main.swift")
        let spaced = project.appendingPathComponent("my report.pdf")
        for file in [mine, theirs, source, spaced] {
            try? fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? Data("x".utf8).write(to: file)
        }
        let reply = "See `\(mine.path)` and `\(theirs.path)`, plus [the report](<\(spaced.path)>), [line 3](preview.html:3) "
            + "and [the docs](https://example.com/a.png). Missing: `nowhere.png`."
        var write = ToolCall(name: "Write", title: "Create", summary: "", input: "", running: false)
        write.path = source.path
        var failed = ToolCall(name: "Write", title: "Create", summary: "", input: "", isError: true, running: false)
        failed.path = project.appendingPathComponent("chart.png").path
        let turn = [EngineItem(id: "t1", kind: .tool(write)), EngineItem(id: "t2", kind: .tool(failed)),
                    EngineItem(id: "a1", kind: .assistant(reply))]
        let picked = Built.things(in: turn, box: claude, folder: project, last: true)
        check("a reply can bring up this box's files, by link, code or path, with or without spaces",
              names(picked.filter { !$0.isRemote }) == ["mine.png", "my report.pdf", "preview.html"])
        check("a picture on the web is only ever offered as a web picture, never opened as a page or file",
              picked.filter(\.isRemote) == [.remote(URL(string: "https://example.com/a.png")!, known: false)]
                && !picked.contains { $0.isPage })
        check("but never a file inside another box, a file that isn't there, or plain source code",
              !picked.contains { $0.url.path.contains(codex.id.uuidString) }
              && !names(picked).contains("nowhere.png") && !names(picked).contains("main.swift"))
        check("a write that failed is not offered as a preview", !names(picked).contains("chart.png"))
        let other = Built.things(in: turn, box: codex, folder: nil, last: true)
        check("the same reply in the other box shows that box's file and not this one's",
              names(other).contains("theirs.png") && !names(other).contains("mine.png"))
        check("only addresses on this Mac count as pages to preview",
              Built.localPages(in: "Try http://localhost:3000/app, http://127.0.0.1:8000. Not https://example.com or http://localhost.evil.com/x or http://localhost@evil.com/y")
                .map(\.absoluteString) == ["http://localhost:3000/app", "http://127.0.0.1:8000"])
        check("pictures, pages and documents are told apart",
              PreviewTarget.file(URL(fileURLWithPath: "/a/b.svg")).isWeb && !PreviewTarget.file(URL(fileURLWithPath: "/a/b.svg")).isPicture
              && PreviewTarget.file(URL(fileURLWithPath: "/a/b.JPG")).isPicture
              && !PreviewTarget.file(URL(fileURLWithPath: "/a/b.pdf")).isWeb && Built.showable(URL(fileURLWithPath: "/a/b.pdf"))
              && !Built.showable(URL(fileURLWithPath: "/a/b.swift")))
        store.engines.closeAll()
    }
}

/// Checks for how a box looks: its colour and what its tile shows.
extension SelfCheck {
    static func lookChecks(store: BoxStore) {
        print("How a box looks")
        check("there are plenty of colours to tell many boxes apart, none repeated",
              Theme.palette.count >= 20 && Set(Theme.palette.map(\.hex)).count == Theme.palette.count)
        check("every tile symbol on offer exists on this Mac",
              Theme.glyphs.allSatisfy { NSImage(systemSymbolName: $0.symbol, accessibilityDescription: nil) != nil }
                && Set(Theme.glyphs.map(\.symbol)).count == Theme.glyphs.count)

        let plain = store.addBox(name: "Look Plain", colorHex: "38BDF8")
        check("a new box shows its first letter", plain.glyph == nil && plain.symbol == nil && plain.letters == "L")
        let iconed = store.addBox(name: "Look Icon", colorHex: "E052D0", glyph: "sf:briefcase.fill")
        check("a box can carry a symbol in place of its letter", iconed.symbol == "briefcase.fill")
        func now(_ box: BoxProfile) -> BoxProfile { store.boxes.first { $0.id == box.id } ?? box }

        store.update(now(plain), name: "Look Plain", colorHex: "123456", pin: .keep, hidden: false, glyph: .some("W2 extra"))
        check("typed letters are kept to two characters", now(plain).letters == "W2" && now(plain).symbol == nil)
        check("any custom colour is kept as picked", now(plain).colorHex == "123456")
        store.update(now(plain), name: "Look Plain", colorHex: "123456", pin: .keep, hidden: false)
        check("an edit that does not mention the tile leaves it alone", now(plain).letters == "W2")
        store.update(now(plain), name: "Look Plain", colorHex: "123456", pin: .keep, hidden: false, glyph: .some(nil))
        check("clearing the tile goes back to the first letter", now(plain).glyph == nil && now(plain).letters == "L")

        let again = BoxStore(background: false)
        check("the symbol and colour are still there after reopening GBox",
              again.boxes.first { $0.id == iconed.id }?.symbol == "briefcase.fill"
                && again.boxes.first { $0.id == plain.id }?.colorHex == "123456")
        let old = Data(#"{"id":"11111111-2222-3333-4444-555555555555","name":"Old","colorHex":"4C8DFF","slug":"old","createdAt":0}"#.utf8)
        let read = try? JSONDecoder().decode(BoxProfile.self, from: old)
        check("a box saved before tiles could be changed still opens, showing its letter",
              read?.glyph == nil && read?.letters == "O")
        check("a colour too dark to see on graphite is lifted, a bright one is left alone",
              Theme.legible(NSColor(srgbRed: 0.02, green: 0.02, blue: 0.1, alpha: 1)) != "05051A"
                && Theme.legible(NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)) == "FF0000")
        // Deleting a box erases its web store. That used to crash GBox when no web page had been opened yet.
        store.chat.wipe(plain.id)
        _ = wait(2) { false }
        check("a box's web store can be erased even before any page was opened", true)
    }
}

/// Checks for pictures a reply links to on the web. The network is stood in for: nothing here leaves this Mac.
extension SelfCheck {
    static func webPictureChecks(store: BoxStore) {
        print("Pictures a reply links to on the web")
        let reply = """
        Here: ![the mark](https://img.example.com/a/mark.png) and [Open the logo (SVG)](https://cdn.example.com/logo?id=7),
        plus [the docs](https://example.com/docs) and https://files.example.com/x/photo.JPG. Also [again](https://img.example.com/a/mark.png).
        """
        check("a reply's pictures are found: embedded ones, links that call themselves pictures, and picture files",
              WebPictures.links(in: reply).map(\.absoluteString)
                == ["https://img.example.com/a/mark.png", "https://cdn.example.com/logo?id=7", "https://files.example.com/x/photo.JPG"])
        let risky = """
        [a logo](http://plain.example.com/a.png) [image](https://localhost/a.png) [image](https://127.0.0.1/a.png)
        [image](https://user:pw@host.example.com/a.png) [image](https://printer.local/a.png) [image](https://intranet/a.png)
        [picture](file:///etc/hosts) [image](https://[::1]/a.png)
        """
        check("only a public https address is ever fetched: not this Mac, the local network, or one carrying a sign-in",
              WebPictures.links(in: risky).isEmpty)
        check("a fetch carries no cookies, saved sign-ins or cache",
              WebPictures.plan.httpCookieStorage == nil && WebPictures.plan.urlCredentialStorage == nil
                && WebPictures.plan.urlCache == nil && !WebPictures.plan.httpShouldSetCookies)

        let stoodIn = ProcessInfo.processInfo.environment["GBOX_CLAUDE_BIN"]?.contains("fake-claude") == true
        let work = store.addBox(name: "Web Work", colorHex: "4C8DFF")
        let home = store.addBox(name: "Web Home", colorHex: "F5A524")
        var asked: [String] = []
        let svg = Data(##"<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#00338D"/></svg>"##.utf8)
        let real = WebPictures.fetch
        defer { WebPictures.fetch = real }
        WebPictures.fetch = { url in
            asked.append(url.absoluteString)
            if url.path.hasSuffix(".svg") { return (svg, "image/svg+xml") }
            if url.path.hasSuffix("page.png") { return (Data("<html><body>not a picture</body></html>".utf8), "text/html") }
            if url.path.hasSuffix("junk.png") { return (Data(repeating: 7, count: 400), "image/png") }
            if url.path.hasSuffix("huge.png") { throw WebPictures.Problem.tooBig }
            let dot = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 8, pixelsHigh: 8, bitsPerSample: 8, samplesPerPixel: 4,
                                       hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
            return (dot?.representation(using: .png, properties: [:]) ?? Data(), "image/png")
        }
        func load(_ address: String, _ box: BoxProfile) -> Result<String, WebPictures.Problem>? {
            var answer: Result<String, WebPictures.Problem>?
            Task { @MainActor in answer = await WebPictures.load(URL(string: address)!, box: box) }
            _ = wait(10) { answer != nil }
            return answer
        }
        func path(_ result: Result<String, WebPictures.Problem>?) -> String? {
            if case .success(let path)? = result { return path }
            return nil
        }
        let drawing = path(load("https://static.example.com/logos/BUF.svg", work))
        let workTemp = Paths.temp(work).path + "/"
        check("an SVG on the web is fetched and kept as a plain picture in the box's own temp space",
              drawing?.hasSuffix(".png") == true && drawing?.hasPrefix(workTemp) == true
                && drawing.flatMap { NSImage(contentsOfFile: $0) }.map { $0.size.width > $0.size.height } == true)
        let before = asked.count
        check("the same picture is not fetched twice",
              path(load("https://static.example.com/logos/BUF.svg", work)) == drawing && asked.count == before)
        let other = path(load("https://static.example.com/logos/BUF.svg", home))
        check("another box fetches its own copy into its own space",
              other != nil && other != drawing && other?.hasPrefix(Paths.temp(home).path + "/") == true)
        check("a link that turns out to be a web page is not shown", load("https://static.example.com/page.png", work) == .failure(.notAPicture))
        check("data that is not a picture is not kept", load("https://static.example.com/junk.png", work) == .failure(.notAPicture)
                && WebPictures.kept(URL(string: "https://static.example.com/junk.png")!, box: work) == nil)
        check("a picture that is too big is refused", load("https://static.example.com/huge.png", work) == .failure(.tooBig))
        let stopped = asked.count
        check("an address on this Mac is refused without asking the network",
              load("https://localhost/a.png", work) == .failure(.notAllowed) && asked.count == stopped)

        if stoodIn {
            FileManager.default.createFile(atPath: Paths.claudeConfig(work).appendingPathComponent("fake-signed-in").path, contents: nil)
            let chat = EngineSession(box: work, mode: .chat)
            chat.send("find the bills logo")
            _ = wait(15) { !chat.busy && texts(chat).last?.contains("Buffalo") == true }
            guard let from = chat.items.lastIndex(where: { if case .user = $0.kind { return true } else { return false } }) else {
                check("the stand-in answered", false)
                return
            }
            let turn = Array(chat.items[(from + 1)...])
            let made = Built.things(in: turn, box: work, folder: chat.folder, last: true, asked: "find the bills logo")
            let remote = made.compactMap { thing -> (String, Bool)? in
                if case .remote(let url, let known) = thing { return (url.absoluteString, known) }
                return nil
            }
            check("a picture the web search brought back loads by itself; one the reply came up with on its own waits to be asked",
                  remote.map(\.0) == ["https://static.www.nfl.com/league/api/clubs/logos/BUF.svg", "https://pictures.example.com/made-up/stadium.jpg"]
                    && remote.map(\.1) == [true, false])
            let typed = Built.things(in: turn, box: work, folder: chat.folder, last: true,
                                     asked: "what is https://pictures.example.com/made-up/stadium.jpg")
            check("an address you typed yourself counts as known",
                  typed.contains(.remote(URL(string: "https://pictures.example.com/made-up/stadium.jpg")!, known: true)))
            chat.stop()
        }
        store.setWebPictures(work, always: true)
        check("always showing web pictures is set per box and stays off in the others",
              store.boxes.first { $0.id == work.id }?.webPictures == true && store.boxes.first { $0.id == home.id }?.webPictures == nil)
        store.setWebPictures(work, always: false)
        check("and can be switched back to asking", store.boxes.first { $0.id == work.id }?.webPictures == nil)
    }
}
