import Foundation
import LocalAuthentication
import SwiftUI

/// Program entry. `GBox --self-check` exercises the box, PIN and hiding logic
/// against a throwaway folder (set GBOX_HOME) and exits; otherwise the app starts.
@main
enum Entry {
    static func main() {
        // Writing to an engine that has just quit must never take GBox down with it.
        signal(SIGPIPE, SIG_IGN)
        if CommandLine.arguments.contains("--self-check") {
            let failures = MainActor.assumeIsolated { SelfCheck.run() }
            exit(failures == 0 ? 0 : 1)
        }
        if let flag = CommandLine.arguments.firstIndex(of: "--render"), flag + 1 < CommandLine.arguments.count {
            let folder = URL(fileURLWithPath: CommandLine.arguments[flag + 1])
            exit(MainActor.assumeIsolated { Int32(RenderCheck.run(into: folder)) })
        }
        if CommandLine.arguments.contains("--touchid-probe") {
            exit(TouchIDProbe.run())
        }
        GBoxApp.main()
    }
}

/// `GBox --touchid-probe` shows the real Touch ID prompt for two seconds and withdraws it,
/// to confirm this build of the app is allowed to ask. Nothing is unlocked.
enum TouchIDProbe {
    static func run() -> Int32 {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            print("Touch ID unavailable: \(error?.localizedDescription ?? "unknown")")
            return 2
        }
        context.localizedFallbackTitle = ""
        var outcome = "no answer"
        var code: Int32 = 1
        let done = DispatchSemaphore(value: 0)
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "check that Touch ID works") { ok, err in
            if ok {
                outcome = "fingerprint matched"; code = 0
            } else if let err = err as? LAError, err.code == .appCancel {
                outcome = "prompt shown, then withdrawn by the probe"; code = 0
            } else {
                outcome = "failed: \(err?.localizedDescription ?? "unknown")"
            }
            done.signal()
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) { context.invalidate() }
        _ = done.wait(timeout: .now() + 6)
        print(outcome)
        return code
    }
}

@MainActor
enum SelfCheck {
    static var failures = 0

    static func check(_ name: String, _ ok: Bool) {
        print((ok ? "  ok    " : "  FAIL  ") + name)
        if !ok { failures += 1 }
    }

    static func run() -> Int {
        guard ProcessInfo.processInfo.environment["GBOX_HOME"] != nil else {
            print("Refusing to run: set GBOX_HOME to a throwaway folder first.")
            return 1
        }
        let fm = FileManager.default
        let store = BoxStore(background: false)
        func script(_ box: BoxProfile) -> Bool { fm.fileExists(atPath: TerminalCommands.scriptURL(box).path) }
        func current(_ box: BoxProfile) -> BoxProfile { store.boxes.first { $0.id == box.id }! }

        print("Boxes")
        let work = store.addBox(name: "Work", colorHex: "4C8DFF")
        let personal = store.addBox(name: "Personal Stuff!", colorHex: "F5A524")
        let dupe = store.addBox(name: "Work", colorHex: "2FD3A0")
        check("slugs are command-safe", personal.slug == "personal-stuff")
        check("duplicate names get distinct commands", dupe.slug == "work-2")
        check("each box has its own data folder", Paths.data(work) != Paths.data(personal)
              && fm.fileExists(atPath: Paths.data(work).path) && fm.fileExists(atPath: Paths.data(personal).path))
        check("data and Claude Code folders are separate per box",
              Paths.claudeConfig(work).path.hasPrefix(Paths.boxRoot(work).path)
              && !Paths.claudeConfig(work).path.hasPrefix(Paths.boxRoot(personal).path))
        let perms = (try? fm.attributesOfItem(atPath: Paths.boxRoot(work).path)[.posixPermissions] as? NSNumber)?.intValue
        check("box folders are owner-only (0700)", perms == 0o700)
        check("terminal command written for an open box", script(work))
        let text = (try? String(contentsOf: TerminalCommands.scriptURL(work), encoding: .utf8)) ?? ""
        check("terminal command pins CLAUDE_CONFIG_DIR to the box",
              text.contains("CLAUDE_CONFIG_DIR='\(Paths.claudeConfig(work).path)'"))
        check("terminal command drops inherited credentials", text.contains("unset ANTHROPIC_API_KEY"))

        print("PIN")
        let secret = store.addBox(name: "Secret", colorHex: "9B7BFF", pin: "4827", hidden: true)
        let saved = (try? String(contentsOf: Paths.boxesFile, encoding: .utf8)) ?? ""
        check("PIN is never stored in the clear", !saved.contains("4827") && current(secret).pinHash != nil)
        check("new PIN box starts unlocked for its creator", !store.isLocked(current(secret)))
        store.lockAll()
        check("lock hides a hidden box", !store.visibleBoxes.contains { $0.id == secret.id })
        check("lock removes its terminal command", !script(secret))
        check("other boxes stay visible", store.visibleBoxes.count == 3)
        check("a hidden, locked box can't be opened directly", { store.open(current(secret)); return store.pendingOpen == nil }())
        check("wrong PIN is rejected", !store.unlockAny(pin: "0000") && !store.visibleBoxes.contains { $0.id == secret.id })
        check("right PIN reveals the hidden box", store.unlockAny(pin: "4827")
              && store.visibleBoxes.contains { $0.id == secret.id } && store.selection == secret.id)
        check("unlock restores its terminal command", script(secret))

        store.update(current(work), name: "Work", colorHex: "4C8DFF", pin: .set("1111"), hidden: false)
        store.lockAll()
        check("a PIN box that isn't hidden stays listed but locked",
              store.visibleBoxes.contains { $0.id == work.id } && store.isLocked(current(work)))
        check("locked box has no terminal command", !script(work))
        check("unlocking one box doesn't unlock another", store.unlock(current(work), pin: "1111")
              && store.isLocked(current(secret)))
        check("one box's PIN doesn't open another", !store.unlock(current(secret), pin: "1111"))

        store.lockAll()
        for _ in 0..<5 { _ = store.unlockAny(pin: "9999") }
        check("five wrong tries start a cool-down", store.lockoutUntil != nil)
        check("the right PIN is refused during the cool-down", !store.unlockAny(pin: "4827"))
        store.lockoutUntil = nil

        _ = store.unlock(current(work), pin: "1111")
        store.update(current(work), name: "Work", colorHex: "4C8DFF", pin: .remove, hidden: false)
        check("removing a PIN unlocks the box for good", !current(work).hasPIN && !store.isLocked(current(work)))

        print("Touch ID")
        check("a fingerprint opens nothing until a box opts in",
              !store.applyTouchID(to: current(secret)) && !store.applyTouchIDToAll() && store.isLocked(current(secret)))
        _ = store.unlockAny(pin: "4827")
        store.update(current(secret), name: "Secret", colorHex: "9B7BFF", pin: .keep, hidden: true, touchID: true)
        store.update(current(work), name: "Work", colorHex: "4C8DFF", pin: .set("1111"), hidden: false)
        store.lockAll()
        check("the choice is saved, the box stays hidden", current(secret).usesTouchID
              && !store.visibleBoxes.contains { $0.id == secret.id })
        check("a fingerprint can't open a box that didn't opt in",
              !store.applyTouchID(to: current(work)) && store.isLocked(current(work)))
        check("a fingerprint reveals an opted-in hidden box, and only that",
              store.applyTouchIDToAll() && store.visibleBoxes.contains { $0.id == secret.id }
              && store.selection == secret.id && store.isLocked(current(work)))
        check("Touch ID restores its terminal command", script(secret))
        store.lockAll()
        check("one box's Touch ID unlock is its own", store.applyTouchID(to: current(secret)) && store.isLocked(current(work)))
        store.lockAll()
        check("the PIN still works alongside Touch ID", store.unlockAny(pin: "4827"))
        store.update(current(secret), name: "Secret", colorHex: "9B7BFF", pin: .keep, hidden: true, touchID: false)
        store.lockAll()
        check("turning Touch ID off takes effect", !store.applyTouchIDToAll() && store.isLocked(current(secret)))
        _ = store.unlock(current(work), pin: "1111")
        store.update(current(work), name: "Work", colorHex: "4C8DFF", pin: .remove, hidden: false, touchID: true)
        check("a box without a PIN can't use Touch ID", !current(work).usesTouchID && current(work).touchID == nil)

        print("Isolation")
        func mode(_ url: URL) -> Int? {
            (try? fm.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)?.intValue
        }
        func item(_ box: BoxProfile, _ id: String) -> AuditItem.State? {
            IsolationAudit.extras(box: current(box), all: store.boxes).fileAudit.first { $0.id == id }?.state
        }
        check("each box has its own private temp folder", Paths.temp(work) != Paths.temp(personal)
              && mode(Paths.temp(work)) == 0o700 && mode(Paths.temp(personal)) == 0o700)
        let workScript = (try? String(contentsOf: TerminalCommands.scriptURL(work), encoding: .utf8)) ?? ""
        check("terminal command uses only its own box's folders",
              workScript.contains("TMPDIR='\(Paths.temp(work).path)/'")
              && workScript.contains("CLAUDE_CODE_TMPDIR='\(Paths.temp(work).path)'")
              && !workScript.contains(Paths.boxRoot(personal).path) && !workScript.contains(Paths.temp(personal).path))
        check("a fresh box passes every file check",
              IsolationAudit.extras(box: current(work), all: store.boxes).fileAudit.allSatisfy { $0.state == .pass })

        print("Secrets")
        check("a box with no secrets has no secrets file and no audit row",
              !fm.fileExists(atPath: Paths.secretsFile(work).path) && item(work, "secrets") == nil)
        check("a secret is saved for one box", Secrets.save(work, [Secrets.Entry(name: "SERVICE_KEY", value: "work-secret-123456")]) == nil
              && Secrets.load(work) == [Secrets.Entry(name: "SERVICE_KEY", value: "work-secret-123456")])
        check("its file is readable by this account only (0600)", mode(Paths.secretsFile(work)) == 0o600)
        check("the box's engine is handed it", EngineRuntime.environment(for: work)["SERVICE_KEY"] == "work-secret-123456")
        check("the box's desktop app is handed it", store.appEnvironment(for: work)["SERVICE_KEY"] == "work-secret-123456")
        check("no other box is: not its engine, not its app, not its files",
              EngineRuntime.environment(for: personal)["SERVICE_KEY"] == nil && store.appEnvironment(for: personal)["SERVICE_KEY"] == nil
              && Secrets.load(personal).isEmpty && !fm.fileExists(atPath: Paths.secretsFile(personal).path))
        check("a secret can't replace what makes a box a box",
              Secrets.save(work, [Secrets.Entry(name: "CLAUDE_CONFIG_DIR", value: "/elsewhere")]) != nil
              && Secrets.save(work, [Secrets.Entry(name: "GBOX_BOX", value: "x")]) != nil
              && Secrets.nameProblem("codex_home") != nil && Secrets.nameProblem("PATH") != nil && Secrets.nameProblem("1BAD") != nil
              && Secrets.nameProblem("bad name") != nil && Secrets.valueProblem("two\nlines") != nil
              && Secrets.load(work).map(\.name) == ["SERVICE_KEY"]
              && EngineRuntime.environment(for: work)["CLAUDE_CONFIG_DIR"] == Paths.claudeConfig(work).path)
        let dotenv = Secrets.parse("# a comment\nA_KEY=abc123\nexport TOKEN=\"with spaces\"\nPLAIN = value # note\nQUOTED='a # b'\n\nbad line\n1BAD=x\nGBOX_BOX=mine\nPATH=/x\nTOKEN=again\n")
        check("a pasted .env is read, and lines it can't use are left out",
              dotenv.found == [Secrets.Entry(name: "A_KEY", value: "abc123"), Secrets.Entry(name: "PLAIN", value: "value"),
                               Secrets.Entry(name: "QUOTED", value: "a # b"), Secrets.Entry(name: "TOKEN", value: "again")]
              && dotenv.skipped == 4)
        check("a value is shown masked", Secrets.masked("work-secret-123456") == "••••••••3456" && Secrets.masked("short") == "••••••••")
        let secretScript = (try? String(contentsOf: TerminalCommands.scriptURL(work), encoding: .utf8)) ?? ""
        check("the terminal command reads its own box's secrets file and no other",
              secretScript.contains("gbox_secrets='\(Paths.secretsFile(work).path)'") && !secretScript.contains(Paths.secretsFile(personal).path)
              && !secretScript.contains("work-secret-123456"))
        // The reader is run for real: a value with spaces, quotes and a dollar sign arrives exactly, and nothing in it is executed.
        _ = Secrets.save(work, [Secrets.Entry(name: "SERVICE_KEY", value: "work-secret-123456"),
                                Secrets.Entry(name: "TRICKY", value: "a b \"c\" $(touch \(Paths.root.path)/pwned) `id` $HOME")])
        let reader = secretScript.components(separatedBy: "\n").drop { !$0.hasPrefix("gbox_secrets=") }.prefix { !$0.hasPrefix("unset gbox_secrets") }.joined(separator: "\n")
        let shell = Process()
        shell.executableURL = URL(fileURLWithPath: "/bin/zsh")
        shell.arguments = ["-f", "-c", reader + "\nprint -r -- \"$SERVICE_KEY|$TRICKY\""]
        let shellOut = Pipe()
        shell.standardOutput = shellOut
        shell.standardError = FileHandle.nullDevice
        try? shell.run()
        let printed = String(data: shellOut.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        shell.waitUntilExit()
        check("the terminal command hands them over exactly, and runs nothing inside a value",
              printed == "work-secret-123456|a b \"c\" $(touch \(Paths.root.path)/pwned) `id` $HOME\n"
              && !fm.fileExists(atPath: Paths.root.appendingPathComponent("pwned").path))
        check("a box with secrets gets an audit row, and it passes", item(work, "secrets") == .pass)
        try? fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: Paths.secretsFile(work).path)
        check("a secrets file others could read is tightened on sight",
              item(work, "secrets") == .pass && mode(Paths.secretsFile(work)) == 0o600)
        check("removing the last secret removes the file", Secrets.save(work, []) == nil
              && !fm.fileExists(atPath: Paths.secretsFile(work).path) && EngineRuntime.environment(for: work)["SERVICE_KEY"] == nil)

        try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: Paths.boxRoot(work).path)
        check("a loosened folder is locked down again", item(work, "folders") == .pass && mode(Paths.boxRoot(work)) == 0o700)

        let leak: [String: Any] = ["mcpServers": ["notes": ["command": "cat", "args": [Paths.data(work).path + "/config.json"]],
                                                  "clean": ["command": "echo", "args": ["hi"]]]]
        try? JSONSerialization.data(withJSONObject: leak).write(to: Paths.codeConfig(personal))
        let leaky = IsolationAudit.extras(box: current(personal), all: store.boxes)
        check("a box's MCP servers are read from its own config", leaky.codeMCP == ["clean", "notes"] && leaky.desktopMCP.isEmpty)
        check("an MCP server pointing into another box is caught",
              leaky.fileAudit.first { $0.id == "mcp" }?.state == .fail
              && leaky.fileAudit.first { $0.id == "mcp" }?.detail.contains("notes") == true
              && leaky.fileAudit.first { $0.id == "mcp" }?.detail.contains("clean") == false)
        check("the other box is unaffected by it", item(work, "mcp") == .pass
              && IsolationAudit.extras(box: current(work), all: store.boxes).codeMCP.isEmpty)
        try? fm.removeItem(at: Paths.codeConfig(personal))
        check("removing it clears the warning", item(personal, "mcp") == .pass)

        let link = Paths.claudeConfig(personal).appendingPathComponent("shared")
        try? fm.createSymbolicLink(at: link, withDestinationURL: Paths.claudeConfig(work))
        check("a link into another box is caught", item(personal, "links") == .fail)
        try? fm.removeItem(at: link)
        let harmless = Paths.claudeConfig(personal).appendingPathComponent("tmp-link")
        try? fm.createSymbolicLink(at: harmless, withDestinationURL: URL(fileURLWithPath: "/usr/share"))
        check("a link elsewhere is left alone", item(personal, "links") == .pass)
        try? fm.removeItem(at: harmless)

        store.setChatState(ChatState(signedIn: true, org: "org-work"), for: work.id)
        check("a box remembers the first account it signed in to",
              current(work).pinnedOrg == "org-work" && !store.accountChanged(current(work)))
        store.setChatState(ChatState(signedIn: true, org: "org-other"), for: work.id)
        check("signing in to a different account is flagged", store.accountChanged(current(work))
              && store.audit(for: current(work)).contains { $0.id == "pin" && $0.state == .fail })
        check("the first account is not silently replaced", current(work).pinnedOrg == "org-work")
        store.trustCurrentAccount(current(work))
        check("keeping the new account is an explicit choice",
              current(work).pinnedOrg == "org-other" && !store.accountChanged(current(work)))
        store.setChatState(ChatState(signedIn: true, org: "org-other"), for: personal.id)
        check("two boxes on one account are flagged in both",
              store.audit(for: current(work)).contains { $0.id == "account" && $0.state == .fail }
              && store.audit(for: current(personal)).contains { $0.id == "account" && $0.state == .fail })
        store.setChatState(ChatState(signedIn: false, org: nil), for: personal.id)
        check("signing one out clears it",
              !store.audit(for: current(work)).contains { $0.state == .fail })

        engineChecks(store: store, work: current(work), personal: current(personal), secret: current(secret))
        importChecks(store: store, work: current(work), personal: current(personal), spare: current(dupe), secret: current(secret))

        print("Reload")
        store.selection = personal.id
        store.tabs[personal.id] = .code
        let place = (try? String(contentsOf: Paths.placeFile, encoding: .utf8)) ?? ""
        let reloaded = BoxStore(background: false)
        check("the last box and tab come back after a restart",
              reloaded.selection == personal.id && reloaded.tabs[personal.id] == .code)
        check("a hidden box is never written to the place file", !place.contains(secret.id.uuidString))
        check("boxes persist", reloaded.boxes.count == 4)
        check("the remembered account survives a restart",
              reloaded.boxes.first { $0.id == work.id }?.pinnedOrg == "org-other")
        check("hidden box is hidden again after a restart", !reloaded.visibleBoxes.contains { $0.id == secret.id })
        check("PIN still works after a restart", reloaded.unlockAny(pin: "4827"))

        codexChecks(store: store, claude: current(personal))
        previewChecks(store: store)
        lookChecks(store: store)
        webPictureChecks(store: store)

        print(failures == 0 ? "All checks passed." : "\(failures) check(s) failed.")
        return failures
    }

    /// Import from the regular Claude app: any open box can, and what each box imports stays apart.
    private static func importChecks(store: BoxStore, work: BoxProfile, personal: BoxProfile, spare: BoxProfile, secret: BoxProfile) {
        print("Import: every box, kept apart")
        let fm = FileManager.default
        func current(_ box: BoxProfile) -> BoxProfile { store.boxes.first { $0.id == box.id }! }
        func threw(_ wanted: ImportError, _ body: () throws -> Void) -> Bool {
            do { try body(); return false } catch { return (error as? ImportError) == wanted }
        }
        store.lockAll()
        check("every open box offers import, a locked one does not",
              store.canImport(current(work)) && store.canImport(current(personal)) && store.canImport(current(spare))
              && !store.canImport(current(secret)))

        // A stand-in for the regular Claude app's folders.
        let base = Paths.override!.appendingPathComponent("import-src", isDirectory: true)
        let source = Importer.Source(appData: base.appendingPathComponent("Claude", isDirectory: true),
                                     codeHome: base.appendingPathComponent(".claude", isDirectory: true))
        func scratchFolder(_ name: String) -> URL {
            let url = source.appData.appendingPathComponent("scratch-workspaces/acc/org-1/\(name)", isDirectory: true)
            try? fm.createDirectory(at: url, withIntermediateDirectories: true)
            try? Data("notes".utf8).write(to: url.appendingPathComponent("notes.txt"))
            return url
        }
        let scratch = scratchFolder("scratch-2026-01-01-abc123")
        try? fm.createDirectory(at: scratch.appendingPathComponent(".build"), withIntermediateDirectories: true)
        try? Data("print('ship')".utf8).write(to: scratch.appendingPathComponent("main.lua"))
        try? Data("junk".utf8).write(to: scratch.appendingPathComponent(".build/junk.o"))
        try? fm.createSymbolicLink(at: scratch.appendingPathComponent("out"), withDestinationURL: source.appData)
        try? fm.createSymbolicLink(atPath: scratch.appendingPathComponent("alias.lua").path, withDestinationPath: "main.lua")
        try? Data("{\"lastKnownAccountUuid\":\"acc-home\"}".utf8).write(to: source.appData.appendingPathComponent("config.json"))

        func line(_ type: String, _ text: String, cwd: String) -> String {
            let message: [String: Any] = type == "user"
                ? ["role": "user", "content": text]
                : ["role": "assistant", "content": [["type": "text", "text": text]]]
            let object: [String: Any] = ["type": type, "message": message]
            let body = String(data: try! JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]), encoding: .utf8)!
            // Claude Code writes the folder as a plain field on every line.
            return "{\"cwd\":\"\(cwd)\"," + String(body.dropFirst())
        }
        func session(_ id: String, title: String, account: String, folder: URL, lines: Int) -> URL {
            let records = source.appData.appendingPathComponent("claude-code-sessions/\(account)/org-1", isDirectory: true)
            try? fm.createDirectory(at: records, withIntermediateDirectories: true)
            let record: [String: Any] = ["title": title, "cwd": folder.path, "cliSessionId": id,
                                         "lastActivityAt": 1_790_000_000_000 + Double(lines), "isArchived": false]
            try? JSONSerialization.data(withJSONObject: record).write(to: records.appendingPathComponent("local_\(id).json"))
            let project = source.codeHome.appendingPathComponent("projects/" + Importer.projectName(for: folder.path), isDirectory: true)
            try? fm.createDirectory(at: project, withIntermediateDirectories: true)
            var text = line("user", "hello from the old app", cwd: folder.path) + "\n"
            let filler = String(repeating: "x", count: 240)
            for index in 0..<lines {
                text += line("assistant", "step \(index) in \(folder.path)/main.lua \(filler)", cwd: folder.path) + "\n"
            }
            text += line("user", "the very last message", cwd: folder.path) + "\n"
            let file = project.appendingPathComponent(id + ".jsonl")
            try? Data(text.utf8).write(to: file)
            return file
        }
        let firstID = "11111111-1111-4111-8111-111111111111"
        let transcript = session(firstID, title: "Space Tycoon: ships!", account: "acc-home", folder: scratch, lines: 30_000)
        _ = session("22222222-2222-4222-8222-222222222222", title: "Balance pass", account: "acc-home", folder: scratch, lines: 40)
        _ = session("33333333-3333-4333-8333-333333333333", title: "Quarterly numbers", account: "acc-work",
                    folder: scratchFolder("scratch-work"), lines: 20)
        let looseFolder = scratchFolder("scratch-loose")
        _ = session("44444444-4444-4444-8444-444444444444", title: "Loose notes", account: "acc-free", folder: looseFolder, lines: 10)
        _ = session("55555555-5555-4555-8555-555555555555", title: "Loose notes, part two", account: "acc-free", folder: looseFolder, lines: 10)
        _ = session("66666666-6666-4666-8666-666666666666", title: "Quiet plan", account: "acc-free",
                    folder: scratchFolder("scratch-quiet"), lines: 10)
        let project = transcript.deletingLastPathComponent()
        try? fm.createDirectory(at: project.appendingPathComponent(firstID + "/tool-results"), withIntermediateDirectories: true)
        try? Data("shot".utf8).write(to: project.appendingPathComponent(firstID + "/tool-results/a.txt"))
        try? fm.createDirectory(at: project.appendingPathComponent("memory"), withIntermediateDirectories: true)
        try? Data("- likes cats".utf8).write(to: project.appendingPathComponent("memory/MEMORY.md"))
        let original = (try? Data(contentsOf: transcript)) ?? Data()

        let found = Importer.candidates(source)
        func named(_ title: String) -> ImportCandidate? { found.first { $0.title == title } }
        check("sessions of the regular Claude app are listed with their titles",
              found.count == 6 && named("Space Tycoon: ships!")?.scratch == true && Importer.currentAccount(source) == "acc-home")
        guard let first = named("Space Tycoon: ships!"), let shared = named("Balance pass"), let workOnly = named("Quarterly numbers"),
              let loose = named("Loose notes"), let looseTwo = named("Loose notes, part two"), let quiet = named("Quiet plan") else { return }

        // Which account each box is on, as its own files record it.
        func signIn(_ box: BoxProfile, account: String) {
            let config: [String: Any] = ["oauthAccount": ["accountUuid": account]]
            try? fm.createDirectory(at: Paths.claudeConfig(box), withIntermediateDirectories: true)
            try? JSONSerialization.data(withJSONObject: config).write(to: Paths.codeConfig(box))
        }
        signIn(personal, account: "ACC-HOME")
        signIn(work, account: "acc-work")
        check("each box knows its own Claude account",
              Importer.accounts(of: current(personal)) == ["acc-home"] && Importer.accounts(of: current(work)) == ["acc-work"]
              && Importer.elsewhere(than: current(personal)).accounts["acc-work"]?.name == "Work"
              && Importer.elsewhere(than: current(personal)).accounts["acc-home"] == nil)

        func holds(_ box: BoxProfile, _ candidate: ImportCandidate) -> Bool {
            let walker = fm.enumerator(at: Paths.boxRoot(box), includingPropertiesForKeys: nil)
            while let url = walker?.nextObject() as? URL {
                if url.lastPathComponent.hasPrefix(candidate.id) { return true }
            }
            return false
        }
        func empty(_ box: BoxProfile) -> Bool {
            !fm.fileExists(atPath: Paths.imported(box).path) && !fm.fileExists(atPath: Paths.importsFile(box).path)
        }

        // Personal's sessions stay out of work, and work's stay out of personal.
        check("a session from the personal account is refused in the work box",
              threw(.otherBoxAccount("Personal Stuff!")) { try Importer.run(first, into: current(work), source: source) }
              && empty(work) && !holds(work, first))
        check("a session from the work account is refused in the personal box",
              threw(.otherBoxAccount("Work")) { try Importer.run(workOnly, into: current(personal), source: source) }
              && empty(personal) && !holds(personal, workOnly))
        check("a box that no longer exists can't import",
              threw(.unknownBox) { try Importer.run(loose, into: BoxProfile(name: "Ghost", colorHex: "FFFFFF", slug: "ghost"), source: source) })

        // Each box takes its own.
        let home = current(personal)
        // A Code tab that is already open, with no folder picked, before anything is imported.
        let openCode = EngineSession(box: home, mode: .code)
        let startedEmpty = openCode.folder == nil && openCode.recents.isEmpty
        let record = try? Importer.run(first, into: home, source: source)
        let folder = URL(fileURLWithPath: record?.folder ?? "/nonexistent", isDirectory: true)
        check("a box takes its session's files into its own folder",
              record != nil && folder.path.hasPrefix(Paths.imported(home).path + "/")
              && fm.fileExists(atPath: folder.appendingPathComponent("main.lua").path))
        check("build output is left behind", !fm.fileExists(atPath: folder.appendingPathComponent(".build").path))
        check("a link pointing back at the Claude app is dropped, a link inside the folder is kept",
              (try? fm.destinationOfSymbolicLink(atPath: folder.appendingPathComponent("out").path)) == nil
              && (try? fm.destinationOfSymbolicLink(atPath: folder.appendingPathComponent("alias.lua").path)) == "main.lua")
        let target = Paths.claudeConfig(home)
            .appendingPathComponent("projects/" + Importer.projectName(for: folder.path))
            .appendingPathComponent(first.id + ".jsonl")
        let copied = (try? String(contentsOf: target, encoding: .utf8)) ?? ""
        let oldField = "\"cwd\":\"\(scratch.path)\""
        let newField = "\"cwd\":\"\(folder.path)\""
        check("the conversation lands in that box's own history, pointed at the new folder",
              copied.components(separatedBy: newField).count - 1 == 30_002 && !copied.contains(oldField))
        check("nothing else in the conversation is altered",
              copied.replacingOccurrences(of: newField, with: oldField) == String(data: original, encoding: .utf8))
        check("the original session is left exactly as it was",
              (try? Data(contentsOf: transcript)) == original && fm.fileExists(atPath: scratch.appendingPathComponent("main.lua").path)
              && fm.fileExists(atPath: scratch.appendingPathComponent(".build/junk.o").path))
        check("its saved results and the folder's memory come along",
              fm.fileExists(atPath: target.deletingPathExtension().appendingPathComponent("tool-results/a.txt").path)
              && fm.fileExists(atPath: target.deletingLastPathComponent().appendingPathComponent("memory/MEMORY.md").path))
        let listed = Transcripts.recent(box: current(home), folder: folder)
        check("it shows up under its Claude title", listed.first?.id == first.id && listed.first?.title == "Space Tycoon: ships!")
        check("importing it twice is refused", threw(.alreadyImported) { try Importer.run(first, into: current(home), source: source) })
        let again = try? Importer.run(shared, into: current(home), source: source)
        check("a second session from the same folder joins it instead of copying the files again",
              again?.folder == record?.folder && Transcripts.recent(box: current(home), folder: folder).count == 2
              && ((try? fm.contentsOfDirectory(atPath: Paths.imported(home).path)) ?? []).count == 1)
        check("the folder is offered in that box's Code tab",
              EngineState.load(current(home)).recentFolders?.contains(folder.path) == true)
        openCode.importsChanged()
        check("a Code tab that was already open lists the imports without a folder being picked",
              startedEmpty && wait { openCode.recents.count == 2 } && openCode.folder?.path == folder.path
              && openCode.recents.allSatisfy { $0.imported && $0.folder == folder.path })
        check("imports keep their place in time",
              openCode.recents.first { $0.id == first.id }.map { abs($0.date.timeIntervalSince(
                  ((try? fm.attributesOfItem(atPath: first.transcript.path))?[.modificationDate] as? Date) ?? .distantFuture)) < 1 } == true)
        check("no other box received any of it", [work, spare, secret].allSatisfy { empty($0) && !holds($0, first) && !holds($0, shared) })

        // The work box imports too, and the two never overlap.
        let workRecord = try? Importer.run(workOnly, into: current(work), source: source)
        let looseRecord = try? Importer.run(loose, into: current(work), source: source)
        check("the work box imports its own sessions into its own folder",
              workRecord?.folder.hasPrefix(Paths.imported(work).path + "/") == true
              && looseRecord?.folder.hasPrefix(Paths.imported(work).path + "/") == true
              && holds(work, workOnly) && holds(work, loose) && !holds(personal, workOnly) && !holds(personal, loose))
        // Each import has its own folder; the Code tab lists them all at once.
        let everything = Transcripts.recent(box: current(work), folder: nil)
        let chats = Paths.chatHome(work).resolvingSymlinksInPath().path
        check("Code lists a box's sessions from every folder, and none of its chats",
              Set([workOnly.id, loose.id]).isSubset(of: Set(everything.map(\.id)))
              && everything.first { $0.id == workOnly.id }?.folder == workRecord?.folder
              && everything.first { $0.id == loose.id }?.folder == looseRecord?.folder
              && workRecord?.folder != looseRecord?.folder
              && !everything.contains { $0.folder.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path } == chats })
        check("that list never shows another box's sessions",
              !everything.contains { [first.id, shared.id].contains($0.id) }
              && !Transcripts.recent(box: current(home), folder: nil).contains { [workOnly.id, loose.id].contains($0.id) })
        let workCode = EngineSession(box: current(work), mode: .code)
        if let pick = everything.first(where: { $0.id == loose.id }), let other = everything.first(where: { $0.id == workOnly.id }) {
            workCode.resume(other)
            workCode.resume(pick)
            check("opening a session moves the Code tab to that session's folder",
                  workCode.folder?.path == looseRecord?.folder && workCode.sessionID == loose.id
                  && EngineState.load(current(work)).codeFolder == looseRecord?.folder && workCode.title == pick.title)
            workCode.reopen(workOnly.id, in: other.folder ?? "")
            check("an import can be opened straight from the import sheet",
                  workCode.folder?.path == workRecord?.folder && workCode.sessionID == workOnly.id)
        } else {
            check("opening a session moves the Code tab to that session's folder", false)
        }
        workCode.reset()
        check("a session already in one box is refused in every other",
              threw(.inAnotherBox("Work")) { try Importer.run(loose, into: current(personal), source: source) }
              && threw(.inAnotherBox("Work")) { try Importer.run(loose, into: current(spare), source: source) }
              && !holds(personal, loose) && !holds(spare, loose))
        check("so is another session from a folder that is already in another box",
              threw(.inAnotherBox("Work")) { try Importer.run(looseTwo, into: current(personal), source: source) }
              && !holds(personal, looseTwo))
        check("the box that has the folder can still add to it",
              (try? Importer.run(looseTwo, into: current(work), source: source))?.folder == looseRecord?.folder)
        let apart = Set(Importer.records(current(personal)).map(\.session)).isDisjoint(with: Importer.records(current(work)).map(\.session))
            && Set(Importer.records(current(personal)).map(\.folder)).isDisjoint(with: Importer.records(current(work)).map(\.folder))
        check("the two boxes share no session and no folder", apart
              && Importer.records(current(personal)).count == 2 && Importer.records(current(work)).count == 3)

        // A hidden box's imports are kept apart too, without ever naming it.
        _ = try? Importer.run(quiet, into: current(secret), source: source)
        var hiddenError: ImportError?
        do { try Importer.run(quiet, into: current(work), source: source) } catch { hiddenError = error as? ImportError }
        check("what a hidden box holds is refused elsewhere without naming that box",
              holds(secret, quiet) && hiddenError == .inAnotherBox(nil)
              && hiddenError?.errorDescription?.contains("Secret") == false && !holds(work, quiet)
              && Importer.elsewhere(than: current(work)).sessions[quiet.id] == Importer.Owner(name: nil))

        let recent = Transcripts.items(in: target, maxBytes: 200_000)
        var opensWithNote = false
        if case .notice = recent.first?.kind { opensWithNote = true }
        var endsWithLast = false
        if case .user(let text) = recent.last?.kind { endsWithLast = text == "the very last message" }
        check("a very long conversation opens at its most recent part", opensWithNote && endsWithLast && recent.count > 100)
        let whole = Transcripts.items(in: Paths.claudeConfig(home)
            .appendingPathComponent("projects/" + Importer.projectName(for: folder.path))
            .appendingPathComponent(shared.id + ".jsonl"))
        var startsAtTop = false
        if case .user(let text) = whole.first?.kind { startsAtTop = text == "hello from the old app" }
        check("a short one is shown whole", startsAtTop && whole.count == 42)

        check("every box's audit says its imports stay put, and still passes",
              [work, personal].allSatisfy { box in
                  store.audit(for: current(box)).contains { $0.id == "import" && $0.title == "Imports stay in this box" && $0.state == .pass }
                  && IsolationAudit.extras(box: current(box), all: store.boxes).fileAudit.first { $0.id == "links" }?.state == .pass
              })
        try? fm.removeItem(at: Paths.codeConfig(personal))
        try? fm.removeItem(at: Paths.codeConfig(work))
    }

    /// Lets queued work on the main thread run until `done` is true or time runs out.
    @discardableResult
    static func wait(_ seconds: Double = 8, until done: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while !done(), Date() < deadline {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
        return done()
    }

    static func texts(_ session: EngineSession) -> [String] {
        session.items.compactMap { if case .assistant(let text) = $0.kind { return text } else { return nil } }
    }

    static func tools(_ session: EngineSession) -> [ToolCall] {
        session.items.compactMap { if case .tool(let call) = $0.kind { return call } else { return nil } }
    }

    private static func engineChecks(store: BoxStore, work: BoxProfile, personal: BoxProfile, secret: BoxProfile) {
        let fm = FileManager.default
        print("Chat & Code: reading the engine")
        let reader = EngineSession(box: work, mode: .chat)
        var signedOut = 0
        reader.onSignedOut = { signedOut += 1 }
        func stream(_ event: [String: Any]) {
            reader.handle(["type": "stream_event", "parent_tool_use_id": NSNull(), "event": event])
        }
        reader.handle(["type": "system", "subtype": "init", "session_id": "s-1", "model": "claude-x",
                       "permissionMode": "default", "mcp_servers": [["name": "Roblox_Studio", "status": "connected"]]])
        check("the engine's MCP servers and model are picked up",
              reader.servers == [MCPServer(name: "Roblox_Studio", status: "connected")] && reader.model == "claude-x"
              && reader.sessionID == "s-1")
        stream(["type": "message_start", "message": ["id": "m1"]])
        stream(["type": "content_block_start", "index": 0, "content_block": ["type": "text", "text": ""]])
        stream(["type": "content_block_delta", "index": 0, "delta": ["type": "text_delta", "text": "Hel"]])
        stream(["type": "content_block_delta", "index": 0, "delta": ["type": "text_delta", "text": "lo"]])
        check("a reply streams in as it is written", texts(reader) == ["Hello"])
        reader.handle(["type": "assistant", "parent_tool_use_id": NSNull(),
                       "message": ["id": "m1", "content": [["type": "text", "text": "Hello there"]]]])
        check("the finished reply replaces the streamed one, not doubles it", texts(reader) == ["Hello there"])
        stream(["type": "content_block_start", "index": 1,
                "content_block": ["type": "tool_use", "id": "t1", "name": "mcp__Roblox_Studio__run_code", "input": [:]]])
        stream(["type": "content_block_delta", "index": 1, "delta": ["type": "input_json_delta", "partial_json": "{\"command\":"]])
        reader.handle(["type": "assistant", "parent_tool_use_id": NSNull(),
                       "message": ["id": "m1", "content": [["type": "tool_use", "id": "t1", "name": "mcp__Roblox_Studio__run_code",
                                                              "input": ["command": "print(1)"]]]]])
        check("an MCP tool call shows once, named for its server",
              tools(reader).count == 1 && tools(reader)[0].isMCP && tools(reader)[0].title.contains("Roblox")
              && tools(reader)[0].running && tools(reader)[0].summary.contains("print(1)"))
        reader.handle(["type": "control_request", "request_id": "ask-1",
                       "request": ["subtype": "can_use_tool", "tool_name": "mcp__Roblox_Studio__run_code",
                                   "input": ["command": "print(1)"], "tool_use_id": "t1"]])
        check("Claude asks before using a tool", reader.asks.count == 1 && reader.asks[0].detail == "print(1)")
        reader.handle(["type": "control_cancel_request", "request_id": "ask-1"])
        check("a withdrawn request disappears", reader.asks.isEmpty)
        reader.handle(["type": "user", "parent_tool_use_id": NSNull(),
                       "message": ["content": [["type": "tool_result", "tool_use_id": "t1",
                                                "content": [["type": "text", "text": "1"]]]]]])
        check("the tool's result lands on its card", tools(reader)[0].result == "1" && !tools(reader)[0].running)
        reader.handle(["type": "assistant", "parent_tool_use_id": "t1",
                       "message": ["id": "sub", "content": [["type": "text", "text": "inner agent chatter"]]]])
        check("a sub-agent's inner messages stay out of the conversation", texts(reader) == ["Hello there"])
        stream(["type": "content_block_start", "index": 0, "content_block": ["type": "text", "text": ""]])
        stream(["type": "content_block_delta", "index": 0, "delta": ["type": "text_delta", "text": "All d"]])
        reader.handle(["type": "assistant", "parent_tool_use_id": NSNull(),
                       "message": ["id": "another-id", "content": [["type": "text", "text": "All done"]]]])
        check("a follow-up reply is never shown twice", texts(reader) == ["Hello there", "All done"])
        reader.handle(["type": "assistant", "parent_tool_use_id": NSNull(),
                       "message": ["id": "m3", "content": [["type": "tool_use", "id": "t2", "name": "Edit",
                                                              "input": ["file_path": "/p/a.swift", "old_string": "let a = 1",
                                                                        "new_string": "let a = 2"]]]]])
        check("a file edit carries its before and after for the diff",
              tools(reader).last?.path == "/p/a.swift" && tools(reader).last?.removed == "let a = 1"
              && tools(reader).last?.added == "let a = 2")
        reader.handle(["type": "assistant", "parent_tool_use_id": NSNull(),
                       "message": ["id": "m3", "content": [["type": "tool_use", "id": "todo1", "name": "TodoWrite",
                                                              "input": ["todos": [["content": "Read it", "activeForm": "Reading it", "status": "completed"],
                                                                                  ["content": "Fix it", "activeForm": "Fixing it", "status": "in_progress"]]]]]]])
        check("Claude's task list becomes a checklist, not a tool call",
              reader.steps.map(\.status) == ["completed", "in_progress"] && reader.steps[1].doing == "Fixing it"
              && tools(reader).count == 2)
        func call(_ name: String, path: String? = nil, added: String? = nil, removed: String? = nil, running: Bool = false) -> EngineItem {
            let title = ToolText.title(name)
            var tool = ToolCall(name: name, title: title.text, summary: "", input: "", running: running, isMCP: title.isMCP)
            tool.path = path; tool.added = added; tool.removed = removed
            return EngineItem(id: UUID().uuidString, kind: .tool(tool))
        }
        let sample = [call("Read", path: "/p/a.swift"), call("Read", path: "/p/b.swift"),
                   call("Write", path: "/p/c.swift", added: "1\n2\n3"), call("Edit", path: "/p/a.swift", added: "x\ny", removed: "x"),
                   call("Bash"), call("mcp__Roblox_Studio__run_code")]
        let folded = Activity.summary(sample, active: false)
        check("a run of tool calls folds into one plain line",
              folded.text == "Read 2 files, created c.swift, edited a.swift, ran a command, used \(ToolText.title("mcp__Roblox_Studio__run_code").text)"
              && folded.added == 5 && folded.removed == 1)
        check("while it works the line says what is happening now",
              Activity.summary([call("Read", path: "/p/a.swift"), call("Edit", path: "/p/Greeter.swift", running: true)], active: true).text
              == "Editing Greeter.swift…  ·  step 2")
        let parsedLimits = UsageLimit.parse(["five_hour": ["utilization": 55, "resets_at": "2026-12-04T20:20:00Z"],
                                             "seven_day": ["utilization": 8, "resets_at": "2026-12-11T15:00:00.000Z"],
                                             "seven_day_opus": NSNull(),
                                             "model_scoped": [["display_name": "Fable", "utilization": 15, "resets_at": NSNull()]]])
        check("plan limits are read from the engine's answer",
              parsedLimits.map(\.label) == ["5-hour limit", "Weekly · all models", "Weekly · Fable"]
              && parsedLimits.map(\.percent) == [55, 8, 15] && parsedLimits[0].resets != nil && parsedLimits[1].resets != nil
              && parsedLimits[2].resets == nil)
        check("model ids read the way people say them",
              ToolText.modelName("claude-opus-5-5") == "Opus 5.5" && ToolText.modelName("claude-sonnet-5-5-20261001") == "Sonnet 5.5"
              && ToolText.modelName("claude-fable-5-2") == "Fable 5.2")
        reader.handle(["type": "result", "subtype": "success", "is_error": false, "session_id": "s-1", "result": "ok"])
        check("no sign-in alarm on a normal reply", signedOut == 0)
        reader.handle(["type": "result", "subtype": "success", "is_error": true, "api_error": "no_credential",
                       "session_id": "s-1", "result": "Not logged in"])
        check("a missing sign-in is noticed", signedOut == 1)

        check("typed MCP commands split like a shell would",
              KnownMCP.split("npx -y \"@scope/server name\" --root '/My Files'") == ["npx", "-y", "@scope/server name", "--root", "/My Files"])
        check("only Claude's own pages count as a sign-in page",
              EngineAuth.isSignInPage(URL(string: "https://claude.com/cai/oauth/authorize?x=1")!)
              && !EngineAuth.isSignInPage(URL(string: "https://claude.com.evil.example/login")!)
              && !EngineAuth.isSignInPage(URL(string: "http://claude.ai/login")!)
              && !EngineAuth.isSignInPage(URL(string: "file:///etc/passwd")!))

        setenv("ANTHROPIC_API_KEY", "must-not-leak", 1)
        setenv("CLAUDE_CODE_OAUTH_TOKEN", "must-not-leak", 1)
        setenv("CLAUDE_CONFIG_DIR", "/somewhere/else", 1)
        let env = EngineRuntime.environment(for: work)
        check("the engine never inherits keys or settings from outside the box",
              env["ANTHROPIC_API_KEY"] == nil && env["CLAUDE_CODE_OAUTH_TOKEN"] == nil
              && env["CLAUDE_CONFIG_DIR"] == Paths.claudeConfig(work).path
              && env["TMPDIR"] == Paths.temp(work).path + "/" && env["GBOX_HOME"] == nil)

        guard let forced = ProcessInfo.processInfo.environment["GBOX_CLAUDE_BIN"], forced.contains("fake"),
              fm.isExecutableFile(atPath: forced) else {
            print("  --    live engine checks skipped (set GBOX_CLAUDE_BIN to scripts/fake-claude.py)")
            return
        }

        print("Chat & Code: a running engine (stand-in)")
        let hub = store.engines
        let workAuth = hub.auth(for: work)
        let personalAuth = hub.auth(for: personal)
        workAuth.refresh(); personalAuth.refresh()
        check("a new box's engine starts signed out", wait { workAuth.state == .signedOut && personalAuth.state == .signedOut })

        var shownURL: URL?
        var finished: Bool?
        workAuth.signIn(show: { url in
            shownURL = url
            let fetch = Process()
            fetch.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
            fetch.arguments = ["-s", "-o", "/dev/null", url.absoluteString]
            try? fetch.run()
        }, done: { finished = $0 })
        check("sign-in hands its page to the box instead of the Mac's browser",
              wait(15) { finished != nil } && shownURL != nil && finished == true)
        check("signing one box in leaves the other signed out",
              wait { workAuth.isSignedIn } && { personalAuth.refresh(); return wait(2) { personalAuth.isSignedIn } == false }())

        let chat = hub.session(for: work, mode: .chat)
        chat.warmUp()
        check("the engine starts and lists its models", wait { chat.models.count == 5 && chat.effort == "medium" && chat.contextUsed != nil } && chat.live
              && chat.modelMenu.map(\.name) == ["Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"] && chat.currentModelName == "Opus 5.5")
        check("the box's own plan limits come from its engine",
              wait { chat.limits.count == 3 } && chat.plan == "Max" && chat.limits[0].percent == 55)
        chat.choose(model: "fable")
        chat.choose(effort: "high")
        check("picking a model and effort takes effect in the engine",
              wait { chat.model == "claude-fable-5-2" } && chat.currentModelName == "Fable 5.2"
              && !wait(0.6) { chat.effort != "high" }
              && chat.modelMenu.first { chat.isCurrent($0) }?.name == "Fable 5.2")
        chat.choose(model: "opus")
        chat.send("hello")
        check("a message gets a streamed reply",
              wait { !chat.busy && !texts(chat).isEmpty } && texts(chat).last?.contains("fake engine") == true
              && texts(chat).count == 1)
        func lastRun(_ box: BoxProfile) -> [String: Any] {
            let file = Paths.claudeConfig(box).appendingPathComponent("fake-last-run.json")
            return (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any] ?? [:]
        }
        let run = lastRun(work)
        check("it ran with this box's settings, sign-in and temp folder only",
              run["config"] as? String == Paths.claudeConfig(work).path
              && run["code_tmpdir"] as? String == Paths.temp(work).path
              && (run["leaked"] as? [String])?.isEmpty == true)
        check("Chat runs in the box's own scratch folder",
              (run["cwd"] as? String).map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
              == Paths.chatHome(work).resolvingSymlinksInPath().path)

        var added: String?? = nil
        hub.addMCP(work, name: "Roblox_Studio", command: ["/bin/echo", "hi"]) { added = .some($0) }
        check("an MCP server is added to this box only",
              wait { added != nil } && added! == nil
              && IsolationAudit.mcpServers(Paths.codeConfig(work)).keys.contains("Roblox_Studio")
              && IsolationAudit.mcpServers(Paths.codeConfig(personal)).isEmpty)
        check("the engine restarts and connects it, keeping the conversation",
              wait { chat.servers.contains { $0.name == "Roblox_Studio" } } && texts(chat).count == 1)

        chat.send("please use a tool")
        check("an MCP tool call waits for your say-so", wait { chat.asks.count == 1 } && chat.busy
              && tools(chat).last?.running == true)
        if let ask = chat.asks.first { chat.allow(ask) }
        check("Allow lets it run and the result comes back",
              wait { !chat.busy } && tools(chat).last?.result?.contains("Part created") == true
              && texts(chat).last?.contains("created the part") == true)
        chat.send("use a tool again")
        wait { chat.asks.count == 1 }
        if let ask = chat.asks.first { chat.deny(ask) }
        check("Deny stops it", wait { !chat.busy } && tools(chat).last?.isError == true
              && texts(chat).last?.contains("won't run") == true)

        check("the engine's slash commands are offered, internal ones left out",
              chat.commandMatches("/").map(\.name) == ["new", "compact", "context", "code-review", "init", "mcp", "model"]
              && chat.commandMatches("/co").map(\.name) == ["compact", "context", "code-review"]
              && chat.commandMatches("/compact now").isEmpty && chat.commandMatches("hello /co").isEmpty
              && chat.commands.first { $0.name == "code-review" }?.detail == "Review the current changes for bugs")
        chat.send("/context")
        check("a slash command runs in the engine and its answer shows as a reply",
              wait { !chat.busy && texts(chat).last?.contains("Context Usage") == true })

        let canvas = NSImage(size: NSSize(width: 2400, height: 1200), flipped: false) { rect in
            NSColor.systemTeal.setFill(); rect.fill(); return true
        }
        let picture = Attachment.picture(canvas, name: "shot.png")
        let pictureSize = picture?.imageData.flatMap { NSBitmapImageRep(data: $0) }.map { max($0.pixelsWide, $0.pixelsHigh) }
        check("a large picture is scaled down before it is sent", picture?.isImage == true && pictureSize == 1568
              && picture?.thumbnail != nil && picture?.mediaType == "image/png")
        let note = Paths.root.appendingPathComponent("notes for claude.txt")
        try? Data("remember the milk".utf8).write(to: note)
        let noteFile = Attachment.file(note)
        check("other files attach as files", !noteFile.isImage && noteFile.url == note)
        func lastMessage(_ box: BoxProfile) -> [String: Any] {
            let file = Paths.claudeConfig(box).appendingPathComponent("fake-last-message.json")
            return (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any] ?? [:]
        }
        chat.send("what is this?", attachments: [picture, noteFile].compactMap { $0 })
        let copied = Paths.chatHome(work).appendingPathComponent("attachments/notes for claude.txt")
        check("a picture reaches Claude as a picture, with the message",
              wait { !chat.busy } && (lastMessage(work)["images"] as? [[String: Any]])?.count == 1
              && texts(chat).last?.contains("I can see 1 image(s)") == true
              && (lastMessage(work)["text"] as? String)?.contains("what is this?") == true)
        check("an attached file is copied into the box's own chat folder and Claude is told where",
              fm.fileExists(atPath: copied.path) && (lastMessage(work)["text"] as? String)?.contains(copied.path) == true
              && !Paths.chatHome(personal).path.isEmpty
              && !fm.fileExists(atPath: Paths.chatHome(personal).appendingPathComponent("attachments").path))
        check("attachments show in the conversation above the message",
              chat.items.contains { if case .media(let refs) = $0.kind { return refs.map(\.name) == ["shot.png", "notes for claude.txt"] } else { return false } })
        var hits: [String]?
        chat.suggestFiles("notes") { hits = $0 }
        check("typing @ asks the engine for matching files", wait { hits != nil } && hits == ["attachments/notes for claude.txt"])
        chat.send("/new")
        check("/new starts a fresh conversation", chat.items.isEmpty && chat.sessionID == nil)

        chat.send("build it")
        check("a multi-step job shows a checklist and folds its tool calls",
              wait(12) { !chat.busy } && chat.steps.count == 3 && chat.steps.allSatisfy { $0.status == "completed" }
              && !tools(chat).contains { ToolText.taskTools.contains($0.name) }
              && texts(chat).last?.contains("12 tests pass") == true && chat.lastTurnSeconds != nil)

        let code = hub.session(for: work, mode: .code)
        check("Code asks for a folder before it starts", code.folder == nil && !code.live)
        let project = Paths.root.appendingPathComponent("project", isDirectory: true)
        try? fm.createDirectory(at: project, withIntermediateDirectories: true)
        code.setFolder(project)
        code.send("hello")
        check("Code runs in the folder you picked",
              wait { !code.busy && !texts(code).isEmpty }
              && (lastRun(work)["cwd"] as? String).map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
              == project.resolvingSymlinksInPath().path
              && (lastRun(work)["argv"] as? [String])?.contains("--append-system-prompt") == false)

        let other = hub.session(for: personal, mode: .chat)
        other.send("hello")
        check("the other box's engine is its own: not signed in, own folders",
              wait { !other.busy } && texts(other).isEmpty && personalAuth.state == .signedOut
              && lastRun(personal)["config"] as? String == Paths.claudeConfig(personal).path
              && lastRun(personal)["code_tmpdir"] as? String == Paths.temp(personal).path)
        check("and it sees none of the first box's MCP servers", other.servers.isEmpty)

        store.update(work, name: "Work", colorHex: "4C8DFF", pin: .set("1111"), hidden: false)
        store.lockAll()
        let fresh = hub.session(for: work, mode: .chat)
        check("locking a box stops its engines and clears the conversation",
              !chat.live && chat.items.isEmpty && !code.live && fresh !== chat && fresh.items.isEmpty)
        check("an open box's engine is left running", other.live)
        _ = store.unlock(store.boxes.first { $0.id == work.id }!, pin: "1111")
        store.update(store.boxes.first { $0.id == work.id }!, name: "Work", colorHex: "4C8DFF", pin: .remove, hidden: false)
        hub.closeAll()
        unsetenv("ANTHROPIC_API_KEY"); unsetenv("CLAUDE_CODE_OAUTH_TOKEN"); unsetenv("CLAUDE_CONFIG_DIR")
    }
}
