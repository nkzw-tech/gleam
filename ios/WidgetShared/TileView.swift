import SwiftUI
import WidgetKit

struct TileView: View {
    let app: WidgetApp
    let tile: Tile
    let family: WidgetFamily
    var now = Date()
    var scope: String?
    var edit: ((WidgetEdit) -> Void)?
    private var wide: Bool { family == .systemMedium }
    private var symbol: String { UIImage(systemName: app.icon) == nil ? "square.grid.2x2.fill" : app.icon }
    private var title: String { tile.title.isEmpty ? app.name : tile.title }
    private var color: Color {
        switch app.accent {
        case "orange": .orange
        case "pink": .pink
        case "purple": .purple
        case "red": .red
        case "green": .green
        case "teal": .teal
        default: .blue
        }
    }
    private var headline: String {
        if let date = tile.date, tile.type == .countdown {
            let calendar = Calendar.current
            let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
            if days < 0 { return "Past" }
            return days == 0 ? "Today" : days == 1 ? "Tomorrow" : "\(days) days"
        }
        if let rows = tile.controls {
            if rows.count == 1 && rows[0].kind == "counter" { return String(rows[0].value) }
            let checks = rows.filter { $0.kind == "check" }
            if !checks.isEmpty { return "\(checks.filter { $0.value == 1 }.count) of \(checks.count)" }
        }
        if let value = tile.value { return value }
        if tile.type == .progress, let v = tile.values, v.count == 2 {
            return "\(v[0].formatted()) of \(v[1].formatted())"
        }
        return tile.labels?.first ?? title
    }

    @ViewBuilder var backdrop: some View {
        if let root = tile.layout(family) {
            ZStack { WidgetTree(node: root).backdrop }
        } else { standardBackground }
    }

    private var standardBackground: some View {
        ZStack {
            LinearGradient(colors: [color.opacity(0.20), color.opacity(0.04)], startPoint: .topLeading, endPoint: .bottomTrailing)
            if tile.type == .launcher || tile.type == .countdown || tile.type == .metric {
                GeometryReader { geo in
                    let width = geo.size.width, height = geo.size.height
                    ForEach(0..<3) { i in
                        let y = height * (0.69 + CGFloat(i) * 0.1)
                        Path { p in
                            p.move(to: CGPoint(x: 0, y: y))
                            p.addCurve(to: CGPoint(x: width, y: y - height * 0.21),
                                       control1: CGPoint(x: width * 0.42, y: y + height * 0.24),
                                       control2: CGPoint(x: width * 0.74, y: y - height * 0.32))
                            p.addLine(to: CGPoint(x: width, y: height))
                            p.addLine(to: CGPoint(x: 0, y: height))
                        }.fill(color.opacity(0.09))
                    }
                }
            }
        }.background(.background)
    }

    @ViewBuilder var body: some View {
        if let root = tile.layout(family) {
            WidgetTree(node: root)
        } else { standardBody }
    }

    private var standardBody: some View {
        Group {
            switch family {
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    if tile.type == .launcher {
                        Image(systemName: symbol).font(.title2)
                    } else {
                        VStack(spacing: 2) {
                            Image(systemName: symbol).font(.caption)
                            Text(headline).font(.caption.bold()).padding(.horizontal, 4)
                        }
                    }
                }.accessibilityLabel(title + ", " + headline)
            case .accessoryInline:
                Label(tile.type == .launcher ? app.name : "\(title) · \(headline)", systemImage: symbol)
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 2) {
                    Label(title, systemImage: symbol).font(.caption.bold()).widgetAccentable()
                    if tile.type != .launcher { Text(headline).font(.headline) }
                    if let detail = tile.detail { Text(detail).font(.caption) }
                }.frame(maxWidth: .infinity, alignment: .leading)
            default:
                home
            }
        }.lineLimit(1).minimumScaleFactor(0.72)
    }

    @ViewBuilder private func action<Label: View>(_ control: WidgetControl, value: Int,
                                                 @ViewBuilder label: () -> Label) -> some View {
        if let scope {
            Button(intent: ChangeWidget(scope, control: control, value: value), label: label)
        } else if let edit {
            Button { edit(WidgetEdit(key: control.key, kind: control.kind, value: value)) } label: { label() }
        } else {
            label()
        }
    }

    private func step(_ row: WidgetControl, delta: Int) -> some View {
        action(row, value: delta) {
            Image(systemName: delta > 0 ? "plus" : "minus")
                .font(.caption.bold()).foregroundStyle(color)
                .frame(width: 28, height: 28).background(color.opacity(0.14), in: Circle())
                .accessibilityLabel((delta > 0 ? "Increase " : "Decrease ") + row.label)
        }
    }

    @ViewBuilder private func activity(_ counts: [Double], labels: [String]) -> some View {
        let layout = family == .systemSmall ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            ForEach(labels.indices, id: \.self) { i in
                let vertical = family != .systemSmall
                let stack = vertical ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 6))
                stack {
                    Text(Int(counts[i]).formatted())
                        .font(.system(size: vertical ? 30 : 17, weight: .bold, design: .rounded))
                        .monospacedDigit().foregroundStyle([Color.blue, Color.orange, Color.purple][i])
                    Text(labels[i]).font(.caption.weight(.medium))
                }
                .frame(maxWidth: .infinity, alignment: vertical ? .center : .leading)
                .padding(.vertical, vertical ? 10 : 0)
                .background(.background.opacity(vertical ? 0.65 : 0), in: RoundedRectangle(cornerRadius: 16))
            }
        }
    }

    private var home: some View {
        VStack(alignment: .leading, spacing: 6) {
            if tile.type == .launcher {
                Image(systemName: symbol).font(.system(size: 45, weight: .semibold))
                    .foregroundStyle(color.gradient).widgetAccentable()
                Spacer(minLength: 0)
                Text(app.name).font(.title3.bold())
            } else {
                HStack(spacing: 6) {
                    Image(systemName: symbol).foregroundStyle(color).widgetAccentable()
                    Text(title).font(.subheadline.weight(.semibold))
                }
                Spacer(minLength: 0)
                if app.standalone == true, app.id.hasSuffix(".widget-activity"),
                   let counts = tile.values, counts.count == 3, let labels = tile.labels, labels.count == 3 {
                    activity(counts, labels: labels)
                } else if let controls = tile.controls {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(controls.prefix(family == .systemLarge ? 6 : 3), id: \.key) { row in
                            if row.kind == "check" {
                                action(row, value: 1 - row.value) {
                                    HStack(spacing: 6) {
                                        Image(systemName: row.value == 1 ? "checkmark.circle.fill" : "circle")
                                            .foregroundStyle(color)
                                        Text(row.label).strikethrough(row.value == 1)
                                            .foregroundStyle(row.value == 1 ? .secondary : .primary)
                                    }.frame(maxWidth: .infinity, minHeight: 27, alignment: .leading).contentShape(Rectangle())
                                }
                            } else {
                                HStack(spacing: 4) {
                                    Text(row.label); Spacer(minLength: 0)
                                    step(row, delta: -1)
                                    Text(row.value.formatted()).monospacedDigit().bold()
                                        .frame(maxWidth: family == .systemSmall ? 25 : 42)
                                    step(row, delta: 1)
                                }
                            }
                        }
                    }.font(.subheadline.weight(.medium)).buttonStyle(.plain)
                } else if tile.type == .list {
                    ForEach(Array((tile.labels ?? []).prefix(family == .systemLarge ? 6 : 3).enumerated()), id: \.offset) { index, row in
                        if let links = tile.links, links.indices.contains(index) {
                            Link(destination: links[index]) {
                                HStack {
                                    Text(row).font(.subheadline.weight(.medium))
                                    Spacer(minLength: 4)
                                    Image(systemName: "arrow.up.right").font(.caption)
                                }.foregroundStyle(color)
                            }
                        } else {
                            Text(row).font(.subheadline.weight(.medium))
                        }
                    }
                } else {
                    Text(headline).font(.system(size: wide ? 34 : 30, weight: .bold, design: .rounded))
                        .monospacedDigit()
                    if let v = tile.values {
                        switch tile.type {
                        case .progress:
                            if v.count == 2 { ProgressView(value: v[0], total: v[1]).tint(color) }
                        case .chart:
                            Sparkline(values: v).stroke(color, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                                .frame(height: 32).padding(.vertical, 2)
                        case .forecast:
                            HStack(spacing: 2) {
                                ForEach(Array(v.prefix(wide ? 6 : 4).enumerated()), id: \.offset) { index, value in
                                    VStack(spacing: 2) {
                                        Text(tile.labels?[index] ?? "").foregroundStyle(.secondary)
                                        Text(value.formatted()).bold()
                                    }.font(.caption).frame(maxWidth: .infinity)
                                }
                            }
                        default: EmptyView()
                        }
                    }
                }
                if let detail = tile.detail, tile.controls == nil || family == .systemLarge { Text(detail).font(.caption).foregroundStyle(.primary.opacity(0.74)) }
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private struct Sparkline: Shape {
    let values: [Double]
    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard let low = values.min(), let high = values.max(), values.count > 1 else { return path }
        for (index, value) in values.enumerated() {
            let point = CGPoint(x: rect.width * CGFloat(index) / CGFloat(values.count - 1),
                                y: high == low ? rect.midY : rect.height * (high - value) / (high - low))
            if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        return path
    }
}
