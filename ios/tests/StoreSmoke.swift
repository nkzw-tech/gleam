import Foundation

enum Pairing {
    static var agent = "primary"
    static var messagingKey: Data?
    static let server = URL(string: CommandLine.arguments[1])
    static let token = ProcessInfo.processInfo.environment["GLEAM_TOKEN"]!
}

@main @MainActor
private enum StoreSmoke {
    static func awaitDelivery(_ app: GleamStore, _ report: GleamItem) async throws {
        for _ in 0..<200 {
            if !app.sending.contains(report.key) { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        fatalError("Submission timed out")
    }

    static func prompts(_ storage: URL) async throws {
        Pairing.messagingKey = Data(repeating: 7, count: 32)
        defer { Pairing.messagingKey = nil }
        let thread = CommandLine.arguments[3]
        let chat = Conversation(id: thread, title: "Draft", project: "Test", updated: 0)
        let item = chat.draft
        let store = GleamStore(storage: storage, observeNetwork: false)
        let remote = SyncedPrompt(revision: UUID().uuidString, text: "**From desktop**", base: "")
        _ = try await store.api.chat(ChatQuery(thread: thread, promptChange: remote, action: "promptDraft"))
        await store.syncPrompt(item)
        precondition(store.feedback[item.key]?.message == remote.text)
        store.editMessage(item, text: "Continue on phone")
        await store.syncPrompt(item)
        let page = try await store.api.chat(ChatQuery(thread: thread, action: "promptDraft"))
        precondition(page.promptDraft?.text == "Continue on phone")
        let sent = page.promptDraft!.revision
        _ = try await store.api.chat(ChatQuery(thread: thread, consumeDraft: [sent], action: "promptDraft"))
        let reopened = GleamStore(storage: storage, observeNetwork: false)
        await reopened.syncPrompt(item)
        precondition(reopened.feedback[item.key]?.message == "")
        let base = reopened.feedback[item.key]!.promptBase!
        reopened.editMessage(item, text: "Offline")
        let concurrent = SyncedPrompt(revision: UUID().uuidString, text: "Newer", base: base)
        _ = try await store.api.chat(ChatQuery(thread: thread, promptChange: concurrent, action: "promptDraft"))
        await reopened.syncPrompt(item)
        precondition(reopened.feedback[item.key]?.promptConflict == "Offline")
        precondition(reopened.feedback[item.key]?.message == "Newer")
        reopened.restorePrompt(item)
        precondition(reopened.feedback[item.key]?.message == "Newer\n\nOffline")

        let model = ChatModel(id: "claude:opus", name: "Claude Opus", efforts: ["medium", "high"],
                              defaultEffort: "medium", isDefault: true)
        var library = GleamLibrary()
        library.models = [model]
        precondition(library.models(for: chat).isEmpty)
        precondition(library.models(for: .withoutProject) == [model])
        library.newChatAgent = "codex"
        precondition(library.models(for: .withoutProject).isEmpty)
        precondition(model.choice("unsupported").effort == "medium")
        let message = Conversation.withoutProject.draft
        reopened.editMessage(message, text: "Compare the routes")
        precondition(reopened.send(message, choice: model.choice("high")))
        try await awaitDelivery(reopened, message)
        precondition(reopened.feedback[message.key]?.receipt != nil)
    }

    static func main() async throws {
        let storage = URL(filePath: CommandLine.arguments[2])
        try await prompts(storage.appending(path: "prompt-test"))
        let app = GleamStore(storage: storage, observeNetwork: false)
        await app.refresh()
        precondition(app.library.items.count == 2)
        precondition(app.favorites.map(\.id) == ["checklist"])
        let report = app.library.items.first { $0.kind == "report" }!
        await app.downloadAll()
        precondition(app.library.items.allSatisfy(app.current))
        precondition(app.disk.hasFiles(report))
        Pairing.agent = "second"
        let separate = GleamStore(storage: storage, observeNetwork: false)
        precondition(separate.library.items.isEmpty && separate.outbox.isEmpty)
        precondition(!separate.disk.hasFiles(report))
        await separate.refresh()
        precondition(separate.library.items.isEmpty && separate.connectionError != nil)
        Pairing.agent = "primary"
        app.markViewed(report)
        app.togglePin(app.favorites[0])

        var shelf = app.library
        shelf.watches = ["phone": .init(thread: "new:app:happo")]
        var chat = Conversation(id: "happo", title: "Happo", project: "", updated: 1, active: false)
        var directory = ChatDirectory(threads: [chat], projects: [], origins: [:], created: ["phone": chat.id])
        precondition(shelf.completedChats(directory).isEmpty)
        chat.active = true
        directory = ChatDirectory(started: ["phone"], threads: [chat], projects: [], origins: [:], created: ["phone": chat.id])
        precondition(shelf.completedChats(directory).isEmpty)
        chat.active = false
        directory = ChatDirectory(started: ["phone"], threads: [chat], projects: [], origins: [:], created: ["phone": chat.id])
        precondition(shelf.completedChats(directory) == [chat])
        precondition(shelf.completedChats(directory).isEmpty)

        let copies = (1...7).map { index in
            GleamItem(id: "app-\(index)", title: "Test", subtitle: "", kind: "web",
                      revision: "installed", icon: "square", updatedAt: 0, pinned: false, cover: false)
        }
        let previous = copies[0]
        let update = GleamItem(id: previous.id, title: previous.title, subtitle: "", kind: "web",
                               revision: "new", icon: "square", updatedAt: 1, pinned: false, cover: false)
        precondition(!shelf.hasUpdate(previous))
        shelf.installed[previous.id] = previous
        precondition(shelf.hasUpdate(update))
        shelf.viewed.insert(previous.key)
        shelf.installed[previous.id] = update
        precondition(shelf.hasUpdate(update))
        shelf.viewed.insert(update.key)
        precondition(!shelf.hasUpdate(update))
        shelf.installed[previous.id] = nil
        shelf.items = [report] + copies
        for item in copies.dropFirst() { shelf.installed[item.id] = item }
        shelf.pinned = ["app-7", "app-4"]
        precondition(shelf.preloadItems.map(\.id) == ["app-7", "app-4", "app-2", "app-3", "app-5"])
        precondition(shelf.preloadItems.allSatisfy(\.isApp))
        precondition(shelf.tabs == ["inbox", "chats", "pin:app-7", "pin:app-4", "apps"])
        shelf.tabOrder = ["chats", "pin:missing", "inbox", "apps"]
        precondition(shelf.tabs == ["chats", "inbox", "pin:app-7", "pin:app-4", "apps"])
        shelf.appOrder = ["app-4", "missing", "app-2"]
        precondition(shelf.orderedApps.map(\.id) == ["app-4", "app-2", "app-1", "app-3", "app-5", "app-6", "app-7"])
        let filtered = ["app-4", "app-1", "app-5"]
        precondition(shelf.reorderApps(["app-4"], before: nil, visible: filtered))
        precondition(shelf.orderedApps.map(\.id) == ["app-1", "app-2", "app-5", "app-3", "app-4", "app-6", "app-7"])
        precondition(!shelf.reorderApps(["app-4"], before: "app-1", visible: filtered))
        precondition(shelf.reorderApps(["app-4"], before: "app-1", visible: ["app-1", "app-5", "app-4"]))
        app.orderTabs(["chats", "inbox", "apps"])
        precondition(GleamStore(storage: storage, observeNetwork: false).library.tabs == ["chats", "inbox", "apps"])
        app.orderTabs(nil)

        let invalid = Data(#"{"files":{"index.html":"dGVzdA==","../../outside":"YQ=="}}"#.utf8)
        do {
            try app.disk.install(invalid, for: report)
            fatalError("Invalid file path accepted")
        } catch GleamError.invalid {}

        func note(_ text: String) -> Data { Data("{\"note\":\"\(text)\"}".utf8) }
        app.edit(report, data: note("A"))
        precondition(app.send(report))
        // The fixture commits the first POST and returns 503 before acknowledging it.
        try await awaitDelivery(app, report)
        precondition(app.feedback[report.key]?.queued == note("A"))
        precondition(app.deliveryErrors[report.key] != nil)

        // Test editing a queued message on a separate copy of the phone store,
        // leaving the original submission available for its idempotent retry.
        let isolated = storage.appending(path: "isolated")
        let scratch = GleamStore(storage: isolated, observeNetwork: false)
        try scratch.disk.save(JSONEncoder().encode(app.feedback[report.key]!), to: scratch.disk.feedback(report))
        let offline = GleamStore(storage: isolated, observeNetwork: false)
        let pending = offline.outbox[0]
        precondition(offline.returnToDraft(pending))
        precondition(!offline.returnToDraft(pending))
        offline.editMessage(report, text: "Revised")
        precondition(offline.outbox[0].canSend && offline.outbox[0].message == "Revised")
        offline.remove(offline.outbox[0])
        let recipient = Conversation(id: UUID().uuidString, title: "Example", project: "Project", updated: 0).draft
        offline.editMessage(recipient, text: "Local only")
        let alternate = Conversation(id: UUID().uuidString, title: "Other", project: "Trips", updated: 0)
        offline.address(recipient, to: alternate)
        let restoredDraft = GleamStore(storage: isolated, observeNetwork: false)
        precondition(restoredDraft.outbox[0].recipient == alternate)
        precondition(restoredDraft.outbox[0].item.key == recipient.key)
        precondition(restoredDraft.outbox[0].message == "Local only")
        restoredDraft.remove(restoredDraft.outbox[0])
        precondition(!FileManager.default.fileExists(atPath: restoredDraft.disk.feedback(recipient).path))
        precondition(GleamStore(storage: isolated, observeNetwork: false).outbox.isEmpty)

        app.setAccent("green", for: "checklist", chat: false)
        app.setAccent("orange", for: "checklist", chat: true)
        let reopened = GleamStore(storage: storage, observeNetwork: false)
        precondition(reopened.library.appAccents?["checklist"] == "green")
        precondition(reopened.library.chatAccents?["checklist"] == "orange")
        reopened.setAccent(nil, for: "checklist", chat: true)
        precondition(reopened.library.chatAccents?["checklist"] == nil)
        precondition(reopened.library.appAccents?["checklist"] == "green")
        precondition(reopened.favorites.isEmpty)
        precondition(reopened.library.viewed.contains(report.key))
        precondition(reopened.library.items.allSatisfy(reopened.current))
        precondition(reopened.feedback[report.key]?.queued == note("A"))
        reopened.edit(report, data: note("B"))
        reopened.flush(report.key)
        try await awaitDelivery(reopened, report)
        precondition(reopened.feedback[report.key]?.delivered == note("A"))
        precondition(reopened.feedback[report.key]?.body == note("B"))
        precondition(reopened.feedback[report.key]?.dirty == false)
        for text in ["B", "A"] {
            reopened.edit(report, data: note(text))
            precondition(reopened.send(report))
            try await awaitDelivery(reopened, report)
            precondition(reopened.feedback[report.key]?.sent == true)
            let receipt = reopened.feedback[report.key]!.receipt!
            let pending = await reopened.checkDelivery(report.key, receipt: receipt)
            precondition(!pending && reopened.feedback[report.key]?.delivery == .started)
        }
        precondition(reopened.outbox.isEmpty && reopened.sent.count == 3)
        reopened.address(report, to: alternate)
        precondition(reopened.outbox.first?.message == "A")
        precondition(reopened.outbox.first?.canSend == true)
        precondition(reopened.sent.allSatisfy { $0.recipient == nil })
        reopened.address(report, to: ChatProject(id: UUID().uuidString, name: "Trips").newChat)
        precondition(reopened.outbox.first?.recipient?.id.hasPrefix("new:") == true)
        precondition(reopened.sent.count == 3)
        reopened.remove(reopened.sent[0])
        precondition(reopened.sent.count == 2 && reopened.outbox.count == 1)
        reopened.editMessage(report, text: "Delete me")
        reopened.remove(reopened.outbox[0])
        let restored = GleamStore(storage: storage, observeNetwork: false)
        await restored.loadFeedback(report)
        precondition(restored.outbox.isEmpty && restored.sent.count == 2)
        precondition(restored.library.unreadCount == 1)
        let appItem = restored.library.items.first(where: \.isApp)!
        await restored.setArchived(appItem, true)
        await restored.loadArchive()
        precondition(restored.library.archived?.first == appItem && restored.library.unreadCount == 0)
        precondition(!restored.disk.hasFiles(appItem) && restored.disk.hasFiles(report))
        await restored.setArchived(appItem, false)
        precondition(restored.library.items.contains(appItem))
        precondition(restored.library.archived?.isEmpty == true)
        let mock = GleamItem(id: "mock", title: "Test", subtitle: "", kind: "mockup", revision: "draft",
                             icon: "square", updatedAt: 0, pinned: false, cover: false)
        shelf.items = [mock, report]
        shelf.origins = [mock.key: chat.id, report.key: "other"]
        precondition(shelf.openMockups([:]) == [chat.id: mock])
        shelf.resolvedReviews = [mock.key]
        precondition(shelf.openMockups([:]).isEmpty)
        shelf.resolvedReviews = ["previous-revision"]
        precondition(shelf.openMockups([:]) == [chat.id: mock])
        var answer = GleamFeedback(item: mock, body: Data(#"{"decisions":[{"status":"chosen"},{"status":"updated"}]}"#.utf8))
        precondition(shelf.openMockups([mock.key: answer])[chat.id] == mock)
        answer.body = Data(#"{"decisions":[{"status":"chosen"}]}"#.utf8)
        precondition(shelf.openMockups([mock.key: answer]).isEmpty)
        restored.edit(mock, data: Data(#"{"decisions":[]}"#.utf8))
        restored.editMessage(mock, text: "Keep the first version")
        restored.edit(mock, data: Data(#"{"decisions":[],"records":{}}"#.utf8))
        precondition(restored.outbox.first?.message == "Keep the first version")
        restored.remove(restored.outbox[0])
        print("Library restore, archive, draft recovery, deletion and resubmission passed.")
    }
}
