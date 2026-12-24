import Foundation

// Compile with DaysJi/Reminders.swift on macOS.
@main
struct ReminderBackgroundTests {
    static func main() throws {
        let decoder = JSONDecoder()
        let local = try decoder.decode(ReminderPreferences.self, from: Data("""
        {"deviceIds":["here"],"due":true,"memory":true,"month":false,"year":true,
         "delivery":"09:00","timeZone":"Asia/Taipei"}
        """.utf8))

        func check(_ value: String, version: Int = 4, deleted: Bool = false) throws -> ReminderInvalidation {
            let sync = try decoder.decode(ReminderSync.self, from: Data("""
            {"items":[
              {"kind":"entry","id":"main","deleted":false,"version":6,"value":{"deviceIds":0}},
              {"kind":"preferences","id":"other","deleted":false,"version":6,"value":{"deviceIds":[]}},
              {"kind":"preferences","id":"main","deleted":\(deleted),"version":\(version),"value":\(value)}
            ]}
            """.utf8))
            return sync.invalidation(for: "here", comparedTo: local, knownVersion: 3)
        }

        let switched = try check(#"{"deviceIds":["next"],"timeZone":"Asia/Taipei"}"#)
        let noReceivers = try check(#"{"deviceIds":[]}"#)
        let same = try check(#"{"deviceIds":["here"],"month":false,"timeZone":"Asia/Taipei"}"#)
        let plansOff = try check(#"{"due":false,"timeZone":"Asia/Taipei"}"#)
        let reviewsChanged = try check(#"{"memory":false,"timeZone":"Asia/Taipei"}"#)
        let changedClock = try check(#"{"delivery":"10:00","timeZone":"Asia/Taipei"}"#)
        let changedZone = try check(#"{"delivery":"09:00","timeZone":"Asia/Tokyo"}"#)
        let removedZone = try check(#"{"delivery":"09:00"}"#)
        let alreadyMerged = try check(#"{"due":false,"delivery":"10:00"}"#, version: 3)
        let missing = try check("null", deleted: true)
        precondition(switched == .all && noReceivers == .all)
        precondition(same.isEmpty && missing.isEmpty && alreadyMerged.isEmpty)
        precondition(plansOff == .plans && reviewsChanged == .reviews)
        precondition(changedClock == .all && changedZone == .all && removedZone == .all)

        let plan = Reminder(id: "pplan", at: 2_000_000)
        let review = Reminder(id: "rreview", at: 3_000_000)
        let another = Reminder(id: "pother", at: 4_000_000)
        let now = Date(timeIntervalSince1970: 1)
        let account = ReminderQueue(items: [plan, review], waiting: [another], hasAccount: true)
        let guest = ReminderQueue(items: [plan, review], waiting: [another], hasAccount: false)
        let activeOnly = ReminderQueue(items: [plan], waiting: [], hasAccount: true)
        let activeGuest = ReminderQueue(items: [plan], waiting: [], hasAccount: false)
        let filtered = account.removing(plansOff, hasAccount: account.hasAccount)
        let revoked = account.removing(switched, hasAccount: account.hasAccount)
        precondition(account.refreshDate(after: now) == now.addingTimeInterval(900))
        precondition(activeOnly.refreshDate(after: now) == account.refreshDate(after: now))
        precondition(guest.refreshDate(after: now) == plan.date(in: .current))
        precondition(activeGuest.refreshDate(after: now) == nil)
        precondition(filtered.items == [review] && filtered.waiting.isEmpty && filtered.hasAccount == true)
        precondition(revoked.items.isEmpty && revoked.waiting.isEmpty && revoked.refreshDate(after: now) == nil)

        let oldData = Data(#"{"items":[{"id":"pplan","at":2000000}],"waiting":[]}"#.utf8)
        let migrated = try decoder.decode(ReminderQueue.self, from: oldData)
        precondition(migrated.hasAccount == nil && migrated.items == [plan])
        precondition(account.refill(after: now, keeping: []).hasAccount == true)
    }
}
