"""验收已有构建产物：python3 prototype/tests/mobile_experience.py [chromium] [webkit]。"""

from datetime import date, datetime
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
      queueMicrotask(() => reply(id, {ok: true, value: {version: '0.1.9', build: '10', platform}}))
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


def keyboard_viewport(page):
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
    editor = page.locator(ACTIVE).locator(".sheet:has(.composer)")
    editor.wait_for()
    page.wait_for_function("!document.querySelector('[data-layer=active] .sheet').getAnimations().length")
    # On iOS the document pans 205px as the keyboard shrinks the usable area.
    layout = editor.evaluate("""sheet => {
        const viewport = window.visualViewport
        const old = sheet.clientHeight
        const height = document.documentElement.clientHeight - 414
        Object.defineProperties(viewport, {
            height: {configurable: true, value: height},
            offsetTop: {configurable: true, value: 205}
        })
        viewport.dispatchEvent(new Event('resize'))
        const box = sheet.getBoundingClientRect()
        const save = sheet.querySelector('.composer-submit').getBoundingClientRect()
        const fits = box.top >= 204 && save.bottom <= height + 206
        delete viewport.height
        delete viewport.offsetTop
        viewport.dispatchEvent(new Event('resize'))
        return [fits, sheet.clientHeight === old, getComputedStyle(sheet).marginBottom]
    }""")
    assert layout == [True, True, '0px'], layout


def voice_pack(page):
    page.evaluate(BRIDGE, "android")
    total = 77108721

    def status(state, received=0, error=None):
        return ok(dict(state=state, total=total, received=received, error=error))

    missing = status("missing")
    transfer = status("downloading", total // 3)
    queue(page, "voiceStart", fail("未授予麦克风权限"), *[fail("VOICE_PACK_REQUIRED")] * 4, ok())
    queue(page, "voiceStop", ok({"text": "完成"}))
    queue(page, "voicePackStatus", missing, missing, missing, *[transfer] * 10)
    queue(page, "voicePackDownload", status("failed", error="语音包下载失败，请重试"),
          transfer, transfer)
    queue(page, "voicePackCancel", missing)
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
    active = page.locator(ACTIVE)
    field = active.locator(".composer-textarea")
    field.fill("原文")
    field.evaluate("el => el.blur()")
    mic = button(active, "按住说话")
    dialog = active.locator(".voice-pack")
    note = active.locator(".voice-control [role=status]")

    def press():
        mic.click(trial=True)
        box = mic.bounding_box()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.mouse.down()

    def offer():
        press()
        expect(dialog).to_be_visible()
        page.mouse.up()
        expect(dialog).to_contain_text("77 MB")
        expect(field).to_have_value("原文")
        dialog.evaluate("el => Promise.allSettled(el.getAnimations().map(a => a.finished))")
        assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight + 1")

    press()
    expect(note).to_contain_text("未授予麦克风权限")
    page.mouse.up()
    assert not calls(page, "voicePackStatus")
    offer()
    button(dialog, "取消").tap()
    expect(dialog).to_have_count(0)
    offer()
    page.evaluate("window.daysjiBack()")
    expect(dialog).to_have_count(0)
    assert not calls(page, "voicePackDownload")
    page.evaluate("document.querySelector('.app').classList.add('dark')")
    offer()
    button(dialog, "下载 · 77 MB").tap()
    expect(dialog).to_contain_text("语音包下载失败")
    button(dialog, "重试").tap()
    expect(dialog.get_by_role("progressbar")).to_have_attribute("aria-valuenow", "33")
    button(dialog, "取消下载").tap()
    expect(dialog).to_have_count(0)
    expect(note).to_have_text("已取消下载")
    queue(page, "voicePackStatus", missing, status("ready", total))
    offer()
    button(dialog, "下载 · 77 MB").tap()
    expect(dialog).to_have_count(0)
    expect(note).to_contain_text("已就绪")
    assert len(calls(page, "voiceStart")) == 5
    assert len(calls(page, "voicePackDownload")) == 3
    expect(field).to_have_value("原文")
    press()
    expect(active.locator(".voice-control")).to_have_attribute("data-phase", "recording")
    page.mouse.up()
    expect(field).to_have_value("原文完成")


def voice(page):
    page.clock.install()
    page.evaluate(BRIDGE, "android")
    queue(page, "voiceStart", ok(), ok(), fail("未授予麦克风权限"), ok(), ok(), ok())
    queue(page, "voiceStop", ok({"text": "语音"}), {"hold": True}, {"hold": True})
    queue(page, "voiceCancel", ok(), ok(), ok(), ok())
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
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

    save = page.locator(ACTIVE).locator(".composer-submit")
    # Measure only the recording transition. The sheet entrance also scales its contents.
    save.evaluate("""async el => {
        const sheet = el.closest('.sheet')
        const entering = sheet.getAnimations().concat(sheet.parentElement.getAnimations(), el.getAnimations())
        await Promise.allSettled(entering.filter(a => a.effect.getTiming().iterations !== Infinity)
            .map(a => a.finished))
    }""")
    def save_inset():
        return save.evaluate("el=>el.closest('.sheet').getBoundingClientRect().bottom-el.getBoundingClientRect().bottom")
    before = save_inset()
    x, y = press()
    phase("recording")
    assert abs(save_inset() - before) < 1, ("按下时保存按钮不能跳到声波上方", before, save_inset())
    overlay = page.get_by_role("dialog", name="语音录入")
    expect(overlay).to_be_visible()
    assert overlay.bounding_box() == dict(x=0, y=0, **page.viewport_size)
    page.clock.fast_forward(1_100)
    expect(overlay.get_by_role("timer")).to_have_text("00:01")
    bars = overlay.locator(".recording-wave i")
    page.evaluate("""() => {
      const sample = session => window.dispatchEvent(
        new CustomEvent('daysji-voice-level', {detail: {session,level:.75}})
      )
      sample(window.experience.calls.find(c => c.op === 'voiceStart').args.session)
      sample("stale")
    }""")
    def preview(text, stale=False):
        page.evaluate("""([text, stale]) => {
          const session = stale ? "stale" : window.experience.calls.find(c => c.op === 'voiceStart').args.session
          window.dispatchEvent(new CustomEvent('daysji-voice-partial', {detail: {session, text}}))
        }""", [text, stale])

    preview("语")
    expect(field).to_have_value("前语后")
    preview("语音测试")
    preview("旧会话", stale=True)
    expect(field).to_have_value("前语音测试后")
    expect(bars.last).to_have_css("height", "37px")
    expect(bars.nth(-2)).to_have_css("height", "4px")
    page.mouse.move(x, y - 70)
    phase("discard")
    expect(overlay).to_contain_text("松开取消")
    expect(field).to_have_value("前后")
    page.mouse.move(x, y - 12)
    phase("recording")
    expect(field).to_have_value("前语音测试后")
    page.mouse.up()
    expect(overlay).to_have_count(0)
    expect(field).to_have_value("前语音后")
    assert field.evaluate("el => document.activeElement !== el"), "语音回填后不应自动聚焦拉起键盘"

    # A second hold without refocusing should keep inserting at the previous caret (3).
    queue(page, "voiceStart", ok(), ok(), fail("未授予麦克风权限"), ok(), ok(), ok())
    queue(page, "voiceStop", ok({"text": "二"}), {"hold": True}, {"hold": True})
    queue(page, "voiceCancel", ok(), ok(), ok(), ok())
    press()
    phase("recording")
    page.mouse.up()
    expect(overlay).to_have_count(0)
    expect(field).to_have_value("前语音二后")
    assert field.evaluate("el => document.activeElement !== el"), "连续语音回填后不应自动聚焦拉起键盘"

    x, y = press()
    phase("recording")
    page.mouse.move(x, y - 70)
    phase("discard")
    page.mouse.up()
    expect(control.get_by_role("status")).to_have_text("已取消")
    page.clock.fast_forward(3_000)
    expect(control.get_by_role("status")).to_have_text("已取消")
    page.clock.fast_forward(1_200)
    expect(control.get_by_role("status")).to_have_count(0)
    expect(field).to_have_value("前语音二后")

    press()
    expect(control.get_by_role("status")).to_have_text("未授予麦克风权限")
    page.mouse.up()
    phase("idle")
    expect(field).to_have_value("前语音二后")

    # 锁定发生在仍按住时，迟到的识别回执则分别覆盖锁定和超时。
    press()
    phase("recording")
    page.evaluate("window.daysjiEvent('background')")
    phase("idle")
    page.mouse.up()
    expect(field).to_have_value("前语音二后")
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
        expect(field).to_have_value("前语音二后")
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
    expect(field).to_have_value("前语音二后")

    # The first system back/Escape cancels the take without dismissing the composer.
    queue(page, "voiceStart", ok(), ok())
    queue(page, "voiceCancel", ok(), ok())
    for via_keyboard in [False, True]:
        press()
        phase("recording")
        if via_keyboard:
            page.keyboard.press("Escape")
        else:
            assert page.evaluate("window.daysjiBack()")
        phase("idle")
        page.mouse.up()
        expect(field).to_have_value("前语音二后")
        expect(overlay).to_have_count(0)

    recorded = calls(page, "voiceStart", "voiceStop", "voiceCancel")
    expected = [
        ["voiceStart", "voiceStop"], ["voiceStart", "voiceStop"], ["voiceStart", "voiceCancel"],
        ["voiceStart"], ["voiceStart", "voiceCancel"], ["voiceStart", "voiceStop", "voiceCancel"],
        ["voiceStart", "voiceStop", "voiceCancel"], ["voiceStart", "voiceCancel"],
        ["voiceStart", "voiceCancel"], ["voiceStart", "voiceCancel"],
    ]
    assert [call["op"] for call in recorded] == [op for take in expected for op in take], "语音桥调用顺序错误"
    sessions = set()
    offset = 0
    for take in expected:
        ids = {call["args"]["session"] for call in recorded[offset:offset + len(take)]}
        assert len(ids) == 1 and all(ids) and not sessions.intersection(ids), "录音会话关联错误"
        sessions.update(ids)
        offset += len(take)

    # Audio focus can be lost with the finger still down. Never wait for release.
    queue(page, "voiceStart", ok(), ok())
    queue(page, "voiceStop", ok({"text": "重录"}))
    before_call = field.input_value()
    press()
    phase("recording")
    interrupted = calls(page, "voiceStart")[-1]["args"]["session"]
    def event(name, text=""):
        page.evaluate("""([name, session, text]) =>
          window.dispatchEvent(new CustomEvent('daysji-voice-' + name, {detail:{session, text}}))""",
          [name, interrupted, text])
    event("partial", "预览")
    event("interrupted")
    phase("idle")
    expect(field).to_have_value(before_call)
    page.mouse.up()
    mic.evaluate("el => el.addEventListener('pointerdown', e => window.testPointer = e.pointerId, {once:true})")
    press()
    phase("recording")
    event("interrupted")
    event("partial", "迟到结果")
    phase("recording")
    # WKWebView can deliver the release to the overlay before capture is lost.
    stops = len(calls(page, "voiceStop"))
    overlay.locator(".recording-mic").evaluate("""el => el.dispatchEvent(
        new PointerEvent('pointerup', {bubbles:true, pointerId:window.testPointer}))""")
    phase("idle")
    page.mouse.up()
    assert len(calls(page, "voiceStop")) == stops + 1
    assert field.input_value().replace("重录", "") == before_call and field.input_value().count("重录") == 1

    # On small screens a translucent overlay alone can still hide the last line.
    page.set_viewport_size(dict(width=320, height=568))
    field.fill("上一段。\n" * 32 + "仍可读到末行。")
    queue(page, "voiceStart", ok())
    queue(page, "voiceCancel", ok())
    x, y = press()
    phase("recording")
    page.wait_for_function("""() => {
      const el = document.querySelector('.composer-textarea')
      return el.scrollHeight - el.scrollTop <= el.clientHeight + 1
    }""")
    bounds = field.bounding_box()
    meter = overlay.locator(".recording-meter").bounding_box()
    assert bounds["height"] >= 64 and bounds["y"] + bounds["height"] < meter["y"]
    assert meter["y"] > page.viewport_size["height"] / 2
    page.mouse.move(x, y - 100)
    page.mouse.up()
    phase("idle")
    assert field.input_value().endswith("仍可读到末行。")


def recording_motion(page):
    page.evaluate(BRIDGE, "android")
    queue(page, "voiceStart", ok(), ok())
    queue(page, "voiceCancel", ok(), ok())
    active = page.locator(ACTIVE)
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
    field = active.locator(".composer-textarea")
    field.fill("保留原文")
    field.blur()
    mic = button(active, "按住说话")
    mic.wait_for()
    page.wait_for_timeout(500)
    box = mic.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    mic.evaluate("el => el.onpointerdown = e => window.micPointer = e.pointerId")
    page.mouse.move(x, y)
    page.mouse.down()
    base = page.locator(".recording-wash-base")
    red = page.locator(".recording-wash-discard")
    expect(base).to_be_visible()
    assert base.evaluate("""el => {
      const anim = el.getAnimations().find(a => a.animationName === 'voice-wash-rise')
      if (!anim) return false
      anim.pause()
      anim.currentTime = 140
      const rise = new DOMMatrix(getComputedStyle(el).transform).m42
      anim.finish()
      return rise > 0 && rise < el.offsetHeight
    }""")
    page.mouse.move(x, y - 90)
    expect(active.locator(".voice-control")).to_have_attribute("data-phase", "discard")
    assert red.evaluate("""el => {
      const cover = el.getAnimations().find(a => a.transitionProperty === 'transform')
      if (!cover) return false
      cover.pause()
      cover.currentTime = 160
      const rise = new DOMMatrix(getComputedStyle(el).transform).m42
      cover.finish()
      return rise > 0 && rise < el.offsetHeight
    }""")
    page.mouse.move(x, y)
    expect(red).to_have_css("opacity", "0")
    mic.evaluate("el => el.dispatchEvent(new PointerEvent('pointercancel', {pointerId:window.micPointer,bubbles:true}))")
    page.mouse.up()
    status = active.locator(".voice-control [role=status]")
    expect(status).to_have_text("语音输入已中断")
    expect(status).to_be_hidden(timeout=5000)
    button(active, "关闭").tap()
    panel = active.locator(".composer-dialog")
    expect(panel).to_have_css("animation-name", "composer-rise")
    panel.get_by_text("继续编辑", exact=True).tap()
    expect(panel).to_have_count(0)
    expect(field).to_have_value("保留原文")
    page.emulate_media(reduced_motion="reduce")
    button(active, "关闭").tap()
    expect(panel).to_have_css("animation-name", "none")


def capture_and_login(page):
    page.evaluate(BRIDGE, "android")
    page.emulate_media(reduced_motion="reduce")
    panel = page.locator(ACTIVE)
    for dismiss in ("Escape", "backdrop", "toggle"):
        button(page, "记一条").tap()
        if dismiss == "Escape":
            page.keyboard.press("Escape")
        elif dismiss == "backdrop":
            page.touchscreen.tap(24, 60)
        else:
            button(page, "收起录入方式").tap()
        expect(button(page, "手动录入")).to_be_hidden()
    button(page, "记一条").tap()
    button(page, "手动录入").tap()
    expect(panel.get_by_text("识别纸质笔记")).to_have_count(0)
    expect(button(panel, "保存记录")).to_be_disabled()
    date_button = panel.locator("button.composer-date")
    original = date_button.inner_text()
    assert "年" in original and "日" in original and "具体日" not in original
    date_button.tap()
    picker = panel.get_by_role("dialog", name="发生日期")
    button(picker, "仅年月").tap()
    assert page.evaluate("window.daysjiBack()")
    expect(date_button).to_have_text(original)
    date_button.tap()
    picker.locator("input[type=date]").fill("2024-02-29")
    button(picker, "完成").tap()
    expect(date_button).to_have_text("2024年2月29日")
    date_button.tap()
    picker.locator("input[type=date]").fill(date.today().isoformat())
    button(picker, "完成").tap()
    button(panel, "标签").tap()
    tags = panel.get_by_role("dialog", name="标签与对象")
    tags.get_by_label("标签", exact=True).fill("日常")
    assert page.evaluate("window.daysjiBack()")
    button(panel, "标签").tap()
    expect(tags.get_by_label("标签", exact=True)).to_have_value("日常")
    tags.get_by_label("标签", exact=True).fill("")
    button(tags, "完成").tap()
    for width, height, zoom in ((376, 844, 100), (320, 640, 200), (320, 368, 100)):
        page.set_viewport_size(dict(width=width, height=height))
        page.evaluate("n => document.documentElement.style.fontSize=n+'%'", zoom)
        assert panel.locator(".composer-scroll").evaluate("e=>e.scrollWidth<=e.clientWidth")
        bounds = button(panel, "保存记录").bounding_box()
        assert bounds["height"] >= 48 and bounds["y"] + bounds["height"] <= height
        if width == 376:
            date_box = panel.locator(".composer-date").bounding_box()
            icon = panel.locator(".composer-icon-trigger").bounding_box()
            assert date_box["y"] == icon["y"] and date_box["height"] == icon["height"]
    button(panel, "关闭").tap()
    page.set_viewport_size(dict(width=320, height=640))
    button(page, "设置").tap()
    panel.get_by_text("账号与同步", exact=True).tap()
    expect(panel.locator("input")).to_have_count(0)
    expect(panel.locator(".sheet-top h2")).to_have_text("登录")
    expect(panel.locator(".sheet-scroll")).to_have_text("使用 Google 登录使用邮箱登录")
    queue(page, "googleAuth", fail("已取消 Google 登录"))
    button(panel, "使用 Google 登录").tap()
    expect(panel.get_by_role("status")).to_contain_text("已取消 Google 登录")
    button(panel, "使用邮箱登录").tap()
    expect(panel.locator("[inputmode=email]")).to_be_visible()
    expect(button(panel, "使用 Google 登录")).to_have_count(0)
    assert page.evaluate("window.daysjiBack()")
    expect(button(panel, "使用 Google 登录")).to_be_visible()
    expect(panel.locator("input")).to_have_count(0)


def email_countdown(page):
    page.clock.install()
    page.evaluate(BRIDGE, "android")
    queue(page, "cloud", {"hold": True}, fail("发送失败，请重试"), ok({}))
    panel = page.locator(ACTIVE)
    button(page, "设置").tap()
    panel.get_by_text("账号与同步", exact=True).tap()
    button(panel, "使用邮箱登录").tap()
    address = panel.locator("[inputmode=email]")
    send = panel.locator(".email-code")
    address.fill("Reader@example.test")
    expect(send).to_be_enabled()
    send.evaluate("e => Promise.allSettled(e.getAnimations().map(a => a.finished))")
    before = send.evaluate("e => [e.offsetWidth, getComputedStyle(e).backgroundColor]")
    send.evaluate("e => { e.click(); e.click() }")
    expect(send).to_be_disabled()
    expect(send).to_have_text("60 秒后重发")
    assert len(calls(page, "cloud")) == 1
    assert calls(page, "cloud")[0]["args"]["body"]["email"] == "reader@example.test"
    page.evaluate("window.experience.finish('cloud', {})")
    expect(panel.get_by_role("status")).to_contain_text("验证码已发送")
    page.clock.fast_forward(2_000)
    send.evaluate("e => Promise.allSettled(e.getAnimations().map(a => a.finished))")
    after = send.evaluate("e => [e.offsetWidth, getComputedStyle(e).backgroundColor]")
    assert before[0] == after[0] and before[1] != after[1], (before, after)
    assert 56 <= int(send.inner_text().split()[0]) <= 58
    panel.locator("[autocomplete=one-time-code]").fill("123456")
    expect(button(panel, "验证并继续")).to_be_enabled()
    address.fill("other@example.test")
    expect(send).to_be_enabled()
    expect(panel.get_by_role("status")).to_have_count(0)
    send.tap()
    expect(panel.get_by_role("status")).to_contain_text("发送失败")
    expect(send).to_be_enabled()
    assert page.evaluate("window.daysjiBack()")
    button(panel, "使用邮箱登录").tap()
    address.fill("reader@example.test")
    expect(send).to_be_disabled()
    page.set_viewport_size(dict(width=320, height=640))
    page.evaluate("document.documentElement.style.fontSize = '200%'")
    assert panel.locator(".login-address").evaluate("e => e.scrollWidth <= e.clientWidth")
    # App 在后台挂起，系统时间前进，计时器没有执行。
    page.clock.set_system_time(datetime.fromtimestamp(page.evaluate("Date.now() / 1000") + 60))
    page.evaluate("window.dispatchEvent(new Event('daysji-resume'))")
    expect(send).to_have_text("获取验证码")
    expect(send).to_be_enabled()
    send.tap()
    expect(send).to_be_disabled()
    expect(panel.get_by_role("status")).to_contain_text("验证码已发送")
    assert len(calls(page, "cloud")) == 3
    page.clock.fast_forward(60_000)
    expect(send).to_be_enabled()


def about(page, platform):
    if platform == "ios":
        page.add_init_script(f"({BRIDGE})('ios')")
        page.reload()
    else:
        page.evaluate(BRIDGE, "android")
    active = page.locator(ACTIVE)
    button(page, "设置").tap()
    active.get_by_text("关于大世记", exact=True).tap()
    expect(active.get_by_text("版本 0.1.9 (10)", exact=True)).to_be_visible()
    release = dict(available=True, version="9.0.0", notes="## 这次更新\r\n模拟更新说明\r\n## 安装\r\n安装细节", size=2_097_152)
    queue(page, "updateCheck", ok({"available": False, "unpublished": True}), fail("模拟检查失败"),
          ok(dict(release, skipped=True)))
    before_checks = len(calls(page, "updateCheck"))
    check = button(active, "检查更新")
    status = active.locator(".version-check [role=status]")
    check.tap()
    expect(status).to_have_text("暂无可用公开版本")
    check.tap()
    expect(status).to_have_text("模拟检查失败")
    check.tap()
    dialog = page.get_by_role("dialog", name="发现新版本")
    expect(dialog).to_contain_text("模拟更新说明")
    checks = calls(page, "updateCheck")[before_checks:]
    assert [c["args"] for c in checks] == [{"automatic": False}] * 3, checks
    expect(dialog).not_to_contain_text("安装细节")
    if platform == "ios":
        for name in ("下载", "安装"):
            control = button(dialog, name)
            expect(control).to_have_attribute("aria-disabled", "true")
            control.tap(force=True)
            expect(dialog.get_by_role("status")).to_have_text("iOS 端暂不支持该功能")
        assert not calls(page, "updateDownload", "updateInstall", "updateSettings")
        queue(page, "updateSkip", ok())
        button(dialog, "跳过此版本").tap()
        expect(dialog).to_have_count(0)
        assert calls(page, "updateSkip")[-1]["args"] == {"version": "9.0.0"}
        return

    queue(page, "updateDownload", fail("模拟下载失败"), {"hold": True})
    queue(page, "updateProgress", ok({"received": 1, "total": 2}))
    button(dialog, "下载").tap()
    expect(dialog.get_by_role("status")).to_have_text("模拟下载失败")
    button(dialog, "下载").tap()
    expect(button(dialog, "下载中 50%")).to_be_disabled()
    queue(page, "updateProgress", ok({"received": 2, "total": 2}))
    expect(button(dialog, "校验安装包…")).to_be_disabled()
    page.evaluate("window.experience.finish('updateDownload', {status: 'ready'})")
    install = button(dialog, "安装")
    expect(install).to_be_enabled()
    assert not calls(page, "updateInstall", "updateSettings")
    queue(page, "updateInstall", ok({"status": "permission"}), ok({"status": "launched"}), ok({"status": "missing"}))
    queue(page, "updateSettings", ok())
    install.tap()
    button(dialog, "打开安装权限设置").tap()
    queue(page, "updateCheck", ok(dict(release, ready=True, skipped=True)))
    page.evaluate("window.daysjiEvent('background'); window.daysjiEvent('foreground')")
    expect(install).to_be_enabled()
    assert len(calls(page, "updateInstall")) == 1
    install.tap()
    expect(install).to_be_enabled()
    install.tap()
    expect(button(dialog, "下载")).to_be_enabled()
    assert all(c["args"] == {"version": "9.0.0"} for c in calls(page, "updateDownload", "updateInstall"))
    assert page.evaluate("window.daysjiBack()")
    expect(dialog).to_have_count(0)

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
    expect(active.get_by_text("提交反馈需要登录 GitHub。", exact=True)).to_be_visible()
    queue(page, "openProject", fail("模拟无法打开"), ok(), ok())
    active.get_by_text("提交反馈", exact=True).tap()
    expect(active.get_by_role("alert")).to_contain_text("浏览器未能打开，请复制地址访问。")
    active.get_by_text("查看项目主页", exact=True).tap()
    back()
    back()
    active.get_by_text("更新记录", exact=True).tap()
    expect(active.locator("h2").filter(has_text="0.1.9")).to_have_count(1)
    expect(active).not_to_contain_text("0.1.8")
    expect(active).to_contain_text("· 记录较多时，保存更快，同步更稳定。")
    expect(active).to_contain_text("· 保留本机旧版私密资料，清理前需确认。")
    expect(active).not_to_contain_text("GPL-2.0")
    active.get_by_text("在 GitHub 查看所有版本", exact=True).tap()
    assert [c["args"] for c in calls(page, "openProject")] == [
        {"page": "issues"}, {"page": "repository"}, {"page": "releases"},
    ], "外链桥仅允许传入项目页标识"
    assert page.evaluate("window.experience.browserOpens === 0"), "外链绕过了原生桥"


def update_minimized(page):
    page.evaluate(BRIDGE, "android")
    active = page.locator(ACTIVE)
    button(page, "设置").tap()
    about = active.get_by_text("关于大世记", exact=True)
    about.tap()
    check = button(active, "检查更新")
    check.wait_for()
    page.wait_for_timeout(520)
    row = active.get_by_text("更新记录", exact=True)
    origin = (check.bounding_box(), row.bounding_box())
    queue(page, "updateCheck", ok({"available": False}))
    check.tap()
    latest = button(active, "已是最新版本")
    expect(latest).to_be_disabled()
    page.wait_for_timeout(380)
    assert (latest.bounding_box(), row.bounding_box()) == origin, "检查结果改变了关于页布局"
    button(active, "返回").tap()
    about.tap()
    expect(check).to_be_enabled()
    release = dict(available=True, version="9.0.0", notes="更新体验", size=2_097_152)
    queue(page, "updateCheck", ok(release))
    queue(page, "updateDownload", {"hold": True})
    queue(page, "updateProgress", ok({"received": 1, "total": 4}))
    check.tap()
    dialog = page.get_by_role("dialog", name="发现新版本")
    download = button(dialog, "下载")
    download.wait_for()
    page.wait_for_timeout(320)
    start = download.bounding_box()
    download.tap()
    partial = button(dialog, "下载中 25%")
    expect(partial).to_be_disabled()
    assert partial.bounding_box() == start
    button(dialog, "在后台下载").tap()
    expect(dialog).to_have_count(0)
    queue(page, "updateProgress", ok({"received": 3, "total": 4}))
    inline = button(active, "下载中 75%")
    expect(inline).to_be_disabled()
    assert (inline.bounding_box(), row.bounding_box()) == origin
    button(active, "返回").tap()
    about.tap()
    expect(inline).to_be_disabled()
    page.evaluate("window.experience.finish('updateDownload', {status:'ready'})")
    install = button(active, "安装")
    expect(install).to_be_enabled()
    queue(page, "updateInstall", ok({"status": "permission"}), ok({"status": "launched"}))
    queue(page, "updateSettings", ok())
    install.tap()
    button(active, "打开安装权限设置").tap()
    queue(page, "updateCheck", ok(dict(release, ready=True)))
    page.evaluate("window.daysjiEvent('background'); window.daysjiEvent('foreground')")
    expect(install).to_be_enabled()
    install.tap()
    assert len(calls(page, "updateDownload")) == 1 and len(calls(page, "updateInstall")) == 2
    expect(dialog).to_have_count(0)


def automatic_updates(page):
    page.wait_for_function("window.initialCheck === true")
    page.evaluate(BRIDGE, "android")
    version = dict(available=True, version="2.0.0", notes="新的功能" * 200)
    queue(page, "updateCheck", fail("断网"), ok(version), ok(dict(version, skipped=True)),
          ok(dict(version, version="2.0.1")))
    queue(page, "updateSkip", ok())
    dialog = page.get_by_role("dialog", name="发现新版本")

    def resume():
        count = len(calls(page, "updateCheck"))
        page.evaluate("window.daysjiEvent('background'); window.daysjiEvent('foreground')")
        page.wait_for_function("n => experience.calls.filter(c => c.op === 'updateCheck').length === n + 1", arg=count)

    resume()
    expect(dialog).to_have_count(0)
    resume()
    expect(dialog).to_contain_text("2.0.0")
    page.set_viewport_size(dict(width=320, height=640))
    assert dialog.evaluate("d => d.scrollWidth <= d.clientWidth && d.scrollHeight <= d.clientHeight")
    button(dialog, "跳过此版本").tap()
    expect(dialog).to_have_count(0)
    resume()
    expect(dialog).to_have_count(0)
    resume()
    expect(dialog).to_contain_text("2.0.1")
    button(dialog, "稍后再说").tap()
    expect(dialog).to_have_count(0)
    assert [c["args"] for c in calls(page, "updateCheck")] == [{"automatic": True}] * 4
    assert [item["args"] for item in calls(page, "updateSkip")] == [{"version": "2.0.0"}]
    assert not calls(page, "updateDownload", "updateInstall")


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
        cover = button(active, "更换封面图标")
        expect(cover).to_be_visible()
        cover.scroll_into_view_if_needed()
        cover.tap()
        picker = page.get_by_role("dialog", name="选择封面图标")
        picker.get_by_label("米饭", exact=True).tap()
        button(picker, "保存图标").tap()
        expect(cover).to_have_attribute("aria-description", "米饭")
        button(active, "返回").tap()
        expect(index.locator(".issue-row").last.locator(".entry-sticker")).to_be_visible()
        index.locator(".issue-row").last.tap()
        expect(cover).to_have_attribute("aria-description", "米饭")
        cover.tap()
        picker.get_by_label("自动", exact=True).tap()
        button(picker, "保存图标").tap()
        expect(cover).to_have_attribute("aria-description", "自动")
        button(active, "返回").tap()
        button(page, "年度").tap()
        expect(index.locator(".issue-cover")).to_contain_text("12 条入选")
        button(page, "记一条").tap()
        button(page, "手动录入").tap()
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
                ("录入与登录入口", capture_and_login),
                ("邮箱验证码倒计时", email_countdown),
                ("语音", voice),
                ("离线语音包", voice_pack),
                ("语音过渡、打断和退出编辑", recording_motion),
                ("键盘平移和收起", keyboard_viewport),
                ("自动检查与跳过版本", automatic_updates),
                ("检查不跳动与后台下载", update_minimized),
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
