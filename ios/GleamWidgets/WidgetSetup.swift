import SwiftUI
import WidgetKit

struct WidgetSetup: View {
    let family: WidgetFamily

    @ViewBuilder var backdrop: some View {
        switch family {
        case .systemSmall, .systemMedium, .systemLarge:
            LinearGradient(colors: [.blue.opacity(0.18), .indigo.opacity(0.05), .purple.opacity(0.15)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
                .background(.background)
        default:
            Color.clear
        }
    }

    @ViewBuilder var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "slider.horizontal.3").font(.title2)
            }
            .accessibilityLabel("Tap this widget while editing your Lock Screen.")
        case .accessoryInline:
            Label("Customize Lock Screen", systemImage: "slider.horizontal.3")
        case .accessoryRectangular:
            Text("Tap this widget while editing your Lock Screen.")
                .font(.caption.weight(.medium)).minimumScaleFactor(0.8)
        default:
            home
        }
    }

    private var home: some View {
        ViewThatFits(in: .vertical) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    GleamMark(size: family == .systemSmall ? 26 : 34)
                    Text("Gleam").font(.headline).tracking(-0.5)
                }
                Spacer(minLength: 0)
                if family == .systemLarge {
                    Image(systemName: "hand.tap.fill")
                        .font(.system(size: 54))
                        .foregroundStyle(.indigo.gradient)
                        .widgetAccentable()
                        .frame(width: 112, height: 112)
                        .background(.indigo.opacity(0.1), in: Circle())
                        .frame(maxWidth: .infinity)
                        .accessibilityHidden(true)
                    Spacer(minLength: 0)
                }
                instructions.fixedSize(horizontal: false, vertical: true)
            }
            instructions.fixedSize(horizontal: false, vertical: true)
            Text("**Touch and hold**, then tap **Edit Widget**.")
                .font(.subheadline)
                .dynamicTypeSize(...(family == .systemSmall ? DynamicTypeSize.accessibility2 : .accessibility5))
                .minimumScaleFactor(0.5)
                .accessibilityLabel("Touch and hold this widget, then tap Edit Widget.")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var instructions: some View {
        if family == .systemSmall {
            Text("**Touch and hold** this widget, then tap **Edit Widget**.")
                .font(.subheadline)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                Text("Touch and hold this widget")
                    .font(family == .systemLarge ? .title2.bold() : .headline)
                Text("Tap **Edit Widget** to choose what to show.")
                    .font(family == .systemLarge ? .body : .subheadline)
            }
        }
    }
}
