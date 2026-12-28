import Foundation
import JavaScriptCore

struct NativeNode: Decodable, Identifiable, Sendable {
    struct Props: Decodable, Sendable {
        var title: String?
        var symbol: String?
        var detail: String?
        var progress: Double?
        var options: [String]?
        var value: String?
        var checked: Bool?
        var onRemove: Bool?
        var onRename: Bool?
    }

    let id: Int
    let kind: String
    let props: Props
    let children: [NativeNode]
}

/// A separate JavaScriptCore heap per app with no exported native objects.
/// The host sends input to mounted nodes and receives declarative UI snapshots.
actor NativeRuntime {
    private struct Frame: Decodable {
        let tree: NativeNode
        let storage: String
        let sheetResult: String?
    }

    enum Failure: Error {
        case invalidBundle, invalidResponse, appFailed, storageLimit
    }

    private let storageURL: URL?
    private(set) var sheetResult: String?

    init(sheetProps: String) {
        storageURL = nil
        previous = sheetProps
    }
    private var previous: String?
    private var source = ""
    private var context: JSContext?

    init(appID: String, directory: URL = URL.applicationSupportDirectory) {
        // Encoding prevents app IDs from supplying path components.
        let key = Data(appID.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
        storageURL = directory.appending(path: "GleamNative").appending(path: key + ".json")
    }

    func start(source: String) throws -> NativeNode {
        guard let js = JSContext() else { throw Failure.invalidBundle }
        js.evaluateScript(source)
        guard js.exception == nil else { throw Failure.invalidBundle }
        self.source = source
        context = js
        guard let storageURL else { return try call("mount", [previous ?? "{}"]) }
        do {
            previous = try String(contentsOf: storageURL, encoding: .utf8)
        } catch CocoaError.fileReadNoSuchFile {
            previous = "{}"
        }
        return try call("mount", [previous ?? "{}"])
    }

    func snapshot() throws -> String {
        guard let previous else { throw Failure.invalidResponse }
        return previous
    }

    // Mount edits in a fresh heap. Nothing reaches disk until the app has
    // rendered the proposed storage and produced a complete valid tree.
    func replace(_ value: String, matching expected: String) throws -> NativeNode {
        guard previous == expected, value.utf8.count <= 60000,
              let saved = try JSONSerialization.jsonObject(with:Data(value.utf8)) as? [String:Any],
              let prior = try JSONSerialization.jsonObject(with:Data(expected.utf8)) as? [String:Any],
              saved.keys == prior.keys, let next = JSContext() else { throw Failure.invalidResponse }
        for (key, old) in prior {
            guard let rows = old as? [[String:Any]], let values = saved[key] as? [[String:Any]] else {
                guard (old as? NSObject)?.isEqual(saved[key]) == true else { throw Failure.invalidResponse }
                continue
            }
            let template = rows.first
            var ids = Set<AnyHashable>()
            for row in values {
                if let id = row["id"] as? AnyHashable, !ids.insert(id).inserted { throw Failure.invalidResponse }
                if let template {
                    guard row.keys == template.keys else { throw Failure.invalidResponse }
                    for (name, field) in template {
                        let updated = row[name]
                        guard (field is String && updated is String) ||
                            (field is NSNumber && updated is NSNumber &&
                              CFGetTypeID(field as CFTypeRef) == CFGetTypeID(updated! as CFTypeRef))
                        else { throw Failure.invalidResponse }
                    }
                }
            }
        }
        next.evaluateScript(source)
        guard next.exception == nil else { throw Failure.invalidBundle }
        let old = context
        context = next
        do { return try call("mount", [value]) }
        catch { context = old; throw error }
    }

    func dispatch(id: Int, event: String, value: String) throws -> NativeNode {
        try call("dispatch", [id, event, value])
    }

    private func call(_ method: String, _ arguments: [Any]) throws -> NativeNode {
        guard let js = context, let api = js.objectForKeyedSubscript("Gleam"),
              !api.isUndefined, !api.isNull else { throw Failure.invalidBundle }
        let result = api.invokeMethod(method, withArguments: arguments)
        guard js.exception == nil else { throw Failure.appFailed }
        guard let result, result.isString, let raw = result.toString(),
              raw.utf8.count <= 2_000_000 else { throw Failure.invalidResponse }
        let frame = try JSONDecoder().decode(Frame.self, from: Data(raw.utf8))
        guard frame.tree.kind == "root" else { throw Failure.invalidResponse }
        guard let storageURL else {
            if let value = frame.sheetResult {
                guard value.utf8.count <= 65536 else { throw Failure.invalidResponse }
                _ = try JSONSerialization.jsonObject(with: Data(value.utf8), options: .fragmentsAllowed)
                sheetResult = value
            }
            return frame.tree
        }
        if frame.storage != previous {
            let data = Data(frame.storage.utf8)
            guard data.count <= 512_000 else { throw Failure.storageLimit }
            guard try JSONSerialization.jsonObject(with: data) is [String: Any] else {
                throw Failure.invalidResponse
            }
            try FileManager.default.createDirectory(at: storageURL.deletingLastPathComponent(),
                                                     withIntermediateDirectories: true)
            try data.write(to: storageURL, options: .atomic)
            previous = frame.storage
        }
        return frame.tree
    }
}
