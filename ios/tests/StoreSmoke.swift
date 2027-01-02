import Foundation

enum Pairing {
    static var agent = "primary"
    static var messagingKey: Data?
    static let server = URL(string: CommandLine.arguments[1])
    static let token = ProcessInfo.processInfo.environment["GLEAM_TOKEN"]!
}

@main @MainActor
private enum StoreSmoke {
    static func awaitDelivery(_ app: GleamStore, _ report: PromptTarget) async throws {
        for _ in 0..<200 {
            if !app.sending.contains(report.key) { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        fatalError("Submission timed out")
    }

    static func liveChat(_ thread: String, store: GleamStore, observer: Bool) async -> ChatTimeline {
        let timeline = ChatTimeline(thread, store: store)
        await timeline.reload()
        precondition(timeline.active && timeline.items.map(\.text) == ["Where?", "Hello"])
        precondition(timeline.cursor == "older")
        precondition(timeline.sharedQueue.map(\.text) == ["Next"])
        let restored = ChatTimeline(thread, store: store)
        precondition(restored.items.isEmpty)
        await restored.restoreCache()
        precondition(restored.items == timeline.items && restored.cursor == "older")
        if !observer {
            await timeline.prefetchHistory()
            precondition(timeline.items == restored.items && timeline.cursor == "older")
            await timeline.loadEarlier()
            precondition(timeline.cursor == nil && timeline.active)
            precondition(timeline.sharedQueue.map(\.text) == ["Next"])
            precondition(timeline.items.map(\.text) == ["Earlier", "Where?", "Hello"])
        }
        let refresh = await timeline.listenForChanges()
        // Late cache restoration cannot replace a live reply or its link rewrite.
        await timeline.restoreCache()
        let replyLine = timeline.items.last!
        precondition(refresh && replyLine.text.hasPrefix("Hello 白馬 [Route](gleam-preview://open/"))
        precondition(replyLine.text.hasSuffix(") 🎿") && replyLine.previews?.count == 1)
        precondition(!replyLine.text.contains("/tmp/"))
        precondition(timeline.items.dropLast().map(\.text) == (observer ? ["Where?"] : ["Earlier", "Where?"]))
        return timeline
    }

    static func replayFailures(_ store: GleamStore) async throws {
        guard let raw = ProcessInfo.processInfo.environment["GLEAM_TRACE"] else { return }
        struct Failures: Decodable {
            struct Delivery: Decodable { let receipt, text: String }
            struct Approval: Decodable { let attempts, expectedReplies: Int }
            let thread: String
            let delivery: Delivery
            let approval: Approval
            let unsupported: ChatPage
        }
        let trace = try JSONDecoder().decode(Failures.self, from: Data(raw.utf8))
        precondition(trace.unsupported.provider == nil && trace.unsupported.wait == nil)
        let timeline = ChatTimeline(trace.thread, store: store)
        await timeline.reload()
        precondition(timeline.items.compactMap(\.receipt) == [trace.delivery.receipt])
        precondition(timeline.items.first?.text == trace.delivery.text)
        precondition(timeline.canReviewChanges)
        let groups = try await timeline.changes()
        precondition(groups.count == 1 && groups[0].label == "Forecast" && groups[0].scope == "working")
        precondition(groups[0].count == 1 && groups[0].additions == 1 && groups[0].deletions == 0)
        precondition(timeline.visuals.first?.presentation == "workspace")
        precondition(timeline.visuals.first?.searchText == nil)
        await timeline.loadVisuals()
        precondition(timeline.items.last?.searchMatch("glacier") == "Chart · Glacier depth")
        precondition(timeline.requests.count == 1)
        let request = timeline.requests[0]
        precondition(request.kind == "approval")
        var replies = 0
        for _ in 0..<trace.approval.attempts {
            do {
                let page = try await store.api.chat(ChatQuery(thread: trace.thread,
                    action: "respond", requestID: request.id, approve: false))
                if page.accepted == true { replies += 1 }
            } catch is ChatFailure { }
        }
        precondition(replies == trace.approval.expectedReplies)
        await timeline.reload()
        precondition(timeline.requests.isEmpty && timeline.items.count == 2)
        precondition(timeline.items.last?.searchMatch("glacier") != nil)

        // Two readers share their requests. A warm page must not become visible
        // or move the saved cursor until the user actually reaches it.
        let initial = timeline.items
        async let warm: Void = timeline.prefetchHistory()
        await timeline.prefetchHistory()
        await warm
        precondition(timeline.items == initial && timeline.cursor == "first")
        let restored = ChatTimeline(trace.thread, store: store)
        await restored.restoreCache()
        precondition(restored.items == initial && restored.cursor == "first")
        await timeline.loadEarlier()
        precondition(timeline.items.first?.text == "first" && timeline.cursor == "second")
        // Refilling the buffer fails once. This must not take the conversation offline.
        await timeline.prefetchHistory()
        precondition(!timeline.historyFailed && !timeline.offline)
        await timeline.loadEarlier()
        precondition(timeline.items.first?.text == "second" && timeline.cursor == "third")
        await timeline.loadEarlier()
        precondition(timeline.historyFailed && !timeline.offline && timeline.cursor == "third")
        await timeline.loadEarlier()
        precondition(!timeline.historyFailed && timeline.cursor == nil)
        precondition(timeline.items.prefix(3).map(\.text) == ["third", "second", "first"])
        precondition(timeline.items.suffix(initial.count) == initial[...])
    }

    static func typing(_ storage: URL) async throws {
        let store = GleamStore(storage: storage, observeNetwork: false)
        let first = Conversation.withoutProject.draft
        let second = Conversation.withoutProject.draft
        let text = "One line\nAnother line\n最後の行"
        store.typePrompt(first, text: "Old")
        store.typePrompt(second, text: "Keep this separate")
        store.typePrompt(first, text: text)
        precondition(store.chatDrafts.isEmpty)
        let empty = store.chatHomeIndex
        precondition(empty.drafts.isEmpty && store.chatHomeIndex === empty)
        precondition(store.flushPrompt(second))
        let saved = store.chatHomeIndex
        precondition(saved !== empty && saved.drafts.map(\.id) == [second.key])
        precondition(saved.summary(saved.drafts[0]) == "Keep this separate")
        precondition(store.chatDrafts[first.key] == nil)
        precondition(store.chatDrafts[second.key]?.message == "Keep this separate")

        // Pausing also saves new chats that don't yet have a remote thread.
        for _ in 0..<100 {
            if store.chatDrafts[first.key] != nil { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        let reopened = GleamStore(storage: storage, observeNetwork: false)
        precondition(reopened.promptText(first) == text)
        precondition(reopened.promptText(second) == "Keep this separate")
    }

    static func prompts(_ storage: URL) async throws {
        Pairing.messagingKey = Data(repeating: 7, count: 32)
        defer { Pairing.messagingKey = nil }
        let thread = CommandLine.arguments[3]
        let chat = Conversation(id: thread, title: "Draft", project: "Test", updated: 0)
        let item = chat.draft
        let store = GleamStore(storage: storage, observeNetwork: false)
        let before = store.chatHomeIndex
        await store.loadThreads()
        let after = store.chatHomeIndex
        precondition(before !== after && store.chatHomeIndex === after)
        precondition(after.groups(.all, query: "").flatMap(\.threads).first?.id == thread)
        precondition(after.groups(.all, query: "No such thread").isEmpty)
        precondition(store.library.conversations?.first?.id == thread)
        let versioned = ProcessInfo.processInfo.environment["GLEAM_PROTOCOL"] == "1"
        if versioned {
            precondition(store.library.conversations?.first?.waitingFor == "approval")
            precondition(store.library.conversations?.first?.needsReply == true)
            let codex = store.library.capabilities(for: thread)
            precondition(codex?.sharedQueue == true && codex?.steer == true && codex?.imageHistory == true)
            let claude = store.library.capabilities(for: "claude:" + thread)
            precondition(claude?.sharedQueue == false && claude?.steer == false)
            precondition(claude?.commandOutput == true && claude?.toolDetails == false && claude?.imageHistory == false)
        }
        try await replayFailures(store)
        let timeline = await liveChat(thread, store: store, observer: false)
        if versioned {
            await timeline.reload()
            precondition(timeline.waitingFor == .input && timeline.requests.isEmpty)
            precondition(timeline.items.map(\.turnId) == ["old", "turn", "turn"])
            precondition(timeline.cursor == nil && timeline.items.last?.text.hasSuffix("🎿") == true)
            precondition(timeline.capabilities == store.library.capabilities(for: thread))
        }
        if versioned {
            guard let fork = try await store.updateChat(chat, action: "branch", title: nil) else {
                fatalError("Missing branch")
            }
            if ProcessInfo.processInfo.environment["GLEAM_TEST_TITLES"] == "true" { precondition(fork.title == "Draft 1") }
            precondition(fork.id != thread && fork.updated > chat.updated && fork.project == chat.project)
            precondition(store.library.conversations?.map(\.id) == [fork.id, thread])
            // A read racing the fork still returns the previous directory revision.
            await store.loadThreads()
            precondition(store.library.conversations?.map(\.id) == [fork.id, thread])
        }
        let remote = SyncedPrompt(revision: UUID().uuidString, text: "**From desktop**", base: "")
        _ = try await store.api.chat(ChatQuery(thread: thread, promptChange: remote, action: "promptDraft"))
        await store.syncPrompt(item)
        precondition(store.chatDrafts[item.key]?.message == remote.text)
        let line = ChatLine(previews: [.init(id: "local", label: "ridge", kind: "page",
                                                presentation: "inline", height: 120, searchText: "Hakuba snow depth")], images: nil,
                            id: "one", turnId: "turn", type: "assistant",
                            text: "**Route**\nTake the [ridge](gleam-preview://open/local).",
                            status: nil, phase: nil, paths: nil, receipt: nil, truncated: nil)
        let decoded = try JSONDecoder().decode(ChatLine.self, from: JSONEncoder().encode(line))
        precondition(decoded.previews?.first?.presentation == "inline" && decoded.previews?.first?.height == 120)
        precondition(decoded.searchMatch("SNOW") == "ridge · Hakuba snow depth" && decoded.searchMatch("trees") == nil)
        var mixed = decoded
        let visual = ChatLine.Preview(id: String(repeating: "a", count: 64), label: "Graph", kind: "page")
        mixed.text = "First\n\n[Graph](gleam-preview://open/\(visual.id))\n\nLast"
        let parts = mixed.parts([visual])
        precondition(parts.count == 3)
        guard case .markdown("First") = parts[0], case .preview(visual) = parts[1],
              case .markdown("Last") = parts[2] else { fatalError("Visual placement") }
        let reply = ChatReference.reply(line)
        precondition(reply.label == "Route" && reply.excerpt == "**Route**\nTake the ridge.")
        let picture = ChatReference.image(.init(id: "image", label: "River"), index: 1, count: 2, source: "")
        store.updateReferences(item, adding: reply)
        store.updateReferences(item, adding: picture)
        store.updateReferences(item, adding: reply)
        // Rapid typing stays out of the shared feedback store until a
        // checkpoint. Sync must publish the last character with both references.
        let saved = store.chatDrafts[item.key]?.modified
        for count in 1...180 {
            store.typePrompt(item, text: String(repeating: "x", count: count))
        }
        store.typePrompt(item, text: "Continue on phone")
        precondition(store.promptText(item) == "Continue on phone")
        precondition(store.chatDrafts[item.key]?.modified == saved)
        precondition(store.chatDrafts[item.key]?.references == [reply, picture])
        await store.syncPrompt(item)
        let page = try await store.api.chat(ChatQuery(thread: thread, action: "promptDraft"))
        precondition(page.promptDraft?.text == "Continue on phone")
        let sent = page.promptDraft!.revision
        _ = try await store.api.chat(ChatQuery(thread: thread, consumeDraft: [sent], action: "promptDraft"))
        let reopened = GleamStore(storage: storage, observeNetwork: false)
        await reopened.syncPrompt(item)
        precondition(reopened.chatDrafts[item.key]?.message == "")
        precondition(reopened.localPrompt(thread)?.references == [reply, picture])
        precondition(reopened.chatDrafts[item.key]?.canSend == false)
        reopened.updateReferences(item, removing: reply.id)
        // A second device clears an older draft during an interruption.
        reopened.editMessage(item, text: "Plan the route")
        await reopened.syncPrompt(item)
        let previous = reopened.chatDrafts[item.key]!
        reopened.typePrompt(item, text: "Plan the route via Kyoto")
        _ = try await store.api.chat(ChatQuery(thread: thread, consumeDraft: previous.promptTokens, action: "promptDraft"))
        await reopened.syncPrompt(item)
        precondition(reopened.localPrompt(thread)?.message == "Plan the route via Kyoto")
        precondition(reopened.chatDrafts[item.key]?.promptConflict == nil)
        await reopened.syncPrompt(item)
        let synced = try await store.api.chat(ChatQuery(thread: thread, action: "promptDraft"))
        precondition(synced.promptDraft?.text == "Plan the route via Kyoto")
        let base = reopened.chatDrafts[item.key]!.promptBase!
        reopened.typePrompt(item, text: "Offline")
        let concurrent = SyncedPrompt(revision: UUID().uuidString, text: "Newer", base: base)
        _ = try await store.api.chat(ChatQuery(thread: thread, promptChange: concurrent, action: "promptDraft"))
        await reopened.syncPrompt(item)
        precondition(reopened.chatDrafts[item.key]?.promptConflict == "Offline")
        precondition(reopened.chatDrafts[item.key]?.message == "Newer")
        reopened.restorePrompt(item)
        precondition(reopened.chatDrafts[item.key]?.message == "Newer\n\nOffline")

        precondition(reopened.chatDrafts[item.key]?.references == [picture])

        let model = ChatModel(id: "claude:opus", name: "Claude Opus", efforts: ["medium", "high"],
                              defaultEffort: "medium", isDefault: true)
        var library = GleamLibrary()
        library.models = [model]
        precondition(library.models(for: chat).isEmpty)
        precondition(library.models(for: .withoutProject) == [model])
        library.newChatAgent = "codex"
        library.readOnly = true
        precondition(!library.canControl(Conversation.withoutProject.id))
        library.readOnly = nil
        precondition(library.canControl(Conversation.withoutProject.id))
        precondition(library.models(for: .withoutProject).isEmpty)
        precondition(model.choice("unsupported").effort == "medium")
        let owner = UUID().uuidString.lowercased()
        let scoped = "ws:" + owner + ":" + UUID().uuidString.lowercased()
        var remoteConversation = Conversation(id: "new:" + scoped, title: "Remote", project: "Example", updated: 0)
        precondition(ChatMachine.owner(remoteConversation.id) == owner)
        precondition(!library.canControl(remoteConversation.id))
        library.newChatAgent = nil
        library.machines = [ChatMachine(id: owner, name: "Remote", icon: "mini", models: [model],
                                        online: true, readOnly: true)]
        precondition(!library.canControl(remoteConversation.id))
        precondition(library.models(for: remoteConversation) == [model])
        remoteConversation = Conversation(id: scoped, title: "Remote", project: "Example", updated: 0)
        precondition(library.models(for: remoteConversation).isEmpty)
        precondition(ChatMachine.owner("claude:" + scoped) == owner)
        precondition(ChatMachine.owner("claude:" + UUID().uuidString) == nil)
        library.machines = nil
        library.newChatAgent = "codex"
        let message = Conversation.withoutProject.draft
        reopened.updateReferences(message, adding: reply)
        reopened.updateReferences(message, adding: picture)
        precondition(reopened.localPrompt("new:unassigned")?.references == [reply, picture])
        precondition(!reopened.send(message))
        reopened.typePrompt(message, text: String(repeating: "a", count: 32768))
        precondition(!reopened.send(message))
        if ProcessInfo.processInfo.environment["GLEAM_TEST_TITLES"] == "true" {
            let url = storage.appending(path: "Trip clip.mov")
            try Data(repeating: 255, count: 4 * PromptFile.chunk + 25).write(to: url)
            let discarded = Conversation.withoutProject.draft
            let copy = try PromptFile.stage(url, in: reopened.disk.root)
            precondition(reopened.updateFiles(discarded, adding: [copy]))
            let row = reopened.chatDrafts[discarded.key]!
            precondition(row.message.isEmpty && row.canSend)
            reopened.remove(row)
            precondition(!FileManager.default.fileExists(atPath: copy.url(in: reopened.disk.root).path))

            let file = try PromptFile.stage(url, in: reopened.disk.root)
            precondition(reopened.updateFiles(message, adding: [file]))
            reopened.updateReferences(message, adding: picture)
            let resume = GleamStore(storage: storage, observeNetwork: false)
            precondition(resume.localPrompt("new:unassigned")?.files == [file])
        }
        reopened.typePrompt(message, text: "Compare the routes")
        precondition(reopened.send(message, choice: model.choice("high")))
        try await awaitDelivery(reopened, message)
        precondition(reopened.chatDrafts[message.key]?.receipt != nil, reopened.deliveryErrors[message.key] ?? "Missing receipt")
        precondition(reopened.localPrompt("new:unassigned") == nil)
        precondition(reopened.chatDrafts[message.key]?.references == [reply, picture])
        precondition(reopened.chatDrafts[message.key]?.message == "Compare the routes")
        let receipt = reopened.chatDrafts[message.key]!.receipt!
        let branchID = reopened.library.conversations?.first?.id
        await reopened.loadThreads()
        if versioned {
            precondition(reopened.library.conversations?.count == 2)
            precondition(reopened.library.conversations?.first?.id == branchID)
            if ProcessInfo.processInfo.environment["GLEAM_TEST_TITLES"] == "true" { precondition(reopened.library.conversations?.first?.title == "Draft 1") }
        }
        let rejected = reopened.chatDrafts[message.key]!
        precondition(rejected.delivery == .rejected && rejected.entries.last?.state == .rejected)
        let polling = await reopened.checkDelivery(message.key, receipt: receipt)
        precondition(!polling && rejected.delivery?.advancing(to: .received) == .rejected)
        precondition(rejected.delivery?.advancing(to: .queued) == .rejected)
        let restored = GleamStore(storage: storage, observeNetwork: false)
        precondition(restored.chatDrafts[message.key]?.delivery == .rejected)
        restored.reconcileDelivery(ChatDirectory(rejected: [receipt], started: [receipt], threads: [], projects: [], origins: [:]))
        precondition(restored.chatDrafts[message.key]?.delivery == .started)
        restored.reconcileDelivery(ChatDirectory(rejected: [receipt], threads: [], projects: [], origins: [:]))
        precondition(restored.chatDrafts[message.key]?.delivery == .started)
        let correction = Conversation.withoutProject.draft
        reopened.editMessage(correction, text: "Next message")
        precondition(!reopened.restoreRejected(rejected, into: correction))
        precondition(reopened.chatDrafts[correction.key]?.message == "Next message")
        reopened.editMessage(correction, text: "")
        precondition(reopened.restoreRejected(rejected, into: correction))
        precondition(reopened.chatDrafts[correction.key]?.body == rejected.body)
        precondition(reopened.chatDrafts[correction.key]?.canSend == true)
        precondition(reopened.chatDrafts[message.key] == nil)
    }

    static func independentPairings(_ storage: URL, thread: String) async throws {
        let primary = GleamStore(storage: storage, observeNetwork: false, api: GleamServer(
            origin: Pairing.server, token: Pairing.token, messagingKey: Data(repeating: 7, count: 32)))
        let mini = GleamStore(storage: storage, observeNetwork: false, api: GleamServer(
            origin: Pairing.server, token: "g1_" + String(repeating: "5", count: 64),
            messagingKey: Data(repeating: 9, count: 32), agent: "mini"))
        primary.peers = [mini]
        await primary.forEachSession { session in
            await session.refresh()
            await session.loadThreads()
        }
        precondition(primary.connectionError == nil && mini.connectionError == nil)
        precondition(primary.library.conversations?.first?.id == thread)
        precondition(mini.library.conversations?.first?.id == thread)
        precondition(mini.library.conversations?.first?.title == "On mini")
        precondition(primary.library.conversations?.first?.title != "On mini")
        let draft = Conversation.withoutProject.draft
        primary.editMessage(draft, text: "Primary")
        mini.editMessage(draft, text: "Mini")
        let unavailable = GleamStore(storage: storage, observeNetwork: false, api: GleamServer(
            origin: nil, token: "", messagingKey: Data(repeating: 1, count: 32)))
        let reopened = GleamStore(storage: storage, observeNetwork: false, api: mini.api)
        unavailable.peers = [reopened]
        await unavailable.forEachSession { await $0.loadThreads() }
        precondition(unavailable.threadError != nil && reopened.threadError == nil)
        precondition(reopened.promptText(draft) == "Mini" && primary.promptText(draft) == "Primary")
        // A relay's installation identity survives reopening the cache. Same titles, host and
        // thread IDs must never merge unrelated machines. Transport failures change the route
        // for the next navigation without migrating a draft or elevating read-only access.
        guard let workspace = mini.library.workspaceID else { fatalError("No workspace ID") }
        precondition(reopened.library.workspaceID == workspace)
        let route = UUID().uuidString
        let proxy = ChatMachine(id: route, name: "mini", icon: "mini", models: [], online: true,
                                readOnly: true, workspaceID: workspace)
        let forwarded = ChatWorkspace(store: primary, machine: proxy)
        let first = ChatWorkspace(store: primary, machine: nil)
        let direct = ChatWorkspace(store: mini, machine: nil)
        precondition(direct.name == "Office" && direct.iconAsset == "Workspace-tower")
        precondition(reopened.workspaceName == direct.name && reopened.library.workspaceIcon == "tower")
        let visible = ChatWorkspace.preferred([first, forwarded, direct])
        precondition(visible.count == 2 && visible[1].store === mini && visible[1].machine == nil)
        precondition(reopened.relayOnline == false && reopened.library.workspaceID == workspace)
        let offlineMini = ChatWorkspace(store: reopened, machine: nil)
        let fallback = ChatWorkspace.preferred([first, offlineMini, forwarded])
        precondition(fallback.count == 2 && fallback[1].machine?.id == route && fallback[1].readOnly)
        precondition(fallback[1].id == visible[1].id && reopened.promptText(draft) == "Mini")
        await reopened.loadThreads()
        precondition(reopened.relayOnline == true)
        precondition(ChatWorkspace.preferred([forwarded, offlineMini]).first?.store === reopened)
        var legacy = proxy
        legacy.workspaceID = nil
        precondition(ChatWorkspace.preferred([direct, ChatWorkspace(store: primary, machine: legacy)]).count == 2)
        let item = GleamApp(id: "test", title: "Preview", subtitle: "", kind: .web, revision: "rev",
                            icon: "", updatedAt: 0, pinned: nil, cover: nil)
        let scoped = "ws:" + route + ":" + thread
        primary.recordOrigin(appID: item.id, revision: item.revision, thread: scoped)
        precondition(primary.appChat(item).id == scoped)
        precondition(!primary.library.canControl(scoped))

        // A real encrypted request still reaches the right relay after the first host disappears.
        let change = SyncedPrompt(revision: UUID().uuidString, text: "On the other Mac", base: "")
        let saved = try await reopened.api.chat(ChatQuery(thread: thread, promptChange: change, action: "promptDraft"))
        let original = try await primary.api.chat(ChatQuery(thread: thread, action: "promptDraft"))
        precondition(saved.promptDraft?.text == change.text && original.promptDraft?.text != change.text)

        // Switching libraries must not spawn another writer for an active outbox.
        primary.typePrompt(draft, text: "Still typing")
        let next = GleamStore.sessions(primary: mini.api, others: [primary.api, primary.api, mini.api],
                                       reusing: primary, storage: storage, observeNetwork: false)
        precondition(next === mini && next.ownsLibrary && next.peers.count == 1)
        precondition(next.peers.first === primary && primary.peers.isEmpty && !primary.ownsLibrary)
        precondition(primary.flushPrompt(draft) && primary.promptText(draft) == "Still typing")
        let missing = Conversation(id: scoped, title: "Disconnected", project: "", updated: 0)
        primary.editMessage(missing.draft, text: "Keep this draft when forwarding stops")
        let index = primary.chatHomeIndex
        precondition(index.draftRoutes.contains(route))
        precondition(index.counts[.all] == (primary.library.conversations ?? []).count)
        precondition(index.counts(routes: [], draftRoutes: [])[.all] == 0)
        precondition(index.counts(routes: [], draftRoutes: [])[.unread] == 0)
        precondition(index.counts(routes: ["local"], draftRoutes: index.draftRoutes)[.drafts] == index.drafts.count)
        precondition(index.counts(routes: ["local"], draftRoutes: ["local"])[.drafts] == index.drafts.count - 1)
        primary.typePrompt(draft, text: "Repaired")
        let replacement = GleamServer(origin: primary.api.origin, token: "new", messagingKey: primary.api.messagingKey)
        let repaired = GleamStore.sessions(primary: replacement, others: [mini.api], reusing: next,
                                           storage: storage, observeNetwork: false)
        precondition(repaired !== primary && repaired.promptText(draft) == "Repaired")
        primary.editMessage(draft, text: "Stale")
        let restored = GleamStore(storage: storage, observeNetwork: false, api: replacement)
        precondition(restored.promptText(draft) == "Repaired")
    }

    static func main() async throws {
        let legacy = try JSONDecoder().decode(ChatPage.self, from: Data(#"{"id":"old","items":[]}"#.utf8))
        precondition(legacy.wait == nil && legacy.provider == nil && legacy.visibleItems?.isEmpty == true)
        let unknown = try JSONDecoder().decode(ChatPage.self, from: Data(#"{"id":"new","protocolVersion":2,"waitingFor":"input","capabilities":{"sharedQueue":false}}"#.utf8))
        precondition(unknown.wait == nil && unknown.provider == nil)
        let actionable = try JSONDecoder().decode(ChatPage.self, from: Data(#"{"id":"chat","protocolVersion":1,"waitingFor":"input","requests":[{"id":"r","kind":"input","text":"Where?","questions":[]}]}"#.utf8))
        precondition(actionable.wait == nil && actionable.requests?.count == 1)
        let storage = URL(filePath: CommandLine.arguments[2])
        if CommandLine.arguments.last == "observer" {
            Pairing.messagingKey = Data(repeating: 8, count: 32)
            let observer = GleamStore(storage: storage, observeNetwork: false)
            let thread = CommandLine.arguments[3]
            // A read-only pairing can follow this chat but can't access the other phone’s composer.
            do {
                _ = try await observer.api.chat(ChatQuery(thread: thread, action: "promptDraft"))
                fatalError("A read-only device accessed a private draft")
            } catch is ChatFailure {
                // Require a matching, authenticated denial. Transport and decoding failures must fail this test.
            }
            _ = await liveChat(thread, store: observer, observer: true)
            return
        }
        if ProcessInfo.processInfo.environment["GLEAM_TRACE"] != nil {
            try await independentPairings(storage.appending(path: "pairings"), thread: CommandLine.arguments[3])
        }
        try await checkStorage(storage.appending(path: "migration"))
        try await typing(storage.appending(path: "typing-test"))
        try await prompts(storage.appending(path: "prompt-test"))
        Pairing.messagingKey = Data(repeating: 7, count: 32)
        let app = GleamStore(storage: storage, observeNetwork: false)
        await app.refresh()
        precondition(app.library.items.count == 2)
        precondition(app.favorites.map(\.id) == ["checklist"])
        let report = app.library.items.first { $0.kind == .web }!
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
        chat.waitingFor = "approval"
        directory = ChatDirectory(started: ["phone"], threads: [chat], projects: [], origins: [:], created: ["phone": chat.id])
        precondition(shelf.completedChats(directory).isEmpty)
        chat.waitingFor = nil
        directory = ChatDirectory(started: ["phone"], threads: [chat], projects: [], origins: [:], created: ["phone": chat.id])
        precondition(shelf.completedChats(directory) == [chat])
        shelf.watches = ["rejected": .init(thread: chat.id)]
        directory.rejected = ["rejected"]
        precondition(shelf.completedChats(directory).isEmpty && shelf.watches?.isEmpty == true)
        precondition(shelf.completedChats(directory).isEmpty)

        let copies = (1...7).map { index in
            GleamApp(id: "app-\(index)", title: "Test", subtitle: "", kind: .web,
                      revision: "installed", icon: "square", updatedAt: 0, pinned: false, cover: false)
        }
        let previous = copies[0]
        let update = GleamApp(id: previous.id, title: previous.title, subtitle: "", kind: .web,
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
        shelf.items = copies
        for item in copies.dropFirst() { shelf.installed[item.id] = item }
        shelf.pinned = ["app-7", "app-4"]
        precondition(shelf.preloadItems.map(\.id) == ["app-7", "app-4", "app-2", "app-3", "app-5"])
        precondition(shelf.tabs == ["chats", "pin:app-7", "pin:app-4", "apps"])
        shelf.tabOrder = ["chats", "pin:missing", "inbox", "apps"]
        precondition(shelf.tabs == ["chats", "pin:app-7", "pin:app-4", "apps"])
        shelf.pinned.append("app-2")
        shelf.tabOrder = ["pin:app-4", "inbox", "chats", "pin:app-7", "apps"]
        precondition(shelf.tabs == ["pin:app-4", "chats", "pin:app-7", "pin:app-2", "apps"])
        shelf.appOrder = ["app-4", "missing", "app-2"]
        precondition(shelf.orderedApps.map(\.id) == ["app-4", "app-2", "app-1", "app-3", "app-5", "app-6", "app-7"])
        let filtered = ["app-4", "app-1", "app-5"]
        precondition(shelf.reorderApps(["app-4"], before: nil, visible: filtered))
        precondition(shelf.orderedApps.map(\.id) == ["app-1", "app-2", "app-5", "app-3", "app-4", "app-6", "app-7"])
        precondition(!shelf.reorderApps(["app-4"], before: "app-1", visible: filtered))
        precondition(shelf.reorderApps(["app-4"], before: "app-1", visible: ["app-1", "app-5", "app-4"]))
        app.orderTabs(["chats", "inbox", "apps"])
        precondition(GleamStore(storage: storage, observeNetwork: false).library.tabs == ["chats", "apps"])
        app.orderTabs(nil)

        let invalid = Data(#"{"files":{"index.html":"dGVzdA==","../../outside":"YQ=="}}"#.utf8)
        do {
            try app.disk.install(invalid, for: report)
            fatalError("Invalid file path accepted")
        } catch GleamError.invalid {}

        let message = Conversation.withoutProject.draft
        app.editMessage(message, text: "A")
        precondition(app.send(message))
        try await awaitDelivery(app, message)
        precondition(app.chatDrafts[message.key]?.queued != nil && app.deliveryErrors[message.key] != nil)

        // Test editing a queued message on a separate copy of the phone store,
        // leaving the original submission available for its idempotent retry.
        let isolated = storage.appending(path: "isolated")
        let scratch = GleamDownloads(root: isolated.appending(path: "Gleam/" + app.disk.root.lastPathComponent))
        let queued = app.chatDrafts[message.key]!
        let file = scratch.root.appending(path: "feedback/" + message.id + "/direct.json")
        try scratch.save(JSONEncoder().encode(queued), to: file)
        let offline = GleamStore(storage: isolated, observeNetwork: false)
        precondition(offline.storageError == nil)
        let pending = offline.outbox[0]
        precondition(pending.submission == queued.submission && pending.queued == queued.queued && pending.envelope == queued.envelope)
        precondition(offline.returnToDraft(pending))
        precondition(!offline.returnToDraft(pending))
        offline.editMessage(message, text: "Revised")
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
        precondition(restoredDraft.chatDrafts[recipient.key] == nil)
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
        precondition(reopened.chatDrafts[message.key]?.envelope == queued.envelope)
        reopened.flush(message.key)
        try await awaitDelivery(reopened, message)
        let restored = GleamStore(storage: storage, observeNetwork: false)
        precondition(restored.outbox.isEmpty && restored.chatDrafts[message.key]?.entries.count == 1)
        let appItem = restored.library.items.first(where: { $0.id == "checklist" })!
        await restored.setArchived(appItem, true)
        await restored.loadArchive()
        precondition(restored.library.archived?.first == appItem)
        precondition(!restored.disk.hasFiles(appItem) && restored.disk.hasFiles(report))
        await restored.setArchived(appItem, false)
        precondition(restored.library.items.contains(appItem))
        precondition(restored.library.archived?.isEmpty == true)
        precondition(restored.library.orderedApps.contains(report))
        print("Library restore, archive, draft recovery, deletion and resubmission passed.")
    }
}
