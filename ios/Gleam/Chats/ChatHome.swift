import SwiftUI

enum ChatFilter: String, CaseIterable {
    case all = "All chats"
    case unread = "Unread"
    case reviews = "Reviews"
    case drafts = "Drafts"
    case unsent = "Unsent"

    var prompt: String {
        switch self {
        case .all: "Search chats"
        case .unread: "Search unread"
        case .reviews: "Search reviews"
        case .drafts: "Search drafts"
        case .unsent: "Search unsent"
        }
    }

    var color: Color {
        switch self {
        case .unread: .unreadChat
        case .reviews: .openChoices
        case .unsent: .red
        default: .secondary
        }
    }

    var empty: String {
        switch self {
        case .all: "No chats"
        case .unread: "You’re all caught up"
        case .reviews: "No open reviews"
        case .drafts: "No drafts"
        case .unsent: "All messages sent"
        }
    }
}

struct ChatFilters: View {
    let filter: ChatFilter
    let unread: Int
    @Binding var showing: Bool

    var body: some View {
        Image(systemName: filter == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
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
                        .padding(2).allowsHitTesting(false)
                }
            }
            .onTapGesture { showing.toggle() }
            .accessibilityAddTraits(.isButton)
            .accessibilityLabel("Filter chats")
            .accessibilityAction { showing.toggle() }
            .accessibilityValue("\(filter.rawValue), \(unread) unread")
            .anchorPreference(key: FilterAnchor.self, value: .bounds) { $0 }
    }
}

private struct FilterAnchor: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

// Keep dismissal and reopening in the same view hierarchy. A system popover
// can still own the next tap while its presentation is changing.
struct ChatFilterMenu: ViewModifier {
    @Binding var filter: ChatFilter
    @Binding var showing: Bool
    let counts: [ChatFilter: Int]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.overlayPreferenceValue(FilterAnchor.self) { anchor in
            if let anchor {
                GeometryReader { proxy in
                    ZStack(alignment: .topTrailing) {
                        if showing {
                            let button = proxy[anchor]
                            // Keep the trigger tappable even during the opening animation.
                            let outside = Path { path in
                                path.addRect(CGRect(origin: .zero, size: proxy.size))
                                path.addRect(button)
                            }
                            Color.clear.contentShape(outside, eoFill: true)
                                .transition(.identity)
                                .onTapGesture { showing = false }
                                .accessibilityHidden(true)
                            panel
                                .padding(.top, max(0, button.maxY + 8))
                                .padding(.trailing, max(0, proxy.size.width - button.maxX))
                        }
                    }
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: showing)
                    .allowsHitTesting(showing)
                }
            }
        }
    }

    private var panel: some View {
        ViewThatFits(in: .vertical) {
            options.fixedSize(horizontal: false, vertical: true)
            ScrollView { options }
        }
        .frame(maxWidth: 220)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .shadow(color: .black.opacity(0.08), radius: 12, y: 5)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { showing = false }
        .transition(.scale(scale: 0.94, anchor: .topTrailing).combined(with: .opacity))
    }

    private var options: some View {
        VStack(spacing: 0) {
            ForEach(ChatFilter.allCases, id: \.self) { option in
                Button {
                    filter = option
                    showing = false
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "checkmark").font(.subheadline.bold()).foregroundStyle(.tint)
                            .opacity(filter == option ? 1 : 0).accessibilityHidden(true)
                        Text(option.rawValue)
                        Spacer(minLength: 16)
                        if let count = counts[option] {
                            Text(count, format: .number)
                                .font(.callout.weight(.semibold)).monospacedDigit()
                                .foregroundStyle(count == 0 ? Color.secondary : option.color)
                        }
                    }
                    .padding(.horizontal, 16).frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityAddTraits(filter == option ? .isSelected : [])
                .accessibilityIdentifier("filter-" + option.rawValue)
            }
        }
        .buttonStyle(.plain)
        .padding(.vertical, 6)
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
    let launch: (GleamItem) -> Void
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

// Counts describe the rows in each filter. Reading a thread never resolves a review.
@MainActor struct ChatHomeIndex {
    let unread: Set<String>
    let reviews: Set<String>
    let mockups: [String: GleamItem]
    let standalone: [GleamItem]
    let drafts: [GleamFeedback]
    let unsent: [GleamFeedback]
    let draftThreads: Set<String>
    let unsentThreads: Set<String>

    init(_ store: GleamStore) {
        let chats = store.library.conversations ?? []
        let known = Set(chats.map(\.id))
        unread = Set(chats.filter { store.unread($0) }.map(\.id))
        var linked = [String: GleamItem]()
        var other = [GleamItem]()
        for item in store.library.pendingMockups(store.feedback) {
            if let id = store.library.origins?[item.key], known.contains(id) {
                if linked[id] == nil { linked[id] = item }
            } else {
                other.append(item)
            }
        }
        mockups = linked
        standalone = other
        reviews = Set(chats.filter { $0.mockups?.isEmpty == false }.map(\.id)).union(linked.keys)
        let pending = store.outbox
        drafts = pending.filter { $0.queued == nil }
        unsent = pending.filter { $0.queued != nil }
        draftThreads = Set(drafts.compactMap { $0.recipient?.id ?? $0.item.threadID })
        unsentThreads = Set(unsent.compactMap { $0.queuedRecipient?.id ?? $0.recipient?.id ?? $0.item.threadID })
    }

    var counts: [ChatFilter: Int] {
        [.unread: unread.count, .reviews: reviews.count + standalone.count,
         .drafts: drafts.count, .unsent: unsent.count]
    }

    func messages(_ filter: ChatFilter) -> [GleamFeedback] {
        switch filter {
        case .drafts: drafts
        case .unsent: unsent
        default: []
        }
    }
}
