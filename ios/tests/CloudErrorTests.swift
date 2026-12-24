import Foundation

// Run on macOS with swiftc, DaysJi/{Cloud,Inference,LocalStore}.swift, and -D DEBUG.
// Embed an Info.plist with DaysJiAPIURL = https://example.invalid/v1 using
// -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$plist".
@main
struct CloudErrorTests {
    static func main() async throws {
        let expired = "登录已失效，请重新登录"
        for fixture in [
            StubProtocol.Fixture.http(401, "", [:]),
            .http(401, "not json", [:]),
            .http(401, #"{"error":"account@example.invalid"}"#, [:]),
            .http(401, "", ["Content-Length": "9437184"])
        ] {
            try await expect(expired, fixture) { try await request("sync", configuration: $0) }
        }
        try await expect(expired, .http(401, "", [:])) { try await request("me", token: nil, configuration: $0) }
        try await expect(expired, .http(401, "", [:])) { try await request("auth/login", configuration: $0) }

        let codeError = "验证码无效或已失效，请重新获取"
        for op in ["auth/code", "auth/login"] {
            try await expect(codeError, .http(401, errorBody(codeError), [:])) {
                try await request(op, token: nil, configuration: $0)
            }
        }
        let googleError = "Google 凭证无效，请重新验证"
        try await expect(googleError, .http(401, errorBody(googleError), [:])) {
            try await Cloud.post(.login, body: [:], configuration: $0)
        }
        try await expect("Google 验证未完成，请重试", .http(401, errorBody("private"), [:])) {
            try await Cloud.post(.login, body: [:], configuration: $0)
        }
        let wrongGoogleAccount = "请用当前大世记账号绑定的 Google 账号验证"
        try await expect(wrongGoogleAccount, .http(403, errorBody(wrongGoogleAccount), [:])) {
            try await Cloud.post(.delete, body: [:], token: "fixture-token", configuration: $0)
        }
        let businessError = "同步内容无效"
        try await expect(businessError, .http(400, errorBody(businessError), [:])) {
            try await request("sync", configuration: $0)
        }

        for code in [URLError.Code.cannotConnectToHost, .cannotFindHost, .notConnectedToInternet] {
            try await expect("无法连接云端服务，请重试", .transport(code)) { try await request("sync", configuration: $0) }
        }
        try await expect("云端请求超时，请重试", .transport(.timedOut)) { try await request("sync", configuration: $0) }
        print("CloudErrorTests passed")
    }

    private static func errorBody(_ message: String) -> String { #"{"error":"\#(message)"}"# }

    private static func request(_ op: String, token: String? = "fixture-token",
                                configuration: URLSessionConfiguration) async throws -> [String: Any] {
        try await Cloud.post(["op": op, "token": token as Any? ?? NSNull(), "body": [String: Any]()],
                             configuration: configuration)
    }

    private static func expect(_ message: String, _ fixture: StubProtocol.Fixture,
                               request: (URLSessionConfiguration) async throws -> [String: Any]) async throws {
        StubProtocol.fixture = fixture
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        do {
            _ = try await request(configuration)
            preconditionFailure("Expected \(message)")
        } catch let error as DeviceError {
            precondition(error.message == message, "Expected \(message), got \(error.message)")
        }
    }
}

private final class StubProtocol: URLProtocol, @unchecked Sendable {
    enum Fixture {
        case http(Int, String, [String: String])
        case transport(URLError.Code)
    }

    // Tests issue one request at a time.
    static var fixture = Fixture.transport(.unknown)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        switch Self.fixture {
        case let .http(status, body, headers):
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                           headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if !body.isEmpty { client?.urlProtocol(self, didLoad: Data(body.utf8)) }
            client?.urlProtocolDidFinishLoading(self)
        case let .transport(code):
            let failingURL = URL(string: "https://account@example.invalid")!
            let error = URLError(code, userInfo: [NSURLErrorFailingURLErrorKey: failingURL])
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
