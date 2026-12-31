import SwiftUI
import AVFoundation
import Textual
import WebKit

struct ChatDetail: View {
    static let messagePlaceholder = "What’s your next idea?"

    @Environment(\.scenePhase) private var phase
    @State private var voice = VoiceInput()
    @State private var choosingModel = false
    @State private var selection: ChatChoice?
    @State private var timeline: ChatTimeline
    @State private var checkedPrompt: String?
    @State private var promptUnavailable = false
    @State private var draft: GleamItem
    @State private var creatingKey: String?
    @State private var follow = true
    @State private var scrolling = false
    @State private var nearStart = false
    @State private var browsingHistory = false
    @State private var earlier = false
    @State private var branching = false
    @State private var preview: ChatPreview?
    @State private var review: GleamItem?
    @State private var sentHere = Set<String>()
    @State private var confirmingStop = false
    @State private var refresh = 0
    @State private var stoppingTurn: String?
    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple
    @ScaledMetric(relativeTo: .body) private var lineHeight = 20
    @FocusState private var typing: Bool
    let chat: Conversation
    let store: GleamStore
    let app: GleamItem?
    let replace: (Conversation) -> Void

    init(
        chat: Conversation, store: GleamStore, app: GleamItem? = nil,
        replace: @escaping (Conversation) -> Void
    ) {
        self.chat = chat
        self.app = app
        self.store = store
        self.replace = replace
        _timeline = State(initialValue: ChatTimeline(chat.id, store: store))
        let previous = store.localPrompt(chat.id)
        _draft = State(initialValue: previous?.item ?? chat.draft)
        if app != nil && chat.id.hasPrefix("new:") {
            let pending = store.feedback.values.filter {
                $0.item.threadID == chat.id && $0.discarded != true
                    && ($0.queued != nil || ($0.sent && $0.delivery != .started))
            }.max { $0.modified < $1.modified }
            _creatingKey = State(initialValue: pending?.id)
        }
    }

    private var isNew: Bool { chat.id.hasPrefix("new:") }
    private var checkingPrompt: Bool {
        guard let row = store.feedback[draft.key] else { return false }
        return checkedPrompt != draft.key && row.promptBase != nil && row.promptDirty != true && !row.message.isEmpty
    }
    private var value: String { checkingPrompt ? "" : store.feedback[draft.key]?.message ?? "" }
    private var reviews: [GleamItem] {
        store.library.items.filter { $0.acceptsFeedback && store.library.origins?[$0.key] == chat.id }
    }
    private var pending: [GleamFeedback] {
        let known = Set(timeline.items.compactMap(\.receipt))
        return store.feedback.values.filter { row in
            guard row.item.direct, row.discarded != true, row.id != draft.key else { return false }
            if isNew { return row.id == creatingKey }
            guard (row.recipient?.id ?? row.item.threadID) == chat.id else { return false }
            if row.queued != nil { return true }
            guard let receipt = row.receipt, row.sent, !known.contains(receipt) else { return false }
            return sentHere.contains(row.id)
                || (row.delivery != .started && row.modified.timeIntervalSinceNow > -86400)
        }.sorted { $0.modified < $1.modified }
    }

    var body: some View {
        transcript
            .background(Color(uiColor: .systemBackground))
            .navigationBarTitleDisplayMode(.inline)
            .navigationTitle(chat.title)
            .toolbar(app == nil ? .visible : .hidden, for: .navigationBar)
            .toolbar(.hidden, for: .tabBar)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    VStack(spacing: 1) {
                        Text(app?.title ?? chat.title).font(.headline).lineLimit(1)
                        if app == nil && !chat.project.isEmpty {
                            Text(chat.project).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    let links = chat.mockups ?? []
                    if reviews.count + links.count > 1 {
                        Menu("Reviews", systemImage: "doc.richtext") {
                            ForEach(reviews) { item in Button(item.title) { review = item } }
                            ForEach(links) { link in
                                Button(link.label) { preview = ChatPreview(id: link.id, thread: chat.id) }
                            }
                        }
                    } else if let first = reviews.first {
                        Button("Open " + first.title, systemImage: "doc.richtext") { review = first }
                    } else if let link = links.first {
                        Button("Open " + link.label, systemImage: "doc.richtext") {
                            preview = ChatPreview(id: link.id, thread: chat.id)
                        }
                    }
                    if !isNew {
                        Button("Refresh chat", systemImage: "arrow.clockwise") { refresh += 1 }
                            .disabled(timeline.loading || timeline.busy)
                    }
                }
            }
            .sheet(item: $preview) { target in
                PhonePreview(target: target, api: store.api)
            }
            .navigationDestination(item: $review) { ContentHost(item: $0) }
            .safeAreaInset(edge: .bottom, spacing: 0) { composer }
            .tint((store.chatAccent(chat, app: app) ?? accent).color)
            .onChange(of: timeline.items.last?.id) {
                if app != nil, timeline.items.last?.type == "assistant", !timeline.active {
                    Task { await store.refresh() }
                }
            }
            .onChange(of: timeline.active) { _, working in
                if app != nil && !working { Task { await store.refresh() } }
            }
            // SwiftUI can coalesce the inactive and active phases during a short lock.
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                refresh += 1
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
                refresh += 1
            }
            .task(id: phase == .active ? draft.key : nil) {
                guard phase == .active, !isNew else { checkedPrompt = nil; return }
                let current = draft
                while !Task.isCancelled {
                    let verified = await store.syncPrompt(current)
                    if Task.isCancelled { return }
                    promptUnavailable = !verified
                    if verified { checkedPrompt = current.key }
                    do { try await Task.sleep(for: .seconds(2)) } catch { return }
                }
            }
            .task(id: phase == .active ? refresh : nil) {
                guard phase == .active else { return }
                // Coalesce unlock and activation before starting the foreground request.
                do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
                if isNew { typing = creatingKey == nil }
                var failures = 0
                while !Task.isCancelled {
                    if let creatingKey {
                        guard let entry = store.feedback[creatingKey], entry.discarded != true,
                            entry.queued != nil || entry.sent
                        else {
                            self.creatingKey = nil
                            if let entry = store.feedback[creatingKey], entry.discarded != true {
                                draft = entry.item
                            }
                            return
                        }
                        await store.loadThreads()
                        if let receipt = store.feedback[creatingKey]?.receipt,
                            let id = store.library.createdChats?[receipt],
                            let next = store.library.conversations?.first(where: { $0.id == id })
                        {
                            replace(next)
                            return
                        }
                    } else if isNew {
                        return
                    } else {
                        // A cancelled request can still own the loading flag on resume.
                        // Wait for it to unwind instead of skipping this refresh for a poll interval.
                        if earlier || timeline.loading || timeline.busy {
                            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                            continue
                        }
                        await timeline.reload()
                        guard !Task.isCancelled else { return }
                        if !timeline.offline && timeline.loaded,
                           timeline.unreadRevision != nil || (chat.readRevision == nil && store.unread(chat)) {
                            try? await store.setRead(chat, unread: false, revision: timeline.unreadRevision)
                        }
                        let known = Set(timeline.items.compactMap(\.receipt))
                        if timeline.loaded && !timeline.offline && !timeline.active && timeline.requests.isEmpty {
                            store.finishVisible(chat, receipts: known)
                        }
                        sentHere = sentHere.filter { key in
                            guard let draft = store.feedback[key] else { return false }
                            return draft.receipt.map { !known.contains($0) } ?? true
                        }
                    }
                    if !isNew && (pending.isEmpty || timeline.active) && !earlier && !timeline.busy {
                        if await timeline.listenForChanges() { continue }
                    }
                    failures = timeline.offline ? min(failures + 1, 4) : 0
                    let delay =
                        timeline.offline
                        ? Double(2 << failures)
                        : timeline.active || !pending.isEmpty || creatingKey != nil ? 1.5 : 5.0
                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                }
            }
            .alert(
                "Couldn’t update chat",
                isPresented: Binding(get: { timeline.error != nil }, set: { if !$0 { timeline.error = nil } })
            ) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(timeline.error ?? "")
            }
            .confirmationDialog("Stop this turn?", isPresented: $confirmingStop, titleVisibility: .visible) {
                Button("Stop", role: .destructive) {
                    let query = ChatQuery(thread: chat.id, action: "stop", turnId: stoppingTurn)
                    Task { if await timeline.perform(query) { refresh += 1 } }
                }
            }
    }

    private struct Edges: Equatable {
        let start: Bool
        let end: Bool
    }

    private var historyCursor: String? {
        guard browsingHistory, nearStart, !earlier, !timeline.loading, !timeline.busy, !timeline.offline,
              phase == .active else { return nil }
        return timeline.cursor
    }

    private var transcript: some View {
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if timeline.items.isEmpty && pending.isEmpty {
                        if isNew, let app {
                            VStack(spacing: 14) {
                                AppIcon(item: app, size: 56)
                                Text("What would you like to change?").font(.headline)
                            }
                            .frame(maxWidth: .infinity, minHeight: 144)
                        } else if !timeline.loaded && !isNew {
                            ProgressView().frame(maxWidth: .infinity, minHeight: 240)
                        } else {
                            ContentUnavailableView(
                                isNew ? "New chat" : timeline.offline ? "Mac unavailable" : "No messages",
                                systemImage: "bubble.left.and.bubble.right"
                            )
                            .frame(maxWidth: .infinity, minHeight: 270)
                        }
                    }
                    ForEach(ChatBlock.blocks(timeline.items)) { block in
                        ChatBlockView(block: block, thread: chat.id, preview: { preview = ChatPreview(id: $0, thread: chat.id) }, branch: app == nil && !branching ? { turn in
                            branching = true
                            Task {
                                defer { branching = false }
                                do {
                                    if let next = try await store.updateChat(chat, action: "branch", title: nil, turnID: turn) {
                                        replace(next)
                                    }
                                } catch { store.operationError = error.localizedDescription }
                            }
                        } : nil)
                    }
                    ForEach(timeline.sharedQueue) { entry in
                        VStack(alignment: .trailing, spacing: 6) {
                            UserBubble(text: entry.text)
                            Text("Queued").font(.caption).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    ForEach(pending) { row in
                        VStack(alignment: .trailing, spacing: 6) {
                            UserBubble(text: row.message)
                            DeliveryLabel(draft: row)
                            if store.deliveryErrors[row.id] != nil {
                                Button("Retry") { store.flush(row.id) }.buttonStyle(.glass)
                            }
                        }.frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    ForEach(timeline.requests) { request in
                        RequestCard(request: request, timeline: timeline, thread: chat.id) { refresh += 1 }
                    }
                    if timeline.active && timeline.requests.isEmpty && !timeline.offline {
                        Text("Working…")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .modifier(ChatTextShimmer())
                    }
                    Color.clear.frame(height: 1).id("last")
                }
                .padding(.horizontal, 18).padding(.top, 18)
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(follow && !earlier && !scrolling ? .bottom : nil, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: historyCursor, initial: true) { _, cursor in
                guard let cursor else { return }
                let anchor = timeline.items.first?.key
                earlier = true
                Task {
                    defer { earlier = false }
                    guard timeline.cursor == cursor else { return }
                    await timeline.reload(earlier: true)
                    if let anchor, nearStart, !follow, timeline.items.first?.key != anchor {
                        scroll.scrollTo(anchor, anchor: .top)
                    }
                }
            }
            .onScrollPhaseChange { _, next, context in
                // An empty transcript also starts at the top before its first layout.
                if next == .interacting { browsingHistory = true }
                let moving = next == .interacting || next == .decelerating
                if scrolling && !moving && !earlier && phase == .active {
                    let geometry = context.geometry
                    follow = geometry.contentSize.height - geometry.visibleRect.maxY < 100
                }
                scrolling = moving
            }
            .onScrollGeometryChange(for: Edges.self) { geometry in
                Edges(start: geometry.contentOffset.y + geometry.contentInsets.top < 100,
                      end: geometry.contentSize.height - geometry.visibleRect.maxY < 100)
            } action: { _, edges in
                nearStart = edges.start
                let near = edges.end
                // Only a scroll gesture can opt out of following. New rows and keyboard
                // changes can move the bottom before the scroll view has laid them out.
                if !earlier && phase == .active && (scrolling || near) { follow = near }
            }
            .onChange(of: timeline.items.last) { _, _ in
                if !earlier && follow && !scrolling { scroll.scrollTo("last", anchor: .bottom) }
            }
            .onChange(of: timeline.sharedQueue.count) { if follow { scroll.scrollTo("last", anchor: .bottom) } }
            .onChange(of: pending.count) { if follow { scroll.scrollTo("last", anchor: .bottom) } }
            .onChange(of: timeline.requests.first?.id) {
                if follow { scroll.scrollTo("last", anchor: .bottom) }
            }
            .onChange(of: typing) { if typing && follow { scroll.scrollTo("last", anchor: .bottom) } }
            .overlay(alignment: .bottomTrailing) {
                if !follow && !timeline.items.isEmpty {
                    Button("Latest message", systemImage: "arrow.down") {
                        follow = true
                        scroll.scrollTo("last", anchor: .bottom)
                    }.labelStyle(.iconOnly).buttonStyle(.glass).padding(12)
                }
            }
        }
    }

    private var microphone: some View {
        Button {
            if voice.active {
                voice.stop()
            } else {
                let target = draft
                voice.start { [store] words in
                    let original = store.feedback[target.key]?.message ?? ""
                    let gap = original.last.map { $0.isWhitespace ? "" : " " } ?? ""
                    store.editMessage(target, text: original + gap + words)
                }
            }
        } label: {
            Group {
                if voice.phase == .preparing || voice.phase == .finishing {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: voice.active ? "stop.circle.fill" : "mic")
                        .font(.title3).foregroundStyle(voice.active ? Color.red : Color.secondary)
                }
            }
            .frame(width: 40, height: lineHeight + 18)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(voice.active ? "Stop dictation" : "Dictate message")
        .disabled(creatingKey != nil || voice.phase == .finishing)
        .onDisappear { voice.stop() }
        .onChange(of: phase) { if phase == .background { voice.stop() } }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: RunLoop.main)) { _ in voice.stop() }
        .onReceive(NotificationCenter.default.publisher(for: NSNotification.Name.AVAudioEngineConfigurationChange).receive(on: RunLoop.main)) { _ in
            if voice.phase == .listening { voice.stop() }
        }
        .alert("Voice input", isPresented: Binding(get: { voice.problem != nil }, set: { if !$0 { voice.problem = nil } })) {
            Button("OK") { voice.problem = nil }
        } message: { Text(voice.problem ?? "") }
    }

    private var voicePlaceholder: String {
        switch voice.phase {
        case .idle: Self.messagePlaceholder
        case .preparing: "Preparing microphone…"
        case .listening: "Listening…"
        case .finishing: "Transcribing…"
        }
    }

    private var composerText: String {
        if voice.preview.isEmpty { return value }
        return value + (value.isEmpty || value.last?.isWhitespace == true ? "" : " ") + voice.preview
    }

    private var models: [ChatModel] { store.library.models(for: chat) }
    private var reportedChoice: ChatChoice? {
        if isNew { return (models.first(where: \.isDefault) ?? models.first)?.choice() }
        let current = store.library.conversations?.first { $0.id == chat.id } ?? chat
        guard let id = current.model else { return nil }
        return ChatChoice(model: id, effort: current.effort)
    }
    private var activeChoice: ChatChoice? { selection ?? reportedChoice }

    @ViewBuilder private var modelButton: some View {
        let choice = activeChoice
        let model = models.first { $0.id == choice?.model }
        let agent = (choice?.model ?? chat.id).hasPrefix("claude:") ? "Claude Code" : "Codex"
        if !models.isEmpty || choice != nil {
            Button {
                choosingModel = true
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "slider.horizontal.3").foregroundStyle(.secondary)
                    Text(model?.name ?? choice?.model ?? agent).fontWeight(.medium)
                    if let effort = choice?.effort {
                        Text(effortLabel(effort)).foregroundStyle(.secondary)
                    }
                }
                .font(.subheadline)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(minHeight: 40)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(models.isEmpty || creatingKey != nil || store.readOnly)
            .onChange(of: reportedChoice) { _, choice in
                // Once the Mac confirms our selection, follow future changes from other clients.
                if !isNew, choice == selection { selection = nil }
            }
            .accessibilityIdentifier("chat-model")
            .accessibilityHint("Choose model and reasoning effort")
            .sheet(isPresented: $choosingModel) {
                ChatModelSheet(models: models, choice: choice) { selection = $0 == reportedChoice ? nil : $0 }
                    .tint((store.chatAccent(chat, app: app) ?? accent).color)
            }
        }
    }

    private var composerAction: some View {
        let stop = timeline.active && value.isEmpty && timeline.turnId != nil && !timeline.offline
        let disabled = stop ? timeline.busy :
            (voice.active || creatingKey != nil || store.feedback[draft.key]?.canSend != true)
        let color = (store.chatAccent(chat, app: app) ?? accent).color
        let diameter = max(38, lineHeight + 18)
        return Button {
            if stop {
                stoppingTurn = timeline.turnId
                confirmingStop = true
                return
            }
            let key = draft.key
            if let selection, !models.contains(where: { $0.id == selection.model && $0.choice(selection.effort) == selection }) {
                store.operationError = "That model or effort is unavailable. Choose another before sending."
                return
            }
            guard store.send(draft, from: app, choice: isNew ? activeChoice : selection) else { return }
            sentHere.insert(key)
            if isNew {
                creatingKey = key
                typing = false
            }
            draft = chat.draft
            follow = true
            refresh += 1
        } label: {
            Image(systemName: stop ? "stop.fill" : "arrow.up")
                .font(.body.bold())
                .contentTransition(.identity)
                .foregroundStyle(disabled ? color.opacity(0.65) : Color.white)
                .frame(width: diameter, height: diameter)
                .background(color.opacity(disabled ? 0.13 : 1), in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(stop ? "Stop turn" : "Send message")
        .disabled(disabled || checkingPrompt)
    }

    private var composer: some View {
        let shape = RoundedRectangle(cornerRadius: 27, style: .continuous)
        return VStack(spacing: 8) {
            if timeline.offline {
                Button(timeline.issue ?? "Mac offline · Retry") { refresh += 1 }.font(.footnote)
            }
            if checkingPrompt && promptUnavailable {
                Button("Use offline draft") { checkedPrompt = draft.key }.font(.footnote)
            }
            if store.feedback[draft.key]?.promptConflict != nil {
                Button("Restore conflicting draft") { store.restorePrompt(draft) }.font(.footnote)
            }
            if value.utf8.count > 32768 { Text("Keep the message under 32 KB.").font(.footnote) }
            VStack(alignment: .leading, spacing: 0) {
                modelButton
                HStack(alignment: .bottom, spacing: 8) {
                    TextField(
                        voicePlaceholder,
                        text: Binding(
                            get: { composerText }, set: { if !voice.active { store.editMessage(draft, text: $0) } }
                        ), axis: .vertical
                    )
                    .lineLimit(1...7).padding(.vertical, 9).padding(.leading, 10)
                    .focused($typing).accessibilityIdentifier("chat-input")
                    .disabled(creatingKey != nil || voice.active || checkingPrompt)
                    microphone
                    composerAction
                }
            }
            .buttonBorderShape(.circle)
            .padding(7)
            .glassEffect(.regular, in: shape)
            // Keep the transcript out of the typing surface during keyboard transitions.
            .background(Color(uiColor: .systemBackground), in: shape)
        }
        .frame(maxWidth: 720)
        .padding(.horizontal, 14).padding(.vertical, 8)
    }
}

private struct ChatBlock: Identifiable {
    let id: String
    var rows: [ChatLine]
    var activity: Bool { rows[0].type == "activity" || rows[0].type == "agent" }
    static func blocks(_ items: [ChatLine]) -> [ChatBlock] {
        var result = [ChatBlock]()
        for item in items {
            let block = ChatBlock(id: item.key, rows: [item])
            if block.activity && result.last?.activity == true
                && result.last?.rows.first?.turnId == item.turnId
            {
                result[result.count - 1].rows.append(item)
            } else {
                result.append(block)
            }
        }
        return result
    }
}

private struct ChatBlockView: View {
    @State private var expanded = false
    let block: ChatBlock
    let thread: String
    let preview: (String) -> Void
    let branch: ((String) -> Void)?
    var body: some View {
        let row = block.rows[0]
        if row.type == "user" {
            UserBubble(text: row.text)
        } else if block.activity {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    expanded.toggle()
                } label: {
                    Label(block.rows.count == 1 ? row.text : "\(block.rows.count) actions", systemImage: "terminal")
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    ForEach(block.rows, id: \.key) { line in
                        Text(([line.text] + (line.paths ?? [])).joined(separator: " · "))
                            .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                    }
                }
            }.font(.subheadline).foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                if row.type == "assistant", let match = row.text.wholeMatch(of: #/\[([^\]\n]+)\]\(gleam-preview:\/\/open\/([a-f0-9]{64})\)/#) {
                    Button { preview(String(match.2)) } label: {
                        Label(String(match.1), systemImage: "rectangle.on.rectangle")
                            .frame(maxWidth: .infinity, alignment: .leading).padding(8)
                    }.buttonStyle(.glass)
                } else if !row.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    StructuredText(markdown: row.text)
                        .textual.textSelection(.enabled)
                        .textual.imageAttachmentLoader(.image(named: { @Sendable _ in "UnavailableChatImage" }))
                        .environment(
                            \.openURL,
                            OpenURLAction { url in
                                if url.scheme == "gleam-preview", url.host == "open", row.type == "assistant" {
                                    preview(url.lastPathComponent)
                                    return .handled
                                }
                                return ["https", "http"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
                            })
                }
                if let images = row.images, !images.isEmpty {
                    ChatGallery(images: images, thread: thread)
                }
                if row.truncated == true {
                    Text("Open on Mac for the full message.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contextMenu {
                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = row.text }
                if let branch, row.type == "assistant", UUID(uuidString: row.turnId) != nil {
                    Button("Branch from here", systemImage: "arrow.triangle.branch") { branch(row.turnId) }
                }
            }
        }
    }
}

private struct UserBubble: View {
    let text: String
    var body: some View {
        Text(text).textSelection(.enabled)
            .padding(.horizontal, 16).padding(.vertical, 12)
            .background(.tint.opacity(0.11), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .padding(.leading, 32).frame(maxWidth: .infinity, alignment: .trailing)
    }
}

struct ChatPreview: Identifiable {
    let id: String
    let thread: String
}

private struct ChatGallery: View {
    @Environment(GleamStore.self) private var store
    let images: [ChatLine.Picture]
    let thread: String
    @State private var index = 0
    @State private var expanded: ChatPreview?

    var body: some View {
        VStack(spacing: 8) {
            TabView(selection: $index) {
                ForEach(images.indices, id: \.self) { page in
                    let image = images[page]
                    let target = ChatPreview(id: image.id, thread: thread)
                    if index == page {
                        PreviewContent(target: target, api: store.api, inline: true) {
                            expanded = target
                        }
                        .accessibilityLabel(image.label)
                        .tag(page)
                    } else {
                        Color.clear.tag(page)
                    }
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .frame(height: 330)
            .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 20))
            .clipShape(RoundedRectangle(cornerRadius: 20))
            if images.indices.contains(index) {
                HStack {
                    Text(images[index].label)
                    if images.count > 1 {
                        Spacer()
                        Text("\(index + 1) of \(images.count)").monospacedDigit()
                    }
                }
                .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .sheet(item: $expanded) { target in PhonePreview(target: target, api: store.api) }
    }
}

struct PhonePreview: View {
    let target: ChatPreview
    let api: GleamServer
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            PreviewContent(target: target, api: api)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Close", systemImage: "xmark") { dismiss() }
                    }
                }
        }
    }
}

private struct PreviewContent: View {
    let target: ChatPreview
    let api: GleamServer
    var inline = false
    var expand: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var html: String?
    @State private var picture: UIImage?
    @State private var issue: String?
    @State private var attempt = 0

    var body: some View {
        Group {
            if let picture {
                if let expand {
                    Button(action: expand) {
                        Image(uiImage: picture).resizable().scaledToFit()
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                } else {
                    Image(uiImage: picture).resizable().scaledToFit()
                }
            } else if let html {
                StandaloneReview(html: html)
            } else if let issue {
                ContentUnavailableView {
                    Label("Preview unavailable", systemImage: "doc")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try again") { attempt += 1 }.buttonStyle(.glass)
                }
            } else { ProgressView() }
        }
        .task(id: attempt) {
            guard picture == nil && html == nil else { return }
            issue = nil
            do {
                let response = try await api.attachment(thread: target.thread, id: target.id)
                try Task.checkCancellation()
                switch response {
                case .link(let url) where !inline:
                    dismiss()
                    openURL(url)
                case .html(let content) where !inline:
                    html = content
                case .picture(let data):
                    guard let image = UIImage(data: data),
                          let thumbnail = await image.byPreparingThumbnail(ofSize: CGSize(
                            width: inline ? 1200 : 4096, height: inline ? 1200 : 4096))
                    else { throw GleamError.invalid }
                    picture = thumbnail
                default: throw GleamError.invalid
                }
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }
}

// Standalone replies get neither the host bridge nor network access.
private struct StandaloneReview: UIViewRepresentable {
    let html: String
    // Give Apollo a usable storage origin inside this sheet's ephemeral store.
    private static let origin = URL(string: "https://preview.gleam.invalid/")!
    final class Coordinator: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            decisionHandler(url?.scheme == "about" || url == StandaloneReview.origin ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.useReviewAccents()
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        let policy = """
        <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; font-src data:; img-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'">
        """
        view.loadHTMLString(policy + html, baseURL: Self.origin)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
