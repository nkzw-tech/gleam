import AppIntents
import SwiftUI
import WidgetKit

struct WidgetChoice: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "App widget")
    static let defaultQuery = Choices()
    let id: String
    let name: String
    let label: String
    var displayRepresentation: DisplayRepresentation { .init(title: "\(name)", subtitle: "\(label)") }

    struct Choices: EntityQuery {
        func entities(for identifiers: [String]) async throws -> [WidgetChoice] {
            try await suggestedEntities().filter { identifiers.contains($0.id) }
        }

        func suggestedEntities() async throws -> [WidgetChoice] {
            WidgetCatalog.read().flatMap { app in
                if app.standalone == true {
                    return [WidgetChoice(id: app.id + "/main", name: app.name, label: "Gleam")]
                }
                return [WidgetChoice(id: app.id, name: app.name, label: "Open app")] +
                app.tiles.keys.sorted().compactMap { key in
                    guard let tile = app.tiles[key] else { return nil }
                    return WidgetChoice(id: app.id + "/" + key, name: app.name, label: tile.title)
                }
            }
        }
    }
}

struct ChooseWidget: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Gleam widget"
    @Parameter(title: "App widget") var choice: WidgetChoice?
}
