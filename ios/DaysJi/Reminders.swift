import UserNotifications

struct Reminder: Decodable {
    let id: String
    let at: Double
}

actor Reminders {
    private let center = UNUserNotificationCenter.current()
    private var revision = 0

    func replace(_ items: [Reminder], request: Bool) async throws -> Bool {
        revision += 1
        let current = revision
        if request { _ = try await center.requestAuthorization(options: [.alert, .sound]) }
        let settings = await center.notificationSettings()
        let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
        guard current == revision else { return allowed }
        center.removeAllPendingNotificationRequests()
        guard allowed else { return false }
        for item in items.prefix(48) {
            let date = Date(timeIntervalSince1970: item.at / 1000)
            guard date > Date(), revision == current else { continue }
            let content = UNMutableNotificationContent()
            content.title = "大世记"
            content.body = "今天有一件事待查看"
            content.sound = .default
            let parts = Calendar.current.dateComponents([.year,.month,.day,.hour,.minute,.second], from: date)
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            try await center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: trigger))
        }
        return true
    }
}
