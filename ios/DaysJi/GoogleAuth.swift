import AuthenticationServices
import CryptoKit
import Security
import UIKit

@MainActor
final class GoogleAuth {
    private static let callbackPath = "/oauth2callback"
    private static let cancelled = DeviceError.cloud("已取消 Google 验证，可重试")
    private static let failed = DeviceError.cloud("Google 验证未完成，请重试")

    private var running = false
    private var authorization: (
        state: String, session: ASWebAuthenticationSession, context: PresentationContext,
        continuation: CheckedContinuation<URL, Error>
    )?

    func run(_ args: [String: Any], presentationWindow: () -> UIWindow?,
             isCurrent: () -> Bool) async throws -> [String: Any] {
        guard let device = args["device"] as? String, (1...80).contains(device.unicodeScalars.count),
              !device.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DeviceError.cloud("请输入有效的设备名称")
        }
        let token = args["token"] as? String
        if args["token"] != nil {
            guard let token, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  token.rangeOfCharacter(from: .controlCharacters) == nil else {
                throw DeviceError.cloud("登录已失效，请重新登录")
            }
        }
        guard !running else { throw DeviceError.cloud("Google 验证正在进行，请稍候") }
        guard presentationWindow() != nil else { throw DeviceError.cloud("请完成当前操作后再试") }
        let (clientID, scheme) = try Self.configuration()

        running = true
        defer { running = false }
        let challenge = try await Cloud.post(.challenge, body: ["platform": "ios", "device": device])
        guard let nonce = challenge["nonce"] as? String, !nonce.isEmpty,
              challenge["clientId"] as? String == clientID else {
            throw DeviceError.cloud("Google 登录配置与云端不一致，请稍后再试")
        }
        guard let window = presentationWindow() else { throw Self.cancelled }
        let state = try Self.randomValue()
        let verifier = try Self.randomValue()
        let redirect = scheme + ":" + Self.callbackPath
        var request = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        request.queryItems = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: "openid email"),
            URLQueryItem(name: "access_type", value: "online"),
            URLQueryItem(name: "prompt", value: "select_account"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "nonce", value: nonce),
            URLQueryItem(name: "code_challenge", value: Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))),
            URLQueryItem(name: "code_challenge_method", value: "S256")
        ]
        guard let url = request.url else { throw Self.failed }
        let callback = try await authorize(url, scheme: scheme, state: state, window: window)
        guard isCurrent() else { throw Self.cancelled }
        let code = try Self.authorizationCode(from: callback, scheme: scheme, state: state)
        let idToken = try await Self.exchange(code: code, verifier: verifier, clientID: clientID, redirect: redirect)
        guard isCurrent() else { throw Self.cancelled }

        let body = ["platform": "ios", "device": device, "nonce": nonce, "idToken": idToken]
        if let token {
            _ = try await Cloud.post(.delete, body: body, token: token)
            return [:]
        }
        let result = try await Cloud.post(.login, body: body)
        guard result["provider"] as? String == "google",
              let token = result["token"] as? String, let userID = result["userId"] as? String,
              let email = result["email"] as? String, let deviceID = result["deviceId"] as? String else {
            throw DeviceError.cloud("登录响应格式无效，请重试")
        }
        return ["token": token, "userId": userID, "email": email, "deviceId": deviceID, "provider": "google"]
    }

    func cancelPresentation() {
        guard let pending = authorization else { return }
        authorization = nil
        pending.session.cancel()
        pending.continuation.resume(throwing: Self.cancelled)
    }

    private func authorize(_ url: URL, scheme: String, state: String, window: UIWindow) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let context = PresentationContext(window: window)
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] url, error in
                Task { @MainActor in
                    guard let self, let pending = self.authorization, pending.state == state else { return }
                    self.authorization = nil
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        pending.continuation.resume(throwing: Self.cancelled)
                    } else if let url, error == nil {
                        pending.continuation.resume(returning: url)
                    } else {
                        pending.continuation.resume(throwing: Self.failed)
                    }
                }
            }
            session.presentationContextProvider = context
            authorization = (state, session, context, continuation)
            if !session.start() {
                authorization = nil
                continuation.resume(throwing: Self.failed)
            }
        }
    }

    private static func configuration() throws -> (String, String) {
        let suffix = ".apps.googleusercontent.com"
        guard let clientID = Bundle.main.object(forInfoDictionaryKey: "DaysJiGoogleClientID") as? String,
              clientID.hasSuffix(suffix), clientID.count > suffix.count else {
            throw DeviceError.cloud("此平台暂未配置 Google 登录")
        }
        let scheme = "com.googleusercontent.apps." + clientID.dropLast(suffix.count)
        let urlTypes = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        guard urlTypes?.contains(where: { ($0["CFBundleURLSchemes"] as? [String])?.contains(scheme) == true }) == true else {
            throw DeviceError.cloud("此平台暂未配置 Google 登录")
        }
        return (clientID, scheme)
    }

    private static func authorizationCode(from callback: URL, scheme: String, state: String) throws -> String {
        guard let components = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              components.scheme == scheme, components.host == nil, components.fragment == nil,
              components.percentEncodedPath == callbackPath, let parameters = components.queryItems,
              parameters.filter({ $0.name == "state" }).map(\.value) == [state] else {
            throw failed
        }
        let errors = parameters.filter { $0.name == "error" }
        if !errors.isEmpty { throw errors.map(\.value) == ["access_denied"] ? cancelled : failed }
        let codes = parameters.filter { $0.name == "code" }
        guard codes.count == 1, let code = codes.first?.value, !code.isEmpty else { throw failed }
        return code
    }

    private struct TokenResponse: Decodable {
        let idToken: String

        enum CodingKeys: String, CodingKey {
            case idToken = "id_token"
        }
    }

    private static func exchange(code: String, verifier: String, clientID: String, redirect: String) async throws -> String {
        var form = URLComponents()
        form.queryItems = [
            URLQueryItem(name: "grant_type", value: "authorization_code"),
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "code", value: code),
            URLQueryItem(name: "code_verifier", value: verifier)
        ]
        guard let encoded = form.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B") else { throw failed }
        var request = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(encoded.utf8)

        guard let (status, data) = try? await Cloud.response(to: request), (200...299).contains(status),
              let result = try? JSONDecoder().decode(TokenResponse.self, from: data),
              (1...8192).contains(result.idToken.utf8.count) else { throw failed }
        return result.idToken
    }

    private static func randomValue() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let result = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard result == errSecSuccess else { throw failed }
        return base64URL(Data(bytes))
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private final class PresentationContext: NSObject, ASWebAuthenticationPresentationContextProviding {
        let window: UIWindow

        init(window: UIWindow) {
            self.window = window
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
    }
}
