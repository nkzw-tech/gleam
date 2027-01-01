import AppIntents
import SwiftUI
import WidgetKit

extension GleamDownloads {
    func widgetID(_ item: GleamApp) -> String {
        root.lastPathComponent + "." + (item.installation?.id ?? item.id)
    }
}

struct WidgetIndex: Equatable {
    var apps: [WidgetApp]
    var manifests: [String: URL] = [:]

    @MainActor init(_ store: GleamStore) {
        apps = store.chatWidgets.saved.map(\.app)
        if Pairing.messagingKey != nil { apps.append(store.chatWidgets.activity(store)) }
        let hidden = Dictionary(grouping: store.library.hiddenWidgetIDs ?? []) {
            String($0.prefix { $0 != "/" })
        }
        for app in store.library.orderedApps where app.valid {
            let id = store.disk.widgetID(app)
            let installed = store.library.installed[app.id]
            apps.append(WidgetApp(id: id, name: String(app.title.prefix(64)), icon: String(app.icon.prefix(80)),
                accent: store.appAccent(app)?.rawValue ?? "purple", revision: installed?.revision ?? "", tiles: [:],
                hiddenChoices: hidden[id].map { Set($0) }))
            if let installed, installed.kind == .web, store.disk.widgetID(installed) == id {
                manifests[id] = store.disk.directory(installed).appending(path: "gleam.json")
            }
        }
    }
}

actor WidgetPublisher {
    static let shared = WidgetPublisher()
    private struct Manifest: Decodable {
        let widgets: [String: Tile]
        var widgetFeed: Bool?
    }

    private var registeredShortcuts = false
    private var checked = [String: Date]()
    private var lastScan = Date.distantPast

    // Fetch only explicitly enabled feeds with a placed widget. Never hand
    // the extension an origin, pairing token or Cloudflare credentials.
    func refresh(_ items: [GleamApp], disk: GleamDownloads, api: GleamServer) async {
        guard Date().timeIntervalSince(lastScan) > 300 else { return }
        lastScan = Date()
        guard let configurations = try? await WidgetCenter.shared.currentConfigurations() else { return }
        let placed = Set(configurations.compactMap { info -> String? in
            guard info.kind == WidgetCatalog.kind,
                  let id = info.widgetConfigurationIntent(of: ChooseWidget.self)?.choice?.id,
                  id.contains("/") else { return nil }
            return id.components(separatedBy: "/").first
        })
        UserDefaults.standard.set(placed.contains(disk.root.lastPathComponent + ".widget-activity"), forKey: "gleam.activityPlaced")
        var hasFeeds = false
        for item in items where item.valid && item.kind == .web {
            let id = disk.widgetID(item)
            guard placed.contains(id) else { continue }
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            let file = disk.directory(item).appending(path: "gleam.json")
            guard let bytes = try? Data(contentsOf: file), bytes.count <= 65536,
                  let manifest = try? decoder.decode(Manifest.self, from: bytes),
                  manifest.widgetFeed == true else { continue }
            hasFeeds = true
            guard Date().timeIntervalSince(checked[id] ?? .distantPast) >= 900 else { continue }
            checked[id] = Date()
            guard !Task.isCancelled,
                  let data = try? await api.request(item, "api/widgets", timeout: 5),
                  data.count <= 65536, !Task.isCancelled,
                  let response = try? decoder.decode(Manifest.self, from: data) else { continue }
            var apps = WidgetCatalog.read()
            guard let i = apps.firstIndex(where: { $0.id == id && $0.revision == item.revision }) else { continue }
            let old = apps[i].tiles
            for (key, tile) in response.widgets where manifest.widgets[key]?.type == tile.type && tile.valid && Self.validKey(key) {
                if old[key] != nil { apps[i].tiles[key] = tile }
            }
            if apps[i].tiles != old { try? save(apps) }
        }
        UserDefaults.standard.set(hasFeeds, forKey: "gleam.widgetFeeds")
    }
    private func save(_ next: [WidgetApp]) throws {
        try WidgetCatalog.save(next)
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetCatalog.kind)
    }

    func sync(_ index: WidgetIndex) throws {
        guard !Task.isCancelled else { return }
        let old = WidgetCatalog.read()
        var apps = index.apps
        UserDefaults.standard.set(apps.contains { $0.standalone == true && !$0.id.hasSuffix(".widget-activity") },
                                  forKey: "gleam.chatWidgets")
        for i in apps.indices {
            let app = apps[i]
            if app.standalone == true { continue }
            if let kept = old.first(where: { $0.id == app.id && $0.revision == app.revision }) {
                apps[i].tiles = kept.tiles
            } else if let file = index.manifests[app.id], let bytes = try? Data(contentsOf: file), bytes.count <= 65536 {
                let decoder = JSONDecoder()
                decoder.dateDecodingStrategy = .iso8601
                if let manifest = try? decoder.decode(Manifest.self, from: bytes), manifest.widgets.count <= 6 {
                    apps[i].tiles = manifest.widgets.filter { Self.validKey($0.key) && $0.value.valid }
                }
            }
        }
        if old != apps && !Task.isCancelled {
            lastScan = .distantPast
            try save(apps)
        }
        guard !Task.isCancelled else { return }
        if !registeredShortcuts || !old.elementsEqual(apps, by: { $0.id == $1.id && $0.name == $1.name }) {
            GleamShortcuts.updateAppShortcutParameters()
            registeredShortcuts = true
        }
    }

    static func validKey(_ key: String) -> Bool {
        !key.isEmpty && key.utf8.count <= 40 && key.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
    }

    func update(_ tile: Tile, key: String, id: String, revision: String) throws {
        var apps = WidgetCatalog.read()
        guard Self.validKey(key), tile.valid, tile.type != .launcher,
              let i = apps.firstIndex(where: { $0.id == id && $0.revision == revision }),
              apps[i].tiles[key] != nil || apps[i].tiles.count < 6 else { throw GleamError.invalid }
        guard apps[i].tiles[key] != tile else { return }
        apps[i].tiles[key] = tile
        try save(apps)
    }
}

struct GleamAppEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Gleam app")
    static let defaultQuery = Apps()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { .init(title: "\(name)") }

    struct Apps: EntityQuery {
        func entities(for identifiers: [String]) async throws -> [GleamAppEntity] {
            try await suggestedEntities().filter { identifiers.contains($0.id) }
        }

        func suggestedEntities() async throws -> [GleamAppEntity] {
            WidgetCatalog.read().filter { $0.standalone != true }.map { GleamAppEntity(id: $0.id, name: $0.name) }
        }
    }
}

@MainActor @Observable final class AppLauncher {
    static let shared = AppLauncher()
    var requested: String?
    var widget: String?
    var route: (id: String, hash: String)?

}

struct OpenGleamApp: AppIntent {
    static let title: LocalizedStringResource = "Open Gleam app"
    static let supportedModes: IntentModes = .foreground
    @Parameter(title: "App") var app: GleamAppEntity
    static var parameterSummary: some ParameterSummary { Summary("Open \(\.$app)") }
    @MainActor func perform() async throws -> some IntentResult {
        AppLauncher.shared.route = nil
        AppLauncher.shared.requested = app.id
        return .result()
    }
}

struct GleamShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenGleamApp(),
            phrases: ["Open an app in \(.applicationName)", "Open \(\.$app) in \(.applicationName)"],
            shortTitle: "Open Gleam app",
            systemImageName: "square.grid.2x2"
        )
    }
}
