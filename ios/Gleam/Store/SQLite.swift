import Foundation
import SQLite3

// Each connection has one owner (the main actor or the timeline cache queue).
// Statements are reset after use so a cached read never pins the WAL.
final class SQLite {
    enum Value {
        case text(String), integer(Int), blob(Data), null
    }

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private let handle: OpaquePointer
    private var statements = [String: OpaquePointer]()
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    init(_ file: URL, cache: Bool = false) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        var pointer: OpaquePointer?
        var flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
        #if os(iOS)
        flags |= cache ? SQLITE_OPEN_FILEPROTECTION_COMPLETE : SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
        #endif
        let result = sqlite3_open_v2(file.path, &pointer, flags, nil)
        guard result == SQLITE_OK, let pointer else {
            sqlite3_close(pointer)
            throw Failure("Couldn’t open the local database.")
        }
        handle = pointer
        sqlite3_busy_timeout(handle, 500)
        try execute("PRAGMA journal_mode = WAL")
        try execute(cache ? "PRAGMA synchronous = NORMAL" : "PRAGMA synchronous = FULL")
        try execute("PRAGMA foreign_keys = ON")
    }

    deinit {
        for statement in statements.values { sqlite3_finalize(statement) }
        sqlite3_close(handle)
    }

    private var failure: Failure { Failure(String(cString: sqlite3_errmsg(handle))) }

    func transaction<T>(_ changes: () throws -> T) throws -> T {
        try execute("BEGIN IMMEDIATE")
        do {
            let value = try changes()
            try execute("COMMIT")
            return value
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    func initialize(_ create: () throws -> Void) throws {
        try transaction {
            var version = -1
            try execute("PRAGMA user_version") { version = Int(sqlite3_column_int($0, 0)) }
            switch version {
            case 0:
                try create()
                try execute("PRAGMA user_version = 1")
            case 1: break
            default: throw Failure("Update Gleam to open this database.")
            }
        }
    }

    func execute(_ sql: String, _ values: [Value] = [], row: (OpaquePointer) throws -> Void = { _ in }) throws {
        if statements[sql] == nil {
            var statement: OpaquePointer?
            guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK else { throw failure }
            statements[sql] = statement
        }
        guard let statement = statements[sql] else { throw failure }
        defer {
            sqlite3_reset(statement)
            sqlite3_clear_bindings(statement)
        }
        for (offset, value) in values.enumerated() {
            let index = Int32(offset + 1)
            let result: Int32
            switch value {
            case .text(let string):
                result = sqlite3_bind_text(statement, index, string, Int32(string.utf8.count), Self.transient)
            case .integer(let number):
                result = sqlite3_bind_int64(statement, index, Int64(number))
            case .blob(let data):
                result = data.withUnsafeBytes {
                    sqlite3_bind_blob64(statement, index, $0.baseAddress, UInt64($0.count), Self.transient)
                }
            case .null:
                result = sqlite3_bind_null(statement, index)
            }
            guard result == SQLITE_OK else { throw failure }
        }
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: try row(statement)
            case SQLITE_DONE: return
            default: throw failure
            }
        }
    }

    static func decode<T: Decodable>(_ type: T.Type, _ statement: OpaquePointer, _ column: Int32 = 0) throws -> T {
        guard let bytes = sqlite3_column_blob(statement, column) else { throw Failure("Missing local record.") }
        let data = Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, column)))
        return try PropertyListDecoder().decode(type, from: data)
    }
}
