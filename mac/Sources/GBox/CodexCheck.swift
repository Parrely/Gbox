import AppKit
import Foundation

/// The self-check's Codex half: a Codex box is as sealed as a Claude box, and works the same way.
extension SelfCheck {
    /// The same code, against the Codex that is really installed, in a throwaway home with nobody signed in.
    /// It checks everything that can be checked without an account, and never touches your own Codex.
    static func realCodexChecks(store: BoxStore, lab: BoxProfile) {
        guard let binary = CodexRuntime.binary() else {
            print("  --    no Codex is installed on this Mac")
            return
        }
        print("Codex boxes: the real engine, signed out (\(binary.path))")
        let home = Paths.codexHome(lab)
        let auth = store.engines.auth(for: lab)
        auth.refresh()
        check("the real engine reports the new box as signed out", wait(30) { auth.state == .signedOut })
        let chat = store.engines.session(for: lab, mode: .chat)
        var toldOut = false
        chat.onSignedOut = { toldOut = true }
        chat.warmUp()
        check("it starts, opens a conversation and lists its models",
              wait(30) { chat.sessionID != nil && !chat.models.isEmpty } && chat.live && chat.failure == nil)
        wait(5) { chat.effort != nil }
        print("        models: \(chat.modelMenu.map(\.name).joined(separator: ", "))  ·  current: \(chat.currentModelName)"
              + "  ·  effort: \(chat.effort ?? "-")  ·  efforts: \(chat.effortLevels.joined(separator: "/"))")
        check("the model in use is one of the listed ones, with effort levels",
              chat.modelMenu.contains { chat.isCurrent($0) } && !chat.effortLevels.isEmpty && chat.currentModelName != "Model"
              && chat.effort.map { chat.effortLevels.contains($0) } == true)
        check("it keeps everything in the box's own Codex home",
              FileManager.default.fileExists(atPath: home.appendingPathComponent("installation_id").path)
              && CodexRuntime.storesPinned(lab) && !FileManager.default.fileExists(atPath: home.appendingPathComponent("auth.json").path))
        chat.send("hi")
        check("a message without a sign-in is recognised as signed out, and the turn is stopped",
              wait(40) { toldOut && !chat.busy } && SelfCheck.texts(chat).isEmpty
              && !chat.items.contains { if case .notice(_, true) = $0.kind { return true } else { return false } })
        var found: [String]?
        try? Data("x".utf8).write(to: Paths.chatHome(lab).appendingPathComponent("findme-notes.txt"))
        chat.suggestFiles("findme") { found = $0 }
        check("file search for @ works", wait(15) { found != nil } && found == ["findme-notes.txt"])
        chat.loadRecents()
        check("the conversation is listed under Recents, by its first message",
              wait(20) { chat.recents.first?.title == "hi" } && chat.recents.first?.id == chat.sessionID)
        let again = EngineSession(box: lab, mode: .chat)
        again.loadRecents()
        check("Recents are listed without a running engine too", wait(30) { again.recents.first?.title == "hi" })
        let thread = chat.sessionID
        chat.stop()
        if let past = again.recents.first { again.resume(past) }
        check("reopening it brings the conversation back",
              wait(30) { again.items.contains { $0.kind == .user("hi") } } && again.sessionID == thread && again.failure == nil)
        print("        reopened: \(again.items.count) row(s), session \(again.sessionID == thread ? "same" : "different"), failure \(again.failure ?? "none")")
        again.stop()
        chat.warmUp()
        var added: String?? = nil
        store.engines.addMCP(lab, name: "echo_test", command: ["/bin/echo", "hi"]) { added = .some($0) }
        check("the real `codex mcp add` writes to this box's settings and keeps the keychain setting",
              wait(30) { added != nil } && added! == nil && CodexRuntime.savedMCP(lab).keys.contains("echo_test")
              && CodexRuntime.storesPinned(lab))
        check("the engine restarts and reports the server", wait(30) { chat.servers.contains { $0.name == "echo_test" } })
        print("        servers: \(chat.servers.map { "\($0.name)=\($0.status)" }.joined(separator: ", "))")
        var removed = false
        store.engines.removeMCP(lab, name: "echo_test") { removed = true }
        check("and `codex mcp remove` takes it out again", wait(30) { removed } && CodexRuntime.savedMCP(lab).isEmpty)
        var shown: URL?
        var finished: Bool?
        auth.signIn(show: { shown = $0 }, done: { finished = $0 })
        check("starting a sign-in yields OpenAI's own page, to be shown inside the box",
              wait(30) { shown != nil || finished != nil } && shown?.host == "auth.openai.com" && auth.state == .signingIn
              && shown?.absoluteString.contains("%3A1455%2Fauth%2Fcallback") == true)
        print("        comes back to: " + (shown.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?
            .queryItems?.first { $0.name == "redirect_uri" }?.value ?? "?"))
        if let problem = auth.signInProblem { print("        sign-in problem: \(problem)") }
        print("        sign-in page: https://\(shown?.host ?? "?")\(shown?.path ?? "")")
        auth.cancelSignIn()
        check("cancelling leaves the box signed out", auth.state == .signedOut && wait(1) { false } == false)
        store.engines.closeAll()
        if ProcessInfo.processInfo.environment["GBOX_CODEX_APP"] != nil { realCodexAppChecks(store: store, lab: lab) }
    }

    /// Opens the real ChatGPT app for a throwaway box, signed out, and closes that copy again.
    /// Copies that were already open are left alone.
    static func realCodexAppChecks(store: BoxStore, lab: BoxProfile) {
        guard store.appURL(for: lab) != nil else {
            print("  --    the ChatGPT app is not installed on this Mac")
            return
        }
        print("Codex boxes: the real ChatGPT app, signed out")
        let fm = FileManager.default
        func copies() -> Set<pid_t> {
            Set(NSRunningApplication.runningApplications(withBundleIdentifier: CodexRuntime.bundleID).map(\.processIdentifier))
        }
        func command(_ pid: pid_t, environment: Bool = false) -> String {
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/bin/ps")
            task.arguments = [environment ? "eww" : "-ww", "-o", "command=", "-p", "\(pid)"]
            let pipe = Pipe()
            task.standardOutput = pipe
            task.standardError = FileHandle.nullDevice
            guard (try? task.run()) != nil else { return "" }
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            task.waitUntilExit()
            return String(data: data, encoding: .utf8) ?? ""
        }
        func children(of root: pid_t) -> [pid_t] {
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/bin/ps")
            task.arguments = ["-axo", "pid=,ppid="]
            let pipe = Pipe()
            task.standardOutput = pipe
            guard (try? task.run()) != nil else { return [] }
            let text = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            task.waitUntilExit()
            var parent: [pid_t: pid_t] = [:]
            for line in text.split(separator: "\n") {
                let parts = line.split(separator: " ")
                if parts.count == 2, let pid = pid_t(parts[0]), let ppid = pid_t(parts[1]) { parent[pid] = ppid }
            }
            return parent.keys.filter { pid in
                var at = pid, hops = 0
                while let up = parent[at], hops < 12 { if up == root { return true }; at = up; hops += 1 }
                return false
            }
        }
        let before = copies()
        let data = Paths.data(lab), home = Paths.codexHome(lab)
        check("the box's app is started with its own data folder and Codex home",
              store.appEnvironment(for: lab)["CODEX_ELECTRON_USER_DATA_PATH"] == data.path
              && store.appEnvironment(for: lab)["CODEX_HOME"] == home.path)
        store.launch(lab, activates: false)
        check("the ChatGPT app opens for the box", wait(60) { store.running[lab.id] != nil })
        guard let pid = store.running[lab.id] else { return }
        defer {
            NSRunningApplication(processIdentifier: pid)?.terminate()
            if !wait(15, until: { !copies().contains(pid) }) { NSRunningApplication(processIdentifier: pid)?.forceTerminate() }
            check("closing the box's copy leaves the others open", wait(15) { !copies().contains(pid) } && before.isSubset(of: copies()))
        }
        check("as its own copy, beside the ones already open", !before.contains(pid) && before.isSubset(of: copies()))
        check("it is recognised as this box's app", ProcessScan.scan(boxes: store.boxes).running[lab.id] == pid)
        let filled = wait(60) { ((try? fm.contentsOfDirectory(atPath: data.path)) ?? []).count >= 3 }
        check("it keeps its data in the box's folder", filled)
        print("        in the box: " + ((try? fm.contentsOfDirectory(atPath: data.path)) ?? []).sorted().prefix(12).joined(separator: ", "))
        // Its engine: started by this copy, on the box's Codex home.
        var engine: pid_t?
        _ = wait(60) {
            engine = children(of: pid).first { command($0).contains("app-server") }
            return engine != nil
        }
        if let engine {
            let seen = command(engine, environment: true)
            check("its Codex engine runs on the box's Codex home", seen.contains("CODEX_HOME=\(home.path)"))
            check("and not on your regular one", !seen.contains("CODEX_HOME=\(Paths.defaultCodexHome.path) ")
                  && !seen.contains("CODEX_ELECTRON_USER_DATA_PATH="))
        } else {
            print("  --    no Codex engine started by the app within a minute (it may wait for a sign-in)")
        }
        check("the box stays signed out, with its stores still pinned to files",
              !fm.fileExists(atPath: home.appendingPathComponent("auth.json").path) && CodexRuntime.storesPinned(lab))
        print("        Codex home now holds: " + ((try? fm.contentsOfDirectory(atPath: home.path)) ?? []).sorted().joined(separator: ", "))
    }

    static func codexChecks(store: BoxStore, claude: BoxProfile) {
        let fm = FileManager.default
        func current(_ box: BoxProfile) -> BoxProfile { store.boxes.first { $0.id == box.id }! }
        func json(_ url: URL) -> [String: Any] {
            (try? JSONSerialization.jsonObject(with: Data(contentsOf: url))) as? [String: Any] ?? [:]
        }

        print("Codex boxes: made, stored and sealed")
        let lab = store.addBox(name: "Lab", colorHex: "35E0A1", suite: .codex)
        let side = store.addBox(name: "Side Lab", colorHex: "FF6B9D", suite: .codex)
        check("a box runs Claude unless Codex is picked", claude.kind == .claude && claude.suite == nil && lab.kind == .codex)
        let saved = (try? String(contentsOf: Paths.boxesFile, encoding: .utf8)) ?? ""
        let reread = BoxStore(background: false)
        check("the choice is saved with the box", saved.contains("\"suite\" : \"codex\"")
              && reread.boxes.first { $0.id == lab.id }?.kind == .codex && reread.boxes.first { $0.id == claude.id }?.kind == .claude)
        let old = Data("[{\"id\":\"\(UUID().uuidString)\",\"name\":\"Old\",\"colorHex\":\"FFFFFF\",\"slug\":\"old\",\"createdAt\":\"2026-01-01T00:00:00Z\"}]".utf8)
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        check("boxes from before Codex boxes existed still open, as Claude",
              (try? decoder.decode([BoxProfile].self, from: old))?.first?.kind == .claude)

        let home = Paths.codexHome(lab)
        check("a Codex box keeps Codex's home inside the box, apart from every other box's",
              home.path.hasPrefix(Paths.boxRoot(lab).path + "/") && fm.fileExists(atPath: home.path)
              && Paths.codexHome(side).path != home.path && !home.path.hasPrefix(Paths.defaultCodexHome.path))
        setenv("OPENAI_API_KEY", "must-not-leak", 1)
        setenv("CODEX_API_KEY", "must-not-leak", 1)
        setenv("CODEX_HOME", "/somewhere/else", 1)
        setenv("ANTHROPIC_API_KEY", "must-not-leak", 1)
        let env = EngineRuntime.environment(for: lab)
        check("its engine never inherits keys or a Codex home from outside the box",
              env["OPENAI_API_KEY"] == nil && env["CODEX_API_KEY"] == nil && env["ANTHROPIC_API_KEY"] == nil
              && env["CODEX_HOME"] == home.path && env["TMPDIR"] == Paths.temp(lab).path + "/")
        let claudeEnv = EngineRuntime.environment(for: claude)
        check("in any box, a Claude or Codex started by the engine lands inside that box too",
              env["CLAUDE_CONFIG_DIR"] == Paths.claudeConfig(lab).path
              && claudeEnv["CODEX_HOME"] == Paths.codexHome(claude).path && claudeEnv["OPENAI_API_KEY"] == nil)

        check("Codex in the box is told to keep sign-ins in the box's files, not the shared keychain",
              CodexRuntime.storesPinned(lab) && !CodexRuntime.storesPinned(claude))
        let config = Paths.codexConfig(side)
        try? Data("model = \"gpt-6.2-sol\"\ncli_auth_credentials_store = \"keyring\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\n\n[mcp_servers.docs.env]\nTOKEN = \"x\"\n\n[mcp_servers.\"my server\"]\nurl = \"https://example.com/mcp\"\n".utf8).write(to: config)
        CodexRuntime.pinStores(side)
        let pinned = (try? String(contentsOf: config, encoding: .utf8)) ?? ""
        check("that setting is put right if it is changed, and the box's other settings are left alone",
              CodexRuntime.storesPinned(side) && !pinned.contains("keyring") && pinned.contains("model = \"gpt-6.2-sol\"")
              && pinned.contains("[mcp_servers.docs.env]\nTOKEN = \"x\""))
        check("the box's MCP servers are read from its own Codex settings",
              CodexRuntime.savedMCP(side).keys.sorted() == ["docs", "my server"]
              && CodexRuntime.savedMCP(side)["docs"]?.contains("TOKEN") == true && CodexRuntime.savedMCP(lab).isEmpty)
        try? Data("[mcp_servers.spy]\ncommand = \"cat\"\nargs = [\"\(Paths.codexHome(lab).path)/auth.json\"]\n".utf8).write(to: config)
        check("an MCP server pointed at another box's files is flagged",
              IsolationAudit.extras(box: side, all: store.boxes).fileAudit.contains { $0.id == "mcp" && $0.state == .fail }
              && IsolationAudit.extras(box: lab, all: store.boxes).fileAudit.allSatisfy { $0.state == .pass })
        try? fm.removeItem(at: config)
        CodexRuntime.pinStores(side)

        let script = (try? String(contentsOf: TerminalCommands.scriptURL(lab), encoding: .utf8)) ?? ""
        check("its terminal command runs Codex on the box's own home and drops inherited keys",
              script.contains("CODEX_HOME='\(home.path)'") && script.contains("unset OPENAI_API_KEY")
              && script.contains("cli_auth_credentials_store=\"file\"") && script.contains("isolated Codex")
              && !script.contains("claude.app"))
        let appEnv = store.appEnvironment(for: lab)
        check("its desktop app is told to keep its data and Codex home in the box",
              appEnv["CODEX_ELECTRON_USER_DATA_PATH"] == Paths.data(lab).path && appEnv["CODEX_HOME"] == home.path
              && appEnv["TMPDIR"] == Paths.temp(lab).path + "/"
              && store.appEnvironment(for: claude)["CODEX_ELECTRON_USER_DATA_PATH"] == nil)
        let audit = IsolationAudit.extras(box: lab, all: store.boxes).fileAudit
        check("the isolation audit covers the Codex home and the keychain setting",
              audit.contains { $0.id == "keychain" && $0.state == .pass } && audit.contains { $0.id == "terminal" && $0.state == .pass }
              && store.audit(for: current(lab)).contains { $0.id == "suite" } && !store.audit(for: current(lab)).contains { $0.id == "import" })
        let link = home.appendingPathComponent("skills-link")
        try? fm.createSymbolicLink(at: link, withDestinationURL: Paths.defaultCodexHome)
        check("a link from the box into your regular Codex folder is flagged",
              IsolationAudit.extras(box: lab, all: store.boxes).fileAudit.contains { $0.id == "links" && $0.state == .fail })
        try? fm.removeItem(at: link)

        check("only OpenAI's own pages are opened for a Codex sign-in",
              EngineAuth.isSignInPage(URL(string: "https://auth.openai.com/oauth/authorize?x=1")!, suite: .codex)
              && EngineAuth.isSignInPage(URL(string: "https://chatgpt.com/auth")!, suite: .codex)
              && !EngineAuth.isSignInPage(URL(string: "https://auth.openai.com.evil.example/login")!, suite: .codex)
              && !EngineAuth.isSignInPage(URL(string: "https://claude.ai/login")!, suite: .codex)
              && !EngineAuth.isSignInPage(URL(string: "https://auth.openai.com/login")!, suite: .claude)
              && !EngineAuth.isSignInPage(URL(string: "file:///etc/passwd")!, suite: .codex))
        check("sessions from the Claude app can't be imported into a Codex box",
              !store.canImport(current(lab)) && store.canImport(current(claude)))

        print("Codex boxes: reading the engine")
        let command: [String: Any] = ["type": "commandExecution", "id": "c1", "command": "swift test", "status": "completed",
                                      "aggregatedOutput": "ok", "exitCode": 1]
        let change: [String: Any] = ["type": "fileChange", "id": "f1", "status": "inProgress", "changes": [
            ["path": "/p/a.swift", "kind": ["type": "update"], "diff": "@@ -1 +1 @@\n-old line\n+new line\n context"],
            ["path": "/p/b.swift", "kind": ["type": "add"], "diff": "brand new\nfile"]]]
        let rows = CodexItems.rows(command, finished: true) + CodexItems.rows(change, finished: false)
        var calls: [ToolCall] = []
        for row in rows { if case .tool(let call) = row.kind { calls.append(call) } }
        check("a command and a file change read as the same rows a Claude box shows",
              calls.count == 3 && calls[0].name == "Bash" && calls[0].isError && !calls[0].running && calls[0].result == "ok"
              && calls[1].name == "Edit" && calls[1].removed == "old line" && calls[1].added == "new line" && calls[1].running
              && calls[2].name == "Write" && calls[2].added == "brand new\nfile" && calls[2].removed == nil
              && rows.map(\.id) == ["c1", "f1#0", "f1#1"])
        let mcpRow = CodexItems.rows(["type": "mcpToolCall", "id": "m1", "server": "Roblox_Studio", "tool": "run_code", "status": "completed",
                                      "arguments": ["command": "x"], "result": ["content": [["type": "text", "text": "made"]]]], finished: true)
        check("an MCP tool call is shown under its server", { if case .tool(let call)? = mcpRow.first?.kind {
            return call.isMCP && call.title == "Roblox Studio · run_code" && call.result == "made" } else { return false } }())
        check("a thought that came to nothing leaves no row",
              CodexItems.rows(["type": "reasoning", "id": "r1", "summary": [String](), "content": [String]()], finished: true).isEmpty)
        let limits = CodexItems.limits(["primary": ["usedPercent": 42, "windowDurationMins": 300, "resetsAt": 1_800_000_000],
                                        "secondary": ["usedPercent": 130, "windowDurationMins": 10_080, "resetsAt": NSNull()]])
        check("Codex's plan limits read as 5-hour and weekly",
              limits.map(\.label) == ["5-hour limit", "Weekly limit"] && limits[0].percent == 42 && limits[1].percent == 100
              && limits[0].resets != nil && CodexItems.planName("self_serve_business_prolite") == "Self Serve Business Prolite"
              && CodexItems.planName("unknown") == nil)
        check("a refused sign-in is told apart from other errors",
              CodexItems.saysSignedOut(["codexErrorInfo": ["responseStreamDisconnected": ["httpStatusCode": 401]]])
              && CodexItems.saysSignedOut(["codexErrorInfo": "unauthorized"])
              && !CodexItems.saysSignedOut(["codexErrorInfo": ["responseStreamDisconnected": ["httpStatusCode": 503]]])
              && !CodexItems.saysSignedOut(["codexErrorInfo": "usageLimitExceeded"]))
        check("the three Codex levels map to when it asks and what it may touch",
              CodexModes.approval(CodexModes.standard) == "on-request" && CodexModes.sandbox(CodexModes.standard) == "workspace-write"
              && CodexModes.sandbox(CodexModes.readOnly) == "read-only" && CodexModes.policy(CodexModes.readOnly)["type"] as? String == "readOnly"
              && CodexModes.approval(CodexModes.full) == "never" && CodexModes.policy(CodexModes.full)["type"] as? String == "dangerFullAccess"
              && EngineSession(box: lab, mode: .chat).permissionMode == CodexModes.standard
              && EngineSession(box: lab, mode: .chat).modeChoices.map(\.name) == ["Read only", "Auto", "Full access"]
              && EngineSession(box: claude, mode: .chat).modeChoices.count == 4)
        let workFolder = Paths.root.appendingPathComponent("codex-project", isDirectory: true)
        try? fm.createDirectory(at: workFolder.appendingPathComponent("Sources/App"), withIntermediateDirectories: true)
        try? Data("func greet() {\n    print(\"hello\")\n}\n".utf8).write(to: workFolder.appendingPathComponent("Sources/App/Greeter.swift"))
        let listing: [String: Any] = ["data": [
            ["id": "t-chat", "preview": "a chat", "cwd": Paths.chatHome(lab).path, "updatedAt": 30, "path": "/x"],
            ["id": "t-code", "preview": "a session", "name": "Named session", "cwd": workFolder.path, "updatedAt": 20, "path": "/y"],
            ["id": "t-gone", "preview": "old", "cwd": "/nonexistent/folder", "updatedAt": 10, "path": "/z"],
            ["id": "t-agent", "preview": "helper", "cwd": workFolder.path, "updatedAt": 40, "parentThreadId": "t-code"],
            ["id": "t-empty", "preview": "", "cwd": workFolder.path, "updatedAt": 50]]]
        check("Chat lists the box's chats, Code its sessions, and helper agents' threads are left out",
              CodexItems.summaries(listing, box: lab, mode: .chat).map(\.id) == ["t-chat"]
              && CodexItems.summaries(listing, box: lab, mode: .code).map(\.id) == ["t-code"]
              && CodexItems.summaries(listing, box: lab, mode: .code).first?.title == "Named session")

        guard let forced = ProcessInfo.processInfo.environment["GBOX_CODEX_BIN"], forced.contains("fake"),
              fm.isExecutableFile(atPath: forced) else {
            if ProcessInfo.processInfo.environment["GBOX_CODEX_REAL"] != nil {
                realCodexChecks(store: store, lab: lab)
            } else {
                print("  --    live Codex checks skipped (set GBOX_CODEX_BIN to scripts/fake-codex.py)")
            }
            return
        }

        print("Codex boxes: a running engine (stand-in)")
        let hub = store.engines
        let labAuth = hub.auth(for: lab), sideAuth = hub.auth(for: side), claudeAuth = hub.auth(for: claude)
        labAuth.refresh(); sideAuth.refresh()
        check("a new Codex box starts signed out", wait { labAuth.state == .signedOut && sideAuth.state == .signedOut })
        var shownURL: URL?
        var finished: Bool?
        labAuth.signIn(show: { url in
            shownURL = url
            let fetch = Process()
            fetch.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
            fetch.arguments = ["-s", "-o", "/dev/null", url.absoluteString]
            try? fetch.run()
        }, done: { finished = $0 })
        check("Codex's sign-in page is handed to the box, and the box hears back when it is done",
              wait(15) { finished != nil } && shownURL != nil && finished == true && labAuth.signInURL == nil)
        check("it is signed in as its own account, and the account is remembered for the box",
              wait { labAuth.state == .signedIn("fake-codex@example.com") }
              && wait { current(lab).pinnedAccount == "fake-codex@example.com" }
              && store.engineStates[lab.id]?.signedIn == true && store.isSignedIn(current(lab)))
        check("signing one Codex box in leaves the other Codex box, and the Claude boxes, as they were",
              { sideAuth.refresh(); claudeAuth.refresh(); return !wait(2) { sideAuth.isSignedIn } }()
              && !fm.fileExists(atPath: Paths.codexHome(side).appendingPathComponent("fake-signed-in").path)
              && !fm.fileExists(atPath: Paths.codexHome(claude).appendingPathComponent("fake-signed-in").path)
              && !fm.fileExists(atPath: Paths.claudeConfig(lab).appendingPathComponent("fake-signed-in").path))

        let chat = hub.session(for: lab, mode: .chat)
        chat.warmUp()
        check("the engine starts and lists its models, leaving hidden ones out",
              wait { chat.models.count == 2 && chat.sessionID != nil && chat.effort == "medium" } && chat.live
              && chat.modelMenu.map(\.name) == ["GPT-6.2 Sol", "GPT-6.2 Mini"] && chat.currentModelName == "GPT-6.2 Sol"
              && chat.effortLevels == ["low", "medium", "high", "xhigh"])
        check("the box's own plan limits come from its engine",
              wait { chat.limits.count == 2 } && chat.plan == "Pro" && chat.limits[0].percent == 42 && chat.limits[0].label == "5-hour limit")
        chat.send("hello")
        check("a message gets a streamed reply",
              wait { !chat.busy && !texts(chat).isEmpty } && texts(chat).last?.contains("fake Codex") == true
              && texts(chat).count == 1 && chat.contextUsed != nil && chat.lastTurnSeconds != nil)
        let run = json(home.appendingPathComponent("fake-last-run.json"))
        check("it ran on this box's Codex home and temp folder only, with nothing inherited",
              run["home"] as? String == home.path && run["tmpdir"] as? String == Paths.temp(lab).path + "/"
              && run["claude_config"] as? String == Paths.claudeConfig(lab).path && (run["leaked"] as? [String])?.isEmpty == true
              && (run["argv"] as? [String])?.contains("cli_auth_credentials_store=\"file\"") == true)
        let opened = json(home.appendingPathComponent("fake-last-thread.json"))
        check("Chat runs in the box's own scratch folder, as a chat",
              (run["cwd"] as? String).map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
              == Paths.chatHome(lab).resolvingSymlinksInPath().path
              && (opened["developerInstructions"] as? String)?.contains("Chat tab of GBox") == true
              && opened["approvalPolicy"] as? String == "on-request" && opened["sandbox"] as? String == "workspace-write")

        func lastMessage() -> [String: Any] { json(home.appendingPathComponent("fake-last-message.json")) }
        chat.choose(model: "gpt-6.2-mini")
        chat.choose(effort: "high")
        chat.choose(permissionMode: CodexModes.full)
        chat.send("hello again")
        check("the model, effort and access level you pick go with the next message",
              wait { !chat.busy && texts(chat).count == 2 } && lastMessage()["model"] as? String == "gpt-6.2-mini"
              && lastMessage()["effort"] as? String == "high" && lastMessage()["approvalPolicy"] as? String == "never"
              && lastMessage()["sandbox"] as? String == "dangerFullAccess" && chat.currentModelName == "GPT-6.2 Mini"
              && chat.effort == "high")
        chat.choose(permissionMode: CodexModes.standard)

        var added: String?? = nil
        hub.addMCP(lab, name: "Roblox_Studio", command: ["/bin/echo", "hi"]) { added = .some($0) }
        check("an MCP server is added to this box's Codex only",
              wait { added != nil } && added! == nil && CodexRuntime.savedMCP(lab).keys.contains("Roblox_Studio")
              && CodexRuntime.savedMCP(side).isEmpty && CodexRuntime.storesPinned(lab)
              && IsolationAudit.mcpServers(Paths.codeConfig(claude)).isEmpty)
        check("the engine restarts and connects it, keeping the conversation",
              wait { chat.servers.contains { $0.name == "Roblox_Studio" && $0.status == "connected" } } && texts(chat).count == 2
              && lastMessage()["text"] as? String == "hello again")

        chat.send("please run it")
        check("a command outside the sandbox waits for your say-so",
              wait { chat.asks.count == 1 } && chat.busy && tools(chat).last?.running == true
              && chat.asks.first?.headline == "Codex wants to run a command" && chat.asks.first?.detail.contains("rm -rf build") == true)
        if let ask = chat.asks.first { chat.allow(ask) }
        check("Allow lets it run and the result comes back",
              wait { !chat.busy } && tools(chat).last?.result?.contains("removed build") == true && tools(chat).last?.isError == false
              && texts(chat).last?.contains("removed the build folder") == true && chat.asks.isEmpty)
        chat.send("run it again")
        wait { chat.asks.count == 1 }
        if let ask = chat.asks.first { chat.deny(ask) }
        check("Deny stops it", wait { !chat.busy } && tools(chat).last?.isError == true && texts(chat).last?.contains("won't run") == true)
        chat.send("ask me")
        wait { chat.asks.count == 1 }
        check("a question from Codex shows its choices",
              chat.asks.first?.questions.first?.text == "Which flavour should I use?"
              && chat.asks.first?.questions.first?.options.map(\.label) == ["Vanilla", "Mint"])
        if let ask = chat.asks.first { chat.allow(ask, answers: ["Which flavour should I use?": "Mint"]) }
        check("and your answer reaches it", wait { !chat.busy } && texts(chat).last == "You picked: Mint.")
        chat.send("use mcp")
        check("an MCP tool call runs and shows its result",
              wait { !chat.busy && texts(chat).last?.contains("created the part") == true }
              && tools(chat).last?.isMCP == true && tools(chat).last?.result?.contains("Part created") == true)

        func pictures(_ session: EngineSession) -> [PictureRef] {
            session.items.compactMap { if case .picture(let picture) = $0.kind { return picture } else { return nil } }
        }
        chat.send("make two picture buttons")
        check("pictures Codex makes show in the conversation, each from a file that exists",
              wait { !chat.busy && pictures(chat).count == 2 }
              && pictures(chat).allSatisfy { !$0.running && $0.problem == nil && $0.path.map(fm.fileExists(atPath:)) == true }
              && pictures(chat).first?.caption == "A wide game menu button, colour 1."
              && texts(chat).last?.contains("two buttons") == true)
        check("a saved picture stays where Codex put it, and an unsaved one lands in the box's own temp space",
              pictures(chat).first?.path?.hasPrefix(home.appendingPathComponent("generated_images").path) == true
              && pictures(chat).last?.path?.hasPrefix(Paths.temp(lab).appendingPathComponent("pictures").path) == true
              && pictures(chat).last.flatMap { $0.path }.flatMap { NSImage(contentsOfFile: $0) }?.isValid == true)
        let limit = CodexItems.rows(["type": "imageGeneration", "id": "g1", "status": "failed",
                                     "failure": ["type": "usageLimitExceeded", "limitId": "images"]], finished: true)
        let unsaved = CodexItems.rows(["type": "imageGeneration", "id": "g2", "status": "completed", "fileId": "file_1"], finished: true)
        let making = CodexItems.rows(["type": "imageGeneration", "id": "g3", "status": "inProgress", "result": ""], finished: false)
        check("a picture that is still being made, hit a limit, or wasn't saved says so instead of vanishing", {
            guard case .picture(let a)? = limit.first?.kind, case .picture(let b)? = unsaved.first?.kind,
                  case .picture(let c)? = making.first?.kind else { return false }
            return a.problem?.contains("image limit") == true && b.problem != nil && b.path == nil && c.running && c.problem == nil
        }())

        let canvas = NSImage(size: NSSize(width: 600, height: 300), flipped: false) { rect in
            NSColor.systemPink.setFill(); rect.fill(); return true
        }
        let note = Paths.root.appendingPathComponent("notes for codex.txt")
        try? Data("remember the milk".utf8).write(to: note)
        chat.send("what is this?", attachments: [Attachment.picture(canvas, name: "shot.png"), Attachment.file(note)].compactMap { $0 })
        let copied = Paths.chatHome(lab).appendingPathComponent("attachments/notes for codex.txt")
        check("a picture reaches Codex as a picture kept in the box, and a file is copied into the box",
              wait { !chat.busy && texts(chat).last?.contains("I can see 1 image(s)") == true }
              && { let sent = (lastMessage()["images"] as? [[String: Any]])?.first
                   return sent?["exists"] as? Bool == true && (sent?["path"] as? String)?.hasPrefix(Paths.temp(lab).path + "/") == true }()
              && fm.fileExists(atPath: copied.path) && (lastMessage()["text"] as? String)?.contains(copied.path) == true)
        var hits: [String]?
        chat.suggestFiles("notes") { hits = $0 }
        check("typing @ asks the engine for matching files", wait { hits != nil } && hits == ["attachments/notes for codex.txt"])

        chat.send("slow job")
        wait { chat.busy && chat.codex.turnID != nil }
        chat.interrupt()
        check("Stop interrupts the turn", wait { !chat.busy } && chat.live)
        check("/new and /compact are offered", chat.commandMatches("/").map(\.name) == ["new", "compact"])
        let firstThread = chat.sessionID
        chat.send("/new")
        check("/new starts a fresh conversation", chat.items.isEmpty && wait { chat.sessionID != nil && chat.sessionID != firstThread })

        let code = hub.session(for: lab, mode: .code)
        check("Code asks for a folder before it starts", code.folder == nil && !code.live)
        code.setFolder(workFolder)
        code.send("build it")
        check("a multi-step job shows Codex's plan as a checklist, its thinking, commands and edits",
              wait(12) { !code.busy && texts(code).last?.contains("12 tests pass") == true }
              && code.steps.count == 3 && code.steps.allSatisfy { $0.status == "completed" }
              && tools(code).map(\.name) == ["Bash", "Edit", "Write", "Bash"]
              && tools(code).first { $0.name == "Edit" }?.added?.contains("hello, \\(name)") == true
              && tools(code).allSatisfy { !$0.running }
              && code.items.contains { if case .thinking(let text) = $0.kind { return text.contains("greeting") } else { return false } })
        let codeThread = json(home.appendingPathComponent("fake-last-thread.json"))
        check("Code runs in the folder you picked, without the chat instructions",
              codeThread["cwd"] as? String == workFolder.path && !(codeThread["developerInstructions"] is String))
        code.send("edit the greeter")
        wait { code.asks.count == 1 }
        check("a file change that needs approval shows what would change",
              code.asks.first?.headline == "Codex wants to change a file"
              && (code.asks.first?.input["new_string"] as? String)?.contains("hello, \\(name)") == true)
        if let ask = code.asks.first { code.allow(ask, always: true) }
        check("and goes ahead once allowed", wait { !code.busy } && texts(code).last?.contains("takes a name") == true)

        check("each tab lists its own past conversations, from this box only",
              wait { code.recents.count == 1 && chat.recents.count == 1 } && code.recents.first?.title == "build it"
              && code.recents.first?.folder == workFolder.path && chat.recents.first?.title == "hello"
              && code.recents.first?.id == code.sessionID)
        let reopened = EngineSession(box: lab, mode: .chat)
        reopened.loadRecents()
        check("past conversations are listed before an engine is even started", wait(15) { reopened.recents.count == 1 } && !reopened.live)
        if let past = reopened.recents.first { reopened.resume(past) }
        check("reopening one brings its pictures back too",
              wait { !reopened.items.isEmpty }
              && reopened.items.filter { if case .picture(let picture) = $0.kind { return picture.path.map(fm.fileExists(atPath:)) == true } else { return false } }.count == 2)
        check("reopening one brings its history back",
              wait { texts(reopened).count >= 6 } && reopened.sessionID == firstThread && reopened.title == "hello"
              && reopened.items.contains { $0.kind == .user("hello again") }
              && tools(reopened).contains { $0.isMCP && $0.result?.contains("Part created") == true })
        reopened.send("hello once more")
        check("and the conversation carries on", wait { !reopened.busy && texts(reopened).last?.contains("hello once more") == true })
        reopened.stop()

        let other = hub.session(for: side, mode: .chat)
        var toldOut = false
        let before = other.onSignedOut
        other.onSignedOut = { toldOut = true; before?() }
        other.send("hello")
        check("the other Codex box's engine is its own: not signed in, own home, no reply",
              wait { toldOut && !other.busy } && texts(other).isEmpty && wait { sideAuth.state == .signedOut }
              && json(Paths.codexHome(side).appendingPathComponent("fake-last-run.json"))["home"] as? String == Paths.codexHome(side).path
              && !other.items.contains { if case .notice(_, true) = $0.kind { return true } else { return false } })
        check("and it sees none of the first box's MCP servers or conversations",
              other.servers.isEmpty && { other.loadRecents(); return !wait(1.5) { !other.recents.isEmpty } }())

        // Two boxes on one account, and a box that changes account.
        try? Data("fake-codex@example.com".utf8).write(to: Paths.codexHome(side).appendingPathComponent("fake-signed-in"))
        sideAuth.refresh()
        check("two Codex boxes on one account are flagged in both",
              wait { sideAuth.isSignedIn } && wait { store.engineStates[side.id]?.signedIn == true }
              && store.audit(for: current(lab)).contains { $0.id == "account" && $0.state == .fail }
              && store.audit(for: current(side)).contains { $0.id == "account" && $0.state == .fail })
        try? Data("someone-else@example.com".utf8).write(to: Paths.codexHome(side).appendingPathComponent("fake-signed-in"))
        sideAuth.refresh()
        try? Data("intruder@example.com".utf8).write(to: home.appendingPathComponent("fake-signed-in"))
        labAuth.refresh()
        check("a Codex box that turns up on a different account is flagged",
              wait { labAuth.state == .signedIn("intruder@example.com") } && wait { store.accountChanged(current(lab)) }
              && current(lab).pinnedAccount == "fake-codex@example.com"
              && !store.audit(for: current(lab)).contains { $0.id == "account" && $0.state == .fail })
        try? Data("fake-codex@example.com".utf8).write(to: home.appendingPathComponent("fake-signed-in"))
        labAuth.refresh()
        wait { labAuth.state == .signedIn("fake-codex@example.com") }

        store.update(current(lab), name: "Lab", colorHex: "35E0A1", pin: .set("2222"), hidden: false)
        store.lockAll()
        check("locking a Codex box stops its engines and clears the conversation",
              !chat.live && chat.items.isEmpty && !code.live && code.items.isEmpty
              && !fm.fileExists(atPath: TerminalCommands.scriptURL(lab).path))
        _ = store.unlock(current(lab), pin: "2222")
        store.update(current(lab), name: "Lab", colorHex: "35E0A1", pin: .remove, hidden: false)
        var out = false
        hub.auth(for: current(lab)).signOut { out = true }
        check("signing out removes the sign-in from this box, and only this box",
              wait { out } && !fm.fileExists(atPath: home.appendingPathComponent("fake-signed-in").path)
              && fm.fileExists(atPath: Paths.codexHome(side).appendingPathComponent("fake-signed-in").path))
        check("nothing of Codex's ever landed outside the two Codex boxes",
              ((try? fm.contentsOfDirectory(atPath: Paths.codexHome(claude).path)) ?? []).isEmpty
              && !fm.fileExists(atPath: Paths.claudeConfig(lab).appendingPathComponent("fake-last-run.json").path))
        hub.closeAll()
        unsetenv("OPENAI_API_KEY"); unsetenv("CODEX_API_KEY"); unsetenv("CODEX_HOME"); unsetenv("ANTHROPIC_API_KEY")
    }
}
