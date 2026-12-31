import SwiftUI

/// A visible document stays on the revision it opened. A new catalog revision can download
/// independently without resetting a live review or sending its choices to another revision.
struct ContentHost: View {
    @Environment(GleamStore.self) private var store
    @Environment(AppPool.self) private var pool
    let item: GleamItem
    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple
    @State private var agent: GleamItem?
    var active = true
    var pinned = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var update = 0
    @State private var fullChat = false
    @State private var ready: GleamItem?
    @State private var problem: String?
    @State private var feedbackSheet = false

    var body: some View {
        Group {
            if item.isApp {
                if active {
                    AppDisplay(item: item, update: update, openChat: openChat, interactive: agent == nil)
                } else {
                    Color.clear
                }
            } else if let ready {
                WebAppView(directory: store.disk.directory(ready), appID: ready.id,
                           revision: ready.revision, kind: ready.kind, installation: ready.installation,
                           feedback: store.feedback[ready.key].flatMap { $0.discarded == true ? nil : $0.body },
                           onFeedback: { store.edit(ready, data: $0) })
                    .id(ready.key)
                    .ignoresSafeArea(.container, edges: .bottom)
            } else if let problem {
                ContentUnavailableView {
                    Label("Couldn’t open \(item.title)", systemImage: "icloud.slash")
                } description: {
                    Text(problem)
                } actions: {
                    Button("Try again") { Task { await load() } }
                }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(GleamBackground())
        .navigationTitle(item.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .tabBar)
        .toolbar(item.isApp ? .hidden : .visible, for: .navigationBar)
        .toolbar {
            if let ready, ready.acceptsFeedback {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        feedbackSheet = true
                    } label: {
                        Image(systemName: ready.kind == "report" ? "bubble.and.pencil" : "paperplane")
                    }
                    .accessibilityLabel("Review feedback")
                }
            }
        }
        .onChange(of: latest.key) {
            // A live app may contain unsaved edits. Only swap automatically behind chat.
            if active && (agent != nil || !pool.open.contains(item.id)) { update += 1 }
        }
        .onChange(of: store.library.installed[item.id]?.key) {
            if agent != nil { prepareUpdate() }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if item.isApp && !immersive { controls }
        }
        .overlay(alignment: .top) {
            if immersive { controls }
        }
        .overlay(alignment:.top) {
            if let agent {
                GeometryReader { bounds in
                    AppChat(app:agent,initial:store.appChat(agent),full:$fullChat) {
                        self.agent = nil
                        prepareUpdate()
                        if pool.apps[item.id]?.item.key != latest.key { update += 1 }
                    }
                    .frame(height:fullChat ? bounds.size.height : min(bounds.size.height,max(295,bounds.size.height*0.58)))
                    .clipShape(RoundedRectangle(cornerRadius:26,style:.continuous))
                    .shadow(color:.black.opacity(0.15),radius:16,y:6)
                    .padding(.horizontal,fullChat ? 0 : 8)
                }
                .transition(reduced ? .opacity : .move(edge:.top).combined(with:.opacity))
            }
        }
        .animation(reduced ? nil : .snappy(duration:0.23),value:agent != nil)
        .animation(reduced ? nil : .snappy(duration:0.2),value:fullChat)
        .sheet(isPresented: $feedbackSheet) {
            if let ready { FeedbackSheet(item: ready) }
        }
        .overlay(alignment: .top) {
            // A review's decisions are scoped to its exact revision. Never silently
            // redirect input from a cached review into a newer one.
            if let ready, ready.acceptsFeedback, item.key != ready.key {
                Button {
                    Task { await load(force: true) }
                } label: {
                    Label(problem == nil ? "Earlier review · Open latest" : "Update failed · Retry",
                          systemImage: "arrow.clockwise")
                        .font(.subheadline.weight(.medium))
                }
                .disabled(store.transferring.contains(item.key))
                .buttonStyle(.glass)
                .padding(.top, 8)
            }
        }
        .task {
            if item.acceptsFeedback, ready == nil { await load() }
        }
    }

    private var immersive: Bool { pool.apps[item.id]?.immersive == true }

    private var controls: some View {
        let compact = immersive && pool.apps[item.id]?.compactTitle == true
        return HStack(spacing: 10) {
            if !pinned {
                Button("Back", systemImage: "chevron.left") { dismiss() }
                    .labelStyle(.iconOnly).buttonStyle(.glass)
            }
            if immersive {
                Spacer()
                chatButton
            } else {
                GleamTitle(title: item.title) { chatButton }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, immersive ? 8 : 16)
        .padding(.bottom, 8)
        .overlay {
            if compact && pool.apps[item.id]?.item.key == latest.key {
                Text(item.title)
                    .font(.headline)
                    .lineLimit(1)
                    .padding(.horizontal, 72)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("compact-app-title")
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
        }
        .background {
            if !immersive || compact {
                Rectangle().fill(compact ? Material.regular : .ultraThin)
                    .mask(LinearGradient(stops: [
                        .init(color: .black, location: 0),
                        .init(color: .black, location: compact ? 0.8 : 0.5),
                        .init(color: .clear, location: 1)
                    ], startPoint: .top, endPoint: .bottom))
                    .padding(.bottom, -18).ignoresSafeArea(edges: .top).allowsHitTesting(false)
            }
        }
        .animation(reduced ? nil : .easeOut(duration: 0.15), value: compact)
    }

    private var latest: GleamItem {
        store.library.items.first { $0.id == item.id && $0.isApp } ?? item
    }

    private func openChat(_ app: GleamItem) {
        fullChat = false
        agent = app
    }

    @ViewBuilder private var chatButton: some View {
        if let current = pool.apps[item.id], current.item.key != latest.key {
            Button {
                update += 1
            } label: {
                HStack(spacing: 4) {
                    ZStack {
                        Image(systemName: "arrow.clockwise").opacity(store.transferring.contains(latest.key) ? 0 : 1)
                        if store.transferring.contains(latest.key) { ProgressView().controlSize(.small) }
                    }.frame(width: 18)
                    Text("Update").font(.subheadline.weight(.semibold))
                }
                .fixedSize()
            }
            .accessibilityLabel("Update " + item.title)
            .disabled(store.transferring.contains(latest.key))
            .buttonStyle(.glass)
        }
        Button("Chat about " + item.title, systemImage: "bubble.left.and.text.bubble.right") {
            openChat(pool.apps[item.id]?.item ?? store.library.installed[item.id] ?? latest)
        }
        .accessibilityIdentifier("app-chat")
        .labelStyle(.iconOnly).buttonStyle(.glass)
        .tint(immersive ? Color.primary : (store.appAccent(item) ?? accent).color)
        .contextMenu { AccentMenu(id: item.id) }
    }

    private func prepareUpdate() {
        guard active, pool.open.contains(item.id), let installed = store.library.installed[item.id],
              installed.kind == item.kind, pool.apps[item.id]?.item.key != installed.key else { return }
        pool.show(installed, disk: store.disk)
    }

    private func load(force: Bool = false) async {
        problem = nil
        let target: GleamItem
        if store.disk.hasFiles(item) {
            target = item
            if target.acceptsFeedback { await store.loadFeedback(target) }
        } else if !force, let cached = store.library.installed[item.id], cached.kind == item.kind {
            target = cached
            if target.acceptsFeedback { await store.loadFeedback(target) }
        } else if await store.download(item) {
            target = item
        } else {
            problem = store.downloadErrors[item.key] ?? "Download this item when you’re back online."
            return
        }
        if Task.isCancelled { return }
        if ready?.key != target.key, ready != nil {
            ready = nil
            await Task.yield()
        }
        guard !Task.isCancelled else { return }
        ready = target
        store.markViewed(target)
    }
}

private struct AppChat: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let app: GleamItem
    @Environment(AppPool.self) private var pool
    @Environment(\.scenePhase) private var phase
    let initial: Conversation
    @Binding var full: Bool
    let close: () -> Void
    @State private var resolved: Conversation?

    var body: some View {
        let chat = resolved ?? initial
        VStack(spacing:0) {
            HStack {
                Button(full ? "Collapse chat" : "Expand chat",systemImage:full ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {full.toggle()}
                Spacer()
                Menu {
                    AccentMenu(id: app.id)
                    if !chat.id.hasPrefix("new:") {
                        Section("This chat") { AccentMenu(id: chat.id, chat: true) }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(app.title).font(.headline).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption2)
                    }.foregroundStyle(.primary)
                }.buttonStyle(.plain)
                Spacer()
                Button("Close",systemImage:"xmark",action:close)
            }
            .buttonStyle(.glass).labelStyle(.iconOnly)
            .padding(.horizontal,12).padding(.vertical,8)
            NavigationStack {
                ChatDetail(chat: chat, store: store, app: app) { resolved = $0 }
                    .id(chat.id)
            }
        }
        .background(Color(uiColor:.systemBackground))
        .overlay(alignment:.bottom) {
            Capsule().fill(.secondary.opacity(0.45)).frame(width:38,height:5)
                .frame(width:100,height:12).contentShape(Rectangle())
                .gesture(DragGesture().onEnded { drag in
                    if drag.translation.height > 30 { full = true }
                    if drag.translation.height < -30 { if full { full = false } else { close() } }
                })
        }
        .task(id:phase == .active ? chat.id : "") {
            guard phase == .active,!chat.id.hasPrefix("new:") else {return}
            await pool.serveData(app,thread:chat.id,api:store.api)
        }
        .task {
            await store.loadThreads()
            let current = store.appChat(app)
            if resolved == nil && initial.id.hasPrefix("new:") && current.id != initial.id &&
                !store.outbox.contains(where: { $0.item.threadID == initial.id }) {
                resolved = current
            }
        }
    }
}

struct FeedbackSheet: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: Bool
    @State private var selected: Conversation?
    @State private var choosing = false
    @State private var detent = PresentationDetent.medium
    let item: GleamItem

    private var draft: GleamFeedback? { store.feedback[item.key] }
    private var recipient: Conversation? { selected ?? draft?.recipient ?? store.originalChat(item) }
    private var editable: Bool {
        item.kind != "mockup" || (draft != nil && draft?.discarded != true)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button {
                        focus = false
                        detent = .large
                        choosing = true
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "bubble.left.and.text.bubble.right").foregroundStyle(.tint)
                            VStack(alignment: .leading, spacing: 3) {
                                if let recipient, !recipient.project.isEmpty {
                                    Text(recipient.project).font(.footnote).foregroundStyle(.secondary)
                                }
                                Text(recipient?.title ?? "Choose a chat")
                                    .font(.body.weight(.medium)).lineLimit(2).foregroundStyle(.primary)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.up.chevron.down").font(.footnote.weight(.medium)).foregroundStyle(.tint)
                        }
                        .contentShape(Rectangle())
                        .padding(.vertical, 3)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("message-recipient")
                    .disabled(draft?.queued != nil)
                }
                Section {
                    if !item.direct { Text(item.title).font(.headline) }
                    if editable {
                        if let draft, !draft.references.isEmpty, let thread = item.threadID {
                            ReferenceStrip(references: draft.references, thread: thread) { id in
                                store.updateReferences(item, removing: id)
                            }.disabled(draft.queued != nil)
                        }
                        TextField(ChatDetail.messagePlaceholder, text: Binding(
                            get: { draft?.message ?? "" },
                            set: {
                                store.editMessage(item, text: $0)
                                if let selected { store.address(item, to: selected) }
                            }
                        ), axis: .vertical)
                        .lineLimit(3...12)
                        .focused($focus)
                        .accessibilityIdentifier("agent-message")
                        .disabled(draft?.queued != nil)
                        if draft?.overLimit == true {
                            Text("Keep the message and references under 32 KB.").foregroundStyle(.secondary)
                        }
                    } else {
                        Text("Choose a design or leave a comment in the review.")
                            .foregroundStyle(.secondary)
                    }
                }
                if let draft, !draft.choices.isEmpty {
                    Section("Review") { Text(draft.choices).textSelection(.enabled) }
                }
                if let draft, draft.queued != nil || draft.sent {
                    Section { DeliveryLabel(draft: draft) }
                }
            }
            .navigationTitle(item.direct ? "Message" : "Feedback")
            .navigationDestination(isPresented: $choosing) {
                ConversationPicker(selected: recipient) { chat in
                    selected = chat
                    store.address(item, to: chat)
                    choosing = false
                }
            }
            .task { if !item.direct { await store.loadThreads() } }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage:"xmark") { dismiss() }.labelStyle(.iconOnly)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        focus = false
                        if store.send(item) { dismiss() }
                    }
                    .disabled(draft?.canSend != true || recipient == nil)
                }
            }
            .onAppear { focus = editable && item.kind != "mockup" }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
    }
}
