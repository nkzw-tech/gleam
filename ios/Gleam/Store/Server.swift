import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
}

struct GleamServer: Sendable {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()
    let origin: URL?
    let token: String
    let messagingKey: Data?
    let agent: String

    init(origin: URL?, token: String, messagingKey: Data? = nil, agent: String = "primary") {
        self.origin = origin
        self.token = token
        self.messagingKey = messagingKey
        self.agent = agent
    }

    var namespace: String { GleamContext.namespace(origin, agent: agent) }
    var name: String { agent == "primary" ? origin?.host ?? "Mac" : agent }

    func request(
        _ item: GleamApp?, _ leaf: String, method: String = "GET",
        body: Data? = nil, timeout: TimeInterval = 10, accessToken: String? = nil
    ) async throws -> Data {
        let request = try makeRequest(item, leaf, method: method, body: body, timeout: timeout, accessToken: accessToken)
        let (data, response) = try await Self.session.data(for: request)
        try validate(response)
        return data
    }

    func makeRequest(
        _ item: GleamApp?, _ leaf: String, method: String, body: Data?, timeout: TimeInterval, accessToken: String? = nil
    ) throws -> URLRequest {
        guard let origin, !token.isEmpty else { throw GleamError.pairing }
        var url = origin.appending(path: "v1")
        if let item {
            guard item.valid else { throw GleamError.invalid }
            url.append(path: "items/\(item.id)/\(item.revision)")
        }
        url.append(path: leaf)
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("1", forHTTPHeaderField: "X-Gleam-Context-Version")
        request.httpMethod = method
        #if os(iOS)
        request.setValue(accessToken ?? (Access.matches(url, origin) ? Access.saved(origin) : nil),forHTTPHeaderField:"CF-Access-Token")
        #endif
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    func validate(_ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { throw GleamError.disconnected }
        #if os(iOS)
        if Access.challenged(http) { throw GleamError.access }
        #endif
        switch http.statusCode {
        case 200..<300: return
        case 401, 403: throw GleamError.pairing
        default: throw GleamError.http(http.statusCode)
        }
    }

    func catalogWithAccess() async throws -> GleamCatalog {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["GLEAM_TEST_SLOW_START"] == "1" {
            try await Task.sleep(for: .seconds(4))
        }
        #endif
        let data = try await request(nil, "catalog", timeout: 8)
        let catalog = try JSONDecoder().decode(GleamCatalog.self, from: data)
        let items=catalog.items
        guard items.allSatisfy(\.valid), Set(items.map(\.id)).count == items.count else {
            throw GleamError.invalid
        }
        return catalog
    }
    func catalog() async throws -> [GleamApp] {
        try await catalogWithAccess().items
    }
}
