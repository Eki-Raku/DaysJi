"""In-memory host and FastAPI integration. No email, model traffic, or device IO."""

import json
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

from server.app import create_app
from server.config import Settings
from server.tests.test_api import MODEL

html = Path("prototype/dist/大世记.html").resolve()
inbox = {}
requests = []
fragments = []
recovery = []
exports = []
clock = [2000000000.0]


def run(browser, client, store, width, login):
    pg = browser.new_page(
        viewport={"width": width, "height": 956 if width == 440 else 860},
        is_mobile=True,
        has_touch=True,
        timezone_id="Asia/Shanghai",
        locale="zh-CN",
        reduced_motion="reduce",
    )
    errors = []

    def native(m):
        op = m["op"]
        args = m.get("args", {})
        value = None
        if op == "load":
            value = {"ordinary": store.get("ordinary")}
        elif op == "unlock":
            value = {"vault": store.get("vault")}
        elif op == "updateCheck":
            value = {"available": False}
        elif op == "appearance":
            value = {"dark": False}
        elif op == "notificationTarget":
            value = {"id": None}
        elif op == "notifications":
            value = {"enabled": False}
        elif op == "save":
            store.update(args)
            assert "私密测试" not in args["ordinary"]
        elif op == "cloud":
            requests.append(args)
            assert not any(
                s in json.dumps(args, ensure_ascii=False) for s in ["私密测试", "test-only-key"]
            )
            r = client.post(
                "/v1/" + args["op"],
                json=args["body"],
                headers={"Authorization": "Bearer " + args["token"]} if args.get("token") else {},
            )
            if r.status_code != 200:
                print("API ERROR", args["op"], r.status_code)
                return {"ok": False, "error": str(r.json())}
            value = r.json()
        elif op == "exportRecords":
            output = json.loads(args["text"])
            assert len(output["records"]) == 1
            assert ("私密测试" in args["text"]) == args["private"]
            assert "test-only-key" not in args["text"]
            exports.append(args["private"])
        elif op == "inference":
            assert args["key"] == "test-only-key"
            if "text" in args:
                assert args["text"] == "今天给净水器换了滤芯"
                fragments.append(args["text"])
                value = {
                    "output": json.dumps(
                        {
                            "state": "fact",
                            "object": "净水器",
                            "tags": ["滤芯"],
                            "action": "换了",
                            "summary": "净水器换了滤芯",
                            "evidence": args["text"],
                        }
                    )
                }
            else:
                value = {"models": ["test-only-model"]}
        elif op not in ["theme", "lock"]:
            raise ValueError(op)
        return {"ok": True, "value": value}

    pg.set_default_timeout(9000)

    def checked(message):
        try:
            return native(message)
        except (AssertionError, KeyError, TypeError, ValueError) as error:
            errors.append(type(error).__name__)
            return {"ok": False, "error": "桥接测试断言失败"}

    pg.expose_function("bridge", checked)
    pg.add_init_script(
        "window.inflight=0;window.DaysJi={postMessage:s=>{const m=JSON.parse(s);inflight++;"
        "bridge(m).then(r=>window.daysjiReply({id:m.id,...r})).finally(()=>inflight--)}}"
    )
    pg.on("pageerror", lambda err: errors.append(str(err)))
    pg.route(
        "**/*",
        lambda route: (
            route.fulfill(path=html, content_type="text/html")
            if route.request.url == "https://daysji.invalid/"
            else route.abort()
        ),
    )
    pg.goto("https://daysji.invalid/")

    def finish():
        pg.wait_for_timeout(850)
        pg.wait_for_function("window.inflight===0")
        assert not errors, errors
        pg.close()

    def click(name):
        pg.get_by_text(name, exact=True).filter(visible=True).last.click()

    def button(name):
        pg.get_by_role("button", name=name, exact=True).last.click()

    def close():
        pg.locator("[data-layer=active] .sheet-top > .icon").first.click()

    def home():
        pg.wait_for_timeout(300)
        for _ in range(5):
            if not pg.locator("[data-layer=active]").count():
                break
            close()
            pg.wait_for_timeout(260)

    def read():
        return json.loads(store.get("ordinary", "{}"))

    def sign_in():
        button("设置")
        click("账号与同步")
        assert not pg.locator("[inputmode=email]").count()
        pg.get_by_role("button", name="使用 Google 登录").wait_for()
        button("使用邮箱登录")
        assert pg.evaluate("window.daysjiBack()")
        pg.wait_for_timeout(420)
        button("使用邮箱登录")
        pg.locator("[inputmode=email]").fill("journal@example.test")
        click("获取验证码")
        pg.get_by_text("验证码已发送", exact=False).wait_for()
        pg.locator("[autocomplete=one-time-code]").fill(inbox["journal@example.test"])
        click("验证并继续")
        click("合入此账号")
        pg.wait_for_timeout(1450)
        if read()["meta"].get("dirty"):
            button("设置")
            click("账号与同步")
            pg.wait_for_timeout(350)
            raise ValueError("not synced")
        print("sync OK", width)

    try:
        if login == "reopen":
            pg.get_by_text("第二端更新净水器滤芯", exact=True).first.wait_for()
            assert len(read()["data"]["entries"]) == 1
            print("reverse sync OK")
            entry_id = read()["data"]["entries"][0]["id"]
            click("第二端更新净水器滤芯")
            click("移入私密区")
            click("移入私密区")
            pg.get_by_role("button", name="设置", exact=True).wait_for()
            assert not read()["data"]["entries"]
            assert "第二端更新净水器滤芯" in store["vault"]
            assert "第二端更新净水器滤芯" not in store["ordinary"]
            button("设置")
            click("账号与同步")
            click("验证并继续私密同步")
            click("验证并继续")
            pg.get_by_text("这台设备已授权", exact=True).wait_for()
            pg.get_by_text("重试私密同步", exact=True).wait_for(state="hidden")
            pg.wait_for_timeout(1100)
            assert not read()["meta"].get("transfers")
            assert any(
                any(c.get("privacyTransfer") and c["id"] == entry_id for c in batch)
                and any(c["kind"] == "vault" for c in batch)
                for batch in (r["body"].get("changes", []) for r in requests if r["op"] == "sync")
            )
            finish()
            print("verified private conversion OK")
            return
        if login == "after_move":
            pg.get_by_role("button", name="设置", exact=True).wait_for()
            pg.wait_for_timeout(1800)
            assert not read()["data"]["entries"]
            assert "第二端更新净水器滤芯" not in store["ordinary"]
            button("设置")
            click("私密区")
            click("验证并打开")
            pg.get_by_text("第二端更新净水器滤芯", exact=True).first.wait_for()
            finish()
            print("private only after second client refresh OK")
            return
        if login == "first":
            button("记一条")
            button("手动录入")
            field = pg.get_by_placeholder("今天发生了什么？")
            field.fill("临时")
            field.fill("")
            close()
            pg.wait_for_timeout(320)
            assert not read().get("drafts")
            button("记一条")
            button("手动录入")
            field.fill("今天给净水器换了滤芯")
            icon = pg.locator('[aria-label^="选择图标，"]')
            icon.click()
            opts = pg.get_by_role("radio")
            assert opts.count() >= 9
            opts.nth(3).click()
            button("保存记录")
            pg.wait_for_timeout(500)
            assert read()["data"]["entries"][0].get("icon")
            print("composer OK")
            button("设置")
            click("外观")
            click("深色")
            pg.wait_for_timeout(100)
            assert read()["pref"]["theme"] == "深色"
            click("系统")
            home()
            button("提醒")
            click("新建计划")
            timebox = pg.locator("[aria-label=提醒时间]").bounding_box()
            print("time layout", width, timebox)
            assert timebox["width"] + timebox["x"] <= width and timebox["height"] <= 57
            home()
        sign_in()
        assert len(read()["data"]["entries"]) == 1
        if login == "first":
            button("设置")
            click("AI 服务")
            click("添加渠道")
            pg.get_by_placeholder("例如 个人服务").fill("隔离测试")
            pg.get_by_placeholder("https://api.example.com/v1").fill("https://model.invalid/v1")
            pg.locator("[data-layer=active] input[type=password]").fill("test-only-key")
            click("获取模型列表")
            pg.locator("[data-layer=active] select").select_option("test-only-model")
            click("保存并选用")
            pg.wait_for_timeout(250)
            assert read()["providers"]["items"][0]["model"] == "test-only-model"
            assert not fragments
            assert not pg.get_by_text("整理授权与历史记录", exact=True).count()
            click("允许使用本机所选渠道")
            click("允许")
            click("选择历史记录或重试")
            pg.locator("[data-layer=active]").get_by_text("今天给净水器换了滤芯", exact=False).click()
            click("通过 隔离测试 整理所选 1 条")
            pg.get_by_text("已整理 1 条", exact=False).first.wait_for()
            assert len(fragments) == 1 and read()["providers"]["results"][0]["status"] == "ready"
            click("允许使用本机所选渠道")
            pg.wait_for_timeout(250)
            assert not read()["providers"]["allowed"]
            print("channel consent OK")
            home()
            button("设置")
            click("私密区")
            click("验证并打开")
            button("记一条")
            pg.get_by_placeholder("今天发生了什么？").fill("私密测试")
            button("保存记录")
            pg.wait_for_timeout(1100)
            assert "私密测试" in store["vault"]
            button("锁定私密区")
            pg.wait_for_timeout(400)
        else:
            assert "test-only-key" not in store["ordinary"]
        button("设置")
        click("账号与同步")
        # 登录与注销共用 auth/code，同一邮箱的重发窗口在登录后仍有效。
        resend = pg.locator("[data-layer=active] details .email-code")
        resend.wait_for(state="attached")
        assert resend.is_disabled() and "秒后重发" in resend.text_content()
        click("私密同步与恢复")
        click("验证并继续")
        pw = pg.locator("[data-layer=active] input[type=password]")
        if login == "first":
            recovery.append(pg.locator("[data-layer=active] code").first.inner_text())
            pw.fill(recovery[0])
            click("预览要同步的私密资料")
        else:
            pw.fill("wrong")
            click("授权并预览资料")
            pg.get_by_text("恢复码不匹配", exact=False).wait_for()
            assert "私密测试" not in store.get("vault", "")
            pw.fill(recovery[0])
            click("授权并预览资料")
        click("确认所选资料并同步")
        pg.get_by_text("私密资料已加密同步", exact=True).wait_for()
        pg.wait_for_timeout(420)
        assert "私密测试" in store.get("vault", "")
        assert recovery[0] not in store["ordinary"]
        button("设置")
        click("私密区")
        click("验证并打开")
        pg.get_by_text("私密测试", exact=True).first.wait_for()
        pg.evaluate("window.daysjiEvent('background')")
        pg.wait_for_timeout(450)
        assert "私密测试" not in pg.locator("body").text_content()
        print("private OK", width)
        pg.evaluate("window.daysjiEvent('foreground')")
        if login == "first":
            button("设置")
            click("导出记录")
            click("导出普通记录")
            click("单独导出私密记录")
            click("验证并导出")
            pg.wait_for_timeout(400)
            assert exports == [False, True]
            print("export boundaries OK")
        else:
            click("今天给净水器换了滤芯")
            click("编辑")
            pg.get_by_placeholder("今天发生了什么？").fill("第二端更新净水器滤芯")
            button("保存修改")
            pg.wait_for_timeout(1800)
            assert not read()["meta"]["dirty"]
            home()
            click("第二端更新净水器滤芯")
            click("查看历史版本")
            pg.locator("[data-layer=active] article").get_by_text(
                "今天给净水器换了滤芯", exact=False
            ).first.wait_for()
            print("revision OK")
        finish()
    except BaseException:
        print("页面异常", errors)
        raise


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp, sync_playwright() as p:
        app = create_app(
            Settings(Path(temp) / "dev.db", (), model=MODEL),
            deliver=lambda email, code: inbox.update({email: code}),
            complete=lambda f: None,
            now=lambda: clock[0],
            start_worker=False,
        )
        browser = p.chromium.launch()
        with TestClient(app) as client:
            first = {}
            run(browser, client, first, 440, "first")
            clock[0] += 100
            second = {}
            run(browser, client, second, 393, "next")
            run(browser, client, first, 440, "reopen")
            run(browser, client, second, 393, "after_move")
        browser.close()
        print("OK", len(requests))
