import UserNotifications

struct Reminder: Decodable {
    let id: String
    let at: Double

    static func validID(_ id: String) -> Bool {
        (1...80).contains(id.utf8.count) && id.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
        }
    }

    var date: Date { Date(timeIntervalSince1970: (at / 1000).rounded(.up)) }
}

actor Reminders {
    private let center = UNUserNotificationCenter.current()
    private var replacement: Task<Bool, Error>?

    func replace(_ items: [Reminder], request: Bool) async throws -> Bool {
        let now = Date().timeIntervalSince1970 * 1000
        guard items.count <= 48, Set(items.map(\.id)).count == items.count, items.allSatisfy({
            Reminder.validID($0.id) && $0.at > now && $0.at <= 9_007_199_254_740_991 &&
                $0.at.rounded(.down) == $0.at
        }) else { throw DeviceError.invalid }
        let previous = replacement
        let next = Task {
            _ = try? await previous?.value
            return try await apply(items, request: request)
        }
        replacement = next
        return try await next.value
    }

    private func apply(_ items: [Reminder], request: Bool) async throws -> Bool {
        if request { _ = try await center.requestAuthorization(options: [.alert, .sound]) }
        let settings = await center.notificationSettings()
        let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
        let pending = await center.pendingNotificationRequests()
        let delivered = await center.deliveredNotifications()
        let now = Date()
        let upcoming = allowed ? items.filter { $0.date > now } : []
        let dates = Dictionary(uniqueKeysWithValues: upcoming.map { ($0.id, $0.date) })
        func isCurrent(_ request: UNNotificationRequest) -> Bool {
            guard let date = dates[request.identifier],
                  let trigger = request.trigger as? UNCalendarNotificationTrigger
            else { return false }
            return trigger.dateComponents.date == date
        }
        // Adding a request with the same identifier replaces it atomically.
        center.removePendingNotificationRequests(withIdentifiers: pending.compactMap {
            dates[$0.identifier] == nil ? $0.identifier : nil
        })
        center.removeDeliveredNotifications(withIdentifiers: delivered.compactMap {
            isCurrent($0.request) ? nil : $0.request.identifier
        })
        let unchanged = Set(pending.filter(isCurrent).map(\.identifier))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        for item in upcoming where !unchanged.contains(item.id) && item.date > Date() {
            let content = UNMutableNotificationContent()
            content.title = "大世记"
            content.body = "今天有一件事待查看"
            content.sound = .default
            var parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: item.date)
            parts.calendar = calendar
            parts.timeZone = calendar.timeZone
            let trigger = UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            try await center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: trigger))
        }
        return allowed
    }
}
