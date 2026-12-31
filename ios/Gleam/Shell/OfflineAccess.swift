import AppIntents
import SwiftUI
import UniformTypeIdentifiers

struct GleamSettings: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var apps = false
    @AppStorage("voice.redux") private var redux = false
    @AppStorage("gleam.bottomAccent") private var bottom = GleamAccent.purple

    var body: some View {
        NavigationStack {
            Group {
                if apps { appList } else { general }
            }
            .contentMargins(.top, 14, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .background(GleamBackground())
            .refreshable { await store.refresh() }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Settings", selection: $apps) {
                        Text("General").tag(false)
                        Text("Apps").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .frame(idealWidth: 210)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly)
                }
            }
        }
    }

    private var general: some View {
        List {
            Appearance()
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            Section {
                NavigationLink {
                    TabOrder()
                } label: {
                    SettingsLabel("Tab order", "rectangle.split.3x1.fill", .blue)
                }
            }
            .listRowInsets(.vertical, 8)
            Section("Alerts and voice") {
                NotificationSetting()
                NavigationLink {
                    VoiceSettings()
                } label: {
                    LabeledContent {
                        Text(redux && VoiceModels.shared.installed ? "Parakeet Redux" : "Apple")
                    } label: {
                        SettingsLabel("Voice input", "mic.fill", .blue)
                    }
                }
            }
            .listRowInsets(.vertical, 8)
            Section("Library") {
                NavigationLink {
                    ManageWidgets()
                } label: {
                    SettingsLabel("Widgets", "square.grid.2x2.fill", .purple)
                }
                NavigationLink {
                    HomeScreenShortcuts()
                } label: {
                    SettingsLabel("Home Screen shortcuts", "square.3.layers.3d", .blue)
                }
                NavigationLink {
                    DownloadsView()
                } label: {
                    LabeledContent {
                        Text(downloadSummary(store))
                    } label: {
                        SettingsLabel("Downloads", "icloud.and.arrow.down.fill", .blue)
                    }
                }
                NavigationLink {
                    ArchivedItems()
                } label: {
                    LabeledContent {
                        if let archive = store.library.archived, !archive.isEmpty { Text(archive.count, format: .number) }
                    } label: {
                        SettingsLabel("Archived items", "archivebox.fill", .orange)
                    }
                }
            }
            .listRowInsets(.vertical, 8)
            Section {
                NavigationLink {
                    ConnectedMac()
                } label: {
                    LabeledContent {
                        Text(Pairing.server?.host ?? "Connect").lineLimit(1).truncationMode(.middle)
                    } label: {
                        SettingsLabel("Connected Mac", "desktopcomputer", .teal)
                    }
                }
            }
            .listRowInsets(.vertical, 8)
        }
        .listSectionSpacing(14)
    }

    private var appList: some View {
        let items = store.library.orderedApps
        return List(items) { app in
            NavigationLink {
                AppPreferences(id: app.id)
            } label: {
                HStack(spacing: 12) {
                    AppIcon(item: app, size: 40)
                    Text(app.title)
                    Spacer()
                    Circle().fill((store.appAccent(app) ?? bottom).color).frame(width: 16, height: 16)
                        .accessibilityLabel(store.library.appAccents?[app.id]?.capitalized ?? "Automatic")
                }
            }
        }
        .overlay {
            if items.isEmpty { ContentUnavailableView("No apps", systemImage: "square.grid.2x2") }
        }
    }
}

struct SettingsLabel: View {
    let title: String
    let symbol: String
    let accent: GleamAccent

    init(_ title: String, _ symbol: String, _ accent: GleamAccent) {
        self.title = title
        self.symbol = symbol
        self.accent = accent
    }

    var body: some View {
        Label {
            Text(title)
        } icon: {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 29, height: 29)
                .background(IconPalette(accent).gradient, in: RoundedRectangle.appIcon(29))
        }
        .frame(minHeight: 32)
    }
}

private struct Appearance: View {
    @AppStorage("gleam.topAccent") private var top = GleamAccent.blue
    @AppStorage("gleam.bottomAccent") private var bottom = GleamAccent.purple
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                GleamMark()
                Text("Gleam").font(.title2.bold())
            }
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                control("Top", $top)
                control("Bottom", $bottom)
            }
        }
        .padding(16)
        .background {
            LinearGradient(colors: [top.color, bottom.color], startPoint: .topLeading, endPoint: .bottomTrailing)
                .opacity(0.24)
        }
        .clipShape(.rect(cornerRadius: 26))
    }

    private func control(_ name: String, _ selection: Binding<GleamAccent>) -> some View {
        Menu {
            Picker(name + " accent", selection: selection) {
                ForEach(GleamAccent.allCases, id: \.self) { accent in
                    accent.menuLabel.tag(accent)
                }
            }
            .pickerStyle(.inline)
        } label: {
            HStack(spacing: 8) {
                Circle().fill(selection.wrappedValue.color).frame(width: 18, height: 18)
                Text(name).font(.subheadline.weight(.medium))
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").font(.caption).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.76),
                        in: RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name + " accent")
        .accessibilityValue(selection.wrappedValue.rawValue.capitalized)
    }
}

private struct AppPreferences: View {
    @Environment(GleamStore.self) private var store
    @AppStorage("gleam.bottomAccent") private var bottom = GleamAccent.purple
    @State private var widgets: WidgetApp?
    let id: String

    var body: some View {
        if let app = store.library.orderedApps.first(where: { $0.id == id }) {
            let selection = store.library.appAccents?[id]
            List {
                VStack(spacing: 12) {
                    AppIcon(item: app, size: 76)
                    Text(app.title).font(.title2.bold())
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .listRowBackground((store.appAccent(app) ?? bottom).color.opacity(0.12))
                Section("Accent") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 40), spacing: 0)], spacing: 4) {
                        ForEach(GleamAccent.allCases, id: \.self) { accent in
                            let selected = selection == accent.rawValue
                            Button { store.setAccent(accent.rawValue, for: id, chat: false) } label: {
                                Circle().fill(accent.color)
                                    .frame(width: 28, height: 28)
                                    .overlay {
                                        if selected {
                                            Image(systemName: "checkmark").font(.caption.bold())
                                                .foregroundStyle(Color(uiColor: .systemBackground))
                                        }
                                    }
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(accent.rawValue.capitalized)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }
                    Button {
                        store.setAccent(nil, for: id, chat: false)
                    } label: {
                        HStack {
                            Text("Automatic")
                            Spacer()
                            if selection == nil { Image(systemName: "checkmark") }
                        }
                    }
                    .accessibilityAddTraits(selection == nil ? .isSelected : [])
                }
                Section {
                    PinActions(item: app)
                    NavigationLink {
                        HomeScreenShortcuts(app: app)
                    } label: {
                        Label("Home Screen shortcut", systemImage: "square.3.layers.3d")
                    }
                    DownloadRow(item: app, showTitle: false)
                }
                if let widgets {
                    Section("Widgets") { AppWidgetLinks(app: widgets) }
                }
            }
            .contentMargins(.top, 14, for: .scrollContent)
            .listSectionSpacing(16)
            .task(id: store.library.installed[id]?.revision) {
                widgets = WidgetCatalog.read().first { $0.id == store.disk.widgetID(app) && !$0.tiles.isEmpty }
            }
        } else {
            ContentUnavailableView("App unavailable", systemImage: "app.dashed")
        }
    }
}

private struct ConnectedMac: View {
    @Environment(GleamStore.self) private var store

    var body: some View {
        List {
            Section {
                if let server = Pairing.server { Label(server.host ?? "Mac", systemImage: "desktopcomputer") }
                if store.readOnly { Text("Read only").foregroundStyle(.secondary) }
                ForEach(Pairing.others, id: \.self) { url in
                    Button("Switch to " + (url.host ?? "Mac")) {
                        do { try Pairing.select(url) }
                        catch { store.operationError = error.localizedDescription }
                    }
                }
                NavigationLink("Connect a Mac") { ConnectMac(link: nil) }
            }
        }
        .navigationTitle("Connected Mac")
    }
}

@MainActor private func downloadSummary(_ store: GleamStore) -> String {
    "\(store.library.items.filter(store.current).count) of \(store.library.items.count)"
}

private struct DownloadsView: View {
    @Environment(GleamStore.self) private var store
    @State private var downloading = false

    var body: some View {
        List {
            Section("Offline access") {
                Label {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(downloadSummary(store)) downloaded")
                            .font(.headline)
                        if let error = store.connectionError {
                            Text(error).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                } icon: {
                    Image(systemName: store.connectionError == nil ? "iphone" : "icloud.slash")
                }
                Toggle("Download automatically on Wi-Fi", isOn: Binding(
                    get: { store.library.autoDownload },
                    set: { store.setAutoDownload($0) }
                ))
                if !store.library.items.allSatisfy(store.current) {
                    Button {
                        downloading = true
                        Task {
                            await store.downloadAll()
                            downloading = false
                        }
                    } label: {
                        HStack {
                            Text("Download all")
                            Spacer()
                            if downloading { ProgressView() }
                        }
                    }
                    .disabled(downloading)
                }
            }
            ForEach(store.library.items) { item in
                DownloadRow(item: item)
            }
        }
        .refreshable { await store.refresh() }
        .navigationTitle("Downloads")
    }
}

private struct DownloadRow: View {
    @Environment(GleamStore.self) private var store
    let item: GleamItem
    var showTitle = true

    var body: some View {
        let current = store.current(item)
        HStack(spacing: 12) {
            if showTitle { AppIcon(item: item, size: 38) }
            VStack(alignment: .leading, spacing: 3) {
                if showTitle {
                    Text(item.title).font(.body.weight(.medium))
                } else {
                    Label(current ? "Available offline" : "Download", systemImage: "iphone")
                }
                if let error = store.downloadErrors[item.key] {
                    Text(error).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            if current {
                Image(systemName: "checkmark")
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Downloaded")
            } else if store.transferring.contains(item.key) {
                ProgressView()
            } else {
                Button("Download \(item.title)", systemImage: "icloud.and.arrow.down") {
                    Task { await store.download(item) }
                }
                .labelStyle(.iconOnly)
            }
        }
    }
}

private struct HomeScreenShortcuts: View {
    @Environment(GleamStore.self) private var store
    var app: GleamItem?
    @State private var icon: IconFile?
    @State private var exporting = false
    @State private var failed = false

    var body: some View {
        List {
            if app != nil || !store.library.orderedApps.isEmpty {
                Section {
                    if let app {
                        Button("Save app icon to Files", systemImage: "square.and.arrow.down") { saveIcon(app) }
                    } else {
                        Menu("Save app icon to Files", systemImage: "square.and.arrow.down") {
                            ForEach(store.library.orderedApps) { item in
                                Button(item.title) { saveIcon(item) }
                            }
                        }
                    }
                } footer: {
                    Text("Shortcuts uses its own icon by default. Save the app’s icon here to use it on your Home Screen.")
                }
            }
            Section("Create a shortcut") {
                Text("In Shortcuts, tap + and search for “Open Gleam app”. Add the action and choose \(app?.title ?? "your app").")
                ShortcutsLink().frame(maxWidth: .infinity)
            }
            Section {
                Text("Open the shortcut’s details and tap “Add to Home Screen”.")
                Text("Tap the icon preview, select “Choose File” and pick the saved icon. Enter the app’s name and tap Add.")
            } header: {
                Text("Add it to your Home Screen")
            } footer: {
                Text("Already added it? Remove the old Home Screen icon and add the same shortcut again.")
            }
        }
        .navigationTitle("Home Screen shortcuts")
        .navigationBarTitleDisplayMode(.inline)
        .fileExporter(isPresented: $exporting, document: icon, contentType: .png,
                      defaultFilename: icon?.name) { result in
            if case .failure = result { failed = true }
            icon = nil
        }
        .alert("Couldn’t save the icon", isPresented: $failed) {
            Button("OK", role: .cancel) {}
        }
    }

    private func saveIcon(_ item: GleamItem) {
        let artwork = AppIcon(item: item, size: 512, forExport: true).environment(store)
        let renderer = ImageRenderer(content: artwork)
        guard let data = renderer.uiImage?.pngData() else { failed = true; return }
        icon = IconFile(name: item.title.replacingOccurrences(of: "/", with: "-"), data: data)
        exporting = true
    }

    private struct IconFile: FileDocument {
        static let readableContentTypes: [UTType] = [.png]
        let name: String
        let data: Data

        init(name: String, data: Data) {
            self.name = name
            self.data = data
        }

        init(configuration: ReadConfiguration) throws {
            guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
            self.init(name: configuration.file.filename ?? "Icon", data: data)
        }

        func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
            FileWrapper(regularFileWithContents: data)
        }
    }
}

private struct ArchivedItems: View {
    @Environment(GleamStore.self) private var store
    var body: some View {
        List {
            if let items = store.library.archived {
                if items.isEmpty {
                    ContentUnavailableView("Archive is empty", systemImage: "archivebox")
                }
                ForEach(items) { item in
                    HStack {
                        AppIcon(item: item, size: 38)
                        Text(item.title)
                        Spacer()
                        Button("Restore") { Task { await store.setArchived(item, false) } }
                            .buttonStyle(.bordered)
                            .disabled(store.updatingArchive.contains(item.id))
                    }
                }
            } else if let error = store.operationError {
                Text(error)
                Button("Retry") { Task { await store.loadArchive() } }
            } else { ProgressView() }
        }
        .navigationTitle("Archived items")
        .task { await store.loadArchive() }
        .refreshable { await store.loadArchive() }
    }
}

private struct TabOrder: View {
    @Environment(GleamStore.self) private var store

    @State private var preview = "apps"

    private func label(_ key: String) -> (title: String, icon: String) {
        switch key {
        case "chats": return ("Chats", "bubble.left.and.bubble.right.fill")
        case "apps": return ("Apps", "square.grid.2x2.fill")
        default:
            let app = store.favorites.first { "pin:" + $0.id == key }
            return (app?.title ?? "App", app?.icon ?? "app")
        }
    }

    var body: some View {
        List {
            ForEach(store.library.tabs, id: \.self) { key in
                let tab = label(key)
                Label(tab.title, systemImage: tab.icon)
            }
            .onMove { offsets, destination in
                var order = store.library.tabs
                order.move(fromOffsets: offsets, toOffset: destination)
                store.orderTabs(order)
            }
            Button("Reset to default") { store.orderTabs(nil) }
        }
        .environment(\.editMode, .constant(.active))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            TabView(selection: $preview) {
                ForEach(store.library.tabs, id: \.self) { key in
                    let tab = label(key)
                    Tab(tab.title, systemImage: tab.icon, value: key) {
                        Color(uiColor: .systemGroupedBackground).ignoresSafeArea()
                    }
                }
            }
            .frame(height: 84)
            .accessibilityIdentifier("tab-order-preview")
        }
        .navigationTitle("Tab order")
    }
}
