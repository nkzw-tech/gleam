import Foundation
import Observation
import Network
import CryptoKit

@MainActor @Observable
final class GleamStore {
    static var server: URL? { Pairing.server }
    static var token: String { Pairing.token }

    private let agent = Pairing.agent
    let api: GleamServer
    let disk: GleamDownloads
    #if os(iOS)
    @ObservationIgnored lazy var chatWidgets = ChatWidgets(disk)
    #endif
    private(set) var library: GleamLibrary
    private(set) var feedback: [String: GleamFeedback]
    private(set) var readOnly = false
    private(set) var refreshing = false
    private(set) var updatingArchive = Set<String>()
    private(set) var threadError: String?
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
    @ObservationIgnored private var checkpoints = [String: (deadline: ContinuousClock.Instant, task: Task<Void, Never>)]()
    @ObservationIgnored private var draftTasks = [String: Task<Void, Never>]()
    @ObservationIgnored private var transfers = [String: Task<Bool, Never>]()
    @ObservationIgnored private let network = NWPathMonitor()
    private var catalogEpoch = 0
    private var offline = false
    private var canPrefetch = false

    init(storage: URL = .applicationSupportDirectory, observeNetwork: Bool = true) {
        let origin = Self.server
        api = GleamServer(origin: origin, token: Self.token)
        let name = SHA256.hash(data: Data(GleamContext.namespace(origin, agent: agent).utf8))
            .prefix(16).map { String(format: "%02x", $0) }.joined()
        let root = storage.appending(path: "Gleam/\(name)")
        let disk = GleamDownloads(root: root)
        self.disk = disk
        var saved = (try? JSONDecoder().decode(
            GleamLibrary.self, from: Data(contentsOf: root.appending(path: "library.json"))
        )) ?? GleamLibrary()
        saved.installed = saved.installed.filter { disk.hasFiles($0.value) }
        library = saved
        feedback = disk.loadFeedback()
        for item in saved.items where item.valid && item.isApp && item.artwork != nil {
            icons[item.id] = try? Data(contentsOf: disk.icon(item))
        }
        readyCovers = Set(saved.items.filter {
            $0.valid && FileManager.default.fileExists(atPath: disk.cover($0).path)
        }.map(\.key))

        guard observeNetwork else { return }
        network.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self else { return }
                self.offline = path.status == .unsatisfied
                self.canPrefetch = !path.isExpensive && !path.isConstrained && !self.offline
                if !self.offline {
                    await self.refresh()
                    for thread in (self.library.consumingPrompts ?? [:]).keys { await self.consumePrompt(thread) }
                    for row in self.feedback.values where row.promptDirty == true && row.queued == nil && !row.sent {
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

    var favorites: [GleamItem] {
        library.pinned.compactMap { pin in library.items.first { $0.id == pin && $0.isApp } }
    }

    var outbox: [GleamFeedback] {
        feedback.values.filter { $0.discarded != true && !$0.sent && ($0.queued != nil || !$0.summary.isEmpty) }
            .sorted { $0.modified > $1.modified }
    }

    var sent: [GleamFeedback] {
        feedback.values.flatMap { draft in draft.entries.map { draft.snapshot($0) } }
            .sorted { $0.modified > $1.modified }
    }

    func returnToDraft(_ entry: GleamFeedback) -> Bool {
        guard var draft = feedback[entry.id], draft.queued != nil, !sending.contains(entry.id),
              entry.submission == draft.submission else { return false }
        draft.queued = nil
        draft.envelope = nil
        draft.queuedRecipient = nil
        draft.submission = nil
        draft.modified = Date()
        deliveryErrors[entry.id] = nil
        return persist(draft)
    }

    func remove(_ entry: GleamFeedback) {
        guard var draft = feedback[entry.id] else { return }
        if entry.sent, let receipt = entry.receipt {
            draft.history = draft.entries.filter { $0.id != receipt }
        } else {
            guard (draft.queued == nil || !sending.contains(draft.id)), entry.modified == draft.modified else { return }
            if draft.item.direct { retirePrompt(draft) }
            draft.queued = nil
            draft.envelope = nil
            draft.recipient = nil
            draft.queuedRecipient = nil
            draft.submission = nil
            draftTasks.removeValue(forKey: entry.id)?.cancel()
            draft.discarded = true
            draft.body = Data()
            draft.dirty = false
            draft.modified = Date()
            deliveryErrors[entry.id] = nil
        }
        if draft.item.direct && draft.entries.isEmpty && (draft.discarded == true || draft.sent) {
            do {
                try FileManager.default.removeItem(at: disk.feedback(entry.item))
                feedback[entry.id] = nil
            } catch { storageError = error.localizedDescription }
        } else {
            persist(draft)
        }
    }

    func setArchived(_ item: GleamItem, _ archived: Bool) async {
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

    private func evict(_ item: GleamItem) {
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

    private struct Envelope: Codable { let sealed: Data? }

    @ObservationIgnored private var suggestions = [String: String]()

    func suggestedAccent(_ item: GleamItem) -> String? {
        if let cached = suggestions[item.key] { return cached }
        let folder = disk.directory(item)
        var result: String?
        if item.kind == "native" {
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

    func appChat(_ item: GleamItem) -> Conversation {
        if let id = library.appChats?[item.id],
           let chat = library.conversations?.first(where: { $0.id == id }) { return chat }
        return Conversation(id: "new:app:" + item.id, title: item.title, project: "Gleam", updated: item.updatedAt)
    }

    func originalChat(_ item: GleamItem) -> Conversation? {
        let id = item.threadID ?? library.origins?[item.key]
        if let chat = library.conversations?.first(where: { $0.id == id }) { return chat }
        guard item.direct, let id else { return nil }
        return Conversation(id: id, title: item.title, project: item.subtitle, updated: item.updatedAt)
    }

    func address(_ item: GleamItem, to chat: Conversation) {
        guard var draft = feedback[item.key], draft.queued == nil, draft.discarded != true else { return }
        let next = item.direct || chat.id != library.origins?[item.key] ? chat : nil
        guard draft.recipient?.id != next?.id else { return }
        draft.recipient = next
        draft.modified = Date()
        persist(draft)
    }

    private func resolveNewChats(_ directory: ChatDirectory) {
        guard let created = directory.created, !created.isEmpty else { return }
        if let last = library.lastChat, let id = created[last] { library.lastChat = id }
        for var draft in feedback.values {
            guard let receipt = draft.receipt, let id = created[receipt],
                  let chat = directory.threads.first(where: { $0.id == id }),
                  let recipient = draft.deliveredRecipient ?? originalChat(draft.item), recipient.id.hasPrefix("new:") else { continue }
            if (draft.recipient?.id ?? draft.item.threadID) == recipient.id && draft.queued == nil { draft.recipient = chat }
            draft.deliveredRecipient = chat
            if let index = draft.history?.firstIndex(where: { $0.id == receipt }) {
                draft.history?[index].recipient = chat
            }
            persist(draft)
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
        case directory(ChatDirectory)
        case legacy([Conversation])
    }

    // Live directory updates also arrive during scroll deceleration.
    @concurrent private static func decodeThreads(_ data: Data, key: Data) async throws -> ThreadSnapshot {
        let decoder = JSONDecoder()
        guard let sealed = try decoder.decode(Envelope.self, from: data).sealed else { throw GleamError.invalid }
        let bytes = try AES.GCM.open(AES.GCM.SealedBox(combined: sealed),
                                     using: SymmetricKey(data: key), authenticating: Data("gleam-threads-v1".utf8))
        if let directory = try? decoder.decode(ChatDirectory.self, from: bytes) { return .directory(directory) }
        return .legacy(try decoder.decode([Conversation].self, from: bytes))
    }

    func loadThreads() async {
        guard !loadingThreads else { return }
        guard let key = Pairing.messagingKey else {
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
            case .directory(let directory):
                library.capabilities = directory.protocolVersion == ChatCapabilities.version ? directory.capabilities : nil
                library.models = directory.models
                library.newChatAgent = directory.newChatAgent
                library.createdChats = directory.created
                library.appChats = directory.apps
                let previousThreads = library.conversations
                if library.localRead == nil { library.localRead = [:] }
                for chat in directory.threads where chat.unread == nil && library.localRead?[chat.id] == nil {
                    library.localRead?[chat.id] = previousThreads == nil ? chat.updated : -1
                }
                // The list can still be the one we read before a branch, move or rename.
                // Keep the acknowledged local change until the relay publishes a new snapshot.
                if directory.revision == nil || directory.revision != directoryRevision {
                    library.conversations = directory.threads
                    directoryRevision = directory.revision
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
                library.origins = directory.origins
                resolveNewChats(directory)
                reconcileDelivery(directory)
                #if os(iOS)
                finish(library.completedChats(directory))
                #endif
            case .legacy(let conversations):
                library.capabilities = nil
                library.models = nil
                library.newChatAgent = nil
                library.conversations = conversations
                directoryRevision = nil
            }
            threadError = nil
            persist()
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

    func resolveReview(_ item: GleamItem, reopen: Bool = false) {
        var resolved = library.resolvedReviews ?? []
        if reopen { resolved.remove(item.key) } else { resolved.insert(item.key) }
        library.resolvedReviews = resolved
        persist()
    }

    func dismissBlocker(_ chat: Conversation) async throws {
        guard let turn = chat.blockerID else { throw GleamError.invalid }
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
        do {
            try disk.save(JSONEncoder().encode(library), to: disk.root.appending(path: "library.json"))
        } catch { storageError = error.localizedDescription }
    }

    func togglePin(_ item: GleamItem) {
        if library.pinned.contains(item.id) {
            library.pinned.removeAll { $0 == item.id }
        } else if library.pinned.count < GleamLibrary.pinLimit && item.isApp {
            library.pinned.append(item.id)
        }
        persist()
    }

    func markUnread(_ item: GleamItem) {
        library.viewed.remove(item.key)
        persist()
    }

    func replacePin(_ old: GleamItem, with item: GleamItem) {
        guard let index = library.pinned.firstIndex(of: old.id) else { return }
        library.tabOrder = library.tabOrder?.filter { $0 != "pin:" + item.id }.map {
            $0 == "pin:" + old.id ? "pin:" + item.id : $0
        }
        library.pinned[index] = item.id
        persist()
    }

    func markViewed(_ item: GleamItem) {
        if library.viewed.insert(item.key).inserted { persist() }
    }

    func setAutoDownload(_ enabled: Bool) {
        library.autoDownload = enabled
        persist()
        if enabled && canPrefetch {
            Task { await downloadAll(automatic: true) }
        }
    }

    func current(_ item: GleamItem) -> Bool {
        library.installed[item.id]?.revision == item.revision
    }

    func refresh(background: Bool = false) async {
        guard !refreshing else { return }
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
                  (catalog.context?.agent ?? "primary") == agent else { throw GleamError.pairing }
            readOnly=catalog.readOnly == true
            let list=catalog.items
            guard epoch == catalogEpoch else { return }
            connectionError = nil
            if list != library.items {
                let prior = Set(library.items.map(\.key))
                for old in library.items where !list.contains(where: { $0.id == old.id }) { evict(old) }
                let appIDs = list.filter(\.isApp).map(\.id)
                let oldIDs = Set(library.items.map(\.id))
                library.pinned.removeAll { !appIDs.contains($0) }
                for app in list where app.pinned == true && app.isApp && !oldIDs.contains(app.id) {
                    if library.pinned.count < GleamLibrary.pinLimit { library.pinned.append(app.id) }
                }
                library.items = list
                for item in list where disk.hasFiles(item) { library.installed[item.id] = item }
                persist()
                #if os(iOS)
                let new = list.filter { !prior.contains($0.key) && !library.viewed.contains($0.key) }
                await InboxAlerts.notify(new, count: library.unreadCount)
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

    private func downloadIcons(_ list: [GleamItem]) async {
        func digest(_ data: Data) -> String {
            SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }
        for item in list where item.isApp {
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

    private func downloadCovers(_ list: [GleamItem]) async {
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
    func download(_ item: GleamItem) async -> Bool {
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
                if item.acceptsFeedback { await loadFeedback(item) }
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
    func loadFeedback(_ item: GleamItem) async {
        let previous = feedback[item.key]
        guard !offline, item.acceptsFeedback, previous?.discarded != true, previous?.dirty != true, previous?.queued == nil else { return }
        guard let bytes = try? await api.request(item, "feedback", timeout: 4), !bytes.isEmpty,
              let body = normalize(bytes, for: item),
              previous?.body != body, feedback[item.key]?.modified == previous?.modified else { return }
        var restored = previous ?? GleamFeedback(item: item, body: body)
        restored.body = body
        persist(restored)
    }

    private func normalize(_ bytes: Data, for item: GleamItem) -> Data? {
        guard bytes.count <= 4 * 1024 * 1024,
              let object = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              (item.kind == "report" || item.direct ? object["note"] is String : object["decisions"] is [Any])
        else { return nil }
        return try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
    }

    @discardableResult
    private func persist(_ value: GleamFeedback) -> Bool {
        do {
            try disk.save(JSONEncoder().encode(value), to: disk.feedback(value.item))
            feedback[value.id] = value
            return true
        } catch {
            storageError = error.localizedDescription
            return false
        }
    }

    @ObservationIgnored private var syncingPrompts = Set<String>()

    func localPrompt(_ thread: String) -> GleamFeedback? {
        feedback.values.filter {
            $0.item.direct && !$0.sent && $0.discarded != true && $0.queued == nil &&
            ($0.recipient?.id ?? $0.item.threadID) == thread &&
            (!$0.message.isEmpty || !$0.references.isEmpty || $0.promptDirty == true || $0.promptBase != nil || $0.promptConflict != nil)
        }.max { $0.modified < $1.modified }
    }

    private func retirePrompt(_ row: GleamFeedback) {
        guard let thread = row.item.threadID, !row.promptTokens.isEmpty else { return }
        if library.consumingPrompts == nil { library.consumingPrompts = [:] }
        library.consumingPrompts?[thread] = row.promptTokens
        persist()
        Task { await consumePrompt(thread) }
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
    @discardableResult func syncPrompt(_ item: GleamItem) async -> Bool {
        guard flushPrompt(item) else { return false }
        guard let thread = item.threadID, item.direct, !thread.hasPrefix("new:"),
              !readOnly, !offline, Pairing.messagingKey != nil,
              syncingPrompts.insert(thread).inserted else { return false }
        defer { syncingPrompts.remove(thread) }
        var row = feedback[item.key]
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

    func reconcilePrompt(_ item: GleamItem, previous: GleamFeedback?, next: SyncedPrompt) {
        guard flushPrompt(item) else { return }
        var row = feedback[item.key] ?? GleamFeedback(item: item, body: Data())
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

    func restorePrompt(_ item: GleamItem) {
        guard flushPrompt(item) else { return }
        guard var row = feedback[item.key], let copy = row.promptConflict else { return }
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
    func promptText(_ item: GleamItem) -> String {
        typing[item.key] ?? feedback[item.key]?.message ?? ""
    }

    func typePrompt(_ item: GleamItem, text: String) {
        guard item.direct else { return }
        let key = item.key
        typing[key] = text
        draftTasks.removeValue(forKey: key)?.cancel()
        let deadline = checkpoints[key]?.deadline ?? .now + .seconds(1)
        checkpoints[key]?.task.cancel()
        let next = min(deadline, .now + .milliseconds(220))
        checkpoints[key] = (deadline, Task {
            do { try await Task.sleep(until: next, clock: .continuous) } catch { return }
            guard !Task.isCancelled else { return }
            flushPrompt(item)
        })
    }

    @discardableResult func flushPrompt(_ item: GleamItem) -> Bool {
        let key = item.key
        guard let text = typing[key] else { return true }
        checkpoints.removeValue(forKey: key)?.task.cancel()
        let row = feedback[key]
        guard row?.queued == nil, row?.sent != true, row?.discarded != true else { return false }
        if row?.message != text {
            editMessage(item, text: text)
            guard feedback[key]?.message == text else { return false }
        }
        typing[key] = nil
        return true
    }

    func editMessage(_ item: GleamItem, text: String) {
        if item.kind == "mockup" {
            let source = feedback[item.key]?.body ?? Data()
            let value = (try? JSONSerialization.jsonObject(with: source)) as? [String: Any]
            guard var review = value, review["decisions"] != nil else { return }
            review["agentMessage"] = text
            if let data = try? JSONSerialization.data(withJSONObject: review) {
                edit(item, data: data, preserveMessage: false)
            }
        } else {
            let row = feedback[item.key] ?? GleamFeedback(item: item, body: Data())
            if let bytes = try? row.promptBody(text: text) { edit(item, data: bytes) }
        }
    }

    func updateReferences(_ item: GleamItem, adding reference: ChatReference? = nil, removing id: String? = nil) {
        guard flushPrompt(item) else { return }
        guard item.direct else { return }
        var row = feedback[item.key] ?? GleamFeedback(item: item, body: Data())
        guard row.queued == nil, !row.sent, row.discarded != true else { return }
        var refs = row.references
        if let reference {
            if let index = refs.firstIndex(where: { $0.id == reference.id }) { refs[index] = reference }
            else { refs.append(reference) }
        } else if let id {
            refs.removeAll { $0.id == id }
        }
        let content = GleamFeedback.Report(note: row.message, references: refs.isEmpty ? nil : refs)
        guard let bytes = try? JSONEncoder().encode(content), let body = normalize(bytes, for: item) else {
            storageError = "Unable to save these references."
            return
        }
        row.body = body
        row.modified = Date()
        persist(row)
    }

    func edit(_ item: GleamItem, data: Data, preserveMessage: Bool = true) {
        var input = data
        if item.kind == "mockup", preserveMessage, let existing = feedback[item.key],
           var review = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            if !existing.message.isEmpty { review["agentMessage"] = existing.message }
            else { review.removeValue(forKey: "agentMessage") }
            input = (try? JSONSerialization.data(withJSONObject: review)) ?? data
        }
        guard item.acceptsFeedback || item.direct, let body = normalize(input, for: item) else {
            storageError = "Unable to save this feedback."
            return
        }
        let key = item.key
        guard feedback[key]?.body != body else { return }
        var draft = feedback[key] ?? GleamFeedback(item: item, body: body)
        draft.body = body
        draft.modified = Date()
        draft.discarded = false
        if item.direct { draft.promptDirty = true }
        draft.dirty = !item.direct
        guard persist(draft) else { return }
        if item.direct {
            draftTasks[key]?.cancel()
            draftTasks[key] = Task {
                do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
                draftTasks[key] = nil
                await syncPrompt(item)
            }
            return
        }
        draftTasks[key]?.cancel()
        draftTasks[key] = Task {
            do { try await Task.sleep(for: .milliseconds(550)) } catch { return }
            draftTasks[key] = nil
            flush(key)
        }
    }

    func send(_ item: GleamItem, from app: GleamItem? = nil, choice: ChatChoice? = nil) -> Bool {
        guard flushPrompt(item) else { return false }
        guard !readOnly else {operationError="Allow control in Connections on your Mac to send messages.";return false}
        guard var draft = feedback[item.key], draft.canSend else { return false }
        let submission = UUID()
        if let thread = draft.recipient?.id ?? item.threadID ?? library.origins?[item.key] {
            guard let key = Pairing.messagingKey else {
                operationError = "Pair this iPhone with your Mac to send messages."
                return false
            }
            do {
                var payload: [String: String] = item.direct
                    ? ["thread": thread, "text": draft.outgoingMessage]
                    : ["thread": thread, "id": item.id, "revision": item.revision, "submission": submission.uuidString]
                // Freeze the selection with the text so retries never use a later choice.
                if item.direct, thread == item.threadID, let choice {
                    payload["model"] = choice.model
                    payload["effort"] = choice.effort
                    if !choice.model.hasPrefix("claude:") { payload["fast"] = String(choice.fast) }
                }
                if item.direct, thread == item.threadID, !draft.promptTokens.isEmpty {
                    payload["draftTokens"] = draft.promptTokens.joined(separator: ",")
                }
                if let app, app.isApp, item.direct {
                    payload["appRevision"] = app.revision
                }
                let data = try JSONEncoder().encode(payload)
                let domain = item.direct ? "gleam-message-v1" : "gleam-route-v1"
                let box = try AES.GCM.seal(data, using: SymmetricKey(data: key),
                                           authenticating: Data(domain.utf8))
                guard let combined = box.combined else { throw GleamError.invalid }
                draft.envelope = item.direct ? try JSONEncoder().encode(Envelope(sealed: combined)) : combined
            } catch { operationError = error.localizedDescription; return false }
        }
        draft.queued = draft.body
        draft.queuedRecipient = draft.recipient
        draft.submission = submission
        draft.modified = Date()
        guard persist(draft) else { return false }
        if item.direct { retirePrompt(draft) }
        if item.direct, let id = draft.recipient?.id ?? item.threadID, !id.hasPrefix("new:") {
            library.lastChat = id
            persist()
        }
        flush(item.key)
        return true
    }

    // A directory can reach the phone before the corresponding POST returns.
    @ObservationIgnored private var confirmed = [String: GleamFeedback.Delivery]()

    func reconcileDelivery(_ directory: ChatDirectory) {
        var receipts = [String: GleamFeedback.Delivery]()
        for id in directory.rejected ?? [] { receipts[id] = .rejected }
        for id in directory.started ?? [] { receipts[id] = .started }
        guard receipts != confirmed else { return }
        confirmed = receipts
        guard !confirmed.isEmpty else { return }
        for row in feedback.values {
            for entry in row.entries {
                if let state = confirmed[entry.id] {
                    updateDelivery(row.id, receipt: entry.id, state: state)
                }
            }
        }
    }

    // Only a definitive rejection can be edited. Never clobber a newer draft.
    func restoreRejected(_ entry: GleamFeedback, into target: GleamItem) -> Bool {
        guard flushPrompt(target) else { return false }
        guard let row = feedback[entry.id], row.receipt == entry.receipt, row.delivery == .rejected,
              row.sent, row.item.direct, target.direct, target.key != row.id,
              (row.recipient?.id ?? row.item.threadID) == target.threadID else { return false }
        if let draft = feedback[target.key] {
            guard draft.message.isEmpty, draft.references.isEmpty, draft.promptConflict == nil,
                  draft.queued == nil, !draft.sent else { return false }
        }
        edit(target, data: row.body)
        guard feedback[target.key]?.body == row.body else { return false }
        remove(row)
        return true
    }

    func steer(_ key: String, receipt: String, thread: String, turnId: String?) async {
        guard !readOnly, library.capabilities(for: thread)?.steer != false,
              feedback[key]?.receipt == receipt, feedback[key]?.delivery == .queued else { return }
        do {
            let query = ChatQuery(thread: thread, action: "steer", receipt: receipt, turnId: turnId)
            guard try await api.chat(query).accepted == true else { throw GleamError.invalid }
            updateDelivery(key, receipt: receipt, state: .started)
        } catch {
            if await checkDelivery(key, receipt: receipt) { operationError = message(error) }
        }
    }

    private struct Confirmation: Decodable { let receipt: String }
    private struct Progress: Decodable { let state: GleamFeedback.Delivery }

    // Check only visible submissions. Ignore an old receipt if a new edit or
    // submission arrived while we were waiting for Gleam.
    func checkDelivery(_ key: String, receipt: String) async -> Bool {
        guard let draft = feedback[key], let entry = draft.entries.first(where: { $0.id == receipt }),
              !entry.state.terminal else { return false }
        let path = draft.item.direct ? "messages/" : "delivery/"
        guard !offline,
              let data = try? await api.request(draft.item.direct ? nil : draft.item, path + receipt, timeout: 5),
              let progress = try? JSONDecoder().decode(Progress.self, from: data) else { return true }
        // The public host only knows about acceptance. Trust a rejection only
        // from the authenticated Mac directory, including while a chat is open.
        if progress.state != .rejected { updateDelivery(key, receipt: receipt, state: progress.state) }
        if progress.state == .rejected || (progress.state == .received && entry.date.timeIntervalSinceNow < -3) {
            await loadThreads()
        }
        return feedback[key]?.entries.first(where: { $0.id == receipt })?.state.terminal == false
    }

    private func updateDelivery(_ key: String, receipt: String, state: GleamFeedback.Delivery) {
        guard var latest = feedback[key],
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
        for draft in feedback.values where draft.dirty || draft.queued != nil { flush(draft.id) }
    }

    // Preserve the exact submission even when later edits arrive offline. A later draft must
    // never ride along on an earlier Send, and a lost response must retry the original POST.
    func flush(_ key: String) {
        guard !offline, !sending.contains(key),
              let state = feedback[key], state.dirty || state.queued != nil else { return }
        sending.insert(key)
        Task {
            defer { sending.remove(key) }
            deliveryErrors[key] = nil
            do {
                while let next = feedback[key], next.queued != nil || next.dirty {
                    let body = next.queued ?? next.body
                    let response = try await api.request(
                        next.item.direct ? nil : next.item, next.item.direct ? "messages" : "feedback",
                        method: next.queued == nil ? "PUT" : "POST",
                        body: next.item.direct ? next.envelope : body, submission: next.submission,
                        target: next.item.direct ? nil : next.envelope
                    )
                    guard var latest = feedback[key] else { return }
                    if next.queued != nil {
                        let result = try JSONDecoder().decode(Confirmation.self, from: response)
                        guard result.receipt.count == 64, result.receipt.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { throw GleamError.invalid }
                        let delivery = confirmed[result.receipt] ?? .received
                        latest.history = latest.entries + [.init(id: result.receipt, body: body, date: Date(), state: delivery,
                                                                  recipient: next.queuedRecipient ?? originalChat(next.item))]
                        if next.item.direct && (next.queuedRecipient?.id ?? next.item.threadID)?.hasPrefix("new:") == true {
                            library.lastChat = result.receipt
                            persist()
                        }
                        #if os(iOS)
                        if next.item.direct, delivery != .rejected, InboxAlerts.enabled,
                           let thread = next.queuedRecipient?.id ?? next.item.threadID {
                            if library.watches == nil { library.watches = [:] }
                            library.watches?[result.receipt] = .init(thread: thread)
                            persist()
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
                    }
                    latest.dirty = !latest.item.direct && latest.discarded != true && latest.body != body
                    guard persist(latest) else { return }
                }
            } catch { deliveryErrors[key] = message(error) }
        }
    }
}
