import XCTest

final class DaysJiUITests: XCTestCase {
    @MainActor
    func testWriteRelaunchAndReturn() throws {
        #if !targetEnvironment(simulator)
        throw XCTSkip("Use a disposable simulator for fixture data.")
        #else
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let web = app.webViews.firstMatch
        let compose = web.buttons["记一条"]
        XCTAssertTrue(compose.waitForExistence(timeout: 15))
        compose.tap()
        let field = web.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        field.tap()
        let entry = "DaysJi-" + UUID().uuidString.prefix(6)
        field.typeText(entry)
        web.buttons["保存"].firstMatch.tap()
        let record = web.buttons.containing(NSPredicate(format: "label CONTAINS %@", entry as String)).firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(record.waitForExistence(timeout: 12))
        record.tap()
        let back = web.buttons["返回"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        XCTAssertTrue(record.waitForExistence(timeout: 5))
        #endif
    }
}
