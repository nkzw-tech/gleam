import SwiftUI
import WebKit
import Security

// Only the paired HTTPS origin receives the Access session. Mini apps have
// independent WebKit data stores and never receive a copy of the credential.
enum Access {
    static let required = Notification.Name("GleamAccessRequired")
    private static func query(_ origin: URL) -> [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:(Bundle.main.bundleIdentifier ?? "tech.nakazawa.gleam") + ".access",
         kSecAttrAccount as String:origin.absoluteString]
    }

    static func save(_ token: String, for origin: URL) throws {
        let key = query(origin)
        let attributes: [String:Any] = [
            kSecValueData as String:Data(token.utf8),
            kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(key as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(key.merging(attributes) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw GleamError.pairing }
    }

    static func token(for url: URL) -> String? {
        guard let origin = Pairing.server, matches(url, origin) else { return nil }
        return saved(origin)
    }
    static func saved(_ origin:URL)->String? {
        var key = query(origin)
        key[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(key as CFDictionary, &value) == errSecSuccess,
              let data = value as? Data else { return nil }
        return String(data:data,encoding:.utf8)
    }

    static func matches(_ url: URL, _ origin: URL) -> Bool {
        #if DEBUG && targetEnvironment(simulator)
        if origin.absoluteString == "http://127.0.0.1:5915" {
            return url.host == origin.host && url.port == 5915 && url.scheme == "http"
        }
        #endif
        return url.scheme == "https" && origin.scheme == "https" && url.host == origin.host &&
        (url.port ?? 443) == (origin.port ?? 443) && url.user == nil && url.password == nil
    }

    static func challenged(_ response: HTTPURLResponse) -> Bool {
        guard response.value(forHTTPHeaderField:"X-Gleam-App-Response") == nil,
              let url = response.url else {return false}
        let location = response.value(forHTTPHeaderField:"Location").flatMap { URL(string:$0,relativeTo:url) }
        let redirect = (300..<400).contains(response.statusCode) &&
            location?.path.hasPrefix("/cdn-cgi/access/login/") == true
        guard redirect || response.statusCode == 403,
              let origin = Pairing.matchedOrigin(for: url) else { return false }
        NotificationCenter.default.post(name: required, object: origin)
        return true
    }
}

struct AccessModifier: ViewModifier {
    let store: GleamStore
    @State private var required: URL?
    @State private var show = false

    func body(content: Content) -> some View {
        content.safeAreaInset(edge:.top,spacing:0) {
            if required != nil {
                Button("Sign in to Cloudflare Access", systemImage:"lock") { show = true }
                    .buttonStyle(.glass).padding(.vertical,8)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for:Access.required).receive(on:RunLoop.main)) { note in
            if required == nil { required = note.object as? URL }
        }
        .sheet(isPresented:$show) {
            NavigationStack {
                let session = store.sessions.first { $0.api.origin == required } ?? store
                AccessBrowser(api: session.api) {
                    required = nil
                    show = false
                    Task {
                        await store.forEachSession { target in
                            guard target.api.origin == session.api.origin else { return }
                            await target.refresh()
                            if target.api.messagingKey != nil { await target.loadThreads() }
                        }
                    }
                }
                .navigationTitle(session.api.origin?.host ?? "Cloudflare Access")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement:.cancellationAction) { Button("Cancel") { show = false } } }
            }
        }
    }
}

struct AccessBrowser: UIViewRepresentable {
    let api: GleamServer
    let signedIn: () -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context:Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame:.zero,configuration:config)
        web.navigationDelegate = context.coordinator
        if let origin = api.origin {
            web.load(URLRequest(url:origin.appending(path:"v1/access")))
        }
        return web
    }
    func updateUIView(_ web:UIViewType,context:Context) {}

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        let view: AccessBrowser
        init(_ view:AccessBrowser) { self.view = view }
        func webView(_ web:WKWebView,didFinish navigation:WKNavigation!) {
            guard let url = web.url, let origin = view.api.origin, Access.matches(url,origin),
                  url.path == "/v1/access" else {return}
            Task {
                let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
                let cookie = cookies.first {
                    let domain = $0.domain.trimmingCharacters(in:CharacterSet(charactersIn:"."))
                    return $0.name == "CF_Authorization" && ($0.isSecure || origin.scheme == "http") &&
                        (origin.host == domain || origin.host?.hasSuffix("." + domain) == true)
                }
                do {
                    guard let token = cookie?.value else { throw GleamError.pairing }
                    if !view.api.token.isEmpty {
                        let data = try await view.api.request(nil,"catalog",accessToken:token)
                        _ = try JSONDecoder().decode(GleamCatalog.self,from:data)
                    }
                    try Access.save(token,for:origin)
                    view.signedIn()
                } catch {
                    web.loadHTMLString("<meta name='viewport' content='width=device-width'><body style='font:17px system-ui;color-scheme:light dark;padding:20px'>Couldn’t verify this session. Sign in with gleam login on your Mac and pair again using --access.</body>",baseURL:nil)
                }
            }
        }
    }
}
