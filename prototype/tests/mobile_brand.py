"""Run after npm run build, with offline Chromium or WebKit, no device required."""
import sys

from playwright.sync_api import expect, sync_playwright
from mobile_ui import ACTIVE, button, open_app


def check(browser, theme, width):
    page = open_app(browser, [], width, 720, theme=theme)
    try:
        for screen in ("今天", "设置", "关于大世记"):
            if screen == "设置":
                button(page, screen).tap()
                expect(page.locator(ACTIVE).locator(".settings-root")).to_be_visible()
                expect(button(page.locator(ACTIVE), "大世记")).to_have_count(0)
                continue
            elif screen == "关于大世记":
                page.locator(ACTIVE).get_by_text(screen, exact=True).tap()
            root = page.locator("header.top" if screen == "今天" else ACTIVE)
            expect(root.get_by_role("heading", name="大世记", exact=True)).to_have_count(1)
            mark = button(root, "大世记")
            dot = mark.locator(".brand-dot circle")
            expect(dot).to_have_count(1)
            expect(dot).to_have_attribute("fill", "#72967A" if theme == "深色" else "#5A7D63")
            page.wait_for_timeout(420)
            start = dot.bounding_box()
            bounds = mark.bounding_box()
            assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= width
            if screen == "今天":
                assert bounds["x"] + bounds["width"] <= root.locator(".icons").bounding_box()["x"]
            mark.locator(".brand-icon").tap()
            sample = """el => {
              const parts = ['.brand-dot', '.brand-pencil'].map(c => el.querySelector(c))
              return parts.map(p => {
                const animations = p.getAnimations()
                if (animations.length === 1) {
                  animations[0].pause()
                  animations[0].currentTime = 230
                }
                return animations.length
              })
            }"""
            assert mark.evaluate(sample) == [1, 1]
            apex = dot.bounding_box()
            assert start["y"] - apex["y"] > 5 and apex["y"] > 0, (screen, start, apex)
            assert mark.bounding_box() == bounds
            mark.locator(".brand-name").tap()
            assert mark.evaluate(sample) == [1, 1]
            mark.press("Enter")
            page.wait_for_timeout(980)
            assert mark.evaluate(sample) == [0, 0]
            assert abs(dot.bounding_box()["y"] - start["y"]) < 0.1
            page.emulate_media(reduced_motion="reduce")
            mark.tap()
            assert mark.evaluate(sample) == [0, 0]
            expect(mark).to_be_visible()
            page.emulate_media(reduced_motion="no-preference")
        assert not page.page_errors(), page.page_errors()
        print(browser.browser_type.name, width, theme, "设置无标识，首页与关于点按、复位、重播、键盘、减弱动态通过")
    finally:
        page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            check(browser, "浅色", 320)
            check(browser, "深色", 440)
            browser.close()
