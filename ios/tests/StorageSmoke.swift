import CryptoKit
import Foundation

@MainActor
func checkStorage(_ root: URL) async throws {
    let disk = GleamDownloads(root: root)
    let chat = Conversation(id: "winter", title: "Winter", project: "Trips", updated: 12)
    let project = ChatProject(id: "trips", name: "Trips", artwork: Data([0, 1, 2]))
    var library = GleamLibrary()
    library.conversations = [chat]
    library.projects = [project]
    library.tabOrder = ["apps", "chats"]
    let directory = root.appending(path: "library.json")
    let app = GleamApp(id: "snow", title: "Snow", subtitle: "", kind: .web, revision: "v1",
                       icon: "snowflake", updatedAt: 12, pinned: nil, cover: nil)
    library.items = [app]
    var data = try JSONSerialization.jsonObject(with: JSONEncoder().encode(library)) as! [String: Any]
    let ignored = ["kind": "document", "id": "doc"]
    data["items"] = (data["items"] as! [[String: Any]]) + [ignored]
    data["archived"] = [ignored]
    data["installed"] = ["doc": ignored]
    try disk.save(JSONSerialization.data(withJSONObject: data), to: directory)
    try disk.save(Data("unrelated".utf8), to: root.appending(path: "feedback/doc/notes.json"))

    let item = chat.draft
    let file = root.appending(path: "feedback/" + item.id + "/direct.json")
    let body = Data(#"{"note":"Propose a route"}"#.utf8)
    var draft = ChatDraft(item: item, body: body)
    draft.history = [.init(id: "previous", body: body, date: Date(), state: .started)]
    draft.queued = body
    draft.envelope = Data([0, 1, 254, 255])
    draft.submission = UUID()
    draft.promptBase = "draft-1"
    draft.promptConflict = "Local edit"

    // A failed import must not commit the schema version or a partial directory.
    try disk.save(Data("incomplete".utf8), to: file)
    do {
        _ = try GleamDatabase(root: root)
        fatalError("Accepted a damaged pending submission")
    } catch is DecodingError {}
    try disk.save(JSONEncoder().encode(draft), to: file)
    let db = try GleamDatabase(root: root)
    precondition(db.library.projects == [project] && db.library.conversations == [chat])
    precondition(db.library.tabs == ["apps", "chats"])
    precondition(db.library.items == [app] && db.library.archived == [] && db.library.installed.isEmpty)
    let pending = try db.chatDrafts()[draft.id]!
    precondition(pending.envelope == draft.envelope && pending.queued == body && pending.submission == draft.submission)
    precondition(pending.promptBase == "draft-1" && pending.promptConflict == "Local edit")
    precondition(pending.entries.first?.state == .started)

    let inspector = try SQLite(root.appending(path: "gleam.sqlite"))
    try inspector.execute("""
        CREATE TRIGGER fail_draft BEFORE UPDATE ON drafts
        BEGIN SELECT RAISE(ABORT, 'Interrupted write'); END
        """)
    var changed = library
    changed.conversations = []
    changed.projects = nil
    changed.tabOrder = nil
    var delivered = draft
    delivered.queued = nil
    delivered.history = []
    do {
        try db.commit(library: changed, drafts: [delivered], deleting: nil)
        fatalError("Expected an interrupted transaction")
    } catch is SQLite.Failure {}
    let recovered = try GleamDatabase(root: root)
    let restored = try recovered.chatDrafts()
    precondition(recovered.library.tabOrder == library.tabOrder && recovered.library.conversations == [chat])
    precondition(restored[draft.id]?.submission == draft.submission && restored[draft.id]?.queued == body)
    try inspector.execute("DROP TRIGGER fail_draft")
    try db.commit(library: changed, drafts: [], deleting: draft.id)
    let reopened = try GleamDatabase(root: root)
    let remaining = try reopened.chatDrafts()
    precondition(remaining.isEmpty && reopened.library.conversations == [] && reopened.library.projects == nil)
    precondition(reopened.library.tabOrder == nil)

    // Changing a title must not rewrite every project or another conversation.
    var updated = library
    updated.conversations = [chat, .withoutProject]
    try reopened.commit(library: updated, drafts: [], deleting: nil)
    try inspector.execute("""
        CREATE TRIGGER unchanged_chat BEFORE UPDATE ON conversations WHEN OLD.id != 'winter'
        BEGIN SELECT RAISE(ABORT, 'Unrelated chat rewritten'); END
        """)
    updated.conversations?[0].title = "Winter plans"
    try reopened.commit(library: updated, drafts: [], deleting: nil)
    let renamed = try GleamDatabase(root: root)
    precondition(renamed.library.conversations == updated.conversations)
    precondition(renamed.library.projects == updated.projects)
    try inspector.execute("DROP TRIGGER unchanged_chat")

    // Fail while saving the frozen send.
    // Neither the in-memory UI nor a fresh process should see the uncommitted send.
    let previousKey = Pairing.messagingKey
    Pairing.messagingKey = Data(repeating: 7, count: 32)
    defer { Pairing.messagingKey = previousKey }
    let location = root.appending(path: "queue")
    let store = GleamStore(storage: location, observeNetwork: false)
    store.editMessage(item, text: "Keep this draft")
    let fault = try SQLite(store.disk.root.appending(path: "gleam.sqlite"))
    try fault.execute("""
        CREATE TRIGGER fail_queue BEFORE UPDATE ON drafts
        BEGIN SELECT RAISE(ABORT, 'Queue failed'); END
        """)
    precondition(!store.send(item) && store.storageError != nil)
    precondition(store.sending.isEmpty && store.chatDrafts[item.key]?.canSend == true)
    let retry = GleamStore(storage: location, observeNetwork: false)
    precondition(retry.chatDrafts[item.key]?.message == "Keep this draft" && retry.chatDrafts[item.key]?.submission == nil)
    try fault.execute("DROP TRIGGER fail_queue")
    store.remove(store.chatDrafts[item.key]!) // Cancel the pending draft sync before the next fixture.

    // Exercise both previous chat formats, including the first-run cursor.
    let line = try JSONDecoder().decode(ChatLine.self, from: Data(#"{"id":"a","turnId":"1","type":"assistant","text":"雪"}"#.utf8))
    func legacy(_ id: String) -> URL {
        let key = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appending(path: "chats/" + key)
    }
    let cache = ChatCache(root: root)
    try disk.save(JSONEncoder().encode([line]), to: legacy("old"))
    try disk.save(JSONEncoder().encode(ChatCache.Page(lines: [line], cursor: "more")), to: legacy("new"))
    let old = await cache.load("old")
    let new = await cache.load("new")
    precondition(old?.lines == [line] && old?.cursor == nil && new?.cursor == "more")
    var changedLine = line
    changedLine.text = "Updated"
    cache.save([changedLine], cursor: nil, thread: "new")
    let snapshot = await ChatCache(root: root).load("new")
    precondition(snapshot?.lines == [changedLine] && snapshot?.cursor == nil)

    let history = try SQLite(root.appending(path: "chats/history.sqlite"), cache: true)
    try history.execute("""
        CREATE TRIGGER fail_message BEFORE UPDATE ON messages
        BEGIN SELECT RAISE(ABORT, 'Interrupted page'); END
        """)
    cache.save([line], cursor: "stale", thread: "new")
    let previous = await cache.load("new")
    precondition(previous?.lines == [changedLine] && previous?.cursor == nil)
    try history.execute("DROP TRIGGER fail_message")
    cache.save([], cursor: nil, thread: "new")
    let empty = await cache.load("new")
    precondition(empty?.lines == [])
}
