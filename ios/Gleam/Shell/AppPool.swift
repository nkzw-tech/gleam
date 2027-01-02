import SwiftUI
import WebKit

/// The same page (including its loopback listener and JS heap) moves from the
/// staging area to the selected tab. Only downloaded apps can enter the pool.
@MainActor @Observable
final class PreparedApp: Identifiable {
    let item: GleamApp
    struct Source: Decodable {
        let id, version: String
        var valid: Bool { [id, version].allSatisfy { $0.count == 64 && $0.allSatisfy(\.isHexDigit) } }
    }
    let source: Source?
    let native: NativeSession?
    let web: WKWebView?
    private(set) var immersive: Bool
    fileprivate let coordinator: WebAppView.Coordinator?
    var compactTitle = false
    var painted = false
    var failed = false
    var preview: UIImage?
    var previewStyle: UIUserInterfaceStyle?
    var cover: UIImage?
    private var captured = false
    nonisolated var id: String { item.key }

    init(_ item: GleamApp, disk: GleamDownloads) {
        self.item = item
        let directory = disk.directory(item)
        struct Presentation: Decodable { let header: String?; let source: Source? }
        let file = directory.appending(path: "gleam.json")
        let presentation = try? JSONDecoder().decode(Presentation.self, from: Data(contentsOf: file))
        source = item.kind == .web ? presentation?.source : nil
        immersive = source == nil && item.kind == .web && presentation?.header == "cover"
        if source != nil {
            // HTML promoted from chat keeps the isolated preview runtime, including its decision store.
            native = nil
            web = nil
            coordinator = nil
        } else if item.kind == .native {
            let session = NativeSession(appID: item.id, file: directory.appending(path: item.file))
            native = session
            web = nil
            coordinator = nil
            Task { await session.load() }
        } else {
            let page = WebAppView(directory: directory, appID: item.id, revision: item.revision,
                                  installation: item.installation)
            let delegate = page.makeCoordinator()
            native = nil
            coordinator = delegate
            web = page.makeWebView(coordinator: delegate, header: presentation?.header)
            if immersive {
                web?.scrollView.contentInsetAdjustmentBehavior = .never
            }
            delegate.onCover = { [weak self] visible, compact in
                guard let self else { return }
                let immersive = visible || presentation?.header == "cover"
                let adjustment: UIScrollView.ContentInsetAdjustmentBehavior = immersive ? .never : .always
                if web?.scrollView.contentInsetAdjustmentBehavior != adjustment {
                    web?.scrollView.contentInsetAdjustmentBehavior = adjustment
                }
                self.immersive = immersive
                compactTitle = compact
            }
            let cache = URL.cachesDirectory.appending(path: "Gleam/\(disk.root.lastPathComponent)/\(item.id)")
            let coverFile = disk.cover(item)
            Task { [weak self] in
                let light = Self.previewFile(cache, item, .light)
                let dark = Self.previewFile(cache, item, .dark)
                let (image, style) = await Task.detached {
                    let darkMode = FileManager.default.fileExists(atPath: dark.path)
                    let file = darkMode ? dark : light
                    return (UIImage(contentsOfFile: file.path)?.preparingForDisplay(),
                            darkMode ? UIUserInterfaceStyle.dark : .light)
                }.value
                guard let self, !painted else { return }
                previewStyle = style
                preview = image
                if image == nil {
                    cover = await Task.detached {
                        UIImage(contentsOfFile: coverFile.path)?.preparingThumbnail(of: CGSize(width: 940, height: 640))
                    }.value
                }
            }
            delegate.onFailure = { [weak self] in self?.failed = true }
            delegate.onPaint = { [weak self] ready in
                guard let self else { return }
                painted = ready
                if ready {
                    preview = nil
                    cover = nil
                    saveFirstFrame(cache)
                }
            }
        }
    }

    func releaseOrigin() {
        // A sheet can keep the outgoing view alive as its replacement loads.
        // Relinquish the app's stable port before rebinding to it.
        web?.stopLoading()
        coordinator?.server = nil
    }

    private static func previewFile(_ cache: URL, _ item: GleamApp, _ style: UIUserInterfaceStyle) -> URL {
        cache.appending(path: "\(item.revision)-\(style.rawValue).jpg")
    }

    // Cache the initial frame only. Never capture later interactions or reviews.
    private func saveFirstFrame(_ cache: URL) {
        guard !captured, let web, !web.bounds.isEmpty else { return }
        captured = true
        let file = Self.previewFile(cache, item, web.traitCollection.userInterfaceStyle)
        web.takeSnapshot(with: nil) { image, _ in
            guard let image else { return }
            Task.detached(priority: .utility) {
                guard let data = image.jpegData(compressionQuality: 0.88) else { return }
                let fs = FileManager.default
                try? fs.createDirectory(at: cache, withIntermediateDirectories: true)
                try? data.write(to: file, options: [.atomic, .completeFileProtection])
                for previous in (try? fs.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil)) ?? []
                    where previous.lastPathComponent != file.lastPathComponent {
                    try? fs.removeItem(at: previous)
                }
            }
        }
    }
}

@MainActor @Observable
final class AppPool {
    private(set) var apps = [String: PreparedApp]()
    private(set) var open = Set<String>()
    private var targets = [GleamApp]()

    func prepare(_ items: [GleamApp], disk: GleamDownloads) async {
        targets = items
        discardIdle(except: items)
        // Let the home screen present first, then stagger startup work across frames.
        for item in items where apps[item.id] == nil {
            do { try await Task.sleep(for: .milliseconds(34)) } catch { return }
            guard targets == items else { return }
            if apps[item.id] == nil { apps[item.id] = PreparedApp(item, disk: disk) }
        }
    }

    func show(_ item: GleamApp, disk: GleamDownloads) {
        open.insert(item.id)
        if apps[item.id]?.id != item.key || apps[item.id]?.failed == true {
            apps[item.id]?.releaseOrigin()
            apps[item.id] = nil
            apps[item.id] = PreparedApp(item, disk: disk)
        }
    }

    func hide(_ id: String, disk: GleamDownloads) {
        open.remove(id)
        let target = targets.first { $0.id == id }
        guard apps[id]?.id != target?.key else { return }
        apps[id]?.releaseOrigin()
        apps[id] = nil
        // Let the outgoing page release its per-app listener before rebinding.
        if let target {
            Task {
                await Task.yield()
                guard apps[id] == nil, targets.contains(target) else { return }
                apps[id] = PreparedApp(target, disk: disk)
            }
        }
    }

    func discardIdle(except items: [GleamApp] = []) {
        apps = apps.filter { id, app in
            if open.contains(id) || items.contains(where: { $0.key == app.id }) { return true }
            app.releaseOrigin()
            return false
        }
    }
}

struct AppWarmup: View {
    @Environment(GleamStore.self) private var store
    @Environment(\.scenePhase) private var phase
    let pool: AppPool

    var body: some View {
        let targets = phase == .active ? store.library.preloadItems : []
        ZStack {
            ForEach(pool.apps.values.filter { !pool.open.contains($0.item.id) }) { app in
                AppSurface(app: app)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .opacity(0.001)
        .task(id: targets) {
            guard phase == .active else { return }
            await pool.prepare(targets, disk: store.disk)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            pool.discardIdle()
        }
    }
}

private struct InstalledPreview: View {
    @Environment(GleamStore.self) private var store
    let item: GleamApp
    let source: PreparedApp.Source
    @State private var html: String?
    @State private var failed = false

    var body: some View {
        Group {
            if failed {
                ContentUnavailableView("Couldn’t open this app", systemImage: "doc")
            } else if let html {
                let thread = store.library.origins?[item.key] ?? ""
                let key = store.api.previewKey(thread: thread, id: source.id) + "-" + source.version
                let file = store.disk.root.appending(path: "review-choices").appending(path: key)
                ReviewPage(target: ChatPreview(id: source.id, thread: thread), offline: thread.isEmpty,
                           html: html, file: file, draft: nil, onAdded: nil, inChat: false, onHeight: nil)
                    .id(key)
                    .onAppear { store.markViewed(item) }
            } else { ProgressView() }
        }
        .task {
            guard source.valid else { failed = true; return }
            let file = store.disk.directory(item).appending(path: item.file)
            html = await Task.detached { try? String(contentsOf: file, encoding: .utf8) }.value
            failed = html == nil
        }
    }
}

struct AppDisplay: View {
    @Environment(GleamStore.self) private var store
    @Environment(AppPool.self) private var pool
    let item: GleamApp
    let update: Int
    let openChat: (GleamApp) -> Void
    var interactive = true
    @State private var problem: GleamApp?

    var body: some View {
        Group {
            if pool.open.contains(item.id), let app = pool.apps[item.id] {
                if let source = app.source {
                    InstalledPreview(item: app.item, source: source)
                        .id(app.item.key)
                } else if app.failed {
                    AppFailure(item: app.item, reason: .web, openChat: openChat) {
                        pool.show(app.item, disk: store.disk)
                    }
                } else {
                    AppSurface(app: app, openChat: openChat)
                        .id(ObjectIdentifier(app))
                        .modifier(BridgePresenter(app: app, interactive: interactive))
                        .onChange(of: app.painted, initial: true) {
                            if app.painted { store.markViewed(app.item) }
                        }
                }
            } else if let problem {
                AppFailure(item: problem, reason: .download, openChat: openChat) {
                    Task { await load() }
                }
            } else {
                AppIcon(item: item, size: 76)
            }
        }
        .task(id: update) { await load() }
        .onDisappear { pool.hide(item.id, disk: store.disk) }
    }

    private func load() async {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["GLEAM_TEST_SLOW_START"] == "1" {
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        }
        #endif
        problem = nil
        let target = store.library.items.first { $0.id == item.id } ?? item
        if let cached = store.library.installed[item.id], cached.kind == target.kind {
            pool.show(cached, disk: store.disk)
            if cached.key == target.key { return }
        }
        guard await store.download(target) else {
            problem = target
            return
        }
        guard !Task.isCancelled, store.library.installed[item.id]?.key == target.key else { return }
        pool.show(target, disk: store.disk)
    }
}

private struct BridgePresenter: ViewModifier {
    @Environment(GleamStore.self) private var store
    @Environment(\.scenePhase) private var phase
    let app: PreparedApp
    let interactive: Bool

    func body(content: Content) -> some View {
        if let bridge = app.coordinator?.presentation {
            @Bindable var presentation = bridge
            content
                .onChange(of: interactive && phase == .active && app.painted, initial: true) { _, visible in
                    if visible {
                        bridge.activate(app.item, disk: store.disk)
                        app.web?.evaluateJavaScript("window.dispatchEvent(new Event('gleam:active'))")
                    } else if !interactive || !app.painted { bridge.deactivate() }
                }
                .task(id: interactive && phase == .active && app.painted ? AppLauncher.shared.route?.hash : nil) {
                    guard interactive, phase == .active, app.painted, let route = AppLauncher.shared.route,
                          route.id == store.disk.widgetID(app.item), let web = app.web else { return }
                    AppLauncher.shared.route = nil
                    web.callAsyncJavaScript("location.hash = hash", arguments: ["hash":route.hash],
                                            in: nil, in: .page, completionHandler: nil)
                }
                .onDisappear { bridge.deactivate() }
                .sheet(item: $presentation.sheet, onDismiss: { if bridge.sheet == nil { bridge.finish() } }) { request in
                    NativeSheet(request: request, finish: bridge.finish)
                }
        } else { content }
    }
}

private struct AppSurface: View {
    @Environment(GleamStore.self) private var store
    @AppStorage("gleam.bottomAccent") private var fallback = GleamAccent.purple
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.displayScale) private var displayScale
    @Environment(\.colorScheme) private var scheme
    let app: PreparedApp
    var openChat: ((GleamApp) -> Void)?

    var body: some View {
        let color = store.appAccent(app.item) ?? fallback
        if let session = app.native {
            NativeAppView(session: session, item: app.item, openChat: openChat).tint(color.color)
        } else if let web = app.web {
            ZStack {
                if !app.painted {
                    GeometryReader { geometry in
                        if let image = app.preview,
                           app.previewStyle == (scheme == .dark ? .dark : .light),
                           abs(image.size.width / displayScale - geometry.size.width) < 2 {
                            Image(uiImage: image).resizable().scaledToFill()
                                .frame(width: geometry.size.width, height: geometry.size.height, alignment: .top)
                                .clipped()
                        } else if app.immersive, let cover = app.cover {
                            Image(uiImage: cover).resizable().scaledToFill()
                                .frame(width: geometry.size.width, height: max(236, geometry.size.width / 1.86))
                                .clipped()
                        } else if let cover = app.cover {
                            Image(uiImage: cover).resizable().scaledToFit()
                                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                                .padding(16)
                        } else {
                            AppIcon(item: app.item, size: 76)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    .accessibilityHidden(true)
                }
                WebSurface(web: web)
                    .onChange(of: color, initial: true) { _, value in
                        app.coordinator?.setAccent(value.rawValue)
                    }
                    .opacity(app.painted ? 1 : 0.001)
                    .allowsHitTesting(app.painted)
            }
            .ignoresSafeArea(.container, edges: app.immersive ? .vertical : .bottom)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: app.painted)
        }
    }
}

private struct WebSurface: UIViewRepresentable {
    let web: WKWebView

    func makeUIView(context: Context) -> UIView {
        // SwiftUI proposes zero size while inserting a tab. Passing that to WebKit
        // triggers a narrow layout and an extra paint during the handoff.
        let container = Container(frame: web.bounds)
        container.addSubview(web)
        return container
    }

    func updateUIView(_ view: UIView, context: Context) {}

    private final class Container: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            guard !bounds.isEmpty else { return }
            subviews.first?.frame = bounds
        }
    }
}

struct AppFailure: View {
    enum Reason: String {
        case web = "Gleam couldn’t load the downloaded page."
        case native = "The app stopped before it could show this screen."
        case download = "Gleam couldn’t download this version."
    }

    @Environment(GleamStore.self) private var store
    let item: GleamApp
    let reason: Reason
    let openChat: ((GleamApp) -> Void)?
    let retry: () -> Void
    @State private var sent = false

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                AppIcon(item: item, size: 64)
                VStack(spacing: 8) {
                    Text("Couldn’t open " + item.title)
                        .font(.title2.bold())
                    Text(reason == .download ? store.downloadErrors[item.key] ?? reason.rawValue : reason.rawValue)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { actions }.fixedSize()
                    VStack(spacing: 8) { actions }
                }
            }
            .padding(24)
            .frame(maxWidth: 380)
            .modifier(GleamCard())
            .padding(20)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.center, for: .alignment)
    }

    @ViewBuilder private var actions: some View {
        Button("Try again", action: retry)
            .buttonStyle(.glass)
        if let openChat, !store.readOnly, Pairing.messagingKey != nil {
            Button {
                if !sent {
                    let draft = store.appChat(item).draft
                    // Send only a fixed diagnosis and the revision, never raw error text or app data.
                    let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
                    store.editMessage(draft, text: "I couldn’t open this app on my \(device). " + reason.rawValue +
                        " Please investigate this revision, fix the issue and verify the app opens on \(device).")
                    guard store.send(draft, from: item) else { return }
                    sent = true
                }
                openChat(item)
            } label: {
                Text(sent ? "Open chat" : "Ask agent to fix")
            }
            .accessibilityHint(sent ? "Opens the app conversation" : "Sends the failure and app version to the app’s agent")
            .buttonStyle(.glassProminent)
        }
    }
}
