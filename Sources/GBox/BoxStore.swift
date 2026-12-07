import AppKit
import SwiftUI

@MainActor
final class BoxStore: ObservableObject {
    static let claudeBundleID = "com.anthropic.claudefordesktop"

    @Published var boxes: [BoxProfile] = []
    @Published var selection: UUID? {
        didSet { rememberPlace() }
    }
    @Published var running: [UUID: pid_t] = [:]
    @Published var foreign: [ForeignInstance] = []
    @Published var snapshots: [UUID: BoxSnapshot] = [:]
    @Published var sizes: [UUID: Int64] = [:]
    @Published var extras: [UUID: BoxExtras] = [:]
    @Published var regularAccountUUID: String?
    @Published var claudeAppURL: URL?
    /// The ChatGPT desktop app, which Codex boxes open.
    @Published var codexAppURL: URL?
    /// What each Codex box's engine last said about its sign-in.
    @Published var engineStates: [UUID: EngineState] = [:]
    @Published var pathInstalled = false
    @Published var touchIDAvailable = false
    private var touchIDPrompting = false

    /// Boxes whose PIN has been entered since GBox started (or since the last Lock).
    @Published var unlocked: Set<UUID> = []
    /// A locked box the user tried to open; it opens as soon as its PIN is entered.
    @Published var pendingOpen: UUID?
    @Published var lockoutUntil: Date?
    /// Boxes that finished signing in a moment ago, for the confirmation banner.
    @Published var freshlySignedIn: Set<UUID> = []
    /// Boxes GBox has asked Claude to start and that haven't shown up yet.
    @Published var launching: Set<UUID> = []

    /// Built-in chat: one live page per box, and what is known about each box's chat sign-in.
    let chat = ChatSessions()
    let engines = EngineHub()
    @Published var chatStates: [UUID: ChatState] = [:]
    @Published var tabs: [UUID: BoxTab] = [:] {
        didSet { rememberPlace() }
    }

    @Published var editor: EditorMode?
    @Published var signInGuard: BoxProfile?
    @Published var pendingDelete: BoxProfile?
    @Published var showUnlock = false
    @Published var errorMessage: String?

    private let background: Bool
    private var timer: Timer?
    private var tick = 0
    private var failedAttempts = 0
    private var observers: [NSObjectProtocol] = []

    // MARK: Visibility

    /// Hidden boxes only exist in the interface while unlocked.
    var visibleBoxes: [BoxProfile] { boxes.filter { !$0.isHidden || unlocked.contains($0.id) } }
    var selectedBox: BoxProfile? { visibleBoxes.first { $0.id == selection } }
    func isLocked(_ box: BoxProfile) -> Bool { box.hasPIN && !unlocked.contains(box.id) }
    private func isConcealed(_ box: BoxProfile) -> Bool { box.isHidden && isLocked(box) }

    /// `background: false` skips timers, shortcuts and observers (used by the self-check).
    init(background: Bool = true) {
        self.background = background
        load()
        locateClaude()
        pathInstalled = TerminalCommands.isOnPath()
        touchIDAvailable = background && Biometrics.available
        syncSideEffects()
        loadChatStates()
        chat.onStateChange = { [weak self] id, state in self?.setChatState(state, for: id) }
        engines.onAccount = { [weak self] id, name in self?.engineSignedIn(id, as: name) }
        for box in boxes where box.kind == .codex { engineStates[box.id] = EngineState.load(box) }
        guard background else { return }
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
        // Re-lock when the screen sleeps or the user switches away.
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            observers.append(workspace.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.lockAll(quitHidden: false) }
            })
        }
        observers.append(NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    // Leave no terminal command behind for a PIN-protected box.
                    TerminalCommands.sync(boxes: self.boxes.filter { !$0.hasPIN })
                    self.engines.closeAll()
                }
            })
    }

    // MARK: Persistence

    private func load() {
        guard let data = try? Data(contentsOf: Paths.boxesFile) else { return }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        boxes = (try? decoder.decode([BoxProfile].self, from: data)) ?? []
        // Pick up where the last session left off. Hidden boxes are never remembered.
        let place = (try? JSONSerialization.jsonObject(with: Data(contentsOf: Paths.placeFile))) as? [String: Any] ?? [:]
        var restored: [UUID: BoxTab] = [:]
        for (key, value) in place["tabs"] as? [String: String] ?? [:] {
            if let id = UUID(uuidString: key), let tab = BoxTab(rawValue: value), tab != .web,
               boxes.contains(where: { $0.id == id && !$0.isHidden }) { restored[id] = tab }
        }
        restoringPlace = true
        tabs = restored
        let last = (place["box"] as? String).flatMap(UUID.init(uuidString:))
        selection = visibleBoxes.first { $0.id == last }?.id ?? visibleBoxes.first?.id
        restoringPlace = false
    }

    private var restoringPlace = false

    /// Saves which box and tab are in front, leaving hidden boxes out entirely.
    private func rememberPlace() {
        guard !restoringPlace else { return }
        let open = boxes.filter { !$0.isHidden }
        var place: [String: Any] = [:]
        if let selection, open.contains(where: { $0.id == selection }) { place["box"] = selection.uuidString }
        var saved: [String: String] = [:]
        for box in open { if let tab = tabs[box.id] { saved[box.id.uuidString] = tab.rawValue } }
        place["tabs"] = saved
        if let data = try? JSONSerialization.data(withJSONObject: place) { try? data.write(to: Paths.placeFile, options: .atomic) }
    }

    private func save() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        do {
            try FileManager.default.createDirectory(at: Paths.root, withIntermediateDirectories: true)
            try encoder.encode(boxes).write(to: Paths.boxesFile, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: Paths.boxesFile.path)
        } catch {
            errorMessage = "Couldn't save your boxes: \(error.localizedDescription)"
        }
        syncSideEffects()
    }

    private func loadChatStates() {
        for box in boxes {
            if let data = try? Data(contentsOf: Paths.chatState(box)),
               let state = try? JSONDecoder().decode(ChatState.self, from: data) {
                chatStates[box.id] = state
            }
        }
    }

    func setChatState(_ state: ChatState, for id: UUID) {
        guard let index = boxes.firstIndex(where: { $0.id == id }) else { return }
        // Remember the first account this box's chat signed in to.
        if state.signedIn, let org = state.org, boxes[index].pinnedOrg == nil {
            boxes[index].pinnedOrg = org
            save()
        }
        guard chatStates[id] != state else { return }
        chatStates[id] = state
        if let data = try? JSONEncoder().encode(state) {
            try? data.write(to: Paths.chatState(boxes[index]), options: .atomic)
        }
    }

    /// Signed in anywhere: the built-in chat or the box's desktop app.
    func isSignedIn(_ box: BoxProfile) -> Bool {
        chatStates[box.id]?.signedIn == true || snapshots[box.id]?.signedIn == true
            || engineStates[box.id]?.signedIn == true
    }

    /// The suite's own desktop app, if it is installed.
    func appURL(for box: BoxProfile) -> URL? { box.kind == .codex ? codexAppURL : claudeAppURL }

    /// A Codex box's engine signed in: remember the first account it used, to flag a later change.
    private func engineSignedIn(_ id: UUID, as name: String?) {
        guard let index = boxes.firstIndex(where: { $0.id == id }), boxes[index].kind == .codex else { return }
        engineStates[id] = EngineState.load(boxes[index])
        if let name, boxes[index].pinnedAccount == nil {
            boxes[index].pinnedAccount = name
            save()
        }
    }

    /// The account a Codex box's engine is signed in to right now.
    private func codexAccount(_ box: BoxProfile) -> String? {
        guard box.kind == .codex, let state = engineStates[box.id], state.signedIn == true else { return nil }
        return state.account
    }

    private func syncSideEffects() {
        // Boxes made by an earlier version get anything they're missing, such as a private temp folder.
        for box in boxes { createFolders(for: box) }
        // A locked box has no terminal command and no shortcut slot it could be opened from.
        TerminalCommands.sync(boxes: boxes.filter { !isLocked($0) })
        guard background else { return }
        let visible = visibleBoxes
        HotKeyCenter.shared.register(count: visible.count) { [weak self] index in
            guard let self else { return }
            let current = self.visibleBoxes
            guard current.indices.contains(index) else { return }
            self.show(current[index])
        }
    }

    // MARK: Editing

    @discardableResult
    func addBox(name: String, colorHex: String, suite: Suite = .claude, pin: String? = nil, hidden: Bool = false,
                touchID: Bool = false, glyph: String? = nil) -> BoxProfile {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let slug = Slug.make(from: clean, taken: Set(boxes.map(\.slug)))
        var box = BoxProfile(name: clean, colorHex: colorHex, slug: slug)
        // Left out for Claude, so a box file written here still opens in an older GBox.
        box.suite = suite == .claude ? nil : suite
        box.glyph = glyph.flatMap { $0.isEmpty ? nil : $0 }
        if let pin, PIN.isValid(pin) {
            let salt = PIN.makeSalt()
            box.pinSalt = salt
            box.pinHash = PIN.hash(pin, salt: salt)
            box.hidden = hidden
            box.touchID = touchID ? true : nil
            unlocked.insert(box.id)
        }
        createFolders(for: box)
        boxes.append(box)
        selection = box.id
        save()
        if background { refresh() }
        return box
    }

    func setWebPictures(_ box: BoxProfile, always: Bool) {
        guard let i = boxes.firstIndex(where: { $0.id == box.id }) else { return }
        boxes[i].webPictures = always ? true : nil
        save()
    }

    /// `glyph`: left out keeps the tile as it is, nil goes back to the first letter.
    func update(_ box: BoxProfile, name: String, colorHex: String, pin: PINChange, hidden: Bool,
                touchID: Bool = false, glyph: String?? = .none) {
        guard let i = boxes.firstIndex(where: { $0.id == box.id }) else { return }
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean != boxes[i].name {
            boxes[i].name = clean
            boxes[i].slug = Slug.make(from: clean, taken: Set(boxes.filter { $0.id != box.id }.map(\.slug)))
        }
        boxes[i].colorHex = colorHex
        if let glyph { boxes[i].glyph = glyph.flatMap { $0.isEmpty ? nil : $0 } }
        switch pin {
        case .keep:
            break
        case .remove:
            boxes[i].pinSalt = nil
            boxes[i].pinHash = nil
        case .set(let value):
            let salt = PIN.makeSalt()
            boxes[i].pinSalt = salt
            boxes[i].pinHash = PIN.hash(value, salt: salt)
            unlocked.insert(box.id)
        }
        boxes[i].hidden = boxes[i].hasPIN ? hidden : nil
        boxes[i].touchID = boxes[i].hasPIN && touchID ? true : nil
        save()
    }

    /// Moves the box's folder to the Trash (recoverable) and forgets the box.
    func delete(_ box: BoxProfile) {
        guard running[box.id] == nil else {
            errorMessage = "Quit \(box.name) before deleting it."
            return
        }
        let root = Paths.boxRoot(box)
        if FileManager.default.fileExists(atPath: root.path) {
            do {
                try FileManager.default.trashItem(at: root, resultingItemURL: nil)
            } catch {
                errorMessage = "Couldn't move \(box.name) to the Trash: \(error.localizedDescription)"
                return
            }
        }
        chat.wipe(box.id)
        engines.close(box.id)
        boxes.removeAll { $0.id == box.id }
        chatStates[box.id] = nil
        tabs[box.id] = nil
        snapshots[box.id] = nil
        sizes[box.id] = nil
        unlocked.remove(box.id)
        if selection == box.id { selection = visibleBoxes.first?.id }
        save()
    }

    private func createFolders(for box: BoxProfile) {
        let fm = FileManager.default
        // Owner-only, so other accounts on this Mac can't read a box.
        let attrs: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
        for dir in [Paths.boxRoot(box), Paths.data(box), Paths.claudeConfig(box), Paths.codexHome(box), Paths.temp(box)] {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: attrs)
        }
        if box.kind == .codex { CodexRuntime.pinStores(box) }
    }

    // MARK: PIN and hiding

    private var lockedOut: Bool {
        if let until = lockoutUntil, until > Date() { return true }
        return false
    }

    private func registerFailure() {
        failedAttempts += 1
        if failedAttempts >= 5 {
            failedAttempts = 0
            lockoutUntil = Date().addingTimeInterval(30)
        }
    }

    /// Unlocks one box. Returns false for a wrong PIN or during a cool-down.
    @discardableResult
    func unlock(_ box: BoxProfile, pin: String) -> Bool {
        guard !lockedOut else { return false }
        guard box.matches(pin: pin) else {
            registerFailure()
            return false
        }
        failedAttempts = 0
        unlocked.insert(box.id)
        syncSideEffects()
        if pendingOpen == box.id {
            pendingOpen = nil
            open(box)
        }
        return true
    }

    /// Unlocks every locked box that uses this PIN, hidden ones included.
    @discardableResult
    func unlockAny(pin: String) -> Bool {
        guard !lockedOut else { return false }
        let matches = boxes.filter { isLocked($0) && $0.matches(pin: pin) }
        guard let first = matches.first else {
            registerFailure()
            return false
        }
        failedAttempts = 0
        for box in matches { unlocked.insert(box.id) }
        selection = first.id
        syncSideEffects()
        return true
    }

    // MARK: Built-in Chat and Code

    /// Signs the box's engine in. The sign-in page opens in the box's own web view,
    /// so it can only ever use this box's Claude account.
    func signInEngine(_ box: BoxProfile, returnTo tab: BoxTab) {
        engines.auth(for: box).signIn(show: { [weak self] url in
            guard let self else { return }
            self.chat.controller(for: box).open(url)
            self.tabs[box.id] = .web
        }, done: { [weak self] ok in
            guard let self else { return }
            self.chat.live(box.id)?.goHome()
            if self.tabs[box.id] == .web { self.tabs[box.id] = tab }
            if ok { self.engines.restart(box.id) }
        })
    }

    func cancelEngineSignIn(_ box: BoxProfile) {
        engines.auth(for: box).cancelSignIn()
        chat.live(box.id)?.goHome()
        if tabs[box.id] == .web { tabs[box.id] = .chat }
    }

    // MARK: Touch ID

    enum TouchIDOutcome { case unlocked, cancelled, nothing }

    /// Unlocks one box after a fingerprint match. Only a box that opted in can be opened this way.
    @discardableResult
    func applyTouchID(to box: BoxProfile) -> Bool {
        guard let current = boxes.first(where: { $0.id == box.id }), current.usesTouchID, isLocked(current) else { return false }
        unlocked.insert(current.id)
        syncSideEffects()
        if pendingOpen == current.id {
            pendingOpen = nil
            open(current)
        }
        return true
    }

    /// Unlocks every locked box that opted in to Touch ID, hidden ones included.
    @discardableResult
    func applyTouchIDToAll() -> Bool {
        let matches = boxes.filter { isLocked($0) && $0.usesTouchID }
        guard let first = matches.first else { return false }
        for box in matches { unlocked.insert(box.id) }
        selection = (matches.first(where: \.isHidden) ?? first).id
        syncSideEffects()
        return true
    }

    /// Asks for a fingerprint, then opens this box if it allows Touch ID.
    @discardableResult
    func unlockWithTouchID(_ box: BoxProfile) async -> Bool {
        guard touchIDAvailable, box.usesTouchID, isLocked(box), !touchIDPrompting else { return false }
        touchIDPrompting = true
        defer { touchIDPrompting = false }
        guard await Biometrics.confirm("unlock the \(box.name) box") else { return false }
        return applyTouchID(to: box)
    }

    /// Asks for a fingerprint without naming any box, then opens every box that allows Touch ID.
    /// The prompt is shown whether or not such a box exists, so it gives nothing away.
    func unlockAnyWithTouchID() async -> TouchIDOutcome {
        guard touchIDAvailable, !touchIDPrompting else { return .cancelled }
        touchIDPrompting = true
        defer { touchIDPrompting = false }
        guard await Biometrics.confirm("unlock your boxes") else { return .cancelled }
        return applyTouchIDToAll() ? .unlocked : .nothing
    }

    /// Locks every PIN-protected box again. Hidden boxes vanish, and with
    /// `quitHidden` their Claude windows are closed too.
    func lockAll(quitHidden: Bool = true) {
        guard !unlocked.isEmpty || pendingOpen != nil else { return }
        if quitHidden {
            for box in boxes where box.isHidden {
                if let pid = running[box.id] { NSRunningApplication(processIdentifier: pid)?.terminate() }
            }
        }
        // Locked boxes keep no live chat page on screen or in memory.
        for box in boxes where box.hasPIN {
            chat.close(box.id)
            engines.close(box.id)
        }
        unlocked.removeAll()
        pendingOpen = nil
        editor = nil
        if selectedBox == nil { selection = visibleBoxes.first?.id }
        syncSideEffects()
    }

    // MARK: Claude

    private func locateClaude() {
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: Self.claudeBundleID) {
            claudeAppURL = url
        } else {
            let fallback = URL(fileURLWithPath: "/Applications/Claude.app")
            claudeAppURL = FileManager.default.fileExists(atPath: fallback.path) ? fallback : nil
        }
        codexAppURL = CodexRuntime.app()
    }

    /// Other instances of this box's desktop app that are running right now, by display name.
    func othersRunning(besides box: BoxProfile) -> [String] {
        let boxNames = boxes
            .filter { $0.id != box.id && $0.kind == box.kind && running[$0.id] != nil }
            .map { isConcealed($0) ? "\(box.kind.appName) (another profile)" : $0.name }
        return boxNames + foreign.filter { $0.suite == box.kind }.map(\.label)
    }

    /// Brings GBox forward on this box. A locked box shows its PIN prompt.
    func show(_ box: BoxProfile) {
        guard visibleBoxes.contains(where: { $0.id == box.id }) else { return }
        selection = box.id
        showMainWindow()
    }

    /// Switches to the box's desktop app if it is running, otherwise starts it.
    /// A locked box asks for its PIN first.
    func open(_ box: BoxProfile) {
        if isLocked(box) {
            guard !box.isHidden else { return }
            selection = box.id
            pendingOpen = box.id
            showMainWindow()
            return
        }
        if let pid = running[box.id] {
            activate(pid)
            return
        }
        locateClaude()
        guard appURL(for: box) != nil else {
            errorMessage = box.kind == .codex
                ? "The ChatGPT desktop app isn't installed. Get it from chatgpt.com/download, then try again."
                : "Claude isn't installed. Get it from claude.ai/download, then try again."
            return
        }
        // Claude's desktop sign-in comes back as a link macOS may hand to the wrong Claude. Codex's
        // doesn't: its app shares the box's own sign-in, so there is nothing to guard.
        let signedIn = snapshots[box.id]?.signedIn ?? false
        if box.kind == .claude, !signedIn, !othersRunning(besides: box).isEmpty {
            signInGuard = box
            showMainWindow()
            return
        }
        launch(box)
    }

    /// What a box's desktop app is started with, so that everything it keeps lands in the box.
    func appEnvironment(for box: BoxProfile) -> [String: String] {
        var environment = [
            "CLAUDE_CONFIG_DIR": Paths.claudeConfig(box).path,
            "CODEX_HOME": Paths.codexHome(box).path,
            // Private temp space: no shared scratch files or sockets between boxes.
            "TMPDIR": Paths.temp(box).path + "/",
            "CLAUDE_CODE_TMPDIR": Paths.temp(box).path,
            "GBOX_BOX": box.name,
        ]
        if box.kind == .codex {
            // The ChatGPT app picks its own data folder and ignores --user-data-dir by itself.
            // This is its own switch for a separate copy: data in the box, and no hand-off to
            // a ChatGPT app that is already open.
            environment["CODEX_ELECTRON_USER_DATA_PATH"] = Paths.data(box).path
        }
        // This box's own secrets, and no other box's.
        for secret in Secrets.load(box) where environment[secret.name] == nil { environment[secret.name] = secret.value }
        return environment
    }

    func launch(_ box: BoxProfile, activates: Bool = true) {
        guard let app = appURL(for: box) else { return }
        createFolders(for: box)
        launching.insert(box.id)
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        config.activates = activates
        config.arguments = ["--user-data-dir=\(Paths.data(box).path)"]
        config.environment = appEnvironment(for: box)
        NSWorkspace.shared.openApplication(at: app, configuration: config) { [weak self] instance, error in
            Task { @MainActor in
                guard let self else { return }
                self.launching.remove(box.id)
                if let error {
                    self.errorMessage = "Couldn't open \(box.name): \(error.localizedDescription)"
                } else if let instance {
                    self.running[box.id] = instance.processIdentifier
                }
                self.refresh()
            }
        }
    }

    /// Quits every other Claude, waits for them to exit, then opens the box alone.
    func closeOthersAndOpen(_ box: BoxProfile) {
        let sameSuite = Set(boxes.filter { $0.kind == box.kind }.map(\.id))
        let pids = running.filter { $0.key != box.id && sameSuite.contains($0.key) }.map(\.value)
            + foreign.filter { $0.suite == box.kind }.map(\.pid)
        for pid in pids { NSRunningApplication(processIdentifier: pid)?.terminate() }
        launching.insert(box.id)
        let boxes = self.boxes
        Task {
            for _ in 0..<60 {
                try? await Task.sleep(nanoseconds: 250_000_000)
                let scan = await Task.detached { ProcessScan.scan(boxes: boxes) }.value
                if !scan.foreign.contains(where: { $0.suite == box.kind }),
                   scan.running.allSatisfy({ $0.key == box.id || !sameSuite.contains($0.key) }) { break }
            }
            launch(box)
        }
    }

    func quit(_ box: BoxProfile) {
        guard let pid = running[box.id] else { return }
        NSRunningApplication(processIdentifier: pid)?.terminate()
    }

    private func activate(_ pid: pid_t) {
        guard let app = NSRunningApplication(processIdentifier: pid) else { return }
        NSApp.yieldActivation(to: app)
        app.activate(from: .current, options: [.activateAllWindows])
    }

    func showMainWindow() {
        NSApp.activate(ignoringOtherApps: true)
        for window in NSApp.windows where window.identifier?.rawValue.contains("main") == true {
            window.makeKeyAndOrderFront(nil)
        }
    }

    func selectAdjacent(_ delta: Int) {
        let visible = visibleBoxes
        guard !visible.isEmpty else { return }
        let current = visible.firstIndex { $0.id == selection } ?? 0
        selection = visible[(current + delta + visible.count) % visible.count].id
    }

    // MARK: Shell

    func addToPath() {
        do {
            try TerminalCommands.addToPath()
            pathInstalled = true
        } catch {
            errorMessage = "Couldn't update ~/.zshrc: \(error.localizedDescription)"
        }
    }

    // MARK: Live state

    func refresh() {
        let boxes = self.boxes
        chat.refreshAll()
        tick += 1
        let wantSizes = tick % 40 == 1
        let wantExtras = tick % 6 == 1
        Task.detached(priority: .utility) {
            let scan = ProcessScan.scan(boxes: boxes)
            var collected: [UUID: BoxSnapshot] = [:]
            for box in boxes where box.kind == .claude { collected[box.id] = Inspector.snapshot(dataDir: Paths.data(box)) }
            var states: [UUID: EngineState] = [:]
            for box in boxes where box.kind == .codex { states[box.id] = EngineState.load(box) }
            let regular = Inspector.snapshot(dataDir: Paths.defaultClaudeData).accountUUID
            let snaps = collected, engineStates = states
            await MainActor.run {
                self.apply(scan: scan, snapshots: snaps, regular: regular)
                if self.engineStates != engineStates { self.engineStates = engineStates }
            }
            if wantExtras {
                var collectedExtras: [UUID: BoxExtras] = [:]
                for box in boxes { collectedExtras[box.id] = IsolationAudit.extras(box: box, all: boxes) }
                let result = collectedExtras
                await MainActor.run { if self.extras != result { self.extras = result } }
            }
            if wantSizes {
                let touch = Biometrics.available
                await MainActor.run { if self.touchIDAvailable != touch { self.touchIDAvailable = touch } }
                var sizes: [UUID: Int64] = [:]
                for box in boxes { sizes[box.id] = Inspector.directorySize(Paths.boxRoot(box)) }
                let result = sizes
                await MainActor.run { self.sizes = result }
            }
        }
    }

    private func apply(scan: ProcessScan.Result, snapshots new: [UUID: BoxSnapshot], regular: String?) {
        // Notice a sign-in the moment Claude records it.
        for (id, snap) in new where snap.signedIn {
            if let old = snapshots[id], !old.signedIn {
                freshlySignedIn.insert(id)
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 8_000_000_000)
                    self.freshlySignedIn.remove(id)
                }
            }
        }
        // Remember the first account each box's desktop app signed in to.
        var pinned = false
        for index in boxes.indices where boxes[index].pinnedAccount == nil {
            if let uuid = new[boxes[index].id]?.accountUUID {
                boxes[index].pinnedAccount = uuid
                pinned = true
            }
        }
        if pinned { save() }
        if running != scan.running { running = scan.running }
        if foreign != scan.foreign { foreign = scan.foreign }
        if snapshots != new { snapshots = new }
        if regularAccountUUID != regular { regularAccountUUID = regular }
        if let until = lockoutUntil, until <= Date() { lockoutUntil = nil }
    }

    // MARK: Import

    /// Any open box can copy sessions in from the regular Claude app. What it copies stays in that box.
    func canImport(_ box: BoxProfile) -> Bool {
        // Sessions come from the regular Claude app, so they only fit a Claude box.
        boxes.contains { $0.id == box.id } && !isLocked(box) && box.kind == .claude
    }

    // MARK: Isolation checks

    /// Other boxes signed in to the same Claude account as this one. Should be empty.
    func boxesSharingAccount(with box: BoxProfile) -> [BoxProfile] {
        if box.kind == .codex {
            guard let account = codexAccount(box) else { return [] }
            return boxes.filter { $0.id != box.id && !isConcealed($0) && codexAccount($0) == account }
        }
        let desktop = snapshots[box.id]?.accountUUID
        let org = chatStates[box.id]?.signedIn == true ? chatStates[box.id]?.org : nil
        guard desktop != nil || org != nil else { return [] }
        return boxes.filter { other in
            guard other.id != box.id, !isConcealed(other) else { return false }
            if let desktop, snapshots[other.id]?.accountUUID == desktop { return true }
            if let org, chatStates[other.id]?.signedIn == true, chatStates[other.id]?.org == org { return true }
            return false
        }
    }

    /// True when a surface of this box is now on a different account than it first signed in to.
    func accountChanged(_ box: BoxProfile) -> Bool {
        if box.kind == .codex {
            guard let pinned = box.pinnedAccount, let now = codexAccount(box) else { return false }
            return pinned != now
        }
        if let pinned = box.pinnedAccount, let now = snapshots[box.id]?.accountUUID, pinned != now { return true }
        if let pinned = box.pinnedOrg, chatStates[box.id]?.signedIn == true,
           let now = chatStates[box.id]?.org, pinned != now { return true }
        return false
    }

    /// Accepts whichever accounts the box is on right now as the ones it should keep.
    func trustCurrentAccount(_ box: BoxProfile) {
        guard let index = boxes.firstIndex(where: { $0.id == box.id }) else { return }
        if let now = codexAccount(box) { boxes[index].pinnedAccount = now }
        if let now = snapshots[box.id]?.accountUUID { boxes[index].pinnedAccount = now }
        if chatStates[box.id]?.signedIn == true, let now = chatStates[box.id]?.org { boxes[index].pinnedOrg = now }
        save()
    }

    /// The box's full isolation audit: live account checks plus what its files show.
    func audit(for box: BoxProfile) -> [AuditItem] {
        var items: [AuditItem] = [
            AuditItem(id: "stores", title: "Own sign-in stores",
                      detail: "Chat, desktop app and Terminal each keep this box's sign-in in a store no other box can open.",
                      state: .pass),
        ]
        let shared = boxesSharingAccount(with: box)
        items.append(shared.isEmpty
            ? AuditItem(id: "account", title: "Account used by this box only",
                        detail: isSignedIn(box) ? "No other box is signed in to this account." : "Not signed in yet.",
                        state: .pass)
            : AuditItem(id: "account", title: "Account shared with \(shared.map(\.name).joined(separator: ", "))",
                        detail: "Two boxes on one account can see the same chats. Sign out of the wrong one.",
                        state: .fail))
        items.append(accountChanged(box)
            ? AuditItem(id: "pin", title: "Signed in to a different account than before",
                        detail: "This box was set up with another account. If that wasn't you, sign out.",
                        state: .fail)
            : AuditItem(id: "pin", title: "Same account as when it was set up",
                        detail: "GBox flags it if this box is ever signed in to a different account.", state: .pass))
        items.append(contentsOf: extras[box.id]?.fileAudit ?? [])
        if box.kind == .codex {
            items.append(AuditItem(id: "suite", title: "Kept apart from your regular Codex",
                                   detail: "This box never reads or writes ~/.codex or the regular ChatGPT app's data. API keys in your shell don't reach it.",
                                   state: .pass))
        } else {
            items.append(AuditItem(id: "import", title: "Imports stay in this box",
                                   detail: "Sessions imported here are copied into this box only. A session, or its folder, can never be in two boxes.",
                                   state: .pass))
            if foreign.contains(where: { $0.suite == .claude }) {
                items.append(AuditItem(id: "regular", title: "A Claude outside GBox is open",
                                       detail: "Fine day to day. Close it during a box's first desktop sign-in so the sign-in link can't land there.",
                                       state: .warn))
            }
        }
        return items
    }

    func sharesAccountWithRegularClaude(_ box: BoxProfile) -> Bool {
        guard box.kind == .claude, let uuid = snapshots[box.id]?.accountUUID else { return false }
        return uuid == regularAccountUUID
    }
}
