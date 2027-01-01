import Foundation
import Security

/// Provisioned by the installing Mac on first launch. No host credentials in the app bundle.
enum Pairing {
    private struct Credentials: Codable {
        var origin: URL
        var token: String
        var messagingKey: Data?
        var agent: String?
        var api: GleamServer {
            GleamServer(origin: origin, token: token, messagingKey: messagingKey, agent: agent ?? "primary")
        }
    }

    static var agent: String { credentials?.agent ?? "primary" }
    static var namespace: String { GleamContext.namespace(server, agent: agent) }
    static var server: URL? { credentials?.origin }
    static var messagingKey: Data? { credentials?.messagingKey }
    static var token: String { credentials?.token ?? "" }

    static let changed = Notification.Name("GleamHostChanged")
    private static let account = "paired-hosts"
    private static func query(_ name: String) -> [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:Bundle.main.bundleIdentifier ?? "tech.nakazawa.gleam",
         kSecAttrAccount as String:name]
    }
    private static func save(_ data: Data, account: String) throws {
        let q = query(account)
        let attrs:[String:Any] = [kSecValueData as String:data,
            kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(q as CFDictionary,attrs as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(q.merging(attrs){_,new in new} as CFDictionary,nil)
        }
        guard status == errSecSuccess else {throw GleamError.pairing}
    }
    private static func loadHosts() throws -> [Credentials] {
        var q = query(account)
        q[kSecReturnData as String] = true
        var value:CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &value)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = value as? Data else { throw GleamError.pairing }
        return try JSONDecoder().decode([Credentials].self, from: data)
    }
    // The active pairing owns the app library. Every chat pairing has its own
    // live connection, even when several relays share the same HTTPS origin.
    private static var others: [Credentials] {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["GLEAM_TEST"] == "1" { return [] }
        #endif
        guard let credentials, let hosts = try? loadHosts() else { return [] }
        return hosts.filter { $0.api.namespace != credentials.api.namespace && $0.messagingKey != nil }
    }
    @MainActor static func makeStore(reusing old: GleamStore? = nil) -> GleamStore {
        guard let credentials else { return GleamStore() }
        return GleamStore.sessions(primary: credentials.api, others: others.map(\.api), reusing: old)
    }
    static func matchedOrigin(for url: URL) -> URL? {
        if let server, Access.matches(url, server) { return server }
        return others.first { Access.matches(url, $0.origin) }?.origin
    }
    @MainActor static func select(_ namespace: String) throws {
        guard let match = others.first(where: { $0.api.namespace == namespace }), let key = match.messagingKey else { throw GleamError.pairing }
        try connect(match.origin, match.token, key, agent: match.agent, select: true)
    }
    @MainActor static func connect(_ origin: URL, _ token: String, _ key: Data, agent: String?, select: Bool = false) throws {
        let next = Credentials(origin: origin, token: token, messagingKey: key, agent: agent)
        // A locked or unreadable Keychain is not an empty list of paired Macs.
        var all = try loadHosts().filter {
            $0.api.namespace != next.api.namespace && $0.api.namespace != credentials?.api.namespace
        }
        if let current = credentials, current.api.namespace != next.api.namespace { all.append(current) }
        all.append(next)
        try save(JSONEncoder().encode(all), account: account)
        if select || credentials == nil || namespace == next.api.namespace {
            try save(JSONEncoder().encode(next), account: "host")
            credentials = next
        }
        NotificationCenter.default.post(name: changed, object: nil)
    }
    private static var credentials: Credentials? = {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "tech.nakazawa.gleam",
            kSecAttrAccount as String: "host"
        ]
        let env = ProcessInfo.processInfo.environment
        #if DEBUG && targetEnvironment(simulator)
        if env["GLEAM_TEST"] == "1" {
            let testAccess = env["GLEAM_TEST_ACCESS"] == "1"
            return Credentials(origin:URL(string:testAccess ? "http://127.0.0.1:5915" : "http://127.0.0.1:5914")!,token:String(repeating:"test",count:12), messagingKey: Data(repeating: 7, count: 32))
        }
        #endif
        if let raw = env["GLEAM_SERVER"], let origin = URL(string: raw),
           origin.scheme == "https", origin.host != nil, origin.user == nil,
           let token = env["GLEAM_TOKEN"], !token.isEmpty {
            let key = env["GLEAM_PHONE_KEY"].flatMap { Data(base64Encoded: $0) }
            let credentials = Credentials(origin: origin, token: token, messagingKey: key,agent:env["GLEAM_AGENT"])
            guard let data = try? JSONEncoder().encode(credentials) else { return nil }
            let attrs: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            ]
            var status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(query.merging(attrs) { _, new in new } as CFDictionary, nil)
            }
            if status == errSecSuccess, let access = env["GLEAM_ACCESS"], !access.isEmpty {
                try? Access.save(access,for:origin)
            }
            return status == errSecSuccess ? credentials : nil
        }
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess,
              let data = value as? Data else { return nil }
        return try? JSONDecoder().decode(Credentials.self, from: data)
    }()
}
