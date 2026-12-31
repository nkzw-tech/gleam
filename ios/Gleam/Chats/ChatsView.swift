import SwiftUI
import UniformTypeIdentifiers

private let chatActionWidth: CGFloat = 44
private let chatIndicatorSize: CGFloat = 26

@MainActor @Observable
final class ChatActions {
    var rename: Conversation?
    var archive: Conversation?
    var titleDraft = ""
    var busy: String?
    var issue: String?

    func perform(_ chat: Conversation, _ action: String, store: GleamStore, title: String? = nil,
                 open: ((Conversation) -> Void)? = nil, close: (() -> Void)? = nil) {
        guard busy == nil else { return }
        busy = chat.id
        Task {
            defer { busy = nil }
            do {
                if action == "dismissBlocker" {
                    try await store.dismissBlocker(chat)
                } else if action == "mark" {
                    let unread = !store.unread(chat)
                    try await store.setRead(chat, unread: unread)
                    if unread { close?() }
                } else if let next = try await store.updateChat(chat, action: action, title: title) {
                    open?(next)
                } else if action == "archive" {
                    close?()
                }
            } catch { issue = error.localizedDescription }
        }
    }
}

struct ChatOptions: View {
    @Environment(GleamStore.self) private var store
    let chat: Conversation
    let actions: ChatActions
    let open: (Conversation) -> Void
    var close: (() -> Void)?

    var body: some View {
        let unread = store.unread(chat)
        Button(unread ? "Mark as read" : "Mark as unread", systemImage: unread ? "envelope.open" : "envelope") { actions.perform(chat, "mark", store: store, close: close) }
        if let item = store.library.openMockups(store.feedback)[chat.id] {
            Button("Mark as resolved", systemImage: "checkmark") { store.resolveReview(item) }
        }
        ForEach(store.library.items.filter { store.library.origins?[$0.key] == chat.id && store.library.resolvedReviews?.contains($0.key) == true }) { item in
            Button("Reopen " + item.title, systemImage: "arrow.uturn.backward") { store.resolveReview(item, reopen: true) }
        }
        AccentMenu(id: chat.id, chat: true)
        Button("Rename chat", systemImage: "pencil") { actions.titleDraft = chat.title; actions.rename = chat }
        Button("Branch chat", systemImage: "arrow.triangle.branch") { actions.perform(chat, "branch", store: store, open: open) }
        Button("Copy title", systemImage: "doc.on.doc") { UIPasteboard.general.string = chat.title }
        Divider()
        Button("Archive chat", systemImage: "archivebox", role: .destructive) { actions.archive = chat }
            .disabled(chat.active == true)
    }
}

struct ChatDialogs: ViewModifier {
    @Environment(GleamStore.self) private var store
    @Bindable var actions: ChatActions
    var close: (() -> Void)?

    func body(content: Content) -> some View {
        content
            .alert("Rename chat", isPresented: Binding(get: { actions.rename != nil }, set: { if !$0 { actions.rename = nil } }), presenting: actions.rename) { chat in
                TextField("Title", text: $actions.titleDraft)
                Button("Save") { actions.perform(chat, "rename", store: store, title: actions.titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)) }
                    .disabled(actions.titleDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || actions.titleDraft.utf16.count > 240)
                Button("Cancel", role: .cancel) {}
            }
            .alert("Archive chat?", isPresented: Binding(get: { actions.archive != nil }, set: { if !$0 { actions.archive = nil } }), presenting: actions.archive) { chat in
                Button("Archive", role: .destructive) { actions.perform(chat, "archive", store: store, close: close) }
                Button("Cancel", role: .cancel) {}
            } message: { Text($0.title) }
            .alert("Couldn’t update chat", isPresented: Binding(get: { actions.issue != nil }, set: { if !$0 { actions.issue = nil } })) {
                Button("OK") {}
            } message: { Text(actions.issue ?? "") }
    }
}

private enum SidebarDrag: Equatable {
    case project(String)
    case chat(String, from: String)

    static let type = UTType(exportedAs: "tech.nakazawa.gleam.sidebar", conformingTo: .data)
}

private struct ProjectDrop: DropDelegate {
    enum Highlight { case before, after, inside }

    let target: String
    let height: CGFloat
    @Binding var source: SidebarDrag?
    @Binding var highlight: Highlight?
    let commit: (SidebarDrag, Highlight) -> Void

    private func position(_ info: DropInfo) -> Highlight? {
        switch source {
        case .chat(_, let from): return from == target ? nil : .inside
        case .project(let id):
            guard id != target else { return nil }
            return target == "ungrouped" || info.location.y < height / 2 ? .before : .after
        case nil: return nil
        }
    }

    func dropEntered(info: DropInfo) { highlight = position(info) }
    func dropExited(info: DropInfo) { highlight = nil }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        let next = position(info)
        highlight = next
        return DropProposal(operation: next == nil ? .cancel : .move)
    }
    func performDrop(info: DropInfo) -> Bool {
        defer { source = nil; highlight = nil }
        guard let source, let position = position(info) else { return false }
        commit(source, position)
        return true
    }
}

private struct ProjectTarget: ViewModifier {
    let id: String
    @Binding var source: SidebarDrag?
    let commit: (SidebarDrag, ProjectDrop.Highlight) -> Void
    @State private var height: CGFloat = 0
    @State private var highlight: ProjectDrop.Highlight?

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .background {
                if highlight == .inside {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(.tint.opacity(0.12))
                }
            }
            .overlay(alignment: highlight == .before ? .top : .bottom) {
                if highlight == .before || highlight == .after {
                    Capsule().fill(.tint).frame(height: 2).allowsHitTesting(false)
                }
            }
            .onDrop(of: [SidebarDrag.type], delegate: ProjectDrop(
                target: id, height: height, source: $source, highlight: $highlight, commit: commit
            ))
    }
}

private extension View {
    @ViewBuilder func dragSource(_ item: SidebarDrag?, source: Binding<SidebarDrag?>) -> some View {
        if let item {
            onDrag {
                source.wrappedValue = item
                let provider = NSItemProvider()
                provider.registerDataRepresentation(for: SidebarDrag.type, visibility: .ownProcess) { complete in
                    complete(Data(), nil)
                    return nil
                }
                return provider
            }
        } else { self }
    }
}

struct ChatsView: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @Binding var selection: Destination
    @State private var search = ""
    @State private var dragging: SidebarDrag?
    @State private var moving = false

    private func drop(_ source: SidebarDrag, at group: Group, position: ProjectDrop.Highlight) {
        guard !moving, !store.readOnly else { return }
        moving = true
        let projects = store.library.projects ?? []
        let next = projects.drop { $0.id != group.id }.dropFirst().first?.id
        Task {
            defer { moving = false }
            do {
                switch source {
                case .chat(let id, _): try await store.moveChat(id, to: group.project)
                case .project(let id):
                    try await store.reorderProject(id, before: position == .after ? next : group.project?.id)
                }
            } catch { actions.issue = error.localizedDescription }
        }
    }
    @State private var refreshing = false
    @State private var refreshProblem: String?
    @State private var creating = false
    @State private var open: Conversation?
    @State private var preview: ChatPreview?
    @State private var review: GleamItem?
    @State private var filter = ChatFilter.all
    @State private var showingFilters = false
    @State private var published = false
    @State private var history = false
    @State private var settings = false
    @State private var compose = false
    @State private var editing: GleamItem?
    @State private var app: GleamItem?
    @Namespace private var icons
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var actions = ChatActions()

    private func options(_ chat: Conversation) -> some View {
        ChatOptions(chat: chat, actions: actions, open: { open = $0 })
    }

    private func status(_ chats: [Conversation], mockups: [String: GleamItem]) -> ChatIndicator? {
        if filter != .reviews {
            if chats.contains(where: \.needsReply) { return .reply }
            if chats.contains(where: { $0.active == true || $0.id == actions.busy }) { return .working }
            if let chat = chats.first(where: { $0.blocker != nil }) { return .blocked(chat) }
        }
        for chat in chats {
            if let item = mockups[chat.id] { return .choices(item) }
            if let link = chat.mockups?.first { return .desktop(chat.id, link) }
        }
        return chats.contains(where: { store.unread($0) }) ? .unread : nil
    }

    @ViewBuilder private func indicatorButton(_ indicator: ChatIndicator?) -> some View {
        if case .blocked(let chat) = indicator {
            BlockerButton(chat: chat) { actions.perform(chat, "dismissBlocker", store: store) }
        } else if case .desktop(let thread, let link) = indicator {
            Button { preview = ChatPreview(id: link.id, thread: thread) } label: {
                indicator.frame(width: chatActionWidth, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Open choices in " + link.label)
        } else if case .choices(let item) = indicator {
            Button { review = item } label: {
                indicator.frame(width: chatActionWidth, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Open choices in " + item.title)
            .contextMenu {
                Button("Open mockup", systemImage: "arrow.up.right") { review = item }
                Button("Mark as resolved", systemImage: "checkmark") { store.resolveReview(item) }
            }
        }
    }

    private struct Group: Identifiable {
        let project: ChatProject?
        let threads: [Conversation]
        var id: String { project?.id ?? "ungrouped" }
    }

    private func groups(_ index: ChatHomeIndex) -> [Group] {
        guard filter != .drafts && filter != .unsent else { return [] }
        let projects = store.library.projects ?? []
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let known = Set(projects.map(\.id))
        let matches = (store.library.conversations ?? []).filter { chat in
            if filter == .unread && !index.unread.contains(chat.id) { return false }
            if filter == .reviews && !index.reviews.contains(chat.id) { return false }
            if query.isEmpty || chat.title.localizedStandardContains(query)
                || chat.project.localizedStandardContains(query) { return true }
            return filter == .reviews && (index.mockups[chat.id]?.title.localizedStandardContains(query) == true
                || chat.mockups?.contains { $0.label.localizedStandardContains(query) } == true)
        }
        let byProject = Dictionary(grouping: matches) { chat in
            chat.projectID.flatMap { known.contains($0) ? $0 : nil } ?? ""
        }
        var groups = projects.compactMap { project -> Group? in
            let threads = byProject[project.id] ?? []
            guard filter == .all || !threads.isEmpty else { return nil }
            guard query.isEmpty || !threads.isEmpty || project.name.localizedStandardContains(query)
            else { return nil }
            return Group(project: project, threads: threads)
        }
        if let others = byProject[""] { groups.append(Group(project: nil, threads: others)) }
        return groups
    }

    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple

    @ViewBuilder private func deliveryHint(_ chat: Conversation, index: ChatHomeIndex) -> some View {
        if index.unsentThreads.contains(chat.id) {
            Text("Unsent").font(.caption.weight(.medium)).foregroundStyle(.red)
        } else if index.draftThreads.contains(chat.id) {
            ThreadBadge("Draft").tint((store.chatAccent(chat) ?? accent).color)
        }
    }

    @ViewBuilder private func section(_ group: Group, index: ChatHomeIndex) -> some View {
        let project = group.project
        let browsing = search.isEmpty && filter == .all
        let movable = !store.readOnly && !moving && filter == .all
        let projectDrag = movable && browsing ? project.map { SidebarDrag.project($0.id) } : nil
        let count = group.threads.count
        let single = count == 1 && project != nil && browsing
        let folded = browsing && store.library.foldedProjects?.contains(group.id) == true
        let expanded = !browsing || store.library.expandedProjects?.contains(group.id) == true
        let title = project?.name ?? "Chats"
        let hidden = single || folded ? group.threads : (expanded ? [] : Array(group.threads.dropFirst(5)))
        let indicator = status(hidden, mockups: index.mockups)
        HStack(spacing: 0) {
            Button {
                if single { open = group.threads.first }
                else if count == 0 && project?.local != true { open = project?.newChat }
                else { store.toggleProject(group.id) }
            } label: {
                HStack(spacing: 10) {
                    ProjectMark(project: project)
                        .contentShape(Rectangle())
                        .dragSource(projectDrag, source: $dragging)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(title).fontWeight(.semibold).lineLimit(1)
                            if !single && count > 0 && browsing {
                                Image(systemName: folded ? "chevron.right" : "chevron.down")
                                    .font(.caption2.bold()).foregroundStyle(.secondary)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        .dragSource(projectDrag, source: $dragging)
                        if single, let chat = group.threads.first {
                            Text(chat.title).font(.callout).lineLimit(1).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                                .dragSource(movable ? .chat(chat.id, from: group.id) : nil, source: $dragging)
                                .contextMenu { options(chat) }
                        }
                    }
                    Spacer(minLength: 0)
                    if single, let chat = group.threads.first { deliveryHint(chat, index: index) }
                    if let indicator, !indicator.hasButton {
                        indicator.tint((group.threads.first.flatMap { store.chatAccent($0) } ?? accent).color)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.vertical, single ? 5 : 0).contentShape(Rectangle())
            }
            indicatorButton(indicator)
            if !folded && count > 5 && browsing {
                Button { store.toggleProject(group.id, showMore: true) } label: {
                    HStack(spacing: 4) {
                        Text(expanded ? "Less" : "+\(count - 5)")
                        Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.caption2)
                    }
                    .font(.subheadline.weight(.medium)).frame(minWidth: 44, minHeight: 44)
                    .foregroundStyle(.secondary).contentShape(Rectangle())
                }
                .accessibilityLabel(expanded ? "Show fewer chats" : "Show all chats")
            }
            if project?.local != true {
                Button { open = project?.newChat ?? .withoutProject } label: {
                    Image(systemName: "square.and.pencil").foregroundStyle(.secondary)
                        .frame(width: chatActionWidth, height: 44).contentShape(Rectangle())
                }.accessibilityLabel(project == nil ? "New chat without a project" : "New chat in " + title)
            }
        }
        .padding(.top, 10)
        if !single && !folded {
            ForEach(group.threads.prefix(expanded ? count : 5)) { chat in
                let status = status([chat], mockups: index.mockups)
                HStack(spacing: 0) {
                    Button { open = chat } label: {
                        HStack(spacing: 8) {
                            Text(chat.title).font(.callout).lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            deliveryHint(chat, index: index)
                            if let status, !status.hasButton {
                                status.tint((store.chatAccent(chat) ?? accent).color)
                                    .frame(minWidth: chatActionWidth)
                            }
                        }
                        .padding(.leading, 36)
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .dragSource(movable ? .chat(chat.id, from: group.id) : nil, source: $dragging)
                    .contextMenu { options(chat) }
                    indicatorButton(status)
                }
            }
        }
    }

    private var searchBar: some View {
        HStack {
            SwiftUI.Group {
                if refreshing {
                    ProgressView().controlSize(.small)
                } else if let refreshProblem {
                    Button {
                        Task { await store.loadThreads() }
                    } label: { Image(systemName: "arrow.clockwise").foregroundStyle(.tint) }
                    .accessibilityLabel(refreshProblem + " Retry")
                } else {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                }
            }.frame(width: 24, height: 44)
            TextField(filter.prompt, text: $search).autocorrectionDisabled()
                .accessibilityIdentifier("chat-search")
                .textInputAutocapitalization(.never)
            if !search.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { search = "" }
                    .foregroundStyle(.secondary).labelStyle(.iconOnly)
            }
        }
        .padding(.horizontal, 14).frame(minHeight: 44)
        .background(.secondary.opacity(0.10), in: Capsule()).padding(.vertical, 10)
    }

    private func headerIcon(_ title: String, symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.title3)
            .foregroundStyle(.tint)
            .frame(width: 44, height: 44)
            .glassEffect(.regular.interactive(), in: Circle())
            .accessibilityLabel(title)
    }

    @ViewBuilder private var headerActions: some View {
        Menu {
            Button("Published items", systemImage: "tray") { published = true }
                .badge(store.library.unreadCount)
            Button("Sent messages", systemImage: "paperplane") { history = true }
            Button("New message", systemImage: "envelope") { compose = true }
            Divider()
            Button("Settings", systemImage: "gearshape") { settings = true }
        } label: {
            headerIcon("More", symbol: "ellipsis")
        }
        .buttonStyle(.plain)
        Button {
            if store.library.projects?.isEmpty == true { open = .withoutProject }
            else { creating = true }
        } label: {
            headerIcon("New chat", symbol: "square.and.pencil")
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func contents(_ index: ChatHomeIndex) -> some View {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let sections = groups(index)
        let messages = index.messages(filter).filter { row in
            query.isEmpty || row.item.title.localizedStandardContains(query) ||
                row.recipient?.title.localizedStandardContains(query) == true ||
                row.summary.localizedStandardContains(query)
        }
        let standalone = filter == .reviews ? index.standalone.filter {
            query.isEmpty || $0.title.localizedStandardContains(query)
        } : []
        if sections.isEmpty && messages.isEmpty && standalone.isEmpty {
            if filter == .all && query.isEmpty, let refreshProblem {
                ContentUnavailableView(refreshProblem, systemImage: "wifi.slash")
            } else if filter == .all && store.loadingThreads && store.library.conversations == nil {
                ProgressView().padding(40)
            } else {
                VStack(spacing: 12) {
                    Text(query.isEmpty ? filter.empty : "No matches").foregroundStyle(.secondary)
                    if filter != .all || !query.isEmpty {
                        Button("Show all chats") { filter = .all; search = "" }.buttonStyle(.glass)
                    }
                }.padding(.vertical, 36)
            }
        }
        ForEach(sections) { group in
            VStack(spacing: 0) { section(group, index: index) }
                .modifier(ProjectTarget(id: group.id, source: $dragging) { source, position in
                    drop(source, at: group, position: position)
                })
        }
        ForEach(standalone) { item in
            Button { review = item } label: {
                HStack {
                    AppIcon(item: item, size: 28)
                    Text(item.title).lineLimit(1)
                    Spacer()
                    ChatIndicator.choices(item)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .contextMenu {
                Button("Mark as resolved", systemImage: "checkmark") { store.resolveReview(item) }
            }
        }
        ForEach(messages) { row in
            MessageCard(draft: row, editing: $editing, open: $review)
                .padding(.top, 12)
        }
    }

    private var watchingChats: Bool {
        phase == .active && selection == .chats && open == nil && app == nil && !published && !history
    }

    var body: some View {
        let index = ChatHomeIndex(store)
        ScrollView {
            // Keep the strip and search field mounted when flinging back from deep in the list.
            VStack(spacing: 0) {
                if store.library.items.contains(where: \.isApp) {
                    HomeApps(icons: icons, launch: { item in
                        if store.library.pinned.contains(item.id) { selection = .pinned(item.id) }
                        else { app = item }
                    }, showAll: { selection = .apps })
                    .padding(.top, 2)
                }
                HStack(spacing: 10) {
                    searchBar
                    ChatFilters(filter: filter, unread: index.unread.count, showing: $showingFilters)
                }
                LazyVStack(spacing: 0) { contents(index) }
            }
            .padding(.top, chatHomeHeaderHeight)
            .buttonStyle(.plain)
            .padding(.horizontal, 18).padding(.bottom, 16)
            .frame(maxWidth: 680).frame(maxWidth: .infinity)
        }
        .modifier(ChatHomeHeader { headerActions })
        .background(GleamBackground())
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("Chats")
        .toolbar(.hidden, for: .navigationBar)
        .task(id: store.threadError) {
            guard let error = store.threadError else { refreshProblem = nil; return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            refreshProblem = error
        }
        .modifier(HomeRefresh(label: "Refresh chats", refreshing: $refreshing))
        .modifier(ChatFilterMenu(filter: $filter, showing: $showingFilters, counts: index.counts))
        .onDisappear { showingFilters = false }
        .task(id: refreshing) {
            guard refreshing else { return }
            await store.loadThreads()
            refreshing = false
        }
        .task(id: watchingChats) {
            while watchingChats && !Task.isCancelled {
                await store.loadThreads()
                do { try await store.waitForThreadChanges() } catch { return }
            }
        }
        .task(id: filter) {
            guard filter == .drafts else { return }
            for row in store.outbox where row.item.direct && row.queued == nil {
                guard !Task.isCancelled else { return }
                await store.syncPrompt(row.item)
            }
        }
        .onChange(of: selection) { app = nil }
        .task(id: AppLauncher.shared.widget) {
            guard let id = AppLauncher.shared.widget else { return }
            defer { if AppLauncher.shared.widget == id { AppLauncher.shared.widget = nil } }
            settings = false
            published = false
            history = false
            app = nil
            preview = nil
            review = nil
            if id == store.chatWidgets.id("activity") {
                open = nil
                filter = .all
            } else if let widget = store.chatWidgets.saved.first(where: { $0.id == id }) {
                if store.library.conversations?.contains(where: { $0.id == widget.thread }) != true {
                    await store.loadThreads()
                }
                guard !Task.isCancelled else { return }
                if let chat = store.library.conversations?.first(where: { $0.id == widget.thread }) {
                    open = chat
                } else { store.operationError = "This chat is no longer available." }
            } else { store.operationError = "This widget isn’t in the current library." }
        }
        .navigationDestination(isPresented: $published) { LibraryView(apps: false, selection: $selection) }
        .navigationDestination(isPresented: $history) { SentMessages() }
        .navigationDestination(item: $app) { item in
            if reduceMotion { ContentHost(item: item) }
            else { ContentHost(item: item).navigationTransition(.zoom(sourceID: item.id, in: icons)) }
        }
        .sheet(isPresented: $settings) { GleamSettings() }
        .sheet(isPresented: $compose) { NewMessage() }
        .sheet(item: $editing) { FeedbackSheet(item: $0) }
        .navigationDestination(item: $review) { item in ContentHost(item: item) }
        .navigationDestination(item: $open) { chat in
            ChatDetail(chat: chat, store: store) { next in open = next }.id(chat.id)
        }
        .modifier(ChatDialogs(actions: actions))
        .sheet(item: $preview) { target in
            let chat = store.library.conversations?.first { $0.id == target.thread }
            PhonePreview(target: target, api: store.api,
                         draft: store.localPrompt(target.thread)?.item ?? chat?.draft,
                         onAdded: { open = chat })
        }
        .sheet(isPresented: $creating) {
            NavigationStack {
                ProjectPicker(projects: store.library.projects ?? []) { chat in
                    creating = false
                    open = chat
                }.toolbar { Button("Cancel") { creating = false } }
            }
        }
    }
}

private struct BlockerButton: View {
    let chat: Conversation
    let dismiss: () -> Void
    @State private var presented = false

    var body: some View {
        let title = chat.title
        let reason = chat.blocker ?? ""
        Button { presented.toggle() } label: {
            ChatIndicator.blocked(chat)
                .frame(width: chatActionWidth, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Blocked, " + title + ", " + reason)
        .popover(isPresented: $presented) {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.headline).lineLimit(2)
                Text(reason).font(.callout).fixedSize(horizontal: false, vertical: true)
                if chat.blockerID != nil {
                    Button("Dismiss", systemImage: "checkmark") {
                        presented = false
                        dismiss()
                    }.buttonStyle(.bordered).padding(.top, 6)
                }
            }
            .frame(idealWidth: 240, maxWidth: 280, alignment: .leading)
            .padding()
            .presentationCompactAdaptation(.popover)
        }
    }
}

private struct ThreadBadge: View {
    let label: LocalizedStringKey

    init(_ label: LocalizedStringKey) { self.label = label }

    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(.tint)
            .modifier(ChatTextShimmer(highlight: .white.opacity(0.38), duration: 2.6))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(.tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .fixedSize()
    }
}

// Match desktop priority for individual chats and hidden project rows.
private enum ChatIndicator: View, Hashable {
    case reply, working, blocked(Conversation), choices(GleamItem), desktop(String, DesktopMockup), unread

    var hasButton: Bool {
        if case .blocked = self { return true }
        return isChoice
    }

    var isChoice: Bool {
        if case .choices = self { return true }
        if case .desktop = self { return true }
        return false
    }

    var body: some View {
        Indicator(kind: self).id(self)
    }

    private struct Indicator: View {
        let kind: ChatIndicator
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @State private var animate = false

        var body: some View {
            Group {
                switch kind {
                case .reply:
                    ThreadBadge("Reply")
                        .accessibilityLabel("Needs input")
                case .working:
                    Circle().trim(from: 0.09, to: 0.91)
                        .stroke(.secondary, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .frame(width: 13, height: 13)
                        .rotationEffect(.degrees(animate && !reduceMotion ? 270 : -90))
                        .animation(reduceMotion ? nil : .linear(duration: 0.9).repeatForever(autoreverses: false), value: animate)
                        .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                        .accessibilityElement().accessibilityLabel("Working")
                case .blocked:
                    Circle().fill(Color.red)
                        .frame(width: 7, height: 7)
                        .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                case .choices, .desktop, .unread:
                    Circle().fill(kind.isChoice ? Color.openChoices : Color.unreadChat)
                        .frame(width: 7, height: 7)
                        .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                        .accessibilityElement().accessibilityLabel(kind.isChoice ? "Open choices" : "Unread")
                }
            }
            .onAppear { animate = true }
        }
    }
}
