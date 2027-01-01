import CryptoKit
import Foundation

// Only the small manifest goes into the draft and the sealed message. The
// paired relay gets the bytes, never a file URL chosen by the sender.
struct PromptFile: Codable, Equatable, Identifiable, Sendable {
    static let maxCount = 8
    static let limit = 100 * 1024 * 1024
    static let chunk = 64 * 1024
    let id: String
    let name: String
    let size: Int
    let local: UUID

    func url(in root: URL) -> URL {
        root.appending(path: "uploads").appending(path: local.uuidString)
            .appendingPathExtension((name as NSString).pathExtension)
    }

    static func stage(_ source: URL, in root: URL, name: String? = nil) throws -> Self {
        let files = FileManager.default
        let handle = try FileHandle(forReadingFrom: source)
        defer { try? handle.close() }
        let size = try handle.seekToEnd()
        guard size > 0, size <= limit else { throw ChatFailure(message: "Choose a nonempty file up to 100 MB.") }
        try handle.seek(toOffset: 0)
        let folder = root.appending(path: "uploads")
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        let local = UUID()
        let temp = folder.appending(path: local.uuidString)
        defer { try? files.removeItem(at: temp) }
        try Data().write(to: temp, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        let output = try FileHandle(forWritingTo: temp)
        var digest = SHA256()
        var count = 0
        do {
            defer { try? output.close() }
            while let data = try handle.read(upToCount: 512 * 1024), !data.isEmpty {
                count += data.count
                guard count <= limit else { throw GleamError.invalid }
                digest.update(data: data)
                try output.write(contentsOf: data)
            }
            try output.synchronize()
        }
        guard count == size else { throw GleamError.invalid }
        let original = (name ?? source.lastPathComponent) as NSString
        let suffix = original.pathExtension.lowercased()
        let ext = suffix.range(of: "^[a-z0-9]{1,12}$", options: .regularExpression) != nil ? suffix : "bin"
        let stem = original.deletingPathExtension.replacingOccurrences(of: "[^A-Za-z0-9_-]+", with: "-", options: .regularExpression)
        let result = Self(id: digest.finalize().map { String(format:"%02x", $0) }.joined(),
                          name: (stem.isEmpty ? "File" : String(stem.prefix(80))) + "." + ext,
                          size: count, local: local)
        try files.moveItem(at: temp, to: result.url(in: root))
        return result
    }

    var manifest: UploadRequest { UploadRequest(id: id, name: name, size: size) }
}

struct UploadRequest: Encodable, Sendable {
    let id, name: String
    let size: Int
    var index: Int?
    var data: Data?
    var finish: Bool?
}

extension GleamServer {
    @concurrent
    func upload(_ files: [PromptFile], root: URL, progress: @MainActor @Sendable (Double) -> Void) async throws {
        let total = files.reduce(0) { $0 + $1.size }
        var sent = 0
        for file in files {
            let request = file.manifest
            let status = try await chat(ChatQuery(thread: "directory", action: "upload", upload: request))
            if status.uploaded == true {
                sent += file.size
                continue
            }
            guard let received = status.received else { throw ChatFailure(message: "Update the Gleam relay to send attachments.") }
            let existing = Set(received)
            let input = try FileHandle(forReadingFrom: file.url(in: root))
            defer { try? input.close() }
            // Keep a bounded window of encrypted requests in flight, including for large movies.
            try await withThrowingTaskGroup(of: Int.self) { group in
                var active = 0
                for index in 0...((file.size - 1) / PromptFile.chunk) {
                    try Task.checkCancellation()
                    let offset = index * PromptFile.chunk
                    let count = min(PromptFile.chunk, file.size - offset)
                    if existing.contains(index) { sent += count; continue }
                    if active == 4, let done = try await group.next() {
                        active -= 1
                        sent += done
                        await progress(Double(sent) / Double(total))
                    }
                    try input.seek(toOffset: UInt64(offset))
                    guard let bytes = try input.read(upToCount: count), bytes.count == count else { throw GleamError.invalid }
                    active += 1
                    group.addTask {
                        var part = request
                        part.index = index
                        part.data = bytes
                        let ack = try await chat(ChatQuery(thread: "directory", action: "upload", upload: part))
                        guard ack.uploaded != nil else { throw GleamError.invalid }
                        return count
                    }
                }
                for try await done in group { sent += done }
            }
            var finish = request
            finish.finish = true
            let reply = try await chat(ChatQuery(thread: "directory", action: "upload", upload: finish))
            guard reply.uploaded == true else { throw GleamError.invalid }
            await progress(Double(sent) / Double(total))
        }
    }
}
