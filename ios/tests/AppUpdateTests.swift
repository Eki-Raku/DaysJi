import Foundation

// swiftc ios/DaysJi/AppUpdates.swift ios/tests/AppUpdateTests.swift -o /tmp/DaysJiAppUpdateTests
@main
struct AppUpdateTests {
    static func main() throws {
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
        print("iOS release validation passed")
    }
}
