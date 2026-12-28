import SwiftUI
import WidgetKit
import ImageIO

struct WidgetNode: Codable, Equatable, Identifiable, Sendable {
    enum Kind: String, Codable {
        case widget, row, stack, overlay, grid, spacer, text, icon, image, chart, progress
    }
    struct Style: Codable, Equatable, Sendable {
        var title, name, font, weight, color, fill, align, png, mode, artwork: String?
        var size, gap, padding, radius, width, height, value, stroke: CGFloat?
        var columns, lines: Int?
        var grow, ring: Bool?
        var background: [String]?
        var values: [CGFloat]?
    }
    let id: Int
    let kind: Kind
    let props: Style
    let children: [WidgetNode]

    func valid(depth: Int = 0, remaining: inout Int) -> Bool {
        remaining -= 1
        let p = props
        guard remaining >= 0, depth <= 10, (depth == 0) == (kind == .widget),
              (p.title?.count ?? 0) <= 150, (p.name?.count ?? 0) <= 80,
              (1...16).contains(p.columns ?? 1), (1...5).contains(p.lines ?? 1),
              (1...84).contains(p.size ?? 14), (0...1).contains(p.value ?? 0),
              (1...24).contains(p.stroke ?? 2), (p.background?.count ?? 0) <= 6,
              [p.width,p.height,p.padding,p.radius,p.gap].compactMap({$0}).allSatisfy({ (0...400).contains($0) }),
              (p.values?.count ?? 0) <= 96, p.values?.allSatisfy({ abs($0) <= 1e9 }) != false,
              [p.png,p.artwork].compactMap({$0}).allSatisfy({ Self.bitmap($0) != nil }) else { return false }
        guard Set(children.map(\.id)).count == children.count else { return false }
        return children.allSatisfy { $0.valid(depth: depth + 1, remaining: &remaining) }
    }

    static func bitmap(_ encoded: String) -> UIImage? {
        guard encoded.utf8.count <= 32768, let data = Data(base64Encoded: encoded),
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetType(source) as String? == "public.png",
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString:Any],
              let w = properties[kCGImagePropertyPixelWidth] as? Int, let h = properties[kCGImagePropertyPixelHeight] as? Int,
              w <= 800, h <= 800, CGImageSourceGetCount(source) == 1 else { return nil }
        return UIImage(data: data)
    }
}

extension Tile {
    func layout(_ family: WidgetFamily) -> WidgetNode? {
        guard type == .custom, let views else { return nil }
        switch family {
        case .systemMedium: return views["medium"] ?? views["small"]
        case .systemLarge: return views["large"] ?? views["medium"] ?? views["small"]
        case .accessoryCircular: return views["circular"]
        case .accessoryInline: return views["inline"]
        case .accessoryRectangular: return views["rectangular"]
        default: return views["small"]
        }
    }
}

private func paint(_ hex: String) -> Color {
    let digits = hex.drop(while: { $0 == "#" })
    guard [6,8].contains(digits.count), let number = UInt64(digits, radix: 16) else { return .primary }
    let rgb = digits.count == 8 ? number >> 8 : number
    return Color(red: Double(rgb >> 16)/255, green: Double(rgb >> 8 & 255)/255,
                 blue: Double(rgb & 255)/255, opacity: digits.count == 8 ? Double(number & 255)/255 : 1)
}

struct WidgetTree: View {
    let node: WidgetNode
    @Environment(\.widgetRenderingMode) private var rendering
    @Environment(\.showsWidgetContainerBackground) private var showBackground
    private var p: WidgetNode.Style { node.props }
    private var horizontal: HorizontalAlignment { p.align == "center" ? .center : p.align == "end" ? .trailing : .leading }
    private var vertical: VerticalAlignment { p.align == "start" ? .top : p.align == "end" ? .bottom : .center }

    @ViewBuilder var backdrop: some View {
        if let colors = p.background, !colors.isEmpty {
            LinearGradient(colors: colors.map(paint), startPoint: .topLeading, endPoint: .bottomTrailing)
        } else { Color(uiColor: .systemBackground) }
        if let data = p.artwork, let image = WidgetNode.bitmap(data) {
            GeometryReader { geo in
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: geo.size.width, height: geo.size.height).clipped()
            }
        }
    }

    private var contents: some View {
        ForEach(node.children) { child in WidgetTree(node: child) }
    }

    private var weight: Font.Weight {
        switch p.weight {
        case "heavy": .heavy
        case "bold": .bold
        case "semibold": .semibold
        case "medium": .medium
        default: .regular
        }
    }

    @ViewBuilder private var element: some View {
        switch node.kind {
        case .widget, .stack: VStack(alignment: horizontal, spacing: p.gap ?? 4) { contents }
        case .row: HStack(alignment: vertical, spacing: p.gap ?? 6) { contents }
        case .overlay: ZStack { contents }
        case .grid:
            let gap = p.gap ?? 4
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: gap), count: p.columns ?? 2), spacing: gap) { contents }
        case .spacer: Spacer(minLength: 0)
        case .text:
            let design: Font.Design = p.font == "serif" ? .serif : p.font == "mono" ? .monospaced : p.font == "rounded" ? .rounded : .default
            Text(verbatim: p.title ?? "").font(.system(size: p.size ?? 14, weight: weight, design: design))
                .lineLimit(p.lines ?? 1).minimumScaleFactor((p.lines ?? 1) > 1 ? 1 : 0.7)
                .fixedSize(horizontal: false, vertical: (p.lines ?? 1) > 1)
        case .icon: Image(systemName: p.name ?? "star").font(.system(size: p.size ?? 16, weight: .semibold))
        case .image:
            if let data = p.png, let image = WidgetNode.bitmap(data) {
                Image(uiImage: image).resizable().scaledToFit()
            }
        case .progress:
            if p.ring == true {
                ZStack {
                    Circle().stroke(lineWidth: p.stroke ?? 6).opacity(0.2)
                    Circle().trim(from: 0, to: p.value ?? 0)
                        .stroke(style: StrokeStyle(lineWidth: p.stroke ?? 6, lineCap: .round)).rotationEffect(.degrees(-90))
                }.padding((p.stroke ?? 6)/2)
            } else {
                GeometryReader { geo in
                    Capsule().opacity(0.2).overlay(alignment: .leading) {
                        Capsule().frame(width: geo.size.width * (p.value ?? 0))
                    }
                }.frame(height: p.stroke ?? 6)
            }
        case .chart:
            let graph = Plot(values: p.values ?? [], mode: p.mode ?? "line")
            if p.mode == "bars" || p.mode == "area" { graph.fill() }
            else { graph.stroke(style: StrokeStyle(lineWidth: p.stroke ?? 2, lineCap: .round, lineJoin: .round)) }
        }
    }

    var body: some View {
        let plain = rendering != .fullColor || !showBackground
        if node.kind == .spacer {
            Spacer(minLength: 0)
        } else {
            element
            .foregroundColor(p.color.map { plain ? Color.primary : paint($0) })
            .frame(width: p.width, height: p.height)
            .frame(maxWidth: node.kind == .widget || p.grow == true ? .infinity : nil,
                   maxHeight: node.kind == .widget ? .infinity : nil,
                   alignment: Alignment(horizontal: horizontal, vertical: node.kind == .widget ? .top : .center))
            .padding(p.padding ?? 0)
            .background(p.fill.map { paint($0) } ?? .clear, in: RoundedRectangle(cornerRadius: p.radius ?? 0, style: .continuous))
        }
    }
}

private struct Plot: Shape {
    let values: [CGFloat]
    let mode: String
    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard let low = values.min(), let high = values.max() else { return path }
        let base = mode == "bars" ? min(0,low) : low
        for (i, value) in values.enumerated() {
            let y = high == base ? rect.midY : rect.height * (high - value)/(high - base)
            if mode == "bars" {
                let step = rect.width / CGFloat(values.count)
                path.addRoundedRect(in: CGRect(x: CGFloat(i)*step, y: y, width: step*0.72, height: rect.height-y),
                                    cornerSize: CGSize(width: 3, height: 3))
            } else {
                let point = CGPoint(x: rect.width * CGFloat(i)/CGFloat(max(1,values.count-1)), y: y)
                if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
            }
        }
        if mode == "area" {
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            path.addLine(to: CGPoint(x: 0, y: rect.maxY))
            path.closeSubpath()
        }
        return path
    }
}
