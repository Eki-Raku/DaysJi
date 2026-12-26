"""After npm run build, run python3 tests/mobile_ui.py [chromium] [webkit].

The native host lives in memory. No device, network, account or permission prompts.
"""
import json
import os
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

HTML = Path(os.environ.get("DAYSJI_HTML", Path(__file__).resolve().parents[1] / "dist" / "大世记.html"))
ACTIVE = "[data-layer=active]"
HOST = """ordinary => {
  window.DaysJi = {postMessage(raw) {
    const {id, op, args} = JSON.parse(raw)
    if (op === "notifications") window.latestSchedule = args
    if (op === "updateCheck") window.initialCheck = true
    if (op === window.failNext) {
      window.failNext = null
      queueMicrotask(() => window.daysjiReply({id,ok:false,error:"模拟设备操作失败"}))
      return
    }
    const values = {updateCheck:{available:false},appInfo:{version:'0.1.9',build:'10',platform:'android'},load:{ordinary}, appearance:{dark:false}, notificationTarget:{id:null},
      scan:{image:document.createElement("canvas").toDataURL(),lines:["2019年","3.16 看房","4.20 签约"]},
      notifications:{enabled:false}, theme:null, lock:null, save:null}
    if (!(op in values)) throw Error('Unexpected operation: ' + op)
    queueMicrotask(() => window.daysjiReply({id,ok:true,value:values[op]}))
  }}
}"""


def open_app(browser, entries, width, height, providers=None, *, plans=None, theme="系统"):
    pg = browser.new_page(
        viewport={"width": width, "height": height}, locale="zh-CN",
        is_mobile=True, has_touch=True, timezone_id="Asia/Shanghai",
    )
    pg.set_default_timeout(8000)
    journal = {"data": {"entries": entries, "chains": [], "plans": plans or []}, "pref": {"theme": theme}, "drafts": []}
    if providers:
        journal["providers"] = providers
    pg.add_init_script(f"({HOST})({json.dumps(json.dumps(journal))})")
    pg.route("**/*", lambda r: r.fulfill(path=HTML, content_type="text/html")
             if r.request.url == "https://daysji.invalid/" else r.abort())
    pg.goto("https://daysji.invalid/")
    pg.get_by_role("button", name="设置", exact=True).wait_for()
    return pg


def button(root, label):
    return root.get_by_role("button", name=label, exact=True)


def search(root):
    field = root.locator(".search")
    field.locator("svg").first.tap()
    assert field.evaluate("""e => e.matches(':focus-within') && getComputedStyle(e).outlineStyle === 'solid'
        && getComputedStyle(e.querySelector('input')).outlineStyle === 'none'""")
    field.locator("input").fill("栀子花")
    button(field, "清除搜索").tap()
    assert field.locator("input").evaluate("e => e.matches(':focus') && !e.value")
    button(root, "筛选").tap()


def filters(pg, has_data):
    button(pg, "搜索").tap()
    panel = pg.locator(ACTIVE)
    box = panel.locator(".search")
    pg.wait_for_function("!document.querySelector('[data-layer=active] .sheet').getAnimations().length")
    before = box.bounding_box()
    assert before["y"] + before["height"] < pg.viewport_size["height"] / 2
    search(panel)
    assert abs(before["y"] - box.bounding_box()["y"]) < 2
    assert not box.locator("input").evaluate("el=>el.matches(':focus')")
    groups = panel.locator(".browse-filter-group")
    assert groups.count() == (4 if has_data else 1)
    assert "同组选任意" not in panel.inner_text()
    start, end = panel.locator("input[type=date]").all()
    start.fill("2026-03-08")
    end.fill("2026-03-11")
    assert panel.evaluate("""e => {
      const boxes = Array.from(e.querySelectorAll('.browse-date-control'))
      const [first,last] = boxes.map(b=>b.getBoundingClientRect())
      return last.top > first.bottom && boxes.every(box => {
        const a = box.getBoundingClientRect()
        const b = box.querySelector('.browse-date-display span').getBoundingClientRect()
        return Math.abs((a.y+a.height/2)-(b.y+b.height/2)) < 1.1 &&
          Math.abs((a.x+a.width/2)-(b.x+b.width/2)) < 1.1 && a.right <= innerWidth
      })
    }""")
    start.fill("2026-04-01")
    assert panel.get_by_role("alert").is_visible()
    assert panel.locator(".browse-filter-actions .primary").is_disabled()
    button(panel, "清除开始日期").tap()
    if has_data:
        button(panel, "园艺").tap()
        button(panel, "栀子花").tap()
        button(panel, "换盆").tap()
        if pg.viewport_size["width"] == 440:
            button(panel, "管理对象").tap()
            panel.locator(".row").filter(has_text="栀子花").tap()
            panel.get_by_placeholder("栀子花", exact=True).fill("阳台栀子花")
            button(panel, "预览 1 项变更").tap()
            button(panel, "确认改名").tap()
            panel.locator(".row").filter(has_text="阳台栀子花").wait_for()
            button(panel, "返回").tap()
            renamed = button(panel, "阳台栀子花")
            expect(renamed).to_have_attribute("aria-pressed", "false")
            expect(button(panel, "栀子花")).to_have_count(0)
            button(panel, "查看 0 条").tap()
            expect(panel.get_by_text("没有匹配的记录", exact=True)).to_be_visible()
            expect(panel.locator("[data-entry]")).to_have_count(0)
            invalid = button(panel, "移除对象 已失效")
            expect(invalid).to_have_text("对象 已失效")
            expect(button(panel, "移除对象 栀子花")).to_have_count(0)
            invalid.tap()
            button(panel, "筛选").tap()
            renamed.tap()
            expect(renamed).to_have_attribute("aria-pressed", "true")
        button(panel, "查看 1 条").tap()
        expect(panel.locator("[data-entry]")).to_have_count(1)
        expect(panel.locator('[data-entry="flower"]')).to_be_visible()
    button(panel, "关闭").tap()
    button(pg, "时间线").tap()
    search(pg.locator("main:not([hidden])"))


# Seek the live Web Animations tracks, so assertions also work on a slow CI machine.
BRIDGE = """async ({label, interrupt}) => {
  const find = sel => document.querySelector(sel)
  if (label) [...find('[data-layer=active]').querySelectorAll('button')]
    .find(b=>b.innerText.includes(label)).click()
  else window.daysjiBack()
  await Promise.resolve()
  const base = find('.bridge-base'), next = find('.bridge-next')
  if (!base || !next) throw Error('Missing shared transition ' + label)
  const from = base.querySelector('.sheet'), to = next.querySelector('.sheet')
  const main = find("main:not([hidden])")
  const rest = main.getBoundingClientRect()
  const tracks = [from, to].flatMap(s=>s.getAnimations({subtree:true}))
  tracks.forEach(t=>t.pause())
  const sample = k => {
    tracks.forEach(t=>t.currentTime = k*t.effect.getTiming().duration)
    const a=from.getBoundingClientRect(), b=to.getBoundingClientRect()
    const bg=main.getBoundingClientRect()
    if (Math.abs(a.left-b.left)>1 || Math.abs(a.left-rest.left)>1 || !a.width || !b.width ||
        Math.abs(bg.top-rest.top)>1 || Math.abs(bg.left-rest.left)>1 ||
        Number(getComputedStyle(from.querySelector('.sheet-scroll')).opacity)<.99 ||
        Number(getComputedStyle(to.querySelector('.sheet-scroll')).opacity)<.99 ||
        getComputedStyle(to.parentElement).backgroundColor!=='rgba(0, 0, 0, 0)' ||
        !find('[data-layer=active]:not([inert])') || !(label ? base : next).inert)
      throw Error('Inconsistent transition: ' + label + ' at ' + k)
    return [a.top,b.top]
  }
  const [a0,b0]=sample(0), [a1,b1]=sample(.32)
  if (interrupt) return b1
  const [a2,b2]=sample(.95)
  if (label ? !(a0<a1 && a1<a2 && b0>b1 && b1>b2) : !(a0>a1 && a1>a2 && b0<b1 && b1<b2))
    throw Error('Drawers must move vertically in opposite directions')
  tracks.forEach(t=>t.finish())
  return b0
}"""


def ocr_back(pg):
    panel = pg.locator(ACTIVE)
    button(pg, "记一条").tap()
    choices = pg.get_by_role("dialog", name="选择录入方式")
    button(choices, "手动录入").wait_for()
    assert choices.get_attribute("aria-modal") is None
    assert pg.locator("main:not([inert]), header.top:not([inert])").count() == 0
    assert pg.evaluate("window.daysjiBack()")
    button(pg, "记一条").tap()
    button(choices, "照片识别").tap()
    assert not pg.locator(".composer").count()
    button(panel, "从相册选择").wait_for()
    pg.mouse.move(8, 130)
    pg.mouse.down()
    pg.mouse.move(165, 130, steps=6)
    pg.mouse.up()
    button(panel, "从相册选择").tap()
    button(panel, "编辑").tap()
    panel.locator("textarea.ocr-textarea").fill("校对后的看房内容")
    button(panel, "完成").tap()
    item = panel.locator(".review-entry[data-current] .rec strong")
    pg.mouse.move(8, 150)
    pg.mouse.down()
    pg.mouse.move(180, 150, steps=8)
    pg.mouse.up()
    assert not pg.get_by_role("alertdialog").count()
    dialog = pg.get_by_role("alertdialog", name="尚未完成校对")
    assert pg.evaluate("window.daysjiBack()")
    button(dialog, "继续校对").last.tap()
    assert item.text_content() == "校对后的看房内容"
    assert pg.evaluate("window.daysjiBack()")
    pg.evaluate("window.failNext = 'unlock'")
    button(dialog, "留作草稿").tap()
    button(dialog, "重试留作草稿").wait_for()
    assert item.text_content() == "校对后的看房内容"
    button(dialog, "放弃进度并退出").tap()
    button(pg, "记一条").wait_for()
    assert not panel.count()
    assert not item.count()


def retry_reminders(pg):
    button(pg, "设置").tap()
    panel = pg.locator(ACTIVE)
    panel.get_by_text("通知偏好", exact=True).tap()
    pg.evaluate("window.failNext = 'notifications'")
    field = panel.locator("input[type=time]")
    field.fill("13:24")
    retry = button(panel, "重试更新提醒")
    retry.tap()
    retry.wait_for(state="hidden")
    assert field.input_value() == "13:24"
    field.fill("")
    assert field.input_value() == "13:24", "清空必填时间不能停掉已有通知"


def settings(pg):
    button(pg, "设置").tap()
    panel = pg.locator(ACTIVE)
    assert "卸载" not in panel.inner_text()
    scroll = panel.locator(".sheet-scroll").evaluate("el=>el.scrollTop=el.scrollHeight-el.clientHeight")

    def transition(label="", interrupt=False):
        x = pg.evaluate(BRIDGE, {"label": label, "interrupt": interrupt})
        if not interrupt:
            pg.wait_for_function("!document.querySelector('.bridge-base,.bridge-next,[data-layer=leaving]')")
            # Multiple aria-modal sheets hide the active children from Android WebView.
            assert pg.locator('[data-layer=parent] [aria-modal=true]').count() == 0
            assert panel.locator('.sheet[aria-modal=true]').count() == 1
        return x

    for label in ("账号与同步", "私密区", "本机整理", "AI 服务", "通知偏好", "导出记录", "外观", "关于大世记"):
        transition(label)
        if label == "通知偏好":
            assert panel.locator(".time-field").evaluate("""e => {
              const rect = el => el.getBoundingClientRect()
              const r = rect(e), value = e.querySelector("span"), v = rect(value), input = rect(e.querySelector("input"))
              return r.width <= e.parentElement.clientWidth && input.width <= r.width && input.height >= 48 &&
                Math.abs((v.left+v.right)-(r.left+r.right)) < 2 && Math.abs((v.top+v.bottom)-(r.top+r.bottom)) < 2 &&
                parseFloat(getComputedStyle(value).fontSize) >= 16 && getComputedStyle(value).fontFamily === getComputedStyle(e.parentElement).fontFamily
            }""")
        if label == "关于大世记":
            assert "卸载" in panel.inner_text() and "版本" in panel.inner_text()
        transition()
        assert panel.get_attribute("data-page") == "profile"
        assert abs(panel.locator(".sheet-scroll").evaluate("el=>el.scrollTop") - scroll) < 2

    x = transition("外观", interrupt=True)
    assert abs(transition() - x) < 1
    # Interrupt a pop with a different child. The shared settings sheet must not jump.
    transition("外观")
    transition(interrupt=True)
    paused = pg.locator(".bridge-base .sheet").bounding_box()["y"]
    transition("通知偏好", interrupt=True)
    resumed = pg.evaluate("""() => {
      const root = document.querySelector('.bridge-base .sheet')
      document.querySelectorAll('.bridge-base .sheet,.bridge-next .sheet').forEach(el =>
        el.getAnimations().forEach(a => a.currentTime = 0))
      const y = root.getBoundingClientRect().top
      document.querySelectorAll('.bridge-base .sheet,.bridge-next .sheet').forEach(el =>
        el.getAnimations().forEach(a => a.finish()))
      return y
    }""")
    assert abs(paused-resumed) < 1, (paused, resumed)
    pg.wait_for_function("!document.querySelector('.bridge-base,.bridge-next,[data-layer=leaving]')")
    transition()
    transition("AI 服务")
    transition("添加渠道")
    assert panel.locator("input[type=password]").is_visible()
    transition()
    assert not panel.get_by_text("云端 AI", exact=True).count()
    assert panel.get_by_text("自选渠道", exact=True).is_visible()
    transition("添加渠道")
    panel.locator("input").first.fill("临时渠道")
    button(panel, "返回").tap()
    button(panel, "放弃").tap()
    pg.wait_for_function("!document.querySelector('.bridge-base,.bridge-next,[data-layer=leaving]')")
    assert panel.get_by_text("添加渠道", exact=True).is_visible()
    transition()
    pg.emulate_media(reduced_motion="reduce")
    panel.get_by_text("外观", exact=True).tap()
    assert pg.locator(".bridge-base,.bridge-next,[data-layer=leaving]").count() == 0
    assert panel.get_attribute("data-page") == "appearance"


if __name__ == "__main__":
    entries = [dict(id="flower", date="2026-03-08", time="09:05", text="给栀子花换盆",
                    object="栀子花", action="换盆", tags=["园艺"])]
    with sync_playwright() as p:
        for engine in sys.argv[1:] or ["chromium"]:
            browser = getattr(p, engine).launch()
            page = open_app(browser, [], 440, 956)
            ocr_back(page)
            assert not page.page_errors()
            page.close()
            print(engine, "OCR back / resume / discard OK")
            page = open_app(browser, [], 393, 860)
            retry_reminders(page)
            assert not page.page_errors()
            page.close()
            print(engine, "notification retry OK")
            for width, height, items in [(320, 640, []), (393, 860, entries), (440, 956, entries)]:
                page = open_app(browser, items, width, height)
                filters(page, bool(items))
                if width == 320:
                    page.reload()
                    settings(page)
                assert not page.page_errors()
                page.close()
                print(engine, width, "OK")
            months = entries + [dict(entries[0], id="spring", date="2026-04-08")]
            page = open_app(browser, months, 376, 844)
            page.emulate_media(reduced_motion="reduce")
            def check_days(selector):
                days = page.locator(selector)
                assert days.count() == 7
                assert days.evaluate_all("""nodes => nodes.every(node => {
                    const r = node.getBoundingClientRect()
                    return r.width >= 48 && r.height >= 48
                })""")
            check_days(".week button")
            button(page, "时间线").tap()
            month_select = page.locator(".browse-month-select")
            month_select.wait_for()
            assert month_select.bounding_box()["height"] >= 48
            check_days(".wm-bars button")
            search_field = page.locator('main[data-tab="时间线"] input[type=search]')
            search_field.fill("栀子花")
            button(page, "今天").tap()
            button(page, "今天").tap()
            button(page, "时间线").tap()
            assert search_field.input_value() == "栀子花"
            page.close()
            page = open_app(browser, [], 320, 640)
            page.emulate_media(reduced_motion="reduce")
            check_days(".week button")
            week = page.locator(".week")
            assert week.evaluate("node=>node.scrollWidth > node.clientWidth")
            week.locator("button").last.tap()
            assert week.locator("button").last.get_attribute("aria-pressed") == "true"
            button(page, "选择日期").tap()
            month = page.locator(".dates.month")
            month.wait_for()
            assert month.evaluate("""node=>node.scrollWidth>node.clientWidth &&
                Array.from(node.children).every(b=>b.offsetWidth>=48 && b.offsetHeight>=48)""")
            assert page.evaluate("window.daysjiBack()")
            button(page, "时间线").tap()
            check_days(".wm-bars button")
            assert page.locator(".wm-bars-viewport").evaluate("node=>node.scrollWidth>node.clientWidth")
            page.close()
            print(engine, "tab state and date targets OK")
            many = [dict(entries[0], object="", action="", tags=[f"主题{i}" for i in range(25)])]
            page = open_app(browser, many, 393, 860)
            button(page, "搜索").tap()
            panel = page.locator(ACTIVE)
            button(panel, "筛选").tap()
            groups = panel.locator(".browse-filter-group")
            assert groups.count() == 2
            button(groups.last, "更多 13 项").tap()
            button(groups.last, "主题24").tap()
            button(groups.last, "收起").tap()
            assert button(groups.last, "主题24").get_attribute("aria-pressed") == "true"
            assert not page.page_errors()
            page.close()
            many = [dict(entries[0], id=f"row-{i}", text=f"笔记编号{i:03d}", date="2024-01-01") for i in range(135)]
            page = open_app(browser, many, 393, 860)
            page.emulate_media(reduced_motion="reduce")
            assert page.locator('main[data-tab="时间线"] .node').count() == 0
            button(page, "时间线").tap()
            timeline = page.locator("main:not([hidden])")
            rows = timeline.locator(".node")
            expect(rows).to_have_count(60)
            field = timeline.locator('input[type=search]')
            field.fill("编号134")
            expect(rows).to_have_count(1)
            expect(rows.first).to_contain_text("编号134")
            field.fill("")
            expect(rows).to_have_count(60)
            for total in (120, 135):
                button(timeline, "显示更多记录").scroll_into_view_if_needed()
                expect(rows).to_have_count(total)
            assert len(set(rows.evaluate_all("list=>list.map(node=>node.dataset.entry)"))) == 135
            assert not page.page_errors()
            page.close()
            print(engine, "large timeline and full-library search OK")
            browser.close()
