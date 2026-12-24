"""Mixed browsing in isolated WebViews. Build first, then pass chromium or webkit."""
import json
import os
from pathlib import Path
import sys
from playwright.sync_api import expect, sync_playwright

from mobile_draft_scope import Host, URL, open_page, set_background, shelf
from mobile_ui import ACTIVE, button


def verify(browser, platform, dark=False, width=393):
    page = open_page(browser)
    page.set_viewport_size(dict(width=width, height=852))
    page.set_default_timeout(5000)
    day = page.evaluate("new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10)")
    host = Host(platform)
    tomorrow = page.evaluate("new Date(Date.now()-new Date().getTimezoneOffset()*60000+86400000).toISOString().slice(0,10)")

    def partition(private):
        key = "hidden" if private else "open"
        text, name, plan = ("订好周末的车票", "周末小旅行", "收拾行李") if private else ("去花市买了一盆薄荷", "阳台花园", "给薄荷浇水")
        record = dict(id=key, text=text, date=day, time="16:15" if private else "09:20", tags=["生活"],
                      object="车站" if private else "花市", action="", private=private, important=True)
        chain = dict(id=key+"chain", ids=[key], name=name, manual=True, private=private)
        state = shelf([record], [chain])
        state["data"]["plans"] = [dict(id=key+"plan", title=plan, due=tomorrow, mode="一次", n=1,
                                        unit="天", anchor=tomorrow, object="", action="", private=private)]
        state["data"]["plans"].append(dict(state["data"]["plans"][0], id=key+"done",
            title="取车票" if private else "修剪薄荷", due=day, anchor=day, done=True))
        return state

    host.ordinary = partition(False)
    host.ordinary["pref"]["theme"] = "深色" if dark else "浅色"
    host.vault = dict(byOwner={"local": partition(True)})
    page.expose_function("mockHost", host)
    page.add_init_script(f"""(() => {{
      const dispatch = msg => window.mockHost(msg).then(reply => window.daysjiReply({{id: msg.id, ...reply}}));
      if ({json.dumps(platform)} === 'ios') window.webkit = {{ messageHandlers: {{ daysji: {{ postMessage: dispatch }} }} }};
      else window.DaysJi = {{ postMessage: raw => dispatch(JSON.parse(raw)) }};
    }})()""")
    panel = page.locator(ACTIVE)
    main = page.locator("main:not([hidden])")
    app = page.locator(".app")
    def snap(label):
        assert page.locator(".top").evaluate("""el => {
            const buttons = Array.from(el.querySelectorAll('.icon'))
            return buttons.every(b => b.offsetWidth >= 48 && b.offsetHeight >= 48) &&
              getComputedStyle(el.closest('.app')).getPropertyValue('--paper').trim() ===
              document.querySelector('meta[name="theme-color"]').content
        }"""), label
        # Scope must not add a second surface, stripe or border on any part of the item.
        violations = page.locator("[data-private-item]:visible").evaluate_all("""items => {
            const problems = []
            for (const item of items) {
                const parts = [item, ...item.querySelectorAll('button, .browse-links, .digest-meta, .time')]
                const signature = () => parts.map(part => {
                    const css = getComputedStyle(part)
                    return [css.background, css.boxShadow, css.border, css.outline, css.padding, css.margin]
                })
                const before = JSON.stringify(signature())
                const value = item.getAttribute('data-private-item')
                item.removeAttribute('data-private-item')
                const after = JSON.stringify(signature())
                item.setAttribute('data-private-item', value)
                if (before !== after) problems.push(item.className)
                if (item.matches('.node')) {
                    const dot = getComputedStyle(item, '::before')
                    const line = getComputedStyle(item, '::after')
                    const edge = parseFloat(dot.left) + parseFloat(dot.width)
                    const axis = parseFloat(line.left) + parseFloat(line.width) / 2
                    const start = item.getBoundingClientRect().left
                    if (Math.abs(edge - parseFloat(dot.width)/2 - axis) > 1 ||
                        [...item.children].some(e => e.getBoundingClientRect().left - start < edge + 8))
                        problems.push('timeline')
                }
            }
            return problems
        }""")
        assert not violations, (label, violations)
        if output := os.getenv("DAYSJI_VIEW_EVIDENCE"):
            page.screenshot(path=str(Path(output) / f"{platform}-{width}-{'dark' if dark else 'light'}-{label}.png"))
        assert main.evaluate("e => e.scrollWidth <= e.clientWidth + 1"), label
    def unlock():
        button(page, "设置").tap()
        panel.get_by_text("私密区", exact=True).tap()
        button(panel, "验证并打开").tap()
        expect(app).to_have_attribute("data-vault", "true")
        expect(panel).to_have_count(0)
    def locked():
        expect(button(page, "设置")).to_be_visible()
        expect(page.locator("[data-private-item], .private-mark, [data-vault]")).to_have_count(0)
        assert not host.unlocked
        for word in ("车票", "行李", "小旅行"):
            assert word not in app.text_content()
            assert word not in json.dumps([host.ordinary, host.cloud], ensure_ascii=False)
    def back():
        assert page.evaluate("window.daysjiBack()")
    def pair(rows):
        expect(rows).to_have_count(2)
        expect(rows.locator(".private-mark")).to_have_count(1)
        expect(rows.filter(has_text="车票").locator(".private-mark")).to_have_count(1)
        expect(rows.filter(has_text="薄荷").locator(".private-mark")).to_have_count(0)
    try:
        page.goto(URL)
        locked()
        y = main.bounding_box()["y"]
        snap("ordinary")
        unlock()
        assert abs(main.bounding_box()["y"] - y) <= 1
        pair(main.locator(".rec"))
        snap("today")
        button(page, "时间线").tap()
        pair(main.locator(".node"))
        snap("timeline")
        if width == 320:
            strip = main.locator(".wm-bars-viewport")
            expect(strip).to_have_attribute("data-scroll-start", "")
            strip.evaluate("el => { el.scrollLeft = 0 }")
            expect(strip).to_have_attribute("data-scroll-end", "")
            assert strip.get_attribute("data-scroll-start") is None
        button(page, "搜索").tap()
        pair(panel.locator(".node"))
        snap("search")
        button(panel, "筛选").tap()
        button(panel, "管理对象").tap()
        expect(panel).to_contain_text("车站")
        expect(panel).not_to_contain_text("花市")
        panel.locator(".row").filter(has_text="车站").tap()
        panel.get_by_placeholder("车站", exact=True).fill("花市")
        expect(button(panel, "预览 1 项变更")).to_be_enabled()
        back()
        button(panel, "收起").tap()
        panel.get_by_role("searchbox").fill("车票")
        expect(panel.locator(".node")).to_have_count(1)
        back()
        button(page, "大事记").tap()
        snap("digest")
        main.locator(".digest-card").first.tap()
        pair(panel.locator(".digest-source"))
        snap("month")
        back()
        button(main, "年度").tap()
        main.locator(".digest-card").first.tap()
        pair(panel.locator(".digest-source"))
        back()
        button(main, "事件链").tap()
        expect(main.locator(".chain-card")).to_have_count(2)
        expect(main.locator(".chain-card .private-mark")).to_have_count(1)
        snap("chains")
        main.get_by_text("周末小旅行").tap()
        expect(panel.locator(".chain-lead .private-mark")).to_have_count(1)
        expect(panel).not_to_contain_text("薄荷")
        snap("chain-detail")
        back()
        main.get_by_text("阳台花园").tap()
        expect(panel).not_to_contain_text("车票")
        expect(panel).to_contain_text("薄荷")
        back()
        button(page, "提醒").tap()
        expect(main.locator(".summary")).to_have_count(2)
        expect(main.locator(".summary .private-mark")).to_have_count(1)
        completed = main.locator(".browse-list .row")
        pair(completed)
        assert completed.evaluate_all("""rows => {
            const left = rows.map(r => r.querySelector(':scope > span').getBoundingClientRect().left)
            return Math.abs(left[0] - left[1]) <= 1
        }""")
        snap("plans")
        main.get_by_text("收拾行李", exact=True).tap()
        expect(panel.locator(".hero-label .private-mark")).to_have_count(1)
        snap("plan-detail")
        back()
        button(page.get_by_role("navigation"), "今天").tap()
        for item, scope in [("open", "普通"), ("hidden", "私密")]:
            main.locator(f'[data-entry="{item}"]').tap()
            expect(button(panel, "转为普通" if item == "hidden" else "移入私密区")).to_be_visible()
            button(panel, "编辑").tap()
            expect(panel.locator(".composer-scope-static")).to_have_text(scope)
            field = panel.get_by_placeholder("今天发生了什么？")
            field.fill(field.input_value() + "。")
            button(panel, "保存修改").tap()
            expect(panel).to_have_attribute("data-page", "entry")
            back()
            current = host.ordinary if item == "open" else host.vault["byOwner"]["local"]
            saved, = current["data"]["entries"]
            assert saved["id"] == item and saved["text"].endswith("。") and bool(saved.get("private")) == (item == "hidden")
        button(page, "锁定私密区").tap()
        locked()
        unlock()
        back()
        locked()
        unlock()
        main.locator('[data-entry="hidden"]').tap()
        expect(panel).to_contain_text("车票")
        set_background(page, native=True)
        locked()
        expect(page.locator(".veil")).to_be_hidden()
        # At 200% text zoom a replacement button must not wrap to a second bar.
        page.add_style_tag(content="html { font-size: 200% !important; }")
        button(page, "大事记").tap()
        ordinary_y = main.bounding_box()["y"]
        unlock()
        button(page, "大事记").tap()
        assert abs(main.bounding_box()["y"] - ordinary_y) <= 1
        assert page.locator(".top").evaluate("""el => el.scrollWidth <= el.clientWidth &&
            el.firstElementChild.getBoundingClientRect().right <= el.lastElementChild.getBoundingClientRect().left""")
        assert main.locator(".segment").evaluate("""el => {
            const widths = [...el.children].map(b => b.getBoundingClientRect().width)
            return Math.max(...widths) - Math.min(...widths) < 1 &&
                [...el.children].every(b => b.scrollWidth <= b.clientWidth + 1)
        }""")
        snap("type200")
        assert not page.page_errors() and not host.unexpected
        print(platform, width, dark, "混合浏览、归属、锁定与后台清理通过")
    finally:
        page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            for dark, width in [(False, 393), (True, 320), (True, 393), (False, 320)]:
                verify(browser, "ios" if name == "webkit" else "android", dark, width)
            browser.close()
