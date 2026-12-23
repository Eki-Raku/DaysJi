"""验收已有构建产物：python3 prototype/tests/mobile_experience.py [chromium] [webkit]。"""

from datetime import date
import sys

sys.dont_write_bytecode = True

from playwright.sync_api import expect, sync_playwright

from mobile_ui import ACTIVE, button, open_app


BRIDGE = """platform => {
  const calls = []
  const queued = {}
  const pending = {}
  const fallback = window.DaysJi?.postMessage
  function reply(id, result) { window.daysjiReply({id, ...result}) }
  function dispatch({id, op, args}) {
    calls.push({op, args})
    const result = op === 'updateProgress' ? queued[op]?.[0] : queued[op]?.shift()
    if (result?.hold) {
      if (pending[op]) throw Error('Duplicate pending bridge call: ' + op)
      pending[op] = id
    } else if (result) {
      queueMicrotask(() => reply(id, result))
    } else if (op === 'appInfo' && platform === 'ios') {
      queueMicrotask(() => reply(id, {ok: true, value: {version: '0.1.1', build: '2', platform}}))
    } else {
      const base = fallback || window.DaysJi.postMessage
      base(JSON.stringify({id, op, args}))
    }
  }
  window.experience = {
    calls, queued,
    finish(op, value) {
      if (!pending[op]) throw Error('Missing pending bridge call: ' + op)
      reply(pending[op], {ok: true, value})
      delete pending[op]
    },
    browserOpens: 0,
  }
  window.open = () => { window.experience.browserOpens++; return null }
  if (platform === 'ios') {
    window.webkit = {messageHandlers: {daysji: {postMessage: dispatch}}}
  } else {
    window.DaysJi.postMessage = raw => dispatch(JSON.parse(raw))
  }
}"""


def queue(page, operation, *responses):
    page.evaluate("([op, results]) => { window.experience.queued[op] = results }",
                  [operation, responses])


def ok(value=None):
    return {"ok": True, "value": value}


def fail(message):
    return {"ok": False, "error": message}


def calls(page, *operations):
    return page.evaluate(
        "ops => window.experience.calls.filter(({op}) => ops.includes(op))",
        operations,
    )


def voice(page):
    page.clock.install()
    page.evaluate(BRIDGE, "android")
    queue(page, "voiceStart", ok(), ok(), fail("未授予麦克风权限"), ok(), ok(), ok())
    queue(page, "voiceStop", ok({"text": "语音"}), {"hold": True}, {"hold": True})
    queue(page, "voiceCancel", ok(), ok(), ok(), ok())
    button(page, "记一条").tap()
    field = page.locator(ACTIVE).locator(".composer-textarea")
    mic = button(page.locator(ACTIVE), "按住说话")
    control = page.locator(ACTIVE).locator(".voice-control")
    field.fill("前后")
    field.evaluate("el => el.setSelectionRange(1, 1)")

    def press():
        mic.scroll_into_view_if_needed()
        box = mic.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        return x, y

    def phase(expected):
        expect(control).to_have_attribute("data-phase", expected)

    press()
    phase("recording")
    page.mouse.up()
    expect(field).to_have_value("前语音后")
    page.wait_for_function("document.querySelector('.composer-textarea').selectionStart === 3")

    x, y = press()
    phase("recording")
    page.mouse.move(x, y - 70)
    phase("discard")
    page.mouse.up()
    expect(control.get_by_role("status")).to_have_text("已取消")
    expect(field).to_have_value("前语音后")

    press()
    expect(control.get_by_role("status")).to_have_text("未授予麦克风权限")
    page.mouse.up()
    phase("idle")
    expect(field).to_have_value("前语音后")

    # 锁定发生在仍按住时，迟到的识别回执则分别覆盖锁定和超时。
    press()
    phase("recording")
    page.evaluate("window.daysjiEvent('background')")
    phase("idle")
    page.mouse.up()
    expect(field).to_have_value("前语音后")
    page.evaluate("window.daysjiEvent('foreground')")

    for expired in (False, True):
        press()
        phase("recording")
        page.mouse.up()
        phase("ending")
        if expired:
            page.clock.fast_forward(12_001)
            expect(control.get_by_role("status")).to_have_text("未收到识别结果，请重试")
        else:
            page.evaluate("window.daysjiEvent('background')")
        phase("idle")
        page.evaluate("""async () => {
          window.experience.finish('voiceStop', {text: '过期结果'})
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        }""")
        expect(field).to_have_value("前语音后")
        if not expired:
            page.evaluate("window.daysjiEvent('foreground')")

    # On Android the permission dialog can take the pointer away before voiceStart resolves.
    queue(page, "voiceStart", {"hold": True})
    queue(page, "voiceCancel", ok())
    mic.evaluate("""el => el.addEventListener("pointerdown", e => {
      el.addEventListener("pointermove", () => el.releasePointerCapture(e.pointerId), {once:true})
    }, {once:true})""")
    x, y = press()
    phase("waiting")
    page.mouse.move(x + 2, y)
    page.mouse.move(x + 3, y)
    page.mouse.up()
    phase("idle")
    page.evaluate("window.experience.finish('voiceStart', null)")
    expect(control.get_by_role("status")).to_contain_text("重新按住说话")
    expect(field).to_have_value("前语音后")

    recorded = calls(page, "voiceStart", "voiceStop", "voiceCancel")
    expected = [
        ["voiceStart", "voiceStop"], ["voiceStart", "voiceCancel"], ["voiceStart"],
        ["voiceStart", "voiceCancel"], ["voiceStart", "voiceStop", "voiceCancel"],
        ["voiceStart", "voiceStop", "voiceCancel"], ["voiceStart", "voiceCancel"],
    ]
    assert [call["op"] for call in recorded] == [op for take in expected for op in take], "语音桥调用顺序错误"
    sessions = set()
    offset = 0
    for take in expected:
        ids = {call["args"]["session"] for call in recorded[offset:offset + len(take)]}
        assert len(ids) == 1 and all(ids) and not sessions.intersection(ids), "录音会话关联错误"
        sessions.update(ids)
        offset += len(take)


def about(page, platform):
    if platform == "ios":
        page.add_init_script(f"({BRIDGE})('ios')")
        page.reload()
    else:
        page.evaluate(BRIDGE, "android")
    active = page.locator(ACTIVE)
    button(page, "我的").tap()
    active.get_by_text("关于大世记", exact=True).tap()
    expect(active.get_by_text("版本 0.1.1 (2)", exact=True)).to_be_visible()
    if platform == "ios":
        expect(active.locator(".version-check")).to_have_count(0)
        assert calls(page, "appInfo") and not calls(page, "updateCheck", "updateInstall"), "iOS 更新入口异常"
        return

    queue(page, "updateCheck", ok({"available": False, "unpublished": True}), fail("模拟检查失败"),
          ok({"available": True, "version": "9.0.0", "notes": "模拟更新说明", "size": 2_097_152}))
    queue(page, "updateInstall", ok({"status": "permission"}), {"hold": True})
    queue(page, "updateSettings", ok())
    queue(page, "updateProgress", ok({"received": 1, "total": 2}))

    status = active.get_by_role("status")
    check = button(active, "检查更新")
    check.tap()
    expect(status).to_have_text("暂无可用的公开版本")
    check.tap()
    expect(status).to_have_text("模拟检查失败")
    check.tap()
    expect(active.get_by_text("发现新版本 9.0.0", exact=True)).to_be_visible()
    expect(active.get_by_text("模拟更新说明", exact=True)).to_be_visible()
    install = button(active, "下载并安装")
    install.tap()
    expect(status).to_have_text("请允许大世记安装应用，再返回这里继续。")
    button(active, "打开安装权限设置").tap()
    expect(status).to_have_text("开启权限后，请再次点按下载并安装。")
    install.tap()
    expect(button(active, "下载中 50%")).to_be_disabled()
    queue(page, "updateProgress", ok({"received": 2, "total": 2}))
    expect(button(active, "校验安装包…")).to_be_disabled()
    page.evaluate("window.experience.finish('updateInstall', {status: 'launched'})")
    expect(status).to_have_text("已交给系统安装，请在系统提示中确认。")
    expect(check).to_be_enabled()
    assert [c["op"] for c in calls(page, "updateCheck", "updateInstall", "updateSettings")] == [
        "updateCheck", "updateCheck", "updateCheck", "updateInstall", "updateSettings", "updateInstall",
    ], "更新桥调用顺序错误"

    def back():
        button(active, "返回").tap()

    active.get_by_text("第三方许可", exact=True).tap()
    active.get_by_text("Lucide", exact=True).tap()
    expect(active.locator("details[open] pre")).to_be_visible()
    back()
    active.get_by_text("隐私政策", exact=True).tap()
    expect(active.get_by_text("相机、照片与麦克风", exact=True)).to_be_visible()
    active.get_by_text("问题反馈", exact=True).tap()
    expect(active.get_by_text("反馈前请去除个人信息", exact=True)).to_be_visible()
    expect(active.get_by_text("项目公开前，仅有仓库访问权限的账号可以查看。", exact=True)).to_be_visible()
    queue(page, "openProject", fail("模拟无法打开"), ok(), ok())
    active.get_by_text("前往 GitHub Issues", exact=True).tap()
    expect(active.get_by_role("alert")).to_contain_text("浏览器未能打开，请复制地址访问。")
    active.get_by_text("查看项目主页", exact=True).tap()
    back()
    back()
    active.get_by_text("更新记录", exact=True).tap()
    active.get_by_text("前往 GitHub Releases", exact=True).tap()
    assert [c["args"] for c in calls(page, "openProject")] == [
        {"page": "issues"}, {"page": "repository"}, {"page": "releases"},
    ], "外链桥仅允许传入项目页标识"
    assert page.evaluate("window.experience.browserOpens === 0"), "外链绕过了原生桥"


def artwork(browser):
    year = date.today().year - 1
    entries = [
        dict(id=f"e{i}", date=f"{year}-{i:02d}-01", time="09:00", text=f"{i}月徒步",
             tags=["旅行"], object="山", important=True)
        for i in range(1, 13)
    ]
    entries += [dict(entries[0], id="excluded", text="不能进入预览", hidden=True)]
    page = open_app(browser, entries, 320, 640)
    page.emulate_media(reduced_motion="reduce")
    try:
        expect(page.locator(".day-paper .art-calendar")).to_be_visible()
        button(page, "大事记").tap()
        index = page.locator(".issue-index")
        expect(index.locator(".issue-cover")).to_contain_text("12月徒步")
        expect(index.locator(".issue-row")).to_have_count(12)
        expect(index).not_to_contain_text("不能进入预览")
        assert index.evaluate("e => e.scrollWidth <= e.clientWidth")
        index.locator(".issue-row").last.tap()
        active = page.locator(ACTIVE)
        expect(active.locator(".digest-lead .art-issue")).to_be_visible()
        button(active, "返回").tap()
        button(page, "年度").tap()
        expect(index.locator(".issue-cover")).to_contain_text("12 条入选")
        button(page, "记一条").tap()
        page.evaluate("document.querySelector('.app').classList.add('dark')")
        active.locator('[aria-label^="选择图标"]').tap()
        grid = active.locator(".motif-grid")
        expect(grid.locator(".motif-tile")).to_have_count(18)
        expect(grid.locator(".section-art")).to_have_count(0)
        assert grid.evaluate("e => e.scrollWidth <= e.clientWidth")
        grid.get_by_label("米饭", exact=True).tap()
        expect(active.locator('[aria-label="选择图标，当前为米饭"] .entry-sticker')).to_be_visible()
        assert not page.page_errors()
    finally:
        page.context.close()


def main():
    with sync_playwright() as playwright:
        for engine in sys.argv[1:] or ["chromium"]:
            if engine not in ("chromium", "webkit"):
                raise SystemExit("请选择 chromium 或 webkit")
            browser = getattr(playwright, engine).launch()
            for label, scenario in (
                ("语音", voice),
                ("Android 关于页", lambda page: about(page, "android")),
                ("iOS 关于页", lambda page: about(page, "ios")),
            ):
                page = open_app(browser, [], 393, 860)
                try:
                    scenario(page)
                    assert not page.page_errors(), f"{label}出现页面错误"
                    print(f"{engine} {label}通过", flush=True)
                finally:
                    page.context.close()
            artwork(browser)
            print(f"{engine} 大事记与图标通过", flush=True)
            browser.close()


if __name__ == "__main__":
    main()
