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
    // Keep only the scheduling hint available while ordinary storage is locked.
    let hasAccount: Bool?

    init(items: [Reminder], waiting: [Reminder], hasAccount: Bool? = nil) {
        self.items = items
        self.waiting = waiting
        self.hasAccount = hasAccount
    }

    func refill(after now: Date, keeping pending: Set<String>, in zone: TimeZone = .autoupdatingCurrent) -> ReminderQueue {
        let active = items.filter { $0.date(in: zone) > now || pending.contains($0.id) }
        let eligible = waiting.filter { $0.date(in: zone) > now }
        let slots = Self.limit - active.count
        return ReminderQueue(items: active + eligible.prefix(slots), waiting: Array(eligible.dropFirst(slots)),
                             hasAccount: hasAccount)
    }

    func refreshDate(after now: Date, in zone: TimeZone = .autoupdatingCurrent) -> Date? {
        guard !waiting.isEmpty || (hasAccount == true && !items.isEmpty) else { return nil }
        let retry = now.addingTimeInterval(15 * 60)
        guard !waiting.isEmpty,
              let first = items.map({ $0.date(in: zone) }).min(), first > now else { return retry }
        return hasAccount == true ? min(first, retry) : first
    }

    func removing(_ invalidation: ReminderInvalidation, hasAccount: Bool?) -> ReminderQueue {
        ReminderQueue(items: items.filter { !invalidation.includes($0.id) },
                      waiting: waiting.filter { !invalidation.includes($0.id) },
                      hasAccount: hasAccount)
    }
}

struct ReminderPreferences: Decodable, Equatable {
    let deviceIds: [String]?
    let due: Bool?
    let memory: Bool?
    let month: Bool?
    let year: Bool?
    let delivery: String?
    let timeZone: String?

    func invalidation(comparedTo local: Self?) -> ReminderInvalidation {
        if (delivery ?? "09:00") != (local?.delivery ?? "09:00") || timeZone != local?.timeZone {
            return .all
        }

        var result: ReminderInvalidation = []
        if due == false { result.insert(.plans) }
        if (memory == false && local?.memory != false) ||
            (month == false && local?.month != false) ||
            (year == false && local?.year != false) ||
            (memory == false && month == false && year == false) {
            // Review identifiers combine all review types for a given day.
            result.insert(.reviews)
        }
        return result
    }
}

struct ReminderInvalidation: OptionSet {
    let rawValue: Int
    static let plans = Self(rawValue: 1)
    static let reviews = Self(rawValue: 2)
    static let all = Self(rawValue: 4)

    func includes(_ id: String) -> Bool {
        contains(.all) || (contains(.plans) && id.hasPrefix("p")) ||
            (contains(.reviews) && id.hasPrefix("r"))
    }
}

struct ReminderSync: Decodable {
    private struct Row: Decodable {
        let kind: String
        let id: String
        let deleted: Bool
        let version: Int
        let preferences: ReminderPreferences?

        enum CodingKeys: String, CodingKey { case kind, id, deleted, version, value }

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            kind = try fields.decode(String.self, forKey: .kind)
            id = try fields.decode(String.self, forKey: .id)
            deleted = try fields.decode(Bool.self, forKey: .deleted)
            version = try fields.decode(Int.self, forKey: .version)
            preferences = kind == "preferences" && id == "main" && !deleted
                ? try fields.decode(ReminderPreferences.self, forKey: .value) : nil
        }
    }

    private let items: [Row]

    func invalidation(for deviceID: String, comparedTo local: ReminderPreferences?,
                      knownVersion: Int?) -> ReminderInvalidation {
        guard let row = items.first(where: { $0.preferences != nil }), let remote = row.preferences else { return [] }
        if let deviceIds = remote.deviceIds, !deviceIds.contains(deviceID) { return .all }
        if let knownVersion, row.version <= knownVersion { return [] }
        return remote.invalidation(comparedTo: local)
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
    private let store = LocalStore.shared
    private var replacement: Task<Bool, Error>?
    private var generation = 0

    private struct Ordinary: Decodable, Equatable {
        struct Session: Decodable, Equatable {
            let token: String
            let deviceId: String
        }
        struct Meta: Decodable {
            struct Version: Decodable { let version: Int }
            let versions: [String: Version]?
        }
        let session: Session?
        let pref: ReminderPreferences?
        let meta: Meta?
        var preferenceVersion: Int? { meta?.versions?["preferences/main"]?.version }

        static func == (left: Self, right: Self) -> Bool {
            left.session == right.session && left.pref == right.pref &&
                left.preferenceVersion == right.preferenceVersion
        }
    }

    @MainActor
    static func registerBackgroundRefresh() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshIdentifier, using: .main) { task in
            let work = Task {
                do {
                    _ = try await shared.backgroundRefresh()
                    task.setTaskCompleted(success: !Task.isCancelled)
                } catch {
                    task.setTaskCompleted(success: false)
                }
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    func replace(_ items: [Reminder], waiting: [Reminder] = [], request: Bool, keepDelivered: Set<String> = []) async throws -> Bool {
        let all = items + waiting
        guard keepDelivered.allSatisfy(Reminder.validID), items.count <= ReminderQueue.limit, Set(all.map(\.id)).count == all.count, all.allSatisfy({
            Reminder.validID($0.id) && $0.validTime
        }) else { throw DeviceError.invalid }
        generation += 1
        return try await enqueue(ReminderQueue(items: items, waiting: waiting), request: request, keepDelivered: keepDelivered)
    }

    func refill() async throws -> Bool {
        try await enqueue(nil, request: false)
    }

    private func ordinary() async throws -> Ordinary? {
        guard let text = try await store.load() else { return nil }
        return try JSONDecoder().decode(Ordinary.self, from: Data(text.utf8))
    }

    private func savedQueue() throws -> ReminderQueue? {
        guard let data = UserDefaults.standard.data(forKey: Self.storageKey) else { return nil }
        return try JSONDecoder().decode(ReminderQueue.self, from: data)
    }

    private func notificationsAllowed() async -> Bool {
        let settings = await center.notificationSettings()
        return [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus)
    }

    private func backgroundRefresh() async throws -> Bool {
        let version = generation
        _ = try? await replacement?.value
        try Task.checkCancellation()
        guard version == generation, let queue = try savedQueue() else { return false }
        let allowed = await notificationsAllowed()
        try Task.checkCancellation()
        guard version == generation else { return false }
        guard allowed else { return try await enqueue(nil, request: false) }
        // Re-register before the request so an expired execution still has a successor.
        scheduleBackgroundRefresh(queue)
        var invalidation: ReminderInvalidation = []
        if !queue.items.isEmpty || !queue.waiting.isEmpty,
           let state = try? await ordinary(), let session = state.session,
           !session.token.isEmpty, !session.deviceId.isEmpty {
            do {
                if let data = try await Cloud.reminderSync(token: session.token) {
                    invalidation = try JSONDecoder().decode(ReminderSync.self, from: data)
                        .invalidation(for: session.deviceId, comparedTo: state.pref, knownVersion: state.preferenceVersion)
                } else {
                    invalidation = .all
                }
                // Sign-out and preference updates can be saved before the bridge replaces the queue.
                if try await ordinary() != state { invalidation = [] }
            } catch {
                invalidation = []
            }
        }
        try Task.checkCancellation()
        guard version == generation else { return false }
        return try await enqueue(nil, request: false, invalidation: invalidation)
    }

    private func enqueue(_ snapshot: ReminderQueue?, request: Bool, keepDelivered: Set<String> = [],
                         invalidation: ReminderInvalidation = []) async throws -> Bool {
        let previous = replacement
        let next = Task {
            _ = try? await previous?.value
            try Task.checkCancellation()
            guard let base = try snapshot ?? savedQueue() else { return false }
            var hasAccount = base.hasAccount ?? (try? savedQueue())?.hasAccount
            do { hasAccount = try await ordinary()?.session != nil }
            catch { /* Ordinary storage can be unavailable while locked. */ }
            try Task.checkCancellation()
            let queue = base.removing(invalidation, hasAccount: hasAccount)
            if snapshot != nil || (invalidation.isEmpty && queue != base) { try remember(queue) }
            return try await apply(queue, request: request, replacing: snapshot != nil, keepDelivered: keepDelivered, invalidation: invalidation)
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

    private func apply(_ queue: ReminderQueue, request: Bool, replacing: Bool, keepDelivered: Set<String>,
                       invalidation: ReminderInvalidation) async throws -> Bool {
        if request { _ = try await center.requestAuthorization(options: [.alert, .sound]) }
        let allowed = await notificationsAllowed()
        let pending = await center.pendingNotificationRequests()
        let delivered = (replacing || !allowed || !invalidation.isEmpty) ? await center.deliveredNotifications() : []
        try Task.checkCancellation()
        // Commit cloud invalidation only once the notification removals can follow synchronously.
        if !invalidation.isEmpty { try remember(queue) }
        var refreshQueue = queue
        defer { scheduleBackgroundRefresh(allowed ? refreshQueue : nil) }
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
        center.removeDeliveredNotifications(withIdentifiers: delivered.compactMap {
            let id = $0.request.identifier
            return !allowed || invalidation.includes(id) ||
                (replacing && !keepDelivered.contains(id) && !isCurrent($0.request, in: components)) ? id : nil
        })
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
        guard let earliest = queue?.refreshDate(after: Date()) else {
            scheduler.cancel(taskRequestWithIdentifier: Self.refreshIdentifier)
            return
        }
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshIdentifier)
        request.earliestBeginDate = earliest
        _ = try? scheduler.submit(request)
    }
}
#endif
