import SwiftUI

struct ConversationPicker: View {
    @Environment(GleamStore.self) private var store
    let selected: Conversation?
    let choose: (Conversation) -> Void
    @State private var query = ""
    @State private var project: ChatProject?

    private var projects: [ChatProject] { store.library.projects ?? [] }
    private var chats: [Conversation] {
        (store.library.conversations ?? []).filter {
            (project == nil || $0.projectID == project?.id) &&
            (query.isEmpty || $0.title.localizedStandardContains(query) || $0.project.localizedStandardContains(query))
        }
    }

    var body: some View {
        List {
            if projects.isEmpty {
                Button("New chat", systemImage: "square.and.pencil") { choose(.withoutProject) }
            } else {
                Section {
                    Picker("Project", selection: $project) {
                        Text("All projects").tag(nil as ChatProject?)
                        ForEach(projects) { project in Text(project.name).tag(Optional(project)) }
                    }
                    if let project, project.local != true {
                        Button("New chat", systemImage: "square.and.pencil") { choose(project.newChat) }
                    } else {
                        NavigationLink {
                            ProjectPicker(projects: projects, choose: choose)
                        } label: {
                            Label("New chat", systemImage: "square.and.pencil")
                        }
                    }
                }
            }
            Section {
                ForEach(chats) { chat in
                    Button {
                        choose(chat)
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(chat.title).font(.body.weight(.medium)).lineLimit(2)
                                HStack {
                                    Text(chat.project)
                                    Spacer()
                                    Text(Date(timeIntervalSince1970: Double(chat.updated)), format: .relative(presentation: .named))
                                }
                                .font(.footnote).foregroundStyle(.secondary)
                            }
                            if selected?.id == chat.id {
                                Image(systemName: "checkmark").foregroundStyle(.tint)
                            }
                        }.padding(.vertical, 4).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected?.id == chat.id ? .isSelected : [])
                }
                if chats.isEmpty && store.threadError == nil {
                    if store.loadingThreads { ProgressView() }
                    else if query.isEmpty { Text("No chats yet").foregroundStyle(.secondary) }
                    else { ContentUnavailableView.search(text: query) }
                }
            }
            if let error = store.threadError {
                Section {
                    Text(error).foregroundStyle(.secondary)
                    Button("Retry") { Task { await store.loadThreads() } }
                }
            }
        }
        .searchable(text: $query, prompt: "Search chats and projects")
        .navigationTitle("Choose a chat")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.loadThreads() }
    }
}

struct ProjectPicker: View {
    @Environment(GleamStore.self) private var store
    let projects: [ChatProject]
    var allowUnassigned = true
    let choose: (Conversation) -> Void
    @State private var search = ""
    var body: some View {
        List {
            if allowUnassigned && (search.isEmpty || "No project".localizedStandardContains(search)) {
                Button("No project", systemImage: "bubble.left.and.bubble.right") { choose(.withoutProject) }
            }
            ForEach(projects.filter { $0.local != true && (search.isEmpty || $0.name.localizedStandardContains(search)) }) { project in
                let machine = store.library.machine(for: project.id)
                Button {
                    choose(project.newChat)
                } label: {
                    Label { Text(project.name) } icon: {
                        if let machine { Image(machine.iconAsset) } else { Image(systemName: "folder") }
                    }
                    if let machine { Text(machine.name).foregroundStyle(.secondary) }
                }.disabled(machine?.online == false)
            }
        }
        .tint(.primary)
        .searchable(text: $search, prompt: "Search projects")
        .navigationTitle("New chat")
        .navigationBarTitleDisplayMode(.inline)
    }
}
