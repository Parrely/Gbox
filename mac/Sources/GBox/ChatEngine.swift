import AppKit
import SwiftUI
import WebKit

/// What GBox remembers about a box's built-in chat between launches.
struct ChatState: Codable, Equatable {
    var signedIn = false
    /// The organisation the chat is signed in to; used only to spot two boxes on one account.
    var org: String?
}

/// Samples the colours along the top edge of the page so GBox's strip can continue them.
/// It reads colours only, never page content, and posts nothing but three numbers per side.
final class ChromeProbe: NSObject, WKScriptMessageHandler {
    static let name = "gboxChrome"
    static let world = WKContentWorld.world(name: "GBoxChrome")
    var onSample: (([Double], [Double], Double) -> Void)?
    /// The page has no solid colour along its top edge; read it from the rendered pixels.
    var onUnknown: (() -> Void)?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any],
              let side = body["l"] as? [Double], let main = body["r"] as? [Double],
              let split = body["s"] as? Double else { return }
        if body["u"] as? Bool == true { onUnknown?() } else { onSample?(side, main, split) }
    }

    static let script = """
    (() => {
      if (window.__gboxChrome) return; window.__gboxChrome = true;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const cache = new Map();
      const rgba = (css) => {
        let v = cache.get(css);
        if (v) return v;
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        v = [d[0], d[1], d[2], d[3] / 255];
        if (cache.size > 400) cache.clear();
        cache.set(css, v);
        return v;
      };
      const at = (x, y) => {
        const layers = [];
        for (const el of document.elementsFromPoint(x, y)) {
          const css = getComputedStyle(el).backgroundColor;
          if (!css || css === 'transparent' || css === 'rgba(0, 0, 0, 0)') continue;
          const c = rgba(css);
          if (c[3] <= 0.01) continue;
          layers.push(c);
          if (c[3] >= 0.99) break;
        }
        // No solid colour under this point (a background image, say): GBox reads the pixels instead.
        known = known && layers.length > 0 && layers[layers.length - 1][3] >= 0.99;
        let out = [255, 255, 255];
        for (let i = layers.length - 1; i >= 0; i--) {
          const c = layers[i];
          out = [0, 1, 2].map(k => c[k] * c[3] + out[k] * (1 - c[3]));
        }
        return out.map(Math.round);
      };
      const same = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 3;
      let last = '', known = true;
      const sample = () => {
        const w = window.innerWidth, y = 3;
        if (!w || !document.body) return;
        known = true;
        const l = at(4, y), r = at(w - 4, y);
        let s = 0;
        if (!same(l, r)) {
          const limit = Math.min(w - 8, 720);
          let x = 4;
          while (x < limit && same(at(x, y), l)) x += 8;
          if (x < limit) { while (x > 4 && !same(at(x - 1, y), l)) x -= 1; s = x; }
        }
        const msg = { l: s ? l : r, r: r, s: s, u: !known };
        const key = JSON.stringify(msg) + (known ? '' : Math.floor(Date.now() / 1000));
        if (key === last) return;
        last = key;
        try { window.webkit.messageHandlers.gboxChrome.postMessage(msg); } catch (e) {}
      };
      let until = 0, running = false;
      const follow = (ms) => {
        until = Math.max(until, performance.now() + ms);
        if (running) return;
        running = true;
        const tick = () => { sample(); if (performance.now() < until) requestAnimationFrame(tick); else running = false; };
        requestAnimationFrame(tick);
      };
      window.addEventListener('resize', () => follow(200));
      document.addEventListener('click', () => follow(700), true);
      document.addEventListener('keydown', () => follow(700), true);
      document.addEventListener('transitionend', sample, true);
      new MutationObserver(() => follow(400)).observe(document.documentElement,
        { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode'] });
      setInterval(sample, 1000);
      follow(1500);
    })();
    """
}

/// The suite's website (claude.ai or chatgpt.com), built into GBox, for one box. Every box gets
/// its own persistent WebKit data store, so cookies, sign-in and site storage never mix.
@MainActor
final class ChatController: NSObject, ObservableObject {
    let boxID: UUID
    let suite: Suite
    let webView: WKWebView

    var home: URL { URL(string: suite == .codex ? "https://chatgpt.com/" : "https://claude.ai/")! }
    var newChat: URL { URL(string: suite == .codex ? "https://chatgpt.com/?model=auto" : "https://claude.ai/new")! }
    /// Where the suite's connector settings live.
    var connectors: URL {
        URL(string: suite == .codex ? "https://chatgpt.com/#settings/Connectors" : "https://claude.ai/settings/connectors")!
    }

    @Published var progress: Double = 0
    @Published var isLoading = false
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var failure: String?
    @Published var state: ChatState?
    /// The page's own background, so GBox's chrome can blend into it.
    @Published var pageColor: Color?
    /// When the page has a sidebar, its colour and width, so the strip continues both columns.
    @Published var pageSideColor: Color?
    @Published var pageSplit: CGFloat = 0
    @Published var pageIsLight = false
    private var chromeProbe: ChromeProbe?

    var onStateChange: ((ChatState) -> Void)?

    private var observations: [NSKeyValueObservation] = []
    private var popups: [ObjectIdentifier: NSWindow] = [:]

    init(boxID: UUID, suite: Suite = .claude) {
        self.boxID = boxID
        self.suite = suite
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: boxID)
        // Identify as a Safari-compatible WebKit browser, as WebKit browsers do.
        config.applicationNameForUserAgent = "Version/18.5 Safari/605.1.15"
        config.preferences.isElementFullscreenEnabled = true
        // Reads the page's top-edge colours (nothing else) from a world the page's own scripts can't see.
        let probe = ChromeProbe()
        config.userContentController.add(probe, contentWorld: ChromeProbe.world, name: ChromeProbe.name)
        config.userContentController.addUserScript(
            WKUserScript(source: ChromeProbe.script, injectionTime: .atDocumentEnd,
                         forMainFrameOnly: true, in: ChromeProbe.world))
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        chromeProbe = probe
        probe.onSample = { [weak self] side, main, split in self?.applyChrome(side: side, main: main, split: split) }
        probe.onUnknown = { [weak self] in self?.readChromeFromPixels() }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.setValue(false, forKey: "drawsBackground")

        observations = [
            webView.observe(\.estimatedProgress) { [weak self] view, _ in
                let value = view.estimatedProgress
                Task { @MainActor in self?.progress = value }
            },
            webView.observe(\.isLoading) { [weak self] view, _ in
                let value = view.isLoading
                Task { @MainActor in self?.isLoading = value }
            },
            webView.observe(\.canGoBack) { [weak self] view, _ in
                let value = view.canGoBack
                Task { @MainActor in self?.canGoBack = value }
            },
            webView.observe(\.canGoForward) { [weak self] view, _ in
                let value = view.canGoForward
                Task { @MainActor in self?.canGoForward = value }
            },
        ]
        webView.load(URLRequest(url: home))
    }

    func goHome() { failure = nil; webView.load(URLRequest(url: home)) }
    func startNewChat() { failure = nil; webView.load(URLRequest(url: newChat)) }
    func open(_ url: URL) { failure = nil; webView.load(URLRequest(url: url)) }
    func reload() {
        failure = nil
        if webView.url == nil { webView.load(URLRequest(url: home)) } else { webView.reload() }
    }

    /// Reads whether this box's store holds a session for its site. Only the cookie's
    /// presence is checked; its value never leaves the store.
    func refreshState() {
        let suite = suite
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            let signedIn: Bool
            var org: String?
            if suite == .codex {
                // ChatGPT keeps its session in one cookie, or in numbered pieces of it.
                signedIn = cookies.contains {
                    $0.domain.hasSuffix("chatgpt.com") && $0.name.hasPrefix("__Secure-next-auth.session-token") && !$0.value.isEmpty
                }
            } else {
                let mine = cookies.filter { $0.domain.hasSuffix("claude.ai") }
                signedIn = mine.contains { $0.name == "sessionKey" && !$0.value.isEmpty }
                org = mine.first { $0.name == "lastActiveOrg" }?.value
            }
            let fresh = ChatState(signedIn: signedIn, org: signedIn ? org : nil)
            Task { @MainActor in
                guard let self, self.state != fresh else { return }
                self.state = fresh
                self.onStateChange?(fresh)
            }
        }
    }

    private var readingPixels = false

    /// Fallback for pages whose top edge is an image or gradient: sample the rendered top rows.
    private func readChromeFromPixels() {
        let width = webView.bounds.width
        guard !readingPixels, width > 40, webView.window != nil else { return }
        readingPixels = true
        let config = WKSnapshotConfiguration()
        config.rect = CGRect(x: 0, y: 1, width: width, height: 3)
        config.snapshotWidth = NSNumber(value: Double(width))
        webView.takeSnapshot(with: config) { [weak self] image, _ in
            Task { @MainActor in
                guard let self else { return }
                self.readingPixels = false
                guard let cg = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return }
                // Squash the strip to a few averaged pixels and take one right of centre.
                var pixels = [UInt8](repeating: 0, count: 8 * 4)
                guard let context = CGContext(data: &pixels, width: 8, height: 1, bitsPerComponent: 8, bytesPerRow: 32,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return }
                context.interpolationQuality = .medium
                context.draw(cg, in: CGRect(x: 0, y: 0, width: 8, height: 1))
                let at = 5 * 4
                let main = [Double(pixels[at]), Double(pixels[at + 1]), Double(pixels[at + 2])]
                self.applyChrome(side: main, main: main, split: 0)
            }
        }
    }

    private func applyChrome(side: [Double], main: [Double], split: Double) {
        func color(_ c: [Double]) -> Color { Color(.sRGB, red: c[0] / 255, green: c[1] / 255, blue: c[2] / 255) }
        guard side.count == 3, main.count == 3 else { return }
        let luminance = (0.2126 * main[0] + 0.7152 * main[1] + 0.0722 * main[2]) / 255
        let hasSide = split > 1 && side != main
        pageColor = color(main)
        pageSideColor = hasSide ? color(side) : nil
        pageSplit = hasSide ? CGFloat(split) : 0
        pageIsLight = luminance > 0.6
        webView.underPageBackgroundColor = NSColor(srgbRed: main[0] / 255, green: main[1] / 255, blue: main[2] / 255, alpha: 1)
    }

    func tearDown() {
        observations.removeAll()
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        for window in popups.values { window.close() }
        popups.removeAll()
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
    }

    /// Pages of the suite's own site, which stay inside the box.
    private func isOwn(_ url: URL?) -> Bool {
        guard let host = url?.host?.lowercased() else { return false }
        let own = suite == .codex ? ["chatgpt.com", "openai.com"] : ["claude.ai", "claude.com", "anthropic.com"]
        return own.contains { host == $0 || host.hasSuffix("." + $0) }
    }
}

// MARK: Navigation

extension ChatController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        if let url = action.request.url, let scheme = url.scheme?.lowercased(),
           !["http", "https", "about", "blob", "data"].contains(scheme) {
            // claude:// and codex:// would wake whichever desktop app macOS picks, so they stay in here.
            if !["claude", "codex", "chatgpt"].contains(scheme) { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === self.webView else { return }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === self.webView {
            failure = nil
        }
        refreshState()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        // -999: superseded by another load. 102: the load turned into a download.
        guard webView === self.webView, code != NSURLErrorCancelled, code != 102 else { return }
        failure = error.localizedDescription
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

// MARK: Windows, panels, permissions

extension ChatController: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // A plain link to another site opens in the user's browser.
        if action.navigationType == .linkActivated, !isOwn(action.request.url) {
            if let url = action.request.url { NSWorkspace.shared.open(url) }
            return nil
        }
        // Script-opened windows (sign-in pop-ups) stay inside this box's store.
        let popup = WKWebView(frame: NSRect(x: 0, y: 0, width: 520, height: 700), configuration: configuration)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        let window = NSWindow(contentRect: popup.frame, styleMask: [.titled, .closable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "Sign in"
        window.isReleasedWhenClosed = false
        window.contentView = popup
        window.center()
        window.makeKeyAndOrderFront(nil)
        popups[ObjectIdentifier(popup)] = window
        return popup
    }

    func webViewDidClose(_ webView: WKWebView) {
        popups.removeValue(forKey: ObjectIdentifier(webView))?.close()
        refreshState()
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.begin { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.prompt)
    }
}

// MARK: Downloads

extension ChatController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
            ?? Paths.home.appendingPathComponent("Downloads")
        let name = suggestedFilename.isEmpty ? "download" : suggestedFilename
        let base = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        var target = folder.appendingPathComponent(name)
        var n = 2
        while FileManager.default.fileExists(atPath: target.path) {
            target = folder.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
            n += 1
        }
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        DistributedNotificationCenter.default().post(
            name: Notification.Name("com.apple.DownloadFileFinished"), object: nil)
    }
}

// MARK: Sessions

/// Keeps one live chat per box, so switching boxes keeps each conversation where it was.
@MainActor
final class ChatSessions {
    private var controllers: [UUID: ChatController] = [:]
    var onStateChange: ((UUID, ChatState) -> Void)?

    func controller(for box: BoxProfile) -> ChatController {
        if let existing = controllers[box.id] { return existing }
        let controller = ChatController(boxID: box.id, suite: box.kind)
        let id = box.id
        controller.onStateChange = { [weak self] state in self?.onStateChange?(id, state) }
        controllers[box.id] = controller
        return controller
    }

    func live(_ id: UUID) -> ChatController? { controllers[id] }

    func refreshAll() {
        for controller in controllers.values { controller.refreshState() }
    }

    /// Drops the live page (the saved sign-in stays in the box's store).
    func close(_ id: UUID) {
        controllers.removeValue(forKey: id)?.tearDown()
    }

    /// Erases the box's web store: cookies, sign-in and site data.
    func wipe(_ id: UUID) {
        close(id)
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 600_000_000)
            // WebKit has to be up before a store can be removed: if no page was opened yet
            // in this run, removing one would crash the app. Making any store starts it.
            _ = WKWebsiteDataStore.nonPersistent()
            try? await WKWebsiteDataStore.remove(forIdentifier: id)
        }
    }
}

// MARK: Views

struct WebViewHost: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> WebContainer {
        let container = WebContainer()
        container.host(webView)
        return container
    }

    func updateNSView(_ container: WebContainer, context: Context) {
        container.host(webView)
    }
}

/// Shows exactly one web view, sized to fill it. It re-claims its page whenever
/// it is laid out or put on screen, so the page can't be left behind in a stale container.
final class WebContainer: NSView {
    private weak var hosted: WKWebView?

    func host(_ webView: WKWebView) {
        hosted = webView
        claim()
    }

    private func claim() {
        guard let hosted else { return }
        for view in subviews where view !== hosted { view.removeFromSuperview() }
        if hosted.superview !== self {
            hosted.removeFromSuperview()
            hosted.autoresizingMask = []
            addSubview(hosted)
        }
        if hosted.frame != bounds { hosted.frame = bounds }
    }

    override func layout() {
        super.layout()
        if window != nil { claim() }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            claim()
            needsLayout = true
        }
    }
}

struct ChatView: View {
    @ObservedObject var controller: ChatController
    let box: BoxProfile
    /// Set while another banner already explains the sign-in on screen.
    var quiet = false

    var body: some View {
        let tint = Color(hex: box.colorHex)
        let ink: Ink = controller.pageIsLight ? .onLight : .onDark
        VStack(spacing: 0) {
            if controller.state?.signedIn == false, !quiet {
                HStack(spacing: 9) {
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(tint)
                    Text("Sign in to \(box.kind == .codex ? "ChatGPT" : "Claude") for \(box.name).")
                        .fontWeight(.medium)
                        .foregroundStyle(ink.primary)
                    Text("This sign-in stays inside this box.")
                        .foregroundStyle(ink.secondary)
                    Spacer()
                }
                .font(.system(size: 12.5))
                .padding(.horizontal, 16)
                .frame(height: 32)
                .background(tint.opacity(0.13))
                .transition(.opacity)
            }
            ZStack(alignment: .top) {
                WebViewHost(webView: controller.webView)
                if let failure = controller.failure {
                    VStack(spacing: 10) {
                        Image(systemName: "wifi.exclamationmark")
                            .font(.system(size: 26))
                            .foregroundStyle(Theme.faint)
                        Text("Couldn't reach \(box.kind.webName)")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Theme.text)
                        Text(failure)
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.dim)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 360)
                        Button("Try again") { controller.reload() }
                            .buttonStyle(PrimaryButtonStyle(hex: box.colorHex))
                            .padding(.top, 6)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.bg)
                }
                if controller.isLoading {
                    GeometryReader { geo in
                        Rectangle()
                            .fill(tint)
                            .frame(width: geo.size.width * max(0.06, controller.progress), height: 2)
                            .animation(.easeOut(duration: 0.2), value: controller.progress)
                    }
                    .frame(height: 2)
                    .transition(.opacity)
                }
            }
        }
        .animation(.easeOut(duration: 0.2), value: controller.state)
        .animation(.easeOut(duration: 0.2), value: controller.isLoading)
    }
}

/// Back, forward, reload and new chat for the box's toolbar.
struct ChatNavButtons: View {
    @ObservedObject var controller: ChatController
    var ink: Ink = .onDark

    var body: some View {
        HStack(spacing: 2) {
            icon("chevron.left", "Back") { controller.webView.goBack() }
                .disabled(!controller.canGoBack)
            icon("chevron.right", "Forward") { controller.webView.goForward() }
                .disabled(!controller.canGoForward)
            icon("arrow.clockwise", "Reload") { controller.reload() }
            icon("square.and.pencil", "New chat") { controller.startNewChat() }
        }
    }

    private func icon(_ symbol: String, _ help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .medium))
                .frame(width: 28, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(IconButtonStyle(ink: ink))
        .help(help)
    }
}

struct IconButtonStyle: ButtonStyle {
    var ink: Ink = .onDark
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(enabled ? ink.secondary : ink.faint.opacity(0.45))
            .background(ink.fill.opacity(configuration.isPressed ? 0.14 : (hovering && enabled ? 0.07 : 0)),
                        in: RoundedRectangle(cornerRadius: Radius.s, style: .continuous))
            .onHover { hovering = $0 }
    }
}
