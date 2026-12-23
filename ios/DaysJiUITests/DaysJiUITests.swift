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

    #if targetEnvironment(simulator)
    @MainActor
    func testEditPrecisionAndSearchAfterRelaunch() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let web = app.webViews.firstMatch
        let entry = "Recorded" + UUID().uuidString.prefix(7)
        func tap(_ title: String) {
            let isPrecision = ["仅年月", "年份待定"].contains(title)
            if isPrecision {
                let chooser = web.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "日期精度")).firstMatch
                XCTAssertTrue(chooser.waitForExistence(timeout: 5), "日期精度")
                chooser.tap()
            }
            let button = (isPrecision ? web.switches : web.buttons)[title].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 9), title)
            button.tap()
        }
        tap("记一条")
        let field = web.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(entry)
        tap("仅年月")
        tap("保存记录")
        func searchEntry() {
            tap("搜索")
            let search = web.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            search.tap()
            search.typeText(entry + "\n")
        }
        searchEntry()
        let record = web.buttons.containing(NSPredicate(format: "label CONTAINS %@", entry as String)).firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 6))
        record.tap()
        tap("编辑")
        tap("年份待定")
        tap("保存修改")
        XCTAssertTrue(web.buttons["记一条"].firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        searchEntry()
        XCTAssertTrue(record.waitForExistence(timeout: 6))
        XCTAssertTrue(web.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "年份待定")).firstMatch.exists)
    }
    #endif
}
