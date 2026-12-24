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
        // Manual checks prefer the API. A broken fallback must never mean "up to date".
        let api = "https://api.github.com/repos/Eki-Raku/DaysJi/releases/latest"
        let mirror = "https://raw.githubusercontent.com/Eki-Raku/DaysJi/main/releases/latest.json"
        let payload = Data(#"{"tag_name":"v0.1.4","html_url":"https://github.com/Eki-Raku/DaysJi/releases/tag/v0.1.4","draft":false,"prerelease":false}"#.utf8)
        let start = Date(timeIntervalSince1970: 1000)
        let sources = AppRelease.Lookup()
        var calls = [String]()
        var mirrorBody = payload
        var apiStatus = 200
        var mirrorStatus = 200
        let newer = Data(String(decoding: payload, as: UTF8.self)
            .replacingOccurrences(of: "0.1.4", with: "0.1.5").utf8)
        func fetch(_ url: URL) async throws -> (HTTPURLResponse, Data) {
            calls.append(url.absoluteString)
            let isApi = url.absoluteString == api
            let http = HTTPURLResponse(url: url, statusCode: isApi ? apiStatus : mirrorStatus,
                                       httpVersion: nil, headerFields: nil)!
            return (http, isApi ? newer : mirrorBody)
        }
        let automatic = try await sources.latest(automatic: true, now: start, fetch: fetch)
        let manual = try await sources.latest(automatic: false, now: start, fetch: fetch)
        precondition(automatic?.tag_name == "v0.1.4" && manual?.tag_name == "v0.1.5")
        precondition(calls == [mirror, api])
        for invalid in [Data("{}".utf8), Data(String(decoding: payload, as: UTF8.self)
            .replacingOccurrences(of: "Eki-Raku", with: "another").utf8)] {
            calls.removeAll()
            mirrorBody = invalid
            let fallback = try await sources.latest(automatic: true, now: start, fetch: fetch)
            precondition(fallback?.tag_name == "v0.1.5" && calls == [mirror, api])
        }
        calls.removeAll()
        mirrorBody = payload
        mirrorStatus = 404
        let fallback = try await sources.latest(automatic: true, now: start, fetch: fetch)
        precondition(fallback?.tag_name == "v0.1.5" && calls == [mirror, api])
        calls.removeAll()
        apiStatus = 429
        for _ in 1...2 {
            do {
                _ = try await sources.latest(automatic: true, now: start, fetch: fetch)
                fatalError("both sources failed")
            } catch AppRelease.Failure.network {}
        }
        precondition(calls == [mirror, api, mirror])
        for code in [403, 429] {
            let lookup = AppRelease.Lookup()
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
            let initial = try await lookup.latest(automatic: false, now: start, fetch: load)
            let selected = try initial?.newerVersion(than: "0.1.3")
            precondition(selected == "0.1.4")
            backupCode = 404
            do {
                _ = try await lookup.latest(automatic: false, now: start.addingTimeInterval(20), fetch: load)
                fatalError("missing mirror must fail")
            } catch AppRelease.Failure.network {}
            backupCode = 200
            body = Data("bad".utf8)
            do {
                _ = try await lookup.latest(automatic: false, now: start.addingTimeInterval(29), fetch: load)
                fatalError("invalid mirror must fail")
            } catch is DecodingError {}
            apiCode = 404
            let unpublished = try await lookup.latest(automatic: false, now: start.addingTimeInterval(30), fetch: load)
            precondition(unpublished == nil)
            precondition(requests == [api, mirror, mirror, mirror, api])
        }
        print("iOS release validation passed")
    }
}
