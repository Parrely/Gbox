import AppKit
import Quartz
import QuickLookThumbnailing
import SwiftUI
import UniformTypeIdentifiers
import WebKit

// Previews of what a conversation builds: pictures, pages, documents and tool screenshots.
// The same for Claude and Codex boxes. Everything shown is a file on this Mac or a page
// served from this Mac; a preview never signs in anywhere and keeps nothing between uses.

/// Something worth looking at that a turn produced.
enum PreviewTarget: Hashable, Identifiable {
    case file(URL)
    /// A page served from this Mac, such as a dev server.
    case page(URL)
    /// A picture on the web that a reply links to. `known` when that exact address was already in
    /// what you typed or what a tool brought back, so the engine did not make it up.
    case remote(URL, known: Bool)

    var id: String { url.absoluteString }
    var url: URL {
        switch self {
        case .file(let url), .page(let url), .remote(let url, _): return url
        }
    }
    var isRemote: Bool {
        if case .remote = self { return true }
        return false
    }
    var isPage: Bool {
        if case .page = self { return true }
        return false
    }
    var name: String {
        switch self {
        case .file(let url): return url.lastPathComponent
        case .page(let url): return (url.host ?? "localhost") + (url.port.map { ":\($0)" } ?? "") + (url.path == "/" ? "" : url.path)
        case .remote(let url, _): return url.host ?? url.absoluteString
        }
    }
    private var ext: String { url.pathExtension.lowercased() }
    var isPicture: Bool { !isPage && !isRemote && Built.pictures.contains(ext) }
    /// Shown live in a web view rather than as a still preview.
    var isWeb: Bool { isPage || (!isRemote && Built.web.contains(ext)) }
    var kind: String {
        if isPage { return "Page on this Mac" }
        if isRemote { return "Picture on the web" }
        if let type = UTType(filenameExtension: ext), let text = type.localizedDescription { return text.prefix(1).uppercased() + text.dropFirst() }
        return ext.isEmpty ? "File" : ext.uppercased() + " file"
    }
    var symbol: String {
        if isPage { return "globe" }
        if isPicture || isRemote { return "photo" }
        if Built.web.contains(ext) { return ext == "svg" ? "photo" : "safari" }
        return "doc"
    }
}

/// Works out what a turn made that is worth showing.
@MainActor
enum Built {
    nonisolated static let pictures: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"]
    nonisolated static let web: Set<String> = ["html", "htm", "svg"]
    nonisolated static let documents: Set<String> = ["pdf", "md", "csv", "rtf", "mp4", "mov", "m4v", "mp3", "wav", "m4a", "docx", "xlsx",
                                                    "pptx", "key", "pages", "numbers", "usdz", "obj", "stl"]
    nonisolated static let writers: Set<String> = ["Write", "Edit", "MultiEdit", "NotebookEdit"]
    static let most = 8

    nonisolated static func showable(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        return pictures.contains(ext) || web.contains(ext) || documents.contains(ext)
    }

    private static var settled: [String: [PreviewTarget]] = [:]

    /// The things one turn made. A finished turn that is no longer the last one is worked out once.
    static func things(in turn: [EngineItem], box: BoxProfile, folder: URL?, last: Bool, asked: String = "") -> [PreviewTarget] {
        guard let first = turn.first, let end = turn.last else { return [] }
        let key = "\(box.id.uuidString)|\(folder?.path ?? "")|\(first.id)|\(end.id)|\(turn.count)"
        if !last, let known = settled[key] { return known }
        let found = work(turn, box: box, folder: folder, asked: asked)
        if !last {
            if settled.count > 600 { settled.removeAll() }
            settled[key] = found
        }
        return found
    }

    private static func work(_ turn: [EngineItem], box: BoxProfile, folder: URL?, asked: String) -> [PreviewTarget] {
        let fm = FileManager.default
        var out: [PreviewTarget] = []
        var seen = Set<String>()
        var shots: [String] = []
        // Already in the conversation as pictures of their own.
        for item in turn {
            if case .picture(let picture) = item.kind, let path = picture.path { seen.insert(URL(fileURLWithPath: path).standardizedFileURL.path) }
        }
        // Another box's files are never shown here, whatever a reply says.
        let boxes = Paths.root.appendingPathComponent("Boxes").standardizedFileURL.path + "/"
        let own = Paths.boxRoot(box).standardizedFileURL.path + "/"

        func add(_ raw: String) {
            var path = raw.trimmingCharacters(in: .whitespaces)
            if path.hasPrefix("<"), path.hasSuffix(">") { path = String(path.dropFirst().dropLast()) }
            if path.hasPrefix("file://") { path = URL(string: path)?.path ?? String(path.dropFirst(7)) }
            else if path.contains("%"), let plain = path.removingPercentEncoding { path = plain }
            if path.hasPrefix("~/") { path = Paths.home.path + String(path.dropFirst(1)) }
            // "file.html:12" and "file.md#L3" point into a file.
            if let mark = path.range(of: #"(:\d+(:\d+)?|#L?\d+.*)$"#, options: .regularExpression) { path = String(path[..<mark.lowerBound]) }
            guard !path.isEmpty, out.count < most else { return }
            let url: URL
            if path.hasPrefix("/") { url = URL(fileURLWithPath: path) }
            else if let folder { url = folder.appendingPathComponent(path) }
            else { return }
            let file = url.standardizedFileURL
            guard showable(file), !seen.contains(file.path) else { return }
            if file.path.hasPrefix(boxes), !file.path.hasPrefix(own) { return }
            var isFolder: ObjCBool = false
            guard fm.fileExists(atPath: file.path, isDirectory: &isFolder), !isFolder.boolValue else { return }
            seen.insert(file.path)
            out.append(.file(file))
        }

        var pages: [URL] = []
        var linked: [URL] = []
        // What you typed and what tools brought back: an address found there was not made up by the engine.
        var given = asked
        for item in turn {
            switch item.kind {
            case .tool(let call):
                if !call.running, !call.isError, writers.contains(call.name), let path = call.path { add(path) }
                if call.isMCP { shots += call.pictures }
                if let result = call.result { given += "\n" + result }
            case .assistant(let text):
                for path in mentions(in: text) { add(path) }
                for page in localPages(in: text) where !pages.contains(page) { pages.append(page) }
                for picture in WebPictures.links(in: text) where !linked.contains(picture) { linked.append(picture) }
            default:
                break
            }
        }
        // What tools captured (a screenshot, say): the latest few.
        for shot in shots.suffix(4) where out.count < most && !seen.contains(shot) && fm.fileExists(atPath: shot) {
            seen.insert(shot)
            out.append(.file(URL(fileURLWithPath: shot)))
        }
        for page in pages.prefix(2) where out.count < most { out.append(.page(page)) }
        for picture in linked.prefix(4) where out.count < most {
            out.append(.remote(picture, known: given.contains(picture.absoluteString)))
        }
        return out
    }

    private nonisolated static let linked = try! NSRegularExpression(pattern: #"\]\(([^)\n]+)\)"#)
    private nonisolated static let quoted = try! NSRegularExpression(pattern: #"`([^`\n]{3,300})`"#)
    private nonisolated static let bare = try! NSRegularExpression(
        pattern: #"(?<![\w(\[`/])((?:/(?:Users|tmp|private|var|Volumes|opt|home)|~)/[^\s`"'<>)\]]+\.[A-Za-z0-9]{2,7})"#)
    private nonisolated static let address = try! NSRegularExpression(pattern: #"https?://[^\s`"'<>)\]]+"#)

    /// Where each match starts, and what it caught.
    private nonisolated static func captures(_ regex: NSRegularExpression, _ text: String, group: Int) -> [(at: Int, text: String)] {
        let whole = NSRange(text.startIndex..., in: text)
        return regex.matches(in: text, range: whole).compactMap { match in
            Range(match.range(at: group), in: text).map { (match.range(at: group).location, String(text[$0])) }
        }
    }

    /// File paths a reply points at: links, `code`, and plain absolute paths, in the order it names them.
    nonisolated static func mentions(in text: String) -> [String] {
        guard text.contains(".") else { return [] }
        var found = captures(linked, text, group: 1).filter { hit in
            let lower = hit.text.lowercased()
            return !(lower.hasPrefix("http") || lower.hasPrefix("mailto:") || lower.hasPrefix("#"))
        }
        found += captures(quoted, text, group: 1).filter { !$0.text.contains("://") }
        found += captures(bare, text, group: 1)
        return found.sorted { $0.at < $1.at }.map(\.text)
    }

    nonisolated static func isThisMac(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host?.lowercased() else { return false }
        return host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
    }

    /// Addresses on this Mac a reply points at, such as a dev server it started. The address is
    /// read the way a browser reads it, so a look-alike such as localhost.example.com is not one.
    nonisolated static func localPages(in text: String) -> [URL] {
        guard text.contains("://") else { return [] }
        return captures(address, text, group: 0).compactMap { found in
            guard let url = URL(string: found.text.trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?*_"))),
                  isThisMac(url), url.user == nil else { return nil }
            return url
        }
    }
}

/// Pictures on the web that a reply links to, fetched so they can be shown under it.
///
/// A fetch carries nothing from the box: no cookies, no sign-in, no saved state, and it only ever
/// goes to a public https address. What comes back is checked to be a picture and kept in the
/// box's own temp space. A reply's address is fetched on its own only when the engine did not
/// make it up; otherwise you are asked first, because a made-up address can carry information out.
enum WebPictures {
    static let kinds: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "heic", "bmp", "tiff", "tif"]
    static let limit = 12 * 1024 * 1024

    private nonisolated static let embedded = try! NSRegularExpression(pattern: #"!\[[^\]\n]*\]\(\s*<?(https://[^)\s>]+)"#)
    private nonisolated static let linked = try! NSRegularExpression(pattern: #"(?<!!)\[([^\]\n]*)\]\(\s*<?(https://[^)\s>]+)"#)
    private nonisolated static let bare = try! NSRegularExpression(pattern: #"(?<![(<\w])https://[^\s`"'<>)\]]+"#)
    private nonisolated static let hint = try! NSRegularExpression(
        pattern: #"\b(svg|png|jpe?g|gif|webp|image|images|picture|pictures|photo|photos|logo|icon|screenshot|illustration)\b"#,
        options: .caseInsensitive)

    /// Only a public https address, read the way a browser reads it.
    nonisolated static func allowed(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              let host = url.host?.lowercased(), host.contains("."), !host.contains(":") else { return false }
        if host.allSatisfy({ $0.isNumber || $0 == "." }) { return false }
        for ending in [".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".test", ".invalid"] where host.hasSuffix(ending) {
            return false
        }
        return url.absoluteString.count <= 2000
    }

    private nonisolated static func address(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?*_"))
        guard let url = URL(string: trimmed), allowed(url) else { return nil }
        return url
    }

    /// The pictures a reply links to, in the order it names them: embedded pictures, links that
    /// end in a picture's file type or call themselves one, and plain addresses of picture files.
    nonisolated static func links(in text: String) -> [URL] {
        guard text.contains("https://") else { return [] }
        let whole = NSRange(text.startIndex..., in: text)
        var found: [(at: Int, url: URL)] = []
        func piece(_ match: NSTextCheckingResult, _ group: Int) -> String? {
            Range(match.range(at: group), in: text).map { String(text[$0]) }
        }
        for match in embedded.matches(in: text, range: whole) {
            if let raw = piece(match, 1), let url = address(raw) { found.append((match.range.location, url)) }
        }
        for match in linked.matches(in: text, range: whole) {
            guard let label = piece(match, 1), let raw = piece(match, 2), let url = address(raw) else { continue }
            let named = hint.firstMatch(in: label, range: NSRange(label.startIndex..., in: label)) != nil
            if kinds.contains(url.pathExtension.lowercased()) || named { found.append((match.range.location, url)) }
        }
        for match in bare.matches(in: text, range: whole) {
            if let raw = piece(match, 0), let url = address(raw), kinds.contains(url.pathExtension.lowercased()) {
                found.append((match.range.location, url))
            }
        }
        var out: [URL] = []
        for hit in found.sorted(by: { $0.at < $1.at }) where !out.contains(hit.url) { out.append(hit.url) }
        return out
    }

    enum Problem: Error, Equatable {
        case notAllowed, notAPicture, tooBig, unreachable

        var text: String {
            switch self {
            case .notAllowed: return "That address can't be loaded from here."
            case .notAPicture: return "That link isn't a picture."
            case .tooBig: return "That picture is too big to show here."
            case .unreachable: return "Couldn't load the picture."
            }
        }
    }

    /// Refuses to follow a redirect anywhere a first request would not be allowed to go, and never answers a sign-in prompt.
    private final class Guard: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(request.url.map(WebPictures.allowed) == true ? request : nil)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let trust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
            completionHandler(trust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
        }
    }

    nonisolated static let plan: URLSessionConfiguration = {
        let plan = URLSessionConfiguration.ephemeral
        plan.httpCookieStorage = nil
        plan.httpShouldSetCookies = false
        plan.httpCookieAcceptPolicy = .never
        plan.urlCredentialStorage = nil
        plan.urlCache = nil
        plan.requestCachePolicy = .reloadIgnoringLocalCacheData
        plan.timeoutIntervalForRequest = 15
        plan.timeoutIntervalForResource = 40
        plan.httpAdditionalHeaders = ["Accept": "image/*", "User-Agent": "Mozilla/5.0 (Macintosh) GBox"]
        return plan
    }()
    private nonisolated static let session = URLSession(configuration: plan, delegate: Guard(), delegateQueue: nil)

    /// Goes to the network. The self-check swaps this for a stand-in.
    @MainActor static var fetch: (URL) async throws -> (Data, String?) = { url in
        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        let (bytes, response) = try await session.bytes(for: request)
        guard let answer = response as? HTTPURLResponse, answer.statusCode == 200 else { throw Problem.unreachable }
        if answer.expectedContentLength > Int64(limit) { throw Problem.tooBig }
        var data = Data()
        data.reserveCapacity(max(0, min(Int(answer.expectedContentLength), limit)))
        for try await byte in bytes {
            data.append(byte)
            if data.count > limit { throw Problem.tooBig }
        }
        return (data, answer.mimeType?.lowercased())
    }

    private nonisolated static func stem(_ url: URL) -> String {
        var hash: UInt64 = 1469598103934665603
        for byte in url.absoluteString.utf8 { hash = (hash ^ UInt64(byte)) &* 1099511628211 }
        return "web-" + String(hash, radix: 16)
    }

    /// Where a picture is kept once fetched: in this box's own temp space.
    nonisolated static func kept(_ url: URL, box: BoxProfile) -> String? {
        let folder = Paths.temp(box).appendingPathComponent("pictures")
        for ext in ["png", "jpg", "gif", "webp"] {
            let file = folder.appendingPathComponent(stem(url) + "." + ext)
            if FileManager.default.fileExists(atPath: file.path) { return file.path }
        }
        return nil
    }

    @MainActor private static var underway: [String: Task<Result<String, Problem>, Never>] = [:]

    /// Fetches a picture into the box's temp space and returns its file there.
    @MainActor static func load(_ url: URL, box: BoxProfile) async -> Result<String, Problem> {
        guard allowed(url) else { return .failure(.notAllowed) }
        if let path = kept(url, box: box) { return .success(path) }
        let key = box.id.uuidString + "|" + url.absoluteString
        if let task = underway[key] { return await task.value }
        let task = Task { @MainActor () -> Result<String, Problem> in
            do {
                let (data, type) = try await fetch(url)
                return save(data, type: type, from: url, box: box)
            } catch let problem as Problem {
                return .failure(problem)
            } catch {
                return .failure(.unreachable)
            }
        }
        underway[key] = task
        let result = await task.value
        underway[key] = nil
        return result
    }

    @MainActor private static func save(_ data: Data, type: String?, from url: URL, box: BoxProfile) -> Result<String, Problem> {
        guard !data.isEmpty, data.count <= limit else { return .failure(data.isEmpty ? .notAPicture : .tooBig) }
        if let type, !(type.hasPrefix("image/") || type == "application/octet-stream" || type == "binary/octet-stream"
                       || type == "text/xml" || type == "application/xml") {
            return .failure(.notAPicture)
        }
        var bytes = data
        var ext = ""
        if let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
           let kind = CGImageSourceGetType(source) as String?, CGImageSourceCreateThumbnailAtIndex(source, 0, nil) != nil
            || CGImageSourceCreateImageAtIndex(source, 0, nil) != nil {
            switch kind {
            case "public.png": ext = "png"
            case "public.jpeg": ext = "jpg"
            case "com.compuserve.gif": ext = "gif"
            case "org.webmproject.webp", "public.webp": ext = "webp"
            default:
                // Anything else that decodes is kept as a PNG.
                guard let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
                      let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { return .failure(.notAPicture) }
                bytes = png
                ext = "png"
            }
        } else if let png = drawn(svg: data) {
            // A drawing is kept as a plain picture of itself, so nothing inside it can run.
            bytes = png
            ext = "png"
        } else {
            return .failure(.notAPicture)
        }
        let folder = Paths.temp(box).appendingPathComponent("pictures")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = folder.appendingPathComponent(stem(url) + "." + ext)
        guard (try? bytes.write(to: file, options: .atomic)) != nil else { return .failure(.unreachable) }
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        return .success(file.path)
    }

    /// An SVG drawing, drawn once into a PNG.
    @MainActor private static func drawn(svg data: Data) -> Data? {
        let head = String(decoding: data.prefix(2048), as: UTF8.self).lowercased()
        guard head.contains("<svg"), let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
        let longest = max(image.size.width, image.size.height)
        let scale = min(1600 / longest, max(1, 800 / longest))
        let wide = max(1, Int((image.size.width * scale).rounded())), tall = max(1, Int((image.size.height * scale).rounded()))
        guard wide <= 4096, tall <= 4096,
              let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: wide, pixelsHigh: tall, bitsPerSample: 8, samplesPerPixel: 4,
                                            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: canvas) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.imageInterpolation = .high
        image.draw(in: NSRect(x: 0, y: 0, width: wide, height: tall), from: .zero, operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        return canvas.representation(using: .png, properties: [:])
    }
}

/// Pictures that come back inside a tool's result (a screenshot from an MCP server, say),
/// saved into the box's own temp space so they can be shown.
enum ResultPictures {
    static func save(_ content: Any?, id: String, into folder: URL?) -> [String] {
        guard let folder, let blocks = content as? [[String: Any]] else { return [] }
        let fm = FileManager.default
        let stem = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        var out: [String] = []
        for (index, block) in blocks.enumerated() where block["type"] as? String == "image" {
            let source = block["source"] as? [String: Any]
            let type = (source?["media_type"] ?? block["mimeType"] ?? block["mime_type"]) as? String ?? "image/png"
            let ext = type.contains("jpeg") || type.contains("jpg") ? "jpg" : type.contains("gif") ? "gif" : type.contains("webp") ? "webp" : "png"
            let file = folder.appendingPathComponent("\(stem.isEmpty ? "result" : stem)-\(index).\(ext)")
            if !fm.fileExists(atPath: file.path) {
                guard let encoded = (source?["data"] ?? block["data"]) as? String,
                      let data = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters), !data.isEmpty else { continue }
                try? fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                guard (try? data.write(to: file, options: .atomic)) != nil else { continue }
            }
            out.append(file.path)
        }
        return out
    }
}

// MARK: Opening a preview from anywhere in a conversation

private struct ShowPreviewKey: EnvironmentKey {
    static let defaultValue: (PreviewTarget) -> Void = { target in NSWorkspace.shared.open(target.url) }
}

extension EnvironmentValues {
    /// Shows a file or page beside the conversation.
    var showPreview: (PreviewTarget) -> Void {
        get { self[ShowPreviewKey.self] }
        set { self[ShowPreviewKey.self] = newValue }
    }
}

// MARK: Thumbnails

/// A small picture of any file, as Finder would show it.
struct FileThumb: View {
    let url: URL
    var side: CGFloat = 34
    @State private var image: NSImage?

    private static let cache = NSCache<NSString, NSImage>()

    var body: some View {
        Image(nsImage: image ?? NSWorkspace.shared.icon(forFile: url.path))
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: side, height: side)
            .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
            .task(id: url) {
                if let hit = Self.cache.object(forKey: url.path as NSString) { image = hit; return }
                let request = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: side * 2, height: side * 2), scale: 2,
                                                           representationTypes: .thumbnail)
                guard let made = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) else { return }
                let thumb = made.nsImage
                Self.cache.setObject(thumb, forKey: url.path as NSString)
                image = thumb
            }
    }
}

// MARK: The panel beside the conversation

struct PreviewPanel: View {
    let target: PreviewTarget
    let tint: Color
    /// Goes up when the engine finishes a turn, so the panel shows the newest version.
    let version: Int
    let close: () -> Void
    @State private var reloads = 0

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                Image(systemName: target.symbol)
                    .font(.system(size: 12))
                    .foregroundStyle(tint)
                    .frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(target.name)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(target.isPage ? target.url.absoluteString : Paths.tilde(target.url.deletingLastPathComponent()))
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
                Spacer(minLength: 8)
                if target.isWeb { button("arrow.clockwise", "Reload") { reloads += 1 } }
                button("arrow.up.right", target.isPage ? "Open in your browser" : "Open in its own app") { NSWorkspace.shared.open(target.url) }
                if !target.isPage {
                    button("folder", "Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([target.url]) }
                }
                button("xmark", "Close the preview", action: close)
            }
            .padding(.leading, 13)
            .padding(.trailing, 8)
            .frame(height: 44)
            Hairline()
            Group {
                if target.isWeb {
                    WebPreview(target: target, token: version &+ reloads * 1000)
                } else if target.isPicture {
                    PicturePreview(url: target.url, token: version)
                } else {
                    QuickLookPreview(url: target.url, token: version)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color.black.opacity(0.22))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Preview of \(target.name)")
    }

    private func button(_ symbol: String, _ help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Theme.dim)
                .frame(width: 26, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(help)
    }
}

/// As many equal columns as fit, each row as tall as its tallest tile. Sizes are worked out
/// afresh on every pass, so a tile that changes height never leaves a gap behind it.
struct TileGrid: Layout {
    var least: CGFloat
    var most: CGFloat
    var gap: CGFloat

    private func columns(_ width: CGFloat, _ count: Int) -> (Int, CGFloat) {
        guard width.isFinite, width > 0 else { return (max(1, count), most) }
        let fit = max(1, Int((width + gap) / (least + gap)))
        let each = min(most, (width - CGFloat(fit - 1) * gap) / CGFloat(fit))
        return (fit, max(1, each))
    }

    private func rows(_ subviews: Subviews, _ width: CGFloat) -> (heights: [CGFloat], each: CGFloat, across: Int) {
        let (across, each) = columns(width, subviews.count)
        var heights: [CGFloat] = []
        for start in stride(from: 0, to: subviews.count, by: across) {
            let row = subviews[start..<min(start + across, subviews.count)]
            heights.append(row.map { $0.sizeThatFits(ProposedViewSize(width: each, height: nil)).height }.max() ?? 0)
        }
        return (heights, each, across)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let width = proposal.width ?? .infinity
        let plan = rows(subviews, width)
        let tall = plan.heights.reduce(0, +) + CGFloat(max(0, plan.heights.count - 1)) * gap
        let used = min(subviews.count, plan.across)
        let wide = width.isFinite ? width : CGFloat(used) * plan.each + CGFloat(max(0, used - 1)) * gap
        return CGSize(width: wide, height: tall)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let plan = rows(subviews, bounds.width)
        var y = bounds.minY
        for (row, height) in plan.heights.enumerated() {
            for column in 0..<plan.across {
                let index = row * plan.across + column
                guard index < subviews.count else { break }
                let x = bounds.minX + CGFloat(column) * (plan.each + gap)
                subviews[index].place(at: CGPoint(x: x, y: y), anchor: .topLeading,
                                      proposal: ProposedViewSize(width: plan.each, height: nil))
            }
            y += height + gap
        }
    }
}

/// A picture, drawn large on a quiet backdrop with its size underneath.
private struct PicturePreview: View {
    let url: URL
    let token: Int
    @State private var image: NSImage?
    @State private var looked = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                if let image {
                    Image(nsImage: image)
                        .resizable()
                        .interpolation(.high)
                        .aspectRatio(contentMode: .fit)
                        .frame(maxWidth: image.size.width, maxHeight: image.size.height)
                        .padding(18)
                        .onDrag { NSItemProvider(contentsOf: url) ?? NSItemProvider() }
                } else if looked {
                    Text("This picture's file is no longer there.")
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.dim)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let image {
                Text("\(Int(image.size.width)) × \(Int(image.size.height))")
                    .font(.system(size: 10.5).monospacedDigit())
                    .foregroundStyle(Theme.faint)
                    .padding(.bottom, 10)
            }
        }
        .task(id: "\(url.path)|\(token)") {
            image = await PictureLoader.full(url.path)
            looked = true
        }
    }
}

/// A page, shown live. It has its own throwaway store: nothing from the box's sign-ins
/// is available to it, and nothing it saves outlives the preview.
private struct WebPreview: NSViewRepresentable {
    let target: PreviewTarget
    let token: Int

    final class Coordinator: NSObject, WKNavigationDelegate {
        var shown: String?
        var root: URL?

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.cancel) }
            switch scheme {
            case "file", "about", "blob", "data":
                decisionHandler(.allow)
            case "http", "https":
                if Built.isThisMac(url) || action.targetFrame?.isMainFrame == false {
                    decisionHandler(.allow)
                } else {
                    // The preview stays on this Mac: a link out goes to your browser.
                    if action.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
                    decisionHandler(.cancel)
                }
            default:
                // App links (claude://, codex://, …) are never handed on from a preview.
                decisionHandler(.cancel)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            decisionHandler(response.canShowMIMEType ? .allow : .cancel)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = false
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        let wanted = "\(target.id)|\(token)"
        guard context.coordinator.shown != wanted else { return }
        context.coordinator.shown = wanted
        switch target {
        case .file(let url):
            view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        case .page(let url):
            view.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
        case .remote:
            // A picture on the web is never opened here: it is fetched, checked and shown as a file.
            break
        }
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        view.stopLoading()
        view.navigationDelegate = nil
    }
}

/// Anything else, shown the way Quick Look shows it: PDFs, documents, pictures, movies, 3D models.
private struct QuickLookPreview: NSViewRepresentable {
    let url: URL
    let token: Int

    final class Coordinator { var shown: String? }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> QLPreviewView {
        let view = QLPreviewView(frame: .zero, style: .normal) ?? QLPreviewView()
        view.autostarts = true
        view.shouldCloseWithWindow = false
        return view
    }

    func updateNSView(_ view: QLPreviewView, context: Context) {
        let wanted = "\(url.path)|\(token)"
        guard context.coordinator.shown != wanted else { return }
        let same = context.coordinator.shown?.hasPrefix(url.path + "|") == true
        context.coordinator.shown = wanted
        if same { view.refreshPreviewItem() } else { view.previewItem = url as NSURL }
    }

    static func dismantleNSView(_ view: QLPreviewView, coordinator: Coordinator) {
        view.close()
    }
}
