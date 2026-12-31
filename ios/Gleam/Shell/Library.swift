import SwiftUI

private enum PublicationFilter: String, CaseIterable {
    case all = "All"
    case unread = "Unread"
}

struct LibraryView: View {
    let apps: Bool
    @Binding var selection: Destination
    @Environment(GleamStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Namespace private var appIcons
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var filter = PublicationFilter.all
    @State private var search = ""
    @State private var slots: [String: CGRect] = [:]
    @GestureState private var dragging = false
    @State private var lastDrop: (id: String, time: ContinuousClock.Instant)?
    @State private var lift: Lift?
    @State private var menuID: String?

    private struct Lift {
        let id: String
        var offset: CGSize
        var target: String
    }
    @State private var searching = false
    @FocusState private var searchFocus: Bool
    @State private var settingsSheet = false
    @State private var refreshing = false
    @State private var open: GleamItem?

    private var items: [GleamItem] {
        if apps {
            return store.library.orderedApps.filter {
                search.isEmpty || $0.title.localizedStandardContains(search)
            }
        }
        return store.library.items.filter { item in
            switch filter {
            case .all: true
            case .unread: !store.library.viewed.contains(item.key)
            }
        }
    }

    private func launch(_ item: GleamItem) {
        // Grid launches always return to the icon, even for pinned apps.
        if apps {
            searchFocus = false
            withAnimation(reduceMotion ? nil : .default) { open = item }
        } else if store.library.pinned.contains(item.id) {
            selection = .pinned(item.id)
        } else {
            open = item
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if apps {
                    GleamTitle(title: "Apps") {
                        Button("Settings", systemImage: "gearshape") { settingsSheet = true }
                            .labelStyle(.iconOnly).buttonStyle(.glass)
                    }
                    .padding(.top, 8)
                } else {
                    filters.frame(maxWidth: .infinity)
                }
                if items.isEmpty {
                    emptyState
                        .frame(maxWidth: .infinity, minHeight: 250)
                } else if apps {
                    let large = typeSize.isAccessibilitySize
                    let narrow = typeSize > .xLarge
                    let column = GridItem(.flexible(), spacing: 0, alignment: .top)
                    let columns = Array(repeating: column, count: large ? 2 : narrow ? 3 : 4)
                    appGrid(columns: columns, large: large)
                        .padding(.top, 10)
                } else if let first = items.first {
                    card(first, hero: true)
                    LazyVGrid(columns: [
                        GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 254 : 140), spacing: 14, alignment: .top)
                    ], alignment: .leading, spacing: 14) {
                        ForEach(items.dropFirst()) { item in
                            card(item, hero: false)
                        }
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 20)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if apps { appSearch }
        }
        .background {
            if apps { HomeWallpaper() } else { GleamBackground() }
        }
        .navigationTitle(apps ? "Apps" : "Published items")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(apps ? .hidden : .visible, for: .navigationBar)
        .scrollDismissesKeyboard(.immediately)
        .modifier(HomeRefresh(label: apps ? "Refresh apps" : "Refresh published items", refreshing: $refreshing))
        .overlay(alignment: .top) {
            if refreshing {
                ProgressView().controlSize(.small).padding(12)
                    .background(.regularMaterial, in: Circle()).allowsHitTesting(false)
            }
        }
        .task(id: refreshing) {
            guard refreshing else { return }
            await store.refresh()
            refreshing = false
        }
        .sheet(isPresented: $settingsSheet) { GleamSettings() }
        .onChange(of: selection) { open = nil; if search.isEmpty { searching = false } }
        .task(id: apps && selection == .apps ? AppLauncher.shared.requested : nil) {
            guard apps, selection == .apps, let id = AppLauncher.shared.requested,
                  let item = store.library.orderedApps.first(where: { store.disk.widgetID($0) == id }),
                  !store.library.pinned.contains(item.id) else { return }
            AppLauncher.shared.requested = nil
            settingsSheet = false
            menuID = nil
            search = ""
            launch(item)
        }
        .navigationDestination(item: $open) { item in
            if apps && !reduceMotion {
                ContentHost(item: item)
                    .navigationTransition(.zoom(sourceID: item.id, in: appIcons))
            } else {
                ContentHost(item: item)
            }
        }
    }

    private func appButton(_ item: GleamItem, large: Bool) -> some View {
        let size: CGFloat = large ? 80 : 64
        return Button {
            // A short drag can also fire the button action in the same touch-up.
            guard !dragging, menuID == nil, lift == nil else { return }
            if let lastDrop, lastDrop.id == item.id, lastDrop.time.duration(to: .now) < .milliseconds(80) { return }
            launch(item)
        } label: {
            VStack(spacing: 5) {
                AppIcon(item: item, size: size)
                    .matchedTransitionSource(id: item.id, in: appIcons) { source in
                        source.clipShape(RoundedRectangle.appIcon(size))
                    }
                Text(item.title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(large ? 2 : 1)
                    .truncationMode(.tail)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 2)
                    .opacity(lift?.id == item.id ? 0 : 1)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(GleamPress())
        .popover(isPresented: Binding(get: { menuID == item.id }, set: { if !$0 { menuID = nil } })) {
            VStack(alignment: .leading, spacing: 0) {
                PinMenu(item: item)
                Divider()
                archiveAction(item)
            }
            .buttonStyle(AppMenuButton())
            .tint(.primary)
            .padding(.vertical, 6)
            .frame(width: 264)
            .onChange(of: store.library.pinned) { menuID = nil }
            .onChange(of: store.library.appAccents) { menuID = nil }
            .presentationCompactAdaptation(.popover)
        }
    }

    private struct AppMenuButton: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                .padding(.horizontal, 16)
                .contentShape(Rectangle())
                .background(.primary.opacity(configuration.isPressed ? 0.08 : 0))
        }
    }

    private var settle: Animation? { reduceMotion ? nil : .snappy(duration: 0.22) }

    // Keep the original icon under the finger through release. The system drag
    // preview shrinks away before the grid makes its source visible again.
    private func appGrid(columns: [GridItem], large: Bool) -> some View {
        let apps = items
        let ids = apps.map(\.id)
        var positions = ids
        if let lift, let from = ids.firstIndex(of: lift.id), let to = ids.firstIndex(of: lift.target) {
            positions.remove(at: from)
            positions.insert(lift.id, at: to)
        }
        return LazyVGrid(columns: columns, spacing: 22) {
            ForEach(apps) { item in
                let held = lift?.id == item.id
                appButton(item, large: large)
                    .scaleEffect(held && !reduceMotion ? 1.06 : 1, anchor: .center)
                    .shadow(color: .black.opacity(held ? 0.16 : 0), radius: 9, y: 5)
                    .offset(held ? lift?.offset ?? .zero : displacement(item.id, ids, positions))
                    .zIndex(held ? 1 : 0)
                    .simultaneousGesture(reorder(item.id, ids))
                    .accessibilityAction(named: "App options") { menuID = item.id }
                    .accessibilityAdjustableAction { direction in
                        guard let index = ids.firstIndex(of: item.id) else { return }
                        let target = index + (direction == .increment ? 1 : -1)
                        if ids.indices.contains(target) { move(item.id, to: target, in: ids) }
                    }
                    .onGeometryChange(for: CGRect.self) { proxy in
                        proxy.frame(in: .named(appIcons))
                    } action: { slots[item.id] = $0 }
            }
        }
        .coordinateSpace(name: appIcons)
        .onChange(of: dragging) { if !dragging { withAnimation(settle) { lift = nil } } }
        .onChange(of: ids) { lift = nil }
        .sensoryFeedback(.selection, trigger: lift?.target)
    }

    private func displacement(_ id: String, _ ids: [String], _ positions: [String]) -> CGSize {
        guard lift != nil, let index = positions.firstIndex(of: id),
              let start = slots[id], let end = slots[ids[index]] else { return .zero }
        return CGSize(width: end.midX - start.midX, height: end.minY - start.minY)
    }

    private func move(_ id: String, to index: Int, in ids: [String]) {
        let before = ids.filter { $0 != id }.dropFirst(index).first
        store.moveApps([id], before: before, visible: ids)
    }

    private func reorder(_ id: String, _ ids: [String]) -> some Gesture {
        LongPressGesture(minimumDuration: 0.25)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named(appIcons)))
            .updating($dragging) { phase, active, _ in
                if case .second(true, _) = phase { active = true }
            }
            .onChanged { phase in
                guard case .second(true, let value) = phase else { return }
                if lift == nil && menuID != id { menuID = id }
                guard let drag = value, let start = slots[id] else { return }
                guard lift != nil || hypot(drag.translation.width, drag.translation.height) > 6 else { return }
                let x = start.midX + drag.translation.width
                let y = start.midY + drag.translation.height
                let target = ids.first { slots[$0]?.insetBy(dx: -4, dy: -11).contains(CGPoint(x: x, y: y)) == true }
                if lift == nil {
                    menuID = nil
                    lift = Lift(id: id, offset: .zero, target: id)
                }
                lift?.offset = drag.translation
                if let target, lift?.target != target {
                    withAnimation(settle) { lift?.target = target }
                }
            }
            .onEnded { phase in
                guard case .second(true, _) = phase else { return }
                lastDrop = (id, .now)
                guard let lift else { return }
                guard lift.id == id, let index = ids.firstIndex(of: lift.target) else { return }
                withAnimation(settle) {
                    self.lift = nil
                    if lift.target != id { move(id, to: index, in: ids) }
                }
            }
    }

    private var appSearch: some View {
        HStack(spacing: 10) {
            if searching || !search.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("Search apps", text: $search)
                        .focused($searchFocus).onAppear { searchFocus = true }
                        .autocorrectionDisabled().textInputAutocapitalization(.never)
                        .submitLabel(.search)
                    if !search.isEmpty {
                        Button("Clear", systemImage: "xmark.circle.fill") { search = "" }
                            .foregroundStyle(.secondary).labelStyle(.iconOnly)
                    }
                }.padding(.horizontal, 16).frame(minHeight: 46).glassEffect()
                Button("Close search", systemImage: "xmark") { search = ""; searching = false }
                    .labelStyle(.iconOnly).buttonStyle(.glass).controlSize(.large)
            } else {
                Button { searching = true } label: {
                    Label("Search", systemImage: "magnifyingglass")
                        .font(.caption.weight(.semibold)).labelStyle(.titleAndIcon)
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 4).padding(.vertical, 2)
                }
                .buttonStyle(.glass)
                .tint(.primary)
                .frame(minHeight: 44)
            }
        }
        .frame(maxWidth: 580)
        .padding(.horizontal, 20).padding(.vertical, 12)
    }

    private var filters: some View {
        Picker("Published items", selection: $filter) {
            Text("All").tag(PublicationFilter.all)
            Text("Unread").tag(PublicationFilter.unread)
        }
        .labelsHidden()
        .pickerStyle(.segmented)
        .fixedSize()
    }

    private func archiveAction(_ item: GleamItem) -> some View {
        Button("Archive", systemImage: "archivebox") {
            menuID = nil
            Task { await store.setArchived(item, true) }
        }
        .disabled(store.updatingArchive.contains(item.id))
    }

    @ViewBuilder private var emptyState: some View {
        if store.library.items.isEmpty, store.refreshing {
            ProgressView()
        } else if store.library.items.isEmpty, let error = store.connectionError {
            ContentUnavailableView {
                Label("Can’t reach Gleam", systemImage: "icloud.slash")
            } description: { Text(error) } actions: {
                Button("Try again") { Task { await store.refresh() } }
            }
        } else if apps {
            ContentUnavailableView(search.isEmpty ? "No apps yet" : "No matches", systemImage: "square.grid.2x2")
        } else {
            ContentUnavailableView(filter == .unread ? "You’re caught up" : "No published items",
                                    systemImage: "tray")
        }
    }

    private func card(_ item: GleamItem, hero: Bool) -> some View {
        Button { launch(item) } label: {
            VStack(alignment: .leading, spacing: 0) {
                AppPreview(item: item, hero: hero)
                    .overlay(alignment: .topTrailing) {
                        if !store.library.viewed.contains(item.key) {
                            let update = store.library.hasUpdate(item)
                            HStack(spacing: 4) {
                                if update { Image(systemName: "arrow.down.circle.fill") }
                                Text(update ? "Update ready" : "Unread")
                            }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 9).padding(.vertical, 5)
                                .background(Color.indigo, in: Capsule())
                                .overlay(Capsule().stroke(.white.opacity(0.45), lineWidth: 1))
                                .padding(9)
                        }
                    }
                HStack(spacing: 10) {
                    if hero { AppIcon(item: item, size: 34) }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.title)
                            .font((hero ? Font.body : Font.subheadline).weight(.semibold))
                            .lineLimit(2)
                        if !item.subtitle.isEmpty {
                            Text(item.subtitle)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                    .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .frame(minHeight: hero ? 46 : 58, alignment: .top)
                .padding(.horizontal, hero ? 10 : 6)
                .padding(.top, 12)
                .padding(.bottom, 7)
            }
            .padding(6)
            .modifier(GleamCard())
        }
        .buttonStyle(GleamPress())
        .contextMenu {
            if item.isApp { PinMenu(item: item) }
            if item.kind == "mockup" {
                let resolved = store.library.resolvedReviews?.contains(item.key) == true
                Button(resolved ? "Reopen review" : "Mark as resolved", systemImage: resolved ? "arrow.uturn.backward" : "checkmark") {
                    store.resolveReview(item, reopen: resolved)
                }
            }
            archiveAction(item)
            if !store.current(item) {
                Button("Download", systemImage: "arrow.down.circle") {
                    Task { await store.download(item) }
                }
            }
            if store.library.viewed.contains(item.key) {
                Button("Mark unread", systemImage: "envelope") { store.markUnread(item) }
            } else {
                Button("Mark read", systemImage: "envelope.open") { store.markViewed(item) }
            }
        }
    }
}

struct PinMenu: View {
    let item: GleamItem
    var body: some View {
        AccentMenu(id: item.id)
        PinActions(item: item)
    }
}

struct PinActions: View {
    @Environment(GleamStore.self) private var store
    let item: GleamItem

    var body: some View {
        let pinned = store.library.pinned.contains(item.id)
        if pinned || store.library.pinned.count < GleamLibrary.pinLimit {
            Button(pinned ? "Unpin from tab bar" : "Pin to tab bar", systemImage: pinned ? "pin.slash" : "pin") {
                store.togglePin(item)
            }
        } else {
            Menu("Replace pinned app", systemImage: "pin") {
                ForEach(store.favorites) { pin in
                    Button(pin.title, systemImage: pin.icon) { store.replacePin(pin, with: item) }
                }
            }
        }
    }
}

private extension GleamItem {
    var gradient: LinearGradient {
        let colors: [Color]
        switch kind {
        case "mockup": colors = [.pink, .purple, .indigo]
        case "report": colors = [.cyan, .blue, .indigo]
        case "message": colors = [.purple, .indigo]
        case "native": colors = [.indigo, .blue]
        default: colors = [Color(red: 0.99, green: 0.66, blue: 0.67), .indigo]
        }
        return LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

struct AppIcon: View {
    @Environment(GleamStore.self) private var store
    let item: GleamItem
    let size: CGFloat
    @Environment(\.colorScheme) private var scheme

    var forExport = false

    var body: some View {
        if forExport { artwork } else { styledIcon }
    }

    private var styledIcon: some View {
        let shape = RoundedRectangle.appIcon(size)
        let ink = Color(red: 0.07, green: 0.09, blue: 0.2)
        return artwork
            .overlay(shape.strokeBorder(
                LinearGradient(colors: [.white.opacity(0.56), .white.opacity(0.04), ink.opacity(0.19)],
                               startPoint: .top, endPoint: .bottom),
                lineWidth: size / 44
            ))
            .clipShape(shape)
            .compositingGroup()
            .shadow(color: ink.opacity(scheme == .dark ? 0.32 : 0.13), radius: size * 0.055, y: size * 0.045)
            .shadow(color: .black.opacity(0.09), radius: size * 0.012, y: size * 0.012)
            .accessibilityHidden(true)
    }

    // Home Screen shortcuts apply their own mask and shadow.
    private var artwork: some View {
        ZStack {
            if item.isApp, let bytes = store.icons[item.id], let icon = UIImage(data: bytes) {
                Image(uiImage: icon).resizable().interpolation(.high).scaledToFill()
            } else {
                if item.isApp { symbolBackground } else { item.gradient }
                Image(systemName: UIImage(systemName: item.icon) == nil ? "app.fill" : item.icon)
                    .resizable().scaledToFit()
                    .symbolRenderingMode(.monochrome)
                    .frame(width: size * 0.56, height: size * 0.56)
                    .foregroundStyle(.white)
                    .shadow(color: .black.opacity(0.18), radius: size * 0.045, y: size * 0.028)
            }
        }
        .frame(width: size, height: size)
        .clipped()
    }

    private var symbolBackground: some View {
        if let accent = store.appAccent(item) {
            return IconPalette(accent).gradient
        }
        let hue = Double(item.id.utf8.reduce(0) { ($0 * 31 + Int($1)) % 360 }) / 360
        return LinearGradient(colors: [
            Color(hue: hue, saturation: 0.53, brightness: 1),
            Color(hue: hue, saturation: 0.83, brightness: 0.92),
            Color(hue: (hue + 0.075).truncatingRemainder(dividingBy: 1), saturation: 0.92, brightness: 0.71)
        ], startPoint: .top, endPoint: .bottomTrailing)
    }
}

private struct AppPreview: View {
    @Environment(GleamStore.self) private var store
    let item: GleamItem
    let hero: Bool
    @State private var image: UIImage?

    var body: some View {
        Color.clear
            .aspectRatio(hero ? 1.96 : 1.30, contentMode: .fit)
            .overlay {
                if let image {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    item.gradient.overlay {
                        Image(systemName: item.icon)
                            .font(.system(size: hero ? 64 : 39, weight: .bold))
                            .foregroundStyle(.white)
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 24))
            .accessibilityHidden(true)
            .task(id: store.readyCovers.contains(item.key) ? item.key : "") {
                image = nil
                guard store.readyCovers.contains(item.key) else { return }
                let url = store.disk.cover(item)
                let decoded = await Task.detached(priority: .utility) {
                    UIImage(contentsOfFile: url.path)?.preparingThumbnail(of: CGSize(width: 1200, height: 1000))
                }.value
                if !Task.isCancelled { image = decoded }
            }
    }
}
