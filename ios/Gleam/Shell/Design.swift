import SwiftUI

extension Color {
    static let unreadChat = gleamColor(light: 0x0173f5, dark: 0x79affe)
    static let openChoices = gleamColor(light: 0xe5aa00, dark: 0xffda56)

    fileprivate static func gleamColor(light: Int, dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255,
                           blue: CGFloat(hex & 255) / 255, alpha: 1)
        })
    }

    static let gleamCard = Color(uiColor: .secondarySystemGroupedBackground)
}

struct ChatTextShimmer: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @State private var sweeping = false
    var highlight: Color?
    var duration = 2.1

    func body(content: Content) -> some View {
        content.overlay {
            if !reduceMotion {
                GeometryReader { bounds in
                    let peak = highlight ?? (scheme == .dark ? .white : Color(red: 0.75, green: 0.76, blue: 0.80))
                    LinearGradient(colors: [.clear, peak, .clear], startPoint: .leading, endPoint: .trailing)
                        .offset(x: bounds.size.width * (sweeping ? 1.5 : -1.5))
                        .animation(.linear(duration: duration).repeatForever(autoreverses: false), value: sweeping)
                }
                .mask(content)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .onAppear { sweeping = true }
                .onDisappear { sweeping = false }
            }
        }
    }
}

struct GleamBackground: View {
    @AppStorage("gleam.topAccent") private var accent = GleamAccent.blue
    var body: some View {
        Color(uiColor: .systemGroupedBackground)
            .overlay {
                LinearGradient(
                    stops: [.init(color: accent.color.opacity(0.12), location: 0),
                            .init(color: .clear, location: 0.32)],
                    startPoint: .topLeading, endPoint: .bottomTrailing
                )
            }
            .ignoresSafeArea()
    }
}

private struct GleamFeather: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 64
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * scale, y: rect.minY + y * scale)
        }
        var path = Path()
        path.move(to: point(3, 53))
        path.addCurve(to: point(59, 4), control1: point(9, 31), control2: point(23, 14))
        path.addCurve(to: point(25, 39), control1: point(45, 15), control2: point(42, 32))
        path.addCurve(to: point(3, 53), control1: point(15, 43), control2: point(9, 46))
        path.move(to: point(6, 59))
        path.addCurve(to: point(56, 29), control1: point(18, 42), control2: point(32, 47))
        path.addCurve(to: point(20, 55), control1: point(47, 49), control2: point(34, 54))
        path.addCurve(to: point(6, 59), control1: point(14, 55.5), control2: point(10, 57))
        return path
    }
}

struct GleamMark: View {
    var size: CGFloat = 36
    var body: some View {
        GleamFeather()
            .fill(LinearGradient(colors: [
                Color(red: 0.43, green: 0.38, blue: 0.92),
                Color(red: 0.76, green: 0.35, blue: 0.62),
                Color(red: 0.45, green: 0.25, blue: 0.64),
                Color(red: 0.20, green: 0.22, blue: 0.51),
            ], startPoint: .topLeading, endPoint: .bottomTrailing))
            .padding(size * 0.08)
            .frame(width: size, height: size)
            .background(LinearGradient(colors: [.white, Color(red: 0.92, green: 0.9, blue: 0.99)],
                                       startPoint: .top, endPoint: .bottomTrailing),
                        in: RoundedRectangle(cornerRadius: size * 0.24))
            .shadow(color: .indigo.opacity(0.10), radius: 1, y: 1)
            .accessibilityHidden(true)
    }
}

struct GleamTitle<Trailing: View>: View {
    let title: String
    var brand = false
    var count = 0
    @ViewBuilder var trailing: () -> Trailing
    var body: some View {
        HStack(spacing: 9) {
            if brand { GleamMark() }
            Text(title)
                .font(.largeTitle.bold())
                .tracking(-1)
                .accessibilityAddTraits(.isHeader)
            if count > 0 {
                Text(count, format: .number)
                    .font(.subheadline.bold()).monospacedDigit()
                    .foregroundStyle(.tint)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(.tint.opacity(0.12), in: Capsule())
                    .accessibilityLabel("\(count) unread")
            }
            Spacer(minLength: 4)
            trailing()
        }
    }
}

struct GleamPress: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.975 : 1)
            .opacity(configuration.isPressed ? 0.84 : 1)
            .animation(reduceMotion ? nil : .snappy(duration: 0.16), value: configuration.isPressed)
    }
}

struct GleamCard: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 30, style: .continuous)
        content
            .background(Color.gleamCard, in: shape)
            .overlay(shape.strokeBorder(Color.secondary.opacity(0.07), lineWidth: 1))
            .shadow(color: .indigo.opacity(0.04), radius: 10, y: 5)
            .contentShape(shape)
    }
}

/// Keep the label area calm and carry the color through the glass controls.
struct HomeWallpaper: View {
    @AppStorage("gleam.topAccent") private var top = GleamAccent.blue
    @AppStorage("gleam.bottomAccent") private var bottom = GleamAccent.purple
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var opaque

    var body: some View {
        let dark = scheme == .dark
        ZStack {
            if opaque {
                Color(uiColor: .systemGroupedBackground)
            } else {
                LinearGradient(colors: dark
                    ? [Color(white: 0.065), Color(red: 0.12, green: 0.11, blue: 0.28),
                       Color(red: 0.20, green: 0.13, blue: 0.36)]
                    : [Color(red: 0.83, green: 0.88, blue: 1), Color(red: 0.95, green: 0.94, blue: 1),
                       Color(red: 0.99, green: 0.86, blue: 0.84)],
                    startPoint: .topLeading, endPoint: .bottomTrailing)
                GeometryReader { proxy in
                    let w = proxy.size.width
                    let h = proxy.size.height
                    ForEach(0..<3, id: \.self) { index in
                        let t = CGFloat(index)
                        let path = Path { line in
                            line.move(to: CGPoint(x: -w * 0.2, y: h * (0.87 - t * 0.16)))
                            line.addCurve(to: CGPoint(x: w * 1.25, y: h * (0.20 + t * 0.28)),
                                control1: CGPoint(x: w * 0.78, y: h * (0.68 - t * 0.13)),
                                control2: CGPoint(x: w * 0.56, y: h * (0.62 + t * 0.14)))
                            line.addLine(to: CGPoint(x: w * 1.25, y: h * 1.2))
                            line.addLine(to: CGPoint(x: -w * 0.2, y: h * 1.2))
                            line.closeSubpath()
                        }
                        path.fill(LinearGradient(colors: [
                            [top.color, top.color, bottom.color][index].opacity(dark ? 0.34 : 0.26),
                            (dark ? Color.black : .white).opacity(0.16),
                            [bottom.color, bottom.color, top.color][index].opacity(dark ? 0.54 : 0.30)
                        ], startPoint: .topLeading, endPoint: .bottomTrailing))
                        .shadow(color: .indigo.opacity(0.12), radius: 28, y: -14)
                        path.stroke(.white.opacity(dark ? 0.12 : 0.48), lineWidth: 0.8)
                    }
                }
                .clipped()
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

// Apollo's light and dark accent tokens, also used by the desktop picker.
enum GleamAccent: String, CaseIterable {
    case blue, purple, pink, red, orange, green, teal

    var color: Color {
        let pair: (Int, Int) = switch self {
        case .blue: (0x005ecd, 0x93beff)
        case .purple: (0x7a44c8, 0xc8afff)
        case .pink: (0xb32576, 0xff9ecb)
        case .red: (0xbe2032, 0xffa39f)
        case .orange: (0x9f4c01, 0xffa771)
        case .green: (0x007333, 0x71ce87)
        case .teal: (0x017066, 0x1ad0c0)
        }
        return .gleamColor(light: pair.0, dark: pair.1)
    }
}

extension GleamStore {
    func appAccent(_ item: GleamItem) -> GleamAccent? {
        if let value = library.appAccents?[item.id], let accent = GleamAccent(rawValue: value) { return accent }
        if let installed = library.installed[item.id],
           let value = suggestedAccent(installed), let accent = GleamAccent(rawValue: value) { return accent }
        switch item.icon.split(separator: ".").first {
        case "soccerball", "leaf", "figure": return .green
        case "snowflake", "mountain", "cloud": return .blue
        case "backpack", "suitcase": return .orange
        default: return nil
        }
    }

    func chatAccent(_ chat: Conversation, app: GleamItem? = nil) -> GleamAccent? {
        if let value = library.chatAccents?[chat.id], let accent = GleamAccent(rawValue: value) { return accent }
        if let app { return appAccent(app) }
        guard let id = library.appChats?.first(where: { $0.value == chat.id })?.key,
              let item = library.items.first(where: { $0.id == id }) else { return nil }
        return appAccent(item)
    }
}

struct AccentMenu: View {
    @Environment(GleamStore.self) private var store
    let id: String
    var chat = false

    var body: some View {
        let choice = (chat ? store.library.chatAccents : store.library.appAccents)?[id]
        Menu {
            Picker("Accent color", selection: Binding(
                get: { choice ?? "" },
                set: { store.setAccent($0.isEmpty ? nil : $0, for: id, chat: chat) }
            )) {
                Text("Automatic").tag("")
                ForEach(GleamAccent.allCases, id: \.self) { accent in
                    Label {
                        Text(accent.rawValue.capitalized)
                    } icon: {
                        Image(systemName: "circle.fill").symbolRenderingMode(.palette).foregroundStyle(accent.color)
                    }.tag(accent.rawValue)
                }
            }.pickerStyle(.inline)
        } label: {
            Label("Accent color", systemImage: "paintpalette")
        }
    }
}
