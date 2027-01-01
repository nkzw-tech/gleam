import Foundation
import Security

struct Tile: Codable, Equatable, Sendable {
    enum Layout: String, Codable { case launcher, metric, forecast, progress, list, chart, countdown, custom }
    let type: Layout
    var title: String = ""
    var value: String?
    var detail: String?
    var labels: [String]?
    var values: [Double]?
    var date: Date?
    var views: [String: WidgetNode]?
    var route: String?
    var controls: [WidgetControl]?
    var links: [URL]?

    var valid: Bool {
        guard !title.isEmpty, title.count <= 64, (value?.count ?? 0) <= 32, (detail?.count ?? 0) <= 80,
              (labels?.count ?? 0) <= 6, labels?.allSatisfy({ $0.count <= 40 }) != false,
              (values?.count ?? 0) <= 48, values?.allSatisfy({ $0.isFinite && abs($0) <= 1e9 }) != false else { return false }
        if let links {
            guard type == .list, controls == nil, !links.isEmpty, links.count == labels?.count,
                  links.allSatisfy({ $0.scheme == "https" && $0.host != nil && $0.user == nil &&
                                      $0.password == nil && $0.absoluteString.utf8.count <= 1024 }) else { return false }
        }
        if let controls {
            guard controls.count <= 6, !controls.isEmpty, Set(controls.map(\.key)).count == controls.count,
                  controls.allSatisfy(\.valid), type == .list else { return false }
        }
        if let route {
            guard route.hasPrefix("#/"), route.utf8.count <= 256 else { return false }
        }
        if type != .custom && views != nil { return false }
        switch type {
        case .custom:
            guard let views, views["small"] != nil,
                  Set(views.keys).isSubset(of: ["small","medium","large","inline","circular","rectangular"]) else { return false }
            var remaining = 160
            return views.values.allSatisfy { $0.valid(remaining: &remaining) }
        case .launcher: return false
        case .metric: return value?.isEmpty == false
        case .list: return labels?.isEmpty == false || controls != nil
        case .progress:
            guard let values, values.count == 2 else { return false }
            return values[0] >= 0 && values[1] > 0 && values[0] <= values[1]
        case .chart: return (values?.count ?? 0) >= 2
        case .forecast: return labels?.isEmpty == false && labels?.count == values?.count
        case .countdown: return date != nil
        }
    }
}

struct WidgetApp: Identifiable, Codable, Equatable, Sendable {
    let id: String
    let name: String
    let icon: String
    let accent: String
    let revision: String
    var tiles: [String: Tile]
    var hiddenChoices: Set<String>?
    var standalone: Bool?
    var schedule: [TimedTile]?
    var url: URL { URL(string: (standalone == true ? "gleam://widget/" : "gleam://app/") + id)! }

    func snapshot(_ key: String?, at date: Date) -> Tile? {
        guard let key else { return Tile(type: .launcher) }
        return schedule?.last(where: { $0.at <= date })?.tile ?? tiles[key]
    }
}

// Only the small, display-ready catalog lives in the extension's access group.
// The app's pairing, messages and API tokens remain in its own group.
enum WidgetCatalog {
    static let kind = "GleamApp"
    static var query: [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "gleam.widgets.v1",
            kSecAttrAccount as String: "catalog"
        ]
        if let group = Bundle.main.object(forInfoDictionaryKey: "WidgetGroup") as? String {
            q[kSecAttrAccessGroup as String] = group
        }
        return q
    }

    static func read() -> [WidgetApp] {
        var q = query
        q[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return [] }
        return (try? JSONDecoder().decode([WidgetApp].self, from: data)) ?? []
    }

    static func save(_ apps: [WidgetApp]) throws {
        let data = try JSONEncoder().encode(apps)
        var attributes: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            attributes.merge(query) { _, new in new }
            status = SecItemAdd(attributes as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }
}

struct TimedTile: Codable, Equatable, Sendable {
    let at: Date
    let tile: Tile
}

struct WidgetControl: Codable, Equatable, Sendable {
    let key: String
    let kind: String
    let label: String
    var value: Int
    var valid: Bool {
        guard !label.isEmpty, label.count <= 40, (1...64).contains(key.utf8.count),
              key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return false }
        return kind == "counter" ? (-999999...999999).contains(value) : kind == "check" && (0...1).contains(value)
    }
}

extension Tile {
    func applying(_ edits: [WidgetEdit]) -> Self {
        var result = self
        guard var rows = controls else { return self }
        for edit in edits {
            guard let index = rows.firstIndex(where: { $0.key == edit.key && $0.kind == edit.kind }) else { continue }
            let value = rows[index].value
            rows[index].value = edit.kind == "check" ? edit.value : min(999999, max(-999999, value + edit.value))
        }
        result.controls = rows
        return result
    }
}
