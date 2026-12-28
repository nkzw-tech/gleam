import Foundation

struct GleamDownloads: Sendable {
    let root: URL

    func directory(_ item: GleamItem) -> URL {
        root.appending(path: "items/\(item.id)/\(item.revision)", directoryHint: .isDirectory)
    }

    func icon(_ item: GleamItem) -> URL {
        root.appending(path: "icons/\(item.id).png")
    }

    func cover(_ item: GleamItem) -> URL {
        root.appending(path: "covers/\(item.id)/\(item.revision)")
    }

    func feedback(_ item: GleamItem) -> URL {
        root.appending(path: "feedback/\(item.id)/\(item.revision).json")
    }

    func evict(_ item: GleamItem) throws {
        guard item.valid else { throw GleamError.invalid }
        for path in [icon(item), directory(item).deletingLastPathComponent(), cover(item).deletingLastPathComponent(),
                     URL.cachesDirectory.appending(path: "Gleam/\(root.lastPathComponent)/\(item.id)")] {
            if FileManager.default.fileExists(atPath: path.path) {
                try FileManager.default.removeItem(at: path)
            }
        }
    }

    func hasFiles(_ item: GleamItem) -> Bool {
        item.valid && FileManager.default.fileExists(atPath: directory(item).appending(path: item.file).path)
    }

    func loadFeedback() -> [String: GleamFeedback] {
        var result = [String: GleamFeedback]()
        if let paths = FileManager.default.enumerator(
            at: root.appending(path: "feedback"), includingPropertiesForKeys: nil
        ) {
            for case let file as URL in paths where file.pathExtension == "json" {
                if let bytes = try? Data(contentsOf: file),
                   let value = try? JSONDecoder().decode(GleamFeedback.self, from: bytes),
                   value.item.valid {
                    result[value.id] = value
                }
            }
        }
        return result
    }

    func save(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    private struct BundleContent: Decodable { let files: [String: String] }

    /// Only swap in a complete revision. A failed update must leave the offline copy usable.
    func install(_ data: Data, for item: GleamItem) throws {
        guard item.valid else { throw GleamError.invalid }
        let files = try JSONDecoder().decode(BundleContent.self, from: data).files
        guard let entry = files[item.file], !entry.isEmpty else { throw GleamError.invalid }
        let fileManager = FileManager.default
        let destination = directory(item)
        let stage = destination.deletingLastPathComponent().appending(path: ".\(UUID().uuidString)")
        try fileManager.createDirectory(at: stage, withIntermediateDirectories: true)
        defer { try? fileManager.removeItem(at: stage) }
        for (name, value) in files {
            guard !name.contains("\\"), !name.contains("\0"),
                  name.split(separator: "/", omittingEmptySubsequences: false)
                    .allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }),
                  let bytes = Data(base64Encoded: value) else {
                throw GleamError.invalid
            }
            let path = stage.appending(path: name)
            guard !fileManager.fileExists(atPath: path.path) else { throw GleamError.invalid }
            try save(bytes, to: path)
        }
        if hasFiles(item) { return }
        if fileManager.fileExists(atPath: destination.path) {
            try fileManager.removeItem(at: destination)
        }
        try fileManager.moveItem(at: stage, to: destination)
    }
}
