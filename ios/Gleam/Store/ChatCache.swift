import CryptoKit
import Foundation
import SQLite3

// Chat history is replaceable and protected while the device is locked. Keep
// its reads and writes off the main actor and out of the durable outbox WAL.
final class ChatCache: @unchecked Sendable {
    struct Page: Codable, Sendable {
        let lines: [ChatLine]
        let cursor: String?
    }

    private static let queue = DispatchQueue(label: "tech.nakazawa.gleam.chats", qos: .utility)
    private let folder: URL
    private var connection: SQLite?

    init(root: URL) {
        folder = root.appending(path: "chats", directoryHint: .isDirectory)
    }

    private func database() throws -> SQLite {
        dispatchPrecondition(condition: .onQueue(Self.queue))
        if let connection { return connection }
        var path = folder
        let files = FileManager.default
        try files.createDirectory(at: path, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try path.setResourceValues(values)
        #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: folder.path)
        #endif
        let db = try SQLite(folder.appending(path: "history.sqlite"), cache: true)
        try db.initialize {
            try db.execute("CREATE TABLE pages (thread TEXT PRIMARY KEY, cursor TEXT)")
            try db.execute("""
                CREATE TABLE messages (
                    thread TEXT NOT NULL REFERENCES pages(thread) ON DELETE CASCADE,
                    position INTEGER NOT NULL, data BLOB NOT NULL,
                    PRIMARY KEY(thread, position)
                ) WITHOUT ROWID
                """)
        }
        connection = db
        return db
    }

    func load(_ thread: String) async -> Page? {
        await withCheckedContinuation { continuation in
            Self.queue.async {
                do {
                    let db = try self.database()
                    var found = false
                    var cursor: String?
                    var lines = [ChatLine]()
                    try db.execute("""
                        SELECT cursor, data FROM pages LEFT JOIN messages USING(thread)
                        WHERE thread=? ORDER BY position
                        """, [.text(thread)]) { statement in
                        if !found, let text = sqlite3_column_text(statement, 0) { cursor = String(cString: text) }
                        found = true
                        if sqlite3_column_type(statement, 1) != SQLITE_NULL {
                            lines.append(try SQLite.decode(ChatLine.self, statement, 1))
                        }
                    }
                    if found {
                        continuation.resume(returning: Page(lines: lines, cursor: cursor))
                        return
                    }
                    // Older clients used a hash for the filename. Migrate on
                    // first open so startup never scans other conversations.
                    let name = SHA256.hash(data: Data(thread.utf8)).map { String(format: "%02x", $0) }.joined()
                    let bytes = try Data(contentsOf: self.folder.appending(path: name))
                    let decoder = JSONDecoder()
                    let page = try (try? decoder.decode(Page.self, from: bytes))
                        ?? Page(lines: decoder.decode([ChatLine].self, from: bytes), cursor: nil)
                    try? self.write(page, thread: thread)
                    continuation.resume(returning: page)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    func save(_ lines: [ChatLine], cursor: String?, thread: String) {
        let page = Page(lines: lines, cursor: cursor)
        Self.queue.async { try? self.write(page, thread: thread) }
    }

    private func write(_ page: Page, thread: String) throws {
        let encoder = PropertyListEncoder()
        var bytes = 0
        var records = [Data]()
        for line in page.lines {
            let record = try encoder.encode(line)
            bytes += record.count
            guard bytes <= 8 * 1024 * 1024 else { return }
            records.append(record)
        }
        let db = try database()
        try db.transaction {
            try db.execute("""
                INSERT INTO pages (thread,cursor) VALUES (?,?)
                ON CONFLICT(thread) DO UPDATE SET cursor=excluded.cursor WHERE cursor IS NOT excluded.cursor
                """, [.text(thread), page.cursor.map(SQLite.Value.text) ?? .null])
            try db.execute("DELETE FROM messages WHERE thread=? AND position>=?", [.text(thread), .integer(records.count)])
            for (index, record) in records.enumerated() {
                try db.execute("""
                    INSERT INTO messages (thread,position,data) VALUES (?,?,?)
                    ON CONFLICT(thread,position) DO UPDATE SET data=excluded.data WHERE data != excluded.data
                    """, [.text(thread), .integer(index), .blob(record)])
            }
        }
    }
}
