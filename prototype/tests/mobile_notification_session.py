"""Run against the packed development prototype with Chromium and/or WebKit."""

from contextlib import contextmanager
from datetime import date, timedelta
import sys

from playwright.sync_api import expect, sync_playwright

from mobile_draft_scope import ACTIVE, Host, SOURCE, URL, button, close, keep, open_page, shelf, start_write


TITLE = "通知校验样本计划"
PENDING = "原账号尚未同步的记录"
EDITOR = "通知到达时仍在输入"


class NotificationHost(Host):
    def __init__(self, platform, *, guest=False, linked=False):
        super().__init__(platform)
        self.ordinary = shelf([SOURCE] if linked else [])
        if not guest:
            self.ordinary["session"] = self.session
        self.ordinary["data"]["plans"] = [dict(
            id="plan", title=TITLE, due=str(date.today() + timedelta(days=2)),
            mode="一次", clock="10:00", n=1, unit="天", completed=[],
            **({"source": SOURCE["id"]} if linked else {}),
        )]
        self.relogin = dict(self.session, token="renewed-test-token")
        self.other = dict(userId="other", deviceId="other-device", token="other-token", email="other@example.invalid")
        self.next_login = self.other
        self.rejected = set()
        self.peers = []
        self.remotes = {self.session["userId"]: self.remote, self.other["userId"]: {}}

    def __call__(self, message):
        op, args = message["op"], message["args"]
        if op == "googleAuth":
            return dict(ok=True, value=self.next_login)
        if op == "cloud":
            token = args.get("token")
            if token in self.rejected:
                return dict(ok=False, error="登录已失效，请重新登录")
            if args["op"] == "logout":
                return dict(ok=True, value=None)
            self.session = next(user for user in (self.session, self.relogin, self.other) if user["token"] == token)
            self.remote = self.remotes[self.session["userId"]]
            if args["op"] == "me":
                reply = super().__call__(message)
                reply["value"]["devices"] = [dict(id=self.session["deviceId"], name="手机"), *self.peers]
                return reply
            if args["op"] == "devices/revoke":
                assert args["body"]["id"] in {peer["id"] for peer in self.peers}
                return dict(ok=True, value={})
        return super().__call__(message)

    def delete_plan(self):
        row = self.remote["plan", "plan"]
        self.remote["plan", "plan"] = dict(row, deleted=True, value=None, version=row["version"] + 1)


BRIDGE = """platform => {
    const deliver = (message, reply) => window.daysjiReply({id: message.id, ...reply});
    const send = message => window.mockHost(JSON.parse(JSON.stringify(message))).then(reply => deliver(message, reply));
    const dispatch = message => {
        if (message.op === 'cloud' && message.args.op === 'me') window.profileRequests++;
        if (message.op === 'cloud' && window.holdCloud === message.args.op) {
            window.holdCloud = null;
            window.blockedCloud = message;
            return;
        }
        if (message.op === 'save' && window.holdLogout && !JSON.parse(message.args.ordinary).session) {
            window.holdLogout = false;
            window.blockedLogout = message;
            return;
        }
        if (message.op === 'save' && JSON.parse(message.args.ordinary).meta?.synced) window.syncedSave = true;
        if (message.op === 'notifications') {
            window.reminders = message.args.items;
            if (window.syncedSave) window.syncedReminder = window.reminders.find(item => item.id.startsWith('p'))?.id;
        }
        if (message.op === 'notificationTarget' && window.nextTarget) {
            const target = window.nextTarget;
            window.nextTarget = null;
            if (window.holdTarget) {
                window.blockedTarget = [message, target];
                return;
            }
            deliver(message, {ok: true, value: {id: target}});
            return;
        }
        send(message);
    };
    if (platform === 'ios') window.webkit = {messageHandlers: {daysji: {postMessage: dispatch}}};
    else window.DaysJi = {postMessage: raw => dispatch(JSON.parse(raw))};
    window.openReminder = id => {
        window.nextTarget = id;
        window.dispatchEvent(new Event('daysji-notification'));
    };
    window.releaseCloud = error => {
        const message = window.blockedCloud;
        window.blockedCloud = null;
        return error ? deliver(message, {ok: false, error}) : send(message);
    };
    window.failLogout = () => deliver(window.blockedLogout, {ok: false, error: '模拟本机写入失败'});
    window.releaseTarget = () => {
        const [message, id] = window.blockedTarget;
        deliver(message, {ok: true, value: {id}});
    };
    window.openedPlans = window.profileRequests = 0;
    new MutationObserver(() => {
        if (document.querySelector('[data-layer=active][data-page=plan]')) window.openedPlans++;
    }).observe(document, {childList: true, subtree: true, attributes: true, attributeFilter: ['data-layer']});
}"""


@contextmanager
def app(browser, platform, **kwargs):
    host = NotificationHost(platform, **kwargs)
    page = open_page(browser)
    page.set_default_timeout(5000)
    page.expose_function("mockHost", host)
    page.add_init_script(f"({BRIDGE})({platform!r})")
    try:
        page.goto(URL)
        yield host, page
        assert not host.unexpected and not page.page_errors(), (host.unexpected, page.page_errors())
    finally:
        page.context.close()


def schedule_id(page):
    return page.wait_for_function("window.reminders?.find(item => item.id.startsWith('p'))?.id").json_value()


def synced_id(page):
    return page.wait_for_function("window.syncedReminder").json_value()


def open_delayed(page, target):
    page.evaluate("window.holdCloud = 'me'")
    page.evaluate("window.openReminder", target)
    page.wait_for_function("!!window.blockedCloud")
    expect(page.locator(ACTIVE)).to_have_count(0)
    expect(page.locator('[data-checking-reminder]')).to_be_hidden()
    expect(page.locator('.reminder-check')).to_be_visible()
    expect(page.get_by_text(TITLE, exact=True).filter(visible=True)).to_have_count(0)


def fallback(page):
    expect(page.locator('.toast[role="status"]')).to_contain_text("内容已更新")
    expect(page.locator(ACTIVE)).to_have_count(0)
    expect(page.get_by_role("button", name="提醒", exact=True)).to_have_attribute("aria-current", "page")
    assert page.evaluate("window.openedPlans") == 0


def notifications(browser, platform):
    with app(browser, platform) as (host, page):
        target = synced_id(page)
        open_delayed(page, target)
        page.evaluate("window.releaseCloud", "模拟：当前无法联网")
        fallback(page)
        page.locator('main[data-tab="提醒"]').get_by_text(TITLE, exact=True).tap()
        expect(page.locator(ACTIVE)).to_have_attribute("data-page", "plan")
        close(page.locator(ACTIVE))
        page.evaluate("window.openReminder", target)
        expect(page.locator(ACTIVE)).to_have_attribute("data-page", "plan")
        expect(page.locator(ACTIVE)).to_contain_text(TITLE)

    with app(browser, platform, linked=True) as (host, page):
        target = synced_id(page)
        button(page, "提醒").tap()
        expect(page.locator('main[data-tab="提醒"]').get_by_text(TITLE, exact=True)).to_be_visible()
        open_delayed(page, target)
        host.delete_plan()
        row = host.remote["entry", SOURCE["id"]]
        host.remote["entry", SOURCE["id"]] = dict(row, deleted=True, privacyTransfer=True,
                                                   value=None, version=row["version"] + 1)
        page.evaluate("window.releaseCloud()")
        fallback(page)
        expect(page.locator('main[data-tab="提醒"]')).not_to_contain_text(TITLE)

    with app(browser, platform, linked=True) as (host, page):
        target = synced_id(page)
        layer = start_write(page)
        layer.locator(".composer-textarea").fill(EDITOR)
        page.evaluate("window.openReminder", target)
        expect(page.locator('.toast[role="status"]')).to_contain_text("完成编辑后查看提醒")
        host.delete_plan()
        row = host.remote["entry", SOURCE["id"]]
        host.remote["entry", SOURCE["id"]] = dict(row, deleted=True, privacyTransfer=True,
                                                   value=None, version=row["version"] + 1)
        expect(layer.locator(".composer-textarea")).to_have_value(EDITOR)
        keep(layer)
        fallback(page)
        expect(page.locator('main[data-tab="提醒"]')).not_to_contain_text(TITLE)
        assert host.ordinary["drafts"][0]["text"] == EDITOR

    with app(browser, platform, guest=True) as (host, page):
        page.evaluate("window.openReminder", schedule_id(page))
        expect(page.locator(ACTIVE)).to_have_attribute("data-page", "plan")
        expect(page.locator(ACTIVE)).to_contain_text(TITLE)
        assert not host.cloud

    with app(browser, platform) as (host, page):
        target = synced_id(page)
        host.ordinary["meta"]["transfers"] = {"needs-vault-unlock": True}
        host.delete_plan()
        page.reload()
        page.evaluate("window.openReminder", target)
        fallback(page)
        assert host.ordinary["data"]["plans"][0]["title"] == TITLE


def account_sync(browser, platform):
    with app(browser, platform) as (host, page):
        synced_id(page)
        # Let the 600 ms edit debounce elapse after the initial successful upload.
        page.wait_for_timeout(900)
        assert page.evaluate("window.profileRequests") == 1
        button(page, "设置").tap()
        page.evaluate("window.holdCloud = 'me'")
        page.locator(ACTIVE).get_by_text("账号与同步", exact=True).tap()
        page.wait_for_function("!!window.blockedCloud")
        layer = page.locator(ACTIVE)
        status = layer.locator(".account > p").first
        sync = button(layer, "立即同步")
        retry = button(layer, "重新加载")
        page.evaluate("window.releaseCloud('无法连接云端服务，请重试')")
        expect(retry).to_be_visible()
        expect(status).to_have_text("已同步")
        sync.tap()
        expect(retry).to_have_count(0)
        expect(layer).to_contain_text("当前设备")
        expect(status).to_have_text("已同步")

        # A concurrent refresh and sync share one profile check. A later sync must fetch again.
        close(layer)
        page.evaluate("window.holdCloud = 'me'")
        page.locator(ACTIVE).get_by_text("账号与同步", exact=True).tap()
        page.wait_for_function("!!window.blockedCloud")
        requests = page.evaluate("window.profileRequests")
        host.peers = [dict(id="second-phone", name="手机")]
        sync.tap()
        expect(sync).to_be_disabled()
        assert page.evaluate("window.profileRequests") == requests
        page.evaluate("window.releaseCloud()")
        expect(status).to_have_text("已同步")
        expect(layer).to_contain_text("手机 · phone")
        expect(button(layer, "撤销")).to_be_visible()

        # Deliver an old list after revocation. It must not restore that row.
        close(layer)
        page.evaluate("window.holdCloud = 'me'")
        page.locator(ACTIVE).get_by_text("账号与同步", exact=True).tap()
        page.wait_for_function("!!window.blockedCloud")
        button(layer, "撤销").tap()
        button(layer.get_by_role("dialog", name="撤销这台设备？"), "撤销").tap()
        expect(button(layer, "撤销")).to_have_count(0)
        page.evaluate("window.releaseCloud()")
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        expect(button(layer, "撤销")).to_have_count(0)
        host.peers = []
        last = layer.locator(".account > small").first
        previous = last.inner_text()
        page.evaluate("window.holdCloud = 'sync'")
        sync.tap()
        page.wait_for_function("!!window.blockedCloud")
        page.evaluate("window.releaseCloud('云端请求超时，请重试')")
        expect(status).to_have_text("云端请求超时，请重试")
        expect(last).to_have_text(previous)
        expect(button(layer, "撤销")).to_have_count(0)
        expect(retry).to_have_count(0)
        sync.tap()
        expect(status).to_have_text("已同步")
        expect(layer).to_contain_text("当前设备")

        # Optional enrichment may fail, but a revoked session is never a successful sync.
        page.evaluate("window.holdCloud = 'ai/results'")
        sync.tap()
        page.wait_for_function("!!window.blockedCloud")
        page.evaluate("window.releaseCloud('登录已失效，请重新登录')")
        expect(page.locator('.toast[role="status"]')).to_contain_text("登录已失效")
        assert not host.ordinary.get("session")


def login(page):
    button(page, "设置").tap()
    page.locator(ACTIVE).get_by_text("账号与同步", exact=True).tap()
    button(page, "使用 Google 登录").tap()
    button(page, "暂不合入，进入账号").tap()
    expect(page.locator(ACTIVE)).to_have_count(0)


def expiration(browser, platform):
    with app(browser, platform) as (host, page):
        synced_id(page)
        host.ordinary["data"]["plans"][0]["title"] = PENDING
        host.ordinary["meta"]["dirty"] = True
        page.add_init_script("window.holdCloud = 'me'; window.holdLogout = true")
        page.reload()
        target = schedule_id(page)
        page.wait_for_function("!!window.blockedCloud")
        page.evaluate("window.openReminder", target)
        host.rejected.add(host.session["token"])
        page.evaluate("window.releaseCloud()")
        page.wait_for_function("!!window.blockedLogout")
        expect(page.locator('.toast[role="status"]')).to_contain_text("正在保留本机变更")
        expect(page.locator('main[data-tab="提醒"]')).not_to_contain_text(PENDING)
        assert host.ordinary.get("session") and page.evaluate("window.openedPlans") == 0
        page.evaluate("window.failLogout()")
        expect(page.locator('.toast[role="status"]')).to_contain_text("未同步的变更已保留在本机")
        expect(page.locator('.toast[role="status"]')).to_contain_text("请重新登录原账号")
        assert not host.ordinary.get("session")
        saved = host.ordinary["shelves"][host.relogin["userId"]]
        assert saved["meta"]["dirty"] and saved["data"]["plans"][0]["title"] == PENDING

        page.evaluate("window.holdTarget = true")
        page.evaluate("window.openReminder", target)
        page.wait_for_function("!!window.blockedTarget")
        login(page)
        page.evaluate("window.releaseTarget()")
        button(page, "提醒").tap()
        expect(page.locator('main[data-tab="提醒"]')).not_to_contain_text(PENDING)
        assert host.ordinary["session"]["userId"] == host.other["userId"]
        assert host.ordinary["shelves"][host.relogin["userId"]] == saved
        assert page.evaluate("window.openedPlans") == 0

        button(page, "设置").tap()
        page.locator(ACTIVE).get_by_text("账号与同步", exact=True).tap()
        button(page, "退出登录").tap()
        page.locator(ACTIVE).get_by_role("button", name="取消", exact=True).wait_for()
        page.locator(ACTIVE).get_by_role("button", name="退出登录", exact=True).or_(
            page.locator(ACTIVE).get_by_role("button", name="保留在本机后退出", exact=True)).tap()
        expect(page.locator(ACTIVE)).to_have_count(0)
        host.next_login = host.relogin
        login(page)
        button(page, "提醒").tap()
        expect(page.locator('main[data-tab="提醒"]')).to_contain_text(PENDING)
        assert host.ordinary["session"]["token"] == host.relogin["token"]


if __name__ == "__main__":
    with sync_playwright() as playwright:
        for engine in sys.argv[1:] or ["chromium", "webkit"]:
            with getattr(playwright, engine).launch() as browser:
                platform = "ios" if engine == "webkit" else "android"
                account_sync(browser, platform)
                notifications(browser, platform)
                expiration(browser, platform)
                print(f"{engine} PASS | 设备列表、并发同步、失败重试、通知校验、断网、转私密、编辑保留、本机访客、失效保留、切换与重登")
