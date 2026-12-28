import AppIntents
import SwiftUI
import UniformTypeIdentifiers

struct DownloadsView: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var downloading = false

    private var installed: Int { store.library.items.filter(store.current).count }

    var body: some View {
        NavigationStack {
            List {
                Appearance()
                NavigationLink("Home Screen shortcuts") { HomeScreenShortcuts() }
                NavigationLink("Voice input") { VoiceSettings() }
                Section("Connected Mac") {
                    if let server=Pairing.server { Label(server.host ?? "Mac",systemImage:"desktopcomputer") }
                    if store.readOnly {Text("Read only").foregroundStyle(.secondary)}
                    ForEach(Pairing.others,id:\.self) { url in
                        Button("Switch to " + (url.host ?? "Mac")) {
                            do {try Pairing.select(url)} catch {store.operationError=error.localizedDescription}
                        }
                    }
                    NavigationLink("Connect a Mac") { ConnectMac(link:nil) }
                }
                Section {
                    NotificationSetting()
                    NavigationLink("Archived items") { ArchivedItems() }
                }
                Section("Offline access") {
                    Label {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(installed) of \(store.library.items.count) downloaded")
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
                    if installed < store.library.items.count {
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
                    HStack(spacing: 12) {
                        AppIcon(item: item, size: 38)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.title).font(.body.weight(.medium))
                            if let error = store.downloadErrors[item.key] {
                                Text(error).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        if store.current(item) {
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
            .refreshable { await store.refresh() }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.labelStyle(.iconOnly)
                }
            }
        }
    }
}

private struct HomeScreenShortcuts: View {
    @Environment(GleamStore.self) private var store
    @State private var icon: IconFile?
    @State private var exporting = false
    @State private var failed = false

    var body: some View {
        List {
            if !store.library.orderedApps.isEmpty {
                Section {
                    Menu("Save app icon to Files", systemImage: "square.and.arrow.down") {
                        ForEach(store.library.orderedApps) { item in
                            Button(item.title) { saveIcon(item) }
                        }
                    }
                } footer: {
                    Text("Shortcuts uses its own icon by default. Save the app’s icon here to use it on your Home Screen.")
                }
            }
            Section("Create a shortcut") {
                Text("In Shortcuts, tap + and search for “Open Gleam app”. Add the action and choose your app.")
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

private struct Appearance: View {
    @Environment(GleamStore.self) private var store
    @AppStorage("gleam.topAccent") private var top = GleamAccent.blue
    @AppStorage("gleam.bottomAccent") private var bottom = GleamAccent.purple

    var body: some View {
        Section("Appearance") {
            swatches("Top accent", $top)
            swatches("Bottom accent", $bottom)
            NavigationLink("Tab order") { TabOrder() }
            NavigationLink("App settings") {
                let apps = store.library.orderedApps
                List(apps) { app in
                    HStack {
                        AppIcon(item: app, size: 36)
                        Text(app.title)
                        Spacer()
                        AccentMenu(id: app.id)
                            .labelStyle(.iconOnly)
                            .tint((store.appAccent(app) ?? bottom).color)
                            .accessibilityValue(store.library.appAccents?[app.id]?.capitalized ?? "Automatic")
                    }
                }
                .overlay {
                    if apps.isEmpty { ContentUnavailableView("No apps", systemImage: "square.grid.2x2") }
                }
                .navigationTitle("App settings")
            }
        }
    }

    private func swatches(_ label: String, _ selection: Binding<GleamAccent>) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
            HStack(spacing: 0) {
                ForEach(GleamAccent.allCases, id: \.self) { accent in
                    let selected = selection.wrappedValue == accent
                    Button {
                        selection.wrappedValue = accent
                    } label: {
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
                    .accessibilityLabel(label + ", " + accent.rawValue)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }
}

private struct TabOrder: View {
    @Environment(GleamStore.self) private var store

    @State private var preview = "apps"

    private func label(_ key: String) -> (title: String, icon: String) {
        switch key {
        case "inbox": return ("Inbox", "tray.fill")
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
                    .badge(key == "inbox" ? store.library.unreadCount : key == "chats" ? store.outbox.count : 0)
                }
            }
            .frame(height: 84)
            .accessibilityIdentifier("tab-order-preview")
        }
        .navigationTitle("Tab order")
    }
}
