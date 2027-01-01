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
        let writable = store.library.canControl(chat.id)
        let unread = store.unread(chat)
        Button(unread ? "Mark as read" : "Mark as unread", systemImage: unread ? "envelope.open" : "envelope") { actions.perform(chat, "mark", store: store, close: close) }
            .disabled(!writable)
        AccentMenu(id: chat.id, chat: true)
        Button("Rename chat", systemImage: "pencil") { actions.titleDraft = chat.title; actions.rename = chat }
            .disabled(!writable)
        Button("Branch chat", systemImage: "arrow.triangle.branch") { actions.perform(chat, "branch", store: store, open: open) }
            .disabled(!writable)
        Button("Copy title", systemImage: "doc.on.doc") { UIPasteboard.general.string = chat.title }
        Divider()
        Button("Archive chat", systemImage: "archivebox", role: .destructive) { actions.archive = chat }
            .disabled(chat.active == true || !writable)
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

@MainActor
private struct ChatSections: View {
    @Environment(GleamStore.self) private var store
    @Binding var search: String
    @Binding var filter: ChatFilter
    @Binding var workspace: String?
    @Binding var open: Conversation?
    let routes: Set<String>
    let draftRoutes: Set<String>
    let refreshProblem: String?
    let multiple: Bool
    let showsWorkspaceIcons: Bool
    private var machines: [ChatMachine] { (store.library.machines ?? []).filter { routes.contains($0.id) } }
    private func accepts(_ id: String) -> Bool {
        routes.contains(ChatMachine.owner(id) ?? "local")
    }

    private func chatLabel(_ chat: Conversation, compact: Bool = false) -> some View {
        HStack(spacing: compact ? 5 : 8) {
            if showsWorkspaceIcons {
                let owner = ChatWorkspace(store: store, machine: store.library.machine(for: chat.id))
                Image(owner.iconAsset).resizable().scaledToFit()
                    .frame(height: compact ? 13 : 15)
                    .foregroundStyle(.secondary).frame(width: compact ? 15 : 18)
                    .accessibilityLabel(owner.name)
            }
            Text(chat.title).font(.callout).lineLimit(1)
        }
        // Keep the title under the project name. Only the single-chat subtitle
        // starts its icon at the text edge, just like the desktop sidebar.
        .padding(.leading, compact ? 0 : (showsWorkspaceIcons ? 9 : 35))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func createChat(_ project: ChatProject?, title: String) -> some View {
        let destinations = machines.isEmpty ? [] : (store.library.projects ?? []).filter {
            ($0.id == project?.id || (project != nil && $0.linkedTo == project?.id)) && $0.local != true && accepts($0.id)
        }
        let label = Image(systemName: "square.and.pencil").foregroundStyle(.secondary)
            .frame(width: chatActionWidth, height: 44).contentShape(Rectangle())
        if !machines.isEmpty && !destinations.isEmpty {
            Menu {
                ForEach(destinations) { target in
                    let machine = store.library.machine(for: target.id)
                    let models = store.library.models(for: target.newChat)
                    Section(machine?.name ?? "Paired Mac") {
                        ForEach(["codex","claude"], id: \.self) { agent in
                            let available = models.filter { $0.agent == agent }
                            if let model = available.first(where: \.isDefault) ?? available.first {
                                Button(agent == "claude" ? "Claude Code" : "Codex") {
                                    var chat = target.newChat
                                    chat.model = model.id
                                    open = chat
                                }.disabled(machine?.online == false)
                            }
                        }
                        if models.isEmpty {
                            Button("New chat") { open = target.newChat }.disabled(machine?.online == false)
                        }
                    }
                }
            } label: { label }
            .accessibilityLabel("New chat in " + title)
        } else if project?.local != true && accepts(project?.id ?? "") {
            Button { open = project?.newChat ?? .withoutProject } label: { label }
                .accessibilityLabel(project == nil ? "New chat without a project" : "New chat in " + title)
        }
    }
    @State private var dragging: SidebarDrag?
    @State private var moving = false

    private func drop(_ source: SidebarDrag, at group: Group, position: ProjectDrop.Highlight) {
        guard !moving, !store.readOnly, ChatMachine.owner(group.id) == nil else { return }
        moving = true
        let projects = store.library.projects ?? []
        let next = projects.drop { $0.id != group.id }.dropFirst().first { ChatMachine.owner($0.id) == nil }?.id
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
    @State private var preview: ChatPreview?
    @State private var editing: PromptTarget?
    @State private var actions = ChatActions()

    private func options(_ chat: Conversation) -> some View {
        ChatOptions(chat: chat, actions: actions, open: { open = $0 })
    }

    private func status(_ chats: [Conversation], index: ChatHomeIndex? = nil) -> ChatIndicator? {
        let row = chats.first
        let draft = row.map { index?.draftThreads.contains($0.id) == true && $0.id != open?.id } ?? false
        if let row, index?.unsentThreads.contains(row.id) == true { return .unsent }
        if filter != .reviews {
            if chats.contains(where: \.needsReply) { return .reply }
            if chats.contains(where: { $0.active == true || $0.id == actions.busy }) { return .working }
            if let chat = chats.first(where: { $0.blocker != nil }) { return .blocked(chat, draft) }
        }
        for chat in chats {
            if let link = chat.mockups?.first { return .choices(chat.id, link, draft) }
        }
        let unread = chats.contains(where: { store.unread($0) })
        if draft { return .draft(unread) }
        return unread ? .unread : nil
    }

    @ViewBuilder private func indicatorButton(_ indicator: ChatIndicator?) -> some View {
        if case .blocked(let chat, let draft) = indicator {
            BlockerButton(draft: draft, chat: chat) { actions.perform(chat, "dismissBlocker", store: store) }
        } else if case .choices(let thread, let link, let draft) = indicator {
            Button { preview = ChatPreview(id: link.id, thread: thread) } label: {
                indicator.frame(minWidth: chatActionWidth, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel((draft ? "Draft, " : "") + "Open choices in " + link.label)
        }
    }

    private typealias Group = ChatHomeIndex.Group

    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple

    @ViewBuilder private func section(_ group: Group, index: ChatHomeIndex) -> some View {
        let project = group.project
        let browsing = search.isEmpty && filter == .all
        let movable = !store.readOnly && !moving && filter == .all && routes.contains("local") && ChatMachine.owner(group.id) == nil
        let projectDrag = movable && browsing ? project.map { SidebarDrag.project($0.id) } : nil
        let count = group.threads.count
        let single = count == 1 && project != nil && browsing
        let folded = browsing && store.library.foldedProjects?.contains(group.id) == true
        let expanded = !browsing || store.library.expandedProjects?.contains(group.id) == true
        let title = project?.name ?? "Chats"
        let hidden = single || folded ? group.threads : (expanded ? [] : Array(group.threads.dropFirst(5)))
        let indicator = status(hidden, index: single ? index : nil)
        HStack(spacing: 0) {
            Button {
                if single { open = group.threads.first }
                else if count == 0 && !store.readOnly && project?.local != true && accepts(project?.id ?? "") { open = project?.newChat }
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
                            chatLabel(chat, compact: true)
                                .foregroundStyle(.secondary).contentShape(Rectangle())
                                .dragSource(movable && ChatMachine.owner(chat.id) == nil ? .chat(chat.id, from: group.id) : nil, source: $dragging)
                                .contextMenu { options(chat) }
                        }
                    }
                    Spacer(minLength: 0)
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
            if !store.readOnly { createChat(project, title: title) }
        }
        .padding(.top, 10)
        if !single && !folded {
            ForEach(group.threads.prefix(expanded ? count : 5)) { chat in
                let status = status([chat], index: index)
                HStack(spacing: 0) {
                    Button { open = chat } label: {
                        HStack(spacing: 8) {
                            chatLabel(chat)
                            if let status, !status.hasButton {
                                status.tint((store.chatAccent(chat) ?? accent).color)
                                    .frame(minWidth: chatActionWidth)
                            }
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .dragSource(movable && ChatMachine.owner(chat.id) == nil ? .chat(chat.id, from: group.id) : nil, source: $dragging)
                    .contextMenu { options(chat) }
                    indicatorButton(status)
                }
            }
        }
    }

    @ViewBuilder private func contents(_ index: ChatHomeIndex) -> some View {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let sections = index.groups(filter, query: query).compactMap { group -> Group? in
            guard routes.count != (store.library.machines?.count ?? 0) + 1 else { return group }
            let rows = group.threads.filter { accepts($0.id) }
            let linked = store.library.projects?.contains { $0.linkedTo == group.id && accepts($0.id) } == true
            if rows.isEmpty && !(filter == .all && (accepts(group.id) || linked)) { return nil }
            return Group(project: group.project, threads: rows)
        }
        let messages = index.messages(filter).filter { row in
            let id = row.queuedRecipient?.id ?? row.recipient?.id ?? row.item.threadID
            guard draftRoutes.contains(ChatMachine.owner(id) ?? "local") else { return false }
            return query.isEmpty || row.item.title.localizedStandardContains(query) ||
                row.recipient?.title.localizedStandardContains(query) == true ||
                index.summary(row).localizedStandardContains(query)
        }
        if sections.isEmpty && messages.isEmpty {
            if filter == .all && query.isEmpty, let refreshProblem {
                ContentUnavailableView(refreshProblem, systemImage: "wifi.slash")
            } else if filter == .all && store.loadingThreads && store.library.conversations == nil {
                ProgressView().padding(40)
            } else {
                VStack(spacing: 12) {
                    Text(query.isEmpty ? filter.empty : "No matches").foregroundStyle(.secondary)
                    if filter != .all || !query.isEmpty || workspace != nil {
                        Button("Show all chats") { filter = .all; search = ""; workspace = nil }.buttonStyle(.glass)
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
        ForEach(messages) { row in
            MessageCard(draft: row, summary: index.summary(row), editing: $editing)
                .padding(.top, 12)
        }
    }

    var body: some View {
        LazyVStack(spacing: 0) {
            if multiple {
                HStack {
                    Text(store.workspaceName).font(.subheadline.weight(.medium))
                    if store.threadError != nil { Image(systemName: "wifi.slash") }
                }.foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 12)
            }
            contents(store.chatHomeIndex)
        }
        .sheet(item: $editing) { DraftEditor(item: $0) }
        .modifier(ChatDialogs(actions: actions))
        .sheet(item: $preview) { target in
            let chat = store.library.conversations?.first { $0.id == target.thread }
            PhonePreview(target: target, api: store.api,
                         draft: store.localPrompt(target.thread)?.item ?? chat?.draft,
                         onAdded: { open = chat })
        }
    }
}

struct ChatsView: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @Binding var selection: Destination
    @State private var search = ""
    @State private var workspace: String?
    @State private var owner: GleamStore?
    private var workspaces: [ChatWorkspace] { ChatWorkspace.all(store) }
    private var activeFilter: ChatWorkspace? { workspaces.count > 1 ? workspaces.first { $0.id == workspace } : nil }
    private func routes(_ session: GleamStore, drafts: Bool = false) -> Set<String> {
        // Drafts and submitted envelopes stay on their originating session, even when its route is hidden.
        let choices = drafts ? ChatWorkspace.routes(store) : workspaces
        let filterID = workspace == nil ? nil : activeFilter?.id
        if drafts && filterID == nil {
            return session.chatHomeIndex.draftRoutes
        }
        return Set(choices.filter { $0.store === session && (filterID == nil || filterID == $0.id) }.map(\.route))
    }
    private var destinations: [GleamStore] { store.sessions.filter { !routes($0).isEmpty } }
    private var writableDestinations: [GleamStore] {
        destinations.filter { session in
            let selected = routes(session)
            return workspaces.contains { $0.store === session && selected.contains($0.route) && !$0.readOnly }
        }
    }
    private var visible: [GleamStore] {
        guard filter == .drafts || filter == .unsent else { return destinations }
        let result = store.sessions.filter { session in
            let owners = routes(session, drafts: true)
            return session.chatHomeIndex.messages(filter).contains { row in
                let id = row.queuedRecipient?.id ?? row.recipient?.id ?? row.item.threadID
                return owners.contains(ChatMachine.owner(id) ?? "local")
            }
        }
        return result.isEmpty ? destinations : result
    }

    private func openChat(_ chat: Conversation, on session: GleamStore) {
        owner = session
        open = chat
    }
    @State private var refreshing = false
    @State private var refreshProblem: String?
    @State private var creating = false
    @State private var open: Conversation?
    @State private var filter = ChatFilter.all
    @State private var settings = false
    @State private var app: GleamApp?
    @Namespace private var icons
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var searchBar: some View {
        HStack {
            SwiftUI.Group {
                if refreshing {
                    ProgressView().controlSize(.small)
                } else if let refreshProblem {
                    Button {
                        refreshing = true
                    } label: { Image(systemName: "arrow.clockwise").foregroundStyle(.tint) }
                    .accessibilityLabel(refreshProblem + " Retry")
                } else {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                }
            }.frame(width: 24, height: 44)
            TextField(filter.prompt, text: $search).autocorrectionDisabled()
                .accessibilityIdentifier("chat-search")
                .textInputAutocapitalization(.never)
            if let activeFilter {
                Image(activeFilter.iconAsset)
                    .foregroundStyle(.tint).accessibilityLabel(activeFilter.name)
            }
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
        ChatUsageButton(workspace: activeFilter?.id)
        Button { settings = true } label: {
            headerIcon("Settings", symbol: "gearshape")
        }
        .buttonStyle(.plain)
        if !writableDestinations.isEmpty {
          Button {
            if writableDestinations.count == 1, let first = writableDestinations.first, routes(first).contains("local"), first.library.projects?.isEmpty == true { openChat(.withoutProject, on: first) }
            else { creating = true }
        } label: {
            headerIcon("New chat", symbol: "square.and.pencil")
        }
        .buttonStyle(.plain)
        }
    }

    private var watchingChats: Bool {
        phase == .active && selection == .chats && open == nil && app == nil
    }

    var body: some View {
        let counts = store.sessions.reduce(into: [ChatFilter: Int]()) { counts, session in
            let index = session.chatHomeIndex
            let selected = routes(session)
            let totals = activeFilter == nil && selected.count == 1 + (session.library.machines?.count ?? 0)
                ? index.counts : index.counts(routes: selected, draftRoutes: routes(session, drafts: true))
            counts.merge(totals, uniquingKeysWith: +)
        }
        ScrollView {
            // Keep the strip and search field mounted when flinging back from deep in the list.
            VStack(spacing: 0) {
                if !store.library.items.isEmpty {
                    HomeApps(icons: icons, launch: { item in
                        if store.library.pinned.contains(item.id) { selection = .pinned(item.id) }
                        else { app = item }
                    }, showAll: { selection = .apps })
                    .padding(.top, 2)
                }
                HStack(spacing: 10) {
                    searchBar
                    ChatFilters(filter: $filter, counts: counts, workspace: $workspace, workspaces: workspaces)
                }
                ForEach(visible, id: \.api.namespace) { session in
                    ChatSections(search: $search, filter: $filter, workspace: $workspace,
                                 open: Binding(get: { owner === session ? open : nil }, set: { value in
                                     if let value { openChat(value, on: session) }
                                 }), routes: routes(session), draftRoutes: routes(session, drafts: true), refreshProblem: session.threadError,
                                 multiple: visible.count > 1, showsWorkspaceIcons: workspaces.count > 1)
                        .environment(session)
                }
            }
            // Menu pickers can pass their animation to the list. Apply the new
            // layout immediately so activity indicators never travel between rows.
            .animation(nil, value: workspace)
            .animation(nil, value: filter)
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
        .task(id: visible.compactMap(\.threadError).first) {
            guard let error = visible.compactMap(\.threadError).first else { refreshProblem = nil; return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            refreshProblem = error
        }
        .modifier(HomeRefresh(label: "Refresh chats", refreshing: $refreshing))
        .task(id: refreshing) {
            guard refreshing else { return }
            await store.forEachSession { await $0.loadThreads() }
            refreshing = false
        }
        .task(id: watchingChats) {
            guard watchingChats else { return }
            await store.forEachSession { session in
                while !Task.isCancelled {
                    await session.loadThreads()
                    do { try await session.waitForThreadChanges() } catch { return }
                }
            }
        }
        .task(id: filter) {
            guard filter == .drafts else { return }
            await store.forEachSession { session in
                for row in session.chatHomeIndex.drafts {
                    guard !Task.isCancelled else { return }
                    await session.syncPrompt(row.item)
                }
            }
        }
        .onChange(of: selection) { app = nil }
        .task(id: AppLauncher.shared.widget) {
            guard let id = AppLauncher.shared.widget else { return }
            defer { if AppLauncher.shared.widget == id { AppLauncher.shared.widget = nil } }
            settings = false
            app = nil
            if id == store.chatWidgets.id("activity") {
                open = nil
                filter = .all
            } else if let widget = store.chatWidgets.saved.first(where: { $0.id == id }) {
                if store.library.conversations?.contains(where: { $0.id == widget.thread }) != true {
                    await store.loadThreads()
                }
                guard !Task.isCancelled else { return }
                if let chat = store.library.conversations?.first(where: { $0.id == widget.thread }) {
                    openChat(chat, on: store)
                } else { store.operationError = "This chat is no longer available." }
            } else { store.operationError = "This widget isn’t in the current library." }
        }
        .navigationDestination(item: $app) { item in
            if reduceMotion { ContentHost(item: item) }
            else { ContentHost(item: item).navigationTransition(.zoom(sourceID: item.id, in: icons)) }
        }
        .sheet(isPresented: $settings) { GleamSettings() }
        .navigationDestination(item: $open) { chat in
            if let owner {
                ChatDetail(chat: chat, store: owner) { next in open = next }
                    .environment(owner)
                    .id(owner.api.namespace + "/" + chat.id)
            }
        }
        .sheet(isPresented: $creating) {
            NavigationStack {
                if writableDestinations.count == 1, let session = writableDestinations.first {
                    picker(session)
                } else {
                    List(writableDestinations, id: \.api.namespace) { session in
                        NavigationLink(session.workspaceName) { picker(session) }
                    }.navigationTitle("Workspace").toolbar { Button("Cancel") { creating = false } }
                }
            }
        }
    }

    private func picker(_ session: GleamStore) -> some View {
        let selected = routes(session)
        return ProjectPicker(projects: (session.library.projects ?? []).filter {
            selected.contains(ChatMachine.owner($0.id) ?? "local")
        }, allowUnassigned: selected.contains("local")) { chat in
            creating = false
            openChat(chat, on: session)
        }.environment(session).toolbar { Button("Cancel") { creating = false } }
    }
}

private struct BlockerButton: View {
    let draft: Bool
    let chat: Conversation
    let dismiss: () -> Void
    @State private var presented = false

    var body: some View {
        let title = chat.title
        let reason = chat.blocker ?? ""
        Button { presented.toggle() } label: {
            ChatIndicator.blocked(chat, draft)
                .frame(minWidth: chatActionWidth, minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel((draft ? "Draft, " : "") + "Blocked, " + title + ", " + reason)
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

private enum ThreadBadge: View {
    case draft, reviewDraft, reply

    @ViewBuilder private var label: some View {
        switch self {
        case .draft:
            Text("Draft")
        case .reviewDraft:
            Text("Draft").foregroundStyle(Color.gleamColor(light: 0x805700, dark: 0xffda56))
        case .reply:
            Text("Reply").modifier(ChatTextShimmer(highlight: .white.opacity(0.38), duration: 2.6))
        }
    }

    var body: some View {
        label
            .font(.caption2.weight(.semibold))
            .foregroundStyle(.tint)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(.tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .fixedSize()
    }
}

// Match desktop priority for individual chats and hidden project rows.
private enum ChatIndicator: View, Hashable {
    case reply, working, blocked(Conversation, Bool), choices(String, DesktopMockup, Bool), unread, draft(Bool), unsent

    var hasButton: Bool {
        if case .blocked = self { return true }
        return isChoice
    }

    var isChoice: Bool {
        if case .choices = self { return true }
        return false
    }

    var body: some View {
        Indicator(kind: self).id(self)
    }

    private struct Indicator: View {
        let kind: ChatIndicator
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        var body: some View {
            Group {
                switch kind {
                case .reply:
                    ThreadBadge.reply
                        .accessibilityLabel("Needs input")
                case .working:
                    Group {
                        if reduceMotion {
                            Circle().trim(from: 0.09, to: 0.91)
                                .stroke(.secondary, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                                .frame(width: 13, height: 13)
                        } else {
                            ProgressView().controlSize(.small).tint(.secondary)
                        }
                    }
                    .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                    .accessibilityElement().accessibilityLabel("Working")
                case .unsent:
                    Text("Unsent").font(.caption.weight(.medium)).foregroundStyle(.red)
                case .draft(true):
                    ThreadBadge.draft.tint(Color.unreadChat)
                case .draft(false):
                    ThreadBadge.draft
                case .choices(_, _, true):
                    ThreadBadge.reviewDraft.tint(Color.openChoices)
                case .blocked(_, true):
                    ThreadBadge.draft.tint(.red)
                case .blocked:
                    Circle().fill(Color.red)
                        .frame(width: 7, height: 7)
                        .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                case .choices, .unread:
                    Circle().fill(kind.isChoice ? Color.openChoices : Color.unreadChat)
                        .frame(width: 7, height: 7)
                        .frame(width: chatIndicatorSize, height: chatIndicatorSize)
                        .accessibilityElement().accessibilityLabel(kind.isChoice ? "Open choices" : "Unread")
                }
            }
        }
    }
}
