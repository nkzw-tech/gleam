import SwiftUI
import WebKit
import WidgetKit

// Only installed web apps get these capabilities. The host binds each request
// to the visible app and its revision; callers cannot target another app.
extension WebAppView {
    static let capabilities = """
        (() => {
          const request = (method, data) => window.webkit.messageHandlers.gleamApp.postMessage({method, data});
          Object.defineProperty(window, 'gleam', {value: Object.freeze({
            select: options => request('select', options),
            sheet: async options => {
              const result = await request('sheet', options);
              return options.native && result != null ? JSON.parse(result) : result;
            },
            widget: (key, tile, applied = []) => request('widget', {key, tile, applied}),
            widgetChanges: async key => JSON.parse(await request('widgetChanges', {key}))
          })});
        })();
        """
}

@MainActor @Observable
final class AppPresentation {
    struct Request: Identifiable {
        let id = UUID()
        let title: String
        let options: [String]
        let selected: String?
        let route: URL?
        let session: NativeSession?
        let store: WKWebsiteDataStore
        let large: Bool
        let accent: String
    }

    var sheet: Request?
    private var source: (app: GleamItem, directory: URL)?
    private var pending: ((Any?, String?) -> Void)?
    private var widgetOwner: String?
    private var publisher: ((Tile, String) async throws -> Void)?
    private var lastWrite = [String: Date]()

    func activate(_ app: GleamItem, disk: GleamDownloads) {
        source = (app, disk.directory(app))
        widgetOwner = disk.widgetID(app)
        publisher = { tile, key in
            try await WidgetPublisher.shared.update(tile, key: key, id: disk.widgetID(app), revision: app.revision)
        }
    }

    func deactivate() {
        source = nil
        widgetOwner = nil
        publisher = nil
        finish()
    }

    func finish(_ value: String? = nil) {
        let reply = pending
        pending = nil
        sheet = nil
        reply?(value.map { $0 as Any } ?? NSNull(), nil)
    }

    func receive(_ message: WKScriptMessage, origin: URL, accent: String?, reply: @escaping (Any?, String?) -> Void) {
        guard let publish = publisher, let web = message.webView,
              web.window?.windowScene?.activationState == .foregroundActive,
              let body = message.body as? [String: Any],
              let method = body["method"] as? String, let data = body["data"] as? [String: Any] else {
            reply(nil, "Open this app in Gleam first."); return
        }
        if method == "widgetChanges" {
            guard let owner = widgetOwner, let key = data["key"] as? String, WidgetPublisher.validKey(key),
                  let changes = try? JSONEncoder().encode(Array(WidgetActions.pending(owner + "/" + key).prefix(128))) else {
                reply(nil, "Invalid widget."); return
            }
            reply(String(decoding: changes, as: UTF8.self), nil)
            return
        }
        if method == "widget" {
            let applied = data["applied"] as? [String] ?? []
            guard let owner = widgetOwner, applied.count <= 128,
                  let key = data["key"] as? String, WidgetPublisher.validKey(key),
                  let fields = data["tile"] as? [String: Any],
                  JSONSerialization.isValidJSONObject(fields),
                  let bytes = try? JSONSerialization.data(withJSONObject: fields), bytes.count <= 65536 else {
                reply(nil, "Invalid widget."); return
            }
            let decoder = JSONDecoder()
            decoder.dateDecodingStrategy = .iso8601
            guard let tile = try? decoder.decode(Tile.self, from: bytes), tile.valid,
                  lastWrite[key]?.timeIntervalSinceNow ?? -2 < -1,
                  lastWrite[key] != nil || lastWrite.count < 6 else {
                reply(nil, "Invalid widget or too many updates."); return
            }
            lastWrite[key] = Date()
            Task {
                do {
                    try await publish(tile, key)
                    if !applied.isEmpty {
                        WidgetActions.clear(owner + "/" + key, applied.compactMap(UUID.init(uuidString:)))
                        WidgetCenter.shared.reloadTimelines(ofKind: WidgetCatalog.kind)
                    }
                    reply(true, nil)
                }
                catch { reply(nil, "Couldn’t update the widget.") }
            }
            return
        }

        guard pending == nil, let title = data["title"] as? String, !title.isEmpty, title.count <= 80 else {
            reply(nil, "Invalid or overlapping sheet."); return
        }
        var session: NativeSession?
        var route: URL?
        var options = [String]()
        if method == "select", let rows = data["options"] as? [String], (1...100).contains(rows.count),
           rows.allSatisfy({ !$0.isEmpty && $0.count <= 128 }), Set(rows).count == rows.count {
            options = rows
        } else if method == "sheet", let name = data["native"] as? String, let source {
            // Resolve only a named entry from the same downloaded revision.
            let folder = source.directory.appending(path: "sheets")
            let file = folder.appending(path: name + ".js")
            let props = data["props"] ?? [String: Any]()
            guard WidgetPublisher.validKey(name), data["route"] == nil,
                  file.resolvingSymlinksInPath().deletingLastPathComponent().path ==
                    source.directory.resolvingSymlinksInPath().appending(path: "sheets").path,
                  FileManager.default.fileExists(atPath: file.path),
                  props is [String: Any], JSONSerialization.isValidJSONObject(props),
                  let bytes = try? JSONSerialization.data(withJSONObject: props), bytes.count <= 65536 else {
                reply(nil, "Invalid sheet name, bundle or props."); return
            }
            session = NativeSession(appID: source.app.id, file: file, sheetProps: String(decoding: bytes, as: UTF8.self))
        } else if method == "sheet", data["native"] == nil, let path = data["route"] as? String, path.hasPrefix("#/"), path.count < 512,
                  var target = URLComponents(url: origin, resolvingAgainstBaseURL: false) {
            // Hash routes always use this installation's own offline entry point.
            target.fragment = String(path.dropFirst())
            route = target.url
        } else {
            reply(nil, "Expected choices, a native sheet or an app route starting with #/."); return
        }
        pending = reply
        sheet = Request(title: title, options: options, selected: data["selected"] as? String, route: route, session: session,
                        store: web.configuration.websiteDataStore, large: data["size"] as? String == "large",
                        accent: accent ?? "blue")
    }
}

struct NativeSheet: View {
    let request: AppPresentation.Request
    let finish: (String?) -> Void
    @State private var contentHeight: CGFloat?

    private var detents: Set<PresentationDetent> {
        if request.large { return [.large] }
        if let contentHeight { return [.height(contentHeight), .large] }
        return [.medium, .large]
    }

    var body: some View {
        NavigationStack {
            Group {
                if let session = request.session {
                    SheetContent(session: session, finish: finish, contentHeight: $contentHeight)
                } else if let route = request.route {
                    SheetPage(url: route, request: request, finish: finish)
                } else {
                    List(request.options, id: \.self) { option in
                        Button { finish(option) } label: {
                            HStack {
                                Text(option).foregroundStyle(.primary)
                                Spacer()
                                if option == request.selected { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        .accessibilityAddTraits(option == request.selected ? .isSelected : [])
                    }
                }
            }
            .navigationTitle(request.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { finish(nil) }
                }
            }
        }
        .tint(GleamAccent(rawValue: request.accent)?.color)
        .presentationDetents(detents)
        .presentationDragIndicator(.visible)
    }
}

private struct SheetContent: View {
    @ObservedObject var session: NativeSession
    let finish: (String?) -> Void
    @Binding var contentHeight: CGFloat?

    var body: some View {
        Group {
            if session.failed {
                ContentUnavailableView("Couldn’t open this sheet", systemImage: "exclamationmark.triangle")
            } else if let tree = session.tree {
                NativeTree(tree: tree, session: session)
                    .onScrollGeometryChange(for: CGFloat.self) { scroll in
                        // The detent already includes the bottom safe area.
                        ceil(scroll.contentSize.height + scroll.contentInsets.top)
                    } action: { _, height in
                        if height > 0 { contentHeight = height }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollDismissesKeyboard(.interactively)
                    .background(Color(uiColor: .systemGroupedBackground))
            } else {
                ProgressView()
            }
        }
        .task { await session.load() }
        .onChange(of: session.sheetResult, initial: true) { _, result in
            if let result { finish(result) }
        }
    }
}

private struct SheetPage: UIViewRepresentable {
    let url: URL
    let request: AppPresentation.Request
    let finish: (String?) -> Void

    func makeCoordinator() -> Delegate { Delegate(url: url, finish: finish) }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = request.store
        let controller = config.userContentController
        controller.add(context.coordinator, name: "gleamClose")
        let accent = GleamAccent(rawValue: request.accent)?.rawValue ?? "blue"
        controller.addUserScript(WKUserScript(source: """
            window.gleam = Object.freeze({close: value => window.webkit.messageHandlers.gleamClose.postMessage(value ?? null)});
            document.addEventListener('DOMContentLoaded', () => document.documentElement.dataset.nkzwAccent = '\(accent)');
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.load(URLRequest(url: url))
        return web
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
    static func dismantleUIView(_ view: WKWebView, coordinator: Delegate) {
        view.stopLoading()
        view.configuration.userContentController.removeAllScriptMessageHandlers()
    }
    @MainActor final class Delegate: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let url: URL
        let finish: (String?) -> Void
        init(url: URL, finish: @escaping (String?) -> Void) { self.url = url; self.finish = finish }
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let target = action.request.url, target.scheme == url.scheme, target.host == url.host,
                  target.port == url.port, target.path == url.path else { return .cancel }
            return .allow
        }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            let origin = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame, origin.protocol == url.scheme, origin.host == url.host,
                  origin.port == url.port else { return }
            finish((message.body as? String).map { String($0.prefix(4096)) })
        }
    }
}
