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

    init(_ store: GleamStore) {
        let chats = store.library.conversations ?? []
        let projects = store.library.projects ?? []
        let projectIDs = Set(projects.map(\.id))
        let byProject = Dictionary(grouping: chats) { chat in
            chat.projectID.flatMap { projectIDs.contains($0) ? $0 : nil } ?? ""
        }
        var sections = projects.map { Group(project: $0, threads: byProject[$0.id] ?? []) }
        if let others = byProject[""] { sections.append(Group(project: nil, threads: others)) }
        self.sections = sections

        unread = Set(chats.filter { store.unread($0) }.map(\.id))
        reviews = Set(chats.filter { $0.mockups?.isEmpty == false }.map(\.id))
        let outbox = store.chatOutbox
        summaries = outbox.summaries
        let pending = outbox.rows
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
        [.unread: unread.count, .reviews: reviews.count,
         .drafts: drafts.count, .unsent: unsent.count]
    }

    func messages(_ filter: ChatFilter) -> [ChatDraft] {
        switch filter {
        case .drafts: drafts
        case .unsent: unsent
        default: []
        }
    }
}
