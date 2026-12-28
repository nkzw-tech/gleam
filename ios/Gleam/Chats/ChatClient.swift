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
    let text: String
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

struct ChatPage: Decodable {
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
}

struct ChatQuery: Encodable {
    let id = UUID().uuidString
    let time = Int64(Date().timeIntervalSince1970 * 1000)
    let thread: String
    var cursor: String?
    var version: String?
    var action: String?
    var title: String?
    var revision: String?
    var unread: Bool?
    var preview: String?
    var previewOffset: Int?
    var inlineImages = true
    var app: String?
    var reply: LiveReply?
    var turnId: String?
    var requestID: String?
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

extension GleamServer {
    func attachment(thread: String, id: String) async throws -> ChatAttachment {
        var data = Data()
        var version: String?
        while true {
            try Task.checkCancellation()
            let page = try await chat(ChatQuery(thread: thread, version: version, action: "preview",
                                                preview: id, previewOffset: data.count))
            if let link = page.link, link.scheme == "https", link.host?.hasSuffix(".ts.net") == true {
                return .link(link)
            }
            if let html = page.html { return .html(html) } // Older relays
            guard let chunk = page.chunk, !chunk.isEmpty, let total = page.total,
                  total <= 8 * 1024 * 1024, data.count + chunk.count <= total,
                  let stamp = page.version, version == nil || stamp == version else { throw GleamError.invalid }
            version = stamp
            data.append(chunk)
            if data.count == total {
                if page.picture == true { return .picture(data) }
                guard let html = String(data: data, encoding: .utf8) else { throw GleamError.invalid }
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
    private(set) var cursor: String?
    private(set) var loading = false
    private(set) var loaded = false
    private(set) var busy = false
    private(set) var offline = false
    private(set) var issue: String?
    var error: String?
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
            let local = try? JSONDecoder().decode([ChatLine].self, from: bytes)
        {
            items = local
        }
    }

    private static let cacheWriter = DispatchQueue(label: "tech.nakazawa.gleam.chats", qos: .utility)
    private func save(_ lines: [ChatLine]) {
        let path = cache
        Self.cacheWriter.async {
            do {
                var folder = path.deletingLastPathComponent()
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try folder.setResourceValues(values)
                try JSONEncoder().encode(lines).write(to: path, options: [.atomic, .completeFileProtection])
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
                    version: earlier ? nil : version))
            guard current == epoch, !Task.isCancelled else { return }
            issue = nil
            offline = false
            loaded = true
            if page.unchanged == true { return }
            if !earlier { unreadRevision = page.unread == true ? page.readRevision : nil }
            guard let lines = page.items else { throw GleamError.invalid }
            if earlier {
                let known = Set(items.map(\.key))
                items.insert(contentsOf: lines.filter { !known.contains($0.key) }, at: 0)
                olderLoaded = true
                cursor = page.cursor
            } else {
                let incoming = Set(lines.map(\.key))
                if olderLoaded, let first = lines.first,
                    let index = items.firstIndex(where: { $0.key == first.key })
                {
                    items = items.prefix(index).filter { !incoming.contains($0.key) } + lines
                } else {
                    items = lines
                    olderLoaded = false
                    cursor = page.cursor
                }
                active = page.active ?? false
                turnId = page.turnId
                requests = page.requests ?? []
                version = page.version
                save(lines)
            }
        } catch {
            if Task.isCancelled || current != epoch { return }
            offline = true
            loaded = true
            issue = (error as? ChatFailure)?.message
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
