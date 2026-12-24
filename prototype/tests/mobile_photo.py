"""Exercise the real editor with generated paper pixels and an in-memory inference bridge."""
import json
import sys

from playwright.sync_api import expect, sync_playwright
from mobile_ui import ACTIVE, button, open_app
from mobile_experience import BRIDGE, calls, ok, queue


def photo(browser, shot=lambda *_: None, model="vision"):
    channel = dict(id="sample", name="演示渠道", base="https://model.invalid/v1", model=model, key="fixture")
    page = open_app(browser, [], 393, 852, dict(allowed=True, active="sample", items=[channel]))
    page.set_default_timeout(3800)
    panel = page.locator(ACTIVE)
    try:
        page.evaluate(BRIDGE, "android")
        paper = page.evaluate("""() => {
            const c=document.createElement('canvas'), ctx=c.getContext('2d')
            c.width=720; c.height=460
            ctx.fillStyle='#fdf8ec';ctx.fillRect(0,0,720,460)
            ctx.fillStyle='#dbdfd8'
            for(let i=1;i<7;i++)ctx.fillRect(0,i*72,720,2)
            ctx.fillStyle='#e3c7b7';ctx.fillRect(58,0,2,460)
            ctx.fillStyle='#364539';ctx.font='34px system-ui'
            ctx.fillText('2019 年',84,58)
            ctx.fillText('3.16   看房',84,133)
            ctx.fillText('4.20   签约',84,205)
            ctx.fillText('电话  0000  0000',260,278)
            return c.toDataURL('image/jpeg')
        }""")
        queue(page, "scan", ok(dict(image=paper, lines=["2019年", "3.16 看房", "4.20 签约"])))
        result = {"output": json.dumps({"items": [{"text": "去看房", "date": "2019-03-16", "tags": ["搬家"]}]})}
        queue(page, "inference", ok(result), ok(result), {"hold": True})
        button(page, "记一条").tap()
        button(page, "照片识别").tap()
        switch = panel.get_by_role("switch", name="AI 增强")
        expect(switch).to_have_attribute("aria-checked", "false")
        switch.tap()
        expect(switch).to_have_attribute("aria-checked", "true")
        shot(page, "rim")
        button(panel, "从相册选择").tap()
        field = panel.locator(".ocr-textarea").first
        expect(field).to_have_value("看房")
        shot(page, "local")
        button(panel, "选择校对内容").tap()
        expect(panel.get_by_label("本次发送的文字")).to_have_value("看房")
        shot(page, "text")
        button(panel, "整页图片").tap()
        send = button(panel, "发送整页图片")
        if model != "vision":
            expect(panel.get_by_text("当前模型仅支持文字", exact=False)).to_be_visible()
            expect(send).to_be_disabled()
            assert not calls(page, "inference")
            return
        expect(send).to_be_enabled()
        canvas = panel.locator(".kms-photo-stage")
        page.get_by_label("马赛克大小").press("End")

        def mark():
            canvas.scroll_into_view_if_needed()
            r = canvas.bounding_box()
            x, y = r["x"] + r["width"] * .34, r["y"] + r["height"] * .57
            page.mouse.move(x, y)
            page.mouse.down()
            expect(send).to_be_disabled()
            page.mouse.move(x + r["width"] * .40, y, steps=10)
            page.mouse.up()
            expect(send).to_be_enabled()
        mark()
        button(panel, "撤销").tap()
        expect(button(panel, "撤销")).to_be_disabled()
        mark()
        button(panel, "这条文字").tap()
        button(panel, "整页图片").tap()
        expect(button(panel, "撤销")).to_be_enabled()
        assert page.evaluate("window.daysjiBack()")
        button(panel, "继续编辑").tap()
        shot(page, "masked")
        assert not calls(page, "inference")
        send.tap()
        expect(button(panel, "补入校对稿")).to_be_visible()
        sent, = calls(page, "inference")
        photo = sent["args"]["photo"]
        assert photo["confirmed"] and photo["provider"] == "model.invalid" and photo["kind"] == "image"
        assert photo["content"].startswith("data:image/png;base64,")
        assert page.evaluate("""async data=>{
            const img=new Image();img.src=data;await img.decode()
            const c=document.createElement('canvas'), ctx=c.getContext('2d')
            c.width=img.width;c.height=img.height;ctx.drawImage(img,0,0)
            const pixel=ctx.getImageData(403,258,1,1).data
            return img.width===720 && img.height===460 && pixel[2]>pixel[0] && pixel[3]===255
        }""", photo["content"]), "送出的整页必须带有不可透视的遮盖"
        button(panel, "返回校对").tap()
        expect(field).to_have_value("看房")
        button(panel, "选择校对内容").tap()
        button(panel, "发送这条文字").tap()
        expect(button(panel, "用作校对稿")).to_be_visible()
        assert calls(page, "inference")[1]["args"]["photo"] == dict(
            kind="text", confirmed=True, provider="model.invalid", content="看房")
        shot(page, "result")
        button(panel, "用作校对稿").tap()
        expect(field).to_have_value("去看房")
        button(panel, "选择校对内容").tap()
        button(panel, "发送这条文字").tap()
        button(panel, "停止等待").tap()
        page.evaluate("out=>window.experience.finish('inference',out)", result)
        expect(field).to_have_value("去看房")
        expect(panel.locator(".photo-ai-review")).to_have_count(0)
        field.fill("去看房，晚上和家人签约。")
        button(panel, "私密").first.tap()
        expect(button(panel, "选择校对内容")).to_have_count(0)
        for operation in ("拆分", "合并下一条", "合并下一条"):
            button(panel, operation).first.tap()
            expect(button(panel, "选择校对内容")).to_have_count(0)
            expect(button(panel, "私密").first).to_have_attribute("aria-pressed", "true")
        assert len(calls(page, "inference")) == 3
        assert not page.page_errors()
    except Exception:
        print(panel.inner_text()[:220] if panel.count() else page.locator("body").inner_text()[:160])
        raise
    finally:
        page.context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        for name in sys.argv[1:] or ["chromium"]:
            browser = getattr(pw, name).launch()
            photo(browser)
            photo(browser, model="test/deepseek-chat:v1")
            browser.close()
            print(name, "照片确认、遮盖、单条采纳、取消、纯文字模型和私密隔离通过")
