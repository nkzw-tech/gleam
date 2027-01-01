import CryptoKit
import Foundation
import Observation

struct ChatLine: Codable, Identifiable, Equatable {
    struct Picture: Codable, Identifiable, Equatable {
        let id: String
        let label: String
    }
    struct Preview: Codable, Identifiable, Equatable {
        let id, label, kind: String
        var presentation: String?
        var height: Int?
        var searchText: String?
        var searchVersion: String?
        var searchKey: String? { searchVersion.map { id + ":" + $0 } }
    }
    var standalone: Bool?
    var inspector: String?
    var detail: String?
    var failure: String?
    var exitCode: Int?
    var running: Bool { status == "inProgress" || status == "running" }
    var failed: Bool { status == "failed" || status == "blocked" || (exitCode ?? 0) != 0 }
    var previews: [Preview]?
    let images: [Picture]?
    let id: String
    let turnId: String
    let type: String
    var text: String
    let status: String?
    let phase: String?
    let paths: [String]?
    let receipt: String?
    let truncated: Bool?
    var key: String { turnId + ":" + id }

    enum Part {
        case markdown(String)
        case preview(Preview)
    }

    func parts(_ links: [Preview]) -> [Part] {
        guard type == "assistant", !links.isEmpty else { return [.markdown(text)] }
        var remaining = links.filter { text.contains("gleam-preview://open/" + $0.id) }
        var parts: [Part] = []
        var start = text.startIndex
        var fence: Substring?
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if let marker = fence {
                if line.hasPrefix(marker) { fence = nil }
                continue
            }
            if line.hasPrefix("```") || line.hasPrefix("~~~") { fence = line.prefix(3); continue }
            guard let match = line.wholeMatch(of: #/\[[^\]\n]+\]\(gleam-preview:\/\/open\/([a-f0-9]{64})\)/#),
                  let index = remaining.firstIndex(where: { $0.id == match.1 }) else { continue }
            let before = text[start..<line.startIndex].trimmingCharacters(in: .newlines)
            if !before.isEmpty { parts.append(.markdown(before)) }
            parts.append(.preview(remaining.remove(at: index)))
            start = line.endIndex
        }
        let tail = text[start...].trimmingCharacters(in: .newlines)
        if !tail.isEmpty { parts.append(.markdown(tail)) }
        return parts + remaining.map { .preview($0) }
    }

    func indexed(using excerpts: [String: String]) -> ChatLine {
        guard var links = previews else { return self }
        var copy = self
        for index in links.indices {
            if let key = links[index].searchKey, let text = excerpts[key] {
                links[index].searchText = text
            }
        }
        copy.previews = links
        return copy
    }

    func searchMatch(_ query: String) -> String? {
        if query.isEmpty || text.localizedStandardContains(query) { return text }
        for link in previews ?? [] {
            guard let content = link.searchText,
                  let match = content.localizedStandardRange(of: query) else { continue }
            let start = content.index(match.lowerBound, offsetBy: -32, limitedBy: content.startIndex) ?? content.startIndex
            return link.label + " · " + (start == content.startIndex ? "" : "…") + content[start...].prefix(140)
        }
        return nil
    }
}

struct ChatRequest: Codable, Identifiable {
    struct Question: Codable, Identifiable {
        let id: String
        let text: String
        let options: [String]
        let descriptions: [String?]?
    }
    let id: String
    let kind: String
    let text: String
    let questions: [Question]
    var nonBlocking: Bool?
}

struct LiveJob: Decodable {
    let id: String
    let version: String?
    let change: String?
}

struct LiveReply: Encodable {
    let id: String
    var version: String?
    var value: String?
    var error: String?
}

struct SyncedPrompt: Codable, Sendable {
    var revision: String
    var text: String
    var base: String?
    var retired: Bool?
}

struct QueuedPrompt: Decodable, Identifiable {
    let id, text: String
}

struct ChatInspection: Decodable {
    let inputs, output: String?
}

struct ChatInsight: Decodable {
    struct Context: Decodable {
        let input, output, total: Int
        let window: Int?
        var label: String {
            guard let window, window > 0 else { return "Context" }
            return "Context · " + (Double(input) / Double(window)).formatted(.percent.precision(.fractionLength(0))) + " used"
        }
    }
    let notice, retry, problem, error, compacting: String?
    let context: Context?
}

struct ChangeGroup: Decodable, Identifiable {
    let scope, label: String
    let additions, deletions, count: Int
    var id: String { scope + ":" + label }
}

struct ChatPage: Decodable {
    struct InstalledApp: Decodable {
        let id: String
        let revision: String
    }
    let installedApp: InstalledApp?
    struct Excerpt: Decodable {
        let id, searchVersion, searchText: String
    }
    let visuals: [Excerpt]?
    let canReviewChanges: Bool?
    let changes: [ChangeGroup]?
    let protocolVersion: Int?
    let capabilities: ChatCapabilities?
    let waitingFor: String?

    var provider: ChatCapabilities? {
        protocolVersion == ChatCapabilities.version ? capabilities : nil
    }

    var wait: ChatWait? {
        guard protocolVersion == ChatCapabilities.version,
              requests?.contains(where: { $0.nonBlocking != true }) != true else { return nil }
        return waitingFor.flatMap(ChatWait.init(rawValue:))
    }

    var visibleItems: [ChatLine]? {
        guard let provider, provider.commandOutput == false || provider.toolDetails == false else { return items }
        return items?.map { line in
            var line = line
            if (line.inspector == "tool" && provider.toolDetails == false) ||
                (line.inspector == "command" && provider.commandOutput == false) {
                line.inspector = nil
            }
            return line
        }
    }

    let widget: String?
    let skipped: Int?
    let inspection: ChatInspection?
    let insight: ChatInsight?
    let limits: ChatLimits?
    let sharedQueue: [QueuedPrompt]?
    var promptDraft: SyncedPrompt?
    let branchID: String?
    let branchTitle: String?
    let readRevision: String?
    let unread: Bool?
    let html: String?
    let chunk: Data?
    let total: Int?
    let picture: Bool?
    let video: String?
    let choices: String?
    let link: URL?
    let job: LiveJob?
    let id: String
    let items: [ChatLine]?
    let active: Bool?
    let turnId: String?
    let requests: [ChatRequest]?
    let cursor: String?
    let version: String?
    let error: String?
    let uploaded: Bool?
    let received: [Int]?
    let accepted: Bool?
    let unchanged: Bool?
    let live: String?
    let sequence: Int?
    let replacement: ChatLine?
    let append: String?
    let item: String?
    let directory: String?
}

struct ChatQuery: Encodable {
    let visualSearch = true
    var visualIDs: [String]?
    let id = UUID().uuidString
    let time = Int64(Date().timeIntervalSince1970 * 1000)
    let thread: String
    var cursor: String?
    var version: String?
    var promptChange: SyncedPrompt?
    var consumeDraft: [String]?
    var action: String?
    var upload: UploadRequest?
    var projectID: String?
    var before: String?
    var receipt: String?
    var title: String?
    var revision: String?
    var unread: Bool?
    var preview: String?
    var previewOffset: Int?
    var largeHTML: Bool?
    var widgetCards = true
    var widgetEdits: [WidgetEdit]?
    var richMedia = true
    var showQueue = true
    var choiceBase: String?
    var choiceBody: String?
    var inlineImages = true
    var showActivity = true
    var app: String?
    var reply: LiveReply?
    var turnId: String?
    var item: String?
    var subscribe: Bool?
    var listen: String?
    var stream: Bool?
    var directory: String?
    var requestID: String?
    var dismiss: Bool?
    var approve: Bool?
    var answers: [String: String]?
}

struct ChatFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum ChatAttachment {
    case html(String, String)
    case picture(Data)
    case link(URL)
}

// Only complete HTML, scoped by host, pairing, thread and link. Revalidate
// before opening unless the user explicitly chooses an offline copy.
private actor PreviewCache {
    static let shared = PreviewCache()
    private let root = URL.cachesDirectory.appending(path: "GleamPreviews")
    private let files = FileManager.default

    func lookup(_ name: String) -> (String, URL)? {
        let folder = root.appending(path: name)
        guard let stamp = try? files.contentsOfDirectory(atPath: folder.path).first else { return nil }
        return (stamp, folder.appending(path: stamp))
    }

    func read(_ file: URL) -> String? {
        try? String(contentsOf: file, encoding: .utf8)
    }

    func save(_ data: Data, version: String, name: String) {
        guard data.count <= 16 * 1024 * 1024, version.count == 64,
              version.allSatisfy(\.isHexDigit) else { return }
        let folder = root.appending(path: name)
        do {
            if files.fileExists(atPath: folder.path) { try files.removeItem(at: folder) }
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: folder.appending(path: version), options: [.atomic, .completeFileProtection])
            let entries = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey])
            func date(_ url: URL) -> Date {
                (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            }
            for old in entries.sorted(by: { date($0) > date($1) }).dropFirst(4) {
                try? files.removeItem(at: old)
            }
        } catch { /* A cache miss just downloads the next preview normally. */ }
    }
}

extension GleamServer {
    func movie(thread: String, id: String, progress: @escaping @Sendable (Double) async -> Void) async throws -> URL {
        var version: String?
        var offset = 0
        var destination: URL?
        var handle: FileHandle?
        defer { try? handle?.close() }
        do {
            while true {
                try Task.checkCancellation()
                let page = try await chat(ChatQuery(thread: thread, version: version, action: "preview",
                                                    preview: id, previewOffset: offset))
                guard let ext = page.video, ["mp4", "mov", "m4v"].contains(ext),
                      let bytes = page.chunk, !bytes.isEmpty, let size = page.total, size <= 250 * 1024 * 1024,
                      offset + bytes.count <= size, let stamp = page.version, version == nil || version == stamp
                else { throw GleamError.invalid }
                if destination == nil {
                    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "." + ext)
                    try Data().write(to: url, options: .completeFileProtection)
                    destination = url
                    handle = try FileHandle(forWritingTo: url)
                    version = stamp
                }
                try handle?.write(contentsOf: bytes)
                offset += bytes.count
                await progress(Double(offset) / Double(size))
                if offset == size, let destination { return destination }
            }
        } catch {
            if let destination { try? FileManager.default.removeItem(at: destination) }
            throw error
        }
    }

    func previewKey(thread: String, id: String) -> String {
        let identity = [origin?.absoluteString ?? "", token, thread, id].joined(separator: "\0")
        return SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func attachment(thread: String, id: String, offline: Bool = false) async throws -> ChatAttachment {
        let name = previewKey(thread: thread, id: id)
        let previews = PreviewCache.shared
        var cached = await previews.lookup(name)
        if offline {
            guard let (stamp, file) = cached, let html = await previews.read(file) else {
                throw ChatFailure(message: "No downloaded copy is available.")
            }
            return .html(html, name + "-" + stamp)
        }
        var data = Data()
        var version: String?
        while true {
            try Task.checkCancellation()
            let page = try await chat(ChatQuery(thread: thread, version: version ?? cached?.0, action: "preview",
                                                preview: id, previewOffset: data.count, largeHTML: true))
            if let link = page.link, link.scheme == "https", link.host?.hasSuffix(".ts.net") == true {
                return .link(link)
            }
            if page.unchanged == true, data.isEmpty, let (stamp, file) = cached, stamp == page.version {
                if let html = await previews.read(file) { return .html(html, name + "-" + stamp) }
                cached = nil
                continue
            }
            if let html = page.html { return .html(html, name + "-" + SHA256.hash(data: Data(html.utf8)).map { String(format: "%02x", $0) }.joined()) } // Older relays
            guard let chunk = page.chunk, !chunk.isEmpty, let total = page.total,
                  total <= (page.picture == true ? 8 : 80) * 1024 * 1024, data.count + chunk.count <= total,
                  let stamp = page.version, version == nil || stamp == version else { throw GleamError.invalid }
            version = stamp
            data.append(chunk)
            if data.count == total {
                if page.picture == true { return .picture(data) }
                guard let html = String(data: data, encoding: .utf8) else { throw GleamError.invalid }
                await previews.save(data, version: stamp, name: name)
                guard stamp.count == 64, stamp.allSatisfy(\.isHexDigit) else { throw GleamError.invalid }
                return .html(html, name + "-" + stamp)
            }
        }
    }

    private struct Wire: Codable {
        let sealed: Data
        var stream: Bool?
    }

    private func encodeChat(_ query: ChatQuery) throws -> (Data, SymmetricKey) {
        guard let key = Pairing.messagingKey else { throw GleamError.pairing }
        let secret = SymmetricKey(data: key)
        let encoder = JSONEncoder()
        // Base64 may contain long runs of slashes. Keep chunks within the transport cap.
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let box = try AES.GCM.seal(
            encoder.encode(query), using: secret,
            authenticating: Data("gleam-chat-v1".utf8))
        guard let combined = box.combined else { throw GleamError.invalid }
        return (try encoder.encode(Wire(sealed: combined, stream: query.stream)), secret)
    }

    private func decodeChat(_ data: Data, secret: SymmetricKey, query: ChatQuery) throws -> ChatPage {
        let response = try JSONDecoder().decode(Wire.self, from: data)
        let bytes = try AES.GCM.open(
            AES.GCM.SealedBox(combined: response.sealed), using: secret,
            authenticating: Data("gleam-page-v1".utf8))
        let page = try JSONDecoder().decode(ChatPage.self, from: bytes)
        guard page.id == query.id else { throw GleamError.invalid }
        if let error = page.error { throw ChatFailure(message: error) }
        return page
    }

    @concurrent
    func chat(_ query: ChatQuery) async throws -> ChatPage {
        let (body, secret) = try encodeChat(query)
        let data = try await request(nil, "chat", method: "POST", body: body, timeout: 15)
        return try decodeChat(data, secret: secret, query: query)
    }

    // A legacy host sends one JSON object. An upgraded host sends one
    // independently authenticated envelope per line, with ordered frames.
    // Keep transport, decryption and both decoders off the UI actor. Await
    // each mutation so the next frame cannot overtake it or grow a backlog.
    @concurrent
    func listen(_ query: ChatQuery, receive: @MainActor (ChatPage) -> Bool) async throws {
        let (body, secret) = try encodeChat(query)
        let request = try makeRequest(nil, "chat", method: "POST", body: body, timeout: 15)
        let (bytes, response) = try await Self.session.bytes(for: request)
        defer { bytes.task.cancel() }
        try validate(response)
        var next = 0
        for try await line in bytes.lines {
            try Task.checkCancellation()
            let page = try decodeChat(Data(line.utf8), secret: secret, query: query)
            guard page.sequence == next || (next == 0 && page.sequence == nil) else {
                throw GleamError.invalid
            }
            next += 1
            guard await receive(page), page.sequence != nil else { return }
        }
        guard next > 0 else { throw GleamError.disconnected }
    }
}

@Observable @MainActor
final class ChatTimeline {
    private(set) var canReviewChanges = false
    private(set) var insight: ChatInsight?
    private(set) var limits: ChatLimits?
    private(set) var items = [ChatLine]()
    private(set) var active = false
    private(set) var capabilities: ChatCapabilities?
    private(set) var waitingFor: ChatWait?
    private(set) var unreadRevision: String?
    private(set) var turnId: String?
    private(set) var requests = [ChatRequest]()
    private(set) var sharedQueue = [QueuedPrompt]()
    private(set) var cursor: String?
    private(set) var loading = false
    private(set) var loaded = false
    private(set) var busy = false
    private(set) var offline = false
    private(set) var issue: String?
    var error: String?
    private var live: String?
    private var version: String?
    private var olderLoaded = false
    private var historyReaders = 0
    var loadingEarlier: Bool { historyReaders > 0 }
    private(set) var historyFailed = false
    // Completed tasks hold at most two pages. Speculation must never render
    // rows, change the live subscription or advance the durable cursor.
    @ObservationIgnored private var history = [String: Task<ChatCache.Page, Error>]()
    private var epoch = 0
    private let id: String
    private let cache: ChatCache
    private let api: GleamServer

    init(_ id: String, store: GleamStore) {
        self.id = id
        api = store.api
        capabilities = store.library.capabilities(for: id)
        cache = store.chatCache
    }

    // A live response can win the race with disk restoration.
    func restoreCache() async {
        guard !loaded, items.isEmpty, !id.hasPrefix("new:") else { return }
        guard let page = await cache.load(id), !Task.isCancelled, !loaded, items.isEmpty else { return }
        items = page.lines
        cursor = page.cursor
        olderLoaded = !items.isEmpty
    }

    private func save(_ lines: [ChatLine], cursor: String?) {
        cache.save(lines, cursor: cursor, thread: id)
    }

    func changes() async throws -> [ChangeGroup] {
        let page = try await api.chat(ChatQuery(thread: id, action: "changes"))
        guard let groups = page.changes else { throw GleamError.invalid }
        return groups
    }

    var visuals: [ChatLine.Preview] {
        items.flatMap { $0.previews ?? [] }.filter { $0.kind == "page" }
    }

    private var excerpts: [String: String] {
        var result = [String: String]()
        for link in visuals {
            if let key = link.searchKey, let text = link.searchText { result[key] = text }
        }
        return result
    }

    func loadVisuals() async {
        guard !offline else { return }
        var seen = Set<String>()
        let missing = visuals.reversed().filter {
            $0.searchText == nil && $0.searchVersion != nil && seen.insert($0.id).inserted
        }
        for offset in stride(from: 0, to: missing.count, by: 8) {
            let ids = missing[offset...].prefix(8).map(\.id)
            guard !Task.isCancelled, let page = try? await api.chat(
                ChatQuery(visualIDs: ids, thread: id, action: "visualSearch")
            ), let rows = page.visuals, !Task.isCancelled else { return }
            var results = [String: String]()
            for row in rows { results[row.id + ":" + row.searchVersion] = row.searchText }
            if !results.isEmpty { items = items.map { $0.indexed(using: results) } }
        }
        if !missing.isEmpty && items.count <= 400 { save(items, cursor: cursor) }
    }

    func cancelHistory() {
        for task in history.values { task.cancel() }
        history.removeAll()
    }

    private func historyPage(_ key: String) async throws -> ChatCache.Page {
        let task: Task<ChatCache.Page, Error>
        if let pending = history[key] {
            task = pending
        } else {
            task = Task(priority: .utility) { [api, id] in
                try Task.checkCancellation()
                let page = try await api.chat(ChatQuery(thread: id, cursor: key, showQueue: false))
                guard let lines = page.visibleItems else { throw GleamError.invalid }
                return ChatCache.Page(lines: lines, cursor: page.cursor == key ? nil : page.cursor)
            }
            history[key] = task
        }
        do {
            let page = try await task.value
            guard history[key] == task else { throw CancellationError() }
            return page
        } catch {
            if history[key] == task { history[key] = nil }
            throw error
        }
    }

    func prefetchHistory() async {
        guard loaded, !offline, !busy, let start = cursor else { return }
        var next: String? = start
        for _ in 0..<2 {
            guard !Task.isCancelled, !offline, !busy, start == cursor, let key = next,
                  let page = try? await historyPage(key) else { return }
            next = page.cursor
        }
    }

    func loadEarlier() async {
        guard !Task.isCancelled, let key = cursor else { return }
        historyReaders += 1
        historyFailed = false
        defer { historyReaders -= 1 }
        do {
            let page = try await historyPage(key)
            guard !Task.isCancelled, cursor == key else { return }
            history[key] = nil
            let known = Set(items.map(\.key))
            let previous = excerpts
            let lines = page.lines.filter { !known.contains($0.key) }.map { $0.indexed(using: previous) }
            items.insert(contentsOf: lines, at: 0)
            olderLoaded = true
            cursor = page.cursor
            if items.count <= 400 { save(items, cursor: cursor) }
        } catch {
            // History is independent of the live chat. A failed page can be retried.
            if !Task.isCancelled, cursor == key, !(error is CancellationError) { historyFailed = true }
        }
    }

    func reload() async {
        guard !loading, !busy, !id.hasPrefix("new:") else { return }
        let current = epoch
        loading = true
        defer { loading = false }
        do {
            let page = try await api.chat(
                ChatQuery(
                    thread: id, version: version, showQueue: capabilities?.sharedQueue != false,
                    subscribe: true))
            guard current == epoch, !Task.isCancelled else { return }
            issue = nil
            offline = false
            loaded = true
            live = page.live
            if page.unchanged == true { return }
            unreadRevision = page.unread == true ? page.readRevision : nil
            guard let incomingLines = page.visibleItems else { throw GleamError.invalid }
            let previous = excerpts
            let lines = incomingLines.map { $0.indexed(using: previous) }
            canReviewChanges = page.canReviewChanges == true
            if olderLoaded, let first = lines.first,
               let index = items.firstIndex(where: { $0.key == first.key }), index > 0 {
                let incoming = Set(lines.map(\.key))
                items = items.prefix(index).filter { !incoming.contains($0.key) } + lines
            } else {
                if cursor != page.cursor || items.first?.key != lines.first?.key {
                    cancelHistory()
                    historyFailed = false
                }
                items = lines
                olderLoaded = false
                cursor = page.cursor
            }
            insight = page.insight
            limits = page.limits
            active = page.active ?? false
            turnId = page.turnId
            requests = page.requests ?? []
            capabilities = page.provider
            waitingFor = page.wait
            sharedQueue = capabilities?.sharedQueue == false ? [] : page.sharedQueue ?? []
            version = page.version
            // A cursor is only valid for a complete page, never an arbitrary suffix.
            if items.count <= 400 {
                save(items, cursor: cursor)
            } else {
                save(lines, cursor: page.cursor)
            }
        } catch {
            if Task.isCancelled || current != epoch { return }
            offline = true
            loaded = true
            issue = (error as? ChatFailure)?.message
        }
    }

    // Waiting never owns the loading flag. Scrolling back, stopping a turn
    // and responding to a question must work while the connection is idle.
    func listenForChanges() async -> Bool {
        guard !offline, !busy, live != nil else { return false }
        let current = epoch
        do {
            while let ticket = live, current == epoch, !Task.isCancelled {
                var expected = ticket
                var reload = false
                try await api.listen(ChatQuery(thread: id, listen: ticket, stream: true)) { event in
                    guard current == epoch, live == expected else { reload = true; return false }
                    live = event.live
                    guard let continuation = live else { reload = true; return false }
                    expected = continuation
                    if event.unchanged == true { return true }
                    guard let row = items.last, row.id == event.item, row.turnId == event.turnId,
                          row.type == "assistant" else { reload = true; return false }
                    if let replacement = event.replacement, replacement.key == row.key,
                       replacement.type == "assistant" {
                        items[items.count - 1] = replacement.indexed(using: excerpts)
                    } else if let text = event.append {
                        if text.isEmpty { return true }
                        items[items.count - 1].text.append(text)
                    } else {
                        reload = true
                        return false
                    }
                    version = nil
                    return true
                }
                if reload { return true }
            }
            return true
        } catch {
            return false
        }
    }

    func perform(_ query: ChatQuery) async -> Bool {
        guard !busy, query.thread == id, !offline else { return false }
        epoch += 1
        busy = true
        defer { busy = false }
        do {
            guard try await api.chat(query).accepted == true else { throw GleamError.invalid }
            requests.removeAll { $0.id == query.requestID }
            version = nil
            return true
        } catch {
            self.error = "Couldn’t confirm the action. Refresh this chat before trying again."
            return false
        }
    }
}
