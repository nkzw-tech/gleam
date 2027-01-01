import Foundation
import Observation
import Network
import CryptoKit

@MainActor @Observable
final class GleamStore {
    // Keep one live writer per database when switching the Apps library.
    // In-flight sends and editor checkpoints must survive the switch.
    static func sessions(primary: GleamServer, others: [GleamServer], reusing old: GleamStore? = nil,
                         storage: URL = .applicationSupportDirectory, observeNetwork: Bool = true) -> GleamStore {
        let sessions = old?.sessions ?? []
        old?.peers = []
        func acquire(_ api: GleamServer, ownsLibrary: Bool) -> GleamStore {
            let previous = sessions.first { $0.api.namespace == api.namespace }
            let store: GleamStore
            if let previous, previous.api.token == api.token, previous.api.messagingKey == api.messagingKey {
                store = previous
            } else {
                previous?.retire()
                store = GleamStore(storage: storage, observeNetwork: observeNetwork, api: api)
            }
            store.ownsLibrary = ownsLibrary
            return store
        }
        let root = acquire(primary, ownsLibrary: true)
        var seen = Set([primary.namespace])
        root.peers = others.filter { seen.insert($0.namespace).inserted }.map { acquire($0, ownsLibrary: false) }
        for session in sessions where !seen.contains(session.api.namespace) { session.retire() }
        return root
    }

    private func retire() {
        for checkpoint in Array(checkpoints.values) { flushPrompt(checkpoint.item) }
        retired = true
        network.cancel()
        for task in draftTasks.values { task.cancel() }
    }

    @ObservationIgnored private var retired = false
    @ObservationIgnored var peers: [GleamStore] = []
    @ObservationIgnored var ownsLibrary = true
    var hasMultipleSessions: Bool { !ownsLibrary || !peers.isEmpty }
    var sessions: [GleamStore] { [self] + peers }

    func forEachSession(_ work: @escaping @MainActor @Sendable (GleamStore) async -> Void) async {
        await withTaskGroup(of: Void.self) { group in
            for session in sessions {
                group.addTask { await work(session) }
            }
        }
    }

    let api: GleamServer
    var workspaceName: String { library.workspaceName ?? api.name }
    let disk: GleamDownloads
    let chatCache: ChatCache
    private let database: Result<GleamDatabase, Error>
    #if os(iOS)
    @ObservationIgnored lazy var chatWidgets = ChatWidgets(disk)
    #endif
    private(set) var uploading = [String: Double]()
    private(set) var usage: ChatUsage?
    private(set) var machineUsage: [String: ChatUsage] = [:]
    private(set) var library: GleamLibrary {
        didSet { cachedHomeIndex = nil }
    }
    private(set) var chatDrafts: [String: ChatDraft] {
        didSet {
            cachedHomeIndex = nil
            cachedOutbox = nil
        }
    }
    @ObservationIgnored private var cachedHomeIndex: ChatHomeIndex?

    // Search, menus and the activity widget share a snapshot. A cache hit
    // must still register both inputs with the current SwiftUI observer.
    var chatHomeIndex: ChatHomeIndex {
        if let cachedHomeIndex {
            access(keyPath: \.library)
            access(keyPath: \.chatDrafts)
            return cachedHomeIndex
        }
        let index = ChatHomeIndex(self)
        cachedHomeIndex = index
        return index
    }

    var readOnly: Bool { library.readOnly == true }
    private(set) var refreshing = false
    private(set) var updatingArchive = Set<String>()
    private(set) var threadError: String?
    private(set) var relayOnline: Bool?
    var routeAvailable: Bool { threadError == nil && relayOnline != false }
    private(set) var loadingThreads = false
    var operationError: String?
    private(set) var connectionError: String?
    private(set) var downloadErrors = [String: String]()
    private(set) var icons = [String: Data]()
    private(set) var readyCovers = Set<String>()
    private(set) var transferring = Set<String>()
    private(set) var sending = Set<String>()
    private(set) var deliveryErrors = [String: String]()
    var storageError: String?

    private var typing = [String: String]()
    @ObservationIgnored private var checkpoints = [String: (item: PromptTarget, deadline: ContinuousClock.Instant, task: Task<Void, Never>)]()
    @ObservationIgnored private var draftTasks = [String: Task<Void, Never>]()
    @ObservationIgnored private var transfers = [String: Task<Bool, Never>]()
    @ObservationIgnored private let network = NWPathMonitor()
    private var catalogEpoch = 0
    private var offline = false
    private var canPrefetch = false

    // Freeze both credentials and the storage namespace for the lifetime of this session.
    init(storage: URL = .applicationSupportDirectory, observeNetwork: Bool = true,
         api: GleamServer = GleamServer(origin: Pairing.server, token: Pairing.token,
                                       messagingKey: Pairing.messagingKey, agent: Pairing.agent)) {
        self.api = api
        let name = SHA256.hash(data: Data(api.namespace.utf8))
            .prefix(16).map { String(format: "%02x", $0) }.joined()
        let root = storage.appending(path: "Gleam/\(name)")
        let disk = GleamDownloads(root: root)
        self.disk = disk
        chatCache = ChatCache(root: root)
        var saved = GleamLibrary()
        do {
            let db = try GleamDatabase(root: root)
            let drafts = try db.chatDrafts()
            database = .success(db)
            saved = db.library
            chatDrafts = drafts
        } catch {
            // Never replace an unreadable store with an empty writable one.
            database = .failure(error)
            chatDrafts = [:]
            storageError = error.localizedDescription
        }
        saved.installed = saved.installed.filter { disk.hasFiles($0.value) }
        library = saved
        for item in saved.items where item.valid && item.artwork != nil {
            icons[item.id] = try? Data(contentsOf: disk.icon(item))
        }
        readyCovers = Set(saved.items.filter {
            $0.valid && FileManager.default.fileExists(atPath: disk.cover($0).path)
        }.map(\.key))

        guard observeNetwork, case .success = database else { return }
        network.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self else { return }
                self.offline = path.status == .unsatisfied
                self.canPrefetch = !path.isExpensive && !path.isConstrained && !self.offline
                if !self.offline {
                    await self.refresh()
                    for thread in (self.library.consumingPrompts ?? [:]).keys { await self.consumePrompt(thread) }
                    for row in self.chatDrafts.values where row.promptDirty == true && row.queued == nil && !row.sent {
                        await self.syncPrompt(row.item)
                    }
                }
            }
        }
        network.start(queue: DispatchQueue(label: "tech.nakazawa.gleam.network"))
    }

    deinit { network.cancel() }

    func orderTabs(_ keys: [String]?) {
        library.tabOrder = keys
        persist()
    }

    @discardableResult func moveApps(_ sources: [String], before destination: String?, visible: [String]) -> Bool {
        guard library.reorderApps(sources, before: destination, visible: visible) else { return false }
        persist()
        return true
    }

    var favorites: [GleamApp] {
        library.pinned.compactMap { pin in library.items.first { $0.id == pin } }
    }

    // A directory refresh can change unread counts while every draft stays
    // the same. Decode draft bodies only when a draft changes.
    @ObservationIgnored private var cachedOutbox: ChatOutbox?
    var chatOutbox: ChatOutbox {
        if let cachedOutbox {
            access(keyPath: \.chatDrafts)
            return cachedOutbox
        }
        let outbox = ChatOutbox(chatDrafts.values)
        cachedOutbox = outbox
        return outbox
    }

    var outbox: [ChatDraft] { chatOutbox.rows }

    func returnToDraft(_ entry: ChatDraft) -> Bool {
        guard var draft = chatDrafts[entry.id], draft.queued != nil, !sending.contains(entry.id),
              entry.submission == draft.submission else { return false }
        draft.queued = nil
        draft.envelope = nil
        draft.queuedRecipient = nil
        draft.submission = nil
        draft.modified = Date()
        deliveryErrors[entry.id] = nil
        return persist(draft)
    }

    func remove(_ entry: ChatDraft) {
        guard var draft = chatDrafts[entry.id], !draft.sent, entry.modified == draft.modified,
              draft.queued == nil || !sending.contains(draft.id) else { return }
        let retiring = stageRetirement(draft)
        draft.queued = nil
        draft.envelope = nil
        draft.recipient = nil
        draft.queuedRecipient = nil
        draft.submission = nil
        draftTasks.removeValue(forKey: entry.id)?.cancel()
        let files = draft.files
        draft.discarded = true
        draft.body = Data()
        draft.modified = Date()
        deliveryErrors[entry.id] = nil
        let delete = draft.entries.isEmpty
        guard commit(delete ? [] : [draft], deleting: delete ? entry.id : nil, libraryChanged: retiring != nil) else { return }
        for file in files { try? FileManager.default.removeItem(at: file.url(in: disk.root)) }
        if let retiring { Task { await consumePrompt(retiring) } }
    }

    func setArchived(_ item: GleamApp, _ archived: Bool) async {
        guard updatingArchive.insert(item.id).inserted else { return }
        defer { updatingArchive.remove(item.id) }
        do {
            _ = try await api.request(item, archived ? "archive" : "restore", method: "POST")
            catalogEpoch += 1
            if archived {
                library.items.removeAll { $0.id == item.id }
                library.archived = [item] + (library.archived ?? []).filter { $0.id != item.id }
                evict(item)
            } else {
                library.archived?.removeAll { $0.id == item.id }
                if !library.items.contains(where: { $0.id == item.id }) {
                    library.items.insert(item, at: 0)
                }
            }
            persist()
            await refresh()
        } catch { operationError = message(error) }
    }

    private func evict(_ item: GleamApp) {
        library.pinned.removeAll { $0 == item.id }
        library.installed[item.id] = nil
        icons[item.id] = nil
        for (key, task) in transfers where key.hasPrefix(item.id + ":") { task.cancel() }
        readyCovers = readyCovers.filter { !$0.hasPrefix(item.id + ":") }
        do { try disk.evict(item) } catch { storageError = error.localizedDescription }
    }

    func loadArchive() async {
        do {
            let epoch = catalogEpoch
            let data = try await api.request(nil, "archive")
            guard epoch == catalogEpoch else { return }
            let items = try JSONDecoder().decode(GleamCatalog.self, from: data).items
            guard items.allSatisfy(\.valid) else { throw GleamError.invalid }
            library.archived = items
            persist()
        } catch { operationError = message(error) }
    }

    private struct Envelope: Codable { let sealed: Data?; var relayOnline: Bool? }

    @ObservationIgnored private var suggestions = [String: String]()

    func suggestedAccent(_ item: GleamApp) -> String? {
        if let cached = suggestions[item.key] { return cached }
        let folder = disk.directory(item)
        var result: String?
        if item.kind == .native {
            if let file = try? FileHandle(forReadingFrom: folder.appending(path: item.file)) {
                defer { try? file.close() }
                if let bytes = try? file.read(upToCount: 64),
                   let first = String(decoding: bytes, as: UTF8.self).split(whereSeparator: \.isNewline).first,
                   first.hasPrefix("// gleam-accent: ") {
                    result = String(first.dropFirst("// gleam-accent: ".count))
                }
            }
        } else {
            struct Presentation: Decodable { let accent: String? }
            if let data = try? Data(contentsOf: folder.appending(path: "gleam.json")) {
                result = try? JSONDecoder().decode(Presentation.self, from: data).accent
            }
        }
        suggestions[item.key] = result ?? ""
        return result
    }

    func setAccent(_ value: String?, for id: String, chat: Bool) {
        if chat {
            if library.chatAccents == nil { library.chatAccents = [:] }
            library.chatAccents?[id] = value
        } else {
            if library.appAccents == nil { library.appAccents = [:] }
            library.appAccents?[id] = value
        }
        persist()
    }

    func appChat(_ item: GleamApp) -> Conversation {
        if let id = library.origins?[item.key] ?? library.appChats?[item.id] {
            if let chat = library.conversations?.first(where: { $0.id == id }) { return chat }
            // An offline relay or a paged directory must not redirect a linked app to a new local thread.
            if ChatMachine.owner(id) != nil {
                return Conversation(id: id, title: item.title, project: "Gleam", updated: item.updatedAt)
            }
        }
        return Conversation(id: "new:app:" + item.id, title: item.title, project: "Gleam", updated: item.updatedAt)
    }

    func originalChat(_ item: PromptTarget) -> Conversation {
        library.conversations?.first(where: { $0.id == item.threadID }) ??
            Conversation(id: item.threadID, title: item.title, project: item.subtitle, updated: item.updatedAt)
    }

    func address(_ item: PromptTarget, to chat: Conversation) {
        guard var draft = chatDrafts[item.key], draft.queued == nil, draft.discarded != true,
              draft.recipient?.id != chat.id else { return }
        draft.recipient = chat
        draft.modified = Date()
        persist(draft)
    }

    private func resolveNewChats(_ directory: ChatDirectory, changes: inout [String: ChatDraft]) {
        guard let created = directory.created, !created.isEmpty else { return }
        for var draft in chatDrafts.values {
            guard let receipt = draft.receipt, let id = created[receipt],
                  let chat = directory.threads.first(where: { $0.id == id }) else { continue }
            let recipient = draft.deliveredRecipient ?? originalChat(draft.item)
            guard recipient.id.hasPrefix("new:") else { continue }
            if (draft.recipient?.id ?? draft.item.threadID) == recipient.id && draft.queued == nil { draft.recipient = chat }
            draft.deliveredRecipient = chat
            if let index = draft.history?.firstIndex(where: { $0.id == receipt }) {
                draft.history?[index].recipient = chat
            }
            changes[draft.id] = draft
        }
    }

    #if os(iOS)
    func clearWatches() {
        library.watches = nil
        persist()
    }

    private func finish(_ chats: [Conversation]) {
        guard !chats.isEmpty else { return }
        persist()
        for chat in chats { InboxAlerts.finished(chat) }
    }

    // Also works with older relays when the turn is visible on this phone.
    func finishVisible(_ chat: Conversation, receipts: Set<String>) {
        guard let pending = library.watches, !pending.isEmpty else { return }
        let matches = receipts.intersection(pending.keys)
        guard !matches.isEmpty else { return }
        for receipt in matches { library.watches?[receipt] = nil }
        finish([chat])
    }
    #endif

    private var directoryRevision: String?

    func waitForThreadChanges() async throws {
        if let revision = directoryRevision, threadError == nil {
            do {
                for _ in 0..<4 {
                    let page = try await api.chat(ChatQuery(thread: "directory", directory: revision))
                    try Task.checkCancellation()
                    guard let next = page.directory else {
                        try await Task.sleep(for: .seconds(8))
                        return
                    }
                    if next != revision {
                        try await Task.sleep(for: .milliseconds(120))
                        return
                    }
                }
                return
            } catch { try Task.checkCancellation() }
        }
        try await Task.sleep(for: .seconds(8))
    }

    private enum ThreadSnapshot {
        case directory(ChatDirectory, Bool?)
        case legacy([Conversation])
    }

    // Live directory updates also arrive during scroll deceleration.
    @concurrent private static func decodeThreads(_ data: Data, key: Data) async throws -> ThreadSnapshot {
        let decoder = JSONDecoder()
        let envelope = try decoder.decode(Envelope.self, from: data)
        guard let sealed = envelope.sealed else { throw GleamError.invalid }
        let bytes = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed),
                                     using: SymmetricKey(data: key), authenticating: Data("gleam-threads-v1".utf8))
        if let directory = try? decoder.decode(ChatDirectory.self, from: bytes) { return .directory(directory, envelope.relayOnline) }
        return .legacy(try decoder.decode([Conversation].self, from: bytes))
    }

    func recordOrigin(appID: String, revision: String, thread: String) {
        if library.origins == nil { library.origins = [:] }
        library.origins?[appID + ":" + revision] = thread
        persist()
    }

    func loadThreads() async {
        guard !loadingThreads else { return }
        guard let key = api.messagingKey else {
            usage = nil
            machineUsage = [:]
            threadError = "Pair this iPhone with your Mac to send messages."
            return
        }
        loadingThreads = true
        defer { loadingThreads = false }
        do {
            let data = try await api.request(nil, "threads")
            let snapshot = try await Self.decodeThreads(data, key: key)
            try Task.checkCancellation()
            switch snapshot {
            case .directory(let directory, let online):
                relayOnline = online
                library.workspaceID = directory.workspaceID ?? library.workspaceID
                library.workspaceName = directory.workspaceName ?? library.workspaceName
                library.workspaceIcon = directory.workspaceIcon ?? library.workspaceIcon
                library.capabilities = directory.protocolVersion == ChatCapabilities.version ? directory.capabilities : nil
                library.models = directory.models
                // Store workspace metadata with the directory, never persist limits.
                library.machines = directory.machines?.map { machine in
                    var entry = machine
                    entry.usage = nil
                    return entry
                }
                library.newChatAgent = directory.newChatAgent
                library.createdChats = directory.created
                library.appChats = directory.apps
                let previousThreads = library.conversations
                // An offline workspace may have no snapshot immediately after a
                // relay restart. Preserve only still-authorized machines.
                let sleeping = Set((directory.machines ?? []).filter { !$0.online }.map(\.id))
                let missing = sleeping.subtracting(directory.projects.compactMap { ChatMachine.owner($0.id) })
                let offlineChats: [Conversation] = missing.isEmpty ? [] : (previousThreads ?? []).filter {
                    missing.contains(ChatMachine.owner($0.id) ?? "")
                }.map { value in
                    var chat = value
                    chat.active = false
                    chat.waiting = false
                    chat.waitingFor = nil
                    return chat
                }
                if library.localRead == nil { library.localRead = [:] }
                for chat in directory.threads where chat.unread == nil && library.localRead?[chat.id] == nil {
                    library.localRead?[chat.id] = previousThreads == nil ? chat.updated : -1
                }
                // The list can still be the one we read before a branch, move or rename.
                // Keep the acknowledged local change until the relay publishes a new snapshot.
                if directory.revision == nil || directory.revision != directoryRevision {
                    library.conversations = directory.threads + offlineChats
                }
                let previous = library.projects ?? []
                library.projects = directory.projects.map { project in
                    guard project.template == nil, let cached = previous.first(where: { $0.id == project.id }) else { return project }
                    var merged = project
                    merged.artwork = cached.artwork
                    merged.tint = cached.tint
                    merged.template = cached.template
                    return merged
                }
                if !missing.isEmpty {
                    library.projects?.append(contentsOf: previous.filter {
                        missing.contains(ChatMachine.owner($0.id) ?? "")
                    })
                }
                // The encrypted directory can predate an acknowledged installation.
                var origins = directory.origins
                for item in library.items where origins[item.key] == nil {
                    origins[item.key] = library.origins?[item.key]
                }
                library.origins = origins
                #if os(iOS)
                let completed = library.completedChats(directory)
                #endif
                guard reconcileDelivery(directory, includeDirectory: true) else { return }
                directoryRevision = directory.revision
                var limits = [String: ChatUsage]()
                for machine in directory.machines ?? [] { limits[machine.id] = machine.usage }
                if machineUsage != limits { machineUsage = limits }
                if usage != directory.usage { usage = directory.usage }
                #if os(iOS)
                for chat in completed { InboxAlerts.finished(chat) }
                #endif
            case .legacy(let conversations):
                relayOnline = nil
                usage = nil
                machineUsage = [:]
                library.machines = nil
                library.capabilities = nil
                library.models = nil
                library.newChatAgent = nil
                library.conversations = conversations
                guard commit([], libraryChanged: true) else { return }
                directoryRevision = nil
            }
            threadError = nil
        } catch {
            guard !Task.isCancelled, (error as? URLError)?.code != .cancelled else { return }
            threadError = "Couldn’t refresh conversations."
        }
    }

    func unread(_ chat: Conversation) -> Bool {
        if let value = chat.unread { return value }
        guard let seen = library.localRead?[chat.id] else { return false }
        return seen < chat.updated
    }

    func setRead(_ chat: Conversation, unread: Bool, revision: String? = nil) async throws {
        guard library.canControl(chat.id) else { return }
        if let version = revision ?? chat.readRevision {
            let page = try await api.chat(ChatQuery(thread: chat.id, action: "mark", revision: version, unread: unread))
            guard page.accepted == true else { throw GleamError.invalid }
            if let i = library.conversations?.firstIndex(where: { $0.id == chat.id }) {
                library.conversations?[i].readRevision = page.readRevision
                library.conversations?[i].unread = page.unread ?? unread
            }
        } else {
            if library.localRead == nil { library.localRead = [:] }
            library.localRead?[chat.id] = unread ? -1 : chat.updated
        }
        persist()
    }

    func updateChat(_ chat: Conversation, action: String, title: String?, turnID: String? = nil) async throws -> Conversation? {
        guard library.canControl(chat.id) else { throw GleamError.invalid }
        let reply = try await api.chat(ChatQuery(thread: chat.id, action: action, title: title, turnId: turnID))
        guard reply.accepted == true else { throw GleamError.invalid }
        if let id = reply.branchID {
            // A directory refresh can win the race with the fork reply. Reuse its metadata.
            var chats = library.conversations ?? []
            var branch = chats.first { $0.id == id } ?? Conversation(
                id: id, title: chat.title, project: chat.project,
                updated: Int64(Date().timeIntervalSince1970), projectID: chat.projectID, unread: false,
                model: chat.model, effort: chat.effort, fast: chat.fast
            )
            if let title = reply.branchTitle { branch.title = title }
            chats.removeAll { $0.id == id }
            chats.insert(branch, at: 0)
            library.conversations = chats
            persist()
            return branch
        }
        if action == "archive" { library.conversations?.removeAll { $0.id == chat.id } }
        if let title, let i = library.conversations?.firstIndex(where: { $0.id == chat.id }) {
            library.conversations?[i].title = title
        }
        persist()
        return nil
    }

    func dismissBlocker(_ chat: Conversation) async throws {
        guard library.canControl(chat.id), let turn = chat.blockerID else { throw GleamError.invalid }
        let page = try await api.chat(ChatQuery(thread: chat.id, action: "dismissBlocker", turnId: turn))
        guard page.accepted == true else { throw GleamError.invalid }
        if let index = library.conversations?.firstIndex(where: { $0.id == chat.id && $0.blockerID == turn }) {
            library.conversations?[index].blocker = nil
            library.conversations?[index].blockerID = nil
            persist()
        }
    }

    func moveChat(_ id: String, to project: ChatProject?) async throws {
        guard !readOnly, let chat = library.conversations?.first(where: { $0.id == id }),
              chat.projectID != project?.id else { return }
        let query = ChatQuery(thread: id, action: "move", projectID: project?.id ?? "gleam:chats")
        guard try await api.chat(query).accepted == true else { throw GleamError.invalid }
        if let index = library.conversations?.firstIndex(where: { $0.id == id }) {
            library.conversations?[index].projectID = project?.id
            library.conversations?[index].project = project?.name ?? ""
            persist()
        }
    }

    func reorderProject(_ id: String, before: String?) async throws {
        guard !readOnly, let projects = library.projects, let index = projects.firstIndex(where: { $0.id == id }),
              id != before, projects.dropFirst(index + 1).first?.id != before else { return }
        let query = ChatQuery(thread: "directory", action: "reorder", projectID: id, before: before)
        guard try await api.chat(query).accepted == true else { throw GleamError.invalid }
        guard var current = library.projects, let from = current.firstIndex(where: { $0.id == id }) else { return }
        let project = current.remove(at: from)
        current.insert(project, at: current.firstIndex(where: { $0.id == before }) ?? current.count)
        library.projects = current
        persist()
    }

    func toggleProject(_ id: String, showMore: Bool = false) {
        var ids = (showMore ? library.expandedProjects : library.foldedProjects) ?? []
        if !ids.insert(id).inserted { ids.remove(id) }
        if showMore { library.expandedProjects = ids } else { library.foldedProjects = ids }
        persist()
    }

    private func persist() {
        commit([], libraryChanged: true)
    }

    // Publish a draft only after its queue, receipt and related library edits commit.
    @discardableResult private func commit(_ drafts: [ChatDraft], deleting id: String? = nil,
                                           libraryChanged: Bool = false) -> Bool {
        do {
            guard !retired else { return false }
            try database.get().commit(library: libraryChanged ? library : nil, drafts: drafts, deleting: id)
            for draft in drafts { chatDrafts[draft.id] = draft }
            if let id { chatDrafts[id] = nil }
            return true
        } catch {
            if libraryChanged, case .success(let db) = database { library = db.library }
            storageError = error.localizedDescription
            return false
        }
    }

    func setWidgetHidden(_ hidden: Bool, id: String) {
        var ids = library.hiddenWidgetIDs ?? []
        if hidden { ids.insert(id) } else { ids.remove(id) }
        library.hiddenWidgetIDs = ids.isEmpty ? nil : ids
        persist()
    }

    func togglePin(_ item: GleamApp) {
        if library.pinned.contains(item.id) {
            library.pinned.removeAll { $0 == item.id }
        } else if library.pinned.count < GleamLibrary.pinLimit {
            library.pinned.append(item.id)
        }
        persist()
    }

    func markUnread(_ item: GleamApp) {
        library.viewed.remove(item.key)
        persist()
    }

    func replacePin(_ old: GleamApp, with item: GleamApp) {
        guard let index = library.pinned.firstIndex(of: old.id) else { return }
        library.tabOrder = library.tabOrder?.filter { $0 != "pin:" + item.id }.map {
            $0 == "pin:" + old.id ? "pin:" + item.id : $0
        }
        library.pinned[index] = item.id
        persist()
    }

    func markViewed(_ item: GleamApp) {
        if library.viewed.insert(item.key).inserted { persist() }
    }

    func setAutoDownload(_ enabled: Bool) {
        library.autoDownload = enabled
        persist()
        if enabled && canPrefetch {
            Task { await downloadAll(automatic: true) }
        }
    }

    func current(_ item: GleamApp) -> Bool {
        library.installed[item.id]?.revision == item.revision
    }

    func refresh(background: Bool = false) async {
        guard !retired, !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        retryFeedback()
        #if os(iOS)
        if library.watches?.isEmpty == false {
            if InboxAlerts.enabled { await loadThreads() } else { clearWatches() }
        }
        #endif
        do {
            let epoch = catalogEpoch
            let catalog = try await api.catalogWithAccess()
            guard (catalog.context?.version ?? 1) == 1,
                  (catalog.context?.agent ?? "primary") == api.agent else { throw GleamError.pairing }
            guard !retired else { return }
            if library.readOnly != catalog.readOnly {
                library.readOnly = catalog.readOnly
                persist()
                if !readOnly { retryFeedback() }
            }
            // Companion sessions sync chat and outbox state only. Apps, widgets
            // and their notification identifiers belong to the selected library.
            if !ownsLibrary {
                connectionError = nil
                return
            }
            let list=catalog.items
            guard epoch == catalogEpoch else { return }
            connectionError = nil
            if list != library.items {
                let prior = Set(library.items.map(\.key))
                for old in library.items where !list.contains(where: { $0.id == old.id }) { evict(old) }
                let appIDs = list.map(\.id)
                let oldIDs = Set(library.items.map(\.id))
                library.pinned.removeAll { !appIDs.contains($0) }
                for app in list where app.pinned == true && !oldIDs.contains(app.id) {
                    if library.pinned.count < GleamLibrary.pinLimit { library.pinned.append(app.id) }
                }
                library.items = list
                for item in list where disk.hasFiles(item) { library.installed[item.id] = item }
                persist()
                #if os(iOS)
                let new = list.filter { !prior.contains($0.key) && !library.viewed.contains($0.key) }
                await InboxAlerts.notify(new)
                #endif
            }
            if background { return }
            await withTaskGroup(of: Void.self) { tasks in
                tasks.addTask { await self.downloadIcons(list) }
                tasks.addTask { await self.downloadCovers(list) }
                if library.autoDownload && canPrefetch {
                    tasks.addTask { await self.downloadAll(automatic: true) }
                }
            }
        } catch {
            if !Task.isCancelled { connectionError = message(error) }
        }
    }

    private func message(_ error: Error) -> String {
        error is URLError ? GleamError.disconnected.localizedDescription : error.localizedDescription
    }

    private func downloadIcons(_ list: [GleamApp]) async {
        func digest(_ data: Data) -> String {
            SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }
        for item in list {
            if Task.isCancelled { return }
            guard let hash = item.artwork else { icons[item.id] = nil; continue }
            if let bytes = icons[item.id], digest(bytes) == hash { continue }
            do {
                let bytes = try await api.request(item, "icon")
                guard bytes.count <= 256 * 1024, digest(bytes) == hash,
                      library.items.contains(where: { $0.key == item.key }) else { continue }
                try disk.save(bytes, to: disk.icon(item))
                icons[item.id] = bytes
            } catch { continue }
        }
    }

    private func downloadCovers(_ list: [GleamApp]) async {
        for item in list where item.cover == true && !readyCovers.contains(item.key) {
            if Task.isCancelled { return }
            do {
                let bytes = try await api.request(item, "cover")
                guard library.items.contains(where: { $0.key == item.key }) else { continue }
                try disk.save(bytes, to: disk.cover(item))
                readyCovers.insert(item.key)
            } catch { continue }
        }
    }

    func downloadAll(automatic: Bool = false) async {
        for item in library.items where !current(item) {
            guard !Task.isCancelled, !offline, !automatic || (canPrefetch && library.autoDownload) else { break }
            _ = await download(item)
        }
    }

    @discardableResult
    func download(_ item: GleamApp) async -> Bool {
        if disk.hasFiles(item) {
            if !current(item), library.items.contains(where: { $0.key == item.key }) {
                library.installed[item.id] = item
                persist()
            }
            return true
        }
        if let task = transfers[item.key] { return await task.value }
        let task = Task {
            do {
                downloadErrors[item.key] = nil
                let body = try await api.request(item, "bundle", timeout: 60)
                try await Task.detached { [disk] in try disk.install(body, for: item) }.value
                guard library.items.contains(where: { $0.id == item.id }) else {
                    try disk.evict(item)
                    return false
                }
                if library.items.contains(where: { $0.key == item.key }) {
                    library.installed[item.id] = item
                    persist()
                }
                return true
            } catch {
                downloadErrors[item.key] = message(error)
                return false
            }
        }
        transfers[item.key] = task
        transferring.insert(item.key)
        defer {
            transfers[item.key] = nil
            transferring.remove(item.key)
        }
        return await task.value
    }

    /// A revision with unsent local edits always wins over the server's last acknowledged draft.
    private func normalize(_ bytes: Data) -> Data? {
        guard bytes.count <= 4 * 1024 * 1024,
              let object = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              object["note"] is String
        else { return nil }
        return try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }

    @discardableResult
    private func persist(_ value: ChatDraft) -> Bool {
        commit([value])
    }

    @ObservationIgnored private var syncingPrompts = Set<String>()

    func localPrompt(_ thread: String) -> ChatDraft? {
        chatDrafts.values.filter {
            !$0.sent && $0.discarded != true && $0.queued == nil &&
            ($0.recipient?.id ?? $0.item.threadID) == thread &&
            (!$0.message.isEmpty || !$0.references.isEmpty || !$0.files.isEmpty || $0.promptDirty == true || $0.promptBase != nil || $0.promptConflict != nil)
        }.max { $0.modified < $1.modified }
    }

    private func stageRetirement(_ row: ChatDraft) -> String? {
        guard !row.promptTokens.isEmpty else { return nil }
        let thread = row.item.threadID
        if library.consumingPrompts == nil { library.consumingPrompts = [:] }
        library.consumingPrompts?[thread] = row.promptTokens
        return thread
    }

    private func consumePrompt(_ thread: String) async {
        guard let tokens = library.consumingPrompts?[thread], !offline, !readOnly else { return }
        let query = ChatQuery(thread: thread, consumeDraft: tokens, action: "promptDraft")
        if (try? await api.chat(query).promptDraft) != nil, library.consumingPrompts?[thread] == tokens {
            library.consumingPrompts?[thread] = nil
            persist()
        }
    }

    // Keep one immutable write across timeouts. Later keystrokes remain dirty until
    // this exact revision is acknowledged, including after a process restart.
    @discardableResult func syncPrompt(_ item: PromptTarget) async -> Bool {
        guard flushPrompt(item) else { return false }
        let thread = item.threadID
        guard ChatMachine.owner(thread) == nil else { return true }
        guard !thread.hasPrefix("new:"),
              !readOnly, !offline, api.messagingKey != nil,
              syncingPrompts.insert(thread).inserted else { return false }
        defer { syncingPrompts.remove(thread) }
        var row = chatDrafts[item.key]
        guard row?.queued == nil, row?.sent != true, row?.discarded != true, row?.recipient == nil else { return false }
        if var value = row, value.promptDirty == true, value.promptWrite == nil {
            guard value.message.utf8.count <= 32768 else { return false }
            value.promptWrite = SyncedPrompt(revision: UUID().uuidString, text: value.message, base: value.promptBase ?? "")
            guard persist(value) else { return false }
            row = value
        }
        if library.consumingPrompts?[thread] != nil {
            await consumePrompt(thread)
            guard library.consumingPrompts?[thread] == nil else { return false }
        }
        let query = ChatQuery(thread: thread, version: row?.promptBase,
                              promptChange: row?.promptWrite, action: "promptDraft")
        guard let page = try? await api.chat(query) else { return false }
        if page.unchanged == true { return true }
        guard let next = page.promptDraft else { return false }
        reconcilePrompt(item, previous: row, next: next)
        return true
    }

    func reconcilePrompt(_ item: PromptTarget, previous: ChatDraft?, next: SyncedPrompt) {
        guard flushPrompt(item) else { return }
        var row = chatDrafts[item.key] ?? ChatDraft(item: item, body: Data())
        guard !row.sent, row.queued == nil, row.discarded != true,
              row.promptBase == previous?.promptBase, row.promptWrite?.revision == previous?.promptWrite?.revision else { return }
        if previous?.promptWrite == nil && row.promptDirty == true {
            if row.promptBase == nil && next.text.isEmpty {
                row.promptBase = next.revision
                _ = persist(row)
            }
            return
        }
        if row.promptWrite == nil && row.promptBase == next.revision { return }
        if next.retired != true && row.promptBase == nil && next.revision.isEmpty {
            if !row.message.isEmpty && row.promptWrite == nil {
                row.promptDirty = true
                _ = persist(row)
            }
            return
        }
        // A desktop send may have cleared the previous revision while the phone
        // was editing offline. Keep unsynced text unless that exact write was sent.
        if let write = row.promptWrite, row.promptDirty == true, next.text.isEmpty,
           next.revision != write.revision, next.retired != true || write.text != row.message {
            row.promptBase = next.revision
            row.promptWrite = nil
            _ = persist(row)
            return
        }
        if let write = row.promptWrite, next.revision == write.revision {
            row.promptDirty = row.message != write.text
        } else {
            let stale = next.retired == true && row.promptWrite?.text == row.message
            if !stale && (row.promptDirty == true || row.promptBase == nil) && !row.message.isEmpty && row.message != next.text {
                row.promptConflict = row.message
            }
            guard let bytes = try? row.promptBody(text: next.text) else { return }
            row.body = bytes
            row.promptDirty = false
        }
        row.promptWrite = nil
        row.promptBase = next.revision
        _ = persist(row)
    }

    func restorePrompt(_ item: PromptTarget) {
        guard flushPrompt(item) else { return }
        guard var row = chatDrafts[item.key], let copy = row.promptConflict else { return }
        let text = [row.message, copy].filter { !$0.isEmpty }.joined(separator: "\n\n")
        guard let body = try? row.promptBody(text: text) else { return }
        row.promptConflict = nil
        row.body = body
        row.modified = Date()
        row.promptDirty = true
        if persist(row) { Task { await syncPrompt(item) } }
    }

    // Only the composer observes keystrokes. Checkpoint after a short pause,
    // or once per second during continuous typing, whichever comes first.
    func promptText(_ item: PromptTarget) -> String {
        typing[item.key] ?? chatDrafts[item.key]?.message ?? ""
    }

    func typePrompt(_ item: PromptTarget, text: String) {
        let key = item.key
        typing[key] = text
        draftTasks.removeValue(forKey: key)?.cancel()
        let deadline = checkpoints[key]?.deadline ?? .now + .seconds(1)
        checkpoints[key]?.task.cancel()
        let next = min(deadline, .now + .milliseconds(220))
        checkpoints[key] = (item, deadline, Task {
            do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
            guard !Task.isCancelled else { return }
            flushPrompt(item)
        })
    }

    @discardableResult func flushPrompt(_ item: PromptTarget) -> Bool {
        let key = item.key
        guard let text = typing[key] else { return true }
        checkpoints.removeValue(forKey: key)?.task.cancel()
        let row = chatDrafts[key]
        guard row?.queued == nil, row?.sent != true, row?.discarded != true else { return false }
        if row?.message != text {
            editMessage(item, text: text)
            guard chatDrafts[key]?.message == text else { return false }
        }
        typing[key] = nil
        return true
    }

    func editMessage(_ item: PromptTarget, text: String) {
        let row = chatDrafts[item.key] ?? ChatDraft(item: item, body: Data())
        if let bytes = try? row.promptBody(text: text) { edit(item, data: bytes) }
    }

    @discardableResult func updateFiles(_ item: PromptTarget, adding files: [PromptFile] = [], removing id: String? = nil) -> Bool {
        guard flushPrompt(item) else { return false }
        var row = chatDrafts[item.key] ?? ChatDraft(item: item, body: Data())
        guard row.queued == nil, !row.sent, row.discarded != true else { return false }
        var next = row.files.filter { $0.id != id }
        for file in files where !next.contains(where: { $0.id == file.id }) { next.append(file) }
        guard next.count <= PromptFile.maxCount, next.reduce(0, { $0 + $1.size }) <= PromptFile.limit else {
            operationError = "Choose up to 8 attachments totaling 100 MB."
            return false
        }
        let content = ChatDraft.Prompt(note: row.message, references: row.references.isEmpty ? nil : row.references,
                                            files: next.isEmpty ? nil : next)
        guard let bytes = try? JSONEncoder().encode(content), let body = normalize(bytes) else { return false }
        let old = row.files
        row.body = body
        row.modified = Date()
        guard persist(row) else { return false }
        for file in old + files where !next.contains(file) { try? FileManager.default.removeItem(at: file.url(in: disk.root)) }
        return true
    }

    func updateReferences(_ item: PromptTarget, adding reference: ChatReference? = nil, removing id: String? = nil) {
        guard flushPrompt(item) else { return }
        var row = chatDrafts[item.key] ?? ChatDraft(item: item, body: Data())
        guard row.queued == nil, !row.sent, row.discarded != true else { return }
        var refs = row.references
        if let reference {
            if let index = refs.firstIndex(where: { $0.id == reference.id }) { refs[index] = reference }
            else { refs.append(reference) }
        } else if let id {
            refs.removeAll { $0.id == id }
        }
        let content = ChatDraft.Prompt(note: row.message, references: refs.isEmpty ? nil : refs, files: row.files.isEmpty ? nil : row.files)
        guard let bytes = try? JSONEncoder().encode(content), let body = normalize(bytes) else {
            storageError = "Unable to save these references."
            return
        }
        row.body = body
        row.modified = Date()
        persist(row)
    }

    private func edit(_ item: PromptTarget, data: Data) {
        guard let body = normalize(data) else {
            storageError = "Unable to save this draft."
            return
        }
        let key = item.key
        guard chatDrafts[key]?.body != body else { return }
        var draft = chatDrafts[key] ?? ChatDraft(item: item, body: body)
        draft.body = body
        draft.modified = Date()
        draft.discarded = false
        draft.promptDirty = true
        guard persist(draft) else { return }
        scheduleSync(item)
    }

    private func scheduleSync(_ item: PromptTarget) {
        let key = item.key
        draftTasks[key]?.cancel()
        draftTasks[key] = Task {
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            draftTasks[key] = nil
            await syncPrompt(item)
        }
    }

    func send(_ item: PromptTarget, from app: GleamApp? = nil, choice: ChatChoice? = nil) -> Bool {
        guard flushPrompt(item) else { return false }
        guard !readOnly else {operationError="Allow control in Connections on your Mac to send messages.";return false}
        guard var draft = chatDrafts[item.key], draft.canSend else { return false }
        let submission = UUID()
        let thread = draft.recipient?.id ?? item.threadID
        if ChatMachine.owner(thread) != nil {
            guard library.canControl(thread) else {
                operationError = "Allow control for this workspace on your Mac."
                return false
            }
            if let app, appChat(app).id != thread {
                operationError = "Reopen the app to check its original chat."
                return false
            }
            guard library.machine(for: thread)?.online == true else {
                operationError = "This workspace is offline. Your draft is saved."
                return false
            }
        }
        guard let key = api.messagingKey else {
            operationError = "Pair this iPhone with your Mac to send messages."
            return false
        }
        do {
            var payload = ["thread": thread, "text": draft.outgoingMessage]
            if !draft.files.isEmpty {
                payload["uploads"] = String(decoding: try JSONEncoder().encode(draft.files.map(\.manifest)), as: UTF8.self)
            }
            // Freeze the selection with the text so retries never use a later choice.
            if thread == item.threadID, let choice {
                payload["model"] = choice.model
                payload["effort"] = choice.effort
                if !choice.model.hasPrefix("claude:") { payload["fast"] = String(choice.fast) }
            }
            if thread == item.threadID, !draft.promptTokens.isEmpty {
                payload["draftTokens"] = draft.promptTokens.joined(separator: ",")
            }
            if let app, thread == item.threadID {
                payload["appRevision"] = app.revision
            }
            let data = try JSONEncoder().encode(payload)
            let domain = "gleam-message-v1"
            let box = try AES.GCM.seal(data, using: SymmetricKey(data: key),
                                       authenticating: Data(domain.utf8))
            guard let combined = box.combined else { throw GleamError.invalid }
            draft.envelope = try JSONEncoder().encode(Envelope(sealed: combined))
        } catch { operationError = error.localizedDescription; return false }
        draft.queued = draft.body
        draft.queuedRecipient = draft.recipient
        draft.submission = submission
        draft.modified = Date()
        let retiring = stageRetirement(draft)
        guard commit([draft], libraryChanged: retiring != nil) else { return false }
        if let retiring { Task { await consumePrompt(retiring) } }
        flush(item.key)
        return true
    }

    // A directory can reach the phone before the corresponding POST returns.
    @ObservationIgnored private var confirmed = [String: ChatDraft.Delivery]()

    @discardableResult
    func reconcileDelivery(_ directory: ChatDirectory, includeDirectory: Bool = false) -> Bool {
        var changes = [String: ChatDraft]()
        if includeDirectory { resolveNewChats(directory, changes: &changes) }
        var receipts = [String: ChatDraft.Delivery]()
        for id in directory.rejected ?? [] { receipts[id] = .rejected }
        for id in directory.started ?? [] { receipts[id] = .started }
        if receipts != confirmed, !receipts.isEmpty {
            for row in chatDrafts.values {
                var latest = changes[row.id] ?? row
                var entries = latest.entries
                var changed = false
                for i in entries.indices {
                    let receipt = entries[i].id
                    guard let next = receipts[receipt] else { continue }
                    let state = entries[i].state.advancing(to: next)
                    guard entries[i].state != state else { continue }
                    entries[i].state = state
                    if latest.receipt == receipt { latest.delivery = state }
                    changed = true
                }
                if changed {
                    latest.history = entries
                    changes[row.id] = latest
                }
            }
        }
        guard commit(Array(changes.values), libraryChanged: includeDirectory) else { return false }
        confirmed = receipts
        return true
    }

    // Only a definitive rejection can be edited. Never clobber a newer draft.
    func restoreRejected(_ entry: ChatDraft, into target: PromptTarget) -> Bool {
        guard flushPrompt(target) else { return false }
        guard let row = chatDrafts[entry.id], row.receipt == entry.receipt, row.delivery == .rejected,
              row.sent, target.key != row.id,
              (row.recipient?.id ?? row.item.threadID) == target.threadID else { return false }
        if let draft = chatDrafts[target.key] {
            guard draft.message.isEmpty, draft.references.isEmpty, draft.files.isEmpty, draft.promptConflict == nil,
                  draft.queued == nil, !draft.sent else { return false }
        }
        guard let receipt = row.receipt else { return false }
        var draft = chatDrafts[target.key] ?? ChatDraft(item: target, body: row.body)
        draft.body = row.body
        draft.modified = Date()
        draft.discarded = false
        draft.promptDirty = true
        var previous = row
        previous.history = row.entries.filter { $0.id != receipt }
        let delete = previous.entries.isEmpty
        guard commit(delete ? [draft] : [draft, previous], deleting: delete ? row.id : nil) else { return false }
        scheduleSync(target)
        return true
    }

    func steer(_ key: String, receipt: String, thread: String, turnId: String?) async {
        guard !readOnly, library.capabilities(for: thread)?.steer != false,
              chatDrafts[key]?.receipt == receipt, chatDrafts[key]?.delivery == .queued else { return }
        do {
            let query = ChatQuery(thread: thread, action: "steer", receipt: receipt, turnId: turnId)
            guard try await api.chat(query).accepted == true else { throw GleamError.invalid }
            updateDelivery(key, receipt: receipt, state: .started)
        } catch {
            if await checkDelivery(key, receipt: receipt) { operationError = message(error) }
        }
    }

    private struct Confirmation: Decodable { let receipt: String }
    private struct Progress: Decodable { let state: ChatDraft.Delivery }

    // Check only visible submissions. Ignore an old receipt if a new edit or
    // submission arrived while we were waiting for Gleam.
    func checkDelivery(_ key: String, receipt: String) async -> Bool {
        guard let draft = chatDrafts[key], let entry = draft.entries.first(where: { $0.id == receipt }),
              !entry.state.terminal else { return false }
        guard !offline,
              let data = try? await api.request(nil, "messages/" + receipt, timeout: 5),
              let progress = try? JSONDecoder().decode(Progress.self, from: data) else { return true }
        // The public host only knows about acceptance. Trust a rejection only
        // from the authenticated Mac directory, including while a chat is open.
        if progress.state != .rejected { updateDelivery(key, receipt: receipt, state: progress.state) }
        if progress.state == .rejected || (progress.state == .received && entry.date.timeIntervalSinceNow < -3) {
            await loadThreads()
        }
        return chatDrafts[key]?.entries.first(where: { $0.id == receipt })?.state.terminal == false
    }

    private func updateDelivery(_ key: String, receipt: String, state: ChatDraft.Delivery) {
        guard var latest = chatDrafts[key],
              let index = latest.entries.firstIndex(where: { $0.id == receipt }) else { return }
        var entries = latest.entries
        let state = entries[index].state.advancing(to: state)
        if entries[index].state != state {
            entries[index].state = state
            latest.history = entries
            if latest.receipt == receipt { latest.delivery = state }
            persist(latest)
        }
    }

    private func retryFeedback() {
        for draft in chatDrafts.values where draft.queued != nil { flush(draft.id) }
    }

    // Preserve the exact submission even when later edits arrive offline. A later draft must
    // never ride along on an earlier Send, and a lost response must retry the original POST.
    func flush(_ key: String) {
        guard !retired, !offline, !sending.contains(key), let draft = chatDrafts[key], draft.queued != nil,
              library.canControl(draft.queuedRecipient?.id ?? draft.recipient?.id ?? draft.item.threadID) else { return }
        sending.insert(key)
        Task {
            defer { sending.remove(key) }
            deliveryErrors[key] = nil
            do {
                if let next = chatDrafts[key], let body = next.queued, let envelope = next.envelope {
                    let files = try JSONDecoder().decode(ChatDraft.Prompt.self, from: body).files ?? []
                    if !files.isEmpty {
                        uploading[key] = 0
                        defer { uploading[key] = nil }
                        try await api.upload(files, root: disk.root) { [weak self] value in
                            if value - (self?.uploading[key] ?? 0) >= 0.02 { self?.uploading[key] = value }
                        }
                        guard chatDrafts[key]?.submission == next.submission else { return }
                    }
                    let response = try await api.request(nil, "messages", method: "POST", body: envelope)
                    guard var latest = chatDrafts[key], latest.submission == next.submission else { return }
                    let result = try JSONDecoder().decode(Confirmation.self, from: response)
                    guard result.receipt.count == 64, result.receipt.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { throw GleamError.invalid }
                    let delivery = confirmed[result.receipt] ?? .received
                    latest.history = latest.entries + [.init(id: result.receipt, body: body, date: Date(), state: delivery,
                                                              recipient: next.queuedRecipient ?? originalChat(next.item))]
                    #if os(iOS)
                    if delivery != .rejected, InboxAlerts.enabled {
                        let thread = next.queuedRecipient?.id ?? next.item.threadID
                        if library.watches == nil { library.watches = [:] }
                        library.watches?[result.receipt] = .init(thread: thread)
                    }
                    #endif
                    latest.deliveredRecipient = next.queuedRecipient
                    latest.queuedRecipient = nil
                    latest.envelope = nil
                    latest.receipt = result.receipt
                    latest.delivery = delivery
                    latest.delivered = body
                    latest.queued = nil
                    latest.submission = nil
                    guard commit([latest], libraryChanged: true) else { return }
                }
            } catch { deliveryErrors[key] = message(error) }
        }
    }
}
