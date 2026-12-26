"""Stateful bridge fixture for migration, consent and lost receipts. Synthetic data only."""
import json
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from mobile_ui import ACTIVE, button, HTML

BRIDGE = """original => {
  const clock = window.setTimeout
  window.setTimeout = (fn, ms, ...rest) => clock(fn, ms === 90000 && window.loseSave ? 400 : ms, ...rest)
  const initial = {ordinary: original, storage: 2, revision: '', legacy:true}
  const read = () => JSON.parse(localStorage.getItem('fixture')) || initial
  const write = data => localStorage.setItem('fixture',JSON.stringify(data))
  window.DaysJi = {postMessage(raw) {
    const {id, op, args} = JSON.parse(raw)
    const state = read()
    let value = {load: state, unlock: {vault:null}, appInfo:{platform:'android',version:'0.1.9',build:'10'},
      notifications:{enabled:false}, appearance:{dark:false}, updateCheck:{available:false}, notificationTarget:{id:null}}[op]
    if (op === 'discardLegacy' || op === 'save') {
      if (state.revision !== args.revision) throw Error('Stale write')
      state.revision += 'x'
      if (op === 'discardLegacy') {
        if (!args.confirmed) throw Error('No consent')
        state.legacy = false
      } else {
        state.ordinary = args.ordinary
        state.parts = args.parts?.map(p=>typeof p==='string' ? p : state.parts[p])
        value = {revision: state.revision}
      }
      write(state)
      if (op === 'save' && window.loseSave) {
        window.loseSave = false
        window.late = () => window.daysjiReply({id,ok:true,value})
        return
      }
    }
    queueMicrotask(()=>window.daysjiReply({id,ok:true,value:value??null}))
  }}
}"""


def check(browser, folder, html, before=False):
    folder.mkdir(parents=True, exist_ok=True)
    pg = browser.new_page(viewport=dict(width=393, height=852), has_touch=True, is_mobile=True, locale="zh-CN")
    pg.set_default_timeout(10000)
    initial = dict(data=dict(entries=[], plans=[], chains=[]), pref={"theme": "浅色"}, drafts=[])
    pg.add_init_script(f"({BRIDGE})({json.dumps(json.dumps(initial))})")
    pg.route("**/*", lambda r: r.fulfill(path=html, content_type="text/html")
             if r.request.url == "https://daysji.invalid/" else r.abort())
    pg.goto("https://daysji.invalid/")

    def shot(name):
        pg.wait_for_timeout(420)
        pg.screenshot(path=folder / (name + ".png"), animations="disabled")
        print(name, flush=True)

    def keep():
        button(pg, "保留并继续").tap()
        expect(button(pg, "设置")).to_be_visible()

    if not before:
        expect(button(pg, "保留并继续")).to_be_visible()
        shot("legacy")
        button(pg, "查看清理选项").tap()
        shot("confirm-legacy")
        keep()
        assert pg.evaluate("localStorage.getItem('fixture')") is None
        pg.reload()
        keep()
    else:
        expect(button(pg, "设置")).to_be_visible()
        shot("legacy")
    button(pg, "记一条").tap()
    button(pg, "手动录入").tap()
    pg.locator("textarea.composer-textarea").fill("雨后去河边散步")
    pg.evaluate("window.loseSave = true")
    button(pg, "保存记录").tap()
    if before:
        pg.wait_for_timeout(1200)
        shot("timeout")
        pg.close()
        return
    expect(button(pg, "重新读取")).to_be_visible()
    shot("timeout")
    pg.evaluate("window.late();window.late()")
    button(pg, "重新读取").tap()
    expect(button(pg, "保留并继续")).to_be_visible()
    button(pg, "查看清理选项").tap()
    button(pg, "确认永久清理").tap()
    expect(pg.locator("main[data-tab=今天] .rec").get_by_text("雨后去河边散步", exact=True)).to_have_count(1)
    shot("reread")
    pg.reload()
    button(pg, "设置").tap()
    button(pg, "存储格式回退").tap()
    button(pg.locator(ACTIVE), "验证并转换").tap()
    expect(pg.get_by_text("已写回兼容格式")).to_be_visible()
    shot("rollback")
    raw = json.loads(pg.evaluate("localStorage.getItem('fixture')"))
    assert not raw["legacy"] and "parts" not in raw
    assert len(json.loads(raw["ordinary"])["data"]["entries"]) == 1
    assert json.loads(raw["ordinary"])["data"]["entries"][0]["text"] == "雨后去河边散步"
    button(pg, "重新读取").tap()
    expect(pg.locator("main[data-tab=今天] .rec").get_by_text("雨后去河边散步", exact=True)).to_have_count(1)
    assert not pg.page_errors(), pg.page_errors()
    print(browser.browser_type.name, "PASS retention, cancel, restart, lost receipt, late reply, explicit cleanup, rollback")
    pg.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine in sys.argv[2:] or ["chromium", "webkit"]:
            b = getattr(pw, engine).launch()
            check(b, Path(sys.argv[1]) / engine, HTML)
            b.close()
