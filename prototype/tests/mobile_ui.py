"""After npm run build, run python3 tests/mobile_ui.py [chromium] [webkit].

The native host lives in memory. No device, network, account or permission prompts.
"""
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HTML = Path(__file__).resolve().parents[1] / "dist" / "大世记.html"
ACTIVE = "[data-layer=active]"
HOST = """ordinary => {
  window.DaysJi = {postMessage(raw) {
    const {id, op} = JSON.parse(raw)
    if (op === window.failNext) {
      window.failNext = null
      queueMicrotask(() => window.daysjiReply({id,ok:false,error:"模拟设备操作失败"}))
      return
    }
    const values = {appInfo:{version:'0.1.1',build:'2',platform:'android'},load:{ordinary}, appearance:{dark:false}, notificationTarget:{id:null},
      scan:{image:document.createElement("canvas").toDataURL(),lines:["2019年","3.16 看房","4.20 签约"]},
      notifications:{enabled:false}, theme:null, lock:null, save:null}
    if (!(op in values)) throw Error('Unexpected operation: ' + op)
    queueMicrotask(() => window.daysjiReply({id,ok:true,value:values[op]}))
  }}
}"""


def open_app(browser, entries, width, height):
    pg = browser.new_page(
        viewport={"width": width, "height": height}, locale="zh-CN",
        is_mobile=True, has_touch=True, timezone_id="Asia/Shanghai",
    )
    pg.set_default_timeout(8000)
    journal = {"data": {"entries": entries, "chains": [], "plans": []}, "pref": {"theme": "系统"}, "drafts": []}
    pg.add_init_script(f"({HOST})({json.dumps(json.dumps(journal))})")
    pg.route("**/*", lambda r: r.fulfill(path=HTML, content_type="text/html")
             if r.request.url == "https://daysji.invalid/" else r.abort())
    pg.goto("https://daysji.invalid/")
    pg.get_by_role("button", name="我的", exact=True).wait_for()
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
            button(panel, "阳台栀子花").wait_for()
        button(panel, "查看 1 条").tap()
        assert panel.locator("[data-entry]").count() == 1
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
  const tracks = [from, to].flatMap(s=>s.getAnimations({subtree:true}))
  tracks.forEach(t=>t.pause())
  const sample = k => {
    tracks.forEach(t=>t.currentTime = k*t.effect.getTiming().duration)
    const a=from.getBoundingClientRect(), b=to.getBoundingClientRect()
    if (Math.abs(a.top-b.top)>1 || !a.width || !b.width ||
        Number(getComputedStyle(from.querySelector('.sheet-scroll')).opacity)<.6 ||
        Number(getComputedStyle(to.querySelector('.sheet-scroll')).opacity)<.99 ||
        getComputedStyle(to.parentElement).backgroundColor!=='rgba(0, 0, 0, 0)' ||
        !find('[data-layer=active]:not([inert])') || !(label ? base : next).inert)
      throw Error('Inconsistent transition: ' + label + ' at ' + k)
    return b.left
  }
  const x0=sample(0), x1=sample(.32)
  if (interrupt) return x1
  const x2=sample(.95)
  if (label ? !(x0>x1 && x1>x2) : !(x0<x1 && x1<x2)) throw Error('Wrong direction')
  tracks.forEach(t=>t.finish())
  return x0
}"""


def ocr_back(pg):
    panel = pg.locator(ACTIVE)
    button(pg, "记一条").tap()
    panel.get_by_text("识别纸质笔记", exact=True).tap()
    button(panel, "从相册选择").tap()
    item = panel.locator("textarea.ocr-textarea").first
    item.fill("校对后的看房内容")
    dialog = pg.get_by_role("alertdialog", name="尚未完成校对")
    assert pg.evaluate("window.daysjiBack()")
    button(dialog, "继续校对").last.tap()
    assert item.input_value() == "校对后的看房内容"
    assert pg.evaluate("window.daysjiBack()")
    pg.evaluate("window.failNext = 'unlock'")
    button(dialog, "安全留作草稿").tap()
    button(dialog, "重试留作草稿").wait_for()
    assert item.input_value() == "校对后的看房内容"
    button(dialog, "放弃进度并退出").tap()
    panel.locator("h2").get_by_text("记一条", exact=True).wait_for()
    assert not item.count()


def retry_reminders(pg):
    button(pg, "我的").tap()
    panel = pg.locator(ACTIVE)
    panel.get_by_text("通知偏好", exact=True).tap()
    pg.evaluate("window.failNext = 'notifications'")
    field = panel.locator("input[type=time]")
    field.fill("13:24")
    retry = button(panel, "重试更新提醒")
    retry.tap()
    retry.wait_for(state="hidden")
    assert field.input_value() == "13:24"


def settings(pg):
    button(pg, "我的").tap()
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
        if label == "关于大世记":
            assert "卸载" in panel.inner_text() and "版本" in panel.inner_text()
        transition()
        assert panel.get_attribute("data-page") == "profile"
        assert abs(panel.locator(".sheet-scroll").evaluate("el=>el.scrollTop") - scroll) < 2

    x = transition("外观", interrupt=True)
    assert abs(transition() - x) < 1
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
            browser.close()
