"""Run in an isolated prototype build: python3 -B tests/mobile_receiver.py chromium|webkit."""

import re
import sys
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi.testclient import TestClient

from mobile_draft_scope import Host, close
from mobile_notification_session import ACTIVE, BRIDGE, NotificationHost, URL, button, expect, open_page, sync_playwright
from server.app import create_app
from server.auth import SESSION_TTL
from server.config import Settings


SWITCH = "在这台手机接收通知"
MISSING = "账号没有有效的通知接收设备"
UNKNOWN = "暂时无法确认通知接收设备"
OFF = "已关闭通知接收"

RECEIPTS = """(() => {
  window.logoutReplies = 0;
  window.syncSaves = 0;
  const host = window.mockHost;
  window.mockHost = async message => {
    const result = await host(message);
    if (message.op === 'cloud' && message.args.op === 'logout') window.logoutReplies++;
    if (message.op === 'save' && result.ok) {
      const state = JSON.parse(message.args.ordinary);
      if (state.session && state.meta?.synced && !state.meta.dirty) window.syncSaves++;
    }
    return result;
  };
})()"""


class Service:
    def __init__(self, directory):
        self.now = 2_000_000_000
        self.inbox = {}
        app = create_app(Settings(database=Path(directory) / "receiver.sqlite"),
                         deliver=lambda email, code: self.inbox.update({email: code}),
                         now=lambda: self.now, start_worker=False)
        self.client = TestClient(app)

    def post(self, operation, body=None, token=None):
        headers = {"Authorization": "Bearer " + token} if token else {}
        return self.client.post("/v1/" + operation, json=body or {}, headers=headers)

    def call(self, phone, operation, body=None):
        response = self.post(operation, body, phone.ordinary["session"]["token"])
        if not response.is_success:
            raise AssertionError(f"{operation} failed with HTTP {response.status_code}")
        return response.json()

    def preferences(self, phone):
        return next(row for row in self.call(phone, "sync")["items"] if row["kind"] == "preferences")

    def update_preferences(self, phone, **fields):
        row = self.preferences(phone)
        value = {**row["value"], **fields}
        response = self.call(phone, "sync", {"changes": [dict(
            kind="preferences", id="main", deleted=False, base=row["version"], value=value,
            opId=f"receiver-test-{row['version']}",
        )]})
        assert not response["conflicts"], "isolated preference write conflicted"
        return value


class Phone(NotificationHost):
    def __init__(self, service, platform, browser, plan=False):
        super().__init__(platform, guest=True)
        self.service = service
        self.ordinary["pref"].update(due=True, memory=False, month=False, year=False)
        if plan:
            item = self.ordinary["data"]["plans"][0]
            item.update(anchor=item["due"], object="", action="")
        else:
            self.ordinary["data"]["plans"] = []
        self.logout_count = 0
        self.fail_profile = False
        self.before_preference_write = None
        self.preference_conflicts = 0
        self.page = open_page(browser)
        self.page.set_default_timeout(7000)
        self.page.expose_function("mockHost", self)
        self.page.add_init_script(f"({BRIDGE})({platform!r}); {RECEIPTS}")
        self.page.goto(URL)

    def __call__(self, message):
        op, args = message["op"], message["args"]
        if op == "notifications":
            return dict(ok=True, value=dict(enabled=True))
        if op != "cloud":
            return Host.__call__(self, message)
        operation = args["op"]
        if operation == "me" and self.fail_profile:
            return dict(ok=False, error="无法连接云端服务，请重试")
        changes = args["body"].get("changes", [])
        writes_preferences = operation == "sync" and any(row["kind"] == "preferences" for row in changes)
        if writes_preferences and self.before_preference_write:
            callback, self.before_preference_write = self.before_preference_write, None
            callback()
        response = self.service.post(operation, args["body"], args.get("token"))
        result = response.json()
        if not response.is_success:
            return dict(ok=False, error=result.get("error", "隔离服务请求失败"))
        if operation == "logout":
            self.logout_count += 1
        if writes_preferences and result["conflicts"]:
            self.preference_conflicts += 1
        return dict(ok=True, value=result)

    @property
    def layer(self):
        return self.page.locator(ACTIVE)

    @property
    def toggle(self):
        return self.layer.get_by_role("switch", name=SWITCH)

    def open_settings(self):
        button(self.page, "设置").tap()

    def open_account(self):
        self.open_settings()
        self.layer.get_by_text("账号与同步", exact=True).tap()

    def synced(self):
        expect(self.layer.locator(".account > p").first).to_have_text("已同步")

    def sync(self):
        button(self.layer, "立即同步").tap()
        self.synced()

    def set_receiver(self):
        saves = self.page.evaluate("window.syncSaves")
        self.toggle.tap()
        self.page.wait_for_function("count => window.syncSaves > count", arg=saves)

    def login(self, email, *, merge=False):
        self.open_account()
        button(self.page, "使用邮箱登录").tap()
        self.layer.locator("[inputmode=email]").fill(email)
        button(self.layer, "获取验证码").tap()
        self.page.get_by_text("验证码已发送", exact=False).wait_for()
        self.layer.locator("[autocomplete=one-time-code]").fill(self.service.inbox.pop(email))
        button(self.layer, "验证并继续").tap()
        button(self.layer, "合入此账号" if merge else "暂不合入，进入账号").tap()
        expect(self.layer).to_have_count(0)
        self.open_account()
        self.synced()
        return self.ordinary["session"]["deviceId"]

    def logout(self):
        count = self.logout_count
        button(self.layer, "退出登录").tap()
        button(self.layer, "退出登录").tap()
        expect(self.layer).to_have_count(0)
        # Wait for the existing fire-and-forget request to reach the TestClient.
        self.page.wait_for_function("count => window.logoutReplies === count", arg=count + 1)
        assert self.logout_count == count + 1, "logout did not revoke the session"

    def scheduled(self, count):
        self.page.wait_for_function(
            "count => window.reminders?.filter(item => item.id.startsWith('p')).length === count", arg=count,
        )

    def back_to_start(self):
        while self.layer.count():
            close(self.layer)
        expect(self.layer).to_have_count(0)

    def plan_preview(self, message):
        self.back_to_start()
        button(self.page, "提醒").tap()
        button(self.page, "新建计划").tap()
        self.layer.locator('input[type="date"]').fill("2099-06-01")
        expect(self.layer.get_by_text(message, exact=False)).to_be_visible()
        expect(self.layer.locator(".hint").filter(has_text=re.compile(r"^2099-06-01.*提醒"))).to_have_count(0)
        self.back_to_start()

    def expect_receiver(self, ids, count):
        row = self.service.preferences(self)
        assert row["value"]["deviceIds"] == ids, "unexpected cloud receiver selection"
        live = {device["id"] for device in self.service.call(self, "me")["devices"]}
        assert len(set(ids) & live) == count, "unexpected number of active receivers"
        assert "previousReceiver" not in row["value"], "local evidence was uploaded"


@contextmanager
def phone(service, platform, browser, **kwargs):
    mobile = Phone(service, platform, browser, **kwargs)
    try:
        yield mobile
        assert not mobile.unexpected and not mobile.page.page_errors(), "unexpected page or bridge error"
    finally:
        mobile.page.context.close()


def relogin(service, platform, browser, *, expired=False, legacy=False):
    case = "expiry" if expired else "legacy" if legacy else "logout"
    email = f"{case}@receiver.example.test"
    with phone(service, platform, browser, plan=True) as original:
        old = original.login(email, merge=True)
        original.expect_receiver([old], 1)
        original.scheduled(1)
        if expired:
            service.now += SESSION_TTL
            button(original.layer, "立即同步").tap()
            expect(original.page.get_by_text("登录已失效。未同步的变更已保留在本机", exact=False)).to_be_visible()
            expect(original.layer).to_have_count(0)
        else:
            original.logout()
            service.now += 65
        original.scheduled(0)
        assert any(book["meta"].get("previousReceiver") == old for book in original.ordinary["shelves"].values()
                   if book.get("meta")), "the account shelf did not retain the old receiver"
        if legacy:
            for account in original.ordinary["shelves"].values():
                account.get("meta", {}).pop("previousReceiver", None)
        original.page.reload()
        new = original.login(email)
        assert new != old, "sign-in reused the old device ID"
        if legacy:
            original.expect_receiver([old], 0)
            expect(original.layer.get_by_text(MISSING, exact=False)).to_be_visible()
            original.set_receiver()
            original.synced()
        original.expect_receiver([new], 1)
        expect(original.toggle).to_have_attribute("aria-checked", "true")
        original.scheduled(1)


def revoke(service, platform, browser):
    email = "revoke@receiver.example.test"
    with phone(service, platform, browser, plan=True) as original, phone(service, platform, browser) as peer:
        old = original.login(email, merge=True)
        service.now += 65
        peer_id = peer.login(email)
        peer.expect_receiver([old], 1)
        peer.scheduled(0)
        expect(peer.toggle).to_have_attribute("aria-checked", "false")
        expect(peer.layer.get_by_text(MISSING, exact=False)).to_have_count(0)
        button(peer.layer, "撤销").tap()
        button(peer.layer.get_by_role("dialog", name="撤销这台设备？"), "撤销").tap()
        expect(peer.layer.get_by_text(MISSING, exact=False)).to_be_visible()
        peer.expect_receiver([old], 0)
        peer.plan_preview(MISSING)

        peer.open_account()
        peer.fail_profile = True
        button(peer.layer, "立即同步").tap()
        expect(peer.layer.get_by_text(UNKNOWN, exact=False)).to_be_visible()
        expect(peer.layer.get_by_text(MISSING, exact=False)).to_have_count(0)
        peer.plan_preview(UNKNOWN)

        peer.fail_profile = False
        peer.open_account()
        peer.sync()
        expect(peer.layer.get_by_text(MISSING, exact=False)).to_be_visible()
        close(peer.layer)
        peer.layer.get_by_text("通知偏好", exact=True).tap()
        expect(peer.layer.get_by_text(MISSING, exact=False)).to_be_visible()
        peer.set_receiver()
        expect(peer.page.get_by_text("已切换到这台手机，离线设备可能仍会提醒", exact=True)).to_be_visible()
        peer.expect_receiver([peer_id], 1)
        peer.scheduled(1)


def explicitly_off(service, platform, browser):
    email = "off@receiver.example.test"
    with phone(service, platform, browser, plan=True) as original:
        original.login(email, merge=True)
        original.set_receiver()
        expect(original.layer.get_by_text(OFF, exact=False)).to_be_visible()
        original.synced()
        original.expect_receiver([], 0)
        original.logout()
        service.now += 65
        original.page.reload()
        original.login(email)
        original.expect_receiver([], 0)
        original.scheduled(0)
        expect(original.toggle).to_have_attribute("aria-checked", "false")
        expect(original.layer.get_by_text(MISSING, exact=False)).to_have_count(0)
        original.plan_preview(OFF)


def takeover_race(service, platform, browser, competitor):
    email = f"{competitor}@receiver.example.test"
    with phone(service, platform, browser, plan=True) as original, phone(service, platform, browser) as peer:
        old = original.login(email, merge=True)
        original.logout()
        service.now += 65
        peer_id = peer.login(email)
        peer.expect_receiver([old], 0)
        if competitor == "already-selected":
            expected = service.update_preferences(peer, deviceIds=[peer_id], delivery="15:45", year=True)
        else:
            expected = None

            def concurrent_write():
                nonlocal expected
                receivers = {"select": [peer_id], "shutoff": [], "time-change": [old]}
                expected = service.update_preferences(peer, deviceIds=receivers[competitor], delivery="15:45", year=True)

            original.before_preference_write = concurrent_write
        service.now += 65
        original.page.reload()
        new = original.login(email)
        if competitor == "time-change":
            expected = {**expected, "deviceIds": [new]}
        assert original.preference_conflicts == (competitor != "already-selected"), "CAS race was not exercised"
        assert service.preferences(original)["value"] == expected, "remote preferences were overwritten"
        original.scheduled(1 if competitor == "time-change" else 0)


def run(engine):
    platform = "ios" if engine == "webkit" else "android"
    with TemporaryDirectory(prefix="daysji-receiver-test-") as directory, sync_playwright() as playwright:
        service = Service(directory)
        with service.client, getattr(playwright, engine).launch() as browser:
            cases = [
                ("主动退出后同机恢复", relogin, {}),
                ("会话到期后同机恢复", relogin, {"expired": True}),
                ("旧版账号本地无接收历史时手动接管", relogin, {"legacy": True}),
                ("新机不抢接收，撤销、断网提示与手动接管", revoke, {}),
                ("显式全关后重登仍关闭", explicitly_off, {}),
                ("已被另机接管", takeover_race, {"competitor": "already-selected"}),
                ("并发接管", takeover_race, {"competitor": "select"}),
                ("并发全关", takeover_race, {"competitor": "shutoff"}),
                ("并发修改其他偏好", takeover_race, {"competitor": "time-change"}),
            ]
            for label, case, options in cases:
                case(service, platform, browser, **options)
                print(f"{engine} 通过 {label}", flush=True)


if __name__ == "__main__":
    for name in sys.argv[1:] or ["chromium", "webkit"]:
        run(name)
