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
            // Hiding a suggestion must not break widgets already on the Home Screen.
            WidgetCatalog.read().flatMap(\.choices).filter { identifiers.contains($0.id) }
        }

        func suggestedEntities() async throws -> [WidgetChoice] {
            WidgetCatalog.read().flatMap { app in
                app.choices.filter { app.hiddenChoices?.contains($0.id) != true }
            }
        }
    }
}

extension WidgetApp {
    func choiceID(_ key: String?) -> String {
        key.map { id + "/" + $0 } ?? id
    }

    var choices: [WidgetChoice] {
        if standalone == true {
            return [WidgetChoice(id: choiceID("main"), name: name,
                                 label: id.hasSuffix(".widget-activity") ? "Gleam" : "From chat")]
        }
        return [WidgetChoice(id: id, name: name, label: "Open app")] +
            tiles.keys.sorted().compactMap { key in
                guard let tile = tiles[key] else { return nil }
                return WidgetChoice(id: choiceID(key), name: tile.title,
                                    label: tile.title == name ? "App widget" : name)
            }
    }
}

struct ChooseWidget: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Gleam widget"
    @Parameter(title: "App widget") var choice: WidgetChoice?
}
