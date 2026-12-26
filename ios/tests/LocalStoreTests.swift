import CryptoKit
import Foundation

// swiftc ios/DaysJi/LocalStore.swift ios/tests/LocalStoreTests.swift -o /tmp/daysji-local-store-tests
@main
struct LocalStoreTests {
    private static let ordinary = #"{"session":{"userId":"account-a"},"data":{"entries":[{"id":"ordinary"}]}}"#
    private static let updated = #"{"session":{"userId":"account-b"},"data":{"entries":[{"id":"updated"}]}}"#
    private static let privateData = #"{"byOwner":{"account-a":{"entries":[{"id":"private-a"}]},"account-b":{"entries":[{"id":"private-b"}]}}}"#

    static func main() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("snapshot.v1")
        let fixture = Fixture()
        let store = LocalStore(file: file, keys: fixture.keys, authenticate: { _ in true })

        try await expectLocked { try await store.save(ordinary: ordinary, vault: privateData) }
        try await store.save(ordinary: ordinary, vault: nil)
        let original = try fields(in: file)

        let denied = LocalStore(file: file, keys: fixture.keys, authenticate: { _ in false })
        try await expectLocked { _ = try await denied.unlock() }
        try await expectLocked { try await denied.save(ordinary: updated, vault: privateData) }
        let afterDenial = try fields(in: file)
        precondition(afterDenial == original)

        let empty = try await store.unlock()
        precondition(empty == nil, "A new private store starts empty")
        try await store.save(ordinary: ordinary, vault: privateData)
        let saved = try fields(in: file)
        precondition(Set(saved.keys) == ["ordinary", "localVault"])
        precondition(saved["localVault"] != Data(privateData.utf8).base64EncodedString())
        await store.lock()
        try await expectLocked { try await store.save(ordinary: updated, vault: privateData) }
        try await store.save(ordinary: updated, vault: nil)
        let updatedFields = try fields(in: file)
        precondition(updatedFields["localVault"] == saved["localVault"])

        // The old fields and both keys survive read, ordinary writes, and restart.
        var dirty = updatedFields
        dirty["vault"] = "obsolete"
        dirty["vaultProtection"] = "obsolete"
        dirty["archivedVaults"] = "obsolete"
        try JSONEncoder().encode(dirty).write(to: file)
        let reopened = LocalStore(file: file, keys: fixture.keys, authenticate: { _ in true })
        let account = try await reopened.load()
        let retained = try fields(in: file)
        precondition(account == updated && retained == dirty && fixture.deletedNames.isEmpty)
        let privateCopy = try await reopened.unlock()
        precondition(privateCopy == privateData)
        let version = try await reopened.save(ordinary: "{}", vault: "{}", revision: "",
            parts: [.text("one"), .text("two")], privateParts: [.text(privateData)])
        let afterUpgrade = try await reopened.loadBook()
        precondition(afterUpgrade.parts == ["one", "two"] && afterUpgrade.legacy)
        let preserved = try fields(in: file)
        precondition(preserved["vault"] == "obsolete" && fixture.deletedNames.isEmpty)
        do {
            try await reopened.save(ordinary: "{}", vault: nil, revision: version, parts: [.text("new"), .reuse(9)])
            preconditionFailure("Invalid reference accepted")
        } catch DeviceError.storage {}
        let stillReadable = try await reopened.loadBook()
        precondition(stillReadable.parts == afterUpgrade.parts && stillReadable.revision == version)
        let next = try await reopened.save(ordinary: "{}", vault: nil, revision: version,
                                           parts: [.text("new"), .reuse(1)])
        try await reopened.discardLegacy(revision: next)
        let cleaned = try await reopened.loadBook()
        precondition(!cleaned.legacy && cleaned.parts == ["new", "two"])
        precondition(Set(fixture.deletedNames) == ["vault", "vault.local"])
        let restoredVault = try await reopened.unlock()
        precondition(restoredVault == privateData)
        try await reopened.save(ordinary: cleaned.parts!.joined(), vault: restoredVault,
                                revision: cleaned.revision, rollback: true)
        let rollback = try await reopened.loadBook()
        precondition(rollback.text == "newtwo" && rollback.parts == nil)

        let (started, signal) = AsyncStream<Bool>.makeStream()
        let (finished, result) = AsyncStream<Bool>.makeStream()
        let interrupted = LocalStore(file: file, keys: fixture.keys, authenticate: { _ in
            signal.yield(true)
            var response = finished.makeAsyncIterator()
            return await response.next() ?? false
        })
        let prompt = Task { try await interrupted.unlock() }
        var pending = started.makeAsyncIterator()
        _ = await pending.next()
        await interrupted.lock()
        result.yield(true)
        result.finish()
        signal.finish()
        try await expectLocked { _ = try await prompt.value }
        try await expectLocked { try await interrupted.save(ordinary: ordinary, vault: privateData) }
        print("LocalStoreTests passed")
    }

    private static func fields(in file: URL) throws -> [String: String] {
        try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
    }

    private static func expectLocked(_ work: () async throws -> Void) async throws {
        do {
            try await work()
            preconditionFailure("Expected the private store to stay locked")
        } catch DeviceError.locked {}
    }

    private final class Fixture: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [String: SymmetricKey] = [:]
        private var deleted: [String] = []
        var deletedNames: [String] { lock.withLock { deleted } }
        var keys: LocalStore.Keys {
            .init(read: { name in
                precondition(name == "ordinary" || name == "private.local.v2")
                return self.lock.withLock { self.stored[name] }
            }, add: { name, key in
                self.lock.withLock {
                    precondition(self.stored.updateValue(key, forKey: name) == nil)
                }
            }, delete: { name in
                self.lock.withLock { self.deleted.append(name) }
            })
        }
    }
}
