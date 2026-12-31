import SwiftUI

private let chatActionWidth: CGFloat = 44
private let chatIndicatorSize: CGFloat = 26

struct ChatsView: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @Binding var selection: Destination
    @State private var search = ""
    @State private var refreshOnRest = false
    @State private var refreshing = false
    @State private var refreshProblem: String?
    @State private var creating = false
    @State private var open: Conversation?
    @State private var preview: ChatPreview?
    @State private var review: GleamItem?
    @State private var outbox = false
    @State private var rename: Conversation?
    @State private var archive: Conversation?
    @State private var titleDraft = ""
    @State private var busy: String?
    @State private var issue: String?

    private func perform(_ chat: Conversation, _ action: String, title: String? = nil) {
        guard busy == nil else { return }
        busy = chat.id
        Task {
            defer { busy = nil }
            do {
                if action == "dismissBlocker" {
                    try await store.dismissBlocker(chat)
                } else if action == "mark" {
                    try await store.setRead(chat, unread: !store.unread(chat))
                } else if let next = try await store.updateChat(chat, action: action, title: title) {
                    open = next
                }
            } catch { issue = error.localizedDescription }
        }
    }

    @ViewBuilder private func options(_ chat: Conversation) -> some View {
        let unread = store.unread(chat)
        Button(unread ? "Mark as read" : "Mark as unread", systemImage: unread ? "envelope.open" : "envelope") { perform(chat, "mark") }
        if let item = store.library.openMockups(store.feedback)[chat.id] {
            Button("Mark as resolved", systemImage: "checkmark") { store.resolveReview(item) }
        }
        ForEach(store.library.items.filter { store.library.origins?[$0.key] == chat.id && store.library.resolvedReviews?.contains($0.key) == true }) { item in
            Button("Reopen " + item.title, systemImage: "arrow.uturn.backward") { store.resolveReview(item, reopen: true) }
        }
        AccentMenu(id: chat.id, chat: true)
        Button("Rename chat", systemImage: "pencil") { titleDraft = chat.title; rename = chat }
        Button("Branch chat", systemImage: "arrow.triangle.branch") { perform(chat, "branch") }
        Button("Copy title", systemImage: "doc.on.doc") { UIPasteboard.general.string = chat.title }
        Divider()
        Button("Archive chat", systemImage: "archivebox", role: .destructive) { archive = chat }
            .disabled(chat.active == true)
    }

    private func status(_ chats: [Conversation], mockups: [String: GleamItem]) -> ChatIndicator? {
        if chats.contains(where: { $0.waiting == true }) { return .reply }
        if chats.contains(where: { $0.active == true || $0.id == busy }) { return .working }
        if let chat = chats.first(where: { $0.blocker != nil }) {
            return .blocked(chat)
        }
        for chat in chats {
            if let item = mockups[chat.id] { return .choices(item) }
            if let link = chat.mockups?.first { return .desktop(chat.id, link) }
        }
        return chats.contains(where: { store.unread($0) }) ? .unread : nil
    }

    @ViewBuilder private func indicatorButton(_ indicator: ChatIndicator?) -> some View {
        if case .blocked(let chat) = indicator {
            BlockerButton(chat: chat) { perform(chat, "dismissBlocker") }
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

    private var groups: [Group] {
        let projects = store.library.projects ?? []
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let known = Set(projects.map(\.id))
        let matches = (store.library.conversations ?? []).filter {
            query.isEmpty || $0.title.localizedStandardContains(query)
                || $0.project.localizedStandardContains(query)
        }
        let byProject = Dictionary(grouping: matches) { chat in
            chat.projectID.flatMap { known.contains($0) ? $0 : nil } ?? ""
        }
        var groups = projects.compactMap { project -> Group? in
            let threads = byProject[project.id] ?? []
            guard query.isEmpty || !threads.isEmpty || project.name.localizedStandardContains(query)
            else { return nil }
            return Group(project: project, threads: threads)
        }
        if let others = byProject[""] { groups.append(Group(project: nil, threads: others)) }
        return groups
    }

    @ViewBuilder private func mark(_ project: ChatProject?) -> some View {
        let colors: [String:Color] = ["blue":.blue,"green":.green,"orange":.orange,"red":.red,"purple":.purple,"pink":.pink,"yellow":.yellow,"teal":.teal]
        let color = colors[project?.tint ?? "blue"] ?? accent.color
        let shape = RoundedRectangle(cornerRadius: 11, style: .continuous)
        ZStack {
            shape.fill(color.gradient)
            if let bytes = project?.artwork, bytes.count < 20000, let icon = UIImage(data: bytes) {
                let template = project?.template == true
                Image(uiImage: icon).renderingMode(template ? .template : .original)
                    .resizable().scaledToFit().padding(template ? 3 : 0)
            } else {
                Image(systemName: project == nil ? "bubble.left.and.bubble.right.fill" : "folder.fill")
                    .font(.system(size: 15))
            }
        }.foregroundStyle(.white).frame(width: 26,height: 26).clipShape(shape)
        .overlay(shape.strokeBorder(.white.opacity(0.2)))
        .shadow(color: color.opacity(0.2),radius: 2,y: 1)
    }

    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple

    @ViewBuilder private func section(_ group: Group, mockups: [String: GleamItem]) -> some View {
        let project = group.project
        let count = group.threads.count
        let single = count == 1 && project != nil && search.isEmpty
        let folded = search.isEmpty && store.library.foldedProjects?.contains(group.id) == true
        let expanded = !search.isEmpty || store.library.expandedProjects?.contains(group.id) == true
        let title = project?.name ?? "Chats"
        let hidden = single || folded ? group.threads : (expanded ? [] : Array(group.threads.dropFirst(5)))
        let indicator = status(hidden, mockups: mockups)
        HStack(spacing: 0) {
            Button {
                if single { open = group.threads.first }
                else if count == 0 && project?.local != true { open = project?.newChat }
                else { store.toggleProject(group.id) }
            } label: {
                HStack(spacing: 10) {
                    mark(project)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(title).fontWeight(.semibold).lineLimit(1)
                            if !single && count > 0 && search.isEmpty {
                                Image(systemName: folded ? "chevron.right" : "chevron.down")
                                    .font(.caption2.bold()).foregroundStyle(.secondary)
                            }
                        }
                        if single, let chat = group.threads.first {
                            Text(chat.title).font(.callout).lineLimit(1).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 0)
                    if let indicator, !indicator.hasButton { indicator }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .padding(.vertical, single ? 5 : 0).contentShape(Rectangle())
            }
            .contextMenu { if single, let chat = group.threads.first { options(chat) } }
            indicatorButton(indicator)
            if !folded && count > 5 && search.isEmpty {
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
                let status = status([chat], mockups: mockups)
                HStack(spacing: 0) {
                    Button { open = chat } label: {
                        HStack(spacing: 8) {
                            Text(chat.title).font(.callout).lineLimit(1)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if let status, !status.hasButton {
                                status.tint((store.chatAccent(chat) ?? accent).color)
                                    .frame(minWidth: chatActionWidth)
                            }
                        }
                        .padding(.leading, 36)
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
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
            TextField("Search threads", text: $search).autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            if !search.isEmpty {
                Button("Clear", systemImage: "xmark.circle.fill") { search = "" }
                    .foregroundStyle(.secondary).labelStyle(.iconOnly)
            }
        }
        .padding(.horizontal, 14).frame(minHeight: 44)
        .background(.secondary.opacity(0.10), in: Capsule()).padding(.vertical, 10)
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                GleamTitle(title: "Chats") {
                    Button("Outbox", systemImage: "paperplane") { outbox = true }
                        .labelStyle(.iconOnly).buttonStyle(.glass)
                    Button("New chat", systemImage: "square.and.pencil") {
                        if store.library.projects?.isEmpty == true { open = .withoutProject }
                        else { creating = true }
                    }
                    .labelStyle(.iconOnly).buttonStyle(.glass)
                }
                .padding(.top, 8)
                searchBar
                let sections = groups
                if sections.isEmpty {
                    if let refreshProblem {
                        ContentUnavailableView(refreshProblem, systemImage: "wifi.slash")
                    } else if store.loadingThreads {
                        ProgressView().padding(40)
                    } else {
                        ContentUnavailableView("No chats", systemImage: "bubble.left.and.bubble.right")
                    }
                } else {
                    let mockups = store.library.openMockups(store.feedback)
                    ForEach(sections) { group in section(group, mockups: mockups) }
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 18).padding(.bottom, 16)
            .frame(maxWidth: 680).frame(maxWidth: .infinity)
        }
        .background(GleamBackground())
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("Chats")
        .toolbar(.hidden, for: .navigationBar)
        .task(id: store.threadError) {
            guard let error = store.threadError else { refreshProblem = nil; return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            refreshProblem = error
        }
        // Keep the content inset constant through the entire rubber-band rebound.
        .onScrollPhaseChange { old, next, context in
            if old == .interacting {
                let geometry = context.geometry
                refreshOnRest = geometry.contentOffset.y + geometry.contentInsets.top < -72
            }
            if next == .idle && refreshOnRest {
                refreshOnRest = false
                refreshing = true
            }
        }
        .accessibilityAction(named: "Refresh chats") { refreshing = true }
        .task(id: refreshing) {
            guard refreshing else { return }
            await store.loadThreads()
            refreshing = false
        }
        .task(id: phase == .active && selection == .chats && open == nil) {
            while phase == .active && selection == .chats && open == nil && !Task.isCancelled {
                await store.loadThreads()
                do { try await store.waitForThreadChanges() } catch { return }
            }
        }
        .navigationDestination(isPresented: $outbox) { OutboxView(selection: $selection) }
        .navigationDestination(item: $review) { item in ContentHost(item: item) }
        .navigationDestination(item: $open) { chat in
            ChatDetail(chat: chat, store: store) { next in open = next }.id(chat.id)
        }
        .alert("Rename chat", isPresented: Binding(get: { rename != nil }, set: { if !$0 { rename = nil } }), presenting: rename) { chat in
            TextField("Title", text: $titleDraft)
            Button("Save") { perform(chat, "rename", title: titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .disabled(titleDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || titleDraft.utf16.count > 240)
            Button("Cancel", role: .cancel) {}
        }
        .alert("Archive chat?", isPresented: Binding(get: { archive != nil }, set: { if !$0 { archive = nil } }), presenting: archive) { chat in
            Button("Archive", role: .destructive) { perform(chat, "archive") }
            Button("Cancel", role: .cancel) {}
        } message: { Text($0.title) }
        .alert("Couldn’t update chat", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK") {}
        } message: { Text(issue ?? "") }
        .sheet(item: $preview) { PhonePreview(target: $0, api: store.api) }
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
                    Text("Reply")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tint)
                        .modifier(ChatTextShimmer(highlight: .white.opacity(0.82), duration: 2.6))
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(.tint.opacity(0.12), in: Capsule())
                        .fixedSize()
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
