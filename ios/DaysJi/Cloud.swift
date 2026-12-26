import CoreFoundation
import Foundation

enum Cloud {
    private static let operations: Set<String> = [
        "auth/code", "auth/login", "me", "logout", "account/delete", "devices/revoke",
        "ai/consent", "ai/clear", "ai/run", "ai/photo", "ai/results", "sync"
    ]
    private static let timeout: TimeInterval = 15
    private static let syncFields: Set<String> = ["changes", "history", "page"]
    private static let syncKinds: Set<String> = ["entry", "plan", "chain", "preferences"]

    enum GoogleOperation: String {
        case challenge = "auth/google/challenge"
        case login = "auth/google"
        case delete = "account/delete/google"
    }

    private static let googleErrors: Set<String> = [
        "此平台暂未配置 Google 登录",
        "请输入有效的设备名称",
        "Google 验证请求过于频繁，请稍后再试",
        "Google 验证已失效，请重新获取验证请求",
        "Google 验证服务暂不可用，请稍后再试",
        "Google 凭证无效，请重新验证",
        "此邮箱已用于其他大世记账号，请使用原登录方式",
        "请先登录",
        "登录已失效，请重新登录",
        "请用当前大世记账号绑定的 Google 账号验证"
    ]

    private static func endpoint(_ config: String, op: String, debug: Bool) throws -> URL {
        guard !config.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DeviceError.cloud("未配置云端服务地址")
        }
        guard var base = URLComponents(string: config), let host = base.host, !host.isEmpty,
              base.user == nil, base.password == nil, base.query == nil, base.fragment == nil,
              (1...65535).contains(base.port ?? 443),
              base.scheme == "https" ||
                (debug && base.scheme == "http" && ["127.0.0.1", "10.0.2.2"].contains(host)) else {
            throw DeviceError.cloud("云端服务地址无效")
        }
        var path = base.percentEncodedPath
        while path.hasSuffix("/") { path.removeLast() }
        base.percentEncodedPath = path + "/" + op
        guard let url = base.url else { throw DeviceError.cloud("云端服务地址无效") }
        return url
    }

    static func post(_ args: [String: Any], configuration: URLSessionConfiguration = .ephemeral) async throws -> [String: Any] {
        guard let op = args["op"] as? String, let body = args["body"] as? [String: Any],
              args["token"] == nil || args["token"] is NSNull || args["token"] is String
        else { throw DeviceError.invalid }
        guard operations.contains(op) else { throw DeviceError.cloud("不支持此云端操作") }
        if op == "sync" {
            guard syncFields.isSuperset(of: body.keys) else {
                throw DeviceError.cloud("同步请求仅支持普通记录")
            }
            if let value = body["page"] {
                let invalid = DeviceError.cloud("同步请求仅支持普通记录")
                guard body["history"] == nil, let page = value as? [String: Any],
                      Set(page.keys).isSubset(of: ["snapshot", "after"]) else { throw invalid }
                if let snapshot = page["snapshot"] {
                    guard let text = snapshot as? String, text.utf8.count == 32,
                          text.allSatisfy({ "0123456789abcdef".contains($0) }) else { throw invalid }
                }
                if let after = page["after"] {
                    guard body["changes"] == nil, page["snapshot"] != nil,
                          let cursor = after as? [String: String], cursor.count == 2,
                          cursor["id"] != nil, syncKinds.contains(cursor["kind"] ?? "") else { throw invalid }
                }
            }
            if let changes = body["changes"] {
                guard let rows = changes as? [Any], rows.allSatisfy(isOrdinarySyncRow) else {
                    throw DeviceError.cloud("同步请求仅支持普通记录")
                }
            }
        }
        var result = try await post(op: op, body: body, token: args["token"] as? String, configuration: configuration)
        if op == "sync" {
            for field in ["items", "conflicts"] {
                if let rows = result[field] as? [Any] { result[field] = rows.filter(isOrdinarySyncRow) }
            }
            if let versions = result["versions"] as? [Any] {
                result["versions"] = versions.filter { item in
                    guard let row = item as? [String: Any], let value = row["value"] else { return false }
                    return isOrdinarySyncValue(value)
                }
            }
        }
        return result
    }

    private static func isOrdinarySyncRow(_ value: Any) -> Bool {
        guard let row = value as? [String: Any], let kind = row["kind"] as? String, syncKinds.contains(kind)
        else { return false }
        guard let value = row["value"] else { return false }
        return value is NSNull || isOrdinarySyncValue(value)
    }

    private static func isOrdinarySyncValue(_ value: Any) -> Bool {
        guard let record = value as? [String: Any] else { return false }
        guard let flag = record["private"], !(flag is NSNull) else { return true }
        guard let boolean = flag as? NSNumber, CFGetTypeID(boolean) == CFBooleanGetTypeID() else { return false }
        return !boolean.boolValue
    }

    // Google endpoints are callable by native code only.
    static func post(_ operation: GoogleOperation, body: [String: Any], token: String? = nil,
                     configuration: URLSessionConfiguration = .ephemeral) async throws -> [String: Any] {
        try await post(op: operation.rawValue, body: body, token: token, allowedErrors: googleErrors,
                       configuration: configuration)
    }

    // The read-only sync path returns 401 when the device session has been revoked or expired.
    static func reminderSync(token: String) async throws -> Data? {
        var request = try makeRequest(op: "sync", body: [:], token: token)
        request.setValue("reminders", forHTTPHeaderField: "X-DaysJi-View")
        let (status, data) = try await response(to: request)
        if status == 401 { return nil }
        guard (200...299).contains(status) else { throw DeviceError.cloud("提醒核对暂不可用") }
        return data
    }

    private static func post(op: String, body: [String: Any], token: String?,
                             allowedErrors: Set<String>? = nil,
                             configuration: URLSessionConfiguration) async throws -> [String: Any] {
        let request = try makeRequest(op: op, body: body, token: token)
        let emailLoginWithoutToken = (op == "auth/code" || op == "auth/login") &&
            request.value(forHTTPHeaderField: "Authorization") == nil
        let expiresOnUnauthorized = allowedErrors == nil && !emailLoginWithoutToken
        let (status, data) = try await response(to: request, discardUnauthorizedBody: expiresOnUnauthorized,
                                                configuration: configuration)
        if expiresOnUnauthorized && status == 401 {
            throw DeviceError.cloud("登录已失效，请重新登录")
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard (200...299).contains(status) else {
            if let message = json?["error"] as? String, !message.isEmpty,
               allowedErrors?.contains(message) ?? true {
                throw DeviceError.cloud(message)
            }
            let fallback = allowedErrors == nil ? "云端请求未成功（\(status)）" : "Google 验证未完成，请重试"
            throw DeviceError.cloud(fallback)
        }
        guard let json else { throw DeviceError.cloud("云端响应格式无效") }
        return json
    }

    private static func makeRequest(op: String, body: [String: Any], token: String?) throws -> URLRequest {
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        let config = Bundle.main.object(forInfoDictionaryKey: "DaysJiAPIURL") as? String ?? ""
        let url = try endpoint(config, op: op, debug: debug)
        if op == "ai/photo" {
            guard token?.isEmpty == false else { throw DeviceError.invalid }
            _ = try Inference.photoContent(body)
        } else if containsPageImage(body) {
            throw DeviceError.cloud("此操作不支持发送图片")
        }
        let image = op == "ai/photo" && body["kind"] as? String == "image"
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: image ? Inference.photoTimeout : timeout)
        request.httpMethod = "POST"
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token {
            guard token.rangeOfCharacter(from: .controlCharacters) == nil else {
                throw DeviceError.cloud("云端认证参数无效")
            }
            if !token.trimmingCharacters(in: .whitespaces).isEmpty {
                request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            }
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    static func response(to request: URLRequest, discardUnauthorizedBody: Bool = false,
                         configuration: URLSessionConfiguration = .ephemeral) async throws -> (Int, Data) {
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = request.timeoutInterval
        if request.url?.scheme == "http" {
            configuration.connectionProxyDictionary = ["HTTPEnable": 0, "HTTPSEnable": 0]
        }
        let stream = AsyncThrowingStream<(Int, Data), Error> { continuation in
            let receiver = CloudResponse(continuation, discardUnauthorizedBody: discardUnauthorizedBody)
            let session = URLSession(configuration: configuration, delegate: receiver, delegateQueue: nil)
            let task = session.dataTask(with: request)
            continuation.onTermination = { _ in task.cancel() }
            task.resume()
            session.finishTasksAndInvalidate()
        }
        var iterator = stream.makeAsyncIterator()
        guard let result = try await iterator.next() else { throw CancellationError() }
        return result
    }

    private static func containsPageImage(_ value: Any) -> Bool {
        if let object = value as? [String: Any] {
            return object.contains { containsPageImage($0.key) || containsPageImage($0.value) }
        }
        if let array = value as? [Any] { return array.contains(where: containsPageImage) }
        if let text = value as? String { return text.range(of: "data:image/", options: .caseInsensitive) != nil }
        return false
    }
}

private final class CloudResponse: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    // URLSession calls these methods on its serial delegate queue.
    private let continuation: AsyncThrowingStream<(Int, Data), Error>.Continuation
    private let discardUnauthorizedBody: Bool
    private let limit = 8 * 1024 * 1024
    private var status: Int?
    private var data = Data()
    private var oversized = false

    init(_ continuation: AsyncThrowingStream<(Int, Data), Error>.Continuation, discardUnauthorizedBody: Bool) {
        self.continuation = continuation
        self.discardUnauthorizedBody = discardUnauthorizedBody
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        status = (response as? HTTPURLResponse)?.statusCode
        if discardUnauthorizedBody, status == 401 {
            completionHandler(.cancel)
            return
        }
        oversized = response.expectedContentLength > limit
        completionHandler(oversized ? .cancel : .allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive bytes: Data) {
        guard !oversized else { return }
        if bytes.count > limit - data.count {
            oversized = true
            dataTask.cancel()
        } else {
            data.append(bytes)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if discardUnauthorizedBody, status == 401 {
            continuation.yield((401, Data()))
            continuation.finish()
        } else if oversized {
            continuation.finish(throwing: DeviceError.cloud("云端响应过大"))
        } else if let error = error as? URLError, error.code == .timedOut {
            continuation.finish(throwing: DeviceError.cloud("云端请求超时，请重试"))
        } else if error != nil || status == nil {
            continuation.finish(throwing: DeviceError.cloud("无法连接云端服务，请重试"))
        } else if let status {
            continuation.yield((status, data))
            continuation.finish()
        }
    }
}
