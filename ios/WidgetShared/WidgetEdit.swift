import Foundation

struct WidgetEdit: Codable, Identifiable, Sendable {
    var id = UUID()
    var time = Date()
    let key: String
    let kind: String
    let value: Int
}
