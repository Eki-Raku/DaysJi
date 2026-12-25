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
        var hasObsoleteFields = false

        private enum CodingKeys: String, CodingKey { case ordinary, localVault }
        private enum ObsoleteField: String, CodingKey { case vault, vaultProtection, archivedVaults }

        init() {}

        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            ordinary = try fields.decodeIfPresent(Data.self, forKey: .ordinary)
            localVault = try fields.decodeIfPresent(Data.self, forKey: .localVault)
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
    private var didCleanObsoleteStorage = false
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
        if !didCleanObsoleteStorage {
            try keys.delete("vault")
            try keys.delete("vault.local")
            if current.hasObsoleteFields { try write(current, to: file) }
            didCleanObsoleteStorage = true
        }
        return current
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
        return try open(bytes, with: key("ordinary", existing: true))
    }
    func unlock() async throws -> String? {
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
        let value = try encrypted.map { try open($0, with: key(privateKeyName, existing: true)) }
        privateOpen = true
        return value
    }
    func lock() {
        generation += 1
        prompt?.invalidate()
        prompt = nil
        privateOpen = false
    }
    func save(ordinary: String, vault: String?) throws {
        var current = try snapshot()
        if let vault {
            guard privateOpen else { throw DeviceError.locked }
            current.localVault = try seal(vault, with: key(privateKeyName, existing: current.localVault != nil))
        }
        current.ordinary = try seal(ordinary, with: key("ordinary", existing: current.ordinary != nil))
        try write(current, to: path())
    }

    private func write(_ current: Contents, to file: URL) throws {
        try JSONEncoder().encode(current).write(to: file, options: [.atomic, .completeFileProtection])
    }
}
