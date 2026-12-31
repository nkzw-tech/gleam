import AppIntents
import Foundation
import Security
import WidgetKit

// One entry per tap. The extension and the app may write concurrently, and an
// acknowledgement may retire only the entries sent in that particular batch.
enum WidgetActions {
    private static func query(_ scope: String) -> [String: Any] {
        var query = WidgetCatalog.query
        query[kSecAttrService as String] = "gleam.widget-taps." + scope
        query.removeValue(forKey: kSecAttrAccount as String)
        return query
    }

    static func pending(_ scope: String) -> [WidgetEdit] {
        var request = query(scope)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitAll
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let entries = result as? [Data] else { return [] }
        return entries.compactMap { try? JSONDecoder().decode(WidgetEdit.self, from: $0) }
            .sorted { $0.time < $1.time }
    }

    static func clear(_ scope: String, _ ids: [UUID]) {
        var request = query(scope)
        for id in ids {
            request[kSecAttrAccount as String] = id.uuidString
            SecItemDelete(request as CFDictionary)
        }
    }

    static func record(_ scope: String, edit: WidgetEdit) throws {
        var request = query(scope)
        request[kSecAttrAccount as String] = edit.id.uuidString
        request[kSecValueData as String] = try JSONEncoder().encode(edit)
        request[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(request as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }
}

struct ChangeWidget: AppIntent {
    static let title: LocalizedStringResource = "Update widget"
    static let isDiscoverable = false
    @Parameter(title: "Widget") var scope: String
    @Parameter(title: "Control") var key: String
    @Parameter(title: "Kind") var kind: String
    @Parameter(title: "Value") var value: Int

    init() {}
    init(_ scope: String, control: WidgetControl, value: Int) {
        self.scope = scope
        self.key = control.key
        self.kind = control.kind
        self.value = value
    }

    func perform() async throws -> some IntentResult {
        let parts = scope.components(separatedBy: "/")
        guard parts.count == 2, let app = WidgetCatalog.read().first(where: { $0.id == parts[0] }),
              let row = app.snapshot(parts[1], at: Date())?.controls?.first(where: { $0.key == key }),
              row.kind == kind, (kind == "check" ? [0, 1] : [-1, 1]).contains(value) else {
            return .result()
        }
        try WidgetActions.record(scope, edit: WidgetEdit(key: key, kind: kind, value: value))
        return .result()
    }
}
