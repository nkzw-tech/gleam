import AppIntents
import SwiftUI
import WidgetKit

struct Entry: TimelineEntry {
    let date: Date
    let app: WidgetApp?
    let tile: Tile?
}

struct Provider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), app: WidgetApp(id: "sample", name: "Snow", icon: "snowflake",
              accent: "blue", revision: "", tiles: [:]), tile: Tile(type: .metric, title: "Hakuba", value: "24 cm", detail: "Overnight snow"))
    }

    func snapshot(for configuration: ChooseWidget, in context: Context) async -> Entry {
        if context.isPreview && configuration.choice == nil { return placeholder(in: context) }
        return entry(configuration)
    }

    func entry(_ configuration: ChooseWidget) -> Entry {
        let parts = configuration.choice?.id.components(separatedBy: "/") ?? []
        let app = WidgetCatalog.read().first { $0.id == parts.first }
        let tile = parts.count == 2 ? app?.tiles[parts[1]] : Tile(type: .launcher)
        return Entry(date: Date(), app: app, tile: tile)
    }

    func timeline(for configuration: ChooseWidget, in context: Context) async -> Timeline<Entry> {
        let current = entry(configuration)
        var entries = [current]
        if current.tile?.type == .countdown {
            let calendar = Calendar.current
            for days in 1...7 {
                if let date = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: current.date)) {
                    entries.append(Entry(date: date, app: current.app, tile: current.tile))
                }
            }
        }
        return Timeline(entries: entries, policy: .after(current.date.addingTimeInterval(3600)))
    }
}

struct WidgetSurface: View {
    let entry: Entry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        if let app = entry.app, let tile = entry.tile {
            let card = TileView(app: app, tile: tile, family: family, now: entry.date)
            var target: URL {
                var parts = URLComponents(url: app.url, resolvingAgainstBaseURL: false)
                parts?.fragment = tile.route.map { String($0.dropFirst()) }
                return parts?.url ?? app.url
            }
            card.privacySensitive().widgetURL(target).containerBackground(for: .widget) { card.backdrop }
        } else {
            Label("Choose an app in Edit Widget", systemImage: "square.grid.2x2")
                .font(.caption).containerBackground(.background, for: .widget)
        }
    }
}

@main
struct GleamWidgets: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: WidgetCatalog.kind, intent: ChooseWidget.self, provider: Provider()) { entry in
            WidgetSurface(entry: entry)
        }
        .configurationDisplayName("Gleam apps")
        .description("Open an app or see its latest information.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}
