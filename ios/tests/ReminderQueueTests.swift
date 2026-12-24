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
    }
}
