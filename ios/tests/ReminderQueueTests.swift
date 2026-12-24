import Foundation

// Run on macOS with swiftc together with DaysJi/Reminders.swift.
@main
struct ReminderQueueTests {
    static func main() throws {
        let active = (1...48).map { Reminder(id: "active-\($0)", at: Double($0 * 1000)) }
        let expired = Reminder(id: "expired", at: 1000)
        let plan = Reminder(id: "plan", at: 50_000)
        let review = Reminder(id: "review", at: 3_000)
        let queue = ReminderQueue(items: active, waiting: [expired, plan, review])

        let persisted = try JSONDecoder().decode(ReminderQueue.self, from: JSONEncoder().encode(queue))
        let first = Date(timeIntervalSince1970: 1)
        let stillPending = persisted.refill(after: first, keeping: [active[0].id])
        precondition(stillPending.items == active && stillPending.waiting == [plan, review])

        let afterDelivery = persisted.refill(after: first, keeping: [])
        precondition(afterDelivery.items == Array(active.dropFirst()) + [plan])
        precondition(afterDelivery.waiting == [review])

        let afterMissedRefresh = afterDelivery.refill(after: Date(timeIntervalSince1970: 3), keeping: [])
        precondition(afterMissedRefresh.items == Array(active.dropFirst(3)) + [plan])
        precondition(afterMissedRefresh.waiting.isEmpty)

        let iso = ISO8601DateFormatter()
        func date(_ value: String) -> Date { iso.date(from: value)! }
        func millis(_ value: String) -> Double { date(value).timeIntervalSince1970 * 1000 }
        let tokyo = TimeZone(identifier: "Asia/Tokyo")!
        let taipei = TimeZone(identifier: "Asia/Taipei")!
        let floating = Reminder(id: "local", at: millis("2026-06-02T00:00:00Z"), localAt: millis("2026-06-02T09:00:00Z"))
        let snooze = Reminder(id: "snooze", at: millis("2026-06-02T00:15:00Z"))
        let account = Reminder(id: "account", at: millis("2026-06-02T00:45:00Z"))
        let localQueue = ReminderQueue(items: [snooze, account], waiting: [floating])
        let restored = try JSONDecoder().decode(ReminderQueue.self, from: JSONEncoder().encode(localQueue))
        precondition(restored == localQueue && floating.validTime)
        precondition(!Reminder(id: "invalid", at: snooze.at, localAt: 123).validTime)
        precondition(floating.triggerComponents.hour == 9)
        precondition(floating.triggerComponents.timeZone == nil && floating.triggerComponents.calendar == nil)
        precondition(snooze.triggerComponents.timeZone == TimeZone(secondsFromGMT: 0))
        precondition(floating.date(in: tokyo) == date("2026-06-02T00:00:00Z"))
        precondition(floating.date(in: taipei) == date("2026-06-02T01:00:00Z"))
        precondition(snooze.date(in: tokyo) == snooze.date(in: taipei))

        let afterOldTime = date("2026-06-02T00:30:00Z")
        precondition(restored.refill(after: afterOldTime, keeping: [], in: tokyo).items == [account])
        precondition(restored.refill(after: afterOldTime, keeping: [], in: taipei).items == [account, floating])
    }
}
