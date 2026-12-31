import CryptoKit
import Foundation
import Observation

struct ChatLine: Codable, Identifiable, Equatable {
    struct Picture: Codable, Identifiable, Equatable {
        let id: String
        let label: String
    }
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

struct ChatPage: Decodable {
    let sharedQueue: [QueuedPrompt]?
    var promptDraft: SyncedPrompt?
    let branchID: String?
    let readRevision: String?
    let unread: Bool?
    let html: String?
    let chunk: Data?
    let total: Int?
    let picture: Bool?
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
    let accepted: Bool?
    let unchanged: Bool?
    let live: String?
    let append: String?
    let item: String?
    let directory: String?
}

struct ChatQuery: Encodable {
    let id = UUID().uuidString
    let time = Int64(Date().timeIntervalSince1970 * 1000)
    let thread: String
    var cursor: String?
    var version: String?
    var promptChange: SyncedPrompt?
    var consumeDraft: [String]?
    var action: String?
    var title: String?
    var revision: String?
    var unread: Bool?
    var preview: String?
    var previewOffset: Int?
    var largeHTML: Bool?
    var showQueue = true
    var inlineImages = true
    var app: String?
    var reply: LiveReply?
    var turnId: String?
    var subscribe: Bool?
    var listen: String?
    var directory: String?
    var requestID: String?
    var dismiss: Bool?
    var approve: Bool?
    var answers: [String: String]?
}

private struct ChatFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum ChatAttachment {
    case html(String)
    case picture(Data)
    case link(URL)
}

// Store only complete HTML. A cache hit still needs the Mac to authorize
// the handle and confirm the revision before anything reaches the web view.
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
    func attachment(thread: String, id: String) async throws -> ChatAttachment {
        let identity = [origin?.absoluteString ?? "", token, thread, id].joined(separator: "\0")
        let name = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
        let previews = PreviewCache.shared
        var cached = await previews.lookup(name)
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
                if let html = await previews.read(file) { return .html(html) }
                cached = nil
                continue
            }
            if let html = page.html { return .html(html) } // Older relays
            guard let chunk = page.chunk, !chunk.isEmpty, let total = page.total,
                  total <= (page.picture == true ? 8 : 80) * 1024 * 1024, data.count + chunk.count <= total,
                  let stamp = page.version, version == nil || stamp == version else { throw GleamError.invalid }
            version = stamp
            data.append(chunk)
            if data.count == total {
                if page.picture == true { return .picture(data) }
                guard let html = String(data: data, encoding: .utf8) else { throw GleamError.invalid }
                await previews.save(data, version: stamp, name: name)
                return .html(html)
            }
        }
    }

    func chat(_ query: ChatQuery) async throws -> ChatPage {
        struct Wire: Codable { let sealed: Data }
        guard let key = Pairing.messagingKey else { throw GleamError.pairing }
        let secret = SymmetricKey(data: key)
        let box = try AES.GCM.seal(
            JSONEncoder().encode(query), using: secret,
            authenticating: Data("gleam-chat-v1".utf8))
        guard let combined = box.combined else { throw GleamError.invalid }
        let data = try await request(
            nil, "chat", method: "POST",
            body: JSONEncoder().encode(Wire(sealed: combined)), timeout: 15)
        let response = try JSONDecoder().decode(Wire.self, from: data)
        let bytes = try AES.GCM.open(
            AES.GCM.SealedBox(combined: response.sealed), using: secret,
            authenticating: Data("gleam-page-v1".utf8))
        let page = try JSONDecoder().decode(ChatPage.self, from: bytes)
        guard page.id == query.id else { throw GleamError.invalid }
        if let error = page.error { throw ChatFailure(message: error) }
        return page
    }
}

@Observable @MainActor
final class ChatTimeline {
    private(set) var items = [ChatLine]()
    private(set) var active = false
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
    private var epoch = 0
    private let id: String
    private let cache: URL
    private let api: GleamServer

    init(_ id: String, store: GleamStore) {
        self.id = id
        api = store.api
        let name = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        cache = store.disk.root.appending(path: "chats/" + name)
        if let bytes = try? Data(contentsOf: cache),
            let local = try? JSONDecoder().decode(CachedPage.self, from: bytes)
        {
            items = local.lines
            cursor = local.cursor
            olderLoaded = !items.isEmpty
        } else if let bytes = try? Data(contentsOf: cache),
                  let lines = try? JSONDecoder().decode([ChatLine].self, from: bytes) {
            items = lines
        }
    }

    private static let cacheWriter = DispatchQueue(label: "tech.nakazawa.gleam.chats", qos: .utility)
    private struct CachedPage: Codable {
        let lines: [ChatLine]
        let cursor: String?
    }

    private func save(_ lines: [ChatLine], cursor: String?) {
        let page = CachedPage(lines: lines, cursor: cursor)
        let path = cache
        Self.cacheWriter.async {
            do {
                var folder = path.deletingLastPathComponent()
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try folder.setResourceValues(values)
                let bytes = try JSONEncoder().encode(page)
                guard bytes.count <= 8 * 1024 * 1024 else { return }
                try bytes.write(to: path, options: [.atomic, .completeFileProtection])
            } catch { /* The cache is optional while device storage is locked. */  }
        }
    }

    func reload(earlier: Bool = false) async {
        guard !loading, !busy, !id.hasPrefix("new:") else { return }
        let current = epoch
        loading = true
        defer { loading = false }
        do {
            let page = try await api.chat(
                ChatQuery(
                    thread: id, cursor: earlier ? cursor : nil,
                    version: earlier ? nil : version, subscribe: !earlier))
            guard current == epoch, !Task.isCancelled else { return }
            issue = nil
            offline = false
            loaded = true
            if !earlier { live = page.live }
            if page.unchanged == true { return }
            if !earlier { unreadRevision = page.unread == true ? page.readRevision : nil }
            guard let lines = page.items else { throw GleamError.invalid }
            if earlier {
                let known = Set(items.map(\.key))
                items.insert(contentsOf: lines.filter { !known.contains($0.key) }, at: 0)
                olderLoaded = true
                cursor = page.cursor == cursor ? nil : page.cursor
            } else {
                let incoming = Set(lines.map(\.key))
                if olderLoaded, let first = lines.first,
                    let index = items.firstIndex(where: { $0.key == first.key })
                {
                    items = items.prefix(index).filter { !incoming.contains($0.key) } + lines
                    if index == 0 {
                        olderLoaded = false
                        cursor = page.cursor
                    }
                } else {
                    items = lines
                    olderLoaded = false
                    cursor = page.cursor
                }
                active = page.active ?? false
                turnId = page.turnId
                requests = page.requests ?? []
                sharedQueue = page.sharedQueue ?? []
                version = page.version
            }
            // A cursor is only valid for a complete page, never an arbitrary suffix.
            if items.count <= 400 {
                save(items, cursor: cursor)
            } else if !earlier {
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
                let event = try await api.chat(ChatQuery(thread: id, listen: ticket))
                guard !Task.isCancelled, current == epoch, live == ticket else { return true }
                live = event.live
                if event.unchanged == true, live != nil { continue }
                guard let text = event.append, let row = items.last,
                      row.id == event.item, row.turnId == event.turnId, row.type == "assistant"
                else { return true }
                if !text.isEmpty {
                    items[items.count - 1].text.append(text)
                    version = nil
                }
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
