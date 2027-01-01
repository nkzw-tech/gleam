import SwiftUI
import WebKit

extension WKWebViewConfiguration {
    func useReviewAccents() {
        let defaults = UserDefaults.standard
        let top = GleamAccent(rawValue: defaults.string(forKey: "gleam.topAccent") ?? "") ?? .blue
        let bottom = GleamAccent(rawValue: defaults.string(forKey: "gleam.bottomAccent") ?? "") ?? .purple
        let source = """
        (() => {
            const root = document.documentElement.dataset;
            if (root.nkzwAccent !== undefined) return;
            root.nkzwAccent = '\(top.rawValue)';
            root.gleamAccentEnd = '\(bottom.rawValue)';
        })()
        """
        userContentController.addUserScript(WKUserScript(
            source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
    }
}

/// App and review capabilities are deliberately separate and bound to a local origin.
struct WebAppView: UIViewRepresentable {
    let directory: URL
    let appID: String
    let revision: String
    var installation: GleamInstallation?

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        makeWebView(coordinator: context.coordinator)
    }

    func makeWebView(coordinator: Coordinator, header: String? = "standard") -> WKWebView {
        let configuration = WKWebViewConfiguration()
        let key = "browserStore." + Pairing.namespace + "." + appID
        let id = UserDefaults.standard.string(forKey:key).flatMap(UUID.init(uuidString:)) ?? UUID()
        UserDefaults.standard.set(id.uuidString,forKey:key)
        configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        let controller = configuration.userContentController
        controller.addScriptMessageHandler(coordinator, contentWorld: .page, name: "gleamApp")
        controller.addUserScript(WKUserScript(source: Self.capabilities, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        if header != "standard" {
            controller.addScriptMessageHandler(coordinator, contentWorld: .defaultClient, name: "gleamCover")
            controller.addUserScript(WKUserScript(source: Self.coverScroll(explicit: header == "cover"), injectionTime: .atDocumentEnd,
                                                  forMainFrameOnly: true, in: .defaultClient))
        }
        if let installation, let data = try? JSONEncoder().encode(installation) {
            let json = String(decoding: data, as: UTF8.self)
            controller.addUserScript(WKUserScript(
                source: "Object.defineProperty(globalThis,'gleamInstallation',{value:Object.freeze(\(json))});",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // Native, versioned installation owns the shell. A service worker would also
        // cache the old entry point after activating a new version.
        controller.addUserScript(WKUserScript(source:"if ('serviceWorker' in navigator) navigator.serviceWorker.register=async()=>({});", injectionTime:.atDocumentStart,forMainFrameOnly:true))
        let web = WKWebView(frame:.zero, configuration:configuration)
        web.navigationDelegate = coordinator
        web.uiDelegate = coordinator
        web.allowsBackForwardNavigationGestures = false
        // Paint behind the floating tab bar, but let the last row scroll clear of it.
        web.scrollView.contentInsetAdjustmentBehavior = .always
        web.isOpaque = false
        web.backgroundColor = .clear
        coordinator.web = web
        do {
            let server = try LocalWebServer(directory:directory,appID:appID,revision:revision)
            coordinator.server = server
            server.start { [weak coordinator] result in
                Task { @MainActor in coordinator?.load(result) }
            }
        } catch { coordinator.failed() }
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        coordinator.server = nil
    }

    static let decisions = """
    (() => {
      const start = () => {
        if (!document.head) return false;
        if (!document.querySelector('meta[name="nkzw-mockup-server"]')) {
          const meta = document.createElement('meta');
          meta.name = 'nkzw-mockup-server';
          meta.content = 'local';
          document.head.appendChild(meta);
        }
        return true;
      };
      if (!start()) {
        const observer = new MutationObserver(() => { if (start()) observer.disconnect() });
        observer.observe(document, { childList:true, subtree:true });
      }
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.origin !== location.origin || url.pathname !== '/_nkzw/decisions') return send(input, init);
        const result = await window.webkit.messageHandlers.gleamDecisions.postMessage({
          method: init?.method || 'GET', body: init?.body || '', match: new Headers(init?.headers).get('If-Match') || ''
        });
        return new Response(result.data, {status:result.status, headers:{'Content-Type':'application/json',etag:result.version}});
      };
    })();
    """

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
        let presentation = AppPresentation()
        var server: LocalWebServer?
        weak var web: WKWebView?
        var onCover: ((Bool, Bool) -> Void)?
        var onFailure: (() -> Void)?
        var onPaint: ((Bool) -> Void)?
        private var accent: String?
        func setAccent(_ name: String) {
            accent = name
            web?.callAsyncJavaScript("document.documentElement.dataset.nkzwAccent = name",
                                     arguments: ["name": name], in: nil, in: .page, completionHandler: nil)
        }

        private var origin: URL?

        func load(_ result: Result<URL,Error>) {
            guard let web, let server else {return}
            guard case let .success(url) = result else {failed();return}
            origin = url
            web.configuration.websiteDataStore.httpCookieStore.setCookie(server.cookie) { [weak web] in
                web?.load(URLRequest(url:url))
            }
        }

        func failed() {
            if let onFailure { onFailure(); return }
            web?.loadHTMLString("<meta name='viewport' content='width=device-width'><body style='color-scheme:light dark;font:17px system-ui;padding:24px'>This app couldn’t open. Close it and try again.</body>", baseURL:nil)
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
            if message.name == "gleamApp" {
                let source = message.frameInfo.securityOrigin
                guard let origin, let server, message.frameInfo.isMainFrame, message.webView === web,
                      source.protocol == "http", source.host == "127.0.0.1", source.port == Int(server.port) else {
                    replyHandler(nil, "Unknown origin"); return
                }
                presentation.receive(message, origin: origin, accent: accent, reply: replyHandler)
                return
            }
            if message.name == "gleamCover" {
                if message.frameInfo.isMainFrame, let state = message.body as? [String: Bool],
                   let visible = state["visible"], let compact = state["compact"] {
                    onCover?(visible, compact)
                }
                replyHandler(nil, nil)
                return
            }
            replyHandler(nil, "Unknown request")
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else {return .cancel}
            if url.absoluteString == "about:blank" || (url.scheme == "http" && url.host == "127.0.0.1" && url.port == origin?.port) {return .allow}
            if action.navigationType == .linkActivated, url.scheme == "https" {await UIApplication.shared.open(url)}
            return .cancel
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if let accent { setAccent(accent) }
            guard onPaint != nil else { return }
            // Navigation can finish before the first React commit. Wait for content
            // and a paint, with a bound for apps that present an empty canvas.
            webView.callAsyncJavaScript("""
                await new Promise(resolve => {
                    let next;
                    const timeout = setTimeout(() => { cancelAnimationFrame(next); resolve(); }, 1800);
                    function frame() {
                        if (document.body?.getBoundingClientRect().height > 0) {
                            requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
                        } else next = requestAnimationFrame(frame);
                    }
                    next = requestAnimationFrame(frame);
                });
                """, arguments: [:], in: nil, in: .defaultClient) { [weak self] _ in
                self?.onPaint?(true)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard onPaint != nil, (error as NSError).code != NSURLErrorCancelled else { return }
            failed()
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            onPaint?(false)
            if let origin { load(.success(origin)) }
        }
    }
}
