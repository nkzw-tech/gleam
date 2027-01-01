import SwiftUI
import CryptoKit
import AVFoundation
import WebKit

struct ChatDetail: View {
    private static let historyInset: CGFloat = 18
    static let messagePlaceholder = "What’s your next idea?"

    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dismiss) private var dismiss
    @State private var actions = ChatActions()
    @State private var voice = VoiceInput()
    @State private var attachments = AttachmentPicker()
    @State private var missedSpeech = false
    @State private var choosingModel = false
    @State private var selection: ChatChoice?
    @State private var timeline: ChatTimeline
    @State private var checkedPrompt: String?
    @State private var promptUnavailable = false
    @State private var draft: PromptTarget
    @State private var creatingKey: String?
    @State private var follow = true
    @State private var scrolling = false
    @State private var historyGesture = false
    @State private var historyRequest: String?
    @State private var position = ScrollPosition(idType: String.self)
    @State private var nearHistory = false
    @State private var branching = false
    @State private var preview: ChatPreview?
    @State private var navigating = false
    @State private var reviewingChanges = false
    @State private var destination: String?
    @State private var inlineReview: String?
    @State private var promptSource = PromptSource()
    @State private var lift: SendLift?
    @State private var sentHere = Set<String>()
    @State private var confirmingStop = false
    @State private var refresh = 0
    @State private var stoppingTurn: String?
    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple
    @ScaledMetric(relativeTo: .body) private var lineHeight = 20
    @State private var typing = false
    let chat: Conversation
    let store: GleamStore
    let app: GleamApp?
    let replace: (Conversation) -> Void

    init(
        chat: Conversation, store: GleamStore, app: GleamApp? = nil,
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
            let pending = store.chatDrafts.values.filter {
                $0.item.threadID == chat.id && $0.discarded != true
                    && ($0.queued != nil || ($0.sent && $0.delivery != .started && previous == nil))
            }.max { $0.modified < $1.modified }
            _creatingKey = State(initialValue: pending?.id)
        }
    }

    private var isNew: Bool { chat.id.hasPrefix("new:") }
    // Verification gates sending a synced draft that may already have been sent
    // elsewhere. The editor always reads the durable local text, even on resume.
    private var verifyingBeforeSend: Bool {
        guard let row = store.chatDrafts[draft.key] else { return false }
        return checkedPrompt != draft.key && row.promptBase != nil && row.promptDirty != true && !row.message.isEmpty
    }
    private var pending: [ChatDraft] {
        let known = Set(timeline.items.compactMap(\.receipt))
        return store.chatDrafts.values.filter { row in
            guard row.discarded != true, row.id != draft.key else { return false }
            if isNew { return row.id == creatingKey }
            guard (row.recipient?.id ?? row.item.threadID) == chat.id else { return false }
            if row.queued != nil { return true }
            guard let receipt = row.receipt, row.sent, !known.contains(receipt) else { return false }
            return sentHere.contains(row.id)
                || (row.delivery != .started && row.modified.timeIntervalSinceNow > -86400)
        }.sorted { $0.modified < $1.modified }
    }

    private var currentChat: Conversation {
        var current = store.library.conversations?.first { $0.id == chat.id } ?? chat
        if timeline.loaded && !timeline.offline { current.active = timeline.active }
        return current
    }

    private var title: some View {
        VStack(spacing: 1) {
            HStack(spacing: 5) {
                if store.hasMultipleSessions || store.library.machines?.isEmpty == false {
                    let workspace = ChatWorkspace(store: store, machine: store.library.machine(for: currentChat.id))
                    Image(workspace.iconAsset).resizable().scaledToFit().frame(width: 16, height: 16).foregroundStyle(.secondary)
                        .accessibilityLabel(workspace.name)
                }
                Text(app?.title ?? currentChat.title).font(.headline).lineLimit(1)
            }
            if app == nil && !chat.project.isEmpty {
                Text(chat.project).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .foregroundStyle(.primary)
    }

    var body: some View {
        chatContent
            // SwiftUI can coalesce the inactive and active phases during a short lock.
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                refresh += 1
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
                refresh += 1
            }
            .task(id: phase == .active ? draft.key : nil) {
                await syncDraft()
            }
            .task(id: phase == .active ? refresh : nil) {
                await followConversation()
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

    private var chatContent: some View {
        transcript
            .background(Color(uiColor: .systemBackground))
            .navigationBarTitleDisplayMode(.inline)
            .navigationTitle(currentChat.title)
            .modifier(ChatDialogs(actions: actions, close: { dismiss() }))
            .toolbar(app == nil ? .visible : .hidden, for: .navigationBar)
            .toolbar(.hidden, for: .tabBar)
            .toolbar {
                chatToolbar
            }
            .onChange(of: preview?.id) { if preview != nil { inlineReview = nil } }
            .sheet(isPresented: $reviewingChanges) { ChangeSummary(timeline: timeline) }
            .sheet(isPresented: $navigating) {
                ThreadIndex(timeline: timeline) { destination = $0 }
            }
            .sheet(item: $preview) { target in
                PhonePreview(target: target, api: store.api, draft: draft)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if store.library.canControl(chat.id) {
                    promptBar
                } else {
                    Text("Read only").font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity).padding(.vertical, 12)
                }
            }
            .overlayPreferenceValue(SendTarget.self) { target in
                if let lift, !reduceMotion {
                    SendLiftOverlay(lift: lift, target: target) {
                        if self.lift?.key == lift.key { self.lift = nil }
                    }
                    .id(lift.key)
                    .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .onChange(of: reduceMotion) { if reduceMotion { lift = nil } }
            .onDisappear { lift = nil }
            .tint((store.chatAccent(chat, app: app) ?? accent).color)
            .onChange(of: timeline.items.last?.id) {
                if app != nil, timeline.items.last?.type == "assistant", !timeline.active {
                    Task { await store.refresh() }
                }
            }
            .onChange(of: timeline.active) { _, working in
                if app != nil && !working { Task { await store.refresh() } }
            }
    }

    @ToolbarContentBuilder
    private var chatToolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            if isNew || app != nil {
                title
            } else {
                Menu {
                    if timeline.canReviewChanges {
                        Button("Review changes", systemImage: "plus.forwardslash.minus") { reviewingChanges = true }
                    }
                    Button("Find in chat", systemImage: "text.magnifyingglass") { navigating = true }
                    if let context = timeline.insight?.context {
                        Menu(context.label, systemImage: "chart.pie") {
                            if let window = context.window { Text("Model window · \(window.formatted())") }
                            Text("Latest input · \(context.input.formatted())")
                            Text("Latest output · \(context.output.formatted())")
                            Text("Total across turns · \(context.total.formatted())")
                        }
                    }
                    ChatOptions(chat: currentChat, actions: actions, open: replace, close: { dismiss() })
                } label: {
                    title.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Chat options")
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            let links = currentChat.mockups ?? []
            if links.count > 1 {
                Menu("Reviews", systemImage: "doc.richtext") {
                    ForEach(links) { link in
                        Button(link.label) { preview = ChatPreview(id: link.id, thread: chat.id) }
                    }
                }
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

    private func syncDraft() async {
        guard phase == .active, !isNew, ChatMachine.owner(chat.id) == nil else { checkedPrompt = nil; return }
        let current = draft
        while !Task.isCancelled {
            let verified = await store.syncPrompt(current)
            if Task.isCancelled { return }
            promptUnavailable = !verified
            if verified { checkedPrompt = current.key }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        }
    }

    private func followConversation() async {
        guard phase == .active else { return }
        await timeline.restoreCache()
        // Coalesce unlock and activation before starting the foreground request.
        do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
        if isNew { typing = creatingKey == nil }
        var failures = 0
        while !Task.isCancelled {
            if let creatingKey {
                guard let entry = store.chatDrafts[creatingKey], entry.discarded != true,
                    entry.queued != nil || entry.sent
                else {
                    self.creatingKey = nil
                    if let entry = store.chatDrafts[creatingKey], entry.discarded != true {
                        draft = entry.item
                    }
                    return
                }
                await store.loadThreads()
                if store.chatDrafts[creatingKey]?.delivery == .rejected { return }
                if let receipt = store.chatDrafts[creatingKey]?.receipt,
                    let id = store.library.createdChats?[receipt],
                    let next = store.library.conversations?.first(where: { $0.id == id })
                {
                    replace(next)
                    return
                }
            } else if isNew {
                // The chat list stops refreshing while a draft is open.
                if app == nil { await store.loadThreads() }
                return
            } else {
                // A cancelled request can still own the loading flag on resume.
                // Wait for it to unwind instead of skipping this refresh for a poll interval.
                if timeline.loading || timeline.busy {
                    do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                    continue
                }
                await timeline.reload()
                if ChatMachine.owner(chat.id) != nil,
                   timeline.offline || store.library.machine(for: chat.id)?.online != true {
                    await store.loadThreads()
                }
                guard !Task.isCancelled else { return }
                if !timeline.offline && timeline.loaded,
                   timeline.unreadRevision != nil || (chat.readRevision == nil && store.unread(chat)) {
                    try? await store.setRead(chat, unread: false, revision: timeline.unreadRevision)
                }
                reconcileVisibleMessages()
            }
            if !isNew, !timeline.busy, timeline.active || pending.allSatisfy({ $0.delivery == .rejected }) {
                if await timeline.listenForChanges() { continue }
            }
            failures = timeline.offline ? min(failures + 1, 4) : 0
            let delay: Double
            if timeline.offline {
                delay = Double(2 << failures)
            } else {
                delay = timeline.active || !pending.isEmpty || creatingKey != nil ? 1.5 : 5.0
            }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        }
    }

    private func reconcileVisibleMessages() {
        let known = Set(timeline.items.compactMap(\.receipt))
        if timeline.loaded, !timeline.offline, !timeline.active,
           timeline.requests.isEmpty, timeline.waitingFor == nil {
            store.finishVisible(chat, receipts: known)
        }
        sentHere = sentHere.filter { key in
            guard let draft = store.chatDrafts[key] else { return false }
            return draft.receipt.map { !known.contains($0) } ?? true
        }
    }

    private var earlier: Bool { historyRequest != nil }

    private var prefetchCursor: String? {
        guard phase == .active, timeline.loaded, !timeline.offline, !timeline.busy,
              nearHistory || (!timeline.active && !typing && !voice.active) else { return nil }
        return timeline.cursor
    }

    private struct Edges: Equatable {
        let nearStart: Bool
        let pulled: Bool
        let end: Bool
    }

    private func reveal(_ target: String, using scroll: ScrollViewProxy) {
        historyRequest = nil
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.24)) {
            scroll.scrollTo(target, anchor: .top)
        }
    }

    private var transcript: some View {
        let liftReceipt = lift.flatMap { store.chatDrafts[$0.key]?.receipt }
        let following = follow && !earlier && !scrolling
        return ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if timeline.items.isEmpty && pending.isEmpty && timeline.requests.isEmpty && timeline.waitingFor == nil {
                        if isNew, let app {
                            VStack(spacing: 14) {
                                AppIcon(item: app, size: 56)
                                Text("What would you like to change?").font(.headline)
                            }
                            .frame(maxWidth: .infinity, minHeight: 144)
                        } else if isNew {
                            newChatModel
                                .frame(maxWidth: .infinity, minHeight: 270)
                        } else if !timeline.loaded {
                            ProgressView().frame(maxWidth: .infinity, minHeight: 240)
                        } else {
                            ContentUnavailableView(
                                timeline.offline ? "Mac unavailable" : "No messages",
                                systemImage: "bubble.left.and.bubble.right"
                            )
                            .frame(maxWidth: .infinity, minHeight: 270)
                        }
                    }
                    ForEach(ChatBlock.blocks(timeline.items)) { block in
                        ChatBlockView(block: block, liftReceipt: liftReceipt, working: timeline.active && timeline.waitingFor == nil && !timeline.offline && (timeline.turnId == nil || timeline.turnId == block.rows.first?.turnId), thread: chat.id, draft: draft, mockups: currentChat.mockups ?? [],
                                      inlineReview: $inlineReview, reveal: { reveal($0, using: scroll) }, preview: { preview = ChatPreview(id: $0, thread: chat.id) },
                                      attach: { reference in
                            guard store.library.canControl(chat.id) else { return }
                            store.updateReferences(draft, adding: reference)
                            typing = true
                        }, branch: app == nil && !branching && store.library.canControl(chat.id) ? { turn in
                            branching = true
                            Task {
                                defer { branching = false }
                                do {
                                    if let next = try await store.updateChat(chat, action: "branch", title: nil, turnID: turn) {
                                        replace(next)
                                    }
                                } catch { store.operationError = error.localizedDescription }
                            }
                        } : nil).id(block.id)
                    }
                    if let insight = timeline.insight {
                        ChatNotice(insight: insight, limits: timeline.limits)
                        if store.library.canControl(chat.id), insight.problem == "busy", !timeline.active,
                           let last = timeline.items.last(where: { $0.type == "user" }), !last.text.isEmpty {
                            PromptContent(store: store, draft: draft) { text in
                                if text.isEmpty {
                                    Button("Restore prompt") {
                                        guard store.flushPrompt(draft) else { return }
                                        store.editMessage(draft, text: last.text)
                                        typing = true
                                    }.buttonStyle(.glass)
                                }
                            }
                        }
                    }
                    ForEach(timeline.sharedQueue) { entry in
                        VStack(alignment: .trailing, spacing: 6) {
                            UserBubble(text: entry.text)
                            Text("Queued").font(.caption).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    ForEach(pending) { row in
                        VStack(alignment: .trailing, spacing: 6) {
                            if !row.files.isEmpty {
                                PromptFiles(files: row.files, root: store.disk.root)
                                if let progress = store.uploading[row.id] {
                                    ProgressView(value: progress).frame(width: 128).accessibilityLabel("Uploading attachments")
                                }
                            }
                            if !row.message.isEmpty || !row.references.isEmpty {
                                UserBubble(text: row.message, references: row.references, thread: chat.id, sending: lift?.key == row.id)
                            }
                            DeliveryLabel(draft: row, turnId: timeline.turnId)
                                .opacity(lift?.key == row.id ? 0 : 1)
                                .animation(.easeOut(duration: 0.1), value: lift == nil)
                            if row.delivery == .rejected {
                                PromptContent(store: store, draft: draft) { text in
                                    if text.isEmpty && store.chatDrafts[draft.key]?.references.isEmpty != false && store.chatDrafts[draft.key]?.files.isEmpty != false {
                                        Button("Edit message") {
                                            if store.restoreRejected(row, into: draft) {
                                                creatingKey = nil
                                                typing = true
                                                refresh += 1
                                            }
                                        }.buttonStyle(.glass)
                                    } else {
                                        Button("Copy message") { UIPasteboard.general.string = row.message }.buttonStyle(.glass)
                                    }
                                }
                            } else if store.deliveryErrors[row.id] != nil {
                                Button("Retry") { store.flush(row.id) }.buttonStyle(.glass)
                            }
                        }.frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    ForEach(timeline.requests) { request in
                        RequestCard(request: request, timeline: timeline, thread: chat.id) { refresh += 1 }
                            .disabled(!store.library.canControl(chat.id))
                    }
                    if let wait = timeline.waitingFor, !timeline.offline {
                        Text(wait.message).font(.subheadline.italic()).foregroundStyle(.secondary)
                    } else if timeline.active && timeline.requests.isEmpty && !timeline.offline && timeline.insight?.compacting == nil {
                        Text(timeline.insight?.retry ?? "Working…")
                            .font(.subheadline.italic())
                            .foregroundStyle(.secondary)
                            .modifier(ChatTextShimmer())
                    }
                    Color.clear.frame(height: 1).id("last")
                }
                .scrollTargetLayout()
                .padding(.horizontal, 18)
                .frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
            .contentMargins(.top, Self.historyInset, for: .scrollContent)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(following ? .bottom : nil, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .scrollPosition($position, anchor: .top)
            .task(id: prefetchCursor, priority: .utility) {
                guard let key = prefetchCursor else { return }
                if !nearHistory {
                    do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                }
                guard key == timeline.cursor else { return }
                await timeline.prefetchHistory()
            }
            .onDisappear { timeline.cancelHistory() }
            .onChange(of: phase) {
                if phase != .active {
                    historyRequest = nil
                    timeline.cancelHistory()
                }
            }
            .overlay(alignment: .top) {
                if earlier {
                    HistoryProgress().frame(height: Self.historyInset)
                } else if timeline.historyFailed && nearHistory && !scrolling {
                    Button("Retry earlier messages") { historyRequest = timeline.cursor }
                        .font(.caption).frame(height: Self.historyInset)
                }
            }
            .task(id: historyRequest) {
                guard let request = historyRequest else { return }
                defer { if !Task.isCancelled { historyRequest = nil } }
                guard phase == .active, !scrolling, timeline.cursor == request else { return }
                let first = timeline.items.first?.key
                await timeline.loadEarlier()
                // Keep the same message at the top in the insertion transaction.
                // Correcting the offset after measuring the new height flashes the older page.
                if let first, first != timeline.items.first?.key, !Task.isCancelled,
                   historyRequest == request, !scrolling, !follow {
                    position.scrollTo(id: first, anchor: .top)
                }
            }
            .onScrollPhaseChange { _, next, context in
                let geometry = context.geometry
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                if next == .tracking || next == .interacting {
                    historyRequest = nil
                    historyGesture = next == .interacting && timeline.loaded && abs(offset) > 8
                }
                if next == .idle {
                    if scrolling && !earlier && phase == .active {
                        follow = geometry.contentSize.height - geometry.visibleRect.maxY < 100
                        // Reveal at most one page per gesture, after rubber-banding settles.
                        if historyGesture, offset <= 8, let cursor = timeline.cursor {
                            nearHistory = true
                            historyRequest = cursor
                        }
                    }
                    historyGesture = false
                }
                scrolling = next == .tracking || next == .interacting || next == .decelerating
            }
            .onScrollGeometryChange(for: Edges.self) { geometry in
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                return Edges(nearStart: offset < 480, pulled: offset < -12,
                      end: geometry.contentSize.height - geometry.visibleRect.maxY < 100)
            } action: { old, edges in
                if scrolling || !edges.nearStart { nearHistory = edges.nearStart }
                if scrolling && edges.pulled && timeline.loaded { historyGesture = true }
                // Only a scroll gesture can opt out of following. New rows and keyboard
                // changes can move the bottom before the scroll view has laid them out.
                if !earlier && phase == .active && (scrolling || edges.end) { follow = edges.end }
            }
            .onChange(of: destination) {
                guard let destination else { return }
                historyRequest = nil
                follow = false
                scroll.scrollTo(destination, anchor: .top)
                self.destination = nil
            }
            .onChange(of: timeline.items.last?.key) { _, _ in
                if following { scroll.scrollTo("last", anchor: .bottom) }
            }
            .onChange(of: timeline.sharedQueue.count) { if following { scroll.scrollTo("last", anchor: .bottom) } }
            .onChange(of: pending.count) { if following { scroll.scrollTo("last", anchor: .bottom) } }
            .onChange(of: timeline.waitingFor) { if following { scroll.scrollTo("last", anchor: .bottom) } }
            .onChange(of: timeline.requests.first?.id) {
                if following { scroll.scrollTo("last", anchor: .bottom) }
            }
            .onChange(of: typing) { if typing && following { scroll.scrollTo("last", anchor: .bottom) } }
            .overlay(alignment: .bottom) {
                if !follow && !timeline.items.isEmpty {
                    Button("Latest message", systemImage: "arrow.down") {
                        historyRequest = nil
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
                    guard store.flushPrompt(target) else { return }
                    let original = store.promptText(target)
                    let gap = original.last.map { $0.isWhitespace ? "" : " " } ?? ""
                    store.editMessage(target, text: original + gap + words)
                }
            }
        } label: {
            Group {
                if voice.phase == .preparing || voice.phase == .finishing {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: voice.active ? "stop.circle.fill" : (missedSpeech ? "mic.slash" : "mic"))
                        .font(.title3).foregroundStyle(voice.active ? Color.red : Color.secondary)
                }
            }
            .frame(width: 40, height: lineHeight + 18)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.warning, trigger: voice.missed)
        .task(id: voice.missed) {
            guard voice.missed != 0 else { return }
            missedSpeech = true
            AccessibilityNotification.Announcement("No speech detected").post()
            try? await Task.sleep(for: .milliseconds(850))
            if !Task.isCancelled { missedSpeech = false }
        }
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

    private func composerText(_ value: String) -> String {
        if voice.preview.isEmpty { return value }
        return value + (value.isEmpty || value.last?.isWhitespace == true ? "" : " ") + voice.preview
    }

    private var models: [ChatModel] { store.library.models(for: chat) }
    private var reportedChoice: ChatChoice? {
        if isNew { return (models.first { $0.id == chat.model } ?? models.first(where: \.isDefault) ?? models.first)?.choice() }
        let current = store.library.conversations?.first { $0.id == chat.id } ?? chat
        guard let id = current.model else { return nil }
        return ChatChoice(model: id, effort: current.effort, fast: current.fast == true)
    }
    private var activeChoice: ChatChoice? { selection ?? reportedChoice }

    @ViewBuilder private var newChatModel: some View {
        if let model = models.first(where: { $0.id == activeChoice?.model }) {
            Button { choosingModel = true } label: {
                HStack(spacing: 8) {
                    Text(model.agent == "claude" ? "Claude Code" : "Codex").fontWeight(.medium)
                    Text(model.family).foregroundStyle(.secondary)
                    Image(systemName: "chevron.up.chevron.down").font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 6).frame(minHeight: 34)
            }
            .buttonStyle(.glass)
            .foregroundStyle(.primary)
            .accessibilityIdentifier("new-chat-model")
            .accessibilityHint("Choose an agent, model and reasoning effort")
            .disabled(store.readOnly)
        } else if store.loadingThreads {
            ProgressView("Loading models")
        } else {
            Button("Reload models", systemImage: "arrow.clockwise") {
                Task { await store.loadThreads() }
            }.buttonStyle(.glass)
        }
    }

    private var attachmentMenu: some View {
        let choice = activeChoice
        let model = models.first { $0.id == choice?.model }
        let claude = (choice?.model ?? chat.id).hasPrefix("claude:")
        let agent = claude ? "Claude Code" : "Codex"
        return AttachmentMenu(picker: attachments, draft: draft, store: store, height: lineHeight + 18) {
            if !models.isEmpty || choice != nil {
                Button { choosingModel = true } label: {
                    Label(model.map { agent + " · " + $0.family } ?? agent, image: claude ? "claude" : "codex")
                }
                .disabled(models.isEmpty)
            }
        }
        .accessibilityValue([agent, model?.name ?? choice?.model, choice?.effort.map(effortLabel),
            choice?.fast == true ? "1.5× speed" : nil].compactMap { $0 }.joined(separator: ", "))
        .disabled(creatingKey != nil || store.readOnly || voice.active || !store.library.canControl(chat.id))
        .onChange(of: reportedChoice) { _, current in
            if !isNew, current == selection { selection = nil }
        }
        .sheet(isPresented: $choosingModel) {
            ChatModelSheet(models: models, choice: choice) {
                selection = !isNew && $0 == reportedChoice ? nil : $0
            }
            .tint((store.chatAccent(chat, app: app) ?? accent).color)
        }
    }

    private func composerAction(_ value: String, overLimit: Bool) -> some View {
        let hasFiles = store.chatDrafts[draft.key]?.files.isEmpty == false
        let stop = timeline.active && !hasFiles && value.isEmpty && timeline.turnId != nil && !timeline.offline
        let disabled = stop ? timeline.busy :
            (voice.active || creatingKey != nil || overLimit || attachments.loading || (!hasFiles && value.allSatisfy(\.isWhitespace)))
        let color = (store.chatAccent(chat, app: app) ?? accent).color
        let diameter = max(38, lineHeight + 18)
        return Button {
            if stop {
                stoppingTurn = timeline.turnId
                confirmingStop = true
                return
            }
            let key = draft.key
            if let selection, !models.contains(where: { $0.id == selection.model && $0.choice(selection.effort, fast: selection.fast) == selection }) {
                store.operationError = "That model or effort is unavailable. Choose another before sending."
                return
            }
            guard store.send(draft, from: app, choice: isNew ? activeChoice : selection) else { return }
            lift = reduceMotion || hasFiles ? nil : promptSource.capture(key: key, text: value, bubble: store.chatDrafts[key]?.references.isEmpty == true)
            sentHere.insert(key)
            if isNew {
                creatingKey = key
                typing = false
            }
            draft = chat.draft
            follow = true
            refresh += 1
        } label: {
            // Keep both glyphs mounted. Replacing an SF Symbol can slide it
            // in even when the surrounding button has an identity transition.
            ZStack {
                Circle().fill(disabled ? color.opacity(0.13) : color)
                Image(systemName: "arrow.up").opacity(stop ? 0 : 1)
                Image(systemName: "stop.fill").opacity(stop ? 1 : 0)
            }
            .font(.body.bold())
            .foregroundStyle(disabled ? color.opacity(0.65) : Color.white)
            .frame(width: diameter, height: diameter)
            .contentShape(Circle())
        }
        .buttonStyle(ComposerButtonStyle())
        .accessibilityLabel(stop ? "Stop turn" : "Send message")
        .disabled(disabled || verifyingBeforeSend || !store.library.canControl(chat.id) || store.library.machine(for: chat.id)?.online == false)
        .transaction {
            $0.animation = nil
            $0.disablesAnimations = true
        }
    }

    private struct ComposerButtonStyle: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label.opacity(configuration.isPressed ? 0.8 : 1)
        }
    }

    private var promptBar: some View {
        let references = store.chatDrafts[draft.key]?.references ?? []
        let limit = ChatDraft.promptByteLimit(with: references)
        return PromptContent(store: store, draft: draft) { text in
            composer(text, references: references, overLimit: text.utf8.count > limit)
        }
        .onChange(of: phase) { if phase != .active { store.flushPrompt(draft) } }
        .onChange(of: typing) { if !typing { store.flushPrompt(draft) } }
        .onDisappear { _ = store.flushPrompt(draft) }
    }

    private func composer(_ text: String, references: [ChatReference], overLimit: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: 27, style: .continuous)
        return VStack(spacing: 8) {
            if let machine = store.library.machine(for: chat.id), !machine.online {
                Button("\(machine.name) offline · Retry") { refresh += 1 }.font(.footnote)
            } else if timeline.offline {
                Button(timeline.issue ?? "Mac offline · Retry") { refresh += 1 }.font(.footnote)
            }
            if verifyingBeforeSend && promptUnavailable {
                Button("Use offline draft") { checkedPrompt = draft.key }.font(.footnote)
            }
            if store.chatDrafts[draft.key]?.promptConflict != nil {
                Button("Restore conflicting draft") { store.restorePrompt(draft) }.font(.footnote)
            }
            if overLimit {
                Text("Keep the message and references under 32 KB.").font(.footnote)
            }
            VStack(spacing: 4) {
                if let files = store.chatDrafts[draft.key]?.files, !files.isEmpty {
                    PromptFiles(files: files, root: store.disk.root) { id in
                        store.updateFiles(draft, removing: id)
                    }.padding(.horizontal, 5).padding(.top, 4)
                }
                if !references.isEmpty {
                    ReferenceStrip(references: references, thread: chat.id) { id in
                        store.updateReferences(draft, removing: id)
                    }
                    .padding(.horizontal, 5).padding(.top, 4)
                }
                HStack(alignment: .bottom, spacing: 5) {
                    attachmentMenu
                    PromptTextView(source: promptSource, sending: lift != nil, text: composerText(text), placeholder: voicePlaceholder, focused: $typing,
                                   editable: creatingKey == nil && !voice.active, paste: { image in
                        guard !store.readOnly, store.library.canControl(chat.id) else { return }
                        attachments.add(to: draft, store: store) { _, root in
                            try await PromptFile.picture(image, root: root)
                        }
                    }) { text in
                        if !voice.active { store.typePrompt(draft, text: text) }
                    }
                    microphone
                    composerAction(text, overLimit: overLimit)
                }
                .buttonBorderShape(.circle)
            }
            .padding(7)
            .glassEffect(.regular, in: shape)
            // Keep the transcript out of the typing surface during keyboard transitions.
            .background(Color(uiColor: .systemBackground), in: shape)
        }
        .frame(maxWidth: 720)
        .padding(.horizontal, 14).padding(.vertical, 8)
    }
}

// Only the composer and any recovery controls need to observe keystrokes.
private struct PromptContent<Content: View>: View {
    let store: GleamStore
    let draft: PromptTarget
    @ViewBuilder let content: (String) -> Content

    var body: some View { content(store.promptText(draft)) }
}

// UIKit owns selection, marked text and scrolling. Re-rendering the chat must
// never reassign the editor’s own keystrokes or reveal the caret during a drag.
private struct PromptTextView: UIViewRepresentable {
    let source: PromptSource
    let sending: Bool
    let text: String
    let placeholder: String
    @Binding var focused: Bool
    let editable: Bool
    let paste: (UIImage) -> Void
    let onChange: (String) -> Void

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: PromptTextView
        let hint = UILabel()
        init(_ parent: PromptTextView) { self.parent = parent }

        func textViewDidChange(_ view: UITextView) {
            hint.isHidden = view.hasText
            parent.onChange(view.text)
        }
        func textViewDidBeginEditing(_ view: UITextView) {
            if !parent.focused { parent.focused = true }
        }
        func textViewDidEndEditing(_ view: UITextView) {
            if parent.focused { parent.focused = false }
        }

        // Changing isEditable on a focused UITextView resigns first responder.
        // UIKit asks SwiftUI for the next responder, which re-enters updateUIView
        // if we do this synchronously during the first send.
        private var updateScheduled = false
        func updateFocus(_ view: UITextView) {
            guard !updateScheduled, view.isEditable != parent.editable ||
                view.isFirstResponder != (parent.focused && parent.editable) else { return }
            updateScheduled = true
            DispatchQueue.main.async { [weak self, weak view] in
                guard let self, let view else { return }
                self.updateScheduled = false
                let editable = self.parent.editable
                if view.isEditable != editable { view.isEditable = editable }
                if editable && self.parent.focused {
                    if !view.isFirstResponder && view.window != nil { view.becomeFirstResponder() }
                } else if view.isFirstResponder {
                    view.resignFirstResponder()
                }
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = PromptEditor()
        view.pasteImage = { [weak delegate = context.coordinator] in delegate?.parent.paste($0) }
        view.delegate = context.coordinator
        source.editor = view
        view.accessibilityIdentifier = "chat-input"
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(top: 9, left: 0, bottom: 9, right: 0)
        view.contentInsetAdjustmentBehavior = .never
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let hint = context.coordinator.hint
        hint.font = view.font
        hint.adjustsFontForContentSizeCategory = true
        hint.textColor = .placeholderText
        hint.isAccessibilityElement = false
        hint.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hint)
        NSLayoutConstraint.activate([
            hint.leadingAnchor.constraint(equalTo: view.frameLayoutGuide.leadingAnchor),
            hint.trailingAnchor.constraint(equalTo: view.frameLayoutGuide.trailingAnchor),
            hint.topAnchor.constraint(equalTo: view.frameLayoutGuide.topAnchor, constant: 9)
        ])
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if view.text != text && view.markedTextRange == nil { view.text = text }
        coordinator.updateFocus(view)
        if coordinator.hint.text != placeholder {
            coordinator.hint.text = placeholder
            view.accessibilityLabel = placeholder
        }
        coordinator.hint.isHidden = view.hasText || sending
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, width.isFinite, let font = view.font else { return nil }
        let height = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min(height, ceil(font.lineHeight * 7) + 18))
    }
}

private struct ChangeSummary: View {
    let timeline: ChatTimeline
    @Environment(\.dismiss) private var dismiss
    @State private var groups: [ChangeGroup]?
    @State private var failed = false

    private func refresh() async {
        failed = false
        do { groups = try await timeline.changes() }
        catch { failed = true }
    }

    var body: some View {
        NavigationStack {
            List {
                if failed {
                    Button("Try again") { Task { await refresh() } }
                }
                if let groups {
                    ForEach(groups.reduce(into: [String]()) { labels, group in
                        if labels.last != group.label { labels.append(group.label) }
                    }, id: \.self) { label in
                        Section(label) {
                            ForEach(groups.filter { $0.label == label }) { group in
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(group.scope == "working" ? "Uncommitted" : "Chat commits")
                                        Text(group.count == 1 ? "1 file" : "\(group.count) files")
                                            .font(.subheadline).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text("+\(group.additions)").foregroundStyle(.green)
                                    Text("−\(group.deletions)").foregroundStyle(.red)
                                }.monospacedDigit()
                            }
                        }
                    }
                }
            }
            .overlay {
                if !failed {
                    if let groups {
                        if groups.isEmpty { ContentUnavailableView("No changes", systemImage: "checkmark") }
                    } else { ProgressView() }
                }
            }
            .navigationTitle("Changes").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close", systemImage: "xmark") { dismiss() } }
            .task { await refresh() }
            .refreshable { await refresh() }
        }
    }
}

// Keep the spinner out of the scroll layout and skip it for warm pages.
private struct HistoryProgress: View {
    @State private var visible = false
    var body: some View {
        Color.clear
            .overlay {
                if visible {
                    ProgressView().controlSize(.small)
                        .accessibilityLabel("Loading earlier messages")
                }
            }
            .allowsHitTesting(false)
            .task {
                do { try await Task.sleep(for: .milliseconds(120)) } catch { return }
                visible = true
            }
    }
}

private struct ThreadIndex: View {
    let timeline: ChatTimeline
    let choose: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var activity = false
    @State private var searching = false
    var body: some View {
        NavigationStack {
            List {
                Picker("Show", selection: $activity) {
                    Text("Messages").tag(false)
                    Text("Activity").tag(true)
                }.pickerStyle(.segmented)
                if !query.isEmpty && timeline.visuals.contains(where: { $0.searchText == nil }) {
                    if searching { ProgressView("Searching visuals") }
                    else { Text("Some visuals couldn’t be searched.").foregroundStyle(.secondary) }
                }
                if timeline.cursor != nil {
                    Button("Search earlier messages") { Task { await timeline.loadEarlier() } }
                        .disabled(timeline.loadingEarlier)
                }
                ForEach(ChatBlock.blocks(timeline.items)) { block in
                    ForEach(block.rows.filter { row in
                        (query.isEmpty ? (activity || row.type == "user") : row.searchMatch(query) != nil)
                            && activity == block.activity
                    }, id: \.key) { line in
                        Button { choose(block.id); dismiss() } label: {
                            Label(line.searchMatch(query) ?? line.text, systemImage: line.type == "agent" ? "person.2" : activity ? "list.bullet" :
                                    line.type == "user" ? "person" : "bubble.left")
                                .foregroundStyle(.primary).lineLimit(3)
                        }
                    }
                }
            }.navigationTitle("Find in chat").navigationBarTitleDisplayMode(.inline)
                .searchable(text: $query, prompt: "Search messages and visuals")
                .task(id: query.isEmpty || timeline.offline ? [] : timeline.visuals.compactMap(\.searchKey)) {
                    guard !query.isEmpty && !timeline.offline else { searching = false; return }
                    searching = true
                    await timeline.loadVisuals()
                    if !Task.isCancelled { searching = false }
                }
                .toolbar { Button("Close", systemImage: "xmark") { dismiss() } }
        }
    }
}

private struct ChatBlock: Identifiable {
    let id: String
    var rows: [ChatLine]
    var activity: Bool { rows[0].standalone != true && (rows[0].type == "activity" || rows[0].type == "agent") }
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
    let liftReceipt: String?
    let working: Bool
    let thread: String
    let draft: PromptTarget
    let mockups: [DesktopMockup]
    @Binding var inlineReview: String?
    let reveal: (String) -> Void
    @Environment(GleamStore.self) private var store
    let preview: (String) -> Void

    let attach: (ChatReference) -> Void

    @ViewBuilder private func card(_ link: ChatLine.Preview, label: String, video: Bool = false) -> some View {
        if link.kind == "widget" {
            let target = block.id + ":" + link.id
            ChatWidgetCard(handle: link.id, thread: thread, title: label) { reveal(target) }.id(target)
        } else if link.kind == "page", link.presentation == "inline" {
            InlineVisual(target: ChatPreview(id: link.id, thread: thread), api: store.api, initialHeight: link.height)
                .accessibilityLabel(label)
                .id(block.id + ":" + link.id)
        } else {
            mediaCard(link, label: label, video: video)
        }
    }

    private func mediaCard(_ link: ChatLine.Preview, label: String, video: Bool) -> some View {
        let key = block.id + ":" + link.id
        let workspace = link.presentation == "workspace"
        let automatic = link.presentation == "card"
        let visible = !workspace && (automatic || inlineReview == key)
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button { if video { inlineReview = visible ? nil : key } else { preview(link.id) } } label: {
                    Label(label, systemImage: video ? "play.rectangle" : "rectangle.on.rectangle")
                        .font(.subheadline.weight(.medium)).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                if !workspace && !automatic {
                    Button(visible ? "Hide" : video ? "Play" : "Preview") { inlineReview = visible ? nil : key }
                        .buttonStyle(.glass).controlSize(.small)
                }
                if !video { Button("Expand", systemImage: "arrow.up.left.and.arrow.down.right") { preview(link.id) }
                    .labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(Rectangle()) }
            }.padding(.leading, 14).padding(.trailing, 4).padding(.vertical, 4)
            if visible && video {
                ChatMovie(thread: thread, id: link.id).frame(height: 240)
            } else if visible {
                PreviewContent(target: ChatPreview(id: link.id, thread: thread), api: store.api,
                               draft: draft, onAdded: { inlineReview = nil }, inChat: true)
                    .frame(maxWidth: .infinity).frame(height: 490)
            }
        }
        .background(Color(uiColor: .secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
        .id(key)
        .onChange(of: visible) { if visible { reveal(key) } }
    }
    let branch: ((String) -> Void)?
    var body: some View {
        let row = block.rows[0]
        let links = (row.previews ?? []) + mockups.filter { link in
            row.previews?.contains(where: { $0.id == link.id }) != true
        }.map { ChatLine.Preview(id: $0.id, label: $0.label, kind: "page") }
        if row.type == "user" {
            let sent = row.receipt.flatMap { receipt in store.chatDrafts.values.first { $0.receipt == receipt } }
            if let sent, !sent.files.isEmpty {
                PromptFiles(files: sent.files, root: store.disk.root)
            } else if let images = row.images, !images.isEmpty {
                ChatGallery(images: images, thread: thread) { index in
                    attach(.image(images[index], index: index, count: images.count, source: row.text))
                }
            }
            if let sent, !sent.files.isEmpty || sent.outgoingMessage == row.text {
                if !sent.message.isEmpty || !sent.references.isEmpty {
                    UserBubble(text: sent.message, references: sent.references, thread: thread, sending: sent.receipt == liftReceipt)
                }
            } else if !row.text.isEmpty {
                UserBubble(text: row.text, sending: liftReceipt != nil && row.receipt == liftReceipt)
            }
        } else if row.standalone == true {
            Text(row.text).font(.subheadline).foregroundStyle(.secondary)
        } else if row.type == "activity", block.rows.count == 1, !row.failed, row.failure == nil {
            ActionLine(line: row, thread: thread, working: working, attach: attach, reveal: reveal)
                .font(.subheadline).foregroundStyle(.secondary)
        } else if block.activity {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    expanded.toggle()
                } label: {
                    Label(block.rows.count == 1 ? (row.type == "agent" ? row.text : "1 action") : "\(block.rows.count) actions", systemImage: block.rows.contains { $0.type == "agent" } ? "person.2" : "list.bullet")
                        .modifier(RunningAction(active: working && !expanded && block.rows.contains(where: { $0.running })))
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
                .onChange(of: expanded) { if expanded { reveal(block.id) } }
                if expanded {
                    ForEach(block.rows, id: \.key) { line in
                        if line.type == "agent" {
                            Label(line.text, systemImage: "person.2").foregroundStyle(.primary).textSelection(.enabled)
                        } else {
                            ActionLine(line: line, thread: thread, working: working, attach: attach, reveal: reveal)
                        }
                    }
                }
            }.font(.subheadline).foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                if row.type == "assistant", let match = row.text.wholeMatch(of: #/\[([^\]\n]+)\]\(gleam-preview:\/\/open\/([a-f0-9]{64})\)/#) {
                    if let link = links.first(where: { $0.id == String(match.2) }) {
                        card(link, label: String(match.1), video: link.kind == "video")
                    } else {
                        Button { preview(String(match.2)) } label: {
                            Label(String(match.1), systemImage: "rectangle.on.rectangle")
                                .frame(maxWidth: .infinity, alignment: .leading).padding(8)
                        }.buttonStyle(.glass)
                    }
                } else if !row.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ForEach(Array(row.parts(links).enumerated()), id: \.offset) { _, part in
                        switch part {
                        case .preview(let link):
                            card(link, label: link.label, video: link.kind == "video")
                        case .markdown(let markdown):
                            ReplyMarkdown(text: markdown, streaming: working && row.type == "assistant")
                                .environment(
                                    \.openURL,
                                    OpenURLAction { url in
                                        if url.scheme == "gleam-preview", url.host == "open", row.type == "assistant" {
                                            let id = url.lastPathComponent
                                            if row.previews?.contains(where: { $0.id == id && $0.kind == "widget" }) == true {
                                                reveal(block.id + ":" + id)
                                            } else if row.previews?.contains(where: { $0.id == id && $0.kind == "video" }) == true {
                                                inlineReview = block.id + ":" + id
                                            } else { preview(id) }
                                            return .handled
                                        }
                                        return ["https", "http"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
                                    })
                            if row.type == "assistant" { ReplyExtras(markdown: markdown) }
                        }
                    }
                }
                if row.running, working, row.images?.isEmpty == false {
                    Text("Generating image…").modifier(ChatTextShimmer())
                } else if let images = row.images, !images.isEmpty {
                    ChatGallery(images: images, thread: thread) { index in
                        let source = ChatReference.reply(row).excerpt.trimmingCharacters(in: .whitespacesAndNewlines)
                        attach(.image(images[index], index: index, count: images.count, source: source))
                    }
                }
                if row.truncated == true {
                    Text("Open on Mac for the full message.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contextMenu {
                if store.library.canControl(thread), !row.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Button("Ask about this", systemImage: "bubble.and.pencil") { attach(.reply(row)) }
                }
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
    var references: [ChatReference] = []
    var thread = ""
    var sending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ReferenceStrip(references: references, thread: thread)
            if sending {
                Text(text).opacity(0).anchorPreference(key: SendTarget.self, value: .bounds) { $0 }
            } else {
                Text(text).textSelection(.enabled)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .background(.tint.opacity(sending && references.isEmpty ? 0 : 0.11), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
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
    let ask: (Int) -> Void
    @State private var index = 0
    @State private var expanded: ChatPreview?

    var body: some View {
        VStack(spacing: 8) {
            TabView(selection: $index) {
                ForEach(images.indices, id: \.self) { page in
                    let image = images[page]
                    let target = ChatPreview(id: image.id, thread: thread)
                    if index == page {
                        PreviewContent(target: target, api: store.api, inline: true, imageLabel: image.label) {
                            expanded = target
                        }
                        .id(image.id)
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
        .sheet(item: $expanded) { _ in
            MediaGallery(photos: images, thread: thread, index: $index, ask: ask)
        }
    }
}

struct PhonePreview: View {
    let target: ChatPreview
    let api: GleamServer
    var draft: PromptTarget?
    var onAdded: (() -> Void)?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            PreviewContent(target: target, api: api, draft: draft, onAdded: onAdded)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Close", systemImage: "xmark") { dismiss() }
                    }
                }
        }
    }
}

private struct InlineVisual: View {
    let target: ChatPreview
    let api: GleamServer
    let initialHeight: Int?
    @State private var measured: CGFloat?

    var body: some View {
        PreviewContent(target: target, api: api, inChat: true, onHeight: { measured = $0 })
            .frame(maxWidth: .infinity)
            .frame(height: measured ?? CGFloat(initialHeight ?? 180))
    }
}

private struct PreviewContent: View {
    let target: ChatPreview
    let api: GleamServer
    var draft: PromptTarget?
    var onAdded: (() -> Void)?
    @Environment(GleamStore.self) private var store
    var inChat = false
    var onHeight: ((CGFloat) -> Void)?
    var inline = false
    var imageLabel = "Image"
    var expand: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var html: (String, URL)?
    @State private var picture: UIImage?
    @State private var cached = false
    @State private var canOpenOffline = false
    @State private var adding = false
    @State private var added = false
    @State private var addError: String?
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
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(imageLabel)
                    .accessibilityIdentifier("chat-image-" + imageLabel)
                } else {
                    Image(uiImage: picture).resizable().scaledToFit()
                }
            } else if let html {
                ReviewPage(target: target, offline: cached, html: html.0, file: html.1, draft: draft, onAdded: onAdded, inChat: inChat, onHeight: onHeight)
            } else if let issue {
                ContentUnavailableView {
                    Label("Preview unavailable", systemImage: "doc")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try again") { cached = false; attempt += 1 }.buttonStyle(.glass)
                    if !inline && !cached && canOpenOffline {
                        Button("Open downloaded copy") { cached = true; attempt += 1 }
                    }
                }
            } else { ProgressView() }
        }
        .toolbar {
            if !inChat, !inline, !cached, !store.readOnly, store.library.canControl(target.thread), let html {
                ToolbarItem(placement: .topBarLeading) {
                    if added && !store.ownsLibrary {
                        Button("Use apps from " + store.workspaceName) {
                            do { try Pairing.select(store.api.namespace) }
                            catch { store.operationError = error.localizedDescription }
                        }
                    } else {
                        installButton(html.1)
                    }
                }
            }
        }
        .alert("Couldn’t add app", isPresented: Binding(get: { addError != nil }, set: { if !$0 { addError = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(addError ?? "") }
        .task(id: attempt) {
            await load()
        }
    }

    private func installButton(_ file: URL) -> some View {
        Button {
            adding = true
            Task {
                defer { adding = false }
                do {
                    let version = String(file.lastPathComponent.suffix(64))
                    let page = try await api.chat(ChatQuery(thread: target.thread, version: version,
                                                           action: "addApp", preview: target.id))
                    guard let installation = page.installedApp else { throw GleamError.invalid }
                    await store.refresh()
                    store.recordOrigin(appID: installation.id, revision: installation.revision, thread: target.thread)
                    added = true
                    if let app = store.library.items.first(where: {
                        $0.id == installation.id && $0.revision == installation.revision
                    }) { _ = await store.download(app) }
                } catch { addError = error.localizedDescription }
            }
        } label: {
            Label("Add to Apps", systemImage: added ? "checkmark" : "plus")
                .labelStyle(.titleAndIcon)
        }.disabled(adding || added)
            .accessibilityLabel(added ? "Added to Apps" : "Add to Apps")
    }

    private func load() async {
        guard picture == nil && html == nil else { return }
        issue = nil
        do {
            let response = try await api.attachment(thread: target.thread, id: target.id, offline: cached)
            try Task.checkCancellation()
            switch response {
            case .link(let url) where !inline:
                dismiss()
                openURL(url)
            case .html(let content, let key) where !inline:
                html = (content, store.disk.root.appending(path: "review-choices").appending(path: key))
            case .picture(let data):
                guard let image = UIImage(data: data),
                      let thumbnail = await image.byPreparingThumbnail(ofSize: CGSize(
                        width: inline ? 1200 : 4096, height: inline ? 1200 : 4096))
                else { throw GleamError.invalid }
                picture = thumbnail
            default: throw GleamError.invalid
            }
        } catch {
            if !Task.isCancelled {
                canOpenOffline = error is URLError
                if case GleamError.http(let code) = error { canOpenOffline = code >= 500 }
                issue = error.localizedDescription
            }
        }
    }
}

// A local edit survives dismissal and a failed write. Never overwrite a
// different desktop revision when reconnecting with unsent phone changes.
@MainActor @Observable private final class ReviewSync {
    var ready = false
    var notice: String?
    private var sending = false
    private var enabled = false

    private func hash(_ bytes: Data?) -> String {
        SHA256.hash(data: bytes ?? Data("null".utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func open(file: URL, target: ChatPreview, api: GleamServer, sync: Bool) async {
        defer { ready = true }
        guard sync else { return }
        enabled = true
        let local = try? Data(contentsOf: file)
        let base = try? String(contentsOf: file.appendingPathExtension("base"), encoding: .utf8)
        if local != nil && hash(local) != (base ?? hash(nil)) {
            await push(file: file, target: target, api: api)
            return
        }
        do {
            let page = try await api.chat(ChatQuery(thread: target.thread, version: String(file.lastPathComponent.suffix(64)),
                                                  action: "reviewChoices", preview: target.id, previewOffset: 0, largeHTML: true))
            let bytes = page.choices.map { Data($0.utf8) }
            guard let version = page.version, hash(bytes) == version else { throw GleamError.invalid }
            guard (try? Data(contentsOf: file)) == local else { return }
            if let bytes {
                _ = try JSONDecoder().decode(ReviewExport.self, from: bytes)
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try bytes.write(to: file, options: [.atomic, .completeFileProtection])
            } else if local != nil { try FileManager.default.removeItem(at: file) }
            if bytes != nil || base != nil {
                try version.write(to: file.appendingPathExtension("base"), atomically: true, encoding: .utf8)
            }
        } catch { notice = "Mac choices unavailable" }
    }

    func push(file: URL, target: ChatPreview, api: GleamServer) async {
        guard enabled, !sending else { return }
        sending = true
        defer { sending = false }
        let token = file.appendingPathExtension("base")
        do {
            while let data = try? Data(contentsOf: file) {
                let base = (try? String(contentsOf: token, encoding: .utf8)) ?? hash(nil)
                if hash(data) == base { break }
                guard data.count <= 256 * 1024 else { throw GleamError.invalid }
                let page = try await api.chat(ChatQuery(thread: target.thread, version: String(file.lastPathComponent.suffix(64)),
                    action: "reviewChoices", preview: target.id, previewOffset: 0, largeHTML: true,
                    choiceBase: base, choiceBody: String(decoding: data, as: UTF8.self)))
                guard let version = page.version, version == hash(data) else { throw GleamError.invalid }
                try version.write(to: token, atomically: true, encoding: .utf8)
                notice = nil
            }
        } catch { notice = "Phone choices differ from Mac" }
    }
}

// Standalone replies get neither the host bridge nor network access.
struct ReviewPage: View {
    let target: ChatPreview
    let offline: Bool
    let html: String
    let file: URL
    let draft: PromptTarget?
    let onAdded: (() -> Void)?
    let inChat: Bool
    let onHeight: ((CGFloat) -> Void)?
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var summary = ""
    @State private var sync = ReviewSync()
    @State private var error = false

    var body: some View {
        VStack(spacing: 0) {
            if let notice = offline ? "Downloaded copy" : sync.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary)
            }
            if sync.ready {
                StandaloneReview(html: html, file: file, inChat: inChat, onHeight: onHeight, update: { summary = $0 }, changed: {
                    Task { await sync.push(file: file, target: target, api: store.api) }
                })
            } else { ProgressView() }
            if let draft, !summary.isEmpty, !store.readOnly, store.library.canControl(target.thread) {
                Button("Add feedback to chat", systemImage: "bubble.and.pencil") {
                    guard store.flushPrompt(draft) else { error = true; return }
                    let previous = store.promptText(draft)
                    let next = previous.isEmpty ? summary : previous + "\n\n" + summary
                    guard next.utf8.count <= 32768 else { error = true; return }
                    store.editMessage(draft, text: next)
                    guard store.chatDrafts[draft.key]?.message == next else { error = true; return }
                    if !inChat { dismiss() }
                    onAdded?()
                }.buttonStyle(.glass).padding(.vertical, 6)
            }
        }
        .task {
            await sync.open(file: file, target: target, api: store.api,
                            sync: !offline && !store.readOnly && store.library.canControl(target.thread) && html.contains("nkzw-mockup-server"))
        }
        .alert("Couldn’t add feedback", isPresented: $error) {
            Button("Copy feedback") { UIPasteboard.general.string = summary }
        }
    }
}

private struct ReviewExport: Decodable {
    struct Decision: Decodable {
        struct Comment: Decodable { let target, text: String; let variant: String? }
        let title, status: String
        let label, letter, note: String?
        let comments: [Comment]?
    }
    let review: String
    let decisions: [Decision]
    var summary: String {
        let rows = decisions.compactMap { row -> String? in
            let choice = [row.letter, row.label].compactMap { $0 }.joined(separator: " · ")
            let note = row.note ?? ""
            let comments = (row.comments ?? []).map { comment in
                [comment.variant, comment.target, comment.text].compactMap { $0 }.joined(separator: " · ")
            }
            guard !choice.isEmpty || !note.isEmpty || !comments.isEmpty || row.status == "revise" else { return nil }
            let state = row.status == "revise" ? "Changes requested" : choice
            return (["- " + row.title + (state.isEmpty ? "" : " — " + state), note] + comments)
                .filter { !$0.isEmpty }.joined(separator: "\n  ")
        }
        return rows.isEmpty ? "" : "Feedback on \(review)\n" + rows.joined(separator: "\n")
    }
}

private struct StandaloneReview: UIViewRepresentable {
    let html: String
    let file: URL
    let inChat: Bool
    let onHeight: ((CGFloat) -> Void)?
    let update: (String) -> Void
    let changed: () -> Void
    // Apollo detects its local adapter by hostname. No listener is started.
    // Only the isolated main frame can read or update this exact revision.
    private static let origin = URL(string: "https://127.0.0.1:1/")!
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
        let page: StandaloneReview
        var version = UUID().uuidString
        init(_ page: StandaloneReview) { self.page = page }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            if message.name == "gleamHeight" {
                if message.frameInfo.isMainFrame, let height = message.body as? Double, height.isFinite {
                    page.onHeight?(CGFloat(min(800, max(48, height))))
                }
                replyHandler(nil, nil)
                return
            }
            let source = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, source.host == "127.0.0.1", source.protocol == "https", source.port == 1,
                  let request = message.body as? [String:String] else { replyHandler(nil, "Unknown origin"); return }
            do {
                let file = page.file
                let bytes: Data?
                if request["method"] == "PUT" {
                    guard request["match"] == version else {
                        replyHandler(["status":412, "version":version, "data":"null"], nil); return
                    }
                    guard let text = request["body"], text.utf8.count <= 4*1024*1024 else { throw GleamError.invalid }
                    let data = Data(text.utf8)
                    let export = try JSONDecoder().decode(ReviewExport.self, from: data)
                    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try data.write(to: file, options: [.atomic, .completeFileProtection])
                    version = UUID().uuidString
                    page.update(export.summary)
                    page.changed()
                    bytes = data
                } else {
                    bytes = FileManager.default.fileExists(atPath: file.path) ? try Data(contentsOf: file) : nil
                    if let bytes { page.update(try JSONDecoder().decode(ReviewExport.self, from: bytes).summary) }
                }
                replyHandler(["status":200, "version":version, "data":bytes.map { String(decoding:$0, as:UTF8.self) } ?? "null"], nil)
            } catch { replyHandler(nil, "Review unavailable") }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let url = action.request.url
            decisionHandler(url?.scheme == "about" || url == StandaloneReview.origin ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.useReviewAccents()
        let controller = configuration.userContentController
        if onHeight != nil {
            let sizing = """
            let last = 0;
            new ResizeObserver(() => {
              const body = document.body;
              const height = Math.ceil(body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(body).marginBottom));
              if (height > 0 && height !== last) {
                last = height;
                window.webkit.messageHandlers.gleamHeight.postMessage(height);
              }
            }).observe(document.body);
            """
            controller.addScriptMessageHandler(context.coordinator, contentWorld: .defaultClient, name: "gleamHeight")
            controller.addUserScript(WKUserScript(source: sizing, injectionTime: .atDocumentEnd,
                                                  forMainFrameOnly: true, in: .defaultClient))
        }
        controller.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "gleamDecisions")
        controller.addUserScript(WKUserScript(source: WebAppView.decisions, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        if onHeight != nil {
            view.isOpaque = false
            view.backgroundColor = .clear
            view.scrollView.bounces = false
        }
        let policy = """
        <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; font-src data:; img-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'">
        """
        // Standalone Apollo reviews reserve at least 540px. Let the nested
        // canvas scroll inside the card so its toolbar and choices stay put.
        let embed = inChat && html.contains("nkzw-mockup-server")
            ? "<style>html .mock-host { min-height: 0 }</style>" : ""
        view.loadHTMLString(policy + embed + html, baseURL: Self.origin)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

private struct RunningAction: ViewModifier {
    let active: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if active { content.modifier(ChatTextShimmer()) } else { content }
    }
}

private struct ActionLine: View {
    @Environment(GleamStore.self) private var store
    let line: ChatLine
    let thread: String
    let working: Bool
    let attach: (ChatReference) -> Void
    let reveal: (String) -> Void
    @State private var open = false
    @State private var inspection: ChatInspection?
    @State private var inputs = false
    @State private var unavailable = false

    private var title: some View {
        HStack {
            Text(([line.text] + (line.paths ?? [])).joined(separator: " · "))
                .modifier(RunningAction(active: working && line.running))
            if line.failed {
                Label(line.exitCode.map { "Exit \($0)" } ?? "Failed", systemImage: "exclamationmark.circle")
                    .font(.caption).foregroundStyle(.red).fixedSize()
            }
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if line.inspector != nil || line.detail != nil || line.images?.isEmpty == false {
                Button { open.toggle() } label: {
                    title.frame(maxWidth: .infinity, minHeight: 32, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityValue(open ? "Expanded" : "Collapsed")
            } else { title.textSelection(.enabled) }
            if let failure = line.failure { Text(failure).foregroundStyle(.red).textSelection(.enabled) }
            if open {
                if let images = line.images, !images.isEmpty {
                    ChatGallery(images: images, thread: thread) { index in
                        attach(.image(images[index], index: index, count: images.count, source: line.text))
                    }
                }
                if let detail = line.detail { Text(detail).textSelection(.enabled) }
                if let inspector = line.inspector {
                    VStack(alignment: .leading, spacing: 10) {
                        if inspector == "tool" {
                            Picker("Tool call", selection: $inputs) {
                                Text(line.failed ? "Error" : "Result").tag(false)
                                Text("Inputs").tag(true)
                            }.pickerStyle(.segmented)
                        }
                        if let text = inputs ? inspection?.inputs : inspection?.output {
                            HStack {
                                Text(inputs ? "Inputs" : "Output").fontWeight(.medium)
                                Spacer()
                                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
                                    .labelStyle(.iconOnly)
                            }
                            Text(text).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                        } else if unavailable || inspection != nil {
                            Text("Details unavailable")
                        } else {
                            Text("Loading…").modifier(ChatTextShimmer())
                        }
                    }
                    .foregroundStyle(.primary)
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
                    .task(id: line.status) {
                        unavailable = false
                        inspection = nil
                        let query = ChatQuery(thread: thread, action: "inspect", turnId: line.turnId, item: line.id)
                        let page = try? await store.api.chat(query)
                        guard !Task.isCancelled else { return }
                        inspection = page?.inspection
                        unavailable = inspection == nil
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .id("action:" + line.key)
        .onChange(of: open) { if open { reveal("action:" + line.key) } }
    }
}

private struct ChatNotice: View {
    let insight: ChatInsight
    let limits: ChatLimits?
    @State private var help = false

    private func meter(_ value: ChatLimits.Window, _ label: String) -> some View {
        VStack(spacing: 4) {
            HStack {
                Text(label)
                Spacer()
                if let reset = value.reset {
                    Text("Resets \(Date(timeIntervalSince1970: reset / 1000), style: .relative)")
                        .foregroundStyle(.secondary)
                }
                Text("\(Int(value.remaining))% left").monospacedDigit()
            }.font(.caption)
            ProgressView(value: value.remaining, total: 100)
        }
    }
    var body: some View {
        if let notice = insight.notice {
            DisclosureGroup("Agent notice") {
                Text(notice).textSelection(.enabled)
            }
            .font(.subheadline).foregroundStyle(.secondary).tint(.secondary)
            .id(notice)
        }
        if let error = insight.error {
            VStack(alignment: .leading, spacing: 8) {
                switch insight.problem {
                case "limit":
                    Text("Codex usage limit reached").fontWeight(.medium)
                    if let window = limits?.primary { meter(window, window.minutes == 300 ? "5 hours" : "Primary") }
                    if let window = limits?.secondary { meter(window, window.minutes == 10080 ? "Weekly" : "Secondary") }
                case "auth":
                    Text("Check your Codex sign-in").fontWeight(.medium)
                    Button(help ? "Hide details" : "How to sign in") { help.toggle() }
                    if help { Text("Check your account in Codex on the Mac. If needed, run codex login in Terminal.") }
                case "busy": Text("Codex is busy").fontWeight(.medium)
                case "context": Text("Context window full").fontWeight(.medium)
                case "rate": Text("Too many requests").fontWeight(.medium)
                case "budget": Text("Spending limit reached").fontWeight(.medium)
                default: EmptyView()
                }
                Text(error).foregroundStyle(.secondary).textSelection(.enabled)
            }
            .font(.subheadline).padding(14).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 18))
        }
    }
}
