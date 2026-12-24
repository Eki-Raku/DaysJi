import Foundation

// swiftc ios/DaysJi/AppUpdates.swift ios/tests/AppUpdateTests.swift -o /tmp/DaysJiAppUpdateTests
@main
struct AppUpdateTests {
    @MainActor
    static func main() async throws {
        func release(_ tag: String, draft: Bool = false, preview: Bool = false,
                     project: String = "Eki-Raku/DaysJi") -> AppRelease {
            AppRelease(tag_name: tag, html_url: "https://github.com/\(project)/releases/tag/\(tag)",
                       draft: draft, prerelease: preview, body: nil)
        }
        for (tag, expected) in [("v0.1.9", nil), ("v0.1.10", nil), ("v0.1.11", "0.1.11"),
                                ("v0.2.0", "0.2.0"), ("v1.0.0", "1.0.0")] {
            let version = try release(tag).newerVersion(than: "0.1.10")
            precondition(version == expected)
        }
        for item in [release("v1.0.0", project: "other/repo"), release("v1.0.0", draft: true),
                     release("v1.0.0", preview: true), release("v1.2.3-rc"), release("1.0.0"),
                     release("v1.00.2"), release("v1..0"), release("v1.0.0.1"), release("v1.0.０")] {
            do {
                _ = try item.newerVersion(than: "0.1.1")
                fatalError("unexpected release")
            } catch AppRelease.Failure.invalid {}
        }
        // The mirror is only for a rate-limited API. It cannot turn failure into "up to date".
        let api = "https://api.github.com/repos/Eki-Raku/DaysJi/releases/latest"
        let mirror = "https://raw.githubusercontent.com/Eki-Raku/DaysJi/main/releases/latest.json"
        let payload = Data(#"{"tag_name":"v0.1.4","html_url":"https://github.com/Eki-Raku/DaysJi/releases/tag/v0.1.4","draft":false,"prerelease":false}"#.utf8)
        for code in [403, 429] {
            let lookup = AppRelease.Lookup()
            let start = Date(timeIntervalSince1970: 1000)
            var requests = [String]()
            var backupCode = 200
            var apiCode = code
            var body = payload
            func load(_ url: URL) async throws -> (HTTPURLResponse, Data) {
                requests.append(url.absoluteString)
                let headers = code == 403 ? ["X-RateLimit-Reset": "1030"] : ["Retry-After": "30"]
                let response = HTTPURLResponse(url: url, statusCode: url.absoluteString == api ? apiCode : backupCode,
                                               httpVersion: nil, headerFields: headers)!
                return (response, body)
            }
            let initial = try await lookup.latest(now: start, fetch: load)
            let selected = try initial?.newerVersion(than: "0.1.3")
            precondition(selected == "0.1.4")
            backupCode = 404
            do {
                _ = try await lookup.latest(now: start.addingTimeInterval(20), fetch: load)
                fatalError("missing mirror must fail")
            } catch AppRelease.Failure.network {}
            backupCode = 200
            body = Data("bad".utf8)
            do {
                _ = try await lookup.latest(now: start.addingTimeInterval(29), fetch: load)
                fatalError("invalid mirror must fail")
            } catch is DecodingError {}
            apiCode = 404
            let unpublished = try await lookup.latest(now: start.addingTimeInterval(30), fetch: load)
            precondition(unpublished == nil)
            precondition(requests == [api, mirror, mirror, mirror, api])
        }
        print("iOS release validation passed")
    }
}
