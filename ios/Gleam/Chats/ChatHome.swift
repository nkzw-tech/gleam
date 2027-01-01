import SwiftUI

struct ChatFilters: View {
    @Binding var filter: ChatFilter
    let counts: [ChatFilter: Int]

    @Binding var workspace: String?
    let workspaces: [ChatWorkspace]

    private var selected: ChatWorkspace? {
        workspaces.count > 1 ? workspaces.first { $0.id == workspace } : nil
    }

    private var chats: some View {
        Picker("Filter chats", selection: $filter) {
            ForEach(ChatFilter.allCases, id: \.self) { option in
                Text("\(option.rawValue) (\(counts[option, default: 0], format: .number))").tag(option)
            }
        }
        .pickerStyle(.inline)
    }

    var body: some View {
        let unread = counts[.unread, default: 0]
        let active = filter != .all || selected != nil
        Menu {
            if workspaces.count > 1 {
                Section("Chats") { chats.menuActionDismissBehavior(.disabled) }
                Section("Workspace") {
                    Picker("Workspace", selection: $workspace) {
                        Label("All workspaces", systemImage: "rectangle.stack").tag(String?.none)
                        ForEach(workspaces) { machine in
                            Label(machine.name, image: machine.iconAsset).tag(Optional(machine.id))
                        }
                    }
                    .pickerStyle(.inline)
                    .menuActionDismissBehavior(.disabled)
                }
            } else {
                chats
            }
        } label: {
            Image(systemName: !active ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                .font(.title3.weight(.medium))
                .frame(width: 44, height: 44)
                .foregroundStyle(.tint)
                .glassEffect(.regular.interactive(), in: Circle())
                .contentShape(Rectangle())
                .overlay(alignment: .topTrailing) {
                    if unread > 0 {
                        Circle().fill(Color.unreadChat)
                            .frame(width: 10, height: 10)
                            .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
                            .padding(2).allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
        }
        .menuOrder(.fixed)
        .accessibilityLabel("Filter chats")
        .accessibilityValue("\(filter.rawValue), \(unread) unread, \(selected?.name ?? "All workspaces")")
    }
}

// Refresh controls that resize the top inset can fight the scroll view's rebound.
// Leave the native spring alone, even if the refresh would finish immediately.
struct HomeRefresh: ViewModifier {
    let label: String
    @Binding var refreshing: Bool
    @State private var pending = false

    func body(content: Content) -> some View {
        content
            .onScrollPhaseChange { old, next, context in
                if next == .interacting {
                    pending = false
                } else if old == .interacting {
                    let geometry = context.geometry
                    pending = geometry.contentOffset.y + geometry.contentInsets.top < -72
                }
                if next == .idle && pending {
                    pending = false
                    refreshing = true
                }
            }
            .accessibilityAction(named: Text(label)) { refreshing = true }
    }
}

// Reserve space inside the content. The scroll view's resting offset never
// depends on the header or the estimated height of a lazy row.
let chatHomeHeaderHeight: CGFloat = 60

struct ChatHomeHeader<Actions: View>: ViewModifier {
    @ViewBuilder let actions: () -> Actions
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var progress: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                return min(1, max(0, offset / 76))
            } action: { _, value in
                progress = value
            }
            .overlay(alignment: .top) {
                HStack(spacing: 9) {
                    HStack(spacing: 9) {
                        GleamMark()
                        Text("Gleam").font(.largeTitle.bold()).tracking(-1)
                            .lineLimit(1).minimumScaleFactor(0.65)
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("chat-home-title")
                    }
                    .scaleEffect(reduceMotion ? 1 : 1 - 0.34 * progress, anchor: .leading)
                    Spacer(minLength: 4)
                    actions()
                }
                .padding(.horizontal, 18).frame(height: chatHomeHeaderHeight)
                .frame(maxWidth: 680).frame(maxWidth: .infinity)
                .background {
                    Rectangle().fill(.regularMaterial)
                        .mask(LinearGradient(stops: [
                            .init(color: .black, location: 0.86),
                            .init(color: .clear, location: 1)
                        ], startPoint: .top, endPoint: .bottom))
                        .padding(.bottom, -14)
                        .ignoresSafeArea(edges: .top)
                        .opacity(min(1, progress * 2.5))
                        .allowsHitTesting(false)
                }
            }
    }
}

struct HomeApps: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.dynamicTypeSize) private var type
    let icons: Namespace.ID
    let launch: (GleamApp) -> Void
    let showAll: () -> Void

    var body: some View {
        let size: CGFloat = type.isAccessibilitySize ? 72 : 54
        ScrollView(.horizontal) {
            LazyHStack(alignment: .top, spacing: 8) {
                ForEach(store.library.orderedApps) { item in
                    Button { launch(item) } label: {
                        VStack(spacing: 6) {
                            AppIcon(item: item, size: size)
                                .matchedTransitionSource(id: item.id, in: icons) { source in
                                    source.clipShape(RoundedRectangle.appIcon(size))
                                }
                            Text(item.title).minimumScaleFactor(0.85)
                        }
                        .frame(width: size + 12).contentShape(Rectangle())
                    }
                    .contextMenu { PinMenu(item: item) }
                    .accessibilityIdentifier("home-app-" + item.id)
                }
                Button(action: showAll) {
                    VStack(spacing: 6) {
                        Image(systemName: "square.grid.2x2.fill")
                            .font(.title2).foregroundStyle(.tint)
                            .frame(width: size, height: size)
                            .background(.regularMaterial, in: RoundedRectangle.appIcon(size))
                            .overlay(RoundedRectangle.appIcon(size).strokeBorder(.white.opacity(0.36)))
                            .shadow(color: .indigo.opacity(0.09), radius: 3, y: 2)
                        Text("All apps")
                    }
                    .frame(width: size + 12)
                }
            }
            .scrollTargetLayout()
            .font(.caption.weight(.medium)).lineLimit(1)
            .buttonStyle(GleamPress())
            .padding(.vertical, 6)
        }
        .contentMargins(.horizontal, 18, for: .scrollContent)
        .padding(.horizontal, -18)
        .scrollTargetBehavior(.viewAligned)
        .scrollIndicators(.hidden)
        .accessibilityIdentifier("app-strip")
    }
}
