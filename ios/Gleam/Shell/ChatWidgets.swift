import SwiftUI
import WidgetKit

private struct WidgetDocument: Decodable {
    let schema: Int
    let tile: Tile
    let icon: String?
    let accent: String?
    let schedule: [TimedTile]?

    func app(id: String) throws -> WidgetApp {
        let updates = schedule ?? []
        guard schema == 1, tile.valid, tile.route == nil, (icon?.count ?? 0) <= 80,
              updates.count <= 24, updates.isEmpty || tile.controls == nil,
              updates.allSatisfy({ $0.tile.valid && $0.tile.route == nil && $0.tile.controls == nil }),
              zip(updates, updates.dropFirst()).allSatisfy({ $0.at < $1.at }) else { throw GleamError.invalid }
        return WidgetApp(id: id, name: tile.title, icon: icon ?? "square.grid.2x2.fill",
                         accent: accent.flatMap(GleamAccent.init(rawValue:))?.rawValue ?? "purple",
                         revision: "", tiles: ["main": tile], standalone: true, schedule: schedule)
    }
}

struct SavedWidget: Codable, Identifiable, Equatable {
    let thread: String
    let handle: String
    let app: WidgetApp
    var id: String { app.id }
    var scope: String { id + "/main" }
}

// Only display data is published to WidgetKit. The conversation and relay handle
// stay in the paired app's private library alongside the offline chat cache.
@MainActor @Observable final class ChatWidgets {
    private(set) var saved = [SavedWidget]()
    private(set) var available = [String: SavedWidget]()
    private(set) var problems = [String: String]()
    private(set) var pending = [String: [WidgetEdit]]()
    private var loading = Set<String>()
    private var lastCheck = [String: Date]()
    private let file: URL
    private let namespace: String

    init(_ disk: GleamDownloads) {
        namespace = disk.root.lastPathComponent
        file = disk.root.appending(path: "chat-widgets.json")
        if let data = try? Data(contentsOf: file),
           let entries = try? JSONDecoder().decode([SavedWidget].self, from: data) {
            saved = entries
            for item in entries { pending[item.id] = WidgetActions.pending(item.scope) }
        }
    }

    func id(_ handle: String) -> String { namespace + ".widget-" + handle }
    func item(_ id: String) -> SavedWidget? { saved.first { $0.id == id } ?? available[id] }

    private func persist(_ next: [SavedWidget]) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(next).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        saved = next
    }

    func save(_ item: SavedWidget) throws {
        if !saved.contains(where: { $0.id == item.id }) {
            try persist(saved + [item])
        }
    }

    func remove(_ item: SavedWidget) throws {
        guard WidgetActions.pending(item.scope).isEmpty else { throw WidgetIssue.pending }
        try persist(saved.filter { $0.id != item.id })
        available[item.id] = item
    }

    func edit(_ item: SavedWidget, _ change: WidgetEdit, store: GleamStore) async {
        do {
            try save(item)
            try WidgetActions.record(item.scope, edit: change)
            pending[item.id] = WidgetActions.pending(item.scope)
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetCatalog.kind)
            await fetch(item.handle, thread: item.thread, store: store, force: true)
        } catch { problems[item.id] = "Couldn’t save this change." }
    }

    func fetch(_ handle: String, thread: String, store: GleamStore, force: Bool = false) async {
        let key = id(handle)
        guard !loading.contains(key), namespace == store.disk.root.lastPathComponent else { return }
        loading.insert(key)
        defer { loading.remove(key) }
        let scope = key + "/main"
        let edits = WidgetActions.pending(scope)
        pending[key] = edits
        if !force, edits.isEmpty, let last = lastCheck[key], Date().timeIntervalSince(last) < 900 { return }
        do {
            repeat {
                let batch = Array(WidgetActions.pending(scope).prefix(128))
                let page = try await store.api.chat(ChatQuery(thread: thread, action: "widget", preview: handle,
                                                               widgetEdits: batch.isEmpty ? nil : batch))
                try Task.checkCancellation()
                guard let json = page.widget, json.utf8.count <= 65536 else { throw GleamError.invalid }
                let decoder = JSONDecoder()
                decoder.dateDecodingStrategy = .iso8601
                let document = try decoder.decode(WidgetDocument.self, from: Data(json.utf8))
                let item = SavedWidget(thread: thread, handle: handle, app: try document.app(id: key))
                if let i = saved.firstIndex(where: { $0.id == key }), saved[i] != item {
                    var next = saved
                    next[i] = item
                    try persist(next)
                }
                available[key] = item
                WidgetActions.clear(scope, batch.map(\.id))
                pending[key] = WidgetActions.pending(scope)
                if !batch.isEmpty { WidgetCenter.shared.reloadTimelines(ofKind: WidgetCatalog.kind) }
                problems[key] = (page.skipped ?? 0) > 0 ? "Some controls were removed before your changes arrived." : nil
                lastCheck[key] = Date()
                if let first = batch.first, pending[key]?.first?.id == first.id { break }
            } while pending[key]?.isEmpty == false && !Task.isCancelled
        } catch {
            if !Task.isCancelled {
                problems[key] = pending[key]?.isEmpty == false ? "Waiting to sync changes." : "Couldn’t refresh this widget."
            }
        }
    }

    func refresh(_ store: GleamStore) async {
        for widget in saved {
            guard !Task.isCancelled else { return }
            await fetch(widget.handle, thread: widget.thread, store: store)
        }
    }

    enum WidgetIssue: LocalizedError {
        case pending
        var errorDescription: String? { "Sync pending changes before removing this widget." }
    }

    func activity(_ store: GleamStore) -> WidgetApp {
        let chats = store.library.conversations ?? []
        let index = ChatHomeIndex(store)
        let working = chats.filter { $0.active == true && !$0.needsReply }.count
        let waiting = chats.filter { $0.needsReply || $0.blocker != nil }.count
        let reviews = index.reviews.count + index.standalone.count
        let tile = Tile(type: .list, title: "Gleam", value: "\(waiting) waiting",
                        labels: ["Working", "Need input", "To review"],
                        values: [Double(working), Double(waiting), Double(reviews)])
        return WidgetApp(id: id("activity"), name: "Chat activity", icon: "bubble.left.and.bubble.right.fill",
                         accent: "purple", revision: "", tiles: ["main": tile], standalone: true)
    }
}
