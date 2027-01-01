import Foundation

enum ChatFilter: String, CaseIterable {
    case all = "All chats"
    case unread = "Unread"
    case reviews = "Reviews"
    case drafts = "Drafts"
    case unsent = "Unsent"

    var prompt: String {
        switch self {
        case .all: "Search chats"
        case .unread: "Search unread"
        case .reviews: "Search reviews"
        case .drafts: "Search drafts"
        case .unsent: "Search unsent"
        }
    }

    var empty: String {
        switch self {
        case .all: "No chats"
        case .unread: "You’re all caught up"
        case .reviews: "No open reviews"
        case .drafts: "No drafts"
        case .unsent: "All messages sent"
        }
    }
}

struct ChatOutbox {
    let rows: [ChatDraft]
    let summaries: [String: String]

    init(_ chatDrafts: some Sequence<ChatDraft>) {
        var rows = [ChatDraft]()
        var summaries = [String: String]()
        for row in chatDrafts where row.discarded != true && !row.sent {
            let summary = row.summary
            guard row.queued != nil || !summary.isEmpty else { continue }
            rows.append(row)
            summaries[row.id] = summary
        }
        self.rows = rows.sorted { $0.modified > $1.modified }
        self.summaries = summaries
    }
}

// Counts describe the rows in each filter. Reading a thread never resolves a review.
@MainActor final class ChatHomeIndex {
    struct Group: Identifiable {
        let project: ChatProject?
        let threads: [Conversation]
        var id: String { project?.id ?? "ungrouped" }
    }

    private let sections: [Group]
    private let summaries: [String: String]
    let unread: Set<String>
    let reviews: Set<String>
    let drafts: [ChatDraft]
    let unsent: [ChatDraft]
    let draftThreads: Set<String>
    let unsentThreads: Set<String>
    // If forwarding is paused or removed, its drafts still belong in the outbox.
    let draftRoutes: Set<String>

    init(_ store: GleamStore) {
        let chats = store.library.conversations ?? []
        let projects = store.library.projects ?? []
        let projectIDs = Set(projects.map(\.id))
        let links = projects.reduce(into: [String: String]()) { links, project in
            if let local = project.linkedTo, projectIDs.contains(local) { links[project.id] = local }
        }
        let byProject = Dictionary(grouping: chats) { chat in
            chat.projectID.flatMap { projectIDs.contains($0) ? (links[$0] ?? $0) : nil } ?? ""
        }
        var sections = projects.filter { links[$0.id] == nil }.map { Group(project: $0, threads: byProject[$0.id] ?? []) }
        if let others = byProject[""] { sections.append(Group(project: nil, threads: others)) }
        self.sections = sections

        unread = Set(chats.filter { store.unread($0) }.map(\.id))
        reviews = Set(chats.filter { $0.mockups?.isEmpty == false }.map(\.id))
        let outbox = store.chatOutbox
        summaries = outbox.summaries
        let pending = outbox.rows
        draftRoutes = Set(pending.map { row in
            ChatMachine.owner(row.queuedRecipient?.id ?? row.recipient?.id ?? row.item.threadID) ?? "local"
        })
        drafts = pending.filter { $0.queued == nil }
        unsent = pending.filter { $0.queued != nil }
        draftThreads = Set(drafts.compactMap { $0.recipient?.id ?? $0.item.threadID })
        unsentThreads = Set(unsent.compactMap { $0.queuedRecipient?.id ?? $0.recipient?.id ?? $0.item.threadID })
    }

    func groups(_ filter: ChatFilter, query: String) -> [Group] {
        guard filter != .drafts && filter != .unsent else { return [] }
        if filter == .all && query.isEmpty { return sections }
        return sections.compactMap { section in
            let matches = section.threads.filter { chat in
                if filter == .unread && !unread.contains(chat.id) { return false }
                if filter == .reviews && !reviews.contains(chat.id) { return false }
                if query.isEmpty || chat.title.localizedStandardContains(query)
                    || chat.project.localizedStandardContains(query) { return true }
                return filter == .reviews && chat.mockups?.contains { $0.label.localizedStandardContains(query) } == true
            }
            guard !matches.isEmpty || (filter == .all && section.project?.name.localizedStandardContains(query) == true)
            else { return nil }
            return Group(project: section.project, threads: matches)
        }
    }

    func summary(_ row: ChatDraft) -> String {
        summaries[row.id] ?? row.summary
    }

    var counts: [ChatFilter: Int] {
        [.all: sections.reduce(0) { $0 + $1.threads.count }, .unread: unread.count, .reviews: reviews.count,
         .drafts: drafts.count, .unsent: unsent.count]
    }

    func counts(routes: Set<String>, draftRoutes: Set<String>) -> [ChatFilter: Int] {
        func visible(_ id: String) -> Bool { routes.contains(ChatMachine.owner(id) ?? "local") }
        func included(_ row: ChatDraft) -> Bool {
            let target = row.queuedRecipient?.id ?? row.recipient?.id ?? row.item.threadID
            return draftRoutes.contains(ChatMachine.owner(target) ?? "local")
        }
        let total = sections.reduce(0) { $0 + $1.threads.count { visible($0.id) } }
        return [.all: total, .unread: unread.count(where: visible), .reviews: reviews.count(where: visible),
                .drafts: drafts.count(where: included), .unsent: unsent.count(where: included)]
    }

    func messages(_ filter: ChatFilter) -> [ChatDraft] {
        switch filter {
        case .drafts: drafts
        case .unsent: unsent
        default: []
        }
    }
}

@MainActor struct ChatWorkspace: @MainActor Identifiable {
    let store: GleamStore
    let machine: ChatMachine?
    var id: String {
        // Older relays have no shared identity. Keep their routes independent.
        let identity = machine == nil ? store.library.workspaceID : machine?.workspaceID
        if let identity, let uuid = UUID(uuidString: identity) { return "workspace:" + uuid.uuidString }
        return store.api.namespace + "/" + route
    }
    var available: Bool { store.routeAvailable && machine?.online != false }
    var readOnly: Bool { store.readOnly || machine?.readOnly == true }
    var route: String { machine?.id ?? "local" }
    var name: String { machine?.name ?? store.workspaceName }
    var iconAsset: String {
        if let machine { return machine.iconAsset }
        let fallback = name.localizedStandardContains("mini") ? "mini" : "laptop"
        return ChatMachine.iconAsset(for: store.library.workspaceIcon ?? fallback)
    }
    var usage: ChatUsage? {
        if let machine { return store.machineUsage[machine.id] }
        return store.usage
    }

    static func routes(_ root: GleamStore) -> [ChatWorkspace] {
        root.sessions.flatMap { session in
            [ChatWorkspace(store: session, machine: nil)] +
                (session.library.machines ?? []).map { ChatWorkspace(store: session, machine: $0) }
        }
    }

    // Elect at navigation boundaries. Never redirect an active editor, approval or queued message.
    static func all(_ root: GleamStore) -> [ChatWorkspace] {
        preferred(routes(root))
    }

    static func preferred(_ routes: [ChatWorkspace]) -> [ChatWorkspace] {
        guard routes.count > 1 else { return routes }
        let grouped = Dictionary(grouping: routes, by: \.id)
        var seen = Set<String>()
        return routes.compactMap { route in
            guard seen.insert(route.id).inserted, let candidates = grouped[route.id] else { return nil }
            let direct = candidates.first { $0.machine == nil }
            if let direct, direct.available { return direct }
            return candidates.first { $0.available && (direct?.readOnly != true || $0.readOnly) } ?? direct ?? route
        }
    }
}
