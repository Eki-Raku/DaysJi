import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum DeviceError: Error {
    case locked, storage, scan, permission, invalid
    case cloud(String)
    var message: String {
        switch self {
        case .locked: return "未解锁，请设置设备密码并验证本人身份。"
        case .storage: return "本机数据读写失败。请检查设备空间和解锁状态，再重试。"
        case .scan: return "未能读取图片，请重新选择或拍摄。"
        case .permission: return "相机不可用，请检查系统权限或从相册选择。"
        case .invalid: return "请求无效，请重新打开应用。"
        case .cloud(let message): return message
        }
    }
}

// Ordinary and private data are sealed independently in one atomic snapshot.
actor LocalStore {
    static let shared = LocalStore()

    private struct Contents: Codable {
        var ordinary: Data?
        var localVault: Data?
        var revision: String?
        var hasObsoleteFields = false

        private enum CodingKeys: String, CodingKey { case ordinary, localVault, revision }
        private enum ObsoleteField: String, CodingKey { case vault, vaultProtection, archivedVaults }

        init() {}

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            ordinary = try fields.decodeIfPresent(Data.self, forKey: .ordinary)
            localVault = try fields.decodeIfPresent(Data.self, forKey: .localVault)
            revision = try fields.decodeIfPresent(String.self, forKey: .revision)
            hasObsoleteFields = try !decoder.container(keyedBy: ObsoleteField.self).allKeys.isEmpty
        }
    }

    struct Keys: Sendable {
        let read: @Sendable (String) throws -> SymmetricKey?
        let add: @Sendable (String, SymmetricKey) throws -> Void
        let delete: @Sendable (String) throws -> Void

        private static func item(_ name: String) -> [CFString: Any] {
            [kSecClass: kSecClassGenericPassword, kSecAttrService: "cn.daysji.ios.local.v1",
             kSecAttrAccount: name, kSecAttrSynchronizable: false]
        }

        static let device = Self(read: { name in
            var query = item(name)
            query[kSecReturnData] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let bytes = result as? Data, bytes.count == 32 else {
                throw DeviceError.storage
            }
            return SymmetricKey(data: bytes)
        }, add: { name, key in
            var attributes = item(name)
            attributes[kSecValueData] = key.withUnsafeBytes { Data($0) }
            attributes[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw DeviceError.storage }
        }, delete: { name in
            let status = SecItemDelete(item(name) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw DeviceError.storage }
        })
    }

    private let file: URL?
    private let keys: Keys
    private let authenticate: @Sendable (LAContext) async throws -> Bool
    private let privateKeyName = "private.local.v2"
    private var privateOpen = false
    private var generation = 0
    private var prompt: LAContext?

    init(file: URL? = nil, keys: Keys = .device,
         authenticate: @escaping @Sendable (LAContext) async throws -> Bool = { context in
             try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "打开大世记私密区")
         }) {
        self.file = file
        self.keys = keys
        self.authenticate = authenticate
    }

    private func path() throws -> URL {
        if let file { return file }
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: true)
        var directory = base.appendingPathComponent("DaysJi", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try directory.setResourceValues(attributes)
        return directory.appendingPathComponent("snapshot.v1")
    }

    private func snapshot() throws -> Contents {
        let file = try path()
        let current: Contents
        do { current = try JSONDecoder().decode(Contents.self, from: Data(contentsOf: file)) }
        catch CocoaError.fileReadNoSuchFile { current = Contents() }
        return current
    }

    func discardLegacy(revision: String) throws {
        var current = try snapshot()
        guard current.hasObsoleteFields, (current.revision ?? "") == revision else { throw DeviceError.storage }
        try keys.delete("vault")
        try keys.delete("vault.local")
        current.hasObsoleteFields = false
        current.revision = UUID().uuidString
        try write(current, to: path())
    }

    struct Read: Sendable {
        let text: String?
        let parts: [String]?
        var revision = ""
        var legacy = false
    }

    enum Block: Sendable {
        case reuse(Int), text(String)
        static func parse(_ value: Any?) throws -> [Block]? {
            guard let value else { return nil }
            guard let list = value as? [Any], !list.isEmpty else { throw DeviceError.invalid }
            return try list.map { item in
                if let text = item as? String, !text.isEmpty { return .text(text) }
                if let index = item as? Int, index >= 0 { return .reuse(index) }
                throw DeviceError.invalid
            }
        }
    }

    private struct Manifest: Codable {
        let header: String
        let files: [UUID]
    }

    private func manifest(_ value: String) throws -> Manifest? {
        guard value.hasPrefix("DJ2:") else { return nil }
        return try JSONDecoder().decode(Manifest.self, from: Data(value.dropFirst(4).utf8))
    }

    private func directory(_ name: String) throws -> URL {
        try path().deletingLastPathComponent().appendingPathComponent("blocks-" + name, isDirectory: true)
    }

    private func readBook(_ bytes: Data?, name: String) throws -> Read {
        guard let bytes else { return Read(text: nil, parts: nil) }
        let secret = try key(name, existing: true)
        let text = try open(bytes, with: secret)
        guard let index = try manifest(text) else { return Read(text: text, parts: nil) }
        let folder = try directory(name)
        let parts = try index.files.map { id -> String in
            let data = try Data(contentsOf: folder.appendingPathComponent(id.uuidString))
            let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: secret,
                                         authenticating: Data(id.uuidString.utf8))
            guard let part = String(data: plain, encoding: .utf8) else { throw DeviceError.storage }
            return part
        }
        return Read(text: index.header, parts: parts)
    }

    func loadBook() throws -> Read {
        let current = try snapshot()
        var result = try readBook(current.ordinary, name: "ordinary")
        result.revision = current.revision ?? ""
        result.legacy = current.hasObsoleteFields
        return result
    }

    private func stage(_ parts: [Block]?, header: String, prior: Data?, name: String) throws -> (Data, Set<UUID>) {
        let secret = try key(name, existing: prior != nil)
        guard let parts else { return (try seal(header, with: secret), []) }
        guard !parts.isEmpty else { throw DeviceError.invalid }
        let folder = try directory(name)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let previous = try prior.flatMap { try manifest(open($0, with: secret)) }?.files ?? []
        let files = try parts.map { block -> UUID in
            switch block {
            case .reuse(let offset):
                guard previous.indices.contains(offset) else { throw DeviceError.storage }
                return previous[offset]
            case .text(let fragment):
                let id = UUID()
                guard let data = try AES.GCM.seal(Data(fragment.utf8), using: secret,
                                                   authenticating: Data(id.uuidString.utf8)).combined
                else { throw DeviceError.storage }
                try data.write(to: folder.appendingPathComponent(id.uuidString),
                               options: [.atomic, .completeFileProtection])
                return id
            }
        }
        let index = try JSONEncoder().encode(Manifest(header: header, files: files))
        return (try seal("DJ2:" + String(decoding: index, as: UTF8.self), with: secret), Set(files))
    }

    private func prune(_ name: String, keep: Set<UUID>) {
        guard let folder = try? directory(name),
              let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        else { return }
        for file in files {
            if let id = UUID(uuidString: file.lastPathComponent), !keep.contains(id) {
                try? FileManager.default.removeItem(at: file)
            }
        }
    }

    private func key(_ name: String, existing: Bool) throws -> SymmetricKey {
        if let key = try keys.read(name) { return key }
        guard !existing else { throw DeviceError.storage }
        let created = SymmetricKey(size: .bits256)
        try keys.add(name, created)
        return created
    }

    private func open(_ bytes: Data, with key: SymmetricKey) throws -> String {
        let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: key)
        guard let value = String(data: plain, encoding: .utf8) else { throw DeviceError.storage }
        return value
    }
    private func seal(_ value: String, with key: SymmetricKey) throws -> Data {
        guard let data = try AES.GCM.seal(Data(value.utf8), using: key).combined else { throw DeviceError.storage }
        return data
    }
    func load() throws -> String? {
        guard let bytes = try snapshot().ordinary else { return nil }
        let text = try open(bytes, with: key("ordinary", existing: true))
        return try manifest(text)?.header ?? text
    }
    func unlock() async throws -> String? {
        let value = try await unlockBook()
        return value.parts?.joined() ?? value.text
    }
    func unlockBook() async throws -> Read {
        lock()
        let version = generation
        let auth = LAContext()
        prompt = auth
        defer { auth.invalidate(); if version == generation { prompt = nil } }
        do {
            guard try await authenticate(auth), generation == version, !Task.isCancelled
            else { throw DeviceError.locked }
        } catch { throw DeviceError.locked }
        let encrypted = try snapshot().localVault
        let value = try readBook(encrypted, name: privateKeyName)
        privateOpen = true
        return value
    }
    func lock() {
        generation += 1
        prompt?.invalidate()
        prompt = nil
        privateOpen = false
    }
    @discardableResult
    func save(ordinary: String, vault: String?, revision: String? = nil, parts: [Block]? = nil,
              privateParts: [Block]? = nil, rollback: Bool = false) throws -> String {
        var current = try snapshot()
        if let revision {
            guard (current.revision ?? "") == revision else { throw DeviceError.storage }
            if rollback {
                guard !current.hasObsoleteFields, parts == nil, privateParts == nil,
                      current.localVault == nil || vault != nil else { throw DeviceError.invalid }
            } else if parts == nil || (vault != nil && privateParts == nil) { throw DeviceError.invalid }
        }
        if (vault != nil || rollback) && !privateOpen { throw DeviceError.locked }
        var retained: Set<UUID>?
        if let vault {
            let value = try stage(privateParts, header: vault, prior: current.localVault, name: privateKeyName)
            current.localVault = value.0
            retained = value.1
        }
        let result = try stage(parts, header: ordinary, prior: current.ordinary, name: "ordinary")
        current.ordinary = result.0
        let next = UUID().uuidString
        if revision != nil { current.revision = next }
        try write(current, to: path())
        prune("ordinary", keep: result.1)
        if let retained { prune(privateKeyName, keep: retained) }
        return next
    }

    private func write(_ current: Contents, to file: URL) throws {
        var data = try JSONEncoder().encode(current)
        // Keep legacy fields opaque, including archived vaults of unknown shape.
        if current.hasObsoleteFields {
            guard let previous = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any],
                  var result = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { throw DeviceError.storage }
            for field in ["vault", "vaultProtection", "archivedVaults"] { result[field] = previous[field] }
            data = try JSONSerialization.data(withJSONObject: result)
        }
        try data.write(to: file, options: [.atomic, .completeFileProtection])
    }
}
