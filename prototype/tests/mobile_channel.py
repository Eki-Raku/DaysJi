"""Regressions for channel lifetime and per-import photo consent using local fixtures."""
import json
import sys

from playwright.sync_api import expect, sync_playwright

from mobile_draft_scope import Host, URL, open_page, set_background, shelf
from mobile_ui import ACTIVE, button


class ChannelHost(Host):
    def __init__(self, platform, signed):
        super().__init__(platform)
        self.ordinary = shelf()
        if signed:
            self.ordinary.update(session=self.session)
            self.ordinary["pref"]["timeZone"] = None
        self.photos = []
        self.photo_payloads = []
        self.paper = None
        self.local_lines = []

    def __call__(self, message):
        args = message["args"]
        if message["op"] == "scan":
            image_only = args.get("imageOnly")
            assert image_only or self.local_lines
            return dict(ok=True, value=dict(image=self.paper, lines=[] if image_only else self.local_lines))
        if message["op"] == "inference":
            if "photo" in args:
                assert args["photo"]["confirmed"] is True
                self.photos.append((args["base"], args["model"], args["key"]))
                self.photo_payloads.append(args["photo"])
                n = len(self.photos)
                item = dict(text=f"纸页样本{n}", date=f"2020-05-0{n}", tags=[])
                return dict(ok=True, value=dict(output=json.dumps(dict(items=[item]))))
            # A failed automatic text request after approval must not remove the channel.
            return dict(ok=False, error="模拟网络异常")
        return super().__call__(message)


def open_channel_page(browser, host):
    page = open_page(browser)
    page.set_default_timeout(6000)
    page.expose_function("mockHost", host)
    page.add_init_script(f"""(() => {{
      const dispatch = msg => window.mockHost(msg).then(reply => window.daysjiReply({{id: msg.id, ...reply}}));
      if ({json.dumps(host.platform)} === 'ios') window.webkit = {{ messageHandlers: {{ daysji: {{ postMessage: dispatch }} }} }};
      else window.DaysJi = {{ postMessage: raw => dispatch(JSON.parse(raw)) }};
    }})()""")
    return page


def check_channel(browser, platform, signed):
    host = ChannelHost(platform, signed)
    page = open_channel_page(browser, host)
    panel = page.locator(ACTIVE)
    consent = panel.get_by_role("switch", name="允许使用本机所选渠道")
    base, model, key = "https://model.invalid/v1", "vision", "test-only-key"

    def settings():
        button(page, "设置").tap()
        panel.get_by_text("AI 服务", exact=True).tap()
        expect(panel).to_have_attribute("data-page", "providers")

    def leave():
        assert page.evaluate("window.daysjiBack()")
        expect(panel).to_have_attribute("data-page", "profile")
        assert page.evaluate("window.daysjiBack()")
        expect(panel).to_have_count(0)

    try:
        page.goto(URL)
        host.paper = page.evaluate("""() => {
          const canvas = document.createElement('canvas')
          canvas.width=700; canvas.height=840
          const ctx=canvas.getContext('2d')
          ctx.fillStyle='#ffe'; ctx.fillRect(0,0,700,840)
          ctx.fillStyle='#333'; ctx.fillText('2020-05-01',80,90)
          return canvas.toDataURL('image/jpeg')
        }""")
        settings()
        button(panel, "添加渠道").tap()
        panel.get_by_placeholder("例如 个人服务").fill("隔离测试")
        panel.get_by_placeholder("https://api.example.com/v1").fill(base)
        panel.locator("input[type=password]").fill(key)
        panel.get_by_placeholder("可手动填写模型名称").fill(model)
        button(panel, "保存并选用").tap()
        expect(consent).to_have_attribute("aria-checked", "false")
        consent.tap()
        button(page, "允许").tap()
        expect(consent).to_have_attribute("aria-checked", "true")
        leave()

        for n in (1, 2):
            button(page, "记一条").tap()
            button(page, "照片识别").tap()
            enhance = panel.get_by_role("switch", name="AI 增强")
            expect(enhance).to_have_attribute("aria-checked", "false")
            enhance.tap()
            button(panel, "拍照识别").tap()
            expect(button(panel, "发送整页给 AI")).to_be_enabled()
            assert len(host.photos) == n - 1
            button(panel, "发送整页给 AI").tap()
            dock = page.locator(".photo-tab")
            expect(dock).to_have_attribute("data-state", "ready")
            dock.tap()
            button(panel, "通过").tap()
            expect(panel).to_have_count(0)
            assert host.photos == [(base, model, key)] * n
            set_background(page, native=True)
            if n == 1:
                page.reload()
            settings()
            expect(panel.get_by_text("已选用", exact=True)).to_be_visible()
            expect(panel).not_to_contain_text("未配置")
            expect(consent).to_have_attribute("aria-checked", "true")
            button(panel, "编辑渠道").tap()
            expect(panel.locator("input[type=password]")).to_have_value(key)
            if n == 2:
                panel.get_by_placeholder("例如 个人服务").fill("更名测试")
            button(panel, "保存并选用").tap()
            expect(consent).to_have_attribute("aria-checked", "true")
            assert host.ordinary["providers"]["allowed"]
            leave()

        settings()
        expect(panel.get_by_text("更名测试", exact=True)).to_be_visible()
        button(panel, "编辑渠道").tap()
        panel.get_by_placeholder("可手动填写模型名称").fill("other-vision")
        button(panel, "保存并选用").tap()
        expect(consent).to_have_attribute("aria-checked", "false")
        assert len(host.ordinary["data"]["entries"]) == 2
        assert key not in json.dumps([host.cloud, host.vault])
        assert not host.unexpected and not page.page_errors()
    finally:
        page.context.close()


def check_same_photo(browser, platform):
    host = ChannelHost(platform, signed=False)
    host.ordinary["providers"] = dict(active="paper", allowed=True, queue=[], items=[
        dict(id="paper", name="隔离测试", base="https://model.invalid/v1", model="vision", key="fixture"),
    ])
    host.local_lines = ["2019年", "3.16 看房", "4.20 签约"]
    page = open_channel_page(browser, host)
    panel = page.locator(ACTIVE)
    enhance = panel.get_by_role("switch", name="AI 增强")
    send = button(panel, "发送整页给 AI")
    dock = page.locator(".photo-tab")
    undo = button(panel, "撤销")

    def enter():
        button(page, "记一条").tap()
        button(page, "照片识别").tap()

    def no_send_entry():
        expect(enhance).to_have_count(0)
        expect(send).to_have_count(0)

    try:
        page.goto(URL)
        # Every gallery selection returns this same JPEG byte for byte.
        host.paper = page.evaluate("""lines => {
          const canvas = document.createElement('canvas')
          canvas.width = 640; canvas.height = 840
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = '#fff8e8'; ctx.fillRect(0, 0, 640, 840)
          ctx.fillStyle = '#282828'; ctx.font = '28px system-ui'
          lines.forEach((line, i) => ctx.fillText(line, 280, [60, 294, 546][i]))
          return canvas.toDataURL('image/jpeg')
        }""", host.local_lines)

        enter()
        expect(enhance).to_have_attribute("aria-checked", "false")
        button(panel, "从相册选择").tap()
        button(panel, "普通").tap()
        expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
        no_send_entry()
        assert page.evaluate("window.daysjiBack()")
        button(panel, "留作草稿").tap()
        expect(panel).to_have_count(0)
        assert host.vault["byOwner"]["local"]["importDraft"]

        enter()
        button(panel, "继续上次校对").tap()
        expect(button(panel, "私密")).to_have_attribute("aria-pressed", "true")
        no_send_entry()
        button(panel, "通过").tap()
        expect(panel.locator(".review-entry[data-current] strong")).to_have_text("签约")
        no_send_entry()
        button(panel, "跳过").tap()
        button(panel, "完成").tap()
        expect(panel).to_have_count(0)
        private_shelf = host.vault["byOwner"]["local"]
        saved, = private_shelf["data"]["entries"]
        assert saved["private"] and saved["text"] == "看房"
        assert not private_shelf.get("importDraft") and not host.photos

        for n, mask_y in enumerate((0.35, 0.65), start=1):
            enter()
            expect(enhance).to_have_attribute("aria-checked", "false")
            enhance.tap()
            expect(enhance).to_have_attribute("aria-checked", "true")
            assert len(host.photos) == n - 1
            button(panel, "从相册选择").tap()
            expect(send).to_be_enabled()
            expect(undo).to_be_disabled()
            assert len(host.photos) == n - 1

            canvas = panel.get_by_role("img", name="照片预览")
            canvas.scroll_into_view_if_needed()
            frame = canvas.bounding_box()
            x = frame["x"] + frame["width"] / 2
            y = frame["y"] + frame["height"] * mask_y
            page.mouse.move(x, y)
            page.mouse.down()
            page.mouse.move(x + 15, y, steps=3)
            page.mouse.up()
            expect(undo).to_be_enabled()
            expect(send).to_be_enabled()
            assert len(host.photos) == n - 1

            send.tap()
            expect(dock).to_have_attribute("data-state", "ready")
            assert len(host.photos) == n
            payload = host.photo_payloads[-1]
            assert payload["kind"] == "image" and payload["content"].startswith("data:image/png;base64,")
            assert page.evaluate("""async ({png, y}) => {
              const image = new Image()
              image.src = png
              await image.decode()
              const canvas = document.createElement('canvas')
              canvas.width = image.width; canvas.height = image.height
              const ctx = canvas.getContext('2d')
              ctx.drawImage(image, 0, 0)
              const masked = height => {
                const [r, , b, a] = ctx.getImageData(320, Math.round(height * 840), 1, 1).data
                return b > r && a === 255
              }
              return image.width === 640 && image.height === 840 && masked(y) && !masked(1 - y)
            }""", dict(png=payload["content"], y=mask_y)), "整页合成图只能带本次遮盖"
            dock.tap()
            no_send_entry()
            button(panel, "通过").tap()
            expect(panel).to_have_count(0)
            expect(dock).to_have_count(0)
        assert len(host.photos) == 2
        assert not host.unexpected and not page.page_errors()
    finally:
        page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            platform = "ios" if name == "webkit" else "android"
            for signed in (True, False):
                check_channel(browser, platform, signed)
                print(name, "账号" if signed else "本机", "渠道、两次整页识别、后台、重载、改名与换模型通过")
            check_same_photo(browser, platform)
            print(name, "私密草稿续校、同图重新遮盖与逐次发送通过")
            browser.close()
