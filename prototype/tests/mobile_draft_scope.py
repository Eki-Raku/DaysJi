"""After npm run build: python3 -B tests/mobile_draft_scope.py [chromium] [webkit]."""

import json
import sys

from playwright.sync_api import expect, sync_playwright

from mobile_ui import ACTIVE, HTML, button


DRAFT = "草稿目标切换测试"
PRIVATE_DRAFT = "已有私密草稿测试"
SOURCE = dict(id="ordinary-source", date="2026-01-01", time="09:00",
              text="普通续记来源", tags=[], object="", action="")
CHAIN = dict(id="ordinary-chain", name="普通续记链", ids=[SOURCE["id"]], manual=True)


def shelf(entries=(), chains=(), drafts=()):
    return dict(data=dict(entries=list(entries), chains=list(chains), plans=[]),
                pref=dict(theme="系统", omitted=[]), drafts=list(drafts))


URL = "https://daysji.invalid/"


def open_page(browser):
    page = browser.new_page(viewport={"width": 393, "height": 852}, locale="zh-CN",
                            is_mobile=True, has_touch=True, reduced_motion="reduce")
    page.route("**/*", lambda route: route.fulfill(path=HTML, content_type="text/html")
               if route.request.url == URL else route.abort())
    return page


def start_write(page, *, vault=False):
    button(page, "记一条").tap()
    if not vault:
        button(page, "手动录入").tap()
    layer = page.locator(ACTIVE)
    expect(layer).to_have_attribute("data-page", "write")
    return layer


def close(layer):
    layer.locator(".sheet-top > .icon").tap()


def keep(layer):
    close(layer)
    button(layer.get_by_role("dialog", name="留作草稿？"), "留作草稿").tap()
    expect(layer).to_have_count(0)


def delete(layer):
    button(layer, "删除草稿").tap()
    button(layer.get_by_role("dialog", name="删除草稿？"), "删除草稿").tap()
    expect(layer).to_have_count(0)


def set_background(page, *, native):
    if native:
        page.evaluate("window.daysjiEvent('background'); window.daysjiEvent('foreground')")
    else:
        page.evaluate("""() => {
          Object.defineProperty(document, 'hidden', { configurable: true, value: true })
          document.dispatchEvent(new Event('visibilitychange'))
          delete document.hidden
          document.dispatchEvent(new Event('visibilitychange'))
        }""")


class Host:
    def __init__(self, platform):
        draft = dict(SOURCE, id="draft-from-ordinary", text=DRAFT, source=SOURCE["id"],
                     draftRemind=True, draftChain=CHAIN["id"])
        self.ordinary = shelf([SOURCE], [CHAIN], [draft])
        self.session = dict(userId="test", deviceId="test-device", token="mock-token", email="test@example.invalid")
        self.ordinary["session"] = self.session
        self.ordinary["providers"] = dict(active="mock", allowed=True, queue=[], items=[dict(
            id="mock", name="模拟渠道", base="https://model.invalid/v1", key="mock", model="mock")])
        self.vault = dict(byOwner={"test": shelf(drafts=[dict(SOURCE, id="draft-from-private",
                                                            text=PRIVATE_DRAFT, private=True)])})
        self.unlocked = False
        self.deny_unlock = False
        self.fail_save = False
        self.operations = []
        self.cloud = []
        self.remote = {}
        self.unexpected = []
        self.platform = platform

    def __call__(self, message):
        op, args = message["op"], message["args"]
        self.operations.append(op)
        value = None
        if op == "load":
            value = dict(ordinary=json.dumps(self.ordinary))
        elif op == "unlock":
            if self.deny_unlock:
                self.deny_unlock = False
                return dict(ok=False, error="已取消验证")
            self.unlocked = True
            value = dict(vault=json.dumps(self.vault))
        elif op == "lock":
            self.unlocked = False
        elif op == "save":
            vault = args.get("vault")
            if vault is not None and not self.unlocked:
                self.unexpected.append("未经解锁的私密写入")
                return dict(ok=False, error="请先解锁私密区")
            if vault is not None and self.fail_save:
                self.fail_save = False
                return dict(ok=False, error="模拟私密写入失败")
            self.ordinary = json.loads(args["ordinary"])
            if vault is not None:
                self.vault = json.loads(vault)
        elif op == "cloud":
            self.cloud.append(args)
            if args["op"] == "me":
                value = dict(self.session, ai=False, configured=False, devices=[])
            elif args["op"] == "sync":
                for change in args["body"].get("changes", []):
                    key = (change["kind"], change["id"])
                    self.remote[key] = dict(change, version=self.remote.get(key, {}).get("version", 0) + 1)
                value = dict(items=list(self.remote.values()), conflicts=[])
            elif args["op"] == "ai/results":
                value = dict(items=[])
            else:
                self.unexpected.append(args["op"])
                return dict(ok=False, error=f"意外的云端操作：{args['op']}")
        elif op == "updateCheck":
            value = dict(available=False)
        elif op == "appInfo":
            value = dict(version="0.1.9", build="10", platform=self.platform)
        elif op == "appearance":
            value = dict(dark=False)
        elif op == "notificationTarget":
            value = dict(id=None)
        elif op == "notifications":
            value = dict(enabled=False)
        elif op != "theme":
            self.unexpected.append(op)
            return dict(ok=False, error=f"意外调用：{op}")
        return dict(ok=True, value=value)


def native_case(browser, platform):
    host = Host(platform)
    page = open_page(browser)
    page.expose_function("mockHost", host)
    page.add_init_script(f"""(() => {{
      const dispatch = msg => window.mockHost(msg).then(reply => window.daysjiReply({{id: msg.id, ...reply}}));
      if ({json.dumps(platform)} === 'ios') window.webkit = {{ messageHandlers: {{ daysji: {{ postMessage: dispatch }} }} }};
      else window.DaysJi = {{ postMessage: raw => dispatch(JSON.parse(raw)) }};
    }})()""")
    try:
        page.goto(URL)
        layer = start_write(page)
        field = layer.locator(".composer-textarea")
        expect(field).to_have_value(DRAFT)
        expect(layer.locator(".composer-chain-chip")).to_contain_text(CHAIN["name"])
        expect(button(layer, "提醒")).to_have_attribute("aria-pressed", "true")
        button(layer, "普通").tap()
        expect(button(layer, "私密")).to_be_visible()
        expect(layer.locator(".composer-overlay")).to_have_count(0)
        expect(layer.locator(".composer-chain-chip")).to_have_count(0)
        set_background(page, native=True)
        expect(field).to_have_value(DRAFT)
        button(layer, "私密").tap()
        expect(layer.locator(".composer-chain-chip")).to_contain_text(CHAIN["name"])
        expect(button(layer, "提醒")).to_have_attribute("aria-pressed", "true")
        button(layer, "普通").tap()
        keep(layer)
        assert "unlock" not in host.operations
        stored, = host.ordinary["drafts"]
        assert stored["draftPrivate"] is True and not stored.get("private"), stored
        assert [entry["id"] for entry in host.ordinary["data"]["entries"]] == [SOURCE["id"]]

        page.reload()
        button(page, "搜索").tap()
        layer.get_by_role("searchbox").fill(DRAFT)
        expect(layer.get_by_text("没有匹配的记录")).to_be_visible()
        close(layer)
        start_write(page)
        expect(button(layer, "私密")).to_be_visible()
        expect(field).to_have_value(DRAFT)
        assert "unlock" not in host.operations

        host.deny_unlock = True
        button(layer, "保存记录").tap()
        expect(layer.get_by_role("alert")).to_contain_text("已保留当前内容")
        expect(field).to_have_value(DRAFT)
        assert host.ordinary["drafts"] == [stored]
        host.fail_save = True
        button(layer, "重试").tap()
        expect(layer.get_by_role("alert")).to_contain_text("已保留当前内容")
        expect(field).to_have_value(DRAFT)
        assert host.ordinary["drafts"] == [stored]
        retries = len(host.operations)
        button(layer, "重试").tap()
        expect(layer).to_have_count(0)
        last_unlock = host.operations.index("unlock", retries)
        writes = [op for op in host.operations[last_unlock:] if op in ("unlock", "save", "lock")]
        assert writes[:3] == ["unlock", "save", "lock"]
        assert not host.ordinary["drafts"] and not host.unlocked
        private = host.vault["byOwner"]["test"]
        saved, = private["data"]["entries"]
        assert saved["text"] == DRAFT and saved["private"] is True
        assert not {"source", "draftPrivate", "draftChain", "draftRemind"} & saved.keys(), saved
        assert host.ordinary["data"]["chains"][0]["ids"] == [SOURCE["id"]]
        assert private["drafts"][0]["text"] == PRIVATE_DRAFT

        start_write(page)
        field.fill("普通区待删除草稿")
        button(layer, "普通").tap()
        keep(layer)
        unlocks = host.operations.count("unlock")
        start_write(page)
        delete(layer)
        assert not host.ordinary["drafts"] and host.operations.count("unlock") == unlocks

        button(page, "设置").tap()
        layer.get_by_text("私密区", exact=True).tap()
        button(layer, "验证并打开").tap()
        start_write(page, vault=True)
        expect(field).to_have_value(PRIVATE_DRAFT)
        field.fill(PRIVATE_DRAFT + "更新")
        button(layer, "私密").tap()
        keep(layer)
        protected, = host.vault["byOwner"]["test"]["drafts"]
        assert protected["private"] is True and protected["draftPrivate"] is False
        assert not host.ordinary["drafts"]

        button(page, "搜索").tap()
        layer.get_by_role("searchbox").fill(DRAFT)
        layer.get_by_text(DRAFT, exact=True).tap()
        button(layer, "编辑").tap()
        expect(layer.locator(".composer-scope-static")).to_have_text("私密")
        expect(layer.locator(".composer-scope")).to_have_count(0)
        field.fill(DRAFT + "未提交私密编辑")
        # Foreground sync is debounced. Wait for a new persisted receipt before
        # inspecting traffic, including when editing interrupted an earlier sync.
        previous_sync = (host.ordinary.get("meta") or {}).get("synced")
        page.expose_function("syncPersisted", lambda: (
            (host.ordinary.get("meta") or {}).get("synced", 0) > (previous_sync or 0)
        ))
        set_background(page, native=True)
        expect(layer).to_have_count(0)
        expect(button(page, "设置")).to_be_visible()
        page.wait_for_function("() => window.syncPersisted()", polling=50, timeout=10000)
        assert host.vault["byOwner"]["test"]["data"]["entries"] == [saved]
        assert host.remote[("entry", SOURCE["id"])]["value"]["text"] == SOURCE["text"]
        assert stored["id"] not in host.ordinary["providers"]["queue"]
        traffic = json.dumps(host.cloud, ensure_ascii=False)
        assert DRAFT not in traffic and stored["id"] not in traffic and PRIVATE_DRAFT not in traffic
        assert not host.unexpected and not page.page_errors(), (host.unexpected, page.page_errors())
        print(f"{platform} bridge 草稿往返、搜索及同步隔离、认证取消、写入失败重试、正式私密保存通过")
    except AssertionError as error:
        raise AssertionError((platform, host.operations, host.unexpected,
                              page.get_by_role("alert").all_text_contents(), page.page_errors())) from error
    finally:
        page.close()


def web_case(browser):
    page = open_page(browser)
    draft = dict(SOURCE, id="web-draft", text=DRAFT, source=SOURCE["id"],
                 draftChain=CHAIN["id"], draftRemind=True)
    initial = json.dumps(shelf([SOURCE], [CHAIN], [draft]))
    page.add_init_script(f"localStorage.setItem('daysji:web-v3', {json.dumps(initial)})")
    try:
        page.goto(URL)
        layer = start_write(page)
        field = layer.locator(".composer-textarea")
        field.fill(DRAFT + "网页输入")
        button(layer, "普通").tap()
        set_background(page, native=False)
        expect(field).to_have_value(DRAFT + "网页输入")
        button(layer, "私密").tap()
        button(layer, "保存记录").tap()
        expect(layer).to_have_attribute("data-page", "rule")
        saved = page.evaluate("JSON.parse(localStorage.getItem('daysji:web-v3'))")
        assert not saved["drafts"]
        assert next(e for e in saved["data"]["entries"] if e["id"] == "web-draft")["source"] == SOURCE["id"]
        assert "web-draft" in saved["data"]["chains"][0]["ids"]
        assert not page.page_errors(), page.page_errors()
        print("Web 后台切换保留输入，切回普通后保留原关联并打开提醒设置")
    finally:
        page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(playwright, name).launch()
            try:
                native_case(browser, "ios" if name == "webkit" else "android")
                web_case(browser)
            finally:
                browser.close()
