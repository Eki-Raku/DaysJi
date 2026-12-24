"""Google re-authentication at account deletion, with isolated identities and a real local API.

Build the shared page first. Run from the repo root with PYTHONPATH=. and Playwright.
No Google account, email service, or physical device is accessed.
"""
import sys

from playwright.sync_api import expect, sync_playwright

from mobile_draft_scope import ACTIVE, Host, SOURCE, URL, button, open_page, shelf
from mobile_notification_session import BRIDGE
from server.tests.test_google_login import GoogleAPI


class GoogleHost(Host):
    def __init__(self, platform, api):
        super().__init__(platform)
        self.api = api
        self.ordinary = shelf([SOURCE])
        self.vault = {"byOwner": {}}
        self.confirmation = "cancel"
        self.attempts = []

    def __call__(self, message):
        op, args = message["op"], message["args"]
        if op == "googleAuth":
            token = args.get("token")
            if not token:
                self.session = self.api.google_login(self.platform)
                return dict(ok=True, value=self.session)
            self.attempts.append(self.confirmation)
            if self.confirmation == "cancel":
                return dict(ok=False, error="已取消 Google 验证")
            identity = self.api.credential(
                self.platform, sub="123456" if self.confirmation == "same" else "654321"
            )
            result = self.api.post("account/delete/google", identity, token=token)
        elif op == "cloud":
            result = self.api.post(args["op"], args["body"], token=args.get("token"))
        else:
            return super().__call__(message)
        if result.status_code != 200:
            return dict(ok=False, error=result.json()["error"])
        return dict(ok=True, value=result.json())


def check(browser, platform):
    api = GoogleAPI()
    try:
        api.setUp()
        host = GoogleHost(platform, api)
        page = open_page(browser)
        page.set_default_timeout(6500)
        page.expose_function("mockHost", host)
        page.add_init_script(f"({BRIDGE})({platform!r})")
        page.goto(URL)
        layer = page.locator(ACTIVE)

        def account():
            button(page, "设置").tap()
            layer.get_by_text("账号与同步", exact=True).tap()

        account()
        button(page, "使用 Google 登录").tap()
        button(page, "暂不合入，进入账号").tap()
        expect(layer).to_have_count(0)
        page.wait_for_function("window.syncedSave === true")
        account()
        layer.locator("summary", has_text="注销账号").tap()
        current = host.session
        other = api.google_login("android" if platform == "ios" else "ios")

        def confirm(identity):
            host.confirmation = identity
            button(layer, "确认注销").tap()
            button(layer.get_by_role("dialog", name="永久注销账号？"), "注销").tap()

        for identity, hint in [("cancel", "已取消 Google 验证"), ("other", "请用当前大世记账号绑定的 Google 账号验证")]:
            confirm(identity)
            expect(layer.get_by_text(hint, exact=True)).to_be_visible()
            assert host.ordinary["session"]["userId"] == current["userId"]
            assert api.post("me", token=current["token"]).status_code == 200
        confirm("same")
        expect(layer).to_have_count(0)
        expect(page.locator('.toast[role="status"]')).to_contain_text("账号已注销")
        assert host.attempts == ["cancel", "other", "same"]
        assert not host.ordinary.get("session") and host.ordinary["data"]["entries"] == [SOURCE]
        assert current["userId"] not in host.ordinary.get("shelves", {})
        for session in [current, other]:
            assert api.post("me", token=session["token"]).status_code == 401
        assert not host.unexpected and not page.page_errors()
        print(platform, "PASS | 隔离 Google 身份登录、取消注销、异身份拒绝、同身份注销、两端会话失效、本机记录保留")
    finally:
        api.doCleanups()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for engine in sys.argv[1:] or ["chromium", "webkit"]:
            with getattr(pw, engine).launch() as browser:
                check(browser, "ios" if engine == "webkit" else "android")
