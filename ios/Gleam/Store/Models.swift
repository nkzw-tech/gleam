import Foundation

struct GleamContext: Codable, Sendable {
    let version: Int
    let identity: String
    let agent: String
    let space: String

    static func namespace(_ origin: URL?, agent: String) -> String {
        let base = origin?.absoluteString ?? ""
        // Keep the original offline library, including unsent edits, in place.
        return agent == "primary" ? base : base + "#agent/" + agent
    }
}

struct GleamInstallation: Codable, Sendable, Hashable {
    let version: Int
    let id: String
    let application: String
    let space: String
    let dataScope: String

    var valid: Bool {
        version == 1 && dataScope == "private" &&
            [id, application].allSatisfy { $0.utf8.count == 64 && $0.allSatisfy(\.isHexDigit) }
    }
}

struct GleamItem: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let subtitle: String
    let kind: String
    let revision: String
    let icon: String
    let updatedAt: Int64
    let pinned: Bool?
    let cover: Bool?

    var installation: GleamInstallation?
    var artwork: String?
    var threadID: String?
    var direct: Bool { kind == "message" && threadID != nil }
    var isApp: Bool { kind == "web" || kind == "native" }
    var acceptsFeedback: Bool { kind == "mockup" || kind == "report" }
    var file: String { kind == "native" ? "index.js" : "index.html" }
    var key: String { id + ":" + revision }

    // Identifiers appear both in the HTTP route and in revision-specific directories.
    var valid: Bool {
        func isComponent(_ name: String) -> Bool {
            !name.isEmpty && name.utf8.count <= 128 && !name.hasPrefix(".") &&
            name.utf8.allSatisfy { byte in
                switch byte {
                case 45, 46, 48...57, 65...90, 95, 97...122: true
                default: false
                }
            }
        }
        return installation?.valid != false && isComponent(id) && isComponent(revision) && (isApp || acceptsFeedback || direct)
    }
}

struct GleamCatalog: Codable, Sendable {
    var context: GleamContext?
    var readOnly: Bool?
    let items: [GleamItem]
}

struct GleamFeedback: Codable, Identifiable, Sendable {
    let item: GleamItem
    var body: Data
    var modified = Date()
    var dirty = false
    var queued: Data?
    var submission: UUID?
    var delivered: Data?
    var receipt: String?
    var delivery: Delivery?
    var history: [Sent]?
    var discarded: Bool?
    var envelope: Data?
    var recipient: Conversation?
    var deliveredRecipient: Conversation?
    var queuedRecipient: Conversation?
    var promptBase: String?
    var promptWrite: SyncedPrompt?
    var promptDirty: Bool?
    var promptConflict: String?
    var promptTokens: [String] {
        [promptBase, promptWrite?.revision].compactMap { $0 }.filter { !$0.isEmpty }
    }

    struct Sent: Codable, Identifiable, Sendable {
        let id: String
        let body: Data
        let date: Date
        var state: Delivery
        var recipient: Conversation?
    }

    var entries: [Sent] {
        if let history { return history }
        guard let delivered, let receipt else { return [] }
        return [Sent(id: receipt, body: delivered, date: modified, state: delivery ?? .received)]
    }

    func snapshot(_ entry: Sent) -> Self {
        Self(item: item, body: entry.body, modified: entry.date, delivered: entry.body,
             receipt: entry.id, delivery: entry.state, recipient: entry.recipient, deliveredRecipient: entry.recipient)
    }

    enum Delivery: String, Codable {
        case received, queued, started
    }

    var id: String { item.key }
    var draft: Bool { (body != delivered || recipient?.id != deliveredRecipient?.id) && body != queued }
    var sent: Bool { queued == nil && delivered == body && recipient?.id == deliveredRecipient?.id }
    var canSend: Bool { queued == nil && draft && !summary.isEmpty && (!item.direct || message.utf8.count <= 32768) }

    struct Decision: Decodable {
        let title: String
        let label: String?
        let status: String
        let note: String
        let comments: [Comment]
        struct Comment: Decodable {
            let text: String
        }
    }

    struct Export: Decodable {
        let decisions: [Decision]
    }

    struct Report: Codable {
        var note: String
    }

    var message: String {
        if item.kind == "mockup" {
            let data = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
            return data?["agentMessage"] as? String ?? ""
        }
        return (try? JSONDecoder().decode(Report.self, from: body).note) ?? ""
    }

    var summary: String {
        if item.kind == "report" || item.direct {
            return (try? JSONDecoder().decode(Report.self, from: body).note)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        }
        return [message, choices].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    var choices: String {
        guard let review = try? JSONDecoder().decode(Export.self, from: body) else { return "" }
        return review.decisions.compactMap { decision in
            var parts = [String]()
            if decision.status == "revise" {
                parts.append("Changes requested")
            } else if let label = decision.label {
                parts.append(label)
            }
            parts += ([decision.note] + decision.comments.map(\.text)).filter { !$0.isEmpty }
            return parts.isEmpty ? nil : decision.title + " — " + parts.joined(separator: "\n")
        }.joined(separator: "\n\n")
    }
}

struct DesktopMockup: Codable, Identifiable, Hashable {
    let id: String
    let label: String
    let revision: String
}

struct Conversation: Codable, Identifiable, Hashable {
    let id: String
    var title: String
    let project: String
    let updated: Int64
    var projectID: String?
    var active: Bool?
    var waiting: Bool?
    var blocker: String?
    var blockerID: String?
    var unread: Bool?
    var readRevision: String?
    var mockups: [DesktopMockup]?
    var model: String?
    var effort: String?

    static let withoutProject = Conversation(id: "new:unassigned", title: "New chat", project: "", updated: 0)

    var draft: GleamItem {
        GleamItem(id: UUID().uuidString, title: title, subtitle: project, kind: "message",
                  revision: "direct", icon: "bubble.left.and.text.bubble.right.fill", updatedAt: updated,
                  pinned: false, cover: false, threadID: id)
    }
}

struct ChatProject: Codable, Hashable, Identifiable {
    let id: String
    let name: String

    var installation: GleamInstallation?
    var artwork: Data?
    var template: Bool?
    var tint: String?

    var local: Bool?

    var newChat: Conversation {
        Conversation(id: "new:" + id, title: "New chat", project: name, updated: 0, projectID: id)
    }
}

struct ChatModel: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let efforts: [String]
    let defaultEffort: String
    let isDefault: Bool

    var agent: String { id.hasPrefix("claude:") ? "claude" : "codex" }

    func choice(_ effort: String? = nil) -> ChatChoice {
        let level = effort.flatMap { efforts.contains($0) ? $0 : nil } ?? defaultEffort
        return ChatChoice(model: id, effort: efforts.contains(level) ? level : efforts.first)
    }
}

struct ChatChoice: Equatable {
    let model: String
    let effort: String?
}

struct ChatDirectory: Codable {
    var models: [ChatModel]?
    var newChatAgent: String?
    var revision: String?
    var started: Set<String>?
    let threads: [Conversation]
    let projects: [ChatProject]
    let origins: [String: String]
    var created: [String: String]?
    var apps: [String: String]?
}

struct GleamLibrary: Codable {
    struct Watch: Codable {
        let thread: String
        var sent = Date()
    }
    var watches: [String: Watch]?
    var consumingPrompts: [String: [String]]?

    mutating func completedChats(_ directory: ChatDirectory) -> [Conversation] {
        guard let pending = watches, !pending.isEmpty else { return [] }
        var ids = Set<String>()
        for (receipt, watch) in pending {
            if watch.sent.timeIntervalSinceNow < -86400 {
                watches?[receipt] = nil
                continue
            }
            let id = directory.created?[receipt] ?? watch.thread
            guard directory.started?.contains(receipt) == true,
                  let chat = directory.threads.first(where: { $0.id == id }),
                  chat.active == false, chat.waiting != true else { continue }
            watches?[receipt] = nil
            ids.insert(id)
        }
        return directory.threads.filter { ids.contains($0.id) }
    }

    var localRead: [String:Int64]?
    var projects: [ChatProject]?
    var foldedProjects: Set<String>?
    var expandedProjects: Set<String>?
    var origins: [String: String]?
    var lastChat: String?
    var createdChats: [String: String]?
    var chatAccents: [String: String]?
    var appAccents: [String: String]?
    var appChats: [String: String]?
    var archived: [GleamItem]?
    var conversations: [Conversation]?
    var models: [ChatModel]?
    var newChatAgent: String?

    func models(for chat: Conversation) -> [ChatModel] {
        let agent = chat.id.hasPrefix("new:") ? newChatAgent : (chat.id.hasPrefix("claude:") ? "claude" : "codex")
        return (models ?? []).filter { agent == nil || $0.agent == agent }
    }
    // Dismissal is scoped to the exact published revision, independent of feedback.
    var resolvedReviews: Set<String>?
    func openMockups(_ feedback: [String: GleamFeedback]) -> [String: GleamItem] {
        struct Review: Decodable {
            struct Choice: Decodable { let status: String }
            let decisions: [Choice]
        }
        var result = [String: GleamItem]()
        for item in items where item.kind == "mockup" && resolvedReviews?.contains(item.key) != true {
            guard let thread = origins?[item.key], result[thread] == nil else { continue }
            if let draft = feedback[item.key] {
                if draft.discarded == true { continue }
                if let review = try? JSONDecoder().decode(Review.self, from: draft.body),
                   review.decisions.allSatisfy({ $0.status == "chosen" }) { continue }
            }
            result[thread] = item
        }
        return result
    }

    var unreadCount: Int { items.filter { !viewed.contains($0.key) }.count }

    var items = [GleamItem]()
    var installed = [String: GleamItem]()
    var appOrder: [String]?
    var tabOrder: [String]?
    var pinned = [String]()

    var orderedApps: [GleamItem] {
        let apps = items.filter(\.isApp)
        let order = appOrder ?? []
        let known = Set(order)
        return order.compactMap { id in apps.first { $0.id == id } } + apps.filter { !known.contains($0.id) }
    }

    // Only reorder the visible slots so searching never moves unrelated apps.
    mutating func reorderApps(_ sources: [String], before destination: String?, visible: [String]) -> Bool {
        let order = orderedApps.map(\.id)
        let shown = Set(visible)
        guard order.filter(shown.contains) == visible else { return false }
        let ids = Set(sources)
        let moving = visible.filter(ids.contains)
        var rest = visible.filter { !ids.contains($0) }
        if let destination {
            guard let index = rest.firstIndex(of: destination) else { return false }
            rest.insert(contentsOf: moving, at: index)
        } else {
            rest.append(contentsOf: moving)
        }
        guard rest != visible else { return false }
        var sorted = rest.makeIterator()
        appOrder = order.map { shown.contains($0) ? sorted.next() ?? $0 : $0 }
        return true
    }

    var tabs: [String] {
        let available = ["inbox", "chats"] + pinned.prefix(2).map { "pin:" + $0 } + ["apps"]
        guard let tabOrder else { return available }
        var result = tabOrder.filter(available.contains)
        for key in available where !result.contains(key) {
            result.insert(key, at: result.firstIndex(of: "apps") ?? result.endIndex)
        }
        return result
    }
    func hasUpdate(_ item: GleamItem) -> Bool {
        guard item.isApp, !viewed.contains(item.key) else { return false }
        // A background download can replace the installed copy before the user opens it.
        return installed[item.id].map { $0.key != item.key } == true ||
            viewed.contains { $0.hasPrefix(item.id + ":") }
    }

    var viewed = Set<String>()
    var autoDownload = true

    // Pins in tab order, then the newest downloaded apps in catalog order.
    var preloadItems: [GleamItem] {
        let apps = items.filter(\.isApp)
        let favorites = pinned.compactMap { id in apps.first { $0.id == id } }
        let ordered = favorites + apps.filter { !pinned.contains($0.id) }
        return Array(ordered.compactMap { item in
            guard let copy = installed[item.id], copy.kind == item.kind else { return nil }
            return copy
        }.prefix(5))
    }
}

enum GleamError: LocalizedError {
    case access
    case disconnected
    case pairing
    case invalid
    case http(Int)

    var errorDescription: String? {
        switch self {
        case .access: "Sign in to Cloudflare Access."
        case .pairing: "Pair this iPhone with your server to continue."
        case .disconnected: "Check your connection to Gleam and try again."
        case .invalid: "This download is incomplete or unsupported."
        case .http(let status): "The server returned an error (\(status))."
        }
    }
}
