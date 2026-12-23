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

// Each snapshot contains two independently authenticated ciphertexts. A
// locked ordinary edit copies the vault verbatim into the same atomic write.
actor LocalStore {
    private struct Contents: Codable {
        var ordinary: Data?
        var vault: Data?
    }
    private var vaultKey: SymmetricKey?
    private var generation = 0
    private var prompt: LAContext?
    private let service = "cn.daysji.ios.local.v1"

    private func path() throws -> URL {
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
        do { return try JSONDecoder().decode(Contents.self, from: Data(contentsOf: file)) }
        catch CocoaError.fileReadNoSuchFile { return Contents() }
    }

    private func key(_ name: String, existing: Bool, context: LAContext? = nil) throws -> SymmetricKey {
        let item: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: name,
        ]
        var query = item
        query[kSecReturnData] = true
        if let context { query[kSecUseAuthenticationContext] = context }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let bytes = result as? Data, bytes.count == 32 {
            return SymmetricKey(data: bytes)
        }
        guard status == errSecItemNotFound, !existing else { throw DeviceError.storage }
        let created = SymmetricKey(size: .bits256)
        var attrs = item
        attrs[kSecValueData] = created.withUnsafeBytes { Data($0) }
        if context != nil {
            guard let acl = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                            .userPresence, nil) else { throw DeviceError.locked }
            attrs[kSecAttrAccessControl] = acl
        } else {
            attrs[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        }
        guard SecItemAdd(attrs as CFDictionary, nil) == errSecSuccess else { throw DeviceError.storage }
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
            guard try await auth.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "打开大世记私密区"),
                  generation == version else { throw DeviceError.locked }
        } catch { throw DeviceError.locked }
        let encrypted = try snapshot().vault
        let privateKey = try key("vault", existing: encrypted != nil, context: auth)
        let value = try encrypted.map { try open($0, with: privateKey) }
        vaultKey = privateKey
        return value
    }
    func lock() {
        generation += 1
        prompt?.invalidate()
        prompt = nil
        vaultKey = nil
    }
    func save(ordinary: String, vault: String?) throws {
        var current = try snapshot()
        if let vault {
            guard let vaultKey else { throw DeviceError.locked }
            current.vault = try seal(vault, with: vaultKey)
        }
        current.ordinary = try seal(ordinary, with: key("ordinary", existing: current.ordinary != nil))
        try JSONEncoder().encode(current).write(to: path(), options: [.atomic, .completeFileProtection])
    }
}
