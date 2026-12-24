import Foundation

// iOS reads the release notes only. No asset URL or installer enters the bridge.
struct AppRelease: Decodable {
    let tag_name: String
    let html_url: String
    let draft: Bool
    let prerelease: Bool
    let body: String?

    enum Failure: Error { case invalid, network }

    private static func parts(_ value: String) throws -> [Substring] {
        let items = value.split(separator: ".", omittingEmptySubsequences: false)
        guard items.count == 3, items.allSatisfy({ part in
            !part.isEmpty && (part == "0" || part.first != "0") &&
                part.utf8.allSatisfy { (48...57).contains($0) }
        }) else { throw Failure.invalid }
        return items
    }

    private func validatedVersion() throws -> [Substring] {
        guard !draft, !prerelease, tag_name.first == "v",
              html_url == "https://github.com/Eki-Raku/DaysJi/releases/tag/" + tag_name else {
            throw Failure.invalid
        }
        return try Self.parts(String(tag_name.dropFirst()))
    }

    func newerVersion(than installed: String) throws -> String? {
        for (left, right) in try zip(validatedVersion(), Self.parts(installed)) where left != right {
            let newer = left.count == right.count ? left > right : left.count > right.count
            return newer ? String(tag_name.dropFirst()) : nil
        }
        return nil
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    @MainActor
    final class Lookup {
        private var retryAt = Date.distantPast
        private let latestURL = URL(string: "https://api.github.com/repos/Eki-Raku/DaysJi/releases/latest")!
        private let manifestURL = URL(string: "https://raw.githubusercontent.com/Eki-Raku/DaysJi/main/releases/latest.json")!

        func latest(automatic: Bool, now: Date = Date(),
                    fetch: (URL) async throws -> (HTTPURLResponse, Data) = AppRelease.fetch) async throws -> AppRelease? {
            func validated(_ data: Data) throws -> AppRelease {
                let release = try JSONDecoder().decode(AppRelease.self, from: data)
                _ = try release.validatedVersion()
                return release
            }

            func manifest() async throws -> AppRelease {
                try Task.checkCancellation()
                let (http, data) = try await fetch(manifestURL)
                guard http.statusCode == 200 else { throw Failure.network }
                return try validated(data)
            }

            if now < retryAt { return try await manifest() }
            if automatic {
                do { return try await manifest() }
                catch {
                    try Task.checkCancellation()
                    if error is CancellationError || (error as? URLError)?.code == .cancelled || now < retryAt {
                        throw error
                    }
                }
            }
            try Task.checkCancellation()
            let (http, data) = try await fetch(latestURL)
            switch http.statusCode {
            case 404: return nil
            case 200: return try validated(data)
            case 403, 429:
                let delay = TimeInterval(http.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0
                let reset = TimeInterval(http.value(forHTTPHeaderField: "X-RateLimit-Reset") ?? "") ?? 0
                let remaining = reset - now.timeIntervalSince1970
                let wait = delay > 0 ? delay : (remaining > 0 ? remaining : 60)
                retryAt = now.addingTimeInterval(min(wait, 86400))
                guard !automatic else { throw Failure.network }
                return try await manifest()
            default: throw Failure.network
            }
        }
    }

    static func fetch(_ url: URL) async throws -> (HTTPURLResponse, Data) {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url)
        if url.host == "api.github.com" {
            request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        }
        request.setValue("DaysJi-iOS", forHTTPHeaderField: "User-Agent")
        let (stream, response) = try await session.bytes(for: request, delegate: NoRedirect())
        guard let http = response as? HTTPURLResponse else { throw Failure.network }
        guard http.statusCode == 200 else { return (http, Data()) }
        let limit = 512 * 1024
        guard http.expectedContentLength <= limit else { throw Failure.invalid }
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { throw Failure.invalid }
            data.append(byte)
        }
        return (http, data)
    }
}

@MainActor
final class AppUpdates {
    private let lookup = AppRelease.Lookup()
    private var selected: String?
    private let skipKey = "skippedAppVersions"
    private var skipped: [String] { UserDefaults.standard.stringArray(forKey: skipKey) ?? [] }
    private var requestID = UUID()

    func check(automatic: Bool) async throws -> [String: Any] {
        selected = nil
        let current = UUID()
        requestID = current
        guard let release = try await lookup.latest(automatic: automatic) else {
            return ["available": false, "unpublished": true]
        }
        let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        guard let version = try release.newerVersion(than: installed) else { return ["available": false] }
        guard current == requestID else { throw CancellationError() }
        selected = version
        return ["available": true, "version": version, "notes": release.body ?? "", "skipped": skipped.contains(version)]
    }

    func skip(_ version: String) -> Bool {
        guard selected == version else { return false }
        if !skipped.contains(version) { UserDefaults.standard.set(skipped + [version], forKey: skipKey) }
        return true
    }
}
