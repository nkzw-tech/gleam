import BackgroundTasks
import SwiftUI
import UserNotifications

final class CompletionBanners: NSObject, UNUserNotificationCenterDelegate {
    static let shared = CompletionBanners()

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.identifier.hasPrefix("gleam.finished.") ? [.banner, .sound] : []
    }
}

@MainActor enum InboxAlerts {
    static func finished(_ chat: Conversation) {
        guard enabled else { return }
        let content = UNMutableNotificationContent()
        content.title = chat.title
        content.body = "Your agent finished working."
        content.sound = .default
        UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: "gleam.finished." + chat.id, content: content, trigger: nil),
            withCompletionHandler: nil)
    }

    static let identifier = "tech.nakazawa.gleam.inbox"
    static let preference = "inboxAlerts"
    static var enabled: Bool { UserDefaults.standard.bool(forKey: preference) }

    static func schedule() {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        guard enabled || UserDefaults.standard.bool(forKey: "gleam.widgetFeeds") ||
              UserDefaults.standard.bool(forKey: "gleam.chatWidgets") ||
              UserDefaults.standard.bool(forKey: "gleam.activityPlaced") else { return }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    static func notify(_ items: [GleamApp]) async {
        guard enabled, let first = items.first else { return }
        guard UIApplication.shared.applicationState == .background else { return }
        let content = UNMutableNotificationContent()
        content.title = items.count == 1 ? first.title : "\(items.count) app updates"
        content.body = items.count == 1 ? first.subtitle : "Open Apps in Gleam."
        content.sound = .default
        try? await UNUserNotificationCenter.current().add(
            UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        )
    }
}

struct NotificationSetting: View {
    @Environment(GleamStore.self) private var store
    @AppStorage(InboxAlerts.preference) private var enabled = false
    @State private var denied = false
    var body: some View {
        Toggle(isOn: Binding(get: { enabled }, set: { value in
            Task {
                let center = UNUserNotificationCenter.current()
                if value {
                    enabled = (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) == true
                    denied = !enabled
                } else {
                    enabled = false
                    store.clearWatches()
                    center.removeDeliveredNotifications(withIdentifiers: [InboxAlerts.identifier])
                    try? await center.setBadgeCount(0)
                }
                InboxAlerts.schedule()
            }
        })) {
            SettingsLabel("Notifications", "bell.fill", .red)
        }
        .accessibilityHint("Notifications for publications and chats")
        if denied, let url = URL(string: UIApplication.openSettingsURLString) {
            Link("Allow notifications in Settings", destination: url)
        }
    }
}
