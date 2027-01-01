import Foundation
import SQLite3

// One database per server and agent. Keep directory rows separate from preferences
// and sent history separate from edits to the current draft.
@MainActor
final class GleamDatabase {
    private let db: SQLite
    private(set) var library = GleamLibrary()
    private let encoder = PropertyListEncoder()

    init(root: URL) throws {
        db = try SQLite(root.appending(path: "gleam.sqlite"))
        try db.initialize {
            try db.execute("CREATE TABLE library (id INTEGER PRIMARY KEY CHECK(id=1), data BLOB NOT NULL)")
            for table in ["projects", "conversations"] {
                try db.execute("CREATE TABLE \(table) (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data BLOB NOT NULL)")
            }
            try db.execute("CREATE TABLE drafts (id TEXT PRIMARY KEY, data BLOB NOT NULL)")
            try db.execute("""
                CREATE TABLE receipts (
                    draft TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL, data BLOB NOT NULL,
                    PRIMARY KEY (draft, position)
                ) WITHOUT ROWID
                """)
            try migrate(root)
        }
        try db.execute("SELECT data FROM library WHERE id=1") {
            library = try SQLite.decode(GleamLibrary.self, $0)
        }
        if library.conversations != nil {
            library.conversations = try list("conversations", Conversation.self)
        }
        if library.projects != nil {
            library.projects = try list("projects", ChatProject.self)
        }
    }

    // The schema and import commit together. Never re-import deleted drafts.
    private func migrate(_ root: URL) throws {
        let files = FileManager.default
        let decoder = JSONDecoder()
        let file = root.appending(path: "library.json")
        if files.fileExists(atPath: file.path) {
            // Import only apps. Other cached documents must never block recovery of chat drafts.
            guard var data = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any] else {
                throw GleamError.invalid
            }
            func isApp(_ item: [String: Any]) -> Bool {
                guard let kind = item["kind"] as? String else { return false }
                return GleamApp.Kind(rawValue: kind) != nil
            }
            for key in ["items", "archived"] {
                if let items = data[key] as? [[String: Any]] { data[key] = items.filter(isApp) }
            }
            if let items = data["installed"] as? [String: [String: Any]] {
                data["installed"] = items.filter { isApp($0.value) }
            }
            try write(decoder.decode(GleamLibrary.self, from: JSONSerialization.data(withJSONObject: data)))
        }
        let folder = root.appending(path: "feedback")
        guard files.fileExists(atPath: folder.path) else { return }
        for item in try files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: .skipsHiddenFiles) {
            let url = item.appending(path: "direct.json")
            if files.fileExists(atPath: url.path) {
                let draft = try decoder.decode(ChatDraft.self, from: Data(contentsOf: url))
                guard draft.item.valid else { throw GleamError.invalid }
                try write(draft)
            }
        }
    }

    private func list<T: Decodable>(_ table: String, _ type: T.Type) throws -> [T] {
        var rows = [T]()
        try db.execute("SELECT data FROM \(table) ORDER BY position") {
            rows.append(try SQLite.decode(type, $0))
        }
        return rows
    }

    func chatDrafts() throws -> [String: ChatDraft] {
        var drafts = [String: ChatDraft]()
        try db.execute("SELECT data FROM drafts") {
            let draft = try SQLite.decode(ChatDraft.self, $0)
            drafts[draft.id] = draft
        }
        try db.execute("SELECT draft, data FROM receipts ORDER BY draft, position") {
            let id = String(cString: sqlite3_column_text($0, 0))
            drafts[id]?.history?.append(try SQLite.decode(ChatDraft.Sent.self, $0, 1))
        }
        return drafts
    }

    private func replace<T: Identifiable & Encodable & Equatable>(
        _ table: String, _ old: [T], _ rows: [T]
    ) throws where T.ID == String {
        guard old != rows else { return }
        let ids = Set(rows.map(\.id))
        for row in old where !ids.contains(row.id) {
            try db.execute("DELETE FROM \(table) WHERE id=?", [.text(row.id)])
        }
        for (index, row) in rows.enumerated() where index >= old.count || old[index] != row {
            try db.execute("""
                INSERT INTO \(table) (id,position,data) VALUES (?,?,?)
                ON CONFLICT(id) DO UPDATE SET position=excluded.position, data=excluded.data
                """, [.text(row.id), .integer(index), .blob(try encoder.encode(row))])
        }
    }

    private func write(_ next: GleamLibrary) throws {
        try replace("conversations", library.conversations ?? [], next.conversations ?? [])
        try replace("projects", library.projects ?? [], next.projects ?? [])
        var metadata = next
        // nil means no snapshot yet, [] means the relay returned an empty list.
        if metadata.conversations != nil { metadata.conversations = [] }
        if metadata.projects != nil { metadata.projects = [] }
        try db.execute("""
            INSERT INTO library (id,data) VALUES (1,?)
            ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data != excluded.data
            """, [.blob(try encoder.encode(metadata))])
    }

    private func write(_ draft: ChatDraft) throws {
        var record = draft
        if record.history != nil { record.history = [] }
        try db.execute("""
            INSERT INTO drafts (id,data) VALUES (?,?)
            ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE data != excluded.data
            """, [.text(draft.id), .blob(try encoder.encode(record))])
        let entries = draft.history ?? []
        try db.execute("DELETE FROM receipts WHERE draft=? AND position>=?", [.text(draft.id), .integer(entries.count)])
        for (index, entry) in entries.enumerated() {
            try db.execute("""
                INSERT INTO receipts (draft,position,data) VALUES (?,?,?)
                ON CONFLICT(draft,position) DO UPDATE SET data=excluded.data WHERE data != excluded.data
                """, [.text(draft.id), .integer(index), .blob(try encoder.encode(entry))])
        }
    }

    func commit(library next: GleamLibrary?, drafts: [ChatDraft], deleting id: String?) throws {
        try db.transaction {
            if let next { try write(next) }
            for draft in drafts { try write(draft) }
            if let id { try db.execute("DELETE FROM drafts WHERE id=?", [.text(id)]) }
        }
        if let next { library = next }
    }
}
