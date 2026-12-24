import Foundation

struct Reminder: Codable, Equatable {
    let id: String
    let at: Double
    let localAt: Double?

    init(id: String, at: Double, localAt: Double? = nil) {
        self.id = id
        self.at = at
        self.localAt = localAt
    }

    static func validID(_ id: String) -> Bool {
        (1...80).contains(id.utf8.count) && id.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
        }
    }

    var validTime: Bool {
        let fixed = at > 0 && at <= 9_007_199_254_740_991 && at.rounded(.down) == at
        guard let localAt else { return fixed }
        return fixed && (0...253_402_300_740_000).contains(localAt) && localAt.truncatingRemainder(dividingBy: 60_000) == 0
    }

    var triggerComponents: DateComponents {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let timestamp = Date(timeIntervalSince1970: ((localAt ?? at) / 1000).rounded(.up))
        var parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: timestamp)
        // The notification daemon resolves floating components in the device's current time zone.
        if localAt == nil {
            parts.calendar = calendar
            parts.timeZone = calendar.timeZone
        }
        return parts
    }

    func date(in zone: TimeZone) -> Date {
        let fixed = Date(timeIntervalSince1970: (at / 1000).rounded(.up))
        guard localAt != nil else { return fixed }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: triggerComponents) ?? fixed
    }
}

struct ReminderQueue: Codable, Equatable {
    static let limit = 48
    let items: [Reminder]
    let waiting: [Reminder]

    func refill(after now: Date, keeping pending: Set<String>, in zone: TimeZone = .autoupdatingCurrent) -> ReminderQueue {
        let active = items.filter { $0.date(in: zone) > now || pending.contains($0.id) }
        let eligible = waiting.filter { $0.date(in: zone) > now }
        let slots = Self.limit - active.count
        return ReminderQueue(items: active + eligible.prefix(slots), waiting: Array(eligible.dropFirst(slots)))
    }
}

#if os(iOS)
import BackgroundTasks
import UserNotifications

actor Reminders {
    static let shared = Reminders()
    private static let refreshIdentifier = "cn.daysji.reminders.refill"
    private static let storageKey = "reminderQueue"

    private let center = UNUserNotificationCenter.current()
    private var replacement: Task<Bool, Error>?

    @MainActor
    static func registerBackgroundRefresh() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshIdentifier, using: .main) { task in
            let work = Task {
                do {
                    _ = try await shared.refill()
                    task.setTaskCompleted(success: !Task.isCancelled)
                } catch {
                    task.setTaskCompleted(success: false)
                }
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    func replace(_ items: [Reminder], waiting: [Reminder] = [], request: Bool) async throws -> Bool {
        let all = items + waiting
        guard items.count <= ReminderQueue.limit, Set(all.map(\.id)).count == all.count, all.allSatisfy({
            Reminder.validID($0.id) && $0.validTime
        }) else { throw DeviceError.invalid }
        return try await enqueue(ReminderQueue(items: items, waiting: waiting), request: request)
    }

    func refill() async throws -> Bool {
        try await enqueue(nil, request: false)
    }

    private func enqueue(_ snapshot: ReminderQueue?, request: Bool) async throws -> Bool {
        let previous = replacement
        let next = Task {
            _ = try? await previous?.value
            try Task.checkCancellation()
            if let snapshot {
                try remember(snapshot)
                return try await apply(snapshot, request: request, replacing: true)
            }
            guard let data = UserDefaults.standard.data(forKey: Self.storageKey) else { return false }
            let queue = try JSONDecoder().decode(ReminderQueue.self, from: data)
            return try await apply(queue, request: false, replacing: false)
        }
        replacement = next
        return try await withTaskCancellationHandler {
            try await next.value
        } onCancel: {
            next.cancel()
        }
    }

    private func remember(_ queue: ReminderQueue) throws {
        UserDefaults.standard.set(try JSONEncoder().encode(queue), forKey: Self.storageKey)
    }

    private func apply(_ queue: ReminderQueue, request: Bool, replacing: Bool) async throws -> Bool {
        if request { _ = try await center.requestAuthorization(options: [.alert, .sound]) }
        let settings = await center.notificationSettings()
        let allowed = [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
        var refreshQueue = queue
        defer { scheduleBackgroundRefresh(allowed ? refreshQueue : nil) }
        let pending = await center.pendingNotificationRequests()
        let delivered = replacing ? await center.deliveredNotifications() : []
        try Task.checkCancellation()
        let now = Date()
        let zone = TimeZone.autoupdatingCurrent
        func isCurrent(_ request: UNNotificationRequest, in components: [String: DateComponents]) -> Bool {
            guard let expected = components[request.identifier],
                  let trigger = request.trigger as? UNCalendarNotificationTrigger
            else { return false }
            return trigger.dateComponents == expected
        }
        let existing = Dictionary(uniqueKeysWithValues: queue.items.map { ($0.id, $0.triggerComponents) })
        let matching = Set(pending.filter { isCurrent($0, in: existing) }.map(\.identifier))
        let next = queue.refill(after: now, keeping: allowed ? matching : [], in: zone)
        let upcoming = allowed ? next.items : []
        let components = Dictionary(uniqueKeysWithValues: upcoming.map { ($0.id, $0.triggerComponents) })
        // Adding a request with the same identifier replaces it atomically.
        center.removePendingNotificationRequests(withIdentifiers: pending.compactMap {
            components[$0.identifier] == nil ? $0.identifier : nil
        })
        if replacing {
            center.removeDeliveredNotifications(withIdentifiers: delivered.compactMap {
                isCurrent($0.request, in: components) ? nil : $0.request.identifier
            })
        }
        let unchanged = Set(pending.filter { isCurrent($0, in: components) }.map(\.identifier))
        for item in upcoming where !unchanged.contains(item.id) && item.date(in: zone) > Date() {
            try Task.checkCancellation()
            let content = UNMutableNotificationContent()
            content.title = "大世记"
            content.body = "今天有一件事待查看"
            content.sound = .default
            let trigger = UNCalendarNotificationTrigger(dateMatching: item.triggerComponents, repeats: false)
            try await center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: trigger))
        }
        if next != queue { try remember(next) }
        refreshQueue = next
        return allowed
    }

    private func scheduleBackgroundRefresh(_ queue: ReminderQueue?) {
        let scheduler = BGTaskScheduler.shared
        guard let queue, !queue.waiting.isEmpty else {
            scheduler.cancel(taskRequestWithIdentifier: Self.refreshIdentifier)
            return
        }
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshIdentifier)
        // The system chooses whether and when to run after a slot is expected to open.
        let now = Date()
        let zone = TimeZone.autoupdatingCurrent
        let first = queue.items.map { $0.date(in: zone) }.min() ?? now
        request.earliestBeginDate = first > now ? first : now.addingTimeInterval(15 * 60)
        _ = try? scheduler.submit(request)
    }
}
#endif
