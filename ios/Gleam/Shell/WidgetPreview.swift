import SwiftUI
import WidgetKit

private enum PreviewSize: String, CaseIterable {
    case small = "Small", medium = "Medium", large = "Large"
    var family: WidgetFamily {
        switch self {
        case .small: .systemSmall
        case .medium: .systemMedium
        case .large: .systemLarge
        }
    }
}

private struct WidgetPreview: View {
    let app: WidgetApp
    var key: String? = "main"
    var pending: [WidgetEdit] = []
    var edit: ((WidgetEdit) -> Void)?
    var expanded: (() -> Void)?
    @State private var size = PreviewSize.medium

    var body: some View {
        VStack(spacing: 16) {
            Picker("Widget size", selection: $size) {
                ForEach(PreviewSize.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented)
                .onChange(of: size) { if size == .large { expanded?() } }
            TimelineView(.periodic(from: .now, by: 60)) { context in
                if let tile = app.snapshot(key, at: context.date) {
                    let card = TileView(app: app, tile: tile.applying(pending), family: size.family,
                                        now: context.date, edit: edit)
                    card.padding(16)
                        .frame(maxWidth: size == .small ? 168 : 364)
                        .frame(height: size == .large ? 360 : 168)
                        .background(card.backdrop)
                        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
                        .shadow(color: .black.opacity(0.08), radius: 8, y: 3)
                }
            }
        }
    }
}

struct ChatWidgetCard: View {
    @Environment(GleamStore.self) private var store
    let handle: String
    let thread: String
    let title: String
    var expanded: (() -> Void)?
    @State private var instructions = false
    @State private var refreshing = false

    var body: some View {
        let widgets = store.chatWidgets
        let id = widgets.id(handle)
        let saved = widgets.saved.contains { $0.id == id }
        VStack(spacing: 12) {
            if let item = widgets.item(id) {
                WidgetPreview(app: item.app, pending: widgets.pending[id] ?? [], edit: { change in
                    Task { await widgets.edit(item, change, store: store) }
                }, expanded: expanded)
                HStack {
                    Button(saved ? "How to add" : "Add to Home Screen", systemImage: "plus.square.on.square") {
                        do {
                            try widgets.save(item)
                            instructions = true
                        } catch { store.operationError = error.localizedDescription }
                    }.buttonStyle(.glass)
                    Spacer()
                    Button("Refresh widget", systemImage: "arrow.clockwise") {
                        Task { await refresh() }
                    }.labelStyle(.iconOnly).buttonStyle(.glass).disabled(refreshing)
                }
                .sheet(isPresented: $instructions) { WidgetInstructions(title: item.app.name) }
            } else {
                VStack(spacing: 12) {
                    Label(title, systemImage: "rectangle.grid.1x2")
                    if widgets.problems[id] == nil { ProgressView() }
                    else { Button("Retry") { Task { await refresh() } }.buttonStyle(.glass) }
                }.frame(maxWidth: .infinity, minHeight: 204)
            }
            if let issue = widgets.problems[id] {
                Text(issue).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .font(.subheadline)
        .padding(16)
        .frame(maxWidth: 420)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 28))
        .task(id: handle) { await refresh() }
    }

    private func refresh() async {
        refreshing = true
        defer { refreshing = false }
        await store.chatWidgets.fetch(handle, thread: thread, store: store, force: true)
    }
}

private struct WidgetInstructions: View {
    @Environment(\.dismiss) private var dismiss
    let title: String

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 20) {
                Label("Touch and hold an empty area on your Home Screen.", systemImage: "hand.tap")
                Label("Tap Edit, then Add Widget and find Gleam.", systemImage: "plus")
                Label("Add **Gleam apps** in your preferred size and tap **Done**.", systemImage: "rectangle.grid.1x2")
                Label("Touch and hold the widget, tap **Edit Widget** and choose **\(title)**.", systemImage: "checkmark")
            }
            .labelStyle(.titleAndIcon).padding(24)
            .navigationTitle("Add to Home Screen").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
        }.presentationDetents([.medium, .large])
    }
}

struct ManageWidgets: View {
    @Environment(GleamStore.self) private var store
    @State private var apps = [WidgetApp]()

    var body: some View {
        let widgets = store.chatWidgets
        List {
            if Pairing.messagingKey != nil {
                WidgetLink(app: widgets.activity(store), key: "main")
            }
            if !widgets.saved.isEmpty {
                Section("From chats") {
                    ForEach(widgets.saved) { item in
                        WidgetLink(app: item.app, key: "main")
                            .swipeActions {
                                Button("Remove", role: .destructive) {
                                    do { try widgets.remove(item) }
                                    catch { store.operationError = error.localizedDescription }
                                }
                            }
                    }
                }
            }
            ForEach(apps.filter { !$0.tiles.isEmpty }) { app in
                Section(app.name) {
                    AppWidgetLinks(app: app)
                }
            }
            if !apps.isEmpty {
                Section("App shortcuts") {
                    ForEach(apps) { app in
                        WidgetLink(app: app, key: nil)
                            .accessibilityIdentifier("widget-shortcut-\(app.name)")
                    }
                }
            }
        }
        .navigationTitle("Widgets")
        .task { await reload() }
        .refreshable {
            for item in widgets.saved { await widgets.fetch(item.handle, thread: item.thread, store: store, force: true) }
            await reload()
        }
    }

    private func reload() async {
        do {
            try await WidgetPublisher.shared.sync(WidgetIndex(store))
            apps = WidgetCatalog.read().filter { $0.standalone != true }
        } catch { store.operationError = error.localizedDescription }
    }
}

struct AppWidgetLinks: View {
    let app: WidgetApp

    var body: some View {
        ForEach(app.tiles.keys.sorted(), id: \.self) { key in
            WidgetLink(app: app, key: key)
        }
    }
}

private struct WidgetLink: View {
    @Environment(GleamStore.self) private var store
    let app: WidgetApp
    let key: String?

    var body: some View {
        let name = app.standalone == true ? app.name : key.flatMap { app.tiles[$0]?.title } ?? app.name
        let id = app.choiceID(key)
        return NavigationLink {
            if let item = store.chatWidgets.saved.first(where: { $0.id == app.id }) {
                ScrollView {
                    ChatWidgetCard(handle: item.handle, thread: item.thread, title: name).padding()
                }.navigationTitle(name).navigationBarTitleDisplayMode(.inline)
            } else {
                WidgetExample(app: app, key: key, title: name)
            }
        } label: {
            HStack {
                Label(name, systemImage: app.icon)
                if store.library.hiddenWidgetIDs?.contains(id) == true {
                    Spacer()
                    Image(systemName: "eye.slash").foregroundStyle(.secondary)
                        .accessibilityLabel("Hidden from picker")
                }
            }
        }
        .swipeActions {
            if app.standalone != true { PickerVisibility(id: id) }
        }
    }
}

private struct PickerVisibility: View {
    @Environment(GleamStore.self) private var store
    let id: String

    var body: some View {
        let hidden = store.library.hiddenWidgetIDs?.contains(id) == true
        Button(hidden ? "Show in picker" : "Hide from picker", systemImage: hidden ? "eye" : "eye.slash") {
            store.setWidgetHidden(!hidden, id: id)
        }
    }
}

private struct WidgetExample: View {
    let app: WidgetApp
    let key: String?
    let title: String
    @State private var instructions = false
    @State private var pending = [WidgetEdit]()
    @Environment(GleamStore.self) private var store

    var body: some View {
        let scope = app.choiceID(key)
        ScrollView {
            VStack(spacing: 20) {
                WidgetPreview(app: app, key: key, pending: pending, edit: { edit in
                    guard let key, let control = app.tiles[key]?.controls?.first(where: { $0.key == edit.key }) else { return }
                    Task {
                        do {
                            _ = try await ChangeWidget(scope, control: control, value: edit.value).perform()
                            pending = WidgetActions.pending(scope)
                            WidgetCenter.shared.reloadTimelines(ofKind: WidgetCatalog.kind)
                        } catch { store.operationError = error.localizedDescription }
                    }
                }).onAppear { pending = WidgetActions.pending(scope) }
                if store.library.hiddenWidgetIDs?.contains(scope) != true {
                    Button("Add to Home Screen", systemImage: "plus.square.on.square") { instructions = true }
                        .buttonStyle(.glass)
                }
                if app.standalone != true {
                    PickerVisibility(id: scope)
                }
            }.padding(20)
        }
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $instructions) { WidgetInstructions(title: title) }
    }
}
