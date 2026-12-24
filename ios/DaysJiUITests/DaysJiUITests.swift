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
        let manual = web.buttons["手动录入"].firstMatch
        XCTAssertTrue(manual.waitForExistence(timeout: 5))
        manual.tap()
        let field = web.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        field.tap()
        let entry = "DaysJi-" + UUID().uuidString.prefix(6)
        field.typeText(entry)
        web.buttons["保存记录"].firstMatch.tap()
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
    func testReminderTimeFitsNotificationSheet() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let web = app.webViews.firstMatch
        let settings = web.buttons["设置"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
        let prefs = web.buttons.matching(NSPredicate(format: "label CONTAINS %@", "通知偏好")).firstMatch
        XCTAssertTrue(prefs.waitForExistence(timeout: 6))
        prefs.tap()
        let timeControls = web.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "默认提醒时间"))
        XCTAssertTrue(timeControls.firstMatch.waitForExistence(timeout: 6))
        let field = timeControls.allElementsBoundByIndex
            .first { $0.isHittable && $0.frame.height >= 47 }
        let rect = try XCTUnwrap(field).frame
        XCTAssertGreaterThan(rect.minX, web.frame.minX)
        XCTAssertLessThan(rect.maxX, web.frame.maxX)
        XCTAssertEqual(rect.midX, web.frame.midX, accuracy: 1)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "通知偏好"
        shot.lifetime = .keepAlways
        add(shot)
    }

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
                let chooser = web.descendants(matching: .any)
                    .matching(NSPredicate(format: "label BEGINSWITH %@", "发生日期")).firstMatch
                XCTAssertTrue(chooser.waitForExistence(timeout: 5), "发生日期")
                chooser.tap()
            }
            let button = (isPrecision ? web.switches : web.buttons)[title].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 9), title)
            button.tap()
            if isPrecision { web.buttons["完成"].firstMatch.tap() }
        }
        tap("记一条")
        tap("手动录入")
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
        tap("返回")
        XCTAssertEqual(web.searchFields.firstMatch.value as? String, String(entry))
        tap("关闭")
        XCTAssertTrue(web.buttons["记一条"].firstMatch.waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        searchEntry()
        XCTAssertTrue(record.waitForExistence(timeout: 6))
        XCTAssertTrue(web.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "年份待定")).firstMatch.exists)
    }
    #endif
}
