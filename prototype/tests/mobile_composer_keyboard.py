"""Focused tests for manual composer focus, paper surface, voice placement, and keyboard visibility.

Run: python3 -B prototype/tests/mobile_composer_keyboard.py [chromium] [webkit]
"""

import sys

sys.dont_write_bytecode = True

from playwright.sync_api import expect, sync_playwright

from mobile_experience import BRIDGE, ok, queue
from mobile_ui import ACTIVE, button, open_app


def wait_settled(page):
    page.wait_for_function(
        "!Array.from(document.querySelectorAll('[data-layer=active] .sheet, [data-layer=active] .voice-button'))"
        ".some(el => el.getAnimations().some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity))"
    )


def open_composer(page):
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
    composer = page.locator(ACTIVE).locator(".composer")
    composer.wait_for()
    wait_settled(page)
    return composer


def assert_mic_centered_above_save(composer, viewport_width):
    metrics = composer.evaluate("""el => {
        const footer = el.querySelector('.composer-footer')
        const micCtrl = el.querySelector('.voice-control')
        const micBtn = el.querySelector('.voice-control button')
        const circle = el.querySelector('.voice-button')
        const save = el.querySelector('.composer-submit')
        const fb = footer.getBoundingClientRect()
        const mb = micBtn.getBoundingClientRect()
        const cb = circle.getBoundingClientRect()
        const sb = save.getBoundingClientRect()
        return {
            micVisible: getComputedStyle(micCtrl).display !== 'none' && mb.width > 0 && mb.height > 0,
            micCenterX: mb.left + mb.width / 2,
            saveCenterX: sb.left + sb.width / 2,
            footerCenterX: fb.left + fb.width / 2,
            micBottom: mb.bottom,
            saveTop: sb.top,
            saveWidth: sb.width,
            footerInnerWidth: footer.clientWidth - parseFloat(getComputedStyle(footer).paddingLeft) - parseFloat(getComputedStyle(footer).paddingRight),
            saveHeight: sb.height,
            saveBottom: sb.bottom,
            btnW: mb.width,
            btnH: mb.height,
            circleW: cb.width,
            circleH: cb.height,
            footerDir: getComputedStyle(footer).flexDirection,
            scrollOverflow: el.querySelector('.composer-scroll').scrollWidth > el.querySelector('.composer-scroll').clientWidth,
        }
    }""")
    assert metrics["micVisible"], ("麦克风应可见", metrics)
    assert metrics["footerDir"] == "column", ("麦克风必须在保存键上方纵向排布", metrics)
    assert abs(metrics["micCenterX"] - metrics["saveCenterX"]) <= 2, ("麦克风必须水平居中对齐保存键", metrics)
    assert abs(metrics["micCenterX"] - metrics["footerCenterX"]) <= 2, ("麦克风必须在底部容器水平居中", metrics)
    assert metrics["micBottom"] <= metrics["saveTop"] + 0.5, ("麦克风必须位于保存键之上", metrics)
    assert abs(metrics["saveWidth"] - metrics["footerInnerWidth"]) <= 2, ("保存键必须全宽", metrics)
    assert metrics["saveHeight"] >= 48, ("保存键热区不足 48px", metrics)
    assert metrics["btnW"] >= 48 and metrics["btnH"] >= 48, ("按住说话按钮热区不足 48px", metrics)
    assert metrics["circleW"] >= 48 and metrics["circleH"] >= 48, ("麦克风圆形热区不足 48px", metrics)
    assert not metrics["scrollOverflow"], ("录入区不应横向溢出", viewport_width, metrics)
    return metrics


def assert_mic_hidden_save_usable(composer, max_bottom):
    metrics = composer.evaluate("""el => {
        const micCtrl = el.querySelector('.voice-control')
        const save = el.querySelector('.composer-submit')
        const footer = el.querySelector('.composer-footer')
        const sb = save.getBoundingClientRect()
        const inner = footer.clientWidth - parseFloat(getComputedStyle(footer).paddingLeft) - parseFloat(getComputedStyle(footer).paddingRight)
        return {
            kbAttr: el.getAttribute('data-keyboard'),
            micDisplay: getComputedStyle(micCtrl).display,
            micRect: micCtrl.getBoundingClientRect().toJSON(),
            saveWidth: sb.width,
            footerInnerWidth: inner,
            saveHeight: sb.height,
            saveBottom: sb.bottom,
        }
    }""")
    assert metrics["kbAttr"] == "true", ("data-keyboard 应为 true", metrics)
    assert metrics["micDisplay"] == "none", ("软键盘弹起时麦克风应完全隐藏", metrics)
    assert metrics["micRect"]["width"] == 0 and metrics["micRect"]["height"] == 0, metrics
    assert abs(metrics["saveWidth"] - metrics["footerInnerWidth"]) <= 2, ("保存键应保持全宽", metrics)
    assert metrics["saveHeight"] >= 48, ("保存键热区不足 48px", metrics)
    assert metrics["saveBottom"] <= max_bottom + 1.5, ("保存键应保持在可视区内可用", max_bottom, metrics)


def test_no_autofocus_and_paper_interaction(browser):
    entries = [
        dict(
            id="e1",
            date="2026-12-24",
            time="09:00",
            text="第一行测试文本。\n第二行继续记录。",
            object="",
            action="",
            tags=[],
        )
    ]
    page = open_app(browser, entries, 393, 860)
    try:
        # New manual entry: no autofocus
        composer = open_composer(page)
        active = page.evaluate("() => ({tag: document.activeElement?.tagName, cls: document.activeElement?.className})")
        assert active["tag"] != "TEXTAREA" and active["tag"] != "INPUT", ("进入手动录入页不应聚焦输入框", active)

        # First screen has a large writing paper area
        paper_ratio = composer.evaluate(
            "el => el.querySelector('.composer-paper').getBoundingClientRect().height / window.innerHeight"
        )
        assert paper_ratio >= 0.45, ("首屏纸面书写区应足够大", paper_ratio)
        assert_mic_centered_above_save(composer, 393)

        # Clicking other components must not focus textarea
        field = composer.locator(".composer-textarea")
        composer.locator(".composer-tool-chip--star").tap()
        assert field.evaluate("el => document.activeElement !== el"), "点按重要不应触发输入框聚焦"
        composer.locator(".composer-tool-chip", has_text="提醒").tap()
        assert field.evaluate("el => document.activeElement !== el"), "点按提醒不应触发输入框聚焦"
        page.locator(ACTIVE).locator(".composer-scope").tap()
        assert field.evaluate("el => document.activeElement !== el"), "点按私密/普通切换不应触发输入框聚焦"
        page.locator(ACTIVE).locator(".composer-scope").tap()

        composer.locator(".composer-date").tap()
        page.evaluate("window.daysjiBack()")
        assert field.evaluate("el => document.activeElement !== el"), "关闭日期选择后不应聚焦输入框"

        composer.locator(".composer-icon-trigger").tap()
        page.evaluate("window.daysjiBack()")
        assert field.evaluate("el => document.activeElement !== el"), "关闭图标选择后不应聚焦输入框"

        composer.locator(".composer-tool-chip", has_text="标签").tap()
        page.evaluate("window.daysjiBack()")
        assert field.evaluate("el => document.activeElement !== el"), "关闭标签弹窗后不应聚焦输入框"

        # Tapping blank paper gap focuses textarea
        paper_gap = composer.evaluate("""el => {
            const p = el.querySelector('.composer-paper').getBoundingClientRect()
            const ta = el.querySelector('.composer-textarea').getBoundingClientRect()
            return { x: ta.right + 4, y: p.bottom - 12 }
        }""")
        page.mouse.click(paper_gap["x"], paper_gap["y"])
        assert field.evaluate("el => document.activeElement === el"), "点击纸面空白处应唤起输入框"

        # Blur via sheet header, then tap text inside textarea & verify natural selection
        field.fill("今天去了公园散步")
        field.blur()
        assert field.evaluate("el => document.activeElement !== el")
        field.tap()
        assert field.evaluate("el => document.activeElement === el"), "点击正文应唤起输入框"
        sel = field.evaluate("""el => {
            el.setSelectionRange(2, 5)
            return [el.selectionStart, el.selectionEnd, el.value.slice(el.selectionStart, el.selectionEnd)]
        }""")
        assert sel == [2, 5, "去了公"], ("正文应支持自然选区", sel)

        # Close and enter edit mode: also no autofocus
        page.locator(ACTIVE).locator(".sheet-top > .icon").tap()
        page.locator(ACTIVE).get_by_role("button", name="放弃更改", exact=True).tap()
        page.get_by_text("第一行测试文本。", exact=False).first.tap()
        page.locator(ACTIVE).get_by_role("button", name="编辑", exact=True).tap()
        edit_composer = page.locator(ACTIVE).locator(".composer")
        edit_composer.wait_for()
        wait_settled(page)
        assert edit_composer.locator(".composer-textarea").evaluate("el => document.activeElement !== el"), "编辑页也不应自动聚焦"
        assert not page.page_errors()
    finally:
        page.context.close()


def test_android_resize_and_restore_while_focused(browser):
    page = open_app(browser, [], 393, 860)
    page.emulate_media(reduced_motion="reduce")
    try:
        composer = open_composer(page)
        field = composer.locator(".composer-textarea")
        assert_mic_centered_above_save(composer, 393)

        # Focus alone without resize must NOT hide mic
        field.tap()
        assert field.evaluate("el => document.activeElement === el")
        assert_mic_centered_above_save(composer, 393)

        # Android adjustResize shrinks viewport height -> hides mic completely
        page.set_viewport_size(dict(width=393, height=520))
        page.wait_for_function("document.querySelector('.composer').getAttribute('data-keyboard') === 'true'")
        assert_mic_hidden_save_usable(composer, 520)

        # System back dismisses keyboard: viewport restores while textarea REMAINS focused!
        page.set_viewport_size(dict(width=393, height=860))
        page.wait_for_function("!document.querySelector('.composer').getAttribute('data-keyboard')")
        assert field.evaluate("el => document.activeElement === el"), "测试前提：收起键盘时 textarea 仍保持焦点"
        assert_mic_centered_above_save(composer, 393)

        # Re-open keyboard again while still focused
        page.set_viewport_size(dict(width=393, height=510))
        page.wait_for_function("document.querySelector('.composer').getAttribute('data-keyboard') === 'true'")
        assert_mic_hidden_save_usable(composer, 510)

        # Restore again
        page.set_viewport_size(dict(width=393, height=860))
        page.wait_for_function("!document.querySelector('.composer').getAttribute('data-keyboard')")
        assert_mic_centered_above_save(composer, 393)

        # Window resize WITHOUT any editable focus must NOT hide mic
        field.blur()
        page.set_viewport_size(dict(width=320, height=368))
        page.wait_for_timeout(100)
        assert composer.get_attribute("data-keyboard") is None, "未聚焦时的窗口缩放不应误判为软键盘"
        assert_mic_centered_above_save(composer, 320)
        assert not page.page_errors()
    finally:
        page.context.close()


def test_ios_visual_viewport_and_zoom(browser):
    page = open_app(browser, [], 393, 860)
    page.emulate_media(reduced_motion="reduce")
    try:
        composer = open_composer(page)
        assert_mic_centered_above_save(composer, 393)

        # Pinch zoom (scale !== 1) must NOT trigger keyboard hidden
        page.evaluate("""() => {
            const vv = window.visualViewport
            Object.defineProperties(vv, {
                height: { configurable: true, value: 420 },
                scale: { configurable: true, value: 2 },
            })
            vv.dispatchEvent(new Event('resize'))
        }""")
        page.wait_for_timeout(50)
        assert composer.get_attribute("data-keyboard") is None, "双指缩放不应误判为软键盘"
        assert_mic_centered_above_save(composer, 393)

        # iOS keyboard shrink + pan (scale = 1)
        page.evaluate("""() => {
            const vv = window.visualViewport
            delete vv.scale
            Object.defineProperties(vv, {
                height: { configurable: true, value: 446 },
                offsetTop: { configurable: true, value: 205 },
            })
            vv.dispatchEvent(new Event('resize'))
        }""")
        page.wait_for_function("document.querySelector('.composer').getAttribute('data-keyboard') === 'true'")
        assert_mic_hidden_save_usable(composer, 446 + 205)

        # Keyboard closes
        page.evaluate("""() => {
            const vv = window.visualViewport
            delete vv.height
            delete vv.offsetTop
            vv.dispatchEvent(new Event('resize'))
        }""")
        page.wait_for_function("!document.querySelector('.composer').getAttribute('data-keyboard')")
        assert_mic_centered_above_save(composer, 393)
        assert not page.page_errors()
    finally:
        page.context.close()


def test_native_keyboard_event_bridge(browser):
    page = open_app(browser, [], 393, 860)
    page.emulate_media(reduced_motion="reduce")
    try:
        composer = open_composer(page)
        assert_mic_centered_above_save(composer, 393)

        # Native event can signal floating keyboard even without viewport resize
        page.evaluate("window.dispatchEvent(new CustomEvent('daysji-keyboard', { detail: { visible: true } }))")
        page.wait_for_function("document.querySelector('.composer').getAttribute('data-keyboard') === 'true'")
        assert_mic_hidden_save_usable(composer, 860)

        # Native event false restores immediately even if visualViewport is still shrunk
        page.evaluate("""() => {
            const vv = window.visualViewport
            Object.defineProperty(vv, 'height', { configurable: true, value: 446 })
            vv.dispatchEvent(new Event('resize'))
            window.dispatchEvent(new CustomEvent('daysji-keyboard', { detail: { visible: false } }))
        }""")
        page.wait_for_function("!document.querySelector('.composer').getAttribute('data-keyboard')")
        assert_mic_centered_above_save(composer, 393)

        # Clean mock
        page.evaluate("""() => {
            delete window.visualViewport.height
            window.visualViewport.dispatchEvent(new Event('resize'))
        }""")
        assert not page.page_errors()
    finally:
        page.context.close()


def test_short_dark_200_safe_area_and_voice_stability(browser):
    for width, height, zoom, dark in (
        (320, 568, 100, False),
        (320, 368, 100, False),
        (320, 640, 200, True),
        (393, 860, 100, True),
    ):
        page = open_app(browser, [], width, height, theme="深色" if dark else "浅色")
        page.emulate_media(reduced_motion="reduce")
        try:
            if zoom != 100:
                page.evaluate("z => document.documentElement.style.fontSize = z + '%'", zoom)
            composer = open_composer(page)
            assert_mic_centered_above_save(composer, width)
            if width == 393 and dark:
                # Verify status pill does not shift mic or save buttons vertically
                page.evaluate(BRIDGE, "android")
                queue(page, "voiceStart", ok(), ok())
                queue(page, "voiceCancel", ok(), ok())
                mic = button(composer, "按住说话")
                save = composer.locator(".composer-submit")
                before_mic = mic.bounding_box()["y"]
                before_save = save.bounding_box()["y"]
                box = mic.bounding_box()
                x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
                page.mouse.move(x, y)
                page.mouse.down()
                expect(composer.locator(".voice-control")).to_have_attribute("data-phase", "recording")
                assert abs(save.bounding_box()["y"] - before_save) < 1, "长按时保存键不应跳动"
                page.mouse.move(x, y - 70)
                expect(composer.locator(".voice-control")).to_have_attribute("data-phase", "discard")
                page.mouse.up()
                expect(composer.locator(".voice-control [role=status]")).to_have_text("已取消")
                assert abs(mic.bounding_box()["y"] - before_mic) < 1, "状态提示出现时麦克风不应跳动"
                assert abs(save.bounding_box()["y"] - before_save) < 1, "状态提示出现时保存键不应跳动"
            assert not page.page_errors()
        finally:
            page.context.close()


def main():
    with sync_playwright() as playwright:
        for engine in sys.argv[1:] or ["chromium"]:
            if engine not in ("chromium", "webkit"):
                raise SystemExit("请选择 chromium 或 webkit")
            browser = getattr(playwright, engine).launch()
            try:
                for label, fn in (
                    ("无自动聚焦与纸面交互", test_no_autofocus_and_paper_interaction),
                    ("Android resize 与焦点保持时恢复", test_android_resize_and_restore_while_focused),
                    ("iOS visualViewport 与缩放区分", test_ios_visual_viewport_and_zoom),
                    ("daysji-keyboard 原生事件桥", test_native_keyboard_event_bridge),
                    ("短屏/暗色/200%/语音稳定性", test_short_dark_200_safe_area_and_voice_stability),
                ):
                    fn(browser)
                    print(f"{engine} {label}通过", flush=True)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
