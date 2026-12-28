#if DEBUG && targetEnvironment(simulator)
import SwiftUI
import WidgetKit

/// Render a contact sheet with the exact views compiled into the extension.
struct WidgetProof: View {
    struct Sample: Decodable {
        let x, y: Int
        let family: String
        let tile: Tile
    }
    let samples: [Sample]
    static func export() {
        let folder = URL.documentsDirectory
        do {
            let data = try Data(contentsOf: folder.appending(path: "widgets.json"))
            let samples = try JSONDecoder().decode([Sample].self, from: data)
            for sample in samples where !sample.tile.valid {
                throw NSError(domain: "Invalid widget at (\(sample.x), \(sample.y))", code: 1)
            }
            let renderer = ImageRenderer(content: Self(samples: samples).environment(\.colorScheme, .light))
            renderer.scale = 3
            let image = renderer.uiImage
            try image?.jpegData(compressionQuality: 0.95)?.write(to: folder.appending(path: "widgets.jpg"), options: .atomic)
            try image?.pngData()?.write(to: folder.appending(path: "widgets.png"), options: .atomic)
        } catch {
            try? String(describing: error).write(to: folder.appending(path:"widget-error.txt"), atomically: true, encoding:.utf8)
        }
    }

    private let step: CGFloat = 192
    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(samples.enumerated(), id: \.offset) { _, sample in
                card(sample).offset(x: step * CGFloat(sample.x), y: step * CGFloat(sample.y))
            }
        }
        .frame(width: step*6-16, height: step*CGFloat(samples.map { $0.y + ($0.family == "large" ? 2 : 1) }.max() ?? 1)-16, alignment: .topLeading)
        .padding(32)
        .background(LinearGradient(colors: [Color(red:0.88,green:0.91,blue:0.97), Color(red:0.94,green:0.92,blue:0.98), Color(red:0.86,green:0.91,blue:0.95)], startPoint: .topLeading, endPoint: .bottomTrailing))
    }

    private func card(_ sample: Sample) -> some View {
        let family: WidgetFamily = switch sample.family {
        case "large": .systemLarge
        case "medium": .systemMedium
        default: .systemSmall
        }
        let app = WidgetApp(id:"preview", name:sample.tile.title, icon:"star", accent:"blue", revision:"preview", tiles:[:])
        let view = TileView(app: app, tile: sample.tile, family: family)
        return view.padding(16)
            .frame(width: family == .systemSmall ? 176 : 368, height: family == .systemLarge ? 368 : 176)
            .background(view.backdrop)
            .clipShape(RoundedRectangle(cornerRadius: 32, style: .continuous))
            .shadow(color: .black.opacity(0.09), radius: 6, y: 3)
    }
}
#endif
