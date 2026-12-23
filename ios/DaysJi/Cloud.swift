import Foundation

enum Cloud {
    private static let operations: Set<String> = [
        "auth/code", "auth/login", "me", "logout", "account/delete", "devices/revoke",
        "ai/consent", "ai/clear", "ai/run", "ai/results", "sync"
    ]
    private static let timeout: TimeInterval = 15

    static func endpoint(_ config: String, op: String, debug: Bool) throws -> URL {
        guard operations.contains(op) else { throw DeviceError.cloud("不支持此云端操作") }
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

    static func post(_ args: [String: Any]) async throws -> [String: Any] {
        guard let op = args["op"] as? String, let body = args["body"] as? [String: Any],
              args["token"] == nil || args["token"] is NSNull || args["token"] is String
        else { throw DeviceError.invalid }
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        let config = Bundle.main.object(forInfoDictionaryKey: "DaysJiAPIURL") as? String ?? ""
        let url = try endpoint(config, op: op, debug: debug)
        guard !containsPageImage(body) else { throw DeviceError.cloud("纸页图片仅在本机处理") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token = args["token"] as? String {
            guard token.rangeOfCharacter(from: .controlCharacters) == nil else {
                throw DeviceError.cloud("云端认证参数无效")
            }
            if !token.trimmingCharacters(in: .whitespaces).isEmpty {
                request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
            }
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForResource = timeout
        if url.scheme == "http" {
            configuration.connectionProxyDictionary = ["HTTPEnable": 0, "HTTPSEnable": 0]
        }
        let (status, data) = try await withCheckedThrowingContinuation { continuation in
            let receiver = CloudResponse(continuation)
            let session = URLSession(configuration: configuration, delegate: receiver, delegateQueue: nil)
            session.dataTask(with: request).resume()
            session.finishTasksAndInvalidate()
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard (200...299).contains(status) else {
            let message = json?["error"] as? String
            throw DeviceError.cloud(message.flatMap { $0.isEmpty ? nil : $0 } ?? "云端请求未成功（\(status)）")
        }
        guard let json else { throw DeviceError.cloud("云端响应格式无效") }
        return json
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
    private let continuation: CheckedContinuation<(Int, Data), Error>
    private let limit = 8 * 1024 * 1024
    private var status: Int?
    private var data = Data()
    private var oversized = false

    init(_ continuation: CheckedContinuation<(Int, Data), Error>) {
        self.continuation = continuation
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        status = (response as? HTTPURLResponse)?.statusCode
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
        if oversized {
            continuation.resume(throwing: DeviceError.cloud("云端响应过大"))
        } else if let error = error as? URLError, error.code == .timedOut {
            continuation.resume(throwing: DeviceError.cloud("云端请求超时，请重试"))
        } else if error != nil || status == nil {
            continuation.resume(throwing: DeviceError.cloud("无法连接云端服务，请重试"))
        } else if let status {
            continuation.resume(returning: (status, data))
        }
    }
}
