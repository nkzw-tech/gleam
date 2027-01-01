import SwiftUI
import BackgroundTasks
import UserNotifications

@main
struct GleamMobile: App {
    init() {
        UNUserNotificationCenter.current().delegate = CompletionBanners.shared
    }

    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple
    @State private var store = Pairing.makeStore()

    @State private var pairingRevision = 0
    private struct Invitation: Identifiable { let id: URL }
    @State private var invitation: Invitation?
    @ViewBuilder var root: some View {
        if Pairing.server == nil { ConnectMac(link:nil) }
        else { MainTabs() }
    }
    var body: some Scene {
        WindowGroup {
            let index = WidgetIndex(store)
            Group {
                #if DEBUG && targetEnvironment(simulator)
                if ProcessInfo.processInfo.environment["GLEAM_WIDGET_GALLERY"] != nil { WidgetGallery() }
                else { root }
                #else
                root
                #endif
            }
                .id(pairingRevision)
                .task(id: index) {
                    do { try await WidgetPublisher.shared.sync(index) }
                    catch { print("Widget sync failed", error) }
                }
                .onOpenURL { url in
                    guard url.scheme == "gleam" else { return }
                    if url.host == "widget" {
                        AppLauncher.shared.widget = url.lastPathComponent
                        return
                    }
                    if url.host == "app" {
                        let id = url.lastPathComponent
                        AppLauncher.shared.route = nil
                        if let hash = url.fragment(percentEncoded: false), hash.hasPrefix("/"), hash.utf8.count <= 256,
                           store.library.orderedApps.contains(where: { $0.kind == .web && store.disk.widgetID($0) == id }),
                           WidgetCatalog.read().first(where: { $0.id == id })?.tiles.values.contains(where: { $0.route == "#" + hash }) == true {
                            AppLauncher.shared.route = (id, hash)
                        }
                        AppLauncher.shared.requested = id
                        return
                    }
                    guard url.host == "pair" else { return }
                    invitation = Invitation(id: url)
                }
                .sheet(item: $invitation) { ConnectMac(link: $0.id) }
                .onReceive(NotificationCenter.default.publisher(for:Pairing.changed)) { _ in
                    invitation = nil
                    store = Pairing.makeStore(reusing: store)
                    pairingRevision += 1
                }
                .modifier(AccessModifier(store:store))
                .environment(store)
                .tint(accent.color)
                .task(id: pairingRevision) {
                    // Cache the picker before going offline, independently of the catalog.
                    await store.forEachSession { session in
                        if session.api.messagingKey != nil { await session.loadThreads() }
                    }
                }
                .task(id: scenePhase == .active ? pairingRevision : nil) {
                    guard scenePhase == .active else { return }
                    while !Task.isCancelled {
                        await store.forEachSession { await $0.refresh() }
                        await store.refreshWidgets()
                        do { try await Task.sleep(for: .seconds(45)) } catch { return }
                    }
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .background { InboxAlerts.schedule() }
                }
                .alert("Couldn’t update Gleam", isPresented: Binding(
                    get: { store.sessions.contains { $0.operationError != nil } },
                    set: { if !$0 { store.sessions.forEach { $0.operationError = nil } } }
                )) { Button("OK", role: .cancel) {} } message: {
                    Text(store.sessions.compactMap(\.operationError).first ?? "")
                }
                .alert("Couldn’t save changes", isPresented: Binding(
                    get: { store.sessions.contains { $0.storageError != nil } },
                    set: { if !$0 { store.sessions.forEach { $0.storageError = nil } } }
                )) {
                    Button("OK", role: .cancel) {}
                } message: {
                    Text(store.sessions.compactMap(\.storageError).first ?? "")
                }
        }
        .backgroundTask(.appRefresh(InboxAlerts.identifier)) {
            if await InboxAlerts.enabled { await store.forEachSession { await $0.refresh(background: true) } }
            else if UserDefaults.standard.bool(forKey: "gleam.activityPlaced") { await store.loadThreads() }
            await store.refreshWidgets()
            // A background launch may have no active window to publish the new index.
            try? await WidgetPublisher.shared.sync(WidgetIndex(store))
            await InboxAlerts.schedule()
        }
    }
}

private extension GleamStore {
    func refreshWidgets() async {
        await chatWidgets.refresh(self)
        let installed = library.orderedApps.compactMap { library.installed[$0.id] }
        await WidgetPublisher.shared.refresh(installed, disk: disk, api: api)
    }
}

enum Destination: Hashable {
    case apps, chats, pinned(String)
}

private struct MainTabs: View {
    @Environment(GleamStore.self) private var store
    @State private var selection = Destination.chats
    @State private var apps = AppPool()

    var body: some View {
        TabView(selection: $selection) {
            ForEach(store.library.tabs, id: \.self) { key in
                switch key {
                case "chats":
                    Tab("Chats", systemImage: "bubble.left.and.bubble.right.fill", value: Destination.chats) {
                        NavigationStack { ChatsView(selection: $selection) }
                    }
                case "apps":
                    Tab("Apps", systemImage: "square.grid.2x2.fill", value: Destination.apps) {
                        NavigationStack { LibraryView(selection: $selection) }
                    }
                default:
                    if let item = store.favorites.first(where: { "pin:" + $0.id == key }) { pinnedTab(item) }
                }
            }
        }
        .environment(apps)
        .onChange(of: AppLauncher.shared.widget, initial: true) { _, id in
            if id != nil { selection = .chats }
        }
        .onChange(of: AppLauncher.shared.requested, initial: true) { _, id in
            guard let id else { return }
            guard let item = store.library.orderedApps.first(where: { store.disk.widgetID($0) == id }) else {
                AppLauncher.shared.requested = nil
                store.operationError = "This app is no longer in your library."
                return
            }
            if store.library.pinned.contains(item.id) {
                selection = .pinned(item.id)
                AppLauncher.shared.requested = nil
            } else {
                selection = .apps
            }
        }
        .background { AppWarmup(pool: apps) }
        .onChange(of: store.library.pinned) {
            if case let .pinned(id) = selection, !store.library.pinned.contains(id) {
                selection = .apps
            }
        }
    }

    private func pinnedTab(_ item: GleamApp) -> some TabContent<Destination> {
        Tab(item.title, systemImage: item.icon, value: Destination.pinned(item.id)) {
            PinnedApp(item: item, selection: $selection).id(item.id)
        }
    }
}

private struct PinnedApp: View {
    let item: GleamApp
    @Binding var selection: Destination

    var body: some View {
        NavigationStack {
            ContentHost(item: item, active: selection == .pinned(item.id), pinned:true)
        }
    }
}
