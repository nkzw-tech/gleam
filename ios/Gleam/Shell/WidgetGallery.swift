#if DEBUG && targetEnvironment(simulator)
import SwiftUI
import WidgetKit

struct WidgetGallery: View {
    let snow = WidgetApp(id: "happo", name: "Hakuba", icon: "mountain.2.fill", accent: "blue", revision: "1", tiles: [:])
    let packing = WidgetApp(id: "packing", name: "Packing", icon: "backpack.fill", accent: "orange", revision: "1", tiles: [:])
    let trip = WidgetApp(id: "trip", name: "Itinerary", icon: "airplane", accent: "purple", revision: "1", tiles: [:])
    let surf = WidgetApp(id: "surf", name: "Shonan", icon: "water.waves", accent: "teal", revision: "1", tiles: [:])
    let metric = Tile(type: .metric, title: "Happo-one", value: "24 cm", detail: "Overnight snow")
    let progress = Tile(type: .progress, title: "Packing", value: "8 of 12", detail: "4 items left", values: [8, 12])
    var body: some View {
        ZStack {
            HomeWallpaper().ignoresSafeArea()
            if ProcessInfo.processInfo.environment["GLEAM_WIDGET_GALLERY"] == "lock" {
                lockScreen
            } else { home }
        }
    }

    private var lockScreen: some View {
        VStack(alignment: .leading, spacing: 28) {
            Text("Lock Screen widgets").font(.largeTitle.bold())
            HStack(spacing: 14) {
                TileView(app: snow, tile: Tile(type: .launcher), family: .accessoryCircular)
                    .frame(width: 68, height: 68).background(.white.opacity(0.15), in: Circle())
                TileView(app: packing, tile: progress, family: .accessoryCircular)
                    .frame(width: 68, height: 68).background(.white.opacity(0.15), in: Circle())
                TileView(app: snow, tile: metric, family: .accessoryRectangular)
                    .frame(width: 156, height: 72)
            }
            TileView(app: snow, tile: metric, family: .accessoryInline)
        }.padding(18)
    }
    private var home: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Gleam widgets").font(.largeTitle.bold())
            HStack(spacing: 16) {
                card(snow, Tile(type: .launcher))
                card(snow, metric)
            }
            card(snow, Tile(type: .forecast, title: "Hakuba", value: "Fresh snow", detail: "Daily forecast in cm",
                            labels: ["Fri", "Sat", "Sun", "Mon", "Tue", "Wed"], values: [24, 38, 12, 4, 0, 6]), .systemMedium)
            HStack(spacing: 16) {
                card(packing, progress)
                card(surf, Tile(type: .chart, title: "Swell", value: "1.8 m", detail: "Shonan · 12 hours",
                                values: [1.2, 1.1, 1.32, 1.28, 1.6, 1.47, 1.55, 1.51, 1.7, 1.75, 1.68, 1.8]))
            }
            HStack(spacing: 16) {
                card(trip, Tile(type: .countdown, title: "Takeoff", detail: "Tokyo to Sapporo", date: Date().addingTimeInterval(86400 * 3)))
                card(packing, Tile(type: .list, title: "Still to pack", labels: ["Gloves", "Goggles", "Ski pass"]))
            }
        }.padding(.horizontal, 20)
         .task {
             if ProcessInfo.processInfo.environment["GLEAM_WIDGET_GALLERY"] == "export" {
                 WidgetProof.export()
             }
         }
    }

    func card(_ app: WidgetApp, _ tile: Tile, _ family: WidgetFamily = .systemSmall) -> some View {
        let view = TileView(app: app, tile: tile, family: family)
        return view.padding(16).frame(maxWidth: .infinity).frame(height: 164)
            .background(view.backdrop)
            .clipShape(RoundedRectangle(cornerRadius: 30, style: .continuous))
            .shadow(color: .black.opacity(0.06), radius: 6, y: 3)
    }
}
#endif
